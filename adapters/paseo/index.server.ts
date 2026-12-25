import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  annotateDraftDrift,
  annotateHunksWithCoverage,
  applyMultiRepoHunk,
  archiveAndClearSentDrafts,
  attachSessionAttribution,
  attachVerificationToSnapshot,
  clearPendingDrafts,
  countDraftComments,
  discardMultiRepoFile,
  discoverRepositories,
  discoverSessionExternalRepoRoots,
  extractAgySessionFromPaseoAgent,
  findMatchingSessionIdsForPaths,
  formatMultiRepoReviewPrompt,
  getRepoFileContext,
  getRepoFileHunks,
  invalidateRepoDiscoveryCache,
  invalidateSmartBaseRefCache,
  invalidateVerificationCache,
  isNoisePaseoAgent,
  loadUiLocale,
  loadVerificationMode,
  loadWorkspaceDrafts,
  restoreLastSentDrafts,
  sanitizeFileProgressMap,
  saveUiLocale,
  saveVerificationMode,
  saveWorkspaceDrafts,
  scanMultiRepoSnapshot,
  stageMultiRepoFiles,
  upsertVerificationStamp,
  type DiscoveredRepo,
  type ExternalSessionEvidenceInput,
  type RecentSessionOption,
  type RepoDiffFile,
  type RepoVerificationSummary,
  type WorkspaceReviewDrafts,
} from "./server/core/index";
import {
  mrdApplyHunkRpc,
  mrdBuildPromptRpc,
  mrdClearDraftsRpc,
  mrdContextRpc,
  mrdDiscardRpc,
  mrdGetPrefsRpc,
  mrdHunksRpc,
  mrdLangRpc,
  mrdRestoreLastSentRpc,
  mrdSaveDraftRpc,
  mrdScanRpc,
  mrdStageRpc,
  mrdStampRpc,
  mrdVerModeRpc,
  type DiffScope,
  type VerificationDisplayMode,
} from "./shared/rpc";

function summarizeSentHistory(drafts: WorkspaceReviewDrafts) {
  if (drafts.sentHistory && drafts.sentHistory.length > 0) {
    return drafts.sentHistory.map((item) => ({
      id: item.id,
      sentAt: item.sentAt,
      prompt: item.prompt,
      commentCount: item.commentCount,
      ...(item.targetAgentId ? { targetAgentId: item.targetAgentId } : {}),
      ...(item.targetAgentTitle ? { targetAgentTitle: item.targetAgentTitle } : {}),
      ...(item.targetSessionId ? { targetSessionId: item.targetSessionId } : {}),
    }));
  }
  if (drafts.lastSentBatch) {
    return [
      {
        id: "last-sent",
        sentAt: drafts.lastSentBatch.sentAt,
        prompt: drafts.lastSentBatch.prompt,
        commentCount: countDraftComments({
          ...drafts,
          generalComment: drafts.lastSentBatch.generalComment,
          files: drafts.lastSentBatch.files,
        }),
      },
    ];
  }
  return [];
}

function resolvePluginDataDir(): string {
  const paseoHome = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(paseoHome, "plugin-data", "multi-repo-diff");
}

interface CachedBaseScan {
  expiresAt: number;
  repos: DiscoveredRepo[];
  dirtyRepoCount: number;
  files: RepoDiffFile[];
  repoVerifications: Record<string, RepoVerificationSummary>;
  verificationMode: VerificationDisplayMode;
}

export default function contribute(server: PluginServerContext) {
  const dataDir = resolvePluginDataDir();
  const baseScanCacheMap = new Map<string, CachedBaseScan>();
  const extraRepoPathsMap = new Map<string, { expiresAt: number; paths: string[] }>();
  const recentExtraReposByCwd = new Map<string, Set<string>>();
  const lastSessionByCwd = new Map<string, string>();
  const agentSessionCache = new Map<
    string,
    { expiresAt: number; updatedAt: string; mappedSessionId: string; title: string; isAgy: boolean }
  >();
  const timelineEvidenceCache = new Map<
    string,
    { expiresAt: number; updatedAt: string; evidence: ExternalSessionEvidenceInput }
  >();

  function clearRuntimeCaches() {
    invalidateRepoDiscoveryCache();
    invalidateSmartBaseRefCache();
    invalidateVerificationCache();
    baseScanCacheMap.clear();
    extraRepoPathsMap.clear();
  }

  function formatAgentTabTitle(rawTitle: unknown, fallback: string): string {
    const t = typeof rawTitle === "string" ? rawTitle.replace(/\s+/g, " ").trim() : "";
    if (!t) return fallback;
    return t.length > 44 ? `${t.slice(0, 44)}…` : t;
  }

  function getAgentActivityMs(a: Record<string, unknown>): number {
    for (const key of ["lastActivityAt", "lastUserMessageAt", "updatedAt", "createdAt"]) {
      const val = a[key];
      if (typeof val === "string") {
        const ms = Date.parse(val);
        if (Number.isFinite(ms)) return ms;
      }
    }
    return 0;
  }

  async function fetchPaseoAgentSnapshot(
    rawAgentId: string,
    paseoApi?: PluginHandlerContext["paseo"],
    fallbackEntry?: Record<string, unknown> | null,
  ): Promise<Record<string, unknown> | null> {
    if (!paseoApi?.agents || !rawAgentId) return fallbackEntry ?? null;
    try {
      const refHandle = paseoApi.agents.ref(rawAgentId) as unknown as {
        current?: () => unknown;
        refresh?: () => Promise<{ agent?: unknown } | null>;
        refetch?: () => Promise<{ agent?: unknown } | null>;
      };
      const cur = typeof refHandle?.current === "function" ? refHandle.current() : null;
      if (cur && typeof cur === "object" && (cur as Record<string, unknown>).persistence) {
        return cur as Record<string, unknown>;
      }
      if (typeof refHandle?.refresh === "function") {
        const refreshed = await refHandle.refresh();
        if (refreshed?.agent && typeof refreshed.agent === "object") {
          return refreshed.agent as Record<string, unknown>;
        }
      }
      if (typeof refHandle?.refetch === "function") {
        const refetched = await refHandle.refetch();
        if (refetched?.agent && typeof refetched.agent === "object") {
          return refetched.agent as Record<string, unknown>;
        }
      }
    } catch {
      // ignore single agent refresh failure and fall back to list snapshot
    }
    return fallbackEntry ?? null;
  }

  async function resolveSinglePaseoAgentMeta(
    rawAgentId: string,
    paseoApi?: PluginHandlerContext["paseo"],
    listHint?: Record<string, unknown> | null,
  ): Promise<{ mappedSessionId: string; title: string; isAgy: boolean; snap: Record<string, unknown> | null }> {
    const hintUpdatedAt = typeof listHint?.updatedAt === "string" ? listHint.updatedAt : "";
    const cached = agentSessionCache.get(rawAgentId);
    if (
      cached &&
      Date.now() < cached.expiresAt &&
      (!hintUpdatedAt || cached.updatedAt === hintUpdatedAt)
    ) {
      return {
        mappedSessionId: cached.mappedSessionId,
        title: cached.title,
        isAgy: cached.isAgy,
        snap: listHint ?? null,
      };
    }

    const snap = await fetchPaseoAgentSnapshot(rawAgentId, paseoApi, listHint);
    if (snap) {
      const agySession = extractAgySessionFromPaseoAgent(snap);
      const prov = String(snap.provider ?? "").toLowerCase();
      const title = formatAgentTabTitle(snap.title, prov || rawAgentId.slice(0, 8));
      const updatedAt = typeof snap.updatedAt === "string" ? snap.updatedAt : hintUpdatedAt;
      if (agySession) {
        agentSessionCache.set(rawAgentId, {
          expiresAt: Date.now() + 30_000,
          updatedAt,
          mappedSessionId: agySession,
          title,
          isAgy: true,
        });
        return { mappedSessionId: agySession, title, isAgy: true, snap };
      }
      const mapped = `paseo:${rawAgentId}`;
      const isAgy = prov.startsWith("antigravity");
      agentSessionCache.set(rawAgentId, {
        expiresAt: Date.now() + 15_000,
        updatedAt,
        mappedSessionId: mapped,
        title,
        isAgy,
      });
      return { mappedSessionId: mapped, title, isAgy, snap };
    }

    return {
      mappedSessionId: `paseo:${rawAgentId}`,
      title: rawAgentId.slice(0, 8),
      isAgy: false,
      snap: null,
    };
  }

  async function collectPaseoNonAgyEvidence(
    rawAgentId: string,
    snap: Record<string, unknown> | null,
    cwd: string,
    paseoApi?: PluginHandlerContext["paseo"],
  ): Promise<ExternalSessionEvidenceInput | null> {
    if (!paseoApi?.agents || !rawAgentId) return null;
    const updatedAt = typeof snap?.updatedAt === "string" ? snap.updatedAt : "";
    const hit = timelineEvidenceCache.get(rawAgentId);
    if (hit && Date.now() < hit.expiresAt && (!updatedAt || hit.updatedAt === updatedAt)) {
      return hit.evidence;
    }

    const title = formatAgentTabTitle(
      snap?.title,
      String(snap?.provider ?? rawAgentId.slice(0, 8)),
    );
    const lastActiveMs = snap ? getAgentActivityMs(snap) || Date.now() : Date.now();
    const startedAtMs =
      typeof snap?.createdAt === "string" && Number.isFinite(Date.parse(snap.createdAt))
        ? Date.parse(snap.createdAt)
        : lastActiveMs;
    const agentCwd = typeof snap?.cwd === "string" && snap.cwd ? snap.cwd : cwd;

    const editedFilePaths: string[] = [];
    const worktrees: Array<{ worktreePath: string; branchName?: string }> = [];
    const shellCommands: Array<{ command: string; cwd?: string; atMs?: number }> = [];

    try {
      const refHandle = paseoApi.agents.ref(rawAgentId) as unknown as {
        timeline?: {
          refetch?: (opts?: {
            direction?: "tail";
            limit?: number;
          }) => Promise<{ entries?: Array<Record<string, unknown>> }>;
        };
      };
      if (typeof refHandle?.timeline?.refetch === "function") {
        const tl = await refHandle.timeline.refetch({ direction: "tail", limit: 350 });
        for (const entry of tl?.entries ?? []) {
          const item =
            entry?.item && typeof entry.item === "object"
              ? (entry.item as Record<string, unknown>)
              : null;
          if (!item || item.type !== "tool_call") continue;
          const detail =
            item.detail && typeof item.detail === "object"
              ? (item.detail as Record<string, unknown>)
              : null;
          if (!detail) continue;
          const dType = detail.type;
          if ((dType === "edit" || dType === "write") && typeof detail.filePath === "string") {
            editedFilePaths.push(detail.filePath);
          } else if (dType === "worktree_setup" && typeof detail.worktreePath === "string") {
            worktrees.push({
              worktreePath: detail.worktreePath,
              branchName: typeof detail.branchName === "string" ? detail.branchName : undefined,
            });
          } else if (dType === "shell" && typeof detail.command === "string") {
            const ts = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
            shellCommands.push({
              command: detail.command,
              cwd: typeof detail.cwd === "string" ? detail.cwd : agentCwd,
              ...(Number.isFinite(ts) ? { atMs: ts } : {}),
            });
          }
        }
      }
    } catch {
      // ignore timeline fetch error on unsupported mocks/providers
    }

    const evidence: ExternalSessionEvidenceInput = {
      sessionId: `paseo:${rawAgentId}`,
      title,
      startedAtMs,
      lastActiveMs,
      workspacePaths: [agentCwd],
      editedFilePaths,
      worktrees,
      shellCommands,
    };
    timelineEvidenceCache.set(rawAgentId, {
      expiresAt: Date.now() + 30_000,
      updatedAt,
      evidence,
    });
    return evidence;
  }

  async function resolvePaseoSessionContext(input: {
    cwd: string;
    workspaceId?: string;
    rawSessionId?: string;
    paseoApi?: PluginHandlerContext["paseo"];
  }): Promise<{
    explicitSessionId?: string;
    disableTranscriptAutoDetect: boolean;
    externalSessions: ExternalSessionEvidenceInput[];
    paseoTitleBySessionId: Map<string, string>;
  }> {
    const paseoTitleBySessionId = new Map<string, string>();
    const externalSessions: ExternalSessionEvidenceInput[] = [];
    const seenExtIds = new Set<string>();
    const trimmed = input.rawSessionId?.trim() ?? "";

    let wsCandidates: Array<Record<string, unknown>> = [];
    if (input.paseoApi?.agents?.list) {
      try {
        const listed = await input.paseoApi.agents.list();
        const allForCwd = listed.entries
          .map(({ agent }) => agent as unknown as Record<string, unknown>)
          .filter((a) => !a.archivedAt && !isNoisePaseoAgent(a) && a.cwd === input.cwd);
        const exactWs = input.workspaceId
          ? allForCwd.filter((a) => a.workspaceId === input.workspaceId)
          : [];
        wsCandidates = (exactWs.length > 0 ? exactWs : allForCwd)
          .sort((a, b) => {
            const aRun = a.status === "running" ? 1 : 0;
            const bRun = b.status === "running" ? 1 : 0;
            if (aRun !== bRun) return bRun - aRun;
            return getAgentActivityMs(b) - getAgentActivityMs(a);
          })
          .slice(0, 12);

        const resolvedMetas = await Promise.all(
          wsCandidates.map(async (cand) => {
            const id = typeof cand.id === "string" ? cand.id : "";
            if (!id) return null;
            const meta = await resolveSinglePaseoAgentMeta(id, input.paseoApi, cand);
            return { id, cand, meta };
          }),
        );

        const nonAgyItems = resolvedMetas.filter(
          (item): item is NonNullable<typeof item> => Boolean(item),
        );
        for (const { meta } of nonAgyItems) {
          if (meta.title && !/^https?:\/\//i.test(meta.title)) {
            paseoTitleBySessionId.set(meta.mappedSessionId, meta.title);
          }
        }
        const nonAgyEvidences = await Promise.all(
          nonAgyItems
            .filter(({ meta }) => !meta.isAgy && !seenExtIds.has(meta.mappedSessionId))
            .map(({ id, meta }) =>
              collectPaseoNonAgyEvidence(id, meta.snap, input.cwd, input.paseoApi),
            ),
        );
        for (const ev of nonAgyEvidences) {
          if (ev && !seenExtIds.has(ev.sessionId)) {
            seenExtIds.add(ev.sessionId);
            externalSessions.push(ev);
          }
        }
      } catch {
        // ignore optional agent listing failure
      }
    }

    if (trimmed.startsWith("agy:") || trimmed.startsWith("plugin:")) {
      return {
        explicitSessionId: trimmed,
        disableTranscriptAutoDetect: false,
        externalSessions,
        paseoTitleBySessionId,
      };
    }

    if (trimmed && trimmed !== "@auto") {
      const rawAgentId = trimmed.startsWith("paseo:") ? trimmed.slice("paseo:".length) : trimmed;
      const meta = await resolveSinglePaseoAgentMeta(rawAgentId, input.paseoApi, null);
      if (meta.title && !/^https?:\/\//i.test(meta.title)) {
        paseoTitleBySessionId.set(meta.mappedSessionId, meta.title);
      }
      if (!meta.isAgy && !seenExtIds.has(meta.mappedSessionId)) {
        const ev = await collectPaseoNonAgyEvidence(
          rawAgentId,
          meta.snap,
          input.cwd,
          input.paseoApi,
        );
        if (ev) {
          seenExtIds.add(ev.sessionId);
          externalSessions.push(ev);
        }
      }
      // When a Paseo agent had no `paseo:` prefix and no live Paseo snapshot (e.g. unit test passing bare UUID),
      // preserve `paseo:` isolation only when `meta.snap` was absent and no AGY transcript exists.
      const hasLivePaseoApi = Boolean(input.paseoApi?.agents);
      return {
        explicitSessionId:
          meta.isAgy && meta.mappedSessionId.startsWith("paseo:")
            ? undefined
            : meta.mappedSessionId,
        disableTranscriptAutoDetect: !hasLivePaseoApi && !meta.mappedSessionId.startsWith("agy:"),
        externalSessions,
        paseoTitleBySessionId,
      };
    }

    // Auto-mode (`!trimmed || trimmed === "@auto"`): if this Paseo workspace has a single unambiguous
    // live foreground agent (or one actively running right now), lock onto it directly.
    if (input.workspaceId && wsCandidates.length > 0) {
      const exactWs = wsCandidates.filter((a) => a.workspaceId === input.workspaceId);
      const runningInWs = exactWs.find((a) => a.status === "running");
      const chosen = exactWs.length === 1 ? exactWs[0] : runningInWs;
      const chosenId = typeof chosen?.id === "string" ? chosen.id : "";
      if (chosenId) {
        const meta = await resolveSinglePaseoAgentMeta(chosenId, input.paseoApi, chosen);
        if (!(meta.isAgy && meta.mappedSessionId.startsWith("paseo:"))) {
          return {
            explicitSessionId: meta.mappedSessionId,
            disableTranscriptAutoDetect: false,
            externalSessions,
            paseoTitleBySessionId,
          };
        }
      }
    }

    return {
      explicitSessionId: undefined,
      disableTranscriptAutoDetect: false,
      externalSessions,
      paseoTitleBySessionId,
    };
  }

  function rememberExtraRepos(cwd: string, paths: readonly string[]) {
    if (paths.length === 0) return;
    let set = recentExtraReposByCwd.get(cwd);
    if (!set) {
      set = new Set();
      recentExtraReposByCwd.set(cwd, set);
    }
    for (const p of paths) {
      if (set.size >= 12) break;
      set.add(p);
    }
  }

  async function getExtraRepoPaths(
    cwd: string,
    explicitSessionId: string | undefined,
    externalSessions: readonly ExternalSessionEvidenceInput[] = [],
    forceRefresh = false,
  ): Promise<string[]> {
    const effectiveSession = explicitSessionId || lastSessionByCwd.get(cwd) || undefined;
    const key = JSON.stringify({ cwd, s: effectiveSession ?? "" });
    const hit = extraRepoPathsMap.get(key);
    if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
      const remembered = recentExtraReposByCwd.get(cwd);
      return remembered ? [...new Set([...hit.paths, ...remembered])] : hit.paths;
    }
    const baseRepos = await discoverRepositories(cwd);
    const paths = await discoverSessionExternalRepoRoots({
      rootCwd: cwd,
      baseRepos,
      explicitSessionId: effectiveSession,
      externalSessions,
    });
    rememberExtraRepos(cwd, paths);
    extraRepoPathsMap.set(key, { expiresAt: Date.now() + 25_000, paths });
    const remembered = recentExtraReposByCwd.get(cwd);
    return remembered ? [...new Set([...paths, ...remembered])] : paths;
  }

  async function getCachedOrLiveScan(
    cwd: string,
    scope: DiffScope,
    explicitSessionId: string | undefined,
    externalSessions: readonly ExternalSessionEvidenceInput[] = [],
    forceRefresh = false,
  ): Promise<CachedBaseScan & { error: string | null; durationMs: number }> {
    const startMs = Date.now();
    const [extraRepoPaths, verificationMode] = await Promise.all([
      getExtraRepoPaths(
        cwd,
        explicitSessionId,
        externalSessions,
        forceRefresh,
      ),
      loadVerificationMode(dataDir),
    ]);
    const cacheKey = JSON.stringify({ cwd, scope, extraRepoPaths, verificationMode });
    const hit = !forceRefresh ? baseScanCacheMap.get(cacheKey) : undefined;
    if (hit && Date.now() < hit.expiresAt) {
      return {
        ...hit,
        files: structuredClone(hit.files),
        error: null,
        durationMs: Date.now() - startMs,
      };
    }

    const snap = await scanMultiRepoSnapshot(cwd, { scope, extraRepoPaths });
    const ver = await attachVerificationToSnapshot({
      dataDir,
      rootCwd: cwd,
      repos: snap.repos,
      files: snap.files,
      verificationMode,
    });
    if (!snap.error) {
      baseScanCacheMap.set(cacheKey, {
        expiresAt: Date.now() + 25_000,
        repos: snap.repos,
        dirtyRepoCount: snap.dirtyRepoCount,
        files: ver.files,
        repoVerifications: ver.repoVerifications,
        verificationMode: ver.verificationMode,
      });
    }
    return {
      expiresAt: Date.now() + 25_000,
      repos: snap.repos,
      dirtyRepoCount: snap.dirtyRepoCount,
      files: structuredClone(ver.files),
      repoVerifications: ver.repoVerifications,
      verificationMode: ver.verificationMode,
      error: snap.error,
      durationMs: Date.now() - startMs,
    };
  }

  function getAnyCachedFilesForScope(cwd: string, scope: DiffScope): RepoDiffFile[] | null {
    let best: CachedBaseScan | null = null;
    for (const [k, entry] of baseScanCacheMap.entries()) {
      try {
        const parsed = JSON.parse(k) as { cwd?: string; scope?: string };
        if (parsed.cwd === cwd && parsed.scope === scope) {
          if (!best || entry.expiresAt > best.expiresAt) {
            best = entry;
          }
        }
      } catch {
        // ignore malformed key
      }
    }
    return best ? best.files : null;
  }

  async function buildPaseoScan(
    cwd: string,
    scope: DiffScope,
    workspaceId?: string,
    sessionId?: string,
    paseoApi?: PluginHandlerContext["paseo"],
    forceRefresh = false,
  ) {
    const resolvedTarget = await resolvePaseoSessionContext({
      cwd,
      workspaceId,
      rawSessionId: sessionId,
      paseoApi,
    });
    const [scanData, drafts, lang] = await Promise.all([
      getCachedOrLiveScan(
        cwd,
        scope,
        resolvedTarget.explicitSessionId,
        resolvedTarget.externalSessions,
        forceRefresh,
      ),
      loadWorkspaceDrafts(dataDir, cwd),
      loadUiLocale(dataDir),
    ]);

    const sess = await attachSessionAttribution({
      dataDir,
      rootCwd: cwd,
      repos: scanData.repos,
      files: scanData.files,
      explicitSessionId: resolvedTarget.explicitSessionId,
      disableTranscriptAutoDetect: resolvedTarget.disableTranscriptAutoDetect,
      externalSessions: resolvedTarget.externalSessions,
    });

    if (sess.sessionId && sess.sessionId !== "default-session") {
      lastSessionByCwd.set(cwd, sess.sessionId);
    }

    const recentSessions: RecentSessionOption[] = sess.recentSessions.map((r) => {
      const customTabTitle = resolvedTarget.paseoTitleBySessionId.get(r.sessionId);
      return customTabTitle ? { ...r, title: customTabTitle } : r;
    });

    if (
      sess.sessionId &&
      sess.sessionId !== "default-session" &&
      !recentSessions.some((r) => r.sessionId === sess.sessionId)
    ) {
      recentSessions.unshift({
        sessionId: sess.sessionId,
        title:
          resolvedTarget.paseoTitleBySessionId.get(sess.sessionId) ||
          sess.sessionId.replace(/^(?:agy|paseo):/, "").slice(0, 8),
        updatedAt: new Date().toISOString(),
        matchedFileCount: sess.sessionFileCount,
      });
    }

    return {
      lang,
      verificationMode: scanData.verificationMode,
      sessionId: sess.sessionId,
      sessionFileCount: sess.sessionFileCount,
      recentSessions,
      scope,
      repos: scanData.repos,
      repoVerifications: scanData.repoVerifications,
      dirtyRepoCount: scanData.dirtyRepoCount,
      files: sess.files,
      generalComment: drafts.generalComment,
      progress: annotateDraftDrift(drafts, sess.files),
      draftCount: countDraftComments(drafts),
      hasLastSent: Boolean(drafts.lastSentBatch || drafts.sentHistory?.length),
      sentHistory: summarizeSentHistory(drafts),
      durationMs: scanData.durationMs,
      error: scanData.error,
    };
  }

  if (typeof server.addHook === "function") {
    server.addHook("agent.turn.after", async (rawCtx: unknown) => {
      try {
        const agent =
          rawCtx && typeof rawCtx === "object"
            ? ((rawCtx as Record<string, unknown>).agent as Record<string, unknown> | undefined)
            : undefined;
        if (agent && isNoisePaseoAgent(agent)) return;
        clearRuntimeCaches();
        timelineEvidenceCache.clear();
      } catch {
        // non-blocking notification hook
      }
    });
  }

  server.handle(mrdScanRpc, async ({ cwd, workspaceId, scope, sessionId, forceRefresh }, ctx) => {
    if (forceRefresh) {
      clearRuntimeCaches();
      timelineEvidenceCache.clear();
    }
    return buildPaseoScan(
      cwd,
      scope,
      workspaceId,
      sessionId,
      ctx?.paseo,
      Boolean(forceRefresh),
    );
  });

  server.handle(mrdHunksRpc, async ({ cwd, pathKey, scope, sessionId, forceLarge }) => {
    const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
    const repos = await discoverRepositories(cwd, { extraRepoPaths });
    const res = await getRepoFileHunks({
      rootCwd: cwd,
      pathKey,
      scope,
      forceLarge,
      repos,
    });
    if (res.status === "ok" && res.hunks.length > 0) {
      const cov = await annotateHunksWithCoverage({
        dataDir,
        repos,
        pathKey,
        hunks: res.hunks,
      });
      return { ...res, hunks: cov.hunks, uncoveredLines: cov.uncoveredLines };
    }
    return { ...res, uncoveredLines: [] };
  });

  server.handle(mrdLangRpc, async ({ lang }) => {
    const saved = await saveUiLocale(dataDir, lang);
    return { lang: saved };
  });

  server.handle(mrdVerModeRpc, async ({ mode }) => {
    const saved = await saveVerificationMode(dataDir, mode);
    clearRuntimeCaches();
    return { mode: saved };
  });

  server.handle(mrdGetPrefsRpc, async () => {
    const [lang, verificationMode] = await Promise.all([
      loadUiLocale(dataDir),
      loadVerificationMode(dataDir),
    ]);
    return { lang, verificationMode };
  });

  server.handle(
    mrdStampRpc,
    async (
      { cwd, workspaceId, scope, sessionId, targetType, targetKey, kind, status, fileHash, note },
      ctx,
    ) => {
      await upsertVerificationStamp({
        dataDir,
        rootCwd: cwd,
        targetType,
        targetKey,
        kind,
        status,
        fileHash,
        note,
      });
      clearRuntimeCaches();
      return buildPaseoScan(cwd, scope, workspaceId, sessionId, ctx?.paseo, true);
    },
  );

  server.handle(
    mrdContextRpc,
    async ({ cwd, pathKey, side, startLine, endLine, scope, sessionId }) => {
      const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
      return getRepoFileContext({
        rootCwd: cwd,
        pathKey,
        side,
        startLine,
        endLine,
        scope,
        extraRepoPaths,
      });
    },
  );

  server.handle(mrdSaveDraftRpc, async ({ cwd, scope, sessionId, generalComment, files }) => {
    const current = await loadWorkspaceDrafts(dataDir, cwd);
    const saved = await saveWorkspaceDrafts(dataDir, cwd, {
      ...current,
      generalComment,
      files: sanitizeFileProgressMap(files),
    });
    const cachedFiles =
      getAnyCachedFilesForScope(cwd, scope) ??
      (await getCachedOrLiveScan(cwd, scope, sessionId, [], false)).files;
    return {
      generalComment: saved.generalComment,
      progress: annotateDraftDrift(saved, cachedFiles),
      draftCount: countDraftComments(saved),
      hasLastSent: Boolean(saved.lastSentBatch || saved.sentHistory?.length),
      sentHistory: summarizeSentHistory(saved),
      updatedAt: saved.updatedAt,
    };
  });

  server.handle(
    mrdBuildPromptRpc,
    async (
      {
        cwd,
        workspaceId,
        scope,
        sessionId,
        includeViewedSummary,
        markAsSent,
        targetAgentId,
        targetAgentTitle,
        targetSessionId,
      },
      ctx,
    ) => {
      const drafts = await loadWorkspaceDrafts(dataDir, cwd);
      const cachedFiles = getAnyCachedFilesForScope(cwd, scope);
      const liveFiles =
        cachedFiles ?? (await getCachedOrLiveScan(cwd, scope, sessionId, [], false)).files;
      const built = formatMultiRepoReviewPrompt({
        drafts,
        liveFiles,
        includeViewedSummary,
      });
      if (markAsSent && built.prompt) {
        const archived = await archiveAndClearSentDrafts(dataDir, cwd, built.prompt, drafts, {
          targetAgentId,
          targetAgentTitle,
          targetSessionId,
        });
        return {
          ...built,
          sentHistory: summarizeSentHistory(archived),
          draftCount: countDraftComments(archived),
        };
      }
      const commentedPathKeys = Object.entries(drafts.files)
        .filter(([, p]) => p.lineComments.length > 0 || Boolean(p.fileComment?.trim()))
        .map(([pk]) => pk);
      const matchedSessionIds = await findMatchingSessionIdsForPaths({
        dataDir,
        rootCwd: cwd,
        pathKeys: commentedPathKeys,
      });

      const sessionAgentIdMap: Record<string, string> = {};
      if (ctx?.paseo?.agents?.list) {
        try {
          const listed = await ctx.paseo.agents.list();
          const wsCandidates = listed.entries
            .map(({ agent }) => agent as unknown as Record<string, unknown>)
            .filter(
              (a) =>
                (!workspaceId || a.workspaceId === workspaceId) &&
                !isNoisePaseoAgent(a),
            );
          await Promise.all(
            wsCandidates.map(async (cand) => {
              const id = typeof cand.id === "string" ? cand.id : "";
              if (!id) return;
              const meta = await resolveSinglePaseoAgentMeta(id, ctx.paseo, cand);
              sessionAgentIdMap[id] = id;
              if (meta.mappedSessionId) {
                sessionAgentIdMap[meta.mappedSessionId] = id;
              }
            }),
          );
        } catch {
          // ignore optional Paseo listing error
        }
      }
      return { ...built, matchedSessionIds, sessionAgentIdMap };
    },
  );

  server.handle(mrdClearDraftsRpc, async ({ cwd }) => {
    const cleared = await clearPendingDrafts(dataDir, cwd);
    return {
      generalComment: cleared.generalComment,
      progress: annotateDraftDrift(cleared, []),
      draftCount: countDraftComments(cleared),
      hasLastSent: Boolean(cleared.lastSentBatch || cleared.sentHistory?.length),
      sentHistory: summarizeSentHistory(cleared),
    };
  });

  server.handle(mrdRestoreLastSentRpc, async ({ cwd, scope, sessionId, batchId }) => {
    const restored = await restoreLastSentDrafts(dataDir, cwd, batchId);
    const cachedFiles =
      getAnyCachedFilesForScope(cwd, scope) ??
      (await getCachedOrLiveScan(cwd, scope, sessionId, [], false)).files;
    return {
      generalComment: restored.generalComment,
      progress: annotateDraftDrift(restored, cachedFiles),
      draftCount: countDraftComments(restored),
      hasLastSent: Boolean(restored.lastSentBatch || restored.sentHistory?.length),
      sentHistory: summarizeSentHistory(restored),
    };
  });

  server.handle(mrdStageRpc, async ({ cwd, pathKeys, sessionId }) => {
    const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
    clearRuntimeCaches();
    return stageMultiRepoFiles({ rootCwd: cwd, pathKeys, extraRepoPaths });
  });

  server.handle(mrdDiscardRpc, async ({ cwd, pathKey, sessionId }) => {
    const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
    clearRuntimeCaches();
    return discardMultiRepoFile({ rootCwd: cwd, pathKey, extraRepoPaths });
  });

  server.handle(
    mrdApplyHunkRpc,
    async ({ cwd, pathKey, mode, hunkIndex, oldStart, newStart, sessionId }) => {
      const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
      clearRuntimeCaches();
      return applyMultiRepoHunk({
        rootCwd: cwd,
        pathKey,
        mode,
        hunkIndex,
        oldStart,
        newStart,
        extraRepoPaths,
      });
    },
  );

  return () => {};
}

import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import type { JsonValue, OrcaWorkerApi } from "orca/worker";
import {
  annotateDraftDrift,
  annotateHunksWithCoverage,
  applyMultiRepoHunk,
  archiveAndClearSentDrafts,
  attachSessionAttribution,
  attachVerificationToSnapshot,
  countDraftComments,
  discardMultiRepoFile,
  discoverRepositories,
  discoverSessionExternalRepoRoots,
  formatMultiRepoReviewPrompt,
  getRepoFileContext,
  getRepoFileHunks,
  invalidateRepoDiscoveryCache,
  invalidateSmartBaseRefCache,
  invalidateVerificationCache,
  loadUiLocale,
  loadVerificationMode,
  loadWorkspaceDrafts,
  parsePathKey,
  restoreLastSentDrafts,
  sanitizeFileProgressMap,
  saveUiLocale,
  saveVerificationMode,
  saveWorkspaceDrafts,
  scanMultiRepoSnapshot,
  stageMultiRepoFiles,
  upsertVerificationStamp,
  type DiffScope,
  type DiscoveredRepo,
  type ExternalSessionEvidenceInput,
  type RecentSessionOption,
  type RepoDiffFile,
  type RepoVerificationSummary,
  type VerificationDisplayMode,
} from "./core/index";
import type { OrcaScanInput, OrcaScanOutput, OrcaTerminalTarget } from "./protocol";

const TOOL_LEDGER_STORAGE_KEY = "mrd.toolLedger.v1";
const STATUS_BAR_ITEM_ID = "mrd-status";

function resolveDataDir(): string {
  const custom = process.env.MRD_DATA_DIR?.trim();
  if (custom) return custom;
  return join(homedir(), ".multi-repo-diff", "orca-data");
}

function cleanJson<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => cleanJson(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = cleanJson(v);
    }
  }
  return out as T;
}

function isLocalWorkspaceRow(ws: {
  hostId: string | null;
  path: string;
}): boolean {
  if (ws.hostId !== null && ws.hostId !== "local") return false;
  if (!ws.path) return false;
  if (/^(\\\\wsl\.localhost\\|\\\\wsl\$\\|\/\/wsl\.localhost\/)/i.test(ws.path)) {
    return false;
  }
  return true;
}

interface ToolLedgerRecord {
  sessionKey: string;
  terminalId: string;
  workspaceId: string | null;
  agent: string;
  startedAtMs: number;
  lastActiveMs: number;
  editedFilePaths: string[];
  shellCommands: Array<{ command: string; atMs: number }>;
}

interface CachedScanEntry {
  expiresAt: number;
  repos: DiscoveredRepo[];
  dirtyRepoCount: number;
  files: RepoDiffFile[];
  repoVerifications: Record<string, RepoVerificationSummary>;
  verificationMode: VerificationDisplayMode;
}

function extractEditedPathsFromToolInput(toolName: string, input: JsonValue): string[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const obj = input as Record<string, JsonValue>;
  const normTool = toolName.toLowerCase();
  const isEditLike =
    normTool.includes("edit") ||
    normTool.includes("write") ||
    normTool.includes("patch") ||
    normTool.includes("replace") ||
    normTool.includes("create_file");
  if (!isEditLike) return [];

  const found: string[] = [];
  for (const key of ["file_path", "filePath", "path", "Path", "target_file", "TargetFile", "notebook_path"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) {
      found.push(val.trim());
    }
  }
  if (Array.isArray(obj.edits)) {
    for (const item of obj.edits) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as Record<string, JsonValue>;
        const fp = rec.file_path ?? rec.filePath ?? rec.path;
        if (typeof fp === "string" && fp.trim()) found.push(fp.trim());
      }
    }
  }
  return [...new Set(found)];
}

function extractShellCommandFromToolInput(toolName: string, input: JsonValue): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const obj = input as Record<string, JsonValue>;
  const normTool = toolName.toLowerCase();
  const isShellLike =
    normTool === "bash" ||
    normTool.includes("shell") ||
    normTool.includes("terminal") ||
    normTool.includes("run_command") ||
    normTool.includes("exec_command");
  if (!isShellLike) return null;
  for (const key of ["command", "CommandLine", "cmd"]) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function mapAgentSessionKey(agentInfo: {
  agent: string | null;
  sessionId?: string | null;
  terminalId: string | null;
}): string {
  const sid = agentInfo.sessionId?.trim() ?? "";
  const kind = (agentInfo.agent ?? "").toLowerCase();
  if (sid) {
    if (kind.startsWith("antigravity")) return sid.startsWith("agy:") ? sid : `agy:${sid}`;
    return sid.startsWith("orca:") ? sid : `orca:${sid}`;
  }
  return `orca:term:${agentInfo.terminalId ?? "unknown"}`;
}

function pickBestTerminalId(terminals: readonly OrcaTerminalTarget[]): string | null {
  if (terminals.length === 0) return null;
  const readyAgent = terminals.find(
    (t) => t.agent && (t.state === "waiting" || t.state === "blocked" || t.state === "done"),
  );
  if (readyAgent) return readyAgent.terminalId;
  const anyAgent = terminals.find((t) => Boolean(t.agent));
  if (anyAgent) return anyAgent.terminalId;
  return terminals[0]?.terminalId ?? null;
}

function createEmptyScanOutput(params: {
  lang: "zh" | "en";
  scope: DiffScope;
  workspaceReason: "none" | "remote";
  workspaceId?: string | null;
  workspaceName?: string | null;
  workspaceBranch?: string | null;
}): OrcaScanOutput {
  return {
    noWorkspace: true,
    workspaceReason: params.workspaceReason,
    workspaceId: params.workspaceId ?? null,
    workspaceName: params.workspaceName ?? null,
    workspaceBranch: params.workspaceBranch ?? null,
    cwd: null,
    lang: params.lang,
    sessionId: "default-session",
    sessionFileCount: 0,
    recentSessions: [],
    terminals: [],
    defaultTerminalId: null,
    scope: params.scope,
    repos: [],
    repoVerifications: {},
    dirtyRepoCount: 0,
    files: [],
    generalComment: "",
    progress: {},
    draftCount: 0,
    hasLastSent: false,
    durationMs: 0,
    error: null,
  };
}

export default function activate(orca: OrcaWorkerApi): void {
  const baseScanCacheMap = new Map<string, CachedScanEntry>();
  const extraRepoPathsMap = new Map<string, { expiresAt: number; paths: string[] }>();
  const recentExtraReposByCwd = new Map<string, Set<string>>();
  const lastSessionByCwd = new Map<string, string>();
  const toolLedgerByTerminal = new Map<string, ToolLedgerRecord>();
  const lastAgentStateByKey = new Map<string, string>();
  let ledgerLoaded = false;

  function clearRuntimeCaches(): void {
    invalidateRepoDiscoveryCache();
    invalidateSmartBaseRefCache();
    invalidateVerificationCache();
    baseScanCacheMap.clear();
    extraRepoPathsMap.clear();
  }

  async function ensureLedgerLoaded(): Promise<void> {
    if (ledgerLoaded) return;
    ledgerLoaded = true;
    try {
      const raw = await orca.storage.get(TOOL_LEDGER_STORAGE_KEY);
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const rec = item as unknown as ToolLedgerRecord;
          if (typeof rec.terminalId === "string" && rec.terminalId) {
            toolLedgerByTerminal.set(rec.terminalId, rec);
          }
        }
      }
    } catch {
      // ignore storage load errors
    }
  }

  async function persistToolLedger(): Promise<void> {
    try {
      const records = [...toolLedgerByTerminal.values()]
        .sort((a, b) => b.lastActiveMs - a.lastActiveMs)
        .slice(0, 24);
      await orca.storage.set(TOOL_LEDGER_STORAGE_KEY, records as unknown as JsonValue);
    } catch {
      // ignore storage persist errors
    }
  }

  async function updateStatusBarFromScan(scan: OrcaScanOutput): Promise<void> {
    try {
      if (scan.noWorkspace || !scan.cwd) {
        await orca.host.call("statusBar.update", {
          id: STATUS_BAR_ITEM_ID,
          visible: false,
        });
        return;
      }
      const totalFiles = scan.files.length;
      const dirtyRepos = scan.dirtyRepoCount;
      const drafts = scan.draftCount;
      const wsTitle = scan.workspaceName || "Workspace";
      if (totalFiles === 0 && drafts === 0) {
        await orca.host.call("statusBar.update", {
          id: STATUS_BAR_ITEM_ID,
          icon: "check",
          text: "Diff 0",
          tone: "neutral",
          tooltip:
            scan.lang === "en"
              ? `${wsTitle}: clean working tree (0 changed files)`
              : `${wsTitle}：工作区干净（0 个改动文件）`,
          visible: true,
        });
        return;
      }

      let additions = 0;
      let deletions = 0;
      for (const f of scan.files) {
        additions += f.additions;
        deletions += f.deletions;
      }
      const repoBadge = dirtyRepos > 1 ? ` (${dirtyRepos})` : "";
      const draftBadge = drafts > 0 ? ` · #${drafts}` : "";
      const text = `Diff ${totalFiles}${repoBadge}${draftBadge}`;
      const tone = drafts > 0 ? "warning" : "accent";
      const tooltip =
        scan.lang === "en"
          ? `${wsTitle}: ${dirtyRepos} repo(s), ${totalFiles} file(s) (+${additions}/-${deletions})${drafts > 0 ? `, ${drafts} draft comment(s)` : ""} — Click to refresh`
          : `${wsTitle}：${dirtyRepos} 个仓库 · ${totalFiles} 个改动文件 (+${additions}/-${deletions})${drafts > 0 ? ` · ${drafts} 条待发批注` : ""} — 点击刷新`;

      await orca.host.call("statusBar.update", {
        id: STATUS_BAR_ITEM_ID,
        icon: "branch",
        text,
        tone,
        tooltip,
        visible: true,
      });
    } catch {
      // statusBar.update is desktop-only; ignore when unavailable
    }
  }

  async function resolveWorkspaceTarget(input?: {
    cwd?: string;
    workspaceId?: string | null;
  }): Promise<{
    noWorkspace: boolean;
    workspaceReason?: "none" | "remote";
    workspaceId: string | null;
    workspaceName: string | null;
    workspaceBranch: string | null;
    cwd: string | null;
    terminals: OrcaTerminalTarget[];
    externalSessions: ExternalSessionEvidenceInput[];
    titleBySessionId: Map<string, string>;
    autoSessionId?: string;
  }> {
    await ensureLedgerLoaded();
    const titleBySessionId = new Map<string, string>();
    const explicitCwd = input?.cwd?.trim() || "";

    const ctx = await orca.host.call("workspace.readContext").catch(() => null);
    if (!explicitCwd && (!ctx || (!ctx.workspaceId && !ctx.displayName))) {
      return {
        noWorkspace: true,
        workspaceReason: "none",
        workspaceId: null,
        workspaceName: null,
        workspaceBranch: null,
        cwd: null,
        terminals: [],
        externalSessions: [],
        titleBySessionId,
      };
    }

    const [wsListRes, agentsRes] = await Promise.all([
      orca.host.call("workspace.list").catch(() => ({ workspaces: [], truncated: false })),
      orca.host.call("agents.list").catch(() => ({ agents: [] })),
    ]);

    const targetWsId = input?.workspaceId?.trim() || ctx?.workspaceId || null;
    const workspaces = wsListRes?.workspaces ?? [];
    const matchedWs =
      (targetWsId ? workspaces.find((w) => w.id === targetWsId) : undefined) ??
      (explicitCwd ? workspaces.find((w) => w.path === explicitCwd) : undefined) ??
      (ctx?.displayName
        ? workspaces.find((w) => w.name === ctx.displayName && isLocalWorkspaceRow(w))
        : undefined);

    if (!explicitCwd) {
      if (!matchedWs) {
        return {
          noWorkspace: true,
          workspaceReason: "none",
          workspaceId: targetWsId,
          workspaceName: ctx?.displayName ?? null,
          workspaceBranch: ctx?.branch ?? null,
          cwd: null,
          terminals: [],
          externalSessions: [],
          titleBySessionId,
        };
      }
      if (!isLocalWorkspaceRow(matchedWs)) {
        return {
          noWorkspace: true,
          workspaceReason: "remote",
          workspaceId: matchedWs.id,
          workspaceName: matchedWs.name,
          workspaceBranch: matchedWs.branch ?? ctx?.branch ?? null,
          cwd: null,
          terminals: [],
          externalSessions: [],
          titleBySessionId,
        };
      }
    }

    const resolvedCwd = explicitCwd || matchedWs!.path;
    const resolvedWsId = matchedWs?.id ?? targetWsId;
    const resolvedName =
      matchedWs?.name ?? ctx?.displayName ?? resolvedCwd.split("/").filter(Boolean).pop() ?? "Workspace";
    const resolvedBranch = matchedWs?.branch ?? ctx?.branch ?? null;

    const terminals: OrcaTerminalTarget[] = [];
    const seenTermIds = new Set<string>();
    const agents = agentsRes?.agents ?? [];

    for (const ag of agents) {
      if (!ag.terminalId) continue;
      seenTermIds.add(ag.terminalId);
      const sessionKey = mapAgentSessionKey(ag);
      const rawTitle = ag.task?.title || ag.title || ag.agent || ag.terminalId;
      const cleanTitle = rawTitle.length > 40 ? `${rawTitle.slice(0, 40)}…` : rawTitle;
      const agentTag = ag.agent ? `${ag.agent} · ` : "";
      const label = `${agentTag}${cleanTitle} [${ag.state}]`;
      terminals.push({
        terminalId: ag.terminalId,
        label,
        agent: ag.agent,
        state: ag.state,
        sessionId: sessionKey,
      });
      titleBySessionId.set(sessionKey, `${agentTag}${cleanTitle}`);
    }

    for (const term of ctx?.terminals ?? []) {
      if (!term.id || seenTermIds.has(term.id)) continue;
      seenTermIds.add(term.id);
      const sessionKey = `orca:term:${term.id}`;
      const label = term.title ? `${term.title} [shell]` : `Terminal ${term.id.slice(0, 6)} [shell]`;
      terminals.push({
        terminalId: term.id,
        label,
        agent: null,
        state: "shell",
        sessionId: sessionKey,
      });
      titleBySessionId.set(sessionKey, term.title || `Terminal ${term.id.slice(0, 6)}`);
    }

    const externalSessions: ExternalSessionEvidenceInput[] = [];
    const seenSessionKeys = new Set<string>();
    for (const term of terminals) {
      const ledger = toolLedgerByTerminal.get(term.terminalId);
      if (term.sessionId.startsWith("agy:")) continue;
      if (seenSessionKeys.has(term.sessionId)) continue;
      seenSessionKeys.add(term.sessionId);
      if (ledger && (ledger.editedFilePaths.length > 0 || ledger.shellCommands.length > 0)) {
        externalSessions.push({
          sessionId: term.sessionId,
          title: titleBySessionId.get(term.sessionId) ?? term.label,
          startedAtMs: ledger.startedAtMs,
          lastActiveMs: ledger.lastActiveMs,
          workspacePaths: [resolvedCwd],
          editedFilePaths: ledger.editedFilePaths,
          shellCommands: ledger.shellCommands.map((s) => ({
            command: s.command,
            cwd: resolvedCwd,
            atMs: s.atMs,
          })),
        });
      }
    }

    // Also include recorded tool ledgers for this workspace even if terminal rotated
    for (const ledger of toolLedgerByTerminal.values()) {
      if (resolvedWsId && ledger.workspaceId && ledger.workspaceId !== resolvedWsId) continue;
      if (seenSessionKeys.has(ledger.sessionKey)) continue;
      if (ledger.editedFilePaths.length === 0 && ledger.shellCommands.length === 0) continue;
      seenSessionKeys.add(ledger.sessionKey);
      externalSessions.push({
        sessionId: ledger.sessionKey,
        title: `${ledger.agent} (${ledger.terminalId.slice(0, 6)})`,
        startedAtMs: ledger.startedAtMs,
        lastActiveMs: ledger.lastActiveMs,
        workspacePaths: [resolvedCwd],
        editedFilePaths: ledger.editedFilePaths,
        shellCommands: ledger.shellCommands.map((s) => ({
          command: s.command,
          cwd: resolvedCwd,
          atMs: s.atMs,
        })),
      });
    }

    const agentTerminals = terminals.filter((t) => Boolean(t.agent));
    const workingTerm = agentTerminals.find((t) => t.state === "working");
    const chosenAuto =
      agentTerminals.length === 1 ? agentTerminals[0] : workingTerm;
    const autoSessionId =
      chosenAuto &&
      (chosenAuto.sessionId.startsWith("agy:") ||
        externalSessions.some((e) => e.sessionId === chosenAuto.sessionId))
        ? chosenAuto.sessionId
        : undefined;

    return {
      noWorkspace: false,
      workspaceId: resolvedWsId,
      workspaceName: resolvedName,
      workspaceBranch: resolvedBranch,
      cwd: resolvedCwd,
      terminals,
      externalSessions,
      titleBySessionId,
      autoSessionId,
    };
  }

  function rememberExtraRepos(cwd: string, paths: readonly string[]): void {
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
  ): Promise<CachedScanEntry & { error: string | null; durationMs: number }> {
    const dataDir = resolveDataDir();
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

  async function buildOrcaScan(input?: OrcaScanInput): Promise<OrcaScanOutput> {
    const dataDir = resolveDataDir();
    const scope: DiffScope = input?.scope ?? "smart";
    const forceRefresh = Boolean(input?.forceRefresh);
    if (forceRefresh) {
      clearRuntimeCaches();
    }

    const lang = await loadUiLocale(dataDir);
    const target = await resolveWorkspaceTarget({
      cwd: input?.cwd,
      workspaceId: input?.workspaceId,
    });

    if (target.noWorkspace || !target.cwd) {
      const emptyOut = createEmptyScanOutput({
        lang,
        scope,
        workspaceReason: target.workspaceReason ?? "none",
        workspaceId: target.workspaceId,
        workspaceName: target.workspaceName,
        workspaceBranch: target.workspaceBranch,
      });
      await updateStatusBarFromScan(emptyOut);
      return emptyOut;
    }

    const rawSession = input?.sessionId?.trim() ?? "";
    const explicitSessionId =
      rawSession && rawSession !== "@auto" ? rawSession : target.autoSessionId;

    const [scanData, drafts] = await Promise.all([
      getCachedOrLiveScan(
        target.cwd,
        scope,
        explicitSessionId,
        target.externalSessions,
        forceRefresh,
      ),
      loadWorkspaceDrafts(dataDir, target.cwd),
    ]);

    const sess = await attachSessionAttribution({
      dataDir,
      rootCwd: target.cwd,
      repos: scanData.repos,
      files: scanData.files,
      explicitSessionId,
      disableTranscriptAutoDetect: false,
      externalSessions: target.externalSessions,
    });

    if (sess.sessionId && sess.sessionId !== "default-session") {
      lastSessionByCwd.set(target.cwd, sess.sessionId);
    }

    const recentSessions: RecentSessionOption[] = sess.recentSessions.map((r) => {
      const customTitle = target.titleBySessionId.get(r.sessionId);
      return customTitle ? { ...r, title: customTitle } : r;
    });

    if (
      sess.sessionId &&
      sess.sessionId !== "default-session" &&
      !recentSessions.some((r) => r.sessionId === sess.sessionId)
    ) {
      recentSessions.unshift({
        sessionId: sess.sessionId,
        title:
          target.titleBySessionId.get(sess.sessionId) ||
          sess.sessionId.replace(/^(?:agy|orca|paseo):/, "").slice(0, 10),
        updatedAt: new Date().toISOString(),
        matchedFileCount: sess.sessionFileCount,
      });
    }

    const output: OrcaScanOutput = {
      noWorkspace: false,
      workspaceId: target.workspaceId,
      workspaceName: target.workspaceName,
      workspaceBranch: target.workspaceBranch,
      cwd: target.cwd,
      lang,
      verificationMode: scanData.verificationMode,
      sessionId: sess.sessionId,
      sessionFileCount: sess.sessionFileCount,
      recentSessions,
      terminals: target.terminals,
      defaultTerminalId: pickBestTerminalId(target.terminals),
      scope,
      repos: scanData.repos,
      repoVerifications: scanData.repoVerifications,
      dirtyRepoCount: scanData.dirtyRepoCount,
      files: sess.files,
      generalComment: drafts.generalComment,
      progress: annotateDraftDrift(drafts, sess.files),
      draftCount: countDraftComments(drafts),
      hasLastSent: Boolean(drafts.lastSentBatch),
      durationMs: scanData.durationMs,
      error: scanData.error,
    };

    await updateStatusBarFromScan(output);
    return cleanJson(output);
  }

  async function refreshAndNotifyPanels(
    reason: "workspace" | "agent-turn-done" | "command-refresh" | "draft-sent",
  ): Promise<OrcaScanOutput> {
    clearRuntimeCaches();
    const scan = await buildOrcaScan({ scope: "smart", forceRefresh: true });
    orca.panels.post("mrd.changed", {
      reason,
      workspaceId: scan.workspaceId,
      cwd: scan.cwd,
      dirtyFiles: scan.files.length,
      dirtyRepos: scan.dirtyRepoCount,
      draftCount: scan.draftCount,
    });
    return scan;
  }

  // Observe agent tool completions for precise per-terminal session file attribution
  orca.hooks.on("agent.tool.after", (event) => {
    const termId = event.terminalId?.trim();
    if (!termId) return;
    const edited = extractEditedPathsFromToolInput(event.tool, event.input);
    const shellCmd = extractShellCommandFromToolInput(event.tool, event.input);
    if (edited.length === 0 && !shellCmd) return;

    const now = Date.now();
    const existing = toolLedgerByTerminal.get(termId);
    const sessionKey = existing?.sessionKey ?? `orca:term:${termId}`;
    const nextEdited = existing ? [...existing.editedFilePaths] : [];
    for (const fp of edited) {
      if (!nextEdited.includes(fp) && nextEdited.length < 200) {
        nextEdited.push(fp);
      }
    }
    const nextShells = existing ? [...existing.shellCommands] : [];
    if (shellCmd) {
      nextShells.push({ command: shellCmd, atMs: now });
      if (nextShells.length > 80) nextShells.splice(0, nextShells.length - 80);
    }
    toolLedgerByTerminal.set(termId, {
      sessionKey,
      terminalId: termId,
      workspaceId: event.workspaceId ?? existing?.workspaceId ?? null,
      agent: event.agent || existing?.agent || "agent",
      startedAtMs: existing?.startedAtMs ?? now,
      lastActiveMs: now,
      editedFilePaths: nextEdited,
      shellCommands: nextShells,
    });
    void persistToolLedger();
  });

  // Auto-follow focused workspace & worktree lifecycle changes
  orca.events.on("workspace.changed", async () => {
    await refreshAndNotifyPanels("workspace");
  });

  orca.events.on("workspace.created", async () => {
    await refreshAndNotifyPanels("workspace");
  });

  orca.events.on("workspace.removed", async () => {
    await refreshAndNotifyPanels("workspace");
  });

  // Auto-refresh status bar & open panel when an agent finishes a turn
  orca.events.on("agent.status.changed", async (payload) => {
    const key = payload.terminalId || payload.paneKey;
    const prev = lastAgentStateByKey.get(key);
    lastAgentStateByKey.set(key, payload.state);
    if (
      payload.state === "done" ||
      payload.state === "waiting" ||
      payload.state === "blocked"
    ) {
      if (!prev || prev === "working" || prev !== payload.state) {
        await refreshAndNotifyPanels("agent-turn-done");
      }
    }
  });

  // Commands & Keybindings
  orca.commands.register("mrd.refresh", async () => {
    const scan = await refreshAndNotifyPanels("command-refresh");
    if (scan.noWorkspace) {
      return "No local workspace is currently focused.";
    }
    return `${scan.workspaceName}: ${scan.dirtyRepoCount} repo(s), ${scan.files.length} changed file(s), ${scan.draftCount} draft comment(s).`;
  });

  orca.commands.register("mrd.sendReview", async () => {
    const scan = await buildOrcaScan({ scope: "smart" });
    if (scan.noWorkspace || !scan.cwd) {
      return "No active local workspace.";
    }
    const targetTerminalId = scan.defaultTerminalId;
    if (!targetTerminalId) {
      return "No terminal found in the active workspace.";
    }
    const dataDir = resolveDataDir();
    const drafts = await loadWorkspaceDrafts(dataDir, scan.cwd);
    const built = formatMultiRepoReviewPrompt({
      drafts,
      liveFiles: scan.files,
      includeViewedSummary: true,
    });
    if (!built.prompt) {
      return "No review comments to send.";
    }
    await orca.host.call("terminal.sendText", {
      terminalId: targetTerminalId,
      text: built.prompt,
      enter: true,
    });
    await orca.host.call("terminal.focus", { terminalId: targetTerminalId }).catch(() => null);
    await archiveAndClearSentDrafts(dataDir, scan.cwd, built.prompt, drafts);
    await refreshAndNotifyPanels("draft-sent");
    await orca.host
      .call("notifications.show", {
        title: "Multi-Repo Diff",
        body: `Sent ${built.actionableCount} review comment(s) to terminal.`,
      })
      .catch(() => null);
    return `Sent ${built.actionableCount} review comment(s) to terminal ${targetTerminalId}.`;
  });

  // Panel RPC Handlers
  orca.panels.handle("mrd.scan", async (input) => buildOrcaScan(input));

  orca.panels.handle("mrd.hunks", async ({ cwd, pathKey, scope = "smart", sessionId, forceLarge = false }) => {
    const dataDir = resolveDataDir();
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
      return cleanJson({ ...res, hunks: cov.hunks, uncoveredLines: cov.uncoveredLines });
    }
    return cleanJson({ ...res, uncoveredLines: [] });
  });

  orca.panels.handle(
    "mrd.context",
    async ({ cwd, pathKey, side, startLine, endLine, scope = "smart", sessionId }) => {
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

  orca.panels.handle("mrd.save", async ({ cwd, scope = "smart", sessionId, generalComment, files }) => {
    const dataDir = resolveDataDir();
    const current = await loadWorkspaceDrafts(dataDir, cwd);
    const saved = await saveWorkspaceDrafts(dataDir, cwd, {
      ...current,
      generalComment,
      files: sanitizeFileProgressMap(files),
    });
    const scanData = await getCachedOrLiveScan(cwd, scope, sessionId, [], false);
    const draftCount = countDraftComments(saved);
    const scanOut = await buildOrcaScan({ cwd, scope, sessionId });
    void updateStatusBarFromScan(scanOut);
    return {
      generalComment: saved.generalComment,
      progress: annotateDraftDrift(saved, scanData.files),
      draftCount,
      hasLastSent: Boolean(saved.lastSentBatch),
      updatedAt: saved.updatedAt,
    };
  });

  orca.panels.handle(
    "mrd.prompt",
    async ({ cwd, scope = "smart", sessionId, includeViewedSummary = true, markAsSent = false }) => {
      const dataDir = resolveDataDir();
      const [scanData, drafts] = await Promise.all([
        getCachedOrLiveScan(cwd, scope, sessionId, [], false),
        loadWorkspaceDrafts(dataDir, cwd),
      ]);
      const built = formatMultiRepoReviewPrompt({
        drafts,
        liveFiles: scanData.files,
        includeViewedSummary,
      });
      if (markAsSent && built.prompt) {
        await archiveAndClearSentDrafts(dataDir, cwd, built.prompt, drafts);
      }
      return built;
    },
  );

  orca.panels.handle("mrd.restore", async ({ cwd, scope = "smart", sessionId }) => {
    const dataDir = resolveDataDir();
    const restored = await restoreLastSentDrafts(dataDir, cwd);
    const scanData = await getCachedOrLiveScan(cwd, scope, sessionId, [], false);
    const scanOut = await buildOrcaScan({ cwd, scope, sessionId });
    void updateStatusBarFromScan(scanOut);
    return {
      generalComment: restored.generalComment,
      progress: annotateDraftDrift(restored, scanData.files),
      draftCount: countDraftComments(restored),
      hasLastSent: Boolean(restored.lastSentBatch),
    };
  });

  orca.panels.handle("mrd.stage", async ({ cwd, pathKeys, sessionId }) => {
    const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
    clearRuntimeCaches();
    const res = await stageMultiRepoFiles({ rootCwd: cwd, pathKeys, extraRepoPaths });
    void buildOrcaScan({ cwd, sessionId, forceRefresh: true });
    return res;
  });

  orca.panels.handle("mrd.discard", async ({ cwd, pathKey, sessionId }) => {
    const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
    clearRuntimeCaches();
    const res = await discardMultiRepoFile({ rootCwd: cwd, pathKey, extraRepoPaths });
    void buildOrcaScan({ cwd, sessionId, forceRefresh: true });
    return res;
  });

  orca.panels.handle(
    "mrd.hunk",
    async ({ cwd, pathKey, mode, hunkIndex, oldStart, newStart, sessionId }) => {
      const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
      clearRuntimeCaches();
      const res = await applyMultiRepoHunk({
        rootCwd: cwd,
        pathKey,
        mode,
        hunkIndex,
        oldStart,
        newStart,
        extraRepoPaths,
      });
      void buildOrcaScan({ cwd, sessionId, forceRefresh: true });
      return res;
    },
  );

  orca.panels.handle(
    "mrd.stamp",
    async ({
      cwd,
      workspaceId,
      scope = "smart",
      sessionId,
      targetType,
      targetKey,
      kind,
      status,
      fileHash,
      note,
    }) => {
      const dataDir = resolveDataDir();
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
      return buildOrcaScan({ cwd, workspaceId, scope, sessionId, forceRefresh: true });
    },
  );

  orca.panels.handle("mrd.lang", async ({ lang }) => {
    const dataDir = resolveDataDir();
    const saved = await saveUiLocale(dataDir, lang);
    return { lang: saved };
  });

  orca.panels.handle("mrd.vermode", async ({ mode }) => {
    const dataDir = resolveDataDir();
    const saved = await saveVerificationMode(dataDir, mode);
    clearRuntimeCaches();
    return { mode: saved };
  });

  orca.panels.handle("mrd.openFile", async ({ cwd, workspaceId, pathKey, sessionId }) => {
    const parsed = parsePathKey(pathKey);
    if (!parsed) {
      return { opened: false, error: "Invalid pathKey" };
    }
    const extraRepoPaths = await getExtraRepoPaths(cwd, sessionId);
    const repos = await discoverRepositories(cwd, { extraRepoPaths });
    const repo = repos.find((r) => r.repoKey === parsed.repoKey);
    if (!repo) {
      return { opened: false, error: `Repository not found: ${parsed.repoKey}` };
    }

    const wsListRes = await orca.host
      .call("workspace.list")
      .catch(() => ({ workspaces: [], truncated: false }));
    const workspaces = wsListRes.workspaces ?? [];

    const entryAbs = join(repo.entryPath, parsed.path);
    const realAbs = join(repo.realPath, parsed.path);

    // 1. Check active workspace first (works for root repo, sub-repos, and symlinked repos inside cwd)
    const primaryWs =
      (workspaceId ? workspaces.find((w) => w.id === workspaceId) : undefined) ??
      workspaces.find((w) => w.path === cwd);

    if (primaryWs) {
      for (const candidateAbs of [entryAbs, realAbs]) {
        const rel = relative(primaryWs.path, candidateAbs);
        if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
          const normalizedRel = rel.replaceAll("\\", "/");
          await orca.host.call("editor.open", {
            workspaceId: primaryWs.id,
            path: normalizedRel,
          });
          return { opened: true, workspaceId: primaryWs.id, path: normalizedRel, error: null };
        }
      }
    }

    // 2. Check if an external worktree itself is registered as an Orca workspace
    for (const ws of workspaces) {
      if (!isLocalWorkspaceRow(ws)) continue;
      for (const candidateAbs of [realAbs, entryAbs]) {
        const rel = relative(ws.path, candidateAbs);
        if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
          const normalizedRel = rel.replaceAll("\\", "/");
          await orca.host.call("workspace.open", { workspaceId: ws.id });
          await orca.host.call("editor.open", { workspaceId: ws.id, path: normalizedRel });
          return { opened: true, workspaceId: ws.id, path: normalizedRel, error: null };
        }
      }
    }

    return {
      opened: false,
      error: "File belongs to an external worktree not registered in Orca workspaces",
    };
  });

  orca.panels.handle(
    "mrd.sendTerminal",
    async ({
      cwd,
      scope = "smart",
      sessionId,
      terminalId,
      enter,
      includeViewedSummary = true,
    }) => {
      const dataDir = resolveDataDir();
      const [scanData, drafts, target] = await Promise.all([
        getCachedOrLiveScan(cwd, scope, sessionId, [], false),
        loadWorkspaceDrafts(dataDir, cwd),
        resolveWorkspaceTarget({ cwd }),
      ]);

      const built = formatMultiRepoReviewPrompt({
        drafts,
        liveFiles: scanData.files,
        includeViewedSummary,
      });
      if (!built.prompt) {
        return {
          ok: false,
          terminalId: null,
          prompt: "",
          actionableCount: 0,
          driftedCount: built.driftedCount,
          enter,
          error: "No review comments to send.",
        };
      }

      const resolvedTermId = terminalId?.trim() || pickBestTerminalId(target.terminals);
      if (!resolvedTermId) {
        return {
          ok: false,
          terminalId: null,
          prompt: built.prompt,
          actionableCount: built.actionableCount,
          driftedCount: built.driftedCount,
          enter,
          error: "No active terminal found in the focused Orca workspace.",
        };
      }

      await orca.host.call("terminal.sendText", {
        terminalId: resolvedTermId,
        text: built.prompt,
        enter,
      });
      await orca.host.call("terminal.focus", { terminalId: resolvedTermId }).catch(() => null);

      if (enter) {
        await archiveAndClearSentDrafts(dataDir, cwd, built.prompt, drafts);
        const refreshed = await buildOrcaScan({ cwd, scope, sessionId, forceRefresh: false });
        void updateStatusBarFromScan(refreshed);
      }

      return {
        ok: true,
        terminalId: resolvedTermId,
        prompt: built.prompt,
        actionableCount: built.actionableCount,
        driftedCount: built.driftedCount,
        enter,
        error: null,
      };
    },
  );
}

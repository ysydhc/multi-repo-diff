import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  openExternalUrl,
  useComposers,
  usePaseo,
  useRpc,
  useWorkspace,
  useWorkspaceLayout,
  type PluginWorkspaceLayoutState,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import {
  mrdApplyHunkRpc,
  mrdBuildPromptRpc,
  mrdClearDraftsRpc,
  mrdContextRpc,
  mrdDiscardRpc,
  mrdHunksRpc,
  mrdLangRpc,
  mrdRestoreLastSentRpc,
  mrdSaveDraftRpc,
  mrdScanRpc,
  mrdStageRpc,
  mrdStampRpc,
  mrdVerModeRpc,
  type AnnotatedFileProgress,
  type DeviceChannelKind,
  type DiffHunk,
  type DiffLine,
  type DiffScope,
  type DiscoveredRepo,
  type FileProgressInput,
  type RecentSessionOption,
  type RepoDiffFile,
  type RepoVerificationSummary,
  type VerificationDisplayMode,
  type VerificationLevel,
} from "../shared/rpc";
import {
  buildHunkHighlightedSpans,
  type StyledCodeSpan,
  type SyntaxKind,
} from "./highlight";
import {
  DEFAULT_UI_LOCALE,
  DEFAULT_VERIFICATION_MODE,
  getUiMessages,
  isActiveVerificationStatus,
  normalizeUiLocale,
  normalizeVerificationMode,
  type UiLocale,
} from "./i18n";
import {
  buildSidebarSections,
  computeScopedRepoVerifications,
  type SidebarTreeMode,
  type TreeFileLeaf,
  type TreeFolderNode,
  type TreeGroupSection,
} from "./tree";

const CYBER_MAGENTA = "#FF2E97";
const CYBER_VIOLET = "#8B5CF6";
const CYBER_COLORS = {
  surface0: "#070B14",
  surface1: "#0D1322",
  surface2: "#131C31",
  border: "#1E2E4E",
  foreground: "#E4F2FF",
  foregroundMuted: "#7D9BB8",
  accent: "#00F0FF",
  accentForeground: "#061018",
  statusSuccess: "#00FF9C",
  statusWarning: "#FFC857",
  statusDanger: "#FF3864",
};

function withAlpha(hex: string, alpha: number): string {
  const clean = hex.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const byte = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `${clean}${byte}`;
}

function toInputMap(
  annotated: Record<string, AnnotatedFileProgress>,
): Record<string, FileProgressInput> {
  const next: Record<string, FileProgressInput> = {};
  for (const [k, val] of Object.entries(annotated)) {
    next[k] = {
      status: val.status,
      ...(val.fileComment ? { fileComment: val.fileComment } : {}),
      lineComments: val.lineComments.map(({ drifted: _d, ...rest }) => rest),
    };
  }
  return next;
}

interface AgentTarget {
  id: string;
  title: string;
  provider: string;
  status?: string;
  sessionId?: string;
}

interface SentBatchItem {
  id: string;
  sentAt: string;
  prompt: string;
  commentCount: number;
  targetAgentId?: string;
  targetAgentTitle?: string;
  targetSessionId?: string;
}

type TargetResolutionKind =
  | "pinned"
  | "pinned_missing"
  | "matched_one"
  | "matched_multi"
  | "auto_tab"
  | "fallback_one"
  | "none";

function agentMatchesSessionId(ag: AgentTarget, rawSid: string): boolean {
  if (!rawSid) return false;
  if (ag.id === rawSid || ag.sessionId === rawSid) return true;
  const norm = (s: string) => s.replace(/^(?:agy|paseo):/i, "");
  return norm(ag.id) === norm(rawSid) || (ag.sessionId ? norm(ag.sessionId) === norm(rawSid) : false);
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function extractClientSessionFromPaseoAgent(a: Record<string, unknown>): string | undefined {
  const runtimeInfo =
    a.runtimeInfo && typeof a.runtimeInfo === "object"
      ? (a.runtimeInfo as Record<string, unknown>)
      : null;
  const persistence =
    a.persistence && typeof a.persistence === "object"
      ? (a.persistence as Record<string, unknown>)
      : null;
  const meta =
    persistence?.metadata && typeof persistence.metadata === "object"
      ? (persistence.metadata as Record<string, unknown>)
      : null;
  const ppp =
    meta?.pluginProviderPersistence && typeof meta.pluginProviderPersistence === "object"
      ? (meta.pluginProviderPersistence as Record<string, unknown>)
      : null;
  const pppData =
    ppp?.data && typeof ppp.data === "object" ? (ppp.data as Record<string, unknown>) : null;

  for (const cand of [pppData?.sessionId, runtimeInfo?.sessionId, persistence?.sessionId]) {
    if (typeof cand !== "string" || !cand.trim()) continue;
    const s = cand.trim();
    if (s.startsWith("plugin:")) {
      try {
        const parsed = JSON.parse(s.slice("plugin:".length)) as {
          data?: { sessionId?: unknown };
          sessionId?: unknown;
        };
        const inner = parsed?.data?.sessionId ?? parsed?.sessionId;
        if (typeof inner === "string" && inner.trim()) {
          return `agy:${inner.trim().replace(/^agy:/i, "")}`;
        }
      } catch {
        // ignore malformed plugin persistence envelope
      }
    }
  }
  return typeof a.id === "string" && a.id ? a.id : undefined;
}

function isClientNoiseAgent(a: Record<string, unknown>): boolean {
  if (a.background === true || Boolean(a.archivedAt)) return true;
  const title = typeof a.title === "string" ? a.title.trim() : "";
  if (title.startsWith("观测台分析") || title.startsWith("[btw]")) return true;
  const labels =
    a.labels && typeof a.labels === "object" ? (a.labels as Record<string, unknown>) : null;
  if (labels) {
    for (const [rawKey, rawVal] of Object.entries(labels)) {
      const k = rawKey.replace(/^['"]+|['"]+$/g, "");
      if (
        (k === "observatory.role" ||
          k === "observatory.job" ||
          k === "btw" ||
          k === "paseo.schedule-id" ||
          k === "paseo.schedule-run") &&
        Boolean(rawVal)
      ) {
        return true;
      }
    }
  }
  return false;
}

function pickFocusedAgentIdFromLayout(
  state: PluginWorkspaceLayoutState | null | undefined,
  selfTabId: string,
): string {
  if (!state) return "";
  const tabsById = new Map(state.tabs.map((t) => [t.id, t]));
  const readTabAgentId = (tabId: string | null | undefined): string => {
    if (!tabId || tabId === selfTabId) return "";
    const t = tabsById.get(tabId);
    const aid = t?.params?.agentId;
    return typeof aid === "string" && aid.trim() ? aid.trim() : "";
  };

  const fromFocused = readTabAgentId(state.focusedTabId);
  if (fromFocused) return fromFocused;

  for (const pane of state.panes) {
    if (pane.kind !== "main") continue;
    const fromMainPane = readTabAgentId(pane.activeTabId);
    if (fromMainPane) return fromMainPane;
  }

  for (const t of state.tabs) {
    const anyOpen = readTabAgentId(t.id);
    if (anyOpen) return anyOpen;
  }
  return "";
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

function isDarkHex(hex: string): boolean {
  const clean = hex.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(clean)) return true;
  const r = Number.parseInt(clean.slice(1, 3), 16);
  const g = Number.parseInt(clean.slice(3, 5), 16);
  const b = Number.parseInt(clean.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 136;
}

function pairHunkLinesForSplit(
  lines: readonly DiffLine[],
): Array<{ left: DiffLine | null; leftIdx: number; right: DiffLine | null; rightIdx: number }> {
  const rows: Array<{
    left: DiffLine | null;
    leftIdx: number;
    right: DiffLine | null;
    rightIdx: number;
  }> = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i]!;
    if (cur.type !== "del" && cur.type !== "add") {
      rows.push({ left: cur, leftIdx: i, right: cur, rightIdx: i });
      i++;
      continue;
    }
    const dels: Array<{ ln: DiffLine; idx: number }> = [];
    const adds: Array<{ ln: DiffLine; idx: number }> = [];
    while (i < lines.length && lines[i]!.type === "del") {
      dels.push({ ln: lines[i]!, idx: i });
      i++;
    }
    while (i < lines.length && lines[i]!.type === "add") {
      adds.push({ ln: lines[i]!, idx: i });
      i++;
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({
        left: dels[k]?.ln ?? null,
        leftIdx: dels[k]?.idx ?? -1,
        right: adds[k]?.ln ?? null,
        rightIdx: adds[k]?.idx ?? -1,
      });
    }
  }
  return rows;
}

export interface MrdPanelParams {
  readonly scope?: DiffScope;
  readonly sessionMode?: "session" | "all";
  readonly agentId?: string;
  readonly pathKey?: string;
}

export function MultiRepoDiffPanel({
  theme,
  layout,
  workspaceId,
  params,
  revision,
  tab,
}: PluginWorkspacePanelProps<MrdPanelParams>) {
  const paseo = usePaseo();
  const paseoRef = useRef(paseo);
  paseoRef.current = paseo;
  const workspace = useWorkspace(
    workspaceId,
    ({ name, directory, status, indicator, diffStat }) => ({
      name,
      directory,
      status,
      indicator,
      diffAdd: diffStat?.additions ?? -1,
      diffDel: diffStat?.deletions ?? -1,
    }),
    (a, b) =>
      a?.name === b?.name &&
      a?.directory === b?.directory &&
      a?.status === b?.status &&
      a?.indicator === b?.indicator &&
      a?.diffAdd === b?.diffAdd &&
      a?.diffDel === b?.diffDel,
  );
  const cwd = workspace?.directory ?? null;
  const { id: selfTabId, setTitle, setModified } = tab;
  const wsLayout = useWorkspaceLayout(workspaceId);
  const layoutFocusedAgentId = useWorkspaceLayout(workspaceId, (st) =>
    pickFocusedAgentIdFromLayout(st, selfTabId),
  );
  const lastLayoutAgentIdRef = useRef<string>("");
  if (layoutFocusedAgentId) {
    lastLayoutAgentIdRef.current = layoutFocusedAgentId;
  }
  const autoTabAgentId = layoutFocusedAgentId || lastLayoutAgentIdRef.current;

  const scanRpc = useRpc(mrdScanRpc);
  const scanRpcRef = useRef(scanRpc);
  scanRpcRef.current = scanRpc;
  const hunksRpc = useRpc(mrdHunksRpc);
  const hunksRpcRef = useRef(hunksRpc);
  hunksRpcRef.current = hunksRpc;
  const contextRpc = useRpc(mrdContextRpc);
  const saveDraftRpc = useRpc(mrdSaveDraftRpc);
  const buildPromptRpc = useRpc(mrdBuildPromptRpc);
  const clearDraftsRpc = useRpc(mrdClearDraftsRpc);
  const restoreRpc = useRpc(mrdRestoreLastSentRpc);
  const stageRpc = useRpc(mrdStageRpc);
  const discardRpc = useRpc(mrdDiscardRpc);
  const applyHunkRpc = useRpc(mrdApplyHunkRpc);
  const stampRpc = useRpc(mrdStampRpc);
  const langRpc = useRpc(mrdLangRpc);
  const verModeRpc = useRpc(mrdVerModeRpc);

  const [lang, setLang] = useState<UiLocale>(DEFAULT_UI_LOCALE);
  const [cyberMode, setCyberMode] = useState<boolean>(true);
  const userPickedLangRef = useRef(false);
  const langRef = useRef<UiLocale>(lang);
  langRef.current = lang;
  const [verificationMode, setVerificationMode] = useState<VerificationDisplayMode>(
    DEFAULT_VERIFICATION_MODE,
  );
  const userPickedVerModeRef = useRef(false);
  const t = useMemo(() => getUiMessages(lang), [lang]);

  const [scope, setScope] = useState<DiffScope>(params?.scope ?? "smart");
  const [sessionMode, setSessionMode] = useState<"session" | "all">(
    params?.sessionMode ?? "session",
  );
  const [pinnedSessionId, setPinnedSessionId] = useState<string>(params?.agentId ?? "");
  const [resolvedSessionId, setResolvedSessionId] = useState<string>("");
  const [recentSessions, setRecentSessions] = useState<RecentSessionOption[]>([]);
  const [sessionDropdownOpen, setSessionDropdownOpen] = useState<boolean>(false);
  const [repoDropdownOpen, setRepoDropdownOpen] = useState<boolean>(false);
  const [activeSessionInfo, setActiveSessionInfo] = useState<{
    id?: string;
  }>({});
  const initializedRootRef = useRef<string>("");
  const [repos, setRepos] = useState<DiscoveredRepo[]>([]);
  const [repoVerifications, setRepoVerifications] = useState<
    Record<string, RepoVerificationSummary>
  >({});
  const [files, setFiles] = useState<RepoDiffFile[]>([]);
  const [repoFilter, setRepoFilter] = useState<string>("ALL");
  const [treeMode, setTreeMode] = useState<SidebarTreeMode>("tree");
  const treeModeRef = useRef<SidebarTreeMode>(treeMode);
  treeModeRef.current = treeMode;
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [hideViewed, setHideViewed] = useState<boolean>(false);
  const [onlyUnverified, setOnlyUnverified] = useState<boolean>(false);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selectedKeyRef = useRef<string | null>(selectedKey);
  selectedKeyRef.current = selectedKey;
  const [generalComment, setGeneralComment] = useState<string>("");
  const [progress, setProgress] = useState<Record<string, AnnotatedFileProgress>>({});
  const [draftCount, setDraftCount] = useState<number>(0);
  const [hasLastSent, setHasLastSent] = useState<boolean>(false);
  const [sentHistory, setSentHistory] = useState<SentBatchItem[]>([]);
  const [drawerTab, setDrawerTab] = useState<"send" | "comments" | "history">("send");
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [confirmDeleteBatch, setConfirmDeleteBatch] = useState<boolean>(false);
  const [deletingBatch, setDeletingBatch] = useState<boolean>(false);
  const [editingItemKey, setEditingItemKey] = useState<string | null>(null);
  const [editingItemText, setEditingItemText] = useState<string>("");
  const [loadingScan, setLoadingScan] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [hunks, setHunks] = useState<DiffHunk[]>([]);
  const [uncoveredLines, setUncoveredLines] = useState<number[]>([]);
  const [hunkStatus, setHunkStatus] = useState<"ok" | "binary" | "too_large" | "missing" | "loading">("loading");
  const [totalChangedLines, setTotalChangedLines] = useState<number>(0);
  const [currentFileHash, setCurrentFileHash] = useState<string>("");

  const [activeAnchor, setActiveAnchor] = useState<{
    side: "old" | "new";
    originLine: number;
    startLine: number;
    endLine: number;
    snippet: string;
  } | null>(null);
  const activeAnchorRef = useRef(activeAnchor);
  activeAnchorRef.current = activeAnchor;
  const [draftText, setDraftText] = useState<string>("");
  const [fileNoteOpen, setFileNoteOpen] = useState<boolean>(false);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState<boolean>(false);
  const [moreActionsOpen, setMoreActionsOpen] = useState<boolean>(false);

  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [containerHeight, setContainerHeight] = useState<number>(0);
  const [drawerHeight, setDrawerHeight] = useState<number>(380);
  const [drawerExpanded, setDrawerExpanded] = useState<boolean>(false);
  const dragStartRef = useRef<{ y: number; height: number } | null>(null);
  const isNarrowPane = layout.compact || (containerWidth > 0 && containerWidth < 580);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [viewMode, setViewMode] = useState<"unified" | "split">("unified");
  const effectiveViewMode: "unified" | "split" =
    isNarrowPane || (containerWidth > 0 && containerWidth < 760 && sidebarOpen)
      ? "unified"
      : viewMode;

  const [mobileView, setMobileView] = useState<"files" | "diff" | "send">("files");
  const [sendOpen, setSendOpen] = useState<boolean>(false);
  const [agents, setAgents] = useState<AgentTarget[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("new");
  const [agentPickerOpen, setAgentPickerOpen] = useState<boolean>(false);
  const [batchMatchedAgentIds, setBatchMatchedAgentIds] = useState<string[]>([]);
  const [sessionAgentIdMap, setSessionAgentIdMap] = useState<Record<string, string>>({});
  const [targetStatus, setTargetStatus] = useState<TargetResolutionKind>("none");
  const [deliveryMode, setDeliveryMode] = useState<"queue" | "interrupt">("queue");
  const [previewPrompt, setPreviewPrompt] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [confirmDiscardKey, setConfirmDiscardKey] = useState<string | null>(null);
  const [confirmDiscardHunkKey, setConfirmDiscardHunkKey] = useState<string | null>(null);
  const scanSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const hunkSeqRef = useRef(0);
  const prevAutoTriggerRef = useRef<{
    cwd: string;
    scope: DiffScope;
    sessionTarget: string;
  } | null>(null);
  const draftDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDraftPayloadRef = useRef<{
    general: string;
    files: Record<string, FileProgressInput>;
  } | null>(null);

  useEffect(() => {
    if (params?.scope) setScope(params.scope);
    if (params?.sessionMode) setSessionMode(params.sessionMode);
    if (params?.agentId) setPinnedSessionId(params.agentId);
    if (params?.pathKey) setSelectedKey(params.pathKey);
  }, [params?.agentId, params?.pathKey, params?.scope, params?.sessionMode, revision]);

  useEffect(() => {
    setTitle(draftCount > 0 ? `${t.appTitle} (${draftCount})` : t.appTitle);
  }, [draftCount, setTitle, t.appTitle]);

  useEffect(() => {
    if (typeof setModified === "function") {
      setModified(Boolean(activeAnchor && draftText.trim()));
    }
  }, [activeAnchor, draftText, setModified]);

  const handleSwitchLang = useCallback(
    async (next: UiLocale) => {
      if (next === lang) return;
      userPickedLangRef.current = true;
      setLang(next);
      await langRpc({ lang: next });
    },
    [lang, langRpc],
  );

  const effectiveSessionTarget = pinnedSessionId || autoTabAgentId || "";

  const loadFileHunksRef = useRef<(pathKey: string, forceLarge?: boolean) => Promise<void>>(
    async () => {},
  );

  const refreshAll = useCallback(
    async (nextScope?: DiffScope, overrideSessionId?: string, forceRefresh = true) => {
      if (!cwd) return;
      const seq = ++scanSeqRef.current;
      const targetScope = nextScope ?? scope;
      const prevSelectedKey = selectedKeyRef.current;
      setLoadingScan(true);
      try {
        let sessId: string | undefined =
          overrideSessionId !== undefined
            ? overrideSessionId || undefined
            : effectiveSessionTarget || undefined;
        if (!sessId) {
          try {
            const listed = await paseoRef.current.agents.list();
            const wsAgents = listed.entries
              .map(({ agent }) => agent as Record<string, unknown>)
              .filter((a) => a.workspaceId === workspaceId && !isClientNoiseAgent(a));
            wsAgents.sort((a, b) => {
              const aRun = a.status === "running" ? 1 : 0;
              const bRun = b.status === "running" ? 1 : 0;
              if (aRun !== bRun) return bRun - aRun;
              return getAgentActivityMs(b) - getAgentActivityMs(a);
            });
            const pick = wsAgents[0];
            if (pick) {
              sessId = extractClientSessionFromPaseoAgent(pick);
            }
          } catch {
            // ignore if host has no active agents
          }
        }
        if (seq !== scanSeqRef.current) return;
        setActiveSessionInfo({ id: sessId });

        const res = await scanRpcRef.current({
          cwd,
          workspaceId,
          scope: targetScope,
          forceRefresh,
          ...(sessId ? { sessionId: sessId } : {}),
        });
        if (seq !== scanSeqRef.current) return;
        if (res.lang && !userPickedLangRef.current) {
          setLang(normalizeUiLocale(res.lang));
        }
        if (res.verificationMode && !userPickedVerModeRef.current) {
          setVerificationMode(normalizeVerificationMode(res.verificationMode));
        }
        if (res.sessionId) {
          setResolvedSessionId(res.sessionId);
        }
        setRecentSessions(res.recentSessions ?? []);
        setRepos(res.repos);
        setRepoVerifications(res.repoVerifications ?? {});
        setFiles(res.files);
        setGeneralComment(res.generalComment);
        setProgress(res.progress);
        setDraftCount(res.draftCount);
        setHasLastSent(res.hasLastSent);
        setSentHistory(res.sentHistory ?? []);
        setScanError(res.error);

        if (initializedRootRef.current !== cwd) {
          initializedRootRef.current = cwd;
          const defaults = buildSidebarSections({
            files: res.files,
            progress: res.progress,
            repoVerifications: res.repoVerifications ?? {},
            mode: treeModeRef.current,
            lang: res.lang ? normalizeUiLocale(res.lang) : langRef.current,
          });
          const nextCollapsed = new Set<string>();
          for (const sec of defaults.sections) {
            if (sec.defaultCollapsed) nextCollapsed.add(sec.id);
          }
          setCollapsedIds(nextCollapsed);
        }

        if (
          forceRefresh &&
          prevSelectedKey &&
          prevSelectedKey === selectedKeyRef.current &&
          !activeAnchorRef.current &&
          res.files.some((f) => f.pathKey === prevSelectedKey)
        ) {
          void loadFileHunksRef.current(prevSelectedKey, false);
        }
      } catch (err) {
        if (seq === scanSeqRef.current) {
          setScanError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (seq === scanSeqRef.current) {
          setLoadingScan(false);
        }
      }
    },
    [cwd, effectiveSessionTarget, scope, workspaceId],
  );

  useEffect(() => {
    if (!cwd) return;
    const prev = prevAutoTriggerRef.current;
    const needHardScan = !prev || prev.cwd !== cwd || prev.scope !== scope;
    prevAutoTriggerRef.current = {
      cwd,
      scope,
      sessionTarget: effectiveSessionTarget,
    };
    void refreshAll(scope, effectiveSessionTarget || undefined, needHardScan);
  }, [cwd, effectiveSessionTarget, refreshAll, scope]);

  const prevLiveWsStateRef = useRef<{
    cwd: string;
    status?: string;
    indicator?: string;
    diffAdd: number;
    diffDel: number;
  } | null>(null);

  useEffect(() => {
    if (!cwd || !workspace) return;
    const cur = {
      cwd,
      status: workspace.status,
      indicator: workspace.indicator,
      diffAdd: workspace.diffAdd,
      diffDel: workspace.diffDel,
    };
    const prev = prevLiveWsStateRef.current;
    prevLiveWsStateRef.current = cur;
    if (!prev || prev.cwd !== cwd) return;

    const turnJustFinished =
      (prev.status === "running" && cur.status !== "running") ||
      (prev.indicator === "running" && cur.indicator !== "running");
    const diffStatChanged = prev.diffAdd !== cur.diffAdd || prev.diffDel !== cur.diffDel;
    if (!turnJustFinished && !diffStatChanged) return;
    if (activeAnchorRef.current) return;

    const timer = setTimeout(() => {
      if (!activeAnchorRef.current) {
        void refreshAll(scope, effectiveSessionTarget || undefined, true);
      }
    }, 360);
    return () => clearTimeout(timer);
  }, [cwd, effectiveSessionTarget, refreshAll, scope, workspace]);

  const rpcSessionHint = resolvedSessionId || effectiveSessionTarget || undefined;
  const rpcSessionHintRef = useRef<string | undefined>(rpcSessionHint);
  rpcSessionHintRef.current = rpcSessionHint;

  const loadFileHunks = useCallback(
    async (pathKey: string, forceLarge = false) => {
      if (!cwd) return;
      const seq = ++hunkSeqRef.current;
      setHunkStatus("loading");
      setHunks([]);
      setUncoveredLines([]);
      setTotalChangedLines(0);
      setCurrentFileHash("");
      setActiveAnchor(null);
      try {
        const hint = rpcSessionHintRef.current;
        const res = await hunksRpcRef.current({
          cwd,
          pathKey,
          scope,
          forceLarge,
          ...(hint ? { sessionId: hint } : {}),
        });
        if (seq !== hunkSeqRef.current) return;
        setHunkStatus(res.status);
        setHunks(res.hunks);
        setUncoveredLines(res.uncoveredLines ?? []);
        setTotalChangedLines(res.totalChangedLines);
        setCurrentFileHash(res.fileHash);
      } catch {
        if (seq !== hunkSeqRef.current) return;
        setHunkStatus("missing");
        setHunks([]);
        setUncoveredLines([]);
      }
    },
    [cwd, scope],
  );
  loadFileHunksRef.current = loadFileHunks;

  const lastAutoReloadRef = useRef<{ pathKey: string; fileHash: string } | null>(null);

  useEffect(() => {
    lastAutoReloadRef.current = null;
    if (selectedKey) {
      void loadFileHunks(selectedKey, false);
    } else {
      setHunks([]);
      setUncoveredLines([]);
      setTotalChangedLines(0);
      setCurrentFileHash("");
      setHunkStatus("ok");
    }
  }, [loadFileHunks, selectedKey]);

  const persistProgress = useCallback(
    async (nextGeneral: string, nextFiles: Record<string, FileProgressInput>) => {
      if (!cwd) return;
      if (draftDebounceTimerRef.current !== null) {
        clearTimeout(draftDebounceTimerRef.current);
        draftDebounceTimerRef.current = null;
      }
      pendingDraftPayloadRef.current = null;
      const seq = ++saveSeqRef.current;
      setGeneralComment(nextGeneral);
      const saved = await saveDraftRpc({
        cwd,
        scope,
        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
        generalComment: nextGeneral,
        files: nextFiles,
      });
      if (seq !== saveSeqRef.current) return;
      setGeneralComment(saved.generalComment);
      setProgress(saved.progress);
      setDraftCount(saved.draftCount);
      setHasLastSent(saved.hasLastSent);
      if (saved.sentHistory) setSentHistory(saved.sentHistory);
    },
    [cwd, rpcSessionHint, saveDraftRpc, scope],
  );

  const scheduleDebouncedPersist = useCallback(
    (nextGeneral: string, nextFiles: Record<string, FileProgressInput>) => {
      pendingDraftPayloadRef.current = { general: nextGeneral, files: nextFiles };
      if (draftDebounceTimerRef.current !== null) {
        clearTimeout(draftDebounceTimerRef.current);
      }
      draftDebounceTimerRef.current = setTimeout(() => {
        draftDebounceTimerRef.current = null;
        const pending = pendingDraftPayloadRef.current;
        pendingDraftPayloadRef.current = null;
        if (pending) {
          void persistProgress(pending.general, pending.files);
        }
      }, 280);
    },
    [persistProgress],
  );

  const flushPendingDraftSave = useCallback(async () => {
    if (draftDebounceTimerRef.current !== null) {
      clearTimeout(draftDebounceTimerRef.current);
      draftDebounceTimerRef.current = null;
    }
    const pending = pendingDraftPayloadRef.current;
    pendingDraftPayloadRef.current = null;
    if (pending) {
      await persistProgress(pending.general, pending.files);
    }
  }, [persistProgress]);

  const sessionPool = useMemo(() => {
    if (sessionMode === "all") return files;
    return files.filter((f) => Boolean(f.inCurrentSession));
  }, [files, sessionMode]);

  const sessionTotalCount = useMemo(
    () => files.filter((f) => Boolean(f.inCurrentSession)).length,
    [files],
  );

  const visibleFiles = useMemo(() => {
    if (repoFilter === "ALL") return sessionPool;
    const matched = sessionPool.filter((f) => f.repoKey === repoFilter);
    return matched.length === 0 && sessionPool.length > 0 ? sessionPool : matched;
  }, [repoFilter, sessionPool]);

  useEffect(() => {
    if (repoFilter !== "ALL" && sessionPool.length > 0 && !sessionPool.some((f) => f.repoKey === repoFilter)) {
      setRepoFilter("ALL");
    }
  }, [repoFilter, sessionPool]);

  const effectiveRepoVerifications = useMemo(
    () =>
      sessionMode === "session"
        ? computeScopedRepoVerifications(sessionPool, repoVerifications)
        : repoVerifications,
    [repoVerifications, sessionMode, sessionPool],
  );

  const builtSidebar = useMemo(
    () =>
      buildSidebarSections({
        files: visibleFiles,
        progress,
        repoVerifications: effectiveRepoVerifications,
        mode: treeMode,
        lang,
        searchQuery,
        hideViewed,
        onlyUnverified,
      }),
    [
      effectiveRepoVerifications,
      hideViewed,
      lang,
      onlyUnverified,
      progress,
      searchQuery,
      treeMode,
      visibleFiles,
    ],
  );

  useEffect(() => {
    const orderedKeys = builtSidebar.orderedVisibleKeys;
    setSelectedKey((prev) => {
      if (prev && orderedKeys.includes(prev)) return prev;
      return orderedKeys[0] ?? null;
    });
  }, [builtSidebar.orderedVisibleKeys]);

  const toggleCollapsed = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const setAllCollapsed = useCallback(
    (collapse: boolean) => {
      if (!collapse) {
        setCollapsedIds(new Set());
        return;
      }
      const ids = new Set<string>();
      const walk = (nodes: ReadonlyArray<TreeFolderNode | TreeFileLeaf>) => {
        for (const n of nodes) {
          if (n.kind === "folder") {
            ids.add(n.id);
            walk(n.children);
          }
        }
      };
      for (const sec of builtSidebar.sections) {
        ids.add(sec.id);
        walk(sec.nodes);
      }
      setCollapsedIds(ids);
    },
    [builtSidebar.sections],
  );

  const selectedFile = useMemo(() => {
    if (!selectedKey || !builtSidebar.orderedVisibleKeys.includes(selectedKey)) return null;
    return sessionPool.find((f) => f.pathKey === selectedKey) ?? null;
  }, [builtSidebar.orderedVisibleKeys, selectedKey, sessionPool]);

  const selectedFileIndex = useMemo(() => {
    if (!selectedFile) return -1;
    return builtSidebar.orderedVisibleKeys.indexOf(selectedFile.pathKey);
  }, [builtSidebar.orderedVisibleKeys, selectedFile]);

  const stepFile = useCallback(
    (delta: -1 | 1) => {
      const keys = builtSidebar.orderedVisibleKeys;
      if (keys.length === 0) return;
      const curIdx = selectedKey ? keys.indexOf(selectedKey) : -1;
      const nextIdx =
        curIdx < 0
          ? 0
          : Math.max(0, Math.min(keys.length - 1, curIdx + delta));
      const nextKey = keys[nextIdx];
      if (!nextKey || nextKey === selectedKey) return;
      setSelectedKey(nextKey);
      setConfirmDiscardKey(null);
      setMoreActionsOpen(false);
      setFileNoteOpen(false);
      setActiveAnchor(null);
      if (isNarrowPane) setMobileView("diff");
    },
    [builtSidebar.orderedVisibleKeys, isNarrowPane, selectedKey],
  );

  useEffect(() => {
    if (
      !selectedFile ||
      !currentFileHash ||
      !selectedFile.fileHash ||
      selectedFile.fileHash === currentFileHash ||
      hunkStatus === "loading" ||
      activeAnchor
    ) {
      return;
    }
    const last = lastAutoReloadRef.current;
    if (last && last.pathKey === selectedFile.pathKey && last.fileHash === selectedFile.fileHash) {
      return;
    }
    lastAutoReloadRef.current = {
      pathKey: selectedFile.pathKey,
      fileHash: selectedFile.fileHash,
    };
    void loadFileHunks(selectedFile.pathKey, false);
  }, [activeAnchor, currentFileHash, hunkStatus, loadFileHunks, selectedFile]);

  const handleOpenSourceFile = useCallback(() => {
    if (!cwd || !selectedFile) return;
    const repoObj = repos.find((r) => r.repoKey === selectedFile.repoKey);
    const repoEntry = (repoObj?.entryPath ?? cwd).replace(/\/+$/, "");
    const cleanCwd = cwd.replace(/\/+$/, "");
    const absPath = `${repoEntry}/${selectedFile.path}`;
    const relPath =
      repoEntry === cleanCwd
        ? selectedFile.path
        : repoEntry.startsWith(`${cleanCwd}/`)
          ? `${repoEntry.slice(cleanCwd.length + 1)}/${selectedFile.path}`
          : absPath;
    const anchorStart =
      activeAnchor && activeAnchor.side === "new" ? activeAnchor.startLine : undefined;
    const anchorEnd =
      activeAnchor && activeAnchor.side === "new" ? activeAnchor.endLine : undefined;
    const lineStart =
      anchorStart ?? (hunks[0]?.newStart && hunks[0].newStart > 0 ? hunks[0].newStart : 1);
    const lineEnd = anchorEnd && anchorEnd > lineStart ? anchorEnd : undefined;
    try {
      wsLayout.open(
        {
          panelId: "paseo/file",
          params: {
            path: relPath,
            ...(lineStart > 1 || lineEnd ? { lineStart } : {}),
            ...(lineEnd ? { lineEnd } : {}),
          },
        },
        { placement: { type: "focused" } },
      );
    } catch {
      void openExternalUrl(
        `vscode://file/${encodeURI(absPath.replace(/^\/+/, ""))}:${lineStart}:1`,
      );
    }
  }, [activeAnchor, cwd, hunks, repos, selectedFile, wsLayout]);

  const uncovDiffLines = useMemo(() => {
    if (!selectedFile) return [];
    const out: Array<{ line: number; snippet: string }> = [];
    const seen = new Set<number>();
    const uncovSet = new Set(selectedFile.verification?.uncoveredLines ?? uncoveredLines);
    for (const h of hunks) {
      for (const ln of h.lines) {
        if (ln.type === "add" && ln.newLineNumber && !seen.has(ln.newLineNumber)) {
          if (ln.coverage === "uncovered" || uncovSet.has(ln.newLineNumber)) {
            seen.add(ln.newLineNumber);
            out.push({ line: ln.newLineNumber, snippet: ln.content });
          }
        }
      }
    }
    return out;
  }, [hunks, selectedFile, uncoveredLines]);

  const handleToggleStamp = useCallback(
    async (kind: "unit" | "device") => {
      if (!cwd || !selectedFile) return;
      const cur =
        kind === "device"
          ? selectedFile.verification?.deviceStatus
          : selectedFile.verification?.unitStatus;
      const nextStatus = cur === "pass" ? "none" : "pass";
      const res = await stampRpc({
        cwd,
        workspaceId,
        scope,
        ...(activeSessionInfo.id || rpcSessionHint
          ? { sessionId: activeSessionInfo.id || rpcSessionHint }
          : {}),
        targetType: "file",
        targetKey: selectedFile.pathKey,
        kind,
        status: nextStatus,
        fileHash: currentFileHash || selectedFile.fileHash,
      });
      setRepos(res.repos);
      setRepoVerifications(res.repoVerifications ?? {});
      setFiles(res.files);
      setProgress(res.progress);
      setDraftCount(res.draftCount);
      const devKind: DeviceChannelKind | undefined =
        selectedFile.verification?.deviceKind ??
        repoVerifications[selectedFile.repoKey]?.deviceKind;
      setBanner(
        nextStatus === "pass"
          ? t.bannerStampedPass(kind, selectedFile.path, devKind)
          : t.bannerStampedClear(kind, selectedFile.path, devKind),
      );
    },
    [
      activeSessionInfo,
      currentFileHash,
      cwd,
      repoVerifications,
      rpcSessionHint,
      scope,
      selectedFile,
      stampRpc,
      t,
      workspaceId,
    ],
  );

  const handleSwitchVerMode = useCallback(
    async (nextMode: VerificationDisplayMode) => {
      if (nextMode === verificationMode) return;
      userPickedVerModeRef.current = true;
      setVerificationMode(nextMode);
      if (nextMode === "off") {
        setOnlyUnverified(false);
      }
      await verModeRpc({ mode: nextMode });
      await refreshAll(undefined, undefined, true);
    },
    [refreshAll, verModeRpc, verificationMode],
  );

  const hasAnyWorkspaceVerification = useMemo(
    () =>
      Object.values(repoVerifications).some((rv) => Boolean(rv?.hasAnyEvidence)) ||
      files.some(
        (f) =>
          isActiveVerificationStatus(f.verification?.unitStatus) ||
          isActiveVerificationStatus(f.verification?.deviceStatus),
      ),
    [files, repoVerifications],
  );

  const handleCommentUncovered = useCallback(() => {
    if (!selectedFile || uncovDiffLines.length === 0) return;
    const first = uncovDiffLines[0]!;
    const last = uncovDiffLines[uncovDiffLines.length - 1]!;
    const listStr = uncovDiffLines
      .slice(0, 12)
      .map((u) => `L${u.line}`)
      .join(", ");
    const more = Math.max(0, uncovDiffLines.length - 12);
    const map = toInputMap(progress);
    const cur = map[selectedFile.pathKey] ?? { status: "unread", lineComments: [] };
    map[selectedFile.pathKey] = {
      ...cur,
      lineComments: [
        ...cur.lineComments,
        {
          id: `lc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          side: "new",
          startLine: first.line,
          endLine: last.line,
          body: t.uncoveredAutoComment(listStr, more),
          codeSnippet: first.snippet,
          fileHashAtCreation: currentFileHash || selectedFile.fileHash,
          createdAt: new Date().toISOString(),
        },
      ],
    };
    setBanner(t.bannerUncoveredAdded(uncovDiffLines.length));
    void persistProgress(generalComment, map);
  }, [currentFileHash, generalComment, persistProgress, progress, selectedFile, t, uncovDiffLines]);

  const selectedProgress = selectedKey
    ? (progress[selectedKey] ?? { status: "unread" as const, lineComments: [] })
    : { status: "unread" as const, lineComments: [] };

  const updateFileStatus = useCallback(
    (pathKey: string, nextStatus: "unread" | "seen" | "ignored") => {
      const map = toInputMap(progress);
      const cur = map[pathKey] ?? { status: "unread", lineComments: [] };
      map[pathKey] = {
        ...cur,
        status: cur.status === nextStatus ? "unread" : nextStatus,
      };
      void persistProgress(generalComment, map);
    },
    [generalComment, persistProgress, progress],
  );

  const handlePickDiffLine = useCallback(
    (side: "old" | "new", lineNo: number | null, snippet: string, shiftPressed: boolean) => {
      if (!lineNo) return;
      const cur = activeAnchorRef.current;
      if (shiftPressed && cur && cur.side === side) {
        const origin = cur.originLine;
        setActiveAnchor({
          side,
          originLine: origin,
          startLine: Math.min(origin, lineNo),
          endLine: Math.max(origin, lineNo),
          snippet: cur.snippet,
        });
        return;
      }
      setDraftText("");
      setActiveAnchor({
        side,
        originLine: lineNo,
        startLine: lineNo,
        endLine: lineNo,
        snippet,
      });
    },
    [],
  );

  const addLineComment = useCallback(() => {
    if (!selectedKey || !activeAnchor || !draftText.trim()) return;
    const map = toInputMap(progress);
    const cur = map[selectedKey] ?? { status: "unread", lineComments: [] };
    const id = `lc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    map[selectedKey] = {
      ...cur,
      lineComments: [
        ...cur.lineComments,
        {
          id,
          side: activeAnchor.side,
          startLine: activeAnchor.startLine,
          endLine: activeAnchor.endLine,
          body: draftText.trim(),
          codeSnippet: activeAnchor.snippet,
          fileHashAtCreation: currentFileHash || selectedFile?.fileHash,
          createdAt: new Date().toISOString(),
        },
      ],
    };
    setDraftText("");
    setActiveAnchor(null);
    void persistProgress(generalComment, map);
  }, [
    activeAnchor,
    currentFileHash,
    draftText,
    generalComment,
    persistProgress,
    progress,
    selectedFile?.fileHash,
    selectedKey,
  ]);

  useEffect(() => {
    const win =
      typeof globalThis !== "undefined"
        ? ((globalThis as unknown as { window?: EventTarget }).window ?? null)
        : null;
    if (!win || typeof win.addEventListener !== "function") return;
    const onKeyDown = (rawEv: Event) => {
      const ev = rawEv as unknown as {
        key?: string;
        metaKey?: boolean;
        ctrlKey?: boolean;
        altKey?: boolean;
        target?: { tagName?: string; isContentEditable?: boolean } | null;
        preventDefault?: () => void;
      };
      const key = ev.key ?? "";
      if (key === "Escape") {
        setActiveAnchor(null);
        setSessionDropdownOpen(false);
        setRepoDropdownOpen(false);
        setMoreActionsOpen(false);
        setFilterDrawerOpen(false);
        return;
      }
      const tag = (ev.target?.tagName ?? "").toUpperCase();
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        Boolean(ev.target?.isContentEditable)
      ) {
        return;
      }
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (key === "j" || key === "J") {
        ev.preventDefault?.();
        stepFile(1);
      } else if (key === "k" || key === "K") {
        ev.preventDefault?.();
        stepFile(-1);
      } else if ((key === "v" || key === "V") && selectedFile) {
        ev.preventDefault?.();
        updateFileStatus(selectedFile.pathKey, "seen");
      }
    };
    win.addEventListener("keydown", onKeyDown);
    return () => win.removeEventListener("keydown", onKeyDown);
  }, [selectedFile, stepFile, updateFileStatus]);

  const markVisibleViewed = useCallback(() => {
    const keys = builtSidebar.orderedVisibleKeys;
    if (keys.length === 0) return;
    const map = toInputMap(progress);
    for (const k of keys) {
      const cur = map[k] ?? { status: "unread", lineComments: [] };
      map[k] = { ...cur, status: "seen" };
    }
    setBanner(t.bannerMarkedAllViewed(keys.length));
    void persistProgress(generalComment, map);
  }, [builtSidebar.orderedVisibleKeys, generalComment, persistProgress, progress, t]);

  const removeLineComment = useCallback(
    (pathKey: string, commentId: string) => {
      const map = toInputMap(progress);
      const cur = map[pathKey];
      if (!cur) return;
      map[pathKey] = {
        ...cur,
        lineComments: cur.lineComments.filter((c) => c.id !== commentId),
      };
      void persistProgress(generalComment, map);
    },
    [generalComment, persistProgress, progress],
  );

  const editLineComment = useCallback(
    (pathKey: string, commentId: string, nextBody: string) => {
      const trimmed = nextBody.trim();
      if (!trimmed) return;
      const map = toInputMap(progress);
      const cur = map[pathKey];
      if (!cur) return;
      map[pathKey] = {
        ...cur,
        lineComments: cur.lineComments.map((c) =>
          c.id === commentId ? { ...c, body: trimmed } : c,
        ),
      };
      void persistProgress(generalComment, map);
    },
    [generalComment, persistProgress, progress],
  );

  const saveFileComment = useCallback(
    (pathKey: string, note: string) => {
      setProgress((prev) => {
        const cur = prev[pathKey] ?? { status: "unread" as const, lineComments: [] };
        const nextEntry: AnnotatedFileProgress = {
          ...cur,
          ...(note.trim() ? { fileComment: note } : {}),
        };
        if (!note.trim()) delete nextEntry.fileComment;
        return { ...prev, [pathKey]: nextEntry };
      });
      const map = toInputMap(progress);
      const cur = map[pathKey] ?? { status: "unread", lineComments: [] };
      map[pathKey] = {
        ...cur,
        ...(note.trim() ? { fileComment: note } : {}),
      };
      if (!note.trim()) delete map[pathKey]!.fileComment;
      scheduleDebouncedPersist(generalComment, map);
    },
    [generalComment, progress, scheduleDebouncedPersist],
  );

  const handleGeneralCommentChange = useCallback(
    (txt: string) => {
      setGeneralComment(txt);
      scheduleDebouncedPersist(txt, toInputMap(progress));
    },
    [progress, scheduleDebouncedPersist],
  );

  const handleApplyHunk = useCallback(
    async (
      mode: "stage" | "unstage" | "discard",
      hunkIdx: number,
      oldStart: number,
      newStart: number,
    ) => {
      if (!cwd || !selectedFile) return;
      const res = await applyHunkRpc({
        cwd,
        pathKey: selectedFile.pathKey,
        mode,
        hunkIndex: hunkIdx,
        oldStart,
        newStart,
        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
      });
      setConfirmDiscardHunkKey(null);
      if (!res.ok) {
        setBanner(res.error ?? "Hunk operation failed");
        return;
      }
      setBanner(
        mode === "stage"
          ? t.bannerHunkStaged(selectedFile.path)
          : mode === "unstage"
            ? t.bannerHunkUnstaged(selectedFile.path)
            : t.bannerHunkDiscarded(selectedFile.path),
      );
      await refreshAll(scope, effectiveSessionTarget || undefined, true);
    },
    [
      applyHunkRpc,
      cwd,
      effectiveSessionTarget,
      refreshAll,
      rpcSessionHint,
      scope,
      selectedFile,
      t,
    ],
  );

  const expandBeforeHunk = useCallback(
    async (hunkIdx: number) => {
      if (!cwd || !selectedKey) return;
      const targetHunk = hunks[hunkIdx];
      if (!targetHunk || targetHunk.newStart <= 1) return;
      const start = Math.max(1, targetHunk.newStart - 20);
      const end = targetHunk.newStart - 1;
      const res = await contextRpc({
        cwd,
        pathKey: selectedKey,
        side: "new",
        startLine: start,
        endLine: end,
        scope,
        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
      });
      if (res.status === "ok" && res.lines.length > 0) {
        setHunks((prev) =>
          prev.map((h, idx) =>
            idx === hunkIdx
              ? {
                  ...h,
                  newStart: start,
                  lines: [...res.lines, ...h.lines],
                }
              : h,
          ),
        );
      }
    },
    [contextRpc, cwd, hunks, rpcSessionHint, scope, selectedKey],
  );

  const targetComposerSelector = useMemo(
    () =>
      selectedAgentId !== "new" && selectedAgentId
        ? ({ agentId: selectedAgentId } as const)
        : ({ focused: true } as const),
    [selectedAgentId],
  );
  const targetComposers = useComposers(targetComposerSelector);
  const focusedComposers = useComposers({ focused: true });
  const liveComposer = targetComposers[0] ?? focusedComposers[0] ?? null;

  const copyBatchMarkdown = useCallback(async () => {
    if (!cwd) return;
    await flushPendingDraftSave();
    const built = await buildPromptRpc({
      cwd,
      scope,
      ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
      includeViewedSummary: true,
      markAsSent: false,
    });
    if (!built.prompt.trim()) {
      setBanner(t.bannerNoComments);
      return;
    }
    try {
      await copyText(built.prompt);
      setBanner(t.bannerCopied(built.actionableCount));
      return;
    } catch {
      // fallback to browser clipboard below
    }
    const nav = (
      globalThis as unknown as {
        navigator?: { clipboard?: { writeText?: (txt: string) => Promise<void> } };
      }
    ).navigator;
    if (typeof nav?.clipboard?.writeText === "function") {
      await nav.clipboard.writeText(built.prompt);
      setBanner(t.bannerCopied(built.actionableCount));
    } else {
      setBanner(t.bannerHostDeclined);
    }
  }, [buildPromptRpc, cwd, flushPendingDraftSave, rpcSessionHint, scope, t]);

  const attachBatchToComposer = useCallback(async () => {
    if (!cwd || !liveComposer) return;
    await flushPendingDraftSave();
    const built = await buildPromptRpc({
      cwd,
      scope,
      ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
      includeViewedSummary: true,
      markAsSent: false,
    });
    if (!built.prompt.trim()) {
      setBanner(t.bannerNoComments);
      return;
    }
    const prefix = liveComposer.prompt.trim() ? "\n\n" : "";
    liveComposer.insertText(`${prefix}${built.prompt}`);
    await liveComposer.focus().catch(() => {});
    setSendOpen(false);
    if (isNarrowPane) setMobileView("diff");
    setBanner(t.bannerAttached(built.actionableCount));
  }, [
    buildPromptRpc,
    cwd,
    flushPendingDraftSave,
    isNarrowPane,
    liveComposer,
    rpcSessionHint,
    scope,
    t,
  ]);

  const openSendPanel = useCallback(async (opts?: { tab?: "send" | "comments" | "history" }) => {
    if (!cwd) return;
    const targetTab = opts?.tab ?? (draftCount > 0 ? "send" : "history");
    setSendOpen(true);
    setDrawerTab(targetTab);
    setConfirmDeleteBatch(false);
    setEditingItemKey(null);
    setAgentPickerOpen(false);
    if (isNarrowPane) setMobileView("send");
    if (targetTab !== "send") return;
    try {
      await flushPendingDraftSave();
      const [built, listed] = await Promise.all([
        buildPromptRpc({
          cwd,
          workspaceId,
          scope,
          ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
          includeViewedSummary: true,
          markAsSent: false,
        }),
        paseo.agents.list(),
      ]);
      setPreviewPrompt(built.prompt);
      if (!built.prompt.trim()) {
        setDrawerTab("history");
      }
      const wsAgents: AgentTarget[] = listed.entries
        .map(({ agent }) => agent)
        .filter(
          (a) =>
            a.workspaceId === workspaceId &&
            !isClientNoiseAgent(a as unknown as Record<string, unknown>),
        )
        .map((a) => ({
          id: a.id,
          title: a.title?.trim() || a.id,
          provider: a.provider,
          status: a.status,
          sessionId: extractClientSessionFromPaseoAgent(a as unknown as Record<string, unknown>),
        }));
      setAgents(wsAgents);

      const sidMap = built.sessionAgentIdMap ?? {};
      setSessionAgentIdMap(sidMap);
      const normSid = (s: string) => s.replace(/^(?:agy|paseo):/i, "");
      const resolveAgentForSid = (sid: string): AgentTarget | undefined => {
        const mappedId = sidMap[sid] ?? sidMap[`agy:${normSid(sid)}`] ?? sidMap[normSid(sid)];
        if (mappedId) {
          const hit = wsAgents.find((ag) => ag.id === mappedId);
          if (hit) return hit;
        }
        return wsAgents.find((ag) => agentMatchesSessionId(ag, sid));
      };

      const matchedSids = built.matchedSessionIds ?? [];
      const batchMatchIds = new Set<string>();
      for (const sid of matchedSids) {
        const hit = resolveAgentForSid(sid);
        if (hit) batchMatchIds.add(hit.id);
      }
      const batchMatches = wsAgents.filter((ag) => batchMatchIds.has(ag.id));
      setBatchMatchedAgentIds(batchMatches.map((ag) => ag.id));

      if (pinnedSessionId) {
        const pinnedMatch = resolveAgentForSid(pinnedSessionId);
        if (pinnedMatch) {
          setSelectedAgentId(pinnedMatch.id);
          setTargetStatus("pinned");
          setAgentPickerOpen(false);
        } else {
          setSelectedAgentId("");
          setTargetStatus("pinned_missing");
          setAgentPickerOpen(true);
        }
      } else if (batchMatches.length === 1) {
        setSelectedAgentId(batchMatches[0]!.id);
        setTargetStatus("matched_one");
        setAgentPickerOpen(false);
      } else if (batchMatches.length > 1) {
        setSelectedAgentId("");
        setTargetStatus("matched_multi");
        setAgentPickerOpen(true);
      } else if (autoTabAgentId && wsAgents.some((a) => a.id === autoTabAgentId)) {
        setSelectedAgentId(autoTabAgentId);
        setTargetStatus("auto_tab");
        setAgentPickerOpen(false);
      } else if (wsAgents.length === 1) {
        setSelectedAgentId(wsAgents[0]!.id);
        setTargetStatus("fallback_one");
        setAgentPickerOpen(false);
      } else {
        setSelectedAgentId("new");
        setTargetStatus("none");
        setAgentPickerOpen(false);
      }
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    }
  }, [
    autoTabAgentId,
    buildPromptRpc,
    cwd,
    draftCount,
    flushPendingDraftSave,
    isNarrowPane,
    paseo.agents,
    pinnedSessionId,
    rpcSessionHint,
    scope,
    workspaceId,
  ]);

  const submitBatchReview = useCallback(async () => {
    if (!cwd || sending) return;
    if (!selectedAgentId) {
      setAgentPickerOpen(true);
      setBanner(t.paseoPickTargetFirst);
      return;
    }
    setSending(true);
    try {
      await flushPendingDraftSave();
      const built = await buildPromptRpc({
        cwd,
        scope,
        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
        includeViewedSummary: true,
        markAsSent: false,
      });
      if (!built.prompt.trim()) {
        setBanner(t.bannerNoComments);
        return;
      }

      let targetAgentId: string | undefined;
      let targetAgentTitle: string | undefined;
      let targetSessionId: string | undefined;

      if (selectedAgentId !== "new") {
        const picked = agents.find((a) => a.id === selectedAgentId);
        targetAgentId = selectedAgentId;
        targetAgentTitle = picked?.title ?? selectedAgentId;
        targetSessionId = picked?.sessionId;
        try {
          await paseo.agents.ref(selectedAgentId).send(built.prompt, {
            activeTurnBehavior: deliveryMode,
          });
        } catch {
          await paseo.agents.ref(selectedAgentId).send(built.prompt);
        }
      } else {
        const providers = await paseo.providers.waitForReady({ cwd });
        const ready = providers.entries.find((e) => e.status === "ready");
        const model = ready?.models?.find((m) => m.isDefault) ?? ready?.models?.[0];
        if (!ready || !model) {
          throw new Error("No ready agent provider found to create a review session.");
        }
        const created = await paseo.workspaces.ref(workspaceId).agents.create({
          config: { provider: `${ready.provider}/${model.id}` },
          prompt: built.prompt,
          title: "Address Multi-Repo Review",
        });
        targetAgentId = (created as { id?: string } | undefined)?.id;
        targetAgentTitle = "Address Multi-Repo Review";
      }

      if (draftDebounceTimerRef.current !== null) {
        clearTimeout(draftDebounceTimerRef.current);
        draftDebounceTimerRef.current = null;
      }
      pendingDraftPayloadRef.current = null;
      const archived = await buildPromptRpc({
        cwd,
        scope,
        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
        includeViewedSummary: true,
        markAsSent: true,
        ...(targetAgentId ? { targetAgentId } : {}),
        ...(targetAgentTitle ? { targetAgentTitle } : {}),
        ...(targetSessionId ? { targetSessionId } : {}),
      });
      setGeneralComment("");
      setPreviewPrompt("");
      setDraftCount(archived.draftCount ?? 0);
      setHasLastSent(true);
      if (archived.sentHistory) setSentHistory(archived.sentHistory);
      setConfirmDeleteBatch(false);
      setSendOpen(false);
      if (isNarrowPane) setMobileView("files");
      setBanner(t.bannerSent(built.actionableCount));
      await refreshAll();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }, [
    agents,
    buildPromptRpc,
    cwd,
    deliveryMode,
    flushPendingDraftSave,
    isNarrowPane,
    paseo.agents,
    paseo.providers,
    paseo.workspaces,
    refreshAll,
    rpcSessionHint,
    scope,
    selectedAgentId,
    sending,
    t,
    workspaceId,
  ]);

  const handleClearBatch = useCallback(async () => {
    if (!cwd || deletingBatch) return;
    if (!confirmDeleteBatch) {
      setConfirmDeleteBatch(true);
      return;
    }
    setDeletingBatch(true);
    try {
      if (draftDebounceTimerRef.current !== null) {
        clearTimeout(draftDebounceTimerRef.current);
        draftDebounceTimerRef.current = null;
      }
      pendingDraftPayloadRef.current = null;
      const res = await clearDraftsRpc({
        cwd,
        scope,
        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
      });
      setGeneralComment(res.generalComment);
      setProgress(res.progress);
      setDraftCount(res.draftCount);
      setHasLastSent(res.hasLastSent);
      setSentHistory(res.sentHistory ?? []);
      setPreviewPrompt("");
      setEditingItemKey(null);
      setConfirmDeleteBatch(false);
      setBanner(t.paseoBatchDeleted);
      if ((res.sentHistory?.length ?? 0) === 0) {
        setSendOpen(false);
        if (isNarrowPane) setMobileView("diff");
      } else {
        setDrawerTab("history");
      }
    } catch (err) {
      setBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingBatch(false);
    }
  }, [clearDraftsRpc, confirmDeleteBatch, cwd, deletingBatch, isNarrowPane, rpcSessionHint, scope, t.paseoBatchDeleted]);

  const handleRestoreLast = useCallback(async (batchId?: string) => {
    if (!cwd) return;
    const res = await restoreRpc({
      cwd,
      scope,
      ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
      ...(batchId ? { batchId } : {}),
    });
    setGeneralComment(res.generalComment);
    setProgress(res.progress);
    setDraftCount(res.draftCount);
    setHasLastSent(res.hasLastSent);
    if (res.sentHistory) setSentHistory(res.sentHistory);
    setBanner(t.bannerRestored);
    setSendOpen(true);
    setDrawerTab("send");
    void openSendPanel({ tab: "send" });
  }, [cwd, openSendPanel, restoreRpc, rpcSessionHint, scope, t.bannerRestored]);

  const fontBase = theme.fontSize?.base ?? 13;
  const fontSm = Math.max(12, theme.fontSize?.sm ?? 12);
  const colors = cyberMode ? CYBER_COLORS : theme.colors;
  const accentBtnText = cyberMode ? CYBER_COLORS.accentForeground : colors.foreground;
  const warnHex = (colors as Record<string, string>).statusWarning ?? "#e3b341";
  const addBg = withAlpha(colors.statusSuccess, cyberMode ? 0.12 : 0.14);
  const delBg = withAlpha(colors.statusDanger, cyberMode ? 0.14 : 0.14);
  const accentBg = withAlpha(colors.accent, cyberMode ? 0.14 : 0.16);
  const neonGlow = cyberMode
    ? ({ boxShadow: "0 0 12px rgba(0, 240, 255, 0.35)" } as Record<string, unknown>)
    : {};
  const magentaGlow = cyberMode
    ? ({ boxShadow: "0 0 10px rgba(255, 46, 151, 0.35)" } as Record<string, unknown>)
    : {};

  const verMeta = (level?: VerificationLevel) => {
    switch (level) {
      case "pass":
        return { icon: "✓", label: t.verLevelLabel(level), fg: colors.statusSuccess, bg: addBg };
      case "partial":
        return { icon: "◐", label: t.verLevelLabel(level), fg: warnHex, bg: withAlpha(warnHex, 0.14) };
      case "stale":
        return { icon: "↻", label: t.verLevelLabel(level), fg: warnHex, bg: withAlpha(warnHex, 0.14) };
      case "fail":
        return { icon: "✕", label: t.verLevelLabel(level), fg: colors.statusDanger, bg: delBg };
      case "na":
        return { icon: "—", label: t.verLevelLabel(level), fg: colors.foregroundMuted, bg: colors.surface0 };
      default:
        return { icon: "○", label: t.verLevelLabel(level), fg: colors.foregroundMuted, bg: colors.surface0 };
    }
  };

  const scopeItems: Array<{ id: DiffScope; label: string }> = useMemo(
    () => [
      { id: "smart", label: t.scopeSmart },
      { id: "working", label: t.scopeWorking },
      { id: "unstaged", label: t.scopeUnstaged },
      { id: "staged", label: t.scopeStaged },
      { id: "head-1", label: t.scopeHead1 },
    ],
    [t],
  );

  const dirtyRepos = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of sessionPool) {
      counts.set(f.repoKey, (counts.get(f.repoKey) ?? 0) + 1);
    }
    return repos
      .filter((r) => (counts.get(r.repoKey) ?? 0) > 0)
      .map((r) => ({ ...r, count: counts.get(r.repoKey) ?? 0 }));
  }, [repos, sessionPool]);

  const activeSessionOption = useMemo(
    () => recentSessions.find((s) => s.sessionId === resolvedSessionId) ?? null,
    [recentSessions, resolvedSessionId],
  );

  const selectedRepoItem = useMemo(
    () => (repoFilter === "ALL" ? null : dirtyRepos.find((r) => r.repoKey === repoFilter) ?? null),
    [dirtyRepos, repoFilter],
  );

  if (!cwd) {
    return (
      <View style={{ flex: 1, padding: 16, backgroundColor: colors.surface0 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
          {t.paseoWaitingWorkspace}
        </Text>
      </View>
    );
  }

  const renderFileSidebar = () => (
    <View
      style={{
        width: isNarrowPane ? "100%" : 284,
        minWidth: 0,
        maxWidth: "100%",
        borderRightWidth: isNarrowPane ? 0 : 1,
        borderColor: colors.border,
        backgroundColor: colors.surface0,
        flex: isNarrowPane ? 1 : undefined,
      }}
    >
      {/* Scope Picker & Repo Selector (wrapped / dropdown — zero horizontal clipping on desktop) */}
      <View style={{ padding: 8, gap: 6, borderBottomWidth: 1, borderColor: colors.border }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {scopeItems.map((sc) => {
            const active = scope === sc.id;
            return (
              <Pressable
                key={sc.id}
                accessibilityRole="button"
                onPress={() => {
                  if (scope !== sc.id) {
                    setScope(sc.id);
                  }
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: active ? colors.accent : colors.border,
                  backgroundColor: active ? accentBg : colors.surface1,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: active ? colors.foreground : colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                  }}
                >
                  {sc.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {dirtyRepos.length > 1 && (
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setRepoDropdownOpen((v) => !v)}
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  paddingHorizontal: 8,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor:
                    repoFilter !== "ALL" || repoDropdownOpen ? colors.accent : colors.border,
                  backgroundColor: repoFilter !== "ALL" ? accentBg : colors.surface1,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    color: colors.foreground,
                    fontSize: 12,
                    fontWeight: repoFilter !== "ALL" ? "600" : "400",
                  }}
                >
                  {selectedRepoItem
                    ? `${selectedRepoItem.displayPath}${
                        selectedRepoItem.isWorktree
                          ? ` [${t.badgeWorktree}]`
                          : selectedRepoItem.isSymlink
                            ? ` [${t.badgeSymlink}]`
                            : ""
                      }`
                    : t.allRepos(sessionPool.length)}
                </Text>
                <Text
                  style={{
                    flexShrink: 0,
                    color: colors.foregroundMuted,
                    fontSize: 12,
                  }}
                >
                  {selectedRepoItem ? `(${selectedRepoItem.count}) ` : ""}
                  {repoDropdownOpen ? "▴" : "▾"}
                </Text>
              </Pressable>
              {repoFilter !== "ALL" && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setRepoFilter("ALL");
                    setRepoDropdownOpen(false);
                  }}
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 5,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface1,
                  }}
                >
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>✕</Text>
                </Pressable>
              )}
            </View>

            {repoDropdownOpen && (
              <ScrollView
                style={{
                  maxHeight: 196,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 6,
                  backgroundColor: colors.surface1,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setRepoFilter("ALL");
                    setRepoDropdownOpen(false);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: repoFilter === "ALL" ? accentBg : colors.surface0,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: "600" }}>
                    {repoFilter === "ALL" ? "● " : "○ "}
                    {t.allRepos(sessionPool.length)}
                  </Text>
                </Pressable>
                {dirtyRepos.map((r) => {
                  const active = repoFilter === r.repoKey;
                  const tag = r.isWorktree
                    ? ` [${t.badgeWorktree}]`
                    : r.isSymlink
                      ? ` [${t.badgeSymlink}]`
                      : "";
                  return (
                    <Pressable
                      key={r.repoKey}
                      accessibilityRole="button"
                      onPress={() => {
                        setRepoFilter(r.repoKey);
                        setRepoDropdownOpen(false);
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: active ? accentBg : colors.surface0,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{
                          flex: 1,
                          color: colors.foreground,
                          fontSize: 12,
                          fontWeight: active ? "600" : "400",
                        }}
                      >
                        {active ? "● " : "○ "}
                        {r.displayPath}
                        {tag}
                      </Text>
                      <Text
                        style={{
                          flexShrink: 0,
                          color: active ? colors.accent : colors.foregroundMuted,
                          fontSize: 12,
                          fontWeight: "600",
                        }}
                      >
                        {r.count}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        )}
      </View>

      {/* Fixed-Geometry Sidebar Toolbar (Equal-width columns — zero shift across zh/en) */}
      <View
        style={{
          paddingHorizontal: 8,
          paddingVertical: 6,
          gap: 6,
          borderBottomWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        {/* Row 0: 2-Option Session Toggle (Current Session vs All Sessions) */}
        <View style={{ flexDirection: "row", gap: 4 }}>
          {(
            [
              { id: "session", label: t.sessionCurrentTab(sessionTotalCount) },
              { id: "all", label: t.sessionAllTab(files.length) },
            ] as const
          ).map((sm) => {
            const active = sessionMode === sm.id;
            return (
              <Pressable
                key={sm.id}
                accessibilityRole="button"
                onPress={() => {
                  setSessionMode(sm.id);
                  if (sm.id === "all") setSessionDropdownOpen(false);
                }}
                style={{
                  flex: 1,
                  alignItems: "center",
                  justifyContent: "center",
                  paddingVertical: 5,
                  borderRadius: 5,
                  borderWidth: 1,
                  borderColor: active ? colors.accent : colors.border,
                  backgroundColor: active ? colors.accent : colors.surface0,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: active ? accentBtnText : colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                  }}
                >
                  {sm.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Row 0b: Mouse-Friendly Session Dropdown Selector (non-truncated file count + auto/pinned badge) */}
        {sessionMode === "session" && (recentSessions.length > 0 || Boolean(resolvedSessionId)) && (
          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setSessionDropdownOpen((v) => !v)}
                style={{
                  flex: 1,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 6,
                  paddingHorizontal: 7,
                  paddingVertical: 5,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor:
                    sessionDropdownOpen || Boolean(pinnedSessionId)
                      ? colors.accent
                      : colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <View
                  style={{
                    flexShrink: 0,
                    paddingHorizontal: 5,
                    paddingVertical: 1,
                    borderRadius: 4,
                    backgroundColor: pinnedSessionId ? accentBg : colors.surface1,
                    borderWidth: 1,
                    borderColor: pinnedSessionId ? colors.accent : colors.border,
                  }}
                >
                  <Text
                    style={{
                      color: pinnedSessionId ? colors.accent : colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: "600",
                    }}
                  >
                    {pinnedSessionId ? t.sessionManualBadge : t.sessionAutoBadge}
                  </Text>
                </View>
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    color: colors.foreground,
                    fontSize: 12,
                    fontWeight: "500",
                  }}
                >
                  {activeSessionOption?.title || t.sessionUnknownLabel}
                </Text>
                <Text
                  style={{
                    flexShrink: 0,
                    color: sessionTotalCount > 0 ? colors.accent : colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: "600",
                  }}
                >
                  ({sessionTotalCount}) {sessionDropdownOpen ? "▴" : "▾"}
                </Text>
              </Pressable>

              {Boolean(pinnedSessionId) && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setPinnedSessionId("");
                    setSessionDropdownOpen(false);
                  }}
                  style={{
                    flexShrink: 0,
                    paddingHorizontal: 7,
                    paddingVertical: 5,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                  }}
                >
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                    ↺ {t.sessionResetAutoBtn}
                  </Text>
                </Pressable>
              )}
            </View>

            {sessionDropdownOpen && (
              <ScrollView
                style={{
                  maxHeight: 224,
                  borderWidth: 1,
                  borderColor: colors.border,
                  borderRadius: 6,
                  backgroundColor: colors.surface0,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setPinnedSessionId("");
                    setSessionDropdownOpen(false);
                  }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                    paddingHorizontal: 8,
                    paddingVertical: 6,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: !pinnedSessionId ? accentBg : colors.surface0,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      color: !pinnedSessionId ? colors.foreground : colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: !pinnedSessionId ? "600" : "400",
                    }}
                  >
                    {!pinnedSessionId ? "● " : "○ "}⚡ {t.sessionAutoFollowOption}
                  </Text>
                </Pressable>

                {recentSessions.map((s) => {
                  const active = s.sessionId === resolvedSessionId;
                  const isPinnedThis = pinnedSessionId === s.sessionId;
                  return (
                    <Pressable
                      key={s.sessionId}
                      accessibilityRole="button"
                      onPress={() => {
                        setPinnedSessionId(s.sessionId);
                        setSessionDropdownOpen(false);
                      }}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: active ? accentBg : colors.surface0,
                      }}
                    >
                      <Text
                        numberOfLines={2}
                        style={{
                          flex: 1,
                          color: active ? colors.foreground : colors.foregroundMuted,
                          fontSize: 12,
                          fontWeight: active || isPinnedThis ? "600" : "400",
                        }}
                      >
                        {active ? "● " : "○ "}
                        {s.title}
                      </Text>
                      <View
                        style={{
                          flexShrink: 0,
                          paddingHorizontal: 6,
                          paddingVertical: 1,
                          borderRadius: 999,
                          backgroundColor:
                            s.matchedFileCount > 0 ? accentBg : colors.surface1,
                        }}
                      >
                        <Text
                          style={{
                            color:
                              s.matchedFileCount > 0 ? colors.accent : colors.foregroundMuted,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {s.matchedFileCount}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        )}

        {/* Row 1: Search Input + Compact Filter Toggle */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={t.searchPlaceholder(builtSidebar.totalFilteredCount, visibleFiles.length)}
            placeholderTextColor={colors.foregroundMuted}
            style={{
              flex: 1,
              color: colors.foreground,
              backgroundColor: colors.surface0,
              borderWidth: 1,
              borderColor: colors.border,
              borderRadius: 6,
              paddingHorizontal: 8,
              paddingVertical: 5,
              fontSize: 12,
            }}
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => setFilterDrawerOpen((v) => !v)}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 5,
              borderRadius: 6,
              borderWidth: 1,
              borderColor:
                filterDrawerOpen || onlyUnverified || hideViewed ? colors.accent : colors.border,
              backgroundColor: colors.surface0,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 12 }}>
              {t.filterBtnLabel((onlyUnverified ? 1 : 0) + (hideViewed ? 1 : 0))}
            </Text>
          </Pressable>
        </View>

        {filterDrawerOpen && (
          <View style={{ gap: 6, paddingTop: 2 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <View style={{ flex: 1, flexDirection: "row", gap: 4 }}>
                {(
                  [
                    { id: "tree", label: t.modeTree },
                    { id: "status", label: t.modeStatus },
                    { id: "flat", label: t.modeFlat },
                  ] as const
                ).map((m) => {
                  const active = treeMode === m.id;
                  return (
                    <Pressable
                      key={m.id}
                      accessibilityRole="button"
                      onPress={() => setTreeMode(m.id)}
                      style={{
                        flex: 1,
                        alignItems: "center",
                        justifyContent: "center",
                        paddingVertical: 4,
                        borderRadius: 5,
                        borderWidth: 1,
                        borderColor: active ? colors.accent : colors.border,
                        backgroundColor: active ? accentBg : colors.surface0,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{
                          color: active ? colors.foreground : colors.foregroundMuted,
                          fontSize: 12,
                          fontWeight: active ? "600" : "400",
                        }}
                      >
                        {m.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={{ flexDirection: "row", gap: 4, flexShrink: 0 }}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setAllCollapsed(false)}
                  style={{
                    width: 26,
                    height: 26,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 12 }}>⊞</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setAllCollapsed(true)}
                  style={{
                    width: 26,
                    height: 26,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 12 }}>⊟</Text>
                </Pressable>
              </View>
            </View>
            <View style={{ flexDirection: "row", gap: 5 }}>
              {(verificationMode === "always" ||
                (verificationMode === "auto" && hasAnyWorkspaceVerification)) && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setOnlyUnverified((v) => !v)}
                  style={{
                    flex: 1,
                    alignItems: "center",
                    justifyContent: "center",
                    paddingVertical: 4,
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: onlyUnverified ? warnHex : colors.border,
                    backgroundColor: onlyUnverified ? withAlpha(warnHex, 0.18) : colors.surface0,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      color: onlyUnverified ? warnHex : colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: onlyUnverified ? "600" : "400",
                    }}
                  >
                    {t.filterOnlyUnverified}
                  </Text>
                </Pressable>
              )}
              <Pressable
                accessibilityRole="button"
                onPress={() => setHideViewed((v) => !v)}
                style={{
                  flex: 1,
                  alignItems: "center",
                  justifyContent: "center",
                  paddingVertical: 4,
                  borderRadius: 5,
                  borderWidth: 1,
                  borderColor: hideViewed ? colors.accent : colors.border,
                  backgroundColor: hideViewed ? accentBg : colors.surface0,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: hideViewed ? colors.foreground : colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: hideViewed ? "600" : "400",
                  }}
                >
                  {t.filterHideViewed}
                </Text>
              </Pressable>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 0 }}>
                {t.verModeLabel}:
              </Text>
              {(
                [
                  { id: "auto", label: t.verModeAuto },
                  { id: "always", label: t.verModeAlways },
                  { id: "off", label: t.verModeOff },
                ] as const
              ).map((vm) => {
                const active = verificationMode === vm.id;
                return (
                  <Pressable
                    key={vm.id}
                    accessibilityRole="button"
                    onPress={() => void handleSwitchVerMode(vm.id)}
                    style={{
                      flex: 1,
                      alignItems: "center",
                      justifyContent: "center",
                      paddingVertical: 3,
                      borderRadius: 5,
                      borderWidth: 1,
                      borderColor: active ? colors.accent : colors.border,
                      backgroundColor: active ? accentBg : colors.surface0,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        color: active ? colors.foreground : colors.foregroundMuted,
                        fontSize: 12,
                        fontWeight: active ? "600" : "400",
                      }}
                    >
                      {vm.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {builtSidebar.orderedVisibleKeys.length > 0 && (
              <Pressable
                accessibilityRole="button"
                onPress={markVisibleViewed}
                style={{
                  width: "100%",
                  alignItems: "center",
                  justifyContent: "center",
                  paddingVertical: 5,
                  borderRadius: 5,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: 12 }}>
                  {t.markAllViewedBtn} ({builtSidebar.orderedVisibleKeys.length})
                </Text>
              </Pressable>
            )}
          </View>
        )}
      </View>

      {/* Collapsible Tree / Status / Flat List */}
      <ScrollView style={{ flex: 1 }}>
        {builtSidebar.sections.length === 0 ? (
          <View style={{ padding: 16, gap: 8, alignItems: "center" }}>
            {loadingScan ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
                {t.emptyScanning}
              </Text>
            ) : sessionMode === "session" &&
              !searchQuery &&
              !hideViewed &&
              !onlyUnverified &&
              sessionTotalCount === 0 ? (
              <>
                <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
                  {t.emptySessionClean}
                </Text>
                {files.length > 0 && (
                  <>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                      {t.emptySessionOtherHint(files.length)}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setSessionMode("all")}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 5,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface1,
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 12 }}>
                        {t.btnViewAllSessions(files.length)}
                      </Text>
                    </Pressable>
                  </>
                )}
              </>
            ) : (
              <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
                {searchQuery || hideViewed || onlyUnverified ? t.emptyFiltered : t.emptyClean}
              </Text>
            )}
          </View>
        ) : (
          builtSidebar.sections.map((sec: TreeGroupSection) => {
            const isSearching = Boolean(searchQuery.trim());
            const secCollapsed = !isSearching && collapsedIds.has(sec.id);

            const renderNodes = (
              nodes: ReadonlyArray<TreeFolderNode | TreeFileLeaf>,
              depth: number,
            ): ReactNode =>
              nodes.map((node) => {
                const padLeft = 10 + depth * 13;
                if (node.kind === "folder") {
                  const dirCollapsed = !isSearching && collapsedIds.has(node.id);
                  return (
                    <View key={node.id}>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => toggleCollapsed(node.id)}
                        style={{
                          width: "100%",
                          paddingLeft: padLeft,
                          paddingRight: 8,
                          paddingVertical: 5,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 6,
                        }}
                      >
                        <Text
                          numberOfLines={1}
                          style={{ color: colors.foregroundMuted, fontSize: fontSm, flex: 1 }}
                        >
                          {dirCollapsed ? "▸" : "▾"} {node.label}
                        </Text>
                        <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 0 }}>
                          {node.fileCount}
                        </Text>
                      </Pressable>
                      {!dirCollapsed && renderNodes(node.children, depth + 1)}
                    </View>
                  );
                }

                const file = node.file;
                const active = file.pathKey === selectedKey;
                const mark =
                  node.reviewStatus === "seen"
                    ? "✓ "
                    : node.reviewStatus === "ignored"
                      ? "⊘ "
                      : "";
                const fv = file.verification;
                const showUnitDot = Boolean(
                  verificationMode !== "off" &&
                    fv &&
                    (verificationMode === "always"
                      ? fv.unitStatus !== "na"
                      : isActiveVerificationStatus(fv.unitStatus)),
                );
                const showDevDot = Boolean(
                  verificationMode !== "off" &&
                    fv &&
                    (verificationMode === "always"
                      ? fv.deviceStatus !== "na"
                      : isActiveVerificationStatus(fv.deviceStatus)),
                );
                const fileDevShort = fv?.deviceKind === "e2e" ? t.e2eShort : t.deviceShort;

                return (
                  <Pressable
                    key={file.pathKey}
                    accessibilityRole="button"
                    onPress={() => {
                      if (file.pathKey !== selectedKey) {
                        setSelectedKey(file.pathKey);
                        setConfirmDiscardKey(null);
                        setMoreActionsOpen(false);
                        setFileNoteOpen(false);
                        setActiveAnchor(null);
                      }
                      if (isNarrowPane) setMobileView("diff");
                    }}
                    style={{
                      width: "100%",
                      paddingLeft: padLeft + 4,
                      paddingRight: 10,
                      paddingVertical: 5,
                      backgroundColor: active ? accentBg : colors.surface0,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        flex: 1,
                        color:
                          node.reviewStatus === "ignored"
                            ? colors.foregroundMuted
                            : colors.foreground,
                        fontSize: fontSm,
                        fontWeight: active ? "600" : "400",
                      }}
                    >
                      {mark}
                      {node.baseName}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                      {showUnitDot && fv && (
                        <Text
                          style={{
                            color: verMeta(fv.unitStatus).fg,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t.unitShort}
                          {verMeta(fv.unitStatus).icon}
                        </Text>
                      )}
                      {showDevDot && fv && (
                        <Text
                          style={{
                            color: verMeta(fv.deviceStatus).fg,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {fileDevShort}
                          {verMeta(fv.deviceStatus).icon}
                        </Text>
                      )}
                      {node.commentCount > 0 && (
                        <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                          💬{node.commentCount}
                          {node.hasDrift ? "!" : ""}
                        </Text>
                      )}
                      {file.additions > 0 && (
                        <Text style={{ color: colors.statusSuccess, fontSize: 12 }}>
                          +{file.additions}
                        </Text>
                      )}
                      {file.deletions > 0 && (
                        <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                          -{file.deletions}
                        </Text>
                      )}
                    </View>
                  </Pressable>
                );
              });

            return (
              <View
                key={sec.id}
                style={{ borderBottomWidth: 1, borderColor: colors.border }}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => toggleCollapsed(sec.id)}
                  style={{
                    width: "100%",
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    backgroundColor: colors.surface1,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 6,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      flex: 1,
                      color: colors.foreground,
                      fontSize: fontSm,
                      fontWeight: "600",
                    }}
                  >
                    {secCollapsed ? "▸" : "▾"} {sec.title}
                    {sec.badge ? ` [${sec.badge}]` : ""}
                    {sec.subtitle ? ` · ${sec.subtitle}` : ""}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 0 }}>
                    {verificationMode !== "off" &&
                      sec.repoVerification &&
                      (verificationMode === "always" ||
                        isActiveVerificationStatus(sec.repoVerification.unitStatus)) && (
                        <Text
                          style={{
                            color: verMeta(sec.repoVerification.unitStatus).fg,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {t.unitShort}
                          {sec.repoVerification.unitPct !== null
                            ? ` ${Math.round(sec.repoVerification.unitPct)}%`
                            : verMeta(sec.repoVerification.unitStatus).icon}
                        </Text>
                      )}
                    {verificationMode !== "off" &&
                      sec.repoVerification &&
                      (verificationMode === "always"
                        ? sec.repoVerification.deviceStatus !== "na" ||
                          sec.repoVerification.deviceKind === "e2e"
                        : sec.repoVerification.deviceApplicable &&
                          isActiveVerificationStatus(sec.repoVerification.deviceStatus)) && (
                        <Text
                          style={{
                            color: verMeta(
                              sec.repoVerification.deviceStatus === "na"
                                ? "unverified"
                                : sec.repoVerification.deviceStatus,
                            ).fg,
                            fontSize: 12,
                            fontWeight: "600",
                          }}
                        >
                          {sec.repoVerification.deviceKind === "e2e" ? t.e2eShort : t.deviceShort}
                          {sec.repoVerification.devicePct !== null
                            ? ` ${Math.round(sec.repoVerification.devicePct)}%`
                            : verMeta(
                                sec.repoVerification.deviceStatus === "na"
                                  ? "unverified"
                                  : sec.repoVerification.deviceStatus,
                              ).icon}
                        </Text>
                      )}
                    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                      {sec.fileCount}
                    </Text>
                  </View>
                </Pressable>
                {!secCollapsed && renderNodes(sec.nodes, 0)}
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );

  const renderDiffPane = () => {
    if (!selectedFile) {
      return (
        <View style={{ flex: 1, padding: 20, backgroundColor: colors.surface0 }}>
          <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
            {t.emptySelectFile}
          </Text>
        </View>
      );
    }

    const lineCommentsByKey = new Map<string, AnnotatedFileProgress["lineComments"]>();
    for (const c of selectedProgress.lineComments) {
      const k = `${c.side}:${c.endLine}`;
      const list = lineCommentsByKey.get(k) ?? [];
      list.push(c);
      lineCommentsByKey.set(k, list);
    }

    const sv = selectedFile.verification;

    return (
      <View style={{ flex: 1, minWidth: 0, backgroundColor: colors.surface0 }}>
        {/* Deterministic 2-Row File Header */}
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            gap: 6,
          }}
        >
          {/* Row 1: File Path + Action Buttons */}
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View style={{ flex: 1, minWidth: 140, flexDirection: "row", alignItems: "center", gap: 6 }}>
              {isNarrowPane && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setMobileView("files")}
                  style={{
                    flexShrink: 0,
                    paddingHorizontal: 7,
                    paddingVertical: 3,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                  }}
                >
                  <Text style={{ color: colors.foreground, fontSize: 12 }}>
                    ← {t.mobileTabFiles}
                  </Text>
                </Pressable>
              )}
              <Text
                numberOfLines={1}
                style={{ flex: 1, color: colors.foreground, fontSize: fontBase, fontWeight: "600" }}
              >
                {selectedFile.repoKey !== "." ? `${selectedFile.repoDisplayPath}/` : ""}
                {selectedFile.path} ({selectedFile.branch})
              </Text>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, flexShrink: 1, maxWidth: "100%" }}>
              {builtSidebar.orderedVisibleKeys.length > 1 && (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: colors.surface0,
                    overflow: "hidden",
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.prevFileTitle}
                    disabled={selectedFileIndex <= 0}
                    onPress={() => stepFile(-1)}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      opacity: selectedFileIndex <= 0 ? 0.4 : 1,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>◀</Text>
                  </Pressable>
                  <Text
                    style={{
                      color: colors.foregroundMuted,
                      fontSize: 12,
                      paddingHorizontal: 4,
                    }}
                  >
                    {selectedFileIndex + 1}/{builtSidebar.orderedVisibleKeys.length}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.nextFileTitle}
                    disabled={
                      selectedFileIndex < 0 ||
                      selectedFileIndex >= builtSidebar.orderedVisibleKeys.length - 1
                    }
                    onPress={() => stepFile(1)}
                    style={{
                      paddingHorizontal: 7,
                      paddingVertical: 4,
                      opacity:
                        selectedFileIndex < 0 ||
                        selectedFileIndex >= builtSidebar.orderedVisibleKeys.length - 1
                          ? 0.4
                          : 1,
                    }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12 }}>▶</Text>
                  </Pressable>
                </View>
              )}
              <Pressable
                accessibilityRole="button"
                onPress={handleOpenSourceFile}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: fontSm }}>
                  {t.btnOpenFile}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => updateFileStatus(selectedFile.pathKey, "seen")}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor:
                    selectedProgress.status === "seen" ? colors.statusSuccess : colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: fontSm }}>
                  {selectedProgress.status === "seen" ? t.btnViewed : t.btnMarkViewed}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setMoreActionsOpen((v) => !v)}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: moreActionsOpen ? colors.accent : colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                  {t.moreActionsBtn} ▾
                </Text>
              </Pressable>
            </View>
          </View>

          {moreActionsOpen && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => updateFileStatus(selectedFile.pathKey, "ignored")}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                  {selectedProgress.status === "ignored" ? t.btnIgnored : t.btnIgnore}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setFileNoteOpen((v) => !v)}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: selectedProgress.fileComment ? colors.accent : colors.border,
                  backgroundColor: colors.surface0,
                }}
              >
                <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: fontSm }}>
                  {t.btnFileNote}
                </Text>
              </Pressable>
              {scope !== "head-1" && selectedFile.uncommitted !== false ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    onPress={async () => {
                      await stageRpc({
                        cwd,
                        pathKeys: [selectedFile.pathKey],
                        ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
                      });
                      setBanner(t.bannerStaged(selectedFile.path));
                      await refreshAll();
                    }}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: 6,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: colors.surface0,
                    }}
                  >
                    <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: fontSm }}>
                      {t.btnStage}
                    </Text>
                  </Pressable>
                  {confirmDiscardKey === selectedFile.pathKey ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={async () => {
                        const res = await discardRpc({
                          cwd,
                          pathKey: selectedFile.pathKey,
                          ...(rpcSessionHint ? { sessionId: rpcSessionHint } : {}),
                        });
                        setConfirmDiscardKey(null);
                        setBanner(
                          res.ok ? t.bannerDiscarded(selectedFile.path) : (res.error ?? "Failed"),
                        );
                        await refreshAll();
                      }}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: colors.statusDanger,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{ color: colors.foreground, fontSize: fontSm, fontWeight: "600" }}
                      >
                        {t.btnConfirmDiscard}
                      </Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setConfirmDiscardKey(selectedFile.pathKey)}
                      style={{
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: colors.border,
                        backgroundColor: colors.surface0,
                      }}
                    >
                      <Text
                        numberOfLines={1}
                        style={{ color: colors.statusDanger, fontSize: fontSm }}
                      >
                        {t.btnDiscard}
                      </Text>
                    </Pressable>
                  )}
                </>
              ) : selectedFile.uncommitted === false && scope === "smart" ? (
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {t.tagCommittedBranch}
                </Text>
              ) : null}
            </View>
          )}

          {/* Row 2: Verification Stamp Controls + Click Hint */}
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              {verificationMode !== "off" &&
                (verificationMode === "always" ||
                  isActiveVerificationStatus(sv?.unitStatus)) && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void handleToggleStamp("unit")}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 5,
                      borderWidth: 1,
                      borderColor: verMeta(sv?.unitStatus).fg,
                      backgroundColor: verMeta(sv?.unitStatus).bg,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        color: verMeta(sv?.unitStatus).fg,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {verMeta(sv?.unitStatus).icon} {t.unitShort}: {verMeta(sv?.unitStatus).label}
                      {sv?.unitPct !== null && sv?.unitPct !== undefined ? ` (${sv.unitPct}%)` : ""}
                    </Text>
                  </Pressable>
                )}
              {verificationMode !== "off" &&
                (verificationMode === "always" ||
                  isActiveVerificationStatus(sv?.deviceStatus)) && (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => void handleToggleStamp("device")}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 3,
                      borderRadius: 5,
                      borderWidth: 1,
                      borderColor: verMeta(
                        sv?.deviceStatus === "na" ? "unverified" : sv?.deviceStatus,
                      ).fg,
                      backgroundColor: verMeta(
                        sv?.deviceStatus === "na" ? "unverified" : sv?.deviceStatus,
                      ).bg,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        color: verMeta(
                          sv?.deviceStatus === "na" ? "unverified" : sv?.deviceStatus,
                        ).fg,
                        fontSize: 12,
                        fontWeight: "600",
                      }}
                    >
                      {verMeta(sv?.deviceStatus === "na" ? "unverified" : sv?.deviceStatus).icon}{" "}
                      {(sv?.deviceKind ?? repoVerifications[selectedFile.repoKey]?.deviceKind) ===
                      "e2e"
                        ? t.e2eShort
                        : t.deviceShort}
                      :{" "}
                      {
                        verMeta(sv?.deviceStatus === "na" ? "unverified" : sv?.deviceStatus)
                          .label
                      }
                      {sv?.devicePct !== null && sv?.devicePct !== undefined
                        ? ` (${sv.devicePct}%)`
                        : ""}
                    </Text>
                  </Pressable>
                )}
              {verificationMode !== "off" && uncovDiffLines.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  onPress={handleCommentUncovered}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 3,
                    borderRadius: 5,
                    borderWidth: 1,
                    borderColor: warnHex,
                    backgroundColor: withAlpha(warnHex, 0.14),
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={{ color: warnHex, fontSize: 12, fontWeight: "600" }}
                  >
                    ⚡ {t.btnCommentUncovered(uncovDiffLines.length)}
                  </Text>
                </Pressable>
              )}
              {verificationMode !== "off" &&
                sv?.simPct !== null &&
                sv?.simPct !== undefined && (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                    {t.simOnlyHint(sv.simPct)}
                  </Text>
                )}
              {verificationMode !== "off" && sv?.staleReason && (
                <Text style={{ color: warnHex, fontSize: 12 }}>
                  ⚠ {t.staleReasonText(sv.staleReason)}
                </Text>
              )}
            </View>
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {t.lineClickHint}
            </Text>
          </View>
        </View>

        {/* Optional File-Level Note Editor */}
        {(fileNoteOpen || Boolean(selectedProgress.fileComment)) && (
          <View
            style={{
              padding: 10,
              borderBottomWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              gap: 6,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
              {t.fileNoteLabel}
            </Text>
            <TextInput
              multiline
              value={selectedProgress.fileComment ?? ""}
              onChangeText={(txt) => saveFileComment(selectedFile.pathKey, txt)}
              placeholder={t.fileNotePlaceholder}
              placeholderTextColor={colors.foregroundMuted}
              style={{
                color: colors.foreground,
                backgroundColor: colors.surface0,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 6,
                padding: 8,
                minHeight: 52,
                fontSize: fontSm,
              }}
            />
          </View>
        )}

        {/* Diff Body */}
        <ScrollView style={{ flex: 1 }}>
          {hunkStatus === "loading" && (
            <View style={{ padding: 16 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
                {t.loadingHunks}
              </Text>
            </View>
          )}
          {hunkStatus === "binary" && (
            <View style={{ padding: 16 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
                {t.binaryChanged(selectedFile.path)}
              </Text>
            </View>
          )}
          {hunkStatus === "too_large" && (
            <View style={{ padding: 16, gap: 8 }}>
              <Text style={{ color: colors.foreground, fontSize: fontBase }}>
                {t.largeDiffCollapsed(totalChangedLines)}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => void loadFileHunks(selectedFile.pathKey, true)}
                style={{
                  alignSelf: "flex-start",
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 6,
                  backgroundColor: colors.accent,
                }}
              >
                <Text style={{ color: accentBtnText, fontSize: fontSm, fontWeight: "600" }}>
                  {t.loadFullDiff}
                </Text>
              </Pressable>
            </View>
          )}
          {hunkStatus === "ok" && hunks.length === 0 && (
            <View style={{ padding: 16 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: fontBase }}>
                {t.noLineChanges}
              </Text>
            </View>
          )}
          {hunkStatus === "ok" &&
            hunks.map((hunk, hIdx) => {
              const renderCommentsAndEditor = (side: "old" | "new", lineNo: number | null) => {
                if (!lineNo) return null;
                const commentBucket = lineCommentsByKey.get(`${side}:${lineNo}`) ?? [];
                const isDraftEndHere = Boolean(
                  activeAnchor &&
                    activeAnchor.side === side &&
                    activeAnchor.endLine === lineNo,
                );
                if (commentBucket.length === 0 && !isDraftEndHere) return null;
                return (
                  <>
                    {commentBucket.map((c) => {
                      const editKey = `inline::${selectedFile.pathKey}::${c.id}`;
                      const isEditing = editingItemKey === editKey;
                      return (
                        <View
                          key={c.id}
                          style={{
                            marginHorizontal: 16,
                            marginVertical: 4,
                            padding: 8,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor: c.drifted ? colors.statusDanger : colors.accent,
                            backgroundColor: colors.surface1,
                            gap: 4,
                          }}
                        >
                          <View
                            style={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <Text style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12 }}>
                              💬 {t.commentLineMeta(c.side, c.startLine, c.endLine)}{" "}
                              {c.drifted ? t.commentDriftedNote : ""}
                            </Text>
                            {!isEditing && (
                              <View style={{ flexDirection: "row", gap: 10, flexShrink: 0 }}>
                                <Pressable
                                  accessibilityRole="button"
                                  onPress={() => {
                                    setEditingItemKey(editKey);
                                    setEditingItemText(c.body);
                                  }}
                                >
                                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                                    {t.paseoEdit}
                                  </Text>
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  onPress={() => removeLineComment(selectedFile.pathKey, c.id)}
                                >
                                  <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                                    {t.btnDelete}
                                  </Text>
                                </Pressable>
                              </View>
                            )}
                          </View>
                          {isEditing ? (
                            <View style={{ gap: 6 }}>
                              <TextInput
                                multiline
                                autoFocus
                                value={editingItemText}
                                onChangeText={setEditingItemText}
                                style={{
                                  color: colors.foreground,
                                  backgroundColor: colors.surface0,
                                  borderWidth: 1,
                                  borderColor: colors.accent,
                                  borderRadius: 6,
                                  padding: 6,
                                  minHeight: 40,
                                  fontSize: fontSm,
                                }}
                              />
                              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                                <Pressable
                                  accessibilityRole="button"
                                  onPress={() => {
                                    setEditingItemKey(null);
                                    setEditingItemText("");
                                  }}
                                  style={{ paddingHorizontal: 8, paddingVertical: 3 }}
                                >
                                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                                    {t.btnCancel}
                                  </Text>
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  onPress={() => {
                                    editLineComment(selectedFile.pathKey, c.id, editingItemText);
                                    setEditingItemKey(null);
                                    setEditingItemText("");
                                  }}
                                  style={{
                                    paddingHorizontal: 10,
                                    paddingVertical: 3,
                                    borderRadius: 4,
                                    backgroundColor: colors.accent,
                                  }}
                                >
                                  <Text style={{ color: accentBtnText, fontSize: 12, fontWeight: "600" }}>
                                    {t.paseoSave}
                                  </Text>
                                </Pressable>
                              </View>
                            </View>
                          ) : (
                            <Text style={{ color: colors.foreground, fontSize: fontSm }}>{c.body}</Text>
                          )}
                        </View>
                      );
                    })}
                    {isDraftEndHere && activeAnchor && (
                      <View
                        style={{
                          marginHorizontal: 16,
                          marginVertical: 6,
                          padding: 8,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: colors.accent,
                          backgroundColor: colors.surface1,
                          gap: 6,
                        }}
                      >
                        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                          {t.draftEditorMeta(
                            side,
                            activeAnchor.startLine,
                            activeAnchor.endLine,
                          )}
                        </Text>
                        <TextInput
                          multiline
                          autoFocus
                          value={draftText}
                          onChangeText={setDraftText}
                          onKeyPress={(ev) => {
                            const raw = ev as unknown as {
                              metaKey?: boolean;
                              ctrlKey?: boolean;
                              preventDefault?: () => void;
                              nativeEvent?: {
                                key?: string;
                                metaKey?: boolean;
                                ctrlKey?: boolean;
                              };
                            };
                            const k = raw.nativeEvent?.key;
                            if (
                              k === "Enter" &&
                              (raw.metaKey ||
                                raw.ctrlKey ||
                                raw.nativeEvent?.metaKey ||
                                raw.nativeEvent?.ctrlKey)
                            ) {
                              raw.preventDefault?.();
                              addLineComment();
                            } else if (k === "Escape") {
                              raw.preventDefault?.();
                              setActiveAnchor(null);
                            }
                          }}
                          placeholder={t.draftPlaceholder}
                          placeholderTextColor={colors.foregroundMuted}
                          style={{
                            color: colors.foreground,
                            backgroundColor: colors.surface0,
                            borderWidth: 1,
                            borderColor: colors.border,
                            borderRadius: 6,
                            padding: 8,
                            minHeight: 54,
                            fontSize: fontSm,
                          }}
                        />
                        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => setActiveAnchor(null)}
                            style={{ paddingHorizontal: 10, paddingVertical: 5 }}
                          >
                            <Text style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                              {t.btnCancel}
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            onPress={addLineComment}
                            style={{
                              paddingHorizontal: 12,
                              paddingVertical: 5,
                              borderRadius: 6,
                              backgroundColor: colors.accent,
                            }}
                          >
                            <Text
                              style={{
                                color: accentBtnText,
                                fontSize: fontSm,
                                fontWeight: "600",
                              }}
                            >
                              {t.btnSaveComment}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    )}
                  </>
                );
              };

              const covColorFor = (ln: DiffLine | null): string => {
                if (!ln || ln.type === "del") return "transparent";
                if (ln.coverage === "e2e") return colors.statusSuccess;
                if (ln.coverage === "unit_only") return colors.accent;
                if (ln.coverage === "uncovered") return warnHex;
                return "transparent";
              };

              const extractShift = (ev: unknown): boolean => {
                const raw = ev as {
                  shiftKey?: boolean;
                  nativeEvent?: { shiftKey?: boolean };
                } | null;
                return Boolean(raw?.shiftKey || raw?.nativeEvent?.shiftKey);
              };

              const monoFont =
                layout.platform === "ios"
                  ? "Menlo"
                  : layout.platform === "android"
                    ? "monospace"
                    : "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
              const fontCode = Math.max(12, theme.fontSize?.code ?? 12);
              const dark = isDarkHex(colors.surface0);
              const wordAddBg = withAlpha(colors.statusSuccess, dark ? 0.34 : 0.28);
              const wordDelBg = withAlpha(colors.statusDanger, dark ? 0.36 : 0.28);
              const hunkSpans = buildHunkHighlightedSpans(hunk.lines, selectedFile.path);

              const syntaxColor = (kind: SyntaxKind): string => {
                switch (kind) {
                  case "keyword":
                    return dark ? "#c792ea" : "#7c3aed";
                  case "string":
                    return dark ? "#a5d6ff" : "#0369a1";
                  case "comment":
                    return colors.foregroundMuted;
                  case "number":
                    return dark ? "#f2cc60" : "#b45309";
                  case "type":
                    return dark ? "#79c0ff" : "#1d4ed8";
                  case "annotation":
                    return dark ? "#ffa657" : "#c2410c";
                  default:
                    return colors.foreground;
                }
              };

              const renderCodeTokens = (ln: DiffLine | null, lineIdx: number) => {
                if (!ln) return null;
                const prefix = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";
                const prefixColor =
                  ln.type === "add"
                    ? colors.statusSuccess
                    : ln.type === "del"
                      ? colors.statusDanger
                      : colors.foregroundMuted;
                const spans: StyledCodeSpan[] =
                  lineIdx >= 0 && lineIdx < hunkSpans.length
                    ? hunkSpans[lineIdx]!
                    : [{ text: ln.content, syntax: "plain", changed: false }];
                const changedBg = ln.type === "add" ? wordAddBg : wordDelBg;

                return (
                  <Text
                    style={{
                      flex: 1,
                      color: colors.foreground,
                      fontSize: fontCode,
                      fontFamily: monoFont,
                    }}
                  >
                    <Text style={{ color: prefixColor, fontFamily: monoFont }}>{prefix} </Text>
                    {spans.map((sp, sIdx) => (
                      <Text
                        key={sIdx}
                        style={{
                          color: syntaxColor(sp.syntax),
                          fontFamily: monoFont,
                          ...(sp.changed
                            ? {
                                backgroundColor: changedBg,
                                borderRadius: 2,
                              }
                            : {}),
                        }}
                      >
                        {sp.text}
                      </Text>
                    ))}
                  </Text>
                );
              };

              const hunkConfirmId = `${selectedFile.pathKey}#${hIdx}`;
              const canEditHunk =
                scope !== "head-1" && selectedFile.uncommitted !== false;

              return (
                <View key={`${hunk.header}_${hIdx}`}>
                  <View
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      backgroundColor: colors.surface1,
                      borderBottomWidth: 1,
                      borderColor: colors.border,
                      gap: 8,
                    }}
                  >
                    <Text
                      numberOfLines={1}
                      style={{
                        flex: 1,
                        minWidth: 140,
                        color: colors.foregroundMuted,
                        fontSize: 12,
                        fontFamily: monoFont,
                      }}
                    >
                      {hunk.header}
                    </Text>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 8,
                        flexShrink: 0,
                      }}
                    >
                      {hunk.newStart > 1 && (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void expandBeforeHunk(hIdx)}
                        >
                          <Text style={{ color: colors.accent, fontSize: 12 }}>
                            {t.expandContextBtn}
                          </Text>
                        </Pressable>
                      )}
                      {scope === "staged" ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() =>
                            void handleApplyHunk("unstage", hIdx, hunk.oldStart, hunk.newStart)
                          }
                        >
                          <Text style={{ color: colors.foreground, fontSize: 12 }}>
                            {t.btnUnstageHunk}
                          </Text>
                        </Pressable>
                      ) : canEditHunk ? (
                        <>
                          <Pressable
                            accessibilityRole="button"
                            onPress={() =>
                              void handleApplyHunk("stage", hIdx, hunk.oldStart, hunk.newStart)
                            }
                          >
                            <Text style={{ color: colors.statusSuccess, fontSize: 12 }}>
                              {t.btnStageHunk}
                            </Text>
                          </Pressable>
                          {confirmDiscardHunkKey === hunkConfirmId ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() =>
                                void handleApplyHunk("discard", hIdx, hunk.oldStart, hunk.newStart)
                              }
                            >
                              <Text
                                style={{
                                  color: colors.statusDanger,
                                  fontSize: 12,
                                  fontWeight: "600",
                                }}
                              >
                                {t.btnConfirmDiscardHunk}
                              </Text>
                            </Pressable>
                          ) : (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => setConfirmDiscardHunkKey(hunkConfirmId)}
                            >
                              <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                                {t.btnDiscardHunk}
                              </Text>
                            </Pressable>
                          )}
                        </>
                      ) : null}
                    </View>
                  </View>

                  {effectiveViewMode === "split"
                    ? pairHunkLinesForSplit(hunk.lines).map((pair, rIdx) => {
                        const lNum = pair.left?.oldLineNumber ?? null;
                        const rNum = pair.right?.newLineNumber ?? null;
                        const leftInRange = Boolean(
                          activeAnchor &&
                            activeAnchor.side === "old" &&
                            lNum &&
                            lNum >= activeAnchor.startLine &&
                            lNum <= activeAnchor.endLine,
                        );
                        const rightInRange = Boolean(
                          activeAnchor &&
                            activeAnchor.side === "new" &&
                            rNum &&
                            rNum >= activeAnchor.startLine &&
                            rNum <= activeAnchor.endLine,
                        );
                        const leftBg = leftInRange
                          ? accentBg
                          : pair.left?.type === "del"
                            ? delBg
                            : pair.left
                              ? colors.surface0
                              : colors.surface1;
                        const rightBg = rightInRange
                          ? accentBg
                          : pair.right?.type === "add"
                            ? addBg
                            : pair.right
                              ? colors.surface0
                              : colors.surface1;

                        return (
                          <View key={`${hIdx}_sp_${rIdx}`}>
                            <View style={{ flexDirection: "row" }}>
                              <Pressable
                                accessibilityRole="button"
                                disabled={!lNum}
                                onPress={(ev) =>
                                  handlePickDiffLine(
                                    "old",
                                    lNum,
                                    pair.left?.content ?? "",
                                    extractShift(ev),
                                  )
                                }
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  flexDirection: "row",
                                  backgroundColor: leftBg,
                                  borderRightWidth: 1,
                                  borderRightColor: colors.border,
                                  paddingVertical: 2,
                                  paddingHorizontal: 5,
                                }}
                              >
                                <Text
                                  style={{
                                    width: 34,
                                    color: colors.foregroundMuted,
                                    fontSize: 12,
                                    fontFamily: monoFont,
                                    textAlign: "right",
                                    paddingRight: 5,
                                  }}
                                >
                                  {lNum ?? ""}
                                </Text>
                                {renderCodeTokens(pair.left, pair.leftIdx)}
                              </Pressable>

                              <Pressable
                                accessibilityRole="button"
                                disabled={!rNum}
                                onPress={(ev) =>
                                  handlePickDiffLine(
                                    "new",
                                    rNum,
                                    pair.right?.content ?? "",
                                    extractShift(ev),
                                  )
                                }
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  flexDirection: "row",
                                  backgroundColor: rightBg,
                                  borderLeftWidth: 3,
                                  borderLeftColor: covColorFor(pair.right),
                                  paddingVertical: 2,
                                  paddingHorizontal: 5,
                                }}
                              >
                                <Text
                                  style={{
                                    width: 34,
                                    color: colors.foregroundMuted,
                                    fontSize: 12,
                                    fontFamily: monoFont,
                                    textAlign: "right",
                                    paddingRight: 5,
                                  }}
                                >
                                  {rNum ?? ""}
                                </Text>
                                {renderCodeTokens(pair.right, pair.rightIdx)}
                              </Pressable>
                            </View>
                            {pair.left?.type === "del" ? renderCommentsAndEditor("old", lNum) : null}
                            {pair.right ? renderCommentsAndEditor("new", rNum) : null}
                          </View>
                        );
                      })
                    : hunk.lines.map((ln: DiffLine, lIdx: number) => {
                        const side: "old" | "new" = ln.type === "del" ? "old" : "new";
                        const lineNo = side === "old" ? ln.oldLineNumber : ln.newLineNumber;
                        const inDraftRange = Boolean(
                          activeAnchor &&
                            activeAnchor.side === side &&
                            lineNo &&
                            lineNo >= activeAnchor.startLine &&
                            lineNo <= activeAnchor.endLine,
                        );
                        const rowBg =
                          ln.type === "add" ? addBg : ln.type === "del" ? delBg : colors.surface0;
                        const prefix = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";

                        return (
                          <View key={`${hIdx}_${lIdx}`}>
                            <Pressable
                              accessibilityRole="button"
                              onPress={(ev) =>
                                handlePickDiffLine(side, lineNo, ln.content, extractShift(ev))
                              }
                              style={{
                                width: "100%",
                                flexDirection: "row",
                                backgroundColor: inDraftRange ? accentBg : rowBg,
                                borderLeftWidth: 3,
                                borderLeftColor: covColorFor(ln),
                                paddingVertical: 2,
                                paddingHorizontal: 6,
                              }}
                            >
                              <Text
                                style={{
                                  width: 38,
                                  color: colors.foregroundMuted,
                                  fontSize: 12,
                                  fontFamily: monoFont,
                                  textAlign: "right",
                                  paddingRight: 6,
                                }}
                              >
                                {ln.oldLineNumber ?? ""}
                              </Text>
                              <Text
                                style={{
                                  width: 38,
                                  color: colors.foregroundMuted,
                                  fontSize: 12,
                                  fontFamily: monoFont,
                                  textAlign: "right",
                                  paddingRight: 6,
                                }}
                              >
                                {ln.newLineNumber ?? ""}
                              </Text>
                              {renderCodeTokens(ln, lIdx)}
                            </Pressable>
                            {renderCommentsAndEditor(side, lineNo)}
                          </View>
                        );
                      })}
                </View>
              );
            })}
        </ScrollView>
      </View>
    );
  };

  const renderSendPane = () => {
    const selectedAgent =
      selectedAgentId && selectedAgentId !== "new"
        ? agents.find((a) => a.id === selectedAgentId) ?? null
        : null;
    const batchMatchSet = new Set(batchMatchedAgentIds);
    const orderedAgents = [
      ...agents.filter((a) => batchMatchSet.has(a.id)),
      ...agents.filter((a) => !batchMatchSet.has(a.id)),
    ];
    const normPinned = pinnedSessionId.replace(/^(?:agy|paseo):/i, "");
    const pinnedAgentId =
      sessionAgentIdMap[pinnedSessionId] ??
      sessionAgentIdMap[`agy:${normPinned}`] ??
      sessionAgentIdMap[normPinned];
    const isPinnedAgent = (ag: AgentTarget) =>
      Boolean(pinnedSessionId) &&
      (ag.id === pinnedAgentId || agentMatchesSessionId(ag, pinnedSessionId));
    const targetBadge =
      targetStatus === "pinned" && selectedAgent && isPinnedAgent(selectedAgent)
        ? { label: t.paseoTargetPinnedBadge, color: colors.accent, bg: accentBg }
        : targetStatus === "matched_one" && selectedAgent && batchMatchSet.has(selectedAgent.id)
          ? { label: t.paseoTargetMatchedBadge, color: colors.statusSuccess, bg: addBg }
          : (targetStatus === "matched_multi" || targetStatus === "pinned_missing") && !selectedAgentId
            ? { label: t.paseoTargetMultiBadge, color: warnHex, bg: withAlpha(warnHex, 0.14) }
            : null;
    const canSend = !sending && draftCount > 0 && Boolean(selectedAgentId);
    const maxDrawerH = containerHeight > 0 ? Math.max(460, containerHeight - 92) : 680;
    const expandedDrawerH =
      containerHeight > 0 ? Math.max(480, Math.round(containerHeight * 0.72)) : 560;
    const effectiveDrawerH = Math.min(maxDrawerH, drawerExpanded ? expandedDrawerH : drawerHeight);
    const pickerMaxH = Math.max(196, effectiveDrawerH - 180);

    // Flatten pending comments for the Comments Manager tab
    type PendingCommentRow =
      | { key: string; kind: "general"; body: string }
      | { key: string; kind: "file"; pathKey: string; label: string; body: string }
      | {
          key: string;
          kind: "line";
          pathKey: string;
          commentId: string;
          label: string;
          lineMeta: string;
          drifted: boolean;
          body: string;
        };
    const pendingRows: PendingCommentRow[] = [];
    if (generalComment.trim()) {
      pendingRows.push({ key: "general", kind: "general", body: generalComment });
    }
    for (const [pk, prog] of Object.entries(progress)) {
      const sepIdx = pk.indexOf("::");
      const shortLabel =
        sepIdx >= 0 ? `${pk.slice(0, sepIdx)}/${pk.slice(sepIdx + 2)}` : pk;
      if (prog.fileComment?.trim()) {
        pendingRows.push({
          key: `file::${pk}`,
          kind: "file",
          pathKey: pk,
          label: shortLabel,
          body: prog.fileComment,
        });
      }
      for (const lc of prog.lineComments) {
        if (!lc.body.trim()) continue;
        pendingRows.push({
          key: `line::${pk}::${lc.id}`,
          kind: "line",
          pathKey: pk,
          commentId: lc.id,
          label: shortLabel,
          lineMeta: t.commentLineMeta(lc.side, lc.startLine, lc.endLine),
          drifted: lc.drifted,
          body: lc.body,
        });
      }
    }

    const tabs: Array<{ id: "send" | "comments" | "history"; label: string }> = [
      { id: "send", label: t.paseoTabSend(draftCount) },
      { id: "comments", label: t.paseoTabComments(pendingRows.length) },
      { id: "history", label: t.paseoTabHistory(sentHistory.length) },
    ];

    return (
      <View
        style={{
          height: isNarrowPane ? undefined : effectiveDrawerH,
          flex: isNarrowPane ? 1 : undefined,
          borderTopWidth: isNarrowPane ? 0 : 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        {/* Razor-thin Cyber Neon Accent Strip */}
        {cyberMode && (
          <View style={{ flexDirection: "row", height: 2, width: "100%" }}>
            <View style={{ flex: 2, backgroundColor: CYBER_COLORS.accent }} />
            <View style={{ flex: 1, backgroundColor: CYBER_VIOLET }} />
            <View style={{ flex: 1, backgroundColor: CYBER_MAGENTA }} />
          </View>
        )}

        {/* Drag Handle to Resize Drawer Vertically (desktop & touch) */}
        {!isNarrowPane && (
          <View
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderGrant={(ev) => {
              dragStartRef.current = {
                y: ev.nativeEvent.pageY,
                height: effectiveDrawerH,
              };
            }}
            onResponderMove={(ev) => {
              const start = dragStartRef.current;
              if (!start) return;
              const dy = start.y - ev.nativeEvent.pageY;
              const next = Math.max(220, Math.min(maxDrawerH, Math.round(start.height + dy)));
              setDrawerExpanded(false);
              setDrawerHeight(next);
            }}
            onResponderRelease={() => {
              dragStartRef.current = null;
            }}
            style={
              {
                height: 10,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.surface0,
                borderBottomWidth: 1,
                borderColor: colors.border,
                cursor: "row-resize",
              } as never
            }
          >
            <View
              style={
                {
                  width: 48,
                  height: 3,
                  borderRadius: 2,
                  backgroundColor: cyberMode ? CYBER_COLORS.accent : colors.border,
                  ...(cyberMode ? neonGlow : {}),
                } as never
              }
            />
          </View>
        )}

        {/* Fixed Tab Header Row (always visible, never scrolls away) */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderBottomWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            {tabs.map((tab) => {
              const active = drawerTab === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="button"
                  onPress={() => {
                    setEditingItemKey(null);
                    setConfirmDeleteBatch(false);
                    if (tab.id === "send") {
                      void openSendPanel({ tab: "send" });
                    } else {
                      setDrawerTab(tab.id);
                    }
                  }}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: active ? colors.accent : colors.border,
                    backgroundColor: active ? accentBg : colors.surface1,
                  }}
                >
                  <Text
                    style={{
                      color: active ? colors.foreground : colors.foregroundMuted,
                      fontSize: 12,
                      fontWeight: active ? "600" : "400",
                    }}
                  >
                    {tab.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            {!isNarrowPane && (
              <Pressable
                accessibilityRole="button"
                onPress={() => setDrawerExpanded((v) => !v)}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: drawerExpanded ? colors.accent : colors.border,
                  backgroundColor: drawerExpanded ? accentBg : colors.surface1,
                }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {drawerExpanded ? `⤡ ${t.paseoRestoreDrawer}` : `⤢ ${t.paseoExpandDrawer}`}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSendOpen(false);
                setConfirmDeleteBatch(false);
                setEditingItemKey(null);
                if (isNarrowPane) setMobileView("diff");
              }}
              style={{ paddingHorizontal: 8, paddingVertical: 4 }}
            >
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{t.paseoClose}</Text>
            </Pressable>
          </View>
        </View>

        <ScrollView style={{ padding: 12 }}>
          <View style={{ gap: 10, paddingBottom: 16 }}>
            {drawerTab === "send" && (
              <>
                {draftCount > 0 ? (
                  <>
                    <TextInput
                      multiline
                      value={generalComment}
                      onChangeText={handleGeneralCommentChange}
                      placeholder={t.generalPlaceholder}
                      placeholderTextColor={colors.foregroundMuted}
                      style={{
                        color: colors.foreground,
                        backgroundColor: colors.surface0,
                        borderWidth: 1,
                        borderColor: colors.border,
                        borderRadius: 6,
                        padding: 8,
                        minHeight: 44,
                        fontSize: fontSm,
                      }}
                    />

                    {/* Compact Target Agent Dropdown (replaces flat pill wall) */}
                    <View style={{ gap: 6 }}>
                      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                        <Text style={{ color: colors.foregroundMuted, fontSize: fontSm, flexShrink: 0 }}>
                          {t.paseoTargetAgent}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => setAgentPickerOpen((v) => !v)}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 6,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                            borderRadius: 6,
                            borderWidth: 1,
                            borderColor:
                              agentPickerOpen
                                ? colors.accent
                                : (targetStatus === "matched_multi" || targetStatus === "pinned_missing") && !selectedAgentId
                                  ? warnHex
                                  : colors.border,
                            backgroundColor: colors.surface0,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                            {targetBadge && (
                              <View
                                style={{
                                  flexShrink: 0,
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                  borderRadius: 4,
                                  backgroundColor: targetBadge.bg,
                                }}
                              >
                                <Text style={{ color: targetBadge.color, fontSize: 12, fontWeight: "600" }}>
                                  {targetBadge.label}
                                </Text>
                              </View>
                            )}
                            <Text
                              numberOfLines={1}
                              style={{
                                flex: 1,
                                color: selectedAgentId ? colors.foreground : colors.foregroundMuted,
                                fontSize: fontSm,
                              }}
                            >
                              {selectedAgentId === "new"
                                ? t.paseoNewAgent
                                : selectedAgent
                                  ? `${selectedAgent.title} (${selectedAgent.provider})`
                                  : t.paseoTargetPickPlaceholder(batchMatchedAgentIds.length)}
                            </Text>
                          </View>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 0 }}>
                            {agentPickerOpen ? "▴" : "▾"}
                          </Text>
                        </Pressable>
                      </View>

                      {targetStatus === "matched_multi" && !selectedAgentId && (
                        <Text style={{ color: warnHex, fontSize: 12 }}>
                          ⚠ {t.paseoTargetMultiWarning(batchMatchedAgentIds.length)}
                        </Text>
                      )}
                      {targetStatus === "pinned_missing" && !selectedAgentId && (
                        <Text style={{ color: warnHex, fontSize: 12 }}>
                          ⚠ {t.paseoTargetPinnedMissingWarning}
                        </Text>
                      )}

                      {agentPickerOpen && (
                        <ScrollView
                          style={{
                            maxHeight: pickerMaxH,
                            borderWidth: 1,
                            borderColor: colors.border,
                            borderRadius: 6,
                            backgroundColor: colors.surface0,
                          }}
                        >
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              setSelectedAgentId("new");
                              setAgentPickerOpen(false);
                            }}
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: 8,
                              paddingVertical: 7,
                              borderBottomWidth: 1,
                              borderColor: colors.border,
                              backgroundColor: selectedAgentId === "new" ? accentBg : colors.surface0,
                            }}
                          >
                            <Text
                              style={{
                                color: colors.foreground,
                                fontSize: fontSm,
                                fontWeight: selectedAgentId === "new" ? "600" : "400",
                              }}
                            >
                              {selectedAgentId === "new" ? "● " : "○ "}
                              {t.paseoNewAgent}
                            </Text>
                          </Pressable>
                          {orderedAgents.map((ag) => {
                            const active = selectedAgentId === ag.id;
                            const isBatchMatch = batchMatchSet.has(ag.id);
                            const isPinnedThis = isPinnedAgent(ag);
                            const isAutoTab = Boolean(autoTabAgentId) && ag.id === autoTabAgentId;
                            return (
                              <Pressable
                                key={ag.id}
                                accessibilityRole="button"
                                onPress={() => {
                                  setSelectedAgentId(ag.id);
                                  setAgentPickerOpen(false);
                                }}
                                style={{
                                  flexDirection: "row",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  paddingHorizontal: 8,
                                  paddingVertical: 7,
                                  borderBottomWidth: 1,
                                  borderColor: colors.border,
                                  backgroundColor: active ? accentBg : colors.surface0,
                                }}
                              >
                                <Text
                                  numberOfLines={1}
                                  style={{
                                    flex: 1,
                                    color: active ? colors.foreground : colors.foregroundMuted,
                                    fontSize: fontSm,
                                    fontWeight: active ? "600" : "400",
                                  }}
                                >
                                  {active ? "● " : "○ "}
                                  {ag.title} ({ag.provider})
                                </Text>
                                {isPinnedThis ? (
                                  <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600", flexShrink: 0 }}>
                                    {t.paseoTargetPinnedBadge}
                                  </Text>
                                ) : isBatchMatch ? (
                                  <Text style={{ color: colors.statusSuccess, fontSize: 12, fontWeight: "600", flexShrink: 0 }}>
                                    {t.paseoTargetBatchTag}
                                  </Text>
                                ) : isAutoTab ? (
                                  <Text style={{ color: colors.foregroundMuted, fontSize: 12, flexShrink: 0 }}>
                                    {t.paseoTargetAutoTabTag}
                                  </Text>
                                ) : null}
                              </Pressable>
                            );
                          })}
                        </ScrollView>
                      )}
                    </View>

                    {selectedAgentId && selectedAgentId !== "new" && (
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                        <Text style={{ color: colors.foregroundMuted, fontSize: fontSm }}>{t.paseoIfBusy}</Text>
                        {(["queue", "interrupt"] as const).map((m) => (
                          <Pressable
                            key={m}
                            accessibilityRole="button"
                            onPress={() => setDeliveryMode(m)}
                            style={{
                              paddingHorizontal: 8,
                              paddingVertical: 4,
                              borderRadius: 6,
                              borderWidth: 1,
                              borderColor: deliveryMode === m ? colors.accent : colors.border,
                              backgroundColor: deliveryMode === m ? accentBg : colors.surface0,
                            }}
                          >
                            <Text style={{ color: colors.foreground, fontSize: fontSm }}>
                              {m === "queue" ? t.paseoQueueSafe : t.paseoInterruptNow}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                    )}

                    {Boolean(previewPrompt) && (
                      <View
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          backgroundColor: colors.surface0,
                          borderWidth: 1,
                          borderColor: colors.border,
                        }}
                      >
                        <Text numberOfLines={4} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                          {previewPrompt}
                        </Text>
                      </View>
                    )}

                    <View
                      style={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                      }}
                    >
                      <Pressable
                        accessibilityRole="button"
                        disabled={deletingBatch}
                        onPress={() => void handleClearBatch()}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: confirmDeleteBatch ? colors.statusDanger : colors.border,
                          backgroundColor: confirmDeleteBatch ? delBg : colors.surface0,
                          opacity: deletingBatch ? 0.6 : 1,
                        }}
                      >
                        <Text
                          style={{
                            color: confirmDeleteBatch ? colors.statusDanger : colors.foregroundMuted,
                            fontSize: fontSm,
                            fontWeight: confirmDeleteBatch ? "600" : "400",
                          }}
                        >
                          {deletingBatch
                            ? t.paseoDeletingBatch
                            : confirmDeleteBatch
                              ? t.paseoConfirmDeleteBatch
                              : t.paseoDeleteBatch}
                        </Text>
                      </Pressable>

                      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => void copyBatchMarkdown()}
                          style={{
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 6,
                            backgroundColor: colors.surface0,
                            borderWidth: 1,
                            borderColor: colors.border,
                          }}
                        >
                          <Text style={{ color: colors.foreground, fontSize: fontSm }}>{t.btnCopyMarkdown}</Text>
                        </Pressable>
                        {Boolean(liveComposer) && (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => void attachBatchToComposer()}
                            style={{
                              paddingHorizontal: 10,
                              paddingVertical: 6,
                              borderRadius: 6,
                              backgroundColor: colors.surface0,
                              borderWidth: 1,
                              borderColor: colors.accent,
                            }}
                          >
                            <Text style={{ color: colors.foreground, fontSize: fontSm, fontWeight: "500" }}>
                              {t.btnAttachPill}
                            </Text>
                          </Pressable>
                        )}
                        <Pressable
                          accessibilityRole="button"
                          disabled={!canSend}
                          onPress={() => void submitBatchReview()}
                          style={
                            {
                              paddingHorizontal: 14,
                              paddingVertical: 6,
                              borderRadius: 6,
                              backgroundColor: canSend ? colors.accent : colors.surface0,
                              borderWidth: 1,
                              borderColor: canSend ? colors.accent : colors.border,
                              opacity: canSend ? 1 : 0.55,
                              ...(canSend ? neonGlow : {}),
                            } as never
                          }
                        >
                          <Text
                            style={{
                              color: canSend ? accentBtnText : colors.foregroundMuted,
                              fontSize: fontSm,
                              fontWeight: "600",
                            }}
                          >
                            {sending ? t.paseoSending : t.btnSendToAgent(draftCount)}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  </>
                ) : (
                  <Text style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                    {t.paseoNoPendingDrafts}
                  </Text>
                )}
              </>
            )}

            {drawerTab === "comments" && (
              <>
                {pendingRows.length === 0 ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                    {t.paseoCommentsEmpty}
                  </Text>
                ) : (
                  pendingRows.map((row) => {
                    const isEditing = editingItemKey === row.key;
                    return (
                      <View
                        key={row.key}
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: isEditing ? colors.accent : colors.border,
                          backgroundColor: colors.surface0,
                          gap: 6,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                            {row.kind === "general" ? (
                              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                                {t.paseoGeneralCommentLabel}
                              </Text>
                            ) : (
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  setSelectedKey(row.pathKey);
                                  if (isNarrowPane) setMobileView("diff");
                                }}
                                style={{ flex: 1, minWidth: 0 }}
                              >
                                <Text numberOfLines={1} style={{ color: colors.accent, fontSize: 12, fontWeight: "500" }}>
                                  {row.label}
                                  {row.kind === "line" ? ` · ${row.lineMeta}` : ` · ${t.paseoFileNoteTag}`}
                                  {row.kind === "line" && row.drifted ? " ⚠" : ""}
                                </Text>
                              </Pressable>
                            )}
                          </View>
                          {!isEditing && (
                            <View style={{ flexDirection: "row", gap: 6, flexShrink: 0 }}>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  setEditingItemKey(row.key);
                                  setEditingItemText(row.body);
                                }}
                                style={{ paddingHorizontal: 6, paddingVertical: 2 }}
                              >
                                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                                  {t.paseoEdit}
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  if (row.kind === "general") {
                                    setGeneralComment("");
                                    void persistProgress("", toInputMap(progress));
                                  } else if (row.kind === "file") {
                                    saveFileComment(row.pathKey, "");
                                  } else {
                                    removeLineComment(row.pathKey, row.commentId);
                                  }
                                }}
                                style={{ paddingHorizontal: 6, paddingVertical: 2 }}
                              >
                                <Text style={{ color: colors.statusDanger, fontSize: 12 }}>
                                  {t.btnDelete}
                                </Text>
                              </Pressable>
                            </View>
                          )}
                        </View>
                        {isEditing ? (
                          <View style={{ gap: 6 }}>
                            <TextInput
                              multiline
                              autoFocus
                              value={editingItemText}
                              onChangeText={setEditingItemText}
                              style={{
                                color: colors.foreground,
                                backgroundColor: colors.surface1,
                                borderWidth: 1,
                                borderColor: colors.accent,
                                borderRadius: 6,
                                padding: 6,
                                minHeight: 40,
                                fontSize: fontSm,
                              }}
                            />
                            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  setEditingItemKey(null);
                                  setEditingItemText("");
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 3 }}
                              >
                                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                                  {t.btnCancel}
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                onPress={() => {
                                  if (row.kind === "general") {
                                    setGeneralComment(editingItemText);
                                    void persistProgress(editingItemText, toInputMap(progress));
                                  } else if (row.kind === "file") {
                                    saveFileComment(row.pathKey, editingItemText);
                                  } else {
                                    editLineComment(row.pathKey, row.commentId, editingItemText);
                                  }
                                  setEditingItemKey(null);
                                  setEditingItemText("");
                                }}
                                style={{
                                  paddingHorizontal: 10,
                                  paddingVertical: 3,
                                  borderRadius: 4,
                                  backgroundColor: colors.accent,
                                }}
                              >
                                <Text style={{ color: accentBtnText, fontSize: 12, fontWeight: "600" }}>
                                  {t.paseoSave}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : (
                          <Text style={{ color: colors.foreground, fontSize: fontSm }}>
                            {row.body}
                          </Text>
                        )}
                      </View>
                    );
                  })
                )}
              </>
            )}

            {drawerTab === "history" && (
              <>
                {sentHistory.length === 0 ? (
                  <Text style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                    {t.paseoNoSentHistory}
                  </Text>
                ) : (
                  sentHistory.map((item) => {
                    const expanded = expandedHistoryId === item.id;
                    return (
                      <View
                        key={item.id}
                        style={{
                          padding: 8,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.surface0,
                          gap: 6,
                        }}
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 12 }}>
                            {formatShortTime(item.sentAt)} · {item.commentCount} {lang === "zh" ? "条" : "item(s)"}
                            {item.targetAgentTitle ? ` → ${item.targetAgentTitle}` : ""}
                          </Text>
                          <View style={{ flexDirection: "row", gap: 6, flexShrink: 0 }}>
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => setExpandedHistoryId(expanded ? null : item.id)}
                              style={{ paddingHorizontal: 6, paddingVertical: 2 }}
                            >
                              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                                {expanded ? t.paseoHidePrompt : t.paseoViewPrompt}
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => void handleRestoreLast(item.id)}
                              style={{
                                paddingHorizontal: 6,
                                paddingVertical: 2,
                                borderRadius: 4,
                                borderWidth: 1,
                                borderColor: colors.border,
                              }}
                            >
                              <Text style={{ color: colors.accent, fontSize: 12 }}>
                                {t.paseoRestoreBatch}
                              </Text>
                            </Pressable>
                          </View>
                        </View>
                        {expanded && Boolean(item.prompt) && (
                          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                            {item.prompt}
                          </Text>
                        )}
                      </View>
                    );
                  })
                )}
              </>
            )}
          </View>
        </ScrollView>
      </View>
    );
  };

  return (
    <View
      onLayout={(ev) => {
        const w = Math.round(ev.nativeEvent.layout.width);
        const h = Math.round(ev.nativeEvent.layout.height);
        if (w > 0) {
          setContainerWidth((prev) => (Math.abs(w - prev) >= 8 ? w : prev));
        }
        if (h > 0) {
          setContainerHeight((prev) => (Math.abs(h - prev) >= 8 ? h : prev));
        }
      }}
      style={{
        flex: 1,
        minWidth: 0,
        width: "100%",
        maxWidth: "100%",
        overflow: "hidden",
        backgroundColor: colors.surface0,
      }}
    >
      {/* Razor-thin Top Cyberpunk Neon Accent Bar */}
      {cyberMode && (
        <View style={{ flexDirection: "row", height: 2, width: "100%" }}>
          <View style={{ flex: 2, backgroundColor: CYBER_COLORS.accent }} />
          <View style={{ flex: 1, backgroundColor: CYBER_VIOLET }} />
          <View style={{ flex: 1, backgroundColor: CYBER_MAGENTA }} />
        </View>
      )}

      {/* Top Workspace Header */}
      <View
        style={{
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View style={{ flex: 1, minWidth: 150, flexDirection: "row", alignItems: "center", gap: 8 }}>
          {!isNarrowPane && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={sidebarOpen ? t.sidebarCollapseTitle : t.sidebarExpandTitle}
              onPress={() => setSidebarOpen((v) => !v)}
              style={{
                paddingHorizontal: 7,
                paddingVertical: 3,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface0,
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: 12 }}>
                {sidebarOpen ? "◂" : "▸"}
              </Text>
            </Pressable>
          )}
          <Text
            numberOfLines={1}
            style={{ color: colors.foreground, fontSize: fontBase, fontWeight: "600" }}
          >
            {t.paseoRepoFileCount(dirtyRepos.length, sessionPool.length)}
          </Text>
          {scanError && (
            <Text numberOfLines={1} style={{ color: colors.statusDanger, fontSize: fontSm }}>
              {scanError}
            </Text>
          )}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, flexShrink: 1, maxWidth: "100%" }}>
          {isNarrowPane ? (
            <>
              <Pressable
                accessibilityRole="button"
                onPress={() => setMobileView("files")}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: mobileView === "files" ? colors.accent : colors.border,
                  backgroundColor: mobileView === "files" ? accentBg : colors.surface0,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: fontSm }}>
                  {t.mobileTabFiles} ({builtSidebar.totalFilteredCount})
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setMobileView("diff")}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: mobileView === "diff" ? colors.accent : colors.border,
                  backgroundColor: mobileView === "diff" ? accentBg : colors.surface0,
                }}
              >
                <Text style={{ color: colors.foreground, fontSize: fontSm }}>
                  {t.mobileTabDiff}
                </Text>
              </Pressable>
            </>
          ) : (
            <View
              style={{
                flexDirection: "row",
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                overflow: "hidden",
                backgroundColor: colors.surface0,
              }}
            >
              {(
                [
                  { id: "unified", label: t.viewUnified },
                  { id: "split", label: t.viewSplit },
                ] as const
              ).map((vm, idx) => {
                const active = effectiveViewMode === vm.id;
                return (
                  <Pressable
                    key={vm.id}
                    accessibilityRole="button"
                    onPress={() => {
                      setViewMode(vm.id);
                      if (vm.id === "split" && containerWidth > 0 && containerWidth < 760) {
                        setSidebarOpen(false);
                      }
                    }}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderLeftWidth: idx > 0 ? 1 : 0,
                      borderColor: colors.border,
                      backgroundColor: active ? colors.accent : colors.surface0,
                    }}
                  >
                    <Text
                      style={{
                        color: active ? accentBtnText : colors.foreground,
                        fontSize: 12,
                        fontWeight: active ? "600" : "400",
                      }}
                    >
                      {vm.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => void refreshAll()}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 4,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface0,
            }}
          >
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: fontSm }}>
              {loadingScan ? t.scanningBtn : t.refreshBtn}
            </Text>
          </Pressable>
          {(sentHistory.length > 0 || hasLastSent) && (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (sendOpen && drawerTab === "history") {
                  setSendOpen(false);
                  if (isNarrowPane) setMobileView("diff");
                } else {
                  setSendOpen(true);
                  setDrawerTab("history");
                  setConfirmDeleteBatch(false);
                  setEditingItemKey(null);
                  if (isNarrowPane) setMobileView("send");
                }
              }}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: sendOpen && drawerTab === "history" ? colors.accent : colors.border,
                backgroundColor: sendOpen && drawerTab === "history" ? accentBg : colors.surface0,
              }}
            >
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: fontSm }}>
                {t.paseoSentHistoryBtn(sentHistory.length || 1)}
              </Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              if (sendOpen && drawerTab === "send") {
                setSendOpen(false);
                if (isNarrowPane) setMobileView("diff");
              } else {
                void openSendPanel({ tab: draftCount > 0 ? "send" : "history" });
              }
            }}
            style={
              {
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor:
                  draftCount > 0
                    ? cyberMode
                      ? CYBER_MAGENTA
                      : colors.accent
                    : colors.surface0,
                borderWidth: 1,
                borderColor:
                  draftCount > 0
                    ? cyberMode
                      ? CYBER_MAGENTA
                      : colors.accent
                    : colors.border,
                ...(draftCount > 0 ? magentaGlow : {}),
              } as never
            }
          >
            <Text
              numberOfLines={1}
              style={{
                color: draftCount > 0 ? "#FFFFFF" : colors.foreground,
                fontSize: fontSm,
                fontWeight: "600",
              }}
            >
              {t.btnBatchSend(draftCount)}
            </Text>
          </Pressable>

          {/* Cyberpunk / Native Theme Toggle */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cyberMode ? "切换原生主题" : "切换赛博朋克主题"}
            onPress={() => setCyberMode((v) => !v)}
            style={
              {
                paddingHorizontal: 7,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: cyberMode ? CYBER_COLORS.accent : colors.border,
                backgroundColor: cyberMode ? accentBg : colors.surface0,
                ...(cyberMode ? neonGlow : {}),
              } as never
            }
          >
            <Text style={{ color: cyberMode ? CYBER_COLORS.accent : colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {cyberMode ? "⚡" : "◐"}
            </Text>
          </Pressable>

          {/* Language Switcher (中文 | EN) */}
          <View
            style={{
              flexDirection: "row",
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              overflow: "hidden",
              backgroundColor: colors.surface0,
            }}
          >
            {(
              [
                { id: "zh", label: "中文" },
                { id: "en", label: "EN" },
              ] as const
            ).map((item, idx) => {
              const active = lang === item.id;
              return (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  onPress={() => void handleSwitchLang(item.id)}
                  style={{
                    paddingHorizontal: 7,
                    paddingVertical: 4,
                    borderLeftWidth: idx > 0 ? 1 : 0,
                    borderColor: colors.border,
                    backgroundColor: active ? colors.accent : colors.surface0,
                  }}
                >
                  <Text
                    style={{
                      color: active ? accentBtnText : colors.foreground,
                      fontSize: 12,
                      fontWeight: active ? "600" : "400",
                    }}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </View>

      {banner && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setBanner(null)}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 6,
            backgroundColor: accentBg,
            borderBottomWidth: 1,
            borderColor: colors.border,
          }}
        >
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: fontSm }}>
            {banner} {t.paseoDismissHint}
          </Text>
        </Pressable>
      )}

      {/* Main Responsive Split / Mobile View */}
      {isNarrowPane ? (
        mobileView === "files" ? (
          renderFileSidebar()
        ) : mobileView === "send" ? (
          renderSendPane()
        ) : (
          renderDiffPane()
        )
      ) : (
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row" }}>
          {sidebarOpen && renderFileSidebar()}
          <View style={{ flex: 1, minWidth: 0 }}>
            {renderDiffPane()}
            {sendOpen && renderSendPane()}
          </View>
        </View>
      )}
    </View>
  );
}

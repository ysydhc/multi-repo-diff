import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import {
  buildHunkHighlightedSpans,
  type StyledCodeSpan,
} from "../../../packages/core/highlight.ts";
import {
  DEFAULT_UI_LOCALE,
  DEFAULT_VERIFICATION_MODE,
  getUiMessages,
  isActiveVerificationStatus,
  normalizeUiLocale,
  normalizeVerificationMode,
  type UiLocale,
} from "../../../packages/core/i18n.ts";
import {
  buildSidebarSections,
  computeScopedRepoVerifications,
  type SidebarTreeMode,
  type TreeFileLeaf,
  type TreeFolderNode,
  type TreeGroupSection,
} from "../../../packages/core/tree.ts";
import type {
  AgyProjectOption,
  DeviceChannelKind,
  DiffScope,
  LineCoverageState,
  RecentSessionOption,
  RepoDiffFile,
  RepoVerificationSummary,
  VerificationDisplayMode,
  VerificationLevel,
} from "../../../packages/core/types.ts";

interface DiscoveredRepo {
  repoKey: string;
  displayPath: string;
  entryPath: string;
  branch: string;
  isSymlink: boolean;
  isWorktree: boolean;
  isSubmodule: boolean;
}

interface DiffLine {
  type: "context" | "add" | "del" | "header";
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  coverage?: LineCoverageState;
}

interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

interface AnnotatedComment {
  id: string;
  side: "old" | "new";
  startLine: number;
  endLine: number;
  body: string;
  codeSnippet?: string;
  fileHashAtCreation?: string;
  createdAt: string;
  drifted: boolean;
}

interface FileProgress {
  status: "unread" | "seen" | "ignored";
  fileComment?: string;
  lineComments: AnnotatedComment[];
}

interface ScanPayload {
  lang?: UiLocale;
  verificationMode?: VerificationDisplayMode;
  activeProjectId?: string;
  projects?: AgyProjectOption[];
  sessionId?: string;
  sessionFileCount?: number;
  recentSessions?: RecentSessionOption[];
  rootPath: string;
  workspaceRoots?: string[];
  scope: DiffScope;
  repos: DiscoveredRepo[];
  repoVerifications?: Record<string, RepoVerificationSummary>;
  dirtyRepoCount: number;
  files: RepoDiffFile[];
  generalComment: string;
  progress: Record<string, FileProgress>;
  draftCount: number;
  hasLastSent: boolean;
  durationMs: number;
  error: string | null;
}

const SVG_CHEVRON_RIGHT = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>`;
const SVG_CHEVRON_DOWN = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6l4 4 4-4"/></svg>`;
const SVG_REFRESH = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7"/><path d="M13.5 2.5v2.8h-2.8"/></svg>`;
const SVG_GEAR = `<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.3"/><path d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/></svg>`;
const SVG_FILTER = `<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3.5h12l-4.6 5.2v3.8l-2.8-1.4V8.7L2 3.5z"/></svg>`;
const SVG_MORE = `<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>`;

const standaloneWebMode = Boolean(
  (window as unknown as { __MRD_STANDALONE__?: boolean }).__MRD_STANDALONE__,
);
const standaloneToken =
  (window as unknown as { __MRD_TOKEN__?: string }).__MRD_TOKEN__ ?? "";
let saveSeqCounter = 0;
let hunkSeqCounter = 0;
let userPickedLang = false;
let searchDebounceTimer: number | null = null;
let shellMounted = false;

const app = new App({ name: "MultiRepoDiff", version: "0.1.0" }, {});

const state = {
  lang: DEFAULT_UI_LOCALE as UiLocale,
  activeProjectId: "",
  projects: [] as AgyProjectOption[],
  customPathMode: false,
  customPathInput: "",
  verificationMode: DEFAULT_VERIFICATION_MODE as VerificationDisplayMode,
  sessionMode: "session" as "session" | "all",
  sessionId: "",
  pinnedSessionId: "",
  hostSessionId: "",
  userPinnedSession: false,
  recentSessions: [] as RecentSessionOption[],
  connected: false,
  canMessage: false,
  canUpdateContext: false,
  rootPath: "@workspace",
  workspaceRoots: [] as string[],
  scope: "smart" as DiffScope,
  viewMode: "unified" as "unified" | "split",
  treeMode: "tree" as SidebarTreeMode,
  searchQuery: "",
  hideViewed: false,
  onlyUnverified: false,
  collapsedIds: new Set<string>(),
  initializedDefaultsForRoot: "",
  repoFilter: "ALL",
  repos: [] as DiscoveredRepo[],
  repoVerifications: {} as Record<string, RepoVerificationSummary>,
  files: [] as RepoDiffFile[],
  orderedKeys: [] as string[],
  selectedKey: null as string | null,
  generalComment: "",
  progress: {} as Record<string, FileProgress>,
  draftCount: 0,
  hasLastSent: false,
  loading: true,
  banner: "",
  hunkStatus: "loading" as "loading" | "ok" | "binary" | "too_large" | "missing",
  hunks: [] as DiffHunk[],
  uncoveredLines: [] as number[],
  totalChangedLines: 0,
  currentFileHash: "",
  activeDraft: null as {
    side: "old" | "new";
    startLine: number;
    endLine: number;
    snippet: string;
  } | null,
  draftInput: "",
  fileNoteOpen: false,
  confirmDiscardKey: null as string | null,
  confirmDiscardHunkKey: null as string | null,
};

function esc(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function splitDirAndBase(relPath: string): { dir: string; base: string } {
  const idx = relPath.lastIndexOf("/");
  if (idx === -1) return { dir: "", base: relPath };
  return { dir: relPath.slice(0, idx), base: relPath.slice(idx + 1) };
}

function statusBadge(status: string): { code: string; cls: string } {
  switch (status) {
    case "added":
      return { code: "A", cls: "st-add" };
    case "deleted":
      return { code: "D", cls: "st-del" };
    case "renamed":
      return { code: "R", cls: "st-ren" };
    case "untracked":
      return { code: "U", cls: "st-ut" };
    case "binary":
      return { code: "BIN", cls: "st-ut" };
    default:
      return { code: "M", cls: "st-mod" };
  }
}

function verTone(level?: VerificationLevel): { cls: string; icon: string } {
  switch (level) {
    case "pass":
      return { cls: "ver-pass", icon: "✓" };
    case "partial":
      return { cls: "ver-warn", icon: "◐" };
    case "stale":
      return { cls: "ver-warn", icon: "↻" };
    case "fail":
      return { cls: "ver-fail", icon: "✕" };
    case "na":
      return { cls: "ver-na", icon: "—" };
    default:
      return { cls: "ver-none", icon: "○" };
  }
}

function covGutterAttr(cov?: LineCoverageState): { cls: string; title: string } {
  const t = getUiMessages(state.lang);
  switch (cov) {
    case "e2e":
      return { cls: "cov-e2e", title: t.covE2eTitle };
    case "unit_only":
      return { cls: "cov-unit", title: t.covUnitTitle };
    case "uncovered":
      return { cls: "cov-miss", title: t.covMissTitle };
    default:
      return { cls: "cov-none", title: "" };
  }
}

function collectUncoveredDiffLines(
  selectedFile: RepoDiffFile | null,
): Array<{ line: number; snippet: string }> {
  if (!selectedFile) return [];
  const out: Array<{ line: number; snippet: string }> = [];
  const seen = new Set<number>();
  const fileUncovSet = new Set(selectedFile.verification?.uncoveredLines ?? state.uncoveredLines);
  for (const hunk of state.hunks) {
    for (const ln of hunk.lines) {
      if (ln.type === "add" && ln.newLineNumber && !seen.has(ln.newLineNumber)) {
        if (ln.coverage === "uncovered" || fileUncovSet.has(ln.newLineNumber)) {
          seen.add(ln.newLineNumber);
          out.push({ line: ln.newLineNumber, snippet: ln.content });
        }
      }
    }
  }
  return out;
}

async function callBackend<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
  if (standaloneWebMode) {
    const resp = await fetch(`/api/${toolName}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-MRD-Token": standaloneToken,
      },
      body: JSON.stringify(args),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return (await resp.json()) as T;
  }
  const res = await app.callServerTool({ name: toolName, arguments: args });
  if (res.isError) {
    const msg = res.content?.map((c) => ("text" in c ? c.text : "")).join(" ") || "Tool error";
    throw new Error(msg);
  }
  return res.structuredContent as T;
}

function getSessionScopedFiles(): RepoDiffFile[] {
  if (state.sessionMode === "all") return state.files;
  return state.files.filter((f) => Boolean(f.inCurrentSession));
}

function computeFilteredFiles(): RepoDiffFile[] {
  const pool = getSessionScopedFiles();
  if (state.repoFilter === "ALL") return pool;
  const matched = pool.filter((f) => f.repoKey === state.repoFilter);
  if (matched.length === 0 && pool.length > 0) {
    state.repoFilter = "ALL";
    return pool;
  }
  return matched;
}

function computeVisibleOrderedKeys(): string[] {
  const sessionPool = getSessionScopedFiles();
  const baseFiles = computeFilteredFiles();
  const effectiveRepoVers =
    state.sessionMode === "session"
      ? computeScopedRepoVerifications(sessionPool, state.repoVerifications)
      : state.repoVerifications;
  const built = buildSidebarSections({
    files: baseFiles,
    progress: state.progress,
    repoVerifications: effectiveRepoVers,
    mode: state.treeMode,
    lang: state.lang,
    searchQuery: state.searchQuery,
    hideViewed: state.hideViewed,
    onlyUnverified: state.onlyUnverified,
  });
  return built.orderedVisibleKeys;
}

function syncSelectedKeyToActiveScope(): boolean {
  const orderedKeys = computeVisibleOrderedKeys();
  state.orderedKeys = orderedKeys;
  if (!state.selectedKey || !orderedKeys.includes(state.selectedKey)) {
    const nextKey = orderedKeys[0] ?? null;
    const changed = nextKey !== state.selectedKey;
    state.selectedKey = nextKey;
    state.confirmDiscardKey = null;
    state.confirmDiscardHunkKey = null;
    state.fileNoteOpen = false;
    state.activeDraft = null;
    if (state.selectedKey) {
      if (changed) void loadSelectedHunks(false);
    } else {
      state.hunks = [];
      state.uncoveredLines = [];
      state.totalChangedLines = 0;
      state.currentFileHash = "";
      state.hunkStatus = "ok";
    }
    return changed;
  }
  return false;
}

function applyScanPayload(payload: ScanPayload) {
  if (payload.lang && !userPickedLang) {
    state.lang = normalizeUiLocale(payload.lang);
  }
  if (payload.verificationMode) {
    state.verificationMode = normalizeVerificationMode(payload.verificationMode);
  }
  if (payload.activeProjectId !== undefined) {
    state.activeProjectId = payload.activeProjectId || "";
  }
  if (Array.isArray(payload.projects)) {
    state.projects = payload.projects;
  }
  if (payload.sessionId) {
    state.sessionId = payload.sessionId;
  }
  if (Array.isArray(payload.recentSessions)) {
    state.recentSessions = payload.recentSessions;
  }
  document.documentElement.lang = state.lang === "en" ? "en" : "zh-CN";
  state.rootPath = payload.rootPath ?? state.rootPath;
  if (!state.rootPath.startsWith("@project:") && state.rootPath !== "@workspace") {
    state.customPathInput = state.rootPath;
    if (state.projects.length > 0 && !state.activeProjectId) {
      state.customPathMode = true;
    }
  } else {
    state.customPathMode = false;
  }
  if (Array.isArray(payload.workspaceRoots) && payload.workspaceRoots.length > 0) {
    state.workspaceRoots = payload.workspaceRoots;
  }
  state.scope = payload.scope || state.scope;
  state.repos = payload.repos || [];
  state.repoVerifications = payload.repoVerifications || {};
  state.files = payload.files || [];
  state.generalComment = payload.generalComment ?? "";
  state.progress = payload.progress || {};
  state.draftCount = payload.draftCount ?? 0;
  state.hasLastSent = Boolean(payload.hasLastSent);
  state.loading = false;
  if (payload.error) state.banner = payload.error;

  if (state.initializedDefaultsForRoot !== state.rootPath) {
    state.initializedDefaultsForRoot = state.rootPath;
    state.collapsedIds.clear();
    const built = buildSidebarSections({
      files: state.files,
      progress: state.progress,
      repoVerifications: state.repoVerifications,
      mode: state.treeMode,
      lang: state.lang,
    });
    for (const sec of built.sections) {
      if (sec.defaultCollapsed) state.collapsedIds.add(sec.id);
    }
  }

  syncSelectedKeyToActiveScope();
  renderAll();
}

let scanSeqCounter = 0;

async function triggerScan(
  customRoot?: string,
  customScope?: DiffScope,
  forceRefresh = false,
) {
  const seq = ++scanSeqCounter;
  state.loading = true;
  renderTopbar();
  try {
    const targetRoot = (customRoot ?? state.rootPath).trim();
    const targetScope = customScope ?? state.scope;
    const effectiveSessionArg = state.userPinnedSession
      ? state.pinnedSessionId || "@auto"
      : state.hostSessionId || state.pinnedSessionId || "@auto";
    const data = await callBackend<ScanPayload>("app_scan", {
      ...(targetRoot ? { cwd: targetRoot } : {}),
      sessionId: effectiveSessionArg,
      scope: targetScope,
      forceRefresh,
    });
    if (seq !== scanSeqCounter) return;
    const prevKey = state.selectedKey;
    applyScanPayload(data);
    if (prevKey && state.selectedKey === prevKey && (forceRefresh || customScope !== undefined)) {
      void loadSelectedHunks(false);
    }
  } catch (err) {
    if (seq !== scanSeqCounter) return;
    state.loading = false;
    state.banner = err instanceof Error ? err.message : String(err);
    renderAll();
  }
}

async function loadSelectedHunks(forceLarge = false) {
  const reqKey = state.selectedKey;
  if (!reqKey) return;
  const seq = ++hunkSeqCounter;
  const reqRoot = state.rootPath || "@workspace";
  const reqScope = state.scope;
  state.hunkStatus = "loading";
  state.hunks = [];
  state.uncoveredLines = [];
  state.totalChangedLines = 0;
  state.currentFileHash = "";
  state.activeDraft = null;
  renderDiffArea();
  try {
    const res = await callBackend<{
      status: "ok" | "binary" | "too_large" | "missing";
      hunks: DiffHunk[];
      uncoveredLines?: number[];
      totalChangedLines: number;
      fileHash: string;
      error: string | null;
    }>("app_hunks", {
      cwd: reqRoot,
      pathKey: reqKey,
      scope: reqScope,
      forceLarge,
    });
    if (seq !== hunkSeqCounter || state.selectedKey !== reqKey) return;
    state.hunkStatus = res.status;
    state.hunks = res.hunks || [];
    state.uncoveredLines = res.uncoveredLines || [];
    state.totalChangedLines = res.totalChangedLines || 0;
    state.currentFileHash = res.fileHash || "";
    if (res.error) {
      state.banner = res.error;
      renderBanner();
    }
  } catch (err) {
    if (seq !== hunkSeqCounter || state.selectedKey !== reqKey) return;
    state.hunkStatus = "missing";
    state.banner = err instanceof Error ? err.message : String(err);
    renderBanner();
  }
  renderDiffArea();
}

function stripDrifted(progMap: Record<string, FileProgress>) {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(progMap)) {
    clean[k] = {
      status: v.status,
      ...(v.fileComment ? { fileComment: v.fileComment } : {}),
      lineComments: v.lineComments.map(({ drifted: _d, ...rest }) => rest),
    };
  }
  return clean;
}

async function saveDraftState(mode: "diff" | "sidebar" | "both" = "both") {
  const seq = ++saveSeqCounter;
  const saved = await callBackend<{
    generalComment: string;
    progress: Record<string, FileProgress>;
    draftCount: number;
    hasLastSent: boolean;
  }>("app_save_draft", {
    cwd: state.rootPath || "@workspace",
    scope: state.scope,
    generalComment: state.generalComment,
    files: stripDrifted(state.progress),
  });
  if (seq !== saveSeqCounter) return;
  state.generalComment = saved.generalComment;
  state.progress = saved.progress;
  state.draftCount = saved.draftCount;
  state.hasLastSent = saved.hasLastSent;
  if (mode === "sidebar" || mode === "both") renderSidebarTreeSlot();
  if (mode === "diff" || mode === "both") renderDiffArea();
  renderBottombar();
}

function buildSplitRows(lines: DiffLine[]) {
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
      i += 1;
      continue;
    }
    const dels: Array<{ ln: DiffLine; idx: number }> = [];
    const adds: Array<{ ln: DiffLine; idx: number }> = [];
    while (i < lines.length && lines[i]!.type === "del") {
      dels.push({ ln: lines[i]!, idx: i });
      i += 1;
    }
    while (i < lines.length && lines[i]!.type === "add") {
      adds.push({ ln: lines[i]!, idx: i });
      i += 1;
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k += 1) {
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

function renderCodeSpansHtml(
  ln: DiffLine | null,
  spans: readonly StyledCodeSpan[] | undefined,
): string {
  if (!ln) return "";
  const prefix = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";
  const pCls = ln.type === "add" ? "pfx-add" : ln.type === "del" ? "pfx-del" : "pfx-ctx";
  const wdCls = ln.type === "add" ? "wd-add" : "wd-del";
  const list =
    spans && spans.length > 0
      ? spans
      : [{ text: ln.content, syntax: "plain" as const, changed: false }];
  const body = list
    .map((sp) => {
      const sCls = sp.syntax !== "plain" ? `syn-${sp.syntax}` : "";
      const cCls = sp.changed ? wdCls : "";
      const cls = `${sCls} ${cCls}`.trim();
      return cls ? `<span class="${cls}">${esc(sp.text)}</span>` : esc(sp.text);
    })
    .join("");
  return `<span class="${pCls}">${prefix} </span>${body}`;
}

function renderCompactFileVerBadges(f: RepoDiffFile): string {
  if (state.verificationMode === "off") return "";
  const v = f.verification;
  if (!v) return "";
  const t = getUiMessages(state.lang);
  const parts: string[] = [];
  const showUnit =
    state.verificationMode === "always"
      ? v.unitStatus !== "na"
      : isActiveVerificationStatus(v.unitStatus);
  const showDev =
    state.verificationMode === "always"
      ? v.deviceStatus !== "na"
      : isActiveVerificationStatus(v.deviceStatus);
  const devShort = v.deviceKind === "e2e" ? t.e2eShort : t.deviceShort;
  if (showUnit) {
    const tone = verTone(v.unitStatus);
    const tip = `${t.unitShort}: ${t.verLevelLabel(v.unitStatus)}${
      v.unitPct !== null ? ` (${v.unitPct}%)` : ""
    }`;
    parts.push(`<span class="v-dot ${tone.cls}" title="${esc(tip)}">${esc(t.unitShort)}${tone.icon}</span>`);
  }
  if (showDev) {
    const tone = verTone(v.deviceStatus);
    const tip = `${devShort}: ${t.verLevelLabel(v.deviceStatus)}${
      v.devicePct !== null ? ` (${v.devicePct}%)` : ""
    }`;
    parts.push(`<span class="v-dot ${tone.cls}" title="${esc(tip)}">${esc(devShort)}${tone.icon}</span>`);
  }
  return parts.join("");
}

function renderTreeNodes(
  nodes: ReadonlyArray<TreeFolderNode | TreeFileLeaf>,
  depth: number,
): string {
  const indentPx = 10 + depth * 13;
  const isSearching = Boolean(state.searchQuery.trim());

  return nodes
    .map((node) => {
      if (node.kind === "folder") {
        const collapsed = !isSearching && state.collapsedIds.has(node.id);
        const caret = collapsed ? SVG_CHEVRON_RIGHT : SVG_CHEVRON_DOWN;
        return `
          <div class="tree-folder" style="padding-left:${indentPx}px" data-action="toggle-node" data-nid="${esc(node.id)}">
            <span class="tree-caret">${caret}</span>
            <span class="folder-label" title="${esc(node.label)}">${esc(node.label)}</span>
            <span class="folder-count">${node.fileCount}</span>
          </div>
          ${collapsed ? "" : `<div class="tree-children">${renderTreeNodes(node.children, depth + 1)}</div>`}
        `;
      }

      const f = node.file;
      const badge = statusBadge(f.status);
      const selected = f.pathKey === state.selectedKey;
      const muted = node.reviewStatus === "ignored" || node.reviewStatus === "seen";
      const mark = node.reviewStatus === "seen" ? "✓ " : node.reviewStatus === "ignored" ? "⊘ " : "";
      const vBadges = renderCompactFileVerBadges(f);
      return `
        <div class="tree-file ${selected ? "selected" : ""} ${muted ? "muted" : ""}"
             style="padding-left:${indentPx + 4}px"
             data-action="select-file"
             data-key="${esc(f.pathKey)}"
             title="${esc(f.repoKey !== "." ? `${f.repoDisplayPath}/${f.path}` : f.path)}">
          <span class="status-pill ${badge.cls}">${badge.code}</span>
          <span class="leaf-name">${mark}${esc(node.baseName)}</span>
          <span class="leaf-meta">
            ${vBadges}
            ${node.commentCount > 0 ? `<span class="stat-cmt">${node.commentCount}${node.hasDrift ? "!" : ""}</span>` : ""}
            ${f.additions > 0 ? `<span class="stat-add">+${f.additions}</span>` : ""}
            ${f.deletions > 0 ? `<span class="stat-del">-${f.deletions}</span>` : ""}
          </span>
        </div>
      `;
    })
    .join("");
}

function renderSidebarTreeHtml(sections: readonly TreeGroupSection[]): string {
  const t = getUiMessages(state.lang);
  if (sections.length === 0) {
    if (state.loading) {
      return `<div class="empty-msg">${esc(t.emptyScanning)}</div>`;
    }
    if (
      state.sessionMode === "session" &&
      !state.searchQuery &&
      !state.hideViewed &&
      !state.onlyUnverified
    ) {
      const sessionCnt = state.files.filter((f) => Boolean(f.inCurrentSession)).length;
      const otherCnt = Math.max(0, state.files.length - sessionCnt);
      if (sessionCnt === 0) {
        return `<div class="empty-msg">
          <div>${esc(t.emptySessionClean)}</div>
          ${
            otherCnt > 0
              ? `<div class="empty-sub">${esc(t.emptySessionOtherHint(otherCnt))}</div>
                 <button class="btn" data-action="session-mode" data-mode="all" style="margin-top:8px;">
                   ${esc(t.btnViewAllSessions(state.files.length))}
                 </button>`
              : ""
          }
        </div>`;
      }
    }
    return `<div class="empty-msg">${
      state.searchQuery || state.hideViewed || state.onlyUnverified
        ? esc(t.emptyFiltered)
        : esc(t.emptyClean)
    }</div>`;
  }

  const isSearching = Boolean(state.searchQuery.trim());
  return sections
    .map((sec) => {
      const collapsed = !isSearching && state.collapsedIds.has(sec.id);
      const caret = collapsed ? SVG_CHEVRON_RIGHT : SVG_CHEVRON_DOWN;
      const rv = sec.repoVerification;
      const showUnitPill =
        state.verificationMode !== "off" &&
        rv &&
        (state.verificationMode === "always"
          ? rv.unitStatus !== "na"
          : isActiveVerificationStatus(rv.unitStatus));
      const showDevPill =
        state.verificationMode !== "off" &&
        rv &&
        (state.verificationMode === "always"
          ? rv.deviceStatus !== "na" || rv.deviceKind === "e2e"
          : rv.deviceApplicable && isActiveVerificationStatus(rv.deviceStatus));
      const ruTone = showUnitPill ? verTone(rv!.unitStatus) : null;
      const rdStatus = rv?.deviceStatus === "na" ? "unverified" : rv?.deviceStatus;
      const rdTone = showDevPill ? verTone(rdStatus) : null;
      const repoDevShort = rv?.deviceKind === "e2e" ? t.e2eShort : t.deviceShort;
      const repoVerHtml =
        (ruTone
          ? `<span class="ver-pill ${ruTone.cls}" title="${esc(
              `${t.unitShort}: ${t.verLevelLabel(rv!.unitStatus)}${
                rv!.unitPct !== null ? ` (${rv!.unitPct}%)` : ""
              }`,
            )}">${esc(t.unitShort)}${ruTone.icon}</span>`
          : "") +
        (rdTone
          ? `<span class="ver-pill ${rdTone.cls}" title="${esc(
              `${repoDevShort}: ${t.verLevelLabel(rdStatus)}${
                rv!.devicePct !== null ? ` (${rv!.devicePct}%)` : ""
              }`,
            )}">${esc(repoDevShort)}${rdTone.icon}</span>`
          : "");
      return `
        <div class="tree-section">
          <div class="section-header" data-action="toggle-node" data-nid="${esc(sec.id)}">
            <div class="sec-left">
              <span class="tree-caret">${caret}</span>
              <span class="sec-title" title="${esc(sec.title)}">${esc(sec.title)}</span>
              ${sec.badge ? `<span class="sec-badge">${esc(sec.badge)}</span>` : ""}
              ${sec.subtitle ? `<span class="sec-branch" title="${esc(sec.subtitle)}">${esc(sec.subtitle)}</span>` : ""}
            </div>
            <div class="sec-right">
              ${repoVerHtml}
              ${sec.commentCount > 0 ? `<span class="stat-cmt">${sec.commentCount}</span>` : ""}
              <span class="sec-count">${sec.fileCount}</span>
            </div>
          </div>
          ${collapsed ? "" : `<div class="sec-body">${renderTreeNodes(sec.nodes, 0)}</div>`}
        </div>
      `;
    })
    .join("");
}

function collectAllCollapsibleIds(sections: readonly TreeGroupSection[]): string[] {
  const ids: string[] = [];
  const walk = (nodes: ReadonlyArray<TreeFolderNode | TreeFileLeaf>) => {
    for (const n of nodes) {
      if (n.kind === "folder") {
        ids.push(n.id);
        walk(n.children);
      }
    }
  };
  for (const s of sections) {
    ids.push(s.id);
    walk(s.nodes);
  }
  return ids;
}

function renderDiffContent(selectedFile: RepoDiffFile, fp: FileProgress): string {
  const t = getUiMessages(state.lang);
  if (state.hunkStatus === "loading") {
    return `<div class="empty-msg">${esc(t.loadingHunks)}</div>`;
  }
  if (state.hunkStatus === "binary") {
    return `<div class="empty-msg">${esc(t.binaryChanged(selectedFile.path))}</div>`;
  }
  if (state.hunkStatus === "too_large") {
    return `<div class="empty-msg">
      <div>${esc(t.largeDiffCollapsed(state.totalChangedLines))}</div>
      <button class="btn primary" data-action="force-large" style="margin-top:8px;">${esc(t.loadFullDiff)}</button>
    </div>`;
  }
  if (state.hunks.length === 0) {
    return `<div class="empty-msg">${esc(t.noLineChanges)}</div>`;
  }

  const commentsByKey = new Map<string, AnnotatedComment[]>();
  for (const c of fp.lineComments) {
    const key = `${c.side}:${c.endLine}`;
    const list = commentsByKey.get(key) ?? [];
    list.push(c);
    commentsByKey.set(key, list);
  }

  const renderCommentCards = (side: "old" | "new", lineNo: number | null): string => {
    if (!lineNo) return "";
    const bucket = commentsByKey.get(`${side}:${lineNo}`) ?? [];
    const cards = bucket
      .map((c) => {
        const sLn = Math.max(1, Math.trunc(Number(c.startLine) || 1));
        const eLn = Math.max(sLn, Math.trunc(Number(c.endLine) || sLn));
        return `
      <div class="comment-card ${c.drifted ? "drifted" : ""}">
        <div class="comment-meta">
          <span>${esc(t.commentLineMeta(c.side, sLn, eLn))} ${
            c.drifted ? esc(t.commentDriftedNote) : ""
          }</span>
          <button class="link-danger" data-action="del-comment" data-cid="${esc(c.id)}">${esc(
            t.btnDelete,
          )}</button>
        </div>
        <div class="comment-body">${esc(c.body)}</div>
      </div>`;
      })
      .join("");

    const isDrafting =
      state.activeDraft && state.activeDraft.side === side && state.activeDraft.endLine === lineNo;
    const editor = isDrafting
      ? `<div class="draft-editor">
          <div class="comment-meta">${esc(
            t.draftEditorMeta(side, state.activeDraft.startLine, state.activeDraft.endLine),
          )}</div>
          <textarea id="inline-draft-box" rows="3" placeholder="${esc(t.draftPlaceholder)}">${esc(
            state.draftInput,
          )}</textarea>
          <div class="editor-actions">
            <button class="btn" data-action="cancel-draft">${esc(t.btnCancel)}</button>
            <button class="btn primary" data-action="save-draft">${esc(t.btnSaveComment)}</button>
          </div>
        </div>`
      : "";
    return cards + editor;
  };

  return state.hunks
    .map((hunk, hIdx) => {
      const hunkSpans = buildHunkHighlightedSpans(hunk.lines, selectedFile.path);
      const expandBtn =
        hunk.newStart > 1
          ? `<button class="link-btn" data-action="expand-ctx" data-hidx="${hIdx}">${esc(
              t.expandContextBtn,
            )}</button>`
          : "";
      const hunkConfirmId = `${selectedFile.pathKey}#${hIdx}`;
      const canEditHunk =
        state.scope !== "head-1" && selectedFile.uncommitted !== false;
      const hunkActionBtns =
        state.scope === "staged"
          ? `<button class="link-btn" data-action="apply-hunk" data-mode="unstage" data-hidx="${hIdx}">${esc(
              t.btnUnstageHunk,
            )}</button>`
          : canEditHunk
            ? `<button class="link-ok" data-action="apply-hunk" data-mode="stage" data-hidx="${hIdx}">${esc(
                t.btnStageHunk,
              )}</button>${
                state.confirmDiscardHunkKey === hunkConfirmId
                  ? `<button class="link-danger" style="font-weight:600;" data-action="apply-hunk" data-mode="discard" data-hidx="${hIdx}">${esc(
                      t.btnConfirmDiscardHunk,
                    )}</button>`
                  : `<button class="link-danger" data-action="ask-discard-hunk" data-hidx="${hIdx}">${esc(
                      t.btnDiscardHunk,
                    )}</button>`
              }`
            : "";
      const headerHtml = `<div class="hunk-header"><span class="hunk-range">${esc(
        hunk.header,
      )}</span><span class="hunk-actions">${expandBtn}${hunkActionBtns}</span></div>`;

      if (state.viewMode === "split") {
        const splitRows = buildSplitRows(hunk.lines);
        const body = splitRows
          .map(({ left, leftIdx, right, rightIdx }) => {
            const lNum = left?.oldLineNumber ?? null;
            const rNum = right?.newLineNumber ?? null;
            const lCls = left?.type === "del" ? "line-del" : left ? "" : "line-empty";
            const rCls = right?.type === "add" ? "line-add" : right ? "" : "line-empty";
            const rCov = right ? covGutterAttr(right.coverage) : { cls: "cov-none", title: "" };
            return `<div class="split-row">
              <div class="split-cell ${lCls}" ${
                lNum
                  ? `data-action="pick-line" data-side="old" data-line="${lNum}" data-snippet="${esc(left?.content ?? "")}"`
                  : ""
              }>
                <span class="ln">${lNum ?? ""}</span>
                <span class="code">${renderCodeSpansHtml(left, leftIdx >= 0 ? hunkSpans[leftIdx] : undefined)}</span>
              </div>
              <div class="split-cell ${rCls} ${rCov.cls}" ${
                rCov.title ? `title="${esc(rCov.title)}"` : ""
              } ${
                rNum
                  ? `data-action="pick-line" data-side="new" data-line="${rNum}" data-snippet="${esc(right?.content ?? "")}"`
                  : ""
              }>
                <span class="ln">${rNum ?? ""}</span>
                <span class="code">${renderCodeSpansHtml(right, rightIdx >= 0 ? hunkSpans[rightIdx] : undefined)}</span>
              </div>
            </div>
            ${left?.type === "del" ? renderCommentCards("old", lNum) : ""}
            ${right ? renderCommentCards("new", rNum) : ""}`;
          })
          .join("");
        return `<div class="hunk-block">${headerHtml}${body}</div>`;
      }

      const unifiedBody = hunk.lines
        .map((ln, lIdx) => {
          const side: "old" | "new" = ln.type === "del" ? "old" : "new";
          const lineNo = side === "old" ? ln.oldLineNumber : ln.newLineNumber;
          const rowCls = ln.type === "add" ? "line-add" : ln.type === "del" ? "line-del" : "";
          const cov = ln.type !== "del" ? covGutterAttr(ln.coverage) : { cls: "cov-none", title: "" };
          return `<div class="diff-row ${rowCls} ${cov.cls}" ${
            cov.title ? `title="${esc(cov.title)}"` : ""
          } ${
            lineNo
              ? `data-action="pick-line" data-side="${side}" data-line="${lineNo}" data-snippet="${esc(ln.content)}"`
              : ""
          }>
            <span class="ln ln-old">${ln.oldLineNumber ?? ""}</span>
            <span class="ln ln-new"><span class="ln-plus">+</span><span class="ln-num">${ln.newLineNumber ?? ""}</span></span>
            <span class="code">${renderCodeSpansHtml(ln, hunkSpans[lIdx])}</span>
          </div>${renderCommentCards(side, lineNo)}`;
        })
        .join("");

      return `<div class="hunk-block">${headerHtml}${unifiedBody}</div>`;
    })
    .join("");
}

let currentSectionsCache: TreeGroupSection[] = [];

function ensureShellMounted() {
  if (shellMounted) return;
  const root = document.getElementById("app");
  if (!root) return;
  root.innerHTML = `
    <div class="shell">
      <div id="slot-topbar"></div>
      <div id="slot-banner"></div>
      <div class="workspace-body">
        <div class="sidebar">
          <div id="slot-sidebar-head" class="sidebar-toolbar"></div>
          <div id="slot-sidebar-tree" class="sidebar-scroll"></div>
        </div>
        <div id="slot-diff-pane" class="diff-pane"></div>
      </div>
      <div id="slot-bottombar"></div>
    </div>
  `;
  shellMounted = true;
}

function renderTopbar() {
  ensureShellMounted();
  const el = document.getElementById("slot-topbar");
  if (!el) return;
  const t = getUiMessages(state.lang);

  const hasProjects = !standaloneWebMode && state.projects.length > 0;
  const selectedProjVal = state.customPathMode
    ? "@custom"
    : state.activeProjectId
      ? `@project:${state.activeProjectId}`
      : state.projects.length > 0
        ? "@custom"
        : "@workspace";

  const projectPickerHtml = hasProjects
    ? `<select id="project-select" class="select-ctrl project-select" title="${esc(
        t.projectSelectTitle,
      )}">
        ${state.projects
          .map((p) => {
            const val = `@project:${p.projectId}`;
            return `<option value="${esc(val)}" ${
              selectedProjVal === val ? "selected" : ""
            }>${esc(t.projectOptionLabel(p.name, p.folderCount))}</option>`;
          })
          .join("")}
        <option value="@custom" ${selectedProjVal === "@custom" ? "selected" : ""}>${esc(
          t.projectCustomOption,
        )}</option>
      </select>`
    : state.workspaceRoots.length > 1
      ? `<select id="ws-quick-select" class="select-ctrl ws-select">
          <option value="@workspace" ${state.rootPath === "@workspace" ? "selected" : ""}>${esc(
            t.allWorkspaces(state.workspaceRoots.length),
          )}</option>
          ${state.workspaceRoots
            .map(
              (r) =>
                `<option value="${esc(r)}" ${state.rootPath === r ? "selected" : ""}>${esc(
                  r.split("/").slice(-2).join("/"),
                )}</option>`,
            )
            .join("")}
        </select>`
      : "";

  const showCwdInput = !hasProjects || state.customPathMode;

  el.innerHTML = `
    <div class="topbar">
      <div class="topbar-left">
        <h1 class="app-brand">${esc(t.appTitle)}</h1>
        ${projectPickerHtml}
        ${
          showCwdInput
            ? `<input id="cwd-input" class="cwd-input" value="${esc(
                state.customPathMode ? state.customPathInput : state.rootPath,
              )}" placeholder="${esc(t.cwdPlaceholder)}" />`
            : ""
        }
        <select id="scope-select" class="select-ctrl">
          <option value="smart" ${state.scope === "smart" ? "selected" : ""}>${esc(
            t.scopeSmart,
          )}</option>
          <option value="working" ${state.scope === "working" ? "selected" : ""}>${esc(
            t.scopeWorking,
          )}</option>
          <option value="unstaged" ${state.scope === "unstaged" ? "selected" : ""}>${esc(
            t.scopeUnstaged,
          )}</option>
          <option value="staged" ${state.scope === "staged" ? "selected" : ""}>${esc(
            t.scopeStaged,
          )}</option>
          <option value="head-1" ${state.scope === "head-1" ? "selected" : ""}>${esc(
            t.scopeHead1,
          )}</option>
        </select>
        <button class="btn icon-txt-btn" data-action="scan-cwd" title="${esc(t.refreshBtn)}">
          ${SVG_REFRESH}
          <span>${esc(state.loading ? t.scanningBtn : t.scanBtn)}</span>
        </button>
      </div>
      <div class="topbar-right">
        <div class="seg-group">
          <button class="seg-btn ${state.viewMode === "unified" ? "active" : ""}" data-action="mode-unified">${esc(
            t.viewUnified,
          )}</button>
          <button class="seg-btn ${state.viewMode === "split" ? "active" : ""}" data-action="mode-split">${esc(
            t.viewSplit,
          )}</button>
        </div>
        <details class="pop-menu pop-right">
          <summary class="btn icon-only-btn" title="${esc(t.settingsBtnTitle)}">${SVG_GEAR}</summary>
          <div class="pop-panel">
            <div class="pop-row">
              <span class="pop-label">语言 / Language</span>
              <div class="seg-group lang-group">
                <button class="seg-btn ${state.lang === "zh" ? "active" : ""}" data-action="set-lang" data-lang="zh">中文</button>
                <button class="seg-btn ${state.lang === "en" ? "active" : ""}" data-action="set-lang" data-lang="en">EN</button>
              </div>
            </div>
            <div class="pop-row" title="${esc(t.verModeTooltip)}">
              <span class="pop-label">${esc(t.verModeLabel)}</span>
              <div class="seg-group lang-group">
                <button class="seg-btn ${state.verificationMode === "auto" ? "active" : ""}" data-action="set-vermode" data-mode="auto">${esc(
                  t.verModeAuto,
                )}</button>
                <button class="seg-btn ${state.verificationMode === "always" ? "active" : ""}" data-action="set-vermode" data-mode="always">${esc(
                  t.verModeAlways,
                )}</button>
                <button class="seg-btn ${state.verificationMode === "off" ? "active" : ""}" data-action="set-vermode" data-mode="off">${esc(
                  t.verModeOff,
                )}</button>
              </div>
            </div>
            ${
              state.hasLastSent && state.draftCount === 0
                ? `<button class="pop-item" data-action="restore-last">${esc(t.restoreLast)}</button>`
                : ""
            }
          </div>
        </details>
      </div>
    </div>
  `;
}

function renderBanner() {
  ensureShellMounted();
  const el = document.getElementById("slot-banner");
  if (!el) return;
  el.innerHTML = state.banner
    ? `<div class="banner" data-action="clear-banner"><span class="banner-txt">${esc(
        state.banner,
      )}</span><span class="banner-close">✕</span></div>`
    : "";
}

function computeTreeState() {
  const sessionPool = getSessionScopedFiles();
  const baseFiles = computeFilteredFiles();
  const effectiveRepoVers =
    state.sessionMode === "session"
      ? computeScopedRepoVerifications(sessionPool, state.repoVerifications)
      : state.repoVerifications;

  const builtTree = buildSidebarSections({
    files: baseFiles,
    progress: state.progress,
    repoVerifications: effectiveRepoVers,
    mode: state.treeMode,
    lang: state.lang,
    searchQuery: state.searchQuery,
    hideViewed: state.hideViewed,
    onlyUnverified: state.onlyUnverified,
  });
  currentSectionsCache = builtTree.sections;
  state.orderedKeys = builtTree.orderedVisibleKeys;
  return { sessionPool, baseFiles, builtTree };
}

function renderSidebarHeaderSlot(
  sessionPool: RepoDiffFile[],
  baseFiles: RepoDiffFile[],
  totalFilteredCount: number,
) {
  const headEl = document.getElementById("slot-sidebar-head");
  if (!headEl) return;
  const t = getUiMessages(state.lang);

  const sessionTotalCount = state.files.filter((f) => Boolean(f.inCurrentSession)).length;
  const allTotalCount = state.files.length;

  const repoCounts = new Map<string, number>();
  for (const f of sessionPool) {
    repoCounts.set(f.repoKey, (repoCounts.get(f.repoKey) ?? 0) + 1);
  }
  const dirtyRepos = state.repos.filter((r) => (repoCounts.get(r.repoKey) ?? 0) > 0);

  const activeFilterCount =
    (state.onlyUnverified ? 1 : 0) +
    (state.hideViewed ? 1 : 0) +
    (state.repoFilter !== "ALL" ? 1 : 0) +
    (state.treeMode !== "tree" ? 1 : 0);

  headEl.innerHTML = `
    <div class="seg-group session-tabs">
      <button class="seg-btn ${state.sessionMode === "session" ? "active" : ""}" data-action="session-mode" data-mode="session" title="${esc(
        t.sessionCurrentTitle,
      )}">${esc(t.sessionCurrentTab(sessionTotalCount))}</button>
      <button class="seg-btn ${state.sessionMode === "all" ? "active" : ""}" data-action="session-mode" data-mode="all" title="${esc(
        t.sessionAllTitle,
      )}">${esc(t.sessionAllTab(allTotalCount))}</button>
    </div>
    ${
      state.sessionMode === "session" && state.recentSessions.length > 0
        ? `<select id="session-select" class="session-select" title="${esc(
            t.sessionPickerTitle,
          )}">
            ${
              state.userPinnedSession
                ? `<option value="@auto">↺ ${esc(t.sessionAutoFollowOption)}</option>`
                : ""
            }
            ${state.recentSessions
              .map((s) => {
                const isSelected = s.sessionId === state.sessionId;
                const modeTag = isSelected
                  ? `[${state.userPinnedSession ? t.sessionManualBadge : t.sessionAutoBadge} · ${s.matchedFileCount}] `
                  : `(${s.matchedFileCount}) `;
                return `<option value="${esc(s.sessionId)}" ${
                  isSelected ? "selected" : ""
                }>${esc(modeTag + s.title)}</option>`;
              })
              .join("")}
          </select>`
        : ""
    }
    <div class="search-filter-row">
      <input id="file-filter-input" class="filter-input" value="${esc(
        state.searchQuery,
      )}" placeholder="${esc(
        t.searchPlaceholder(totalFilteredCount, baseFiles.length),
      )}" />
      <details class="pop-menu pop-right">
        <summary class="btn filter-trigger ${activeFilterCount > 0 ? "has-active" : ""}">
          ${SVG_FILTER}
          <span>${esc(t.filterBtnLabel(activeFilterCount))}</span>
        </summary>
        <div class="pop-panel filter-pop-panel">
          <div class="pop-section">
            <div class="seg-group mode-tabs">
              <button class="seg-btn ${state.treeMode === "tree" ? "active" : ""}" data-action="tree-mode" data-mode="tree">${esc(
                t.modeTree,
              )}</button>
              <button class="seg-btn ${state.treeMode === "status" ? "active" : ""}" data-action="tree-mode" data-mode="status">${esc(
                t.modeStatus,
              )}</button>
              <button class="seg-btn ${state.treeMode === "flat" ? "active" : ""}" data-action="tree-mode" data-mode="flat">${esc(
                t.modeFlat,
              )}</button>
            </div>
          </div>
          <div class="pop-section pop-two-col">
            ${
              state.verificationMode === "always" ||
              (state.verificationMode === "auto" &&
                (Object.values(state.repoVerifications).some((rv) => Boolean(rv?.hasAnyEvidence)) ||
                  state.files.some(
                    (f) =>
                      isActiveVerificationStatus(f.verification?.unitStatus) ||
                      isActiveVerificationStatus(f.verification?.deviceStatus),
                  )))
                ? `<button class="filter-pill ${state.onlyUnverified ? "active-warn" : ""}" data-action="toggle-unverified" title="${esc(
                    t.filterOnlyUnverifiedTitle,
                  )}">${esc(t.filterOnlyUnverified)}</button>`
                : ""
            }
            <button class="filter-pill ${state.hideViewed ? "active" : ""}" data-action="toggle-hide-viewed" title="${esc(
              t.filterHideViewedTitle,
            )}">${esc(t.filterHideViewed)}</button>
          </div>
          ${
            dirtyRepos.length > 1
              ? `<div class="pop-section">
                  <select id="repo-filter-select" class="select-ctrl" style="width:100%;">
                    <option value="ALL" ${state.repoFilter === "ALL" ? "selected" : ""}>${esc(
                      t.allRepos(sessionPool.length),
                    )}</option>
                    ${dirtyRepos
                      .map(
                        (r) =>
                          `<option value="${esc(r.repoKey)}" ${
                            state.repoFilter === r.repoKey ? "selected" : ""
                          }>${esc(r.displayPath)} (${repoCounts.get(r.repoKey) ?? 0})</option>`,
                      )
                      .join("")}
                  </select>
                </div>`
              : ""
          }
          <div class="pop-section pop-two-col">
            <button class="btn" style="width:100%;" data-action="expand-all">${esc(t.expandAllTitle)}</button>
            <button class="btn" style="width:100%;" data-action="collapse-all">${esc(t.collapseAllTitle)}</button>
          </div>
          ${
            totalFilteredCount > 0
              ? `<div class="pop-section">
                  <button class="btn" style="width:100%;" data-action="mark-all-viewed">${esc(
                    t.markAllViewedBtn,
                  )} (${totalFilteredCount})</button>
                </div>`
              : ""
          }
        </div>
      </details>
    </div>
  `;
}

function renderSidebarTreeSlot() {
  ensureShellMounted();
  const treeEl = document.getElementById("slot-sidebar-tree");
  if (!treeEl) return;
  const { builtTree, baseFiles } = computeTreeState();
  treeEl.innerHTML = renderSidebarTreeHtml(builtTree.sections);

  // Update search input placeholder count in-place without disturbing active typing/IME!
  const inp = document.getElementById("file-filter-input") as HTMLInputElement | null;
  if (inp) {
    const t = getUiMessages(state.lang);
    inp.placeholder = t.searchPlaceholder(builtTree.totalFilteredCount, baseFiles.length);
  }
}

function updateSelectedTreeHighlightInPlace() {
  const treeEl = document.getElementById("slot-sidebar-tree");
  if (!treeEl) return;
  treeEl.querySelectorAll<HTMLElement>(".tree-file").forEach((row) => {
    row.classList.toggle("selected", row.dataset.key === state.selectedKey);
  });
}

function renderDiffArea() {
  ensureShellMounted();
  const pane = document.getElementById("slot-diff-pane");
  if (!pane) return;
  const t = getUiMessages(state.lang);
  const sessionPool = getSessionScopedFiles();
  const selectedFile =
    state.selectedKey && state.orderedKeys.includes(state.selectedKey)
      ? (sessionPool.find((f) => f.pathKey === state.selectedKey) ?? null)
      : null;

  if (!selectedFile) {
    pane.innerHTML = `<div class="empty-msg">${esc(t.emptySelectFile)}</div>`;
    return;
  }

  const sv = selectedFile.verification;
  const uncovDiff = collectUncoveredDiffLines(selectedFile);
  const fp: FileProgress = state.progress[selectedFile.pathKey] ?? {
    status: "unread",
    lineComments: [],
  };
  const { dir, base } = splitDirAndBase(selectedFile.path);
  const dirPrefix = [
    selectedFile.repoKey !== "." ? selectedFile.repoDisplayPath : "",
    dir,
  ]
    .filter(Boolean)
    .join("/");

  const simTooltipSuffix =
    sv?.simPct !== null && sv?.simPct !== undefined ? ` · ${t.simOnlyHint(sv.simPct)}` : "";

  pane.innerHTML = `
    <div class="file-header">
      <div class="fh-main">
        <div class="fh-path-wrap" title="${esc(
          selectedFile.repoKey !== "."
            ? `${selectedFile.repoDisplayPath}/${selectedFile.path}`
            : selectedFile.path,
        )}">
          <strong class="fh-basename">${esc(base)}</strong>
          <code class="fh-subpath">${esc(dirPrefix ? `${dirPrefix} · ` : "")}${esc(
            selectedFile.branch,
          )}</code>
          ${
            selectedFile.uncommitted === false && state.scope === "smart"
              ? `<span class="subtle-tag">${esc(t.tagCommittedBranch)}</span>`
              : ""
          }
          ${
            sv?.staleReason
              ? `<span class="stale-note" title="${esc(t.staleReasonText(sv.staleReason))}">↻ ${esc(
                  t.verLevelLabel("stale"),
                )}</span>`
              : ""
          }
        </div>

        <div class="fh-controls">
          ${
            state.verificationMode !== "off" &&
            (state.verificationMode === "always" || isActiveVerificationStatus(sv?.unitStatus))
              ? `<button class="ver-btn ${verTone(sv?.unitStatus).cls}" data-action="stamp-file" data-kind="unit" title="${esc(
                  t.verStampTooltip(t.unitShort),
                )}">
                  ${verTone(sv?.unitStatus).icon} ${esc(t.unitShort)}${
                    sv?.unitPct !== null && sv?.unitPct !== undefined
                      ? ` ${Math.round(sv.unitPct)}%`
                      : ` · ${esc(t.verLevelLabel(sv?.unitStatus))}`
                  }
                </button>`
              : ""
          }
          ${(() => {
            const devKind: DeviceChannelKind | undefined =
              sv?.deviceKind ?? state.repoVerifications[selectedFile.repoKey]?.deviceKind;
            const devLabel = devKind === "e2e" ? t.e2eShort : t.deviceShort;
            const effDevSt = sv?.deviceStatus === "na" ? "unverified" : sv?.deviceStatus;
            const showDev =
              state.verificationMode !== "off" &&
              (state.verificationMode === "always" || isActiveVerificationStatus(sv?.deviceStatus));
            if (!showDev) return "";
            return `<button class="ver-btn ${verTone(effDevSt).cls}" data-action="stamp-file" data-kind="device" title="${esc(
              `${t.verStampTooltip(devLabel)}${simTooltipSuffix}`,
            )}">
              ${verTone(effDevSt).icon} ${esc(devLabel)}${
                sv?.devicePct !== null && sv?.devicePct !== undefined
                  ? ` ${Math.round(sv.devicePct)}%`
                  : ` · ${esc(t.verLevelLabel(effDevSt))}`
              }
            </button>`;
          })()}

          <button class="btn ${fp.status === "seen" ? "active-calm" : ""}" data-action="toggle-seen">
            ${esc(fp.status === "seen" ? t.btnViewed : t.btnMarkViewed)}
          </button>

          <details class="pop-menu pop-right">
            <summary class="btn icon-only-btn" title="${esc(t.moreActionsBtn)}">${SVG_MORE}</summary>
            <div class="pop-panel action-pop-panel">
              <button class="pop-item" data-action="open-in-ide">${esc(t.btnOpenFile)}</button>
              <button class="pop-item" data-action="toggle-filenote">${esc(t.btnFileNote)}${
                fp.fileComment ? " ✓" : ""
              }</button>
              <button class="pop-item" data-action="toggle-ignore">${esc(
                fp.status === "ignored" ? t.btnIgnored : t.btnIgnore,
              )}</button>
              ${
                uncovDiff.length > 0
                  ? `<button class="pop-item warn-txt" data-action="comment-uncovered">⚡ ${esc(
                      t.btnCommentUncovered(uncovDiff.length),
                    )}</button>`
                  : ""
              }
              ${
                sv?.simPct !== null && sv?.simPct !== undefined
                  ? `<div class="pop-hint">${esc(t.simOnlyHint(sv.simPct))}</div>`
                  : ""
              }
              ${
                state.scope !== "head-1" && selectedFile.uncommitted !== false
                  ? `<div class="pop-divider"></div>
                     <button class="pop-item" data-action="stage-file">${esc(t.btnStage)}</button>
                     ${
                       state.confirmDiscardKey === selectedFile.pathKey
                         ? `<button class="pop-item danger-txt" data-action="confirm-discard">${esc(
                             t.btnConfirmDiscard,
                           )}</button>`
                         : `<button class="pop-item danger-txt" data-action="ask-discard">${esc(
                             t.btnDiscard,
                           )}</button>`
                     }`
                  : ""
              }
            </div>
          </details>
        </div>
      </div>
    </div>
    ${
      state.fileNoteOpen || Boolean(fp.fileComment)
        ? `<div class="filenote-bar">
            <input id="filenote-input" class="cwd-input" style="width:100%;max-width:none;" value="${esc(
              fp.fileComment ?? "",
            )}" placeholder="${esc(t.fileNotePlaceholder)}" />
          </div>`
        : ""
    }
    <div class="diff-scroll">${renderDiffContent(selectedFile, fp)}</div>
  `;

  const draftBox = document.getElementById("inline-draft-box") as HTMLTextAreaElement | null;
  if (draftBox) {
    draftBox.focus();
  }
}

function renderBottombar() {
  ensureShellMounted();
  const el = document.getElementById("slot-bottombar");
  if (!el) return;
  const t = getUiMessages(state.lang);

  // Preserve cursor if user is typing in `#general-note-input`
  const prevInp = document.getElementById("general-note-input") as HTMLInputElement | null;
  const wasFocused = document.activeElement === prevInp;
  const selStart = prevInp?.selectionStart ?? null;
  const selEnd = prevInp?.selectionEnd ?? null;

  el.innerHTML = `
    <div class="bottombar">
      <input id="general-note-input" class="cwd-input general-input" value="${esc(
        state.generalComment,
      )}" placeholder="${esc(t.generalPlaceholder)}" />
      <div class="send-actions">
        ${
          state.draftCount > 0
            ? `<span class="badge-count">${esc(t.pendingCount(state.draftCount))}</span>`
            : ""
        }
        <button class="btn" data-action="copy-prompt" ${state.draftCount === 0 ? "disabled" : ""}>${esc(
          t.btnCopyMarkdown,
        )}</button>
        ${
          state.canUpdateContext
            ? `<button class="btn" data-action="attach-pill" ${state.draftCount === 0 ? "disabled" : ""}>${esc(
                t.btnAttachPill,
              )}</button>`
            : ""
        }
        ${
          state.canMessage
            ? `<button class="btn primary" data-action="send-chat" ${state.draftCount === 0 ? "disabled" : ""}>${esc(
                t.btnSendToAgent(state.draftCount),
              )}</button>`
            : ""
        }
      </div>
    </div>
  `;

  if (wasFocused) {
    const nextInp = document.getElementById("general-note-input") as HTMLInputElement | null;
    if (nextInp) {
      nextInp.focus();
      if (selStart !== null && selEnd !== null) {
        try {
          nextInp.setSelectionRange(selStart, selEnd);
        } catch {
          // ignore
        }
      }
    }
  }
}

function renderAll() {
  ensureShellMounted();
  renderTopbar();
  renderBanner();
  const { sessionPool, baseFiles, builtTree } = computeTreeState();
  renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
  const treeEl = document.getElementById("slot-sidebar-tree");
  if (treeEl) {
    treeEl.innerHTML = renderSidebarTreeHtml(builtTree.sections);
  }
  renderDiffArea();
  renderBottombar();
}

function closeAllPopMenus(except?: Element | null) {
  document.querySelectorAll<HTMLDetailsElement>("details.pop-menu[open]").forEach((d) => {
    if (except && d.contains(except)) return;
    d.removeAttribute("open");
  });
}

document.addEventListener("click", async (ev) => {
  const rawTarget = ev.target as HTMLElement | null;
  if (!rawTarget) return;

  // Close open `<details>` popovers when clicking outside
  const insideMenu = rawTarget.closest("details.pop-menu");
  closeAllPopMenus(insideMenu);

  const target = rawTarget.closest<HTMLElement>("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  const t = getUiMessages(state.lang);

  if (action === "clear-banner") {
    state.banner = "";
    renderBanner();
  } else if (action === "set-lang") {
    const nextLang = normalizeUiLocale(target.dataset.lang);
    if (state.lang === nextLang) return;
    userPickedLang = true;
    state.lang = nextLang;
    document.documentElement.lang = nextLang === "en" ? "en" : "zh-CN";
    closeAllPopMenus();
    renderAll();
    await callBackend("app_set_lang", { lang: nextLang });
  } else if (action === "set-vermode") {
    const nextMode = normalizeVerificationMode(target.dataset.mode);
    if (state.verificationMode === nextMode) return;
    state.verificationMode = nextMode;
    if (nextMode === "off") state.onlyUnverified = false;
    closeAllPopMenus();
    await callBackend("app_set_vermode", { mode: nextMode });
    await triggerScan(state.rootPath, state.scope, true);
  } else if (action === "scan-cwd") {
    const inp = document.getElementById("cwd-input") as HTMLInputElement | null;
    const nextRoot = inp ? inp.value.trim() : state.rootPath;
    if (inp && nextRoot) {
      state.customPathInput = nextRoot;
      state.rootPath = nextRoot;
    }
    await triggerScan(nextRoot || state.rootPath, state.scope, true);
  } else if (action === "mode-unified") {
    if (state.viewMode === "unified") return;
    state.viewMode = "unified";
    renderTopbar();
    renderDiffArea();
  } else if (action === "mode-split") {
    if (state.viewMode === "split") return;
    state.viewMode = "split";
    renderTopbar();
    renderDiffArea();
  } else if (action === "session-mode") {
    const nextMode = target.dataset.mode === "all" ? "all" : "session";
    if (state.sessionMode === nextMode) return;
    state.sessionMode = nextMode;
    syncSelectedKeyToActiveScope();
    const { sessionPool, baseFiles, builtTree } = computeTreeState();
    renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
    renderSidebarTreeSlot();
    renderDiffArea();
  } else if (action === "tree-mode") {
    const m = (target.dataset.mode as SidebarTreeMode) || "tree";
    state.treeMode = m;
    const { sessionPool, baseFiles, builtTree } = computeTreeState();
    renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
    renderSidebarTreeSlot();
  } else if (action === "toggle-node") {
    const nid = target.dataset.nid;
    if (!nid) return;
    if (state.collapsedIds.has(nid)) state.collapsedIds.delete(nid);
    else state.collapsedIds.add(nid);
    renderSidebarTreeSlot();
  } else if (action === "expand-all") {
    state.collapsedIds.clear();
    closeAllPopMenus();
    renderSidebarTreeSlot();
  } else if (action === "collapse-all") {
    for (const id of collectAllCollapsibleIds(currentSectionsCache)) {
      state.collapsedIds.add(id);
    }
    closeAllPopMenus();
    renderSidebarTreeSlot();
  } else if (action === "mark-all-viewed") {
    const keys = [...state.orderedKeys];
    if (keys.length === 0) return;
    for (const k of keys) {
      const cur = state.progress[k] ?? { status: "unread", lineComments: [] };
      cur.status = "seen";
      state.progress[k] = cur;
    }
    closeAllPopMenus();
    state.banner = t.bannerMarkedAllViewed(keys.length);
    syncSelectedKeyToActiveScope();
    renderBanner();
    const { sessionPool, baseFiles, builtTree } = computeTreeState();
    renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
    renderSidebarTreeSlot();
    renderDiffArea();
    await saveDraftState("sidebar");
  } else if (action === "toggle-unverified") {
    state.onlyUnverified = !state.onlyUnverified;
    syncSelectedKeyToActiveScope();
    const { sessionPool, baseFiles, builtTree } = computeTreeState();
    renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
    renderSidebarTreeSlot();
    renderDiffArea();
  } else if (action === "toggle-hide-viewed") {
    state.hideViewed = !state.hideViewed;
    syncSelectedKeyToActiveScope();
    const { sessionPool, baseFiles, builtTree } = computeTreeState();
    renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
    renderSidebarTreeSlot();
    renderDiffArea();
  } else if (action === "stamp-file" && state.selectedKey) {
    const f = state.files.find((x) => x.pathKey === state.selectedKey);
    if (!f) return;
    const kind = target.dataset.kind === "device" ? "device" : "unit";
    const curStatus = kind === "device" ? f.verification?.deviceStatus : f.verification?.unitStatus;
    const nextStatus = curStatus === "pass" ? "none" : "pass";
    const updated = await callBackend<ScanPayload>("app_set_stamp", {
      cwd: state.rootPath || "@workspace",
      scope: state.scope,
      ...(state.pinnedSessionId || state.sessionId
        ? { sessionId: state.pinnedSessionId || state.sessionId }
        : {}),
      targetType: "file",
      targetKey: f.pathKey,
      kind,
      status: nextStatus,
      fileHash: state.currentFileHash || f.fileHash,
    });
    const tNext = getUiMessages(state.lang);
    const devKind = f.verification?.deviceKind ?? state.repoVerifications[f.repoKey]?.deviceKind;
    state.banner =
      nextStatus === "pass"
        ? tNext.bannerStampedPass(kind, f.path, devKind)
        : tNext.bannerStampedClear(kind, f.path, devKind);
    applyScanPayload(updated);
  } else if (action === "comment-uncovered" && state.selectedKey) {
    closeAllPopMenus();
    const f = state.files.find((x) => x.pathKey === state.selectedKey);
    const uncov = collectUncoveredDiffLines(f ?? null);
    if (!f || uncov.length === 0) return;
    const first = uncov[0]!;
    const lineList = uncov
      .slice(0, 12)
      .map((u) => `L${u.line}`)
      .join(", ");
    const more = Math.max(0, uncov.length - 12);
    const cur = state.progress[f.pathKey] ?? { status: "unread", lineComments: [] };
    cur.lineComments.push({
      id: `lc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      side: "new",
      startLine: first.line,
      endLine: uncov[uncov.length - 1]!.line,
      body: t.uncoveredAutoComment(lineList, more),
      codeSnippet: first.snippet,
      fileHashAtCreation: state.currentFileHash || f.fileHash,
      createdAt: new Date().toISOString(),
      drifted: false,
    });
    state.progress[f.pathKey] = cur;
    state.banner = t.bannerUncoveredAdded(uncov.length);
    renderBanner();
    await saveDraftState("both");
  } else if (action === "select-file") {
    const nextKey = target.dataset.key || null;
    if (!nextKey || nextKey === state.selectedKey) return;
    state.selectedKey = nextKey;
    state.confirmDiscardKey = null;
    state.confirmDiscardHunkKey = null;
    state.fileNoteOpen = false;
    state.activeDraft = null;
    updateSelectedTreeHighlightInPlace();
    await loadSelectedHunks(false);
  } else if (action === "force-large") {
    await loadSelectedHunks(true);
  } else if (action === "pick-line") {
    const side = (target.dataset.side as "old" | "new") || "new";
    const line = Number.parseInt(target.dataset.line || "0", 10);
    const snippet = target.dataset.snippet || "";
    if (!line) return;
    if ((ev as MouseEvent).shiftKey && state.activeDraft && state.activeDraft.side === side) {
      const start = Math.min(state.activeDraft.startLine, line);
      const end = Math.max(state.activeDraft.endLine, line);
      state.activeDraft = { side, startLine: start, endLine: end, snippet: state.activeDraft.snippet };
    } else {
      state.activeDraft = { side, startLine: line, endLine: line, snippet };
      state.draftInput = "";
    }
    renderDiffArea();
  } else if (action === "cancel-draft") {
    state.activeDraft = null;
    state.draftInput = "";
    renderDiffArea();
  } else if (action === "save-draft") {
    const box = document.getElementById("inline-draft-box") as HTMLTextAreaElement | null;
    const body = (box?.value ?? state.draftInput).trim();
    if (!body || !state.selectedKey || !state.activeDraft) return;
    const cur = state.progress[state.selectedKey] ?? { status: "unread", lineComments: [] };
    cur.lineComments.push({
      id: `lc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      side: state.activeDraft.side,
      startLine: state.activeDraft.startLine,
      endLine: state.activeDraft.endLine,
      body,
      codeSnippet: state.activeDraft.snippet,
      fileHashAtCreation: state.currentFileHash,
      createdAt: new Date().toISOString(),
      drifted: false,
    });
    state.progress[state.selectedKey] = cur;
    state.activeDraft = null;
    state.draftInput = "";
    await saveDraftState("both");
  } else if (action === "del-comment") {
    const cid = target.dataset.cid;
    if (!cid || !state.selectedKey) return;
    const cur = state.progress[state.selectedKey];
    if (!cur) return;
    cur.lineComments = cur.lineComments.filter((c) => c.id !== cid);
    await saveDraftState("both");
  } else if (action === "toggle-seen" && state.selectedKey) {
    const cur = state.progress[state.selectedKey] ?? { status: "unread", lineComments: [] };
    cur.status = cur.status === "seen" ? "unread" : "seen";
    state.progress[state.selectedKey] = cur;
    await saveDraftState("both");
    if (state.hideViewed && cur.status === "seen") {
      syncSelectedKeyToActiveScope();
      renderDiffArea();
    }
  } else if (action === "toggle-ignore" && state.selectedKey) {
    closeAllPopMenus();
    const cur = state.progress[state.selectedKey] ?? { status: "unread", lineComments: [] };
    cur.status = cur.status === "ignored" ? "unread" : "ignored";
    state.progress[state.selectedKey] = cur;
    await saveDraftState("both");
    if (state.hideViewed && cur.status === "ignored") {
      syncSelectedKeyToActiveScope();
      renderDiffArea();
    }
  } else if (action === "toggle-filenote") {
    closeAllPopMenus();
    state.fileNoteOpen = !state.fileNoteOpen;
    renderDiffArea();
  } else if (action === "expand-ctx") {
    const hIdx = Number.parseInt(target.dataset.hidx || "0", 10);
    const hunk = state.hunks[hIdx];
    if (!hunk || !state.selectedKey || hunk.newStart <= 1) return;
    const start = Math.max(1, hunk.newStart - 20);
    const end = hunk.newStart - 1;
    const res = await callBackend<{ status: string; lines: DiffLine[] }>("app_context", {
      cwd: state.rootPath || "@workspace",
      pathKey: state.selectedKey,
      side: "new",
      startLine: start,
      endLine: end,
      scope: state.scope,
    });
    if (res.status === "ok" && res.lines.length > 0) {
      hunk.newStart = start;
      hunk.lines = [...res.lines, ...hunk.lines];
      renderDiffArea();
    }
  } else if (action === "open-in-ide" && state.selectedKey) {
    closeAllPopMenus();
    const f = state.files.find((x) => x.pathKey === state.selectedKey);
    if (!f) return;
    const repoObj = state.repos.find((r) => r.repoKey === f.repoKey);
    const fullPath = repoObj?.entryPath
      ? `${repoObj.entryPath}/${f.path}`
      : f.repoKey === "."
        ? `${state.rootPath}/${f.path}`
        : `${state.rootPath}/${f.repoKey}/${f.path}`;
    try {
      await (
        app as unknown as { request: (req: unknown, schema: unknown) => Promise<unknown> }
      ).request(
        {
          method: "com.google.antigravity/toggle-aux-pane",
          params: { tabType: "fileView", uri: `file://${fullPath}` },
        },
        { parse: (v: unknown) => v, safeParse: (v: unknown) => ({ success: true, data: v }) },
      );
    } catch {
      state.banner = fullPath;
      renderBanner();
    }
  } else if (action === "stage-file" && state.selectedKey) {
    closeAllPopMenus();
    const f = state.files.find((x) => x.pathKey === state.selectedKey);
    await callBackend("app_stage", {
      cwd: state.rootPath || "@workspace",
      pathKeys: [state.selectedKey],
    });
    state.banner = t.bannerStaged(f?.path ?? state.selectedKey);
    await triggerScan(state.rootPath, state.scope, true);
  } else if (action === "ask-discard-hunk" && state.selectedKey) {
    ev.stopPropagation();
    const hIdx = Number.parseInt(target.dataset.hidx || "0", 10);
    state.confirmDiscardHunkKey = `${state.selectedKey}#${hIdx}`;
    renderDiffArea();
  } else if (action === "apply-hunk" && state.selectedKey) {
    const hIdx = Number.parseInt(target.dataset.hidx || "0", 10);
    const mode =
      target.dataset.mode === "unstage"
        ? "unstage"
        : target.dataset.mode === "discard"
          ? "discard"
          : "stage";
    const hunk = state.hunks[hIdx];
    if (!hunk) return;
    const f = state.files.find((x) => x.pathKey === state.selectedKey);
    const res = await callBackend<{ ok: boolean; error: string | null }>("app_apply_hunk", {
      cwd: state.rootPath || "@workspace",
      pathKey: state.selectedKey,
      mode,
      hunkIndex: hIdx,
      oldStart: hunk.oldStart,
      newStart: hunk.newStart,
    });
    state.confirmDiscardHunkKey = null;
    if (!res.ok) {
      state.banner = res.error ?? "Failed";
      renderBanner();
      return;
    }
    state.banner =
      mode === "stage"
        ? t.bannerHunkStaged(f?.path ?? state.selectedKey)
        : mode === "unstage"
          ? t.bannerHunkUnstaged(f?.path ?? state.selectedKey)
          : t.bannerHunkDiscarded(f?.path ?? state.selectedKey);
    await triggerScan(state.rootPath, state.scope, true);
  } else if (action === "ask-discard" && state.selectedKey) {
    ev.stopPropagation();
    state.confirmDiscardKey = state.selectedKey;
    renderDiffArea();
  } else if (action === "confirm-discard" && state.selectedKey) {
    closeAllPopMenus();
    const f = state.files.find((x) => x.pathKey === state.selectedKey);
    await callBackend("app_discard", {
      cwd: state.rootPath || "@workspace",
      pathKey: state.selectedKey,
    });
    state.confirmDiscardKey = null;
    state.banner = t.bannerDiscarded(f?.path ?? state.selectedKey);
    await triggerScan(state.rootPath, state.scope, true);
  } else if (action === "restore-last") {
    closeAllPopMenus();
    const res = await callBackend<{
      generalComment: string;
      progress: Record<string, FileProgress>;
      draftCount: number;
      hasLastSent: boolean;
    }>("app_restore_last", { cwd: state.rootPath || "@workspace", scope: state.scope });
    state.generalComment = res.generalComment;
    state.progress = res.progress;
    state.draftCount = res.draftCount;
    state.hasLastSent = res.hasLastSent;
    state.banner = t.bannerRestored;
    renderAll();
  } else if (action === "copy-prompt" || action === "attach-pill" || action === "send-chat") {
    const generalInp = document.getElementById("general-note-input") as HTMLInputElement | null;
    if (generalInp && generalInp.value !== state.generalComment) {
      state.generalComment = generalInp.value;
      await saveDraftState("both");
    }
    const built = await callBackend<{ prompt: string; actionableCount: number }>(
      "app_build_prompt",
      {
        cwd: state.rootPath || "@workspace",
        scope: state.scope,
        includeViewedSummary: true,
        markAsSent: action === "send-chat",
      },
    );
    if (!built.prompt) {
      state.banner = t.bannerNoComments;
      renderBanner();
      return;
    }
    if (action === "copy-prompt") {
      await navigator.clipboard.writeText(built.prompt);
      state.banner = t.bannerCopied(built.actionableCount);
      renderBanner();
    } else if (action === "attach-pill") {
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: built.prompt,
            _meta: {
              "com.google.antigravity/ui": {
                label: `${t.appTitle} (${built.actionableCount})`,
              },
            },
          },
        ],
      });
      state.banner = t.bannerAttached(built.actionableCount);
      renderBanner();
    } else if (action === "send-chat") {
      const sent = await app.sendMessage({
        role: "user",
        content: [{ type: "text", text: built.prompt }],
      });
      if (sent.isError) {
        state.banner = t.bannerHostDeclined;
        renderBanner();
      } else {
        state.banner = t.bannerSent(built.actionableCount);
        await triggerScan(state.rootPath, state.scope, false);
      }
    }
  }
});

document.addEventListener("change", async (ev) => {
  const el = ev.target as HTMLElement | null;
  if (!el) return;
  if (el.id === "project-select") {
    const val = (el as HTMLSelectElement).value;
    if (val === "@custom") {
      state.customPathMode = true;
      renderTopbar();
      document.getElementById("cwd-input")?.focus();
      return;
    }
    state.customPathMode = false;
    state.userPinnedSession = false;
    state.pinnedSessionId = "";
    state.sessionId = "";
    state.rootPath = val;
    await triggerScan(val, state.scope, true);
  } else if (el.id === "scope-select") {
    const val = (el as HTMLSelectElement).value as DiffScope;
    await triggerScan(state.rootPath, val, false);
  } else if (el.id === "session-select") {
    const val = (el as HTMLSelectElement).value;
    if (val === "@auto") {
      state.userPinnedSession = false;
      state.pinnedSessionId = state.hostSessionId || "";
      state.sessionId = state.hostSessionId || "";
    } else {
      state.userPinnedSession = true;
      state.pinnedSessionId = val;
      state.sessionId = val;
    }
    await triggerScan(state.rootPath, state.scope, false);
  } else if (el.id === "repo-filter-select") {
    state.repoFilter = (el as HTMLSelectElement).value || "ALL";
    syncSelectedKeyToActiveScope();
    const { sessionPool, baseFiles, builtTree } = computeTreeState();
    renderSidebarHeaderSlot(sessionPool, baseFiles, builtTree.totalFilteredCount);
    renderSidebarTreeSlot();
    renderDiffArea();
  } else if (el.id === "ws-quick-select") {
    const val = (el as HTMLSelectElement).value;
    state.rootPath = val;
    await triggerScan(val, state.scope, true);
  } else if (el.id === "filenote-input" && state.selectedKey) {
    const val = (el as HTMLInputElement).value;
    const cur = state.progress[state.selectedKey] ?? { status: "unread", lineComments: [] };
    cur.fileComment = val.trim() ? val : undefined;
    state.progress[state.selectedKey] = cur;
    await saveDraftState("sidebar");
  } else if (el.id === "general-note-input") {
    state.generalComment = (el as HTMLInputElement).value;
    await saveDraftState("sidebar");
  }
});

document.addEventListener("input", (ev) => {
  const el = ev.target as HTMLElement | null;
  if (el?.id === "inline-draft-box") {
    state.draftInput = (el as HTMLTextAreaElement).value;
  } else if (el?.id === "cwd-input") {
    state.customPathInput = (el as HTMLInputElement).value;
  } else if (el?.id === "file-filter-input") {
    state.searchQuery = (el as HTMLInputElement).value;
    if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = window.setTimeout(() => {
      searchDebounceTimer = null;
      syncSelectedKeyToActiveScope();
      renderSidebarTreeSlot();
      renderDiffArea();
    }, 65);
  }
});

document.addEventListener("keydown", async (ev) => {
  const tag = (ev.target as HTMLElement | null)?.tagName;
  if (ev.key === "Escape") {
    closeAllPopMenus();
    if (state.activeDraft) {
      state.activeDraft = null;
      renderDiffArea();
    }
    return;
  }
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    if (
      ev.key === "Enter" &&
      (ev.target as HTMLElement).id === "cwd-input"
    ) {
      ev.preventDefault();
      document.querySelector<HTMLElement>('[data-action="scan-cwd"]')?.click();
    } else if (
      (ev.metaKey || ev.ctrlKey) &&
      ev.key === "Enter" &&
      (ev.target as HTMLElement).id === "inline-draft-box"
    ) {
      ev.preventDefault();
      document.querySelector<HTMLElement>('[data-action="save-draft"]')?.click();
    }
    return;
  }
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const keys = state.orderedKeys;
  const kLower = ev.key.toLowerCase();
  if ((kLower === "j" || kLower === "k") && keys.length > 0) {
    const idx = keys.indexOf(state.selectedKey ?? "");
    const nextIdx = kLower === "j" ? Math.min(keys.length - 1, idx + 1) : Math.max(0, idx - 1);
    const nextKey = keys[nextIdx]!;
    if (nextKey !== state.selectedKey) {
      state.selectedKey = nextKey;
      updateSelectedTreeHighlightInPlace();
      await loadSelectedHunks(false);
    }
  } else if (kLower === "v" && state.selectedKey) {
    document.querySelector<HTMLElement>('[data-action="toggle-seen"]')?.click();
  }
});

function extractSessionUuidFromHostContext(ctx: unknown): string {
  if (!ctx || typeof ctx !== "object") return "";
  const rec = ctx as Record<string, unknown>;
  for (const key of ["conversationId", "cascadeId", "sessionId", "trajectoryId"]) {
    const val = rec[key];
    if (
      typeof val === "string" &&
      /^(?:agy:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim())
    ) {
      return val.trim().replace(/^agy:/i, "");
    }
  }
  return "";
}

async function bootstrap() {
  document.documentElement.lang = state.lang === "en" ? "en" : "zh-CN";
  if (standaloneWebMode) {
    state.connected = true;
    await triggerScan(undefined, undefined, true);
    return;
  }

  app.ontoolinput = ({ arguments: args }) => {
    const a = (args ?? {}) as { cwd?: string; scope?: DiffScope; sessionId?: string };
    if (a.cwd) state.rootPath = a.cwd;
    if (a.scope) state.scope = a.scope;
    if (a.sessionId) {
      state.pinnedSessionId = a.sessionId;
      state.sessionId = a.sessionId;
    }
    state.loading = true;
    renderAll();
  };

  app.ontoolresult = (result) => {
    if (result.structuredContent) {
      applyScanPayload(result.structuredContent as unknown as ScanPayload);
    }
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    const hostUuid = extractSessionUuidFromHostContext(ctx);
    if (hostUuid) {
      const canonicalHost = `agy:${hostUuid}`;
      state.hostSessionId = canonicalHost;
      if (!state.userPinnedSession && canonicalHost !== state.sessionId) {
        state.pinnedSessionId = canonicalHost;
        state.sessionId = canonicalHost;
        void triggerScan(state.rootPath, state.scope, false);
      }
    }
  };

  await app.connect();
  state.connected = true;
  const caps = app.getHostCapabilities();
  state.canMessage = Boolean(caps?.message);
  state.canUpdateContext = Boolean(caps?.updateModelContext);

  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  const initialHostUuid = extractSessionUuidFromHostContext(ctx);
  if (initialHostUuid) {
    const canonicalHost = `agy:${initialHostUuid}`;
    state.hostSessionId = canonicalHost;
    if (!state.userPinnedSession && !state.pinnedSessionId) {
      state.pinnedSessionId = canonicalHost;
      state.sessionId = canonicalHost;
      void triggerScan(state.rootPath, state.scope, false);
    }
  }
  renderAll();
}

void bootstrap();

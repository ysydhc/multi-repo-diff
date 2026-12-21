import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Input,
  on,
  plugin,
  read,
  Row,
  Select,
  Separator,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  Tree,
  update,
  type PanelContext,
  type TreeItem,
} from "orca";
import {
  isActiveVerificationStatus,
  normalizeVerificationMode,
} from "./core/i18n";
import {
  buildSidebarSections,
  type TreeFileLeaf,
  type TreeFolderNode,
} from "./core/tree";
import type {
  AnnotatedFileProgress,
  DiffHunk,
  DiffScope,
  DraftFileProgress,
  DraftLineComment,
  OrcaHunksOutput,
  OrcaScanOutput,
  RepoDiffFile,
  UiLocale,
  VerificationDisplayMode,
} from "./protocol";

// Persisted UI preferences across panel opens
const scopeAtom = atom<DiffScope>("mrd.scope", "smart", { persist: "plugin" });
const sessionModeAtom = atom<"session" | "all">("mrd.sessionMode", "session", {
  persist: "plugin",
});
const activeTabAtom = atom<"files" | "diff" | "review">("mrd.activeTab", "files", {
  persist: "plugin",
});
const searchQueryAtom = atom("");
const hideSeenAtom = atom("mrd.hideSeen", false, { persist: "plugin" });
const onlyUnverifiedAtom = atom("mrd.onlyUnverified", false, { persist: "plugin" });

// Runtime scan & selection state
const loadingAtom = atom(true);
const scanAtom = atom<OrcaScanOutput | null>(null);
const selectedSessionIdAtom = atom("@auto");
const selectedTerminalIdAtom = atom("");
const selectedPathKeyAtom = atom<string | null>(null);
const expandedKeysAtom = atom<string[]>([]);

// Active file hunks & inline comment editor state
const hunksLoadingAtom = atom(false);
const hunksAtom = atom<OrcaHunksOutput | null>(null);
const activeCommentHunkIdxAtom = atom<number | null>(null);
const commentSideAtom = atom<"new" | "old">("new");
const commentStartLineAtom = atom("1");
const commentEndLineAtom = atom("1");
const commentBodyAtom = atom("");
const fileCommentDraftAtom = atom("");
const generalCommentDraftAtom = atom("");
const includeViewedSummaryAtom = atom("mrd.includeViewed", true, { persist: "plugin" });
const promptPreviewAtom = atom<string | null>(null);

// Two-step destructive confirmation & transient feedback banner
const pendingConfirmKeyAtom = atom<string | null>(null);
const bannerAtom = atom<{ tone: "accent" | "success" | "warning" | "danger"; text: string } | null>(
  null,
);

function showBanner(
  tone: "accent" | "success" | "warning" | "danger",
  text: string,
): void {
  set(bannerAtom, { tone, text });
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

function toPlainDraftMap(
  progressMap: Record<string, AnnotatedFileProgress>,
): Record<string, DraftFileProgress> {
  const out: Record<string, DraftFileProgress> = {};
  for (const [pathKey, item] of Object.entries(progressMap)) {
    out[pathKey] = {
      status: item.status,
      ...(item.fileComment ? { fileComment: item.fileComment } : {}),
      lineComments: item.lineComments.map((lc) => ({
        id: lc.id,
        side: lc.side,
        startLine: lc.startLine,
        endLine: lc.endLine,
        body: lc.body,
        ...(lc.codeSnippet ? { codeSnippet: lc.codeSnippet } : {}),
        ...(lc.fileHashAtCreation ? { fileHashAtCreation: lc.fileHashAtCreation } : {}),
        createdAt: lc.createdAt,
      })),
    };
  }
  return out;
}

function getVisibleFiles(scan: OrcaScanOutput | null): RepoDiffFile[] {
  if (!scan || scan.noWorkspace) return [];
  const mode = read(sessionModeAtom);
  const query = read(searchQueryAtom).trim().toLowerCase();
  const hideSeen = read(hideSeenAtom);
  const onlyUnverified = read(onlyUnverifiedAtom);

  return scan.files.filter((file) => {
    if (mode === "session" && file.inCurrentSession === false) return false;
    const prog = scan.progress[file.pathKey];
    if (prog?.status === "ignored") return false;
    if (hideSeen && prog?.status === "seen") return false;
    if (onlyUnverified) {
      const unitOk = file.verification?.unitStatus === "pass";
      const devOk =
        file.verification?.deviceStatus === "pass" ||
        file.verification?.deviceStatus === "na";
      if (unitOk && devOk) return false;
    }
    if (query) {
      const hay = `${file.repoDisplayPath} ${file.path} ${file.branch}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function formatHunkForCodeView(hunk: DiffHunk): string {
  const lines: string[] = [hunk.header];
  for (const line of hunk.lines) {
    if (line.type === "header") continue;
    const oldStr =
      line.oldLineNumber !== null ? String(line.oldLineNumber).padStart(4, " ") : "    ";
    const newStr =
      line.newLineNumber !== null ? String(line.newLineNumber).padStart(4, " ") : "    ";
    const prefix = line.type === "add" ? "+" : line.type === "del" ? "-" : " ";
    const covTag = line.coverage === "uncovered" ? " [uncov]" : "";
    lines.push(`${oldStr} ${newStr} ${prefix} ${line.content}${covTag}`);
  }
  const full = lines.join("\n");
  if (full.length <= 12_000) return full;
  return `${full.slice(0, 12_000)}\n… (hunk preview truncated at 12 KB)`;
}

function statusShortTag(status: RepoDiffFile["status"]): string {
  switch (status) {
    case "added":
      return "A";
    case "deleted":
      return "D";
    case "renamed":
      return "R";
    case "untracked":
      return "?";
    case "binary":
      return "BIN";
    case "too_large":
      return "LRG";
    default:
      return "M";
  }
}

function buildOrcaTreeItems(
  scan: OrcaScanOutput,
  visibleFiles: RepoDiffFile[],
): { items: TreeItem[]; defaultExpanded: string[] } {
  const verMode = normalizeVerificationMode(scan.verificationMode);
  const { sections } = buildSidebarSections({
    files: visibleFiles,
    progress: scan.progress,
    repoVerifications: scan.repoVerifications,
    mode: "tree",
    lang: scan.lang,
  });
  const defaultExpanded: string[] = [];

  function mapLeaf(leaf: TreeFileLeaf): TreeItem {
    const f = leaf.file;
    const parts: string[] = [
      `[${statusShortTag(f.status)}]`,
      `+${f.additions}/-${f.deletions}`,
    ];
    if (leaf.commentCount > 0) parts.push(`#${leaf.commentCount}`);
    if (leaf.reviewStatus === "seen") parts.push(scan.lang === "en" ? "seen" : "已阅");
    if (verMode !== "off") {
      if (f.verification?.unitStatus === "pass") parts.push("UT✓");
      else if (f.verification?.unitStatus === "fail") parts.push("UT✗");
      else if (f.verification?.unitStatus === "stale") parts.push("UT↻");
      if (f.verification?.deviceStatus === "pass") {
        parts.push(f.verification.deviceKind === "e2e" ? "E2E✓" : "DEV✓");
      }
    }
    return {
      key: `file:${f.pathKey}`,
      label: leaf.baseName,
      icon: "file" as const,
      description: parts.join(" · "),
    };
  }

  function mapNode(node: TreeFolderNode | TreeFileLeaf): TreeItem {
    if (node.kind === "file") return mapLeaf(node);
    defaultExpanded.push(node.id);
    return {
      key: node.id,
      label: node.label,
      icon: "folder",
      children: node.children.map(mapNode),
    };
  }

  const items: TreeItem[] = sections.map((sec) => {
    defaultExpanded.push(sec.id);
    const rv = sec.repoVerification;
    const verParts: string[] = [`+${sec.additions}/-${sec.deletions}`, `${sec.fileCount}f`];
    if (verMode !== "off") {
      if (rv?.unitStatus === "pass") verParts.push("UT✓");
      else if (rv?.unitStatus === "fail") verParts.push("UT✗");
      else if (rv?.unitStatus === "stale") verParts.push("UT↻");
      if (rv?.deviceStatus === "pass") {
        verParts.push(rv.deviceKind === "e2e" ? "E2E✓" : "DEV✓");
      }
    }
    const branchLabel = sec.subtitle ? ` (${sec.subtitle})` : "";
    return {
      key: sec.id,
      label: `${sec.title}${branchLabel}`,
      icon: "branch",
      description: verParts.join(" · "),
      children: sec.nodes.map(mapNode),
    };
  });

  return { items, defaultExpanded };
}

async function loadHunksForPathKey(
  scan: OrcaScanOutput,
  pathKey: string,
  forceLarge = false,
): Promise<void> {
  if (!scan.cwd) return;
  set(hunksLoadingAtom, true);
  set(activeCommentHunkIdxAtom, null);
  set(pendingConfirmKeyAtom, null);
  const existingFileComment = scan.progress[pathKey]?.fileComment ?? "";
  set(fileCommentDraftAtom, existingFileComment);
  try {
    const res = await plugin.request(
      "mrd.hunks",
      cleanJson({
        cwd: scan.cwd,
        pathKey,
        scope: scan.scope,
        sessionId: scan.sessionId,
        forceLarge,
      }),
    );
    set(hunksAtom, res);
  } catch (err) {
    set(hunksAtom, {
      pathKey,
      status: "missing",
      totalChangedLines: 0,
      fileHash: "",
      hunks: [],
      uncoveredLines: [],
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    set(hunksLoadingAtom, false);
  }
}

async function refreshScan(options?: {
  forceRefresh?: boolean;
  overrideScope?: DiffScope;
  overrideSessionId?: string;
}): Promise<void> {
  const scope = options?.overrideScope ?? read(scopeAtom);
  const rawSession = options?.overrideSessionId ?? read(selectedSessionIdAtom);
  const prevScan = read(scanAtom);
  const prevPathKey = read(selectedPathKeyAtom);
  const prevLoadedHunks = read(hunksAtom);

  set(loadingAtom, true);
  try {
    const next = await plugin.request(
      "mrd.scan",
      cleanJson({
        scope,
        ...(rawSession && rawSession !== "@auto" ? { sessionId: rawSession } : {}),
        ...(options?.forceRefresh !== undefined ? { forceRefresh: options.forceRefresh } : {}),
      }),
    );
    set(scanAtom, next);
    set(generalCommentDraftAtom, next.generalComment);

    // Auto-fallback from "session" to "all" on initial workspace open when current session has 0 files
    if (
      !prevScan ||
      prevScan.cwd !== next.cwd
    ) {
      if ((next.sessionFileCount ?? 0) === 0 && next.files.length > 0) {
        set(sessionModeAtom, "all");
      } else if ((next.sessionFileCount ?? 0) > 0) {
        set(sessionModeAtom, "session");
      }
    }

    // Sync terminal target picker
    const curTerm = read(selectedTerminalIdAtom);
    if (!curTerm || !next.terminals.some((t) => t.terminalId === curTerm)) {
      set(selectedTerminalIdAtom, next.defaultTerminalId ?? "");
    }

    const visible = getVisibleFiles(next);
    const { defaultExpanded } = buildOrcaTreeItems(next, visible);
    if (read(expandedKeysAtom).length === 0 || prevScan?.cwd !== next.cwd) {
      set(expandedKeysAtom, defaultExpanded);
    }

    const stillExists =
      prevPathKey && visible.some((f) => f.pathKey === prevPathKey)
        ? prevPathKey
        : visible[0]?.pathKey ?? null;
    set(selectedPathKeyAtom, stillExists);

    if (stillExists && !next.noWorkspace) {
      const nextFile = next.files.find((f) => f.pathKey === stillExists);
      if (
        !prevLoadedHunks ||
        prevLoadedHunks.pathKey !== stillExists ||
        (nextFile && prevLoadedHunks.fileHash !== nextFile.fileHash)
      ) {
        await loadHunksForPathKey(next, stillExists, false);
      }
    } else {
      set(hunksAtom, null);
    }
  } catch (err) {
    showBanner("danger", err instanceof Error ? err.message : String(err));
  } finally {
    set(loadingAtom, false);
  }
}

async function persistDraftMutation(
  mutator: (
    drafts: Record<string, DraftFileProgress>,
    general: string,
  ) => { files: Record<string, DraftFileProgress>; generalComment: string },
): Promise<void> {
  const scan = read(scanAtom);
  if (!scan || !scan.cwd) return;
  const baseFiles = toPlainDraftMap(scan.progress);
  const mutated = mutator(baseFiles, read(generalCommentDraftAtom));
  const saved = await plugin.request(
    "mrd.save",
    cleanJson({
      cwd: scan.cwd,
      scope: scan.scope,
      sessionId: scan.sessionId,
      generalComment: mutated.generalComment,
      files: mutated.files,
    }),
  );
  set(scanAtom, {
    ...scan,
    generalComment: saved.generalComment,
    progress: saved.progress,
    draftCount: saved.draftCount,
    hasLastSent: saved.hasLastSent,
  });
  set(generalCommentDraftAtom, saved.generalComment);
  set(promptPreviewAtom, null);
}

async function selectFileAndShowDiff(pathKey: string): Promise<void> {
  const scan = read(scanAtom);
  if (!scan) return;
  set(selectedPathKeyAtom, pathKey);
  set(activeTabAtom, "diff");
  await loadHunksForPathKey(scan, pathKey, false);
}

async function stepSelectedFile(delta: -1 | 1): Promise<void> {
  const scan = read(scanAtom);
  if (!scan) return;
  const visible = getVisibleFiles(scan);
  if (visible.length === 0) return;
  const current = read(selectedPathKeyAtom);
  const idx = visible.findIndex((f) => f.pathKey === current);
  const nextIdx =
    idx < 0 ? 0 : (idx + delta + visible.length) % visible.length;
  const target = visible[nextIdx];
  if (target) {
    await selectFileAndShowDiff(target.pathKey);
  }
}

async function toggleFileSeen(pathKey: string): Promise<void> {
  const scan = read(scanAtom);
  if (!scan) return;
  const currentStatus = scan.progress[pathKey]?.status ?? "unread";
  const nextStatus = currentStatus === "seen" ? "unread" : "seen";
  await persistDraftMutation((files, generalComment) => {
    const existing = files[pathKey] ?? { status: "unread", lineComments: [] };
    files[pathKey] = { ...existing, status: nextStatus };
    return { files, generalComment };
  });
}

async function markAllVisibleSeen(): Promise<void> {
  const scan = read(scanAtom);
  if (!scan) return;
  const visible = getVisibleFiles(scan);
  if (visible.length === 0) return;
  await persistDraftMutation((files, generalComment) => {
    for (const f of visible) {
      const existing = files[f.pathKey] ?? { status: "unread", lineComments: [] };
      files[f.pathKey] = { ...existing, status: "seen" };
    }
    return { files, generalComment };
  });
  showBanner(
    "success",
    scan.lang === "en"
      ? `Marked ${visible.length} file(s) as seen.`
      : `已将当前列表 ${visible.length} 个文件全部标为已阅。`,
  );
}

async function saveActiveFileComment(): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !pathKey) return;
  const body = read(fileCommentDraftAtom).trim();
  await persistDraftMutation((files, generalComment) => {
    const existing = files[pathKey] ?? { status: "unread", lineComments: [] };
    files[pathKey] = {
      ...existing,
      fileComment: body || undefined,
    };
    return { files, generalComment };
  });
  showBanner(
    "success",
    scan.lang === "en" ? "Saved file comment." : "已保存文件级批注。",
  );
}

async function addLineCommentToSelectedFile(hunk: DiffHunk): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !pathKey) return;
  const body = read(commentBodyAtom).trim();
  if (!body) return;

  const side = read(commentSideAtom);
  const rawStart = Number.parseInt(read(commentStartLineAtom), 10);
  const rawEnd = Number.parseInt(read(commentEndLineAtom), 10);
  const fallbackLine = side === "new" ? Math.max(1, hunk.newStart) : Math.max(1, hunk.oldStart);
  const s = Number.isFinite(rawStart) && rawStart > 0 ? rawStart : fallbackLine;
  const e = Number.isFinite(rawEnd) && rawEnd > 0 ? rawEnd : s;
  const startLine = Math.min(s, e);
  const endLine = Math.max(s, e);

  const snippetLines = hunk.lines
    .filter((ln) => {
      const num = side === "new" ? ln.newLineNumber : ln.oldLineNumber;
      return num !== null && num >= startLine && num <= endLine;
    })
    .map((ln) => ln.content)
    .slice(0, 6);

  const fileObj = scan.files.find((f) => f.pathKey === pathKey);
  const newComment: DraftLineComment = {
    id: `lc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    side,
    startLine,
    endLine,
    body,
    codeSnippet: snippetLines.length > 0 ? snippetLines.join("\n") : undefined,
    fileHashAtCreation: fileObj?.fileHash,
    createdAt: new Date().toISOString(),
  };

  await persistDraftMutation((files, generalComment) => {
    const existing = files[pathKey] ?? { status: "unread", lineComments: [] };
    files[pathKey] = {
      ...existing,
      lineComments: [...existing.lineComments, newComment],
    };
    return { files, generalComment };
  });
  set(commentBodyAtom, "");
  set(activeCommentHunkIdxAtom, null);
  showBanner(
    "success",
    scan.lang === "en"
      ? `Added inline comment on L${startLine}${endLine > startLine ? `-${endLine}` : ""}.`
      : `已添加 L${startLine}${endLine > startLine ? `-${endLine}` : ""} 行内批注。`,
  );
}

async function deleteLineComment(pathKey: string, commentId: string): Promise<void> {
  await persistDraftMutation((files, generalComment) => {
    const existing = files[pathKey];
    if (!existing) return { files, generalComment };
    files[pathKey] = {
      ...existing,
      lineComments: existing.lineComments.filter((c) => c.id !== commentId),
    };
    return { files, generalComment };
  });
}

async function openSelectedFileInOrca(): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !scan.cwd || !pathKey) return;
  const res = await plugin.request(
    "mrd.openFile",
    cleanJson({
      cwd: scan.cwd,
      workspaceId: scan.workspaceId,
      pathKey,
      sessionId: scan.sessionId,
    }),
  );
  if (res.opened) {
    showBanner(
      "accent",
      scan.lang === "en" ? `Opened ${res.path} in Orca editor.` : `已在 Orca 编辑器打开 ${res.path}`,
    );
  } else {
    showBanner("warning", res.error ?? "Unable to open file in Orca editor.");
  }
}

async function stageSelectedFile(): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !scan.cwd || !pathKey) return;
  const res = await plugin.request("mrd.stage", {
    cwd: scan.cwd,
    pathKeys: [pathKey],
    sessionId: scan.sessionId,
  });
  if (res.failed.length > 0) {
    showBanner("danger", res.failed[0]?.error ?? "Stage failed");
    return;
  }
  showBanner("success", scan.lang === "en" ? "Staged file." : "已暂存当前文件。");
  await refreshScan({ forceRefresh: true });
}

async function discardSelectedFile(): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !scan.cwd || !pathKey) return;
  const confirmKey = `discard-file:${pathKey}`;
  if (read(pendingConfirmKeyAtom) !== confirmKey) {
    set(pendingConfirmKeyAtom, confirmKey);
    return;
  }
  set(pendingConfirmKeyAtom, null);
  const res = await plugin.request("mrd.discard", {
    cwd: scan.cwd,
    pathKey,
    sessionId: scan.sessionId,
  });
  if (!res.ok) {
    showBanner("danger", res.error ?? "Discard failed");
    return;
  }
  showBanner("warning", scan.lang === "en" ? "Reverted file changes." : "已回滚该文件改动。");
  await refreshScan({ forceRefresh: true });
}

async function runHunkAction(
  mode: "stage" | "unstage" | "discard",
  hunkIndex: number,
  hunk: DiffHunk,
): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !scan.cwd || !pathKey) return;

  if (mode === "discard") {
    const confirmKey = `discard-hunk:${pathKey}:${hunkIndex}`;
    if (read(pendingConfirmKeyAtom) !== confirmKey) {
      set(pendingConfirmKeyAtom, confirmKey);
      return;
    }
    set(pendingConfirmKeyAtom, null);
  }

  const res = await plugin.request("mrd.hunk", {
    cwd: scan.cwd,
    pathKey,
    mode,
    hunkIndex,
    oldStart: hunk.oldStart,
    newStart: hunk.newStart,
    sessionId: scan.sessionId,
  });
  if (!res.ok) {
    showBanner("danger", res.error ?? "Hunk action failed");
    return;
  }
  const msgZh =
    mode === "stage" ? "已暂存该代码块。" : mode === "unstage" ? "已撤回该块暂存。" : "已回滚该代码块。";
  const msgEn =
    mode === "stage" ? "Staged hunk." : mode === "unstage" ? "Unstaged hunk." : "Reverted hunk.";
  showBanner("success", scan.lang === "en" ? msgEn : msgZh);
  await refreshScan({ forceRefresh: true });
}

async function toggleFileStamp(kind: "unit" | "device"): Promise<void> {
  const scan = read(scanAtom);
  const pathKey = read(selectedPathKeyAtom);
  if (!scan || !scan.cwd || !pathKey) return;
  const fileObj = scan.files.find((f) => f.pathKey === pathKey);
  if (!fileObj) return;
  const cur =
    kind === "unit"
      ? fileObj.verification?.unitStatus
      : fileObj.verification?.deviceStatus;
  const nextStatus = cur === "pass" ? "none" : "pass";
  const updated = await plugin.request(
    "mrd.stamp",
    cleanJson({
      cwd: scan.cwd,
      ...(scan.workspaceId ? { workspaceId: scan.workspaceId } : {}),
      scope: scan.scope,
      sessionId: scan.sessionId,
      targetType: "file",
      targetKey: pathKey,
      kind,
      status: nextStatus,
      fileHash: fileObj.fileHash,
    }),
  );
  set(scanAtom, updated);
}

async function sendReviewToOrcaTerminal(enter: boolean): Promise<void> {
  const scan = read(scanAtom);
  if (!scan || !scan.cwd) return;

  // Save latest general comment draft before building & sending prompt
  await persistDraftMutation((files, generalComment) => ({ files, generalComment }));

  const terminalId = read(selectedTerminalIdAtom) || scan.defaultTerminalId;
  const res = await plugin.request(
    "mrd.sendTerminal",
    cleanJson({
      cwd: scan.cwd,
      scope: scan.scope,
      sessionId: scan.sessionId,
      terminalId,
      enter,
      includeViewedSummary: read(includeViewedSummaryAtom),
    }),
  );

  if (!res.ok) {
    showBanner("danger", res.error ?? "Failed to send review to terminal.");
    return;
  }

  if (enter) {
    showBanner(
      "success",
      scan.lang === "en"
        ? `Submitted ${res.actionableCount} review comment(s) to terminal.`
        : `已向终端发送并提交 ${res.actionableCount} 条评审意见。`,
    );
    await refreshScan({ forceRefresh: false });
  } else {
    showBanner(
      "accent",
      scan.lang === "en"
        ? `Mounted ${res.actionableCount} review comment(s) into terminal input (without pressing Enter).`
        : `已将 ${res.actionableCount} 条评审意见填入终端输入框（未自动回车）。`,
    );
  }
}

async function loadPromptPreview(): Promise<void> {
  const scan = read(scanAtom);
  if (!scan || !scan.cwd) return;
  await persistDraftMutation((files, generalComment) => ({ files, generalComment }));
  const built = await plugin.request("mrd.prompt", {
    cwd: scan.cwd,
    scope: scan.scope,
    sessionId: scan.sessionId,
    includeViewedSummary: read(includeViewedSummaryAtom),
    markAsSent: false,
  });
  set(promptPreviewAtom, built.prompt || "(No actionable comments yet)");
}

async function restoreLastSentBatch(): Promise<void> {
  const scan = read(scanAtom);
  if (!scan || !scan.cwd) return;
  const restored = await plugin.request("mrd.restore", {
    cwd: scan.cwd,
    scope: scan.scope,
    sessionId: scan.sessionId,
  });
  set(scanAtom, {
    ...scan,
    generalComment: restored.generalComment,
    progress: restored.progress,
    draftCount: restored.draftCount,
    hasLastSent: restored.hasLastSent,
  });
  set(generalCommentDraftAtom, restored.generalComment);
  showBanner(
    "accent",
    scan.lang === "en" ? "Restored last sent review batch." : "已恢复上次发送的评审草稿。",
  );
}

async function toggleLanguage(): Promise<void> {
  const scan = read(scanAtom);
  const nextLang: UiLocale = scan?.lang === "en" ? "zh" : "en";
  await plugin.request("mrd.lang", { lang: nextLang });
  await refreshScan({ forceRefresh: false });
}

async function cycleVerificationMode(): Promise<void> {
  const scan = read(scanAtom);
  const cur = normalizeVerificationMode(scan?.verificationMode);
  const nextMode: VerificationDisplayMode =
    cur === "auto" ? "always" : cur === "always" ? "off" : "auto";
  if (nextMode === "off") {
    set(onlyUnverifiedAtom, false);
  }
  await plugin.request("mrd.vermode", { mode: nextMode });
  await refreshScan({ forceRefresh: true });
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on("mrd.changed", () => {
      void refreshScan({ forceRefresh: false });
    }),
  );
  ctx.subscriptions.push(
    on("workspace.changed", () => {
      void refreshScan({ forceRefresh: true });
    }),
  );
  void refreshScan({ forceRefresh: false });
}

export default function Panel() {
  const isLoading = read(loadingAtom);
  const scan = read(scanAtom);
  const scope = read(scopeAtom);
  const sessionMode = read(sessionModeAtom);
  const activeTab = read(activeTabAtom);
  const searchQuery = read(searchQueryAtom);
  const hideSeen = read(hideSeenAtom);
  const onlyUnverified = read(onlyUnverifiedAtom);
  const selectedSessionId = read(selectedSessionIdAtom);
  const selectedTerminalId = read(selectedTerminalIdAtom);
  const selectedPathKey = read(selectedPathKeyAtom);
  const expandedKeys = read(expandedKeysAtom);
  const hunksLoading = read(hunksLoadingAtom);
  const hunksData = read(hunksAtom);
  const activeCommentHunkIdx = read(activeCommentHunkIdxAtom);
  const commentSide = read(commentSideAtom);
  const commentStartLine = read(commentStartLineAtom);
  const commentEndLine = read(commentEndLineAtom);
  const commentBody = read(commentBodyAtom);
  const fileCommentDraft = read(fileCommentDraftAtom);
  const generalCommentDraft = read(generalCommentDraftAtom);
  const includeViewed = read(includeViewedSummaryAtom);
  const promptPreview = read(promptPreviewAtom);
  const pendingConfirmKey = read(pendingConfirmKeyAtom);
  const banner = read(bannerAtom);

  const isEn = scan?.lang === "en";

  if (!scan && isLoading) {
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={2}>Multi-Repo Diff</Heading>
          <Spinner label="Scanning active Orca workspace" />
        </Row>
        <Text muted size="sm">
          Scanning repositories and worktrees in active workspace…
        </Text>
      </Stack>
    );
  }

  if (!scan || scan.noWorkspace) {
    const isRemote = scan?.workspaceReason === "remote";
    return (
      <Stack gap="md">
        <Row justify="between" align="center">
          <Heading level={2}>Multi-Repo Diff</Heading>
          <IconButton
            icon="refresh"
            label={isEn ? "Refresh" : "刷新"}
            onPress={() => refreshScan({ forceRefresh: true })}
          />
        </Row>
        <EmptyState
          icon={isRemote ? "layers" : "folder"}
          title={
            isRemote
              ? isEn
                ? "Remote / WSL Workspace"
                : "当前为远程或 WSL 工作区"
              : isEn
                ? "No Focused Local Workspace"
                : "未聚焦本地工作区"
          }
          description={
            isRemote
              ? isEn
                ? "Multi-Repo Diff scans local Git repositories and symlinked sub-repos on this desktop."
                : "Multi-Repo Diff 在本机扫描 Git 多仓与软链子目录；请切换到本地工作区。"
              : isEn
                ? "Select any local Git workspace or multi-repo folder in Orca's sidebar to follow it automatically."
                : "在 Orca 左侧选择一个本地工作区或多仓目录，面板会自动跟随并刷新改动。"
          }
        >
          <Button
            icon="refresh"
            variant="outline"
            onPress={() => refreshScan({ forceRefresh: true })}
          >
            {isEn ? "Retry Scan" : "重新扫描"}
          </Button>
        </EmptyState>
      </Stack>
    );
  }

  const visibleFiles = getVisibleFiles(scan);
  const { items: treeItems } = buildOrcaTreeItems(scan, visibleFiles);
  const selectedFile =
    (selectedPathKey ? scan.files.find((f) => f.pathKey === selectedPathKey) : undefined) ??
    visibleFiles[0];
  const selectedIdx = selectedFile
    ? visibleFiles.findIndex((f) => f.pathKey === selectedFile.pathKey)
    : -1;
  const selectedProgress = selectedFile ? scan.progress[selectedFile.pathKey] : undefined;

  const scopeOptions = [
    { value: "smart", label: isEn ? "Uncommitted + Branch" : "未提交 + 分支提交" },
    { value: "working", label: isEn ? "Working Tree Only" : "仅未提交改动" },
    { value: "unstaged", label: isEn ? "Unstaged Only" : "未暂存改动" },
    { value: "staged", label: isEn ? "Staged Only" : "已暂存改动" },
    { value: "head-1", label: isEn ? "Last Commit (HEAD~1)" : "最近一次提交" },
  ];

  const sessionOptions = [
    {
      value: "@auto",
      label: isEn ? "Auto-follow Active Session" : "自动跟随当前活跃会话",
    },
    ...scan.recentSessions.map((s) => ({
      value: s.sessionId,
      label: `${s.title} (${s.matchedFileCount})`,
    })),
  ];

  const terminalOptions =
    scan.terminals.length > 0
      ? scan.terminals.map((t) => ({
          value: t.terminalId,
          label: t.label,
        }))
      : [{ value: "", label: isEn ? "No open terminal" : "当前工作区暂无终端", disabled: true }];

  const filesWithComments = Object.entries(scan.progress).filter(
    ([, p]) => p.lineComments.length > 0 || Boolean(p.fileComment?.trim()),
  );

  return (
    <Stack gap="sm">
      <Box padding="sm" background="card" border radius="md" gap="xs">
        <Row justify="between" align="center" wrap gap="xs">
          <Row gap="xs" align="center" wrap>
            <Heading level={3}>{scan.workspaceName ?? "Workspace"}</Heading>
            {scan.workspaceBranch ? (
              <Badge tone="neutral">{scan.workspaceBranch}</Badge>
            ) : null}
            <Badge tone={scan.files.length > 0 ? "accent" : "success"}>
              {isEn
                ? `${scan.dirtyRepoCount}R · ${scan.files.length}F`
                : `${scan.dirtyRepoCount} 仓 · ${scan.files.length} 文件`}
            </Badge>
            {scan.draftCount > 0 ? (
              <Badge tone="warning">
                {isEn ? `${scan.draftCount} drafts` : `${scan.draftCount} 条批注`}
              </Badge>
            ) : null}
          </Row>
          <Row gap="xs" align="center">
            <Button
              size="xs"
              variant="ghost"
              onPress={cycleVerificationMode}
            >
              {(() => {
                const vm = normalizeVerificationMode(scan.verificationMode);
                if (isEn) {
                  return vm === "auto" ? "Ver: Auto" : vm === "always" ? "Ver: Always" : "Ver: Off";
                }
                return vm === "auto" ? "验真: 自动" : vm === "always" ? "验真: 常驻" : "验真: 关";
              })()}
            </Button>
            <Button size="xs" variant="ghost" onPress={toggleLanguage}>
              {isEn ? "中文" : "EN"}
            </Button>
            <IconButton
              icon="refresh"
              size="xs"
              label={isEn ? "Refresh" : "刷新"}
              tooltip={isEn ? "Refresh active workspace (Mod+Shift+D)" : "刷新当前工作区 (Mod+Shift+D)"}
              onPress={() => refreshScan({ forceRefresh: true })}
            />
          </Row>
        </Row>

        <Row gap="xs" align="center" wrap>
          <Select
            label={isEn ? "Diff Scope" : "对比范围"}
            labelHidden
            value={scope}
            options={scopeOptions}
            onChange={(val) => {
              const nextScope = val as DiffScope;
              set(scopeAtom, nextScope);
              void refreshScan({ overrideScope: nextScope, forceRefresh: false });
            }}
          />
          <Button
            size="xs"
            variant={sessionMode === "session" ? "solid" : "outline"}
            tone={sessionMode === "session" ? "accent" : "neutral"}
            onPress={() => set(sessionModeAtom, "session")}
          >
            {isEn
              ? `Session (${scan.sessionFileCount})`
              : `当前会话 (${scan.sessionFileCount})`}
          </Button>
          <Button
            size="xs"
            variant={sessionMode === "all" ? "solid" : "outline"}
            tone={sessionMode === "all" ? "accent" : "neutral"}
            onPress={() => set(sessionModeAtom, "all")}
          >
            {isEn ? `All (${scan.files.length})` : `全部会话 (${scan.files.length})`}
          </Button>
        </Row>

        {sessionMode === "session" && scan.recentSessions.length > 0 ? (
          <Select
            label={isEn ? "Session Filter" : "选择会话"}
            labelHidden
            value={selectedSessionId}
            options={sessionOptions}
            onChange={(val) => {
              set(selectedSessionIdAtom, val);
              void refreshScan({ overrideSessionId: val, forceRefresh: false });
            }}
          />
        ) : null}
      </Box>

      {banner ? (
        <Callout tone={banner.tone} icon="info">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{banner.text}</Text>
            <Button size="xs" variant="ghost" onPress={() => set(bannerAtom, null)}>
              {isEn ? "Dismiss" : "关闭"}
            </Button>
          </Row>
        </Callout>
      ) : null}

      {scan.error ? (
        <Callout tone="danger" title={isEn ? "Scan Error" : "扫描异常"} icon="error">
          <Text size="xs">{scan.error}</Text>
        </Callout>
      ) : null}

      <Tabs
        label={isEn ? "Multi-Repo Diff Views" : "多仓审阅视图"}
        value={activeTab}
        onChange={(val) => set(activeTabAtom, val as "files" | "diff" | "review")}
      >
        <Tab
          value="files"
          icon="branch"
          label={isEn ? `Files (${visibleFiles.length})` : `文件树 (${visibleFiles.length})`}
        >
          <Stack gap="sm">
            <Input
              label={isEn ? "Search files" : "搜索文件"}
              labelHidden
              type="search"
              value={searchQuery}
              placeholder={
                isEn
                  ? `Filter ${visibleFiles.length}/${scan.files.length} files or repos…`
                  : `搜索仓库、目录或文件 (${visibleFiles.length}/${scan.files.length})…`
              }
              onChange={(val) => set(searchQueryAtom, val)}
            />

            <Row justify="between" align="center" wrap gap="xs">
              <Row gap="sm" align="center" wrap>
                {(() => {
                  const vm = normalizeVerificationMode(scan.verificationMode);
                  const hasEvidence =
                    Object.values(scan.repoVerifications ?? {}).some((rv) =>
                      Boolean(rv?.hasAnyEvidence),
                    ) ||
                    scan.files.some(
                      (f) =>
                        isActiveVerificationStatus(f.verification?.unitStatus) ||
                        isActiveVerificationStatus(f.verification?.deviceStatus),
                    );
                  if (vm === "always" || (vm === "auto" && hasEvidence)) {
                    return (
                      <Switch
                        label={isEn ? "Unverified only" : "只看未测"}
                        checked={onlyUnverified}
                        onChange={(v) => set(onlyUnverifiedAtom, v)}
                      />
                    );
                  }
                  return null;
                })()}
                <Switch
                  label={isEn ? "Hide seen" : "隐藏已阅"}
                  checked={hideSeen}
                  onChange={(v) => set(hideSeenAtom, v)}
                />
              </Row>
              {visibleFiles.length > 0 ? (
                <Button
                  size="xs"
                  variant="ghost"
                  icon="check"
                  onPress={markAllVisibleSeen}
                >
                  {isEn ? "Mark All Seen" : "全部标已阅"}
                </Button>
              ) : null}
            </Row>

            {visibleFiles.length === 0 ? (
              <EmptyState
                icon="check"
                title={
                  sessionMode === "session" && scan.files.length > 0
                    ? isEn
                      ? "No Edits in Current Session"
                      : "当前会话暂无代码修改"
                    : isEn
                      ? "No Matching Changed Files"
                      : "暂无匹配的改动文件"
                }
                description={
                  sessionMode === "session" && scan.files.length > 0
                    ? isEn
                      ? `Workspace has ${scan.files.length} file(s) from other sessions or branches.`
                      : `工作区另有 ${scan.files.length} 个其他会话或分支的改动文件。`
                    : isEn
                      ? "Working tree is clean under the current scope and filter."
                      : "当前对比范围与筛选条件下没有未合入改动。"
                }
              >
                {sessionMode === "session" && scan.files.length > 0 ? (
                  <Button
                    variant="outline"
                    icon="layers"
                    onPress={() => set(sessionModeAtom, "all")}
                  >
                    {isEn
                      ? `Show All Sessions (${scan.files.length})`
                      : `查看全部会话 (${scan.files.length})`}
                  </Button>
                ) : null}
              </EmptyState>
            ) : (
              <Tree
                label={isEn ? "Changed repositories and files" : "改动仓库与文件树"}
                items={treeItems}
                selected={selectedFile ? `file:${selectedFile.pathKey}` : undefined}
                expanded={expandedKeys}
                maxHeight="lg"
                onToggle={({ key, expanded }) => {
                  update(expandedKeysAtom, (prev) =>
                    expanded
                      ? prev.includes(key)
                        ? prev
                        : [...prev, key]
                      : prev.filter((k) => k !== key),
                  );
                }}
                onSelect={({ key }) => {
                  if (key.startsWith("file:")) {
                    void selectFileAndShowDiff(key.slice("file:".length));
                  }
                }}
                onAction={({ key }) => {
                  if (key.startsWith("file:")) {
                    void selectFileAndShowDiff(key.slice("file:".length));
                  }
                }}
              />
            )}
          </Stack>
        </Tab>

        <Tab
          value="diff"
          icon="code"
          label={
            selectedFile
              ? isEn
                ? "Diff"
                : "对比审阅"
              : isEn
                ? "Diff (0)"
                : "对比审阅 (0)"
          }
        >
          {!selectedFile ? (
            <EmptyState
              icon="file"
              title={isEn ? "No File Selected" : "尚未选择改动文件"}
              description={
                isEn
                  ? "Pick any changed file from the Files tab to inspect hunks and add inline review comments."
                  : "请在「文件树」标签页点击任一改动文件以查看代码块并添加行级批注。"
              }
            />
          ) : (
            <Stack gap="sm">
              <Box padding="sm" background="muted" border radius="md" gap="xs">
                <Row justify="between" align="center" wrap gap="xs">
                  <Row gap="xs" align="center">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={visibleFiles.length <= 1}
                      onPress={() => stepSelectedFile(-1)}
                    >
                      {isEn ? "Prev" : "上一文件"}
                    </Button>
                    <Badge tone="neutral">
                      {`${selectedIdx >= 0 ? selectedIdx + 1 : 1} / ${Math.max(1, visibleFiles.length)}`}
                    </Badge>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={visibleFiles.length <= 1}
                      onPress={() => stepSelectedFile(1)}
                    >
                      {isEn ? "Next" : "下一文件"}
                    </Button>
                  </Row>
                  <Row gap="xs" align="center">
                    <Badge tone="success">{`+${selectedFile.additions}`}</Badge>
                    <Badge tone="danger">{`-${selectedFile.deletions}`}</Badge>
                  </Row>
                </Row>

                <Text size="sm" weight="semibold">
                  <Code>{selectedFile.path}</Code>
                </Text>
                <Text size="xs" muted>
                  {`${selectedFile.repoDisplayPath} (${selectedFile.branch}) · [${statusShortTag(selectedFile.status)}]`}
                </Text>

                <Row gap="xs" wrap align="center">
                  <Button
                    size="xs"
                    variant="outline"
                    icon="open-external"
                    onPress={openSelectedFileInOrca}
                  >
                    {isEn ? "Open in Editor" : "打开源码"}
                  </Button>
                  <Button
                    size="xs"
                    variant={selectedProgress?.status === "seen" ? "solid" : "outline"}
                    tone={selectedProgress?.status === "seen" ? "success" : "neutral"}
                    icon="check"
                    onPress={() => toggleFileSeen(selectedFile.pathKey)}
                  >
                    {selectedProgress?.status === "seen"
                      ? isEn
                        ? "Seen"
                        : "已阅"
                      : isEn
                        ? "Mark Seen"
                        : "标为已阅"}
                  </Button>
                  {scope !== "staged" && scope !== "head-1" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      icon="add"
                      onPress={stageSelectedFile}
                    >
                      {isEn ? "Stage File" : "暂存文件"}
                    </Button>
                  ) : null}
                  {scope !== "staged" && scope !== "head-1" ? (
                    <Button
                      size="xs"
                      variant={
                        pendingConfirmKey === `discard-file:${selectedFile.pathKey}`
                          ? "solid"
                          : "ghost"
                      }
                      tone="danger"
                      icon="delete"
                      onPress={discardSelectedFile}
                    >
                      {pendingConfirmKey === `discard-file:${selectedFile.pathKey}`
                        ? isEn
                          ? "Confirm Revert!"
                          : "确认回滚文件！"
                        : isEn
                          ? "Revert File"
                          : "回滚文件"}
                    </Button>
                  ) : null}
                  {(() => {
                    const vm = normalizeVerificationMode(scan.verificationMode);
                    if (vm === "off") return null;
                    const uSt = selectedFile.verification?.unitStatus;
                    const dSt = selectedFile.verification?.deviceStatus;
                    const showUnitBtn = vm === "always" || isActiveVerificationStatus(uSt);
                    const showDevBtn = vm === "always" || isActiveVerificationStatus(dSt);
                    const devKind =
                      selectedFile.verification?.deviceKind ??
                      scan.repoVerifications[selectedFile.repoKey]?.deviceKind ??
                      "e2e";
                    const devNoun =
                      devKind === "physical" ? (isEn ? "Device" : "真机") : "E2E";
                    return (
                      <>
                        {showUnitBtn ? (
                          <Button
                            size="xs"
                            variant={uSt === "pass" ? "solid" : "ghost"}
                            tone={
                              uSt === "pass"
                                ? "success"
                                : uSt === "fail"
                                  ? "danger"
                                  : uSt === "stale" || uSt === "partial"
                                    ? "warning"
                                    : "neutral"
                            }
                            onPress={() => toggleFileStamp("unit")}
                          >
                            {uSt === "pass"
                              ? `UT ✓${selectedFile.verification?.unitPct != null ? ` (${selectedFile.verification.unitPct}%)` : ""}`
                              : uSt === "partial"
                                ? `UT ~${selectedFile.verification?.unitPct != null ? ` (${selectedFile.verification.unitPct}%)` : ""}`
                                : uSt === "stale"
                                  ? "UT ↻"
                                  : uSt === "fail"
                                    ? "UT ✗"
                                    : "+ UT"}
                          </Button>
                        ) : null}
                        {showDevBtn ? (
                          <Button
                            size="xs"
                            variant={dSt === "pass" ? "solid" : "ghost"}
                            tone={
                              dSt === "pass"
                                ? "success"
                                : dSt === "fail"
                                  ? "danger"
                                  : dSt === "stale" || dSt === "partial"
                                    ? "warning"
                                    : "neutral"
                            }
                            onPress={() => toggleFileStamp("device")}
                          >
                            {dSt === "pass"
                              ? `${devNoun} ✓${selectedFile.verification?.devicePct != null ? ` (${selectedFile.verification.devicePct}%)` : ""}`
                              : dSt === "partial"
                                ? `${devNoun} ~${selectedFile.verification?.devicePct != null ? ` (${selectedFile.verification.devicePct}%)` : ""}`
                                : dSt === "stale"
                                  ? `${devNoun} ↻`
                                  : dSt === "fail"
                                    ? `${devNoun} ✗`
                                    : `+ ${devNoun}`}
                          </Button>
                        ) : null}
                      </>
                    );
                  })()}
                </Row>
              </Box>

              {selectedProgress && selectedProgress.lineComments.length > 0 ? (
                <Box padding="sm" border="warning" radius="md" gap="xs">
                  <Text size="xs" weight="semibold">
                    {isEn
                      ? `Inline Comments (${selectedProgress.lineComments.length})`
                      : `当前文件行内批注 (${selectedProgress.lineComments.length})`}
                  </Text>
                  {selectedProgress.lineComments.map((lc) => (
                    <Box
                      key={lc.id}
                      padding="xs"
                      background="card"
                      border={lc.drifted ? "warning" : true}
                      radius="sm"
                      gap="xs"
                    >
                      <Row justify="between" align="center" gap="xs">
                        <Row gap="xs" align="center">
                          <Badge tone="accent">
                            {`${lc.side === "new" ? "+" : "-"}L${lc.startLine}${lc.endLine > lc.startLine ? `-${lc.endLine}` : ""}`}
                          </Badge>
                          {lc.drifted ? (
                            <Badge tone="warning">
                              {isEn ? "Drifted" : "代码已变动"}
                            </Badge>
                          ) : null}
                        </Row>
                        <IconButton
                          icon="delete"
                          size="xs"
                          tone="danger"
                          label={isEn ? "Delete comment" : "删除批注"}
                          onPress={() => deleteLineComment(selectedFile.pathKey, lc.id)}
                        />
                      </Row>
                      <Text size="xs">{lc.body}</Text>
                    </Box>
                  ))}
                </Box>
              ) : null}

              <Collapsible
                title={
                  selectedProgress?.fileComment
                    ? isEn
                      ? "File-level Note (Saved)"
                      : "文件级备注（已保存）"
                    : isEn
                      ? "Add File-level Note"
                      : "添加文件级备注"
                }
              >
                <Stack gap="xs">
                  <Textarea
                    label={isEn ? "File note" : "文件备注"}
                    labelHidden
                    rows={2}
                    value={fileCommentDraft}
                    placeholder={
                      isEn
                        ? "Architectural or file-wide review feedback…"
                        : "输入针对整个文件的修改要求或设计反馈…"
                    }
                    onChange={(v) => set(fileCommentDraftAtom, v)}
                    onSubmit={() => void saveActiveFileComment()}
                  />
                  <Row justify="end">
                    <Button size="xs" variant="outline" onPress={saveActiveFileComment}>
                      {isEn ? "Save File Note" : "保存文件备注"}
                    </Button>
                  </Row>
                </Stack>
              </Collapsible>

              {hunksLoading ? (
                <Row gap="xs" align="center">
                  <Spinner label="Loading diff hunks" />
                  <Text size="xs" muted>
                    {isEn ? "Loading diff hunks…" : "正在加载代码块差异…"}
                  </Text>
                </Row>
              ) : !hunksData || hunksData.status === "missing" ? (
                <Callout tone="warning" icon="warning">
                  <Text size="xs">
                    {hunksData?.error ??
                      (isEn ? "No diff hunks available." : "暂无可展示的代码差异块。")}
                  </Text>
                </Callout>
              ) : hunksData.status === "binary" ? (
                <EmptyState
                  icon="file"
                  title={isEn ? "Binary File" : "二进制文件"}
                  description={
                    isEn
                      ? "Binary changes cannot be rendered inline; you can still add a file-level note above."
                      : "二进制文件不支持文本对比，你仍可在上方添加文件级备注。"
                  }
                />
              ) : hunksData.status === "too_large" ? (
                <EmptyState
                  icon="warning"
                  title={isEn ? "Large Diff Patch" : "大体积改动文件"}
                  description={
                    isEn
                      ? "Diff exceeds the inline preview threshold."
                      : "差异内容较大，默认折叠以保持流畅。"
                  }
                >
                  <Button
                    variant="outline"
                    onPress={() => loadHunksForPathKey(scan, selectedFile.pathKey, true)}
                  >
                    {isEn ? "Force Load Full Diff" : "强制加载完整对比"}
                  </Button>
                </EmptyState>
              ) : hunksData.hunks.length === 0 ? (
                <Text size="xs" muted>
                  {isEn ? "No line differences." : "无文本行差异。"}
                </Text>
              ) : (
                <Stack gap="sm">
                  {hunksData.hunks.map((hunk, hIdx) => {
                    const confirmHunkKey = `discard-hunk:${selectedFile.pathKey}:${hIdx}`;
                    const isCommenting = activeCommentHunkIdx === hIdx;
                    return (
                      <Box
                        key={`hunk-${hIdx}-${hunk.oldStart}-${hunk.newStart}`}
                        padding="xs"
                        border
                        radius="md"
                        gap="xs"
                      >
                        <Row justify="between" align="center" wrap gap="xs">
                          <Text size="xs" muted>
                            <Code>{`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`}</Code>
                          </Text>
                          <Row gap="xs" wrap align="center">
                            {scope !== "staged" && scope !== "head-1" ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                icon="add"
                                onPress={() => runHunkAction("stage", hIdx, hunk)}
                              >
                                {isEn ? "Stage Hunk" : "+ 暂存此块"}
                              </Button>
                            ) : null}
                            {scope === "staged" ? (
                              <Button
                                size="xs"
                                variant="ghost"
                                icon="remove"
                                onPress={() => runHunkAction("unstage", hIdx, hunk)}
                              >
                                {isEn ? "Unstage Hunk" : "撤回暂存"}
                              </Button>
                            ) : null}
                            {scope !== "staged" && scope !== "head-1" ? (
                              <Button
                                size="xs"
                                variant={
                                  pendingConfirmKey === confirmHunkKey ? "solid" : "ghost"
                                }
                                tone="danger"
                                onPress={() => runHunkAction("discard", hIdx, hunk)}
                              >
                                {pendingConfirmKey === confirmHunkKey
                                  ? isEn
                                    ? "Confirm!"
                                    : "确认回滚此块！"
                                  : isEn
                                    ? "Revert Hunk"
                                    : "回滚此块"}
                              </Button>
                            ) : null}
                            <Button
                              size="xs"
                              variant={isCommenting ? "solid" : "outline"}
                              tone="accent"
                              icon="edit"
                              onPress={() => {
                                if (isCommenting) {
                                  set(activeCommentHunkIdxAtom, null);
                                } else {
                                  const defaultLine = String(Math.max(1, hunk.newStart));
                                  set(commentSideAtom, "new");
                                  set(commentStartLineAtom, defaultLine);
                                  set(commentEndLineAtom, defaultLine);
                                  set(activeCommentHunkIdxAtom, hIdx);
                                }
                              }}
                            >
                              {isEn ? "+ Comment" : "+ 批注"}
                            </Button>
                          </Row>
                        </Row>

                        <CodeView
                          language="diff"
                          code={formatHunkForCodeView(hunk)}
                          maxHeight="md"
                        />

                        {isCommenting ? (
                          <Box padding="sm" background="muted" border="accent" radius="sm" gap="xs">
                            <Row gap="xs" align="center" wrap>
                              <Select
                                label={isEn ? "Side" : "行侧"}
                                labelHidden
                                value={commentSide}
                                options={[
                                  {
                                    value: "new",
                                    label: isEn ? "New (+) Line" : "新代码行 (+)",
                                  },
                                  {
                                    value: "old",
                                    label: isEn ? "Old (-) Line" : "旧代码行 (-)",
                                  },
                                ]}
                                onChange={(v) => set(commentSideAtom, v as "new" | "old")}
                              />
                              <Input
                                label={isEn ? "Start line" : "起始行"}
                                labelHidden
                                value={commentStartLine}
                                placeholder="Start line"
                                onChange={(v) => set(commentStartLineAtom, v)}
                              />
                              <Input
                                label={isEn ? "End line" : "结束行"}
                                labelHidden
                                value={commentEndLine}
                                placeholder="End line"
                                onChange={(v) => set(commentEndLineAtom, v)}
                              />
                            </Row>
                            <Textarea
                              label={isEn ? "Inline review comment" : "行内评审意见"}
                              labelHidden
                              rows={3}
                              value={commentBody}
                              placeholder={
                                isEn
                                  ? "Describe what should be fixed here (Cmd+Enter to save)…"
                                  : "输入针对该行/区间的修改意见（Cmd+Enter 保存）…"
                              }
                              onChange={(v) => set(commentBodyAtom, v)}
                              onSubmit={() => void addLineCommentToSelectedFile(hunk)}
                            />
                            <Row justify="end" gap="xs">
                              <Button
                                size="xs"
                                variant="ghost"
                                onPress={() => set(activeCommentHunkIdxAtom, null)}
                              >
                                {isEn ? "Cancel" : "取消"}
                              </Button>
                              <Button
                                size="xs"
                                variant="solid"
                                tone="accent"
                                onPress={() => addLineCommentToSelectedFile(hunk)}
                              >
                                {isEn ? "Save Comment" : "保存行批注"}
                              </Button>
                            </Row>
                          </Box>
                        ) : null}
                      </Box>
                    );
                  })}
                </Stack>
              )}
            </Stack>
          )}
        </Tab>

        <Tab
          value="review"
          icon="terminal"
          label={
            isEn
              ? `Terminal (${scan.draftCount})`
              : `打回终端 (${scan.draftCount})`
          }
        >
          <Stack gap="sm">
            <Box padding="sm" background="card" border radius="md" gap="xs">
              <Text size="xs" weight="semibold">
                {isEn ? "Target Orca Terminal / Agent" : "目标 Orca 终端 / Agent 会话"}
              </Text>
              <Select
                label={isEn ? "Target Terminal" : "选择目标终端"}
                labelHidden
                value={selectedTerminalId}
                options={terminalOptions}
                disabled={scan.terminals.length === 0}
                onChange={(val) => set(selectedTerminalIdAtom, val)}
              />

              <Separator />

              <Text size="xs" weight="semibold">
                {isEn ? "Overall Review Summary" : "总体评审意见（可选）"}
              </Text>
              <Textarea
                label={isEn ? "General review comment" : "总体评审意见"}
                labelHidden
                rows={3}
                value={generalCommentDraft}
                placeholder={
                  isEn
                    ? "Overall guidance before sending inline comments to the terminal…"
                    : "汇总整体修改要求，将与各仓库行级批注一并格式化打回终端…"
                }
                onChange={(v) => set(generalCommentDraftAtom, v)}
              />

              <Switch
                label={
                  isEn
                    ? "Include summary of files marked Seen"
                    : "附带已标「已阅」的文件清单"
                }
                checked={includeViewed}
                onChange={(v) => set(includeViewedSummaryAtom, v)}
              />

              <Row gap="xs" wrap justify="between" align="center">
                <Row gap="xs" wrap>
                  <Button
                    variant="outline"
                    icon="terminal"
                    disabled={scan.terminals.length === 0}
                    onPress={() => sendReviewToOrcaTerminal(false)}
                  >
                    {isEn ? "Mount in Terminal" : "填入终端（不回车）"}
                  </Button>
                  <Button
                    variant="solid"
                    tone="accent"
                    icon="play"
                    disabled={scan.terminals.length === 0}
                    onPress={() => sendReviewToOrcaTerminal(true)}
                  >
                    {isEn ? "Send & Run in Terminal" : "打回终端并执行"}
                  </Button>
                </Row>

                {scan.hasLastSent ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    icon="refresh"
                    onPress={restoreLastSentBatch}
                  >
                    {isEn ? "Restore Last Sent" : "恢复上次已发"}
                  </Button>
                ) : null}
              </Row>
            </Box>

            {filesWithComments.length > 0 ? (
              <Box padding="sm" border radius="md" gap="xs">
                <Text size="xs" weight="semibold">
                  {isEn
                    ? `Pending Comments Across ${filesWithComments.length} File(s)`
                    : `待发批注清单（共涉及 ${filesWithComments.length} 个文件）`}
                </Text>
                {filesWithComments.map(([pk, prog]) => (
                  <Box key={pk} padding="xs" background="muted" radius="sm" gap="xs">
                    <Row justify="between" align="center" gap="xs">
                      <Text size="xs" weight="medium" truncate>
                        <Code>{pk}</Code>
                      </Text>
                      <Button
                        size="xs"
                        variant="ghost"
                        onPress={() => selectFileAndShowDiff(pk)}
                      >
                        {isEn ? "Jump" : "查看"}
                      </Button>
                    </Row>
                    {prog.fileComment ? (
                      <Text size="xs">{`[File] ${prog.fileComment}`}</Text>
                    ) : null}
                    {prog.lineComments.map((lc) => (
                      <Text key={lc.id} size="xs" muted>
                        {`• L${lc.startLine}${lc.endLine > lc.startLine ? `-${lc.endLine}` : ""}: ${lc.body}`}
                      </Text>
                    ))}
                  </Box>
                ))}
              </Box>
            ) : null}

            <Collapsible
              title={isEn ? "Preview Formatted Markdown Prompt" : "预览结构化打回 Prompt"}
              onChange={(open) => {
                if (open) void loadPromptPreview();
              }}
            >
              <Stack gap="xs">
                <Row justify="end">
                  <Button size="xs" variant="ghost" onPress={loadPromptPreview}>
                    {isEn ? "Refresh Preview" : "刷新预览"}
                  </Button>
                </Row>
                <CodeView
                  language="markdown"
                  code={promptPreview ?? (isEn ? "Click Refresh Preview…" : "展开后自动生成预览…")}
                  maxHeight="md"
                />
              </Stack>
            </Collapsible>
          </Stack>
        </Tab>
      </Tabs>
    </Stack>
  );
}

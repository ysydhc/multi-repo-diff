// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import type {
  DeviceChannelKind,
  VerificationDisplayMode,
  VerificationLevel,
} from "./types";

export type UiLocale = "zh" | "en";

export const DEFAULT_UI_LOCALE: UiLocale = "zh";

export const DEFAULT_VERIFICATION_MODE: VerificationDisplayMode = "auto";

export function normalizeUiLocale(raw: unknown): UiLocale {
  if (typeof raw === "string" && raw.trim().toLowerCase().startsWith("en")) {
    return "en";
  }
  return "zh";
}

export function normalizeVerificationMode(raw: unknown): VerificationDisplayMode {
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    if (v === "always" || v === "off" || v === "auto") {
      return v;
    }
  }
  return "auto";
}

export function isActiveVerificationStatus(level?: VerificationLevel): boolean {
  return (
    level === "pass" || level === "partial" || level === "stale" || level === "fail"
  );
}

export interface UiMessages {
  appTitle: string;
  sessionCurrentTab: (count: number) => string;
  sessionAllTab: (count: number) => string;
  sessionCurrentTitle: string;
  sessionAllTitle: string;
  sessionPickerTitle: string;
  sessionAutoBadge: string;
  sessionManualBadge: string;
  sessionAutoFollowOption: string;
  sessionResetAutoBtn: string;
  sessionUnknownLabel: string;
  sidebarCollapseTitle: string;
  sidebarExpandTitle: string;
  prevFileTitle: string;
  nextFileTitle: string;
  emptySessionClean: string;
  emptySessionOtherHint: (otherCount: number) => string;
  btnViewAllSessions: (totalCount: number) => string;
  allWorkspaces: (count: number) => string;
  projectSelectTitle: string;
  projectOptionLabel: (name: string, folderCount: number) => string;
  projectCustomOption: string;
  filterBtnLabel: (activeCount: number) => string;
  moreActionsBtn: string;
  settingsBtnTitle: string;
  simOnlyHint: (pct: number) => string;
  cwdPlaceholder: string;
  scanBtn: string;
  scanningBtn: string;
  refreshBtn: string;
  scopeSmart: string;
  scopeWorking: string;
  scopeUnstaged: string;
  scopeStaged: string;
  scopeHead1: string;
  viewUnified: string;
  viewSplit: string;
  restoreLast: string;
  allRepos: (count: number) => string;
  badgeWorktree: string;
  badgeSymlink: string;
  modeTree: string;
  modeStatus: string;
  modeFlat: string;
  expandAllTitle: string;
  collapseAllTitle: string;
  markAllViewedBtn: string;
  filterOnlyUnverified: string;
  filterOnlyUnverifiedTitle: string;
  filterHideViewed: string;
  filterHideViewedTitle: string;
  searchPlaceholder: (shown: number, total: number) => string;
  statusModified: string;
  statusAdded: string;
  statusDeleted: string;
  statusUntracked: string;
  workspaceRootLabel: string;
  emptyScanning: string;
  emptyFiltered: string;
  emptyClean: string;
  emptySelectFile: string;
  loadingHunks: string;
  binaryChanged: (path: string) => string;
  largeDiffCollapsed: (lines: number) => string;
  loadFullDiff: string;
  noLineChanges: string;
  lineClickHint: string;
  btnViewed: string;
  btnMarkViewed: string;
  btnIgnored: string;
  btnIgnore: string;
  btnFileNote: string;
  btnOpenFile: string;
  btnStage: string;
  btnDiscard: string;
  btnConfirmDiscard: string;
  btnStageHunk: string;
  btnUnstageHunk: string;
  btnDiscardHunk: string;
  btnConfirmDiscardHunk: string;
  composerPillSession: (files: number, drafts: number) => string;
  composerPillWorkspace: (files: number, drafts: number) => string;
  tagCommittedBranch: string;
  fileNoteLabel: string;
  fileNotePlaceholder: string;
  unitShort: string;
  deviceShort: string;
  e2eShort: string;
  verModeLabel: string;
  verModeAuto: string;
  verModeAlways: string;
  verModeOff: string;
  verModeTooltip: string;
  verLevelLabel: (level?: VerificationLevel) => string;
  verStampTooltip: (channelLabel: string) => string;
  deviceNaLabel: string;
  deviceNaTooltip: string;
  btnCommentUncovered: (count: number) => string;
  btnCommentUncoveredTitle: string;
  staleReasonText: (rawReason?: string) => string;
  covE2eTitle: string;
  covGenericE2eTitle: string;
  covUnitTitle: string;
  covMissTitle: string;
  expandContextBtn: string;
  commentLineMeta: (side: "old" | "new", start: number, end: number) => string;
  commentDriftedNote: string;
  btnDelete: string;
  draftEditorMeta: (side: "old" | "new", start: number, end: number) => string;
  draftPlaceholder: string;
  btnCancel: string;
  btnSaveComment: string;
  generalPlaceholder: string;
  pendingCount: (count: number) => string;
  btnCopyMarkdown: string;
  btnAttachPill: string;
  btnSendToAgent: (count: number) => string;
  btnBatchSend: (count: number) => string;
  mobileTabFiles: string;
  mobileTabDiff: string;
  paseoRepoFileCount: (repos: number, files: number) => string;
  paseoSendHeading: (count: number) => string;
  paseoTargetAgent: string;
  paseoNewAgent: string;
  paseoTargetPinnedBadge: string;
  paseoTargetMatchedBadge: string;
  paseoTargetMultiBadge: string;
  paseoTargetPickPlaceholder: (count: number) => string;
  paseoTargetMultiWarning: (count: number) => string;
  paseoTargetPinnedMissingWarning: string;
  paseoTargetBatchTag: string;
  paseoTargetAutoTabTag: string;
  paseoDeleteBatch: string;
  paseoConfirmDeleteBatch: string;
  paseoSentHistoryBtn: (count: number) => string;
  paseoSentHistoryHeading: (count: number) => string;
  paseoNoPendingDrafts: string;
  paseoViewPrompt: string;
  paseoHidePrompt: string;
  paseoRestoreBatch: string;
  paseoBatchDeleted: string;
  paseoDeletingBatch: string;
  paseoPickTargetFirst: string;
  paseoTabSend: (count: number) => string;
  paseoTabComments: (count: number) => string;
  paseoTabHistory: (count: number) => string;
  paseoCommentsEmpty: string;
  paseoGeneralCommentLabel: string;
  paseoFileNoteTag: string;
  paseoEdit: string;
  paseoSave: string;
  paseoJumpToFile: string;
  paseoNoSentHistory: string;
  paseoExpandDrawer: string;
  paseoRestoreDrawer: string;
  paseoIfBusy: string;
  paseoQueueSafe: string;
  paseoInterruptNow: string;
  paseoClose: string;
  paseoSending: string;
  paseoDismissHint: string;
  paseoWaitingWorkspace: string;
  bannerStampedPass: (
    kind: "unit" | "device",
    path: string,
    deviceKind?: DeviceChannelKind,
  ) => string;
  bannerStampedClear: (
    kind: "unit" | "device",
    path: string,
    deviceKind?: DeviceChannelKind,
  ) => string;
  bannerUncoveredAdded: (count: number) => string;
  bannerStaged: (path: string) => string;
  bannerDiscarded: (path: string) => string;
  bannerHunkStaged: (path: string) => string;
  bannerHunkUnstaged: (path: string) => string;
  bannerHunkDiscarded: (path: string) => string;
  bannerRestored: string;
  bannerNoComments: string;
  bannerCopied: (count: number) => string;
  bannerAttached: (count: number) => string;
  bannerSent: (count: number) => string;
  bannerMarkedAllViewed: (count: number) => string;
  bannerHostDeclined: string;
  uncoveredAutoComment: (lineList: string, moreCount: number) => string;
}

const ZH_MESSAGES: UiMessages = {
  appTitle: "多仓代码审查",
  sessionCurrentTab: (n) => `当前会话 (${n})`,
  sessionAllTab: (n) => `全部会话 (${n})`,
  sessionCurrentTitle: "仅查看当前对话会话修改或提交的文件（含关联 Worktree 分支）",
  sessionAllTitle: "查看工作区内所有会话与关联分支的全部文件",
  sessionPickerTitle: "切换要查看的对话会话（当你在左侧切换历史对话标签页时可在此选择）",
  sessionAutoBadge: "自动",
  sessionManualBadge: "已锁定",
  sessionAutoFollowOption: "自动跟随当前对话页签",
  sessionResetAutoBtn: "恢复自动",
  sessionUnknownLabel: "当前对话",
  sidebarCollapseTitle: "收起左侧文件栏",
  sidebarExpandTitle: "展开左侧文件栏",
  prevFileTitle: "上一个文件 (K)",
  nextFileTitle: "下一个文件 (J)",
  emptySessionClean: "当前会话暂无代码修改。",
  emptySessionOtherHint: (n) => `工作区另有 ${n} 个其他会话或分支的改动文件。`,
  btnViewAllSessions: (n) => `查看全部会话 (${n})`,
  allWorkspaces: (n) => `全部工作区 (${n})`,
  projectSelectTitle: "切换绑定的 Antigravity 项目（自动加载该项目关联的多仓代码与对话）",
  projectOptionLabel: (name, n) => (n > 1 ? `项目 · ${name} (${n}仓)` : `项目 · ${name}`),
  projectCustomOption: "自定义目录路径…",
  filterBtnLabel: (n) => (n > 0 ? `筛选 · ${n}` : "视图与筛选"),
  moreActionsBtn: "更多",
  settingsBtnTitle: "界面语言与偏好设置",
  simOnlyHint: (pct) => `模拟器 ${Math.round(pct)}%（不计入真机）`,
  cwdPlaceholder: "输入工作区目录路径...",
  scanBtn: "刷新",
  scanningBtn: "扫描中",
  refreshBtn: "刷新",
  scopeSmart: "未提交 + 分支提交",
  scopeWorking: "仅未提交",
  scopeUnstaged: "未暂存改动",
  scopeStaged: "已暂存改动",
  scopeHead1: "最近一次提交",
  viewUnified: "单栏",
  viewSplit: "双栏",
  restoreLast: "恢复上次批注",
  allRepos: (n) => `全部仓库 (${n})`,
  badgeWorktree: "工作树",
  badgeSymlink: "软链",
  modeTree: "目录",
  modeStatus: "状态",
  modeFlat: "列表",
  expandAllTitle: "展开全部目录",
  collapseAllTitle: "折叠全部目录",
  markAllViewedBtn: "✓ 当前列表全部标已读",
  filterOnlyUnverified: "只看未测",
  filterOnlyUnverifiedTitle: "仅显示尚未完成单测或真机验证的文件",
  filterHideViewed: "隐藏已读",
  filterHideViewedTitle: "隐藏已标记为已读或忽略的文件",
  searchPlaceholder: (shown, total) => `搜索文件或目录 (${shown}/${total})...`,
  statusModified: "已修改",
  statusAdded: "新增与暂存",
  statusDeleted: "已删除",
  statusUntracked: "未跟踪 / 其他",
  workspaceRootLabel: "当前工作区",
  emptyScanning: "正在扫描仓库改动...",
  emptyFiltered: "当前筛选条件下没有匹配文件。",
  emptyClean: "所有仓库工作区均干净无改动。",
  emptySelectFile: "在左侧选择改动文件查看对比（支持 J/K 切换文件，点击代码行写批注）。",
  loadingHunks: "正在加载代码差异...",
  binaryChanged: (p) => `二进制文件已变更（${p}），可在上方添加文件备注。`,
  largeDiffCollapsed: (n) => `改动较大（共 ${n} 行），为保证流畅已默认折叠。`,
  loadFullDiff: "加载完整差异",
  noLineChanges: "暂无可展示的代码行差异。",
  lineClickHint: "点击代码行添加批注 · 按住 Shift 点击可选中多行",
  btnViewed: "✓ 已读",
  btnMarkViewed: "标为已读",
  btnIgnored: "⊘ 已忽略",
  btnIgnore: "忽略",
  btnFileNote: "文件备注",
  btnOpenFile: "打开源码",
  btnStage: "+ 暂存",
  btnDiscard: "放弃改动",
  btnConfirmDiscard: "确认放弃!",
  btnStageHunk: "+ 暂存此块",
  btnUnstageHunk: "撤回暂存",
  btnDiscardHunk: "回滚此块",
  btnConfirmDiscardHunk: "确认回滚!",
  composerPillSession: (f, d) => `改动 ${f} 文件${d > 0 ? ` · 💬${d}` : ""}`,
  composerPillWorkspace: (f, d) => `工作区改动 (${f})${d > 0 ? ` · 💬${d}` : ""}`,
  tagCommittedBranch: "已提交于分支",
  fileNoteLabel: "当前文件整体审查备注：",
  fileNotePlaceholder: "输入针对该文件的整体修改建议（失焦或回车自动保存）...",
  unitShort: "单测",
  deviceShort: "真机",
  e2eShort: "E2E",
  verModeLabel: "测试验真",
  verModeAuto: "按需自动",
  verModeAlways: "常驻门禁",
  verModeOff: "隐藏关闭",
  verModeTooltip:
    "按需自动：仅在检测到单测/真机/E2E 报告或人工签收时显示；常驻门禁：始终显示未测状态与手动签收；隐藏关闭：完全隐藏并跳过覆盖率扫描",
  verLevelLabel: (level) => {
    switch (level) {
      case "pass":
        return "已通过";
      case "partial":
        return "部分覆盖";
      case "stale":
        return "改后待重测";
      case "fail":
        return "未通过";
      case "na":
        return "无需";
      default:
        return "未测";
    }
  },
  verStampTooltip: (ch) => `点击切换「${ch}已通过」人工签收状态（后续若再次改码会自动变为待重测）`,
  deviceNaLabel: "真机: 无需",
  deviceNaTooltip: "后端或非客户端仓库，自动豁免真机验证",
  btnCommentUncovered: (n) => `批注未测行 (${n})`,
  btnCommentUncoveredTitle: "一键生成批注，列出当前文件中未被单测/真机覆盖的新增代码行",
  staleReasonText: () => "验证后文件又有修改，请重新验证",
  covE2eTitle: "真机 E2E 已覆盖该行",
  covGenericE2eTitle: "E2E 已覆盖该行",
  covUnitTitle: "仅单测覆盖该行",
  covMissTitle: "未覆盖可执行代码行（0 次单测/真机命中）",
  expandContextBtn: "↑ 向上展开 20 行",
  commentLineMeta: (side, s, e) =>
    side === "old"
      ? `旧版删除 第 ${s}${e > s ? `-${e}` : ""} 行`
      : `第 ${s}${e > s ? `-${e}` : ""} 行`,
  commentDriftedNote: "· ⚠ 批注后文件已变动（将按代码片段定位）",
  btnDelete: "删除",
  draftEditorMeta: (side, s, e) =>
    `新增批注 · ${side === "old" ? `旧版第 ${s}` : `第 ${s}`}${
      e > s ? `-${e}` : ""
    } 行（按住 Shift 点击其他行可扩展范围）`,
  draftPlaceholder: "写下希望 AI 怎么改这里（Cmd/Ctrl + Enter 保存）...",
  btnCancel: "取消",
  btnSaveComment: "保存批注",
  generalPlaceholder: "跨仓库整体修改说明（选填，例如：改完后补跑单测）...",
  pendingCount: (n) => `待发 ${n} 条`,
  btnCopyMarkdown: "复制批注",
  btnAttachPill: "挂载输入框",
  btnSendToAgent: (n) => `发送给 Agent (${n})`,
  btnBatchSend: (n) => `批量打回 (${n})`,
  mobileTabFiles: "文件",
  mobileTabDiff: "差异",
  paseoRepoFileCount: (r, f) => `${r} 个仓库 · ${f} 个改动文件`,
  paseoSendHeading: (n) => `批量发送审查意见给 Agent（共 ${n} 条）`,
  paseoTargetAgent: "目标对话：",
  paseoNewAgent: "+ 新建会话",
  paseoTargetPinnedBadge: "已锁定",
  paseoTargetMatchedBadge: "匹配 Batch",
  paseoTargetMultiBadge: "需选择",
  paseoTargetPickPlaceholder: (n) => `请选择目标对话（匹配到 ${n} 个）`,
  paseoTargetMultiWarning: (n) =>
    `当前 Batch 涉及 ${n} 个对话，请先选择一个目标对话或新开对话。`,
  paseoTargetPinnedMissingWarning:
    "左侧锁定的会话未在当前工作区对话列表中找到，请选择目标对话或新开对话。",
  paseoTargetBatchTag: "Batch",
  paseoTargetAutoTabTag: "当前页签",
  paseoDeleteBatch: "删除 Batch",
  paseoConfirmDeleteBatch: "确认删除!",
  paseoSentHistoryBtn: (n) => `历史 (${n})`,
  paseoSentHistoryHeading: (n) => `已发送历史 (${n})`,
  paseoNoPendingDrafts: "暂无待发送的批注。已发送的 Batch 已归档至下方历史。",
  paseoViewPrompt: "查看内容",
  paseoHidePrompt: "收起内容",
  paseoRestoreBatch: "恢复到草稿",
  paseoBatchDeleted: "已删除当前 Batch 的待发送批注。",
  paseoDeletingBatch: "删除中...",
  paseoPickTargetFirst: "请先选择一个目标对话，或选择「新建会话」。",
  paseoTabSend: (n) => `发送 (${n})`,
  paseoTabComments: (n) => `评论列表 (${n})`,
  paseoTabHistory: (n) => `历史 (${n})`,
  paseoCommentsEmpty: "暂无待发送评论，点击代码行即可添加批注。",
  paseoGeneralCommentLabel: "跨仓库整体说明",
  paseoFileNoteTag: "文件备注",
  paseoEdit: "编辑",
  paseoSave: "保存",
  paseoJumpToFile: "定位文件",
  paseoNoSentHistory: "暂无已发送历史记录。",
  paseoExpandDrawer: "放大",
  paseoRestoreDrawer: "还原",
  paseoIfBusy: "若正忙：",
  paseoQueueSafe: "当前轮结束后排队（安全）",
  paseoInterruptNow: "立即打断并处理",
  paseoClose: "收起",
  paseoSending: "发送中...",
  paseoDismissHint: "（点击关闭提示）",
  paseoWaitingWorkspace: "正在等待工作区目录...",
  bannerStampedPass: (k, p, dk) =>
    `已标记「${k === "device" ? (dk === "e2e" ? "E2E " : "真机") : "单测"}已通过」：${p}`,
  bannerStampedClear: (k, p, dk) =>
    `已取消「${k === "device" ? (dk === "e2e" ? "E2E" : "真机") : "单测"}」人工签收：${p}`,
  bannerUncoveredAdded: (n) => `已自动添加 ${n} 行未覆盖代码的审查批注。`,
  bannerStaged: (p) => `已暂存文件：${p}`,
  bannerDiscarded: (p) => `已放弃文件改动：${p}`,
  bannerHunkStaged: (p) => `已暂存代码块：${p}`,
  bannerHunkUnstaged: (p) => `已撤回暂存代码块：${p}`,
  bannerHunkDiscarded: (p) => `已回滚代码块：${p}`,
  bannerRestored: "已恢复上一次发送的批注草稿。",
  bannerNoComments: "暂无可发送的批注内容。",
  bannerCopied: (n) => `已复制 ${n} 条审查批注到剪贴板。`,
  bannerAttached: (n) => `已将 ${n} 条审查批注挂载到对话输入框。`,
  bannerSent: (n) => `已将 ${n} 条审查批注发送给 Agent！`,
  bannerMarkedAllViewed: (n) => `已将当前列表 ${n} 个文件全部标记为已读。`,
  bannerHostDeclined: "当前宿主不支持直接发送，请点击「复制批注」粘贴发送。",
  uncoveredAutoComment: (lineList, more) =>
    `新增代码行（${lineList}${more > 0 ? ` 等共 +${more} 行` : ""}）尚未被单测或真机覆盖，请补充测试覆盖或核对边界逻辑。`,
};

const EN_MESSAGES: UiMessages = {
  appTitle: "Multi-Repo Diff",
  sessionCurrentTab: (n) => `Current (${n})`,
  sessionAllTab: (n) => `All (${n})`,
  sessionCurrentTitle: "Show only files modified or committed on worktree branches in the selected session",
  sessionAllTitle: "Show all changed files across all sessions and worktrees",
  sessionPickerTitle: "Select which conversation session to inspect",
  sessionAutoBadge: "Auto",
  sessionManualBadge: "Pinned",
  sessionAutoFollowOption: "Auto-follow active chat tab",
  sessionResetAutoBtn: "Auto",
  sessionUnknownLabel: "Active Chat",
  sidebarCollapseTitle: "Hide file sidebar",
  sidebarExpandTitle: "Show file sidebar",
  prevFileTitle: "Previous file (K)",
  nextFileTitle: "Next file (J)",
  emptySessionClean: "No files modified in the current session.",
  emptySessionOtherHint: (n) => `${n} changed file(s) exist from other sessions/branches.`,
  btnViewAllSessions: (n) => `View All Sessions (${n})`,
  allWorkspaces: (n) => `All Folders (${n})`,
  projectSelectTitle: "Switch bound Antigravity Project (loads all bound repositories & chats)",
  projectOptionLabel: (name, n) => (n > 1 ? `Project · ${name} (${n})` : `Project · ${name}`),
  projectCustomOption: "Custom Folder…",
  filterBtnLabel: (n) => (n > 0 ? `Filter · ${n}` : "View & Filter"),
  moreActionsBtn: "More",
  settingsBtnTitle: "Language & Preferences",
  simOnlyHint: (pct) => `Sim ${Math.round(pct)}% (not real device)`,
  cwdPlaceholder: "@workspace or folder path...",
  scanBtn: "Scan",
  scanningBtn: "...",
  refreshBtn: "Refresh",
  scopeSmart: "Branch + Uncommitted",
  scopeWorking: "Uncommitted Only",
  scopeUnstaged: "Unstaged",
  scopeStaged: "Staged",
  scopeHead1: "HEAD~1 Commit",
  viewUnified: "Unified",
  viewSplit: "Split",
  restoreLast: "Restore Last",
  allRepos: (n) => `All Repos (${n})`,
  badgeWorktree: "WT",
  badgeSymlink: "Link",
  modeTree: "Tree",
  modeStatus: "Status",
  modeFlat: "Flat",
  expandAllTitle: "Expand All Folders",
  collapseAllTitle: "Collapse All Folders",
  markAllViewedBtn: "✓ Mark Visible Viewed",
  filterOnlyUnverified: "Unverified",
  filterOnlyUnverifiedTitle: "Show only files not yet verified by UT / Device",
  filterHideViewed: "Hide Viewed",
  filterHideViewedTitle: "Hide Viewed and Ignored files",
  searchPlaceholder: (shown, total) => `Filter files (${shown}/${total})...`,
  statusModified: "Modified",
  statusAdded: "Added & Staged",
  statusDeleted: "Deleted",
  statusUntracked: "Untracked / Other",
  workspaceRootLabel: "Workspace",
  emptyScanning: "Scanning repositories...",
  emptyFiltered: "No files match current filter.",
  emptyClean: "All repositories clean.",
  emptySelectFile: "Select a file on the left (J/K to navigate, click any line to comment).",
  loadingHunks: "Loading diff hunks...",
  binaryChanged: (p) => `Binary file changed (${p}). Attach a file note above if needed.`,
  largeDiffCollapsed: (n) => `Large diff (${n} lines) collapsed for responsiveness.`,
  loadFullDiff: "Load Full Diff",
  noLineChanges: "No line changes to display.",
  lineClickHint: "Click line to comment · Shift+Click for multi-line range",
  btnViewed: "✓ Viewed",
  btnMarkViewed: "Mark Viewed",
  btnIgnored: "⊘ Ignored",
  btnIgnore: "Ignore",
  btnFileNote: "File Note",
  btnOpenFile: "Open File",
  btnStage: "+ Stage",
  btnDiscard: "Discard",
  btnConfirmDiscard: "Confirm!",
  btnStageHunk: "+ Stage Hunk",
  btnUnstageHunk: "Unstage Hunk",
  btnDiscardHunk: "Revert Hunk",
  btnConfirmDiscardHunk: "Confirm!",
  composerPillSession: (f, d) => `${f} Changed${d > 0 ? ` · 💬${d}` : ""}`,
  composerPillWorkspace: (f, d) => `Workspace (${f})${d > 0 ? ` · 💬${d}` : ""}`,
  tagCommittedBranch: "Committed on branch",
  fileNoteLabel: "File-level review comment:",
  fileNotePlaceholder: "Overall note for this file (saved automatically)...",
  unitShort: "UT",
  deviceShort: "Device",
  e2eShort: "E2E",
  verModeLabel: "Verification",
  verModeAuto: "Auto",
  verModeAlways: "Always",
  verModeOff: "Off",
  verModeTooltip:
    "Auto: show badges only when test/device/E2E reports or manual stamps exist; Always: always show gate controls; Off: hide completely",
  verLevelLabel: (level) => {
    switch (level) {
      case "pass":
        return "Verified";
      case "partial":
        return "Partial";
      case "stale":
        return "Stale";
      case "fail":
        return "Failed";
      case "na":
        return "N/A";
      default:
        return "Unverified";
    }
  },
  verStampTooltip: (ch) => `Click to toggle manual ${ch} Verified signoff`,
  deviceNaLabel: "Device: N/A",
  deviceNaTooltip: "Backend / non-client repository — device check skipped",
  btnCommentUncovered: (n) => `Uncovered (${n})`,
  btnCommentUncoveredTitle: "Add inline comment listing uncovered added lines",
  staleReasonText: (raw) => raw || "File modified after verification",
  covE2eTitle: "Covered by Real-Device E2E",
  covGenericE2eTitle: "Covered by E2E",
  covUnitTitle: "Covered by Unit Test only",
  covMissTitle: "Uncovered executable line (0 UT / E2E hits)",
  expandContextBtn: "↑ Expand 20 lines",
  commentLineMeta: (side, s, e) =>
    side === "old"
      ? `Removed L${s}${e > s ? `-L${e}` : ""}`
      : `Line ${s}${e > s ? `-L${e}` : ""}`,
  commentDriftedNote: "· ⚠ File modified since comment (snippet anchored)",
  btnDelete: "Delete",
  draftEditorMeta: (side, s, e) =>
    `New comment on ${side === "old" ? `removed L${s}` : `L${s}`}${
      e > s ? `-L${e}` : ""
    } (Shift+Click another line to extend)`,
  draftPlaceholder: "What should the agent change here? (Cmd/Ctrl+Enter to save)...",
  btnCancel: "Cancel",
  btnSaveComment: "Save Comment",
  generalPlaceholder: "Overall batch instruction across repositories (optional)...",
  pendingCount: (n) => `${n} pending`,
  btnCopyMarkdown: "Copy Markdown",
  btnAttachPill: "Attach Pill",
  btnSendToAgent: (n) => `Send to Agent (${n})`,
  btnBatchSend: (n) => `Batch Send (${n})`,
  mobileTabFiles: "Files",
  mobileTabDiff: "Diff",
  paseoRepoFileCount: (r, f) =>
    `${r} Repo${r === 1 ? "" : "s"} · ${f} Changed File${f === 1 ? "" : "s"}`,
  paseoSendHeading: (n) => `Batch Send Review to Agent (${n} item${n === 1 ? "" : "s"})`,
  paseoTargetAgent: "Target Agent:",
  paseoNewAgent: "+ New Agent",
  paseoTargetPinnedBadge: "Pinned",
  paseoTargetMatchedBadge: "Matched",
  paseoTargetMultiBadge: "Choose",
  paseoTargetPickPlaceholder: (n) => `Select target agent (${n} matched)`,
  paseoTargetMultiWarning: (n) =>
    `This batch touches ${n} conversations. Pick a target agent or start a new one.`,
  paseoTargetPinnedMissingWarning:
    "Pinned session was not found in this workspace's agent list. Pick a target or start a new agent.",
  paseoTargetBatchTag: "Batch",
  paseoTargetAutoTabTag: "Active Tab",
  paseoDeleteBatch: "Delete Batch",
  paseoConfirmDeleteBatch: "Confirm Delete!",
  paseoSentHistoryBtn: (n) => `History (${n})`,
  paseoSentHistoryHeading: (n) => `Sent History (${n})`,
  paseoNoPendingDrafts: "No pending comments. Sent batches are archived below.",
  paseoViewPrompt: "View",
  paseoHidePrompt: "Hide",
  paseoRestoreBatch: "Restore",
  paseoBatchDeleted: "Cleared pending review batch.",
  paseoDeletingBatch: "Deleting...",
  paseoPickTargetFirst: "Select a target agent or choose New Agent first.",
  paseoTabSend: (n) => `Send (${n})`,
  paseoTabComments: (n) => `Comments (${n})`,
  paseoTabHistory: (n) => `History (${n})`,
  paseoCommentsEmpty: "No pending comments yet. Click any diff line to add one.",
  paseoGeneralCommentLabel: "Overall batch instruction",
  paseoFileNoteTag: "File Note",
  paseoEdit: "Edit",
  paseoSave: "Save",
  paseoJumpToFile: "Open",
  paseoNoSentHistory: "No sent history yet.",
  paseoExpandDrawer: "Expand",
  paseoRestoreDrawer: "Restore",
  paseoIfBusy: "If busy:",
  paseoQueueSafe: "Queue after turn (Safe)",
  paseoInterruptNow: "Interrupt immediately",
  paseoClose: "Close",
  paseoSending: "Sending...",
  paseoDismissHint: "(tap to dismiss)",
  paseoWaitingWorkspace: "Waiting for workspace directory...",
  bannerStampedPass: (k, p, dk) =>
    `Marked ${k === "device" ? (dk === "e2e" ? "E2E" : "Real-Device E2E") : "Unit Test"} Verified: ${p}`,
  bannerStampedClear: (k, p, dk) =>
    `Cleared manual ${k === "device" ? (dk === "e2e" ? "E2E" : "Device") : "UT"} stamp: ${p}`,
  bannerUncoveredAdded: (n) => `Added review comment for ${n} uncovered line(s).`,
  bannerStaged: (p) => `Staged ${p}`,
  bannerDiscarded: (p) => `Discarded changes in ${p}`,
  bannerHunkStaged: (p) => `Staged hunk in ${p}`,
  bannerHunkUnstaged: (p) => `Unstaged hunk in ${p}`,
  bannerHunkDiscarded: (p) => `Reverted hunk in ${p}`,
  bannerRestored: "Restored last sent review batch.",
  bannerNoComments: "No actionable comments yet.",
  bannerCopied: (n) => `Copied ${n} review comment(s) to clipboard.`,
  bannerAttached: (n) => `Attached ${n} review comment(s) to composer.`,
  bannerSent: (n) => `Sent ${n} review comment(s) to agent!`,
  bannerMarkedAllViewed: (n) => `Marked ${n} visible file(s) as viewed.`,
  bannerHostDeclined: "Host declined direct send; use Copy Markdown instead.",
  uncoveredAutoComment: (lineList, more) =>
    `Uncovered diff lines (${lineList}${more > 0 ? ` +${more} more` : ""}) have 0 UT/E2E hits. Please add test coverage or verify edge-case behavior.`,
};

export function getUiMessages(lang?: UiLocale): UiMessages {
  return lang === "en" ? EN_MESSAGES : ZH_MESSAGES;
}

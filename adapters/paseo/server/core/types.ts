// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
export type DiffScope = "smart" | "working" | "unstaged" | "staged" | "head-1";

export type VerificationLevel = "pass" | "partial" | "stale" | "fail" | "unverified" | "na";

export type VerificationDisplayMode = "auto" | "always" | "off";

export type DeviceChannelKind = "physical" | "e2e";

export interface RecentSessionOption {
  sessionId: string;
  title: string;
  updatedAt: string;
  matchedFileCount: number;
}

export interface AgyProjectOption {
  projectId: string;
  name: string;
  workspaceRoots: string[];
  folderCount: number;
  updatedAt: string;
}

export type LineCoverageState = "e2e" | "unit_only" | "uncovered" | "non_exec";

export interface FileVerificationSummary {
  unitStatus: VerificationLevel;
  deviceStatus: VerificationLevel;
  deviceKind?: DeviceChannelKind;
  unitPct: number | null;
  devicePct: number | null;
  /** Optional simulator/emulator E2E coverage (never counted as physical real-device pass). */
  simPct?: number | null;
  uncoveredLines: number[];
  staleReason?: string;
  source?: string;
  verifiedAt?: string;
}

export interface RepoVerificationSummary {
  repoKey: string;
  deviceApplicable: boolean;
  deviceKind?: DeviceChannelKind;
  hasAnyEvidence?: boolean;
  unitStatus: VerificationLevel;
  deviceStatus: VerificationLevel;
  unitPct: number | null;
  devicePct: number | null;
  simPct?: number | null;
  verifiedAt?: string;
  note?: string;
}

export interface ManualVerificationStamp {
  unit?: { status: "pass" | "fail" | "none"; timestamp: string; fileHash?: string; note?: string };
  device?: { status: "pass" | "fail" | "na" | "none"; timestamp: string; fileHash?: string; note?: string };
}

export type FileDiffStatus =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked"
  | "binary"
  | "too_large";

export interface DiscoveredRepo {
  /** "." for root repo, or relative path from workspace root (e.g. "services/api"). */
  repoKey: string;
  /** Human-readable label ("." -> root folder basename, nested -> relative path). */
  displayPath: string;
  /** Entry path inside workspace (may be a symlink path). */
  entryPath: string;
  /** Canonical resolved filesystem path (used for deduplication). */
  realPath: string;
  /** Current branch name or detached short SHA. */
  branch: string;
  isSymlink: boolean;
  isWorktree: boolean;
  isSubmodule: boolean;
}

export interface RepoDiffFile {
  /** Stable composite key: `${repoKey}::${path}` */
  pathKey: string;
  repoKey: string;
  repoDisplayPath: string;
  branch: string;
  isSymlink: boolean;
  isWorktree: boolean;
  path: string;
  oldPath?: string;
  status: FileDiffStatus;
  staged: boolean;
  /** False when the file diff comes purely from committed feature-branch commits (`smart` scope). */
  uncommitted?: boolean;
  additions: number;
  deletions: number;
  /** SHA-256 digest of current file state for comment drift detection. */
  fileHash: string;
  /** Latest modification timestamp (ms) on disk for stale verification detection. */
  mtimeMs?: number;
  /** Whether this file was created or modified within the active conversation/session. */
  inCurrentSession?: boolean;
  verification?: FileVerificationSummary;
}

export interface DiffLine {
  type: "context" | "add" | "del" | "header";
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
  coverage?: LineCoverageState;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface DraftLineComment {
  id: string;
  side: "old" | "new";
  startLine: number;
  endLine: number;
  body: string;
  codeSnippet?: string;
  fileHashAtCreation?: string;
  createdAt: string;
}

export interface AnnotatedLineComment extends DraftLineComment {
  drifted: boolean;
}

export interface FileReviewProgress {
  status: "unread" | "seen" | "ignored";
  fileComment?: string;
  lineComments: DraftLineComment[];
}

export interface SentBatchRecord {
  id: string;
  sentAt: string;
  prompt: string;
  generalComment: string;
  files: Record<string, FileReviewProgress>;
  commentCount: number;
  targetAgentId?: string;
  targetAgentTitle?: string;
  targetSessionId?: string;
}

export interface WorkspaceReviewDrafts {
  workspaceKey: string;
  rootPath: string;
  updatedAt: string;
  generalComment: string;
  files: Record<string, FileReviewProgress>;
  lastSentBatch?: {
    sentAt: string;
    prompt: string;
    generalComment: string;
    files: Record<string, FileReviewProgress>;
  };
  sentHistory?: SentBatchRecord[];
}

export interface ScanSnapshotResult {
  rootPath: string;
  scope: DiffScope;
  activeProjectId?: string;
  projects?: AgyProjectOption[];
  sessionId?: string;
  sessionFileCount?: number;
  recentSessions?: RecentSessionOption[];
  repos: DiscoveredRepo[];
  repoVerifications?: Record<string, RepoVerificationSummary>;
  dirtyRepoCount: number;
  files: RepoDiffFile[];
  scannedAt: string;
  durationMs: number;
  error: string | null;
}

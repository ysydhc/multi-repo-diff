import type { UiLocale } from "./core/i18n";
import type {
  AnnotatedLineComment,
  DeviceChannelKind,
  DiffHunk,
  DiffLine,
  DiffScope,
  DiscoveredRepo,
  DraftLineComment,
  FileReviewProgress,
  FileVerificationSummary,
  RecentSessionOption,
  RepoDiffFile,
  RepoVerificationSummary,
  VerificationDisplayMode,
  VerificationLevel,
} from "./core/types";

export type DraftFileProgress = FileReviewProgress;

export interface AnnotatedFileProgress {
  status: "unread" | "seen" | "ignored";
  fileComment?: string;
  lineComments: AnnotatedLineComment[];
}

export type {
  AnnotatedLineComment,
  DeviceChannelKind,
  DiffHunk,
  DiffLine,
  DiffScope,
  DiscoveredRepo,
  DraftLineComment,
  FileVerificationSummary,
  RecentSessionOption,
  RepoDiffFile,
  RepoVerificationSummary,
  UiLocale,
  VerificationDisplayMode,
  VerificationLevel,
};

export interface OrcaTerminalTarget {
  terminalId: string;
  label: string;
  agent: string | null;
  state: "working" | "blocked" | "waiting" | "done" | "shell";
  sessionId: string;
}

export interface OrcaScanInput {
  cwd?: string;
  workspaceId?: string;
  scope?: DiffScope;
  sessionId?: string;
  forceRefresh?: boolean;
}

export interface OrcaScanOutput {
  noWorkspace: boolean;
  workspaceReason?: "none" | "remote";
  workspaceId: string | null;
  workspaceName: string | null;
  workspaceBranch: string | null;
  cwd: string | null;
  lang: UiLocale;
  verificationMode?: VerificationDisplayMode;
  sessionId: string;
  sessionFileCount: number;
  recentSessions: RecentSessionOption[];
  terminals: OrcaTerminalTarget[];
  defaultTerminalId: string | null;
  scope: DiffScope;
  repos: DiscoveredRepo[];
  repoVerifications: Record<string, RepoVerificationSummary>;
  dirtyRepoCount: number;
  files: RepoDiffFile[];
  generalComment: string;
  progress: Record<string, AnnotatedFileProgress>;
  draftCount: number;
  hasLastSent: boolean;
  durationMs: number;
  error: string | null;
}

export interface OrcaHunksOutput {
  pathKey: string;
  status: "ok" | "binary" | "too_large" | "missing";
  totalChangedLines: number;
  fileHash: string;
  hunks: DiffHunk[];
  uncoveredLines: number[];
  error: string | null;
}

export interface OrcaSendTerminalOutput {
  ok: boolean;
  terminalId: string | null;
  prompt: string;
  actionableCount: number;
  driftedCount: number;
  enter: boolean;
  error: string | null;
}

declare module "orca" {
  interface PluginRequests {
    "mrd.scan": {
      input: OrcaScanInput | undefined;
      output: OrcaScanOutput;
    };
    "mrd.hunks": {
      input: {
        cwd: string;
        pathKey: string;
        scope?: DiffScope;
        sessionId?: string;
        forceLarge?: boolean;
      };
      output: OrcaHunksOutput;
    };
    "mrd.context": {
      input: {
        cwd: string;
        pathKey: string;
        side: "old" | "new";
        startLine: number;
        endLine: number;
        scope?: DiffScope;
        sessionId?: string;
      };
      output: {
        pathKey: string;
        status: "ok" | "missing";
        side: "old" | "new";
        totalLines: number;
        lines: DiffLine[];
        error: string | null;
      };
    };
    "mrd.save": {
      input: {
        cwd: string;
        scope?: DiffScope;
        sessionId?: string;
        generalComment: string;
        files: Record<string, DraftFileProgress>;
      };
      output: {
        generalComment: string;
        progress: Record<string, AnnotatedFileProgress>;
        draftCount: number;
        hasLastSent: boolean;
        updatedAt: string;
      };
    };
    "mrd.prompt": {
      input: {
        cwd: string;
        scope?: DiffScope;
        sessionId?: string;
        includeViewedSummary?: boolean;
        markAsSent?: boolean;
      };
      output: {
        prompt: string;
        actionableCount: number;
        driftedCount: number;
      };
    };
    "mrd.restore": {
      input: {
        cwd: string;
        scope?: DiffScope;
        sessionId?: string;
      };
      output: {
        generalComment: string;
        progress: Record<string, AnnotatedFileProgress>;
        draftCount: number;
        hasLastSent: boolean;
      };
    };
    "mrd.stage": {
      input: {
        cwd: string;
        pathKeys: string[];
        sessionId?: string;
      };
      output: {
        staged: string[];
        failed: Array<{ pathKey: string; error: string }>;
      };
    };
    "mrd.discard": {
      input: {
        cwd: string;
        pathKey: string;
        sessionId?: string;
      };
      output: {
        pathKey: string;
        ok: boolean;
        error: string | null;
      };
    };
    "mrd.hunk": {
      input: {
        cwd: string;
        pathKey: string;
        mode: "stage" | "unstage" | "discard";
        hunkIndex: number;
        oldStart?: number;
        newStart?: number;
        sessionId?: string;
      };
      output: {
        pathKey: string;
        ok: boolean;
        error: string | null;
      };
    };
    "mrd.stamp": {
      input: {
        cwd: string;
        workspaceId?: string;
        scope?: DiffScope;
        sessionId?: string;
        targetType: "repo" | "file";
        targetKey: string;
        kind: "unit" | "device";
        status: "pass" | "fail" | "na" | "none";
        fileHash?: string;
        note?: string;
      };
      output: OrcaScanOutput;
    };
    "mrd.lang": {
      input: { lang: UiLocale };
      output: { lang: UiLocale };
    };
    "mrd.vermode": {
      input: { mode: VerificationDisplayMode };
      output: { mode: VerificationDisplayMode };
    };
    "mrd.openFile": {
      input: {
        cwd: string;
        workspaceId?: string | null;
        pathKey: string;
        sessionId?: string;
      };
      output: {
        opened: boolean;
        workspaceId?: string;
        path?: string;
        error: string | null;
      };
    };
    "mrd.sendTerminal": {
      input: {
        cwd: string;
        scope?: DiffScope;
        sessionId?: string;
        terminalId?: string | null;
        enter: boolean;
        includeViewedSummary?: boolean;
      };
      output: OrcaSendTerminalOutput;
    };
  }

  interface PluginPanelEvents {
    "mrd.changed": {
      reason: "workspace" | "agent-turn-done" | "command-refresh" | "draft-sent";
      workspaceId: string | null;
      cwd: string | null;
      dirtyFiles: number;
      dirtyRepos: number;
      draftCount: number;
    };
  }
}

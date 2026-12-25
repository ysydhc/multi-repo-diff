import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const DiffScopeSchema = z.enum(["smart", "working", "unstaged", "staged", "head-1"]);

export const UiLocaleSchema = z.enum(["zh", "en"]);

export const RecentSessionOptionSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  updatedAt: z.string(),
  matchedFileCount: z.number().int().nonnegative(),
});

export const VerificationLevelSchema = z.enum([
  "pass",
  "partial",
  "stale",
  "fail",
  "unverified",
  "na",
]);

export const VerificationDisplayModeSchema = z.enum(["auto", "always", "off"]);

export const DeviceChannelKindSchema = z.enum(["physical", "e2e"]);

export const LineCoverageStateSchema = z.enum(["e2e", "unit_only", "uncovered", "non_exec"]);

export const FileVerificationSummarySchema = z.object({
  unitStatus: VerificationLevelSchema,
  deviceStatus: VerificationLevelSchema,
  deviceKind: DeviceChannelKindSchema.optional(),
  unitPct: z.number().nullable(),
  devicePct: z.number().nullable(),
  simPct: z.number().nullable().optional(),
  uncoveredLines: z.array(z.number().int().positive()),
  staleReason: z.string().optional(),
  source: z.string().optional(),
  verifiedAt: z.string().optional(),
});

export const RepoVerificationSummarySchema = z.object({
  repoKey: z.string(),
  deviceApplicable: z.boolean(),
  deviceKind: DeviceChannelKindSchema.optional(),
  hasAnyEvidence: z.boolean().optional(),
  unitStatus: VerificationLevelSchema,
  deviceStatus: VerificationLevelSchema,
  unitPct: z.number().nullable(),
  devicePct: z.number().nullable(),
  simPct: z.number().nullable().optional(),
  verifiedAt: z.string().optional(),
  note: z.string().optional(),
});

export const DiscoveredRepoSchema = z.object({
  repoKey: z.string(),
  displayPath: z.string(),
  entryPath: z.string(),
  realPath: z.string(),
  branch: z.string(),
  isSymlink: z.boolean(),
  isWorktree: z.boolean(),
  isSubmodule: z.boolean(),
});

export const RepoDiffFileSchema = z.object({
  pathKey: z.string(),
  repoKey: z.string(),
  repoDisplayPath: z.string(),
  branch: z.string(),
  isSymlink: z.boolean(),
  isWorktree: z.boolean(),
  path: z.string(),
  oldPath: z.string().optional(),
  status: z.enum(["modified", "added", "deleted", "renamed", "untracked", "binary", "too_large"]),
  staged: z.boolean(),
  uncommitted: z.boolean().optional(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  fileHash: z.string(),
  mtimeMs: z.number().optional(),
  inCurrentSession: z.boolean().optional(),
  verification: FileVerificationSummarySchema.optional(),
});

export const DiffLineSchema = z.object({
  type: z.enum(["context", "add", "del", "header"]),
  content: z.string(),
  oldLineNumber: z.number().int().positive().nullable(),
  newLineNumber: z.number().int().positive().nullable(),
  coverage: LineCoverageStateSchema.optional(),
});

export const DiffHunkSchema = z.object({
  header: z.string(),
  oldStart: z.number().int().nonnegative(),
  oldCount: z.number().int().nonnegative(),
  newStart: z.number().int().nonnegative(),
  newCount: z.number().int().nonnegative(),
  lines: z.array(DiffLineSchema),
});

export const DraftLineCommentSchema = z.object({
  id: z.string(),
  side: z.enum(["old", "new"]),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  body: z.string(),
  codeSnippet: z.string().optional(),
  fileHashAtCreation: z.string().optional(),
  createdAt: z.string(),
});

export const AnnotatedLineCommentSchema = DraftLineCommentSchema.extend({
  drifted: z.boolean(),
});

export const FileProgressInputSchema = z.object({
  status: z.enum(["unread", "seen", "ignored"]),
  fileComment: z.string().optional(),
  lineComments: z.array(DraftLineCommentSchema),
});

export const AnnotatedFileProgressSchema = z.object({
  status: z.enum(["unread", "seen", "ignored"]),
  fileComment: z.string().optional(),
  lineComments: z.array(AnnotatedLineCommentSchema),
});

export const SentBatchSummarySchema = z.object({
  id: z.string(),
  sentAt: z.string(),
  prompt: z.string(),
  commentCount: z.number().int().nonnegative(),
  targetAgentId: z.string().optional(),
  targetAgentTitle: z.string().optional(),
  targetSessionId: z.string().optional(),
});

export const mrdScanRpc = defineRpc({
  name: "mrd.scan",
  input: z.object({
    cwd: z.string().min(1),
    workspaceId: z.string().optional(),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
    sessionStartedAt: z.string().optional(),
    forceRefresh: z.boolean().optional(),
  }),
  output: z.object({
    lang: UiLocaleSchema.optional(),
    verificationMode: VerificationDisplayModeSchema.optional(),
    sessionId: z.string().optional(),
    sessionFileCount: z.number().int().nonnegative().optional(),
    recentSessions: z.array(RecentSessionOptionSchema).optional(),
    scope: DiffScopeSchema,
    repos: z.array(DiscoveredRepoSchema),
    repoVerifications: z.record(z.string(), RepoVerificationSummarySchema).optional(),
    dirtyRepoCount: z.number().int().nonnegative(),
    files: z.array(RepoDiffFileSchema),
    generalComment: z.string(),
    progress: z.record(z.string(), AnnotatedFileProgressSchema),
    draftCount: z.number().int().nonnegative(),
    hasLastSent: z.boolean(),
    sentHistory: z.array(SentBatchSummarySchema).optional(),
    durationMs: z.number().nonnegative(),
    error: z.string().nullable(),
  }),
});

export const mrdHunksRpc = defineRpc({
  name: "mrd.hunks",
  input: z.object({
    cwd: z.string().min(1),
    pathKey: z.string().min(1),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
    forceLarge: z.boolean().default(false),
  }),
  output: z.object({
    pathKey: z.string(),
    status: z.enum(["ok", "binary", "too_large", "missing"]),
    totalChangedLines: z.number().int().nonnegative(),
    fileHash: z.string(),
    hunks: z.array(DiffHunkSchema),
    uncoveredLines: z.array(z.number().int().positive()).optional(),
    error: z.string().nullable(),
  }),
});

export const mrdContextRpc = defineRpc({
  name: "mrd.context",
  input: z.object({
    cwd: z.string().min(1),
    pathKey: z.string().min(1),
    side: z.enum(["old", "new"]).default("new"),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
  }),
  output: z.object({
    pathKey: z.string(),
    status: z.enum(["ok", "missing"]),
    side: z.enum(["old", "new"]),
    totalLines: z.number().int().nonnegative(),
    lines: z.array(DiffLineSchema),
    error: z.string().nullable(),
  }),
});

export const mrdSaveDraftRpc = defineRpc({
  name: "mrd.save",
  input: z.object({
    cwd: z.string().min(1),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
    generalComment: z.string(),
    files: z.record(z.string(), FileProgressInputSchema),
  }),
  output: z.object({
    generalComment: z.string(),
    progress: z.record(z.string(), AnnotatedFileProgressSchema),
    draftCount: z.number().int().nonnegative(),
    hasLastSent: z.boolean(),
    sentHistory: z.array(SentBatchSummarySchema).optional(),
    updatedAt: z.string(),
  }),
});

export const mrdBuildPromptRpc = defineRpc({
  name: "mrd.prompt",
  input: z.object({
    cwd: z.string().min(1),
    workspaceId: z.string().optional(),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
    includeViewedSummary: z.boolean().default(true),
    markAsSent: z.boolean().default(false),
    targetAgentId: z.string().optional(),
    targetAgentTitle: z.string().optional(),
    targetSessionId: z.string().optional(),
  }),
  output: z.object({
    prompt: z.string(),
    actionableCount: z.number().int().nonnegative(),
    driftedCount: z.number().int().nonnegative(),
    matchedSessionIds: z.array(z.string()).optional(),
    sessionAgentIdMap: z.record(z.string(), z.string()).optional(),
    sentHistory: z.array(SentBatchSummarySchema).optional(),
    draftCount: z.number().int().nonnegative().optional(),
  }),
});

export const mrdClearDraftsRpc = defineRpc({
  name: "mrd.clear",
  input: z.object({
    cwd: z.string().min(1),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
  }),
  output: z.object({
    generalComment: z.string(),
    progress: z.record(z.string(), AnnotatedFileProgressSchema),
    draftCount: z.number().int().nonnegative(),
    hasLastSent: z.boolean(),
    sentHistory: z.array(SentBatchSummarySchema).optional(),
  }),
});

export const mrdRestoreLastSentRpc = defineRpc({
  name: "mrd.restore",
  input: z.object({
    cwd: z.string().min(1),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
    batchId: z.string().optional(),
  }),
  output: z.object({
    generalComment: z.string(),
    progress: z.record(z.string(), AnnotatedFileProgressSchema),
    draftCount: z.number().int().nonnegative(),
    hasLastSent: z.boolean(),
    sentHistory: z.array(SentBatchSummarySchema).optional(),
  }),
});

export const mrdStageRpc = defineRpc({
  name: "mrd.stage",
  input: z.object({
    cwd: z.string().min(1),
    pathKeys: z.array(z.string().min(1)),
    sessionId: z.string().optional(),
  }),
  output: z.object({
    staged: z.array(z.string()),
    failed: z.array(z.object({ pathKey: z.string(), error: z.string() })),
  }),
});

export const mrdDiscardRpc = defineRpc({
  name: "mrd.discard",
  input: z.object({
    cwd: z.string().min(1),
    pathKey: z.string().min(1),
    sessionId: z.string().optional(),
  }),
  output: z.object({
    pathKey: z.string(),
    ok: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const mrdApplyHunkRpc = defineRpc({
  name: "mrd.hunk",
  input: z.object({
    cwd: z.string().min(1),
    pathKey: z.string().min(1),
    mode: z.enum(["stage", "unstage", "discard"]),
    hunkIndex: z.number().int().nonnegative(),
    oldStart: z.number().int().nonnegative().optional(),
    newStart: z.number().int().nonnegative().optional(),
    sessionId: z.string().optional(),
  }),
  output: z.object({
    pathKey: z.string(),
    ok: z.boolean(),
    error: z.string().nullable(),
  }),
});

export const mrdStampRpc = defineRpc({
  name: "mrd.stamp",
  input: z.object({
    cwd: z.string().min(1),
    workspaceId: z.string().optional(),
    scope: DiffScopeSchema.default("smart"),
    sessionId: z.string().optional(),
    sessionStartedAt: z.string().optional(),
    targetType: z.enum(["repo", "file"]),
    targetKey: z.string().min(1),
    kind: z.enum(["unit", "device"]),
    status: z.enum(["pass", "fail", "na", "none"]),
    fileHash: z.string().optional(),
    note: z.string().optional(),
  }),
  output: z.object({
    lang: UiLocaleSchema.optional(),
    verificationMode: VerificationDisplayModeSchema.optional(),
    sessionId: z.string().optional(),
    sessionFileCount: z.number().int().nonnegative().optional(),
    recentSessions: z.array(RecentSessionOptionSchema).optional(),
    scope: DiffScopeSchema,
    repos: z.array(DiscoveredRepoSchema),
    repoVerifications: z.record(z.string(), RepoVerificationSummarySchema).optional(),
    dirtyRepoCount: z.number().int().nonnegative(),
    files: z.array(RepoDiffFileSchema),
    generalComment: z.string(),
    progress: z.record(z.string(), AnnotatedFileProgressSchema),
    draftCount: z.number().int().nonnegative(),
    hasLastSent: z.boolean(),
    sentHistory: z.array(SentBatchSummarySchema).optional(),
    durationMs: z.number().nonnegative(),
    error: z.string().nullable(),
  }),
});

export const mrdLangRpc = defineRpc({
  name: "mrd.lang",
  input: z.object({
    lang: UiLocaleSchema,
  }),
  output: z.object({
    lang: UiLocaleSchema,
  }),
});

export const mrdVerModeRpc = defineRpc({
  name: "mrd.vermode",
  input: z.object({
    mode: VerificationDisplayModeSchema,
  }),
  output: z.object({
    mode: VerificationDisplayModeSchema,
  }),
});

export const mrdGetPrefsRpc = defineRpc({
  name: "mrd.prefs",
  input: z.object({}),
  output: z.object({
    lang: UiLocaleSchema,
    verificationMode: VerificationDisplayModeSchema,
  }),
});

export type DiffScope = z.infer<typeof DiffScopeSchema>;
export type UiLocale = z.infer<typeof UiLocaleSchema>;
export type VerificationLevel = z.infer<typeof VerificationLevelSchema>;
export type VerificationDisplayMode = z.infer<typeof VerificationDisplayModeSchema>;
export type DeviceChannelKind = z.infer<typeof DeviceChannelKindSchema>;
export type LineCoverageState = z.infer<typeof LineCoverageStateSchema>;
export type FileVerificationSummary = z.infer<typeof FileVerificationSummarySchema>;
export type RepoVerificationSummary = z.infer<typeof RepoVerificationSummarySchema>;
export type DiscoveredRepo = z.infer<typeof DiscoveredRepoSchema>;
export type RepoDiffFile = z.infer<typeof RepoDiffFileSchema>;
export type DiffLine = z.infer<typeof DiffLineSchema>;
export type DiffHunk = z.infer<typeof DiffHunkSchema>;
export type DraftLineComment = z.infer<typeof DraftLineCommentSchema>;
export type AnnotatedFileProgress = z.infer<typeof AnnotatedFileProgressSchema>;
export type FileProgressInput = z.infer<typeof FileProgressInputSchema>;
export type RecentSessionOption = z.infer<typeof RecentSessionOptionSchema>;

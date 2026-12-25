// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AnnotatedLineComment,
  DraftLineComment,
  FileReviewProgress,
  RepoDiffFile,
  SentBatchRecord,
  WorkspaceReviewDrafts,
} from "./types";

const MAX_SENT_HISTORY = 20;

const workspaceLocks = new Map<string, Promise<unknown>>();

function withWorkspaceLock<T>(workspaceKey: string, task: () => Promise<T>): Promise<T> {
  const prev = workspaceLocks.get(workspaceKey) ?? Promise.resolve();
  const run = prev.then(task, task);
  const tracked = run.finally(() => {
    if (workspaceLocks.get(workspaceKey) === tracked) {
      workspaceLocks.delete(workspaceKey);
    }
  });
  workspaceLocks.set(workspaceKey, tracked);
  return run;
}

export function sanitizeFileProgressMap(
  rawFiles: unknown,
): Record<string, FileReviewProgress> {
  if (!rawFiles || typeof rawFiles !== "object") return {};
  const clean: Record<string, FileReviewProgress> = {};
  for (const [pathKey, rawVal] of Object.entries(rawFiles as Record<string, unknown>)) {
    if (
      !pathKey ||
      pathKey === "__proto__" ||
      pathKey === "constructor" ||
      pathKey === "prototype" ||
      typeof rawVal !== "object" ||
      rawVal === null
    ) {
      continue;
    }
    const v = rawVal as Record<string, unknown>;
    const status: FileReviewProgress["status"] =
      v.status === "seen" || v.status === "ignored" ? v.status : "unread";
    const fileComment =
      typeof v.fileComment === "string" && v.fileComment.trim() ? v.fileComment : undefined;
    const rawComments = Array.isArray(v.lineComments) ? v.lineComments : [];
    const lineComments: DraftLineComment[] = [];
    for (const item of rawComments) {
      if (!item || typeof item !== "object") continue;
      const c = item as Record<string, unknown>;
      const startNum = Number(c.startLine);
      const endNum = Number(c.endLine);
      if (!Number.isFinite(startNum) || !Number.isFinite(endNum)) continue;
      const startLine = Math.max(1, Math.trunc(Math.min(startNum, endNum)));
      const endLine = Math.max(startLine, Math.trunc(Math.max(startNum, endNum)));
      const body = typeof c.body === "string" ? c.body : "";
      if (!body.trim()) continue;
      lineComments.push({
        id: typeof c.id === "string" && c.id ? c.id : `lc_${randomUUID().slice(0, 8)}`,
        side: c.side === "old" ? "old" : "new",
        startLine,
        endLine,
        body,
        ...(typeof c.codeSnippet === "string" ? { codeSnippet: c.codeSnippet } : {}),
        ...(typeof c.fileHashAtCreation === "string"
          ? { fileHashAtCreation: c.fileHashAtCreation }
          : {}),
        createdAt: typeof c.createdAt === "string" ? c.createdAt : new Date().toISOString(),
      });
    }
    clean[pathKey] = {
      status,
      ...(fileComment ? { fileComment } : {}),
      lineComments,
    };
  }
  return clean;
}

import type { RootTarget } from "./scanner";

export async function computeWorkspaceKey(rootCwd: RootTarget): Promise<string> {
  if (Array.isArray(rootCwd)) {
    const parts = await Promise.all(rootCwd.map((p) => realpath(p).catch(() => p)));
    parts.sort();
    return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
  }
  const canonical = await realpath(rootCwd as string).catch(() => rootCwd as string);
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

function formatRootLabel(rootCwd: RootTarget): string {
  return typeof rootCwd === "string" ? rootCwd : `@workspace (${rootCwd.length} folders)`;
}

export function emptyWorkspaceDrafts(workspaceKey: string, rootPath: string): WorkspaceReviewDrafts {
  return {
    workspaceKey,
    rootPath,
    updatedAt: new Date().toISOString(),
    generalComment: "",
    files: {},
  };
}

function sanitizeSentHistory(raw: unknown): SentBatchRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: SentBatchRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const files = sanitizeFileProgressMap(r.files);
    const generalComment = typeof r.generalComment === "string" ? r.generalComment : "";
    const rawCount = Number(r.commentCount);
    const commentCount = Number.isFinite(rawCount) && rawCount >= 0
      ? Math.trunc(rawCount)
      : countDraftCommentsFromParts(generalComment, files);
    out.push({
      id: typeof r.id === "string" && r.id ? r.id : `batch_${randomUUID().slice(0, 8)}`,
      sentAt: typeof r.sentAt === "string" ? r.sentAt : new Date().toISOString(),
      prompt: typeof r.prompt === "string" ? r.prompt : "",
      generalComment,
      files,
      commentCount,
      ...(typeof r.targetAgentId === "string" && r.targetAgentId
        ? { targetAgentId: r.targetAgentId }
        : {}),
      ...(typeof r.targetAgentTitle === "string" && r.targetAgentTitle
        ? { targetAgentTitle: r.targetAgentTitle }
        : {}),
      ...(typeof r.targetSessionId === "string" && r.targetSessionId
        ? { targetSessionId: r.targetSessionId }
        : {}),
    });
    if (out.length >= MAX_SENT_HISTORY) break;
  }
  return out;
}

function countDraftCommentsFromParts(
  generalComment: string,
  files: Record<string, FileReviewProgress>,
): number {
  let count = generalComment.trim() ? 1 : 0;
  for (const prog of Object.values(files)) {
    if (prog.fileComment?.trim()) count += 1;
    for (const lc of prog.lineComments) {
      if (lc.body.trim()) count += 1;
    }
  }
  return count;
}

async function readDraftsUnlocked(
  dataDir: string,
  key: string,
  rootCwd: string,
): Promise<WorkspaceReviewDrafts> {
  const filePath = join(dataDir, `drafts-${key}.json`);
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return emptyWorkspaceDrafts(key, rootCwd);
    }
    const rawBatch =
      parsed.lastSentBatch && typeof parsed.lastSentBatch === "object"
        ? (parsed.lastSentBatch as Record<string, unknown>)
        : null;
    const sentHistory = sanitizeSentHistory(parsed.sentHistory);
    return {
      workspaceKey: key,
      rootPath: rootCwd,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      generalComment: typeof parsed.generalComment === "string" ? parsed.generalComment : "",
      files: sanitizeFileProgressMap(parsed.files),
      ...(rawBatch
        ? {
            lastSentBatch: {
              sentAt: typeof rawBatch.sentAt === "string" ? rawBatch.sentAt : new Date().toISOString(),
              prompt: typeof rawBatch.prompt === "string" ? rawBatch.prompt : "",
              generalComment:
                typeof rawBatch.generalComment === "string" ? rawBatch.generalComment : "",
              files: sanitizeFileProgressMap(rawBatch.files),
            },
          }
        : {}),
      ...(sentHistory.length > 0 ? { sentHistory } : {}),
    };
  } catch {
    return emptyWorkspaceDrafts(key, rootCwd);
  }
}

async function writeDraftsUnlocked(
  dataDir: string,
  key: string,
  rootCwd: string,
  drafts: WorkspaceReviewDrafts,
): Promise<WorkspaceReviewDrafts> {
  await mkdir(dataDir, { recursive: true });
  const next: WorkspaceReviewDrafts = {
    ...drafts,
    workspaceKey: key,
    rootPath: rootCwd,
    generalComment: typeof drafts.generalComment === "string" ? drafts.generalComment : "",
    files: sanitizeFileProgressMap(drafts.files),
    updatedAt: new Date().toISOString(),
  };
  const targetPath = join(dataDir, `drafts-${key}.json`);
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tempPath, JSON.stringify(next, null, 2), { encoding: "utf8", flag: "wx" });
  await rename(tempPath, targetPath);
  return next;
}

export async function loadWorkspaceDrafts(
  dataDir: string,
  rootCwd: RootTarget,
): Promise<WorkspaceReviewDrafts> {
  const key = await computeWorkspaceKey(rootCwd);
  return readDraftsUnlocked(dataDir, key, formatRootLabel(rootCwd));
}

export async function saveWorkspaceDrafts(
  dataDir: string,
  rootCwd: RootTarget,
  drafts: WorkspaceReviewDrafts,
): Promise<WorkspaceReviewDrafts> {
  const key = await computeWorkspaceKey(rootCwd);
  return withWorkspaceLock(key, () =>
    writeDraftsUnlocked(dataDir, key, formatRootLabel(rootCwd), drafts),
  );
}

export async function archiveAndClearSentDrafts(
  dataDir: string,
  rootCwd: RootTarget,
  prompt: string,
  sentSnapshot?: WorkspaceReviewDrafts,
  meta?: {
    targetAgentId?: string;
    targetAgentTitle?: string;
    targetSessionId?: string;
  },
): Promise<WorkspaceReviewDrafts> {
  const key = await computeWorkspaceKey(rootCwd);
  const label = formatRootLabel(rootCwd);
  return withWorkspaceLock(key, async () => {
    const live = await readDraftsUnlocked(dataDir, key, label);
    const basis = sentSnapshot ?? live;

    const sentCommentIds = new Set<string>();
    const sentFileNotes = new Map<string, string>();
    for (const [pk, prog] of Object.entries(basis.files)) {
      if (prog.fileComment) sentFileNotes.set(pk, prog.fileComment);
      for (const lc of prog.lineComments) sentCommentIds.add(lc.id);
    }

    // Preserve any comments or edits added concurrently after `basis` was read
    const mergedFiles: Record<string, FileReviewProgress> = {};
    for (const [pathKey, liveProg] of Object.entries(live.files)) {
      const remainingComments = liveProg.lineComments.filter((c) => !sentCommentIds.has(c.id));
      const keepFileNote =
        liveProg.fileComment && liveProg.fileComment !== sentFileNotes.get(pathKey)
          ? liveProg.fileComment
          : undefined;
      if (
        liveProg.status === "seen" ||
        liveProg.status === "ignored" ||
        keepFileNote ||
        remainingComments.length > 0
      ) {
        mergedFiles[pathKey] = {
          status: liveProg.status,
          ...(keepFileNote ? { fileComment: keepFileNote } : {}),
          lineComments: remainingComments,
        };
      }
    }

    const nextGeneral =
      live.generalComment !== basis.generalComment ? live.generalComment : "";
    const nowIso = new Date().toISOString();
    const record: SentBatchRecord = {
      id: `batch_${randomUUID().slice(0, 8)}`,
      sentAt: nowIso,
      prompt,
      generalComment: basis.generalComment,
      files: basis.files,
      commentCount: countDraftCommentsFromParts(basis.generalComment, basis.files),
      ...(meta?.targetAgentId ? { targetAgentId: meta.targetAgentId } : {}),
      ...(meta?.targetAgentTitle ? { targetAgentTitle: meta.targetAgentTitle } : {}),
      ...(meta?.targetSessionId ? { targetSessionId: meta.targetSessionId } : {}),
    };
    const nextHistory = [record, ...(live.sentHistory ?? [])].slice(0, MAX_SENT_HISTORY);

    return writeDraftsUnlocked(dataDir, key, label, {
      workspaceKey: key,
      rootPath: label,
      updatedAt: nowIso,
      generalComment: nextGeneral,
      files: mergedFiles,
      lastSentBatch: {
        sentAt: nowIso,
        prompt,
        generalComment: basis.generalComment,
        files: basis.files,
      },
      sentHistory: nextHistory,
    });
  });
}

export async function clearPendingDrafts(
  dataDir: string,
  rootCwd: RootTarget,
): Promise<WorkspaceReviewDrafts> {
  const key = await computeWorkspaceKey(rootCwd);
  const label = formatRootLabel(rootCwd);
  return withWorkspaceLock(key, async () => {
    const live = await readDraftsUnlocked(dataDir, key, label);
    const cleanedFiles: Record<string, FileReviewProgress> = {};
    for (const [pathKey, prog] of Object.entries(live.files)) {
      if (prog.status === "seen" || prog.status === "ignored") {
        cleanedFiles[pathKey] = {
          status: prog.status,
          lineComments: [],
        };
      }
    }
    return writeDraftsUnlocked(dataDir, key, label, {
      ...live,
      generalComment: "",
      files: cleanedFiles,
    });
  });
}

export async function restoreLastSentDrafts(
  dataDir: string,
  rootCwd: RootTarget,
  batchId?: string,
): Promise<WorkspaceReviewDrafts> {
  const key = await computeWorkspaceKey(rootCwd);
  const label = formatRootLabel(rootCwd);
  return withWorkspaceLock(key, async () => {
    const current = await readDraftsUnlocked(dataDir, key, label);
    const fromHistory = batchId
      ? current.sentHistory?.find((item) => item.id === batchId)
      : undefined;
    const target = fromHistory ?? current.lastSentBatch;
    if (!target) return current;
    return writeDraftsUnlocked(dataDir, key, label, {
      ...current,
      generalComment: target.generalComment,
      files: target.files,
    });
  });
}

export function annotateDraftDrift(
  drafts: WorkspaceReviewDrafts,
  liveFiles: readonly RepoDiffFile[],
): Record<
  string,
  {
    status: FileReviewProgress["status"];
    fileComment?: string;
    lineComments: AnnotatedLineComment[];
  }
> {
  const hashByPathKey = new Map<string, string>();
  for (const f of liveFiles) {
    hashByPathKey.set(f.pathKey, f.fileHash);
  }
  const out: Record<
    string,
    {
      status: FileReviewProgress["status"];
      fileComment?: string;
      lineComments: AnnotatedLineComment[];
    }
  > = {};
  for (const [pathKey, prog] of Object.entries(drafts.files)) {
    const liveHash = hashByPathKey.get(pathKey);
    out[pathKey] = {
      status: prog.status,
      ...(prog.fileComment ? { fileComment: prog.fileComment } : {}),
      lineComments: prog.lineComments.map((c) => ({
        ...c,
        drifted: Boolean(c.fileHashAtCreation && liveHash && c.fileHashAtCreation !== liveHash),
      })),
    };
  }
  return out;
}

export function countDraftComments(drafts: WorkspaceReviewDrafts): number {
  return countDraftCommentsFromParts(drafts.generalComment, drafts.files);
}

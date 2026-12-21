// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasHeadCommit, runGit } from "./git";
import { parsePathKey, resolveSafeUnfollowedInside } from "./paths";
import { discoverRepositories, type RootTarget } from "./scanner";
import type { DiscoveredRepo } from "./types";

export type HunkActionMode = "stage" | "unstage" | "discard";

interface RawDiffHunkSlice {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  rawText: string;
}

function splitRawUnifiedDiffIntoHunks(rawDiff: string): {
  header: string;
  hunks: RawDiffHunkSlice[];
} | null {
  if (!rawDiff.trim()) return null;
  const lines = rawDiff.split("\n");
  const headerLines: string[] = [];
  const hunks: RawDiffHunkSlice[] = [];
  let cur: {
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: string[];
  } | null = null;
  let oldRem = 0;
  let newRem = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i]!;
    const inActive = cur !== null && (oldRem > 0 || newRem > 0 || ln.startsWith("\\"));
    if (!inActive) {
      const m = ln.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (m) {
        if (cur) {
          hunks.push({
            oldStart: cur.oldStart,
            oldCount: cur.oldCount,
            newStart: cur.newStart,
            newCount: cur.newCount,
            rawText: cur.lines.join("\n"),
          });
        }
        oldRem = Number.parseInt(m[2] ?? "1", 10);
        newRem = Number.parseInt(m[4] ?? "1", 10);
        cur = {
          oldStart: Number.parseInt(m[1]!, 10),
          oldCount: oldRem,
          newStart: Number.parseInt(m[3]!, 10),
          newCount: newRem,
          lines: [ln],
        };
        continue;
      }
      if (!cur) {
        headerLines.push(ln);
      }
      continue;
    }
    cur!.lines.push(ln);
    const p = ln[0];
    if (p === "+" && newRem > 0) {
      newRem -= 1;
    } else if (p === "-" && oldRem > 0) {
      oldRem -= 1;
    } else if (p === "\\") {
      // keep "\ No newline at end of file" verbatim!
    } else {
      if (oldRem > 0) oldRem -= 1;
      if (newRem > 0) newRem -= 1;
    }
  }
  if (cur) {
    hunks.push({
      oldStart: cur.oldStart,
      oldCount: cur.oldCount,
      newStart: cur.newStart,
      newCount: cur.newCount,
      rawText: cur.lines.join("\n"),
    });
  }
  if (headerLines.length === 0 || hunks.length === 0) return null;
  return { header: headerLines.join("\n"), hunks };
}

function selectMatchingRawHunk(
  hunks: readonly RawDiffHunkSlice[],
  hunkIndex: number,
  oldStart?: number,
  newStart?: number,
): RawDiffHunkSlice | null {
  if (hunks.length === 0) return null;
  if (oldStart !== undefined && newStart !== undefined) {
    const exact = hunks.find((h) => h.oldStart === oldStart && h.newStart === newStart);
    if (exact) return exact;

    // Overlap match (handles UI context expansion where UI newStart moved upward)
    const overlap = hunks.find((h) => {
      const hNewEnd = h.newStart + Math.max(1, h.newCount) - 1;
      const hOldEnd = h.oldStart + Math.max(1, h.oldCount) - 1;
      return (
        (h.newStart >= newStart && h.newStart <= newStart + 40) ||
        (newStart >= h.newStart && newStart <= hNewEnd) ||
        (oldStart >= h.oldStart && oldStart <= hOldEnd)
      );
    });
    if (overlap) return overlap;
  }
  if (hunkIndex >= 0 && hunkIndex < hunks.length) {
    return hunks[hunkIndex]!;
  }
  return null;
}

export async function applyMultiRepoHunk(input: {
  rootCwd: RootTarget;
  pathKey: string;
  mode: HunkActionMode;
  hunkIndex: number;
  oldStart?: number;
  newStart?: number;
  includeLinkedWorktrees?: boolean;
  extraRepoPaths?: readonly string[];
  repos?: readonly DiscoveredRepo[];
}): Promise<{ pathKey: string; ok: boolean; error: string | null }> {
  const parsed = parsePathKey(input.pathKey);
  if (!parsed) {
    return { pathKey: input.pathKey, ok: false, error: "Invalid pathKey" };
  }
  const repos = input.repos
    ? [...input.repos]
    : await discoverRepositories(input.rootCwd, {
        includeLinkedWorktrees: input.includeLinkedWorktrees,
        extraRepoPaths: input.extraRepoPaths,
      });
  const repo = repos.find((r) => r.repoKey === parsed.repoKey);
  if (!repo) {
    return { pathKey: input.pathKey, ok: false, error: `Repository not found: ${parsed.repoKey}` };
  }
  const safeUnfollowed = await resolveSafeUnfollowedInside(repo.entryPath, parsed.path);
  if (!safeUnfollowed) {
    return { pathKey: input.pathKey, ok: false, error: "Unsafe path outside repository boundary" };
  }

  try {
    const st = await runGit(repo.entryPath, ["status", "--porcelain=1", "-z", "--", parsed.path], {
      acceptExitCodes: [0],
    });
    if (st.stdout.startsWith("?? ")) {
      if (input.mode === "stage") {
        await runGit(repo.entryPath, ["add", "--", parsed.path]);
        return { pathKey: input.pathKey, ok: true, error: null };
      }
      if (input.mode === "discard") {
        await rm(safeUnfollowed, { force: true });
        return { pathKey: input.pathKey, ok: true, error: null };
      }
      return { pathKey: input.pathKey, ok: false, error: "Untracked file is not staged" };
    }

    const runPatchAttempt = async (diffArgs: string[], applyArgs: string[]): Promise<boolean> => {
      const diffRes = await runGit(repo.entryPath, diffArgs, { acceptExitCodes: [0, 1] });
      const split = splitRawUnifiedDiffIntoHunks(diffRes.stdout);
      if (!split) return false;
      const picked = selectMatchingRawHunk(
        split.hunks,
        input.hunkIndex,
        input.oldStart,
        input.newStart,
      );
      if (!picked) return false;
      const patchText = `${split.header}\n${picked.rawText}\n`;
      const tmpPatch = join(tmpdir(), `mrd-hunk-${process.pid}-${randomUUID()}.patch`);
      try {
        await writeFile(tmpPatch, patchText, "utf8");
        await runGit(repo.entryPath, ["apply", "--whitespace=nowarn", ...applyArgs, tmpPatch]);
        return true;
      } finally {
        await rm(tmpPatch, { force: true }).catch(() => undefined);
      }
    };

    if (input.mode === "stage") {
      const ok = await runPatchAttempt(
        ["diff", "-U3", "--", parsed.path],
        ["--cached"],
      );
      if (!ok) {
        return { pathKey: input.pathKey, ok: false, error: "No matching unstaged hunk found" };
      }
      return { pathKey: input.pathKey, ok: true, error: null };
    }

    if (input.mode === "unstage") {
      const ok = await runPatchAttempt(
        ["diff", "--cached", "-U3", "--", parsed.path],
        ["--cached", "--reverse"],
      );
      if (!ok) {
        return { pathKey: input.pathKey, ok: false, error: "No matching staged hunk found" };
      }
      return { pathKey: input.pathKey, ok: true, error: null };
    }

    // mode === "discard": try unstaged hunk revert first, then fallback to HEAD (--index --reverse) if hunk was staged
    try {
      const unstagedOk = await runPatchAttempt(
        ["diff", "-U3", "--", parsed.path],
        ["--reverse"],
      );
      if (unstagedOk) {
        return { pathKey: input.pathKey, ok: true, error: null };
      }
    } catch {
      // fallback to HEAD --index below
    }

    const headExists = await hasHeadCommit(repo.entryPath);
    if (headExists) {
      const indexOk = await runPatchAttempt(
        ["diff", "HEAD", "-U3", "--", parsed.path],
        ["--index", "--reverse"],
      );
      if (indexOk) {
        return { pathKey: input.pathKey, ok: true, error: null };
      }
    }

    return { pathKey: input.pathKey, ok: false, error: "No matching revertible hunk found" };
  } catch (error) {
    return {
      pathKey: input.pathKey,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function stageMultiRepoFiles(input: {
  rootCwd: RootTarget;
  pathKeys: readonly string[];
  includeLinkedWorktrees?: boolean;
  extraRepoPaths?: readonly string[];
}): Promise<{
  staged: string[];
  failed: Array<{ pathKey: string; error: string }>;
}> {
  const repos = await discoverRepositories(input.rootCwd, {
    includeLinkedWorktrees: input.includeLinkedWorktrees,
    extraRepoPaths: input.extraRepoPaths,
  });
  const repoMap = new Map(repos.map((r) => [r.repoKey, r]));
  const staged: string[] = [];
  const failed: Array<{ pathKey: string; error: string }> = [];

  for (const pathKey of input.pathKeys) {
    const parsed = parsePathKey(pathKey);
    if (!parsed) {
      failed.push({ pathKey, error: "Invalid pathKey" });
      continue;
    }
    const repo = repoMap.get(parsed.repoKey);
    if (!repo) {
      failed.push({ pathKey, error: `Repository not found: ${parsed.repoKey}` });
      continue;
    }
    const safeTarget = await resolveSafeUnfollowedInside(repo.entryPath, parsed.path);
    if (!safeTarget) {
      failed.push({ pathKey, error: "Unsafe path outside repository boundary" });
      continue;
    }
    try {
      await runGit(repo.entryPath, ["add", "--", parsed.path]);
      staged.push(pathKey);
    } catch (error) {
      failed.push({
        pathKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { staged, failed };
}

export async function discardMultiRepoFile(input: {
  rootCwd: RootTarget;
  pathKey: string;
  includeLinkedWorktrees?: boolean;
  extraRepoPaths?: readonly string[];
}): Promise<{ pathKey: string; ok: boolean; error: string | null }> {
  const parsed = parsePathKey(input.pathKey);
  if (!parsed) {
    return { pathKey: input.pathKey, ok: false, error: "Invalid pathKey" };
  }
  const repos = await discoverRepositories(input.rootCwd, {
    includeLinkedWorktrees: input.includeLinkedWorktrees,
    extraRepoPaths: input.extraRepoPaths,
  });
  const repo = repos.find((r) => r.repoKey === parsed.repoKey);
  if (!repo) {
    return { pathKey: input.pathKey, ok: false, error: `Repository not found: ${parsed.repoKey}` };
  }
  const safeUnfollowed = await resolveSafeUnfollowedInside(repo.entryPath, parsed.path);
  if (!safeUnfollowed) {
    return { pathKey: input.pathKey, ok: false, error: "Unsafe path outside repository boundary" };
  }

  try {
    const st = await runGit(repo.entryPath, ["status", "--porcelain=1", "-z", "--", parsed.path], {
      acceptExitCodes: [0],
    });
    if (st.stdout.startsWith("?? ")) {
      await rm(safeUnfollowed, { force: true });
      return { pathKey: input.pathKey, ok: true, error: null };
    }
    const headExists = await hasHeadCommit(repo.entryPath);
    if (headExists) {
      await runGit(repo.entryPath, ["checkout", "HEAD", "--", parsed.path]);
    } else {
      await runGit(repo.entryPath, ["rm", "-f", "--", parsed.path]);
    }
    return { pathKey: input.pathKey, ok: true, error: null };
  } catch (error) {
    return {
      pathKey: input.pathKey,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

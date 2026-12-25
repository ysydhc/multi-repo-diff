// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { readFile, stat } from "node:fs/promises";
import { hasHeadCommit, resolveSmartBaseRef, runGit } from "./git";
import { parsePathKey, resolveSafeInside, resolveSafeRealInside } from "./paths";
import { computeFileStateHash, discoverRepositories, type RootTarget } from "./scanner";
import type { DiffHunk, DiffLine, DiffScope, DiscoveredRepo, FileDiffStatus } from "./types";

const MAX_DIFF_BYTES = 1024 * 1024;
const DEFAULT_MAX_DIFF_LINES = 1800;
const MAX_CONTEXT_EXPAND_LINES = 400;

export function parseUnifiedDiff(diffText: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  const rawLines = diffText.split("\n");
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]!;
    const inActiveHunk = current !== null && (oldRemaining > 0 || newRemaining > 0);

    if (!inActiveHunk) {
      const hunkMatch = raw.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
      if (hunkMatch) {
        if (current) hunks.push(current);
        oldLine = Number.parseInt(hunkMatch[1]!, 10);
        oldRemaining = Number.parseInt(hunkMatch[2] ?? "1", 10);
        newLine = Number.parseInt(hunkMatch[3]!, 10);
        newRemaining = Number.parseInt(hunkMatch[4] ?? "1", 10);
        current = {
          header: raw,
          oldStart: oldLine,
          oldCount: oldRemaining,
          newStart: newLine,
          newCount: newRemaining,
          lines: [],
        };
        continue;
      }
      if (
        raw.startsWith("diff --git ") ||
        raw.startsWith("index ") ||
        raw.startsWith("--- ") ||
        raw.startsWith("+++ ") ||
        raw.startsWith("\\") ||
        raw === ""
      ) {
        continue;
      }
      continue;
    }

    // Inside an active hunk, `--- foo` is a deleted `-- foo` line and `+++ bar` is an added `++ bar` line!
    const prefix = raw[0];
    if (prefix === "+" && newRemaining > 0) {
      current!.lines.push({
        type: "add",
        content: raw.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      });
      newLine += 1;
      newRemaining -= 1;
    } else if (prefix === "-" && oldRemaining > 0) {
      current!.lines.push({
        type: "del",
        content: raw.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      });
      oldLine += 1;
      oldRemaining -= 1;
    } else if (prefix === "\\") {
      // "\ No newline at end of file"
      continue;
    } else {
      const content = prefix === " " ? raw.slice(1) : raw;
      current!.lines.push({
        type: "context",
        content,
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      });
      oldLine += 1;
      newLine += 1;
      if (oldRemaining > 0) oldRemaining -= 1;
      if (newRemaining > 0) newRemaining -= 1;
    }
  }
  if (current) hunks.push(current);
  return hunks;
}

async function isBinaryWorktreeFile(absPath: string): Promise<boolean> {
  try {
    const st = await stat(absPath);
    if (!st.isFile()) return false;
    const buf = await readFile(absPath);
    return buf.subarray(0, 16 * 1024).includes(0);
  } catch {
    return false;
  }
}

function inferTrackedDiffStatus(diffStdout: string): FileDiffStatus {
  for (const line of diffStdout.split("\n")) {
    if (line.startsWith("@@ ")) break;
    if (line.startsWith("deleted file mode ")) return "deleted";
    if (line.startsWith("new file mode ")) return "added";
    if (line.startsWith("rename from ") || line.startsWith("copy from ")) return "renamed";
  }
  return "modified";
}

export async function getRepoFileHunks(input: {
  rootCwd: RootTarget;
  pathKey: string;
  scope?: DiffScope;
  forceLarge?: boolean;
  includeLinkedWorktrees?: boolean;
  extraRepoPaths?: readonly string[];
  repos?: readonly DiscoveredRepo[];
}): Promise<{
  pathKey: string;
  status: "ok" | "binary" | "too_large" | "missing";
  totalChangedLines: number;
  fileHash: string;
  hunks: DiffHunk[];
  error: string | null;
}> {
  const scope = input.scope ?? "working";
  const parsed = parsePathKey(input.pathKey);
  if (!parsed) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      totalChangedLines: 0,
      fileHash: "",
      hunks: [],
      error: "Invalid or unsafe pathKey",
    };
  }

  const repos = input.repos
    ? [...input.repos]
    : await discoverRepositories(input.rootCwd, {
        includeLinkedWorktrees: input.includeLinkedWorktrees,
        extraRepoPaths: input.extraRepoPaths,
      });
  const repo = repos.find((r) => r.repoKey === parsed.repoKey);
  if (!repo) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      totalChangedLines: 0,
      fileHash: "",
      hunks: [],
      error: `Repository not found: ${parsed.repoKey}`,
    };
  }

  if (!resolveSafeInside(repo.entryPath, parsed.path)) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      totalChangedLines: 0,
      fileHash: "",
      hunks: [],
      error: "Path escapes repository boundary",
    };
  }

  const safeRealFile = await resolveSafeRealInside(repo.entryPath, parsed.path);
  if (!safeRealFile && scope !== "head-1") {
    return {
      pathKey: input.pathKey,
      status: "missing",
      totalChangedLines: 0,
      fileHash: "",
      hunks: [],
      error: "Symlink or path resolves outside repository boundary",
    };
  }

  try {
    if (scope !== "head-1" && safeRealFile && (await isBinaryWorktreeFile(safeRealFile))) {
      const fileHash = await computeFileStateHash(repo.entryPath, parsed.path, "binary", scope);
      return {
        pathKey: input.pathKey,
        status: "binary",
        totalChangedLines: 0,
        fileHash,
        hunks: [],
        error: null,
      };
    }

    const headExists = await hasHeadCommit(repo.entryPath);
    const statusOut = await runGit(
      repo.entryPath,
      ["status", "--porcelain=1", "-z", "--", parsed.path],
      { acceptExitCodes: [0, 128] },
    );
    const isUntracked = statusOut.stdout.startsWith("?? ");

    let diffStdout = "";
    let diffStderr = "";

    if (scope === "head-1") {
      if (!headExists) {
        return {
          pathKey: input.pathKey,
          status: "missing",
          totalChangedLines: 0,
          fileHash: "",
          hunks: [],
          error: "Repository has no commits yet",
        };
      }
      const hasParent = await runGit(repo.entryPath, ["rev-parse", "--verify", "HEAD~1"], {
        acceptExitCodes: [0, 128],
      });
      const res =
        hasParent.exitCode === 0
          ? await runGit(repo.entryPath, ["diff", "HEAD~1", "HEAD", "--", parsed.path], {
              acceptExitCodes: [0, 1],
            })
          : await runGit(repo.entryPath, ["show", "--format=", "HEAD", "--", parsed.path], {
              acceptExitCodes: [0, 1],
            });
      diffStdout = res.stdout;
      diffStderr = res.stderr;
    } else if (isUntracked && (scope === "smart" || scope === "working" || scope === "unstaged")) {
      const res = await runGit(
        repo.entryPath,
        ["diff", "--no-index", "--", "/dev/null", parsed.path],
        { acceptExitCodes: [0, 1] },
      );
      diffStdout = res.stdout;
      diffStderr = res.stderr;
    } else if (scope === "staged") {
      const res = await runGit(repo.entryPath, ["diff", "--cached", "--", parsed.path], {
        acceptExitCodes: [0, 1],
      });
      diffStdout = res.stdout;
      diffStderr = res.stderr;
    } else if (scope === "unstaged") {
      const res = await runGit(repo.entryPath, ["diff", "--", parsed.path], {
        acceptExitCodes: [0, 1],
      });
      diffStdout = res.stdout;
      diffStderr = res.stderr;
    } else {
      const baseRef =
        headExists && scope === "smart"
          ? await resolveSmartBaseRef(repo.entryPath, repo.branch)
          : "HEAD";
      const args = headExists
        ? ["diff", baseRef, "--", parsed.path]
        : ["diff", "--cached", "--", parsed.path];
      const res = await runGit(repo.entryPath, args, { acceptExitCodes: [0, 1] });
      diffStdout = res.stdout;
      diffStderr = res.stderr;
      if (headExists && baseRef !== "HEAD" && !diffStdout.trim()) {
        // Fallback when an uncommitted edit reverts a feature-branch commit back to `baseRef`
        const headDiff = await runGit(repo.entryPath, ["diff", "HEAD", "--", parsed.path], {
          acceptExitCodes: [0, 1],
        });
        diffStdout = headDiff.stdout;
        diffStderr = headDiff.stderr;
      } else if (!headExists && !diffStdout.trim()) {
        const wt = await runGit(repo.entryPath, ["diff", "--", parsed.path], {
          acceptExitCodes: [0, 1],
        });
        diffStdout = wt.stdout;
        diffStderr = wt.stderr;
      }
    }

    if (
      /Binary files .* differ/i.test(diffStdout) ||
      /Binary files .* differ/i.test(diffStderr) ||
      diffStdout.includes("\0")
    ) {
      const fileHash = await computeFileStateHash(repo.entryPath, parsed.path, "binary", scope);
      return {
        pathKey: input.pathKey,
        status: "binary",
        totalChangedLines: 0,
        fileHash,
        hunks: [],
        error: null,
      };
    }

    const byteLen = Buffer.byteLength(diffStdout, "utf8");
    if (byteLen > MAX_DIFF_BYTES && !input.forceLarge) {
      const fileHash = await computeFileStateHash(repo.entryPath, parsed.path, "too_large", scope);
      return {
        pathKey: input.pathKey,
        status: "too_large",
        totalChangedLines: diffStdout.split("\n").length,
        fileHash,
        hunks: [],
        error: null,
      };
    }

    const hunks = diffStdout.trim() ? parseUnifiedDiff(diffStdout) : [];
    const totalLines = hunks.reduce((sum, h) => sum + h.lines.length, 0);
    if (totalLines > DEFAULT_MAX_DIFF_LINES && !input.forceLarge) {
      const fileHash = await computeFileStateHash(repo.entryPath, parsed.path, "too_large", scope);
      return {
        pathKey: input.pathKey,
        status: "too_large",
        totalChangedLines: totalLines,
        fileHash,
        hunks: [],
        error: null,
      };
    }

    const fileHash = await computeFileStateHash(
      repo.entryPath,
      parsed.path,
      isUntracked ? "untracked" : inferTrackedDiffStatus(diffStdout),
      scope,
    );
    return {
      pathKey: input.pathKey,
      status: "ok",
      totalChangedLines: totalLines,
      fileHash,
      hunks,
      error: null,
    };
  } catch (error) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      totalChangedLines: 0,
      fileHash: "",
      hunks: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function getRepoFileContext(input: {
  rootCwd: RootTarget;
  pathKey: string;
  side: "old" | "new";
  startLine: number;
  endLine: number;
  scope?: DiffScope;
  includeLinkedWorktrees?: boolean;
  extraRepoPaths?: readonly string[];
  repos?: readonly DiscoveredRepo[];
}): Promise<{
  pathKey: string;
  status: "ok" | "missing";
  side: "old" | "new";
  totalLines: number;
  lines: DiffLine[];
  error: string | null;
}> {
  const parsed = parsePathKey(input.pathKey);
  if (!parsed) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      side: input.side,
      totalLines: 0,
      lines: [],
      error: "Invalid pathKey",
    };
  }
  const start = Math.max(1, Math.min(input.startLine, input.endLine));
  const end = Math.max(input.startLine, input.endLine);
  if (end - start + 1 > MAX_CONTEXT_EXPAND_LINES) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      side: input.side,
      totalLines: 0,
      lines: [],
      error: `Expand at most ${MAX_CONTEXT_EXPAND_LINES} lines at a time`,
    };
  }

  const repos = input.repos
    ? [...input.repos]
    : await discoverRepositories(input.rootCwd, {
        includeLinkedWorktrees: input.includeLinkedWorktrees,
        extraRepoPaths: input.extraRepoPaths,
      });
  const repo = repos.find((r) => r.repoKey === parsed.repoKey);
  if (!repo) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      side: input.side,
      totalLines: 0,
      lines: [],
      error: `Repository not found: ${parsed.repoKey}`,
    };
  }

  if (!resolveSafeInside(repo.entryPath, parsed.path)) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      side: input.side,
      totalLines: 0,
      lines: [],
      error: "Path escapes repository boundary",
    };
  }

  try {
    let text = "";
    const scope = input.scope ?? "working";
    if (input.side === "old") {
      let baseRef =
        scope === "head-1"
          ? "HEAD~1"
          : scope === "smart"
            ? await resolveSmartBaseRef(repo.entryPath, repo.branch)
            : "HEAD";
      if (scope === "smart" && baseRef !== "HEAD") {
        const smartDiff = await runGit(
          repo.entryPath,
          ["diff", "--quiet", baseRef, "--", parsed.path],
          { acceptExitCodes: [0, 1] },
        );
        if (smartDiff.exitCode === 0) {
          baseRef = "HEAD";
        }
      }
      const ref = `${baseRef}:${parsed.path}`;
      const shown = await runGit(repo.entryPath, ["show", ref], { acceptExitCodes: [0, 128] });
      if (shown.exitCode !== 0) {
        return {
          pathKey: input.pathKey,
          status: "missing",
          side: input.side,
          totalLines: 0,
          lines: [],
          error: "Base revision content unavailable",
        };
      }
      text = shown.stdout;
    } else if (scope === "head-1") {
      const shown = await runGit(repo.entryPath, ["show", `HEAD:${parsed.path}`], {
        acceptExitCodes: [0, 128],
      });
      if (shown.exitCode !== 0) {
        return {
          pathKey: input.pathKey,
          status: "missing",
          side: input.side,
          totalLines: 0,
          lines: [],
          error: "HEAD content unavailable",
        };
      }
      text = shown.stdout;
    } else {
      const safeAbs = await resolveSafeRealInside(repo.entryPath, parsed.path);
      if (!safeAbs) {
        return {
          pathKey: input.pathKey,
          status: "missing",
          side: input.side,
          totalLines: 0,
          lines: [],
          error: "Symlink target resolves outside repository boundary",
        };
      }
      try {
        text = await readFile(safeAbs, "utf8");
      } catch {
        const shown = await runGit(repo.entryPath, ["show", `HEAD:${parsed.path}`], {
          acceptExitCodes: [0, 128],
        });
        if (shown.exitCode !== 0) {
          return {
            pathKey: input.pathKey,
            status: "missing",
            side: input.side,
            totalLines: 0,
            lines: [],
            error: "File content unavailable",
          };
        }
        text = shown.stdout;
      }
    }

    const allLines = text.split("\n");
    if (allLines.length > 0 && allLines[allLines.length - 1] === "") allLines.pop();
    const lines: DiffLine[] = [];
    for (let ln = start; ln <= end && ln <= allLines.length; ln += 1) {
      lines.push({
        type: "context",
        content: allLines[ln - 1]!,
        oldLineNumber: input.side === "old" ? ln : null,
        newLineNumber: input.side === "new" ? ln : null,
      });
    }
    return {
      pathKey: input.pathKey,
      status: "ok",
      side: input.side,
      totalLines: allLines.length,
      lines,
      error: null,
    };
  } catch (error) {
    return {
      pathKey: input.pathKey,
      status: "missing",
      side: input.side,
      totalLines: 0,
      lines: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

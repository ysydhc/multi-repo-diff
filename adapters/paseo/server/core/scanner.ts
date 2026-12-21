// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import {
  getRepoBranch,
  hasHeadCommit,
  invalidateSmartBaseRefCache,
  resolveSmartBaseRef,
  runGit,
} from "./git";
import { makePathKey, resolveSafeRealInside } from "./paths";
import type {
  DiffScope,
  DiscoveredRepo,
  FileDiffStatus,
  RepoDiffFile,
  ScanSnapshotResult,
} from "./types";

const DEFAULT_IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "DerivedData",
  ".spm-cache",
  ".swiftpm",
  ".build",
  ".gradle",
  ".kotlin",
  ".cxx",
  ".externalNativeBuild",
  "build",
  "dist",
  "target",
  "vendor",
  "Pods",
  "Carthage",
  ".venv",
  "venv",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".pnpm-store",
  ".cache",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".idea",
  ".mrd",
]);

const UNTRACKED_CACHE_DIR_SEGMENTS = new Set([
  "node_modules",
  "DerivedData",
  ".spm-cache",
  ".swiftpm",
  ".build",
  "Pods",
  "Carthage",
  ".gradle",
  ".kotlin",
  ".cxx",
  ".externalNativeBuild",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".nox",
  ".venv",
  "venv",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".pnpm-store",
  ".cache",
  ".idea",
  ".recordings",
  ".mrd",
]);

const UNTRACKED_OS_NOISE_FILES = new Set([".DS_Store", "Thumbs.db"]);

export function shouldIgnoreUntrackedPath(relPath: string): boolean {
  const norm = relPath.replaceAll("\\", "/");
  const parts = norm.split("/").filter(Boolean);
  if (parts.length === 0) return true;
  const base = parts[parts.length - 1]!;
  if (UNTRACKED_OS_NOISE_FILES.has(base)) return true;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i]!;
    if (UNTRACKED_CACHE_DIR_SEGMENTS.has(seg) || seg.endsWith(".xcuserdata")) {
      return true;
    }
  }
  return false;
}

const MAX_HASH_SAMPLE_BYTES = 2 * 1024 * 1024;
const MAX_LINE_COUNT_BYTES = 1024 * 1024;
const MAX_FILES_PER_SNAPSHOT = 1500;

async function inspectGitMarker(dirPath: string): Promise<{
  isGit: boolean;
  isWorktree: boolean;
  isSubmodule: boolean;
}> {
  try {
    const markerPath = join(dirPath, ".git");
    const st = await lstat(markerPath);
    if (st.isDirectory()) {
      return { isGit: true, isWorktree: false, isSubmodule: false };
    }
    if (st.isFile()) {
      const content = await readFile(markerPath, "utf8").catch(() => "");
      const isWorktree = content.includes("/worktrees/");
      const isSubmodule = content.includes("/modules/");
      return { isGit: true, isWorktree, isSubmodule };
    }
    return { isGit: false, isWorktree: false, isSubmodule: false };
  } catch {
    return { isGit: false, isWorktree: false, isSubmodule: false };
  }
}

async function listDirtySubmodules(repoCwd: string): Promise<string[]> {
  try {
    const gmStat = await lstat(join(repoCwd, ".gitmodules")).catch(() => null);
    if (!gmStat) return [];
    const { stdout } = await runGit(repoCwd, ["status", "--porcelain=1", "-z"], {
      acceptExitCodes: [0, 128],
    });
    const candidates: string[] = [];
    const tokens = stdout.split("\0");
    for (let i = 0; i < tokens.length; ) {
      const entry = tokens[i++];
      if (!entry || entry.length < 4) continue;
      const idx = entry[0]!;
      const wt = entry[1]!;
      const path = entry.slice(3);
      if (idx === "R" || idx === "C") {
        i += 1; // consume original path in porcelain -z
      }
      if (idx === "m" || idx === "M" || wt === "m" || wt === "M" || wt === "?") {
        if (path) candidates.push(path);
      }
    }
    if (candidates.length === 0) return [];
    const lsOut = await runGit(repoCwd, ["ls-files", "-s", "-z", "--", ...candidates], {
      acceptExitCodes: [0, 128],
    });
    const subs: string[] = [];
    for (const rec of lsOut.stdout.split("\0")) {
      const match = rec.match(/^160000 [0-9a-f]+ \d+\t([\s\S]+)$/);
      if (match?.[1]) subs.push(match[1]);
    }
    return subs;
  } catch {
    return [];
  }
}

export type RootTarget = string | readonly string[];

async function listLinkedGitWorktrees(
  repoEntryPath: string,
): Promise<Array<{ path: string; branch: string }>> {
  try {
    const out = await runGit(repoEntryPath, ["worktree", "list", "--porcelain", "-z"], {
      acceptExitCodes: [0, 128],
    });
    if (out.exitCode !== 0 || !out.stdout) return [];
    const tokens = out.stdout.split("\0");
    const items: Array<{ path: string; branch: string }> = [];
    let curPath = "";
    let curBranch = "";
    let curHead = "";
    let skip = false;

    const flush = () => {
      if (curPath && !skip) {
        const branchLabel = curBranch || (curHead ? `detached@${curHead.slice(0, 7)}` : "worktree");
        items.push({ path: curPath, branch: branchLabel });
      }
      curPath = "";
      curBranch = "";
      curHead = "";
      skip = false;
    };

    for (const tok of tokens) {
      if (tok === "") {
        flush();
        continue;
      }
      if (tok.startsWith("worktree ")) {
        curPath = tok.slice("worktree ".length);
      } else if (tok.startsWith("HEAD ")) {
        curHead = tok.slice("HEAD ".length);
      } else if (tok.startsWith("branch ")) {
        curBranch = tok.slice("branch ".length).replace(/^refs\/heads\//, "");
      } else if (tok === "bare" || tok.startsWith("prunable")) {
        skip = true;
      }
    }
    flush();
    return items;
  } catch {
    return [];
  }
}

async function appendExtraRepositories(
  targetList: DiscoveredRepo[],
  seenReal: Set<string>,
  extraPaths?: readonly string[],
): Promise<void> {
  if (!extraPaths || extraPaths.length === 0) return;
  const usedKeys = new Set(targetList.map((r) => r.repoKey));
  for (const rawExt of extraPaths) {
    if (!rawExt) continue;
    let extReal: string;
    try {
      extReal = await realpath(rawExt);
    } catch {
      continue;
    }
    if (seenReal.has(extReal)) continue;
    const marker = await inspectGitMarker(extReal);
    if (!marker.isGit) continue;
    seenReal.add(extReal);

    const name = basename(extReal) || "external";
    const safeSlug = name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const baseKey = `ext@${safeSlug}`;
    let finalKey = baseKey;
    let suffix = 2;
    while (usedKeys.has(finalKey)) {
      finalKey = `${baseKey}-${suffix++}`;
    }
    usedKeys.add(finalKey);
    const branch = await getRepoBranch(extReal);
    targetList.push({
      repoKey: finalKey,
      displayPath: name,
      entryPath: extReal,
      realPath: extReal,
      branch,
      isSymlink: false,
      isWorktree: marker.isWorktree,
      isSubmodule: marker.isSubmodule,
    });
  }
}

const repoDiscoveryCache = new Map<string, { expiresAt: number; repos: DiscoveredRepo[] }>();

export function invalidateRepoDiscoveryCache(): void {
  repoDiscoveryCache.clear();
  invalidateSmartBaseRefCache();
}

export async function discoverRepositories(
  rootInput: RootTarget,
  options?: {
    maxDepth?: number;
    ignoreDirs?: Set<string>;
    includeLinkedWorktrees?: boolean;
    extraRepoPaths?: readonly string[];
  },
): Promise<DiscoveredRepo[]> {
  const canCache = !options?.ignoreDirs;
  const cacheKey = canCache
    ? JSON.stringify({
        r: rootInput,
        d: options?.maxDepth ?? 2,
        w: options?.includeLinkedWorktrees !== false,
      })
    : "";
  let baseComputed: DiscoveredRepo[];
  const hit = cacheKey ? repoDiscoveryCache.get(cacheKey) : undefined;
  if (hit && Date.now() < hit.expiresAt) {
    baseComputed = hit.repos.map((r) => ({ ...r }));
  } else {
    baseComputed = await discoverRepositoriesUncached(rootInput, {
      ...options,
      extraRepoPaths: undefined,
    });
    if (cacheKey) {
      if (repoDiscoveryCache.size > 32) repoDiscoveryCache.clear();
      repoDiscoveryCache.set(cacheKey, {
        expiresAt: Date.now() + 15_000,
        repos: baseComputed.map((r) => ({ ...r })),
      });
    }
  }

  if (options?.extraRepoPaths && options.extraRepoPaths.length > 0) {
    const seenReal = new Set(baseComputed.map((r) => r.realPath));
    await appendExtraRepositories(baseComputed, seenReal, options.extraRepoPaths);
  }
  return baseComputed;
}

async function discoverRepositoriesUncached(
  rootInput: RootTarget,
  options?: {
    maxDepth?: number;
    ignoreDirs?: Set<string>;
    includeLinkedWorktrees?: boolean;
    extraRepoPaths?: readonly string[];
  },
): Promise<DiscoveredRepo[]> {
  if (Array.isArray(rootInput)) {
    if (rootInput.length === 0) return [];
    if (rootInput.length === 1) return discoverRepositoriesUncached(rootInput[0]!, options);

    const maxDepth = options?.maxDepth ?? 2;
    const ignoreDirs = options?.ignoreDirs ?? DEFAULT_IGNORE_DIRS;
    const seenReal = new Set<string>();
    const combined: DiscoveredRepo[] = [];

    // Disambiguate duplicate basenames across multi-root workspace folders
    const baseCounts = new Map<string, number>();
    for (const r of rootInput) {
      const b = basename(r) || r;
      baseCounts.set(b, (baseCounts.get(b) ?? 0) + 1);
    }

    for (const rootDir of rootInput) {
      const b = basename(rootDir) || rootDir;
      const prefix =
        (baseCounts.get(b) ?? 0) > 1
          ? `${basename(join(rootDir, ".."))}/${b}`
          : b;
      const subRepos = await discoverRepositoriesUncached(rootDir, {
        maxDepth,
        ignoreDirs,
        includeLinkedWorktrees: options?.includeLinkedWorktrees,
      });
      for (const repo of subRepos) {
        if (seenReal.has(repo.realPath)) continue;
        seenReal.add(repo.realPath);
        const isWtChild = repo.repoKey.startsWith("wt@");
        const mappedKey =
          repo.repoKey === "."
            ? prefix
            : isWtChild
              ? `${prefix}@${repo.repoKey.slice(3)}`
              : `${prefix}/${repo.repoKey}`;
        const mappedDisplay =
          repo.repoKey === "."
            ? prefix
            : isWtChild
              ? `${prefix} @ ${repo.branch}`
              : mappedKey;
        combined.push({
          ...repo,
          repoKey: mappedKey,
          displayPath: mappedDisplay,
        });
      }
    }
    await appendExtraRepositories(combined, seenReal, options?.extraRepoPaths);
    return combined;
  }

  const rootCwd = rootInput as string;
  const maxDepth = options?.maxDepth ?? 2;
  const ignoreDirs = options?.ignoreDirs ?? DEFAULT_IGNORE_DIRS;
  const seenRepoRealPaths = new Set<string>();
  const visitedWalkRealPaths = new Set<string>();
  const discovered: DiscoveredRepo[] = [];

  const registerCandidate = async (
    entryPath: string,
    repoKey: string,
    displayPath: string,
    isSymlinkHint: boolean,
    forceSubmodule = false,
  ): Promise<boolean> => {
    const marker = await inspectGitMarker(entryPath);
    if (!marker.isGit) return false;
    let resolvedReal: string;
    try {
      resolvedReal = await realpath(entryPath);
    } catch {
      return false;
    }
    if (seenRepoRealPaths.has(resolvedReal)) {
      return true;
    }
    seenRepoRealPaths.add(resolvedReal);
    const branch = await getRepoBranch(entryPath);
    discovered.push({
      repoKey,
      displayPath,
      entryPath,
      realPath: resolvedReal,
      branch,
      isSymlink: isSymlinkHint,
      isWorktree: marker.isWorktree,
      isSubmodule: forceSubmodule || marker.isSubmodule,
    });

    const dirtySubs = await listDirtySubmodules(entryPath);
    for (const subRel of dirtySubs.sort()) {
      const subEntry = join(entryPath, subRel);
      const subKey = repoKey === "." ? subRel : `${repoKey}/${subRel}`;
      const subLst = await lstat(subEntry).catch(() => null);
      if (!subLst) continue;
      await registerCandidate(subEntry, subKey, subKey, subLst.isSymbolicLink(), true);
    }
    return true;
  };

  const expandExternalLinkedWorktrees = async () => {
    if (options?.includeLinkedWorktrees === false) return;
    const seedRepos = [...discovered];
    const usedKeys = new Set(discovered.map((r) => r.repoKey));
    const wtLists = await Promise.all(
      seedRepos.map(async (parent) => ({
        parent,
        wts: await listLinkedGitWorktrees(parent.entryPath),
      })),
    );

    for (const { parent, wts } of wtLists) {
      for (const wt of wts) {
        let wtReal: string;
        try {
          wtReal = await realpath(wt.path);
        } catch {
          continue;
        }
        if (seenRepoRealPaths.has(wtReal)) continue;
        const marker = await inspectGitMarker(wt.path);
        if (!marker.isGit) continue;
        seenRepoRealPaths.add(wtReal);

        const safeSlug = wt.branch.replace(/[^a-zA-Z0-9._/-]/g, "_").replace(/\/+/g, "/");
        const baseKey =
          parent.repoKey === "." ? `wt@${safeSlug}` : `${parent.repoKey}@${safeSlug}`;
        let finalKey = baseKey;
        let suffix = 2;
        while (usedKeys.has(finalKey)) {
          finalKey = `${baseKey}-${suffix++}`;
        }
        usedKeys.add(finalKey);

        const parentLabel = parent.repoKey === "." ? parent.displayPath : parent.displayPath;
        discovered.push({
          repoKey: finalKey,
          displayPath: `${parentLabel} @ ${wt.branch}`,
          entryPath: wt.path,
          realPath: wtReal,
          branch: wt.branch,
          isSymlink: false,
          isWorktree: true,
          isSubmodule: false,
        });
      }
    }
  };

  const rootLst = await lstat(rootCwd);
  const rootIsRepo = await registerCandidate(
    rootCwd,
    ".",
    basename(rootCwd) || ".",
    rootLst.isSymbolicLink(),
  );
  if (rootIsRepo) {
    await expandExternalLinkedWorktrees();
    await appendExtraRepositories(discovered, seenRepoRealPaths, options?.extraRepoPaths);
    return discovered;
  }

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (depth > maxDepth) return;
    let dirReal: string;
    try {
      dirReal = await realpath(currentDir);
    } catch {
      return;
    }
    if (visitedWalkRealPaths.has(dirReal)) return;
    visitedWalkRealPaths.add(dirReal);

    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const candidateDirs: Array<{ childPath: string; relKey: string; isSym: boolean }> = [];
    for (const dirent of entries) {
      if (dirent.name.startsWith(".") || ignoreDirs.has(dirent.name)) continue;
      const childPath = join(currentDir, dirent.name);
      const isSym = dirent.isSymbolicLink();
      let isDir = dirent.isDirectory();
      if (isSym) {
        const targetStat = await stat(childPath).catch(() => null);
        if (!targetStat || !targetStat.isDirectory()) continue;
        isDir = true;
      }
      if (!isDir) continue;
      const relKey = relative(rootCwd, childPath).replaceAll("\\", "/");
      candidateDirs.push({ childPath, relKey, isSym });
    }

    // Probe git markers, realpaths, branches & dirty submodules concurrently while committing in deterministic sorted order
    const probed = await mapConcurrent(candidateDirs, 8, async (cand) => {
      const marker = await inspectGitMarker(cand.childPath);
      if (!marker.isGit) return { ...cand, isGit: false as const };
      let resolvedReal = "";
      try {
        resolvedReal = await realpath(cand.childPath);
      } catch {
        return { ...cand, isGit: false as const };
      }
      const [branch, dirtySubs] = await Promise.all([
        getRepoBranch(cand.childPath),
        listDirtySubmodules(cand.childPath),
      ]);
      return {
        ...cand,
        isGit: true as const,
        marker,
        resolvedReal,
        branch,
        dirtySubs,
      };
    });

    const walkSubdirs: string[] = [];
    for (const item of probed) {
      if (!item.isGit) {
        if (depth < maxDepth) walkSubdirs.push(item.childPath);
        continue;
      }
      if (seenRepoRealPaths.has(item.resolvedReal)) continue;
      seenRepoRealPaths.add(item.resolvedReal);
      discovered.push({
        repoKey: item.relKey,
        displayPath: item.relKey,
        entryPath: item.childPath,
        realPath: item.resolvedReal,
        branch: item.branch,
        isSymlink: item.isSym,
        isWorktree: item.marker.isWorktree,
        isSubmodule: item.marker.isSubmodule,
      });
      for (const subRel of item.dirtySubs.sort()) {
        const subEntry = join(item.childPath, subRel);
        const subKey = `${item.relKey}/${subRel}`;
        const subLst = await lstat(subEntry).catch(() => null);
        if (!subLst) continue;
        await registerCandidate(subEntry, subKey, subKey, subLst.isSymbolicLink(), true);
      }
    }

    for (const subDir of walkSubdirs) {
      await walk(subDir, depth + 1);
    }
  };

  await walk(rootCwd, 1);
  await expandExternalLinkedWorktrees();
  await appendExtraRepositories(discovered, seenRepoRealPaths, options?.extraRepoPaths);
  return discovered;
}

function mapGitStatus(code: string): FileDiffStatus {
  switch (code[0]) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
    case "C":
      return "renamed";
    case "?":
      return "untracked";
    default:
      return "modified";
  }
}

async function computeFileHashAndMtime(
  repoCwd: string,
  relPath: string,
  status: FileDiffStatus,
  scope: DiffScope,
  preReadBuf?: Buffer | null,
  preStat?: { size: number; mtimeMs: number } | null,
): Promise<{ fileHash: string; mtimeMs?: number }> {
  const hash = createHash("sha256");
  const stateDomain =
    scope === "smart" || scope === "working" ? "worktree" : scope;
  hash.update(`${stateDomain}:${status}:${relPath}\n`);
  if (scope === "staged" && status !== "deleted") {
    const idxRev = await runGit(repoCwd, ["rev-parse", `:0:${relPath}`], {
      acceptExitCodes: [0, 128],
    });
    hash.update(idxRev.stdout.trim() || "missing");
    return { fileHash: hash.digest("hex").slice(0, 16) };
  }
  if (scope === "head-1" || status === "deleted") {
    const rev = await runGit(repoCwd, ["rev-parse", `HEAD:${relPath}`], {
      acceptExitCodes: [0, 128],
    });
    hash.update(rev.stdout.trim() || "missing");
    return { fileHash: hash.digest("hex").slice(0, 16) };
  }
  if (preStat) {
    hash.update(`size=${preStat.size}\n`);
    if (preStat.size <= MAX_HASH_SAMPLE_BYTES && preReadBuf) {
      hash.update(preReadBuf);
    } else {
      hash.update(`mtime=${Math.trunc(preStat.mtimeMs)}`);
    }
    return { fileHash: hash.digest("hex").slice(0, 16), mtimeMs: preStat.mtimeMs };
  }
  const safeAbs = await resolveSafeRealInside(repoCwd, relPath);
  if (!safeAbs) {
    hash.update("external-or-escaped");
    return { fileHash: hash.digest("hex").slice(0, 16) };
  }
  try {
    const st = await stat(safeAbs);
    hash.update(`size=${st.size}\n`);
    if (st.size <= MAX_HASH_SAMPLE_BYTES) {
      const buf = await readFile(safeAbs);
      hash.update(buf);
    } else {
      hash.update(`mtime=${Math.trunc(st.mtimeMs)}`);
    }
    return { fileHash: hash.digest("hex").slice(0, 16), mtimeMs: st.mtimeMs };
  } catch {
    hash.update("unreadable");
    return { fileHash: hash.digest("hex").slice(0, 16) };
  }
}

export async function computeFileStateHash(
  repoCwd: string,
  relPath: string,
  status: FileDiffStatus,
  scope: DiffScope,
): Promise<string> {
  const res = await computeFileHashAndMtime(repoCwd, relPath, status, scope);
  return res.fileHash;
}

function parseNameStatusZ(
  stdout: string,
): Array<{ status: FileDiffStatus; path: string; oldPath?: string }> {
  const items: Array<{ status: FileDiffStatus; path: string; oldPath?: string }> = [];
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++];
    if (!code) continue;
    if (code.startsWith("R") || code.startsWith("C")) {
      const oldPath = tokens[i++] ?? "";
      const newPath = tokens[i++] ?? "";
      if (newPath) {
        items.push({ status: "renamed", oldPath, path: newPath });
      }
    } else {
      const path = tokens[i++] ?? "";
      if (path) {
        items.push({ status: mapGitStatus(code), path });
      }
    }
  }
  return items;
}

function parseNumstatZ(
  stdout: string,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const map = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; ) {
    const rec = tokens[i++];
    if (!rec) continue;
    const match = rec.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!match) continue;
    const binary = match[1] === "-" || match[2] === "-";
    let targetPath = match[3]!;
    if (targetPath === "") {
      // Rename/Copy format in `git diff --numstat -z`: `<add>\t<del>\t\0<oldPath>\0<newPath>\0`
      i += 1; // skip oldPath
      targetPath = tokens[i++] ?? "";
    }
    if (targetPath) {
      map.set(targetPath, {
        additions: binary ? 0 : Number.parseInt(match[1]!, 10),
        deletions: binary ? 0 : Number.parseInt(match[2]!, 10),
        binary,
      });
    }
  }
  return map;
}

async function inspectUntrackedFileWithHash(
  repoCwd: string,
  relPath: string,
  scope: DiffScope,
): Promise<{ status: FileDiffStatus; additions: number; fileHash: string; mtimeMs?: number }> {
  const safeAbs = await resolveSafeRealInside(repoCwd, relPath);
  if (!safeAbs) {
    const { fileHash } = await computeFileHashAndMtime(repoCwd, relPath, "binary", scope);
    return { status: "binary", additions: 0, fileHash };
  }
  try {
    const st = await stat(safeAbs);
    if (!st.isFile()) {
      const { fileHash } = await computeFileHashAndMtime(repoCwd, relPath, "untracked", scope);
      return { status: "untracked", additions: 0, fileHash, mtimeMs: st.mtimeMs };
    }
    const buf = st.size <= MAX_HASH_SAMPLE_BYTES ? await readFile(safeAbs) : null;
    const headBuf = buf
      ? buf.subarray(0, 16 * 1024)
      : (await readFile(safeAbs)).subarray(0, 16 * 1024);
    if (headBuf.includes(0)) {
      const { fileHash, mtimeMs } = await computeFileHashAndMtime(
        repoCwd,
        relPath,
        "binary",
        scope,
        buf,
        { size: st.size, mtimeMs: st.mtimeMs },
      );
      return { status: "binary", additions: 0, fileHash, mtimeMs };
    }
    if (st.size > MAX_LINE_COUNT_BYTES || !buf) {
      const { fileHash, mtimeMs } = await computeFileHashAndMtime(
        repoCwd,
        relPath,
        "too_large",
        scope,
        buf,
        { size: st.size, mtimeMs: st.mtimeMs },
      );
      return { status: "too_large", additions: 0, fileHash, mtimeMs };
    }
    const text = buf.toString("utf8");
    const lines = text.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const { fileHash, mtimeMs } = await computeFileHashAndMtime(
      repoCwd,
      relPath,
      "untracked",
      scope,
      buf,
      { size: st.size, mtimeMs: st.mtimeMs },
    );
    return { status: "untracked", additions: lines.length, fileHash, mtimeMs };
  } catch {
    const { fileHash } = await computeFileHashAndMtime(repoCwd, relPath, "untracked", scope);
    return { status: "untracked", additions: 0, fileHash };
  }
}

const FAST_CLEAN_TRUNK_BRANCHES = new Set(["main", "master", "develop", "trunk"]);

async function scanSingleRepo(
  repo: DiscoveredRepo,
  scope: DiffScope,
  submoduleKeysToSkip: Set<string>,
): Promise<RepoDiffFile[]> {
  const cwd = repo.entryPath;

  // Fast-path: 1 single `git status --porcelain=v1 -z -unormal` skips 4+ diff/ls-files subprocesses on clean repos
  if (
    scope === "working" ||
    scope === "unstaged" ||
    scope === "staged" ||
    (scope === "smart" && FAST_CLEAN_TRUNK_BRANCHES.has(repo.branch))
  ) {
    const quickStatus = await runGit(cwd, ["status", "--porcelain=v1", "-z", "-unormal"], {
      acceptExitCodes: [0, 128],
    }).catch(() => null);
    if (quickStatus && quickStatus.exitCode === 0 && quickStatus.stdout.length === 0) {
      return [];
    }
  }

  const headExists = await hasHeadCommit(cwd);

  let trackedEntries: Array<{ status: FileDiffStatus; path: string; oldPath?: string }> = [];
  let numstatMap = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const stagedSet = new Set<string>();
  let uncommittedSet: Set<string> | null = null;

  const includeUntracked = scope === "smart" || scope === "working" || scope === "unstaged";
  const untrackedPromise = includeUntracked
    ? runGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z"], {
        acceptExitCodes: [0],
      }).catch(() => null)
    : Promise.resolve(null);

  if (scope === "head-1") {
    if (!headExists) return [];
    const hasParent = await runGit(cwd, ["rev-parse", "--verify", "HEAD~1"], {
      acceptExitCodes: [0, 128],
    });
    const rangeArgs =
      hasParent.exitCode === 0
        ? ["diff", "--name-status", "-z", "--find-renames", "HEAD~1", "HEAD"]
        : ["show", "--name-status", "-z", "--find-renames", "--format=", "HEAD"];
    const numArgs =
      hasParent.exitCode === 0
        ? ["diff", "--numstat", "-z", "--find-renames", "HEAD~1", "HEAD"]
        : ["show", "--numstat", "-z", "--find-renames", "--format=", "HEAD"];
    const [ns, num] = await Promise.all([
      runGit(cwd, rangeArgs, { acceptExitCodes: [0, 1] }),
      runGit(cwd, numArgs, { acceptExitCodes: [0, 1] }),
    ]);
    trackedEntries = parseNameStatusZ(ns.stdout);
    numstatMap = parseNumstatZ(num.stdout);
    uncommittedSet = new Set();
  } else if (scope === "staged") {
    const [ns, num] = await Promise.all([
      runGit(cwd, ["diff", "--cached", "--name-status", "-z", "--find-renames"], {
        acceptExitCodes: [0, 1],
      }),
      runGit(cwd, ["diff", "--cached", "--numstat", "-z", "--find-renames"], {
        acceptExitCodes: [0, 1],
      }),
    ]);
    trackedEntries = parseNameStatusZ(ns.stdout);
    numstatMap = parseNumstatZ(num.stdout);
    for (const item of trackedEntries) stagedSet.add(item.path);
  } else if (scope === "unstaged") {
    const [ns, num] = await Promise.all([
      runGit(cwd, ["diff", "--name-status", "-z", "--find-renames"], { acceptExitCodes: [0, 1] }),
      runGit(cwd, ["diff", "--numstat", "-z", "--find-renames"], { acceptExitCodes: [0, 1] }),
    ]);
    trackedEntries = parseNameStatusZ(ns.stdout);
    numstatMap = parseNumstatZ(num.stdout);
  } else {
    if (headExists) {
      const baseRef =
        scope === "smart" ? await resolveSmartBaseRef(cwd, repo.branch) : "HEAD";
      const [ns, num, stagedNs, headDirtyNs, headDirtyNum] = await Promise.all([
        runGit(cwd, ["diff", baseRef, "--name-status", "-z", "--find-renames"], {
          acceptExitCodes: [0, 1],
        }),
        runGit(cwd, ["diff", baseRef, "--numstat", "-z", "--find-renames"], {
          acceptExitCodes: [0, 1],
        }),
        runGit(cwd, ["diff", "--cached", "--name-only", "-z"], { acceptExitCodes: [0, 1] }),
        baseRef !== "HEAD"
          ? runGit(cwd, ["diff", "HEAD", "--name-status", "-z", "--find-renames"], {
              acceptExitCodes: [0, 1],
            })
          : Promise.resolve(null),
        baseRef !== "HEAD"
          ? runGit(cwd, ["diff", "HEAD", "--numstat", "-z", "--find-renames"], {
              acceptExitCodes: [0, 1],
            })
          : Promise.resolve(null),
      ]);
      trackedEntries = parseNameStatusZ(ns.stdout);
      numstatMap = parseNumstatZ(num.stdout);
      for (const p of stagedNs.stdout.split("\0").filter(Boolean)) {
        stagedSet.add(p);
      }
      if (headDirtyNs && headDirtyNum) {
        const headEntries = parseNameStatusZ(headDirtyNs.stdout);
        const headNums = parseNumstatZ(headDirtyNum.stdout);
        uncommittedSet = new Set(headEntries.map((e) => e.path));
        const existingPaths = new Set(trackedEntries.map((e) => e.path));
        for (const he of headEntries) {
          if (!existingPaths.has(he.path)) {
            trackedEntries.push(he);
            const hStat = headNums.get(he.path);
            if (hStat) numstatMap.set(he.path, hStat);
          }
        }
      }
    } else {
      const [stagedNs, stagedNum, unstagedNs, unstagedNum] = await Promise.all([
        runGit(cwd, ["diff", "--cached", "--name-status", "-z"], { acceptExitCodes: [0, 1] }),
        runGit(cwd, ["diff", "--cached", "--numstat", "-z"], { acceptExitCodes: [0, 1] }),
        runGit(cwd, ["diff", "--name-status", "-z"], { acceptExitCodes: [0, 1] }),
        runGit(cwd, ["diff", "--numstat", "-z"], { acceptExitCodes: [0, 1] }),
      ]);
      const byPath = new Map<string, { status: FileDiffStatus; path: string; oldPath?: string }>();
      for (const e of parseNameStatusZ(stagedNs.stdout)) {
        byPath.set(e.path, e);
        stagedSet.add(e.path);
      }
      for (const e of parseNameStatusZ(unstagedNs.stdout)) {
        byPath.set(e.path, e);
      }
      trackedEntries = [...byPath.values()];
      const m1 = parseNumstatZ(stagedNum.stdout);
      const m2 = parseNumstatZ(unstagedNum.stdout);
      numstatMap = new Map([...m1, ...m2]);
    }
  }

  const untrackedPaths: string[] = [];
  const ut = await untrackedPromise;
  if (ut) {
    for (const p of ut.stdout.split("\0").filter(Boolean)) {
      if (!shouldIgnoreUntrackedPath(p)) {
        untrackedPaths.push(p);
      }
    }
  }

  const untrackedSet = new Set(untrackedPaths);
  const seenPaths = new Set<string>();
  const filteredTracked: Array<{ status: FileDiffStatus; path: string; oldPath?: string }> = [];
  for (const entry of trackedEntries) {
    if (filteredTracked.length >= MAX_FILES_PER_SNAPSHOT) break;
    if (untrackedSet.has(entry.path)) continue;
    const candidateSubKey = repo.repoKey === "." ? entry.path : `${repo.repoKey}/${entry.path}`;
    if (submoduleKeysToSkip.has(candidateSubKey)) continue;
    seenPaths.add(entry.path);
    filteredTracked.push(entry);
  }

  const remainingCap = Math.max(0, MAX_FILES_PER_SNAPSHOT - filteredTracked.length);
  const filteredUntracked: string[] = [];
  for (const utPath of untrackedPaths) {
    if (filteredUntracked.length >= remainingCap) break;
    if (seenPaths.has(utPath)) continue;
    const candidateSubKey = repo.repoKey === "." ? utPath : `${repo.repoKey}/${utPath}`;
    if (submoduleKeysToSkip.has(candidateSubKey)) continue;
    filteredUntracked.push(utPath);
  }

  const [trackedBuilt, untrackedBuilt] = await Promise.all([
    mapConcurrent(filteredTracked, 12, async (entry): Promise<RepoDiffFile> => {
      const stats = numstatMap.get(entry.path);
      const finalStatus: FileDiffStatus = stats?.binary ? "binary" : entry.status;
      const { fileHash, mtimeMs } = await computeFileHashAndMtime(
        cwd,
        entry.path,
        finalStatus,
        scope,
      );
      return {
        pathKey: makePathKey({ repoKey: repo.repoKey, path: entry.path }),
        repoKey: repo.repoKey,
        repoDisplayPath: repo.displayPath,
        branch: repo.branch,
        isSymlink: repo.isSymlink,
        isWorktree: repo.isWorktree,
        path: entry.path,
        ...(entry.oldPath ? { oldPath: entry.oldPath } : {}),
        status: finalStatus,
        staged: stagedSet.has(entry.path),
        uncommitted: uncommittedSet ? uncommittedSet.has(entry.path) : true,
        additions: stats?.additions ?? 0,
        deletions: stats?.deletions ?? 0,
        fileHash,
        ...(mtimeMs !== undefined ? { mtimeMs } : {}),
      };
    }),
    mapConcurrent(filteredUntracked, 12, async (utPath): Promise<RepoDiffFile> => {
      const utInfo = await inspectUntrackedFileWithHash(cwd, utPath, scope);
      return {
        pathKey: makePathKey({ repoKey: repo.repoKey, path: utPath }),
        repoKey: repo.repoKey,
        repoDisplayPath: repo.displayPath,
        branch: repo.branch,
        isSymlink: repo.isSymlink,
        isWorktree: repo.isWorktree,
        path: utPath,
        status: utInfo.status,
        staged: false,
        uncommitted: true,
        additions: utInfo.additions,
        deletions: 0,
        fileHash: utInfo.fileHash,
        ...(utInfo.mtimeMs !== undefined ? { mtimeMs: utInfo.mtimeMs } : {}),
      };
    }),
  ]);

  const results: RepoDiffFile[] = [...trackedBuilt, ...untrackedBuilt];

  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return out;
}

export async function scanMultiRepoSnapshot(
  rootCwd: RootTarget,
  options?: {
    scope?: DiffScope;
    maxDepth?: number;
    displayRoot?: string;
    includeLinkedWorktrees?: boolean;
    extraRepoPaths?: readonly string[];
    repos?: readonly DiscoveredRepo[];
  },
): Promise<ScanSnapshotResult> {
  const startMs = Date.now();
  const scope = options?.scope ?? "working";
  const rootLabel =
    options?.displayRoot ??
    (typeof rootCwd === "string" ? rootCwd : `@workspace (${rootCwd.length} folders)`);
  try {
    const repos = options?.repos
      ? [...options.repos]
      : await discoverRepositories(rootCwd, {
          maxDepth: options?.maxDepth,
          includeLinkedWorktrees: options?.includeLinkedWorktrees,
          extraRepoPaths: options?.extraRepoPaths,
        });
    const submoduleKeys = new Set(repos.filter((r) => r.isSubmodule).map((r) => r.repoKey));
    const perRepoFiles = await mapConcurrent(repos, 18, (repo) =>
      scanSingleRepo(repo, scope, submoduleKeys),
    );
    const dirtyRepoKeys = new Set<string>();
    const files: RepoDiffFile[] = [];
    for (const group of perRepoFiles) {
      for (const f of group) {
        dirtyRepoKeys.add(f.repoKey);
        if (files.length < MAX_FILES_PER_SNAPSHOT) {
          files.push(f);
        }
      }
    }
    return {
      rootPath: rootLabel,
      scope,
      repos,
      dirtyRepoCount: dirtyRepoKeys.size,
      files,
      scannedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      error: null,
    };
  } catch (error) {
    return {
      rootPath: rootLabel,
      scope,
      repos: [],
      dirtyRepoCount: 0,
      files: [],
      scannedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, normalize, posix, resolve, sep } from "node:path";

const KEY_SEP = "::";

export function isSafeRelativePath(relPath: string): boolean {
  if (!relPath || relPath.includes("\0") || isAbsolute(relPath)) return false;
  const normalized = posix.normalize(relPath.replaceAll("\\", "/"));
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.includes("/../")) {
    return false;
  }
  return true;
}

export function resolveSafeInside(repoRoot: string, relPath: string): string | null {
  if (!isSafeRelativePath(relPath)) return null;
  const rootResolved = resolve(repoRoot);
  const targetResolved = resolve(rootResolved, relPath);
  if (targetResolved === rootResolved || !targetResolved.startsWith(rootResolved + sep)) {
    return null;
  }
  return targetResolved;
}

function isWithinCanonicalRoot(canonicalRoot: string, candidate: string): boolean {
  return candidate !== canonicalRoot && candidate.startsWith(canonicalRoot + sep);
}

/**
 * Resolves `relPath` inside `repoRoot` AND verifies that neither parent symlinks
 * nor a target symlink escape `realpath(repoRoot)`. Returns `null` if the target
 * is a symlink pointing outside the repository (or if any parent escapes).
 */
export async function resolveSafeRealInside(
  repoRoot: string,
  relPath: string,
): Promise<string | null> {
  const lexical = resolveSafeInside(repoRoot, relPath);
  if (!lexical) return null;
  try {
    const canonicalRoot = await realpath(repoRoot);
    // Walk nearest existing ancestor to verify containment even when target is deleted
    let probe = dirname(lexical);
    while (true) {
      try {
        const realProbe = await realpath(probe);
        if (realProbe !== canonicalRoot && !isWithinCanonicalRoot(canonicalRoot, realProbe)) {
          return null;
        }
        break;
      } catch {
        const next = dirname(probe);
        if (next === probe) return null;
        probe = next;
      }
    }

    // If target exists on disk, ensure its canonical realpath is also inside canonicalRoot
    const lst = await lstat(lexical).catch(() => null);
    if (lst) {
      const realTarget = await realpath(lexical).catch(() => null);
      if (!realTarget || !isWithinCanonicalRoot(canonicalRoot, realTarget)) {
        return null;
      }
    }
    return lexical;
  } catch {
    return null;
  }
}

/**
 * Verifies all parent directories resolve inside `realpath(repoRoot)` without following
 * the final path component itself (safe for `rm` of an untracked symlink inside the repo).
 */
export async function resolveSafeUnfollowedInside(
  repoRoot: string,
  relPath: string,
): Promise<string | null> {
  const lexical = resolveSafeInside(repoRoot, relPath);
  if (!lexical) return null;
  try {
    const canonicalRoot = await realpath(repoRoot);
    const parentReal = await realpath(dirname(lexical));
    if (parentReal !== canonicalRoot && !isWithinCanonicalRoot(canonicalRoot, parentReal)) {
      return null;
    }
    return lexical;
  } catch {
    return null;
  }
}

export function makePathKey(input: { repoKey: string; path: string }): string {
  const repo = (input.repoKey || ".").replace(/\/+$/, "") || ".";
  const cleanPath = input.path.replaceAll("\\", "/").replace(/^\/+/, "");
  return `${repo}${KEY_SEP}${cleanPath}`;
}

export function parsePathKey(pathKey: string): { repoKey: string; path: string } | null {
  const idx = pathKey.indexOf(KEY_SEP);
  if (idx <= 0) {
    if (!isSafeRelativePath(pathKey)) return null;
    return { repoKey: ".", path: normalize(pathKey).replaceAll("\\", "/") };
  }
  const repoKey = pathKey.slice(0, idx);
  const path = pathKey.slice(idx + KEY_SEP.length);
  if (repoKey !== "." && !isSafeRelativePath(repoKey)) return null;
  if (!isSafeRelativePath(path)) return null;
  return { repoKey, path };
}

export function formatDisplayPath(input: {
  repoKey: string;
  repoDisplayPath?: string;
  path: string;
}): string {
  if (input.repoKey === ".") return input.path;
  const prefix = input.repoDisplayPath || input.repoKey;
  return `${prefix}/${input.path}`;
}

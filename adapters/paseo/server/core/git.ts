// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { execFile } from "node:child_process";

export interface GitExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export function runGit(
  cwd: string,
  args: string[],
  options?: { acceptExitCodes?: number[]; timeoutMs?: number; maxBufferBytes?: number },
): Promise<GitExecResult> {
  const accept = options?.acceptExitCodes ?? [0];
  const timeout = options?.timeoutMs ?? 30_000;
  const maxBuffer = options?.maxBufferBytes ?? 16 * 1024 * 1024;

  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "git",
      ["-c", "core.quotepath=false", "--literal-pathspecs", ...args],
      {
        cwd,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
        timeout,
        maxBuffer,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolvePromise({ stdout, stderr, exitCode: 0 });
          return;
        }
        const rawCode = (error as NodeJS.ErrnoException & { code?: number | string }).code;
        const exitCode = typeof rawCode === "number" ? rawCode : 1;
        if (accept.includes(exitCode)) {
          resolvePromise({
            stdout: typeof stdout === "string" ? stdout : "",
            stderr: typeof stderr === "string" ? stderr : "",
            exitCode,
          });
          return;
        }
        rejectPromise(
          new Error(
            (typeof stderr === "string" && stderr.trim()) ||
              error.message ||
              `git ${args.join(" ")} failed`,
          ),
        );
      },
    );
  });
}

export async function hasHeadCommit(cwd: string): Promise<boolean> {
  const res = await runGit(cwd, ["rev-parse", "--verify", "HEAD"], {
    acceptExitCodes: [0, 128],
  });
  return res.exitCode === 0;
}

export async function getRepoBranch(cwd: string): Promise<string> {
  const sym = await runGit(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    acceptExitCodes: [0, 1, 128],
  });
  if (sym.exitCode === 0 && sym.stdout.trim()) {
    return sym.stdout.trim();
  }
  const sha = await runGit(cwd, ["rev-parse", "--short", "HEAD"], {
    acceptExitCodes: [0, 128],
  });
  if (sha.exitCode === 0 && sha.stdout.trim()) {
    return `detached@${sha.stdout.trim()}`;
  }
  return "unborn";
}

const TRUNK_BRANCH_NAMES = new Set(["main", "master", "develop", "trunk"]);
const BASE_FULL_REFS = [
  "refs/remotes/origin/HEAD",
  "refs/remotes/origin/master",
  "refs/remotes/origin/main",
  "refs/remotes/origin/develop",
  "refs/remotes/origin/trunk",
  "refs/heads/master",
  "refs/heads/main",
  "refs/heads/develop",
  "refs/heads/trunk",
];

const CHANGE_ID_RE = /^\s*Change-Id:\s*(I[0-9a-f]{8,64})\s*$/gim;

const smartBaseRefCache = new Map<string, { expiresAt: number; baseRef: string }>();
const trunkChangeIdsCache = new Map<string, { expiresAt: number; ids: Set<string> }>();

export function invalidateSmartBaseRefCache(): void {
  smartBaseRefCache.clear();
  trunkChangeIdsCache.clear();
}

function extractChangeIds(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CHANGE_ID_RE)) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

async function getTrunkChangeIds(
  cwd: string,
  baseSha: string,
  trunkSha: string,
): Promise<Set<string>> {
  const cacheKey = `${baseSha}:${trunkSha}`;
  const hit = trunkChangeIdsCache.get(cacheKey);
  if (hit && Date.now() < hit.expiresAt) {
    return hit.ids;
  }
  const ids = new Set<string>();
  const rangeLog = await runGit(
    cwd,
    ["log", "-n", "600", "--format=%B", `${baseSha}..${trunkSha}`],
    { acceptExitCodes: [0, 128] },
  );
  for (const cid of extractChangeIds(rangeLog.stdout)) {
    ids.add(cid);
  }
  if (ids.size === 0) {
    const recentLog = await runGit(cwd, ["log", "-n", "300", "--format=%B", trunkSha], {
      acceptExitCodes: [0, 128],
    });
    for (const cid of extractChangeIds(recentLog.stdout)) {
      ids.add(cid);
    }
  }
  if (trunkChangeIdsCache.size > 96) trunkChangeIdsCache.clear();
  trunkChangeIdsCache.set(cacheKey, { expiresAt: Date.now() + 30_000, ids });
  return ids;
}

async function advancePastEquivMergedCommits(
  cwd: string,
  baseSha: string,
  trunkSha: string,
  headSha: string,
): Promise<string> {
  const [revList, cherryRes] = await Promise.all([
    runGit(cwd, ["rev-list", "--reverse", `${baseSha}..${headSha}`], {
      acceptExitCodes: [0, 128],
    }),
    runGit(cwd, ["cherry", trunkSha, headSha], {
      acceptExitCodes: [0, 128],
    }),
  ]);
  if (revList.exitCode !== 0 || !revList.stdout.trim()) return baseSha;
  const commits = revList.stdout
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (commits.length === 0) return "HEAD";

  const equivMerged = new Set<string>();

  // 1. Patch-ID equivalence via `git cherry <trunkSha> <headSha>` (`- <sha>` = already in trunk)
  if (cherryRes.exitCode === 0 && cherryRes.stdout) {
    for (const line of cherryRes.stdout.split("\n")) {
      const m = line.match(/^-\s+([0-9a-f]{7,40})\b/i);
      if (m?.[1]) equivMerged.add(m[1]);
    }
  }

  // 2. Gerrit `Change-Id` equivalence for rebased/amended landings whose patch-id shifted
  const remaining = commits.filter((sha) => !equivMerged.has(sha));
  if (remaining.length > 0) {
    const logRes = await runGit(
      cwd,
      ["log", "--format=%H%x1f%B%x1e", `${baseSha}..${headSha}`],
      { acceptExitCodes: [0, 128] },
    );
    const changeIdsBySha = new Map<string, string[]>();
    let hasAnyChangeId = false;
    for (const rec of logRes.stdout.split("\x1e")) {
      const sepIdx = rec.indexOf("\x1f");
      if (sepIdx <= 0) continue;
      const sha = rec.slice(0, sepIdx).trim();
      const body = rec.slice(sepIdx + 1);
      if (!sha || equivMerged.has(sha)) continue;
      const cids = extractChangeIds(body);
      if (cids.length > 0) {
        changeIdsBySha.set(sha, cids);
        hasAnyChangeId = true;
      }
    }
    if (hasAnyChangeId) {
      const trunkChangeIds = await getTrunkChangeIds(cwd, baseSha, trunkSha);
      if (trunkChangeIds.size > 0) {
        for (const [sha, cids] of changeIdsBySha) {
          if (cids.some((id) => trunkChangeIds.has(id))) {
            equivMerged.add(sha);
          }
        }
      }
    }
  }

  // Advance contiguous equivalently-merged prefix from baseSha toward HEAD
  let effectiveBase = baseSha;
  for (const sha of commits) {
    if (equivMerged.has(sha)) {
      effectiveBase = sha;
    } else {
      break;
    }
  }
  return effectiveBase === headSha ? "HEAD" : effectiveBase;
}

/**
 * For `"smart"` scope:
 * - On trunk branches (`main`/`master`/`develop`/`trunk`), returns `"HEAD"` (uncommitted changes only).
 * - On feature/worktree branches:
 *   1) Evaluates all local & remote trunk refs and selects the one with minimum `ahead` commits
 *      (so branches already merged into local `master`/`main` or `origin/master` resolve to `"HEAD"`
 *      even if `origin/HEAD` is stale);
 *   2) Filters out commits already equivalently merged into trunk via `git cherry` (patch-id) or
 *      Gerrit `Change-Id` trailers, advancing baseRef to `"HEAD"` when all branch commits
 *      are already merged.
 */
export async function resolveSmartBaseRef(cwd: string, branch?: string): Promise<string> {
  const b = branch ?? (await getRepoBranch(cwd));
  if (b === "unborn" || TRUNK_BRANCH_NAMES.has(b)) {
    return "HEAD";
  }
  const headRes = await runGit(cwd, ["rev-parse", "--verify", "HEAD"], {
    acceptExitCodes: [0, 128],
  });
  const headSha = headRes.stdout.trim();
  if (headRes.exitCode !== 0 || !headSha) return "HEAD";

  const cacheKey = `${cwd}::${b}::${headSha}`;
  const cached = smartBaseRefCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.baseRef;
  }

  const refsRes = await runGit(
    cwd,
    ["for-each-ref", "--format=%(refname)\t%(objectname)", ...BASE_FULL_REFS],
    { acceptExitCodes: [0, 128] },
  );
  const shaByRef = new Map<string, string>();
  for (const line of refsRes.stdout.split("\n")) {
    const tabIdx = line.indexOf("\t");
    if (tabIdx <= 0) continue;
    const refName = line.slice(0, tabIdx).trim();
    const sha = line.slice(tabIdx + 1).trim();
    if (refName && sha) shaByRef.set(refName, sha);
  }

  const uniqueCandidateShas: string[] = [];
  const seenTrunkShas = new Set<string>();
  for (const fullRef of BASE_FULL_REFS) {
    const trunkSha = shaByRef.get(fullRef);
    if (!trunkSha || seenTrunkShas.has(trunkSha)) continue;
    seenTrunkShas.add(trunkSha);
    if (trunkSha === headSha) {
      smartBaseRefCache.set(cacheKey, { expiresAt: Date.now() + 15_000, baseRef: "HEAD" });
      return "HEAD";
    }
    uniqueCandidateShas.push(trunkSha);
  }

  let best: { baseSha: string; trunkSha: string; ahead: number; trunkAhead: number } | null = null;
  const evalList = await Promise.all(
    uniqueCandidateShas.map(async (trunkSha) => {
      const [mb, lrRes] = await Promise.all([
        runGit(cwd, ["merge-base", "HEAD", trunkSha], { acceptExitCodes: [0, 1, 128] }),
        runGit(cwd, ["rev-list", "--left-right", "--count", `${trunkSha}...HEAD`], {
          acceptExitCodes: [0, 128],
        }),
      ]);
      const baseSha = mb.stdout.trim();
      if (mb.exitCode !== 0 || !baseSha) return null;
      if (baseSha === headSha) return { merged: true as const };
      const lrParts = lrRes.stdout.trim().split(/\s+/);
      const trunkAhead = Number.parseInt(lrParts[0] ?? "0", 10);
      const ahead = Number.parseInt(lrParts[1] ?? "0", 10);
      if (!Number.isFinite(ahead) || ahead <= 0 || ahead > 80) return null;
      return { merged: false as const, baseSha, trunkSha, ahead, trunkAhead };
    }),
  );

  for (const item of evalList) {
    if (!item) continue;
    if (item.merged) {
      smartBaseRefCache.set(cacheKey, { expiresAt: Date.now() + 15_000, baseRef: "HEAD" });
      return "HEAD";
    }
    const isBetter =
      !best ||
      item.ahead < best.ahead ||
      (item.ahead === best.ahead && item.trunkAhead > best.trunkAhead);
    if (isBetter) {
      best = {
        baseSha: item.baseSha,
        trunkSha: item.trunkSha,
        ahead: item.ahead,
        trunkAhead: item.trunkAhead,
      };
    }
  }

  const resolved = best
    ? await advancePastEquivMergedCommits(cwd, best.baseSha, best.trunkSha, headSha)
    : "HEAD";

  if (smartBaseRefCache.size > 128) smartBaseRefCache.clear();
  smartBaseRefCache.set(cacheKey, { expiresAt: Date.now() + 15_000, baseRef: resolved });
  return resolved;
}

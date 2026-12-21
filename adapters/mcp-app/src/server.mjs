#!/usr/bin/env node
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  annotateDraftDrift,
  annotateHunksWithCoverage,
  applyMultiRepoHunk,
  archiveAndClearSentDrafts,
  attachSessionAttribution,
  attachVerificationToSnapshot,
  countDraftComments,
  discardMultiRepoFile,
  discoverRepositories,
  discoverSessionExternalRepoRoots,
  formatMultiRepoReviewPrompt,
  getRepoFileContext,
  getRepoFileHunks,
  invalidateRepoDiscoveryCache,
  invalidateVerificationCache,
  listAntigravityProjects,
  loadUiLocale,
  loadVerificationMode,
  loadWorkspaceDrafts,
  resolveAntigravityProjectIdForSession,
  restoreLastSentDrafts,
  sanitizeFileProgressMap,
  saveUiLocale,
  saveVerificationMode,
  saveWorkspaceDrafts,
  scanMultiRepoSnapshot,
  stageMultiRepoFiles,
  upsertVerificationStamp,
} from "../../../packages/core/index.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_HTML_PATH = process.env.MRD_APP_HTML || join(__dirname, "..", "dist", "app.html");
const APP_URI = "ui://multi-repo-diff/app.html";
const MAX_HTTP_BODY_BYTES = 2 * 1024 * 1024;

function parseCliFlag(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${flag}=`));
  return eq ? eq.slice(flag.length + 1) : undefined;
}

const DATA_DIR =
  parseCliFlag("--data_dir") ||
  process.env.MRD_DATA_DIR ||
  join(homedir(), ".multi-repo-diff", "data");

const LAST_CWD_FILE = join(DATA_DIR, "last-cwd.txt");
let rememberedSessionId = parseCliFlag("--session") || process.env.MRD_SESSION_ID || "";

function isInternalPluginDir(dirPath) {
  const norm = resolve(dirPath).replaceAll("\\", "/");
  return (
    norm.includes("/.gemini/config/plugins") ||
    norm.includes("/.gemini/antigravity") ||
    norm.endsWith("/adapters/mcp-app")
  );
}

async function saveLastCwd(cwdPath) {
  if (!cwdPath || cwdPath === "@workspace" || cwdPath === "@custom") return;
  if (!cwdPath.startsWith("@project:") && isInternalPluginDir(cwdPath)) return;
  try {
    await mkdir(DATA_DIR, { recursive: true });
    const value = cwdPath.startsWith("@project:") ? cwdPath : resolve(cwdPath);
    await writeFile(LAST_CWD_FILE, value, "utf8");
  } catch {
    // ignore
  }
}

async function loadLastCwd() {
  try {
    const saved = (await readFile(LAST_CWD_FILE, "utf8")).trim();
    if (!saved) return null;
    if (saved.startsWith("@project:")) return saved;
    if (!isInternalPluginDir(saved)) return saved;
  } catch {
    // ignore
  }
  return null;
}

let cachedHostRoots = [];
let hostRootsProbedAt = 0;

async function queryHostWorkspaceRoots(mcpSrv) {
  if (!mcpSrv) return cachedHostRoots;
  const clientCaps = mcpSrv.server?.getClientCapabilities?.();
  if (!clientCaps?.roots) {
    return cachedHostRoots;
  }
  if (hostRootsProbedAt > 0 && Date.now() - hostRootsProbedAt < 30_000) {
    return cachedHostRoots;
  }
  hostRootsProbedAt = Date.now();
  try {
    const res = await mcpSrv.server.listRoots({}, { timeout: 300 });
    const paths = [];
    for (const r of res?.roots ?? []) {
      if (typeof r.uri === "string" && r.uri.startsWith("file://")) {
        try {
          const p = resolve(fileURLToPath(r.uri));
          if (!isInternalPluginDir(p)) paths.push(p);
        } catch {
          // skip malformed URI
        }
      }
    }
    if (paths.length > 0) {
      cachedHostRoots = paths;
      return paths;
    }
  } catch {
    // Host does not support roots/list or timed out
  }
  return cachedHostRoots;
}

async function expandDirectorySymlinkTargets(dirPath) {
  const expanded = [resolve(dirPath)];
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const ent of entries.slice(0, 128)) {
      if (ent.name.startsWith(".")) continue;
      if (ent.isSymbolicLink() || ent.isDirectory()) {
        try {
          expanded.push(await realpath(join(dirPath, ent.name)));
        } catch {
          // ignore broken symlink
        }
      }
    }
  } catch {
    // ignore non-directory
  }
  return expanded;
}

function matchProjectForPaths(projects, candidatePaths) {
  if (!projects.length || !candidatePaths.length) return null;
  const normCands = candidatePaths.map((p) => resolve(p));
  let best = null;
  let bestScore = 0;
  for (const proj of projects) {
    let score = 0;
    for (const wr of proj.workspaceRoots) {
      const rWr = resolve(wr);
      if (normCands.some((c) => c === rWr || c.startsWith(`${rWr}/`) || rWr.startsWith(`${c}/`))) {
        score += 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = proj;
    }
  }
  return best;
}

async function resolveWorkspaceTarget(cwdArg, mcpSrv, includeProjects = true, hintSessionId = "") {
  const trimmed = cwdArg?.trim();
  const projects = includeProjects ? await listAntigravityProjects() : [];

  if (trimmed?.startsWith("@project:")) {
    const pid = trimmed.slice("@project:".length).trim();
    const found = projects.find((p) => p.projectId === pid);
    if (found) {
      await saveLastCwd(`@project:${found.projectId}`);
      return {
        rootTarget: found.workspaceRoots,
        displayRoot: `@project:${found.projectId}`,
        activeProjectId: found.projectId,
        projects,
        workspaceRoots: found.workspaceRoots,
      };
    }
  }

  if (trimmed && !trimmed.startsWith("@") && !isInternalPluginDir(trimmed)) {
    const explicit = resolve(trimmed);
    await saveLastCwd(explicit);
    const expanded = await expandDirectorySymlinkTargets(explicit);
    const matchedProj = matchProjectForPaths(projects, expanded);
    return {
      rootTarget: explicit,
      displayRoot: explicit,
      activeProjectId: matchedProj?.projectId ?? "",
      projects,
      workspaceRoots: cachedHostRoots,
    };
  }

  if (includeProjects && hintSessionId) {
    const sessionPid = await resolveAntigravityProjectIdForSession(hintSessionId);
    if (sessionPid) {
      const found = projects.find((p) => p.projectId === sessionPid);
      if (found) {
        return {
          rootTarget: found.workspaceRoots,
          displayRoot: `@project:${found.projectId}`,
          activeProjectId: found.projectId,
          projects,
          workspaceRoots: found.workspaceRoots,
        };
      }
    }
  }

  const hostRoots = await queryHostWorkspaceRoots(mcpSrv);
  if (hostRoots.length > 0) {
    const matchedProj = matchProjectForPaths(projects, hostRoots);
    if (matchedProj) {
      return {
        rootTarget: matchedProj.workspaceRoots,
        displayRoot: `@project:${matchedProj.projectId}`,
        activeProjectId: matchedProj.projectId,
        projects,
        workspaceRoots: hostRoots,
      };
    }
    if (hostRoots.length === 1) {
      await saveLastCwd(hostRoots[0]);
      return {
        rootTarget: hostRoots[0],
        displayRoot: hostRoots[0],
        activeProjectId: "",
        projects,
        workspaceRoots: hostRoots,
      };
    }
    return {
      rootTarget: hostRoots,
      displayRoot: "@workspace",
      activeProjectId: "",
      projects,
      workspaceRoots: hostRoots,
    };
  }

  const cliOrEnv = parseCliFlag("--cwd") || process.env.MRD_DEFAULT_CWD;
  if (cliOrEnv && !isInternalPluginDir(cliOrEnv)) {
    const resolved = resolve(cliOrEnv);
    await saveLastCwd(resolved);
    const expanded = await expandDirectorySymlinkTargets(resolved);
    const matchedProj = matchProjectForPaths(projects, expanded);
    return {
      rootTarget: resolved,
      displayRoot: resolved,
      activeProjectId: matchedProj?.projectId ?? "",
      projects,
      workspaceRoots: [],
    };
  }

  const remembered = await loadLastCwd();
  if (remembered?.startsWith("@project:")) {
    const pid = remembered.slice("@project:".length);
    const found = projects.find((p) => p.projectId === pid);
    if (found) {
      return {
        rootTarget: found.workspaceRoots,
        displayRoot: `@project:${found.projectId}`,
        activeProjectId: found.projectId,
        projects,
        workspaceRoots: found.workspaceRoots,
      };
    }
  }
  if (remembered) {
    const expanded = await expandDirectorySymlinkTargets(remembered);
    const matchedProj = matchProjectForPaths(projects, expanded);
    if (matchedProj) {
      await saveLastCwd(`@project:${matchedProj.projectId}`);
      return {
        rootTarget: matchedProj.workspaceRoots,
        displayRoot: `@project:${matchedProj.projectId}`,
        activeProjectId: matchedProj.projectId,
        projects,
        workspaceRoots: matchedProj.workspaceRoots,
      };
    }
    return {
      rootTarget: remembered,
      displayRoot: remembered,
      activeProjectId: "",
      projects,
      workspaceRoots: [],
    };
  }

  if (projects.length > 0) {
    const first = projects[0];
    return {
      rootTarget: first.workspaceRoots,
      displayRoot: `@project:${first.projectId}`,
      activeProjectId: first.projectId,
      projects,
      workspaceRoots: first.workspaceRoots,
    };
  }

  const procCwd = process.cwd();
  if (!isInternalPluginDir(procCwd)) {
    const resolved = resolve(procCwd);
    return {
      rootTarget: resolved,
      displayRoot: resolved,
      activeProjectId: "",
      projects,
      workspaceRoots: [],
    };
  }

  return { rootTarget: [], displayRoot: "", activeProjectId: "", projects, workspaceRoots: [] };
}

const ScopeEnum = z.enum(["smart", "working", "unstaged", "staged", "head-1"]).default("smart");
const UUID_EXACT_RE = /^(?:agy:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractHostSessionId(args, extra) {
  if (typeof args?.sessionId === "string" && args.sessionId.trim()) {
    return args.sessionId.trim();
  }
  const meta = extra && typeof extra === "object" ? extra._meta : null;
  if (meta && typeof meta === "object") {
    for (const key of ["conversationId", "cascadeId", "sessionId", "trajectoryId"]) {
      const val = meta[key];
      if (typeof val === "string" && UUID_EXACT_RE.test(val.trim())) {
        return val.trim();
      }
    }
  }
  return "";
}

const DraftLineCommentSchema = z.object({
  id: z.string(),
  side: z.enum(["old", "new"]),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  body: z.string(),
  codeSnippet: z.string().optional(),
  fileHashAtCreation: z.string().optional(),
  createdAt: z.string(),
});

const FileProgressSchema = z.object({
  status: z.enum(["unread", "seen", "ignored"]),
  fileComment: z.string().optional(),
  lineComments: z.array(DraftLineCommentSchema),
});

const baseScanCacheMap = new Map();
const extraRepoPathsMap = new Map();
const recentExtraReposByTarget = new Map();

function rememberExtraReposForTarget(targetKey, paths) {
  if (!paths || paths.length === 0) return;
  let set = recentExtraReposByTarget.get(targetKey);
  if (!set) {
    set = new Set();
    recentExtraReposByTarget.set(targetKey, set);
  }
  for (const p of paths) {
    if (set.size >= 12) break;
    set.add(p);
  }
}

function makeScanCacheKey(rootTarget, scope, activeProjectId, allowExternalSessionRepos, extraRepoPaths = []) {
  return JSON.stringify({
    r: rootTarget,
    s: scope,
    p: activeProjectId || "",
    ext: Boolean(allowExternalSessionRepos),
    ep: extraRepoPaths,
  });
}

async function getExtraRepoPathsForTarget(
  rootTarget,
  activeProjectId = "",
  sessionHint = "",
  forceRefresh = false,
) {
  if (Array.isArray(rootTarget) && rootTarget.length === 0) return [];
  if (!rootTarget) return [];
  const effectiveSession = sessionHint || rememberedSessionId || "";
  const targetMemKey = JSON.stringify({ r: rootTarget, p: activeProjectId || "" });
  const extKey = JSON.stringify({
    r: rootTarget,
    p: activeProjectId || "",
    s: effectiveSession,
  });
  const hit = extraRepoPathsMap.get(extKey);
  if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
    const remembered = recentExtraReposByTarget.get(targetMemKey);
    return remembered ? [...new Set([...hit.paths, ...remembered])] : hit.paths;
  }
  const baseRepos = await discoverRepositories(rootTarget);
  const paths = await discoverSessionExternalRepoRoots({
    rootCwd: rootTarget,
    baseRepos,
    activeProjectId: activeProjectId || undefined,
    explicitSessionId: effectiveSession || undefined,
  });
  rememberExtraReposForTarget(targetMemKey, paths);
  extraRepoPathsMap.set(extKey, { expiresAt: Date.now() + 30_000, paths });
  const remembered = recentExtraReposByTarget.get(targetMemKey);
  return remembered ? [...new Set([...paths, ...remembered])] : paths;
}

async function getCachedOrLiveFiles(rootTarget, activeProjectId, scope) {
  const extraRepoPaths = await getExtraRepoPathsForTarget(rootTarget, activeProjectId);
  const key = makeScanCacheKey(rootTarget, scope, activeProjectId, true, extraRepoPaths);
  const hit = baseScanCacheMap.get(key);
  if (hit && Date.now() < hit.expiresAt) {
    return hit.files;
  }
  const snap = await scanMultiRepoSnapshot(rootTarget, { scope, extraRepoPaths });
  return snap.files;
}

async function buildScanState(
  cwdArg,
  scope = "smart",
  mcpSrv = null,
  sessionIdArg = "",
  allowExternalSessionRepos = true,
  forceRefresh = false,
) {
  const startMs = Date.now();
  if (forceRefresh) {
    invalidateRepoDiscoveryCache();
    invalidateVerificationCache();
    baseScanCacheMap.clear();
    extraRepoPathsMap.clear();
    hostRootsProbedAt = 0;
  }

  const trimmedSess = typeof sessionIdArg === "string" ? sessionIdArg.trim() : "";
  if (trimmedSess === "@auto") {
    rememberedSessionId = "";
  } else if (trimmedSess) {
    rememberedSessionId = trimmedSess;
  }
  const effectiveHintSession =
    trimmedSess === "@auto" ? "" : trimmedSess || rememberedSessionId || "";
  const [resolved, lang, verificationMode] = await Promise.all([
    resolveWorkspaceTarget(cwdArg, mcpSrv, allowExternalSessionRepos, effectiveHintSession),
    loadUiLocale(DATA_DIR),
    loadVerificationMode(DATA_DIR),
  ]);
  const { rootTarget, displayRoot, activeProjectId, projects, workspaceRoots } = resolved;
  if (Array.isArray(rootTarget) && rootTarget.length === 0) {
    return {
      lang,
      verificationMode,
      activeProjectId: "",
      projects,
      sessionId: rememberedSessionId || "default-session",
      sessionFileCount: 0,
      recentSessions: [],
      rootPath: "",
      workspaceRoots: [],
      scope,
      repos: [],
      repoVerifications: {},
      dirtyRepoCount: 0,
      files: [],
      generalComment: "",
      progress: {},
      draftCount: 0,
      hasLastSent: false,
      durationMs: 0,
      error:
        lang === "en"
          ? "No active workspace detected — select a Project above or enter a folder path."
          : "未检测到活动工作区，请在上方选择 Antigravity 项目或输入目录路径。",
    };
  }

  const extraRepoPaths = allowExternalSessionRepos
    ? await getExtraRepoPathsForTarget(
        rootTarget,
        activeProjectId,
        effectiveHintSession,
        forceRefresh,
      )
    : [];
  const cacheKey = `${makeScanCacheKey(
    rootTarget,
    scope,
    activeProjectId,
    allowExternalSessionRepos,
    extraRepoPaths,
  )}::vm=${verificationMode}`;

  let repos;
  let dirtyRepoCount;
  let rawVerifiedFiles;
  let repoVerifications;
  let scanError = null;

  const cachedBase = !forceRefresh ? baseScanCacheMap.get(cacheKey) : null;
  if (cachedBase && Date.now() < cachedBase.expiresAt) {
    repos = cachedBase.repos;
    dirtyRepoCount = cachedBase.dirtyRepoCount;
    rawVerifiedFiles = structuredClone(cachedBase.files);
    repoVerifications = cachedBase.repoVerifications;
  } else {
    const snap = await scanMultiRepoSnapshot(rootTarget, {
      scope,
      displayRoot,
      includeLinkedWorktrees: allowExternalSessionRepos,
      extraRepoPaths,
    });
    scanError = snap.error;
    const ver = await attachVerificationToSnapshot({
      dataDir: DATA_DIR,
      rootCwd: rootTarget,
      repos: snap.repos,
      files: snap.files,
      verificationMode,
    });
    repos = snap.repos;
    dirtyRepoCount = snap.dirtyRepoCount;
    rawVerifiedFiles = structuredClone(ver.files);
    repoVerifications = ver.repoVerifications;
    if (!scanError) {
      baseScanCacheMap.set(cacheKey, {
        expiresAt: Date.now() + 25_000,
        repos,
        dirtyRepoCount,
        files: ver.files,
        repoVerifications,
      });
    }
  }

  const [drafts, sess] = await Promise.all([
    loadWorkspaceDrafts(DATA_DIR, rootTarget),
    attachSessionAttribution({
      dataDir: DATA_DIR,
      rootCwd: rootTarget,
      repos,
      files: rawVerifiedFiles,
      activeProjectId: activeProjectId || undefined,
      explicitSessionId:
        trimmedSess === "@auto" ? undefined : trimmedSess || rememberedSessionId || undefined,
    }),
  ]);

  return {
    lang,
    verificationMode,
    activeProjectId,
    projects,
    sessionId: sess.sessionId,
    sessionFileCount: sess.sessionFileCount,
    recentSessions: sess.recentSessions,
    rootPath: displayRoot,
    workspaceRoots,
    scope,
    repos,
    repoVerifications,
    dirtyRepoCount,
    files: sess.files,
    generalComment: drafts.generalComment,
    progress: annotateDraftDrift(drafts, sess.files),
    draftCount: countDraftComments(drafts),
    hasLastSent: Boolean(drafts.lastSentBatch),
    durationMs: Date.now() - startMs,
    error: scanError,
  };
}

async function getAnnotatedFileHunks({
  rootCwd,
  pathKey,
  scope,
  forceLarge,
  includeLinkedWorktrees = true,
  extraRepoPaths,
}) {
  const [res, repos] = await Promise.all([
    getRepoFileHunks({
      rootCwd,
      pathKey,
      scope,
      forceLarge,
      includeLinkedWorktrees,
      extraRepoPaths,
    }),
    discoverRepositories(rootCwd, { includeLinkedWorktrees, extraRepoPaths }),
  ]);
  if (res.status === "ok" && res.hunks.length > 0) {
    const cov = await annotateHunksWithCoverage({
      dataDir: DATA_DIR,
      repos,
      pathKey,
      hunks: res.hunks,
    });
    return { ...res, hunks: cov.hunks, uncoveredLines: cov.uncoveredLines };
  }
  return { ...res, uncoveredLines: [] };
}

if (process.argv.includes("--stamp")) {
  const cwdRaw = parseCliFlag("--cwd") || process.env.MRD_DEFAULT_CWD || process.cwd();
  const rootCwd = resolve(cwdRaw);
  const fileArg = parseCliFlag("--file");
  const repoArg = parseCliFlag("--repo");
  const unitArg = parseCliFlag("--unit");
  const devArg = parseCliFlag("--device");
  const noteArg = parseCliFlag("--note");
  const scopeFlag = parseCliFlag("--scope") || "smart";
  const snap = await scanMultiRepoSnapshot(rootCwd, { scope: ScopeEnum.parse(scopeFlag) });
  const targetType = fileArg ? "file" : "repo";
  const matchedFile = fileArg
    ? snap.files.find((f) => f.pathKey === fileArg || f.path === fileArg)
    : null;
  const targetKey = matchedFile ? matchedFile.pathKey : fileArg || repoArg || ".";
  const validStatuses = new Set(["pass", "fail", "na", "none"]);

  if (unitArg && validStatuses.has(unitArg)) {
    await upsertVerificationStamp({
      dataDir: DATA_DIR,
      rootCwd,
      targetType,
      targetKey,
      kind: "unit",
      status: unitArg,
      fileHash: matchedFile?.fileHash,
      note: noteArg,
    });
  }
  if (devArg && validStatuses.has(devArg)) {
    await upsertVerificationStamp({
      dataDir: DATA_DIR,
      rootCwd,
      targetType,
      targetKey,
      kind: "device",
      status: devArg,
      fileHash: matchedFile?.fileHash,
      note: noteArg,
    });
  }
  console.log(`Stamped verification (${targetType}:${targetKey}) in ${DATA_DIR}`);
  process.exit(0);
}

if (process.argv.includes("--serve-web")) {
  const port = Number.parseInt(parseCliFlag("--port") || "4899", 10);
  const lockedRoot = resolve(parseCliFlag("--cwd") || process.env.MRD_DEFAULT_CWD || process.cwd());
  const lockedRootReal = await realpath(lockedRoot).catch(() => lockedRoot);
  const sessionToken = randomBytes(24).toString("hex");
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  const checkPinnedCwd = async (requestedCwd) => {
    if (!requestedCwd || requestedCwd === "@workspace") return lockedRoot;
    const candidate = resolve(requestedCwd);
    const candReal = await realpath(candidate).catch(() => null);
    if (
      candReal &&
      (candReal === lockedRootReal || candReal.startsWith(lockedRootReal + sep))
    ) {
      return candidate;
    }
    throw new Error("CWD outside initial --serve-web root is not permitted");
  };

  const verifyToken = (headerVal) => {
    if (typeof headerVal !== "string") return false;
    const a = Buffer.from(headerVal, "utf8");
    const b = Buffer.from(sessionToken, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const httpSrv = createHttpServer(async (req, res) => {
    try {
      const host = req.headers.host || "";
      if (!allowedHosts.has(host)) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Forbidden Host");
        return;
      }

      if (req.method === "GET" && (req.url === "/" || req.url?.startsWith("/?"))) {
        const rawHtml = await readFile(APP_HTML_PATH, "utf8");
        const injected = rawHtml.replace(
          "<script>",
          `<script>window.__MRD_STANDALONE__=true;window.__MRD_TOKEN__=${JSON.stringify(sessionToken)};`,
        );
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(injected);
        return;
      }

      if (req.method === "POST" && req.url?.startsWith("/api/")) {
        const origin = req.headers.origin || "";
        const ctype = req.headers["content-type"] || "";
        if (
          !allowedOrigins.has(origin) ||
          !ctype.startsWith("application/json") ||
          !verifyToken(req.headers["x-mrd-token"])
        ) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "CSRF or Origin validation failed" }));
          return;
        }

        const action = req.url.slice("/api/".length);
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > MAX_HTTP_BODY_BYTES) {
            res.writeHead(413, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Payload too large" }));
            return;
          }
          chunks.push(chunk);
        }
        const bodyStr = Buffer.concat(chunks).toString("utf8");
        const args = bodyStr ? JSON.parse(bodyStr) : {};
        const safeCwd = await checkPinnedCwd(args.cwd);
        const scope = ScopeEnum.parse(args.scope);

        let out;
        if (action === "app_scan") {
          out = await buildScanState(
            safeCwd,
            scope,
            null,
            typeof args.sessionId === "string" ? args.sessionId : "",
            false,
            Boolean(args.forceRefresh),
          );
        } else if (action === "app_hunks") {
          out = await getAnnotatedFileHunks({
            rootCwd: safeCwd,
            pathKey: String(args.pathKey || ""),
            scope,
            forceLarge: Boolean(args.forceLarge),
            includeLinkedWorktrees: false,
          });
        } else if (action === "app_set_lang") {
          const savedLang = await saveUiLocale(DATA_DIR, args.lang);
          out = { lang: savedLang };
        } else if (action === "app_set_vermode") {
          const savedMode = await saveVerificationMode(DATA_DIR, args.mode);
          baseScanCacheMap.clear();
          out = { mode: savedMode };
        } else if (action === "app_set_stamp") {
          const targetType = args.targetType === "repo" ? "repo" : "file";
          const kind = args.kind === "device" ? "device" : "unit";
          const status = ["pass", "fail", "na", "none"].includes(args.status)
            ? args.status
            : "none";
          await upsertVerificationStamp({
            dataDir: DATA_DIR,
            rootCwd: safeCwd,
            targetType,
            targetKey: String(args.targetKey || "."),
            kind,
            status,
            fileHash: typeof args.fileHash === "string" ? args.fileHash : undefined,
            note: typeof args.note === "string" ? args.note : undefined,
          });
          out = await buildScanState(
            safeCwd,
            scope,
            null,
            typeof args.sessionId === "string" ? args.sessionId : "",
            false,
            true,
          );
        } else if (action === "app_context") {
          out = await getRepoFileContext({
            rootCwd: safeCwd,
            pathKey: String(args.pathKey || ""),
            side: args.side === "old" ? "old" : "new",
            startLine: Number(args.startLine) || 1,
            endLine: Number(args.endLine) || 1,
            scope,
            includeLinkedWorktrees: false,
          });
        } else if (action === "app_save_draft") {
          const cur = await loadWorkspaceDrafts(DATA_DIR, safeCwd);
          const saved = await saveWorkspaceDrafts(DATA_DIR, safeCwd, {
            ...cur,
            generalComment: typeof args.generalComment === "string" ? args.generalComment : "",
            files: sanitizeFileProgressMap(args.files),
          });
          const snap = await scanMultiRepoSnapshot(safeCwd, {
            scope,
            includeLinkedWorktrees: false,
          });
          out = {
            generalComment: saved.generalComment,
            progress: annotateDraftDrift(saved, snap.files),
            draftCount: countDraftComments(saved),
            hasLastSent: Boolean(saved.lastSentBatch),
          };
        } else if (action === "app_build_prompt") {
          const [snap, drafts] = await Promise.all([
            scanMultiRepoSnapshot(safeCwd, { scope, includeLinkedWorktrees: false }),
            loadWorkspaceDrafts(DATA_DIR, safeCwd),
          ]);
          out = formatMultiRepoReviewPrompt({
            drafts,
            liveFiles: snap.files,
            includeViewedSummary: args.includeViewedSummary ?? true,
          });
          if (args.markAsSent && out.prompt) {
            await archiveAndClearSentDrafts(DATA_DIR, safeCwd, out.prompt, drafts);
          }
        } else if (action === "app_restore_last") {
          const restored = await restoreLastSentDrafts(DATA_DIR, safeCwd);
          const snap = await scanMultiRepoSnapshot(safeCwd, {
            scope,
            includeLinkedWorktrees: false,
          });
          out = {
            generalComment: restored.generalComment,
            progress: annotateDraftDrift(restored, snap.files),
            draftCount: countDraftComments(restored),
            hasLastSent: Boolean(restored.lastSentBatch),
          };
        } else if (action === "app_stage") {
          out = await stageMultiRepoFiles({
            rootCwd: safeCwd,
            pathKeys: Array.isArray(args.pathKeys) ? args.pathKeys.map(String) : [],
            includeLinkedWorktrees: false,
          });
        } else if (action === "app_discard") {
          out = await discardMultiRepoFile({
            rootCwd: safeCwd,
            pathKey: String(args.pathKey || ""),
            includeLinkedWorktrees: false,
          });
        } else if (action === "app_apply_hunk") {
          out = await applyMultiRepoHunk({
            rootCwd: safeCwd,
            pathKey: String(args.pathKey || ""),
            mode:
              args.mode === "unstage"
                ? "unstage"
                : args.mode === "discard"
                  ? "discard"
                  : "stage",
            hunkIndex: Number(args.hunkIndex ?? 0),
            ...(typeof args.oldStart === "number" ? { oldStart: args.oldStart } : {}),
            ...(typeof args.newStart === "number" ? { newStart: args.newStart } : {}),
            includeLinkedWorktrees: false,
          });
        } else {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out));
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });
  httpSrv.listen(port, "127.0.0.1", () => {
    console.log(`Multi-Repo Diff Web Reviewer listening on http://127.0.0.1:${port} (root: ${lockedRoot})`);
  });
} else {
  const server = new McpServer({
    name: "multi-repo-diff",
    version: "0.1.0",
  });

  registerAppResource(
    server,
    "Multi-Repo Diff Review UI",
    APP_URI,
    {
      description: "Interactive side-by-side and unified diff reviewer across multi-repo workspaces, symlinks, and Git worktrees.",
      _meta: {
        ui: { prefersBorder: false },
      },
    },
    async () => {
      const html = await readFile(APP_HTML_PATH, "utf8");
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    "open_multi_repo_diff",
    {
      title: "Multi-Repo Diff",
      description:
        "Open the interactive Multi-Repo Diff Review pane to inspect changes across active workspace roots, multi-repo/symlink directories, or Git worktrees, leave line-by-line comments, and batch-send feedback.",
      inputSchema: {
        cwd: z
          .string()
          .optional()
          .describe("Optional workspace folder path; omit to automatically scan all active workspace roots."),
        scope: ScopeEnum.optional().describe(
          "Diff scope: smart (branch + uncommitted), working, unstaged, staged, or head-1.",
        ),
        sessionId: z
          .string()
          .optional()
          .describe("Optional active conversation/session ID to scope 'Current Session' changes."),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ["model", "app"],
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "Multi-Repo Diff", hideFloatingComposer: true },
            { type: "global", title: "Multi-Repo Diff" },
          ],
        },
      },
    },
    async (args, extra) => {
      const state = await buildScanState(
        args?.cwd,
        args?.scope ?? "smart",
        server,
        extractHostSessionId(args, extra),
      );
      const summaryLines = [
        `Scanned ${state.repos.length} repository(ies) under ${state.rootPath || "(none)"} (${state.durationMs}ms).`,
        `Current session files: ${state.sessionFileCount}, total dirty files: ${state.files.length} across ${state.dirtyRepoCount} repo(s), pending comments: ${state.draftCount}.`,
      ];
      return {
        content: [{ type: "text", text: summaryLines.join("\n") }],
        structuredContent: state,
      };
    },
  );

  server.registerTool(
    "list_multi_repo_changes",
    {
      title: "List Multi-Repo Changes",
      description: "Scan active workspace roots or a symlinked multi-repo directory and return all dirty repositories, branches, changed files, and pending review comment counts.",
      inputSchema: {
        cwd: z.string().optional(),
        scope: ScopeEnum.optional(),
        sessionId: z.string().optional(),
      },
    },
    async (args, extra) => {
      const state = await buildScanState(
        args?.cwd,
        args?.scope ?? "smart",
        server,
        extractHostSessionId(args, extra),
      );
      return {
        content: [{ type: "text", text: JSON.stringify(state, null, 2) }],
      };
    },
  );

  server.registerTool(
    "export_review_prompt",
    {
      title: "Export Pending Diff Review Comments",
      description: "Format and retrieve all pending inline line comments saved by the user in Multi-Repo Diff Review so the coding agent (Antigravity, Cursor, or Codex) can address them.",
      inputSchema: {
        cwd: z.string().optional(),
        scope: ScopeEnum.optional(),
        markAsSent: z.boolean().optional().default(false),
      },
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args?.cwd, server);
      const scope = args?.scope ?? "smart";
      const [liveFiles, drafts] = await Promise.all([
        getCachedOrLiveFiles(rootTarget, activeProjectId, scope),
        loadWorkspaceDrafts(DATA_DIR, rootTarget),
      ]);
      const built = formatMultiRepoReviewPrompt({
        drafts,
        liveFiles,
        includeViewedSummary: true,
      });
      if (args?.markAsSent && built.prompt) {
        await archiveAndClearSentDrafts(DATA_DIR, rootTarget, built.prompt, drafts);
      }
      return {
        content: [
          {
            type: "text",
            text: built.prompt || "No pending inline review comments found for this workspace.",
          },
        ],
      };
    },
  );

  const APP_ONLY_META = { ui: { visibility: ["app"] } };

  server.registerTool(
    "app_scan",
    {
      inputSchema: {
        cwd: z.string().optional(),
        scope: ScopeEnum.optional(),
        sessionId: z.string().optional(),
        forceRefresh: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const state = await buildScanState(
        args?.cwd,
        args?.scope ?? "smart",
        server,
        extractHostSessionId(args, extra),
        true,
        Boolean(args?.forceRefresh),
      );
      return { content: [{ type: "text", text: "ok" }], structuredContent: state };
    },
  );

  server.registerTool(
    "app_hunks",
    {
      inputSchema: {
        cwd: z.string(),
        pathKey: z.string(),
        scope: ScopeEnum.optional(),
        forceLarge: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const extraRepoPaths = await getExtraRepoPathsForTarget(rootTarget, activeProjectId);
      const res = await getAnnotatedFileHunks({
        rootCwd: rootTarget,
        pathKey: args.pathKey,
        scope: args.scope ?? "smart",
        forceLarge: Boolean(args.forceLarge),
        extraRepoPaths,
      });
      return { content: [{ type: "text", text: res.status }], structuredContent: res };
    },
  );

  server.registerTool(
    "app_set_lang",
    {
      inputSchema: {
        lang: z.enum(["zh", "en"]),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const savedLang = await saveUiLocale(DATA_DIR, args.lang);
      return { content: [{ type: "text", text: savedLang }], structuredContent: { lang: savedLang } };
    },
  );

  server.registerTool(
    "app_set_vermode",
    {
      inputSchema: {
        mode: z.enum(["auto", "always", "off"]),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const savedMode = await saveVerificationMode(DATA_DIR, args.mode);
      baseScanCacheMap.clear();
      return { content: [{ type: "text", text: savedMode }], structuredContent: { mode: savedMode } };
    },
  );

  server.registerTool(
    "app_set_stamp",
    {
      inputSchema: {
        cwd: z.string().optional(),
        scope: ScopeEnum.optional(),
        sessionId: z.string().optional(),
        targetType: z.enum(["repo", "file"]),
        targetKey: z.string().min(1),
        kind: z.enum(["unit", "device"]),
        status: z.enum(["pass", "fail", "na", "none"]),
        fileHash: z.string().optional(),
        note: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args, extra) => {
      const { rootTarget } = await resolveWorkspaceTarget(args.cwd, server);
      await upsertVerificationStamp({
        dataDir: DATA_DIR,
        rootCwd: rootTarget,
        targetType: args.targetType,
        targetKey: args.targetKey,
        kind: args.kind,
        status: args.status,
        fileHash: args.fileHash,
        note: args.note,
      });
      const state = await buildScanState(
        args.cwd,
        args.scope ?? "smart",
        server,
        extractHostSessionId(args, extra),
        true,
        true,
      );
      return { content: [{ type: "text", text: "stamped" }], structuredContent: state };
    },
  );

  server.registerTool(
    "app_context",
    {
      inputSchema: {
        cwd: z.string(),
        pathKey: z.string(),
        side: z.enum(["old", "new"]),
        startLine: z.number().int().positive(),
        endLine: z.number().int().positive(),
        scope: ScopeEnum.optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const extraRepoPaths = await getExtraRepoPathsForTarget(rootTarget, activeProjectId);
      const res = await getRepoFileContext({
        rootCwd: rootTarget,
        pathKey: args.pathKey,
        side: args.side,
        startLine: args.startLine,
        endLine: args.endLine,
        scope: args.scope ?? "smart",
        extraRepoPaths,
      });
      return { content: [{ type: "text", text: res.status }], structuredContent: res };
    },
  );

  server.registerTool(
    "app_save_draft",
    {
      inputSchema: {
        cwd: z.string(),
        scope: ScopeEnum.optional(),
        generalComment: z.string(),
        files: z.record(z.string(), FileProgressSchema),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const cur = await loadWorkspaceDrafts(DATA_DIR, rootTarget);
      const saved = await saveWorkspaceDrafts(DATA_DIR, rootTarget, {
        ...cur,
        generalComment: args.generalComment,
        files: sanitizeFileProgressMap(args.files),
      });
      const liveFiles = await getCachedOrLiveFiles(
        rootTarget,
        activeProjectId,
        args.scope ?? "smart",
      );
      const out = {
        generalComment: saved.generalComment,
        progress: annotateDraftDrift(saved, liveFiles),
        draftCount: countDraftComments(saved),
        hasLastSent: Boolean(saved.lastSentBatch),
      };
      return { content: [{ type: "text", text: "saved" }], structuredContent: out };
    },
  );

  server.registerTool(
    "app_build_prompt",
    {
      inputSchema: {
        cwd: z.string(),
        scope: ScopeEnum.optional(),
        includeViewedSummary: z.boolean().optional(),
        markAsSent: z.boolean().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const [liveFiles, drafts] = await Promise.all([
        getCachedOrLiveFiles(rootTarget, activeProjectId, args.scope ?? "smart"),
        loadWorkspaceDrafts(DATA_DIR, rootTarget),
      ]);
      const built = formatMultiRepoReviewPrompt({
        drafts,
        liveFiles,
        includeViewedSummary: args.includeViewedSummary ?? true,
      });
      if (args.markAsSent && built.prompt) {
        await archiveAndClearSentDrafts(DATA_DIR, rootTarget, built.prompt, drafts);
      }
      return { content: [{ type: "text", text: "built" }], structuredContent: built };
    },
  );

  server.registerTool(
    "app_restore_last",
    {
      inputSchema: { cwd: z.string(), scope: ScopeEnum.optional() },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const restored = await restoreLastSentDrafts(DATA_DIR, rootTarget);
      const liveFiles = await getCachedOrLiveFiles(
        rootTarget,
        activeProjectId,
        args.scope ?? "smart",
      );
      const out = {
        generalComment: restored.generalComment,
        progress: annotateDraftDrift(restored, liveFiles),
        draftCount: countDraftComments(restored),
        hasLastSent: Boolean(restored.lastSentBatch),
      };
      return { content: [{ type: "text", text: "restored" }], structuredContent: out };
    },
  );

  server.registerTool(
    "app_stage",
    {
      inputSchema: { cwd: z.string(), pathKeys: z.array(z.string()) },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const extraRepoPaths = await getExtraRepoPathsForTarget(rootTarget, activeProjectId);
      baseScanCacheMap.clear();
      invalidateRepoDiscoveryCache();
      const res = await stageMultiRepoFiles({
        rootCwd: rootTarget,
        pathKeys: args.pathKeys,
        extraRepoPaths,
      });
      return { content: [{ type: "text", text: "staged" }], structuredContent: res };
    },
  );

  server.registerTool(
    "app_discard",
    {
      inputSchema: { cwd: z.string(), pathKey: z.string() },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const extraRepoPaths = await getExtraRepoPathsForTarget(rootTarget, activeProjectId);
      baseScanCacheMap.clear();
      invalidateRepoDiscoveryCache();
      const res = await discardMultiRepoFile({
        rootCwd: rootTarget,
        pathKey: args.pathKey,
        extraRepoPaths,
      });
      return { content: [{ type: "text", text: res.ok ? "discarded" : "failed" }], structuredContent: res };
    },
  );

  server.registerTool(
    "app_apply_hunk",
    {
      inputSchema: {
        cwd: z.string(),
        pathKey: z.string(),
        mode: z.enum(["stage", "unstage", "discard"]),
        hunkIndex: z.number().int().nonnegative(),
        oldStart: z.number().int().nonnegative().optional(),
        newStart: z.number().int().nonnegative().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const { rootTarget, activeProjectId } = await resolveWorkspaceTarget(args.cwd, server);
      const extraRepoPaths = await getExtraRepoPathsForTarget(rootTarget, activeProjectId);
      baseScanCacheMap.clear();
      invalidateRepoDiscoveryCache();
      const res = await applyMultiRepoHunk({
        rootCwd: rootTarget,
        pathKey: args.pathKey,
        mode: args.mode,
        hunkIndex: args.hunkIndex,
        oldStart: args.oldStart,
        newStart: args.newStart,
        extraRepoPaths,
      });
      return {
        content: [{ type: "text", text: res.ok ? "applied" : "failed" }],
        structuredContent: res,
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

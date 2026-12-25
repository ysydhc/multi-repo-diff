// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { computeWorkspaceKey } from "./drafts";
import { resolveSafeRealInside } from "./paths";
import type { RootTarget } from "./scanner";
import type {
  AgyProjectOption,
  DiscoveredRepo,
  RecentSessionOption,
  RepoDiffFile,
} from "./types";

export type SessionFilterMode = "session" | "all";

const SESSION_LEDGER_SCHEMA_VERSION = 10;

const UUID_BARE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Identify Paseo background/observer/scheduled helper agents that should never hijack
 * foreground coding session auto-detection or clutter the manual session picker.
 */
export function isNoisePaseoAgent(agentRaw: unknown): boolean {
  if (!agentRaw || typeof agentRaw !== "object") return true;
  const a = agentRaw as Record<string, unknown>;
  if (a.background === true) return true;
  const title = typeof a.title === "string" ? a.title.trim() : "";
  if (title.startsWith("观测台分析") || title.startsWith("[btw]")) return true;
  const labels =
    a.labels && typeof a.labels === "object" ? (a.labels as Record<string, unknown>) : null;
  if (labels) {
    for (const [rawKey, rawVal] of Object.entries(labels)) {
      const k = rawKey.replace(/^['"]+|['"]+$/g, "");
      if (
        (k === "observatory.role" ||
          k === "observatory.job" ||
          k === "btw" ||
          k === "paseo.schedule-id" ||
          k === "paseo.schedule-run") &&
        Boolean(rawVal)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolve all candidate Antigravity brain directories (both Paseo/CLI `~/.gemini/antigravity-cli/brain`
 * and Desktop IDE `~/.gemini/antigravity/brain`), unless overridden by `explicitDir` or `MRD_TRANSCRIPT_DIR`.
 */
export function resolveBrainDirs(explicitDir?: string): string[] {
  if (explicitDir && explicitDir.trim()) {
    return [resolve(explicitDir.trim())];
  }
  const envRaw = process.env.MRD_TRANSCRIPT_DIR?.trim();
  if (envRaw) {
    const parts = envRaw
      .split(delimiter)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => resolve(s));
    if (parts.length > 0) return [...new Set(parts)];
  }
  const home = homedir();
  const candidates = [
    join(home, ".gemini", "antigravity-cli", "brain"),
    join(home, ".gemini", "antigravity", "brain"),
  ];
  const existing = candidates.filter((d) => existsSync(d));
  return existing.length > 0 ? existing : [candidates[1]!];
}

function unwrapPaseoPluginSessionString(raw: string): string | null {
  const s = raw.trim();
  if (!s.startsWith("plugin:")) return null;
  try {
    const parsed = JSON.parse(s.slice("plugin:".length)) as {
      data?: { sessionId?: unknown };
      sessionId?: unknown;
    };
    const inner = parsed?.data?.sessionId ?? parsed?.sessionId;
    if (typeof inner === "string" && inner.trim()) {
      return inner.trim().replace(/^agy:/i, "");
    }
  } catch {
    // ignore malformed plugin persistence envelope
  }
  return null;
}

/**
 * Extract the underlying Antigravity conversation ID (`agy:<uuid>`) from a Paseo agent snapshot
 * when the agent uses the `antigravity` ACP provider. Returns `null` for non-Antigravity agents.
 */
export function extractAgySessionFromPaseoAgent(agentRaw: unknown): string | null {
  if (!agentRaw || typeof agentRaw !== "object") return null;
  const a = agentRaw as Record<string, unknown>;
  const runtimeInfo =
    a.runtimeInfo && typeof a.runtimeInfo === "object"
      ? (a.runtimeInfo as Record<string, unknown>)
      : null;
  const persistence =
    a.persistence && typeof a.persistence === "object"
      ? (a.persistence as Record<string, unknown>)
      : null;
  const meta =
    persistence?.metadata && typeof persistence.metadata === "object"
      ? (persistence.metadata as Record<string, unknown>)
      : null;
  const ppp =
    meta?.pluginProviderPersistence && typeof meta.pluginProviderPersistence === "object"
      ? (meta.pluginProviderPersistence as Record<string, unknown>)
      : null;
  const pppData =
    ppp?.data && typeof ppp.data === "object" ? (ppp.data as Record<string, unknown>) : null;

  const providerHint = String(
    a.provider ?? runtimeInfo?.provider ?? persistence?.provider ?? "",
  ).toLowerCase();

  for (const cand of [pppData?.sessionId, runtimeInfo?.sessionId, persistence?.sessionId]) {
    if (typeof cand !== "string" || !cand.trim()) continue;
    const unwrapped = unwrapPaseoPluginSessionString(cand);
    if (unwrapped) return `agy:${unwrapped}`;
    const trimmed = cand.trim().replace(/^agy:/i, "");
    if (providerHint.startsWith("antigravity") && UUID_BARE_RE.test(trimmed)) {
      return `agy:${trimmed}`;
    }
  }
  return null;
}

function normalizeExplicitSessionInput(raw: string | undefined): {
  hasExplicit: boolean;
  canonicalExplicit: string;
  agyBareId: string | undefined;
  isPaseoNonAgy: boolean;
} {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || trimmed === "@auto") {
    return {
      hasExplicit: false,
      canonicalExplicit: "",
      agyBareId: undefined,
      isPaseoNonAgy: false,
    };
  }
  const fromPlugin = unwrapPaseoPluginSessionString(trimmed);
  if (fromPlugin) {
    return {
      hasExplicit: true,
      canonicalExplicit: `agy:${fromPlugin}`,
      agyBareId: fromPlugin,
      isPaseoNonAgy: false,
    };
  }
  if (trimmed.startsWith("paseo:")) {
    return {
      hasExplicit: true,
      canonicalExplicit: trimmed,
      agyBareId: undefined,
      isPaseoNonAgy: true,
    };
  }
  const bare = trimmed.replace(/^agy:/i, "");
  const canonical =
    trimmed.startsWith("agy:") || UUID_BARE_RE.test(bare) ? `agy:${bare}` : trimmed;
  return {
    hasExplicit: true,
    canonicalExplicit: canonical,
    agyBareId: bare || undefined,
    isPaseoNonAgy: false,
  };
}

export interface SessionLedgerFile {
  schemaVersion?: number;
  sessionId: string;
  workspaceKey: string;
  createdAt: string;
  updatedAt: string;
  /** File hashes that were already dirty BEFORE this session touched anything. */
  baselineHashes: Record<string, string>;
  /** Transient pre-turn hashes for exact hook-based turn diffing (e.g. Paseo). */
  preTurnHashes?: Record<string, string>;
  /** Explicitly attributed pathKeys for this session. */
  touchedPathKeys: string[];
}

export interface RawTranscriptAutoRun {
  kind: "unit" | "device";
  status: "pass" | "fail";
  atMs: number;
  rawTargetPath: string;
  pathPrefix: string;
  sourceLabel: string;
}

export interface TranscriptAutoVerificationRun {
  kind: "unit" | "device";
  status: "pass" | "fail";
  atMs: number;
  targetRealPath: string;
  pathPrefix: string;
  sourceLabel: string;
}

export interface ExternalSessionEvidenceInput {
  sessionId: string;
  title: string;
  startedAtMs?: number;
  lastActiveMs: number;
  workspacePaths?: string[];
  editedFilePaths?: string[];
  worktrees?: Array<{ worktreePath: string; branchName?: string }>;
  shellCommands?: Array<{
    command: string;
    cwd?: string;
    atMs?: number;
    durationMs?: number;
  }>;
}

interface ParsedTranscriptEvidence {
  sessionId: string;
  projectId: string;
  title: string;
  startedAtMs: number;
  lastActiveMs: number;
  workspacePaths: string[];
  touchedRealPaths: Set<string>;
  commandWindows: Array<{ startMs: number; endMs: number }>;
  autoRuns: RawTranscriptAutoRun[];
  /** Strictly tool-call arguments from mutating/execution tools (excludes read-only outputs & summaries). */
  mutationText: string;
}

interface AntigravitySummaryRow {
  projectId: string;
  title: string;
  updatedAtMs: number;
  workspacePaths: string[];
  childSubagentIds: string[];
}

async function decodeWorkspaceUrisJson(rawJson: unknown): Promise<string[]> {
  if (typeof rawJson !== "string" || !rawJson.trim()) return [];
  try {
    const arr = JSON.parse(rawJson);
    if (!Array.isArray(arr)) return [];
    const paths = new Set<string>();
    for (const u of arr) {
      if (typeof u === "string" && u.startsWith("file://")) {
        try {
          const lex = resolve(fileURLToPath(u));
          paths.add(lex);
          const rp = await realpath(lex).catch(() => null);
          if (rp) paths.add(rp);
        } catch {
          // ignore malformed URI
        }
      }
    }
    return [...paths];
  } catch {
    return [];
  }
}

function decodeLexicalWorkspaceUris(rawJson: unknown): string[] {
  if (typeof rawJson !== "string" || !rawJson.trim()) return [];
  try {
    const arr = JSON.parse(rawJson);
    if (!Array.isArray(arr)) return [];
    const out: string[] = [];
    for (const u of arr) {
      if (typeof u === "string" && u.startsWith("file://")) {
        try {
          const p = resolve(fileURLToPath(u));
          if (existsSync(p) && !out.includes(p)) out.push(p);
        } catch {
          // ignore malformed URI
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

const cachedProjectsByDb = new Map<string, { expiresAt: number; projects: AgyProjectOption[] }>();
const projectNameByPidCache = new Map<string, string>();

async function listAntigravityProjectsFromSingleDb(brainDir: string): Promise<AgyProjectOption[]> {
  const dbPath = join(dirname(brainDir), "conversation_summaries.db");
  try {
    await stat(dbPath);
  } catch {
    return [];
  }

  const cached = cachedProjectsByDb.get(dbPath);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.projects;
  }

  let db: {
    prepare: (sql: string) => { all: (...params: unknown[]) => Array<Record<string, unknown>> };
    close: () => void;
  } | null = null;

  try {
    const sqliteMod = (await import("node:sqlite").catch(() => null)) as {
      DatabaseSync?: new (
        p: string,
        opts?: { open?: boolean; readOnly?: boolean },
      ) => NonNullable<typeof db>;
    } | null;
    if (!sqliteMod?.DatabaseSync) return [];

    db = new sqliteMod.DatabaseSync(dbPath, { open: true, readOnly: true });
    let rows: Array<Record<string, unknown>> = [];
    try {
      rows = db
        .prepare(
          `SELECT conversation_id, project_id, last_modified_time, workspace_uris
           FROM conversation_summaries
           WHERE parent_conversation_id = '' AND killed = 0
             AND project_id != '' AND project_id != 'default-cli-project'
           ORDER BY last_modified_time DESC
           LIMIT 160`,
        )
        .all();
    } catch {
      rows = db
        .prepare(
          `SELECT '' AS conversation_id, project_id, last_modified_time, workspace_uris
           FROM conversation_summaries
           WHERE parent_conversation_id = '' AND killed = 0
             AND project_id != '' AND project_id != 'default-cli-project'
           ORDER BY last_modified_time DESC
           LIMIT 160`,
        )
        .all();
    }

    const byProject = new Map<
      string,
      { name: string; workspaceRoots: string[]; updatedAt: string; sampleCid: string }
    >();
    for (const r of rows) {
      const pid = typeof r.project_id === "string" ? r.project_id.trim() : "";
      if (!pid) continue;
      const cid = typeof r.conversation_id === "string" ? r.conversation_id.trim() : "";
      const cachedName = projectNameByPidCache.get(pid) ?? "";
      const uris = decodeLexicalWorkspaceUris(r.workspace_uris);
      const tStr =
        typeof r.last_modified_time === "string"
          ? new Date(r.last_modified_time).toISOString()
          : new Date().toISOString();

      const existing = byProject.get(pid);
      if (!existing) {
        byProject.set(pid, {
          name: cachedName,
          workspaceRoots: uris,
          updatedAt: tStr,
          sampleCid: cid,
        });
      } else {
        if (existing.workspaceRoots.length === 0 && uris.length > 0) {
          existing.workspaceRoots = uris;
        }
        if (!existing.sampleCid && cid) existing.sampleCid = cid;
      }
    }

    const missingEntries = [...byProject.entries()].filter(([, info]) => !info.name && info.sampleCid);
    if (missingEntries.length > 0) {
      let resolvedViaMatch = false;
      try {
        const matchStmt = db.prepare(
          `SELECT project FROM conversations_fts
           WHERE conversations_fts MATCH ? AND conversation_id = ? AND project != ''
           LIMIT 1`,
        );
        for (const [pid, info] of missingEntries) {
          const safeToken = `"${info.sampleCid.replaceAll('"', "")}"`;
          const found = matchStmt.all(safeToken, info.sampleCid)[0];
          const pname = typeof found?.project === "string" ? found.project.trim() : "";
          if (pname) {
            info.name = pname;
            projectNameByPidCache.set(pid, pname);
            resolvedViaMatch = true;
          }
        }
      } catch {
        // conversations_fts is optional or non-FTS in synthetic unit-test SQLite DBs
      }

      if (!resolvedViaMatch) {
        try {
          const sampleToPid = new Map(missingEntries.map(([pid, info]) => [info.sampleCid, pid]));
          const ftsRows = db
            .prepare(`SELECT conversation_id, project FROM conversations_fts WHERE project != ''`)
            .all();
          for (const fr of ftsRows) {
            const cid = typeof fr.conversation_id === "string" ? fr.conversation_id.trim() : "";
            const pname = typeof fr.project === "string" ? fr.project.trim() : "";
            const pid = sampleToPid.get(cid);
            if (pid && pname && !projectNameByPidCache.has(pid)) {
              projectNameByPidCache.set(pid, pname);
              const entry = byProject.get(pid);
              if (entry && !entry.name) entry.name = pname;
            }
          }
        } catch {
          // ignore if conversations_fts does not exist
        }
      }
    }

    const out: AgyProjectOption[] = [];
    for (const [projectId, info] of byProject) {
      if (info.workspaceRoots.length === 0) continue;
      const fallbackName = basename(info.workspaceRoots[0]!) || projectId.slice(0, 8);
      const finalName = info.name || fallbackName;
      projectNameByPidCache.set(projectId, finalName);
      out.push({
        projectId,
        name: finalName,
        workspaceRoots: info.workspaceRoots,
        folderCount: info.workspaceRoots.length,
        updatedAt: info.updatedAt,
      });
    }

    cachedProjectsByDb.set(dbPath, { expiresAt: Date.now() + 30_000, projects: out });
    return out;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

/** List user projects bound to multi-repo/workspace folders across Antigravity & Antigravity CLI DBs. */
export async function listAntigravityProjects(options?: {
  transcriptRootDir?: string;
}): Promise<AgyProjectOption[]> {
  const brainDirs = resolveBrainDirs(options?.transcriptRootDir);
  const perDir = await Promise.all(brainDirs.map((d) => listAntigravityProjectsFromSingleDb(d)));
  const merged = new Map<string, AgyProjectOption>();
  for (const list of perDir) {
    for (const proj of list) {
      const prev = merged.get(proj.projectId);
      if (!prev) {
        merged.set(proj.projectId, {
          ...proj,
          workspaceRoots: [...proj.workspaceRoots],
        });
      } else {
        const unionRoots = [...new Set([...prev.workspaceRoots, ...proj.workspaceRoots])];
        const newerAt = proj.updatedAt > prev.updatedAt ? proj.updatedAt : prev.updatedAt;
        merged.set(proj.projectId, {
          projectId: proj.projectId,
          name: prev.name || proj.name,
          workspaceRoots: unionRoots,
          folderCount: unionRoots.length,
          updatedAt: newerAt,
        });
      }
    }
  }
  return [...merged.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function resolveAntigravityProjectIdForSession(
  sessionId: string | undefined,
  options?: { transcriptRootDir?: string },
): Promise<string> {
  const norm = normalizeExplicitSessionInput(sessionId);
  if (!norm.agyBareId) return "";
  const brainDirs = resolveBrainDirs(options?.transcriptRootDir);
  for (const brainDir of brainDirs) {
    const map = await loadAntigravitySummariesMap(brainDir, 60, norm.agyBareId);
    const pid = map?.get(norm.agyBareId)?.projectId ?? "";
    if (pid) return pid;
  }
  return "";
}

const cachedSummariesByDb = new Map<
  string,
  {
    expiresAt: number;
    map: Map<string, AntigravitySummaryRow>;
  }
>();

async function loadAntigravitySummariesMap(
  brainDir: string,
  limit = 60,
  extraConvId?: string,
): Promise<Map<string, AntigravitySummaryRow> | null> {
  const dbPath = join(dirname(brainDir), "conversation_summaries.db");
  try {
    await stat(dbPath);
  } catch {
    return null;
  }

  const cacheKey = `${dbPath}:${limit}`;
  const cachedSum = cachedSummariesByDb.get(cacheKey);
  if (
    cachedSum &&
    Date.now() < cachedSum.expiresAt &&
    (!extraConvId || cachedSum.map.has(extraConvId))
  ) {
    return cachedSum.map;
  }

  let db: {
    prepare: (sql: string) => { all: (...params: unknown[]) => Array<Record<string, unknown>> };
    close: () => void;
  } | null = null;

  try {
    const sqliteMod = (await import("node:sqlite").catch(() => null)) as {
      DatabaseSync?: new (
        p: string,
        opts?: { open?: boolean; readOnly?: boolean },
      ) => NonNullable<typeof db>;
    } | null;
    if (!sqliteMod?.DatabaseSync) return null;

    db = new sqliteMod.DatabaseSync(dbPath, { open: true, readOnly: true });
    let rows: Array<Record<string, unknown>> = [];
    try {
      rows = db
        .prepare(
          `SELECT conversation_id, title, last_modified_time, workspace_uris, project_id
           FROM conversation_summaries
           WHERE parent_conversation_id = '' AND killed = 0
           ORDER BY last_modified_time DESC
           LIMIT ?`,
        )
        .all(limit);
    } catch {
      rows = db
        .prepare(
          `SELECT conversation_id, title, last_modified_time, workspace_uris, '' AS project_id
           FROM conversation_summaries
           WHERE parent_conversation_id = '' AND killed = 0
           ORDER BY last_modified_time DESC
           LIMIT ?`,
        )
        .all(limit);
    }

    if (extraConvId && !rows.some((r) => r.conversation_id === extraConvId)) {
      try {
        const single = db
          .prepare(
            `SELECT conversation_id, title, last_modified_time, workspace_uris, project_id
             FROM conversation_summaries
             WHERE conversation_id = ?
             LIMIT 1`,
          )
          .all(extraConvId);
        rows.push(...single);
      } catch {
        // ignore optional column mismatch in synthetic test DBs
      }
    }

    const map = new Map<string, AntigravitySummaryRow>();
    const ids: string[] = [];
    for (const r of rows) {
      const cid = typeof r.conversation_id === "string" ? r.conversation_id : "";
      if (!cid) continue;
      ids.push(cid);
      const tMs =
        typeof r.last_modified_time === "string" ? Date.parse(r.last_modified_time) : NaN;
      map.set(cid, {
        projectId: typeof r.project_id === "string" ? r.project_id.trim() : "",
        title: typeof r.title === "string" ? r.title.trim() : "",
        updatedAtMs: Number.isFinite(tMs) ? tMs : 0,
        workspacePaths: await decodeWorkspaceUrisJson(r.workspace_uris),
        childSubagentIds: [],
      });
    }

    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(",");
      const childRows = db
        .prepare(
          `WITH RECURSIVE descendants(cid, root_id, depth) AS (
             SELECT conversation_id, parent_id, 1
             FROM conversation_parents
             WHERE parent_id IN (${placeholders})
             UNION ALL
             SELECT cp.conversation_id, d.root_id, d.depth + 1
             FROM conversation_parents cp
             JOIN descendants d ON cp.parent_id = d.cid
             WHERE d.depth < 4
           )
           SELECT cid, root_id FROM descendants`,
        )
        .all(...ids);
      for (const cr of childRows) {
        const rootId = typeof cr.root_id === "string" ? cr.root_id : "";
        const childId = typeof cr.cid === "string" ? cr.cid : "";
        const entry = map.get(rootId);
        if (entry && childId) {
          entry.childSubagentIds.push(childId);
        }
      }
    }
    cachedSummariesByDb.set(cacheKey, { expiresAt: Date.now() + 10_000, map });
    return map;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close error
    }
  }
}

const FILE_EDIT_TOOLS = new Set([
  "write_file",
  "edit_file",
  "replace_file_content",
  "multi_replace_file_content",
  "create_file",
  "delete_file",
]);

const CMD_EXEC_TOOLS = new Set(["run_command", "call_mcp_tool"]);

function sanitizeSessionKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 20);
}

function isUnsafeKey(k: string): boolean {
  return !k || k === "__proto__" || k === "constructor" || k === "prototype";
}

function cleanHashRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isUnsafeKey(k) && typeof v === "string") out[k] = v;
  }
  return out;
}

const sessionLocks = new Map<string, Promise<unknown>>();

async function withSessionLock<T>(lockDir: string, fn: () => Promise<T>): Promise<T> {
  const prev = sessionLocks.get(lockDir) ?? Promise.resolve();
  const run = prev
    .catch(() => undefined)
    .then(async () => {
      await mkdir(join(lockDir, ".."), { recursive: true });
      const deadline = Date.now() + 8000;
      let acquired = false;
      while (!acquired) {
        try {
          await mkdir(lockDir);
          acquired = true;
        } catch {
          const st = await stat(lockDir).catch(() => null);
          if (st && Date.now() - st.mtimeMs > 30_000) {
            await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
            continue;
          }
          if (Date.now() > deadline) {
            throw new Error(`Timed out acquiring session lock: ${lockDir}`);
          }
          await new Promise((r) => setTimeout(r, 15));
        }
      }
      try {
        return await fn();
      } finally {
        if (acquired) {
          await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    });
  sessionLocks.set(lockDir, run);
  try {
    return await run;
  } finally {
    if (sessionLocks.get(lockDir) === run) sessionLocks.delete(lockDir);
  }
}

function unwrapJsonArgString(val: unknown): string | null {
  if (typeof val !== "string" || !val.trim()) return null;
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      return typeof parsed === "string" ? parsed : trimmed;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

async function normalizeCandidatePath(rawPath: string): Promise<string> {
  const abs = resolve(rawPath);
  return realpath(abs).catch(() => abs);
}

function extractCleanPromptTitle(rawContent: string): string {
  // 1. If compacted (<CONTEXT_SUMMARY>), prefer the original #1 request under `# User Requests`
  const summaryFirstReq = rawContent.match(
    /#\s*User Requests[\s\S]*?\n1\.\s+([^\r\n]+)/i,
  );
  if (summaryFirstReq?.[1]) {
    const cleanFirst = summaryFirstReq[1]
      .replace(/^\/(?:goal|plan|boost|teamwork|spec-copilot)\s*/i, "")
      .trim();
    if (cleanFirst && !/^\/[a-zA-Z0-9_-]+$/.test(cleanFirst)) {
      return cleanFirst.length > 36 ? `${cleanFirst.slice(0, 36)}…` : cleanFirst;
    }
  }

  // 2. Otherwise extract from `<USER_REQUEST>...</USER_REQUEST>` or raw prompt lines
  const reqMatches = [...rawContent.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
  const candidateBlock =
    reqMatches.length > 0 ? reqMatches.map((m) => m[1]).join("\n") : rawContent;

  const lines = candidateBlock
    .replace(/<[^>]+>/g, " ")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !s.startsWith("[Attachment:"));

  for (const line of lines) {
    if (/^\/[a-zA-Z0-9_-]+$/.test(line)) continue;
    const stripped = line.replace(/^\/(?:goal|plan|boost|teamwork|spec-copilot)\s+/i, "").trim();
    if (!stripped) continue;
    const collapsed = stripped.replace(/\s+/g, " ");
    return collapsed.length > 36 ? `${collapsed.slice(0, 36)}…` : collapsed;
  }
  return "";
}

const PURE_READONLY_SUBCMD_RE =
  /^(?:!\s*)?(?:echo\b|printf\b|pwd\b|ls\b|cat\b|head\b|tail\b|wc\b|stat\b|rg\b|grep\b|find\b|which\b|type\b|ps\b|lsof\b|du\b|df\b|file\b|otool\b|nm\b|strings\b|true\b|false\b|setopt\b|paseo\b|(?:\/Users\/\S+\/)?paseo\b|npm\s+(?:--prefix\s+\S+\s+)?(?:test\b|run\s+(?:test\S*|typecheck)\b)|node\s+(?:--\S+\s+)*--test\b|pytest\b|go\s+test\b|cargo\s+test\b|git\s+(?:-[^\s]+\s+(?:"[^"]*"|'[^']*'|\S+)\s+)*(?:status|log|diff|show|fetch|cherry|branch\s+(?:-[vVaArl]+|--list|--show-current)|worktree\s+list|rev-parse|merge-base|rev-list|ls-files|ls-remote|ls-tree|cat-file|for-each-ref|show-ref|symbolic-ref|name-rev|shortlog|blame|check-ignore|var|config\s+--get|remote|describe)\b)/;

const LITERAL_TMP_WRITE_RE =
  /\bopen\s*\(\s*['"](?:\/private)?\/tmp\/[^'"]*['"]\s*,\s*['"][wa+][^'"]*['"][^)]*\)|Path\s*\(\s*['"](?:\/private)?\/tmp\/[^'"]*['"]\s*\)\s*\.\s*(?:write_text|write_bytes)\b|\b(?:writeFile|writeFileSync|appendFile|appendFileSync)\s*\(\s*['"](?:\/private)?\/tmp\/[^'"]*['"]/g;

const INLINE_MUTATION_API_RE =
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|rename|renameSync|unlink|unlinkSync|rmSync|mkdir|mkdirSync|execSync|execFileSync|spawnSync|write_text|write_bytes|shutil\.|os\.(?:remove|replace|rename|unlink))\b|\bopen\s*\([^)]*,\s*['"][wa+]/;

const SCRIPT_GIT_MUTATION_RE =
  /\bgit\b[^\n]*(?:\bcheckout\b|\bswitch\b|\bcommit\b|\bmerge\b|\brebase\b|\bcherry-pick\b|\breset\b|\bclean\b|\bstash\b|\bapply\b|\bworktree\s+(?:add|remove|prune)\b)/;

function stripSafeTmpWrites(code: string): string {
  return code.replace(LITERAL_TMP_WRITE_RE, "");
}

function isReadOnlyShellSegment(seg: string): boolean {
  const s = seg.replace(/^!\s*/, "").trim();
  if (!s) return true;
  if (/(?:^|[^2>])>\s*(?!\/dev\/null\b)\S|\|\s*tee\b/.test(s)) return false;
  if (PURE_READONLY_SUBCMD_RE.test(s)) return true;
  if (/^curl\b/.test(s) && !/(?:^|\s)(?:-[a-zA-Z]*[oO]|--output\b|--remote-name\b)/.test(s)) {
    return true;
  }
  if (/^(?:node\s+-e|python3?\s+-c)\b/.test(s) && !INLINE_MUTATION_API_RE.test(stripSafeTmpWrites(s))) {
    return true;
  }
  return false;
}

const scriptReadOnlyCache = new Map<string, { mtimeMs: number; readOnly: boolean }>();

async function isDiagnosticScriptInvocationReadOnly(seg: string): Promise<boolean> {
  const s = seg.replace(/^!\s*/, "").trim();
  if (/(?:^|[^2>])>\s*(?!\/dev\/null\b)\S|\|\s*tee\b/.test(s)) return false;
  const m = s.match(
    /^(?:[A-Z0-9_]+=\S+\s+)*(?:python3?|node)\s+(?:-[A-Za-z0-9_-]+\s+)*("[^"]+\.(?:py|m?js|cjs)"|'[^']+\.(?:py|m?js|cjs)'|\S+\.(?:py|m?js|cjs))(?:\s+(.*))?$/,
  );
  if (!m?.[1]) return false;
  const scriptPath = unquoteShellToken(m[1]);
  const trailingArgs = (m[2] ?? "").trim();
  if (!isAbsolute(scriptPath)) return false;
  const normScript = scriptPath.replaceAll("\\", "/");
  const isScratchOrTmp =
    normScript.startsWith("/tmp/") ||
    normScript.startsWith("/private/tmp/") ||
    (normScript.includes("/.gemini/") && normScript.includes("/scratch/"));
  if (!isScratchOrTmp) return false;
  if (/(?:^|\s)(?:--fix\b|--write\b|--apply\b|--in-place\b|-i\b)/.test(trailingArgs)) {
    return false;
  }

  try {
    const st = await stat(scriptPath);
    if (!st.isFile() || st.size > 131_072) return false;
    const hit = scriptReadOnlyCache.get(scriptPath);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.readOnly;
    const raw = await readFile(scriptPath, "utf8");
    const sanitized = stripSafeTmpWrites(raw);
    const hasMutatingApi =
      /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|rename|renameSync|unlink|unlinkSync|rmSync|write_text|write_bytes|shutil\.|os\.(?:remove|replace|rename|unlink))\b|\bopen\s*\([^)]*,\s*['"][wa+]/.test(
        sanitized,
      ) || SCRIPT_GIT_MUTATION_RE.test(sanitized);
    const readOnly = !hasMutatingApi;
    if (scriptReadOnlyCache.size > 128) scriptReadOnlyCache.clear();
    scriptReadOnlyCache.set(scriptPath, { mtimeMs: st.mtimeMs, readOnly });
    return readOnly;
  } catch {
    return false;
  }
}

async function stripReadOnlySubcommands(cmdLine: string): Promise<string> {
  const parts = cmdLine
    .split(/&&|\|\||;|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const seg of parts) {
    if (isReadOnlyShellSegment(seg)) continue;
    if (await isDiagnosticScriptInvocationReadOnly(seg)) continue;
    kept.push(seg);
  }
  return kept.join("\n");
}

function unquoteShellToken(raw: string | undefined): string {
  if (!raw) return "";
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1).trim();
  }
  return t;
}

const NON_EXEC_TEST_FLAGS_RE = /(?:^|\s)(?:--list|--help|-h|--dry-run|compileOnly)(?:\s|$)/;
const INLINE_SCRIPT_EVAL_RE = /^(?:[A-Z0-9_]+=\S+\s+)*(?:node\s+-e\b|python3?\s+-c\b|echo\b|printf\b|grep\b|rg\b|cat\b|ls\b|find\b|git\b)/;

function parseAutoVerificationCommand(
  cmdLine: string,
): { kind: "unit"; rawTargetPath: string; pathPrefix: string; label: string } | null {
  const segments = cmdLine
    .split(/&&|;|\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  let currentCd = "";
  let matched: { kind: "unit"; rawTargetPath: string; pathPrefix: string; label: string } | null =
    null;

  for (const seg of segments) {
    const cdMatch = seg.match(/^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))$/);
    if (cdMatch) {
      currentCd = cdMatch[1] || cdMatch[2] || cdMatch[3] || "";
      continue;
    }
    if (INLINE_SCRIPT_EVAL_RE.test(seg) || NON_EXEC_TEST_FLAGS_RE.test(seg)) {
      continue;
    }

    // 1. npm test / npm --prefix <dir> test / npm run test*
    const npmM = seg.match(
      /^(?:[A-Z0-9_]+=\S+\s+)*npm\s+(?:--prefix\s+("[^"]+"|'[^']+'|\S+)\s+)?(?:test\b|run\s+test(?::[A-Za-z0-9_-]+)?\b)/,
    );
    if (npmM) {
      matched = {
        kind: "unit",
        rawTargetPath: unquoteShellToken(npmM[1]) || currentCd,
        pathPrefix: "",
        label: "npm test",
      };
      continue;
    }

    // 2. pnpm / yarn / bun test
    const pmM = seg.match(
      /^(?:[A-Z0-9_]+=\S+\s+)*(pnpm|yarn|bun)\s+(?:(?:--cwd|-C|--dir)\s+("[^"]+"|'[^']+'|\S+)\s+)?(?:run\s+)?test\b/,
    );
    if (pmM) {
      matched = {
        kind: "unit",
        rawTargetPath: unquoteShellToken(pmM[2]) || currentCd,
        pathPrefix: "",
        label: `${pmM[1]} test`,
      };
      continue;
    }

    // 3. node --test / npx vitest|jest
    const nodeM = seg.match(
      /^(?:[A-Z0-9_]+=\S+\s+)*node\s+(?:--[A-Za-z0-9_-]+(?:=\S+)?\s+)*--test(?:\s+("[^"]+"|'[^']+'|\S+))?/,
    );
    if (nodeM) {
      const argPath = unquoteShellToken(nodeM[1]);
      matched = {
        kind: "unit",
        rawTargetPath: argPath && isAbsolute(argPath) ? argPath : currentCd,
        pathPrefix: "",
        label: "node --test",
      };
      continue;
    }
    if (/^(?:[A-Z0-9_]+=\S+\s+)*npx\s+(?:vitest|jest)\b/.test(seg)) {
      matched = { kind: "unit", rawTargetPath: currentCd, pathPrefix: "", label: "vitest/jest" };
      continue;
    }

    // 4. pytest / python -m pytest|unittest
    const pyM = seg.match(
      /^(?:[A-Z0-9_]+=\S+\s+)*(?:(?:\S+\/)?pytest|python3?\s+-m\s+(?:pytest|unittest))\b(?:\s+(?:-\S+\s+)*("[^"]+"|'[^']+'|[^\s-]+))?/,
    );
    if (pyM) {
      const argPath = unquoteShellToken(pyM[1]);
      matched = {
        kind: "unit",
        rawTargetPath: argPath && isAbsolute(argPath) ? argPath : currentCd,
        pathPrefix: "",
        label: "pytest",
      };
      continue;
    }

    // 5. go test
    const goM = seg.match(/^(?:[A-Z0-9_]+=\S+\s+)*go\s+(?:-C\s+("[^"]+"|'[^']+'|\S+)\s+)?test\b(.*)$/);
    if (goM) {
      const goDir = unquoteShellToken(goM[1]) || currentCd;
      const rest = goM[2] ?? "";
      const pkgM = rest.match(/(?:^|\s)\.\/([A-Za-z0-9_./-]+?)(?:\/\.\.\.)?(?:\s|$)/);
      const pkgPrefix =
        pkgM?.[1] && pkgM[1] !== "..." ? `${pkgM[1].replace(/\/+$/, "")}/` : "";
      matched = { kind: "unit", rawTargetPath: goDir, pathPrefix: pkgPrefix, label: "go test" };
      continue;
    }

    // 6. cargo / swift / mvn test
    const csmM = seg.match(/^(?:[A-Z0-9_]+=\S+\s+)*(cargo|swift|mvn)\s+test\b/);
    if (csmM) {
      matched = {
        kind: "unit",
        rawTargetPath: currentCd,
        pathPrefix: "",
        label: `${csmM[1]} test`,
      };
      continue;
    }

    // 7. Gradle unit test (`./gradlew testDebugUnitTest` or `:module:testDebugUnitTest`)
    const grM = seg.match(/^(?:[A-Z0-9_]+=\S+\s+)*(?:(\S+)\/)?gradlew?\b(.*)$/);
    if (grM) {
      const grRest = grM[2] ?? "";
      if (/(?:^|\s|:)(?:test|test[A-Za-z0-9]*UnitTest|jvmTest|check)(?:\s|$)/.test(grRest)) {
        const pDirM = grRest.match(/(?:^|\s)(?:-p|--project-dir)\s+("[^"]+"|'[^']+'|\S+)/);
        const rawDir =
          unquoteShellToken(pDirM?.[1]) ||
          (grM[1] && grM[1] !== "." ? unquoteShellToken(grM[1]) : "") ||
          currentCd;
        const modMatches = [
          ...grRest.matchAll(/(?:^|\s):([A-Za-z0-9_-]+):(?:test[A-Za-z0-9]*|jvmTest|check)\b/g),
        ].map((m) => m[1]!);
        const uniqMods = [...new Set(modMatches)];
        matched = {
          kind: "unit",
          rawTargetPath: rawDir,
          pathPrefix: uniqMods.length === 1 ? `${uniqMods[0]}/` : "",
          label: "gradle test",
        };
        continue;
      }
    }

    // 8. xcodebuild test / ios-run-xctest.sh
    if (/^(?:[A-Z0-9_]+=\S+\s+)*xcodebuild\b.*\btest\b/.test(seg)) {
      const wsM = seg.match(/-(?:workspace|project)\s+("[^"]+"|'[^']+'|\S+)/);
      const wsPath = unquoteShellToken(wsM?.[1]);
      matched = {
        kind: "unit",
        rawTargetPath: wsPath && isAbsolute(wsPath) ? dirname(wsPath) : currentCd,
        pathPrefix: "",
        label: "xcodebuild test",
      };
      continue;
    }
    const xctM = seg.match(/(?:^|\s)(?:\S+\/)?ios-run-xctest\.sh\b(.*)$/);
    if (xctM) {
      const repoFlag = (xctM[1] ?? "").match(/--repo\s+("[^"]+"|'[^']+'|\S+)/);
      matched = {
        kind: "unit",
        rawTargetPath: unquoteShellToken(repoFlag?.[1]) || currentCd,
        pathPrefix: "",
        label: "ios-run-xctest",
      };
    }
  }

  return matched;
}

interface SingleJsonlCacheEntry {
  mtimeMs: number;
  size: number;
  title: string;
  startedAtMs: number;
  lastActiveMs: number;
  touchedRealPaths: string[];
  subagentIds: string[];
  commandWindows: Array<{ startMs: number; endMs: number }>;
  autoRuns: RawTranscriptAutoRun[];
  mutationText: string;
}

const singleJsonlCache = new Map<string, SingleJsonlCacheEntry>();
const singleJsonlInflight = new Map<string, Promise<SingleJsonlCacheEntry | null>>();

export function invalidateSessionTranscriptCache(options?: {
  keepStatValidatedJsonl?: boolean;
}): void {
  if (!options?.keepStatValidatedJsonl) {
    singleJsonlCache.clear();
    singleJsonlInflight.clear();
  }
  scriptReadOnlyCache.clear();
  cachedSummariesByDb.clear();
  cachedProjectsByDb.clear();
}

async function parseSingleTranscriptFile(logPath: string): Promise<SingleJsonlCacheEntry | null> {
  let st;
  try {
    st = await stat(logPath);
  } catch {
    return null;
  }
  const hit = singleJsonlCache.get(logPath);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit;
  }
  const inflight = singleJsonlInflight.get(logPath);
  if (inflight) return inflight;

  const task = parseSingleTranscriptFileUncached(logPath, st).finally(() => {
    singleJsonlInflight.delete(logPath);
  });
  singleJsonlInflight.set(logPath, task);
  return task;
}

async function parseSingleTranscriptFileUncached(
  logPath: string,
  st: { mtimeMs: number; size: number },
): Promise<SingleJsonlCacheEntry | null> {

  let rawText: string;
  try {
    rawText = await readFile(logPath, "utf8");
  } catch {
    return null;
  }

  const rawPaths: string[] = [];
  const subagentIds = new Set<string>();
  const commandWindows: Array<{ startMs: number; endMs: number }> = [];
  const autoRuns: RawTranscriptAutoRun[] = [];
  const mutationParts: string[] = [];

  type PendingToolSlot =
    | { kind: "unit_cmd"; rawTargetPath: string; pathPrefix: string; label: string }
    | { kind: "mcp_cov"; rawRepoPath: string }
    | { kind: "readonly_tool" }
    | { kind: "may_spawn_subagent" }
    | { kind: "noop" };
  let pendingToolSlots: PendingToolSlot[] = [];

  let startedAtMs = st.mtimeMs;
  let lastActiveMs = st.mtimeMs;
  let title = "";
  let activeCmdStartMs: number | null = null;
  let activeCmdEndMs = 0;

  const flushCmdWindow = () => {
    if (activeCmdStartMs !== null && activeCmdEndMs >= activeCmdStartMs) {
      commandWindows.push({
        startMs: activeCmdStartMs - 1000,
        endMs: activeCmdEndMs + 1500,
      });
    }
    activeCmdStartMs = null;
    activeCmdEndMs = 0;
  };

  const lines = rawText.split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const createdMs = typeof obj.created_at === "string" ? Date.parse(obj.created_at) : NaN;
    if (Number.isFinite(createdMs)) {
      if (createdMs < startedAtMs) startedAtMs = createdMs;
      if (createdMs > lastActiveMs) lastActiveMs = createdMs;
    }

    if (typeof obj.content === "string") {
      if (!title && obj.source === "USER_EXPLICIT") {
        title = extractCleanPromptTitle(obj.content);
      }
      if (activeCmdStartMs !== null) {
        const completedMatch = obj.content.match(/Completed At:\s*([^\r\n]+)/);
        const cEnd = completedMatch?.[1]
          ? Date.parse(completedMatch[1].trim())
          : Number.isFinite(createdMs)
            ? createdMs
            : activeCmdEndMs;
        if (Number.isFinite(cEnd) && cEnd > activeCmdEndMs) {
          activeCmdEndMs = cEnd;
        }
      }

      if (obj.type === "GENERIC" && pendingToolSlots.length > 0) {
        const slot = pendingToolSlots.shift()!;
        const completedMatch = obj.content.match(/Completed At:\s*([^\r\n]+)/);
        const parsedDone = completedMatch?.[1] ? Date.parse(completedMatch[1].trim()) : NaN;
        const doneAtMs = Number.isFinite(parsedDone)
          ? parsedDone
          : Number.isFinite(createdMs)
            ? createdMs
            : st.mtimeMs;

        if (slot.kind !== "readonly_tool") {
          for (const m of obj.content.matchAll(
            /(?:conversationId["':\s]+|conversation:\/\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
          )) {
            if (m[1]) subagentIds.add(m[1]);
          }
        }

        if (slot.kind === "unit_cmd") {
          const exitM = obj.content.match(/Command exited with code (\d+)\./);
          if (exitM) {
            const exitCode = Number.parseInt(exitM[1]!, 10);
            const isSandboxBlock =
              exitCode !== 0 &&
              (exitCode === 127 || obj.content.includes("There were sandbox errors"));
            if (!isSandboxBlock) {
              autoRuns.push({
                kind: "unit",
                status: exitCode === 0 ? "pass" : "fail",
                atMs: doneAtMs,
                rawTargetPath: slot.rawTargetPath,
                pathPrefix: slot.pathPrefix,
                sourceLabel: slot.label,
              });
            }
          }
        } else if (slot.kind === "mcp_cov" && obj.content.includes('"pp_diff_coverage.v1"')) {
          try {
            const jsonStart = obj.content.indexOf("{");
            if (jsonStart >= 0) {
              const covObj = JSON.parse(obj.content.slice(jsonStart)) as Record<string, unknown>;
              const serial = covObj.device_serial ?? covObj.udid ?? covObj.serial;
              const isPhysical =
                covObj.is_real_device === true ||
                covObj.device_type === "physical" ||
                (typeof serial === "string" &&
                  serial.length >= 6 &&
                  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(serial) &&
                  !/^(?:emulator-|127\.0\.0\.1:|localhost:)/i.test(serial));
              const repoStr =
                typeof covObj.repo_path === "string" ? covObj.repo_path : slot.rawRepoPath;
              if (covObj.ok === true && isPhysical && repoStr) {
                autoRuns.push({
                  kind: "device",
                  status: "pass",
                  atMs: doneAtMs,
                  rawTargetPath: repoStr,
                  pathPrefix: "",
                  sourceLabel: "phone_collect_diff_coverage (real-device)",
                });
              }
            }
          } catch {
            // ignore non-json output
          }
        }
      }
    }

    if (obj.type === "PLANNER_RESPONSE" || obj.type === "USER_INPUT") {
      flushCmdWindow();
      pendingToolSlots = [];
    }

    if (Array.isArray(obj.tool_calls)) {
      pendingToolSlots = [];
      for (const tcRaw of obj.tool_calls) {
        if (!tcRaw || typeof tcRaw !== "object") {
          pendingToolSlots.push({ kind: "noop" });
          continue;
        }
        const tc = tcRaw as { name?: unknown; args?: Record<string, unknown> };
        const name = typeof tc.name === "string" ? tc.name : "";
        const args = tc.args && typeof tc.args === "object" ? tc.args : {};

        let slotForCall: PendingToolSlot = { kind: "noop" };
        if (name === "run_command") {
          const cmdStr = unwrapJsonArgString(args.CommandLine) ?? "";
          const parsedAuto = cmdStr ? parseAutoVerificationCommand(cmdStr) : null;
          if (parsedAuto) {
            slotForCall = {
              kind: "unit_cmd",
              rawTargetPath: parsedAuto.rawTargetPath,
              pathPrefix: parsedAuto.pathPrefix,
              label: parsedAuto.label,
            };
          } else {
            const keptCmd = cmdStr ? await stripReadOnlySubcommands(cmdStr) : "";
            slotForCall = keptCmd ? { kind: "may_spawn_subagent" } : { kind: "readonly_tool" };
          }
        } else if (name === "invoke_subagent" || name === "run_workflow") {
          slotForCall = { kind: "may_spawn_subagent" };
        } else if (
          name === "read_file" ||
          name === "grep_search" ||
          name === "find_by_name" ||
          name === "search_web" ||
          name === "list_resources" ||
          name === "read_resource"
        ) {
          slotForCall = { kind: "readonly_tool" };
        } else if (name === "call_mcp_tool") {
          const toolName = unwrapJsonArgString(args.ToolName) ?? "";
          if (toolName === "phone_collect_diff_coverage") {
            let rawRepo = "";
            const rawArgs = args.Arguments;
            if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
              rawRepo = String((rawArgs as Record<string, unknown>).repo_path ?? "");
            } else if (typeof rawArgs === "string") {
              try {
                const parsedA = JSON.parse(rawArgs) as Record<string, unknown>;
                rawRepo = String(parsedA.repo_path ?? "");
              } catch {
                // ignore
              }
            }
            slotForCall = { kind: "mcp_cov", rawRepoPath: rawRepo };
          } else if (!["codex_exec", "claude_prompt", "create_agent"].includes(toolName)) {
            slotForCall = { kind: "readonly_tool" };
          } else {
            slotForCall = { kind: "may_spawn_subagent" };
          }
        }
        pendingToolSlots.push(slotForCall);

        if (FILE_EDIT_TOOLS.has(name)) {
          const p =
            unwrapJsonArgString(args.Path) ??
            unwrapJsonArgString(args.TargetFile) ??
            unwrapJsonArgString(args.file_path) ??
            unwrapJsonArgString(args.path);
          if (p && isAbsolute(p)) {
            rawPaths.push(p);
            mutationParts.push(p);
          }
        } else if (name === "invoke_subagent") {
          const subPrompt = unwrapJsonArgString(args.Prompt);
          if (subPrompt) mutationParts.push(subPrompt);
        } else if (CMD_EXEC_TOOLS.has(name)) {
          const cmdLine = unwrapJsonArgString(args.CommandLine);
          const mcpTool = unwrapJsonArgString(args.ToolName) ?? "";
          const isMutatingMcp =
            name === "call_mcp_tool" && ["codex_exec", "claude_prompt"].includes(mcpTool);
          let hasMutatingCmd = isMutatingMcp;
          if (name === "run_command" && cmdLine) {
            const kept = await stripReadOnlySubcommands(cmdLine);
            if (kept) {
              mutationParts.push(kept);
              hasMutatingCmd = true;
            }
          } else if (isMutatingMcp) {
            mutationParts.push(JSON.stringify(args.Arguments ?? {}));
          }
          if (hasMutatingCmd && activeCmdStartMs === null) {
            const start = Number.isFinite(createdMs) ? createdMs : Date.now();
            activeCmdStartMs = start;
            activeCmdEndMs = start + 1500;
          }
        }
      }
    }
  }
  flushCmdWindow();

  const normalized = await Promise.all(rawPaths.map((p) => normalizeCandidatePath(p)));
  for (const np of normalized) {
    mutationParts.push(np);
  }

  const entry: SingleJsonlCacheEntry = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    title,
    startedAtMs,
    lastActiveMs,
    touchedRealPaths: [...new Set(normalized)],
    subagentIds: [...subagentIds],
    commandWindows,
    autoRuns,
    mutationText: mutationParts.join("\n"),
  };
  if (singleJsonlCache.size > 240) {
    const oldestKey = singleJsonlCache.keys().next().value;
    if (oldestKey) singleJsonlCache.delete(oldestKey);
  }
  singleJsonlCache.set(logPath, entry);
  return entry;
}

/** Parse a single Antigravity JSONL transcript across one or more brain directories (plus spawned subagents). */
async function parseAntigravityTranscriptFromDirs(
  brainDirs: readonly string[],
  convId: string,
  visited = new Set<string>(),
  summaryMeta?: AntigravitySummaryRow,
  knownRootIds?: ReadonlySet<string>,
): Promise<ParsedTranscriptEvidence | null> {
  if (!convId || visited.has(convId) || visited.size > 64) return null;
  visited.add(convId);

  let bestBase: SingleJsonlCacheEntry | null = null;
  for (const brainDir of brainDirs) {
    const logPath = join(brainDir, convId, ".system_generated", "logs", "transcript.jsonl");
    const candidate = await parseSingleTranscriptFile(logPath);
    if (candidate && (!bestBase || candidate.mtimeMs > bestBase.mtimeMs)) {
      bestBase = candidate;
    }
  }
  if (!bestBase) return null;

  const touchedRealPaths = new Set<string>(bestBase.touchedRealPaths);
  const explicitChildSet = new Set<string>(summaryMeta?.childSubagentIds ?? []);
  const subagentIds = new Set<string>();
  for (const sid of bestBase.subagentIds) {
    // Never absorb a separate top-level user conversation (`parent_conversation_id = ''`) as a subagent
    if (knownRootIds?.has(sid) && !explicitChildSet.has(sid)) continue;
    subagentIds.add(sid);
  }
  for (const cid of explicitChildSet) {
    subagentIds.add(cid);
  }
  const commandWindows = [...bestBase.commandWindows];
  const autoRuns = [...bestBase.autoRuns];
  const mutationParts = bestBase.mutationText ? [bestBase.mutationText] : [];
  let lastActiveMs = bestBase.lastActiveMs;

  for (const subId of subagentIds) {
    const child = await parseAntigravityTranscriptFromDirs(
      brainDirs,
      subId,
      visited,
      undefined,
      knownRootIds,
    );
    if (child) {
      for (const cp of child.touchedRealPaths) touchedRealPaths.add(cp);
      commandWindows.push(...child.commandWindows);
      autoRuns.push(...child.autoRuns);
      if (child.mutationText) mutationParts.push(child.mutationText);
      if (child.lastActiveMs > lastActiveMs) lastActiveMs = child.lastActiveMs;
    }
  }

  if (summaryMeta?.updatedAtMs && summaryMeta.updatedAtMs > lastActiveMs) {
    lastActiveMs = summaryMeta.updatedAtMs;
  }

  return {
    sessionId: `agy:${convId}`,
    projectId: summaryMeta?.projectId ?? "",
    title: summaryMeta?.title || bestBase.title || convId.slice(0, 8),
    startedAtMs: bestBase.startedAtMs,
    lastActiveMs,
    workspacePaths: summaryMeta?.workspacePaths ?? [],
    touchedRealPaths,
    commandWindows,
    autoRuns,
    mutationText: mutationParts.join("\n"),
  };
}

async function readFileHeadUtf8(filePath: string, maxBytes = 16384): Promise<string> {
  let fh;
  try {
    fh = await open(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return "";
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

async function loadMergedAntigravitySummariesMap(
  allBrainDirs: readonly string[],
  limit = 60,
  extraConvId?: string,
): Promise<Map<string, AntigravitySummaryRow>> {
  const maps = await Promise.all(
    allBrainDirs.map((d) => loadAntigravitySummariesMap(d, limit, extraConvId)),
  );
  const merged = new Map<string, AntigravitySummaryRow>();
  for (const m of maps) {
    if (!m) continue;
    for (const [cid, row] of m) {
      const prev = merged.get(cid);
      if (!prev) {
        merged.set(cid, {
          projectId: row.projectId,
          title: row.title,
          updatedAtMs: row.updatedAtMs,
          workspacePaths: [...row.workspacePaths],
          childSubagentIds: [...row.childSubagentIds],
        });
      } else {
        merged.set(cid, {
          projectId: prev.projectId || row.projectId,
          title: prev.title || row.title,
          updatedAtMs: Math.max(prev.updatedAtMs, row.updatedAtMs),
          workspacePaths: [...new Set([...prev.workspacePaths, ...row.workspacePaths])],
          childSubagentIds: [...new Set([...prev.childSubagentIds, ...row.childSubagentIds])],
        });
      }
    }
  }
  return merged;
}

async function listUnsummarizedTranscriptsInBrain(
  brainDir: string,
  allBrainDirs: readonly string[],
  mergedSummariesMap: Map<string, AntigravitySummaryRow>,
  alreadyParsedIds: ReadonlySet<string>,
  newestSummaryMs: number,
  limit = 45,
): Promise<ParsedTranscriptEvidence[]> {
  const summariesMap = mergedSummariesMap.size > 0 ? mergedSummariesMap : null;
  if (summariesMap && summariesMap.size > 0 && alreadyParsedIds.size > 0) {
    const brainSt = await stat(brainDir).catch(() => null);
    const dirMayHaveUnsummarizedChats =
      !brainSt || brainSt.mtimeMs > newestSummaryMs + 5_000;
    if (!dirMayHaveUnsummarizedChats) {
      return [];
    }
  }

  let entries;
  try {
    entries = await readdir(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const candidates: Array<{ convId: string; logPath: string; mtimeMs: number }> = [];
  await Promise.all(
    entries.map(async (ent) => {
      if (!ent.isDirectory() || ent.name.startsWith(".")) return;
      if (alreadyParsedIds.has(`agy:${ent.name}`)) return;
      const logPath = join(brainDir, ent.name, ".system_generated", "logs", "transcript.jsonl");
      try {
        const st = await stat(logPath);
        if (
          newestSummaryMs > 0 &&
          alreadyParsedIds.size >= limit &&
          st.mtimeMs <= newestSummaryMs
        ) {
          return;
        }
        candidates.push({ convId: ent.name, logPath, mtimeMs: st.mtimeMs });
      } catch {
        // skip non-conversation folders
      }
    }),
  );

  if (candidates.length === 0) return [];

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const scanTargetLimit = summariesMap && summariesMap.size > 0 ? Math.min(12, limit) : limit;
  const userConvIds: string[] = [];
  const capped = candidates.slice(0, summariesMap && summariesMap.size > 0 ? 64 : 800);
  const batchSize = 32;
  for (
    let offset = 0;
    offset < capped.length && userConvIds.length < scanTargetLimit;
    offset += batchSize
  ) {
    const slice = capped.slice(offset, offset + batchSize);
    const flags = await Promise.all(
      slice.map(async (cand) => {
        const head = await readFileHeadUtf8(cand.logPath, 131072);
        return head.includes('"USER_EXPLICIT"') ||
          head.includes("<USER_REQUEST>") ||
          head.includes("# User Requests")
          ? cand.convId
          : null;
      }),
    );
    for (const id of flags) {
      if (id && userConvIds.length < scanTargetLimit) {
        userConvIds.push(id);
      }
    }
  }
  if (alreadyParsedIds.size === 0 && userConvIds.length === 0 && candidates[0]) {
    userConvIds.push(candidates[0].convId);
  }
  const knownRootIds = summariesMap ? new Set(summariesMap.keys()) : undefined;
  const parsedExtra = await Promise.all(
    userConvIds.map((id) =>
      parseAntigravityTranscriptFromDirs(
        allBrainDirs,
        id,
        new Set(),
        summariesMap?.get(id),
        knownRootIds,
      ),
    ),
  );
  return parsedExtra.filter((x): x is ParsedTranscriptEvidence => Boolean(x));
}

async function listRecentUserTranscripts(
  brainDirs: readonly string[],
  limit = 45,
  extraConvId?: string,
): Promise<ParsedTranscriptEvidence[]> {
  const mergedSummaries = await loadMergedAntigravitySummariesMap(
    brainDirs,
    Math.max(limit, 60),
    extraConvId,
  );
  const merged = new Map<string, ParsedTranscriptEvidence>();
  let newestSummaryMs = 0;

  if (mergedSummaries.size > 0) {
    const knownRootIds = new Set(mergedSummaries.keys());
    const ids = [...mergedSummaries.keys()].slice(0, limit);
    const parsed = await Promise.all(
      ids.map((id) => {
        const meta = mergedSummaries.get(id);
        if (meta && meta.updatedAtMs > newestSummaryMs) newestSummaryMs = meta.updatedAtMs;
        return parseAntigravityTranscriptFromDirs(brainDirs, id, new Set(), meta, knownRootIds);
      }),
    );
    for (const item of parsed) {
      if (item) merged.set(item.sessionId, item);
    }
  }

  const alreadyParsedIds = new Set(merged.keys());
  const perBrainExtras = await Promise.all(
    brainDirs.map((dir) =>
      listUnsummarizedTranscriptsInBrain(
        dir,
        brainDirs,
        mergedSummaries,
        alreadyParsedIds,
        newestSummaryMs,
        limit,
      ),
    ),
  );
  for (const list of perBrainExtras) {
    for (const ev of list) {
      const existing = merged.get(ev.sessionId);
      if (!existing) {
        merged.set(ev.sessionId, ev);
      } else if (ev.lastActiveMs > existing.lastActiveMs) {
        merged.set(ev.sessionId, {
          ...ev,
          title:
            mergedSummaries.get(ev.sessionId.replace(/^agy:/, ""))?.title ||
            ev.title ||
            existing.title,
        });
      }
    }
  }
  return [...merged.values()].sort((a, b) => b.lastActiveMs - a.lastActiveMs).slice(0, limit);
}

async function buildExternalSessionEvidence(
  ext: ExternalSessionEvidenceInput,
): Promise<ParsedTranscriptEvidence> {
  const defaultWs = ext.workspacePaths?.[0] ? resolve(ext.workspacePaths[0]) : "";
  const rawPaths: string[] = [];
  const mutationParts: string[] = [];
  const commandWindows: Array<{ startMs: number; endMs: number }> = [];

  for (const ep of ext.editedFilePaths ?? []) {
    if (typeof ep !== "string" || !ep.trim()) continue;
    const abs = isAbsolute(ep.trim())
      ? ep.trim()
      : defaultWs
        ? resolve(defaultWs, ep.trim())
        : "";
    if (abs) {
      rawPaths.push(abs);
      mutationParts.push(abs);
    }
  }

  for (const wt of ext.worktrees ?? []) {
    if (!wt?.worktreePath) continue;
    const normWt = await normalizeCandidatePath(wt.worktreePath);
    mutationParts.push(`worktree add ${normWt}${wt.branchName ? ` ${wt.branchName}` : ""}`);
  }

  for (const sc of ext.shellCommands ?? []) {
    if (!sc?.command) continue;
    const kept = await stripReadOnlySubcommands(sc.command);
    if (!kept) continue;
    if (sc.cwd) {
      const normCwd = await normalizeCandidatePath(sc.cwd);
      mutationParts.push(`git -C "${normCwd}" ${kept}`);
    } else {
      mutationParts.push(kept);
    }
    if (typeof sc.atMs === "number" && Number.isFinite(sc.atMs)) {
      commandWindows.push({
        startMs: sc.atMs - 1000,
        endMs: sc.atMs + Math.max(1500, sc.durationMs ?? 2500),
      });
    }
  }

  const normalizedPaths = await Promise.all(rawPaths.map((p) => normalizeCandidatePath(p)));
  for (const np of normalizedPaths) {
    mutationParts.push(np);
  }
  const wsPaths = await Promise.all(
    (ext.workspacePaths ?? []).filter(Boolean).map((p) => normalizeCandidatePath(p)),
  );

  return {
    sessionId: ext.sessionId,
    projectId: "",
    title: ext.title || ext.sessionId.slice(0, 12),
    startedAtMs: ext.startedAtMs ?? ext.lastActiveMs,
    lastActiveMs: ext.lastActiveMs,
    workspacePaths: [...new Set(wsPaths)],
    touchedRealPaths: new Set(normalizedPaths),
    commandWindows,
    autoRuns: [],
    mutationText: mutationParts.join("\n"),
  };
}

/** Auto-detect the currently active user conversation across Antigravity & Antigravity CLI brain dirs. */
export async function detectActiveTranscriptSession(options?: {
  explicitSessionId?: string;
  transcriptRootDir?: string;
}): Promise<ParsedTranscriptEvidence | null> {
  const brainDirs = resolveBrainDirs(options?.transcriptRootDir);
  const norm = normalizeExplicitSessionInput(options?.explicitSessionId);
  if (norm.hasExplicit) {
    if (norm.isPaseoNonAgy || !norm.agyBareId) return null;
    if (/^[0-9a-zA-Z_-]{6,80}$/.test(norm.agyBareId)) {
      return parseAntigravityTranscriptFromDirs(brainDirs, norm.agyBareId);
    }
    return null;
  }

  const list = await listRecentUserTranscripts(brainDirs, 1);
  return list[0] ?? null;
}

async function loadOrCreateSessionLedger(
  dataDir: string,
  wsKey: string,
  sessionId: string,
): Promise<{ path: string; ledger: SessionLedgerFile; isNew: boolean }> {
  const sessionsDir = join(dataDir, "sessions");
  const fileKey = `${wsKey}--${sanitizeSessionKey(sessionId)}.json`;
  const targetPath = join(sessionsDir, fileKey);
  try {
    const raw = JSON.parse(await readFile(targetPath, "utf8")) as SessionLedgerFile;
    if (raw.schemaVersion !== SESSION_LEDGER_SCHEMA_VERSION) {
      throw new Error("upgrade ledger schema");
    }
    return {
      path: targetPath,
      isNew: false,
      ledger: {
        schemaVersion: SESSION_LEDGER_SCHEMA_VERSION,
        sessionId,
        workspaceKey: wsKey,
        createdAt: raw.createdAt ?? new Date().toISOString(),
        updatedAt: raw.updatedAt ?? new Date().toISOString(),
        baselineHashes: cleanHashRecord(raw.baselineHashes),
        ...(raw.preTurnHashes ? { preTurnHashes: cleanHashRecord(raw.preTurnHashes) } : {}),
        touchedPathKeys: Array.isArray(raw.touchedPathKeys)
          ? raw.touchedPathKeys.filter((x): x is string => typeof x === "string" && !isUnsafeKey(x))
          : [],
      },
    };
  } catch {
    const now = new Date().toISOString();
    return {
      path: targetPath,
      isNew: true,
      ledger: {
        schemaVersion: SESSION_LEDGER_SCHEMA_VERSION,
        sessionId,
        workspaceKey: wsKey,
        createdAt: now,
        updatedAt: now,
        baselineHashes: Object.create(null),
        touchedPathKeys: [],
      },
    };
  }
}

async function writeSessionLedger(targetPath: string, ledger: SessionLedgerFile): Promise<void> {
  await mkdir(join(targetPath, ".."), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(ledger, null, 2), "utf8");
  await rename(tmp, targetPath);
}

/** Record pre-turn file hashes (e.g. from Paseo `agent.turn.before` hook). */
export async function recordSessionTurnStart(input: {
  dataDir: string;
  rootCwd: RootTarget;
  sessionId: string;
  files: readonly RepoDiffFile[];
}): Promise<void> {
  const wsKey = await computeWorkspaceKey(input.rootCwd);
  const lockDir = join(input.dataDir, "sessions", `${wsKey}--${sanitizeSessionKey(input.sessionId)}.lock`);
  await withSessionLock(lockDir, async () => {
    const { path, ledger, isNew } = await loadOrCreateSessionLedger(
      input.dataDir,
      wsKey,
      input.sessionId,
    );
    const preTurn: Record<string, string> = Object.create(null);
    for (const f of input.files) {
      if (!isUnsafeKey(f.pathKey)) {
        preTurn[f.pathKey] = f.fileHash;
        if (isNew) ledger.baselineHashes[f.pathKey] = f.fileHash;
      }
    }
    ledger.preTurnHashes = preTurn;
    ledger.updatedAt = new Date().toISOString();
    await writeSessionLedger(path, ledger);
  });
}

/** Diff post-turn file hashes against pre-turn snapshot (e.g. from Paseo `agent.turn.after` hook). */
export async function recordSessionTurnEnd(input: {
  dataDir: string;
  rootCwd: RootTarget;
  sessionId: string;
  files: readonly RepoDiffFile[];
}): Promise<void> {
  const wsKey = await computeWorkspaceKey(input.rootCwd);
  const lockDir = join(input.dataDir, "sessions", `${wsKey}--${sanitizeSessionKey(input.sessionId)}.lock`);
  await withSessionLock(lockDir, async () => {
    const { path, ledger } = await loadOrCreateSessionLedger(
      input.dataDir,
      wsKey,
      input.sessionId,
    );
    const pre = ledger.preTurnHashes ?? ledger.baselineHashes;
    const touched = new Set(ledger.touchedPathKeys);
    for (const f of input.files) {
      const prevHash = Object.hasOwn(pre, f.pathKey) ? pre[f.pathKey] : undefined;
      if (prevHash !== f.fileHash) {
        touched.add(f.pathKey);
      }
    }
    delete ledger.preTurnHashes;
    ledger.touchedPathKeys = [...touched];
    ledger.updatedAt = new Date().toISOString();
    await writeSessionLedger(path, ledger);
  });
}

/**
 * Tag `file.inCurrentSession` on every scanned `RepoDiffFile` using:
 * 1) Active host transcript evidence (Antigravity `transcript.jsonl` + subagents + command windows) when available,
 * 2) Explicit turn-hook ledger (`touchedPathKeys`) & per-session baseline hash diffing (`baselineHashes`).
 */
const TRUNK_BRANCHES = new Set(["main", "master", "develop", "trunk", "unborn"]);
const GENERIC_CONTAINER_DIR_RE =
  /^(worktrees?|tickets?|repos?|branches|projects?|workspaces?|tmp|temp|var|opt|src|users|home|agent|work)$/i;

function includesPathBoundary(corpus: string, targetPath: string): boolean {
  if (!targetPath) return false;
  let idx = corpus.indexOf(targetPath);
  while (idx !== -1) {
    const nextChar = corpus[idx + targetPath.length];
    if (!nextChar || !/[a-zA-Z0-9._-]/.test(nextChar)) {
      return true;
    }
    idx = corpus.indexOf(targetPath, idx + 1);
  }
  return false;
}

function includesBranchBoundary(corpus: string, branch: string): boolean {
  if (!branch || branch.length < 6) return false;
  let idx = corpus.indexOf(branch);
  while (idx !== -1) {
    const prevChar = idx > 0 ? corpus[idx - 1] : "";
    const nextChar = corpus[idx + branch.length];
    const prevOk = !prevChar || !/[a-zA-Z0-9._-]/.test(prevChar);
    const nextOk = !nextChar || !/[a-zA-Z0-9._/-]/.test(nextChar);
    if (prevOk && nextOk) {
      return true;
    }
    idx = corpus.indexOf(branch, idx + 1);
  }
  return false;
}

function doesTranscriptHaveRepoAffinity(
  ev: ParsedTranscriptEvidence,
  repo: DiscoveredRepo | undefined,
  totalRepoCount: number,
): boolean {
  if (!repo) return false;
  if (totalRepoCount <= 1) return true;
  const realPrefix = `${repo.realPath}/`;
  const entryPrefix = `${repo.entryPath}/`;
  for (const tp of ev.touchedRealPaths) {
    if (tp === repo.realPath || tp.startsWith(realPrefix) || tp.startsWith(entryPrefix)) {
      return true;
    }
  }
  if (
    includesPathBoundary(ev.mutationText, repo.realPath) ||
    includesPathBoundary(ev.mutationText, repo.entryPath)
  ) {
    return true;
  }
  return false;
}

function hasDirectFileEditInRepo(ev: ParsedTranscriptEvidence, repo: DiscoveredRepo): boolean {
  const realPrefix = `${repo.realPath}/`;
  const entryPrefix = `${repo.entryPath}/`;
  for (const tp of ev.touchedRealPaths) {
    if (tp === repo.realPath || tp.startsWith(realPrefix) || tp.startsWith(entryPrefix)) {
      return true;
    }
  }
  return false;
}

const WORKTREE_MUTATION_VERB_RE =
  /\b(?:worktree\s+add|use-worktree|prepare_subproject|checkout|switch|commit|cherry-pick|merge|rebase|apply|codex_exec|claude_prompt|agy)\b/;

const WORKTREE_CLEANUP_CMD_RE = /\b(?:worktree\s+(?:remove|prune)|branch\s+-[dD])\b/;

function doesTranscriptOwnWorktreeRepo(
  ev: ParsedTranscriptEvidence,
  repo: DiscoveredRepo | undefined,
  allRepos: readonly DiscoveredRepo[],
  directWorktreeOwners?: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (!repo || !repo.isWorktree || TRUNK_BRANCHES.has(repo.branch)) return false;
  if (hasDirectFileEditInRepo(ev, repo)) {
    return true;
  }
  // If another conversation directly edited files in this worktree, never let a zero-direct-edit chat steal it
  const owners = directWorktreeOwners?.get(repo.repoKey);
  if (owners && owners.size > 0 && !owners.has(ev.sessionId)) {
    return false;
  }
  if (!ev.mutationText || !WORKTREE_MUTATION_VERB_RE.test(ev.mutationText)) {
    return false;
  }

  const parentPrefix = repo.repoKey.includes("@") ? repo.repoKey.split("@")[0]! : "";
  const parentRepo = parentPrefix ? allRepos.find((r) => r.repoKey === parentPrefix) : undefined;
  const parentTicketDir = dirname(repo.realPath);
  const parentBase = basename(parentTicketDir);
  const allowParentTicketMatch =
    parentTicketDir.length > 12 &&
    parentBase.length >= 6 &&
    !GENERIC_CONTAINER_DIR_RE.test(parentBase) &&
    !allRepos.some(
      (other) =>
        other.realPath !== repo.realPath &&
        dirname(other.realPath) === parentTicketDir &&
        other.branch !== repo.branch,
    );

  for (const line of ev.mutationText.split("\n")) {
    if (!line || WORKTREE_CLEANUP_CMD_RE.test(line) || !WORKTREE_MUTATION_VERB_RE.test(line)) {
      continue;
    }
    if (
      includesPathBoundary(line, repo.realPath) ||
      includesPathBoundary(line, repo.entryPath)
    ) {
      return true;
    }
    if (includesBranchBoundary(line, repo.branch)) {
      // Ensure `git -C <unrelatedRepo> checkout <sameBranchName>` doesn't claim another repo's worktree
      const gitDashC = line.match(/\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))/);
      const dashCPath = gitDashC ? (gitDashC[1] || gitDashC[2] || gitDashC[3] || "") : "";
      if (dashCPath) {
        const matchesSelfOrParent =
          dashCPath === repo.realPath ||
          dashCPath === repo.entryPath ||
          (parentRepo &&
            (dashCPath === parentRepo.realPath || dashCPath === parentRepo.entryPath));
        if (!matchesSelfOrParent) continue;
      }
      return true;
    }
    if (allowParentTicketMatch && includesPathBoundary(line, parentTicketDir)) {
      return true;
    }
  }
  return false;
}

async function collectKnownWorkspacePaths(
  rootCwd: RootTarget,
  repos: readonly DiscoveredRepo[],
): Promise<string[]> {
  const rawRoots = Array.isArray(rootCwd) ? rootCwd : [rootCwd];
  const set = new Set<string>();
  for (const r of rawRoots) {
    if (!r) continue;
    const abs = resolve(r);
    set.add(abs);
    const rp = await realpath(abs).catch(() => null);
    if (rp) set.add(rp);
  }
  for (const repo of repos) {
    set.add(resolve(repo.entryPath));
    set.add(resolve(repo.realPath));
  }
  return [...set];
}

function doesSessionBelongToWorkspace(
  ev: ParsedTranscriptEvidence,
  knownWorkspacePaths: readonly string[],
  activeProjectId?: string,
): boolean {
  if (activeProjectId && ev.projectId && ev.projectId !== "default-cli-project") {
    return ev.projectId === activeProjectId;
  }
  if (knownWorkspacePaths.length === 0) return true;
  if (ev.workspacePaths.length > 0) {
    for (const wp of ev.workspacePaths) {
      for (const kp of knownWorkspacePaths) {
        if (wp === kp || wp.startsWith(`${kp}/`) || kp.startsWith(`${wp}/`)) {
          return true;
        }
      }
    }
    return false;
  }
  for (const tp of ev.touchedRealPaths) {
    for (const kp of knownWorkspacePaths) {
      if (tp === kp || tp.startsWith(`${kp}/`)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Discover external Git repositories directly edited (`write_file`/`edit_file`) by the active
 * conversation belonging to the current workspace/project, without dragging unrelated historical
 * conversations' external edits into new sessions.
 */
export async function discoverSessionExternalRepoRoots(input: {
  rootCwd: RootTarget;
  baseRepos: readonly DiscoveredRepo[];
  activeProjectId?: string;
  explicitSessionId?: string;
  transcriptRootDir?: string;
  externalSessions?: readonly ExternalSessionEvidenceInput[];
  maxRepos?: number;
}): Promise<string[]> {
  const brainDirs = resolveBrainDirs(input.transcriptRootDir);
  const maxRepos = input.maxRepos ?? 6;
  const home = resolve(homedir());
  const homeLibraryPrefix = `${join(home, "Library")}/`;

  const normExplicit = normalizeExplicitSessionInput(input.explicitSessionId);
  const knownWsPaths = await collectKnownWorkspacePaths(input.rootCwd, input.baseRepos);

  let targetSessions: ParsedTranscriptEvidence[] = [];
  if (normExplicit.hasExplicit && normExplicit.isPaseoNonAgy) {
    const extMatch = (input.externalSessions ?? []).find(
      (s) => s.sessionId === normExplicit.canonicalExplicit,
    );
    if (extMatch) {
      targetSessions = [await buildExternalSessionEvidence(extMatch)];
    }
  } else if (normExplicit.hasExplicit && normExplicit.agyBareId) {
    if (/^[0-9a-zA-Z_-]{6,80}$/.test(normExplicit.agyBareId)) {
      const mergedSums = await loadMergedAntigravitySummariesMap(
        brainDirs,
        60,
        normExplicit.agyBareId,
      );
      const parsed = await parseAntigravityTranscriptFromDirs(
        brainDirs,
        normExplicit.agyBareId,
        new Set(),
        mergedSums.get(normExplicit.agyBareId),
        new Set(mergedSums.keys()),
      );
      if (parsed) targetSessions = [parsed];
    }
  } else {
    const [recentList, extList] = await Promise.all([
      listRecentUserTranscripts(brainDirs, 15),
      Promise.all((input.externalSessions ?? []).map((e) => buildExternalSessionEvidence(e))),
    ]);
    const combined = [...recentList, ...extList].sort((a, b) => b.lastActiveMs - a.lastActiveMs);
    const activeWsSession = combined.find((ev) =>
      doesSessionBelongToWorkspace(ev, knownWsPaths, input.activeProjectId),
    );
    if (activeWsSession) {
      targetSessions = [activeWsSession];
    }
  }
  if (targetSessions.length === 0) return [];

  const existingRepoRoots = new Set<string>();
  for (const r of input.baseRepos) {
    existingRepoRoots.add(resolve(r.realPath));
    existingRepoRoots.add(resolve(r.entryPath));
  }

  const isInsideExistingRepo = (filePath: string): boolean => {
    for (const root of existingRepoRoots) {
      if (filePath === root || filePath.startsWith(`${root}/`)) return true;
    }
    return false;
  };

  const isIgnoredSystemPath = (filePath: string): boolean => {
    return (
      filePath.includes("/.gemini/") ||
      filePath.includes("/node_modules/") ||
      filePath.startsWith(homeLibraryPrefix)
    );
  };

  const foundGitRoots: string[] = [];
  const seenGitRoots = new Set<string>();
  const checkedDirs = new Set<string>();

  for (const ev of targetSessions) {
    for (const tp of ev.touchedRealPaths) {
      if (foundGitRoots.length >= maxRepos) break;
      if (isIgnoredSystemPath(tp) || isInsideExistingRepo(tp)) continue;

      let cur = dirname(tp);
      for (let depth = 0; depth < 8; depth += 1) {
        if (!cur || cur === "/" || cur === home || cur === dirname(cur)) break;
        if (checkedDirs.has(cur)) {
          if (seenGitRoots.has(cur)) break;
        }
        checkedDirs.add(cur);
        const gitSt = await stat(join(cur, ".git")).catch(() => null);
        if (gitSt) {
          const realRoot = await realpath(cur).catch(() => cur);
          if (!existingRepoRoots.has(realRoot) && !seenGitRoots.has(realRoot)) {
            seenGitRoots.add(realRoot);
            foundGitRoots.push(realRoot);
          }
          break;
        }
        cur = dirname(cur);
      }
    }
    if (foundGitRoots.length >= maxRepos) break;
  }

  return foundGitRoots;
}

export async function attachSessionAttribution(input: {
  dataDir: string;
  rootCwd: RootTarget;
  repos: readonly DiscoveredRepo[];
  files: RepoDiffFile[];
  activeProjectId?: string;
  explicitSessionId?: string;
  sessionStartedAt?: string;
  transcriptRootDir?: string;
  disableTranscriptAutoDetect?: boolean;
  externalSessions?: readonly ExternalSessionEvidenceInput[];
}): Promise<{
  sessionId: string;
  sessionFileCount: number;
  recentSessions: RecentSessionOption[];
  files: RepoDiffFile[];
}> {
  const wsKey = await computeWorkspaceKey(input.rootCwd);
  const repoByKey = new Map(input.repos.map((r) => [r.repoKey, r]));
  const brainDirs = resolveBrainDirs(input.transcriptRootDir);

  // Precompute canonical real paths for files safely inside repo roots once
  const fileRealPaths = await Promise.all(
    input.files.map(async (f) => {
      const repo = repoByKey.get(f.repoKey);
      if (!repo) return null;
      if (f.status === "deleted") {
        return resolve(repo.realPath, f.path);
      }
      const safeLexical = await resolveSafeRealInside(repo.entryPath, f.path);
      if (!safeLexical) return null;
      const safeReal = await realpath(safeLexical).catch(() => safeLexical);
      if (f.mtimeMs === undefined) {
        const st = await stat(safeReal).catch(() => null);
        if (st) f.mtimeMs = st.mtimeMs;
      }
      return safeReal;
    }),
  );

  const directWorktreeOwners = new Map<string, Set<string>>();
  const buildAffinitySets = (ev: ParsedTranscriptEvidence) => {
    const ownedWts = new Set<string>();
    const affinityRepos = new Set<string>();
    for (const r of input.repos) {
      if (doesTranscriptOwnWorktreeRepo(ev, r, input.repos, directWorktreeOwners)) {
        ownedWts.add(r.repoKey);
        affinityRepos.add(r.repoKey);
      } else if (doesTranscriptHaveRepoAffinity(ev, r, input.repos.length)) {
        affinityRepos.add(r.repoKey);
      }
    }
    return { ownedWts, affinityRepos };
  };

  const matchFileAgainstEvidence = (
    ev: ParsedTranscriptEvidence,
    ownedWorktreeKeys: Set<string>,
    affinityRepoKeys: Set<string>,
    idx: number,
    f: RepoDiffFile,
  ): boolean => {
    if (ownedWorktreeKeys.has(f.repoKey)) return true;
    const rp = fileRealPaths[idx];
    if (rp && ev.touchedRealPaths.has(rp)) return true;
    if (
      f.uncommitted !== false &&
      affinityRepoKeys.has(f.repoKey) &&
      f.mtimeMs &&
      ev.commandWindows.length > 0
    ) {
      const mt = f.mtimeMs;
      if (ev.commandWindows.some((w) => mt >= w.startMs && mt <= w.endMs)) {
        return true;
      }
    }
    return false;
  };

  let transcript: ParsedTranscriptEvidence | null = null;
  const recentSessions: RecentSessionOption[] = [];

  const normExplicit = normalizeExplicitSessionInput(input.explicitSessionId);
  const { hasExplicit, canonicalExplicit, agyBareId, isPaseoNonAgy } = normExplicit;
  const knownWorkspacePaths = await collectKnownWorkspacePaths(input.rootCwd, input.repos);
  const externalEvidences =
    input.externalSessions && input.externalSessions.length > 0
      ? await Promise.all(input.externalSessions.map((e) => buildExternalSessionEvidence(e)))
      : [];

  if (!input.disableTranscriptAutoDetect) {
    const agyList = await listRecentUserTranscripts(brainDirs, 45, agyBareId);
    const bySessionId = new Map<string, ParsedTranscriptEvidence>();
    for (const ev of agyList) {
      bySessionId.set(ev.sessionId, ev);
    }
    for (const extEv of externalEvidences) {
      if (!bySessionId.has(extEv.sessionId)) {
        bySessionId.set(extEv.sessionId, extEv);
      }
    }
    const recentList = [...bySessionId.values()].sort((a, b) => b.lastActiveMs - a.lastActiveMs);

    if (hasExplicit) {
      if (isPaseoNonAgy) {
        transcript = recentList.find((r) => r.sessionId === canonicalExplicit) ?? null;
      } else if (agyBareId) {
        transcript =
          recentList.find((r) => r.sessionId === `agy:${agyBareId}`) ??
          (/^[0-9a-zA-Z_-]{6,80}$/.test(agyBareId)
            ? await parseAntigravityTranscriptFromDirs(brainDirs, agyBareId)
            : null);
        if (transcript && !recentList.some((r) => r.sessionId === transcript!.sessionId)) {
          recentList.unshift(transcript);
        }
      }
    }

    for (const ev of recentList) {
      for (const r of input.repos) {
        if (r.isWorktree && !TRUNK_BRANCHES.has(r.branch) && hasDirectFileEditInRepo(ev, r)) {
          let owners = directWorktreeOwners.get(r.repoKey);
          if (!owners) {
            owners = new Set<string>();
            directWorktreeOwners.set(r.repoKey, owners);
          }
          owners.add(ev.sessionId);
        }
      }
    }

    const scored = recentList.map((ev) => {
      const { ownedWts, affinityRepos } = buildAffinitySets(ev);
      let matchedCount = 0;
      let nonDotMatchedCount = 0;
      for (let i = 0; i < input.files.length; i += 1) {
        const f = input.files[i]!;
        if (matchFileAgainstEvidence(ev, ownedWts, affinityRepos, i, f)) {
          matchedCount += 1;
          if (!basename(f.path).startsWith(".")) nonDotMatchedCount += 1;
        }
      }
      const inWorkspace = doesSessionBelongToWorkspace(
        ev,
        knownWorkspacePaths,
        input.activeProjectId,
      );
      return { ev, matchedCount, nonDotMatchedCount, inWorkspace };
    });

    if (!hasExplicit && scored.length > 0) {
      const wsPool = scored.filter((s) => s.inWorkspace || s.matchedCount > 0);
      const pool = wsPool.length > 0 ? wsPool : scored;
      const newest = pool[0]!;
      const isActivelyChattingNow = Date.now() - newest.ev.lastActiveMs < 90_000;
      if (isActivelyChattingNow && newest.matchedCount > 0) {
        transcript = newest.ev;
      } else {
        const bestWithSource = pool.find((s) => s.nonDotMatchedCount > 0);
        const bestAnyMatch = pool.find((s) => s.matchedCount > 0);
        transcript = (bestWithSource ?? bestAnyMatch ?? newest).ev;
      }
    }

    const targetSelectedId =
      transcript?.sessionId ?? (hasExplicit ? canonicalExplicit : "");
    const eligible = scored.filter(
      (item) =>
        item.inWorkspace || item.matchedCount > 0 || item.ev.sessionId === targetSelectedId,
    );
    // Order sessions with actual dirty files first (by recency), then recent zero-file sessions
    eligible.sort((a, b) => {
      const aDirty = a.matchedCount > 0 ? 1 : 0;
      const bDirty = b.matchedCount > 0 ? 1 : 0;
      if (aDirty !== bDirty) return bDirty - aDirty;
      return b.ev.lastActiveMs - a.ev.lastActiveMs;
    });

    let zeroFileCount = 0;
    for (const item of eligible) {
      const isSelected = item.ev.sessionId === targetSelectedId;
      if (item.matchedCount === 0 && !isSelected) {
        if (zeroFileCount >= 10) continue;
        zeroFileCount += 1;
      }
      recentSessions.push({
        sessionId: item.ev.sessionId,
        title: item.ev.title,
        updatedAt: new Date(item.ev.lastActiveMs).toISOString(),
        matchedFileCount: item.matchedCount,
      });
    }
  } else if (externalEvidences.length > 0 && hasExplicit && isPaseoNonAgy) {
    transcript = externalEvidences.find((r) => r.sessionId === canonicalExplicit) ?? null;
  }

  const resolvedSessionId =
    transcript?.sessionId ?? (hasExplicit ? canonicalExplicit : "default-session");
  const isStandaloneDefaultSession = !transcript && !hasExplicit;

  const lockDir = join(
    input.dataDir,
    "sessions",
    `${wsKey}--${sanitizeSessionKey(resolvedSessionId)}.lock`,
  );

  return withSessionLock(lockDir, async () => {
    const { path: ledgerPath, ledger, isNew } = await loadOrCreateSessionLedger(
      input.dataDir,
      wsKey,
      resolvedSessionId,
    );

    const startedMs = input.sessionStartedAt
      ? Date.parse(input.sessionStartedAt)
      : transcript?.startedAtMs ?? NaN;

    const { ownedWts: ownedWorktreeKeys, affinityRepos: affinityRepoKeys } = transcript
      ? buildAffinitySets(transcript)
      : { ownedWts: new Set<string>(), affinityRepos: new Set<string>() };

    const matchesTranscript = (idx: number, f: RepoDiffFile): boolean => {
      if (!transcript) return false;
      return matchFileAgainstEvidence(transcript, ownedWorktreeKeys, affinityRepoKeys, idx, f);
    };

    const touchedSet = new Set(ledger.touchedPathKeys);
    let ledgerDirty = false;

    if (isNew) {
      // Seed baselineHashes with pre-existing dirty files NOT belonging to this session.
      // Never sweep files by `sessionStartedAt` on explicit/hook-backed sessions (`hasExplicit`),
      // because reused agents have ancient `createdAt` timestamps spanning days of other sessions' edits.
      for (let i = 0; i < input.files.length; i += 1) {
        const f = input.files[i]!;
        if (isUnsafeKey(f.pathKey)) continue;
        const fromTranscript = matchesTranscript(i, f);
        const afterSessionStart =
          isStandaloneDefaultSession &&
          Number.isFinite(startedMs) &&
          typeof f.mtimeMs === "number" &&
          f.mtimeMs >= startedMs - 1000;

        if (fromTranscript || afterSessionStart) {
          touchedSet.add(f.pathKey);
        } else {
          ledger.baselineHashes[f.pathKey] = f.fileHash;
        }
      }
      ledgerDirty = true;
    } else {
      for (let i = 0; i < input.files.length; i += 1) {
        const f = input.files[i]!;
        if (isUnsafeKey(f.pathKey)) continue;
        if (matchesTranscript(i, f)) {
          if (!touchedSet.has(f.pathKey)) {
            touchedSet.add(f.pathKey);
            ledgerDirty = true;
          }
          continue;
        }
        const baseHash = Object.hasOwn(ledger.baselineHashes, f.pathKey)
          ? ledger.baselineHashes[f.pathKey]
          : undefined;
        const wtOwners = directWorktreeOwners.get(f.repoKey);
        const ownedByOtherSession = Boolean(
          transcript && wtOwners && wtOwners.size > 0 && !wtOwners.has(transcript.sessionId),
        );
        const isSessionLiveNow = transcript
          ? Date.now() - transcript.lastActiveMs <= 10 * 60_000
          : isStandaloneDefaultSession;
        const hasRepoManualEditScope = transcript
          ? !ownedByOtherSession &&
            affinityRepoKeys.has(f.repoKey) &&
            !basename(f.path).startsWith(".")
          : isStandaloneDefaultSession && !basename(f.path).startsWith(".");
        const canAutoPromoteUnmatched =
          isSessionLiveNow && f.uncommitted !== false && hasRepoManualEditScope;

        if (baseHash !== undefined && baseHash !== f.fileHash) {
          if (canAutoPromoteUnmatched) {
            if (!touchedSet.has(f.pathKey)) {
              touchedSet.add(f.pathKey);
              ledgerDirty = true;
            }
          } else {
            ledger.baselineHashes[f.pathKey] = f.fileHash;
            ledgerDirty = true;
          }
        } else if (baseHash === undefined && !touchedSet.has(f.pathKey)) {
          if (!transcript) {
            if (isStandaloneDefaultSession && f.uncommitted !== false && !basename(f.path).startsWith(".")) {
              touchedSet.add(f.pathKey);
            } else {
              ledger.baselineHashes[f.pathKey] = f.fileHash;
            }
            ledgerDirty = true;
          } else {
            const recentThreshold = Math.max(transcript.startedAtMs, Date.now() - 5 * 60_000);
            if (
              canAutoPromoteUnmatched &&
              typeof f.mtimeMs === "number" &&
              f.mtimeMs >= recentThreshold
            ) {
              touchedSet.add(f.pathKey);
            } else {
              ledger.baselineHashes[f.pathKey] = f.fileHash;
            }
            ledgerDirty = true;
          }
        }
      }
    }

    if (ledgerDirty) {
      ledger.touchedPathKeys = [...touchedSet];
      ledger.updatedAt = new Date().toISOString();
      await writeSessionLedger(ledgerPath, ledger);
    }

    let sessionFileCount = 0;
    for (const f of input.files) {
      const inSess = touchedSet.has(f.pathKey);
      f.inCurrentSession = inSess;
      if (inSess) sessionFileCount += 1;
    }

    const selfOpt = recentSessions.find((r) => r.sessionId === resolvedSessionId);
    if (selfOpt) {
      selfOpt.matchedFileCount = sessionFileCount;
    }

    return {
      sessionId: resolvedSessionId,
      sessionFileCount,
      recentSessions,
      files: input.files,
    };
  });
}

export async function findMatchingSessionIdsForPaths(input: {
  dataDir: string;
  rootCwd: RootTarget;
  pathKeys: readonly string[];
}): Promise<string[]> {
  const targetSet = new Set(input.pathKeys.filter(Boolean));
  if (targetSet.size === 0) return [];
  const wsKey = await computeWorkspaceKey(input.rootCwd);
  const sessionsDir = join(input.dataDir, "sessions");
  const prefix = `${wsKey}--`;
  let entries: string[];
  try {
    entries = await readdir(sessionsDir);
  } catch {
    return [];
  }
  const matches: Array<{ sessionId: string; updatedAtMs: number }> = [];
  for (const name of entries) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;
    try {
      const raw = await readFile(join(sessionsDir, name), "utf8");
      const parsed = JSON.parse(raw) as Partial<SessionLedgerFile>;
      if (!parsed.sessionId || parsed.sessionId === "default-session") continue;
      const touched = Array.isArray(parsed.touchedPathKeys) ? parsed.touchedPathKeys : [];
      if (!touched.some((pk) => targetSet.has(pk))) continue;
      const ms = parsed.updatedAt ? Date.parse(parsed.updatedAt) : 0;
      matches.push({ sessionId: parsed.sessionId, updatedAtMs: Number.isFinite(ms) ? ms : 0 });
    } catch {
      // ignore malformed ledger file
    }
  }
  matches.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return matches.map((m) => m.sessionId);
}

const TEST_ONLY_TOP_SEGMENTS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e"]);

/**
 * Automatically extract unit-test & confirmed physical-device verification runs from
 * cached conversation transcripts (`transcript.jsonl`) with zero manual `--stamp` required.
 */
export async function collectTranscriptAutoVerifications(
  repos: readonly DiscoveredRepo[],
  options?: { transcriptRootDir?: string },
): Promise<TranscriptAutoVerificationRun[]> {
  if (repos.length === 0) return [];
  const brainDirs = resolveBrainDirs(options?.transcriptRootDir);

  let recentList: ParsedTranscriptEvidence[];
  try {
    recentList = await listRecentUserTranscripts(brainDirs, 35);
  } catch {
    return [];
  }
  if (recentList.length === 0) return [];

  const realCache = new Map<string, string>();
  const resolveCached = async (p: string): Promise<string> => {
    const hit = realCache.get(p);
    if (hit) return hit;
    const abs = resolve(p);
    const rp = await realpath(abs).catch(() => abs);
    realCache.set(p, rp);
    return rp;
  };

  // Sort repos longest-path-first so nested submodules/worktrees match before parent repos
  const sortedRepos = [...repos].sort((a, b) => b.realPath.length - a.realPath.length);
  const out: TranscriptAutoVerificationRun[] = [];

  for (const ev of recentList) {
    if (ev.autoRuns.length === 0) continue;

    // Precompute unambiguous single-repo fallback for unqualified commands (`npm test`, `go test ./...`)
    let singleWorkspaceRepoReal = "";
    if (ev.workspacePaths.length > 0) {
      const matchedReals = new Set<string>();
      for (const wp of ev.workspacePaths) {
        for (const r of sortedRepos) {
          if (wp === r.realPath || wp === r.entryPath) {
            matchedReals.add(r.realPath);
          }
        }
      }
      if (matchedReals.size === 1) {
        singleWorkspaceRepoReal = [...matchedReals][0]!;
      }
    }

    for (const run of ev.autoRuns) {
      let matchedRepo: DiscoveredRepo | undefined;
      let derivedPrefix = run.pathPrefix;
      const effectiveRawTarget =
        run.rawTargetPath && !isAbsolute(run.rawTargetPath) && singleWorkspaceRepoReal
          ? join(singleWorkspaceRepoReal, run.rawTargetPath)
          : run.rawTargetPath;

      if (effectiveRawTarget && isAbsolute(effectiveRawTarget)) {
        const candReal = await resolveCached(effectiveRawTarget);
        matchedRepo = sortedRepos.find(
          (r) =>
            candReal === r.realPath ||
            candReal.startsWith(`${r.realPath}/`) ||
            candReal === r.entryPath ||
            candReal.startsWith(`${r.entryPath}/`),
        );
        if (matchedRepo && candReal.startsWith(`${matchedRepo.realPath}/`)) {
          const relSub = relative(matchedRepo.realPath, candReal).replaceAll("\\", "/");
          const parts = relSub.split("/").filter(Boolean);
          const firstSeg = (parts[0] ?? "").toLowerCase();
          const isRootTestOrFile =
            TEST_ONLY_TOP_SEGMENTS.has(firstSeg) ||
            (parts.length === 1 && /\.[a-z0-9]+$/i.test(firstSeg));
          if (!isRootTestOrFile && parts.length > 0) {
            const st = await stat(candReal).catch(() => null);
            const subDir = st?.isFile() ? dirname(relSub) : relSub;
            if (subDir && subDir !== ".") {
              const dirPrefix = `${subDir.replace(/\/+$/, "")}/`;
              derivedPrefix = derivedPrefix
                ? `${dirPrefix}${derivedPrefix.replace(/^\/+/, "")}`
                : dirPrefix;
            }
          }
        }
      } else if (!effectiveRawTarget && singleWorkspaceRepoReal) {
        matchedRepo = sortedRepos.find((r) => r.realPath === singleWorkspaceRepoReal);
      }

      if (matchedRepo) {
        out.push({
          kind: run.kind,
          status: run.status,
          atMs: run.atMs,
          targetRealPath: matchedRepo.realPath,
          pathPrefix: derivedPrefix,
          sourceLabel: `auto:${run.sourceLabel}`,
        });
      }
    }
  }

  return out;
}

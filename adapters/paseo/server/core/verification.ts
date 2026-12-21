// AUTO-GENERATED FROM packages/core — run `npm run sync:paseo` to update.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, realpath, rm, stat, writeFile } from "node:fs/promises";
import { delimiter, dirname, basename, isAbsolute, join, relative } from "node:path";
import { computeWorkspaceKey } from "./drafts";
import {
  DEFAULT_UI_LOCALE,
  DEFAULT_VERIFICATION_MODE,
  normalizeUiLocale,
  normalizeVerificationMode,
  type UiLocale,
} from "./i18n";
import { parsePathKey, resolveSafeRealInside } from "./paths";
import type { RootTarget } from "./scanner";
import {
  collectTranscriptAutoVerifications,
  invalidateSessionTranscriptCache,
} from "./session";
import type {
  DeviceChannelKind,
  DiffHunk,
  DiscoveredRepo,
  FileVerificationSummary,
  LineCoverageState,
  ManualVerificationStamp,
  RepoDiffFile,
  RepoVerificationSummary,
  VerificationDisplayMode,
  VerificationLevel,
} from "./types";

const MOBILE_ROOT_MARKERS = [
  "gradlew",
  "AndroidManifest.xml",
  "Podfile",
  "Package.swift",
  "pubspec.yaml",
  "build-profile.json5",
  "app.json",
];

const MOBILE_EXT_RE = /\.(?:kt|java|m|mm|swift|ets)$/i;
const NON_TESTABLE_DOC_OR_ASSET_RE =
  /\.(?:md|mdx|txt|rst|png|jpe?g|gif|webp|svg|ico|mp4|mov|pdf)$/i;

export interface WorkspaceStampsFile {
  workspaceKey: string;
  updatedAt: string;
  repos: Record<string, ManualVerificationStamp>;
  files: Record<string, ManualVerificationStamp>;
}

interface ParsedFileCov {
  e2ePct: number | null;
  simPct: number | null;
  unitPct: number | null;
  executableLines: number;
  uncoveredLines: number[];
  lineMap: Map<number, LineCoverageState>;
  generatedAtMs: number;
  sourceLabel: string;
}

const IOS_SIMULATOR_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IOS_PHYSICAL_UDID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{16}|[0-9a-f]{40})$/i;
const EMULATOR_SERIAL_RE =
  /^(?:emulator-\d+|127\.0\.0\.1:\d+|localhost:\d+|0\.0\.0\.0:\d+|sim|simulator|virtual|avd|genymotion)/i;

export function isPhysicalDeviceSerial(serialRaw: unknown, platformHint?: string): boolean {
  if (typeof serialRaw !== "string") return false;
  const s = serialRaw.trim();
  if (s.length < 6 || EMULATOR_SERIAL_RE.test(s) || IOS_SIMULATOR_UUID_RE.test(s)) {
    return false;
  }
  if (platformHint === "ios") {
    return IOS_PHYSICAL_UDID_RE.test(s);
  }
  if (IOS_PHYSICAL_UDID_RE.test(s)) return true;
  return /^[a-zA-Z0-9._:-]{6,64}$/.test(s);
}

const summaryMetaCache = new Map<string, { mtimeMs: number; text: string }>();

async function readCachedMetaSnippet(metaPath: string): Promise<string | null> {
  try {
    const st = await stat(metaPath);
    const hit = summaryMetaCache.get(metaPath);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.text;
    const raw = await readFile(metaPath, "utf8");
    summaryMetaCache.set(metaPath, { mtimeMs: st.mtimeMs, text: raw });
    return raw;
  } catch {
    return null;
  }
}

async function confirmPhysicalDeviceReport(
  rawObj: Record<string, unknown>,
  covFilePath: string,
): Promise<boolean> {
  if (
    rawObj.is_simulator === true ||
    rawObj.device_type === "simulator" ||
    rawObj.device_type === "emulator"
  ) {
    return false;
  }
  if (
    rawObj.is_real_device === true ||
    rawObj.device_type === "physical" ||
    rawObj.device_type === "real"
  ) {
    return true;
  }

  const covDir = dirname(covFilePath);
  const dirBase = basename(covDir).toLowerCase();
  const platformHint =
    typeof rawObj.platform === "string"
      ? rawObj.platform.toLowerCase()
      : dirBase === "ios" || dirBase === "android"
        ? dirBase
        : undefined;

  const directSerial = rawObj.device_serial ?? rawObj.udid ?? rawObj.serial;
  if (typeof directSerial === "string" && directSerial.trim()) {
    return isPhysicalDeviceSerial(directSerial, platformHint);
  }

  // Inspect sibling or parent `uvs_summary.json` / `run_meta.json` when present
  const metaCandidates = [
    join(covDir, "run_meta.json"),
    join(covDir, "uvs_summary.json"),
    join(dirname(covDir), "uvs_summary.json"),
    join(dirname(covDir), "run_meta.json"),
  ];
  for (const mp of metaCandidates) {
    const txt = await readCachedMetaSnippet(mp);
    if (!txt) continue;
    try {
      const meta = JSON.parse(txt) as Record<string, unknown>;
      if (meta.is_real_device === true || meta.device_type === "physical") return true;
      if (meta.is_simulator === true || meta.device_type === "simulator") return false;
      const platforms = meta.platforms as Record<string, Record<string, unknown>> | undefined;
      if (platforms && platformHint && platforms[platformHint]) {
        const platSerial = platforms[platformHint]?.device_serial ?? platforms[platformHint]?.udid;
        if (typeof platSerial === "string") {
          return isPhysicalDeviceSerial(platSerial, platformHint);
        }
      }
      if (typeof meta.device_serial === "string") {
        return isPhysicalDeviceSerial(meta.device_serial, platformHint);
      }
    } catch {
      // ignore malformed meta json
    }
  }

  return false;
}

interface AutoRunRecord {
  kind: "unit" | "device";
  status: "pass" | "fail";
  atMs: number;
  pathPrefix: string;
  sourceLabel: string;
}

interface ParsedRepoEvidence {
  hasDeviceReport: boolean;
  hasUnitReport: boolean;
  deviceKind?: DeviceChannelKind;
  repoDevicePass?: boolean;
  repoDeviceAtMs?: number;
  repoUnitAtMs?: number;
  unitRuns: AutoRunRecord[];
  deviceRuns: AutoRunRecord[];
  files: Map<string, ParsedFileCov>;
}

const mobileMarkerCache = new Map<string, { expiresAt: number; isMobile: boolean }>();

export async function detectMobileApplicable(
  repo: DiscoveredRepo,
  repoFiles: readonly RepoDiffFile[],
  hasDeviceEvidence: boolean,
): Promise<boolean> {
  if (hasDeviceEvidence) return true;
  if (repoFiles.some((f) => MOBILE_EXT_RE.test(f.path))) return true;
  const cached = mobileMarkerCache.get(repo.realPath);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.isMobile;
  }
  for (const marker of MOBILE_ROOT_MARKERS) {
    if (existsSync(join(repo.entryPath, marker))) {
      mobileMarkerCache.set(repo.realPath, { expiresAt: Date.now() + 60_000, isMobile: true });
      return true;
    }
  }
  let isMobile = false;
  try {
    const entries = await readdir(repo.entryPath);
    if (entries.some((e) => e.endsWith(".xcodeproj") || e.endsWith(".xcworkspace"))) {
      isMobile = true;
    }
  } catch {
    // ignore
  }
  mobileMarkerCache.set(repo.realPath, { expiresAt: Date.now() + 60_000, isMobile });
  return isMobile;
}

export async function loadUiLocale(dataDir: string): Promise<UiLocale> {
  try {
    const raw = JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as {
      lang?: unknown;
    };
    if (raw.lang !== undefined) {
      return normalizeUiLocale(raw.lang);
    }
  } catch {
    // default when config.json not present
  }
  return DEFAULT_UI_LOCALE;
}

export async function saveUiLocale(dataDir: string, lang: UiLocale): Promise<UiLocale> {
  const normalized = normalizeUiLocale(lang);
  return withInterprocessFileLock(join(dataDir, "config.lock"), async () => {
    let existing: Record<string, unknown> = {};
    const cfgPath = join(dataDir, "config.json");
    try {
      const parsed = JSON.parse(await readFile(cfgPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      // create fresh config.json
    }
    existing.lang = normalized;
    await mkdir(dataDir, { recursive: true });
    const tmp = `${cfgPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(existing, null, 2) + "\n", "utf8");
    await rename(tmp, cfgPath);
    return normalized;
  });
}

export async function loadVerificationMode(dataDir: string): Promise<VerificationDisplayMode> {
  try {
    const raw = JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as {
      verificationMode?: unknown;
    };
    if (raw.verificationMode !== undefined) {
      return normalizeVerificationMode(raw.verificationMode);
    }
  } catch {
    // config.json not present
  }
  if (process.env.MRD_VERIFICATION_MODE) {
    return normalizeVerificationMode(process.env.MRD_VERIFICATION_MODE);
  }
  return DEFAULT_VERIFICATION_MODE;
}

export async function saveVerificationMode(
  dataDir: string,
  mode: VerificationDisplayMode,
): Promise<VerificationDisplayMode> {
  const normalized = normalizeVerificationMode(mode);
  return withInterprocessFileLock(join(dataDir, "config.lock"), async () => {
    let existing: Record<string, unknown> = {};
    const cfgPath = join(dataDir, "config.json");
    try {
      const parsed = JSON.parse(await readFile(cfgPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      // create fresh config.json
    }
    existing.verificationMode = normalized;
    await mkdir(dataDir, { recursive: true });
    const tmp = `${cfgPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(existing, null, 2) + "\n", "utf8");
    await rename(tmp, cfgPath);
    return normalized;
  });
}

async function loadConfiguredVerificationDirs(
  dataDir: string,
  extraDirs?: readonly string[],
): Promise<string[]> {
  let fileDirs: string[] = [];
  try {
    const raw = JSON.parse(await readFile(join(dataDir, "config.json"), "utf8")) as {
      verificationDirs?: unknown;
    };
    if (Array.isArray(raw.verificationDirs)) {
      fileDirs = raw.verificationDirs.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // optional config.json not present
  }
  const rawEnv = process.env.MRD_VERIFICATION_DIRS || "";
  const docRootEnv = process.env.AGENT_DOC_ROOT || "";
  const parts = [
    ...rawEnv.split(delimiter),
    ...rawEnv.split(","),
    ...(docRootEnv ? [docRootEnv] : []),
    ...fileDirs,
    join(dataDir, "verification"),
    ...(extraDirs ?? []),
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

/** Parse standard LCOV (`SF:` + `DA:line,hits`) into per-file line hit maps. */
export function parseLcovContent(
  lcovText: string,
  repoRealPath: string,
): Map<string, Map<number, number>> {
  const byRelPath = new Map<string, Map<number, number>>();
  let currentMap: Map<number, number> | null = null;

  for (const raw of lcovText.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      const sfRaw = line.slice(3).trim();
      let rel = sfRaw;
      if (isAbsolute(sfRaw)) {
        const r = relative(repoRealPath, sfRaw).replaceAll("\\", "/");
        rel = !r.startsWith("..") ? r : sfRaw;
      } else {
        rel = sfRaw.replace(/^\.\//, "").replaceAll("\\", "/");
      }
      currentMap = byRelPath.get(rel) ?? new Map<number, number>();
      byRelPath.set(rel, currentMap);
    } else if (line.startsWith("DA:") && currentMap) {
      const parts = line.slice(3).split(",");
      const ln = Number.parseInt(parts[0] ?? "", 10);
      const hits = Number.parseInt(parts[1] ?? "0", 10);
      if (Number.isFinite(ln) && ln > 0 && Number.isFinite(hits)) {
        currentMap.set(ln, (currentMap.get(ln) ?? 0) + hits);
      }
    } else if (line === "end_of_record") {
      currentMap = null;
    }
  }
  return byRelPath;
}

/** Parse open `pp_diff_coverage.v1` / `diff_coverage.json` report format. */
function ingestDiffCoverageJson(
  rawObj: Record<string, unknown>,
  fallbackMtimeMs: number,
  targetMap: Map<string, ParsedFileCov>,
  isPhysicalDevice: boolean,
): { hasPhysicalDevice: boolean; hasUnit: boolean; generatedAtMs: number } {
  const genStr = typeof rawObj.generated_at === "string" ? Date.parse(rawObj.generated_at) : NaN;
  const generatedAtMs = Number.isFinite(genStr) ? genStr : fallbackMtimeMs;
  const filesArr = Array.isArray(rawObj.files) ? rawObj.files : [];
  let hasPhysicalDevice = false;
  let hasUnit = false;

  for (const item of filesArr) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    const relPath = typeof f.file === "string" ? f.file.replaceAll("\\", "/") : "";
    if (!relPath) continue;

    const existing = targetMap.get(relPath);
    if (existing && existing.generatedAtMs > generatedAtMs) continue;

    const execLines = typeof f.executable_lines === "number" ? f.executable_lines : 0;
    const rawE2ePct = typeof f.e2e_pct === "number" ? f.e2e_pct : null;
    const mergedPct = typeof f.merged_pct === "number" ? f.merged_pct : null;
    const uncov = Array.isArray(f.uncovered_lines)
      ? f.uncovered_lines
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0)
      : [];

    const lineMap = new Map<number, LineCoverageState>();
    let unitHitLines = 0;
    let sawUnitHits = false;
    let sawE2eHits = typeof f.e2e_covered_lines === "number" && f.e2e_covered_lines > 0;

    if (Array.isArray(f.lines)) {
      for (const lRaw of f.lines) {
        if (!lRaw || typeof lRaw !== "object") continue;
        const lObj = lRaw as Record<string, unknown>;
        const ln = Number(lObj.line);
        if (!Number.isInteger(ln) || ln <= 0) continue;
        const st = lObj.status;
        const uHits = typeof lObj.unit_hits === "number" ? lObj.unit_hits : 0;
        const eHits = typeof lObj.e2e_hits === "number" ? lObj.e2e_hits : 0;
        if (uHits > 0) {
          sawUnitHits = true;
          unitHitLines += 1;
        }
        if (eHits > 0) sawE2eHits = true;
        if (st === "e2e") {
          if (isPhysicalDevice) {
            lineMap.set(ln, "e2e");
          } else if (uHits > 0) {
            lineMap.set(ln, "unit_only");
          }
        } else if (st === "unit_only" || st === "uncovered" || st === "non_exec") {
          lineMap.set(ln, st);
        }
      }
    }

    if (isPhysicalDevice && (sawE2eHits || rawE2ePct !== null)) {
      hasPhysicalDevice = true;
    }
    const computedUnitPct = sawUnitHits
      ? execLines > 0
        ? Math.round((unitHitLines / execLines) * 1000) / 10
        : 100
      : mergedPct !== null && mergedPct > (rawE2ePct ?? 0)
        ? mergedPct
        : null;
    if (computedUnitPct !== null) hasUnit = true;

    targetMap.set(relPath, {
      e2ePct: isPhysicalDevice ? rawE2ePct : null,
      simPct: !isPhysicalDevice ? rawE2ePct : (existing?.simPct ?? null),
      unitPct: computedUnitPct,
      executableLines: execLines,
      uncoveredLines: uncov,
      lineMap,
      generatedAtMs,
      sourceLabel: isPhysicalDevice ? "diff_coverage.json (real-device)" : "diff_coverage.json (simulator)",
    });
  }

  return { hasPhysicalDevice, hasUnit, generatedAtMs };
}

const SKIP_EXTERNAL_DIRS = new Set([
  "node_modules",
  ".git",
  "DerivedData",
  "Pods",
  "build",
  "dist",
  "comics",
  "keyframes",
  "frames",
  "videos",
]);

interface ExternalDiscoveredArtifacts {
  diffCovFiles: string[];
  openVerFiles: string[];
  summaryFiles: string[];
  uvsFiles: string[];
  unitLcovFiles: string[];
}

interface CachedExtCovRecord {
  mtimeMs: number;
  targetReal: string;
  raw: Record<string, unknown>;
  isPhysical: boolean;
}

let extDirWalkCache: {
  key: string;
  expiresAt: number;
  artifacts: ExternalDiscoveredArtifacts;
} | null = null;
const extCovParseCache = new Map<string, CachedExtCovRecord>();
const extSummaryParseCache = new Map<
  string,
  { mtimeMs: number; targetReal: string; status: "pass" | "fail"; lcovPath: string }
>();
const extUvsParseCache = new Map<
  string,
  { mtimeMs: number; targetReal: string; runs: Array<{ status: "pass" | "fail" }> }
>();
const inRepoJUnitCache = new Map<
  string,
  { expiresAt: number; unitRuns: AutoRunRecord[]; deviceRuns: AutoRunRecord[] }
>();
const lcovParsedCache = new Map<
  string,
  {
    mtimeMs: number;
    text: string;
    byRepoReal: Map<string, Map<string, Map<number, number>>>;
  }
>();

async function readAndParseCachedLcov(
  lcovPath: string,
  repoRealPath: string,
): Promise<{ mtimeMs: number; lcovMap: Map<string, Map<number, number>>; matchesRepo: boolean } | null> {
  try {
    const st = await stat(lcovPath);
    let cached = lcovParsedCache.get(lcovPath);
    if (!cached || cached.mtimeMs !== st.mtimeMs) {
      const text = await readFile(lcovPath, "utf8");
      cached = { mtimeMs: st.mtimeMs, text, byRepoReal: new Map() };
      if (lcovParsedCache.size > 32) lcovParsedCache.clear();
      lcovParsedCache.set(lcovPath, cached);
    }
    let lcovMap = cached.byRepoReal.get(repoRealPath);
    if (!lcovMap) {
      lcovMap = parseLcovContent(cached.text, repoRealPath);
      cached.byRepoReal.set(repoRealPath, lcovMap);
    }
    return {
      mtimeMs: cached.mtimeMs,
      lcovMap,
      matchesRepo: cached.text.includes(repoRealPath),
    };
  } catch {
    return null;
  }
}

export function invalidateVerificationCache(): void {
  extDirWalkCache = null;
  extCovParseCache.clear();
  extSummaryParseCache.clear();
  extUvsParseCache.clear();
  inRepoJUnitCache.clear();
  lcovParsedCache.clear();
  mobileMarkerCache.clear();
  summaryMetaCache.clear();
  invalidateSessionTranscriptCache({ keepStatValidatedJsonl: true });
}

function parseJUnitXmlCounts(xmlText: string): { tests: number; failed: number } {
  let tests = 0;
  let failed = 0;
  for (const m of xmlText.matchAll(/<testsuite\b([^>]*)>/gi)) {
    const attrs = m[1] ?? "";
    const tM = attrs.match(/\btests="(\d+)"/i);
    const fM = attrs.match(/\bfailures="(\d+)"/i);
    const eM = attrs.match(/\berrors="(\d+)"/i);
    if (tM?.[1]) tests += Number.parseInt(tM[1], 10);
    if (fM?.[1]) failed += Number.parseInt(fM[1], 10);
    if (eM?.[1]) failed += Number.parseInt(eM[1], 10);
  }
  return { tests, failed };
}

async function scanJUnitDir(dirPath: string): Promise<{ tests: number; failed: number; maxMtimeMs: number }> {
  let totalTests = 0;
  let totalFailed = 0;
  let maxMtimeMs = 0;
  const walkXml = async (cur: string, depth: number) => {
    if (depth > 2) return;
    let entries;
    try {
      entries = await readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries.slice(0, 64)) {
      const full = join(cur, ent.name);
      if (ent.isFile() && ent.name.endsWith(".xml") && /^(?:TEST-|.*junit)/i.test(ent.name)) {
        try {
          const st = await stat(full);
          if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
          const xml = await readFile(full, "utf8");
          const c = parseJUnitXmlCounts(xml);
          totalTests += c.tests;
          totalFailed += c.failed;
        } catch {
          // ignore unreadable xml
        }
      } else if (ent.isDirectory() && depth < 2 && !ent.name.startsWith(".")) {
        await walkXml(full, depth + 1);
      }
    }
  };
  await walkXml(dirPath, 0);
  return { tests: totalTests, failed: totalFailed, maxMtimeMs };
}

async function collectInRepoAutoRuns(
  repo: DiscoveredRepo,
): Promise<{ unitRuns: AutoRunRecord[]; deviceRuns: AutoRunRecord[] }> {
  const cached = inRepoJUnitCache.get(repo.realPath);
  if (cached && Date.now() < cached.expiresAt) {
    return { unitRuns: cached.unitRuns, deviceRuns: cached.deviceRuns };
  }

  const unitRuns: AutoRunRecord[] = [];
  const deviceRuns: AutoRunRecord[] = [];

  // 1. Root-level standard JUnit report dirs (`build/test-results`, `target/surefire-reports`, `test-results`)
  for (const relDir of ["build/test-results", "target/surefire-reports", "test-results"]) {
    const absDir = join(repo.entryPath, relDir);
    if (!existsSync(absDir)) continue;
    const stats = await scanJUnitDir(absDir);
    if (stats.tests > 0 && stats.maxMtimeMs > 0) {
      unitRuns.push({
        kind: "unit",
        status: stats.failed > 0 ? "fail" : "pass",
        atMs: stats.maxMtimeMs,
        pathPrefix: "",
        sourceLabel: "JUnit XML",
      });
    }
  }

  // 2. 1-level child module JUnit dirs (Gradle `<module>/build/test-results` / Maven `<module>/target/surefire-reports`)
  try {
    const rootEntries = await readdir(repo.entryPath, { withFileTypes: true });
    for (const ent of rootEntries) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || SKIP_EXTERNAL_DIRS.has(ent.name)) {
        continue;
      }
      for (const subRel of ["build/test-results", "target/surefire-reports"]) {
        const modDir = join(repo.entryPath, ent.name, subRel);
        if (!existsSync(modDir)) continue;
        const stats = await scanJUnitDir(modDir);
        if (stats.tests > 0 && stats.maxMtimeMs > 0) {
          unitRuns.push({
            kind: "unit",
            status: stats.failed > 0 ? "fail" : "pass",
            atMs: stats.maxMtimeMs,
            pathPrefix: `${ent.name}/`,
            sourceLabel: `JUnit XML (${ent.name})`,
          });
        }
      }
    }
  } catch {
    // ignore
  }

  // 3. Standard local `phone_pilot` `.recordings/runs/<run>/run_meta.json` (physical device only!)
  const recRunsDir = join(repo.entryPath, ".recordings", "runs");
  if (existsSync(recRunsDir)) {
    try {
      const runDirs = await readdir(recRunsDir, { withFileTypes: true });
      for (const rd of runDirs.filter((d) => d.isDirectory()).slice(-6)) {
        const metaPath = join(recRunsDir, rd.name, "run_meta.json");
        const txt = await readCachedMetaSnippet(metaPath);
        if (!txt) continue;
        const st = await stat(metaPath).catch(() => null);
        const meta = JSON.parse(txt) as Record<string, unknown>;
        if (
          meta.dry_route === true ||
          meta.execution_mode === "dry_confirm" ||
          (typeof meta.cases_count === "number" && meta.cases_count <= 0)
        ) {
          continue;
        }
        const serial = meta.device_serial ?? meta.udid ?? meta.serial;
        const plat = typeof meta.platform === "string" ? meta.platform.toLowerCase() : undefined;
        if (isPhysicalDeviceSerial(serial, plat) && st) {
          const passed = meta.ok === true || meta.status === "COMPLETED" || meta.status === "PASSED";
          deviceRuns.push({
            kind: "device",
            status: passed ? "pass" : "fail",
            atMs: st.mtimeMs,
            pathPrefix: "",
            sourceLabel: "phone_pilot run_meta.json (real-device)",
          });
        }
      }
    } catch {
      // ignore
    }
  }

  inRepoJUnitCache.set(repo.realPath, {
    expiresAt: Date.now() + 20_000,
    unitRuns,
    deviceRuns,
  });
  return { unitRuns, deviceRuns };
}

function ingestLcovMapIntoEvidence(
  lcovMap: Map<string, Map<number, number>>,
  mtimeMs: number,
  ev: ParsedRepoEvidence,
  sourceLabel: string,
): void {
  if (lcovMap.size === 0) return;
  ev.hasUnitReport = true;
  ev.repoUnitAtMs = Math.max(ev.repoUnitAtMs ?? 0, mtimeMs);
  for (const [relFile, lineHits] of lcovMap) {
    const existing = ev.files.get(relFile);
    const lineMap = existing ? new Map(existing.lineMap) : new Map<number, LineCoverageState>();
    let total = 0;
    let hit = 0;
    const uncov: number[] = [];
    for (const [ln, count] of lineHits) {
      total += 1;
      if (count > 0) {
        hit += 1;
        if (lineMap.get(ln) !== "e2e") {
          lineMap.set(ln, "unit_only");
        }
      } else {
        uncov.push(ln);
        if (!lineMap.has(ln)) {
          lineMap.set(ln, "uncovered");
        }
      }
    }
    const computedPct = total > 0 ? Math.round((hit / total) * 1000) / 10 : 100;
    if (existing && existing.e2ePct !== null) {
      // Merge unit coverage into existing physical device coverage without erasing e2ePct
      if (mtimeMs >= existing.generatedAtMs - 5000 || existing.unitPct === null) {
        existing.unitPct = computedPct;
        existing.lineMap = lineMap;
      }
      continue;
    }
    if (existing && existing.generatedAtMs > mtimeMs) continue;
    ev.files.set(relFile, {
      e2ePct: existing?.e2ePct ?? null,
      simPct: existing?.simPct ?? null,
      unitPct: computedPct,
      executableLines: total,
      uncoveredLines: uncov,
      lineMap,
      generatedAtMs: mtimeMs,
      sourceLabel,
    });
  }
}

async function findExternalVerificationFiles(
  searchDirs: readonly string[],
): Promise<ExternalDiscoveredArtifacts> {
  const cacheKey = searchDirs.join("|");
  if (extDirWalkCache && extDirWalkCache.key === cacheKey && Date.now() < extDirWalkCache.expiresAt) {
    return extDirWalkCache.artifacts;
  }
  const artifacts: ExternalDiscoveredArtifacts = {
    diffCovFiles: [],
    openVerFiles: [],
    summaryFiles: [],
    uvsFiles: [],
    unitLcovFiles: [],
  };
  const walk = async (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subDirs: string[] = [];
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.name !== ".mrd") continue;
      if (SKIP_EXTERNAL_DIRS.has(ent.name)) continue;
      const full = join(dir, ent.name);
      if (ent.isFile()) {
        if (ent.name === "diff_coverage.json") {
          artifacts.diffCovFiles.push(full);
        } else if (
          ent.name === "verification.json" ||
          ent.name.endsWith(".verification.json")
        ) {
          artifacts.openVerFiles.push(full);
        } else if (ent.name === "summary.json") {
          artifacts.summaryFiles.push(full);
        } else if (ent.name === "uvs_summary.json") {
          artifacts.uvsFiles.push(full);
        } else if (
          ent.name === "lcov.info" ||
          (ent.name.endsWith(".lcov") && /unit/i.test(ent.name) && !/e2e/i.test(ent.name))
        ) {
          artifacts.unitLcovFiles.push(full);
        }
      } else if (ent.isDirectory() && depth < 4) {
        subDirs.push(full);
      }
    }
    if (subDirs.length > 0) {
      await Promise.all(subDirs.map((d) => walk(d, depth + 1)));
    }
  };
  await Promise.all(searchDirs.map((d) => walk(d, 1)));
  extDirWalkCache = { key: cacheKey, expiresAt: Date.now() + 30_000, artifacts };
  return artifacts;
}

/** Parse open `.mrd/verification.json` (`schemaVersion: 1`) report format. */
async function ingestOpenVerificationJson(
  rawObj: Record<string, unknown>,
  fallbackMtimeMs: number,
  repo: DiscoveredRepo,
  ev: ParsedRepoEvidence,
  sourceName = ".mrd/verification.json",
): Promise<void> {
  const genRaw = rawObj.generatedAt ?? rawObj.generated_at;
  const parsedTs =
    typeof genRaw === "number" && Number.isFinite(genRaw)
      ? genRaw
      : typeof genRaw === "string"
        ? Date.parse(genRaw)
        : NaN;
  const generatedAtMs = Number.isFinite(parsedTs) ? parsedTs : fallbackMtimeMs;

  const normalizeFileEntries = (
    rawFiles: unknown,
  ): Array<{ relPath: string; entry: Record<string, unknown> }> => {
    const out: Array<{ relPath: string; entry: Record<string, unknown> }> = [];
    if (!rawFiles || typeof rawFiles !== "object") return out;
    if (Array.isArray(rawFiles)) {
      for (const item of rawFiles) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const p = typeof rec.file === "string" ? rec.file : typeof rec.path === "string" ? rec.path : "";
        const norm = p.replace(/^\.\//, "").replaceAll("\\", "/").trim();
        if (norm && !norm.startsWith("..") && !isAbsolute(norm)) {
          out.push({ relPath: norm, entry: rec });
        }
      }
    } else {
      for (const [k, v] of Object.entries(rawFiles as Record<string, unknown>)) {
        if (isUnsafeObjectKey(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
        const norm = k.replace(/^\.\//, "").replaceAll("\\", "/").trim();
        if (norm && !norm.startsWith("..") && !isAbsolute(norm)) {
          out.push({ relPath: norm, entry: v as Record<string, unknown> });
        }
      }
    }
    return out;
  };

  const toLineList = (arr: unknown): number[] =>
    Array.isArray(arr)
      ? arr.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)
      : [];

  // 1. Unit channel (`rawObj.unit`)
  if (rawObj.unit && typeof rawObj.unit === "object" && !Array.isArray(rawObj.unit)) {
    const uObj = rawObj.unit as Record<string, unknown>;
    const uStatus = uObj.status === "pass" || uObj.status === "fail" ? uObj.status : null;
    if (uStatus) {
      ev.hasUnitReport = true;
      ev.repoUnitAtMs = Math.max(ev.repoUnitAtMs ?? 0, generatedAtMs);
      ev.unitRuns.push({
        kind: "unit",
        status: uStatus,
        atMs: generatedAtMs,
        pathPrefix: "",
        sourceLabel: `${sourceName} (unit)`,
      });
    }
    if (typeof uObj.lcovPath === "string" && uObj.lcovPath.trim()) {
      const safeLcov = await resolveSafeRealInside(repo.entryPath, uObj.lcovPath.trim());
      if (safeLcov) {
        const parsedLcov = await readAndParseCachedLcov(safeLcov, repo.realPath);
        if (parsedLcov) {
          ingestLcovMapIntoEvidence(
            parsedLcov.lcovMap,
            generatedAtMs,
            ev,
            `${sourceName} -> ${basename(safeLcov)}`,
          );
        }
      }
    }
    const uFiles = normalizeFileEntries(uObj.files);
    for (const { relPath, entry } of uFiles) {
      ev.hasUnitReport = true;
      const covered = toLineList(entry.coveredLines ?? entry.covered_lines);
      const uncovered = toLineList(entry.uncoveredLines ?? entry.uncovered_lines);
      const explicitPct =
        typeof entry.coveragePct === "number"
          ? entry.coveragePct
          : typeof entry.pct === "number"
            ? entry.pct
            : null;
      const totalLines = covered.length + uncovered.length;
      const computedPct =
        explicitPct !== null
          ? Math.max(0, Math.min(100, Math.round(explicitPct * 10) / 10))
          : totalLines > 0
            ? Math.round((covered.length / totalLines) * 1000) / 10
            : uStatus === "pass"
              ? 100
              : null;

      const existing = ev.files.get(relPath);
      const lineMap = existing ? new Map(existing.lineMap) : new Map<number, LineCoverageState>();
      for (const ln of covered) {
        if (lineMap.get(ln) !== "e2e") lineMap.set(ln, "unit_only");
      }
      for (const ln of uncovered) {
        if (!lineMap.has(ln)) lineMap.set(ln, "uncovered");
      }
      const mergedUncov = existing
        ? [...new Set([...existing.uncoveredLines.filter((l) => !covered.includes(l)), ...uncovered])]
        : uncovered;
      ev.files.set(relPath, {
        e2ePct: existing?.e2ePct ?? null,
        simPct: existing?.simPct ?? null,
        unitPct: computedPct ?? existing?.unitPct ?? null,
        executableLines: Math.max(existing?.executableLines ?? 0, totalLines),
        uncoveredLines: mergedUncov,
        lineMap,
        generatedAtMs: Math.max(existing?.generatedAtMs ?? 0, generatedAtMs),
        sourceLabel: `${sourceName} (unit)`,
      });
    }
  }

  // 2. Device / E2E channels (`rawObj.device` and/or `rawObj.e2e`)
  const channelBlocks: Array<{ block: Record<string, unknown>; defaultType: string }> = [];
  if (rawObj.e2e && typeof rawObj.e2e === "object" && !Array.isArray(rawObj.e2e)) {
    channelBlocks.push({ block: rawObj.e2e as Record<string, unknown>, defaultType: "e2e" });
  }
  if (rawObj.device && typeof rawObj.device === "object" && !Array.isArray(rawObj.device)) {
    channelBlocks.push({ block: rawObj.device as Record<string, unknown>, defaultType: "physical" });
  }

  for (const { block: dObj, defaultType } of channelBlocks) {
    const rawType = (
      typeof dObj.deviceType === "string"
        ? dObj.deviceType
        : typeof dObj.device_type === "string"
          ? dObj.device_type
          : defaultType
    )
      .trim()
      .toLowerCase();
    const devId =
      dObj.deviceId ?? dObj.device_id ?? dObj.device_serial ?? dObj.udid ?? dObj.serial;
    const platHint = typeof dObj.platform === "string" ? dObj.platform.toLowerCase() : undefined;
    const dStatus = dObj.status === "pass" || dObj.status === "fail" ? dObj.status : null;

    let effectiveKind: "physical" | "e2e" | "simulator" = "simulator";
    if (rawType === "e2e") {
      effectiveKind = "e2e";
    } else if (
      rawType === "simulator" ||
      rawType === "emulator" ||
      dObj.isSimulator === true ||
      dObj.is_simulator === true
    ) {
      effectiveKind = "simulator";
    } else if (typeof devId === "string" && devId.trim()) {
      effectiveKind = isPhysicalDeviceSerial(devId, platHint) ? "physical" : "simulator";
    } else if (dObj.isRealDevice === true || dObj.is_real_device === true) {
      effectiveKind = "physical";
    }

    if (effectiveKind === "physical" || effectiveKind === "e2e") {
      ev.hasDeviceReport = true;
      ev.repoDeviceAtMs = Math.max(ev.repoDeviceAtMs ?? 0, generatedAtMs);
      if (effectiveKind === "physical") {
        ev.deviceKind = "physical";
      } else if (ev.deviceKind !== "physical") {
        ev.deviceKind = "e2e";
      }
      if (dStatus) {
        ev.deviceRuns.push({
          kind: "device",
          status: dStatus,
          atMs: generatedAtMs,
          pathPrefix: "",
          sourceLabel: `${sourceName} (${effectiveKind})`,
        });
      }
    }

    if (typeof dObj.lcovPath === "string" && dObj.lcovPath.trim()) {
      const safeLcov = await resolveSafeRealInside(repo.entryPath, dObj.lcovPath.trim());
      if (safeLcov) {
        const parsedLcov = await readAndParseCachedLcov(safeLcov, repo.realPath);
        if (parsedLcov) {
          for (const [relFile, lineHits] of parsedLcov.lcovMap) {
            const existing = ev.files.get(relFile);
            const lineMap = existing ? new Map(existing.lineMap) : new Map<number, LineCoverageState>();
            let total = 0;
            let hit = 0;
            const uncov: number[] = [];
            for (const [ln, count] of lineHits) {
              total += 1;
              if (count > 0) {
                hit += 1;
                if (effectiveKind !== "simulator") lineMap.set(ln, "e2e");
              } else {
                uncov.push(ln);
                if (!lineMap.has(ln)) lineMap.set(ln, "uncovered");
              }
            }
            const pct = total > 0 ? Math.round((hit / total) * 1000) / 10 : 100;
            ev.files.set(relFile, {
              e2ePct: effectiveKind !== "simulator" ? pct : (existing?.e2ePct ?? null),
              simPct: effectiveKind === "simulator" ? pct : (existing?.simPct ?? null),
              unitPct: existing?.unitPct ?? null,
              executableLines: Math.max(existing?.executableLines ?? 0, total),
              uncoveredLines: uncov,
              lineMap,
              generatedAtMs: Math.max(existing?.generatedAtMs ?? 0, generatedAtMs),
              sourceLabel: `${sourceName} (${effectiveKind})`,
            });
          }
        }
      }
    }

    const dFiles = normalizeFileEntries(dObj.files);
    for (const { relPath, entry } of dFiles) {
      const covered = toLineList(entry.coveredLines ?? entry.covered_lines);
      const uncovered = toLineList(entry.uncoveredLines ?? entry.uncovered_lines);
      const explicitPct =
        typeof entry.coveragePct === "number"
          ? entry.coveragePct
          : typeof entry.pct === "number"
            ? entry.pct
            : null;
      const totalLines = covered.length + uncovered.length;
      const computedPct =
        explicitPct !== null
          ? Math.max(0, Math.min(100, Math.round(explicitPct * 10) / 10))
          : totalLines > 0
            ? Math.round((covered.length / totalLines) * 1000) / 10
            : dStatus === "pass"
              ? 100
              : null;

      const existing = ev.files.get(relPath);
      const lineMap = existing ? new Map(existing.lineMap) : new Map<number, LineCoverageState>();
      if (effectiveKind !== "simulator") {
        for (const ln of covered) lineMap.set(ln, "e2e");
      }
      for (const ln of uncovered) {
        if (!lineMap.has(ln)) lineMap.set(ln, "uncovered");
      }
      const mergedUncov = existing
        ? [...new Set([...existing.uncoveredLines.filter((l) => !covered.includes(l)), ...uncovered])]
        : uncovered;
      ev.files.set(relPath, {
        e2ePct:
          effectiveKind !== "simulator"
            ? (computedPct ?? existing?.e2ePct ?? null)
            : (existing?.e2ePct ?? null),
        simPct:
          effectiveKind === "simulator"
            ? (computedPct ?? existing?.simPct ?? null)
            : (existing?.simPct ?? null),
        unitPct: existing?.unitPct ?? null,
        executableLines: Math.max(existing?.executableLines ?? 0, totalLines),
        uncoveredLines: mergedUncov,
        lineMap,
        generatedAtMs: Math.max(existing?.generatedAtMs ?? 0, generatedAtMs),
        sourceLabel: `${sourceName} (${effectiveKind})`,
      });
    }
  }
}

async function collectRepoEvidence(
  repos: readonly DiscoveredRepo[],
  externalDirs: readonly string[],
): Promise<Map<string, ParsedRepoEvidence>> {
  const byRealRepo = new Map<string, ParsedRepoEvidence>();
  const repoByReal = new Map<string, DiscoveredRepo>();
  for (const r of repos) {
    repoByReal.set(r.realPath, r);
    byRealRepo.set(r.realPath, {
      hasDeviceReport: false,
      hasUnitReport: false,
      unitRuns: [],
      deviceRuns: [],
      files: new Map(),
    });
  }

  // 1. Check standard in-repo locations in parallel across target repos
  await Promise.all(
    repos.map(async (repo) => {
      const ev = byRealRepo.get(repo.realPath)!;
      const inRepoAuto = await collectInRepoAutoRuns(repo);
      ev.unitRuns.push(...inRepoAuto.unitRuns);
      ev.deviceRuns.push(...inRepoAuto.deviceRuns);
      if (inRepoAuto.deviceRuns.length > 0) {
        ev.hasDeviceReport = true;
        ev.deviceKind = "physical";
      }
      if (inRepoAuto.unitRuns.length > 0) ev.hasUnitReport = true;

      // Open protocol `.mrd/verification.json` & `.git/info/verification.json`
      const openCandidates = [
        join(repo.entryPath, ".mrd", "verification.json"),
        join(repo.entryPath, ".git", "info", "verification.json"),
      ];
      for (const openPath of openCandidates) {
        try {
          const st = await stat(openPath);
          const parsed = JSON.parse(await readFile(openPath, "utf8")) as Record<string, unknown>;
          await ingestOpenVerificationJson(parsed, st.mtimeMs, repo, ev);
        } catch {
          // optional open verification file not present
        }
      }

      const jsonCandidates = [
        join(repo.entryPath, ".git", "info", "diff_coverage.json"),
        join(repo.entryPath, "coverage", "diff_coverage.json"),
        join(repo.entryPath, "build", "reports", "diff_coverage.json"),
      ];
      for (const cand of jsonCandidates) {
        try {
          const st = await stat(cand);
          const parsed = JSON.parse(await readFile(cand, "utf8")) as Record<string, unknown>;
          const isPhysical = await confirmPhysicalDeviceReport(parsed, cand);
          const res = ingestDiffCoverageJson(parsed, st.mtimeMs, ev.files, isPhysical);
          if (res.hasPhysicalDevice) {
            ev.hasDeviceReport = true;
            ev.deviceKind = "physical";
            ev.repoDeviceAtMs = Math.max(ev.repoDeviceAtMs ?? 0, res.generatedAtMs);
          }
          if (res.hasUnit) {
            ev.hasUnitReport = true;
            ev.repoUnitAtMs = Math.max(ev.repoUnitAtMs ?? 0, res.generatedAtMs);
          }
        } catch {
          // not present
        }
      }

      // Standard LCOV unit coverage files (cached by mtimeMs)
      const lcovCandidates = [
        join(repo.entryPath, "coverage", "lcov.info"),
        join(repo.entryPath, "lcov.info"),
        join(repo.entryPath, ".coverage", "lcov.info"),
      ];
      for (const lcovPath of lcovCandidates) {
        const parsedLcov = await readAndParseCachedLcov(lcovPath, repo.realPath);
        if (parsedLcov) {
          ingestLcovMapIntoEvidence(parsedLcov.lcovMap, parsedLcov.mtimeMs, ev, "lcov.info");
        }
      }
    }),
  );

  // 2. Check external verification directories (`MRD_VERIFICATION_DIRS` / `AGENT_DOC_ROOT`)
  const extArtifacts = await findExternalVerificationFiles(externalDirs);
  const extraLcovFromSummaries: Array<{ lcovPath: string; targetReal: string }> = [];

  for (const extPath of extArtifacts.diffCovFiles) {
    try {
      const st = await stat(extPath);
      let cached = extCovParseCache.get(extPath);
      if (!cached || cached.mtimeMs !== st.mtimeMs) {
        const raw = JSON.parse(await readFile(extPath, "utf8")) as Record<string, unknown>;
        if (typeof raw.repo_path !== "string") continue;
        const targetReal = await realpath(raw.repo_path).catch(() => raw.repo_path as string);
        const isPhysical = await confirmPhysicalDeviceReport(raw, extPath);
        cached = { mtimeMs: st.mtimeMs, targetReal, raw, isPhysical };
        extCovParseCache.set(extPath, cached);
      }
      const ev = byRealRepo.get(cached.targetReal);
      if (!ev) continue;
      const res = ingestDiffCoverageJson(cached.raw, cached.mtimeMs, ev.files, cached.isPhysical);
      if (res.hasPhysicalDevice) {
        ev.hasDeviceReport = true;
        ev.deviceKind = "physical";
        ev.repoDeviceAtMs = Math.max(ev.repoDeviceAtMs ?? 0, res.generatedAtMs);
      }
      if (res.hasUnit) {
        ev.hasUnitReport = true;
        ev.repoUnitAtMs = Math.max(ev.repoUnitAtMs ?? 0, res.generatedAtMs);
      }
    } catch {
      // ignore unreadable external json
    }
  }

  // 2a-open. External `.mrd/verification.json` / `*.verification.json` with `repoPath` / `repo`
  for (const openExtPath of extArtifacts.openVerFiles) {
    try {
      const st = await stat(openExtPath);
      const raw = JSON.parse(await readFile(openExtPath, "utf8")) as Record<string, unknown>;
      const repoRef =
        typeof raw.repoPath === "string"
          ? raw.repoPath
          : typeof raw.repo_path === "string"
            ? raw.repo_path
            : typeof raw.repo === "string"
              ? raw.repo
              : "";
      if (!repoRef) continue;
      const targetReal = await realpath(repoRef).catch(() => repoRef);
      const ev = byRealRepo.get(targetReal);
      const targetRepo = repoByReal.get(targetReal);
      if (!ev || !targetRepo) continue;
      await ingestOpenVerificationJson(raw, st.mtimeMs, targetRepo, ev, basename(openExtPath));
    } catch {
      // ignore unreadable external verification json
    }
  }

  // 2b. External test runner `summary.json` (e.g. XCTest sandbox runner `{ repo, results: [{ passed }] }`)
  for (const sumPath of extArtifacts.summaryFiles) {
    try {
      const st = await stat(sumPath);
      let cached = extSummaryParseCache.get(sumPath);
      if (!cached || cached.mtimeMs !== st.mtimeMs) {
        const raw = JSON.parse(await readFile(sumPath, "utf8")) as Record<string, unknown>;
        const repoStr =
          typeof raw.repo === "string"
            ? raw.repo
            : typeof raw.repo_path === "string"
              ? raw.repo_path
              : "";
        const resultsArr = Array.isArray(raw.results) ? raw.results : [];
        if (
          !repoStr ||
          resultsArr.length === 0 ||
          !resultsArr.every(
            (r) => r && typeof r === "object" && typeof (r as Record<string, unknown>).passed === "boolean",
          )
        ) {
          continue;
        }
        const targetReal = await realpath(repoStr).catch(() => repoStr);
        const missingMethods = Array.isArray(raw.missing_expected_methods)
          ? raw.missing_expected_methods.length
          : 0;
        const allPassed =
          raw.source_unchanged !== false &&
          missingMethods === 0 &&
          resultsArr.every((r) => (r as Record<string, unknown>).passed === true);
        cached = {
          mtimeMs: st.mtimeMs,
          targetReal,
          status: allPassed ? "pass" : "fail",
          lcovPath: typeof raw.coverage_lcov === "string" ? raw.coverage_lcov : "",
        };
        extSummaryParseCache.set(sumPath, cached);
      }
      const ev = byRealRepo.get(cached.targetReal);
      if (!ev) continue;
      ev.hasUnitReport = true;
      ev.unitRuns.push({
        kind: "unit",
        status: cached.status,
        atMs: cached.mtimeMs,
        pathPrefix: "",
        sourceLabel: "summary.json",
      });
      if (cached.lcovPath) {
        extraLcovFromSummaries.push({ lcovPath: cached.lcovPath, targetReal: cached.targetReal });
      }
    } catch {
      // ignore non-test summary.json
    }
  }

  // 2c. External `uvs_summary.json` (ONLY confirmed physical device serials count!)
  for (const uvsPath of extArtifacts.uvsFiles) {
    try {
      const st = await stat(uvsPath);
      let cached = extUvsParseCache.get(uvsPath);
      if (!cached || cached.mtimeMs !== st.mtimeMs) {
        const raw = JSON.parse(await readFile(uvsPath, "utf8")) as Record<string, unknown>;
        const repoStr =
          typeof raw.repo_path === "string"
            ? raw.repo_path
            : typeof raw.repo === "string"
              ? raw.repo
              : "";
        if (!repoStr || !raw.platforms || typeof raw.platforms !== "object") continue;
        const targetReal = await realpath(repoStr).catch(() => repoStr);
        const runs: Array<{ status: "pass" | "fail" }> = [];
        for (const [platKey, pObjRaw] of Object.entries(raw.platforms as Record<string, unknown>)) {
          if (!pObjRaw || typeof pObjRaw !== "object") continue;
          const pObj = pObjRaw as Record<string, unknown>;
          const serial = pObj.device_serial ?? pObj.udid;
          const total = typeof pObj.total === "number" ? pObj.total : 0;
          const passed = typeof pObj.passed === "number" ? pObj.passed : 0;
          if (total > 0 && isPhysicalDeviceSerial(serial, platKey.toLowerCase())) {
            runs.push({ status: pObj.ok === true && passed === total ? "pass" : "fail" });
          }
        }
        cached = { mtimeMs: st.mtimeMs, targetReal, runs };
        extUvsParseCache.set(uvsPath, cached);
      }
      const ev = byRealRepo.get(cached.targetReal);
      if (!ev || cached.runs.length === 0) continue;
      ev.hasDeviceReport = true;
      ev.deviceKind = "physical";
      for (const r of cached.runs) {
        ev.deviceRuns.push({
          kind: "device",
          status: r.status,
          atMs: cached.mtimeMs,
          pathPrefix: "",
          sourceLabel: "uvs_summary.json (real-device)",
        });
      }
    } catch {
      // ignore
    }
  }

  // 2d. External unit LCOV files (`lcov.info`, `*unit*.lcov`, or `summary.coverage_lcov`)
  const allExtLcovPaths = new Set<string>(extArtifacts.unitLcovFiles);
  for (const item of extraLcovFromSummaries) allExtLcovPaths.add(item.lcovPath);

  for (const lcovPath of allExtLcovPaths) {
    for (const [repoReal, ev] of byRealRepo) {
      const parsedLcov = await readAndParseCachedLcov(lcovPath, repoReal);
      if (!parsedLcov || !parsedLcov.matchesRepo) continue;
      const scopedMap = new Map<string, Map<number, number>>();
      for (const [relF, hits] of parsedLcov.lcovMap) {
        if (!isAbsolute(relF) && !relF.startsWith("..")) {
          scopedMap.set(relF, hits);
        }
      }
      ingestLcovMapIntoEvidence(scopedMap, parsedLcov.mtimeMs, ev, basename(lcovPath));
    }
  }

  return byRealRepo;
}

function isUnsafeObjectKey(key: string): boolean {
  return !key || key === "__proto__" || key === "constructor" || key === "prototype";
}

function sanitizeStampBucket(raw: unknown): Record<string, ManualVerificationStamp> {
  const clean: Record<string, ManualVerificationStamp> = Object.create(null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isUnsafeObjectKey(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
    clean[k] = v as ManualVerificationStamp;
  }
  return clean;
}

export async function loadVerificationStamps(
  dataDir: string,
  rootCwd: RootTarget,
): Promise<WorkspaceStampsFile> {
  const key = await computeWorkspaceKey(rootCwd);
  const path = join(dataDir, `stamps-${key}.json`);
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as WorkspaceStampsFile;
    return {
      workspaceKey: key,
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      repos: sanitizeStampBucket(parsed.repos),
      files: sanitizeStampBucket(parsed.files),
    };
  } catch {
    return {
      workspaceKey: key,
      updatedAt: new Date().toISOString(),
      repos: Object.create(null),
      files: Object.create(null),
    };
  }
}

const stampWriteLocks = new Map<string, Promise<unknown>>();

async function withInterprocessFileLock<T>(lockDir: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(join(lockDir, ".."), { recursive: true });
  const deadline = Date.now() + 8000;
  let acquired = false;
  while (!acquired) {
    try {
      await mkdir(lockDir);
      acquired = true;
    } catch {
      const st = await stat(lockDir).catch(() => null);
      if (st && Date.now() - st.mtimeMs > 10_000) {
        await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out acquiring stamp lock: ${lockDir}`);
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function withStampLock<T>(
  dataDir: string,
  wsKey: string,
  fn: () => Promise<T>,
): Promise<T> {
  const lockKey = `${dataDir}::${wsKey}`;
  const prev = stampWriteLocks.get(lockKey) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => withInterprocessFileLock(join(dataDir, `stamps-${wsKey}.lock`), fn));
  stampWriteLocks.set(lockKey, next);
  try {
    return await next;
  } finally {
    if (stampWriteLocks.get(lockKey) === next) {
      stampWriteLocks.delete(lockKey);
    }
  }
}

export async function upsertVerificationStamp(input: {
  dataDir: string;
  rootCwd: RootTarget;
  targetType: "repo" | "file";
  targetKey: string;
  kind: "unit" | "device";
  status: "pass" | "fail" | "na" | "none";
  fileHash?: string;
  note?: string;
}): Promise<WorkspaceStampsFile> {
  if (isUnsafeObjectKey(input.targetKey)) {
    throw new Error(`Invalid verification stamp targetKey: ${input.targetKey}`);
  }
  const wsKey = await computeWorkspaceKey(input.rootCwd);
  return withStampLock(input.dataDir, wsKey, async () => {
    const current = await loadVerificationStamps(input.dataDir, input.rootCwd);
    const bucket = input.targetType === "repo" ? current.repos : current.files;
    const entry: ManualVerificationStamp = Object.hasOwn(bucket, input.targetKey)
      ? { ...bucket[input.targetKey] }
      : {};
    const nowIso = new Date().toISOString();

    if (input.kind === "unit") {
      if (input.status === "none" || input.status === "na") {
        delete entry.unit;
      } else {
        entry.unit = {
          status: input.status,
          timestamp: nowIso,
          ...(input.fileHash ? { fileHash: input.fileHash } : {}),
          ...(input.note ? { note: input.note } : {}),
        };
      }
    } else {
      if (input.status === "none") {
        delete entry.device;
      } else {
        entry.device = {
          status: input.status,
          timestamp: nowIso,
          ...(input.fileHash ? { fileHash: input.fileHash } : {}),
          ...(input.note ? { note: input.note } : {}),
        };
      }
    }

    bucket[input.targetKey] = entry;
    current.updatedAt = nowIso;
    await mkdir(input.dataDir, { recursive: true });
    const targetPath = join(input.dataDir, `stamps-${current.workspaceKey}.json`);
    const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmpPath, JSON.stringify(current, null, 2), "utf8");
    await rename(tmpPath, targetPath);
    return current;
  });
}

function isTimestampStale(verifiedAtMs: number, fileMtimeMs: number | undefined): boolean {
  if (!fileMtimeMs || !Number.isFinite(verifiedAtMs)) return false;
  // 1.5s tolerance for filesystem timestamp granularity during test teardown
  return fileMtimeMs > verifiedAtMs + 1500;
}

function pickBestAutoRun(
  runs: readonly AutoRunRecord[] | undefined,
  relFilePath: string,
): AutoRunRecord | null {
  if (!runs || runs.length === 0) return null;
  let best: AutoRunRecord | null = null;
  for (const r of runs) {
    if (r.pathPrefix && !relFilePath.startsWith(r.pathPrefix)) continue;
    if (!best) {
      best = r;
      continue;
    }
    if (r.atMs > best.atMs + 1000) {
      best = r;
    } else if (
      Math.abs(r.atMs - best.atMs) <= 1000 &&
      r.pathPrefix.length > best.pathPrefix.length
    ) {
      best = r;
    }
  }
  return best;
}

function evaluateChannel(input: {
  pct: number | null;
  reportAtMs?: number;
  autoRun?: AutoRunRecord | null;
  stamp?: { status: string; timestamp: string; fileHash?: string; note?: string };
  repoStamp?: { status: string; timestamp: string; note?: string };
  fileMtimeMs?: number;
  liveFileHash: string;
  applicable: boolean;
}): {
  status: VerificationLevel;
  pct: number | null;
  staleReason?: string;
  verifiedAt?: string;
  sourceLabel?: string;
} {
  if (!input.applicable) {
    return { status: "na", pct: null };
  }

  const fileStampMs = input.stamp ? Date.parse(input.stamp.timestamp) : 0;
  const repoStampMs = input.repoStamp ? Date.parse(input.repoStamp.timestamp) : 0;
  const bestStamp =
    fileStampMs >= repoStampMs && input.stamp
      ? { ...input.stamp, ms: fileStampMs, isFile: true }
      : input.repoStamp
        ? { ...input.repoStamp, ms: repoStampMs, isFile: false }
        : null;

  const newestAutoMs = Math.max(input.reportAtMs ?? 0, input.autoRun?.atMs ?? 0);

  if (bestStamp && bestStamp.ms + 5000 >= newestAutoMs) {
    if (bestStamp.status === "na") return { status: "na", pct: null };
    if (bestStamp.status === "fail") {
      return { status: "fail", pct: input.pct, verifiedAt: bestStamp.timestamp };
    }
    const hashDrifted = Boolean(
      bestStamp.isFile && bestStamp.fileHash && bestStamp.fileHash !== input.liveFileHash,
    );
    const mtimeDrifted = isTimestampStale(bestStamp.ms, input.fileMtimeMs);
    if (hashDrifted || mtimeDrifted) {
      return {
        status: "stale",
        pct: input.pct,
        staleReason: "File modified after verification stamp",
        verifiedAt: bestStamp.timestamp,
      };
    }
    return { status: "pass", pct: input.pct, verifiedAt: bestStamp.timestamp };
  }

  const autoRun = input.autoRun ?? null;
  const hasNewerOrContemporaryFailure =
    autoRun?.status === "fail" && autoRun.atMs >= (input.reportAtMs ?? 0) - 5000;
  const reportWins =
    !hasNewerOrContemporaryFailure &&
    input.pct !== null &&
    Boolean(input.reportAtMs) &&
    (!autoRun || (input.reportAtMs ?? 0) >= autoRun.atMs - 2000);

  if (reportWins && input.pct !== null && input.reportAtMs) {
    if (isTimestampStale(input.reportAtMs, input.fileMtimeMs)) {
      return {
        status: "stale",
        pct: input.pct,
        staleReason: "File modified after coverage report was generated",
        verifiedAt: new Date(input.reportAtMs).toISOString(),
      };
    }
    if (input.pct >= 100) {
      return {
        status: "pass",
        pct: input.pct,
        verifiedAt: new Date(input.reportAtMs).toISOString(),
      };
    }
    if (input.pct > 0) {
      return {
        status: "partial",
        pct: input.pct,
        verifiedAt: new Date(input.reportAtMs).toISOString(),
      };
    }
    return {
      status: "unverified",
      pct: 0,
      verifiedAt: new Date(input.reportAtMs).toISOString(),
    };
  }

  if (autoRun) {
    const iso = new Date(autoRun.atMs).toISOString();
    if (autoRun.status === "fail") {
      return {
        status: "fail",
        pct: input.pct,
        verifiedAt: iso,
        sourceLabel: autoRun.sourceLabel,
      };
    }
    if (isTimestampStale(autoRun.atMs, input.fileMtimeMs)) {
      return {
        status: "stale",
        pct: input.pct,
        staleReason: `File modified after automated verification (${autoRun.sourceLabel})`,
        verifiedAt: iso,
        sourceLabel: autoRun.sourceLabel,
      };
    }
    return {
      status: "pass",
      pct: input.pct,
      verifiedAt: iso,
      sourceLabel: autoRun.sourceLabel,
    };
  }

  return { status: "unverified", pct: null };
}

export async function attachVerificationToSnapshot(input: {
  dataDir: string;
  rootCwd: RootTarget;
  repos: readonly DiscoveredRepo[];
  files: RepoDiffFile[];
  verificationMode?: VerificationDisplayMode;
  extraVerificationDirs?: readonly string[];
  transcriptRootDir?: string;
}): Promise<{
  files: RepoDiffFile[];
  repoVerifications: Record<string, RepoVerificationSummary>;
  verificationMode: VerificationDisplayMode;
}> {
  const mode =
    input.verificationMode !== undefined
      ? normalizeVerificationMode(input.verificationMode)
      : await loadVerificationMode(input.dataDir);

  if (mode === "off") {
    for (const f of input.files) {
      delete f.verification;
    }
    return {
      files: input.files,
      repoVerifications: {},
      verificationMode: "off",
    };
  }

  const filesByRepo = new Map<string, RepoDiffFile[]>();
  for (const f of input.files) {
    const list = filesByRepo.get(f.repoKey) ?? [];
    list.push(f);
    filesByRepo.set(f.repoKey, list);
  }
  const activeRepos = input.repos.filter((r) => (filesByRepo.get(r.repoKey)?.length ?? 0) > 0);

  const dirs = await loadConfiguredVerificationDirs(input.dataDir, input.extraVerificationDirs);

  const [evidenceByReal, stamps, transcriptRuns] = await Promise.all([
    activeRepos.length > 0
      ? collectRepoEvidence(activeRepos, dirs)
      : Promise.resolve(new Map<string, ParsedRepoEvidence>()),
    loadVerificationStamps(input.dataDir, input.rootCwd),
    activeRepos.length > 0
      ? collectTranscriptAutoVerifications(activeRepos, {
          transcriptRootDir: input.transcriptRootDir,
        })
      : Promise.resolve([]),
  ]);

  for (const tr of transcriptRuns) {
    const ev = evidenceByReal.get(tr.targetRealPath);
    if (!ev) continue;
    if (tr.kind === "unit") {
      ev.hasUnitReport = true;
      ev.unitRuns.push(tr);
    } else {
      ev.hasDeviceReport = true;
      ev.deviceKind = "physical";
      ev.deviceRuns.push(tr);
    }
  }

  const repoVerifications: Record<string, RepoVerificationSummary> = {};

  for (const repo of input.repos) {
    const rFiles = filesByRepo.get(repo.repoKey) ?? [];
    const ev = evidenceByReal.get(repo.realPath);
    const repoStamp = Object.hasOwn(stamps.repos, repo.repoKey)
      ? stamps.repos[repo.repoKey]
      : undefined;
    const hasRepoDeviceStamp = Boolean(repoStamp?.device && repoStamp.device.status !== "na");
    const hasFileDeviceStamp = rFiles.some(
      (f) =>
        Object.hasOwn(stamps.files, f.pathKey) &&
        Boolean(stamps.files[f.pathKey]?.device && stamps.files[f.pathKey]?.device?.status !== "na"),
    );
    const hasFileAnyStamp = rFiles.some(
      (f) =>
        Object.hasOwn(stamps.files, f.pathKey) &&
        Boolean(stamps.files[f.pathKey]?.unit || stamps.files[f.pathKey]?.device),
    );
    const isMobileRepo = await detectMobileApplicable(repo, rFiles, false);
    const deviceKind: DeviceChannelKind =
      ev?.deviceKind === "physical" || (isMobileRepo && ev?.deviceKind !== "e2e")
        ? "physical"
        : "e2e";
    const deviceApplicable =
      repoStamp?.device?.status === "na"
        ? false
        : isMobileRepo || Boolean(ev?.hasDeviceReport || hasRepoDeviceStamp || hasFileDeviceStamp);
    const hasAnyEvidence = Boolean(
      ev?.hasUnitReport ||
        ev?.hasDeviceReport ||
        (ev?.files.size ?? 0) > 0 ||
        repoStamp?.unit ||
        repoStamp?.device ||
        hasFileAnyStamp,
    );

    for (const file of rFiles) {
      // Populate live mtimeMs if not already fetched
      if (file.mtimeMs === undefined && file.status !== "deleted") {
        const safeAbs = await resolveSafeRealInside(repo.entryPath, file.path);
        if (safeAbs) {
          const st = await stat(safeAbs).catch(() => null);
          if (st) file.mtimeMs = st.mtimeMs;
        }
      }

      const fCov = ev?.files.get(file.path);
      const fStamp = Object.hasOwn(stamps.files, file.pathKey)
        ? stamps.files[file.pathKey]
        : undefined;
      const isPureDocOrAsset = NON_TESTABLE_DOC_OR_ASSET_RE.test(file.path);
      const fileDeviceApplicable =
        fStamp?.device?.status === "na"
          ? false
          : Boolean(
              fStamp?.device ||
                (deviceApplicable && (fCov?.e2ePct != null || !isPureDocOrAsset)),
            );

      const unitEval = evaluateChannel({
        pct: fCov?.unitPct ?? null,
        reportAtMs: fCov?.generatedAtMs,
        autoRun: pickBestAutoRun(ev?.unitRuns, file.path),
        stamp: fStamp?.unit,
        repoStamp: repoStamp?.unit,
        fileMtimeMs: file.mtimeMs,
        liveFileHash: file.fileHash,
        applicable: Boolean(fStamp?.unit || fCov?.unitPct != null || !isPureDocOrAsset),
      });

      const devEval = evaluateChannel({
        pct: fCov?.e2ePct ?? null,
        reportAtMs: fCov?.generatedAtMs,
        autoRun: pickBestAutoRun(ev?.deviceRuns, file.path),
        stamp: fStamp?.device,
        repoStamp: repoStamp?.device,
        fileMtimeMs: file.mtimeMs,
        liveFileHash: file.fileHash,
        applicable: fileDeviceApplicable,
      });

      const effectiveSource = fCov?.sourceLabel ?? devEval.sourceLabel ?? unitEval.sourceLabel;

      file.verification = {
        unitStatus: unitEval.status,
        deviceStatus: devEval.status,
        deviceKind,
        unitPct: unitEval.pct,
        devicePct: devEval.pct,
        ...(fCov?.simPct !== null && fCov?.simPct !== undefined ? { simPct: fCov.simPct } : {}),
        uncoveredLines: fCov?.uncoveredLines ?? [],
        ...(unitEval.staleReason || devEval.staleReason
          ? { staleReason: unitEval.staleReason ?? devEval.staleReason }
          : {}),
        ...(effectiveSource ? { source: effectiveSource } : {}),
        ...(devEval.verifiedAt || unitEval.verifiedAt
          ? { verifiedAt: devEval.verifiedAt ?? unitEval.verifiedAt }
          : {}),
      };
    }

    // Aggregate repository-level summary across its dirty files
    const aggregate = (
      pick: (v: FileVerificationSummary) => VerificationLevel,
      applicable: boolean,
    ): VerificationLevel => {
      if (!applicable) return "na";
      if (rFiles.length === 0) return "unverified";
      const statuses = rFiles.map((f) => pick(f.verification!));
      if (statuses.every((s) => s === "na")) return "na";
      if (statuses.includes("fail")) return "fail";
      if (statuses.includes("stale")) return "stale";
      if (statuses.every((s) => s === "pass" || s === "na")) return "pass";
      if (statuses.some((s) => s === "pass" || s === "partial")) return "partial";
      return "unverified";
    };

    const unitPcts = rFiles
      .map((f) => f.verification?.unitPct)
      .filter((n): n is number => typeof n === "number");
    const devPcts = rFiles
      .map((f) => f.verification?.devicePct)
      .filter((n): n is number => typeof n === "number");
    const simPcts = rFiles
      .map((f) => f.verification?.simPct)
      .filter((n): n is number => typeof n === "number");

    repoVerifications[repo.repoKey] = {
      repoKey: repo.repoKey,
      deviceApplicable,
      deviceKind,
      hasAnyEvidence,
      unitStatus: aggregate((v) => v.unitStatus, true),
      deviceStatus: aggregate((v) => v.deviceStatus, deviceApplicable),
      unitPct:
        unitPcts.length > 0
          ? Math.round((unitPcts.reduce((a, b) => a + b, 0) / unitPcts.length) * 10) / 10
          : null,
      devicePct:
        devPcts.length > 0
          ? Math.round((devPcts.reduce((a, b) => a + b, 0) / devPcts.length) * 10) / 10
          : null,
      ...(simPcts.length > 0
        ? {
            simPct:
              Math.round((simPcts.reduce((a, b) => a + b, 0) / simPcts.length) * 10) / 10,
          }
        : {}),
      ...(repoStamp?.device?.note || repoStamp?.unit?.note
        ? { note: repoStamp.device?.note ?? repoStamp.unit?.note }
        : {}),
    };
  }

  return { files: input.files, repoVerifications, verificationMode: mode };
}

/** Decorate parsed diff hunks with per-line `coverage` state (`e2e` | `unit_only` | `uncovered`). */
export async function annotateHunksWithCoverage(input: {
  dataDir: string;
  repos: readonly DiscoveredRepo[];
  pathKey: string;
  hunks: DiffHunk[];
  verificationMode?: VerificationDisplayMode;
  extraVerificationDirs?: readonly string[];
}): Promise<{ hunks: DiffHunk[]; uncoveredLines: number[] }> {
  const mode =
    input.verificationMode !== undefined
      ? normalizeVerificationMode(input.verificationMode)
      : await loadVerificationMode(input.dataDir);
  if (mode === "off") {
    return { hunks: input.hunks, uncoveredLines: [] };
  }
  const parsed = parsePathKey(input.pathKey);
  if (!parsed || input.hunks.length === 0) {
    return { hunks: input.hunks, uncoveredLines: [] };
  }
  const repo = input.repos.find((r) => r.repoKey === parsed.repoKey);
  if (!repo) return { hunks: input.hunks, uncoveredLines: [] };

  const dirs = await loadConfiguredVerificationDirs(input.dataDir, input.extraVerificationDirs);
  const evidenceMap = await collectRepoEvidence([repo], dirs);
  const fCov = evidenceMap.get(repo.realPath)?.files.get(parsed.path);
  if (!fCov || fCov.lineMap.size === 0) {
    return { hunks: input.hunks, uncoveredLines: fCov?.uncoveredLines ?? [] };
  }

  for (const hunk of input.hunks) {
    for (const ln of hunk.lines) {
      if (ln.type !== "del" && ln.newLineNumber) {
        const cov = fCov.lineMap.get(ln.newLineNumber);
        if (cov) ln.coverage = cov;
      }
    }
  }
  return { hunks: input.hunks, uncoveredLines: fCov.uncoveredLines };
}

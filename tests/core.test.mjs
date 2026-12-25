import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  annotateDraftDrift,
  annotateHunksWithCoverage,
  applyMultiRepoHunk,
  archiveAndClearSentDrafts,
  attachSessionAttribution,
  attachVerificationToSnapshot,
  buildHunkHighlightedSpans,
  clearPendingDrafts,
  computeIntraLineChangedIntervals,
  computeScopedRepoVerifications,
  discardMultiRepoFile,
  discoverRepositories,
  discoverSessionExternalRepoRoots,
  extractAgySessionFromPaseoAgent,
  findMatchingSessionIdsForPaths,
  formatMultiRepoReviewPrompt,
  getRepoFileContext,
  getRepoFileHunks,
  getUiMessages,
  invalidateSessionTranscriptCache,
  invalidateVerificationCache,
  isNoisePaseoAgent,
  isActiveVerificationStatus,
  listAntigravityProjects,
  loadUiLocale,
  loadVerificationMode,
  loadWorkspaceDrafts,
  recordSessionTurnEnd,
  recordSessionTurnStart,
  restoreLastSentDrafts,
  saveUiLocale,
  saveVerificationMode,
  saveWorkspaceDrafts,
  scanMultiRepoSnapshot,
  stageMultiRepoFiles,
  buildSidebarSections,
  upsertVerificationStamp,
} from "../packages/core/index.ts";

function git(cwd, args) {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Bot",
      GIT_AUTHOR_EMAIL: "bot@example.com",
      GIT_COMMITTER_NAME: "Test Bot",
      GIT_COMMITTER_EMAIL: "bot@example.com",
    },
    stdio: "pipe",
  });
}

async function initRepoWithCommit(repoDir, files = { "README.md": "hello\nworld\n" }) {
  await mkdir(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content);
  }
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "init"]);
}

test("TC-01: Multi-repo hub with symlinks, duplicate realpath alias, worktrees, and cyclic symlinks", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc01-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const externalRoot = join(sandbox, "external-repos");
  const hubRoot = join(sandbox, "workspace-hub");
  await mkdir(externalRoot, { recursive: true });
  await mkdir(hubRoot, { recursive: true });

  // 1. Clean repo via symlink
  const repoCleanReal = join(externalRoot, "repo-clean");
  await initRepoWithCommit(repoCleanReal);
  await symlink(repoCleanReal, join(hubRoot, "repo-clean"));

  // 2. Dirty repo via symlink + duplicate alias symlink pointing to same realpath
  const repoDirtyReal = join(externalRoot, "repo-alpha");
  await initRepoWithCommit(repoDirtyReal, { "src/index.ts": "const a = 1;\nconst b = 2;\n" });
  await writeFile(join(repoDirtyReal, "src/index.ts"), "const a = 1;\nconst b = 42;\n");
  await symlink(repoDirtyReal, join(hubRoot, "alpha"));
  await symlink(repoDirtyReal, join(hubRoot, "alpha-duplicate-alias"));

  // 3. Git worktree mounted inside hub
  const worktreeDir = join(hubRoot, "clean-worktree-feat");
  git(repoCleanReal, ["worktree", "add", "-b", "feat/demo", worktreeDir, "main"]);
  await writeFile(join(worktreeDir, "中文文档.md"), "# 标题\n新增内容\n");

  // 4. Cyclic symlink loop inside hub (must not hang or crash)
  await mkdir(join(hubRoot, "nested"), { recursive: true });
  await symlink(hubRoot, join(hubRoot, "nested", "loop-back"));

  const repos = await discoverRepositories(hubRoot);
  assert.equal(repos.length, 3, "Should deduplicate alias symlink and skip cyclic loop");

  const alphaRepo = repos.find((r) => r.repoKey === "alpha");
  assert.ok(alphaRepo, "Canonical sorted symlink 'alpha' should win");
  assert.equal(alphaRepo.isSymlink, true);

  const wtRepo = repos.find((r) => r.repoKey === "clean-worktree-feat");
  assert.ok(wtRepo, "Worktree repo should be discovered");
  assert.equal(wtRepo.isWorktree, true);
  assert.equal(wtRepo.branch, "feat/demo");

  const snap = await scanMultiRepoSnapshot(hubRoot);
  assert.equal(snap.error, null);
  assert.equal(snap.dirtyRepoCount, 2);
  assert.equal(snap.files.length, 2);
  assert.ok(snap.files.some((f) => f.pathKey === "alpha::src/index.ts" && f.status === "modified"));
  assert.ok(
    snap.files.some(
      (f) => f.pathKey === "clean-worktree-feat::中文文档.md" && f.status === "untracked",
    ),
  );
});

test("TC-02 & TC-03: Staged, Unstaged, Untracked, Renamed, Deleted, Binary, Large Diff & Context Expand", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc02-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const repoDir = join(sandbox, "single-repo");
  const twentyLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  await initRepoWithCommit(repoDir, {
    "keep-rename.txt": "rename me\n",
    "delete-me.txt": "bye\nworld\n",
    "context.txt": twentyLines,
  });

  // Rename + stage
  git(repoDir, ["mv", "keep-rename.txt", "renamed.txt"]);
  // Delete unstaged
  await rm(join(repoDir, "delete-me.txt"));
  // Modify middle line of context.txt
  const modLines = Array.from({ length: 20 }, (_, i) =>
    i === 10 ? "line 11 MODIFIED" : `line ${i + 1}`,
  ).join("\n") + "\n";
  await writeFile(join(repoDir, "context.txt"), modLines);
  // Untracked text file
  await writeFile(join(repoDir, "new-file.ts"), "export const x = 1;\nexport const y = 2;\n");
  // Untracked binary file (contains NUL byte)
  await writeFile(join(repoDir, "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  // Huge generated file (>1800 lines)
  const hugeText = Array.from({ length: 2200 }, (_, i) => `gen_${i}`).join("\n") + "\n";
  await writeFile(join(repoDir, "generated.pb.go"), hugeText);

  const snap = await scanMultiRepoSnapshot(repoDir, { scope: "working" });
  assert.equal(snap.error, null);
  const byPath = new Map(snap.files.map((f) => [f.path, f]));

  assert.equal(byPath.get("renamed.txt")?.status, "renamed");
  assert.equal(byPath.get("renamed.txt")?.oldPath, "keep-rename.txt");
  assert.equal(byPath.get("renamed.txt")?.staged, true);
  assert.equal(byPath.get("delete-me.txt")?.status, "deleted");
  assert.equal(byPath.get("new-file.ts")?.status, "untracked");
  assert.equal(byPath.get("new-file.ts")?.additions, 2);
  assert.equal(byPath.get("image.png")?.status, "binary");

  // Hunks for untracked file
  const utHunks = await getRepoFileHunks({ rootCwd: repoDir, pathKey: ".::new-file.ts" });
  assert.equal(utHunks.status, "ok");
  assert.equal(utHunks.hunks.length, 1);
  assert.equal(utHunks.hunks[0].lines.length, 2);
  assert.equal(utHunks.hunks[0].lines[0].newLineNumber, 1);

  // Binary guard
  const binHunks = await getRepoFileHunks({ rootCwd: repoDir, pathKey: ".::image.png" });
  assert.equal(binHunks.status, "binary");

  // Large diff guard + forceLarge override
  const largeHunks = await getRepoFileHunks({ rootCwd: repoDir, pathKey: ".::generated.pb.go" });
  assert.equal(largeHunks.status, "too_large");
  const forcedHunks = await getRepoFileHunks({
    rootCwd: repoDir,
    pathKey: ".::generated.pb.go",
    forceLarge: true,
  });
  assert.equal(forcedHunks.status, "ok");
  assert.equal(forcedHunks.totalChangedLines, 2200);

  // Context expansion & path traversal guard
  const ctx = await getRepoFileContext({
    rootCwd: repoDir,
    pathKey: ".::context.txt",
    side: "new",
    startLine: 1,
    endLine: 5,
  });
  assert.equal(ctx.status, "ok");
  assert.equal(ctx.lines.length, 5);
  assert.equal(ctx.lines[0].content, "line 1");

  const escapeAttempt = await getRepoFileHunks({
    rootCwd: repoDir,
    pathKey: ".::../../etc/passwd",
  });
  assert.equal(escapeAttempt.status, "missing");
});

test("TC-04 & TC-05: Draft persistence, drift detection, prompt formatting, archive/restore & stage/discard", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc04-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const dataDir = join(sandbox, "plugin-data");
  const repoA = join(hub, "service-adx");
  const repoB = join(hub, "sdk-ios");
  await initRepoWithCommit(repoA, { "handler.go": "func Handle() {\n\treturn\n}\n" });
  await initRepoWithCommit(repoB, { "ADMRequest.m": "// header\nint x = 1;\n" });

  await writeFile(join(repoA, "handler.go"), "func Handle() {\n\tif timeout == 0 { return }\n}\n");
  await writeFile(join(repoB, "ADMRequest.m"), "// header\nint x = 2;\n");

  const snap1 = await scanMultiRepoSnapshot(hub);
  const goFile = snap1.files.find((f) => f.pathKey === "service-adx::handler.go");
  const ocFile = snap1.files.find((f) => f.pathKey === "sdk-ios::ADMRequest.m");
  assert.ok(goFile && ocFile);

  const initialDrafts = await loadWorkspaceDrafts(dataDir, hub);
  initialDrafts.generalComment = "Please run unit tests after fixing both repos.";
  initialDrafts.files[goFile.pathKey] = {
    status: "unread",
    lineComments: [
      {
        id: "c1",
        side: "new",
        startLine: 2,
        endLine: 2,
        body: "Use DefaultBidTimeoutMs instead of early return.",
        codeSnippet: "\tif timeout == 0 { return }",
        fileHashAtCreation: goFile.fileHash,
        createdAt: new Date().toISOString(),
      },
    ],
  };
  initialDrafts.files[ocFile.pathKey] = {
    status: "seen",
    fileComment: "Keep nullability annotations aligned.",
    lineComments: [],
  };

  await saveWorkspaceDrafts(dataDir, hub, initialDrafts);

  // Reload from disk to verify persistence
  const reloaded = await loadWorkspaceDrafts(dataDir, hub);
  assert.equal(reloaded.generalComment, "Please run unit tests after fixing both repos.");
  assert.equal(reloaded.files[goFile.pathKey].lineComments.length, 1);

  // Externally mutate handler.go to trigger drift detection!
  await writeFile(
    join(repoA, "handler.go"),
    "func Handle() {\n\t// agent edited again\n\tif timeout == 0 { return }\n}\n",
  );
  const snap2 = await scanMultiRepoSnapshot(hub);
  const annotated = annotateDraftDrift(reloaded, snap2.files);
  assert.equal(annotated[goFile.pathKey].lineComments[0].drifted, true);

  // Format structured multi-repo review prompt
  const formatted = formatMultiRepoReviewPrompt({
    drafts: reloaded,
    liveFiles: snap2.files,
    includeViewedSummary: true,
  });
  assert.equal(formatted.actionableCount, 3); // 1 general + 1 go line + 1 ios file
  assert.equal(formatted.driftedCount, 1);
  assert.match(formatted.prompt, /## Repository: `service-adx`/);
  assert.match(formatted.prompt, /## Repository: `sdk-ios`/);
  assert.match(formatted.prompt, /file changed after comment; locate via snippet below/);
  assert.match(formatted.prompt, /DefaultBidTimeoutMs/);

  // Archive after send + restore last sent batch
  const afterSend = await archiveAndClearSentDrafts(dataDir, hub, formatted.prompt);
  assert.equal(afterSend.generalComment, "");
  assert.equal(afterSend.files[ocFile.pathKey]?.status, "seen");
  assert.ok(afterSend.lastSentBatch);

  const restored = await restoreLastSentDrafts(dataDir, hub);
  assert.equal(restored.generalComment, "Please run unit tests after fixing both repos.");
  assert.equal(restored.files[goFile.pathKey].lineComments.length, 1);

  // Stage & Discard verification
  const stagedRes = await stageMultiRepoFiles({ rootCwd: hub, pathKeys: [ocFile.pathKey] });
  assert.deepEqual(stagedRes.staged, [ocFile.pathKey]);

  const discardRes = await discardMultiRepoFile({ rootCwd: hub, pathKey: goFile.pathKey });
  assert.equal(discardRes.ok, true);
  const snap3 = await scanMultiRepoSnapshot(hub);
  assert.equal(
    snap3.files.some((f) => f.pathKey === goFile.pathKey),
    false,
    "Discarded file should be clean",
  );
});

test("TC-06: Unborn HEAD repo & HEAD~1..HEAD commit scope", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc06-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  // Unborn repo (git init with no commits yet)
  const unbornDir = join(sandbox, "unborn");
  await mkdir(unbornDir, { recursive: true });
  git(unbornDir, ["init", "-b", "main"]);
  await writeFile(join(unbornDir, "draft.ts"), "export const a = 1;\n");
  const unbornSnap = await scanMultiRepoSnapshot(unbornDir);
  assert.equal(unbornSnap.error, null);
  assert.equal(unbornSnap.files.length, 1);
  assert.equal(unbornSnap.files[0].branch, "main");

  // Commit history scope ("head-1")
  git(unbornDir, ["add", "."]);
  git(unbornDir, ["commit", "-m", "first"]);
  const headSnap = await scanMultiRepoSnapshot(unbornDir, { scope: "head-1" });
  assert.equal(headSnap.files.length, 1);
  assert.equal(headSnap.files[0].path, "draft.ts");
  const headHunks = await getRepoFileHunks({
    rootCwd: unbornDir,
    pathKey: ".::draft.ts",
    scope: "head-1",
  });
  assert.equal(headHunks.status, "ok");
  assert.equal(headHunks.hunks[0].lines[0].content, "export const a = 1;");
});

test("TC-07: Red-team regressions (symlink escape inside repo, --/++ hunk lines, special filenames, concurrent draft safety)", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc07-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const secretFile = join(sandbox, "outside-secret.txt");
  await writeFile(secretFile, "TOP_SECRET_TOKEN\n");

  const repoDir = join(sandbox, "repo");
  await initRepoWithCommit(repoDir, {
    "sql/query.sql": "-- header comment\nSELECT 1;\n",
    "dir with spaces/quote\"file.txt": "alpha\n",
  });

  // 1. Modify `-- header comment` -> `++ updated comment` (produces `--- header comment` & `+++ updated comment` inside hunk!)
  await writeFile(join(repoDir, "sql/query.sql"), "++ updated comment\nSELECT 1;\n");
  await writeFile(join(repoDir, "dir with spaces/quote\"file.txt"), "alpha\nbeta\n");

  // 2. Plant an untracked symlink inside the repo pointing to `outside-secret.txt`
  await symlink(secretFile, join(repoDir, "escape-link.txt"));

  const sqlHunks = await getRepoFileHunks({ rootCwd: repoDir, pathKey: ".::sql/query.sql" });
  assert.equal(sqlHunks.status, "ok");
  assert.equal(sqlHunks.hunks[0].lines[0].type, "del");
  assert.equal(sqlHunks.hunks[0].lines[0].content, "-- header comment");
  assert.equal(sqlHunks.hunks[0].lines[1].type, "add");
  assert.equal(sqlHunks.hunks[0].lines[1].content, "++ updated comment");

  // Special filename with spaces and quote parsed via `-z`
  const snap = await scanMultiRepoSnapshot(repoDir);
  assert.ok(snap.files.some((f) => f.path === 'dir with spaces/quote"file.txt' && f.additions === 1));

  // Symlink pointing outside repo must be blocked from reading external content
  const symHunk = await getRepoFileHunks({ rootCwd: repoDir, pathKey: ".::escape-link.txt" });
  assert.equal(symHunk.status, "missing");
  const symCtx = await getRepoFileContext({
    rootCwd: repoDir,
    pathKey: ".::escape-link.txt",
    side: "new",
    startLine: 1,
    endLine: 5,
  });
  assert.equal(symCtx.status, "missing");

  // Discarding the untracked symlink removes ONLY the symlink inside repo, leaving `outside-secret.txt` intact!
  const disc = await discardMultiRepoFile({ rootCwd: repoDir, pathKey: ".::escape-link.txt" });
  assert.equal(disc.ok, true);
  const { readFile } = await import("node:fs/promises");
  assert.equal(await readFile(secretFile, "utf8"), "TOP_SECRET_TOKEN\n");

  // Concurrent draft writes + XSS line-number sanitization + selective archive preserving concurrent edits
  const dataDir = join(sandbox, "drafts");
  const baseDraft = await loadWorkspaceDrafts(dataDir, repoDir);

  // 1) Malformed XSS line-number must be stripped cleanly
  const xssSaved = await saveWorkspaceDrafts(dataDir, repoDir, {
    ...baseDraft,
    generalComment: "xss-check",
    files: {
      ".::sql/query.sql": {
        status: "unread",
        lineComments: [
          {
            id: "bad_xss",
            side: "new",
            startLine: "2<img onerror=alert(1)>",
            endLine: 2,
            body: "ignore",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    },
  });
  assert.equal(xssSaved.files[".::sql/query.sql"].lineComments.length, 0);

  // 2) Concurrent valid writes must never corrupt JSON
  await Promise.all([
    saveWorkspaceDrafts(dataDir, repoDir, {
      ...baseDraft,
      generalComment: "concurrent-a",
      files: {
        ".::sql/query.sql": {
          status: "unread",
          lineComments: [
            {
              id: "sent_1",
              side: "new",
              startLine: "1",
              endLine: 1,
              body: "First concurrent write",
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    }),
    saveWorkspaceDrafts(dataDir, repoDir, {
      ...baseDraft,
      generalComment: "sent-note",
      files: {
        ".::sql/query.sql": {
          status: "unread",
          lineComments: [
            {
              id: "sent_1",
              side: "new",
              startLine: 1,
              endLine: 1,
              body: "Fix SQL comment syntax",
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    }),
  ]);

  const snapshotBeforeSend = await loadWorkspaceDrafts(dataDir, repoDir);
  assert.equal(typeof snapshotBeforeSend.files[".::sql/query.sql"].lineComments[0].startLine, "number");

  // Simulate user adding `concurrent_2` while `sent_1` is being archived
  await saveWorkspaceDrafts(dataDir, repoDir, {
    ...snapshotBeforeSend,
    files: {
      ".::sql/query.sql": {
        status: "unread",
        lineComments: [
          ...snapshotBeforeSend.files[".::sql/query.sql"].lineComments,
          {
            id: "concurrent_2",
            side: "new",
            startLine: 2,
            endLine: 2,
            body: "Added mid-flight!",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    },
  });

  const postArchive = await archiveAndClearSentDrafts(
    dataDir,
    repoDir,
    "prompt-body",
    snapshotBeforeSend,
  );
  assert.equal(postArchive.files[".::sql/query.sql"].lineComments.length, 1);
  assert.equal(postArchive.files[".::sql/query.sql"].lineComments[0].id, "concurrent_2");
});

test("TC-08: Compact folder tree compression, status grouping, search & hideViewed filtering", () => {
  const mockFiles = [
    {
      pathKey: "service-api::internal/auth/operator/shaping.go",
      repoKey: "service-api",
      repoDisplayPath: "service-api",
      branch: "main",
      isSymlink: true,
      isWorktree: false,
      path: "internal/auth/operator/shaping.go",
      status: "modified",
      staged: false,
      additions: 12,
      deletions: 3,
      fileHash: "h1",
    },
    {
      pathKey: "service-api::internal/auth/operator/session.go",
      repoKey: "service-api",
      repoDisplayPath: "service-api",
      branch: "main",
      isSymlink: true,
      isWorktree: false,
      path: "internal/auth/operator/session.go",
      status: "modified",
      staged: false,
      additions: 4,
      deletions: 1,
      fileHash: "h2",
    },
    {
      pathKey: "sdk-ios::TmpBuild/dump.log",
      repoKey: "sdk-ios",
      repoDisplayPath: "sdk-ios",
      branch: "feat/ui",
      isSymlink: false,
      isWorktree: true,
      path: "TmpBuild/dump.log",
      status: "untracked",
      staged: false,
      additions: 100,
      deletions: 0,
      fileHash: "h3",
    },
  ];

  // 1. Compact folder compression: internal -> auth -> operator should compress into single "internal/auth/operator" node!
  const treeRes = buildSidebarSections({
    files: mockFiles,
    progress: {
      "service-api::internal/auth/operator/session.go": { status: "seen", lineComments: [] },
    },
    mode: "tree",
  });
  assert.equal(treeRes.sections.length, 2);
  const apiSec = treeRes.sections.find((s) => s.title === "service-api");
  assert.ok(apiSec);
  assert.equal(apiSec.nodes.length, 1);
  assert.equal(apiSec.nodes[0].kind, "folder");
  assert.equal(apiSec.nodes[0].label, "internal/auth/operator");
  assert.equal(apiSec.nodes[0].fileCount, 2);

  // 2. Status grouping separates Modified vs Untracked
  const statusRes = buildSidebarSections({
    files: mockFiles,
    progress: {},
    mode: "status",
  });
  assert.deepEqual(
    statusRes.sections.map((s) => s.title),
    ["Modified", "Untracked / Other"],
  );

  // 3. hideViewed + searchQuery filtering
  const filteredRes = buildSidebarSections({
    files: mockFiles,
    progress: {
      "service-api::internal/auth/operator/session.go": { status: "seen", lineComments: [] },
    },
    mode: "tree",
    hideViewed: true,
    searchQuery: "operator",
  });
  assert.equal(filteredRes.totalFilteredCount, 1);
  assert.equal(filteredRes.orderedVisibleKeys[0], "service-api::internal/auth/operator/shaping.go");
});

test("TC-09: Real-Device (E2E) + Unit Test verification channels, LCOV, per-line coverage gutter, Stale guard & CLI --stamp", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc09-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const mobileRepo = join(hub, "sdk-android");
  const backendRepo = join(hub, "service-go");
  const extVerDir = join(sandbox, "external-reports", "run_001", "android");
  const dataDir = join(sandbox, "plugin-data");
  await mkdir(extVerDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  await initRepoWithCommit(mobileRepo, {
    gradlew: "#!/bin/sh\n",
    "src/AdSlot.kt": "class AdSlot {\n  fun render() = 1\n}\n",
  });
  await initRepoWithCommit(backendRepo, {
    "handler.go": "package main\nfunc Handle() int { return 1 }\n",
  });

  // Create uncommitted diffs in both repos
  await writeFile(
    join(mobileRepo, "src/AdSlot.kt"),
    "class AdSlot {\n  fun render() = 2\n  fun click() = 3\n  fun fallback() = 0\n}\n",
  );
  await writeFile(
    join(backendRepo, "handler.go"),
    "package main\nfunc Handle() int {\n  return 42\n}\n",
  );

  // 1. Write standard LCOV in backendRepo (`coverage/lcov.info`) — Git-ignored or non-committed report
  await mkdir(join(backendRepo, "coverage"), { recursive: true });
  await writeFile(join(backendRepo, ".gitignore"), "coverage/\n");
  git(backendRepo, ["add", ".gitignore"]);
  git(backendRepo, ["commit", "-m", "ignore coverage"]);
  await writeFile(
    join(backendRepo, "coverage", "lcov.info"),
    "TN:\nSF:handler.go\nDA:2,5\nDA:3,5\nend_of_record\n",
  );

  // 2a. First verify Simulator-only `diff_coverage.json` (CoreSimulator UUID) does NOT light up `deviceStatus`!
  const nowIso = new Date().toISOString();
  await writeFile(
    join(extVerDir, "diff_coverage.json"),
    JSON.stringify({
      schema: "pp_diff_coverage.v1",
      generated_at: nowIso,
      repo_path: mobileRepo,
      device_serial: "872D400E-B7C7-44A9-B74B-943F7930C05F",
      files: [
        {
          file: "src/AdSlot.kt",
          executable_lines: 3,
          e2e_covered_lines: 3,
          e2e_pct: 100.0,
          merged_pct: 100.0,
          uncovered_lines: [],
        },
      ],
    }),
  );
  await writeFile(
    join(dataDir, "config.json"),
    JSON.stringify({ verificationDirs: [join(sandbox, "external-reports")] }),
  );
  const simSnap = await scanMultiRepoSnapshot(hub);
  const simVer = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: simSnap.repos,
    files: simSnap.files,
  });
  assert.equal(
    simVer.repoVerifications["sdk-android"].deviceStatus,
    "unverified",
    "Simulator E2E must NEVER masquerade as physical real-device pass",
  );
  assert.equal(simVer.repoVerifications["sdk-android"].simPct, 100);

  // 2b. Now write confirmed physical-device `diff_coverage.json` (`device_serial: "98e516bf0922"`)
  invalidateVerificationCache();
  await writeFile(
    join(extVerDir, "diff_coverage.json"),
    JSON.stringify({
      schema: "pp_diff_coverage.v1",
      generated_at: nowIso,
      repo_path: mobileRepo,
      device_serial: "98e516bf0922",
      files: [
        {
          file: "src/AdSlot.kt",
          executable_lines: 3,
          e2e_covered_lines: 1,
          e2e_pct: 33.3,
          merged_pct: 66.7,
          uncovered_lines: [4, 1.5, -2],
          lines: [
            { line: 2, status: "e2e", e2e_hits: 3, unit_hits: 2 },
            { line: 3, status: "unit_only", e2e_hits: 0, unit_hits: 4 },
            { line: 4, status: "uncovered", e2e_hits: 0, unit_hits: 0 },
          ],
        },
      ],
    }),
  );

  // Scan & attach verification
  const snap1 = await scanMultiRepoSnapshot(hub);
  const ver1 = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: snap1.files,
  });

  // Backend Go repo must have `deviceApplicable: false` & `deviceStatus: "na"` (zero false-red!), UT = pass (100%)
  assert.equal(ver1.repoVerifications["service-go"].deviceApplicable, false);
  assert.equal(ver1.repoVerifications["service-go"].deviceStatus, "na");
  assert.equal(ver1.repoVerifications["service-go"].unitStatus, "pass");
  assert.equal(ver1.repoVerifications["service-go"].unitPct, 100);

  // Mobile repo must detect `gradlew`/`.kt` -> `deviceApplicable: true`, `deviceStatus: "partial"` (33.3%), `unitPct: 66.7`
  assert.equal(ver1.repoVerifications["sdk-android"].deviceApplicable, true);
  assert.equal(ver1.repoVerifications["sdk-android"].deviceStatus, "partial");
  const ktFile = ver1.files.find((f) => f.pathKey === "sdk-android::src/AdSlot.kt");
  assert.ok(ktFile?.verification);
  assert.equal(ktFile.verification.devicePct, 33.3);
  assert.equal(ktFile.verification.unitPct, 66.7);
  assert.deepEqual(ktFile.verification.uncoveredLines, [4]);

  // 3. Per-line hunk coverage annotation
  const rawHunks = await getRepoFileHunks({
    rootCwd: hub,
    pathKey: "sdk-android::src/AdSlot.kt",
  });
  const annotated = await annotateHunksWithCoverage({
    dataDir,
    repos: snap1.repos,
    pathKey: "sdk-android::src/AdSlot.kt",
    hunks: rawHunks.hunks,
  });
  const byNewLine = new Map(
    annotated.hunks[0].lines
      .filter((l) => l.type === "add" && l.newLineNumber)
      .map((l) => [l.newLineNumber, l.coverage]),
  );
  assert.equal(byNewLine.get(2), "e2e");
  assert.equal(byNewLine.get(3), "unit_only");
  assert.equal(byNewLine.get(4), "uncovered");

  // 4. `onlyUnverified` tree filter hides verified backend `handler.go` and keeps partial `AdSlot.kt`
  const onlyUnv1 = buildSidebarSections({
    files: ver1.files,
    progress: {},
    repoVerifications: ver1.repoVerifications,
    mode: "tree",
    onlyUnverified: true,
  });
  assert.deepEqual(onlyUnv1.orderedVisibleKeys, ["sdk-android::src/AdSlot.kt"]);

  // 5. CLI `--stamp` stamps both UT & Device pass on `sdk-android::src/AdSlot.kt`
  const serverScript = join(import.meta.dirname, "..", "adapters", "mcp-app", "src", "server.mjs");
  execFileSync(
    "node",
    [
      serverScript,
      "--stamp",
      `--data_dir=${dataDir}`,
      `--cwd=${hub}`,
      "--file=sdk-android::src/AdSlot.kt",
      "--unit=pass",
      "--device=pass",
    ],
    { stdio: "pipe" },
  );

  const snap2 = await scanMultiRepoSnapshot(hub);
  const ver2 = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap2.repos,
    files: snap2.files,
  });
  const ktStamped = ver2.files.find((f) => f.pathKey === "sdk-android::src/AdSlot.kt");
  assert.equal(ktStamped?.verification?.unitStatus, "pass");
  assert.equal(ktStamped?.verification?.deviceStatus, "pass");

  const onlyUnv2 = buildSidebarSections({
    files: ver2.files,
    progress: {},
    repoVerifications: ver2.repoVerifications,
    mode: "tree",
    onlyUnverified: true,
  });
  assert.equal(onlyUnv2.totalFilteredCount, 0, "All files verified -> 0 unverified remaining");

  // 6. Anti-Fake-Pass (`Stale` downgrade): edit `AdSlot.kt` AFTER verification stamp!
  const ktPath = join(mobileRepo, "src/AdSlot.kt");
  await writeFile(
    ktPath,
    "class AdSlot {\n  fun render() = 999\n  fun click() = 3\n  fun fallback() = 0\n}\n",
  );
  const futureDate = new Date(Date.now() + 10_000);
  await utimes(ktPath, futureDate, futureDate);

  const snap3 = await scanMultiRepoSnapshot(hub);
  const ver3 = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap3.repos,
    files: snap3.files,
  });
  const ktEdited = ver3.files.find((f) => f.pathKey === "sdk-android::src/AdSlot.kt");
  assert.equal(ktEdited?.verification?.unitStatus, "stale");
  assert.equal(ktEdited?.verification?.deviceStatus, "stale");
  assert.match(ktEdited?.verification?.staleReason ?? "", /modified after/i);

  // 7. Reject prototype-pollution targetKey (`__proto__`)
  await assert.rejects(
    () =>
      upsertVerificationStamp({
        dataDir,
        rootCwd: hub,
        targetType: "file",
        targetKey: "__proto__",
        kind: "unit",
        status: "pass",
      }),
    /Invalid verification stamp targetKey/,
  );
  assert.equal(({}).unit, undefined);
});

test("TC-10: Default Simplified Chinese (zh) locale, zh/en switching & config.json non-destructive persistence", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc10-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const dataDir = join(sandbox, "data");
  await mkdir(dataDir, { recursive: true });
  await writeFile(
    join(dataDir, "config.json"),
    JSON.stringify({ verificationDirs: ["/tmp/cov-reports"] }),
  );

  // 1. Default locale is Simplified Chinese ("zh")
  assert.equal(await loadUiLocale(dataDir), "zh");

  // 2. Switching to "en" persists without clobbering existing `verificationDirs`
  assert.equal(await saveUiLocale(dataDir, "en"), "en");
  assert.equal(await loadUiLocale(dataDir), "en");
  const { readFile } = await import("node:fs/promises");
  const cfg = JSON.parse(await readFile(join(dataDir, "config.json"), "utf8"));
  assert.deepEqual(cfg.verificationDirs, ["/tmp/cov-reports"]);
  assert.equal(cfg.lang, "en");

  // 3. Switch back to "zh"
  assert.equal(await saveUiLocale(dataDir, "zh"), "zh");
  assert.equal(await loadUiLocale(dataDir), "zh");

  // 4. Verify `buildSidebarSections` localizes group titles & badges cleanly in both `zh` and `en`
  const sampleFiles = [
    {
      pathKey: "sdk-ios::AdView.m",
      repoKey: "sdk-ios",
      repoDisplayPath: "sdk-ios",
      branch: "main",
      isSymlink: true,
      isWorktree: false,
      path: "AdView.m",
      status: "modified",
      staged: false,
      additions: 5,
      deletions: 1,
      fileHash: "h1",
    },
    {
      pathKey: "sdk-android::Tmp.log",
      repoKey: "sdk-android",
      repoDisplayPath: "sdk-android",
      branch: "feat/a",
      isSymlink: false,
      isWorktree: true,
      path: "Tmp.log",
      status: "untracked",
      staged: false,
      additions: 10,
      deletions: 0,
      fileHash: "h2",
    },
  ];

  const zhStatus = buildSidebarSections({
    files: sampleFiles,
    progress: {},
    mode: "status",
    lang: "zh",
  });
  assert.deepEqual(
    zhStatus.sections.map((s) => s.title),
    ["已修改", "未跟踪 / 其他"],
  );

  const zhTree = buildSidebarSections({
    files: sampleFiles,
    progress: {},
    mode: "tree",
    lang: "zh",
  });
  assert.equal(zhTree.sections.find((s) => s.repoKey === "sdk-ios")?.badge, "软链");
  assert.equal(zhTree.sections.find((s) => s.repoKey === "sdk-android")?.badge, "工作树");

  // 5. Parity check between zh and en dictionaries
  const zhDict = getUiMessages("zh");
  const enDict = getUiMessages("en");
  assert.deepEqual(Object.keys(zhDict), Object.keys(enDict));
  assert.equal(zhDict.appTitle, "多仓代码审查");
  assert.equal(enDict.appTitle, "Multi-Repo Diff");
});

test("TC-11: Session attribution (Current Session vs All Sessions across transcripts, symlinks, subagents, Paseo turn hooks & manual saves)", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc11-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const realMobileDir = join(sandbox, "real-mobile");
  const hub = join(sandbox, "hub");
  const backendDir = join(hub, "service-go");
  const dataDir = join(sandbox, "data");
  const brainDir = join(sandbox, "brain");
  await mkdir(hub, { recursive: true });

  await initRepoWithCommit(realMobileDir, {
    gradlew: "#!/bin/sh\n",
    "OldDirty.kt": "val a = 1\n",
    "Shared.kt": "val s = 1\n",
    "CurrentEdit.kt": "val c = 1\n",
  });
  await symlink(realMobileDir, join(hub, "sdk-mobile"));

  await initRepoWithCommit(backendDir, {
    "legacy.go": "package p\n",
    "subagent_fix.go": "package p\n",
  });

  // 1. Simulate old uncommitted edits from 2 days ago across both repos
  const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
  for (const [absPath, content] of [
    [join(realMobileDir, "OldDirty.kt"), "val a = 2 // old session\n"],
    [join(realMobileDir, "Shared.kt"), "val s = 2 // old session\n"],
    [join(backendDir, "legacy.go"), "package p\n// old dirty\n"],
  ]) {
    await writeFile(absPath, content);
    await utimes(absPath, twoDaysAgo, twoDaysAgo);
  }

  // 2. Simulate active Antigravity session `conv-main` + child subagent `11111111-2222-3333-4444-555555555555`
  const mainConvId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const subConvId = "11111111-2222-3333-4444-555555555555";
  const mainLogDir = join(brainDir, mainConvId, ".system_generated", "logs");
  const subLogDir = join(brainDir, subConvId, ".system_generated", "logs");
  await mkdir(mainLogDir, { recursive: true });
  await mkdir(subLogDir, { recursive: true });

  // Write `CurrentEdit.kt` with an earlier mtime so it MUST match strictly via symlink canonical `realpath`, NOT command window!
  const tenMinAgo = new Date(Date.now() - 10 * 60_000);
  await writeFile(join(realMobileDir, "CurrentEdit.kt"), "val c = 99 // edited in conv-main\n");
  await utimes(join(realMobileDir, "CurrentEdit.kt"), tenMinAgo, tenMinAgo);
  await writeFile(join(backendDir, "subagent_fix.go"), "package p\n// fixed by subagent\n");
  await utimes(join(backendDir, "subagent_fix.go"), tenMinAgo, tenMinAgo);

  const cmdStartIso = new Date(Date.now() - 2000).toISOString();
  const cmdDoneIso = new Date(Date.now() + 500).toISOString();
  await writeFile(join(realMobileDir, "CmdGen.kt"), "val gen = true\n");

  const mainLines = [
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: new Date(Date.now() - 10_000).toISOString(),
      content: "Fix mobile and subagent",
    }),
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: cmdStartIso,
      tool_calls: [
        {
          name: "edit_file",
          // Note: Path uses realMobileDir while workspace scans via symlink `hub/sdk-mobile`!
          args: { Path: JSON.stringify(join(realMobileDir, "CurrentEdit.kt")) },
        },
        {
          name: "run_command",
          args: { CommandLine: '"./gen.sh"' },
        },
      ],
    }),
    JSON.stringify({
      step_index: 2,
      type: "GENERIC",
      created_at: cmdDoneIso,
      content: `Created At: ${cmdStartIso}\nCompleted At: ${cmdDoneIso}\nSpawned conversation://${subConvId}`,
    }),
  ];
  await writeFile(join(mainLogDir, "transcript.jsonl"), mainLines.join("\n") + "\n");

  const subLines = [
    JSON.stringify({
      step_index: 0,
      type: "PLANNER_RESPONSE",
      created_at: cmdStartIso,
      tool_calls: [
        {
          name: "write_file",
          args: { Path: join(backendDir, "subagent_fix.go") },
        },
      ],
    }),
  ];
  await writeFile(join(subLogDir, "transcript.jsonl"), subLines.join("\n") + "\n");

  const snap1 = await scanMultiRepoSnapshot(hub);
  assert.equal(snap1.files.length, 6, "Total dirty files across all sessions = 6");

  const attr1 = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: snap1.files,
    transcriptRootDir: brainDir,
  });

  const currentKeys1 = attr1.files
    .filter((f) => f.inCurrentSession)
    .map((f) => f.pathKey)
    .sort();
  assert.deepEqual(currentKeys1, [
    "sdk-mobile::CmdGen.kt",
    "sdk-mobile::CurrentEdit.kt",
    "service-go::subagent_fix.go",
  ]);

  // 3. User manually edits pre-existing `Shared.kt` (`Cmd+S`) during the session -> hash differs from baseline!
  await writeFile(join(realMobileDir, "Shared.kt"), "val s = 3 // touched in current session!\n");
  const snap2 = await scanMultiRepoSnapshot(hub);
  const attr2 = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap2.repos,
    files: snap2.files,
    transcriptRootDir: brainDir,
  });
  assert.equal(
    attr2.files.find((f) => f.pathKey === "sdk-mobile::Shared.kt")?.inCurrentSession,
    true,
  );
  assert.equal(
    attr2.files.find((f) => f.pathKey === "sdk-mobile::OldDirty.kt")?.inCurrentSession,
    false,
    "Untouched old dirty file stays excluded from Current Session",
  );

  // 4. Paseo turn-hook lifecycle (`recordSessionTurnStart` -> edit -> `recordSessionTurnEnd`)
  const paseoSess = "paseo:agent_42";
  await recordSessionTurnStart({
    dataDir,
    rootCwd: hub,
    sessionId: paseoSess,
    files: snap2.files,
  });
  await writeFile(join(backendDir, "paseo_turn.go"), "package p\n// turn edit\n");
  const snap3 = await scanMultiRepoSnapshot(hub);
  await recordSessionTurnEnd({
    dataDir,
    rootCwd: hub,
    sessionId: paseoSess,
    files: snap3.files,
  });
  const attrPaseo = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap3.repos,
    files: snap3.files,
    explicitSessionId: paseoSess,
    disableTranscriptAutoDetect: true,
  });
  assert.deepEqual(
    attrPaseo.files.filter((f) => f.inCurrentSession).map((f) => f.pathKey),
    ["service-go::paseo_turn.go"],
  );

  // 5. `computeScopedRepoVerifications` isolates current session pass status from old unverified files
  attrPaseo.files.find((f) => f.pathKey === "service-go::paseo_turn.go").verification = {
    unitStatus: "pass",
    deviceStatus: "na",
    unitPct: 100,
    devicePct: null,
    uncoveredLines: [],
  };
  const scopedVer = computeScopedRepoVerifications(
    attrPaseo.files.filter((f) => f.inCurrentSession),
    {
      "service-go": {
        repoKey: "service-go",
        deviceApplicable: false,
        unitStatus: "partial",
        deviceStatus: "na",
        unitPct: 30,
        devicePct: null,
      },
    },
  );
  assert.equal(scopedVer["service-go"]?.unitStatus, "pass");
  assert.equal(scopedVer["service-go"]?.unitPct, 100);
});

test("TC-12: External linked Git worktree auto-discovery, smart branch+uncommitted scope & idle conversation attribution", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc12-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const realAndroidDir = join(sandbox, "external-src", "sdk-android");
  const externalWorktreesRoot = join(sandbox, "worktrees", "ticket-592");
  const extWtDir = join(externalWorktreesRoot, "sdk-android");
  const brainDir = join(sandbox, "brain");
  const dataDir = join(sandbox, "plugin-data");
  await mkdir(hub, { recursive: true });
  await mkdir(externalWorktreesRoot, { recursive: true });
  await mkdir(brainDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  await initRepoWithCommit(realAndroidDir, {
    gradlew: "#!/bin/sh\n",
    "src/BannerView.kt": "class BannerView {\n  fun load() = 1\n}\n",
  });
  await symlink(realAndroidDir, join(hub, "sdk-android"));

  // 1. Create two external linked worktrees: `extWtDir` (`agent/feat-banner`) and a flat sibling `siblingWtDir` (`agent/feat-banner-v2` — prefix trap!)
  const flatPool = join(sandbox, "flat-pool");
  const siblingWtDir = join(flatPool, "feat-other");
  await mkdir(flatPool, { recursive: true });
  git(realAndroidDir, ["worktree", "add", extWtDir, "-b", "agent/feat-banner", "main"]);
  git(realAndroidDir, ["worktree", "add", siblingWtDir, "-b", "agent/feat-banner-v2", "main"]);
  await writeFile(join(siblingWtDir, "src/Other.kt"), "class Other\n");
  git(siblingWtDir, ["add", "."]);
  git(siblingWtDir, ["commit", "-m", "feat: other branch"]);

  await writeFile(
    join(extWtDir, "src/BannerView.kt"),
    "class BannerView {\n  fun load() = 2\n  fun renderHtml() = true\n}\n",
  );
  await writeFile(join(extWtDir, "src/HtmlBridge.kt"), "class HtmlBridge\n");
  git(extWtDir, ["add", "."]);
  git(extWtDir, ["commit", "-m", "feat: banner html support"]);

  // Also add an uncommitted dotfile noise `.meta.json` in `realAndroidDir` (on `main`)
  await writeFile(join(realAndroidDir, ".meta.json"), '{"cron":true}\n');

  // 2. Programmatic default `working` scope keeps clean committed worktrees out, while `smart` scope surfaces them!
  const workingSnap = await scanMultiRepoSnapshot(hub);
  assert.deepEqual(
    workingSnap.files.map((f) => f.pathKey),
    ["sdk-android::.meta.json"],
  );

  const smartSnap = await scanMultiRepoSnapshot(hub, { scope: "smart" });
  const extRepo = smartSnap.repos.find((r) => r.branch === "agent/feat-banner");
  assert.ok(extRepo, "External linked worktree discovered automatically via git worktree list");
  assert.equal(extRepo.repoKey, "sdk-android@agent/feat-banner");
  assert.equal(extRepo.displayPath, "sdk-android @ agent/feat-banner");
  assert.equal(extRepo.isWorktree, true);

  const bannerFile = smartSnap.files.find(
    (f) => f.pathKey === "sdk-android@agent/feat-banner::src/BannerView.kt",
  );
  assert.ok(bannerFile);
  assert.equal(bannerFile.uncommitted, false, "Purely committed branch file marked uncommitted=false");

  // 3. `getRepoFileHunks` & `getRepoFileContext` resolve hunks against merge-base in `smart` scope
  const hunkRes = await getRepoFileHunks({
    rootCwd: hub,
    pathKey: bannerFile.pathKey,
    scope: "smart",
  });
  assert.equal(hunkRes.status, "ok");
  assert.equal(hunkRes.hunks.length, 1);
  assert.ok(hunkRes.hunks[0].lines.some((l) => l.type === "add" && l.content.includes("renderHtml")));

  const oldCtx = await getRepoFileContext({
    rootCwd: hub,
    pathKey: bannerFile.pathKey,
    side: "old",
    startLine: 1,
    endLine: 3,
    scope: "smart",
  });
  assert.equal(oldCtx.status, "ok");
  assert.ok(oldCtx.lines.some((l) => l.content.includes("fun load() = 1")));

  // 4. Idle historical conversation (`7h ago`) vs newer dotfile/empty conversation (`5m ago`)
  const bannerConvId = "59259259-aaaa-bbbb-cccc-dddddddddddd";
  const idleConvId = "99999999-aaaa-bbbb-cccc-eeeeeeeeeeee";
  const bannerLogDir = join(brainDir, bannerConvId, ".system_generated", "logs");
  const idleLogDir = join(brainDir, idleConvId, ".system_generated", "logs");
  await mkdir(bannerLogDir, { recursive: true });
  await mkdir(idleLogDir, { recursive: true });

  const sevenHoursAgo = new Date(Date.now() - 7 * 3600 * 1000);
  const twentyMinAgo = new Date(Date.now() - 20 * 60 * 1000);

  await writeFile(
    join(bannerLogDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: sevenHoursAgo.toISOString(),
        content: "<USER_REQUEST>\n开发 Banner HTML 广告支持\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: sevenHoursAgo.toISOString(),
        tool_calls: [
          {
            name: "run_command",
            args: { CommandLine: JSON.stringify(`git checkout agent/feat-banner && cd ${extWtDir}`) },
          },
        ],
      }),
    ].join("\n") + "\n",
  );
  await utimes(join(bannerLogDir, "transcript.jsonl"), sevenHoursAgo, sevenHoursAgo);

  await writeFile(
    join(idleLogDir, "transcript.jsonl"),
    JSON.stringify({
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: twentyMinAgo.toISOString(),
      content: "<USER_REQUEST>\n闲聊看下进展\n</USER_REQUEST>",
    }) + "\n",
  );
  await utimes(join(idleLogDir, "transcript.jsonl"), twentyMinAgo, twentyMinAgo);

  const attr = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: smartSnap.repos,
    files: smartSnap.files,
    transcriptRootDir: brainDir,
  });

  // Smart auto-picker selects `bannerConvId` (2 real source files) over `idleConvId` (0 files) AND excludes `.meta.json`!
  assert.equal(attr.sessionId, `agy:${bannerConvId}`);
  assert.deepEqual(
    attr.files
      .filter((f) => f.inCurrentSession)
      .map((f) => f.pathKey)
      .sort(),
    [
      "sdk-android@agent/feat-banner::src/BannerView.kt",
      "sdk-android@agent/feat-banner::src/HtmlBridge.kt",
    ],
  );
  assert.ok(
    attr.recentSessions.some(
      (s) =>
        s.sessionId === `agy:${bannerConvId}` &&
        s.title === "开发 Banner HTML 广告支持" &&
        s.matchedFileCount === 2,
    ),
  );

  // 5. Uncommitted working-tree revert that cancels out a feature-branch commit MUST still surface in `smart` scope!
  await writeFile(join(extWtDir, "src/BannerView.kt"), "class BannerView {\n  fun load() = 1\n}\n");
  const revertSnap = await scanMultiRepoSnapshot(hub, { scope: "smart" });
  const revertedBanner = revertSnap.files.find(
    (f) => f.pathKey === "sdk-android@agent/feat-banner::src/BannerView.kt",
  );
  assert.ok(revertedBanner, "Uncommitted revert cancelling branch commit stays visible in smart scope");
  assert.equal(revertedBanner.uncommitted, true);
  const revertHunks = await getRepoFileHunks({
    rootCwd: hub,
    pathKey: revertedBanner.pathKey,
    scope: "smart",
  });
  assert.equal(revertHunks.status, "ok");
  assert.equal(revertHunks.hunks.length, 1);
  assert.ok(revertHunks.hunks[0].lines.some((l) => l.type === "del" && l.content.includes("renderHtml")));

  // 6. Antigravity `conversation_summaries.db` sidebar title + workspace filtering + external session-edited Git repo discovery
  const sqliteMod = await import("node:sqlite").catch(() => null);
  if (sqliteMod?.DatabaseSync) {
    const extPluginRepo = join(sandbox, "outside-agent", "my-diff-plugin");
    await initRepoWithCommit(extPluginRepo, { "index.ts": "export const v = 1;\n" });
    await writeFile(join(extPluginRepo, "index.ts"), "export const v = 2;\n");

    const orcaConvId = "e3697ded-1111-2222-3333-444444444444";
    const unrelatedConvId = "00000000-1111-2222-3333-999999999999";
    for (const cid of [orcaConvId, unrelatedConvId]) {
      await mkdir(join(brainDir, cid, ".system_generated", "logs"), { recursive: true });
    }
    await writeFile(
      join(brainDir, orcaConvId, ".system_generated", "logs", "transcript.jsonl"),
      [
        JSON.stringify({
          step_index: 0,
          source: "USER_EXPLICIT",
          type: "USER_INPUT",
          created_at: new Date().toISOString(),
          content: "<USER_REQUEST>\norca项目，我想看看能不能引入到我的工作中？\n</USER_REQUEST>",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [
            { name: "edit_file", args: { Path: JSON.stringify(join(extPluginRepo, "index.ts")) } },
          ],
        }),
      ].join("\n") + "\n",
    );
    await writeFile(
      join(brainDir, unrelatedConvId, ".system_generated", "logs", "transcript.jsonl"),
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content: "<USER_REQUEST>\nunrelated project chat\n</USER_REQUEST>",
      }) + "\n",
    );

    const dbPath = join(sandbox, "conversation_summaries.db");
    const db = new sqliteMod.DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        last_modified_time TEXT NOT NULL,
        workspace_uris TEXT NOT NULL,
        project_id TEXT NOT NULL DEFAULT '',
        parent_conversation_id TEXT NOT NULL DEFAULT '',
        killed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE conversation_parents (
        conversation_id TEXT PRIMARY KEY,
        parent_id TEXT NOT NULL
      );
    `);
    const ins = db.prepare(
      "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, '', 0)",
    );
    ins.run(
      orcaConvId,
      "Evaluating Orca Project for Work",
      new Date().toISOString(),
      JSON.stringify([`file://${realAndroidDir}`]),
      "proj-mobile-hub",
    );
    ins.run(
      bannerConvId,
      "开发 Banner HTML 广告支持",
      sevenHoursAgo.toISOString(),
      JSON.stringify([`file://${hub}`]),
      "proj-mobile-hub",
    );
    ins.run(
      unrelatedConvId,
      "Other Project Widget",
      new Date().toISOString(),
      JSON.stringify(["file:///nonexistent/other-project"]),
      "proj-other",
    );
    db.close();

    const agyProjects = await listAntigravityProjects({ transcriptRootDir: brainDir });
    assert.equal(agyProjects.length, 1);
    assert.equal(agyProjects[0].projectId, "proj-mobile-hub");

    const baseRepos = await discoverRepositories(hub);
    const extraRoots = await discoverSessionExternalRepoRoots({
      rootCwd: hub,
      baseRepos,
      transcriptRootDir: brainDir,
    });
    assert.equal(extraRoots.length, 1);

    const fullSnap = await scanMultiRepoSnapshot(hub, {
      scope: "smart",
      extraRepoPaths: extraRoots,
    });
    const attrDb = await attachSessionAttribution({
      dataDir,
      rootCwd: hub,
      repos: fullSnap.repos,
      files: fullSnap.files,
      transcriptRootDir: brainDir,
    });

    const orcaOpt = attrDb.recentSessions.find((s) => s.sessionId === `agy:${orcaConvId}`);
    assert.ok(orcaOpt, "Current workspace conversation appears with exact Antigravity sidebar title");
    assert.equal(orcaOpt.title, "Evaluating Orca Project for Work");
    assert.equal(orcaOpt.matchedFileCount, 1);
    assert.equal(
      attrDb.recentSessions.some((s) => s.sessionId === `agy:${unrelatedConvId}`),
      false,
      "Unrelated workspace zero-file chat is excluded",
    );
  }
});

test("TC-13: Zero-command automatic Unit & Physical Real-Device status detection (JUnit XML, XCTest summary.json, uvs_summary.json & Agent transcript)", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc13-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const androidRepo = join(hub, "sdk-android");
  const iosRepo = join(hub, "sdk-ios");
  const nodeRepo = join(hub, "pkg-node");
  const extDocsDir = join(sandbox, "docs");
  const brainDir = join(sandbox, "brain");
  const dataDir = join(sandbox, "data");
  await mkdir(extDocsDir, { recursive: true });
  await mkdir(brainDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  await initRepoWithCommit(androidRepo, {
    gradlew: "#!/bin/sh\n",
    ".gitignore": "**/build/\n",
    "mod-a/src/A.kt": "class A { fun v() = 1 }\n",
    "mod-b/src/B.kt": "class B { fun v() = 1 }\n",
    "README.md": "# SDK\n",
  });
  await initRepoWithCommit(iosRepo, {
    Podfile: "platform :ios, '13.0'\n",
    "Core/Slot.m": "int slot() { return 1; }\n",
  });
  await initRepoWithCommit(nodeRepo, {
    "index.ts": "export const x = 1;\n",
  });

  // Dirty changes across all 3 repos
  await writeFile(join(androidRepo, "mod-a/src/A.kt"), "class A { fun v() = 2 }\n");
  await writeFile(join(androidRepo, "mod-b/src/B.kt"), "class B { fun v() = 2 }\n");
  await writeFile(join(androidRepo, "README.md"), "# SDK v2\n");
  await writeFile(join(iosRepo, "Core/Slot.m"), "int slot() { return 2; }\n");
  await writeFile(join(nodeRepo, "index.ts"), "export const x = 2;\n");

  await new Promise((r) => setTimeout(r, 40));

  // 1. Module-scoped Gradle JUnit XML in `mod-a` ONLY (`mod-b` stays unverified!)
  const junitDir = join(androidRepo, "mod-a", "build", "test-results", "testDebugUnitTest");
  await mkdir(junitDir, { recursive: true });
  await writeFile(
    join(junitDir, "TEST-com.example.ATest.xml"),
    `<?xml version="1.0" encoding="UTF-8"?><testsuite name="ATest" tests="4" failures="0" errors="0"></testsuite>`,
  );

  // 2. External XCTest `summary.json` + Simulator `uvs_summary.json` for `iosRepo`, and Physical `uvs_summary.json` for `androidRepo`
  const xctestOut = join(extDocsDir, "ios-xctest", "run-01");
  const iosUvsOut = join(extDocsDir, "uvs-ios");
  const androidUvsOut = join(extDocsDir, "uvs-android");
  await mkdir(xctestOut, { recursive: true });
  await mkdir(iosUvsOut, { recursive: true });
  await mkdir(androidUvsOut, { recursive: true });

  await writeFile(
    join(xctestOut, "summary.json"),
    JSON.stringify({
      repo: iosRepo,
      source_unchanged: true,
      results: [{ test: "Tests/SlotTests.m", passed: true, exit_code: 0 }],
    }),
  );
  // Simulator serial on iOS must NOT pass `deviceStatus`!
  await writeFile(
    join(iosUvsOut, "uvs_summary.json"),
    JSON.stringify({
      repo_path: iosRepo,
      platforms: {
        ios: {
          ok: true,
          device_serial: "872D400E-B7C7-44A9-B74B-943F7930C05F",
          passed: 5,
          total: 5,
        },
      },
    }),
  );
  // Physical Android USB serial -> automatically marks `androidRepo` real-device `pass`!
  await writeFile(
    join(androidUvsOut, "uvs_summary.json"),
    JSON.stringify({
      repo_path: androidRepo,
      platforms: {
        android: {
          ok: true,
          device_serial: "98e516bf0922",
          passed: 6,
          total: 6,
        },
      },
    }),
  );

  // 3. Agent transcript running `npm --prefix <nodeRepo> test` with exit code 0 -> auto `unitStatus: "pass"`!
  const convId = "99999999-aaaa-bbbb-cccc-111111111111";
  const logDir = join(brainDir, convId, ".system_generated", "logs");
  await mkdir(logDir, { recursive: true });
  const doneIso = new Date(Date.now() + 200).toISOString();
  await writeFile(
    join(logDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 1,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: doneIso,
        content: "<USER_REQUEST>Run unit tests</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: doneIso,
        tool_calls: [
          {
            name: "run_command",
            args: { CommandLine: JSON.stringify(`npm --prefix ${nodeRepo} test`) },
          },
        ],
      }),
      JSON.stringify({
        step_index: 3,
        source: "MODEL",
        type: "GENERIC",
        created_at: doneIso,
        content: `Completed At: ${doneIso}\nCommand exited with code 0.\n`,
      }),
    ].join("\n") + "\n",
  );

  invalidateVerificationCache();
  const snap = await scanMultiRepoSnapshot(hub);
  const ver = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap.repos,
    files: snap.files,
    extraVerificationDirs: [extDocsDir],
    transcriptRootDir: brainDir,
  });

  const byKey = new Map(ver.files.map((f) => [f.pathKey, f.verification]));
  // Module-scoped JUnit XML: mod-a passed, mod-b untouched -> unverified, README.md -> na!
  assert.equal(byKey.get("sdk-android::mod-a/src/A.kt")?.unitStatus, "pass");
  assert.equal(byKey.get("sdk-android::mod-b/src/B.kt")?.unitStatus, "unverified");
  assert.equal(byKey.get("sdk-android::README.md")?.unitStatus, "na");
  assert.equal(byKey.get("sdk-android::README.md")?.deviceStatus, "na");
  // Physical Android UVS -> device pass!
  assert.equal(byKey.get("sdk-android::mod-a/src/A.kt")?.deviceStatus, "pass");

  // iOS XCTest summary.json -> unit pass; Simulator UVS -> device stays unverified!
  assert.equal(byKey.get("sdk-ios::Core/Slot.m")?.unitStatus, "pass");
  assert.equal(byKey.get("sdk-ios::Core/Slot.m")?.deviceStatus, "unverified");

  // Node transcript `npm --prefix ... test` -> unit pass!
  assert.equal(byKey.get("pkg-node::index.ts")?.unitStatus, "pass");

  // Editing `pkg-node::index.ts` AFTER the test run automatically downgrades to `stale`!
  await new Promise((r) => setTimeout(r, 1800));
  await writeFile(join(nodeRepo, "index.ts"), "export const x = 3;\n");
  const snapAfter = await scanMultiRepoSnapshot(hub);
  const verAfter = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snapAfter.repos,
    files: snapAfter.files,
    extraVerificationDirs: [extDocsDir],
    transcriptRootDir: brainDir,
  });
  const nodeFileAfter = verAfter.files.find((f) => f.pathKey === "pkg-node::index.ts");
  assert.equal(nodeFileAfter?.verification?.unitStatus, "stale");
});

test("TC-14: Smart scope filters Gerrit Change-Id & cherry-picked equivalent merges and local-trunk-merged worktrees", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc14-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const mainRepo = join(sandbox, "repos", "sdk-ios");
  const wtRoot = join(sandbox, "worktrees");
  await mkdir(hub, { recursive: true });
  await mkdir(wtRoot, { recursive: true });

  await initRepoWithCommit(mainRepo, {
    "Core/Session.m": "int initSession() { return 1; }\n",
    "Core/Banner.m": "int banner() { return 1; }\n",
    "Core/Proxy.m": "int proxy() { return 1; }\n",
  });
  await symlink(mainRepo, join(hub, "sdk-ios"));

  // Pin stale `origin/HEAD` at initial commit to reproduce `origin/HEAD` lagging behind `origin/main` & local `main`
  const initSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: mainRepo, encoding: "utf8" }).trim();
  git(mainRepo, ["update-ref", "refs/remotes/origin/HEAD", initSha]);

  // 1. Worktree A (`agent/ios-230-compile-fix`): commit with Change-Id, then land amended version on `origin/main`
  const wtChangeId = join(wtRoot, "ios-230-compile-fix");
  git(mainRepo, ["worktree", "add", wtChangeId, "-b", "agent/ios-230-compile-fix", "main"]);
  await writeFile(join(wtChangeId, "Core/Session.m"), "int initSession() { return 2; // draft v1 }\n");
  git(wtChangeId, ["add", "."]);
  git(wtChangeId, [
    "commit",
    "-m",
    "PROJ-642 [Fix] Destroy NSURLSession\n\nChange-Id: I906590f1858df5413cc0550f9032244ed197d8fc",
  ]);

  // Simulate Gerrit landing an amended patch (different line -> different patch-id, same Change-Id!) onto main & origin/main
  await writeFile(
    join(mainRepo, "Core/Session.m"),
    "int initSession() { return 2; /* landed via Gerrit rebase */ }\n",
  );
  git(mainRepo, ["add", "."]);
  git(mainRepo, [
    "commit",
    "-m",
    "PROJ-642 [Fix] Destroy NSURLSession (landed)\n\nChange-Id: I906590f1858df5413cc0550f9032244ed197d8fc",
  ]);
  const originMainSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: mainRepo,
    encoding: "utf8",
  }).trim();
  git(mainRepo, ["update-ref", "refs/remotes/origin/main", originMainSha]);

  // 2. Worktree B (`debug/joint-test`): 1 equivalently-merged commit + 1 uncommitted working-tree file
  const wtMixed = join(wtRoot, "joint-test");
  git(mainRepo, ["worktree", "add", wtMixed, "-b", "debug/joint-test", initSha]);
  await writeFile(
    join(wtMixed, "Core/Session.m"),
    "int initSession() { return 2; // local pre-rebase copy }\n",
  );
  git(wtMixed, ["add", "."]);
  git(wtMixed, [
    "commit",
    "-m",
    "PROJ-642 [Fix] Destroy NSURLSession\n\nChange-Id: I906590f1858df5413cc0550f9032244ed197d8fc",
  ]);
  await writeFile(join(wtMixed, "Core/Banner.m"), "int banner() { return 99; // uncommitted debug }\n");

  // 3. Worktree C (`agent/pp-perf-phase2`): merged into local `main`, while `origin/main` is still behind!
  const wtLocalMerged = join(wtRoot, "pp-perf-phase2");
  git(mainRepo, ["worktree", "add", wtLocalMerged, "-b", "agent/pp-perf-phase2", originMainSha]);
  await writeFile(join(wtLocalMerged, "Core/Proxy.m"), "int proxy() { return 42; }\n");
  git(wtLocalMerged, ["add", "."]);
  git(wtLocalMerged, ["commit", "-m", "perf: lazy rust proxy"]);
  git(mainRepo, ["merge", "--ff-only", "agent/pp-perf-phase2"]);

  // 4. Worktree D (`agent/step3-v21`): genuinely unmerged commit
  const wtUnmerged = join(wtRoot, "step3-v21");
  git(mainRepo, ["worktree", "add", wtUnmerged, "-b", "agent/step3-v21", originMainSha]);
  await mkdir(join(wtUnmerged, "Tests"), { recursive: true });
  await writeFile(join(wtUnmerged, "Tests/ReplayTest.m"), "void testReplay() {}\n");
  git(wtUnmerged, ["add", "."]);
  git(wtUnmerged, [
    "commit",
    "-m",
    "PROJ-647 [Test] Golden replay test\n\nChange-Id: Ifd5ac3c9bb8166512f5549df352a03ec9c716200",
  ]);

  const snap = await scanMultiRepoSnapshot(hub, { scope: "smart" });
  const keys = snap.files.map((f) => f.pathKey).sort();
  assert.deepEqual(
    keys,
    [
      "sdk-ios@agent/step3-v21::Tests/ReplayTest.m",
      "sdk-ios@debug/joint-test::Core/Banner.m",
    ],
    "Equivalently merged worktrees and local-trunk-merged worktrees must be excluded, keeping only genuinely unmerged work",
  );
  assert.equal(
    snap.files.find((f) => f.pathKey === "sdk-ios@debug/joint-test::Core/Banner.m")?.uncommitted,
    true,
  );
  assert.equal(
    snap.files.find((f) => f.pathKey === "sdk-ios@agent/step3-v21::Tests/ReplayTest.m")?.uncommitted,
    false,
  );
});

test("TC-15: Untracked package-manager and build caches (.spm-cache, .build, DerivedData, Pods, node_modules, xcuserdata, .DS_Store) are excluded", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc15-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const repoDir = join(sandbox, "ios-repo");
  await initRepoWithCommit(repoDir, { "README.md": "# iOS SDK\n" });

  const noisyFiles = [
    "SampleAppDemo/.spm-cache/artifacts/vendor/AnalyticsKit.xcframework/Info.plist",
    "SampleAppDemo/.spm-cache/artifacts/vendor/AnalyticsKit.xcframework/ios-arm64/AnalyticsKit",
    ".build/arm64-apple-macosx/debug/Module.swiftmodule",
    "DerivedData/Build/Intermediates.noindex/SDK.build/Objects/file.o",
    "SampleAppDemo/Pods/SnapKit/Source/Constraint.swift",
    "tools/web/node_modules/pkg/index.js",
    "SampleSDK.xcodeproj/project.xcworkspace/xcuserdata/dev.xcuserdatad/UserInterfaceState.xcuserstate",
    ".DS_Store",
    "SampleAppDemo/.DS_Store",
  ];
  for (const rel of noisyFiles) {
    const abs = join(repoDir, rel);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, "cached artifact\n");
  }
  await mkdir(join(repoDir, "SampleAppDemo"), { recursive: true });
  await writeFile(join(repoDir, "SampleAppDemo/RealFeature.swift"), "struct RealFeature {}\n");
  await writeFile(join(repoDir, ".meta.json"), '{"keep":true}\n');

  const snap = await scanMultiRepoSnapshot(repoDir, { scope: "smart" });
  assert.deepEqual(
    snap.files.map((f) => f.path).sort(),
    [".meta.json", "SampleAppDemo/RealFeature.swift"],
  );
});

test("TC-16: Paseo + Antigravity CLI dual-brain attribution prevents 0-to-121 cross-session leak on read-only scratch scripts & stale createdAt", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc16-"));
  const prevEnv = process.env.MRD_TRANSCRIPT_DIR;
  t.after(async () => {
    if (prevEnv === undefined) delete process.env.MRD_TRANSCRIPT_DIR;
    else process.env.MRD_TRANSCRIPT_DIR = prevEnv;
    await rm(sandbox, { recursive: true, force: true });
  });

  // 1. Verify Paseo ACP persistence envelope unwrapping
  const extracted = extractAgySessionFromPaseoAgent({
    id: "23f3ab81-f79b-4c65-8be9-84eda7452737",
    provider: "antigravity",
    runtimeInfo: {
      provider: "antigravity",
      sessionId:
        'plugin:{"version":1,"data":{"sessionId":"8ca219da-ab3b-4a86-a488-0b65aa16674e"}}',
    },
  });
  assert.equal(extracted, "agy:8ca219da-ab3b-4a86-a488-0b65aa16674e");

  // 2. Set up dual brain dirs (`antigravity-cli/brain` + `antigravity/brain`) and multi-repo hub
  const cliBrain = join(sandbox, ".gemini", "antigravity-cli", "brain");
  const ideBrain = join(sandbox, ".gemini", "antigravity", "brain");
  const dataDir = join(sandbox, "data");
  const hub = join(sandbox, "Workspace-Hub");
  const sdkIos = join(sandbox, "repos", "mobile-sdk-ios");
  const wtOther = join(sandbox, "worktrees", "feature-widget", "mobile-sdk-ios");
  const extRime = join(sandbox, "external", "Rime");
  await mkdir(cliBrain, { recursive: true });
  await mkdir(ideBrain, { recursive: true });
  await mkdir(hub, { recursive: true });

  await initRepoWithCommit(sdkIos, { "BannerView.m": "int v = 1;\n" });
  await symlink(sdkIos, join(hub, "mobile-sdk-ios"));
  git(sdkIos, ["worktree", "add", wtOther, "-b", "agent/feature-widget", "main"]);
  await writeFile(join(wtOther, "BannerView.m"), "int v = 2; // owned by widget session\n");

  await initRepoWithCommit(extRime, { "default.yaml": "schema: rime\n" });
  await writeFile(join(extRime, "default.yaml"), "schema: rime_dirty\n");

  process.env.MRD_TRANSCRIPT_DIR = `${cliBrain}:${ideBrain}`;

  // Historical IDE conversation edited `wtOther` and `extRime` 2 days ago
  const oldConvId = "11111111-aaaa-bbbb-cccc-000000000001";
  const oldLogDir = join(ideBrain, oldConvId, ".system_generated", "logs");
  await mkdir(oldLogDir, { recursive: true });
  const twoDaysAgoIso = new Date(Date.now() - 48 * 3600_000).toISOString();
  await writeFile(
    join(oldLogDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: twoDaysAgoIso,
        content: "<USER_REQUEST>Update widget and Rime</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: twoDaysAgoIso,
        tool_calls: [
          { name: "edit_file", args: { Path: join(wtOther, "BannerView.m") } },
          { name: "edit_file", args: { Path: join(extRime, "default.yaml") } },
        ],
      }),
    ].join("\n") + "\n",
  );

  // Active Paseo/CLI conversation `8ca219da-...` has ZERO code edits and only runs read-only scratch Python scripts & git fetch/cherry
  const mainConvId = "8ca219da-ab3b-4a86-a488-0b65aa16674e";
  const mainScratchDir = join(cliBrain, mainConvId, "scratch");
  const mainLogDir = join(cliBrain, mainConvId, ".system_generated", "logs");
  await mkdir(mainScratchDir, { recursive: true });
  await mkdir(mainLogDir, { recursive: true });

  const auditPy = join(mainScratchDir, "audit_unmerged_code.py");
  await writeFile(
    auditPy,
    [
      "import json, subprocess",
      `subprocess.run(['git', '-C', ${JSON.stringify(sdkIos)}, 'status'])`,
      "open('/tmp/opencode_audit_test.json', 'w').write(json.dumps({'ok': True}))",
    ].join("\n") + "\n",
  );

  const nowIso = new Date().toISOString();
  await writeFile(
    join(mainLogDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: nowIso,
        content: "<USER_REQUEST>Check unmerged repositories</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: nowIso,
        tool_calls: [
          {
            name: "run_command",
            args: {
              CommandLine: `git -C ${sdkIos} fetch --dry-run && python3 ${auditPy}`,
            },
          },
          {
            name: "run_command",
            args: {
              CommandLine: `git -C /tmp/other-android worktree remove /tmp/wt && git -C /tmp/other-android branch -D agent/feature-widget`,
            },
          },
          {
            name: "run_command",
            args: {
              CommandLine: `git -C /tmp/unrelated-repo commit -m "unrelated"`,
            },
          },
        ],
      }),
    ].join("\n") + "\n",
  );

  // External repo discovery for `mainConvId` must NOT pull in `extRime` from `oldConvId`!
  const baseRepos = await discoverRepositories(hub);
  const extraForMain = await discoverSessionExternalRepoRoots({
    rootCwd: hub,
    baseRepos,
    explicitSessionId: mainConvId,
  });
  assert.deepEqual(extraForMain, [], "Read-only session must not inherit old session's external Rime repo");

  // Scan #1 (initial ledger creation)
  const snap1 = await scanMultiRepoSnapshot(hub, { scope: "smart", extraRepoPaths: extraForMain });
  const attr1 = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: snap1.files,
    explicitSessionId: mainConvId,
  });
  assert.equal(attr1.sessionId, `agy:${mainConvId}`);
  assert.equal(attr1.sessionFileCount, 0);

  // Simulate background session modifying `wtOther/BannerView.m` and adding `wtOther/NewBg.m` before Scan #2!
  await writeFile(join(wtOther, "BannerView.m"), "int v = 3; // background agent edit\n");
  await writeFile(join(wtOther, "NewBg.m"), "int bg = 1;\n");

  const snap2 = await scanMultiRepoSnapshot(hub, { scope: "smart", extraRepoPaths: extraForMain });
  const attr2 = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap2.repos,
    files: snap2.files,
    explicitSessionId: mainConvId,
  });
  assert.equal(
    attr2.sessionFileCount,
    0,
    "Second scan after read-only Python diagnostics and background worktree edits must still report 0 files in Current Session",
  );

  // Also verify non-AGY Paseo session (`paseo:<id>`) with 5-day-old `sessionStartedAt` stays strictly at 0 files across multiple scans
  const paseoAttr1 = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: structuredClone(snap1.files),
    explicitSessionId: "paseo:23f3ab81-f79b-4c65-8be9-84eda7452737",
    sessionStartedAt: twoDaysAgoIso,
    disableTranscriptAutoDetect: true,
  });
  assert.equal(paseoAttr1.sessionFileCount, 0);

  const paseoAttr2 = await attachSessionAttribution({
    dataDir,
    rootCwd: hub,
    repos: snap2.repos,
    files: structuredClone(snap2.files),
    explicitSessionId: "paseo:23f3ab81-f79b-4c65-8be9-84eda7452737",
    sessionStartedAt: twoDaysAgoIso,
    disableTranscriptAutoDetect: true,
  });
  assert.equal(paseoAttr2.sessionFileCount, 0);
});

test("TC-17: Noise agent filtering, prompt-mention subagent immunity, dual-DB title merge & non-AGY Paseo timeline attribution", async (t) => {
  // 1. Noise Paseo agent detection
  assert.equal(
    isNoisePaseoAgent({
      id: "obs-1",
      title: "观测台分析 · 构建耗时巡检",
      provider: "claude",
      labels: { "observatory.role": "insight" },
    }),
    true,
  );
  assert.equal(
    isNoisePaseoAgent({
      id: "sched-1",
      title: "Daily Inbox",
      provider: "antigravity-auto",
      labels: { "paseo.schedule-id": "26e32b94" },
    }),
    true,
  );
  assert.equal(
    isNoisePaseoAgent({
      id: "fg-1",
      title: "feat · iOS · 视图布局与横幅修复",
      provider: "antigravity",
      labels: { "paseo.open-agent-tab.cid_1": "true" },
    }),
    false,
  );

  // 2. Prompt-mention immunity + dual-DB summary title preservation + non-AGY externalSessions
  const tmp = await mkdtemp(join(tmpdir(), "mrd-tc17-"));
  const prevTranscriptEnv = process.env.MRD_TRANSCRIPT_DIR;
  t.after(async () => {
    if (prevTranscriptEnv === undefined) delete process.env.MRD_TRANSCRIPT_DIR;
    else process.env.MRD_TRANSCRIPT_DIR = prevTranscriptEnv;
    invalidateSessionTranscriptCache();
    await rm(tmp, { recursive: true, force: true });
  });

  const wsRoot = join(tmp, "ws");
  const repoMain = join(wsRoot, "sdk-core");
  const extSyncRepo = join(tmp, "external-sync-hub");
  const wtCodex = join(tmp, "worktrees", "sdk-core-codex");
  const dataDir = join(tmp, "data");
  const cliRoot = join(tmp, "agy-cli");
  const ideRoot = join(tmp, "agy-ide");
  const cliBrain = join(cliRoot, "brain");
  const ideBrain = join(ideRoot, "brain");

  await mkdir(repoMain, { recursive: true });
  await mkdir(extSyncRepo, { recursive: true });
  await mkdir(cliBrain, { recursive: true });
  await mkdir(ideBrain, { recursive: true });

  git(repoMain, ["init", "-b", "main"]);
  await writeFile(join(repoMain, "Core.swift"), "let v = 1\n");
  await writeFile(join(repoMain, "ZeroIdle.swift"), "let z = 0\n");
  git(repoMain, ["add", "."]);
  git(repoMain, ["commit", "-m", "init core"]);

  git(repoMain, ["worktree", "add", "-b", "agent/codex-feature", wtCodex, "main"]);
  await writeFile(join(wtCodex, "CodexFeature.swift"), "let codex = true\n");

  git(extSyncRepo, ["init", "-b", "main"]);
  await writeFile(join(extSyncRepo, ".zshrc"), "export PATH=$PATH\n");
  git(extSyncRepo, ["add", "."]);
  git(extSyncRepo, ["commit", "-m", "init sync"]);
  await writeFile(join(extSyncRepo, ".zshrc"), "export PATH=/opt/bin:$PATH\n");

  await writeFile(join(repoMain, "Core.swift"), "let v = 2 // edited in convB\n");

  const convA = "88888888-aaaa-4444-8888-aaaaaaaaaaaa"; // edited external-sync-hub/.zshrc
  const convB = "66666666-bbbb-4444-8888-bbbbbbbbbbbb"; // mentions convA in USER_INPUT, edits Core.swift
  const convIdleOld = "00000000-cccc-4444-8888-cccccccccccc"; // 0-file chat

  for (const [cid, dir] of [
    [convA, cliBrain],
    [convB, cliBrain],
    [convB, ideBrain],
    [convIdleOld, cliBrain],
  ]) {
    await mkdir(join(dir, cid, ".system_generated", "logs"), { recursive: true });
  }

  const nowMs = Date.now();
  await writeFile(
    join(cliBrain, convA, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        created_at: new Date(nowMs - 60_000).toISOString(),
        content: "<USER_REQUEST>Update dotfiles</USER_REQUEST>",
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: new Date(nowMs - 58_000).toISOString(),
        tool_calls: [{ name: "edit_file", args: { Path: join(extSyncRepo, ".zshrc") } }],
      }),
    ].join("\n") + "\n",
  );

  const convBLines = [
    JSON.stringify({
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: new Date(nowMs - 20_000).toISOString(),
      content: `<USER_REQUEST>https://internal.example.com/doc/123 check issue from conversationId: ${convA}</USER_REQUEST>`,
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: new Date(nowMs - 18_000).toISOString(),
      tool_calls: [{ name: "edit_file", args: { Path: join(repoMain, "Core.swift") } }],
    }),
  ].join("\n") + "\n";
  await writeFile(join(cliBrain, convB, ".system_generated", "logs", "transcript.jsonl"), convBLines);
  await writeFile(join(ideBrain, convB, ".system_generated", "logs", "transcript.jsonl"), convBLines);

  await writeFile(
    join(cliBrain, convIdleOld, ".system_generated", "logs", "transcript.jsonl"),
    JSON.stringify({
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: new Date(nowMs - 5_000).toISOString(),
      content: "<USER_REQUEST>纯问答不改代码</USER_REQUEST>",
    }) + "\n",
  );

  // Create dual SQLite DBs where cliRoot has clean AI title and ideRoot has empty title "" with newer timestamp!
  const sqliteMod = await import("node:sqlite").catch(() => null);
  if (sqliteMod?.DatabaseSync) {
    const wsJson = JSON.stringify([`file://${wsRoot}`]);
    for (const [rootDir, bTitle, bIso] of [
      [cliRoot, "修复 SDK 核心模块状态同步", new Date(nowMs - 15_000).toISOString()],
      [ideRoot, "", new Date(nowMs - 10_000).toISOString()],
    ]) {
      const db = new sqliteMod.DatabaseSync(join(rootDir, "conversation_summaries.db"));
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT,
          last_modified_time TEXT,
          workspace_uris TEXT,
          project_id TEXT,
          parent_conversation_id TEXT,
          killed INTEGER
        );
        CREATE TABLE conversation_parents (
          conversation_id TEXT PRIMARY KEY,
          parent_id TEXT
        );
      `);
      const ins = db.prepare(
        "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, 'proj-1', '', 0)",
      );
      ins.run(convA, "Dotfiles Sync", new Date(nowMs - 55_000).toISOString(), wsJson);
      ins.run(convB, bTitle, bIso, wsJson);
      ins.run(convIdleOld, "纯问答不改代码", new Date(nowMs - 5_000).toISOString(), wsJson);
      db.close();
    }
  }

  process.env.MRD_TRANSCRIPT_DIR = `${cliBrain}:${ideBrain}`;
  invalidateSessionTranscriptCache();

  const baseRepos = await discoverRepositories(wsRoot);
  const extForB = await discoverSessionExternalRepoRoots({
    rootCwd: wsRoot,
    baseRepos,
    explicitSessionId: `agy:${convB}`,
  });
  assert.deepEqual(
    extForB,
    [],
    "Prompt mentioning another root conversationId must NOT pull its external repo into convB",
  );

  const externalCodex = [
    {
      sessionId: "paseo:codex-agent-1",
      title: "T3 · Codex 分支开发",
      lastActiveMs: nowMs - 8_000,
      workspacePaths: [wsRoot],
      editedFilePaths: [join(wtCodex, "CodexFeature.swift")],
      worktrees: [{ worktreePath: wtCodex, branchName: "agent/codex-feature" }],
    },
  ];

  const snap = await scanMultiRepoSnapshot(wsRoot, { scope: "smart" });
  const attrB = await attachSessionAttribution({
    dataDir,
    rootCwd: wsRoot,
    repos: snap.repos,
    files: structuredClone(snap.files),
    explicitSessionId: `agy:${convB}`,
    externalSessions: externalCodex,
  });
  assert.deepEqual(
    attrB.files.filter((f) => f.inCurrentSession).map((f) => f.pathKey),
    ["sdk-core::Core.swift"],
  );
  if (sqliteMod?.DatabaseSync) {
    const bOpt = attrB.recentSessions.find((s) => s.sessionId === `agy:${convB}`);
    assert.equal(
      bOpt?.title,
      "修复 SDK 核心模块状态同步",
      "Dual-DB merge must preserve clean AI summary title when secondary DB has empty title",
    );
  }
  assert.ok(
    attrB.recentSessions[0].matchedFileCount > 0,
    "Dirty sessions (>0 files) must be ordered ahead of 0-file Q&A sessions in picker",
  );

  // Switch to non-AGY Codex session (`paseo:codex-agent-1`) and verify exact worktree attribution + picker continuity
  const attrCodex = await attachSessionAttribution({
    dataDir,
    rootCwd: wsRoot,
    repos: snap.repos,
    files: structuredClone(snap.files),
    explicitSessionId: "paseo:codex-agent-1",
    externalSessions: externalCodex,
  });
  assert.equal(attrCodex.sessionId, "paseo:codex-agent-1");
  assert.deepEqual(
    attrCodex.files.filter((f) => f.inCurrentSession).map((f) => f.pathKey),
    ["sdk-core@agent/codex-feature::CodexFeature.swift"],
  );
  assert.ok(
    attrCodex.recentSessions.some((s) => s.sessionId === `agy:${convB}` && s.matchedFileCount === 1),
    "Selecting a Paseo Codex session must retain AGY sessions in recentSessions picker",
  );
});

test("TC-18: Parallel multi-repo discovery determinism, extraRepoPaths base-cache isolation & single-read untracked hashing", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc18-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const extRepo = join(sandbox, "ext-repo");
  await mkdir(hub, { recursive: true });

  const names = Array.from({ length: 10 }, (_, idx) => `repo-${String(10 - idx).padStart(2, "0")}`);
  await Promise.all(
    names.map((name) =>
      initRepoWithCommit(join(hub, name), {
        "index.ts": `export const name = "${name}";\n`,
      }),
    ),
  );
  await initRepoWithCommit(extRepo, { "ext.ts": "export const ext = 1;\n" });

  // Add untracked text + binary file in repo-03 and modify tracked file in ext-repo
  await writeFile(join(hub, "repo-03", "notes.md"), "line 1\nline 2\nline 3\n");
  await writeFile(join(hub, "repo-03", "icon.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  await writeFile(join(extRepo, "ext.ts"), "export const ext = 2;\n");

  const withExt = await discoverRepositories(hub, { extraRepoPaths: [extRepo] });
  const expectedBaseKeys = Array.from({ length: 10 }, (_, idx) => `repo-${String(idx + 1).padStart(2, "0")}`);
  assert.deepEqual(
    withExt.map((r) => r.repoKey),
    [...expectedBaseKeys, "ext@ext-repo"],
    "Parallel directory discovery must preserve deterministic sorted repoKey order",
  );

  const baseOnly = await discoverRepositories(hub);
  assert.deepEqual(
    baseOnly.map((r) => r.repoKey),
    expectedBaseKeys,
    "extraRepoPaths must not pollute cached base repository list",
  );

  const snap = await scanMultiRepoSnapshot(hub, {
    scope: "smart",
    extraRepoPaths: [extRepo],
  });
  const notesFile = snap.files.find((f) => f.pathKey === "repo-03::notes.md");
  const binFile = snap.files.find((f) => f.pathKey === "repo-03::icon.bin");
  const extFile = snap.files.find((f) => f.pathKey === "ext@ext-repo::ext.ts");
  assert.ok(notesFile && notesFile.additions === 3 && notesFile.fileHash && (notesFile.mtimeMs ?? 0) > 0);
  assert.ok(binFile && binFile.additions === 0 && binFile.fileHash);
  assert.ok(extFile && extFile.additions === 1 && extFile.deletions === 1);

  const notesHunks = await getRepoFileHunks({
    rootCwd: hub,
    pathKey: "repo-03::notes.md",
    scope: "smart",
  });
  assert.equal(notesHunks.status, "ok");
  assert.equal(notesHunks.fileHash, notesFile.fileHash);

  const binHunks = await getRepoFileHunks({
    rootCwd: hub,
    pathKey: "repo-03::icon.bin",
    scope: "smart",
  });
  assert.equal(binHunks.status, "binary");

  const zh = getUiMessages("zh");
  const en = getUiMessages("en");
  assert.ok(zh.sidebarCollapseTitle && en.sidebarCollapseTitle);
  assert.ok(zh.prevFileTitle.includes("K") && en.nextFileTitle.includes("J"));
});

test("TC-19: Word-level intra-line diff + syntax highlighting & hunk-level stage/unstage/discard (including no-EOF-newline files)", async (t) => {
  // 1. Word-level intra-line diff & syntax tokenization
  const intervals = computeIntraLineChangedIntervals(
    "  const timeoutMs = 3000;",
    "  const timeoutMs = 8500;",
  );
  assert.ok(intervals);
  assert.equal("  const timeoutMs = 3000;".slice(...intervals.oldIntervals[0]), "3000");
  assert.equal("  const timeoutMs = 8500;".slice(...intervals.newIntervals[0]), "8500");

  // Completely unrelated lines suppress noisy intra-line highlight
  assert.equal(
    computeIntraLineChangedIntervals("alpha(1, 2, 3);", "return zyxwvut(999);"),
    null,
  );

  const sampleSpans = buildHunkHighlightedSpans(
    [
      { type: "context", content: "@Override", oldLineNumber: 1, newLineNumber: 1 },
      { type: "del", content: '  val endpoint = "http://old" // legacy', oldLineNumber: 2, newLineNumber: null },
      { type: "add", content: '  val endpoint = "https://new" // modern', oldLineNumber: null, newLineNumber: 2 },
    ],
    "src/Client.kt",
  );
  assert.equal(sampleSpans[0][0].syntax, "annotation");
  assert.ok(sampleSpans[1].some((s) => s.syntax === "keyword" && s.text === "val" && !s.changed));
  assert.ok(sampleSpans[2].some((s) => s.syntax === "string" && s.changed));
  assert.ok(sampleSpans[2].some((s) => s.syntax === "comment" && s.changed));

  // 2. Hunk-level stage, unstage & discard on a multi-hunk file WITHOUT trailing newline
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc19-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const repoDir = join(sandbox, "service");
  const initialLines = Array.from({ length: 24 }, (_, idx) => `const line_${idx + 1} = ${idx + 1};`);
  // Intentionally omit trailing '\n' to exercise `\ No newline at end of file` in git apply!
  await initRepoWithCommit(repoDir, {
    "config.ts": initialLines.join("\n"),
  });

  const modifiedLines = [...initialLines];
  modifiedLines[1] = "const line_2 = 200;"; // Hunk #0 near top
  modifiedLines[23] = "const line_24 = 2400;"; // Hunk #1 at bottom (no trailing newline!)
  await writeFile(join(repoDir, "config.ts"), modifiedLines.join("\n"), "utf8");

  const initialHunks = await getRepoFileHunks({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    scope: "unstaged",
  });
  assert.equal(initialHunks.hunks.length, 2, "Must start with 2 distinct unstaged hunks");

  // Stage ONLY Hunk #1 (bottom hunk)
  const stageRes = await applyMultiRepoHunk({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    mode: "stage",
    hunkIndex: 1,
    oldStart: initialHunks.hunks[1].oldStart,
    newStart: initialHunks.hunks[1].newStart,
  });
  assert.equal(stageRes.ok, true, stageRes.error ?? "");

  const stagedView = await getRepoFileHunks({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    scope: "staged",
  });
  const unstagedView = await getRepoFileHunks({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    scope: "unstaged",
  });
  assert.equal(stagedView.hunks.length, 1, "Staged scope must contain only Hunk #1");
  assert.ok(stagedView.hunks[0].lines.some((l) => l.type === "add" && l.content.includes("2400")));
  assert.equal(unstagedView.hunks.length, 1, "Unstaged scope must still contain Hunk #0");
  assert.ok(unstagedView.hunks[0].lines.some((l) => l.type === "add" && l.content.includes("200")));

  // Unstage Hunk #1 back to unstaged
  const unstageRes = await applyMultiRepoHunk({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    mode: "unstage",
    hunkIndex: 0,
    oldStart: stagedView.hunks[0].oldStart,
    newStart: stagedView.hunks[0].newStart,
  });
  assert.equal(unstageRes.ok, true, unstageRes.error ?? "");
  const afterUnstage = await scanMultiRepoSnapshot(repoDir, { scope: "staged" });
  assert.equal(afterUnstage.files.length, 0, "Staged scope must be clean after unstaging hunk");

  // Discard ONLY Hunk #0 (top hunk), keeping Hunk #1 intact!
  const discardHunkRes = await applyMultiRepoHunk({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    mode: "discard",
    hunkIndex: 0,
    oldStart: initialHunks.hunks[0].oldStart,
    newStart: initialHunks.hunks[0].newStart,
  });
  assert.equal(discardHunkRes.ok, true, discardHunkRes.error ?? "");

  const remainingUnstaged = await getRepoFileHunks({
    rootCwd: repoDir,
    pathKey: ".::config.ts",
    scope: "unstaged",
  });
  assert.equal(remainingUnstaged.hunks.length, 1, "Only Hunk #1 must remain after reverting Hunk #0");
  assert.ok(remainingUnstaged.hunks[0].lines.some((l) => l.type === "add" && l.content.includes("2400")));
});

test("TC-20: Open .mrd/verification.json protocol (E2E vs Physical vs Simulator), adaptive deviceKind & verificationMode (auto | always | off)", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-tc20-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const webRepo = join(hub, "web-app");
  const iosRepo = join(hub, "ios-app");
  const plainRepo = join(hub, "plain-lib");
  const dataDir = join(sandbox, "data");
  await mkdir(dataDir, { recursive: true });

  await initRepoWithCommit(webRepo, {
    "src/login.ts": "export function login() {\n  return false;\n}\n",
  });
  await initRepoWithCommit(iosRepo, {
    Podfile: "platform :ios, '16.0'\n",
    "Sources/Banner.swift": "struct Banner {\n  func show() -> Int { 1 }\n}\n",
  });
  await initRepoWithCommit(plainRepo, {
    "index.js": "module.exports = 1;\n",
  });

  await writeFile(
    join(webRepo, "src/login.ts"),
    "export function login(ok: boolean) {\n  if (!ok) return false;\n  return true;\n}\n",
  );
  await writeFile(
    join(iosRepo, "Sources/Banner.swift"),
    "struct Banner {\n  func show() -> Int {\n    return 2\n  }\n}\n",
  );
  await writeFile(join(plainRepo, "index.js"), "module.exports = 2;\n");

  // Default mode is "auto"
  assert.equal(await loadVerificationMode(dataDir), "auto");

  // 1. Before any reports exist: plainRepo has `hasAnyEvidence: false`, `deviceKind: "e2e"`, `iosRepo` has `deviceKind: "physical"`
  const snap0 = await scanMultiRepoSnapshot(hub, { scope: "working" });
  const ver0 = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap0.repos,
    files: structuredClone(snap0.files),
  });
  assert.equal(ver0.verificationMode, "auto");
  assert.equal(ver0.repoVerifications["plain-lib"].hasAnyEvidence, false);
  assert.equal(ver0.repoVerifications["plain-lib"].deviceKind, "e2e");
  assert.equal(ver0.repoVerifications["ios-app"].deviceKind, "physical");
  assert.equal(
    isActiveVerificationStatus(ver0.repoVerifications["plain-lib"].unitStatus),
    false,
  );

  // 2. Write open `.mrd/verification.json` with generic `e2e` on `web-app`, and simulator vs physical on `ios-app`
  const nowIso = new Date().toISOString();
  await mkdir(join(webRepo, ".mrd"), { recursive: true });
  await mkdir(join(iosRepo, ".mrd"), { recursive: true });
  // Ensure `.mrd/` can be git-ignored in real projects without polluting diffs; here test `unstaged` tracked files
  await writeFile(
    join(webRepo, ".mrd", "verification.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: nowIso,
      unit: {
        status: "pass",
        files: {
          "src/login.ts": { coveredLines: [2], uncoveredLines: [3] },
        },
      },
      e2e: {
        status: "pass",
        files: {
          "src/login.ts": { coveragePct: 100, coveredLines: [2, 3], uncoveredLines: [] },
        },
      },
    }),
  );

  // Simulator UUID in `.mrd/verification.json` must NOT pass physical device verification
  await writeFile(
    join(iosRepo, ".mrd", "verification.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: nowIso,
      device: {
        status: "pass",
        deviceType: "physical",
        deviceId: "872D400E-B7C7-44A9-B74B-943F7930C05F",
        files: {
          "Sources/Banner.swift": { coveragePct: 100, coveredLines: [3] },
        },
      },
    }),
  );

  invalidateVerificationCache();
  const snap1 = await scanMultiRepoSnapshot(hub, { scope: "unstaged" });
  const ver1 = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: structuredClone(snap1.files),
  });

  // Web repo lights up generic E2E (`deviceKind: "e2e"`, `deviceStatus: "pass"`, `hasAnyEvidence: true`)
  assert.equal(ver1.repoVerifications["web-app"].deviceKind, "e2e");
  assert.equal(ver1.repoVerifications["web-app"].deviceApplicable, true);
  assert.equal(ver1.repoVerifications["web-app"].deviceStatus, "pass");
  assert.equal(ver1.repoVerifications["web-app"].unitStatus, "partial");
  assert.equal(ver1.repoVerifications["web-app"].hasAnyEvidence, true);

  // iOS repo rejects simulator UUID as physical pass, recording `simPct: 100`
  assert.equal(ver1.repoVerifications["ios-app"].deviceKind, "physical");
  assert.equal(ver1.repoVerifications["ios-app"].deviceStatus, "unverified");
  assert.equal(ver1.repoVerifications["ios-app"].simPct, 100);

  // Line coverage gutter on `web-app::src/login.ts` marks lines 2 & 3 as `e2e`
  const webHunksRaw = await getRepoFileHunks({
    rootCwd: hub,
    pathKey: "web-app::src/login.ts",
    scope: "unstaged",
  });
  const webHunksCov = await annotateHunksWithCoverage({
    dataDir,
    repos: snap1.repos,
    pathKey: "web-app::src/login.ts",
    hunks: structuredClone(webHunksRaw.hunks),
  });
  const line3 = webHunksCov.hunks[0].lines.find((l) => l.newLineNumber === 3);
  assert.equal(line3?.coverage, "e2e");

  // Now switch iOS `.mrd/verification.json` to confirmed physical hardware UDID (`00008130-001A2B3C4D5E6F00`)
  await writeFile(
    join(iosRepo, ".mrd", "verification.json"),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      device: {
        status: "pass",
        deviceType: "physical",
        deviceId: "00008130-001A2B3C4D5E6F00",
        files: {
          "Sources/Banner.swift": { coveragePct: 100, coveredLines: [3] },
        },
      },
    }),
  );
  invalidateVerificationCache();
  const verPhysical = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: structuredClone(snap1.files),
  });
  assert.equal(verPhysical.repoVerifications["ios-app"].deviceStatus, "pass");
  assert.equal(verPhysical.repoVerifications["ios-app"].deviceKind, "physical");

  // 3. Switch mode to "off" -> persists non-destructively alongside `lang`, skips verification & line gutters
  await saveUiLocale(dataDir, "en");
  assert.equal(await saveVerificationMode(dataDir, "off"), "off");
  assert.equal(await loadVerificationMode(dataDir), "off");
  assert.equal(await loadUiLocale(dataDir), "en");

  const verOff = await attachVerificationToSnapshot({
    dataDir,
    rootCwd: hub,
    repos: snap1.repos,
    files: structuredClone(snap1.files),
  });
  assert.equal(verOff.verificationMode, "off");
  assert.deepEqual(verOff.repoVerifications, {});
  assert.equal(verOff.files[0].verification, undefined);

  const offHunksCov = await annotateHunksWithCoverage({
    dataDir,
    repos: snap1.repos,
    pathKey: "web-app::src/login.ts",
    hunks: structuredClone(webHunksRaw.hunks),
  });
  assert.equal(
    offHunksCov.hunks[0].lines.find((l) => l.newLineNumber === 3)?.coverage,
    undefined,
  );
});

test("TC-fileHash-parity: getRepoFileHunks matches scanMultiRepoSnapshot fileHash for modified, added, deleted, and untracked files", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-hash-parity-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const repoDir = join(sandbox, "repo");
  await initRepoWithCommit(repoDir, {
    "mod.txt": "line1\nline2\n",
    "del.txt": "old1\nold2\n",
  });
  await writeFile(join(repoDir, "mod.txt"), "line1\nchanged\n");
  await rm(join(repoDir, "del.txt"));
  await writeFile(join(repoDir, "add.txt"), "added\n");
  git(repoDir, ["add", "add.txt"]);
  await writeFile(join(repoDir, "untracked.txt"), "new\n");

  for (const scope of ["smart", "working", "staged"]) {
    const snap = await scanMultiRepoSnapshot(repoDir, { scope });
    assert.ok(snap.files.length > 0, `Expected files for scope=${scope}`);
    for (const f of snap.files) {
      const h = await getRepoFileHunks({ rootCwd: repoDir, pathKey: f.pathKey, scope, repos: snap.repos });
      assert.equal(h.status, "ok", `${scope} ${f.status} ${f.path}`);
      assert.equal(
        h.fileHash,
        f.fileHash,
        `fileHash mismatch for scope=${scope} status=${f.status} path=${f.path}`,
      );
    }
  }
});

test("TC-batch-history-and-clear: archive stores sentHistory, clear removes pending drafts, and session ledger lookup matches commented files", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-batch-history-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const dataDir = join(sandbox, "data");
  const repoDir = join(sandbox, "repo");
  await initRepoWithCommit(repoDir, { "a.ts": "const a = 1;\n", "b.ts": "const b = 1;\n" });
  await writeFile(join(repoDir, "a.ts"), "const a = 2;\n");

  const snap = await scanMultiRepoSnapshot(repoDir, { scope: "working" });
  const pkA = snap.files[0].pathKey;

  // Save draft + mark file seen
  const saved1 = await saveWorkspaceDrafts(dataDir, repoDir, {
    workspaceKey: "",
    rootPath: repoDir,
    updatedAt: new Date().toISOString(),
    generalComment: "batch-1 note",
    files: {
      [pkA]: {
        status: "seen",
        fileComment: "check a",
        lineComments: [
          {
            id: "lc1",
            side: "new",
            startLine: 1,
            endLine: 1,
            body: "rename a",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    },
  });

  // Archive batch 1 with target agent metadata
  const afterSend1 = await archiveAndClearSentDrafts(
    dataDir,
    repoDir,
    "prompt-1",
    saved1,
    { targetAgentId: "ag-1", targetAgentTitle: "Agent One", targetSessionId: "sess-1" },
  );
  assert.equal(afterSend1.generalComment, "");
  assert.equal(afterSend1.files[pkA].status, "seen");
  assert.equal(afterSend1.files[pkA].lineComments.length, 0);
  assert.equal(afterSend1.files[pkA].fileComment, undefined);
  assert.equal(afterSend1.sentHistory?.length, 1);
  assert.equal(afterSend1.sentHistory?.[0].commentCount, 3);
  assert.equal(afterSend1.sentHistory?.[0].targetAgentTitle, "Agent One");

  // Save batch 2 then delete pending batch (keeps seen status and sentHistory)
  await saveWorkspaceDrafts(dataDir, repoDir, {
    ...afterSend1,
    generalComment: "batch-2 temp",
    files: {
      [pkA]: {
        status: "seen",
        lineComments: [
          {
            id: "lc2",
            side: "new",
            startLine: 1,
            endLine: 1,
            body: "temp comment",
            createdAt: new Date().toISOString(),
          },
        ],
      },
    },
  });
  const afterClear = await clearPendingDrafts(dataDir, repoDir);
  assert.equal(afterClear.generalComment, "");
  assert.equal(afterClear.files[pkA].status, "seen");
  assert.equal(afterClear.files[pkA].lineComments.length, 0);
  assert.equal(afterClear.sentHistory?.length, 1);

  // Restore specific batch from history by id
  const batch1Id = afterSend1.sentHistory[0].id;
  const restored = await restoreLastSentDrafts(dataDir, repoDir, batch1Id);
  assert.equal(restored.generalComment, "batch-1 note");
  assert.equal(restored.files[pkA].lineComments.length, 1);

  // Session ledger lookup finds session(s) that touched commented pathKeys
  await recordSessionTurnStart({
    dataDir,
    rootCwd: repoDir,
    sessionId: "sess-match-1",
    files: [],
  });
  await recordSessionTurnEnd({
    dataDir,
    rootCwd: repoDir,
    sessionId: "sess-match-1",
    files: structuredClone(snap.files),
  });
  const matched = await findMatchingSessionIdsForPaths({
    dataDir,
    rootCwd: repoDir,
    pathKeys: [pkA],
  });
  assert.ok(matched.includes("sess-match-1"), `Expected sess-match-1 in ${JSON.stringify(matched)}`);
});

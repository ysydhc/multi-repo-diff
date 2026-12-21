import { execFile } from "node:child_process";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as main from "./worker";

function runGit(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
      (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve(stdout);
      },
    );
  });
}

async function initGitRepo(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await runGit(dir, ["init", "-b", "main"]);
  await runGit(dir, ["config", "user.email", "orca-test@example.com"]);
  await runGit(dir, ["config", "user.name", "Orca Test"]);
  await writeFile(join(dir, "base.ts"), "export const v = 1;\n\n\n\nexport const tail = 1;\n", "utf8");
  await runGit(dir, ["add", "."]);
  await runGit(dir, ["commit", "-m", "initial"]);
}

test("worker follows active workspace, attributes tool edits, updates status bar, applies hunks, and writes back to terminal", async () => {
  const baseTmp = join(tmpdir(), `mrd-orca-test-${process.pid}-${Date.now()}`);
  const wsDir = join(baseTmp, "workspace");
  const repoADir = join(wsDir, "repo-a");
  const extSubRepo = join(baseTmp, "ext-subrepo");
  const dataDir = join(baseTmp, "data");
  process.env.MRD_DATA_DIR = dataDir;

  try {
    await mkdir(wsDir, { recursive: true });
    await initGitRepo(repoADir);
    await initGitRepo(extSubRepo);
    await symlink(extSubRepo, join(wsDir, "subrepo"));

    // Modify 2 hunks in repo-a + 1 file in symlinked subrepo
    await writeFile(
      join(repoADir, "base.ts"),
      "export const v = 2;\n\n\n\nexport const tail = 99;\n",
      "utf8",
    );
    await writeFile(
      join(extSubRepo, "base.ts"),
      "export const v = 42;\n\n\n\nexport const tail = 1;\n",
      "utf8",
    );

    let focusedContext: {
      workspaceId?: string;
      branch: string;
      displayName: string;
      terminals: { id: string; title?: string }[];
    } | null = {
      workspaceId: "ws-1",
      branch: "main",
      displayName: "multi-ws",
      terminals: [{ id: "term-1", title: "Claude" }],
    };

    const host = mockHost({
      results: {
        "workspace.readContext": () => focusedContext,
        "workspace.list": () => ({
          workspaces: [
            {
              id: "ws-1",
              kind: "folder",
              name: "multi-ws",
              path: wsDir,
              branch: "main",
              hostId: "local",
            },
          ],
          truncated: false,
        }),
        "agents.list": () => ({
          agents: [
            {
              terminalId: "term-1",
              title: "Claude Session",
              agent: "claude",
              state: "waiting",
              stateStartedAt: Date.now() - 5000,
              sessionId: "sess-claude",
            },
          ],
        }),
        "statusBar.update": () => ({ ok: true }),
        "editor.open": () => ({ opened: true }),
        "terminal.sendText": () => ({ accepted: true }),
        "terminal.focus": () => ({ focused: true }),
        "notifications.show": () => ({ delivered: true }),
      },
    });

    const worker = await mountWorker(main, { host });

    // 1. Record an edit on `subrepo/base.ts` + a read-only python command via `agent.tool.after`
    await worker.hooks.fire("agent.tool.after", {
      agent: "claude",
      workspaceId: "ws-1",
      terminalId: "term-1",
      tool: "Edit",
      input: { file_path: join(extSubRepo, "base.ts") },
    });
    await worker.hooks.fire("agent.tool.after", {
      agent: "claude",
      workspaceId: "ws-1",
      terminalId: "term-1",
      tool: "Bash",
      input: { command: "python3 audit_readonly.py" },
    });

    // 2. Scan active workspace automatically (no cwd passed!)
    const scan = await worker.request("mrd.scan", { scope: "smart" });
    assert.equal(scan.noWorkspace, false);
    assert.equal(scan.workspaceId, "ws-1");
    assert.equal(scan.dirtyRepoCount, 2);
    assert.equal(scan.files.length, 2);

    // Status bar badge updated with 2 changed files across 2 repos
    const sbCalls = host.callsOf("statusBar.update") as Array<{
      id: string;
      text?: string;
      visible?: boolean;
    }>;
    assert.ok(sbCalls.length >= 1);
    assert.equal(sbCalls.at(-1)?.id, "mrd-status");
    assert.equal(sbCalls.at(-1)?.text, "Diff 2 (2)");
    assert.equal(sbCalls.at(-1)?.visible, true);

    // 3. Open symlinked subrepo file in Orca editor
    const openRes = await worker.request("mrd.openFile", {
      cwd: wsDir,
      workspaceId: "ws-1",
      pathKey: "subrepo::base.ts",
    });
    assert.equal(openRes.opened, true);
    assert.equal(openRes.path, "subrepo/base.ts");

    // 4. Per-hunk stage on repo-a::base.ts
    const hunksBefore = await worker.request("mrd.hunks", {
      cwd: wsDir,
      pathKey: "repo-a::base.ts",
      scope: "unstaged",
    });
    assert.equal(hunksBefore.status, "ok");
    assert.ok(hunksBefore.hunks.length >= 1);

    const hunkRes = await worker.request("mrd.hunk", {
      cwd: wsDir,
      pathKey: "repo-a::base.ts",
      mode: "stage",
      hunkIndex: 0,
      oldStart: hunksBefore.hunks[0]!.oldStart,
      newStart: hunksBefore.hunks[0]!.newStart,
    });
    assert.equal(hunkRes.ok, true);

    // 5. Save inline review comment & send to Orca terminal (mount first, then submit)
    const saved = await worker.request("mrd.save", {
      cwd: wsDir,
      scope: "smart",
      generalComment: "Please double-check timeout handling.",
      files: {
        "subrepo::base.ts": {
          status: "unread",
          lineComments: [
            {
              id: "c1",
              side: "new",
              startLine: 1,
              endLine: 1,
              body: "Use named constant instead of magic number 42.",
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    });
    assert.equal(saved.draftCount, 2);

    const mounted = await worker.request("mrd.sendTerminal", {
      cwd: wsDir,
      scope: "smart",
      terminalId: "term-1",
      enter: false,
    });
    assert.equal(mounted.ok, true);
    assert.equal(mounted.enter, false);
    assert.match(mounted.prompt, /magic number 42/);

    // Drafts remain intact when enter=false
    const afterMount = await worker.request("mrd.scan", { cwd: wsDir, scope: "smart" });
    assert.equal(afterMount.draftCount, 2);

    // Now submit with enter=true -> archives & clears drafts
    const submitted = await worker.request("mrd.sendTerminal", {
      cwd: wsDir,
      scope: "smart",
      terminalId: "term-1",
      enter: true,
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.enter, true);

    const afterSubmit = await worker.request("mrd.scan", { cwd: wsDir, scope: "smart" });
    assert.equal(afterSubmit.draftCount, 0);
    assert.equal(afterSubmit.hasLastSent, true);

    // Restore last sent batch
    const restored = await worker.request("mrd.restore", { cwd: wsDir, scope: "smart" });
    assert.equal(restored.draftCount, 2);

    // 6. Workspace focus cleared -> hides status bar item & notifies open panels
    focusedContext = null;
    await worker.emit("workspace.changed", { context: null });
    assert.equal(
      (host.callsOf("statusBar.update").at(-1) as { visible?: boolean })?.visible,
      false,
    );
    assert.ok(worker.posts.some((p) => p.event === "mrd.changed"));
    assert.deepEqual(worker.refusals, []);

    await worker.deactivate();
  } finally {
    delete process.env.MRD_DATA_DIR;
    await rm(baseTmp, { recursive: true, force: true });
  }
});

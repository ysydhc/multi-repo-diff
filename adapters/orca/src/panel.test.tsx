import { afterEach, assert, mockHost, mount, test, type TestPanel } from "orca/testing";
import * as panelModule from "./panel";
import type { OrcaHunksOutput, OrcaScanOutput } from "./protocol";

let view: TestPanel | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

function createMockScan(overrides?: Partial<OrcaScanOutput>): OrcaScanOutput {
  return {
    noWorkspace: false,
    workspaceId: "ws-1",
    workspaceName: "acme-workspace",
    workspaceBranch: "main",
    cwd: "/workspace/acme-workspace",
    lang: "zh",
    sessionId: "orca:sess-1",
    sessionFileCount: 1,
    recentSessions: [
      {
        sessionId: "orca:sess-1",
        title: "claude · Fix Diff",
        updatedAt: "2026-12-21T03:00:00.000Z",
        matchedFileCount: 1,
      },
    ],
    terminals: [
      {
        terminalId: "term-1",
        label: "claude · Fix Diff [waiting]",
        agent: "claude",
        state: "waiting",
        sessionId: "orca:sess-1",
      },
    ],
    defaultTerminalId: "term-1",
    scope: "smart",
    repos: [
      {
        repoKey: "sdk-core",
        displayPath: "sdk-core",
        entryPath: "/workspace/acme-workspace/sdk-core",
        realPath: "/workspace/repos/sdk-core",
        branch: "feat/orca",
        isSymlink: true,
        isWorktree: false,
        isSubmodule: false,
      },
    ],
    repoVerifications: {},
    dirtyRepoCount: 1,
    files: [
      {
        pathKey: "sdk-core::src/engine.ts",
        repoKey: "sdk-core",
        repoDisplayPath: "sdk-core",
        branch: "feat/orca",
        isSymlink: true,
        isWorktree: false,
        path: "src/engine.ts",
        status: "modified",
        staged: false,
        uncommitted: true,
        additions: 5,
        deletions: 1,
        fileHash: "hash111",
        inCurrentSession: true,
      },
    ],
    generalComment: "",
    progress: {},
    draftCount: 0,
    hasLastSent: false,
    durationMs: 12,
    error: null,
    ...overrides,
  };
}

const mockHunks: OrcaHunksOutput = {
  pathKey: "sdk-core::src/engine.ts",
  status: "ok",
  totalChangedLines: 2,
  fileHash: "hash111",
  uncoveredLines: [],
  error: null,
  hunks: [
    {
      header: "@@ -10,2 +10,3 @@",
      oldStart: 10,
      oldCount: 2,
      newStart: 10,
      newCount: 3,
      lines: [
        { type: "context", content: "export function run() {", oldLineNumber: 10, newLineNumber: 10 },
        { type: "add", content: "  validateInput();", oldLineNumber: null, newLineNumber: 11 },
      ],
    },
  ],
};

test("renders multi-repo tree, opens source in editor, saves inline comment, and sends to terminal", async () => {
  let state = createMockScan();
  const sentCalls: Array<{ terminalId?: string | null; enter: boolean }> = [];
  const openCalls: string[] = [];

  const host = mockHost({
    results: {
      "workspace.readContext": () => ({
        workspaceId: "ws-1",
        branch: "main",
        displayName: "acme-workspace",
        terminals: [{ id: "term-1", title: "Claude" }],
      }),
    },
    requests: {
      "mrd.scan": () => state,
      "mrd.hunks": () => mockHunks,
      "mrd.openFile": ({ pathKey }) => {
        openCalls.push(pathKey);
        return { opened: true, workspaceId: "ws-1", path: "sdk-core/src/engine.ts", error: null };
      },
      "mrd.save": ({ generalComment, files }) => {
        const fileProg = files["sdk-core::src/engine.ts"];
        const lineComments = (fileProg?.lineComments ?? []).map((c) => ({
          ...c,
          drifted: false,
        }));
        const draftCount =
          lineComments.length +
          (fileProg?.fileComment?.trim() ? 1 : 0) +
          (generalComment.trim() ? 1 : 0);
        state = {
          ...state,
          generalComment,
          draftCount,
          progress: fileProg
            ? {
                "sdk-core::src/engine.ts": {
                  status: fileProg.status,
                  ...(fileProg.fileComment ? { fileComment: fileProg.fileComment } : {}),
                  lineComments,
                },
              }
            : {},
        };
        return {
          generalComment,
          progress: state.progress,
          draftCount,
          hasLastSent: false,
          updatedAt: new Date().toISOString(),
        };
      },
      "mrd.sendTerminal": ({ terminalId, enter }) => {
        sentCalls.push({ terminalId, enter });
        if (enter) {
          state = { ...state, draftCount: 0, progress: {}, generalComment: "", hasLastSent: true };
        }
        return {
          ok: true,
          terminalId: terminalId ?? "term-1",
          prompt: "## Multi-Repo Code Review",
          actionableCount: 1,
          driftedCount: 0,
          enter,
          error: null,
        };
      },
    },
  });

  view = await mount(panelModule, { host });
  assert.ok(view.find({ text: /acme-workspace/ }));

  // Switch to Diff tab by selecting file in Tree
  await view.selectItem(
    { label: "改动仓库与文件树" },
    "file:sdk-core::src/engine.ts",
  );
  assert.ok(view.find({ text: /打开源码/ }));
  // In default `auto` mode with no test/device artifacts, unverified stamp buttons stay hidden
  assert.equal(view.find({ text: "+ UT" }), null);
  assert.equal(view.find({ text: "+ 真机" }), null);
  assert.equal(view.find({ text: "+ E2E" }), null);

  // Open file in Orca native editor
  await view.press({ text: "打开源码" });
  assert.deepEqual(openCalls, ["sdk-core::src/engine.ts"]);

  // Add an inline review comment
  await view.press({ text: "+ 批注" });
  await view.type(
    { label: "行内评审意见" },
    "请补充空指针判空保护",
    { replace: true },
  );
  await view.press({ text: "保存行批注" });
  assert.ok(view.find({ text: /请补充空指针判空保护/ }));

  // Switch to Terminal tab and test both Mount (enter=false) and Send & Run (enter=true)
  await view.select({ label: "多仓审阅视图" }, "review");
  await view.press({ text: "填入终端（不回车）" });
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0]?.enter, false);

  await view.press({ text: "打回终端并执行" });
  assert.equal(sentCalls.length, 2);
  assert.equal(sentCalls[1]?.enter, true);

  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.warnings, []);
  assert.deepEqual(view.refusals, []);
});

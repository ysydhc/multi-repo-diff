import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "../adapters/mcp-app/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../adapters/mcp-app/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverScript = join(__dirname, "..", "adapters", "mcp-app", "src", "server.mjs");

test("MCP Server & SEP-1865 UI Resource E2E handshake and review workflow", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "mrd-mcp-e2e-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));

  const hub = join(sandbox, "hub");
  const repoA = join(hub, "pkg-a");
  await mkdir(repoA, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoA, stdio: "pipe" });
  await writeFile(join(repoA, "app.ts"), "export const v = 1;\n");
  execFileSync("git", ["add", "."], { cwd: repoA, stdio: "pipe" });
  execFileSync(
    "git",
    ["-c", "user.name=Bot", "-c", "user.email=bot@example.com", "commit", "-m", "init"],
    { cwd: repoA, stdio: "pipe" },
  );
  await writeFile(join(repoA, "app.ts"), "export const v = 2;\n");

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverScript, `--data_dir=${join(sandbox, "data")}`, `--cwd=${hub}`],
    stderr: "pipe",
  });
  const client = new Client({ name: "test-host", version: "1.0.0" });
  await client.connect(transport);
  t.after(() => client.close());

  // 1. Verify UI resource registration & MIME type
  const resources = await client.listResources();
  const appRes = resources.resources.find((r) => r.uri === "ui://multi-repo-diff/app.html");
  assert.ok(appRes, "Should expose ui://multi-repo-diff/app.html resource");

  const readRes = await client.readResource({ uri: "ui://multi-repo-diff/app.html" });
  assert.equal(readRes.contents[0]?.mimeType, "text/html;profile=mcp-app");
  assert.ok((readRes.contents[0]?.text?.length ?? 0) > 1000, "Bundled HTML should be non-empty");

  // 2. Verify entrypoint metadata on open_multi_repo_diff
  const tools = await client.listTools();
  const openTool = tools.tools.find((tl) => tl.name === "open_multi_repo_diff");
  assert.ok(openTool, "open_multi_repo_diff tool must exist");
  assert.equal(openTool._meta?.ui?.resourceUri, "ui://multi-repo-diff/app.html");
  assert.equal(openTool._meta?.["com.google.antigravity/ui"]?.entrypoints?.length, 2);

  // 3. Call open_multi_repo_diff with {} (simulating side-pane "+" menu launch)
  const scanRes = await client.callTool({ name: "open_multi_repo_diff", arguments: {} });
  assert.equal(scanRes.structuredContent.dirtyRepoCount, 1);
  assert.equal(scanRes.structuredContent.files[0].pathKey, "pkg-a::app.ts");

  // 4. Save inline draft via app_save_draft and export formatted prompt via export_review_prompt (Codex/Cursor flow)
  await client.callTool({
    name: "app_save_draft",
    arguments: {
      cwd: hub,
      generalComment: "Keep types strict.",
      files: {
        "pkg-a::app.ts": {
          status: "unread",
          lineComments: [
            {
              id: "c1",
              side: "new",
              startLine: 1,
              endLine: 1,
              body: "Rename `v` to `SCHEMA_VERSION`.",
              codeSnippet: "export const v = 2;",
              createdAt: new Date().toISOString(),
            },
          ],
        },
      },
    },
  });

  const exported = await client.callTool({
    name: "export_review_prompt",
    arguments: { cwd: hub, markAsSent: true },
  });
  const text = exported.content[0]?.text ?? "";
  assert.match(text, /## Repository: `pkg-a`/);
  assert.match(text, /SCHEMA_VERSION/);
});

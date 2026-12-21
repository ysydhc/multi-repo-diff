import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(__dirname, "..");
const outDir = join(pkgRoot, "dist");

await mkdir(outDir, { recursive: true });

const bundle = await esbuild.build({
  entryPoints: [join(pkgRoot, "src", "app-client.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  write: false,
});

const jsCode = bundle.outputFiles[0].text;

const html = `<!DOCTYPE html>
<html lang="zh-CN" data-page-type="data-dense">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>多仓代码审查 · Multi-Repo Diff</title>
<style>
  :root {
    --bg-primary: var(--color-background-primary, #131519);
    --bg-secondary: var(--color-background-secondary, #191c22);
    --bg-tertiary: var(--color-background-tertiary, #22262e);
    --bg-elevated: #1e222a;
    --fg-primary: var(--color-text-primary, #e6edf3);
    --fg-muted: var(--color-text-secondary, #8b949e);
    --border-col: var(--color-border-primary, #2b313a);
    --accent-col: var(--color-ring-primary, #3b82f6);
    --add-bg: rgba(46, 160, 67, 0.12);
    --add-fg: var(--color-text-success, #3fb950);
    --del-bg: rgba(248, 81, 73, 0.12);
    --del-fg: var(--color-text-danger, #f85149);
    --warn-col: var(--color-border-warning, #d29922);
    --shadow-pop: 0 8px 24px rgba(0, 0, 0, 0.36);
  }
  html.light, [data-theme="light"] {
    --bg-primary: var(--color-background-primary, #ffffff);
    --bg-secondary: var(--color-background-secondary, #f7f8fa);
    --bg-tertiary: var(--color-background-tertiary, #eef1f4);
    --bg-elevated: #ffffff;
    --fg-primary: var(--color-text-primary, #1f2328);
    --fg-muted: var(--color-text-secondary, #59636e);
    --border-col: var(--color-border-primary, #d8dee4);
    --add-bg: rgba(46, 160, 67, 0.10);
    --add-fg: #1a7f37;
    --del-bg: rgba(255, 129, 130, 0.13);
    --del-fg: #cf222e;
    --warn-col: #9a6700;
    --shadow-pop: 0 8px 24px rgba(31, 35, 40, 0.12);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; height: 100%;
    background: var(--bg-primary);
    color: var(--fg-primary);
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif);
    font-size: 13px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
  }
  #app, .shell { display: flex; flex-direction: column; height: 100vh; min-height: 480px; overflow: hidden; }

  /* Calm Single-Axis Top & Bottom Bars */
  .topbar, .bottombar {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 8px 12px; padding: 7px 12px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-col);
  }
  .bottombar { border-bottom: none; border-top: 1px solid var(--border-col); }
  .topbar-left { display: flex; flex: 1 1 320px; min-width: 0; max-width: 100%; align-items: center; gap: 8px; flex-wrap: wrap; }
  .topbar-right, .send-actions { display: flex; flex-shrink: 1; min-width: 0; max-width: 100%; align-items: center; gap: 6px; flex-wrap: wrap; }
  .app-brand { margin: 0; white-space: nowrap; flex-shrink: 0; font-size: 13.5px; font-weight: 600; letter-spacing: -0.01em; }

  .cwd-input, .select-ctrl {
    height: 28px; background: var(--bg-primary); color: var(--fg-primary);
    border: 1px solid var(--border-col); border-radius: 6px; padding: 0 8px; font-size: 12.5px; font-family: inherit;
  }
  .cwd-input:focus, .select-ctrl:focus, .filter-input:focus { outline: none; border-color: var(--accent-col); }
  .project-select { font-weight: 500; max-width: 220px; }
  .cwd-input { flex: 1 1 140px; min-width: 120px; max-width: 240px; }
  .ws-select { max-width: 170px; }
  .select-ctrl { flex-shrink: 0; white-space: nowrap; cursor: pointer; }
  .general-input { flex: 1 1 180px; min-width: 140px; max-width: none; }

  .btn {
    height: 28px; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    white-space: nowrap; flex-shrink: 0; font-family: inherit;
    background: var(--bg-primary); color: var(--fg-primary);
    border: 1px solid var(--border-col); border-radius: 6px; padding: 0 10px;
    font-size: 12.5px; cursor: pointer; user-select: none;
  }
  .btn:hover:not(:disabled) { background: var(--bg-tertiary); border-color: var(--fg-muted); }
  .btn:disabled { opacity: 0.42; cursor: not-allowed; }
  .btn.primary { background: var(--accent-col); color: #fff; border-color: var(--accent-col); font-weight: 500; }
  .btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
  .btn.active-calm { color: var(--add-fg); background: var(--add-bg); border-color: rgba(63, 185, 80, 0.4); font-weight: 500; }
  .icon-only-btn { width: 28px; padding: 0; color: var(--fg-muted); }
  .icon-only-btn:hover { color: var(--fg-primary); }
  .icon-txt-btn svg { color: var(--fg-muted); flex-shrink: 0; }

  .seg-group {
    display: inline-flex; height: 28px; border: 1px solid var(--border-col);
    border-radius: 6px; overflow: hidden; background: var(--bg-primary); flex-shrink: 0;
  }
  .seg-btn {
    background: transparent; color: var(--fg-muted); border: none; border-right: 1px solid var(--border-col);
    padding: 0 10px; font-size: 12px; font-family: inherit; cursor: pointer;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .seg-btn:last-child { border-right: none; }
  .seg-btn:hover:not(.active) { color: var(--fg-primary); background: var(--bg-secondary); }
  .seg-btn.active { background: var(--bg-tertiary); color: var(--fg-primary); font-weight: 600; }
  .lang-group { height: 26px; }
  .lang-group .seg-btn { min-width: 36px; text-align: center; padding: 0 8px; }

  /* Progressive Disclosure Popover Menus (<details class="pop-menu">) */
  details.pop-menu { position: relative; display: inline-block; flex-shrink: 0; }
  details.pop-menu > summary { list-style: none; }
  details.pop-menu > summary::-webkit-details-marker { display: none; }
  details.pop-menu[open] > summary { border-color: var(--accent-col); color: var(--fg-primary); }
  .pop-panel {
    position: absolute; top: calc(100% + 5px); left: 0; z-index: 60;
    min-width: 196px; padding: 6px; border-radius: 8px;
    background: var(--bg-elevated); border: 1px solid var(--border-col);
    box-shadow: var(--shadow-pop); display: flex; flex-direction: column; gap: 4px;
  }
  details.pop-right > .pop-panel { left: auto; right: 0; }
  .filter-pop-panel { width: 236px; padding: 8px; gap: 8px; }
  .action-pop-panel { min-width: 184px; }
  .pop-section { display: flex; flex-direction: column; gap: 5px; }
  .pop-two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
  .pop-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 4px 6px; }
  .pop-label { font-size: 12px; color: var(--fg-muted); white-space: nowrap; }
  .pop-item {
    width: 100%; text-align: left; background: transparent; color: var(--fg-primary);
    border: none; border-radius: 5px; padding: 6px 8px; font-size: 12.5px; font-family: inherit; cursor: pointer;
  }
  .pop-item:hover { background: var(--bg-tertiary); }
  .pop-item.warn-txt { color: var(--warn-col); }
  .pop-item.danger-txt { color: var(--del-fg); }
  .pop-divider { height: 1px; background: var(--border-col); margin: 2px 0; }
  .pop-hint { padding: 4px 8px; font-size: 12px; color: var(--fg-muted); }

  .banner {
    display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px;
    background: var(--bg-tertiary); border-bottom: 1px solid var(--border-col); cursor: pointer; font-size: 12px;
  }
  .banner-txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .banner-close { flex-shrink: 0; color: var(--fg-muted); }

  /* Main Split Workspace */
  .workspace-body { display: flex; flex: 1; min-height: 0; overflow: hidden; }
  .sidebar {
    width: 288px; min-width: 238px; max-width: 40%; flex-shrink: 0;
    display: flex; flex-direction: column; border-right: 1px solid var(--border-col); background: var(--bg-primary);
  }
  .sidebar-toolbar {
    padding: 8px; border-bottom: 1px solid var(--border-col);
    background: var(--bg-secondary); display: flex; flex-direction: column; gap: 6px;
  }
  .session-tabs { width: 100%; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); height: 28px; }
  .session-tabs .seg-btn { width: 100%; padding: 0 6px; text-align: center; }
  .session-select {
    width: 100%; height: 28px; background: var(--bg-primary); color: var(--fg-primary);
    border: 1px solid var(--border-col); border-radius: 6px; padding: 0 8px;
    font-size: 12px; font-family: inherit; cursor: pointer;
  }
  .session-select:hover { border-color: var(--fg-muted); }

  .search-filter-row { display: flex; align-items: center; gap: 6px; }
  .filter-input {
    flex: 1; min-width: 0; height: 28px; background: var(--bg-primary); color: var(--fg-primary);
    border: 1px solid var(--border-col); border-radius: 6px; padding: 0 8px; font-size: 12px; font-family: inherit;
  }
  .filter-trigger { height: 28px; padding: 0 8px; font-size: 12px; color: var(--fg-muted); }
  .filter-trigger.has-active { color: var(--accent-col); border-color: var(--accent-col); font-weight: 500; }

  .mode-tabs { width: 100%; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); height: 26px; }
  .mode-tabs .seg-btn { width: 100%; padding: 0 4px; text-align: center; }
  .filter-pill {
    height: 26px; width: 100%; background: var(--bg-primary); color: var(--fg-muted);
    border: 1px solid var(--border-col); border-radius: 5px; padding: 0 6px;
    font-size: 12px; font-family: inherit; cursor: pointer;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center;
  }
  .filter-pill:hover { color: var(--fg-primary); border-color: var(--fg-muted); }
  .filter-pill.active { background: var(--bg-tertiary); color: var(--fg-primary); border-color: var(--accent-col); font-weight: 600; }
  .filter-pill.active-warn { background: rgba(210, 153, 34, 0.15); color: var(--warn-col); border-color: var(--warn-col); font-weight: 600; }

  /* Calm Scannable Sidebar Tree */
  .sidebar-scroll { flex: 1; overflow-y: auto; padding-bottom: 10px; }
  .tree-section { border-bottom: 1px solid var(--border-col); }
  .section-header {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    padding: 7px 10px; background: var(--bg-secondary); cursor: pointer; user-select: none; font-size: 12.5px; font-weight: 600;
  }
  .section-header:hover { background: var(--bg-tertiary); }
  .sec-left { display: flex; flex: 1; min-width: 0; align-items: center; gap: 6px; overflow: hidden; }
  .sec-right { display: flex; flex-shrink: 0; align-items: center; gap: 5px; white-space: nowrap; }
  .sec-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sec-badge { font-size: 12px; padding: 0 5px; border-radius: 4px; border: 1px solid var(--border-col); color: var(--fg-muted); font-weight: 400; flex-shrink: 0; }
  .sec-branch { font-size: 12px; color: var(--fg-muted); font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sec-count, .folder-count { font-size: 12px; color: var(--fg-muted); padding: 0 4px; flex-shrink: 0; }
  .tree-caret { width: 13px; height: 13px; display: inline-flex; align-items: center; justify-content: center; color: var(--fg-muted); flex-shrink: 0; }
  .tree-folder {
    display: flex; align-items: center; gap: 5px; padding: 5px 10px 5px 10px;
    cursor: pointer; user-select: none; color: var(--fg-primary); font-size: 12px;
  }
  .tree-folder:hover { background: var(--bg-secondary); }
  .folder-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); }
  .tree-file {
    display: flex; align-items: center; gap: 6px; padding: 5px 10px;
    cursor: pointer; font-size: 12.5px; border-left: 2px solid transparent;
  }
  .tree-file:hover { background: var(--bg-secondary); }
  .tree-file.selected { background: var(--bg-tertiary); border-left-color: var(--accent-col); font-weight: 500; }
  .tree-file.muted { opacity: 0.52; }
  .status-pill { font-size: 12px; font-weight: 600; width: 20px; text-align: center; flex-shrink: 0; font-family: ui-monospace, monospace; }
  .st-mod { color: var(--warn-col); }
  .st-add { color: var(--add-fg); }
  .st-del { color: var(--del-fg); }
  .st-ren { color: var(--accent-col); }
  .st-ut  { color: var(--fg-muted); }
  .leaf-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .leaf-meta { display: flex; align-items: center; gap: 5px; font-size: 12px; flex-shrink: 0; white-space: nowrap; font-family: ui-monospace, monospace; }
  .stat-add { color: var(--add-fg); }
  .stat-del { color: var(--del-fg); }
  .stat-cmt { color: var(--accent-col); font-weight: 600; background: rgba(59, 130, 246, 0.14); padding: 0 5px; border-radius: 999px; }

  /* Calm Verification Pills & Clean 1-Row File Header */
  .v-dot, .ver-pill {
    font-size: 12px; border-radius: 4px; padding: 0 5px; font-weight: 500;
    border: 1px solid var(--border-col); white-space: nowrap; font-family: var(--font-sans, sans-serif);
  }
  .ver-pass { color: var(--add-fg); background: var(--add-bg); border-color: rgba(63, 185, 80, 0.35); }
  .ver-warn { color: var(--warn-col); background: rgba(210, 153, 34, 0.12); border-color: rgba(210, 153, 34, 0.38); }
  .ver-fail { color: var(--del-fg); background: var(--del-bg); border-color: rgba(248, 81, 73, 0.38); }
  .ver-none, .ver-na { color: var(--fg-muted); background: transparent; }

  .diff-pane { flex: 1; display: flex; flex-direction: column; min-width: 0; overflow: hidden; background: var(--bg-primary); }
  .file-header {
    padding: 8px 14px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-col); flex-shrink: 0;
  }
  .fh-main { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; }
  .fh-path-wrap { flex: 1 1 200px; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 8px; overflow: hidden; }
  .fh-basename { font-size: 13.5px; font-weight: 600; color: var(--fg-primary); white-space: nowrap; }
  .fh-subpath { font-size: 12px; color: var(--fg-muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .subtle-tag {
    font-size: 12px; color: var(--fg-muted); padding: 1px 6px;
    border: 1px solid var(--border-col); border-radius: 4px; white-space: nowrap;
  }
  .stale-note { font-size: 12px; color: var(--warn-col); white-space: nowrap; }

  .fh-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex-shrink: 1; min-width: 0; max-width: 100%; }
  .fh-controls .btn { height: 26px; padding: 0 9px; font-size: 12px; }
  .fh-controls .icon-only-btn { width: 26px; padding: 0; }
  .ver-btn {
    height: 26px; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
    border-radius: 6px; padding: 0 8px; font-size: 12px; font-family: inherit; cursor: pointer;
    border: 1px solid var(--border-col); background: var(--bg-primary); color: var(--fg-muted);
  }
  .ver-btn:hover { border-color: var(--fg-muted); color: var(--fg-primary); }
  .ver-btn.ver-pass { color: var(--add-fg); background: var(--add-bg); border-color: rgba(63, 185, 80, 0.38); font-weight: 500; }
  .ver-btn.ver-warn { color: var(--warn-col); background: rgba(210, 153, 34, 0.13); border-color: rgba(210, 153, 34, 0.42); font-weight: 500; }
  .ver-btn.ver-fail { color: var(--del-fg); background: var(--del-bg); border-color: rgba(248, 81, 73, 0.42); font-weight: 500; }

  .cov-none { border-left: 3px solid transparent; }
  .cov-e2e  { border-left: 3px solid #3fb950; }
  .cov-unit { border-left: 3px solid #3b82f6; }
  .cov-miss { border-left: 3px solid #d29922; }

  .filenote-bar { padding: 6px 14px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-col); flex-shrink: 0; }
  .diff-scroll {
    flex: 1; overflow: auto;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12.5px;
  }
  .hunk-block { content-visibility: auto; contain-intrinsic-size: auto 240px; }
  .hunk-header {
    display: flex; justify-content: space-between; align-items: center; gap: 8px;
    padding: 5px 14px; background: var(--bg-secondary); color: var(--fg-muted);
    border-top: 1px solid var(--border-col); border-bottom: 1px solid var(--border-col); font-size: 12px;
  }
  .hunk-range { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .hunk-actions { display: inline-flex; align-items: center; gap: 10px; flex-shrink: 0; }
  .link-btn { background: none; border: none; color: var(--accent-col); cursor: pointer; font-size: 12px; white-space: nowrap; flex-shrink: 0; font-family: var(--font-sans, sans-serif); }
  .link-ok { background: none; border: none; color: var(--add-fg); cursor: pointer; font-size: 12px; white-space: nowrap; flex-shrink: 0; font-family: var(--font-sans, sans-serif); }
  .link-danger { background: none; border: none; color: var(--del-fg); cursor: pointer; font-size: 12px; white-space: nowrap; flex-shrink: 0; font-family: var(--font-sans, sans-serif); }

  .diff-row { display: flex; cursor: pointer; line-height: 1.56; }
  .diff-row:hover { background: var(--bg-secondary); }
  .line-add { background: var(--add-bg); color: var(--fg-primary); }
  .line-del { background: var(--del-bg); color: var(--fg-primary); }
  .line-empty { background: var(--bg-secondary); opacity: 0.42; }
  .pfx-add { color: var(--add-fg); }
  .pfx-del { color: var(--del-fg); }
  .pfx-ctx { color: var(--fg-muted); }
  .wd-add { background: rgba(63, 185, 80, 0.34); border-radius: 2px; }
  .wd-del { background: rgba(248, 81, 73, 0.36); border-radius: 2px; }
  .syn-keyword { color: #c792ea; }
  .syn-string { color: #a5d6ff; }
  .syn-comment { color: var(--fg-muted); }
  .syn-number { color: #f2cc60; }
  .syn-type { color: #79c0ff; }
  .syn-annotation { color: #ffa657; }
  html[data-theme="light"] .syn-keyword { color: #7c3aed; }
  html[data-theme="light"] .syn-string { color: #0369a1; }
  html[data-theme="light"] .syn-number { color: #b45309; }
  html[data-theme="light"] .syn-type { color: #1d4ed8; }
  html[data-theme="light"] .syn-annotation { color: #c2410c; }
  .ln { width: 44px; text-align: right; padding-right: 8px; color: var(--fg-muted); user-select: none; flex-shrink: 0; font-size: 12px; }
  .ln-new { position: relative; }
  .ln-plus { display: none; color: var(--accent-col); font-weight: 700; margin-right: 2px; }
  .diff-row:hover .ln-plus { display: inline; }
  .code { white-space: pre-wrap; word-break: break-word; flex: 1; padding-right: 12px; }

  .split-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); border-bottom: 1px solid rgba(128,128,128,0.07); }
  .split-cell { display: flex; min-width: 0; cursor: pointer; line-height: 1.56; border-right: 1px solid var(--border-col); }

  .comment-card, .draft-editor {
    margin: 8px 16px; max-width: 72ch; padding: 10px 12px; border-radius: 8px;
    background: var(--bg-secondary); border: 1px solid var(--border-col); font-family: var(--font-sans, sans-serif);
  }
  .draft-editor { border-color: var(--accent-col); }
  .comment-card.drifted { border-color: var(--warn-col); }
  .comment-meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--fg-muted); margin-bottom: 4px; }
  .comment-body { white-space: pre-wrap; font-size: 13px; line-height: 1.55; }
  .draft-editor textarea {
    width: 100%; background: var(--bg-primary); color: var(--fg-primary);
    border: 1px solid var(--border-col); border-radius: 6px; padding: 8px; font-family: inherit; font-size: 13px; line-height: 1.5;
  }
  .draft-editor textarea:focus { outline: none; border-color: var(--accent-col); }
  .editor-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
  .empty-msg { padding: 32px 20px; color: var(--fg-muted); text-align: center; font-size: 13px; line-height: 1.6; }
  .empty-sub { margin-top: 6px; color: var(--fg-muted); font-size: 12px; }
  .badge-count { font-size: 12px; color: var(--fg-muted); margin-right: 4px; white-space: nowrap; }

  @media (max-width: 660px) {
    .workspace-body { flex-direction: column; }
    .sidebar { width: 100%; max-width: none; max-height: 220px; border-right: none; border-bottom: 1px solid var(--border-col); }
  }
</style>
</head>
<body>
<div id="app"></div>
<script>${jsCode}</script>
</body>
</html>`;

const outFile = join(outDir, "app.html");
await writeFile(outFile, html, "utf8");
console.log(`Bundled self-contained MCP App HTML: ${outFile} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KiB)`);

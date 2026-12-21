# Multi-Repo Diff Review — Orca Native Plugin (`adapters/orca`)

Native Orca plugin (`manifestVersion: 2`, `trusted-worker` + `ui: "components"`) sharing the zero-dependency `packages/core` diff & session attribution engine.

## Features in Orca

- **Auto-follow Active Workspace & Agent Turn Completion**: Subscribes to `workspace.changed`, `workspace.created`, `workspace.removed`, and `agent.status.changed`, automatically scanning multi-repo folders, symlinked sub-repos, and linked Git worktrees.
- **Tool-Call Session Attribution (`agent.tool.after`)**: Records per-terminal agent file edits without letting read-only shell scripts claim unrelated dirty files.
- **Live Status Bar Counter (`mrd-status`)**: Displays `Diff <files> (<repos>) · #<drafts>` in Orca's status bar and binds `Mod+Shift+D` (`mrd.refresh`).
- **Inline Hunk Actions & Open in Editor**: Stage/unstage/revert individual hunks (`mrd.hunk`), open changed files directly in Orca's editor (`editor.open`), and add line/range review comments with SHA-256 drift detection.
- **Dual Terminal Write-Back**: Pick any active Orca terminal/agent (`agents.list` / `workspace.readContext`) and either **Mount in Terminal** (`enter: false`) or **Send & Run in Terminal** (`enter: true`).

## Sync, Check & Install

```sh
# 1. Sync shared core from packages/core
npm run sync:orca

# 2. Validate, typecheck, test, and run all 4 check scenarios
orca plugin validate ./adapters/orca --json
orca plugin test ./adapters/orca --json
orca plugin check ./adapters/orca --json

# 3. Inspect capabilities & install (or dev watch) in Orca
orca plugin inspect ./adapters/orca
orca plugin install ./adapters/orca
```

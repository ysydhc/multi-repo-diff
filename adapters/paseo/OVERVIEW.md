# Multi-Repo Diff Review

![Multi-Repo Diff Review Banner](assets/listing-01-hero.jpg)

Inspect uncommitted and feature-branch changes across plain multi-repository folders, symlinked repositories, external linked Git worktrees, and submodules — attach inline review comments, edit them in place, and dispatch structured batches straight back to the right agent conversation.

## Key Features

- **Multi-repo, symlink & worktree discovery**: Scans up to two directory levels, deduplicates symlinks via canonical `realpath` to prevent loops, automatically discovers external linked Git worktrees, and filters already-merged commits using `git cherry` and Gerrit `Change-Id` trailers.
- **Session-scoped attribution**: Filter changes to the active conversation or view all sessions across the workspace; supports auto-following the active chat tab or pinning a specific session.
- **Inline comments & central manager**: Click any diff line (or `Shift+Click` for ranges) to comment, **edit or delete directly inside the inline comment card**, or manage all pending overall instructions, file notes, and line comments in the drawer's **Comments** tab with one-click file jump and SHA-256 drift detection.
- **Per-file & per-hunk actions**: Unified/split view, syntax highlighting, intra-line word diff, and atomic stage, unstage, or discard per file or hunk.
- **Cyberpunk & Native theme switch**: Ships with a high-contrast Cyberpunk dark theme (obsidian base, electric cyan / magenta neon accents, razor-thin top energy bar) and a one-click `⚡` toggle back to Paseo's native theme.
- **Zero-noise verification mode**: Defaults to **Auto** — unconfigured repositories show zero clutter; repositories with JUnit XML, LCOV, `.mrd/verification.json`, or physical real-device reports automatically highlight line coverage and stale-after-edit warnings.

## Smart Routing & 3-Tab Resizable Drawer

![Smart Target Routing and 3-Tab Review Drawer](assets/listing-02-routing-drawer.jpg)

- **Fixed 3 tabs (`Send` / `Comments` / `History`)**: Switch instantly without scrolling; top **History** button toggles straight into the history tab.
- **Drag-to-resize & Expand**: Grab the glowing top handle to resize vertically (`220px` up to full pane height), or click `⤢ Expand / ⤡ Restore` to jump to `72%` panel height.
- **3-tier target-agent routing** (replaces sprawling pill walls with a compact dropdown):
  1. **Pinned conversation**: When pinned in the left sidebar, routes directly via daemon-side `sessionId → agentId` mapping.
  2. **Batch-matched session**: When unpinned, matches commented files against session ledgers — auto-selects when uniquely matched, warns and prompts when multiple sessions match, and always offers **+ New Agent**.
  3. **Instant Delete Batch & Sent History**: Two-step **Delete Batch** clears pending drafts in milliseconds with zero Git rescan (preserving viewed state and history). Sending archives to **Sent History** (last 20 batches) only **after** dispatch succeeds, clearing drafts immediately to prevent duplicate sends.

## Architecture: One Core, Multi-Host

![One Core Multi-Host Architecture](assets/listing-03-architecture.jpg)

Built on a zero-dependency TypeScript core (`packages/core`) powering Paseo, Orca, and Antigravity/Cursor/Codex MCP App adapters with consistent SHA-256 `fileHash` parity across all diff statuses (`modified`, `added`, `deleted`, `renamed`, `untracked`).

## Entry Points & Shortcuts

- **Workspace / Explorer panel**: Open **Multi-Repo Diff** from the workspace or explorer pane.
- **Keyboard shortcut**: `Mod + Shift + D` (customizable in Paseo Keybindings).
- **Slash command**: `/diff [all | session | smart | working | staged | unstaged | head-1]`.
- **Composer status pill**: Displays live dirty file and pending comment counts above the composer.
- **Settings screen**: Configure interface language (`中文` / `English`) and verification display mode (`Auto` / `Always` / `Off`) under **Settings → Multi-Repo Diff**.

## Requirements & Privacy

- Requires **Git** on the daemon host and **Paseo >= 0.21.1** (macOS, Linux, or Windows). No external accounts or API keys are used.
- Reads only local Git state, diffs, optional test reports, and source snippets inside the workspace and linked repos.
- Pending drafts and sent history are stored locally under `~/.paseo/plugin-data/multi-repo-diff`. Binary files and diffs larger than 1 MiB collapse by default.

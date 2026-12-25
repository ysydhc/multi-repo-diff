<p align="center">
  <img src="adapters/paseo/assets/icon.png" width="96" height="96" alt="Multi-Repo Diff Review Icon" />
</p>

# Multi-Repo Diff Review (`multi-repo-diff`)

Universal inline code review & batch send-to-agent toolkit for **multi-repository parent folders**, **symlinked repositories**, **Git worktrees**, and **Git submodules**.

Zero business coupling — works on any single Git repository or plain multi-folder workspace hub.

![Multi-Repo Diff Review Banner](adapters/paseo/assets/listing-01-hero.jpg)

## Architecture

![One Core Multi-Host Architecture](adapters/paseo/assets/listing-03-architecture.jpg)

```text
multi-repo-diff/
├── packages/core/       # Zero-dependency TypeScript Git topology scanner, unified diff parser, drift hash & prompt builder
├── adapters/paseo/      # [2A] Paseo native cross-platform plugin (Desktop + Web + iOS/Android/HarmonyOS)
├── adapters/orca/       # [2B] Orca native plugin (trusted-worker + components panel + status bar + terminal write-back)
├── adapters/mcp-app/    # [2C] Standard MCP server + SEP-1865 interactive `ui://` side-pane App (Antigravity, Cursor, Codex)
├── integrations/        # Ready-to-copy snippets for Cursor (`mcp.json`) and Codex (`config.toml`)
└── tests/               # Automated E2E test suites (symlinks, cyclic loops, worktrees, binary/large guards, MCP stdio)
```

## Key Capabilities

- **Antigravity Project Binding & Linked Worktree Discovery**: Binds directly to Antigravity Projects (`@project:<id>`) or custom workspace hubs, scans up to 2 directory levels, follows symlinks safely, deduplicates alias symlinks via canonical `realpath`, and automatically discovers external linked Git worktrees (`git worktree list`) plus external repositories edited in the active session.
- **Smart Branch + Uncommitted Scope (`smart`)**: Surfaces both uncommitted working-tree changes and feature-branch commits ahead of `git merge-base HEAD <trunk>`, while automatically cancelling reverted files.
- **Session-Scoped Filtering (`当前会话` / `全部会话`)**: Attributes modified files across conversation transcripts, child subagents, shell command windows, and Paseo turn hooks, displaying exact conversation titles.
- **Line-by-Line Inline Comments, Editing & Drift Detection**: Attach comments to added, removed, or multi-line ranges (`Shift+Click`), edit or delete directly inside the inline comment card, or manage every pending comment in the **Comments** tab with one-click file jump. Computes SHA-256 file state fingerprints (consistent across `modified` / `added` / `deleted` / `renamed` / `untracked`) and warns (`⚠`) if an agent modifies the file again before sending.
- **Smart Target Routing, Resizable 3-Tab Drawer & Sent History**: Compact dropdown selector replaces flat pill walls — routes to the left-pinned conversation first (via daemon-side `sessionId → agentId` map), otherwise matches commented files against session ledgers (auto-selects 1 match, warns on multi-match, always offers **+ New Agent**). Drag-to-resize handle + `⤢ Expand / ⤡ Restore` button, instant two-step **Delete Batch** (zero Git rescan), and **Sent History** (last 20 batches) archived only after send succeeds so drafts are never sent twice.
- **Cyberpunk & Native Theme Switch**: High-contrast dark neon palette by default with a one-click `⚡` toggle back to the host theme.

![Smart Target Routing and 3-Tab Review Drawer](adapters/paseo/assets/listing-02-routing-drawer.jpg)

- **Batch Send to Agent**: Groups inline comments cleanly by repository & branch into structured Markdown, supporting direct chat send, context pill attachment, Queue / Interrupt in Paseo, and 1-click Markdown copy.
- **Progressive Unit, E2E & Physical Real-Device Verification (`auto | always | off`)**:
  - **Zero-Noise Default (`auto`)**: Unconfigured repositories show **zero** `"Unverified"` badges or stamp buttons out of the box. Badges, per-line coverage gutters, and `Stale` guards light up automatically as soon as standard test reports or `.mrd/verification.json` files are detected (or switch to `Always` for strict gatekeeping, or `Off` to disable completely).
  - **Adaptive `E2E` vs `Real-Device` Channel**: Automatically labels the integration channel as **`E2E`** for web/backend/desktop repositories and **`Device` (`真机`)** for mobile repositories or confirmed physical hardware UDIDs/serials (simulator runs stay separate and never masquerade as physical device passes).
  - **Zero-Command Standard Auto-Detection**: Automatically detects module-scoped JUnit XML (`build/test-results/**/TEST-*.xml`, `target/surefire-reports`), standard LCOV (`coverage/lcov.info`, `lcov.info`), `.mrd/verification.json`, and unit-test executions recorded in agent transcripts.
  - **Automatic `Stale` (`改后待重测`) Guard & Pure-Doc Exemption**: Automatically downgrades `Verified` to `Stale` (`↻`) whenever a file is edited after the test/E2E/device run, and marks pure documentation/media files (`.md`, `.png`, `.mp4`, etc.) as `N/A`.

---

## Host Setup & Rollback

### 1. Paseo (`>= 0.21.1` — Desktop, Web, Mobile)

```bash
# Install from GitHub monorepo subdirectory (or `paseo plugin add ysydhc/multi-repo-diff` once listed)
paseo plugin install github:ysydhc/multi-repo-diff:adapters/paseo

# Or sync core & install local plugin during development
npm run sync:paseo
paseo plugin install ./adapters/paseo --id multi-repo-diff

# Reload after local edits
paseo plugin reload multi-repo-diff

# Clean uninstall
paseo plugin remove multi-repo-diff
```

### 2. Orca (`>= 1.4.259` — Native Right Sidebar + Status Bar + Terminal Write-Back)

```bash
# Install directly from GitHub (root orca-plugin.json) or local checkout
orca plugin install https://github.com/ysydhc/multi-repo-diff

# Sync shared core & verify locally
npm run sync:orca
orca plugin check . --json
orca plugin test ./adapters/orca --json

# Inspect grants and install local folder (or run `orca plugin dev watch ./adapters/orca`)
orca plugin inspect ./adapters/orca
orca plugin install ./adapters/orca
```

### 3. Antigravity (`2.0` / IDE — Side Pane + Global Sidebar)

Installed as a local plugin bundle at `~/.gemini/config/plugins/multi-repo-diff`:

```bash
# Rebuild UI bundle after editing app-client.ts
npm --prefix adapters/mcp-app run build

# Clean uninstall
rm -rf ~/.gemini/config/plugins/multi-repo-diff
```

### 4. Cursor / Codex CLI / Standalone Browser Mode

- **Cursor**: Merge `integrations/cursor-mcp.example.json` into `~/.cursor/mcp.json`.
- **Codex CLI / App**: Merge `integrations/codex-config.example.toml` into `~/.codex/config.toml`.
- **Standalone Local Web UI** (review in any browser and click **Copy Markdown** to paste into any CLI agent):
  ```bash
  node adapters/mcp-app/src/server.mjs --serve-web --port 4899 --cwd /path/to/workspace
  ```

## Open Verification Integration Protocol (`.mrd/verification.json`)

Verification UI stays **hidden by default (`auto` mode)** when a repository has no test artifacts. Any external test runner, CI pipeline, E2E framework (Playwright, Cypress, Maestro, Appium), or mobile harness can integrate in three ways:

1. **Zero-Config Standard Reports**: Output standard `coverage/lcov.info` (or `lcov.info`) or JUnit XML (`build/test-results/**/TEST-*.xml`, `target/surefire-reports`, `test-results`).
2. **Open `.mrd/verification.json` Contract**: Write `<repo>/.mrd/verification.json` (or git-ignored `<repo>/.git/info/verification.json`, or `<MRD_VERIFICATION_DIRS>/*.verification.json` with `"repoPath"`):

   ```json
   {
     "schemaVersion": 1,
     "generatedAt": "2026-12-21T09:30:00Z",
     "unit": {
       "status": "pass",
       "lcovPath": "coverage/lcov.info",
       "files": {
         "src/auth/token.ts": {
           "coveragePct": 95.0,
           "coveredLines": [12, 13, 14],
           "uncoveredLines": [18]
         }
       }
     },
     "e2e": {
       "status": "pass",
       "files": {
         "src/auth/token.ts": {
           "coveragePct": 100.0,
           "coveredLines": [12, 13, 14, 18],
           "uncoveredLines": []
         }
       }
     }
   }
   ```

   For mobile physical-device harnesses, use `"device"` with `"deviceType": "physical"` and the hardware serial/UDID (`"deviceId": "00008130-001A2B3C"`). Emulator/simulator runs (`"deviceType": "simulator"` or simulator UUIDs) are tracked separately as simulator coverage and never spoof physical-device sign-off.
3. **Headless CLI Stamp**:
   ```bash
   node adapters/mcp-app/src/server.mjs --cwd /path/to/workspace --stamp repo=web-app,kind=device,status=pass
   ```

---

## Running Tests

```bash
npm test
```

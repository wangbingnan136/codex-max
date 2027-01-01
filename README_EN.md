<div align="center">
  <img src="assets/images/codex-max.png" width="88" height="88" alt="codex-max">
  <h1>codex-max</h1>
  <p><strong>An open-source engineering workbench for OpenAI Codex Desktop: a lightweight desktop manager plus 24 modular, on-demand extensions.</strong></p>
  <p>
    <a href="https://github.com/wangbingnan136/codex-max/releases"><img src="https://img.shields.io/github/v/release/wangbingnan136/codex-max?label=Release&color=4c6ef5" height="20" alt="Release"></a>
    <a href="https://github.com/wangbingnan136/codex-max-extensions/releases"><img src="https://img.shields.io/badge/Extensions-24%20(v1.3.15)-3b5bdb" height="20" alt="Extensions"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-0f766e" height="20" alt="AGPL-3.0"></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-1e293b" height="20" alt="Platform">
  </p>
  <p>
    <a href="README.md">简体中文</a> /
    <strong>English</strong> /
    <a href="https://wangbingnan136.github.io/codex-max/en.html">Website</a> /
    <a href="https://wangbingnan136.github.io/codex-max-extensions/">Extension Catalog</a> /
    <a href="https://github.com/wangbingnan136/codex-max/releases">Releases</a> /
    <a href="CHANGELOG.md">Changelog</a>
  </p>
</div>

---

## Why codex-max?

`codex-max` works alongside your existing official **OpenAI Codex Desktop** installation, sign-in, and model configuration without modifying the official app binary. It separates the workspace into two clean layers:

- **A focused host manager**: launches and auto-takes over official Codex Desktop, manages updates and extensions in a Codex-style three-pane studio, connects Build-by-Chat extension creation, runs an end-to-end SSH remote console, unlocks the Codex Plugin Market snapshot, coordinates external sub-agents, and cleans up agent caches.
- **24 independent extensions on demand**: a fresh install ships with **zero bundled extensions and downloads nothing automatically**. Open **Enhancements → Official catalog and import** to pick the 8-extension recommended set, individual packages, or a local ZIP. Every install previews source, SHA-256 checksum, and declared permissions; new permissions require explicit consent and failed hot-reloads roll back automatically. See [installation and migration](docs/independent-extensions.md).

---

## Host Capabilities

| Area | What the host provides |
| --- | --- |
| **Codex-style three-pane manager & native-style icon** | The **Enhancements** workspace separates navigation, a searchable/filterable extension list with live match counts, and a collapsible detail inspector that preserves unsaved form drafts per extension. Theme packages render live light/dark color previews directly in the inspector. The manager also ships with a cleaner, more native-style app icon, a refreshed macOS menu bar icon, and updated light/dark styling. Settings are grouped under **App settings**, **Tools**, and **Experimental**, backed by a `⌘K` / `Ctrl+K` command palette. |
| **Launch, auto-takeover & startup rescue** | Click **Start** to attach enhancements to Codex Desktop, or enable **Auto-takeover** so launching official Codex directly from the Dock, Launchpad, or Start menu attaches automatically. **Startup rescue** puts the master switch and a one-time "skip extensions on next start" toggle in one place. |
| **Build extensions in chat** | One-click toggle to connect the Extension Creator MCP server: describe the feature you want in a Codex chat and let the agent author and hot-reload the extension package, then disconnect anytime to save context. |
| **SSH remote console & server monitor** | Paste an `ssh` command to add or edit `~/.ssh/config` (original file backed up to the Trash first). Supports **one-time SSH password login** (never saved to disk, with host fingerprint verification) and opt-in public-key provisioning. Right-click hosts to safely rename (statically checking `Match` / `Include` rules to prevent target drift), diagnose, or preview cleanup while protecting shared keys. **Four-step diagnostics & one-click repair** cover model & parameter sync, automatic reverse tunnels for local loopback gateways (with startup restoration), and `login-required` status detection. The **Servers** panel tracks online status, GPU, RAM, and disk usage and offers one-way **Skill sync**. [SSH guide](docs/ssh-connection-guard.md) |
| **Codex Plugin Market** | Browse and search **14,000+** official directory snapshot plugins even without a ChatGPT sign-in. Installs fetch only the selected plugin directory on demand and surface MCP connector OAuth prompts inside Codex's native Plugins view. [Plugin market notes](docs/plugin-market.md) |
| **External Agent Collaboration (Beta)** | Connect **Codex, DeepSeek Harness (DSH), Claude Code, and Google Antigravity (`agy` CLI)** via managed MCP. Configure per-agent concurrency limits (1–4) and queues (up to 8 pending tasks), delegate by name inside Codex chat, inspect progress, and continue finished tasks. [Collaboration guide](docs/agent-collaboration.md) |
| **Maintenance & safety** | Includes session-index repair, AI Agent cache cleanup (Codex / Claude / `codex-max`), frame-batched low-overhead rendering, deduplicated usage accounting across forked threads, and SHA-256 verification on official packages. |

---

## Independent Extension Directory (24 Packages)

The 24 packages below match the [v1.3.15 extension catalog](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.3.15). Browse full source code and manifests on the [Extension Catalog site](https://wangbingnan136.github.io/codex-max-extensions/). The 8 items marked **Recommended** can be installed together in one confirmation step.

### Writing & Conversation (11)

| Extension | What it does | Notes |
| --- | --- | --- |
| **Orchestrator (Dual-Model)** | Adds an Orchestrator option to the model picker so a Planner model (A) and an Executor model (B) collaborate in the same conversation, requesting review every 30 tool calls or on user interjection. | Native permission / Backend |
| **Orchestrator Mode & Phase Hint** | Companion to Orchestrator: displays the active phase in the composer, restricts edits during planning, and prompts review when execution budgets expire. | Backend |
| **Follow-up Suggestions** | Surfaces 3 to 5 contextual follow-up draft chips above the composer once a reply completes (isolated between main and side chats). Clicking fills the draft without auto-sending. | **Recommended** |
| **Image Capsule** | Inserts pasted or attached images inline at the cursor as numbered `[Image N]` pills with hover previews, click-to-zoom, backspace sync, and deterministic send ordering for the model. | Optional |
| **Plan Corner Note** | Moves the native `update_plan` checklist beneath the top-right Changes card, displaying the active step, per-step timing, and overall progress without blocking chat or the composer; draggable with saved position and fold state. | Optional |
| **Separate Goal & Persistent** | Keeps `/goal` opening the native goal editor while `/persistent` runs persistent mode in local and SSH threads; restores native behavior when disabled. | Native permission |
| **Centered Conversation Width** | Centers the conversation column and composer to a comfortable reading width that adapts automatically on narrow windows. | Optional |
| **Side-Chat Save** | Automatically nests finished local side chats underneath their parent thread with fold, archive, delete, and promote-to-thread controls; saved threads remain intact after uninstall. | **Recommended** / Native / Backend |
| **Markdown Export** | Exports conversations to Markdown from sidebar and archived thread menus to a destination you choose. | **Recommended** |
| **Turn Rewind** | Reverts recoverable actions from a selected turn onward and truncates the local thread once verified (experimental, local threads only). [Details](docs/turn-rewind.md) | Native permission |
| **Scroll Position Restore** | Remembers and restores your last reading position when switching between conversations. | Native permission |

### Projects & Sessions (7)

| Extension | What it does | Notes |
| --- | --- | --- |
| **Swarm** | Start a `/swarm <task>` session to coordinate parallel worker agents on a shared board with `Alt+S` / `/swarm-board` controls for status, `@mention` wakeups, model switching, private messages, replay, and isolated Git workspaces. | Native permission / Backend |
| **Task Board** | Search existing chats and link several to one task under **codex-max → Features**. Tasks are saved as local Markdown files and kept on regular uninstall. | Backend |
| **Session Delete** | Adds hover delete buttons in the thread list with undo for local deletions and explicit confirmation targeting the exact host for remote SSH deletions. | **Recommended** / Native |
| **Session Creation Time & Project** | Displays local creation timestamps and project labels ahead of sidebar conversation titles. | Optional |
| **Sidebar Environment Switcher** | Zero-footprint pill and menu in the sidebar header to filter threads by local/remote, a specific SSH host, or **custom project groups** with inline group creation and project reassignment. | Optional |
| **Installed Plugins Sidebar** | Adds a native **Plugins** card alongside Files, Terminal, and Changes in right-hand new tabs to search official plugins, custom marketplace plugins, and installed extensions and append skills into your draft. [Details](docs/usage-and-plugin-panels.md) | Optional |
| **SSH Connection Guard** | Attempts one startup recovery for disconnected auto-connect SSH hosts, pauses auto-reconnect after consecutive failures hit your threshold (default 3, configurable 1–20), and adds a default project on first connect when none exists. [Details](docs/ssh-connection-guard.md) | Optional |

### Telemetry & Runtime (5)

| Extension | What it does | Notes |
| --- | --- | --- |
| **Usage Statusline** | Permanent bar below the composer showing decode speed (`tok/s`), TTFT, cache hit rate, context usage, per-turn tokens, **cache warmth** estimation for one-click warm compaction, and per-chat custom auto-compact thresholds. | **Recommended** / Backend |
| **Usage Dashboard** | Lives under **codex-max → Features** (opt-in local history permission): breaks down tokens, cache reuse, daily heatmaps, recent request latencies, official rate limits, and editable per-model cost estimates with coverage ratios. [Details](docs/usage-and-plugin-panels.md) | **Recommended** |
| **Memory Guard** | Tracks Codex memory and CPU below the composer with threshold alerts, per-process rankings, JS heap reclaim, deep page reload, and dedicated visibility for `codex-max`, SSH tunnel helpers, and suspected orphan processes. | **Recommended** |
| **Capacity Error Auto-Retry** | Automatically clicks the retry banner on capacity errors with a floating status badge for wait timer, pause, and retry limits. | Optional |
| **Lightning Speed** | Per-thread Fast / Ultrafast toggle before the first message in new GPT conversations (off by default), Magpie receipt inspection on hover, and automatic fallback retry when Ultrafast is rejected. | Optional / Backend |

### Appearance (1)

| Extension | What it does | Notes |
| --- | --- | --- |
| **Color Themes** | Four curated dual-mode palettes (**Aurora**, **Vesper**, **Kanagawa**, **Everforest**) plus custom theme cards generated with `$codex-theme` supporting per-card background images while keeping UI and code contrast legible in light and dark modes. | **Recommended** |

> Extensions can run code on your machine. Review the source, SHA-256 hash, and declared permissions before installing, and install only from sources you trust.

---

## Screenshots (Demo Data)

All screenshots below use sanitized demo data and contain no real projects, hosts, or conversations:

<table>
  <tr>
    <th>In-Chat Statusline, Memory Guard &amp; Suggestions</th>
    <th>Local Token Usage &amp; Cost Dashboard</th>
  </tr>
  <tr>
    <td><img src="docs/images/in-chat-hud.png" alt="In-chat statusline and memory guard" width="100%" /><p>Live decode speed, TTFT, cache hit rate, cache warmth, and memory/CPU pill under the composer, with clickable follow-up draft chips above.</p></td>
    <td><img src="docs/images/usage-dashboard.png" alt="Local token usage dashboard" width="100%" /><p>Daily token &amp; cache trends by provider and model, editable rate estimates with price coverage, heatmaps, and recent request diagnostics.</p></td>
  </tr>
  <tr>
    <th>Right-Hand Native Plugin Sidebar</th>
    <th>Companion Manager SSH Server Panel</th>
  </tr>
  <tr>
    <td><img src="docs/images/plugin-sidebar.png" alt="Right-hand plugin sidebar" width="100%" /><p>Search official plugins, custom marketplace plugins, and installed extensions, then append skill prompts directly into your active draft.</p></td>
    <td><img src="docs/images/ssh-server-panel.png" alt="SSH server panel" width="100%" /><p>Inspect online status, GPU, RAM, and disk usage for Codex SSH hosts and compare or sync local Skills one-way.</p></td>
  </tr>
  <tr>
    <th colspan="2">Dual-Mode Themes &amp; Custom Theme Cards</th>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/color-themes-gallery.png" alt="Color themes gallery" width="78%" /><p>Four curated light/dark palettes plus custom background theme cards generated via <code>$codex-theme</code>, with live palette previews inside the manager.</p></td>
  </tr>
</table>

---

## Quick Install

Install the official **OpenAI Codex Desktop** app first and complete one conversation using your existing login or model setup, then install `codex-max` via either option below.

### Option 1: One-line prompt for your Agent (recommended)

Copy and paste this into Codex, Claude Code, or Antigravity to download, verify `SHA256SUMS.txt`, and install automatically:

```text
Please install codex-max from https://github.com/wangbingnan136/codex-max: read docs/INSTALL_AGENT.md in the repo first, download the latest release package for my OS and architecture, verify it against SHA256SUMS.txt, and install it without modifying ~/.codex/config.toml, auth.json, or the official Codex app files. Do not force-close my active chat window; verify the installed version and remind me how to launch codex-max when done.
```

See [Agent installation guide](docs/INSTALL_AGENT.md) for platform commands and safety boundaries.

### Option 2: Manual installer download

Download the package for your OS from [GitHub Releases](https://github.com/wangbingnan136/codex-max/releases) (`SHA256SUMS.txt` is attached to every release).

#### macOS

1. Download the universal disk image `codex-max-<version>-macos-universal.dmg` (Intel and Apple Silicon), open it, and drag **codex-max.app** into **Applications**.
2. Launch **codex-max** from **Applications**. Because `v0.2.14` is ad-hoc signed and **not yet notarized by Apple**, macOS may display an unverified-developer warning on first launch. Dismiss that dialog first.
3. After verifying the download came from this repository's Releases page, open **System Settings -> Privacy &amp; Security**, scroll to the `codex-max` notice, click **Open Anyway**, and confirm **Open**. Subsequent launches open directly. [Apple Support](https://support.apple.com/en-us/102445)

#### Windows

1. Check **Settings -> System -> About -> System type**: download `codex-max-<version>-windows-x64-setup.exe` for x64 or `codex-max-<version>-windows-arm64-setup.exe` for ARM64 (portable `.zip` builds are also provided).
2. Run the installer. If Windows SmartScreen displays an unrecognized-app notice, verify the release URL and SHA-256 hash, then choose **More info -> Run anyway** (stop immediately if Windows reports actual malware or a corrupted file). [Microsoft Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
3. Complete the per-user wizard (no administrator privileges normally required) and launch from **Start -> codex-max**.

#### Linux

Ubuntu 24.04+ / Debian 13+ `.deb` packages (`amd64`, `arm64`) and an Arch Linux `.pkg.tar.zst` package (`x86_64`) are published on Releases. See [Linux packaging and dependencies](docs/linux-packaging.md).

### First Launch

1. **Attach Codex**: Open `codex-max` and click **Start** (if Codex is already running standalone, let active turns finish before clicking restart-and-attach). Enable **Auto-takeover** in the sidebar footer if you want launching official Codex directly from your OS launcher to attach automatically.
2. **Install extensions**: Open **Enhancements → Import (Official catalog and import)** to install the recommended set or select individual extensions (such as Swarm, Orchestrator, SSH Connection Guard, or Sidebar Environment Switcher).
3. **Enable Usage Dashboard**: After installing **Usage Dashboard**, open `codex-max` settings in Codex's left sidebar, grant **Local usage history** under extension permissions, then open **codex-max → Features → Usage analytics** (Task Board appears in the same group when installed).
4. **Upgrading from dev `2.9.7`**: If you previously ran a local development build versioned `2.9.7`, install `0.2.14` manually once; future updates arrive via the in-app updater.

---

## Documentation

- [Independent extension install & migration](docs/independent-extensions.md) / [Extension repo & dev standard](https://github.com/wangbingnan136/codex-max-extensions#插件开发标准) / [Extension overview](EXTENSIONS.md)
- [SSH Connection Guard, password sign-in & diagnostics](docs/ssh-connection-guard.md)
- [Usage Dashboard & Plugin Sidebar](docs/usage-and-plugin-panels.md) / [Codex Plugin Market](docs/plugin-market.md)
- [External Agent Collaboration](docs/agent-collaboration.md) / [Local Turn Rewind](docs/turn-rewind.md)
- [Agent install guide](docs/INSTALL_AGENT.md) / [Linux packaging](docs/linux-packaging.md) / [Domain glossary](CONTEXT.md)

---

## Build and Test from Source

Requires Node.js 22.18+, npm, stable Rust supporting edition 2024, and standard Tauri platform build dependencies. From the repository root:

```sh
npm ci --prefix apps/codex-max-manager
npm run check --prefix apps/codex-max-manager
npm test --prefix apps/codex-max-manager
npm run vite:build --prefix apps/codex-max-manager
node scripts/assemble-renderer-inject.mjs --check
node scripts/release-meta.mjs check v0.2.14
cargo test --locked --workspace --exclude codex-max-data
cargo test --locked -p codex-max-data -- --test-threads=1
cargo build --locked --release -p codex-max-manager
```

`main` only accepts pull requests with passing checks (direct pushes are disabled); PRs touching only `docs/` or `*.md` skip build and test jobs.

To preview the project website locally, open `site/en.html` or run:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
```

---

## Credits &amp; License

- **[Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)**: Provided the desktop manager, launch/attach mechanism, and extension runtime from which `codex-max` is streamlined under the `AGPL-3.0-only` license.
- **[agy-max](https://github.com/wangbingnan136/agy-max)**: Contributed the design and engineering lineage for Memory Guard, live cache-warmth statusline, Follow-up Suggestions, dual-mode Color Themes, Image Capsule, SSH server monitoring, and Skill sync.
- Local Turn Rewind builds on [Teto](https://github.com/TetoTheNeko)'s open-source contribution (`#2686` / Codex Rewind).

`codex-max` is an independently maintained community project and is not affiliated with OpenAI. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

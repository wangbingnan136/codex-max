<div align="center">
  <img src="assets/images/codex-max.png" width="84" height="84" alt="codex-max">
  <h1>codex-max</h1>
  <p><strong>An open-source workbench for OpenAI Codex Desktop. Launch and manage your desktop setup, see what your sessions are doing, and add the tools your workflow calls for.</strong></p>
  <p>
    <a href="https://github.com/wangbingnan136/codex-max/releases"><img src="https://img.shields.io/github/v/release/wangbingnan136/codex-max?label=Release&color=6d28d9" height="20" alt="Release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-0f766e" height="20" alt="AGPL-3.0"></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-1e293b" height="20" alt="Platform">
  </p>
  <p><a href="README.md">简体中文</a> / <strong>English</strong> / <a href="https://wangbingnan136.github.io/codex-max/en.html">Website</a> / <a href="https://github.com/wangbingnan136/codex-max/releases">Releases</a> / <a href="CHANGELOG.md">Changelog</a></p>
</div>

## One manager, an extensible workspace

**The host** launches and connects to the official Codex desktop app, manages updates and extensions, and provides session-index repair and an SSH server console. The manager also provides a command palette, plugin marketplace, and an agent collaboration page. Inspect GPU, memory and disk usage, run connection diagnostics, open a terminal, and sync selected local Skills to a remote host.

**The extensions** install on demand. A fresh host includes no bundled extensions and downloads none automatically. Open **Enhancements → Official catalog and import** to choose individual packages, the recommended set or a local ZIP. Check the package source, SHA-256 and declared permissions before installing. Extensions can run code on your machine. See [installation and migration](docs/independent-extensions.md) and the [extension repository](https://github.com/wangbingnan136/codex-max-extensions).

## Extension directory

These 20 entries are based on the [v1.3.3 extension catalog](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.3.3).

| Area | Installable extensions | What they do |
| --- | --- | --- |
| Telemetry | Usage Statusline, Memory Guard, Usage Dashboard | See decoding speed, time to first token, cache warmth, local usage trends, editable cost estimates, and process resource diagnostics. |
| Conversation interface | Follow-up Suggestions, Centered Conversation Width, Color Themes, Plugin Sidebar, Image Capsule | Add suggestions or Skills to your draft, adjust the reading width and theme, and paste images as numbered inline attachments with previews and consistent send order. |
| Request handling | Capacity Error Auto-Retry, Lightning Speed | Configure retries for capacity errors. Lightning Speed respects the native speed menu and should be installed separately after checking gateway compatibility. |
| Session management | Markdown Export, Session Creation Time and Project, Session Delete, Side-chat Save, Turn Rewind, Scroll Position Restore | Export threads, identify their projects, save side chats as regular threads, and return to your reading position. Turn Rewind is experimental and local. Remote deletion cannot be undone. |
| Tasks and remote work | Task Board, Plan Corner Note, SSH Connection Guard, Sidebar Environment Switcher | See plan progress and step times in a corner of the window, track tasks and threads, filter by host, and pause reconnects after repeated failures. |

## A closer look

| Workflow | How `codex-max` helps |
| --- | --- |
| **Watch cache warmth &amp; speed live** | An under-composer **Usage Statusline** shows decoding speed (`tok/s`), TTFT, cache hit rate, context window usage, and per-turn token counts, with a live prompt-cache countdown and one-click compaction while the cache is still warm. |
| **See where tokens actually go** | The **Usage Dashboard** under **codex-max → Features** (opt-in local history permission) breaks down input, output, and cached tokens by date, provider, and model, complete with daily heatmaps, recent request latencies, built-in official model rates, editable custom pricing, and explicit price-coverage ratios. [Details](docs/usage-and-plugin-panels.md) |
| **Keep desktop memory in check** | An under-composer **Memory Guard** pill tracks Codex memory and CPU against configurable thresholds, opens a per-process ranking, reclaims JS heap or deep-reloads the renderer, and highlights SSH tunnel helpers or orphaned processes. |
| **Use installed plugins beside chat** | A native-styled **Plugins** card in the right-hand new-tab strip lists official plugins, custom marketplace plugins, and `codex-max` extensions. Picking a skill appends its reference to your draft without clobbering what you already typed. |
| **Pick up the next follow-up fast** | **Follow-up Suggestions** display 3 to 5 contextual draft chips above the composer after a reply finishes. Clicking inserts text into your draft so you can edit before sending; disabling removes prompt injection immediately. |
| **Keep long sessions recoverable** | Optional extensions for **Markdown export**, **session delete with undo**, **save side-chat as a regular thread**, **scroll position restore**, **capacity error auto-retry**, a **Task Board** under **codex-max → Features**, and experimental **local turn rewind**. [Turn rewind](docs/turn-rewind.md) |
| **Monitor SSH GPU servers** | Inspect online status, GPU, RAM, and disk usage for Codex SSH hosts in the manager, sync selected local Skills one-way to remote machines, and, with the optional **SSH Connection Guard** extension, pause auto-reconnect once consecutive failures reach a threshold (3 by default, adjustable from 1 to 20). The **Remote connections** console supports one-time password login over a direct SSH connection. Verify the host fingerprint and optionally add a public key for automatic connections. Run diagnostics or open a terminal from the same page. [Connection guard](docs/ssh-connection-guard.md) |
| **Customize themes &amp; wallpapers** | Choose from 4 dual-mode themes (**Aurora**, **Vesper**, **Kanagawa**, **Everforest**) that follow light/dark appearance, or upload a local wallpaper for automatic accent extraction, opacity, and blur tuning. |

## Screenshots (Demo Data)

All screenshots below are rendered with sanitized demo data and contain no real projects, hosts, or conversations:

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
    <td><img src="docs/images/plugin-sidebar.png" alt="Right-hand plugin sidebar" width="100%" /><p>Search official plugins, custom marketplace plugins, and bundled extensions, then append skill prompts directly into your active draft.</p></td>
    <td><img src="docs/images/ssh-server-panel.png" alt="SSH server panel" width="100%" /><p>Inspect online status, GPU, RAM, and disk usage for Codex SSH hosts and compare or sync local Skills one-way.</p></td>
  </tr>
  <tr>
    <th colspan="2">Four Dual-Mode Themes &amp; Wallpaper Accent Extraction</th>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/color-themes-gallery.png" alt="Color themes gallery" width="78%" /><p>Four curated light/dark themes plus local wallpaper upload with automatic accent extraction, reveal opacity, and blur controls.</p></td>
  </tr>
</table>

## Quick Install

Install the official **OpenAI Codex desktop app** first and complete one conversation using your existing login or model setup, then install `codex-max` using either method below.

### Option 1: One-line prompt for your Agent (recommended)

Click the copy button on the right and paste this into Codex, Claude Code, or Antigravity:

```text
Please install codex-max from https://github.com/wangbingnan136/codex-max: read docs/INSTALL_AGENT.md in the repo first, download the latest release package for my OS and architecture, verify it against SHA256SUMS.txt, and install it without modifying ~/.codex/config.toml, auth.json, or the official Codex app files. Do not force-close my active chat window; verify the installed version and remind me how to launch codex-max when done.
```

See [Agent installation guide](docs/INSTALL_AGENT.md) for full details and safety boundaries.

### Option 2: Manual installer download

Download the package for your platform from [GitHub Releases](https://github.com/wangbingnan136/codex-max/releases) (`SHA256SUMS.txt` is attached for checksum verification).

#### macOS

1. Download `codex-max-<version>-macos-universal.dmg` (universal binary for both Intel and Apple Silicon), open the disk image, and drag **codex-max.app** into **Applications**.
2. Launch **codex-max** from **Applications**. Because `v0.2.10` is ad-hoc signed and not yet notarized by Apple, macOS may show an unverified-developer alert on first launch. Dismiss that dialog first.
3. After verifying the download came from this repository's Releases page, open **System Settings -> Privacy &amp; Security**, scroll to the `codex-max` notice, click **Open Anyway**, and confirm **Open**. Subsequent launches open directly. [Apple Support](https://support.apple.com/en-us/102445)

#### Windows

1. Check **Settings -> System -> About -> System type**: download `codex-max-<version>-windows-x64-setup.exe` for x64 processors, or `codex-max-<version>-windows-arm64-setup.exe` for ARM64 (portable `.zip` archives are also available).
2. Run the installer. If Windows SmartScreen displays an **unrecognized app** warning, verify the release URL and SHA-256 checksum, then select **More info -> Run anyway** (if organization policy hides that option, contact your administrator; stop immediately if Windows reports an actual malware threat or corrupted binary). [Microsoft Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
3. Follow the per-user wizard (no administrator prompt typically needed) and open **Start -> codex-max**.
#### Linux

Debian / Ubuntu `.deb` packages (`amd64` and `arm64`) and an Arch Linux `.pkg.tar.zst` package (`x86_64`) are provided on the release page. See [Linux packaging and dependencies](docs/linux-packaging.md).

### First Launch

Click **Start Codex** in the `codex-max` manager (if Codex is already running standalone, let any active turn finish before clicking restart-and-attach):

- **Enable Usage Dashboard**: Open `codex-max` settings in the left sidebar, grant **Local usage history** under extension permissions, then open **Features → Usage analytics**. Task Board appears in the same group when enabled.
- **Open Plugin Sidebar**: Open a new right-hand tab in Codex and click the **Plugins** card alongside Files, Terminal, and Changes.
- **Upgrading from dev `2.9.7`**: If you previously used a local development build versioned `2.9.7`, install `0.2.10` manually once. Future releases will appear in the in-app updater.

## Build and Test from Source

Requires Node.js 22.18+, npm, stable Rust with edition 2024 support, and standard Tauri platform dependencies. Run from the repository root:

```sh
npm ci --prefix apps/codex-max-manager
npm run check --prefix apps/codex-max-manager
npm test --prefix apps/codex-max-manager
npm run vite:build --prefix apps/codex-max-manager
node scripts/assemble-renderer-inject.mjs --check
node scripts/release-meta.mjs check v0.2.10
cargo test --locked --workspace --exclude codex-max-data
cargo test --locked -p codex-max-data -- --test-threads=1
cargo build --locked --release -p codex-max-manager
```

To preview the project website locally, open `site/en.html` or run `python3 -m http.server 8000 --bind 127.0.0.1 --directory site`. To author custom extensions, see the [plugin development standard](https://github.com/wangbingnan136/codex-max-extensions#插件开发标准) in the extensions repo.

## Credits &amp; License

- **[Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)**: Provided the desktop manager, launch/attach mechanism, and extension runtime from which `codex-max` is streamlined under the `AGPL-3.0-only` license.
- **[agy-max](https://github.com/wangbingnan136/agy-max)**: Contributed the foundations and design lineage for memory monitoring, live cache-warmth statusline, follow-up suggestions, dual-mode themes and wallpapers, SSH server monitoring, and Skill sync.
- Local turn rewind controller builds on [Teto](https://github.com/TetoTheNeko)'s open-source work (`#2686` / Codex Rewind).

`codex-max` is an independently maintained community project and is not affiliated with OpenAI. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

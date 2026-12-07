<div align="center">
  <img src="assets/images/codex-max.png" width="80" height="80" alt="codex-max">
  <h1>codex-max</h1>
  <p>See where your tokens go, use plugins beside a chat, and manage SSH hosts from a companion app for Codex Desktop.</p>
  <p><a href="README.md">简体中文</a> · <strong>English</strong> · <a href="CHANGELOG.md">v0.0.1 release notes</a> · <a href="site/en.html">Website source</a></p>
</div>

## First launch

1. Install the official Codex desktop app and complete a chat using your existing account or model configuration.
2. After release, members with repository access can pick a package from [GitHub Releases](https://github.com/wangbingnan136/codex-max/releases). On macOS, open the universal DMG and drag codex-max to Applications. On Windows, choose the installer for your processor. Linux users can check [distribution requirements](docs/linux-packaging.md).
3. Open codex-max and use the manager's start button. If Codex is already running on its own, finish the current task before choosing the restart-and-attach action.
4. In Codex, allow access to local usage history in the extension permissions, then open the usage panel from the left sidebar. To use an installed plugin, open a new right-hand tab, choose Plugins, and add a skill to your draft.

## Inside the workspace

| Task | What you get |
| --- | --- |
| Review usage | Filter input, output and cached tokens by date, provider and model. Cost estimates use editable rates and show the share of tokens covered by pricing. [Usage and plugin panels](docs/usage-and-plugin-panels.md) |
| Work with plugins | Search installed plugins, inspect skills and add a draft to the selected chat. Your existing text stays in the composer. |
| Keep a useful thread | Export Markdown, save a side chat, return to an earlier turn or load more history in a long conversation. [Turn rewind](docs/turn-rewind.md) · [History recovery](docs/history-turn-recovery.md) |
| Manage SSH hosts | Inspect GPU, memory and disk usage. Select local skills to sync to a host. The connection guard can pause automatic reconnects after three consecutive failures. [Connection guard](docs/ssh-connection-guard.md) |
| Tune the workspace | Choose a theme or wallpaper and enable memory monitoring, cache indicators or follow-up suggestions. The manager also provides diagnostics and startup recovery. |

Install 0.0.1 manually if your local development build was labeled 2.9.7. Private release assets require repository access. The in-app updater makes anonymous requests, so use a signed-in GitHub session for downloads.

## Build and test

From the repository root, use Node.js 22.13+, npm, stable Rust with edition 2024 support, and the platform build dependencies for Tauri.

```sh
npm ci --prefix apps/codex-max-manager
npm run check --prefix apps/codex-max-manager
npm test --prefix apps/codex-max-manager
npm run vite:build --prefix apps/codex-max-manager
node scripts/assemble-renderer-inject.mjs --check
node scripts/release-meta.mjs check v0.0.1
cargo test --locked --workspace --exclude codex-max-data
cargo test --locked -p codex-max-data -- --test-threads=1
cargo build --locked --release -p codex-max-manager
```

To preview the website locally, open `site/en.html` or run `python3 -m http.server 8000 --bind 127.0.0.1 --directory site`. See the [local extension API](EXTENSIONS.md) to build an extension.

## Credits

**Codex++** provided the desktop manager, launch and attach logic, and extension system from which codex-max is derived. This fork retains the AGPL-3.0-only license. [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)

**agy-max** contributed the foundations for memory monitoring, cache indicators, follow-up suggestions, themes, SSH tools and skill sync. Its project page also inspired the presentation of this release. [agy-max](https://github.com/wangbingnan136/agy-max)

This is an independently maintained community project. See the [license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).

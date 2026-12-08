<div align="center">
  <img src="assets/images/codex-max.png" width="80" height="80" alt="codex-max">
  <h1>codex-max</h1>
  <p>See where your tokens go, use plugins beside a chat, and manage SSH hosts from a companion app for Codex Desktop.</p>
  <p><a href="README.md">简体中文</a> · <strong>English</strong> · <a href="CHANGELOG.md">v0.0.1 release notes</a> · <a href="site/en.html">Website source</a></p>
</div>

## First launch

First, install the official Codex desktop app and complete a chat with your existing account or model configuration. Sign in to GitHub with repository access, open [Releases](https://github.com/wangbingnan136/codex-max/releases), and expand **Assets** for the version you want. If only Linux packages are listed, the Windows and Mac installers for that release are still pending.

### macOS

1. Download `codex-max-0.0.1-macos-universal.dmg` for either Intel or Apple silicon. Open the disk image and drag **codex-max.app** to **Applications**.
2. Open **Finder → Applications** and double-click **codex-max**. This test build has not been notarized by Apple. If it opens normally, installation is complete.
3. If macOS says it cannot verify the developer or check the app for malicious software, dismiss the alert. Once you have confirmed that the file came from this project's release, open **Apple menu → System Settings → Privacy & Security**. Scroll to the codex-max notice, choose **Open Anyway**, authenticate if prompted, and confirm **Open**. The option appears after the first launch attempt. [Apple Support](https://support.apple.com/en-us/102445)

### Windows

1. Open **Settings → System → About** and read **System type**. For an x64-based processor, download `codex-max-0.0.1-windows-x64-setup.exe`. For an ARM-based processor, choose `codex-max-0.0.1-windows-arm64-setup.exe`.
2. Double-click the installer. If SmartScreen shows **Windows protected your PC** and describes an **unrecognized app**, check the download source and filename. For the verified project installer, choose **More info → Run anyway**. If device policy does not offer that option, contact your administrator. [Microsoft Learn](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)
3. Follow the wizard with the default installation folder. It installs for the current user and normally needs no administrator privileges. Open **Start → codex-max** when it finishes.

Stop if the system identifies a specific threat, reports a damaged file, or the checksum differs from the one supplied with the release. For Linux, see the [distribution requirements](docs/linux-packaging.md).

### Once the manager opens

Choose **Start Codex**. If Codex is already running on its own, finish the current task before choosing the restart-and-attach action. To view usage, allow access to local usage history in the extension permissions, then open the usage panel from the left sidebar. For plugins, open a new right-hand tab, choose Plugins, and add a skill to your draft.

## Inside the workspace

| Task | What you get |
| --- | --- |
| Review usage | Filter input, output and cached tokens by date, provider and model. Cost estimates use editable rates and show the share of tokens covered by pricing. [Usage and plugin panels](docs/usage-and-plugin-panels.md) |
| Work with plugins | Search installed plugins, inspect skills and add a draft to the selected chat. Your existing text stays in the composer. |
| Keep a useful thread | Export Markdown, save a side chat, return to an earlier turn or load more history in a long conversation. [Turn rewind](docs/turn-rewind.md) · [History recovery](docs/history-turn-recovery.md) |
| Manage SSH hosts | Inspect GPU, memory and disk usage. Select local skills to sync to a host. The connection guard can pause automatic reconnects after three consecutive failures. [Connection guard](docs/ssh-connection-guard.md) |
| Tune the workspace | Choose a theme or wallpaper and enable memory monitoring, cache indicators or follow-up suggestions. The manager also provides diagnostics and startup recovery. |

When follow-up suggestions are enabled, the extension appends a request for suggestions to the message sent to the model. Once the reply finishes, choose a suggestion above the composer to insert it into your draft. You decide when to send it. You can turn this off in the built-in extensions.

Install 0.0.1 manually if your local development build was labeled 2.9.7. Private release assets require repository access. The in-app updater makes anonymous requests, so use a signed-in GitHub session for downloads.

## Build and test

From the repository root, use Node.js 22.18+, npm, stable Rust with edition 2024 support, and the platform build dependencies for Tauri.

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

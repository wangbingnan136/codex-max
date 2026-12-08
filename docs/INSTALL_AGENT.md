# Agent 安装指南 / Agent Installation Guide

适用于 Codex、Claude Code、Antigravity 等可以运行本地命令的 AI Agent。安装过程**只下载并核对官方 Release 附件**，不会修改 `~/.codex/config.toml`、`~/.codex/auth.json` 或官方 Codex 桌面应用安装包（`app.asar`）。

## 一键复制给 Agent 的安装提示词

### 简体中文

```text
请帮我安装 codex-max（https://github.com/wangbingnan136/codex-max）：先阅读仓库里的 docs/INSTALL_AGENT.md，从 Releases 下载我当前系统对应的最新安装包并核对 SHA256SUMS.txt 校验值后完成安装；不要修改 ~/.codex/config.toml、auth.json 或官方客户端本体，也不要强关我当前正在对话的窗口，装完核对版本号并提醒我打开 codex-max 启动挂载即可。
```

### English

```text
Please install codex-max from https://github.com/wangbingnan136/codex-max: read docs/INSTALL_AGENT.md in the repo first, download the latest release package for my OS and architecture, verify it against SHA256SUMS.txt, and install it without modifying ~/.codex/config.toml, auth.json, or the official Codex app files. Do not force-close my active chat window; verify the installed version and remind me how to launch codex-max when done.
```

---

## Agent 执行步骤

### 1. 先检查前提与会话安全

1. 确认本机已安装官方 **OpenAI Codex 桌面端**，并保留用户原有的 `~/.codex/config.toml`、`auth.json` 与 `~/.codex-session-delete/` 状态目录不动。
2. **禁止强关正在承载当前对话的客户端或终端窗口**。如果检测到用户正在运行官方 Codex，等安装完提示用户自行结束手头任务后再从 `codex-max` 启动/重启挂载即可。
3. 所有临时下载文件放到系统临时目录（如 `mktemp -d` 或 `$env:TEMP`），装完清理干净，不弄脏用户工作目录。

### 2. 获取最新版本与校验清单

从 GitHub 最新 Release 读取附件清单与期望校验值（不要自己硬编码版本号）：

- 清单地址：`https://github.com/wangbingnan136/codex-max/releases/latest/download/latest.json`
- 校验文件：`https://github.com/wangbingnan136/codex-max/releases/latest/download/SHA256SUMS.txt`

下载对应平台安装包后，**安装前必须先逐字核对 `SHA256SUMS.txt` 里的 SHA-256 校验值**；一旦校验不匹配或找不到对应文件，立刻中止并向用户报错。

### 3. 分平台安装与版本核验

#### macOS（`Darwin`，Intel `x86_64` 与 Apple Silicon `arm64` 通用包）

1. 下载文件名形如 `codex-max-<version>-macos-universal.dmg`，用 `shasum -a 256 -c` 核对 `SHA256SUMS.txt`。
2. 只读挂载镜像并拷贝主应用（只安装 `codex-max.app`，不要拷贝隐藏的兼容壳 `codex-max 管理工具.app`）：

```sh
mnt="$(mktemp -d)"
hdiutil attach -readonly -nobrowse -mountpoint "$mnt" "./codex-max-<version>-macos-universal.dmg"
# 升级覆盖（含从 2.9.7 开发版切到 0.0.1）：仅在 codex-max 自身进程未运行时替换；
# 不要强制 kill 正在承载当前会话的 Codex 窗口。
rm -rf "/Applications/codex-max.app"
ditto "$mnt/codex-max.app" "/Applications/codex-max.app"
hdiutil detach "$mnt" -quiet
```

3. 核对已安装版本与 Release 一致：

```sh
/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "/Applications/codex-max.app/Contents/Info.plist"
```

4. 提醒用户：当前首版采用本地签名、暂未经过 Apple 公证；首次手动打开如遇 Gatekeeper 提示「无法验证开发者」，确认安装包经过上述 SHA-256 校验后，前往 **系统设置 -> 隐私与安全性** 点击 `codex-max` 旁的 **「仍要打开」** 即可（不要关闭系统整体 SIP 或全局 Gatekeeper）。

#### Windows（`x64` / `ARM64`）

1. 识别架构：`$env:PROCESSOR_ARCHITECTURE` 为 `AMD64` 选 `codex-max-<version>-windows-x64-setup.exe`，`ARM64` 选 `codex-max-<version>-windows-arm64-setup.exe`（若用户明确要求免安装便携版，再选对应 `.zip` 解压到用户指定目录）。
2. 用 `(Get-FileHash ".\codex-max-<version>-windows-<arch>-setup.exe" -Algorithm SHA256).Hash.ToLower()` 核对 `SHA256SUMS.txt` 中对应行的哈希。
3. 确认当前没有正在运行的 `codex-max.exe`（如果托盘里开着旧版，先请用户退出托盘图标，避免文件占用），执行当前用户静默安装（默认安装到 `$env:LOCALAPPDATA\Programs\codex-max`，无需管理员权限）：

```powershell
Start-Process -Wait -FilePath ".\codex-max-<version>-windows-<arch>-setup.exe" -ArgumentList "/S"
```

4. 核对注册表与可执行文件存在：

```powershell
Test-Path "$env:LOCALAPPDATA\Programs\codex-max\codex-max.exe"
(Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\codex-max").DisplayVersion
```

#### Linux（Ubuntu 24.04+ / Debian 13+ `.deb`，或 Arch Linux `.pkg.tar.zst`）

先阅读 [docs/linux-packaging.md](linux-packaging.md) 确认发行版兼容性（`.deb` 依赖 `t64` 过渡包，**不兼容** Ubuntu 22.04 或 Debian 12）：

- **Ubuntu / Debian（`amd64` / `arm64`）**：检查 `dpkg --print-architecture`，下载 `codex-max-<version>-linux-<arch>.deb` 并核对 `sha256sum -c`，然后执行（需要 `sudo` 权限，必要时请用户确认或输入密码）：

```sh
sudo apt install -y ./codex-max-<version>-linux-<arch>.deb
dpkg-query -W -f='${Version}\n' codex-max
ldd /usr/bin/codex-max | grep -F "not found" && exit 1 || true
```

- **Arch Linux / Manjaro / CachyOS（`x86_64`）**：下载 `codex-max-<version>-linux-x86_64.pkg.tar.zst` 并核对 `sha256sum -c`，然后执行：

```sh
sudo pacman -U --noconfirm ./codex-max-<version>-linux-x86_64.pkg.tar.zst
pacman -Q codex-max
```

### 4. 装完收尾并告知用户

1. 删除临时目录中的下载安装包。
2. 向用户报告：**已验证 SHA-256 校验值**、**实际安装的版本号**与**安装路径**。
3. 提醒用户：
   - 等当前手头对话跑完后，打开 **codex-max** 并点击 **「启动 Codex」**（或「重启并挂载」）；
   - 如需左侧「用量统计」看板，在 Codex 左侧点击 `codex-max` 设置 -> 拓展权限，允许读取「本机用量历史」即可。

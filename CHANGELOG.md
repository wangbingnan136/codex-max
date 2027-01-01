# 更新日志

## 0.2.14 - 2027-01-01

### 侧栏响应、历史搜索和拓展稳定性

- **侧栏更快显示操作按钮。** 切换项目或一次加载很多会话时，按钮分批出现。查找当前会话会跳过明确不匹配的行，复用行时仍会重新核对远端主机。
- **拓展查询长会话时减少重复读取。** 分页只复制当页结果，跨会话搜索会记住上次没有命中的文件。追加消息时先核对已有内容，再解析新记录。文件被替换、截断或改写时会重新读取。
- **大段工具输出不再轻易打断协作。** Codex 和 Claude Code 的外部子 Agent 遇到可识别的超长工具事件时，会继续等待最终回复。拓展钩子和工具也会等结果写完再退出。
- 启动后更快恢复页面连接。宿主会校验每次连接的授权，并复核拓展包声明的公开路由。更新下载、插件解压及拓展脚本输出增加大小限制。
- 修复模型地址末尾的 `#` 被忽略、部分钩子配置缺少分组时无法同步的问题。Windows 从托盘恢复最大化窗口时减少闪动，停止已接管的 Codex 前会复核原进程身份。

在管理器中点击「检查更新」，或下载对应安装包并核对 SHA256SUMS.txt。macOS 通用 DMG 使用 ad-hoc 签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.14/README.md#macos)

### English

- **Sidebar actions appear sooner.** Buttons load in batches when you switch projects or open a long list. Current-session lookups skip unrelated rows and recheck the host when a row is reused.
- **Extensions do less work when reading long chats.** Pagination copies only the requested page. Repeated searches skip unchanged files with no matches. Appended events are parsed after the existing content is checked.
- External Codex and Claude Code agents can continue past recognized oversized tool events. Extension hooks and tools finish writing their results before exiting.
- Connections recover sooner after startup. The host checks each bridge session and verifies declared extension routes. Updates, plugin extraction and extension script output now have size limits.
- Model URLs retain a trailing `#` routing marker. Hook sync recovers missing group headers when the actions are unambiguous. Windows restores maximized windows more smoothly and rechecks the original Codex process before stopping it.

Use **Check for updates** or verify downloads against SHA256SUMS.txt. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation instructions](https://github.com/wangbingnan136/codex-max/blob/v0.2.14/README_EN.md#macos)

## 0.2.13 - 2026-12-29

### 管理器三栏布局与主题预览

- **查找拓展更方便。**「功能增强」页把导航、拓展列表和详情分开显示。可以按启用状态筛选、搜索并查看匹配数量，也可以收起侧栏或详情，为列表留出更多空间。
- 在「功能增强」页内切换拓展、搜索或收起详情时，通用参数表单会保留未保存的修改。保存失败后可以继续编辑。离开该页前请先保存。
- 「配色主题」根据主题包中的颜色生成深浅色预览。可以选中缩略图查看配色，再展开编辑。窄窗口下打开详情时会自动定位到标题。
- 设置按应用、工具和实验功能分组。管理器更新了浅色和深色外观、应用图标及 macOS 菜单栏图标。

在管理器点击「检查更新」，或下载安装包并核对 SHA256SUMS.txt。macOS 通用 DMG 使用 ad-hoc 签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.13/README.md#macos)

### English

- **Find extensions faster.** The Enhancements page separates navigation, the extension list and details. Search, filter by enabled status and see how many extensions match. Collapse the sidebar or details to make room for the list.
- Standard settings forms keep edits while you search, switch extensions or hide details. You can retry a failed save. Save before leaving Enhancements.
- Preview light and dark colors from a theme package before opening its editor. On narrow windows, opening details brings the heading into view.
- Settings are grouped into app settings, tools and experimental features. The manager also has updated light and dark colors, a new app icon and a refreshed macOS menu bar icon.

Use **Check for updates** or verify downloads against SHA256SUMS.txt. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation instructions](https://github.com/wangbingnan136/codex-max/blob/v0.2.13/README_EN.md#macos)

## 0.2.12 - 2026-12-28

### SSH 网关诊断与登录提示

- **SSH 已连上，创建项目时却选不到服务器？** 打开「远程连接 → 诊断与清理」。现在主机列表、概览和体检页都会提示 Codex 是否需要登录（`login-required`）。
- 新服务器即使已有相同的模型列表，体检也会检查网关端口和供应商配置。使用本机回环网关时，「一键修复」可建立反向隧道，补齐缺少的供应商配置。已有的自定义端口会保留。
- 远端已选择其他供应商或自带网关时，请手动核对。不会复制 API 密钥、令牌、请求头或带查询参数的网关地址。
- 登录失败时，修复后只为已开启自动连接的主机尝试重连。无法确认远端空闲时不重启服务。若仍提示未确认生效，请手动重连并重新体检。

本次修复随宿主更新。[SSH 使用说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.12/docs/ssh-connection-guard.md)

在管理器点击「检查更新」，或下载安装包并核对 SHA256SUMS.txt。macOS 通用 DMG 使用 ad-hoc 签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.12/README.md#macos)

### English

- **Connected over SSH but unable to select a server when creating a project?** The host list, overview and diagnostics now show when Codex requires sign-in (`login-required`).
- Diagnostics check the gateway port and provider even when model lists match. For local loopback gateways, one-click repair can establish a reverse tunnel and fill in missing provider settings while preserving custom remote ports.
- Review existing remote providers and standalone gateways manually. Sync excludes API keys, tokens, request headers and gateway URLs with query parameters.
- After a sign-in error, repair retries only hosts with auto-connect enabled. It leaves the remote service running when idle status is unknown. If verification is inconclusive, reconnect manually and run diagnostics again.

Use **Check for updates** or verify downloads against SHA256SUMS.txt. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation instructions](https://github.com/wangbingnan136/codex-max/blob/v0.2.12/README_EN.md#macos)

## 0.2.11 - 2026-12-25

### SSH 改名与连接恢复

- **避免改名后连错服务器。** 右键改名和编辑改名都会检查 SSH 名称匹配规则。新旧名称可能使用不同的地址、账号、端口或跳板时会停止保存。遇到无法确认的 Match 或 Include 配置，请手动核对。
- 改名后，迟到的旧主机列表不再让旧名称重新出现。需要复用旧名称时，请在「远程连接」中重新添加。
- 同一窗口内，主机列表短暂清空又恢复时，SSH 连接守护不会对已尝试过的主机重复发起启动重连。手动连接仍然可用。
- 模型同步后的远端重连复查共用约 20 秒。状态请求超时不会累积成两分多钟的等待。若仍未确认生效，请手动重连并重新体检。

以上修复随宿主更新。启动恢复需启用「SSH 连接守护」，可从管理器安装或更新到 1.1.1。[使用说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.11/docs/ssh-connection-guard.md)

在管理器点击「检查更新」，或下载对应平台的安装包并核对 SHA256SUMS.txt。macOS 通用 DMG 使用 ad-hoc 签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.11/README.md#macos)

### English

- **Keep SSH renames from changing the destination.** Both Rename and Edit check host patterns before saving. If the address, account, port or jump host could change, or Match or Include rules cannot be evaluated safely, review the configuration manually.
- Late catalog responses no longer restore an old name after a rename. Add the name again in Remote connections if you want to reuse it.
- A temporary empty host list no longer triggers a second startup connection attempt for the same host in the same window. Manual connections remain available.
- Remote reconnection checks after model sync now share a 20-second budget. If verification times out, reconnect manually and run diagnostics again.

These fixes ship with the host. For startup recovery, enable SSH Connection Guard in the manager. Use **Check for updates** or verify downloads against SHA256SUMS.txt. The universal macOS DMG is ad-hoc signed and **not notarized by Apple**. [Installation instructions](https://github.com/wangbingnan136/codex-max/blob/v0.2.11/README_EN.md#macos)

## 0.2.10 - 2026-12-25

### SSH 连接和改名

- **重启后恢复自动连接。** 在管理器安装或更新 [SSH 连接守护 1.1.0](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.3.11)。启动时，它会为已开启自动连接且已断开的主机尝试一次。手动连接和已暂停的主机保持原样。
- 在「远程连接」左侧右键点击服务器，可直接改名、连接、体检或管理配置。点击遮罩或误按 Esc 时，添加、编辑和改名弹窗会保留输入。
- 改名时保留原地址，遇到同名连接或无法确定的目标会提示。若新连接未获确认，保留旧记录。单台和批量重测会合并重复请求，已删除或编辑过的主机会忽略旧结果。
- 管理器会尝试恢复「一键修复」建立的 SSH 别名反向隧道，退出时关闭受管转发。模型同步后如果无法确认远端进程归属，请手动重连并复查。[使用说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.10/docs/ssh-connection-guard.md)

### 管理器与升级

减少后台心跳反复更新页面的次数，改善长页面和拓展工作室的滚动。修复 Windows 上可能误选 Classic 应用包的问题，保留 SQLite 文件的原始路径。

在管理器点击「检查更新」，或下载对应平台的安装包并核对 `SHA256SUMS.txt`。macOS 通用 DMG 采用 ad-hoc 本地签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.10/README.md#macos)

### English

- **Resume SSH connections on startup.** Install or update [SSH Connection Guard 1.1.0](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.3.11). It makes one attempt for disconnected hosts with auto-connect enabled. Manual and paused hosts stay untouched.
- Right-click a server to rename, connect, diagnose or edit it. Clicking outside the dialog or pressing Esc keeps your input. Renaming preserves the original address and keeps the old record when Codex cannot confirm the replacement.
- Overlapping probes share requests and discard stale results. The manager restores eligible reverse tunnels created by one-click repair and closes managed forwards on exit. Reconnect manually after model sync if the remote process cannot be identified.
- Reduced redundant heartbeat updates, improved scrolling, fixed Windows app selection and preserved original SQLite paths.

Use **Check for updates** or verify downloads against `SHA256SUMS.txt`. The universal macOS DMG is ad-hoc signed and **not notarized by Apple**. [Installation instructions](https://github.com/wangbingnan136/codex-max/blob/v0.2.10/README_EN.md#macos)

## 0.2.9 - 2026-12-23

### SSH 模型同步

- 「远程连接 → 四步体检」现在还会比较上下文窗口、自动压缩线、工具输出上限、推理强度和说话风格。**点击「一键修复」会让这五项跟随本机，本机未设置的项会从远端顶层配置移除。** 不同步审批和沙箱策略。
- 本机模型列表读取中断、远端活动配置有冲突或检测到对话忙碌时，停止模型同步。无法确认空闲时不自动重启；手动连接的主机不会被改为自动连接。提示未确认生效时，请手动重连后重新体检。
- 修复 macOS 上 SSH 指纹确认或密码回调稍晚到达就可能登录失败的问题。修复长模型目录被截断，以及精简 Linux 容器缺少 `ss` 和 `netstat` 时误报端口未监听的问题。

### 会话和界面

- 修复插件安装或卸载已经结束，紧接着操作却仍提示「另一个窗口正在更新插件配置」的问题。
- 适配新版 Codex 创建成功后仍沿用临时编号的侧栏行。删除远端会话只请求对应主机；超时会提示结果未确认，不会改删本机。同编号的远端副本不再随本机行一起隐藏。
- 设置清单读取被桥接重连打断时自动重试。减少鼠标在普通页面移动时的整页查询，防止旧消息观察器干扰新页面，并避免把拓展按钮文字当成消息正文。管理器在加载界面前就应用已选主题。

### 安装与升级

在管理器点击「检查更新」，或下载对应系统的安装包并核对 `SHA256SUMS.txt`。macOS 通用 DMG 采用 ad-hoc 本地签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.9/README.md#macos)

### English

- **SSH model sync:** Diagnostics compare the context window, auto-compaction threshold, tool output limit, reasoning effort and personality. **One-click repair removes these top-level overrides on the server if they are unset locally.** Approval and sandbox policies are not synced.
- Model sync stops on an interrupted model list, a conflicting active profile or a busy remote conversation. An unknown idle state prevents automatic restarts. Manual connections stay manual. If the result is unconfirmed, reconnect and run diagnostics again.
- Fixed intermittent SSH sign-in failures on macOS when the fingerprint or password prompt arrives late. Fixed truncated model catalogs and port checks on minimal Linux hosts without `ss` or `netstat`.
- Release plugin locks immediately after installation or removal so a follow-up operation no longer reports that another window is still busy.
- Recognize newly created threads that still have temporary sidebar IDs. Remote deletion only targets the matching host. Timeouts are unconfirmed and never fall back to local deletion. Local deletion no longer hides remote copies with the same ID.
- Retry settings after a bridge reconnect, reduce sidebar lookups on pointer movement, ignore stale message observers and keep extension labels out of message text. Apply the manager theme before the UI loads.

Use **Check for updates** or verify downloads against `SHA256SUMS.txt`. The universal macOS DMG is ad-hoc signed and **not notarized by Apple**. [Installation instructions](https://github.com/wangbingnan136/codex-max/blob/v0.2.9/README_EN.md#macos)

## 0.2.8 - 2026-12-20

### SSH 单次密码登录

- **可以直接用密码查看服务器状态。** 在「远程连接」添加或编辑服务器，或点击「输入 SSH 密码」。第一次连接时，请向服务商核对主机指纹。密码只用于本次直连，不会写入配置或主机列表。留空继续使用原有 SSH 配置。
- **按需开启免密登录。** 只有主动勾选才会向服务器添加公钥。可以指定已有密钥，或留空新建专用密钥。保存前会单独验证这把密钥。验证失败时保留原配置，已添加的远端公钥需要单独撤销。
- **避免连错服务器。** 编辑本机 SSH 别名时优先显示当前配置。切换目标会清除密码、指纹确认和添加公钥的勾选。首次连接提示会列出用户名、地址和端口。

单次密码登录仅支持 OpenSSH 直连。使用跳板机或多因素验证时，请沿用已有的 SSH 配置。[使用说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.8/docs/ssh-connection-guard.md#在远程连接里使用密码)

### 安装与升级

在管理器点击「检查更新」，或下载对应系统的安装包并核对 `SHA256SUMS.txt`。macOS 通用 DMG 采用 ad-hoc 本地签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.8/README.md#macos)

### English

- **Sign in once with an SSH password.** Add or edit a server in Remote connections, or use the password prompt on an existing host. Verify the fingerprint with your provider on first use. The password is used for this connection only and stays out of the saved configuration and host list.
- **Opt in to key-based access.** Select an existing key or generate a dedicated one. The app checks that specific key before saving. If verification fails, your existing SSH configuration stays intact. Any public key added on the server must be revoked separately.
- **Check the destination before connecting.** Local SSH aliases use the current configuration. Changing the target clears the password, fingerprint confirmation and permission to add a key. The first connection prompt includes the username, address and port.

One-time password login requires a direct OpenSSH connection. Keep using your existing SSH configuration for jump hosts and multi-factor authentication.

Use **Check for updates** in the manager or verify your download against `SHA256SUMS.txt`. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation guide](https://github.com/wangbingnan136/codex-max/blob/v0.2.8/README_EN.md#macos)

## 0.2.7 - 2026-12-19

### 性能和用量统计

- **减少后台 CPU 占用。** 连接检查复用本机客户端。读取拓展清单和准备后台进程时，界面仍能收发其他请求。
- **减少输入和回复时的布局计算。** 单个拓展刷新时只检查对应位置。输入区和对话区分开更新，同一帧先统一测量再绘制，侧栏按钮也会复用测量结果。
- **加快用量查询。** 按日期筛选后再排序，减少索引合并期间的内存占用。用量统计拓展 1.0.3 可按需读取精简汇总，兼容旧版拓展的完整查询。
- **修复旧会话复制历史的重复计数。** 部分旧版 Codex 在分叉或创建子任务时会重写历史时间。现在结合回合开始时间和历史边界识别副本，保留累计基准，不重复计费。升级后首次查询会重新核对受影响的索引，历史估算可能下降。不会改写会话文件或实际账单，无法核实的记录仍单独标明。

### 安装与升级

在管理器中点击「检查更新」，也可下载对应系统的安装包并核对 `SHA256SUMS.txt`。macOS 通用 DMG 采用 ad-hoc 本地签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.7/README.md#macos)

### English

- **Lower background CPU use.** Health checks share a local client. Reading extension manifests and preparing backend processes runs off the bridge thread.
- **Less layout work.** Composer and conversation updates are scheduled separately. Slot measurements are batched before rendering, and sidebar buttons reuse measurements.
- **Faster usage queries.** Date filtering happens before sorting and the index uses less temporary memory. Usage Dashboard 1.0.3 can request compact summaries. Older extensions retain the full response.
- **Corrected history accounting.** Some older Codex versions rewrote timestamps when copying history into forks or subagents. The first query rechecks affected indexes. Replayed events remain available as cumulative baselines without adding duplicate charges. Local estimates may decrease. This leaves conversation files and actual bills unchanged. Unverified records remain flagged.

Use **Check for updates** in the manager or verify your download against `SHA256SUMS.txt`. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation guide](https://github.com/wangbingnan136/codex-max/blob/v0.2.7/README_EN.md#macos)

## 0.2.6 - 2026-12-19

### 侧栏和拓展

- **用量统计和任务面板移入 codex-max → 功能。** 安装并启用后，两个入口紧跟「远程连接」。点开才加载，切走即停止页面轮询。窄窗口会把任务详情放在列表下方。其他拓展页面在没有图标栏时仍能从侧栏打开。
- **修复拓展发起对话后无法打开会话的问题。** 新消息和中途插话会补齐文字标记。拓展工具可以识别发起调用的会话。
- **兼容新版 Codex 的请求和重连。** 请求模块加载较晚时也能被识别。重连时替换旧的事件订阅，保留请求的取消信号。输入区和消息区的多次刷新会合并到同一帧处理。

### 用量统计和 SSH

- **修正分叉会话的用量重复统计。** 分叉前复制的记录不再重复计入新会话。历史用量和估算费用可能下降，实际账单不受影响。若原会话已删除，复制的历史也不计入分叉会话。macOS 重启后，磁盘编号变化不再单独触发全量重读。
- **统一 SSH 主机清单。** 管理器和远程连接页同时列出 Codex 保存的主机与本机 SSH 配置。没有配置和地址的记录会跳过探测。
- **清理前可逐项预览。** 默认保留密钥、项目、会话和远端文件。额外清理需另行勾选并确认，批量清理时保留共用密钥。Codex 运行期间排队的连接记录将在下次通过 codex-max 启动时清除。备份放在用户目录下的 `~/.Trash`。

### 安装与升级

在管理器中点击「检查更新」，也可下载对应系统的安装包并核对 `SHA256SUMS.txt`。macOS 通用 DMG 采用 ad-hoc 本地签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.6/README.md#macos)

### English

- **Usage analytics and Task Board** now appear under **codex-max → Features**, below Remote connections, when installed and enabled. They load on selection and stop polling when you switch away. Narrow windows show task details below the list. Other extension pages remain accessible in the sidebar without an icon rail.
- **Extension conversations.** Text sent by extensions now carries the metadata Codex needs to reopen a conversation. Extension tools can identify the calling thread.
- **Compatibility and rendering.** The host detects late-loading request modules, replaces stale subscriptions on reconnect and preserves cancellation signals. Composer and message slot refreshes are grouped by frame.
- **Usage estimates.** Forks no longer count copied history twice. Totals may decrease, especially if the original conversation has been deleted. This affects estimates only. A device number change alone no longer forces a full reread after a macOS restart.
- **SSH management.** Both views include saved connections and local SSH entries. Hosts without configuration or an address are skipped during checks. Review the preview before removing records. Keys, projects, sessions and remote files are kept by default. Extra cleanup requires a separate choice and keeps shared keys during batch removal. Pending records are cleared the next time Codex starts through codex-max. Backups go to `~/.Trash`.

Use **Check for updates** in the manager or verify your download against `SHA256SUMS.txt`. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation guide](https://github.com/wangbingnan136/codex-max/blob/v0.2.6/README_EN.md#macos)

## 0.2.5 - 2026-12-18

### 会话和页面导航

- **减少滚动和流式输出时的重复计算。** 侧栏收起的「更多操作」菜单集中存放，打开时才显示。聊天内容变化时，Codex 不再为判断拓展页是否打开而反复检查整页样式。
- **返回时留在原来的会话。** 打开 codex-max 设置或拓展页后，点击标题栏的「返回」会关闭当前页面，保留原来的会话。标题栏延迟出现、切换或重建时也能重新识别按钮。点击「前进」后，返回按钮会跟随 Codex 的导航状态。
- **修复页面意外消失后会话区空白的问题。** 会话列表和正文会立即恢复。反复打开拓展页不再累积点击监听，旧页面的延迟回调也不会关掉新页面。

### 拓展更新

- **保留可用的回滚备份。** 旧页面报告的加载成功或失败不会再被算到新版头上。管理器会区分磁盘上的版本和页面实际运行的版本。
- 修复连续安装、更新或卸载时偶尔误报「另一项拓展操作正在进行」的问题。

### 安装与升级

在管理器中点击「检查更新」，或从下方下载对应系统的安装包并核对 `SHA256SUMS.txt`。macOS 通用 DMG 采用 ad-hoc 本地签名，**未经 Apple 公证**。[安装说明](https://github.com/wangbingnan136/codex-max/blob/v0.2.5/README.md#macos)

### English

- **Less work while scrolling and streaming.** Closed session menus share a hidden container. Chat updates no longer trigger page-wide style checks to determine whether an extension page is open.
- **Back returns to the same conversation.** Back closes the current codex-max page without navigating the conversation underneath. The controls keep working when the titlebar appears late, switches or rebuilds. Forward preserves the native navigation state.
- **No blank conversation after an extension page disappears.** The sidebar and conversation return immediately. Reopening pages no longer adds duplicate click handlers, and a delayed callback from a previous page cannot close the current one.
- **Safer extension updates.** A result from an older page can no longer confirm or roll back a newer package. The manager distinguishes the installed version from the running version. This release also fixes a spurious busy message during consecutive extension operations.

Use **Check for updates** in the manager or verify a download against `SHA256SUMS.txt`. The universal macOS DMG is ad-hoc signed and **has not been notarized by Apple**. [Installation guide](https://github.com/wangbingnan136/codex-max/blob/v0.2.5/README_EN.md#macos)

## 0.2.4 - 2026-12-16

### 从 0.2.1 升级前请看

- **拓展改为按需安装。** 宿主负责启动、挂载、更新、会话修复和 SSH 管理。首次安装不附带拓展。打开「功能增强 → 官方目录与导入」即可选择推荐组合、单个拓展或本地 ZIP。[迁移说明](https://github.com/wangbingnan136/codex-max/blob/main/docs/independent-extensions.md)列出了旧包和偏好的迁移条件。
- **微信连接、浏览器远控、加加助手和钉钉／飞书通知已移除。** 首次启动会清理旧远控配置、配对证书与通知配置。需要留档时请先备份状态目录里的 `remote-control.json`、`remote-control-tls.json` 和 `chat-notifications.json`。上传的附件和助手工作区会保留，SSH 远程连接控制台继续可用。

### 本次修复

- **会话撤销**会保留历史标题和已有的新记录。多个数据库共用原文时，只要仍有引用或无法核验，就保留原文。某个库被锁住时，解锁后可以重试恢复。
- **拓展升级**会提示新增能力，保留停用状态和用户修改。连续升级中断可恢复，技能复制失败时保留原文件。配置损坏后暂停加载，避免重新启用已关闭的脚本。Windows 导入拓展时修复了脚本路径检查。
- **SSH 管理**改进粘贴命令和主机配置解析，删除主机时保护共用密钥和其他主机的设置。
- **设置和更新**修复保存失败却提示成功、跳过版本后覆盖外部设置、不同版本下载进度混在一起等问题。新版管理器会核对官方安装包的 SHA-256，并在复用缓存前重新检查文件。

### 安装

可在管理器点击「检查更新」，或下载下方附件并核对 `SHA256SUMS.txt`。macOS 提供 Intel 和 Apple Silicon 通用 DMG，采用 ad-hoc 本地签名，**未经 Apple 公证**。Windows 提供 x64 和 ARM64 安装程序及便携 ZIP。Linux 提供 amd64 和 arm64 的 DEB，以及 Arch Linux x86_64 包。[安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)

### English

- **Extensions are now optional.** Fresh installations include the host only. Open **Enhancements → Official catalog and import** to choose a recommended set, individual extensions or a local ZIP. See the [migration guide](https://github.com/wangbingnan136/codex-max/blob/main/docs/independent-extensions.md) for existing packages and preferences.
- **WeChat, browser remote control, Jiajia and DingTalk/Feishu alerts have been retired.** Back up `remote-control.json`, `remote-control-tls.json` and `chat-notifications.json` before the first launch if you need them. Startup removes these settings and pairing files. Uploaded attachments, the assistant workspace and the SSH console remain available.
- **Session recovery** preserves title history and newer entries, keeps shared or unverifiable files, and supports retrying a restore after a database lock clears.
- **Extensions and SSH** gain safer upgrades, permission previews, recovery after interrupted installs, Windows script path fixes and protection for shared keys. Damaged settings pause extension loading.
- **Settings and updates** report failed saves, preserve external edits and separate download progress by version. The new manager verifies checksums on official packages and rechecks cached installers.

Use **Check for updates** or download an asset and verify it against `SHA256SUMS.txt`. The universal macOS DMG uses ad-hoc signing and **has no Apple notarization**. Windows installers and ZIPs support x64 and ARM64. Linux packages cover amd64 and arm64 DEB plus Arch x86_64. [Installation guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos)

## 0.2.3 - 2026-12-14

### 宿主与独立拓展

- 此版本完成宿主与独立拓展拆分。主程序负责 Codex 启动、连接、扩展运行时、权限管理和恢复，新安装不会捆绑或自动下载拓展。
- 用量、内存守护、主题和长会话工具等从「功能增强 → 官方目录与导入」按需安装。可选单项、推荐组合或本地 ZIP；旧包与偏好的迁移条件见[迁移指南](https://github.com/wangbingnan136/codex-max/blob/main/docs/independent-extensions.md)。
- 微信连接已移除。浏览器远程控制保留并标为 Beta；SSH 远程连接控制台仍由宿主管理。

### 修复

- Windows：修复导入独立拓展时合法 JavaScript 被语法检查误拒的问题。
- 闪电加速：Codex 显示自带的速度菜单时以你在菜单里的选择为准，不再强制加速；Ultrafast 被拒后的自动重发只发回出错的那个对话；`config.toml` 读不了时后台不再退出。
- 删除服务器：只把 `~/.ssh` 里、没有其他主机在用的私钥移入废纸篓；ssh 配置里用了 `Include` 时不移动任何私钥，避免误挪被包含文件里还在用的密钥。
- 服务器检测与诊断：输出较多时不再被误判为超时；超时后不会因为残留的子进程卡住；以 `-` 开头的主机名不会被当成 ssh 选项。
- 侧栏环境切换器：正在查看的对话不会被筛掉；记住的服务器被删除后自动回到「全部」；按 Esc 只关闭菜单。远程连接控制台在连接状态没有变化时不再重绘，读取主机列表也更稳定。
- 粘贴 ssh 命令时能识别 `-i~/key`、`-lroot`、`-o Port=2222` 等写法；编辑 Windows 换行格式的 ssh 配置后不再混入不同的换行。
- 英文界面补齐两处翻译。

### 安装与升级

已装 `0.0.1`、`0.2.0` 或 `0.2.1` 的用户可在管理器里点「检查更新」直接升级。首次安装请在下方 **Assets** 下载对应系统安装包（校验清单见 `SHA256SUMS.txt`）：

- **macOS**：下载通用包 `codex-max-0.2.3-macos-universal.dmg`。当前包未做 Apple 公证；若提示无法验证开发者，确认下载自本发布页后前往「系统设置 -> 隐私与安全性」点击「仍要打开」。详见 [macOS 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)。
- **Windows**：按处理器架构下载 `x64` 或 `arm64` 的 `setup.exe`（或便携版 `.zip`）。若 SmartScreen 提示无法识别的应用，核对来源与校验值后点击「更多信息 -> 仍要运行」。详见 [Windows 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#windows)。
- **Linux**：提供 `amd64` / `arm64` `.deb` 与 Arch Linux `.pkg.tar.zst` 包，详见 [Linux 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md)。

### English

- **Windows**: Fixed a path compatibility issue that could reject valid JavaScript while importing an independent extension.
- **Independent extensions**: The host handles launch, connection, permissions, runtime, and recovery. A fresh install bundles and downloads no extensions. Use **Enhancements → Official catalog and import** to install individual packages, the recommended set, or a local ZIP. See the [migration guide](https://github.com/wangbingnan136/codex-max/blob/main/docs/independent-extensions.md).
- **Remote access**: WeChat connectivity was removed. Browser-based remote control remains in Beta. The SSH connections console remains part of the host.
- **Lightning speed**: When Codex shows its own speed menu, your choice there now wins; the automatic Fast retry after an Ultrafast rejection only goes to the chat that failed; an unreadable `config.toml` no longer stops the backend.
- **Server removal**: Only keys inside `~/.ssh` that no other host uses are moved to the trash, and no keys are moved when the ssh config uses `Include`.
- **Server probes and diagnostics**: Large outputs are no longer reported as timeouts, a timeout no longer hangs on leftover child processes, and host names starting with `-` are never treated as ssh options.
- **Sidebar switcher and remote console**: The chat you are viewing is never filtered out, a removed server resets the filter to All, Escape only closes the menu, the console skips redundant re-renders, and the host list loads reliably.
- **Pasted ssh commands and configs**: `-i~/key`, `-lroot` and `-o Port=2222` style options are recognized, and editing a CRLF ssh config keeps its line endings consistent.
- **English UI**: Two missing translations added.

#### Installation

Users on `0.0.1`, `0.2.0` or `0.2.1` can update in place with **Check for updates** in the manager. For a fresh install, pick your package under **Assets** (`SHA256SUMS.txt` included):

- **macOS**: `codex-max-0.2.3-macos-universal.dmg` (Intel & Apple Silicon). This build is not notarized; if Gatekeeper warns about an unverified developer, confirm the release source and click **Open Anyway** in **System Settings -> Privacy & Security**. See the [macOS guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos).
- **Windows**: the `x64` or `arm64` `setup.exe` (or portable `.zip`). On a SmartScreen prompt, verify the release URL and checksum, then choose **More info -> Run anyway**. See the [Windows guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#windows).
- **Linux**: `amd64` / `arm64` `.deb` and Arch `.pkg.tar.zst` packages. See [Linux packaging](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md).

## 0.2.2 - 2026-12-13

### 宿主与独立拓展

- 此版本完成宿主与独立拓展拆分。主程序负责 Codex 启动、连接、扩展运行时、权限管理和恢复，新安装不会捆绑或自动下载拓展。
- 用量、内存守护、主题和长会话工具等从「功能增强 → 官方目录与导入」按需安装。可选单项、推荐组合或本地 ZIP；旧包与偏好的迁移条件见[迁移指南](https://github.com/wangbingnan136/codex-max/blob/main/docs/independent-extensions.md)。
- 微信连接已移除。浏览器远程控制保留并标为 Beta；SSH 远程连接控制台仍由宿主管理。

### 修复

- 闪电加速：Codex 显示自带的速度菜单时以你在菜单里的选择为准，不再强制加速；Ultrafast 被拒后的自动重发只发回出错的那个对话；`config.toml` 读不了时后台不再退出。
- 删除服务器：只把 `~/.ssh` 里、没有其他主机在用的私钥移入废纸篓；ssh 配置里用了 `Include` 时不移动任何私钥，避免误挪被包含文件里还在用的密钥。
- 服务器检测与诊断：输出较多时不再被误判为超时；超时后不会因为残留的子进程卡住；以 `-` 开头的主机名不会被当成 ssh 选项。
- 侧栏环境切换器：正在查看的对话不会被筛掉；记住的服务器被删除后自动回到「全部」；按 Esc 只关闭菜单。远程连接控制台在连接状态没有变化时不再重绘，读取主机列表也更稳定。
- 粘贴 ssh 命令时能识别 `-i~/key`、`-lroot`、`-o Port=2222` 等写法；编辑 Windows 换行格式的 ssh 配置后不再混入不同的换行。
- 英文界面补齐两处翻译。

### 安装与升级

已装 `0.0.1`、`0.2.0` 或 `0.2.1` 的用户可在管理器里点「检查更新」直接升级。首次安装请在下方 **Assets** 下载对应系统安装包（校验清单见 `SHA256SUMS.txt`）：

- **macOS**：下载通用包 `codex-max-0.2.2-macos-universal.dmg`。当前包未做 Apple 公证；若提示无法验证开发者，确认下载自本发布页后前往「系统设置 -> 隐私与安全性」点击「仍要打开」。详见 [macOS 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)。
- **Windows**：按处理器架构下载 `x64` 或 `arm64` 的 `setup.exe`（或便携版 `.zip`）。若 SmartScreen 提示无法识别的应用，核对来源与校验值后点击「更多信息 -> 仍要运行」。详见 [Windows 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#windows)。
- **Linux**：提供 `amd64` / `arm64` `.deb` 与 Arch Linux `.pkg.tar.zst` 包，详见 [Linux 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md)。

### English

- **Independent extensions**: The host handles launch, connection, permissions, runtime, and recovery. A fresh install bundles and downloads no extensions. Use **Enhancements → Official catalog and import** to install individual packages, the recommended set, or a local ZIP. See the [migration guide](https://github.com/wangbingnan136/codex-max/blob/main/docs/independent-extensions.md).
- **Remote access**: WeChat connectivity was removed. Browser-based remote control remains in Beta. The SSH connections console remains part of the host.
- **Lightning speed**: When Codex shows its own speed menu, your choice there now wins; the automatic Fast retry after an Ultrafast rejection only goes to the chat that failed; an unreadable `config.toml` no longer stops the backend.
- **Server removal**: Only keys inside `~/.ssh` that no other host uses are moved to the trash, and no keys are moved when the ssh config uses `Include`.
- **Server probes and diagnostics**: Large outputs are no longer reported as timeouts, a timeout no longer hangs on leftover child processes, and host names starting with `-` are never treated as ssh options.
- **Sidebar switcher and remote console**: The chat you are viewing is never filtered out, a removed server resets the filter to All, Escape only closes the menu, the console skips redundant re-renders, and the host list loads reliably.
- **Pasted ssh commands and configs**: `-i~/key`, `-lroot` and `-o Port=2222` style options are recognized, and editing a CRLF ssh config keeps its line endings consistent.
- **English UI**: Two missing translations added.

#### Installation

Users on `0.0.1`, `0.2.0` or `0.2.1` can update in place with **Check for updates** in the manager. For a fresh install, pick your package under **Assets** (`SHA256SUMS.txt` included):

- **macOS**: `codex-max-0.2.2-macos-universal.dmg` (Intel & Apple Silicon). This build is not notarized; if Gatekeeper warns about an unverified developer, confirm the release source and click **Open Anyway** in **System Settings -> Privacy & Security**. See the [macOS guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos).
- **Windows**: the `x64` or `arm64` `setup.exe` (or portable `.zip`). On a SmartScreen prompt, verify the release URL and checksum, then choose **More info -> Run anyway**. See the [Windows guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#windows).
- **Linux**: `amd64` / `arm64` `.deb` and Arch `.pkg.tar.zst` packages. See [Linux packaging](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md).

## 0.2.1 - 2026-12-11

### 远程连接

- Codex 设置新增「远程连接」双栏控制台：左栏筛选、搜索和批量管理 SSH 服务器，右栏查看资源概览、同步 Skill、做四步分层诊断和安全清理。粘贴一条 `ssh` 命令即可新增或编辑 `~/.ssh/config` 里的主机（写入前原文件先备份到废纸篓），也可一键打开系统终端连接。
- Codex 左侧边栏顶部新增环境切换器：按「全部 / 仅本机 / 指定 SSH 服务器」筛选置顶、项目与最近会话，全部视图下标出远程项目所在的主机。默认开启，可在内置功能里单独关闭。
- SSH 连接守护的失败阈值可在 1–20 次之间调整，默认仍为 3 次。

### 修复

- 打开终端前校验服务器地址，地址含 shell 或 cmd 特殊字符时拒绝执行，避免被拼进命令。
- 新增服务器时不再覆盖已存在的同名主机，新别名只允许字母、数字和 `. _ -`（避免误建 `Host *` 这类匹配所有主机的块）；编辑主机时保留第二把起的 `IdentityFile`。
- 在搜索框里用中文输入法组字时不再被打断；拓展热重载后，远程连接控制台不会再用过期数据重绘。

### 安装与升级

已装 `0.0.1` 或 `0.2.0` 的用户可在管理器里点「检查更新」直接升级。首次安装请在下方 **Assets** 下载对应系统安装包（校验清单见 `SHA256SUMS.txt`）：

- **macOS**：下载通用包 `codex-max-0.2.1-macos-universal.dmg`。当前包未做 Apple 公证；若提示无法验证开发者，确认下载自本发布页后前往「系统设置 -> 隐私与安全性」点击「仍要打开」。详见 [macOS 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)。
- **Windows**：按处理器架构下载 `x64` 或 `arm64` 的 `setup.exe`（或便携版 `.zip`）。若 SmartScreen 提示无法识别的应用，核对来源与校验值后点击「更多信息 -> 仍要运行」。详见 [Windows 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#windows)。
- **Linux**：提供 `amd64` / `arm64` `.deb` 与 Arch Linux `.pkg.tar.zst` 包，详见 [Linux 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md)。

### English

- **Remote connections console**: A two-pane console in Codex settings to filter, search and batch-manage SSH servers, view resource summaries, sync Skills, run four-step layered diagnostics and clean up safely. Paste an `ssh` command to add or edit a host in `~/.ssh/config` (the original file is backed up to the trash first), or open a system terminal in one click.
- **Sidebar environment switcher**: Filter pinned items, projects and recent chats by All, This computer only or a specific SSH server from the top of the Codex sidebar; the All view labels remote projects with their host. On by default and can be turned off on its own.
- **SSH connection guard**: The failure threshold is now adjustable from 1 to 20 (default 3).
- **Fixes**: Server addresses are validated before opening a terminal so shell or cmd metacharacters are never executed; adding a server no longer overwrites an existing host of the same name, and new aliases are limited to letters, digits and `. _ -`; editing a host keeps additional `IdentityFile` entries; IME composition in search boxes is no longer interrupted; the remote connections console no longer re-renders stale data after a hot reload.

#### Installation

Users on `0.0.1` or `0.2.0` can update in place with **Check for updates** in the manager. For a fresh install, pick your package under **Assets** (`SHA256SUMS.txt` included):

- **macOS**: `codex-max-0.2.1-macos-universal.dmg` (Intel & Apple Silicon). This build is not notarized; if Gatekeeper warns about an unverified developer, confirm the release source and click **Open Anyway** in **System Settings -> Privacy & Security**. See the [macOS guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos).
- **Windows**: the `x64` or `arm64` `setup.exe` (or portable `.zip`). On a SmartScreen prompt, verify the release URL and checksum, then choose **More info -> Run anyway**. See the [Windows guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#windows).
- **Linux**: `amd64` / `arm64` `.deb` and Arch `.pkg.tar.zst` packages. See [Linux packaging](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md).

## 0.2.0 - 2026-12-11

### 对话与速度

- 新增内置拓展「闪电加速」（**默认关闭**，在拓展列表里手动开启）：为中转站的 GPT 模型在输入框旁加 Fast / Ultrafast 开关，套餐不支持 Ultrafast 时自动降级为 Fast；切换到非 GPT 模型会清除加速档位。开启前需要 config.toml 已配置模型目录（`model_catalog_json`）；拓展只在这个目录文件里补齐加速档位声明，不会改动 config.toml 本身。已知问题：开启后 GPT 请求按拓展里的档位发送，Codex 自带速度菜单的选择不生效，想用普通速度请停用该拓展。
- 后续建议增加到 3 至 5 条，并在主对话与侧边聊天中各自独立显示，点击只填入所属的输入框。编辑或复制消息时不会带出内部提示，回复正文中的建议优先于页脚。
- 用量状态栏支持为当前会话设置自定义 Token 阈值，达到阈值后等待空闲自动压缩。

### 管理器与会话

- 管理器采用新的浅色主题，拓展工作室调整为与官方 Codex 一致的视觉风格。
- 会话列表显示所属项目和创建时间，自动重试有独立标记。旧版历史轮次补载功能已移除。
- 修复 Windows 上删除服务器时，可能把其他主机仍在使用的 SSH 私钥误移入废纸篓的问题。

### 文档与发布

- 新增一行 Agent 安装提示和独立安装指南，README 增加界面截图。
- 修复 Windows 换行格式导致的发版版本检查失败。

### 安装与升级

已装 `0.0.1` 的用户可在管理器里点「检查更新」直接升级。首次安装请在下方 **Assets** 下载对应系统安装包（校验清单见 `SHA256SUMS.txt`）：

- **macOS**：下载通用包 `codex-max-0.2.0-macos-universal.dmg`。当前包未做 Apple 公证；若提示无法验证开发者，确认下载自本发布页后前往「系统设置 -> 隐私与安全性」点击「仍要打开」。详见 [macOS 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)。
- **Windows**：按处理器架构下载 `x64` 或 `arm64` 的 `setup.exe`（或便携版 `.zip`）。若 SmartScreen 提示无法识别的应用，核对来源与校验值后点击「更多信息 -> 仍要运行」。详见 [Windows 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#windows)。
- **Linux**：提供 `.deb` 与 Arch Linux `.pkg.tar.zst` 包，详见 [Linux 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md)。

### English

- **Relay GPT speed (off by default)**: New bundled "Lightning speed" extension that adds a Fast / Ultrafast toggle for relay GPT models, downgrades Ultrafast to Fast when the plan rejects it, and clears the tier when you switch to a non-GPT model. It requires a model catalog already set by `model_catalog_json` in `config.toml`; it only adds speed-tier entries to that catalog file and never edits `config.toml` itself. Known issue: while enabled, GPT requests use the extension's tier and Codex's own speed menu is ignored; disable the extension for standard speed.
- **Conversation tools**: Three to five follow-up drafts, shown separately for the main chat and the side chat, cleaner message editing and copying, and per-chat automatic compaction at a custom token threshold.
- **Manager and sessions**: Refreshed manager and extension studio styling, project and creation-time labels in the session list, and explicit retry labels. The legacy history-turn backfill has been removed. On Windows, removing a server no longer moves an SSH key that another host still uses to the trash.
- **Documentation and release checks**: One-line Agent install instructions, UI screenshots, and a fix for release version checks on Windows checkouts.

#### Installation

Users on `0.0.1` can update in place with **Check for updates** in the manager. For a fresh install, pick your package under **Assets** (`SHA256SUMS.txt` included):

- **macOS**: `codex-max-0.2.0-macos-universal.dmg` (Intel & Apple Silicon). This build is not notarized; if Gatekeeper warns about an unverified developer, confirm the release source and click **Open Anyway** in **System Settings -> Privacy & Security**. See the [macOS guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos).
- **Windows**: the `x64` or `arm64` `setup.exe` (or portable `.zip`). On a SmartScreen prompt, verify the release URL and checksum, then choose **More info -> Run anyway**. See the [Windows guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#windows).
- **Linux**: `.deb` and Arch `.pkg.tar.zst` packages. See [Linux packaging](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md).

## 0.0.1 - 2026-12-08

`codex-max` 首个公开版本。在配套管理器中启动并挂载官方 OpenAI Codex 桌面端，不改动 `~/.codex/config.toml`、`auth.json` 或官方安装包，直接复用现有登录态与模型配置。

### 对话内状态与交互

- 用量状态栏显示解码速度、首字延迟（TTFT）、缓存命中率、上下文占用和单轮调用 Token，提供缓存热度倒计时与一键「趁热压缩」入口。
- 内存守护在输入框下方显示 Codex 内存与 CPU 占用，超阈值变色提醒；点开可查看进程排行、回收页面 JS 堆或深度重载，并单独识别 SSH 隧道守护与疑似残留进程。
- 后续建议在回复结束后于输入框上方给出 2 至 4 条跟进草稿，点击只填入输入框，由你决定何时发送。本版修复了提问卡片回包与官方结构化控制信封被追加指令导致原始 XML 裸露的问题，同时修复了插话与滚动加载时的指令隐藏及消息尾部空行问题，保留正文和代码块里的示例文本。

### 用量看板、插件侧栏与会话工具

- 左侧新增「用量统计」与「任务面板」。授权读取本机用量历史后，可按日期、供应商和模型查看输入、输出、缓存趋势与近期请求样本；内置常见模型官方默认单价，也支持自定义费率估算成本并标明单价覆盖比例。
- 右侧新标签页快捷区新增原生样式的「插件」入口，集中搜索已安装的官方插件、自定义市场插件与 `codex-max` 拓展，一键把技能引用追加到当前草稿，不覆盖已有输入。
- 会话增强覆盖 Markdown 导出、会话删除与误删撤销、侧聊（旁支）保存为普通会话、滚动位置恢复、历史轮次补载、模型容量不足阶梯自动重试，以及默认关闭的实验性本地轮次回退。

### 远程主机与个性化外观

- 管理器「服务器」页可查看 Codex 已保存 SSH 主机的在线状态、GPU、内存与磁盘，并将选中的本机 Skill 单向同步到远端；开启 SSH 连接守护后，同一主机连续三次连接失败会自动暂停原生自动重连。
- 内置极光琉璃、黑金暮影、神奈川浪、苍松雾林四套深浅双模配色，支持上传本地壁纸自动取色并调节显影度与柔焦。所有内置功能均可在设置中独立开关。

感谢 [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus) 提供桌面管理器、启动挂载与拓展底座，感谢 [agy-max](https://github.com/wangbingnan136/agy-max) 在内存守护、缓存热度、后续建议、主题与 SSH 工具上的积累。

### 安装提示

先安装官方 Codex 桌面端并完成一次对话，再在下方 **Assets** 下载对应系统安装包（校验清单见 `SHA256SUMS.txt`）。此前装过版本号为 `2.9.7` 的本地开发构建时，首次切到 `0.0.1` 请手动覆盖安装。

- **macOS**：下载通用包 `codex-max-0.0.1-macos-universal.dmg`（支持 Intel 与 Apple Silicon），拖入 `Applications` 后打开。当前包未做 Apple 公证；若提示无法验证开发者，确认下载自本发布页后前往「系统设置 -> 隐私与安全性」找到 `codex-max` 点击「仍要打开」。详见 [macOS 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)。
- **Windows**：按处理器架构下载 `x64` 或 `arm64` 的 `setup.exe`（或便携版 `.zip`）。若 SmartScreen 提示无法识别的应用，核对来源与校验值后点击「更多信息 -> 仍要运行」。目前 Windows 包已完成解包校验，原生实机安装与卸载欢迎在 Issues 反馈。详见 [Windows 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#windows)。
- **Linux**：提供 Ubuntu / Debian `amd64`、`arm64` `.deb` 安装包与 Arch Linux `x86_64` `.pkg.tar.zst` 包，详见 [Linux 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md)。

### English

First public release of `codex-max`, an open-source companion workbench for the official OpenAI Codex desktop app. Launch and attach from the manager without touching `~/.codex/config.toml`, `auth.json`, or official app files.

- **Under-composer telemetry and guards**: Live decoding speed, TTFT, cache hit rate, context usage, cache-warmth countdown with one-click timely compaction, per-turn token badges, and a memory/CPU pill with heap reclaim and orphan-process inspection.
- **Follow-up suggestions**: Shows 2 to 4 clickable draft suggestions above the composer once a reply completes. Clicking inserts into your draft without auto-sending. Skips structured question-card replies and control envelopes so raw XML never leaks into user bubbles, and fixes prompt hiding and trailing blank lines during mid-turn steering and scroll mounting.
- **Usage dashboard, task board, and plugin sidebar**: Local incremental usage breakdown by date, provider, and model with editable rate estimates and coverage indicators; built-in kanban task board; native right-hand Plugins tab to search installed plugins/skills and append references to your active draft.
- **Session tools, SSH hosts, and themes**: Markdown export, session delete with undo, side-chat saving, scroll restore, history recovery, capacity auto-retry, experimental local turn rewind, SSH host GPU/RAM/disk monitor with one-way Skill sync and 3-failure auto-reconnect guard, plus 4 dual-mode themes and custom wallpaper color extraction. Every built-in extension can be toggled off independently.

Thanks to [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus) for the desktop launcher and extension architecture, and to [agy-max](https://github.com/wangbingnan136/agy-max) for memory monitoring, cache warmth, follow-up suggestions, themes, and SSH tools.

#### Installation

Install the official Codex desktop app first, then pick your installer under **Assets** (`SHA256SUMS.txt` included). If you previously ran a local dev build labeled `2.9.7`, install `0.0.1` manually once.

- **macOS**: Download `codex-max-0.0.1-macos-universal.dmg` (Intel & Apple Silicon) and drag `codex-max.app` to `Applications`. This build is ad-hoc signed and not notarized yet; if Gatekeeper warns about an unverified developer, confirm the release source and click **Open Anyway** in **System Settings -> Privacy & Security**. See the [macOS guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos).
- **Windows**: Download the `x64` or `arm64` `setup.exe` (or portable `.zip`). On a SmartScreen unrecognized-app prompt, verify the release URL and checksum, then choose **More info -> Run anyway**. Native Windows machine feedback is welcome in Issues. See the [Windows guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#windows).
- **Linux**: `.deb` packages (`amd64`, `arm64`) and Arch `.pkg.tar.zst` (`x86_64`) are attached. See [Linux packaging](https://github.com/wangbingnan136/codex-max/blob/main/docs/linux-packaging.md).

## 上游基线 · Codex++ 2.9.7

由 Codex++ 2.9.7 精简为 codex-max。

- 删掉供应商管理、本地服务（网关 / 协议代理）、多开：不再写 `~/.codex/config.toml` 与 `auth.json`，Codex 用自己的配置
- 删掉 Claude Code / Claude Desktop / Grok 支持
- 删掉总览、MCP、Skills、Computer Use、会话、用量与请求日志、配置体检、托盘面板、启动引导
- 删掉 Codex 里的解锁补丁、Feature Lab、听写、输入预测、皮肤、桌宠、悬浮球等增强，以及 Codex 里与管理器重复的页面
- 删掉所有广告
- 改名 codex-max，自动更新改指向 codex-max 仓库

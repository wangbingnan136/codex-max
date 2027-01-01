<div align="center">
  <img src="assets/images/codex-max.png" width="88" height="88" alt="codex-max">
  <h1>codex-max</h1>
  <p><strong>为 OpenAI Codex 桌面端打造的开源工程工作台：轻量宿主管理器 + 24 项按需组合的独立拓展。</strong></p>
  <p>
    <a href="https://github.com/wangbingnan136/codex-max/releases"><img src="https://img.shields.io/github/v/release/wangbingnan136/codex-max?label=Release&color=4c6ef5" height="20" alt="Release"></a>
    <a href="https://github.com/wangbingnan136/codex-max-extensions/releases"><img src="https://img.shields.io/badge/Extensions-24%20%E9%A1%B9%20(v1.3.15)-3b5bdb" height="20" alt="Extensions"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-0f766e" height="20" alt="AGPL-3.0"></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-1e293b" height="20" alt="Platform">
  </p>
  <p>
    <strong>简体中文</strong> /
    <a href="README_EN.md">English</a> /
    <a href="https://wangbingnan136.github.io/codex-max/">项目主页</a> /
    <a href="https://wangbingnan136.github.io/codex-max-extensions/">独立拓展官网</a> /
    <a href="https://github.com/wangbingnan136/codex-max/releases">下载安装包</a> /
    <a href="CHANGELOG.md">更新日志</a>
  </p>
</div>

---

## 为什么选择 codex-max？

`codex-max` 沿用你现有的官方 **OpenAI Codex 桌面端**、登录态与模型配置，不改动官方客户端本体，通过「**轻量宿主 + 独立拓展**」两层架构把日常开发里缺的那几块拼齐：

- **宿主开箱即用**：负责启动与自动接管官方 Codex、软件更新、三栏拓展管理、对话造拓展、SSH 远程连接全链路控制台、CodeX 插件市场、外部子 Agent 协作与缓存清理。
- **独立拓展按需安装**：全新安装**不捆绑拓展、不自动联网下载**。在管理器打开 **功能增强 → 官方目录与导入**，可一键选装 8 项「推荐组合」、单个拓展或本地 ZIP；安装前明确展示来源、SHA-256 与声明权限，新增权限单独确认，热重载失败自动回滚旧版。详见[独立拓展安装与迁移说明](docs/independent-extensions.md)。

---

## 宿主核心能力

| 模块 | 能力说明 |
| --- | --- |
| **Codex 风格三栏管理器与新版图标** | 「功能增强」页将导航、拓展列表与详情分栏呈现，支持搜索、按启用状态筛选并实时计数、收起侧栏或详情、按拓展保留未保存参数草稿；配色主题支持根据色板直接生成深浅色缩略图预览；管理器同步换上更简洁、贴近原生 Codex 风格的应用图标、macOS 菜单栏图标与浅色/深色外观；设置侧栏按**应用设置 / 工具 / 实验功能**分组，配合 `⌘K` / `Ctrl+K` 命令面板直达任意操作。 |
| **一键挂载、自动接管与启动急救** | 点击「启动 Codex」即可挂载增强；开启**自动接管**后，直接从 Dock、启动台或开始菜单打开官方 Codex 也会自动注入增强。遇到页面异常时，可在**启动急救**页一键关闭总开关或设置「下次启动跳过拓展」。 |
| **对话造拓展（Build by Chat）** | 管理器一键接入拓展创作 MCP，在 Codex 对话里直接说出想法，由 Agent 编写拓展并热重载；平时不造拓展时可随时断开，节省上下文。 |
| **SSH 远程连接控制台与服务器面板** | 支持粘贴 `ssh` 命令新增/编辑 `~/.ssh/config`（改前自动备份至废纸篓）；支持**单次密码直连**（密码不落盘、核对主机指纹）并按需勾选添加或新建专用 SSH 公钥；右键菜单支持安全改名（静态检查 `Match` / `Include` 防止连错目标）、连接、诊断与清理预览；**四步分层体检与一键修复**覆盖模型与参数同步、本机回环网关反向隧道自动补建与重启恢复，以及 `login-required` 登录诊断；管理器**服务器面板**实时展示在线状态、GPU、内存、磁盘并支持单向 **Skill 同步**。[SSH 使用说明](docs/ssh-connection-guard.md) |
| **CodeX 插件市场** | 无需 ChatGPT 登录即可浏览与检索 **14,000+** 官方目录快照插件，点击安装时按单目录浅检出写入缓存，并在 Codex 原生插件页无缝合并显示，支持 MCP 连接器 OAuth 登录引导。[插件市场说明](docs/plugin-market.md) |
| **外部子 Agent 协作（Beta）** | 通过托管 MCP 在 Codex 对话内直接委派 **Codex、DeepSeek Harness (DSH)、Claude Code 与 Google Antigravity（`agy` CLI）**；支持按 Agent 独立配置并发上限（1–4）与任务队列（最多排队 8 个）、跨会话续聊及进度查询。[子 Agent 协作指南](docs/agent-collaboration.md) |
| **维护与安全边界** | 内置会话索引修复、AI Agent 缓存清理（Codex / Claude / `codex-max`）、低开销分帧渲染与分叉会话历史防重复计数；官方安装包与拓展包均做 SHA-256 完整性校验。 |

---

## 独立拓展全景（24 项）

以下 24 项对照 [独立拓展 v1.3.15 目录](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.3.15)，也可以直接在 [独立拓展官网](https://wangbingnan136.github.io/codex-max-extensions/) 逐项浏览源码与权限清单。标注 **推荐组合** 的 8 项可在管理器里一键勾选安装。

### 写作与对话（11）

| 拓展 | 可以做什么 | 标记 |
| --- | --- | --- |
| **Orchestrator 双模型编排** | 在模型列表中选择 Orchestrator，让规划模型（A）与执行模型（B）在同一对话中分工规划与执行；每 30 次工具调用或用户插话时提示复核，设置页自动列出可用模型与思考强度。 | 原生权限 / 独立后台 |
| **Orchestrator 模式与阶段提示** | 配合 Orchestrator 使用：在输入框显示当前阶段，规划阶段限制写入，执行到期后要求复核。 | 独立后台 |
| **后续建议** | 模型回复完成后在输入框上方浮出 3 至 5 条贴合上下文的草稿气泡（主对话与侧聊各自独立），点击仅填入草稿不自动发送，停用后立即停止注入。 | **推荐组合** |
| **图片附件胶囊** | 将粘贴或添加的图片以行内编号胶囊 `[图片 N]` 插入光标处，支持悬停预览、点击放大、退格同步删除，发送时按正文顺序重排并向模型注入编号映射。 | 单独选择 |
| **角落计划便签** | 将原生 `update_plan` 悬浮待办搬到右上角「更改」卡片下方，常驻展示当前步骤、单步耗时与总进度，不遮挡对话与输入框，支持拖动、记忆位置、一键归位与折叠。 | 单独选择 |
| **分开 Goal 和 Persistent** | 在本地与 SSH 主对话中，让 `/goal` 打开原生目标编辑器，`/persistent` 继续使用持续模式；停用后恢复原生命令关系。 | 原生权限 |
| **对话居中宽度** | 让对话正文与输入框按舒适阅读宽度居中显示，随窗口空间自动收窄。 | 单独选择 |
| **侧边对话保存** | 本地侧聊回复结束后自动收纳在主对话下方，支持折叠、归档、删除，以及将旧版侧聊独立为主对话；卸载拓展后已保存的侧聊仍保留。 | **推荐组合** / 原生权限 / 独立后台 |
| **Markdown 导出** | 在侧栏及归档会话菜单中一键导出 Markdown，保存路径由你决定。 | **推荐组合** |
| **轮次回退** | 在回答菜单中撤销本轮及后续轮次的可恢复操作，确认完成后截断本地会话（实验性本地功能）。[轮次回退说明](docs/turn-rewind.md) | 原生权限 |
| **切换对话保留位置** | 切换会话再切回时自动恢复上次阅读滚动位置。 | 原生权限 |

### 项目与会话（7）

| 拓展 | 可以做什么 | 标记 |
| --- | --- | --- |
| **Swarm 蜂群** | 在新对话首条输入 `/swarm 任务` 自动派工，四个蜂群协作工具按会话免审批；支持 `Alt+S` / `/swarm-board` 面板查看进度、点名唤醒、成员换模、私聊、关系回放与隔离 Git 副本。 | 原生权限 / 独立后台 |
| **任务面板** | 入口位于 `codex-max → 功能`，可搜索已有会话，将多个会话关联到同一任务。每个任务保存为本地 Markdown 文件，普通卸载会保留数据。 | 独立后台 |
| **会话删除** | 侧栏会话悬停显示删除按钮：本机会话支持误删撤销，远端/SSH 会话仅请求对应主机且需确认。 | **推荐组合** / 原生权限 |
| **会话创建时间与项目** | 在侧栏会话标题前标注本地创建时间与所属项目名称。 | 单独选择 |
| **侧栏环境切换器** | 侧栏顶栏零占位小胶囊与下拉菜单，按本机/远程、指定 SSH 服务器或**自定义项目分组**筛选侧栏，支持菜单内新建分组并自由移动本机与远程项目。 | 单独选择 |
| **已安装插件** | 在对话右侧新标签页（与「文件 / 终端 / 变更」同排）加入原生风格**插件**工作台，检索官方插件、自定义市场插件与已安装拓展，点击将技能或示例提示词追加进草稿。[插件侧栏说明](docs/usage-and-plugin-panels.md#插件侧栏) | 单独选择 |
| **SSH 连接守护** | 重启 Codex 后为已开启自动连接的 SSH 主机自动恢复一次；连续连接失败达阈值（默认 3 次，可调 1–20 次）时自动暂停原生重连防止刷屏；首次连通且无远程项目时自动补默认项目。[连接守护说明](docs/ssh-connection-guard.md) | 单独选择 |

### 用量与运行（5）

| 拓展 | 可以做什么 | 标记 |
| --- | --- | --- |
| **用量状态栏** | 输入框下方常驻解码速度（`tok/s`）、首字延迟（TTFT）、缓存命中率、上下文占用与单轮 Token；提供**缓存热度**估算（热 / 将冷 / 已冷）以便**趁热压缩**，并支持按聊天自定义阈值自动压缩。 | **推荐组合** / 独立后台 |
| **用量统计** | 入口位于 `codex-max → 功能`（需在拓展权限中授权读取本机用量历史），按日期、供应商与模型拆分 Token 与缓存趋势、按日热力图、近期请求耗时与官方额度，内置默认单价并支持自定义费率估价。[统计说明](docs/usage-and-plugin-panels.md) | **推荐组合** |
| **内存守护** | 输入框下方实时监测 Codex 内存与 CPU，超阈值变色预警；点开可查看子进程排行、一键回收 JS 堆或深度重载页面，并单独列出 `codex-max` 自身、SSH 隧道守护与疑似残留进程。 | **推荐组合** |
| **容量不足自动重试** | 模型容量不足时自动点击最新对话横幅中的重试按钮，浮标实时显示等待、暂停与次数上限状态。 | 单独选择 |
| **闪电加速** | 新建 GPT 对话时可在首条消息前按会话单独选择 Fast / Ultrafast，默认关闭；悬停可查看 Magpie 回执，套餐拒绝 Ultrafast 时可在当前对话降级重发（了解网关兼容性后单独安装）。 | 独立后台 |

### 外观（1）

| 拓展 | 可以做什么 | 标记 |
| --- | --- | --- |
| **配色主题** | 提供**极光琉璃、黑金暮影、神奈川浪、苍松雾林**四套深浅双模主题，并支持配合 `$codex-theme` 生成自定义主题卡片与绑定专属背景图，保留按钮、正文与代码配色，深浅模式自动跟随 Codex。 | **推荐组合** |

> 拓展可在页面或本机运行代码，权限列表说明清单声明的能力；安装前请核对来源、SHA-256 与权限，只安装信任的来源。

---

## 界面实拍（演示数据）

以下截图展示常用拓展与管理器界面，均采用脱敏演示数据渲染，不含真实项目、主机或对话内容：

<table>
  <tr>
    <th>对话内状态栏、内存守护与后续建议</th>
    <th>本机 Token 用量与单价看板</th>
  </tr>
  <tr>
    <td><img src="docs/images/in-chat-hud.png" alt="对话内状态栏与内存守护" width="100%" /><p>输入框下方常驻解码速度、首字延迟、缓存命中率、缓存热度与内存守护胶囊；上方浮出后续建议草稿。</p></td>
    <td><img src="docs/images/usage-dashboard.png" alt="本机 Token 用量看板" width="100%" /><p>按日、供应商与模型拆分 Token 与缓存趋势，支持自定义单价估算并展示近期请求样本与错误详情。</p></td>
  </tr>
  <tr>
    <th>右侧原生插件工作台</th>
    <th>配套管理器 SSH 服务器面板</th>
  </tr>
  <tr>
    <td><img src="docs/images/plugin-sidebar.png" alt="右侧原生插件工作台" width="100%" /><p>集中检索官方插件、自定义市场插件与已安装拓展，一键把技能或示例提示词追加到当前草稿。</p></td>
    <td><img src="docs/images/ssh-server-panel.png" alt="SSH 服务器监控面板" width="100%" /><p>查看已保存 SSH 主机的在线状态、GPU、内存与磁盘空间，支持对比与单向同步本机 Skill。</p></td>
  </tr>
  <tr>
    <th colspan="2">深浅双模配色主题与自定义背景卡片</th>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/color-themes-gallery.png" alt="配色主题画廊" width="78%" /><p>内置四套深浅双模主题，并支持用 <code>$codex-theme</code> 生成自定义背景图主题卡片，在管理器内即可预览双模色板。</p></td>
  </tr>
</table>

---

## 快速安装

先安装官方 **OpenAI Codex 桌面端**，用现有账号或模型配置完成一次正常对话，再选择以下任意方式安装 `codex-max`。

### 方式一：一句话发给 Agent 自动安装（最推荐）

点击代码块右上角复制按钮，发给 Codex、Claude Code 或 Antigravity 即可自动下载、校验 `SHA256SUMS.txt` 并完成安装：

```text
请帮我安装 codex-max（https://github.com/wangbingnan136/codex-max）：先阅读仓库里的 docs/INSTALL_AGENT.md，从 Releases 下载我当前系统对应的最新安装包并核对 SHA256SUMS.txt 校验值后完成安装；不要修改 ~/.codex/config.toml、auth.json 或官方客户端本体，也不要强关我当前正在对话的窗口，装完核对版本号并提醒我打开 codex-max 启动挂载即可。
```

完整安装边界与分平台脚本见 [Agent 安装指南](docs/INSTALL_AGENT.md)。

### 方式二：手动下载安装包

前往 [GitHub Releases](https://github.com/wangbingnan136/codex-max/releases) 下载对应系统的安装包（所有发布均附 `SHA256SUMS.txt` 校验清单）。

#### macOS

1. Intel 与 Apple Silicon 机型均下载通用镜像 `codex-max-<version>-macos-universal.dmg`，双击挂载后将 **codex-max.app** 拖入 **Applications（应用程序）**。
2. 在「应用程序」中双击打开 **codex-max**。当前版本采用 ad-hoc 本地签名、**暂未经过 Apple 公证**；首次打开若提示「无法验证开发者」或「无法检查其是否包含恶意软件」，先点关闭。
3. 确认安装包来自本项目 Releases 并通过校验后，打开 **系统设置 -> 隐私与安全性**，滑到底部找到 `codex-max` 提示，点击 **「仍要打开」** 并确认 **「打开」** 即可（后续启动无需重复）。参考 [Apple 官方说明](https://support.apple.com/zh-cn/102445)。

#### Windows

1. 在 **设置 -> 系统 -> 系统信息** 确认处理器架构：`x64` 下载 `codex-max-<version>-windows-x64-setup.exe`，`ARM64` 下载 `codex-max-<version>-windows-arm64-setup.exe`（发布页同时提供免安装便携 `.zip`）。
2. 双击运行安装程序。若 Windows SmartScreen 提示「无法识别的应用」，核对下载来源与 SHA-256 后点 **「更多信息」->「仍要运行」**（若系统报出明确恶意威胁或文件损坏，请立即停止安装）。参考 [微软 SmartScreen 说明](https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/smartscreen-reputation)。
3. 按向导完成当前用户安装（通常无需管理员权限），从 **开始菜单 -> codex-max** 启动管理器。

#### Linux

发布页提供 Ubuntu 24.04+ / Debian 13+ 的 `amd64` / `arm64` `.deb` 包，以及 Arch Linux 的 `x86_64` `.pkg.tar.zst` 包。依赖说明与安装命令见 [Linux 打包与安装文档](docs/linux-packaging.md)。

### 首次启动指引

1. **挂载 Codex**：打开 `codex-max` 管理器点击 **「启动」**（若官方 Codex 已单独运行，等当前对话结束后再点「重启并挂载」）。如需以后直接从系统启动栏打开官方 Codex 就自动生效，可在侧栏底部打开 **「自动接管」**。
2. **安装拓展**：进入 **功能增强 → 导入（官方目录与导入）**，按需勾选「安装推荐组合」或单选所需拓展（如 Swarm 蜂群、Orchestrator、SSH 连接守护、侧栏环境切换器等）。
3. **开启用量统计**：安装「用量统计」后，在 Codex 左侧点击 `codex-max` 设置 -> 拓展权限，允许读取「本机用量历史」，即可在 **codex-max → 功能 → 用量统计** 查看看板（安装「任务面板」后也在同一组）。
4. **旧开发版升级说明**：若此前装过版本号为 `2.9.7` 的早期开发构建，首次切到 `0.2.14` 请手动下载覆盖安装，后续新版本可直接通过应用内「检查更新」升级。

---

## 更多文档

- [独立拓展安装与迁移](docs/independent-extensions.md) / [独立拓展仓库与开发标准](https://github.com/wangbingnan136/codex-max-extensions#插件开发标准) / [拓展入口说明](EXTENSIONS.md)
- [SSH 连接守护、密码直连与四步体检](docs/ssh-connection-guard.md)
- [用量统计与插件侧栏](docs/usage-and-plugin-panels.md) / [CodeX 插件市场](docs/plugin-market.md)
- [外部子 Agent 协作](docs/agent-collaboration.md) / [本地轮次回退](docs/turn-rewind.md)
- [Agent 自动安装指南](docs/INSTALL_AGENT.md) / [Linux 打包与安装](docs/linux-packaging.md) / [术语与领域词表](CONTEXT.md)

---

## 从源码构建与测试

环境要求：Node.js 22.18+、npm、支持 Rust 2024 edition 的稳定版工具链，以及当前系统的 Tauri 构建依赖。在仓库根目录执行：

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

`main` 分支仅接受测试通过的 PR 合并（不可直接推送）；只改动 `docs/` 或 `*.md` 的 PR 跳过编译与测试。

本地预览 GitHub Pages 可直接打开 `site/index.html`，或运行：

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
```

---

## 开源致谢与许可

- **[Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)**：`codex-max` 基于其桌面管理器、启动挂载与拓展内核精简重构，并沿用 `AGPL-3.0-only` 开源许可。
- **[agy-max](https://github.com/wangbingnan136/agy-max)**：内存守护、用量状态栏与缓存热度、后续建议、高定配色主题、图片附件胶囊、SSH 服务器面板及 Skill 同步均源自 `agy-max` 的设计与工程实践。
- 本地轮次回退控制器致谢 [Teto](https://github.com/TetoTheNeko) 的开源贡献（`#2686` / Codex Rewind）。

`codex-max` 是独立维护的开源社区项目，与 OpenAI 无隶属关系。许可证与第三方声明详见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

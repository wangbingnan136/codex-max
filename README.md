<div align="center">
  <img src="assets/images/codex-max.png" width="84" height="84" alt="codex-max">
  <h1>codex-max</h1>
  <p><strong>为 OpenAI Codex 桌面端打造的开源工程工作台。管理桌面启动和远程算力，看清会话运行状态，再按需组合趁手的拓展。</strong></p>
  <p>
    <a href="https://github.com/wangbingnan136/codex-max/releases"><img src="https://img.shields.io/github/v/release/wangbingnan136/codex-max?label=Release&color=6d28d9" height="20" alt="Release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-0f766e" height="20" alt="AGPL-3.0"></a>
    <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-1e293b" height="20" alt="Platform">
  </p>
  <p><strong>简体中文</strong> / <a href="README_EN.md">English</a> / <a href="https://wangbingnan136.github.io/codex-max/">项目主页</a> / <a href="https://github.com/wangbingnan136/codex-max/releases">下载安装包</a> / <a href="CHANGELOG.md">更新日志</a></p>
</div>

## 一个管理器，按需搭建你的工作台

**宿主能力**包括启动与挂载官方 Codex 桌面端、软件更新、拓展管理、会话索引修复和 SSH 远程连接控制台。管理器还提供命令面板、插件市场和 Agent 协作入口。可以查看主机 GPU、内存和磁盘占用，诊断连接、打开终端，以及把选定的本机 Skill 单向同步到远端。

**独立拓展**按需安装。全新安装不附带拓展，也不会自动下载。前往 **功能增强 → 官方目录与导入**，可选择单项安装、推荐组合或导入本地 ZIP。拓展会运行代码，安装前请检查来源、SHA-256 和声明权限。详见[安装与迁移说明](docs/independent-extensions.md)和[独立拓展仓库](https://github.com/wangbingnan136/codex-max-extensions)。

## 拓展全景

以下 20 项对照 [独立拓展 v1.3.3 目录](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.3.3)。

| 场景 | 可安装拓展 | 可以做什么 |
| --- | --- | --- |
| 实时遥测 | 用量状态栏、内存守护、用量统计 | 从单轮解码速度、首字延迟和缓存热度，到本机用量趋势、自定义估价与进程资源诊断。 |
| 对话交互 | 后续建议、对话居中宽度、配色主题、插件侧栏、图片附件胶囊 | 把建议或 Skill 加入草稿，调整阅读宽度和主题。粘贴图片可生成行内编号胶囊，支持预览并按正文顺序发送。 |
| 请求容错 | 容量错误自动重试、闪电加速 | 为容量错误配置重试；闪电加速遵循原生速度选项，适合了解网关兼容性后单独安装。 |
| 会话管理 | Markdown 导出、会话创建时间与项目、会话删除、侧边对话保存、轮次回退、切换对话保留位置 | 导出记录、识别项目归属、把侧聊转为普通会话，或切换后继续阅读。轮次回退为实验性本地功能；远端会话删除不可撤销。 |
| 任务与远端 | 任务面板、角落计划便签、SSH 连接守护、侧栏环境切换器 | 在角落查看计划进度和单步耗时，跟踪任务与关联会话，按主机筛选会话。连续连接失败时可自动暂停重连。 |

## 功能详解

| 场景 | 在 `codex-max` 里怎么解决 |
| --- | --- |
| **实时盯住缓存与速度** | 输入框下方常驻**用量状态栏**，实时显示解码速度（`tok/s`）、首字延迟（TTFT）、缓存命中率、上下文占用和单轮调用 Token；自带缓存热度倒计时，趁 Prompt Cache 还没过期可一键触发压缩。 |
| **算清楚 Token 花在哪** | 在 **codex-max → 功能 → 用量统计** 打开看板（需在设置中授权读取本机历史）。支持按今天、近 7 天、本月或全部历史，分供应商与模型查看输入/输出 Token、缓存占比、按日热力图及近期请求耗时。内置常见模型默认单价，也可改成自己的渠道费率估算金额，并清楚标出单价覆盖率。[统计说明](docs/usage-and-plugin-panels.md) |
| **控制客户端内存膨胀** | 输入框下方集成**内存守护**胶囊，Codex 内存或 CPU 持续超阈值时自动变色预警；点开可查看子进程排行、一键回收 JS 堆或深度重载页面，还能单独识别 SSH 隧道守护与疑似残留进程。 |
| **顺手调用已装插件与 Skill** | 右侧新标签页快捷区（与「文件」「终端」「变更」同排）新增原生样式的**插件**面板，集中搜索官方插件、自定义市场插件与 `codex-max` 拓展。点选技能只会把引用追加进当前草稿，保留你已打出的文字，检查后再发送。[插件侧栏](docs/usage-and-plugin-panels.md#插件侧栏) |
| **接住下一轮追问** | 开启**后续建议**后，模型回复完成时会在输入框上方浮出 3 至 5 条贴合上下文的后续草稿气泡；点一下填入输入框，可自由增删后再发送，停用后立即停止注入提示词。 |
| **长会话整理与急救** | 可按需安装会话 **Markdown 导出**、**会话删除与误删撤销**、**侧聊（旁支）保存为普通会话**、**切换对话保留位置**、**容量不足阶梯自动重试**、**任务面板**（入口在 codex-max → 功能），以及实验性**本地轮次回退**，都是独立拓展。[轮次回退](docs/turn-rewind.md) |
| **照看 SSH 算力服务器** | 管理器**服务器**页直接查看 Codex 已保存 SSH 主机的在线状态、GPU、内存和磁盘占用，勾选本机 Skill 单向同步到远端；装上独立拓展 **SSH 连接守护** 后，同一主机连续重连失败达到阈值（默认 3 次，可调 1–20 次）会自动暂停原生自动连接，避免断网或关机后死循环刷屏。Codex 设置里的「远程连接」控制台支持单次密码直连，核对指纹后可选择添加公钥。还可以分层诊断、一键打开终端。装上 **侧栏环境切换器** 后，侧栏顶部还能按本机或指定服务器筛选会话。[连接守护](docs/ssh-connection-guard.md) |
| **换套久看不累的主题** | 配色主题拓展提供**极光琉璃、黑金暮影、神奈川浪、苍松雾林**四套深浅双模配色（自动跟随系统/客户端明暗），支持上传本地壁纸自动提取主色，并细调壁纸显影度、柔焦与铺放。 |

## 界面实拍（演示数据）

以下界面截图均使用脱敏演示数据渲染，不含真实项目或会话内容：

<table>
  <tr>
    <th>对话内状态栏、内存守护与后续建议</th>
    <th>本机 Token 用量与单价看板</th>
  </tr>
  <tr>
    <td><img src="docs/images/in-chat-hud.png" alt="对话内状态栏与内存守护" width="100%" /><p>输入框下方常驻解码速度、首字延迟、缓存命中、缓存热度与内存守护胶囊；上方浮出后续建议草稿。</p></td>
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
    <th colspan="2">四套深浅双模主题与自定义壁纸吸色</th>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/color-themes-gallery.png" alt="配色主题画廊" width="78%" /><p>配色主题拓展提供四套深浅配色，支持上传本地壁纸自动提取主色并调节显影度与背景柔焦。</p></td>
  </tr>
</table>

## 快速安装

先安装官方 **OpenAI Codex 桌面端**，用你现有的账号或网关配置完成一次正常对话，再按下面任意一种方式安装 `codex-max`。

### 方式一：一句话发给 Agent 自动安装（最推荐）

点代码块右上角复制按钮，直接发给 Codex、Claude Code 或 Antigravity 即可自动下载、核对 `SHA256SUMS.txt` 并完成安装：

```text
请帮我安装 codex-max（https://github.com/wangbingnan136/codex-max）：先阅读仓库里的 docs/INSTALL_AGENT.md，从 Releases 下载我当前系统对应的最新安装包并核对 SHA256SUMS.txt 校验值后完成安装；不要修改 ~/.codex/config.toml、auth.json 或官方客户端本体，也不要强关我当前正在对话的窗口，装完核对版本号并提醒我打开 codex-max 启动挂载即可。
```

完整安装边界与分平台命令见 [Agent 安装指南](docs/INSTALL_AGENT.md)。

### 方式二：手动下载安装包

前往 [GitHub Releases](https://github.com/wangbingnan136/codex-max/releases) 下载对应系统的安装包（发布页提供 `SHA256SUMS.txt` 可核对校验值）。

#### macOS

1. Intel 与 Apple Silicon 机型均下载通用镜像 `codex-max-<version>-macos-universal.dmg`，双击挂载后将 **codex-max.app** 拖入 **Applications（应用程序）**。
2. 在「应用程序」中双击打开 **codex-max**。当前版本采用本地签名、暂未经过 Apple 公证；若系统提示「无法验证开发者」或「无法检查其是否包含恶意软件」，先点关闭。
3. 核对安装包来自本项目 Releases 后，打开 **系统设置 -> 隐私与安全性**，滑到底部找到 `codex-max` 提示，点击 **「仍要打开」** 并确认 **「打开」** 即可（后续启动无需重复操作）。参考 [Apple 官方说明](https://support.apple.com/zh-cn/102445)。

#### Windows

1. 在 **设置 -> 系统 -> 系统信息** 查看系统类型：`x64` 处理器下载 `codex-max-<version>-windows-x64-setup.exe`，`ARM` 处理器下载 `codex-max-<version>-windows-arm64-setup.exe`（发布页同时提供免安装便携 `.zip`）。
2. 双击运行安装程序。若 Windows SmartScreen 提示「无法识别的应用」，核对下载来源与文件名/校验值后，点击 **「更多信息」->「仍要运行」**（若企业设备策略禁用了该选项，请联系管理员；若系统报出明确病毒威胁或文件损坏，请立即停止安装）。参考 [微软 SmartScreen 说明](https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/smartscreen-reputation)。
3. 按安装向导完成当前用户安装（通常无需管理员权限），从 **开始菜单 -> codex-max** 启动管理器。

#### Linux

请在发布页查找适用于 Ubuntu / Debian 的 `amd64`、`arm64` `.deb` 安装包，以及 Arch Linux 的 `x86_64` `.pkg.tar.zst` 包。依赖说明与安装命令见 [Linux 打包与安装文档](docs/linux-packaging.md)。

### 首次启动指引

打开 `codex-max` 管理器后点击 **「启动 Codex」**（若官方 Codex 已单独在后台运行，建议等手头对话跑完再点「重启并挂载」）：

- **开启用量看板**：先安装「用量统计」，再在 Codex 左侧点击 `codex-max` 设置 -> 拓展权限，允许读取「本机用量历史」，再进「功能 → 用量统计」。安装并启用「任务面板」后也能在同一组找到它。
- **使用右侧插件栏**：在对话右侧打开新标签页，点击与「文件」「终端」并排的「插件」卡片即可检索技能并插入草稿。
- **旧开发版升级说明**：若本机此前装过版本号标为 `2.9.7` 的早期开发构建，首次切到 `0.2.10` 请手动下载覆盖安装，后续新版本即可通过应用内检查更新正常提示。

## 从源码构建与测试

环境要求：Node.js 22.18+、npm、支持 Rust 2024 edition 的稳定版工具链，以及当前系统的 Tauri 构建依赖。在仓库根目录执行：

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

`main` 只接受「测试结果」通过的提交，不能直接推送，请开 PR 合并。只改 `docs/` 或 `*.md` 的 PR 不跑编译和测试。

本地预览项目主页可直接打开 `site/index.html`，或运行 `python3 -m http.server 8000 --bind 127.0.0.1 --directory site`。编写自定义拓展请参阅[拓展仓的插件开发标准](https://github.com/wangbingnan136/codex-max-extensions#插件开发标准)。

## 开源致谢与许可

- **[Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)**：`codex-max` 基于其桌面管理器、启动挂载与拓展内核精简重构，并沿用 `AGPL-3.0-only` 开源许可。
- **[agy-max](https://github.com/wangbingnan136/agy-max)**：内存守护、用量状态栏与缓存热度、后续建议、高定配色与壁纸主题、SSH 服务器面板及 Skill 同步均源自 `agy-max` 的设计与工程实践。
- 本地轮次回退控制器致谢 [Teto](https://github.com/TetoTheNeko) 的开源贡献（`#2686` / Codex Rewind）。

`codex-max` 是独立维护的开源社区项目，与 OpenAI 无隶属关系。许可证与第三方声明详见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

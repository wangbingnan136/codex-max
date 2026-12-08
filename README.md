<div align="center">
  <img src="assets/images/codex-max.png" width="80" height="80" alt="codex-max">
  <h1>codex-max</h1>
  <p>在 Codex 桌面端看用量、调用插件、整理会话，在配套管理器里照看 SSH 主机。</p>
  <p><strong>简体中文</strong> · <a href="README_EN.md">English</a> · <a href="CHANGELOG.md">v0.0.1 更新说明</a> · <a href="site/index.html">宣传页源码</a></p>
</div>

## 第一次打开

先装好官方 Codex 桌面端，用自己的账号或现有配置完成一次对话。登录有仓库权限的 GitHub 账号，在 [Releases](https://github.com/wangbingnan136/codex-max/releases) 展开对应版本的 **Assets（附件）**。如果列表里只有 Linux 包，说明该版本的 Windows 和 macOS 安装包还没提供。

### macOS

1. Intel 和 Apple 芯片都下载 `codex-max-0.0.1-macos-universal.dmg`。双击打开，把 **codex-max.app** 拖入 **Applications（应用程序）**。
2. 在访达的「应用程序」里双击 **codex-max**。本次内测包未经 Apple 公证。如果正常打开，安装就完成了。
3. 如果提示「无法验证开发者」或「Apple 无法检查其是否包含恶意软件」，先关闭提示。确认文件来自本项目发布页后，打开 ** → 系统设置 → 隐私与安全性**，向下找到 codex-max，点 **「仍要打开」**，按提示验证身份，再点 **「打开」**。这个按钮在尝试打开 App 后才会出现。[Apple 官方说明](https://support.apple.com/zh-cn/102445)

### Windows

1. 打开 **设置 → 系统 → 系统信息（关于）→ 系统类型**。显示「基于 x64 的处理器」就下载 `codex-max-0.0.1-windows-x64-setup.exe`；显示「基于 ARM 的处理器」就选 `codex-max-0.0.1-windows-arm64-setup.exe`。
2. 双击下载的安装程序。如果 SmartScreen 提示「Windows 已保护你的电脑」，并说明这是**无法识别的应用**，先核对下载来源和文件名；确认是本项目的安装包后，点 **「更多信息」→「仍要运行」**。如果设备策略没有提供该按钮，请联系设备管理员。[微软说明](https://learn.microsoft.com/zh-cn/windows/apps/package-and-deploy/smartscreen-reputation)
3. 跟随安装向导，保留默认目录即可，通常无需管理员权限。完成后，从 **开始菜单 → codex-max** 打开管理器。

如果系统明确报告发现威胁、文件已损坏，或文件校验值与发布页不一致，请停止安装。Linux 用户请参阅 [Linux 安装说明](docs/linux-packaging.md)。

### 打开管理器后

点 **「启动 Codex」**。如果官方客户端已经单独运行，先等当前任务结束，再点「重启并挂载」。想看用量，先在 codex-max 设置的拓展权限中允许「本机用量历史」，再点左侧「用量统计」。想用插件，在右侧新标签页点「插件」，选中技能后可以先检查草稿，再发送。

## 能用它做什么

| 想做的事 | 入口与结果 |
| --- | --- |
| 知道 Token 花在哪 | 用量统计按日期、供应商和模型列出输入、输出与缓存。金额按可编辑单价估算，页面显示有多少 Token 有价格可算。[统计口径](docs/usage-and-plugin-panels.md) |
| 用上已安装的插件 | 右侧插件面板支持搜索、检查技能和添加草稿，保留输入框里已有的内容。[插件侧栏](docs/usage-and-plugin-panels.md#插件侧栏) |
| 留下有用的会话 | 导出 Markdown、保存旁支，或回到先前轮次继续。长会话可分批补载历史。[轮次回退](docs/turn-rewind.md) · [历史补载](docs/history-turn-recovery.md) |
| 照看远程机器 | 管理器里查看 SSH 主机的 GPU、内存和磁盘，选择本机 Skill 同步到远端。开启连接守护后，同一主机连续三次连接失败会暂停自动重连。[恢复连接](docs/ssh-connection-guard.md) |
| 调整工作区 | 在内置拓展里设置配色、壁纸、内存守护、缓存热度和后续建议。管理器还提供日志、诊断和启动急救。 |

开启「后续建议」后，拓展会在发给模型的消息末尾附上生成建议的要求。回复完成后，建议出现在输入框上方；点选只把文字插入草稿，由你决定是否发送。需要关闭时，在内置拓展里停用「后续建议」。

如果此前装过版本号为 2.9.7 的本地开发构建，首次切到 0.0.1 需手动安装。私有仓库的附件需要 GitHub 访问权限，应用内更新器使用匿名请求，请登录 GitHub 后手动下载。

## 从源码运行检查

需要 Node.js 22.18+、npm、支持 Rust 2024 edition 的稳定工具链，以及本机的 Tauri 系统构建依赖。以下命令从仓库根目录运行。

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

本地预览宣传页，直接打开 `site/index.html`，或在仓库根目录运行 `python3 -m http.server 8000 --bind 127.0.0.1 --directory site`。本地拓展 API 见 [EXTENSIONS.md](EXTENSIONS.md)。

## 来源与致谢

感谢 **Codex++**。codex-max 从它的桌面管理器、启动挂载和拓展系统精简而来，沿用 AGPL-3.0-only 许可。[Codex++ 源项目](https://github.com/BigPizzaV3/CodexPlusPlus)

感谢 **agy-max**。内存守护、缓存热度、后续建议、配色主题、服务器面板和 Skill 同步沿用了它的工作，也参考了它组织项目首页的方式。[agy-max 源项目](https://github.com/wangbingnan136/agy-max)

codex-max 是独立维护的社区项目。许可和第三方声明见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

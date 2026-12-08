# 更新日志

## 0.0.1

codex-max 首个独立版本。在管理器中启动官方 Codex，即可从会话旁边打开用量统计和插件面板。

- 按日期、模型或供应商核对 Token 与缓存。模型费用按已覆盖的单价估算，可改为自己的费率。
- 在右侧查看已安装插件，把技能加进当前草稿。会话支持 Markdown 导出、轮次回退和旁支保存。
- 用内存守护查看进程占用，在服务器页查看 SSH 主机资源并同步选中的 Skill。连接连续失败三次时，可由连接守护暂停自动重连。
- 后续建议显示在输入框上方，点一下只填草稿。修复了插话和滚动加载时旧建议残留、消息下方多出空行的问题，保留正文和代码里的格式示例。
- 内置主题、自定义壁纸、缓存热度和后续建议均可在设置中开关。
- 安装时按平台选择附件。使用标为 2.9.7 的本地开发构建的用户需要手动安装本版，内置更新只提示更高的版本号。

感谢 [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus) 提供桌面增强底座，感谢 [agy-max](https://github.com/wangbingnan136/agy-max) 对资源工具、主题和对话交互的贡献。

### 安装

请用有仓库权限的 GitHub 账号下载本版 Assets 中对应的安装包。平台附件缺席时，请等待上架。

- **macOS**：打开通用 DMG，把 codex-max.app 拖到「应用程序」后双击。内测包未经 Apple 公证；若提示无法验证开发者，确认来源后到「系统设置 → 隐私与安全性」，找到 codex-max，点「仍要打开」，验证身份后确认「打开」。[完整安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#macos)
- **Windows**：在「设置 → 系统 → 系统信息（关于）」查看处理器类型，双击对应的 x64 或 ARM64 setup.exe。若 SmartScreen 仅提示无法识别的应用，核对来源与文件名后点「更多信息 → 仍要运行」。按向导安装，从开始菜单启动。[Windows 安装说明](https://github.com/wangbingnan136/codex-max/blob/main/README.md#windows)

遇到明确的威胁或文件损坏提示，请停止安装。设备策略阻止安装时，请联系管理员。

### English

The first independent release of codex-max adds local usage and plugin panels to Codex Desktop.
Inspect token and cache trends, add an installed skill to a draft, export conversations, and manage SSH hosts from the companion app. Themes, memory monitoring and follow-up suggestions can be enabled individually. Cost estimates use editable model prices.

Follow-up suggestions now refresh when a turn finishes or you interrupt it. Selecting one inserts text into the draft. Normal paragraphs and code examples remain visible.

Choose the asset for your platform. If you used a local development build labeled 2.9.7, install 0.0.1 manually. Thanks to Codex++ for the desktop foundation and agy-max for its resource tools, themes and conversation features.

#### Installation

Sign in to GitHub with repository access and choose your platform under Assets. A missing installer is still pending.

- **macOS**: Open the universal DMG, drag codex-max.app to Applications and double-click it there. This test build is not notarized. If macOS cannot verify the developer, confirm the source, then go to System Settings → Privacy & Security → Open Anyway for codex-max and confirm Open. [Mac guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#macos)
- **Windows**: Check Settings → System → About → System type and run the matching x64 or ARM64 setup.exe. For a SmartScreen unrecognized-app warning, verify the source and filename, then choose More info → Run anyway. Finish the wizard and open codex-max from Start. [Windows guide](https://github.com/wangbingnan136/codex-max/blob/main/README_EN.md#windows)

Stop for a detected threat or a damaged file. Contact your administrator if device policy blocks installation.

## 上游基线 · Codex++ 2.9.7

由 Codex++ 2.9.7 精简为 codex-max。

- 删掉供应商管理、本地服务（网关 / 协议代理）、多开：不再写 `~/.codex/config.toml` 与 `auth.json`，Codex 用自己的配置
- 删掉 Claude Code / Claude Desktop / Grok 支持
- 删掉总览、MCP、Skills、Computer Use、会话、用量与请求日志、配置体检、托盘面板、启动引导
- 删掉 Codex 里的解锁补丁、Feature Lab、听写、输入预测、皮肤、桌宠、悬浮球等增强，以及 Codex 里与管理器重复的页面
- 删掉所有广告
- 改名 codex-max，自动更新改指向 codex-max 仓库

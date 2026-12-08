# 开源了 codex-max v0.0.1：把 agy-max 的状态栏、缓存热度、内存守护和 SSH 面板搬进了 Codex 桌面端（不碰 config.toml）

之前折腾 Antigravity 时做了 `agy-max`，后来日常主力切回和并用 OpenAI Codex 桌面端，越到长任务越容易卡在几个小地方：

停下来看两眼代码再回去发消息，不知道这轮 Prompt Cache 还热不热，经常刚过期就白跑一次全量上下文；聊了一下午客户端占几个 G 内存，分不清是页面堆没回收还是 SSH 隧道残留了进程；装了好几个插件和 Skill，写提示词到一半想引用时得去翻目录；算力机在 AutoDL 关机以后，Codex 后台还会一直重连报错。

这周把这些顺手工具集中整理成了 `codex-max` 的第一个公开版本 `v0.0.1`，代码和三端安装包都已经发在 GitHub 上：

- 仓库地址：https://github.com/wangbingnan136/codex-max
- 下载发布页：https://github.com/wangbingnan136/codex-max/releases/tag/v0.0.1
- 项目主页：https://wangbingnan136.github.io/codex-max/

### 先说底线：不碰你的账号和底层配置

项目是从 `Codex++ 2.9.7` 精简重构过来的。动手第一件事就是做减法：把供应商接管、本地网关代理、多开、其他客户端支持以及所有广告全部删干净了。

`codex-max` 不会读写你的 `~/.codex/config.toml` 和 `auth.json`，也不解包修改官方 `app.asar`。你原本在官方 Codex 里用官方订阅登录，或者自己配好了本地网关与模型目录，打开管理器点「启动 Codex」直接挂载就能用。所有内置功能都挂在同一个无特权拓展内核上，看不顺眼哪一项都能在设置里单独关掉。

### 这版主要塞进了哪些东西

1. **输入框下方的实时状态栏与内存守护**
   底部常驻显示解码速度（`tok/s`）、首字延迟（TTFT）、缓存命中率、上下文占用，每条完成回复旁边也会标出当轮最后一次模型调用的 Token。状态栏里带了缓存热度倒计时，快凉的时候可以点一下趁热压缩上下文。旁边的内存胶囊实时盯 Codex 内存和 CPU，超阈值变黄或变红，点开能看子进程排行、一键回收 JS 堆或重载页面，还能单独列出 SSH 隧道守护和疑似孤儿进程。

2. **回复完成后的后续建议气泡**
   开启后会在输入框上方给 2 到 4 条跟进草稿。点一下只把字填进输入框，不会自动抢发，改两句再发就行。发版前专门修掉了流式输出中插话（steer）、提问卡片回包/控制信封透出和滚动挂载时消息尾巴多空行的毛病。

   ![对话内实时状态栏、缓存热度、内存守护弹窗与后续建议（脱敏演示数据）](https://raw.githubusercontent.com/wangbingnan136/codex-max/main/docs/images/in-chat-hud.png)

3. **左侧本机用量看板 + 右侧原生插件栏**
   在设置里开一下「本机用量历史」权限后，左侧「用量统计」可以按今天、近 7 天、本月或全部历史，分供应商和模型看输入、输出、缓存占比、按日热力图和近期请求耗时。内置了常见模型官方默认单价，走自建渠道的话可以自己改单价估算花费，页面上会写明有多少比例的 Token 被价格覆盖。

   ![左侧本机用量看板：Token 趋势、模型单价估算与近期请求样本（脱敏演示数据）](https://raw.githubusercontent.com/wangbingnan136/codex-max/main/docs/images/usage-dashboard.png)

   右侧新标签页里（和原生的「文件」「终端」「变更」并排同款卡片）加了「插件」入口，可以搜已装的官方插件、自定义市场插件和 `codex-max` 拓展，点选里面的 Skill 会直接把引用追加到当前草稿末尾，原先打了一半的字不会丢。

   ![右侧原生插件工作台：集中搜索插件与 Skill 并插入草稿（脱敏演示数据）](https://raw.githubusercontent.com/wangbingnan136/codex-max/main/docs/images/plugin-sidebar.png)

4. **长会话小工具箱与 SSH 服务器面板**
   顺手带上了会话 Markdown 导出、会话删除与误删撤销、把侧聊（旁支）保存成普通会话、滚动位置恢复、历史轮次限量补载、容量不足阶梯自动重试、左侧任务看板，以及默认关闭的实验性本地轮次回退。
   常连远程算力卡的话，管理器「服务器」页能直接看 Codex 里存好的 SSH 主机在线状态、GPU、内存和磁盘，勾选本机 Skill 单向同步过去。另加了一个 SSH 连接守护：同一台主机连续 3 次连接失败就自动关掉它的原生自动重连开关，省得机器关机后一直弹窗刷屏，恢复后再去 Codex 原生 SSH 设置里打开就行。

   ![配套管理器 SSH 服务器面板：GPU / 内存 / 磁盘监控与 Skill 同步（脱敏演示数据）](https://raw.githubusercontent.com/wangbingnan136/codex-max/main/docs/images/ssh-server-panel.png)

5. **四套深浅双模主题与壁纸自动取色**
   把 `agy-max` 里好评最多的极光琉璃、黑金暮影、神奈川浪、苍松雾林四套配色搬过来了，深浅两版跟随客户端外观切换；也可以传一张本地壁纸自动吸取主色，自己拉显影度和背景柔焦。

   ![四套深浅双模配色主题与自定义壁纸自动吸色（设置页预览）](https://raw.githubusercontent.com/wangbingnan136/codex-max/main/docs/images/color-themes-gallery.png)

### 一句话让 Agent 帮你装好

懒得自己去 Releases 挑架构和核对校验值的话，可以直接把下面这句发给 Codex、Claude Code 或 Antigravity：

```text
请帮我安装 codex-max（https://github.com/wangbingnan136/codex-max）：先阅读仓库里的 docs/INSTALL_AGENT.md，从 Releases 下载我当前系统对应的最新安装包并核对 SHA256SUMS.txt 校验值后完成安装；不要修改 ~/.codex/config.toml、auth.json 或官方客户端本体，也不要强关我当前正在对话的窗口，装完核对版本号并提醒我打开 codex-max 启动挂载即可。
```

### 手动下载与目前已知边界

Release 里一次打包好了 8 个附件（附 `SHA256SUMS.txt`）：
- **macOS**：Intel 与 Apple Silicon 通用 `.dmg`。首版用了本地签名、还没做 Apple 公证，第一次打开如果提示无法验证开发者，到「系统设置 -> 隐私与安全性」点一下「仍要打开」即可。
- **Windows**：`x64` 和 `ARM64` 各有 `setup.exe` 安装包与便携 `.zip`。目前四个包在构建后已完成解包、PE 架构和内嵌脚本核验，手头原生 Windows 实机覆盖有限，装上如果遇到边角问题欢迎提 Issue。
- **Linux**：Ubuntu / Debian 的 `amd64`、`arm64` `.deb` 包和 Arch Linux `x86_64` `.pkg.tar.zst` 包都已在对应容器实装测试过握手与卸载。

最后致谢两个源项目：桌面管理器、启动挂载和拓展体系来自 [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)（本项目沿用 `AGPL-3.0-only` 许可）；内存守护、缓存热度、后续建议、四套主题和 SSH 工具移植自 [agy-max](https://github.com/wangbingnan136/agy-max)。

大家平时在 Codex 桌面端跑长任务或者连远程机器时，还有哪个卡点最烦人？欢迎留言聊聊，下一版接着补。

# 独立拓展的安装和迁移

## 使用

1. 在管理器的 **功能增强 → 官方目录与导入** 选择一个拓展、推荐组合或本地 ZIP。首次打开目录才读取索引。官方目录未发布或无法访问时，仍可选择本地 ZIP。
2. 核对来源、版本、SHA-256 和声明的能力。拓展可以在页面或本机运行代码，权限列表只说明清单声明的能力。只安装信任的来源。
3. 点击确认。推荐组合逐个安装，逐项显示结果。更新由用户发起，新增权限要另行勾选。已停用的拓展在升级后保持停用。
4. 在已安装拓展的详情菜单选择 **卸载拓展**。停用保留程序包和登录。卸载移除包、缓存、专属登录凭据和声明为密钥的设置，默认保留普通偏好。勾选清除偏好时还会清理拓展数据目录和网页偏好，任务文件与侧聊关系账本始终保留。
5. 页面功能优先热重载。Codex 没有连接、外部 MCP 已经在运行或涉及启动脚本时，等待用户重启 Codex。宿主不会强制重启。

## 主仓与拓展仓的边界

主仓可独立构建，保留拓展接口、安装管理、通用桥接及故障恢复。第一批移出的是用量状态栏、内存守护、配色主题、后续建议、闪电加速和 Dot 协作者（Dot 已于拓展 v1.2.3 移除，旧版随附的 Dot 仍按指纹迁成安装包，方便用户在管理器里干净卸载）。另一个仓库 `codex-max-extensions` 保存包源码、按包测试和目录生成脚本。主仓没有子模块，也无需在构建时下载拓展。

推荐组合包含用量状态栏、内存守护、配色主题、后续建议、会话删除、侧边对话保存、Markdown 导出和用量统计。旧版用过的功能不再弹「已独立」提示，直接安装推荐组合即可。闪电加速会改模型目录，由用户单独选择。第二批迁出了对话居中宽度、容量错误自动重试和用量统计。第三批迁出 Markdown 导出、会话创建时间与项目、插件侧栏和任务面板。第四批迁出 SSH 连接守护和侧栏环境切换器，两者共用宿主的连接目录。第五批迁出会话删除、侧边对话保存、轮次回退和切换对话保留位置，删除了会话同步通知，会话标题中间件改为宿主平台能力。主仓已没有内置拓展，远程连接控制台另计。参见[逐项依赖和后续迁移建议](extension-boundaries.md)。这个阶段不提供 Git 历史瘦身，也没有改动 OpenAI 官方插件目录。

## 旧版升级与故障处理

- 旧版的 `bundled:<id>` 记录和 `bundled_extensions/<id>` 同时存在时，宿主先比对旧版文件指纹和清单。匹配后移到 `installed_extensions/<id>`，开关与参数换到 `installed:<id>`。指纹表仅包含已核对的历史包，未知版本、改动或缺包保留旧设置并提示补装。旧包不会因重启重新生成。
- 自行编写的 `user_scripts` 保持原有加载和删除方式。遇到相同 ID 不会用下载包覆盖本地包。
- 安装会复核预览的 SHA-256，校验包内路径、数量、总大小、清单和宿主兼容性。更新先保留上一版；热重载报告失败时恢复旧版。断线期间更新会保留旧包，等首次页面载入或热重载结果。启动后才出现的业务逻辑错误、外部服务不可用和任意脚本写入无法自动回滚。
- 托管 MCP 与角色以配置摘要识别用户改动。有冲突时保留用户条目，可能需要用户决定是否继续保留。旧版闪电加速没有记录哪几项是它添加的，迁移时不会猜测并删除历史值。闪电加速 1.0.2 起按模型目录分别记录，卸载时逐个撤回有归属记录且仍匹配的值，包括已切换走的旧目录。记录或文件归属不清时保留数据并提示重试。
- 按照 [ADR 0001](adr/0001-separate-host-and-extensions.md)，沿用现有 API。页面资源使用 `ctx.effect` 和 `ctx.provide` 等接口登记。自定义观察器、文件和进程必须由作者提供对应的清理动作。依赖方会先收到退出通知，宿主等待托管后台结束。清理失败会提示重试，并保留可用于恢复的包。

## 构建与验收

[拓展仓](https://github.com/wangbingnan136/codex-max-extensions) 已公开。管理器默认读[最新索引](https://github.com/wangbingnan136/codex-max-extensions/releases/latest/download/catalog.json)，也可以导入 [v1.2.0 的单个 ZIP](https://github.com/wangbingnan136/codex-max-extensions/releases/tag/v1.2.0)。在拓展仓运行 `npm ci`、`npm test` 和 `python3 build.py`。目录文件是 `dist/catalog.json`，各包是 `dist/<id>-<version>.zip`。测试时让管理器进程的 `CODEX_MAX_EXTENSION_CATALOG` 指向这个 **dist 目录**。未设置时使用 `wangbingnan136/codex-max-extensions` 最新 GitHub Release 的同名附件。没有目录服务时可以直接导入本地 ZIP。

主仓按以下顺序验证，Tauri 需要先有前端构建产物。

```sh
(cd apps/codex-max-manager && npm run check && npm run vite:build && npm test)
node scripts/assemble-renderer-inject.mjs --check
cargo check --workspace --locked
cargo test --locked -p codex-max-core --test all -- extension_store:: extension_backend:: extension_codex:: extension_launch:: user_scripts_reload:: extension_manager_page:: extension_manager_sources:: extension_hooks:: builtin_extensions::
```

跨仓测试逐项验证当前目录及旧版随附包的迁移。将 `CODEX_MAX_EXTENSION_CATALOG` 指向上面的目录，将 `CODEX_MAX_LEGACY_FIXTURES` 分别指向 v0.2.1 源码和 Windows 发行版中还原的 5 个随附包目录（后者保留 .mjs 的 CRLF 换行）。运行 `cargo test --locked -p codex-max-core --test all -- extension_store::independent_distribution_and_real_upgrade --ignored`。测试在临时目录校验真实 ZIP 的逐项安装、MCP 写入和撤回、重复迁移、手动更新及卸载后重启。单独的加载失败用例使用模拟 CDP 页面。

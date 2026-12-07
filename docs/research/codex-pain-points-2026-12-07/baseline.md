# 官方能力与本项目基线

核验日期：2026-12-07（Asia/Shanghai）。本文件用于避免把已有功能当成新机会。代码基线：`f5a1b086`；这是静态核查，不等于安装后的功能验收。工作区原有的 `CONTEXT.md` 和 `web-articles/` 未作修改。

## 官方已有能力

| 能力 | 当前原生支持 | 增强产品真正需要补的部分 | 原始资料 |
| --- | --- | --- | --- |
| 聊天查找 | Search chats；可用时可匹配正文和分支名；Find in chat 在单个聊天内查找 | 损坏/离线记录检索、归属诊断、定位原始证据、导出与恢复结果可解释 | [官方命令说明](https://learn.chatgpt.com/docs/reference/commands#search-past-chats-and-find-in-a-chat) |
| 历史恢复 | CLI 有 resume/fork/export/recap；2026-11-06 CLI 0.167.0 说明修复切换供应商后的历史可见性，并可为无法恢复的聊天准备可编辑续聊提示 | 不把 CLI 修复等同 App 已修复；按安装版本、记录格式与本地/SSH归属识别差异 | [CLI命令](https://learn.chatgpt.com/docs/developer-commands)、[更新日志](https://learn.chatgpt.com/docs/changelog) |
| 压缩与记忆 | 自动压缩、手动 compact、memories；Hooks 有 PreCompact/PostCompact | 用户明确约束、决策及未完事项的可查记录；卡住时可带证据迁移；不能保证模型永不遗忘 | [CLI命令](https://learn.chatgpt.com/docs/developer-commands)、[Hooks](https://learn.chatgpt.com/docs/hooks) |
| 用量 | 官方设置里有 Usage & billing/Analytics；CLI status/usage；官方帮助页介绍模型与聊天用量 | 本地/API/自定义网关数据归因、异常消耗发生在哪一轮；账单实测和价格估算分别显示 | [官方用量说明](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan) |
| 持续执行 | CLI 有 goal；Stop hook 能要求继续；stop_hook_active 标识是否已经续执行 | 清楚展示未完成验收项、停止原因、限次续执行；等待用户/权限/预算时必须停 | [CLI命令](https://learn.chatgpt.com/docs/developer-commands)、[Hooks](https://learn.chatgpt.com/docs/hooks) |
| 并行开发 | 原生 worktree、Handoff、环境初始化、.worktreeinclude | 环境缺失诊断、分支/目录/聊天对应关系、冲突预警和合并前预览；不必重造工作区创建器 | [Worktrees](https://learn.chatgpt.com/docs/environments/git-worktrees) |
| 远控与通知 | 手机/其他桌面控制已连接主机，支持任务通知和审批；桌面支持 SSH 项目 | 用户现有的微信/飞书/钉钉渠道、连接故障定位与明确的主机身份 | [Remote connections](https://learn.chatgpt.com/docs/remote-connections) |
| 故障排查 | 官方建议先检查审批、终端与归档/筛选；可提供反馈和日志 | 把多处状态合成一个可执行的诊断结论，并优先给非破坏恢复路径 | [Troubleshooting](https://learn.chatgpt.com/docs/reference/troubleshooting) |

官方能力也会受版本、账户和灰度影响，资料页面不代表任意安装版本都已具备。CLI 0.174.0（2026-12-04）已有 Cloud 断线后补历史、保留草稿等修复；近期旧报告必须先做版本复核，不应一概视作尚未解决。

版本反证已进一步核对 GitHub 原始记录：[CLI 0.167.0 发布于2026-11-06](https://github.com/openai/codex/releases/tag/rust-v0.167.0)；[PR #58202](https://github.com/openai/codex/pull/58202) 于10月30日合并，保留跨供应商历史可见性，恢复失败时提供只读历史与未发送的续聊草稿。[PR #58404](https://github.com/openai/codex/pull/58404) 同日合并，修复失败响应或缺少usage时的上下文估计。两者都不能证明所有App历史问题、压缩遗忘或压缩死循环已解决。

## 仓库实际可复用的基础

| 已核查内容 | 位置 | 对选题的意义 |
| --- | --- | --- |
| 删除/撤销、Markdown导出、短ID、滚动位置、容量错误重试、历史轮次补载、索引检查 | [设置清单](../../../crates/codex-max-core/assets/enhancement-settings.json) | 这些不是从零新功能；优先补可解释性、可靠性和边界 |
| 会话数据查询、搜索、增量事件、订阅；create/fork/startTurn/steer/compact | [接口类型](../../../types/codex-plus-extensions.d.ts) | 上下文交接、状态时间线可以通过现成拓展服务做；发消息/压缩是写操作 |
| 页面、侧栏、消息装饰、命令、后台服务、管理器页面 | [拓展开发指南](../../../EXTENSIONS.md) | 适合先用独立拓展交付MVP，无须把一切堆进主App |
| Hook 分发/合并；PreCompact、PostCompact、Stop、Pre/PostModelRequest | [Hook实现](../../../crates/codex-max-core/src/extension_hooks.rs) | 可以观察模型请求、记检查点、做限次继续；模型请求钩子本身只观察，不能拦截计费 |
| 用量状态栏 v1.1.0：速度、首token、缓存命中、上下文和该轮最后一次调用用量 | [随附拓展清单](../../../assets/extensions/usage-statusline/codexpp.json) | 可扩展用量解释；最后一次调用不等于整轮、更不等于所有子Agent账单 |
| 只恢复有证据的消息投影、有备份、事务与并发保护 | [索引修复说明](../../session-index-repair.md) | 适合做“历史急救”，不能承诺恢复彻底删除的原文 |
| 当前窗口的历史分页补载，仅支持本地主窗口 | [历史补载说明](../../history-turn-recovery.md) | SSH、无窗口、接口不兼容必须明确显示未支持 |
| 轮次回退靠模型撤销后再截断历史，不是系统快照 | [回退说明](../../turn-rewind.md) | 后续更可靠的文件检查点应与现有回退区分；外部系统不能通用撤销 |
| 外部Agent排队/并发/取消/续聊已实现，但不同任务不会自动隔离工作目录 | [Agent协作说明](../../agent-collaboration.md) | 值得补worktree关联与同文件冲突提示，不必重写派发器 |
| 诊断日志与敏感字段脱敏 | [诊断日志](../../../crates/codex-max-core/src/diagnostic_log.rs)、[脱敏](../../../crates/codex-max-core/src/diagnostic_redaction.rs) | 故障报告复用现有基础，分享前预览 |
| 当前只随附 usage-statusline；最新提交删除社区市场/精选/发布 | [随附拓展实现](../../../crates/codex-max-core/src/bundled_extensions.rs) | 调研开源方案不意味着重建已删除的市场；可以先交付本地拓展 |

注意：`CONTEXT.md` 有“内存守护、缓存热度、趁热压缩、服务器面板”等术语，但本次在当前随附包和相关代码中未确认其完整实现，因此不能据此标成已交付。README与部分旧设计文档可能保留已移除的入口描述；实现与当前提交优先。

## 研究方法与执行记录

- 主会话实际模型从当前session最后一条turn_context核验为 `sub2api-dreamking-eu/gpt-6-astra`；source为 `vscode`，具备用户允许的派发资格。
- 以本机 `magpie-models.json` 核验模型与档位，V1派发并在各session核对实际模型。
- GitHub方案：`hub-linuxdo/gemini-4-argon` + `ultra`。
- 社区一手反馈：`workbuddys/cn:kimi-k3.1-pro` + `max`。
- GitHub issues：`workbuddys/cn:deepseek-v4.1-flash` + `max`。
- 三次派发均成功；没有使用非白名单子Agent，没有浏览器视觉验收。
- 三个研究任务已产出临时API/正文记录；主Agent收取并读取这些记录后，在最终Markdown尚未返回时结束子Agent，统一完成材料整合与核验。关闭时状态均为running；没有伪称子Agent已提交最终报告，也没有发生模型派发失败或替换到非白名单模型。
- 官方文档MCP读取changelog.md返回 `Failed to fetch https://learn.chatgpt.com/docs/changelog.md: 404 Not Found`，已用Exa页面与GitHub发布记录交叉核验。
- 当前模型的web.open不可用，原始错误：`magpie can only search the web for sub2api-dreamking-eu/gpt-6-astra: give web.run a search_query. Opening, clicking or finding in a page goes to the ChatGPT backend, for a ChatGPT account's model in magpie.` 已使用官方文档MCP和Exa读取，未反复重试。


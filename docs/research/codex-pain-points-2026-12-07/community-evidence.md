# 社区第一手反馈：24篇读到正文的帖子

范围2026-09-07—2026-12-07。LINUX DO 8篇、V2EX 8篇、OpenAI社区8篇。日期按首帖元数据或正文绝对日期核验，非抓取日期。通过agent-reach读取后保留摘要、来源和读取范围；没有以搜索摘要代替阅读全文。

公开页面所返回的评论范围不等于站点所有分页。本次不采集未核实的总票数；楼层数只在正文明确时记载。没有看图验收，不能把配图当已验证证据。

| 编号 | 首帖日期(UTC口径) | 来源 | 主题 / 界面 | 证据 | 痛点与边界 | 已读范围 |
| --- | --- | --- | --- | --- | --- | --- |
| o-branch | 2026-10-01 | [ChatGPT Desktop: branch selection missing when starting a new Codex chat - Codex / Bugs - OpenAI Developer Community ](https://community.openai.com/t/chatgpt-desktop-branch-selection-missing-when-starting-a-new-codex-chat/1402475) | 工作树UX / App/macOS | 强 | 版本26.928.31416新建聊天找不到分支选择，含操作步骤。 | 首帖及返回评论可读；与GitHub旧UX诉求关联，勿重复计人数 |
| l-wt | 2026-10-02 | [codex更新后的工作树不好用了 - 开发调优 - LINUX DO ](https://linux.do/t/topic/2978479) | 工作树UX / App | 中 | 升级后工作树基准分支不直观，用户需要反复向Agent说明。 | 首帖可读；属旧版本体验，当前官方文档有分支入口 |
| v-drift | 2026-10-07 | [感觉 codex 纯靠灌大量上下文来 reasoning ](https://www.v2ex.com/t/1246868) | 压缩/目标漂移 / Codex，界面不详 | 中 | 科研实验用户描述模型自行扩展方向后压缩，把推测当成用户需求。 | 首帖和评论可读；模型比较是主观体验 |
| v-steer | 2026-10-17 | [Codex / ChatGPT 有时真的很让人抓狂，任务途中我临时插入一个问题或者需求，然后就直接罢工 ](https://www.v2ex.com/t/1249579) | 任务持续性 / Codex/ChatGPT | 中 | 插话后停止原任务的反馈；多名评论者明确说自己正常。 | 首帖和评论可读；保留反例，非普遍故障 |
| o-ssh | 2026-10-22 | [Windows Codex Desktop: SSH remotes show connected, but remote conversations fail - Codex / Feature Requests - OpenAI Developer Community ](https://community.openai.com/t/windows-codex-desktop-ssh-remotes-show-connected-but-remote-conversations-fail/1408730) | 远端路由 / App/Windows/SSH | 强 | SSH认证和bootstrap成功但workspace routing discovery failed，含版本/日志。 | 原帖可读；HTTP状态未知，不认定证书或代理必然是根因 |
| o-wt | 2026-10-23 | [macOS Codex app: Worktree chat fails with ‘Cannot serialize value’ - Codex / Bugs - OpenAI Developer Community ](https://community.openai.com/t/macos-codex-app-worktree-chat-fails-with-cannot-serialize-value/1409069) | 工作树提交 / App/macOS | 强 | worktree新聊天序列化失败，旧聊天正常；6次报告复现，更新版尚未测试。 | 原帖可读；不能把Local临时可用当完整修复 |
| v-wsl | 2026-10-26 | [codex 好像不行了，一直 reconnecting... ](https://www.v2ex.com/t/1251892) | 网络 / Codex，界面不详 | 中 | 持续重连但网页可达；部分评论换代理恢复，另有用户一切正常。 | 文件名含wsl但正文没有确证WSL，不能误标 |
| v-sidebar | 2026-10-28 | [Codex 在搞什么玩意儿 ](https://www.v2ex.com/t/1252490) | 版本/界面 / App | 中 | 升级后侧栏/审批/用量展示变化；楼主完整重启后部分恢复，其他人仍有差异。 | 首帖和评论可读；不认定为官方回滚代码 |
| l-compaction | 2026-10-31 | [Codex最近是不是上下文自动压缩后的问题明显 ](https://linux.do/t/topic/3100456) | 压缩连续性 / App | 中 | 压缩后只回复规则、原任务未做；多个相似描述。评论中的代理/配置推测互有争议。 | 10楼可读；楼主说明未设置被怀疑的实验参数 |
| l-ssh | 2026-11-02 | [Codex Desktop SSH 直连与跳板机连接同一远程项目，聊天记录不互通，但远程 CLI 可查看全部会话，如何解决？ ](https://linux.do/t/topic/3112181) | 主机归属 / App/SSH | 中 | 同远程目录使用直连与跳板机入口时，桌面历史分开而远端CLI能看全部。 | 1楼可读；没有独立复现或解决结果 |
| o-budget | 2026-11-06 | [Codex allowance dropped from 100% to 33% in 20 minutes >>> unfinished task, unexplained consumption, compensation refused - Codex - OpenAI Developer Community ](https://community.openai.com/t/codex-allowance-dropped-from-100-to-33-in-20-minutes-unfinished-task-unexplained-consumption-compensation-refused/1413290) | 用量透明 / Codex/Pro100 | 中 | 用户称20分钟额度从100%到33%，反复压缩和读指令，支持方未确认因果。 | API日期11月6日UTC；正文显示本地Nov5，原始日期均保留 |
| l-provider | 2026-11-07 | [codex连接API为什么会话都没了 ](https://linux.do/t/topic/3137247) | 历史归属 / App/自定义供应商 | 中 | 官方转API后会话消失，转回可见；评论建议切换设置，但楼主称已开仍无效。 | 5楼可读；官方CLI修复不代表该App环境已修 |
| o-replay | 2026-11-08 | [Codex Desktop: Old Messages Replayed, Stalled Agents, and Inter-Chat Messaging Failures - ChatGPT / Bugs - OpenAI Developer Community ](https://community.openai.com/t/codex-desktop-old-messages-replayed-stalled-agents-and-inter-chat-messaging-failures/1414017) | 多聊天持续性 / App/Windows | 强 | 26.1103.32239多角色聊天出现旧回答重现、停工和跨聊天消息失败，带错误字符串。 | 原帖完整可读；压缩根因尚未确认，轮询改善来自用户自述 |
| l-mem | 2026-11-09 | [为啥 codex 的 app 系统占用如此之高，每次都开巨量的进程 - 开发调优 - LINUX DO ](https://linux.do/t/topic/3146331) | 资源占用 / App/CLI | 中 | App空闲资源占用高；也有人认为其他Agent同样高。评论推测MCP进程倍增，不能当已核实实现。 | 20楼可读；未检查图片或进程现场 |
| o-win | 2026-11-09 | [Codex desktop app hangs permanently on Windows 10 (main thread stuck in libuv IOCP) - ChatGPT / Bugs - OpenAI Developer Community ](https://community.openai.com/t/codex-desktop-app-hangs-permanently-on-windows-10-main-thread-stuck-in-libuv-iocp/1414358) | 窗口无响应 / App/Windows10 | 强 | 每次启动约25秒窗口挂起，同机CLI正常；提供dump线程与窗口线程关联。 | 原帖可读；未独立跑dump/截图或现场复现 |
| l-junction | 2026-11-10 | [服了，Codex 归档顺着软链接把另一个项目清空了 ](https://linux.do/t/topic/3152707) | 数据保护 / App/Windows | 中 | 归档worktree后junction目标内容丢失的自述；另有GitHub #49995包含复现，论坛本身未给完整日志。 | 10楼可读；本帖UTC日期11月10日，北京时间11月11日 |
| o-projects | 2026-11-10 | [All of my Codex projects just disappeared. countless HOURS of progress lost - Codex - OpenAI Developer Community ](https://community.openai.com/t/all-of-my-codex-projects-just-disappeared-countless-hours-of-progress-lost/1414809) | 项目/历史 / App/SSH | 中 | 项目消失；评论者通过重建临时入口恢复但楼主未恢复，支持方继续索要诊断。 | 首帖与回复可读；不能说所有人的文件都被删除或统一已恢复 |
| l-retry | 2026-11-12 | [佬们 codex今天新充pro，下发任务每一步都来一个正在重新连接1/5 这是咋回事呀 ](https://linux.do/t/topic/3159660) | 网络 / App | 中 | 每步先重连再继续；楼主称启用TUN后暂时缓解，支持网络路径诊断而非模型故障断言。 | 11楼可读；未独立验证配置方案 |
| v-budget | 2026-11-13 | [codex 实在是..重制卡也留不住用户了吧 ](https://www.v2ex.com/t/1256758) | 用量/速度 / App/订阅 | 中 | 用户报告半小时任务耗尽窗口，评论多诉求性价比和耗时。 | 首帖及多条评论可读；图片未验，比较额度金额不采信 |
| v-freeze | 2026-11-17 | [codex 卡死了 ](https://www.v2ex.com/t/1257595) | 性能 / App | 中 | 打开加载慢、卡顿；评论中会话数量、并发任务、防护软件等原因不同。 | 首帖和评论可读；不同现象不能合并同一根因 |
| v-drift-nov | 2026-11-28 | [最近的 Codex 是不是越来越容易失焦：没规划、丢上下文，越改越偏？ ](https://www.v2ex.com/t/1260636) | 目标漂移 / 未完全确定 | 中 | 缺整体规划、丢上下文、纠偏后越偏；有相似体感，无统一日志证据。 | 首帖和评论可读；不据此断言模型被降级 |
| l-budget | 2026-11-30 | [codex 更新后额度消耗怎么变的越来快了 - 开发调优 - LINUX DO ](https://linux.do/t/topic/3271421) | 用量 / App/订阅 | 中 | 用户报告短任务消耗明显增加；评论提到计费调整但本帖不能作为官方计费事实来源。 | 12楼内容可读；无独立账单核验 |
| o-slow | 2026-12-03 | [Codex Desktop responses sometimes take several minutes for simple prompts on Windows - Codex / Bugs - OpenAI Developer Community ](https://community.openai.com/t/codex-desktop-responses-sometimes-take-several-minutes-for-simple-prompts-on-windows/1424391) | 网络/启动慢 / App/Windows | 强 | 简单输入有10秒至7分钟差异，WebSocket连接日志；另有类似反馈和支持回复。 | 首帖及回复可读；进程活着不等于连接已就绪 |
| v-stop | 2026-12-04 | [最近 Codex 感觉有问题，总是做一半就停止 ](https://www.v2ex.com/t/1262144) | 任务持续性 / Codex/6.2-sol low | 中 | 只完成阶段性结论，需要反复继续；有人称goal有帮助，也有人goal仍漏项。 | 首帖和评论可读；支持有界验收清单，不支持无限续执行 |

## 反证与不能采信的结论

- V2EX插话停工帖有多名用户称正常，因此不把它表述成所有用户都会复现。
- LINUX DO重连帖楼主称改网络路径后缓解；说明有些症状可能出自网络配置。
- 项目消失帖中一人恢复、一人未恢复；不能把某一人的路径当通用修复。
- 额度、模型速度与模型质量的比较大多是体感或个案，没有控制任务、套餐、思考档位和时间；不据此给性能排名。
- 论坛关于服务端内部降级、模型替换、MCP进程倍数、额度政策的猜测未作为确定事实。
- Windows junction清理事故另用[#49995](https://github.com/openai/codex/issues/49995)交叉核查，但论坛与issue可能描述相关事件，不能当独立用户统计。

## Reddit边界

尝试读取[Major compaction regression](https://www.reddit.com/r/codex/comments/1wxzsma/major_compaction_regression/)时返回网络安全拦截页，已停止该渠道。搜索曾找到其他Reddit线索，但本次不计入完整证据、也不引用其投票数支持排序。没有登录、验证码操作或裸curl重试。

全部来源链接与日期可在[结构化记录](community-evidence.json)复查。

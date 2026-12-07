# Codex近三个月社区痛点与增强功能机会

**调研窗口：2026-09-07—2026-12-07；检索与GitHub指标快照：2026-12-07。**  
目标项目：本地 `codex-max`，源自 CodexPlusPlus，代码核查基线 `f5a1b086`。

交付规模：30条OpenAI仓库问题记录（其中1条明确标为ChatGPT Work相邻问题）、24篇论坛正文、6条Codex++上游问题，以及28个方案仓库的元数据（23个取得固定提交README证据）；17个仓库达到1,000 Star。它们不是独立用户或独立故障数量。

## 先给结论

建议把本项目定位为：**让Codex长任务可观察、出问题可恢复、消耗能解释的轻量增强器。**

第一批最值得做的是：**任务状态与故障诊断、历史急救、压缩交接**。随后补**用量解释、MCP与版本诊断、worktree关系与冲突提示**。这几个方向既有近期真实反馈，又能复用当前拓展、Hook、会话查询和恢复器。

不要把“所有功能都没有”作为前提。官方现在已有搜索、用量分析、远控、worktree、Hooks、记忆和持续目标；增强价值主要在这些能力之间的缺口和故障现场。社区帖子也不能证明整个产品普遍失效：本报告是机会筛选，不是故障率统计。

## 怎么看证据

- **强证据**：原帖有明确版本、操作步骤、日志或同机对照；能支持“该环境出现过”，不代表我们已独立复现。
- **中证据**：多名用户描述相近症状，但没有足够材料确认同一根因。
- **线索**：只有搜索摘要、主观评价或单一模糊报告；用于提出假设，不支撑具体修复承诺。
- **已关闭 ≠ 已修复**：duplicate、not_planned、合并修复、正式发布和用户复测必须分开。
- **Star ≠ 功能成熟度**：Star来自整个仓库，不代表Codex适配部分成熟；`pushed_at`也不是正式版发布日期。
- 同作者跨站转贴不当作独立复现，票数与评论数不直接相加成“受影响人数”。模型变差、限额太少和客户端BUG分开讨论。
- GitHub、LINUX DO、V2EX、OpenAI社区按正文核验；Reddit被拦截的内容只保留检索线索。没有登录、发帖、改外部配置或安装候选工具。

## 8类值得关注的痛点

| 顺位 | 用户实际遭遇 | 时间窗内代表证据 | 判断与增强机会 |
| --- | --- | --- | --- |
| 1 | **任务停了，不知道为什么，也不知道该点哪里** | [提问卡片消失 #43803](https://github.com/openai/codex/issues/43803)，9月8日，16反应/23评论；[等待审批但按钮和输入框消失 #48930](https://github.com/openai/codex/issues/48930)，9月28日；[做一半就停止](https://www.v2ex.com/t/1262144)，12月4日 | UI状态丢失有强证据；“不够主动”是另一类模型行为。做可查的状态时间线、待回答清单、原生审批入口与明确恢复动作，不能用无限“继续”混治 |
| 2 | **历史还在磁盘，界面却不显示，或重启后少了几轮** | [更新后近期历史回退 #44542](https://github.com/openai/codex/issues/44542)，9月10日；[WSL五个项目No chats #64716](https://github.com/openai/codex/issues/64716)，11月30日；[项目消失社区帖](https://community.openai.com/t/all-of-my-codex-projects-just-disappeared-countless-hours-of-progress-lost/1414809)，11月10日 | 记录、索引、主机归属和页面加载是不同故障层。已有修复器值得做成统一“历史急救”入口；先查、再只读导出、最后有证据地修复 |
| 3 | **自动压缩后忘了原任务，或者反复压缩接不上工作** | [压缩后只收到环境信息 #57608](https://github.com/openai/codex/issues/57608)，10月28日，closed/not_planned；[压缩后问题明显](https://linux.do/t/topic/3100456)，10月31日；[越改越偏](https://www.v2ex.com/t/1260636)，11月28日 | 有原始日志支持连续性失败，但不能据此确定服务端根因。做可编辑的目标/约束/决策/测试接力单，压缩前保存，失败时生成续聊草稿 |
| 4 | **额度突然耗完，缓存很多仍不知道钱花在哪** | [约5条用户消息触发69次模型请求 #46816](https://github.com/openai/codex/issues/46816)，9月20日；[用量提示消失 #57656](https://github.com/openai/codex/issues/57656)，10月28日，21反应/11评论；[额度争议帖 #58530](https://github.com/openai/codex/issues/58530)，10月31日，173反应/102评论 | 需求强，但“账单算错”尚未证实。做逐请求/逐轮/子任务归因及异常提醒；官方额度、API回执、价格估算分开。扩展不能提高官方额度 |
| 5 | **长会话慢、App卡顿、多进程占资源** | [长会话首token延迟对照 #52555](https://github.com/openai/codex/issues/52555)，10月9日；[renderer OOM #52431](https://github.com/openai/codex/issues/52431)，10月9日；[App资源占用帖](https://linux.do/t/topic/3146331)，11月9日 | 推理启动慢、UI卡顿、内存耗尽要分别诊断。先给性能观察、日志定位和交接到新聊天；不要承诺“清缓存”能修所有卡顿 |
| 6 | **分支/工作树关系难理解，多任务环境没准备好** | [恢复分支选择 #49532](https://github.com/openai/codex/issues/49532)，9月30日，101反应/64评论；[工作树操作变化](https://linux.do/t/topic/2978479)，10月2日；[worktree序列化失败](https://community.openai.com/t/macos-codex-app-worktree-chat-fails-with-cannot-serialize-value/1409069)，10月23日 | 分支选择旧问题已关闭，不列为必修缺失；机会是聊天→主机→目录→分支的可视关系、环境缺失检查和同目录冲突预警 |
| 7 | **SSH显示已连接但不能干活；Windows/WSL升级后路径失配** | [Windows重启后SSH不自动连接 #59931](https://github.com/openai/codex/issues/59931)，11月6日；[SSH连接但聊天失败](https://community.openai.com/t/windows-codex-desktop-ssh-remotes-show-connected-but-remote-conversations-fail/1408730)，10月22日；[#64716](https://github.com/openai/codex/issues/64716) | 做SSH、远端服务、模型网关、会话归属的分层检查；不能仅凭SSH成功显示整个服务健康，也不能默认重建连接/改库 |
| 8 | **MCP/Skill装了却不能用，不知道配置到底生效没有** | [工具schema预算导致工具消失 #44308](https://github.com/openai/codex/issues/44308)，9月9日；[OAuth启动但没有登录URL #57093](https://github.com/openai/codex/issues/57093)，10月26日；[AGENTS未进入上下文 #53873](https://github.com/openai/codex/issues/53873)，10月14日 | 适合做配置来源、工具发现、当前聊天暴露情况、Hook信任和版本矩阵。全局硬编码旧限制可能失效，诊断应以当前能力为准 |

上面的数字是API快照，不是独立用户数。#52555报告的是2.924秒与42.330秒的同用户对照，不能宣传为“Codex普遍慢14.5倍”；#46816报告的输入token包含大量缓存，也不能直接当作全价账单。

**低票数也可能是高风险**：[10月1日 #49995](https://github.com/openai/codex/issues/49995)记录Windows自动清理worktree跨junction删除外部Git元数据，包含受控合成复现；[11月10日论坛反馈](https://linux.do/t/topic/3152707)描述相近事故。应把清理前路径检查、外部链接识别和可查备份作为保护条件，不按票数忽略；本次未复现，也不能断言最新版本仍有同一缺陷。

完整逐条记录见 [GitHub问题证据](github-issues.md)、[论坛证据](community-evidence.md)。

## 哪些已经有原生方案，哪些不能靠增强器解决

1. **切供应商后历史不见**：CLI 0.167.0已有修复与只读恢复入口，见[发布记录](https://github.com/openai/codex/releases/tag/rust-v0.167.0)和[PR #58202](https://github.com/openai/codex/pull/58202)。App、WSL和不同存储路径仍要独立核查，不能混为同一问题。
2. **分支选择缺失**：高热度[#49532](https://github.com/openai/codex/issues/49532)已关闭；当前[官方worktree文档](https://learn.chatgpt.com/docs/environments/git-worktrees)写明分支选择、Create branch here、Handoff和.worktreeinclude。应补解释和预检，先核实目标版本再补按钮。
3. **聊天搜索、远控、通知、用量**：官方已提供，[基线对照](baseline.md)列出原始文档。简单复制面板很容易被原生更新覆盖。
4. **模型能力退化、服务端容量与订阅政策**：只能缓解、观测和帮助用户选择工作方式，不能靠桌面注入根治。对“降智”“偷额度”等说法不作事实认定。
5. **自动继续**：[Stop hook](https://learn.chatgpt.com/docs/hooks)已能要求继续，但必须受用户停止、待回答、审批和预算约束。默认无限循环会把“任务没完成”变成“任务没完成还一直烧额度”。
6. **所有操作一键撤销**：现有轮次回退不是系统快照，文件以外的数据库/外部服务操作不能通用还原，见[当前实现边界](../../turn-rewind.md)。

## GitHub高Star方案：17个候选

“高Star”在本次定义为至少1,000。以下为2026-12-07 API快照；方案可以早于研究窗口建立。许可证以实际相关目录为准，不能仅凭API顶层标签决定复制代码。

| 仓库 | Star | 与Codex的关系 / 解决什么 | 借鉴建议与限制 |
| --- | ---: | --- | --- |
| [cc-switch](https://github.com/farion1231/cc-switch) | 159,535 | 直接支持Codex；配置、MCP/Skills、会话等多工具管理 | 借鉴状态和配置诊断。MIT；当前项目已明确不接管供应商/登录，避免重新扩成同类大全 |
| [RTK](https://github.com/rtk-ai/rtk) | 88,983 | 有Codex Hook适配；压缩命令输出 | 借鉴可恢复原输出及节省统计；命令输出缩减比例不等于账单降幅。CLI Apache-2.0，engine为BUSL-1.1，不能整体按Apache复用 |
| [Context7](https://github.com/upstash/context7) | 66,004 | 通用MCP，可接Codex；提供当前库文档 | 解决过时API知识，不能解决会话压缩遗忘。MIT；优先接入现成服务 |
| [oh-my-codex](https://github.com/Yeachan-Heo/oh-my-codex) | 33,904 | Codex CLI工作流、团队协作、Hooks/HUD | 借鉴状态与有界执行流程。MIT；README将macOS/Linux CLI作为主路径，原生Windows和App不是默认体验 |
| [CodexPlusPlus上游](https://github.com/BigPizzaV3/CodexPlusPlus) | 33,550 | 直接桌面增强；本项目来源 | 比较已有实现与精简决定，别再重复移植。AGPL-3.0；上游用户反馈也要纳入设计 |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | 28,925 | 支持Codex的任务看板、隔离工作区和审阅 | Apache-2.0。[官方公告](https://www.vibekanban.com/blog/shutdown)说明公司关闭、远程服务退场，开源社区及本地工作区继续；适合借鉴设计，不能把旧托管服务当稳定依赖 |
| [Happy](https://github.com/slopus/happy) | 24,997 | 直接包装Codex/Claude等；远控与跨设备 | 借鉴远程状态/通知和连接恢复；MIT。它是另一客户端，不是可直接塞进本项目的UI拓展 |
| [CodexBar](https://github.com/steipete/CodexBar) | 23,615 | 直接支持Codex；额度/重置/消耗展示 | 用量提醒最值得参考的成熟界面之一；MIT。关注数据来源和平台差异，不重做用户已有网关 |
| [opcode](https://github.com/winfunc/opcode) | 22,488 | README主要面向Claude Code | 只借鉴会话/检查点UI，**不是已验证的Codex方案**；AGPL-3.0 |
| [ccusage](https://github.com/ccusage/ccusage) | 19,766 | 明确支持Codex；本地token与成本报告 | MIT。研究逐日、逐会话聚合与报告；复用当前usage数据层，避免重复守护进程 |
| [Paradev（原Superset）](https://github.com/ParadevAI/Paradev) | 17,211 | 支持Codex及其他CLI；并行工作区、审阅 | 借鉴工作区生命周期和结果审阅；MIT。采用当前名称，不和Apache Superset混淆 |
| [Entire CLI](https://github.com/entireio/cli) | 5,391 | 文档明确支持Codex；会话和Git检查点关联 | 借鉴代码改动与会话证据关联；MIT。README说明transcript可随Git远端推送，不能无提示引入上传行为 |
| [Agent of Empires](https://github.com/agent-of-empires/agent-of-empires) | 5,279 | 支持Codex CLI；多会话、worktree、TUI/Web管理 | 借鉴会话状态与隔离目录；MIT。各Agent能力不等同，Codex深层集成需逐项验 |
| [CodexMonitor](https://github.com/Dimillian/CodexMonitor) | 4,386 | 直接面向Codex app-server；Tauri、多工作区、远端daemon | 技术结构贴近本项目，适合作协议/UI参考；MIT。API显示最后push为3月26日，当前协议兼容性需另验 |
| [Happier](https://github.com/happier-dev/happier) | 2,607 | 支持Codex的多端客户端与编排 | 借鉴连接/审批/加密交接；MIT。与Happy分别核查，不当作同一项目或同一成熟度 |
| [agent-deck](https://github.com/asheshgoplani/agent-deck) | 1,366 | 多Agent终端会话管理，含Codex | 借鉴任务切换和状态提醒；MIT。不是原生Codex App插件 |
| [coding_agent_session_search / cass](https://github.com/Dicklesworthstone/coding_agent_session_search) | 1,331 | 支持Codex历史索引、检索与导出 | 借鉴增量索引、原始记录定位与只读doctor；许可证带额外rider，API为NOASSERTION，不能视为普通MIT |

高相关但不足1,000 Star的项目，如agent-sessions、codexmate、codex-usage-tracker、codex-session-export，放在[方案附表](github-solutions.md)，不混进“高Star”榜单。

**若只挑5个先读代码**：CodexBar、ccusage、oh-my-codex、Entire CLI、Paradev。对应额度、归因、任务流程、检查点、并行工作区。CodexMonitor可作协议参考；RTK与cass先核对具体代码目录的许可证；Vibe Kanban主要当设计参考。

## 对本项目的开发顺序

这是产品判断，综合数据损失后果、跨来源证据、现有代码可复用程度和上游已提供能力；不是用票数计算出来的市场份额或精确ROI。

| 阶段 | 做什么 | 为什么先做 / 最小交付 | 相对规模 |
| --- | --- | --- | --- |
| 第一批 A | **任务状态与故障诊断** | 待回答/审批/压缩/工具运行/断连分别可见；有证据的下一步，不自动乱续 | 中 |
| 第一批 B | **历史急救** | 现有修复器统一入口，先诊断与只读导出，再给备份和修复结果；明确本地/SSH边界 | 中 |
| 第一批 C | **压缩接力单** | 目标、约束、进度、文件和最新测试可查；压缩失败时有续聊草稿 | 中 |
| 第二批 A | **用量解释** | 从状态栏扩成每轮请求时间线，能看重试、缓存和子任务；不冒充账单 | 中到大 |
| 第二批 B | **MCP / 版本 / SSH诊断** | 显示“配置存在→发现工具→当前聊天能用”的链条和断点 | 中到大 |
| 第二批 C | **worktree关系与冲突提示** | 沿用现有协作，显示任务/目录/分支/环境对应；先预警，不自动合并 | 中 |
| 后续验证 | **更强文件检查点、进程性能观察** | 有价值但边界复杂，先小范围试验；不能自动杀进程或回滚外部系统 | 大 / 中 |

每个方向的接口、缺口、测试场景和不可承诺的边界已拆在 [最小版本与验收](implementation-options.md)。建议以本地拓展先验证，不为这次调研重建已删除的市场/精选/发布系统。

衡量是否真的解决问题，可以用这些指标：用户从故障发生到知道下一步的时间；有源记录时的恢复成功率与重复写入数；续聊后关键约束保留数；用量无法归因占比；同目录并发冲突数；增强开关开启前后的空闲CPU/内存与输入延迟。没有基线前不设营销百分比。

## 一个不能忽视的反证：增强器本身也可能让体验更差

CodexPlusPlus上游近期有输入卡顿、主题隐藏整个聊天区、Windows启动回归和功能膨胀抱怨。[#2266](https://github.com/BigPizzaV3/CodexPlusPlus/issues/2266)、[#2323](https://github.com/BigPizzaV3/CodexPlusPlus/issues/2323)、[#2700](https://github.com/BigPizzaV3/CodexPlusPlus/issues/2700)、[#2633](https://github.com/BigPizzaV3/CodexPlusPlus/issues/2633)。

所以每项增强都应满足：**可独立停用、接口不兼容时退出、少扫描历史、不挡原生启动、恢复操作有证据和备份**。这比继续堆可见按钮更能建立长期使用价值。具体案例和修复状态见 [上游教训](upstream-lessons.md)。

## 文件导航与边界

- [GitHub问题证据](github-issues.md) / [结构化记录](github-issues.json)
- [论坛证据](community-evidence.md)
- [论坛来源与日期记录](community-evidence.json)
- [GitHub方案详细对照](github-solutions.md) / [仓库API快照](github-repositories.json)
- [官方能力与当前代码基线](baseline.md)
- [功能最小版本与验收](implementation-options.md)
- [增强器上游教训](upstream-lessons.md) / [上游问题快照](upstream-issues.json)

这是公开资料调研、API核验与静态代码映射；没有运行第三方方案、复现所有社区BUG或验证各功能在最新App上的兼容性。研究窗口内的反馈包括后来关闭/修复的案例，均应按状态说明使用。未修改产品代码。


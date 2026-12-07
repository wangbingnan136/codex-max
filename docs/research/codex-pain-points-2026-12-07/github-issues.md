# GitHub问题证据：30条时间窗内记录

核验日期2026-12-07；30条均按created_at落在2026-09-07至2026-12-07。29条为Codex及相邻执行路径，另1条明确属于ChatGPT Work的指令镜像问题（#51505），不可混算核心Codex故障。记录来自GitHub REST API，原始字段与状态评论见 [JSON](github-issues.json)。

证据强指首帖有版本/复现/日志/对照，不等于本调研独立复现。Open只表示未关闭；completed也不证明已正式发布；duplicate/not_planned尤其不能视为已修。反应数是全部表情，不全是赞同。

| # / 原帖 | 创建日期 | 界面 | 状态 | 反应 / 评论 | 证据 | 结论边界 |
| --- | --- | --- | --- | --- | --- | --- |
| [#44542 Codex desktop chat history repeatedly rolls back and recent messages disappear after app update ](https://github.com/openai/codex/issues/44542) | 2026-09-10 | App/Windows | open | 7 / 4 | 强 | 近期消息重复回退，文件修改仍在；源记录与界面需分开核对 |
| [#44035 [Windows App 26.901.6511.0] Recent chat history disappears; read_thread stays stale while rollout retains newer messages ](https://github.com/openai/codex/issues/44035) | 2026-09-09 | App/Windows | closed/duplicate | 5 / 12 | 强 | rollout较新而read_thread旧；duplicate关闭不能当已修复 |
| [#64716 [Windows][WSL] Five existing projects show "No chats" after Desktop storage-path split; history recovered by sqlite_home override Codex app version ](https://github.com/openai/codex/issues/64716) | 2026-11-30 | App/Windows/WSL | open | 0 / 4 | 强 | 历史与当前SQLite路径不同，私有副本恢复有记录；共享override不是通用修复 |
| [#64838 Codex desktop fails to create or resume conversations: elastic token budget mismatch (126000 vs 128000) ](https://github.com/openai/codex/issues/64838) | 2026-12-01 | App | closed/completed | 26 / 51 | 强 | 126000/128000配置预算回归；后续用户报告上游恢复后旧workaround反而报130000，必须有撤销路径 |
| [#50063 ChatGPT desktop 26.928: opening one long local chat repeatedly pegs renderer CPU and freezes the UI ](https://github.com/openai/codex/issues/50063) | 2026-10-01 | App/macOS | open | 2 / 2 | 强 | 长聊天打开时分页响应密集、renderer占满核心；不等于模型推理慢 |
| [#52431 [Linux Desktop][26.1002.52244] Renderer V8 OOM around 3.3 GB with long-context chats, followed by @parcel/watcher abort ](https://github.com/openai/codex/issues/52431) | 2026-10-09 | App/Linux | open | 2 / 1 | 强 | 旧构建有V8 OOM与watcher异常；更新后尚未复测，不能证明现版本仍存在 |
| [#52555 Severe performance degradation in long-running Codex chats (14.5x slower, unaffected by compaction) ](https://github.com/openai/codex/issues/52555) | 2026-10-09 | App/Windows | open | 7 / 2 | 强 | 同一无工具提示的TTFT对照2.924s/42.330s；仅此环境，不作普遍倍率 |
| [#53309 Historical reasoning double-counted in 0.162.0-alpha.17.2, causing premature auto-compaction ](https://github.com/openai/codex/issues/53309) | 2026-10-12 | CLI/App | closed/completed | 8 / 16 | 强 | 历史推理重复计数导致提早压缩；closed/completed，需核对目标版本 |
| [#57608 Automatic compaction loses active task: continuation receives environment-only user context despite preserved rollout ](https://github.com/openai/codex/issues/57608) | 2026-10-28 | CLI/IDE来源会话 | closed/not_planned | 5 / 17 | 强 | 压缩后replacement_history无实质任务；源rollout仍在；not_planned不是已修 |
| [#45472 [Windows][Codex App][Work] Remote context compaction fails at ~84% with "idle timeout waiting for SSE" even when Responses WebSocket is healthy ](https://github.com/openai/codex/issues/45472) | 2026-09-14 | App/Windows/Work | open/reopened | 4 / 5 | 强 | 远程压缩SSE idle timeout，即便Responses WebSocket健康；Work相邻路径，不概括全部Codex |
| [#46816 Codex Desktop consumes entire 5-hour allowance in ~20 min — 6.4M input tokens / 69 model requests from ~5 user messages ](https://github.com/openai/codex/issues/46816) | 2026-09-20 | App/macOS | open | 4 / 2 | 强 | 5条用户输入触发69模型请求，输入640万多数缓存；账单错误未证实 |
| [#47615 Codex VS Code extension: `/status` shows `Rate limit: Unavailable` while CLI shows limits ](https://github.com/openai/codex/issues/47615) | 2026-09-23 | IDE/CLI | open | 14 / 2 | 强 | 同账户IDE额度Unavailable但CLI可见；支持表面差异诊断 |
| [#57656 Usage limit indicator disappeared from the sidebar after updating Codex App ](https://github.com/openai/codex/issues/57656) | 2026-10-28 | App | open | 21 / 11 | 中 | 升级后侧栏用量消失，21反应11评论；不代表官方完全没有用量界面 |
| [#58530 December 2026 usage limits: preserve access to ChatGPT High and Codex/Work on Plus ](https://github.com/openai/codex/issues/58530) | 2026-10-31 | 跨界面 | open | 173 / 102 | 中 | 高互动额度诉求；扩展不能改变订阅政策，不能据此判定BUG |
| [#59931 Windows Desktop does not auto-connect an enabled SSH host after restart ](https://github.com/openai/codex/issues/59931) | 2026-11-06 | App/Windows | open | 8 / 14 | 强 | 保存自动连接但启动未连接，手动切换恢复；不是已证明的认证失败 |
| [#49731 Windows app with "Run agent in WSL": every command fails with "Failed to create unified exec process: No such file or directory" (arg0 helper dir deleted by Windows exec-server) ](https://github.com/openai/codex/issues/49731) | 2026-09-30 | App/WSL | closed/completed | 27 / 47 | 强 | 缺失sandbox helper导致命令不能启动；关闭后仍有用户续报，不能一概已修 |
| [#57026 [IDE/Remote-SSH] 30s renderer_ready_timeout: quadratic preload scan + 3,203 eager assets; measured failures after mitigation ](https://github.com/openai/codex/issues/57026) | 2026-10-26 | IDE/Remote-SSH | closed/duplicate | 5 / 11 | 强 | renderer_ready_timeout及预加载测量；duplicate状态 |
| [#49532 Put the Branch selection BACK in codex app ](https://github.com/openai/codex/issues/49532) | 2026-09-30 | App | closed/completed | 101 / 64 | 中 | 分支选择撤下引发高互动；已关闭且当前官方文档有选择入口 |
| [#48367 [Windows][26.924.20706] Archive fails before the thread/archive RPC with "Could not determine the account for worktree cleanup." when no ChatGPT account is signed in (custom provider) ](https://github.com/openai/codex/issues/48367) | 2026-09-26 | App/Windows/自定义供应商 | open | 14 / 20 | 强 | 未登录ChatGPT时归档在RPC前失败；可用性与认证前提需明确 |
| [#48930 [macOS Desktop 26.917.71314] Thread stuck waitingOnApproval with approval controls and composer missing ](https://github.com/openai/codex/issues/48930) | 2026-09-28 | App/macOS | open | 1 / 12 | 强 | waitingOnApproval但无按钮/输入框；具体待批请求身份尚未知，不能自动批准 |
| [#43803 request_user_input_async question card is auto-dismissed when the turn's final message renders, leaving the question unanswerable ](https://github.com/openai/codex/issues/43803) | 2026-09-08 | App/macOS | open | 16 / 23 | 强 | final出现后提问卡片消失，报告3/3；日志仍有问题内容 |
| [#44781 [Codex Desktop] Editing and resending a queued message triggers "App-server queued follow-up no longer exists" ](https://github.com/openai/codex/issues/44781) | 2026-09-11 | App | closed/completed | 54 / 49 | 强 | 编辑重发后queue id不再存在；有已发送但UI报错的评论，盲目重试可能重复 |
| [#47865 CLI: Approval prompt blocks chat scrolling and Ctrl+T transcript access ](https://github.com/openai/codex/issues/47865) | 2026-09-24 | CLI | closed/duplicate | 13 / 8 | 中 | 审批挡住滚动与transcript查看；duplicate关闭 |
| [#53873 [Linux][Dots] Global AGENTS.md absent from fresh task startup context while CLI loads it ](https://github.com/openai/codex/issues/53873) | 2026-10-14 | Linux/Dots与CLI对照 | open | 1 / 1 | 强 | dot创建任务未携带全局AGENTS，CLI有；不是所有启动路径都受影响 |
| [#51505 [macOS / ChatGPT Work] Agent follows outdated local Project instructions after web update ](https://github.com/openai/codex/issues/51505) | 2026-10-06 | ChatGPT Work，相邻非核心 | open | 2 / 0 | 强 | 网页改Project指令但本地镜像旧；只作相邻机制提示，不算原生Codex独立复现 |
| [#44308 Agent Plugin MCP tools are silently hidden after the global schema budget is exhausted ](https://github.com/openai/codex/issues/44308) | 2026-09-09 | App | open | 14 / 5 | 强 | MCP初始化成功但部分工具未进入模型清单；报告版本有schema预算，当前限额另验 |
| [#57093 Desktop: MCP sign-in never surfaces for plugin servers; skill dependency install starts OAuth but never shows the URL ](https://github.com/openai/codex/issues/57093) | 2026-10-26 | App/macOS | open | 14 / 5 | 强 | 依赖安装启动OAuth但URL未显示；需要区分配置成功与认证成功 |
| [#55488 [CLI 0.163.0][macOS] Resuming a thread in a new process re-appends the full skills listing (remote-curated plugin skills missing on resume) ](https://github.com/openai/codex/issues/55488) | 2026-10-20 | CLI/app-server | open | 0 / 1 | 强 | 新进程resume缺远程curated skills并重复附全量列表；约22k字符是报告值 |
| [#52266 [Codex Cloud] does not discover project/repository skills from .agents/skills as documented ](https://github.com/openai/codex/issues/52266) | 2026-10-08 | Cloud | open | 7 / 4 | 强 | 仓库存在可读skill但自动发现清单空；桌面增强只能诊断/交接，不能保证修云端 |
| [#49995 Windows: automatic worktree cleanup deletes external repository .git through directory junction ](https://github.com/openai/codex/issues/49995) | 2026-10-01 | App/Windows | open | 0 / 0 | 强 | 自动清理遍历junction，外部Git元数据被删；有合成复现，不能推断用户禁用清理被忽略 |

## 如何使用这些记录

- #43803、#48930支持待回答/审批状态持久可查；不支持自动代用户审批。
- #44542、#44035、#64716支持历史分层诊断；恢复路径必须按本机/远端、库位置和版本核验。
- #53309、#57608、#45472是计数、连续性、网络三个不同压缩问题；不能共用一个所谓万能补丁。
- #64838是临时修补必须可撤销的反例：上游恢复后旧补丁可能成为新错误。
- #49995支持清理前的junction/reparse-point检查与文件保护；不建议新增自动清理，不在真实数据上复现。
- #49532的高互动是UX需求信号，但当前原生文档已恢复分支选择描述，应先验版本。
- #58530是政策与性价比诉求；桌面功能无法承诺解决额度本身。

API热度可能继续变化，评论可能包含同一用户反复更新或跨站转帖。没有全量统计、独立用户去重或完整Discussions普查。

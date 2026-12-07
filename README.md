# codex-max

给 OpenAI Codex 桌面应用用的精简增强器：一个小管理器窗口 + 注入到 Codex 里的少量增强。

由 [Codex++](https://github.com/BigPizzaV3/CodexPlusPlus)（AGPL-3.0）精简而来。供应商、模型和登录都不归这里管：
codex-max 不写 `~/.codex/config.toml` 和 `auth.json`，Codex 用你自己（例如 magpie）配好的配置。

## 保留的功能

管理器窗口：

- 启动 / 停止 / 重启并挂载 Codex，开机自启、自动接管官方 Codex、额外启动参数
- 启动急救：增强总开关、本地拓展总开关、下次启动跳过拓展
- 万物皆拓展：精选、社区、本地、我发布的、发布到 GitHub、在对话里造拓展（MCP）
- Codex 插件：浏览、安装、更新官方插件目录
- 微信连接、远程控制（含钉钉 / 飞书通知）
- 设置：通用、配置文件导入导出、版本与更新、日志与诊断、关于、Codex 设置、缓存清理、Agent 协作
- 服务器：Codex 保存的 SSH 主机的在线状态、GPU、内存、磁盘；单向同步 Skill；删除不再用的服务器（文件进废纸篓）
- ⌘K 命令面板

Codex 里面：

- codex-max 设置页、任务面板
- [用量统计与插件侧栏](docs/usage-and-plugin-panels.md)：查看 Token 趋势、缓存、请求与单价估算；在右侧查看并使用官方、自定义已安装插件
- 会话：删除与撤销、Markdown 导出、会话行按钮、轮次回退、旁支保存、历史轮次补载与会话索引修复、
  切换对话保留位置、对话居中宽度、会话 ID 角标、模型繁忙自动重试、启动画面卡死自救、微信会话同步
- 随附拓展：用量状态栏（含缓存热度与趁热压缩）、内存守护、后续建议、配色主题
- [SSH 连接守护](docs/ssh-connection-guard.md)：同一远程主机连续 3 次连接失败后暂停自动连接，可在原生 SSH 设置中手动恢复
- `window.codexPlus` 拓展接口，见 [EXTENSIONS.md](EXTENSIONS.md)

## 开发

```bash
cd apps/codex-max-manager
npm ci
npm run vite:build
cd ../..
cargo build --release -p codex-max-manager
node scripts/relaunch-local.mjs   # 构建、替换 dist/local-build/codex-max.app 并启动
```

测试：

```bash
cd apps/codex-max-manager && npx tsc --noEmit -p tsconfig.json && npm test
cargo test --workspace
```

改了 `assets/inject/renderer-inject/*.js` 分片后，运行 `node scripts/assemble-renderer-inject.mjs` 重新生成注入产物。

## 许可

AGPL-3.0-only，见 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

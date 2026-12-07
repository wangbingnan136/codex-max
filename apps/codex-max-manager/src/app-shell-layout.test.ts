/** 外壳布局：一条侧栏（网关 / Agent / 工具），⌘K 面板，右下角提示卡。直接扫源码，防止结构被无意改回。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { appDeclarationSource, readAppSource } from "./app-source.test-helper.ts";

// 源码契约与 checkout 行尾无关，统一后仍保留全部结构与空白断言。
function readSource(path: string) {
  return readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
}

const text = readAppSource();
const styles = readSource("./styles.css");
const app = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function functionSource(name: string) {
  const declaration = app.statements.find(
    (statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === name,
  );
  assert.ok(declaration, `${name} should exist`);
  return declaration.getText(app);
}

test("只保留一条侧栏，旧的图标栏和 Agent 子侧栏都已移除", () => {
  assert.doesNotMatch(text, /function ApplicationRail|function ToolSwitcher|className="sidebar"|className="app-rail"/);
  assert.match(functionSource("App"), /<AppSidebar\b/);
  assert.match(styles, /\.shell \{\n  grid-template-columns: 220px minmax\(0, 1fr\);/);
  assert.doesNotMatch(styles, /\.app-rail\b|\.tool-chip\b|\.rail-brand\b/);
});

test("侧栏没有本地服务入口；Agent 点名字回到上次看的页面，没有就到各自的落脚页", () => {
  const sidebar = functionSource("AppSidebar");
  assert.doesNotMatch(sidebar, /className=\{`cx-side-card[^`]*`\} data-tour="hub"/);
  // 主侧栏没有本地服务（原聚合网关）一组。
  assert.doesNotMatch(sidebar, /data-group="gateway"|const gatewayEntries/);
  // 供应商与本地服务已移除：侧栏没有「本地服务」入口，也不读网关数据。
  assert.doesNotMatch(sidebar, /localService|useGatewayPayload|gatewayInUse/);
  assert.doesNotMatch(sidebar, /aria-label=\{t\("接入 Agent"\)\}/);
  assert.match(text, /const agentHomeRoute: Record<string, Route> = \{\s*codex: "userScripts",?\s*\}/);
  assert.match(text, /const agentEntryRoute = \(toolId: ToolId\) => agentTarget\(agentRoutes\(toolId\), lastAgentRoute\.get\(toolId\), agentHomeRoute\[toolId\] \?\? "userScripts"\)/);
  assert.match(functionSource("App"), /onOpenAgent=\{\(toolId, destination\) => void switchTool\(toolId, destination \?\? agentEntryRoute\(toolId\)\)\}/);
  assert.match(functionSource("App"), /if \(!globalNavigationRoutes\.includes\(route\)\) lastAgentRoute\.set\(activeTool, route\);/);
});

test("Agent 一行一个始终可见（与设计图一致）；点开 Agent 后它的全部页面都在内容区顶部的页签里", () => {
  const sidebar = functionSource("AppSidebar");
  // 在网关、全局管理、工具这些通用页面时 Agent 行不显示选中，侧栏同一时间只有一个选中项。
  assert.match(sidebar, /const current = tool\.id === activeTool && !onGlobalPage;/);
  assert.match(sidebar, /className=\{`cx-side-item \$\{current \? "active" : ""\} \$\{expanded && agentTabGroups/);
  // 当前 Agent 的页面缩进列在侧栏里它那一行下面，不再是内容区顶部的胶囊。
  assert.match(sidebar, /className="cx-side-subnav" role="group" aria-label=\{t\("Agent 页面"\)\}/);
  // 每个 Agent 的页面列表都挂着，收起的高度为 0（切换时才有高度过渡），不可聚焦。
  assert.match(sidebar, /\{\(\(\) => \{\n\s*const pages = agentTabGroups\(navigationSections, routeTool, tool\.id\)/);
  assert.match(sidebar, /<div className="cx-side-subnav-wrap" data-open=\{expanded\} inert=\{!expanded\}>/);
  // #2913：再点当前 Agent 收起 / 展开它的页面列表，不跳页；切到别的 Agent 时重新展开。
  assert.match(sidebar, /const expanded = current && collapsedAgent !== tool\.id;/);
  assert.match(sidebar, /if \(current\) \{\n\s*setCollapsedAgent\(\(value\) => \(value === tool\.id \? null : tool\.id\)\);\n\s*return;/);
  assert.match(sidebar, /aria-expanded=\{current \? expanded : undefined\}/);
  // 接入方式的状态点随本地服务一起移除。
  assert.doesNotMatch(sidebar, /const access =|side-dot" data-tone=\{access/);
  // Codex 行有播放 / 停止。
  assert.match(sidebar, /\{tool\.id === "codex" && tool\.switchable \? \(\(\) => \{/);
  assert.match(sidebar, /const label = unattached \? t\("重启并挂载"\) : codexRun\.running \? t\("停止 Codex"\) : t\("启动 Codex"\);/);
  assert.match(sidebar, /aria-label=\{label\}/);
  assert.match(sidebar, /onClick=\{unattached \? codexRun\.onRestart : codexRun\.running \? codexRun\.onStop : codexRun\.onStart\}/);
  assert.doesNotMatch(sidebar, /claudeRun|claude-desktop/);
  // 主动停止写 user_stopped，崩溃检测不把它当成意外停止。
  assert.match(text, /const stoppedByUser = result\.latest_launch\?\.phase === "user_stopped";/);
  const lib = readSource("../src-tauri/src/lib.rs");
  assert.match(lib, /commands::stop_codex_plus,/);
  // 侧栏里当前 Agent 下面缩进列出它的页面（连接与供应商 / 增强 / 皮肤 / 插件市场 / 微信 / 多开），按页面的 tool 归属过滤。
  assert.match(sidebar, /const pages = agentTabGroups\(navigationSections, routeTool, tool\.id\)\.flatMap\(\(entry\) => entry\.routes\);\n\s*if \(pages\.length < 2\) return null;/);
  // Agent 没有概览页；Codex 的页面只有一组，万物皆拓展排第一；Codex 设置（启动参数、维护）在设置模式里。
  const sections = text.slice(text.indexOf("const navigationSections"), text.indexOf("const globalNavigationRoutes"));
  assert.match(sections, /\{ id: "enhance", routes: \["userScripts", "pluginMarket", "weixin", "remoteControl", "enhance"\] \}/);
  assert.doesNotMatch(text, /id: "overview"/);
  assert.doesNotMatch(sections, /"agentSettings"|"relayEnvironment"/);
  assert.match(text, /const settingsModeRoutes = new Set<Route>\(\["settings", "agentSettings", "agentCache", "agentCollaboration", "servers"\]\);/);
  assert.doesNotMatch(text, /key: "codexConnection"|key: "legacyProxy"|key: "legacyRelay"/);
  assert.doesNotMatch(text, /id: "relay"|id: "multiLaunch"/);
  // 内容区顶部不再画 Agent 页签。
  assert.doesNotMatch(functionSource("App"), /<AgentPageTabs\b/);
});

test("⌘K 打开命令面板", () => {
  const entry = functionSource("App");
  assert.match(entry, /event\.key\.toLowerCase\(\) === "k"/);
  assert.match(entry, /<CommandPalette commands=\{paletteCommands\}/);
});

test("启动 Codex 一眼可见：Codex 页面顶栏最右侧一个主按钮，侧栏播放键常显，都复用 launch / restart（#2744 / #2745）", () => {
  const entry = functionSource("App");
  const button = readSource("./CodexLaunchButton.tsx");
  // 一份状态喂给顶栏、侧栏：运行中是「重启 Codex」，没找到 Codex 时置灰并说明原因。
  assert.match(entry, /const codexLaunch: CodexLaunchState = \{\n\s*running: codexAppRunning,\n\s*busy: launchPending,/);
  assert.match(entry, /overview\?\.codex_app\?\.status === "missing"\n\s*\? t\("没有找到 Codex 应用，请先安装 Codex"\)/);
  assert.match(entry, /onLaunch: \(\) => void actions\.launch\(\),\n\s*onRestart: \(\) => void actions\.restart\(\),/);
  // ⌘K 里的「启动 / 重启 Codex」保留。
  assert.match(entry, /label: codexAppRunning \? t\("重启 Codex"\) : t\("启动 Codex"\)/);
  // 按钮本身：文字随运行状态切换；置灰时提示挂在外层 span 上，悬停仍能看到原因。
  assert.match(button, /const label = state\.busy \? t\("处理中…"\) : state\.running \? t\("重启 Codex"\) : t\("启动 Codex"\);/);
  assert.match(button, /onClick=\{state\.running \? state\.onRestart : state\.onLaunch\}/);
  assert.match(button, /disabled=\{state\.busy \|\| unavailable\}/);
  assert.match(button, /<span className=\{`codex-launch \$\{className\}`\.trim\(\)\} data-running=\{state\.running\} data-unavailable=\{unavailable\} title=\{hint\}>/);
  assert.match(button, /variant="default"/);
  // 顶栏：只在 Codex 的页面里、排在页面操作挂载点之后。codex-max 不只服务 Codex，
  // 网关、全局管理、工具类页面和 Claude Code / Grok 的页面都不放。
  // 万物皆拓展按 Agent 拆开后，Codex 的那一页本来就属于 Codex，不再要额外判断宿主。
  assert.match(entry, /const onCodexPage = routeTool\(route\) === "codex";/);
  assert.match(
    entry,
    /<div className="topbar-page-actions" data-topbar-actions \/>\n[\s\S]{0,400}\{onCodexPage \? <CodexLaunchButton className="topbar-codex-launch" size="sm" state=\{codexLaunch\} \/> : null\}/,
  );
  assert.equal(entry.match(/<CodexLaunchButton\b/g)?.length, 1, "启动按钮只在顶栏出现一次");
  const codexRoutes = text.slice(text.indexOf("const routes: Array"), text.indexOf("const navigationSections")).split("\n")
    .filter((line) => line.includes('tool: "codex"')).map((line) => /id: "(\w+)"/.exec(line)?.[1]);
  for (const id of ["enhance", "userScripts", "pluginMarket", "weixin", "agentSettings"]) {
    assert.ok(codexRoutes.includes(id), `${id} 属于 Codex，顶栏要显示启动按钮`);
  }
  for (const id of ["home", "settings"]) {
    assert.ok(!codexRoutes.includes(id), `${id} 不属于 Codex，顶栏不放启动按钮`);
  }
  assert.doesNotMatch(entry, /codexLaunch=\{codexLaunch\}/);
  // 侧栏播放键：常显、点击区放大、不依赖悬停；没找到 Codex 时置灰。
  const sidebar = functionSource("AppSidebar");
  assert.match(sidebar, /tool\.id === "codex" && tool\.switchable \? "has-run" : ""/);
  assert.match(sidebar, /disabled=\{codexRun\.busy \|\| \(!codexRun\.running && Boolean\(codexRun\.unavailableReason\)\)\}/);
  // 侧栏播放键用同一份运行时对象。
  assert.match(entry, /const codexRun = \{\n\s*running: codexAppRunning,\n\s*unattached: Boolean\(overview\?\.runtime_health\?\.codex_unattached\),\n\s*busy: launchPending,\n\s*unavailableReason: codexLaunch\.unavailableReason,\n\s*onStart: codexLaunch\.onLaunch,/);
  assert.match(entry, /codexRun=\{codexRun\}/);
});

test("提示卡按语气分色、悬停暂停、不显示进度条，失败可复制详情", () => {
  const notice = functionSource("NoticeDialog");
  assert.match(notice, /noticeTone\(notice\.status\)/);
  assert.match(notice, /onMouseEnter=\{\(\) => setPaused\(true\)\}/);
  assert.match(notice, /tone === "error" && notice\.message/);
  assert.doesNotMatch(notice, /toast-progress/);
  assert.doesNotMatch(styles, /\.toast-progress\b|@keyframes toast-progress/);
});

test("Claude Code / Claude Desktop / Grok 已整体移除：没有它们的页面和路由", () => {
  assert.doesNotMatch(text, /id: "claude\w*"|id: "grok"/);
  assert.doesNotMatch(text, /<ClaudeProviders|<ClaudeLocalizationScreen|function GrokScreen/);
  const sections = text.slice(text.indexOf("const navigationSections"), text.indexOf("const globalNavigationRoutes"));
  assert.doesNotMatch(sections, /"claude|"grok"/);
});

test("页面不再画第二条标题栏：PageHeader 和工具页的操作都送进外壳顶栏", () => {
  const management = readSource("./ManagementPages.tsx");
  const cache = readSource("./agent-cache.tsx");
  assert.match(management, /export function PageHeader\([^)]*\) \{\n  return <TopbarActions>\{actions\}<\/TopbarActions>;/);
  assert.doesNotMatch(management, /className="mg-header"/);
  assert.match(cache, /<TopbarActions>/);
  assert.doesNotMatch(cache, /CardHeader|className="panel agent-cache-panel"/);
  // 顶栏里给页面操作留了单独的挂载点，排在「启动 / 重启 Codex」按钮左边。
  assert.match(text, /<div className="topbar-page-actions" data-topbar-actions \/>/);
});

test("紧凑密度层：管理页不再套外框，覆盖规则带 .shell 前缀不依赖加载顺序", () => {
  const layer = styles.slice(styles.indexOf("/* ── Graphite · 紧凑密度"));
  assert.match(layer, /\.shell \.mg-page \{\n  margin: 0 auto;\n  overflow: visible;\n  border: 0;/);
  // 层内每条规则都以 .shell 开头
  const selectors = [...layer.matchAll(/^([^\s/@}][^{]*)\{$/gm)].map((match) => match[1]);
  assert.ok(selectors.length > 20);
  for (const selector of selectors) assert.match(selector, /^\.shell /, selector);
});

test("安装维护并进 Codex 设置：在设置模式的「Codex」分类里，设置页下方渲染维护内容，旧路由跳到设置", () => {
  const app = functionSource("App");
  // 旧路由在入口处经 route-aliases 换成现在的页面，渲染分支里不再出现旧 id。
  assert.match(app, /const next = target === "overview" \? agentEntryRoute\(activeTool\) : resolveRouteAlias<Route>\(target\);/);
  assert.match(app, /\{route === "agentSettings" \? \(/);
  assert.doesNotMatch(app, /route === "maintenance"|route === "about"|route === "relayEnvironment"|route === "recommendations"/);
  assert.match(text, /\{ key: "codex", label: "Codex", icon: AppWindow, route: "agentSettings", group: "agent"/);
  // 分类目录交给侧栏，页内不再有左侧目录；分组卡片 id 仍然保留，深链照常。
  assert.doesNotMatch(text, /codexSettingsSections/);
  const ids = ["codex-settings-check", "codex-settings-startup", "codex-settings-takeover", "codex-settings-manual-launch"];
  // 每个分组是一节（CxSection），id 挂在节的最外层。
  for (const id of ids) assert.match(text, new RegExp(`<CxSection(?:(?!<CxSection)[\\s\\S])*?\\bid="${id}"`));
  // 常用的在上，不常用的额外启动参数放进维护页最后的「高级」卡片，和手动启动在一起。
  assert.match(app, /<MaintenanceScreen[\s\S]*?advanced=\{\(\n\s*<AgentSettingsScreen/);
  const maintenance = functionSource("MaintenanceScreen");
  assert.match(maintenance, /<CxSection id="codex-settings-manual-launch" title=\{t\("高级"\)\}>\n\s*<CxCard>\n\s*\{advanced\}/);
  // 同一个 Codex 路径只显示一次：换路径、清除保存的路径在「Codex 应用」那一行的菜单里。
  assert.doesNotMatch(maintenance, /t\("当前识别"\)|t\("保存的应用路径"\)/);
  assert.match(maintenance, /actions\.chooseCodexAppPath\("folder"\)/);
  assert.match(maintenance, /actions\.clearCodexAppPath\(\)/);
});

test("页内目录收成单列：分组锚点不再显示；增强页不再分页签；设置模式内容限宽", () => {
  for (const page of ["settings-page enhance-page sectioned-page cx-enhance-page", "settings-page codex-settings-page", "weixin-connect-page sectioned-page cx-page"]) {
    assert.ok(text.includes(`className="${page}"`), page);
  }
  const layer = readSource("./cursor-ui.css");
  assert.match(layer, /:root \.shell \.sectioned-page \{\n  display: flex;\n  flex-direction: column;/);
  assert.match(layer, /:root \.shell \.screen\[data-settings-mode="true"\] > \* \{\n  width: min\(100%, var\(--cx-content-narrow\)\);/);
  // 增强页只剩总开关和独立模式，内置拓展的页签随设置一起搬进 Codex。
  assert.doesNotMatch(text, /className="enhance-tabs/);
  // 「（实验）」和「需重启」从文字里拿出来做成标题旁的小标签。
  const toggle = functionSource("FeatureToggle");
  assert.match(toggle, /EXPERIMENTAL_TITLE\.test\(title\)/);
  assert.match(toggle, /RESTART_HINT\.test\(detail\)/);
});

test("开关行只有开关本身可点：全局一条规则拦掉 label 的整行切换，整行没有手型和悬停底色", () => {
  // 所有窗口启动时装一次，在捕获阶段拦；各页面的开关行不用各自处理。
  const main = readSource("./main.tsx");
  assert.match(main, /import \{ installSwitchOnlyClicks \} from "\.\/switch-only";/);
  assert.match(main, /if \(app instanceof HTMLElement\) \{\n[^\n]*\n  installSwitchOnlyClicks\(\);/);
  assert.match(readSource("./switch-only.ts"), /doc\.addEventListener\("click", \(event\) => \{\n    if \(blocksSwitchRowClick\(event\.target\)\) event\.preventDefault\(\);\n  \}, true\);/);
  // 手型只在开关图形上；禁用时是禁止光标。
  assert.match(styles, /\.toggle-switch-visual \{\n  cursor: pointer;/);
  assert.match(styles, /input:disabled ~ \.toggle-switch-visual,\n\.switch-row\.is-disabled \.toggle-switch-visual,\n\.feature-toggle\.disabled \.toggle-switch-visual \{\n  cursor: not-allowed;\n\}/);
  // 整行不再有悬停底色，行本身也不设手型。
  const allCss = ["./styles.css", "./cursor-ui.css", "./cx-pages-agents.css", "./cx-pages-settings.css", "./cx-pages-resources.css"].map(readSource).join("\n");
  assert.doesNotMatch(allCss, /\.(?:switch-row|feature-toggle)(?:\.[\w-]+)*:hover/);
  for (const row of ["switch-row", "feature-toggle"]) {
    const base = styles.match(new RegExp(`\\n\\.${row} \\{\\n([^}]*)\\}`));
    assert.ok(base, `${row} base rule should exist`);
    assert.doesNotMatch(base[1], /cursor:/);
  }
});

test("插件市场的规则都带 .shell 前缀：正式版 styles.css 后加载，同权重的 .panel { padding: 0 } 会盖掉它们", () => {
  const css = readSource("./PluginMarketScreen.css").replace(/\/\*[\s\S]*?\*\//g, "").replace(/@keyframes[^{]*\{[^{}]*\{[^}]*\}\s*\}/g, "");
  const selectors = [...css.matchAll(/(?:^|[{}])\s*([^{}@]+?)\s*\{/g)].map((match) => match[1].trim()).filter(Boolean);
  assert.ok(selectors.length > 20);
  for (const group of selectors) for (const selector of group.split(",")) assert.match(selector.trim(), /^\.shell[ .:]/, selector);
  // 有深色版图标的只显示和外壳主题对应的那张。
  assert.match(css, /\.shell\.dark \.plugin-market-icon img\[data-variant="light"\],\s*\.shell:not\(\.dark\) \.plugin-market-icon img\[data-variant="dark"\] \{\s*display: none;/);
});

test("首页：Codex 状态卡与万物皆拓展入口；首页是侧栏第一项和启动落脚页", () => {
  const app = functionSource("App");
  assert.match(app, /\{route === "home" \? \(\n\s*<HomeScreen\n\s*actions=\{actions\}/);
  assert.equal((text.match(/<HomeScreen\b/g) ?? []).length, 1);
  assert.doesNotMatch(text, /SponsorBoard|FloatingSponsor/);
  // 侧栏主模式第一项；旧「推荐内容」路由跳到首页，设置模式里不再有这一项。
  assert.match(functionSource("AppSidebar"), /const general: SideEntry\[\] = \[\n\s*\{ key: "home", route: "home", label: t\("首页"\), icon: House, match: \["home"\] \},/);
  assert.doesNotMatch(text.slice(text.indexOf("const settingsModeRoutes"), text.indexOf("const customizeRoutes")), /"recommendations"/);
  const home = functionSource("HomeScreen");
  const order = ['title={t("状态")}', 'className="home-metrics"'].map((needle) => home.indexOf(needle));
  assert.ok(order.every((index, position) => index > 0 && (position === 0 || index > order[position - 1])), String(order));
  assert.match(home, /className="home-agent-grid"/);
  // 供应商与本地服务已移除：首页不读网关数据，也没有「连接与供应商」入口。
  assert.doesNotMatch(home, /useGatewayPayload|"relay"|"gateway"/);
  assert.match(app, /onOpenAgent=\{\(agent, destination\) => void switchTool\(agent, destination \?\? agentEntryRoute\(agent\)\)\}/);
  assert.doesNotMatch(home, /home-sponsor|home-hero|featuredAds|refreshAds/);
});

test("Agent 没有概览页：页签里没有、内容区不再渲染，旧的 overview 跳到当前 Agent 的落脚页", () => {
  const app = functionSource("App");
  assert.doesNotMatch(app, /<OverviewScreen|route === "overview"/);
  assert.doesNotMatch(readSource("./routes.ts"), /id: "overview"/);
  assert.match(app, /const next = target === "overview" \? agentEntryRoute\(activeTool\) : resolveRouteAlias<Route>\(target\);/);
  // 从侧栏点当前 Agent 回到它上次停的页面，不再去概览。
  assert.match(app, /else if \(globalNavigationRoutes\.includes\(route\)\) await navigate\(agentEntryRoute\(toolId\), \{ fromSwitch: true \}\);/);
  assert.match(readSource("./route-aliases.ts"), /overview: "userScripts",/);
});

test("「关于」并进「设置」：侧栏底部只留齿轮，设置模式一个分类一页，旧的关于入口换到版本与更新", () => {
  const sidebar = functionSource("AppSidebar");
  assert.match(sidebar, /onClick=\{\(\) => openSettings\("settings", \["app-settings-general"\]\)\}/);
  const app = functionSource("App");
  // 只渲染侧栏选中分类的卡片（不再注入隐藏样式）；深链到某张卡片时换到它所在的分类。
  assert.doesNotMatch(app, /settingsSections\.map\(\(id\) => `:not\(#\$\{id\}\)`\)/);
  assert.match(app, /<GlobalSettingsScreen\n\s*sections=\{settingsSections\}/);
  assert.match(app, /<AboutScreen\n\s*sections=\{settingsSections\}/);
  assert.match(functionSource("AboutScreen"), /\{shown\("app-settings-logs"\) \? <div className="cx-set-group" id="app-settings-logs">/);
  // 日志与诊断在分类显示时才读；切分类不再整页重读。
  assert.match(app, /const settingsLogsShown = route === "settings" && settingsSections\.includes\("app-settings-logs"\);/);
  assert.match(app, /if \(next !== route\) void navigate\(next\);/);
  assert.match(app, /if \(settingsFocus\) setSettingsSections\(settingsSectionsFor\(settingsFocus\)\);/);
  const entries = appDeclarationSource("settingsNavEntries");
  for (const id of ["app-settings-general", "app-settings-config", "app-settings-update", "app-settings-logs", "app-settings-diagnostics", "app-settings-about"]) {
    assert.ok(entries.includes(`"${id}"`), `${id} 要归到某个设置分类`);
  }
  assert.match(app, /if \(target === "about"\) setSettingsFocus\("app-settings-update"\);/);
  assert.ok(app.indexOf("<GlobalSettingsScreen") < app.indexOf("<AboutScreen"));
  const ids = [...new Set([...entries.matchAll(/"(app-settings-[a-z]+)"/g)].map((match) => match[1]))];
  assert.equal(ids.length, 6);
  for (const id of ids) assert.match(text, new RegExp(`id="${id}"`));
});

test("设置页「版本与更新」：已是最新时不显示旧版本的安装包和说明；有新版本时说明收进可展开区", () => {
  const about = functionSource("AboutScreen");
  // 只有有新版本时才显示安装包名；已在后台下好时主按钮是「安装」。
  assert.match(about, /latest && update\?\.assetName \?/);
  assert.match(about, /ready \? t\("安装"\) : t\("下载并安装"\)/);
  assert.match(about, /title=\{t\("有可用更新时自动下载"\)\}/);
  assert.match(about, /\{update\?\.updateAvailable && update\.releaseSummary \? \(\n\s*<details className="app-update-notes[^"]*">/);
  assert.doesNotMatch(about, /<Metric label=\{t\("状态"\)\}/);
});

test("内层滚动的页面（网关各页、Computer Use）滚动区延伸到窗口边，滚动条不压内容", () => {
  const css = readSource("./styles.css");
  assert.match(css, /\.shell :is\(\.gw-content, \.cu-content\) \{[^}]*width: calc\(100% \+ 20px\);[^}]*margin-right: -20px;[^}]*padding-right: 20px;/);
});

test("侧栏一级分组标题比子项醒目，快速跳转的快捷键按平台显示且弱化（#2778）", () => {
  assert.match(functionSource("AppSidebar"), /<kbd>\{paletteShortcut\}<\/kbd>/);
  assert.doesNotMatch(functionSource("AppSidebar"), /<kbd>⌘K<\/kbd>/);
  // 快捷键弱化成次要文字色（现行侧栏是 cursor-ui.css 的 cx-side-*，旧 .side-* 样式已删）。
  assert.match(readSource("./cursor-ui.css"), /:root \.shell \.cx-side-search kbd \{[^}]*color: hsl\(var\(--muted-foreground\)\);/);
});

test("Codex 在它自己的窗口里退出后，侧栏 / 顶栏的运行状态能跟上（#2778）", () => {
  const entry = functionSource("App");
  assert.match(entry, /invoke<boolean \| null>\("codex_app_running"\)/);
  assert.match(entry, /if \(document\.visibilityState !== "visible"\) return;/);
  assert.match(entry, /running !== codexAppRunning\) void refreshOverview\(true\)/);
  assert.match(text, /const codexRunningPollMs = 5_000;/);
});

test("外部启动、没挂载增强脚本的 Codex：侧栏按钮变成「重启并挂载」并染色", () => {
  assert.match(functionSource("statusLabel"), /unattached: t\("未挂载"\)/);
  assert.match(functionSource("App"), /unattached: Boolean\(overview\?\.runtime_health\?\.codex_unattached\)/);
  assert.match(text, /const unattached = codexRun\.running && codexRun\.unattached;/);
  assert.match(text, /onClick=\{unattached \? codexRun\.onRestart : codexRun\.running \? codexRun\.onStop : codexRun\.onStart\}/);
  assert.match(text, /unattached \? <RotateCcw aria-hidden="true" \/>/);
  assert.match(readSource("./cursor-ui.css"), /\.cx-side-run\[data-unattached="true"\]:not\(:disabled\) \{\n  color: hsl\(var\(--status-warning\)\);/);
});

test("万物皆拓展在 Codex 的页签里，不是侧栏一级入口；侧栏只有 Codex", () => {
  const sections = text.slice(text.indexOf("const navigationSections"), text.indexOf("const routeTool"));
  assert.match(sections, /"userScripts", "pluginMarket"/);
  assert.doesNotMatch(text.match(/const globalNavigationRoutes: Route\[\] = \[[^\]]*\]/)![0], /"userScripts"/);
  assert.match(text, /\{ id: "userScripts", get label\(\) \{ return t\("万物皆拓展"\); \}, icon: FileCode2, tool: "codex" \}/);
  assert.match(text, /setToolEntries\(result\.tools \?\? \[\]\);/);
  // 设置里还存着旧版的 Claude / Grok 时回到 Codex。
  assert.match(text, /setActiveTool\(visibleActiveTool\(result\.activeTool\)\);/);
  assert.match(text, /setActiveTool\(visibleActiveTool\(normalized\.activeTool\)\);/);
});

test("供应商详情页不再 absolute 盖住吸顶标题：打开时 .screen 改纵向 flex 不滚动（#2888）", () => {
  const css = readSource("./styles.css");
  // .screen 让出滚动：详情页在文档流里占满剩余高度，内部由 .relay-detail-body 滚。
  assert.match(css, /\.screen:has\(\.relay-detail-page\) \{\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;/);
  // 详情页本身不再是覆盖 .screen 的 absolute 层。
  const rule = css.match(/\.screen \.relay-detail-page \{[^}]*\}/)?.[0] ?? "";
  assert.match(rule, /position: relative;/);
  assert.match(rule, /inset: auto;/);
  assert.match(rule, /flex: 1 1 auto;/);
});

test("切换页面时正文在原地淡入、不位移，标题行和页签不动", () => {
  const cursorUi = readSource("./cursor-ui.css");
  // .screen 按 route 重建，入场动画才会在每次切换时重放。
  assert.match(functionSource("App"), /<section\s+className=\{`screen [\s\S]*?key=\{route\}/);
  // 标题行、页签（「统计 / 请求」这类页签也换 route）和右下角悬浮提示不参与。
  const rule = cursorUi.match(/:root \.shell \.screen > :not\(\.cx-page-head, \.tp-tabs, \.cx-float-hint\) \{\n([^}]*)\}/);
  assert.ok(rule, "page enter rule should exist");
  assert.match(rule[1], /animation: cx-page-enter 320ms ease-out;/);
  // 不带 fill-mode / will-change；只动透明度、不位移：一挪一现显得生硬，
  // 而且没有 transform 正文就不会成为 position: fixed 弹层的包含块。
  assert.doesNotMatch(rule[1], /\b(both|forwards)\b|will-change/);
  const keyframes = cursorUi.match(/@keyframes cx-page-enter \{\n([\s\S]*?)\n\}\n/);
  assert.ok(keyframes, "cx-page-enter keyframes should exist");
  assert.match(keyframes[1], /from \{\n    opacity: 0;\n  \}/);
  assert.doesNotMatch(keyframes[1], /transform|translate|scale|\bto \{|100%/);
  // .screen 容器自身仍不做动画（整页位移会带着吸顶标题一起动）。
  assert.match(styles, /\.shell :is\(\.topbar, \.screen\) \{\n  animation: none;\n  transition: none;\n\}/);
});

test("侧栏切换不生硬：子页面列表展开 / 收起有高度过渡，选中底色是一块滑动的色块", () => {
  const sidebar = functionSource("AppSidebar");
  const cursorUi = readSource("./cursor-ui.css");
  // 高度过渡：外层 grid 行高 0fr ↔ 1fr，内层裁切；收起后才隐藏（visibility 延后到过渡结束）。
  assert.match(cursorUi, /:root \.shell \.cx-side-subnav-wrap \{\n  display: grid;\n  grid-template-rows: 0fr;[\s\S]*?visibility: hidden;\n  transition:\n    grid-template-rows 220ms var\(--motion-ease\),\n    visibility 0s linear 220ms;\n\}/);
  assert.match(cursorUi, /:root \.shell \.cx-side-subnav-wrap\[data-open="true"\] \{\n  grid-template-rows: 1fr;\n  visibility: visible;/);
  assert.match(cursorUi, /:root \.shell \.cx-side-subnav-clip \{\n  min-height: 0;\n  overflow: hidden;\n\}/);
  // 色块：主导航和设置目录各一个，跟着选中项、Agent 和展开状态走。
  assert.equal(sidebar.match(/<i aria-hidden="true" className="cx-side-indicator" \/>/g)?.length, 2);
  assert.equal(sidebar.match(/className="cx-side-nav"[^>]*ref=\{navRef\}/g)?.length, 2);
  assert.match(sidebar, /useSideIndicator\(navRef, \[settingsMode, route, settingsSections\.join\(","\), activeTool, collapsedAgent \?\? "", activeExtensionKey \?\? ""\]\.join\("\|"\)\);/);
  // 色块垫在条目下面；接管后条目自己不铺选中底色（没接管时照旧自己铺，所以原规则保留）。
  assert.match(cursorUi, /:root \.shell \.cx-side-indicator \{\n  position: absolute;[\s\S]*?z-index: -1;[\s\S]*?background: hsl\(var\(--accent\)\);[\s\S]*?pointer-events: none;/);
  assert.match(cursorUi, /:root \.shell \.cx-side-nav\[data-indicator\] :is\(\.cx-side-item\.active:not\(\.has-subnav\), \.cx-side-subitem\.active\):hover \{\n  background: transparent;\n\}/);
  assert.match(cursorUi, /:root \.shell \.cx-side-item\.active \{\n  background: hsl\(var\(--accent\)\);/);
  // 收起的列表里的选中项不算目标；系统「减弱动态效果」时直接对齐。
  const indicator = readSource("./side-indicator.ts");
  assert.match(indicator, /element\.closest\('\.cx-side-subnav-wrap\[data-open="false"\]'\)/);
  assert.match(indicator, /prefers-reduced-motion: reduce/);
});

test("标题行右侧的按钮同一种外形：30px 高、8px 圆角、12.5px 字，主按钮实底、次按钮描边", () => {
  const cursorUi = readSource("./cursor-ui.css");
  // 主按钮、次按钮、通用 Button（启动 Codex / 启动 Claude）一起收到同一个外形。
  const shape = cursorUi.match(/:root \.shell \.cx-page-head \.topbar-actions :is\(\.cx-primary, \.cx-secondary, button\.bg-primary\) \{\n([^}]*)\}/);
  assert.ok(shape, "page head button shape rule should exist");
  for (const declaration of ["height: 30px;", "padding: 0 12px;", "border-radius: 8px;", "box-shadow: none;", "font-size: 12.5px;"]) {
    assert.ok(shape[1].includes(declaration), declaration);
  }
  // 只统一外形，不动底色和描边：主次之分保留。
  assert.doesNotMatch(shape[1], /background|border:|border-color|color:/);
  assert.match(cursorUi, /:root \.shell \.cx-page-head \.topbar-actions :is\(\.mg-icon-button, \.gw-icon-button\) \{\n  width: 30px;\n  height: 30px;\n  border-radius: 8px;\n\}/);
  // 启动 Codex 是通用 Button 的实底样式，靠 bg-primary 这个类被上面的规则选中。
  assert.match(readSource("./CodexLaunchButton.tsx"), /className="codex-launch-button"[\s\S]*?variant="default"/);
});

test("程序内全部弹框统一到管理页居中弹窗风格：毛玻璃遮罩、四周留白、14px 圆角、统一标题栏 / 输入框 / 底栏按钮", () => {
  const cursorUi = readSource("./cursor-ui.css");
  const marketCss = readSource("./PluginMarketScreen.css");
  const stylesCss = readSource("./styles.css");

  // 遮罩统一：半透明底 + 毛玻璃虚化 + 避开红绿灯留白。
  assert.match(cursorUi, /:root \.gw-modal-backdrop,\n:root \.modal-backdrop \{[^}]*padding: 40px 32px 32px;[^}]*background: hsl\(var\(--shadow-color\) \/ 0\.55\);[^}]*backdrop-filter: blur\(4px\) saturate\(130%\);/);
  assert.match(cursorUi, /:root \.update-dialog::backdrop,\n:root \.shell \.plugin-market-detail-dialog::backdrop \{[^}]*backdrop-filter: blur\(4px\) saturate\(130%\);/);
  assert.match(cursorUi, /:root \.palette-backdrop \{[^}]*backdrop-filter: blur\(4px\) saturate\(130%\);/);

  // 弹框外壳统一：14px 圆角、input 描边、surface-raised 底、入场动画，不再出现旧的 8px/12px/16px 混用。
  assert.match(cursorUi, /:root \.pf-modal,\n:root \.gw-modal \{[^}]*border: 1px solid hsl\(var\(--input\)\);[^}]*border-radius: 14px;[^}]*background: hsl\(var\(--surface-raised\)\);[^}]*animation: modal-rise 180ms var\(--motion-ease\);/);
  assert.match(marketCss, /\.shell \.plugin-market-detail-dialog::backdrop \{[^}]*backdrop-filter: blur\(4px\) saturate\(130%\);/);
  assert.match(stylesCss, /\.palette \{[^}]*border-radius: 14px;/);

  // 标题栏、输入控件、底栏按钮统一到管理页弹窗（.mg-modal）规范。
  assert.match(cursorUi, /:root \.pf-modal > \.pf-head strong,\n:root \.gw-modal > header strong,\n:root \.gw-modal > header h2 \{[^}]*font-size: 16px;/);
  assert.match(cursorUi, /:root \.pf-modal > \.pf-head > \.pf-icon svg,\n:root \.gw-modal > header > \.gw-icon-button svg \{[^}]*width: 18px;\n  height: 18px;/);
  assert.match(cursorUi, /:root :is\(\.pf-modal, \.gw-modal, \.modal-card\) :is\([\s\S]*?border-radius: 6px;[\s\S]*?background-color: hsl\(var\(--background\) \/ 0\.6\);/);
  assert.match(cursorUi, /:root \.pf-modal > \.pf-foot,\n:root \.gw-modal > footer \{[^}]*justify-content: flex-end;[^}]*padding: 12px 18px;/);

});

test("首页卡片的文字和落点一致：Codex 的 enhance 页叫「启动急救」", () => {
  const home = readSource("./HomeScreen.tsx");
  assert.match(home, /onOpenAgent\("codex", "enhance"\)[\s\S]{0,400}?t\("启动急救"\)/);
  assert.doesNotMatch(home, /拓展与增强|桌面增强|claude/i);
});

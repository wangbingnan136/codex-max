/** 外壳布局：状态卡、四项主导航、命令面板和页面操作。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { appDeclarationSource, readAppSource } from "./app-source.test-helper.ts";
import { resolveRouteAlias } from "./route-aliases.ts";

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

test("整页滚动保留底部留白，拓展工作室仍可分栏滚动", () => {
  const css = readSource("./cursor-ui.css");
  assert.match(css, /\.screen > \.cx-page:not\(\.user-scripts-page\)\s*\{\s*min-height:\s*auto;/);
  assert.match(css, /\.shell \.cx-page\s*\{[^}]*min-height:\s*0;/);
});

test("只保留一条侧栏，旧的图标栏和 Agent 子侧栏都已移除", () => {
  assert.doesNotMatch(text, /function ApplicationRail|function ToolSwitcher|className="sidebar"|className="app-rail"/);
  assert.match(functionSource("App"), /<AppSidebar\b/);
  assert.match(styles, /\.shell \{\n  grid-template-columns: 220px minmax\(0, 1fr\);/);
  assert.doesNotMatch(styles, /\.app-rail\b|\.tool-chip\b|\.rail-brand\b/);
});

test("侧栏没有本地服务入口，旧入口仍可回到上次打开的 Codex 页面", () => {
  const sidebar = functionSource("AppSidebar");
  assert.doesNotMatch(sidebar, /className=\{`cx-side-card[^`]*`\} data-tour="hub"/);
  // 主侧栏没有本地服务（原聚合网关）一组。
  assert.doesNotMatch(sidebar, /data-group="gateway"|const gatewayEntries/);
  // 供应商与本地服务已移除：侧栏没有「本地服务」入口，也不读网关数据。
  assert.doesNotMatch(sidebar, /localService|useGatewayPayload|gatewayInUse/);
  assert.doesNotMatch(sidebar, /aria-label=\{t\("接入 Agent"\)\}/);
  assert.match(text, /const agentHomeRoute: Record<string, Route> = \{\s*codex: defaultRoute,?\s*\}/);
  assert.match(text, /const agentEntryRoute = \(toolId: ToolId\) => agentTarget\(agentRoutes\(toolId\), lastAgentRoute\.get\(toolId\), agentHomeRoute\[toolId\] \?\? "userScripts"\)/);
  assert.match(functionSource("App"), /onOpenAgent=\{\(agent, destination\) => void switchTool\(agent, destination \?\? agentEntryRoute\(agent\)\)\}/);
  assert.match(functionSource("App"), /if \(!globalNavigationRoutes\.includes\(route\)\) lastAgentRoute\.set\(activeTool, route\);/);
});

test("运行状态在主导航下方，官方插件和拓展贡献的页面另行保留", () => {
  const sidebar = functionSource("AppSidebar");
  assert.match(sidebar, /<nav[\s\S]*?className="cx-side-group studio-primary-nav">\{studioNavigationRoutes\.map\(renderRoute\)\}[\s\S]*?className="studio-status-card"[\s\S]*?studio-side-footer/);
  assert.match(text, /const studioNavigationRoutes = \[defaultRoute, "enhance"\] as const;/);
  assert.match(sidebar, /const selected = route === routeId;[\s\S]*?aria-current=\{selected \? "page" : undefined\}[\s\S]*?onClick=\{\(\) => onNavigate\(routeId\)\}/);
  assert.doesNotMatch(sidebar, /\{renderRoute\("pluginMarket"\)\}/);
  assert.match(readSource("./ExtensionsPage.tsx"), /onClick=\{onOpenPluginMarket\}/);
  assert.match(text, /routes: \[\.\.\.studioNavigationRoutes, "pluginMarket"\]/);
  assert.match(sidebar, /\["gateway", "management", "tools"\][^\n]*managerNavPages\(extensionPages, group\)/);
  assert.match(sidebar, /\{extensionItems\.map\(renderExtensionPage\)\}/);
  assert.match(sidebar, /onClick=\{\(\) => onOpenExtensionPage\?\.\(page\.key\)\}/);
  assert.match(sidebar, /onClick=\{onOpenUpdate\}/);
  assert.doesNotMatch(sidebar, /cx-side-agent|cx-side-subnav|collapsedAgent|renderRoute\("home"\)/);
  assert.doesNotMatch(text, /id: "overview"/);
  assert.match(text, /const settingsModeRoutes = new Set<Route>\(\["settings", "agentSettings", "agentCache", "agentCollaboration", "servers"\]\);/);
  assert.doesNotMatch(text, /key: "codexConnection"|key: "legacyProxy"|key: "legacyRelay"/);
  assert.doesNotMatch(text, /id: "relay"|id: "multiLaunch"|id: "remoteControl"/);
  assert.doesNotMatch(functionSource("App"), /<AgentPageTabs\b|<RemoteControlPage\b/);
});

test("⌘K 打开命令面板", () => {
  const entry = functionSource("App");
  assert.match(entry, /event\.key\.toLowerCase\(\) === "k"/);
  assert.match(entry, /<CommandPalette commands=\{paletteCommands\}/);
});

test("状态卡接入真实状态与启动操作，顶栏保留页面操作，命令面板仍可停止 Codex", () => {
  const entry = functionSource("App");
  const sidebar = functionSource("AppSidebar");
  assert.match(entry, /const codexAppStatus = overview\?\.runtime_health\?\.codex_app\?\.status;/);
  assert.match(entry, /const codexRunningState = codexAppStatus === "running" \? true : codexAppStatus === "stopped" \? false : null;/);
  assert.match(entry, /running: codexRunningState,[\s\S]*?busy: launchPending,/);
  assert.match(entry, /overview\?\.codex_app\?\.status === "missing"\n\s*\? t\("没有找到 Codex 应用，请先安装 Codex"\)/);
  assert.match(entry, /onStart: \(\) => void actions\.launch\(\),\n\s*onRestart: \(\) => void actions\.restart\(\),/);
  assert.match(entry, /codexRun=\{codexRun\}/);
  assert.match(sidebar, /t\("重启"\) : t\("启动"\)/);
  assert.match(sidebar, /codexRun\.running === null \? `Codex \$\{t\("状态未知"\)\}` : codexRun\.running \? t\("Codex 运行中"\) : t\("Codex 未运行"\)/);
  assert.match(sidebar, /const runUnavailable = !codexRun\.running && Boolean\(codexRun\.unavailableReason\);/);
  assert.match(sidebar, /disabled=\{codexRun\.busy \|\| runUnavailable\}\s*onClick=\{codexRun\.running \? codexRun\.onRestart : codexRun\.onStart\}/);
  assert.match(entry, /<div className="topbar-page-actions" data-topbar-actions \/>/);
  assert.doesNotMatch(entry, /CodexLaunchButton|topbar-codex-launch/);
  assert.match(entry, /label: codexAppRunning \? t\("重启 Codex"\) : t\("启动 Codex"\)/);
  assert.match(entry, /if \(codexAppRunning && !launchPending\) \{\s*paletteCommands\.push\(\{ id: "action:stop-codex",[^\n]*actions\.stopCodex\(\)/);
  assert.match(text, /const stoppedByUser = result\.latest_launch\?\.phase === "user_stopped";/);
  assert.match(readSource("../src-tauri/src/lib.rs"), /commands::stop_codex_plus,/);
});

test("状态卡的自动接管开关读取后端设置，沿用持久化和状态刷新", () => {
  const entry = functionSource("App");
  const sidebar = functionSource("AppSidebar");
  assert.match(entry, /const autoTakeoverOn = Boolean\(settings\?\.settings\.codexAppAutoTakeover\);/);
  assert.match(entry, /const autoTakeoverVisible = !settingsModeRoutes\.has\(route\) \|\| route === "agentSettings";/);
  assert.match(entry, /autoTakeover=\{autoTakeover\}\s*autoTakeoverOn=\{settings \? autoTakeoverOn : null\}\s*onToggleAutoTakeover=\{actions\.setAutoTakeover\}/);
  assert.match(sidebar, /autoTakeoverOn && autoTakeover \? autoTakeoverView\(autoTakeover\) : null/);
  assert.match(sidebar, /checked=\{autoTakeoverOn === true\}\s*disabled=\{autoTakeoverOn === null\}\s*onChange=\{\(event\) => onToggleAutoTakeover\(event\.currentTarget\.checked\)\}\s*role="switch"/);
  assert.match(entry, /saveSettingsValue\(\{ \.\.\.settings\.settings, codexAppAutoTakeover: enabled \}, false\)/);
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
  // 页面操作仍挂载到顶栏。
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
  assert.match(text, /\{ key: "codex", label: "Codex", icon: SquareTerminal, route: "agentSettings", group: "tools"/);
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
  for (const page of ["settings-page enhance-page sectioned-page cx-enhance-page", "settings-page codex-settings-page"]) {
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

test("默认打开功能增强和实时拓展清单，保留更新与旧首页深链", () => {
  const app = functionSource("App");
  assert.match(app, /useState<Route>\(\(\) => loadInitialRoute\(\)\)/);
  assert.match(app, /useRef<Route>\(defaultRoute\)/);
  assert.match(app, /await localLoads;\s*if \(!handledNavigation && !startup\?\.showUpdate && routeRef\.current === "userScripts"\) \{\s*void refreshUserScriptInventory\(\);/);
  assert.match(app, /\{route === "home" \? \(\n\s*<HomeScreen\n\s*actions=\{actions\}/);
  assert.match(app, /routeCommand\("home", t\("全局管理"\), \(\) => void navigate\("home"\)/);
  const knownRoutes = new Set([...readSource("./routes.ts").matchAll(/^\s*\{ id: "(\w+)", get label/gm)].map((entry) => entry[1]));
  const source = [appDeclarationSource("defaultRoute").replace(/^export /, ""), functionSource("initialPreviewRoute"), functionSource("loadInitialRoute"), "loadInitialRoute()"].join("\n");
  const script = new vm.Script(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText);
  const initialRoute = (location?: { search: string; hash?: string }) => script.runInNewContext({
    window: location && { location }, URLSearchParams, resolveRouteAlias, isKnownRoute: (route: string) => knownRoutes.has(route),
  });
  assert.equal(initialRoute(), "userScripts");
  assert.equal(initialRoute({ search: "" }), "userScripts");
  assert.equal(initialRoute({ search: "?previewRoute=missing" }), "userScripts");
  assert.equal(initialRoute({ search: "?previewRoute=recommendations" }), "home");
  assert.equal(initialRoute({ search: "?previewRoute=pluginMarket" }), "pluginMarket");
  assert.equal(initialRoute({ search: "?showUpdate=1" }), "settings");
  assert.equal(initialRoute({ search: "", hash: "#about" }), "settings");
});

test("Agent 没有概览页：页签里没有、内容区不再渲染，旧的 overview 跳到当前 Agent 的落脚页", () => {
  const app = functionSource("App");
  assert.doesNotMatch(app, /<OverviewScreen|route === "overview"/);
  assert.doesNotMatch(readSource("./routes.ts"), /id: "overview"/);
  assert.match(app, /const next = target === "overview" \? agentEntryRoute\(activeTool\) : resolveRouteAlias<Route>\(target\);/);
  // 旧入口仍能回到最近的 Codex 页面。
  assert.match(app, /else if \(globalNavigationRoutes\.includes\(route\)\) await navigate\(agentEntryRoute\(toolId\), \{ fromSwitch: true \}\);/);
  assert.match(readSource("./route-aliases.ts"), /overview: "userScripts",/);
});

test("侧栏底部可进入设置，设置模式一个分类一页，旧的关于入口换到版本与更新", () => {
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

test("侧栏保留快速跳转，快捷键按平台显示且弱化（#2778）", () => {
  assert.match(functionSource("AppSidebar"), /<kbd>\{paletteShortcut\}<\/kbd>/);
  assert.doesNotMatch(functionSource("AppSidebar"), /<kbd>⌘K<\/kbd>/);
  // 快捷键弱化成次要文字色（现行侧栏是 cursor-ui.css 的 cx-side-*，旧 .side-* 样式已删）。
  assert.match(readSource("./cursor-ui.css"), /:root \.shell \.cx-side-search kbd \{[^}]*color: hsl\(var\(--muted-foreground\)\);/);
});

test("Codex 在它自己的窗口里退出后，状态卡能更新（#2778）", () => {
  const entry = functionSource("App");
  assert.match(entry, /invoke<boolean \| null>\("codex_app_running"\)/);
  assert.match(entry, /if \(document\.visibilityState !== "visible"\) return;/);
  assert.match(entry, /running !== codexRunningState\) void refreshOverview\(true\)/);
  assert.match(text, /const codexRunningPollMs = 5_000;/);
});

test("外部启动、没挂载增强脚本的 Codex：侧栏按钮变成「重启并挂载」并染色", () => {
  assert.match(functionSource("statusLabel"), /unattached: t\("未挂载"\)/);
  assert.match(functionSource("App"), /unattached: Boolean\(overview\?\.runtime_health\?\.codex_unattached\)/);
  assert.match(text, /const unattached = codexRun\.running === true && codexRun\.unattached;/);
  assert.match(text, /unattached \? t\("重启并挂载"\)/);
  assert.match(text, /unattached \? ` · \$\{t\("未挂载"\)\}` : null/);
  assert.match(readSource("./studio-sidebar.css"), /\.studio-status-dot\[data-unattached="true"\] \{\n  background: hsl\(var\(--status-warning\)\);/);
});

test("主导航把 Codex 的拓展页显示为功能增强，旧名称仍可在命令面板里搜索", () => {
  assert.doesNotMatch(text.match(/const globalNavigationRoutes: Route\[\] = \[[^\]]*\]/)![0], /"userScripts"/);
  assert.match(text, /\{ id: "userScripts", get label\(\) \{ return t\("功能增强"\); \}, icon: Layers3, tool: "codex" \}/);
  assert.match(text, /routeId === "userScripts" \? `\$\{tool\.id\} \$\{t\("万物皆拓展"\)\}` : tool\.id/);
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

test("主导航和设置目录保留滑动选中底色与减弱动态效果", () => {
  const sidebar = functionSource("AppSidebar");
  const cursorUi = readSource("./cursor-ui.css");
  assert.equal(sidebar.match(/<i aria-hidden="true" className="cx-side-indicator" \/>/g)?.length, 2);
  assert.equal(sidebar.match(/className="cx-side-nav"[^>]*ref=\{navRef\}/g)?.length, 2);
  assert.match(sidebar, /useSideIndicator\(navRef, \[settingsMode, route, settingsSections\.join\(","\), activeExtensionKey \?\? ""\]\.join\("\|"\)\);/);
  assert.match(readSource("./AppSidebar.tsx"), /import "\.\/studio-sidebar\.css";/);
  // 色块垫在条目下面；接管后条目自己不铺选中底色（没接管时照旧自己铺，所以原规则保留）。
  assert.match(cursorUi, /:root \.shell \.cx-side-indicator \{\n  position: absolute;[\s\S]*?z-index: -1;[\s\S]*?background: hsl\(var\(--accent\)\);[\s\S]*?pointer-events: none;/);
  assert.match(cursorUi, /:root \.shell \.cx-side-nav\[data-indicator\] :is\(\.cx-side-item\.active:not\(\.has-subnav\), \.cx-side-subitem\.active\):hover \{\n  background: transparent;\n\}/);
  assert.match(cursorUi, /:root \.shell \.cx-side-item\.active \{\n  background: hsl\(var\(--accent\)\);/);
  const indicator = readSource("./side-indicator.ts");
  assert.match(indicator, /prefers-reduced-motion: reduce/);
});

test("标题行右侧的按钮同一种外形：30px 高、8px 圆角、12.5px 字，主按钮实底、次按钮描边", () => {
  const cursorUi = readSource("./cursor-ui.css");
  // 顶栏页面操作沿用同一个外形。
  const shape = cursorUi.match(/:root \.shell \.cx-page-head \.topbar-actions :is\(\.cx-primary, \.cx-secondary, button\.bg-primary\) \{\n([^}]*)\}/);
  assert.ok(shape, "page head button shape rule should exist");
  for (const declaration of ["height: 30px;", "padding: 0 12px;", "border-radius: 8px;", "box-shadow: none;", "font-size: 12.5px;"]) {
    assert.ok(shape[1].includes(declaration), declaration);
  }
  // 只统一外形，不动底色和描边：主次之分保留。
  assert.doesNotMatch(shape[1], /background|border:|border-color|color:/);
  assert.match(cursorUi, /:root \.shell \.cx-page-head \.topbar-actions :is\(\.mg-icon-button, \.gw-icon-button\) \{\n  width: 30px;\n  height: 30px;\n  border-radius: 8px;\n\}/);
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

test("原生三栏：中性底色、蓝色开关、语义图标与深浅模式文字对比度", () => {
  const studioCss = readSource("./studio.css");
  const sidebarTsx = readSource("./AppSidebar.tsx");
  assert.match(sidebarTsx, /className="studio-side-logo" src=\{APP_LOGO_URL\}/);
  assert.match(sidebarTsx, /className="studio-takeover-bolt"/);
  assert.doesNotMatch(studioCss, /--studio-prism|linear-gradient|#e61c8d/i);
  assert.match(studioCss, /\.studio-columns\[data-details="true"\].*var\(--studio-width\)/);
  assert.match(sidebarTsx, /icon: SquareTerminal, route: "agentSettings", group: "tools"/);
  assert.match(sidebarTsx, /entry\.group === "beta"[^\n]*>Beta</);
  assert.match(readSource("./ExtensionsPage.tsx"), /<FeatureGlyph name=\{title\}/);

  const hslToLum = (raw: string) => {
    const [h, sPct, lPct] = raw.trim().split(/\s+/).map((v) => parseFloat(v));
    const s = sPct / 100;
    const l = lPct / 100;
    const k = (n: number) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(f(0)) + 0.7152 * lin(f(8)) + 0.0722 * lin(f(4));
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [hslToLum(a), hslToLum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const mode of ["light", "dark"] as const) {
    const block = studioCss.match(new RegExp(`:root\\.${mode},\\n:root \\.shell\\.${mode} \\{([\\s\\S]*?)\\n\\}`))?.[1] ?? "";
    const token = (name: string) => block.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1] ?? "";
    assert.notEqual(token("sidebar-bg"), token("background"), `${mode} 侧栏与主舞台底色需分层`);
    assert.equal(token("switch-on"), "209 100% 50.4%");
    assert.equal(token("background"), mode === "light" ? "0 0% 100%" : "0 0% 9.4%");
    assert.equal(token("sidebar-muted").split(" ")[1], "0%");
    assert.ok(ratio(token("foreground"), token("sidebar-muted")) >= 4.5);
    for (const surface of ["background", "card", "sidebar-bg"]) {
      assert.ok(ratio(token("foreground"), token(surface)) >= 4.5, `${mode} foreground vs ${surface}`);
      assert.ok(ratio(token("muted-foreground"), token(surface)) >= 4.5, `${mode} muted vs ${surface}`);
    }
    assert.ok(ratio(token("primary-foreground"), token("primary")) >= 4.5, `${mode} primary button contrast`);
  }
});

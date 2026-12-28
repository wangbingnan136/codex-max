import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { localScriptState, managerExtensionPages, managerPageOverrideConflicts } from "./extension-manager-pages.ts";
import { EN_TEMPLATE } from "./i18n-en.ts";
import { themePreview } from "./theme-preview.ts";

// 拓展的管理器页面在界面上的三件事：本地拓展行的「打开面板」与侧栏入口同一个条件、
// 顶替被别的拓展抢先时行上有警告标签、被顶替的页面仍显示所在分组的页签条。

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

test("localScriptState 合并用户开关、整体开关与运行时状态", () => {
  assert.equal(localScriptState({ enabled: false, status: "disabled" }, true), "off");
  assert.equal(localScriptState({ enabled: false, status: "loaded" }, true), "off");
  assert.equal(localScriptState({ enabled: true, status: "disabled" }, false), "globalOff");
  assert.equal(localScriptState({ enabled: true, status: "loaded" }, true), "loaded");
  assert.equal(localScriptState({ enabled: true, status: "loading" }, true), "loading");
  assert.equal(localScriptState({ enabled: true, status: "failed" }, true), "failed");
  assert.equal(localScriptState({ enabled: true, status: "unknown" }, true), "unknown");
  assert.equal(localScriptState({ enabled: false, status: "unknown" }, true), "unknown");
  assert.equal(localScriptState({ enabled: true, status: "unknown" }, false), "unknown");
  assert.equal(localScriptState({ enabled: true, status: "not_loaded" }, true), "notLoaded");
  assert.equal(localScriptState({ enabled: true, status: "" }, true), "notLoaded");
});
const appText = read("./App.tsx");
const pageText = read("./ExtensionsPage.tsx");
const page = ts.createSourceFile("ExtensionsPage.tsx", pageText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function functionSource(name: string) {
  const file = name === "ThemePackages"
    ? ts.createSourceFile("ThemePackages.tsx", read("./ThemePackages.tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    : page;
  const node = file.statements.find(
    (statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === name,
  );
  assert.ok(node, name);
  return node.getText(file).replace(/^export /, "");
}

type Element = { type: string; props: Record<string, any> };
function elements(node: any): Element[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node, ...elements(node.props?.children), ...elements(node.props?.badges), ...elements(node.props?.detail)];
}
const textOf = (node: any): string => (node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(textOf).join("") : textOf(node.props?.children));

/** 路由表在这里只取页面名：和 routes.ts 里这几页的 label 一致。 */
const routeLabels: Record<string, string> = { gatewayUsage: "用量", gatewaySettings: "设置", hub: "本地服务总览", sessions: "会话" };

/** 执行真实的 ScriptRow（React 换成只记录元素树的桩），返回它渲染出来的元素。 */
function renderRow(props: Record<string, unknown>, component = "ScriptRow") {
  const source = [component, "localScriptStateLabel", "localizedPackageText", "managerRouteLabel", "FeatureGlyph"].map(functionSource).join("\n");
  const componentNames = [...source.matchAll(/<([A-Z]\w*)\b/g)].map((match) => match[1]);
  const states: unknown[] = [];
  let cursor = 0;
  const context = vm.createContext({
    ...Object.fromEntries(componentNames.map((name) => [name, name])),
    React: { Fragment: "Fragment", createElement: (type: string, elementProps: object | null, ...children: unknown[]) => ({ type, props: { ...elementProps, children } }) },
    t: (value: string) => value,
    tf: (value: string, args: unknown[]) => value.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])),
    getLanguage: () => "zh",
    themePreview,
    useState: (initial: unknown) => {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (next: unknown) => { states[index] = typeof next === "function" ? (next as (value: unknown) => unknown)(states[index]) : next; }];
    },
    useEffect: (effect: () => void) => effect(),
    useRef: () => ({ current: null }),
    window: { matchMedia: () => ({ matches: false }) },
    localScriptState,
    isKnownRoute: (id: string) => Object.hasOwn(routeLabels, id),
    routeTitle: (id: string) => routeLabels[id],
    localServiceRoutes: ["gatewayProviders", "gatewayRouting", "gateway", "gatewaySettings"],
  });
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const render = () => { cursor = 0; return elements(context[component](props)); };
  return { render };
}

const extension = (extra: Record<string, unknown> = {}) => ({
  key: "user:board", name: "看板", source: "user", kind: "package", enabled: true, status: "loaded", error: "", manifestError: "",
  package: { id: "board", version: "1.0.0", description: "", engine: 1, routes: [], managerPage: { title: "看板页", replaces: ["gatewayUsage", "gatewaySettings"], data: [] } },
  ...extra,
});
const actions = new Proxy({}, { get: () => () => Promise.resolve() });
const openPanel = (nodes: Element[]) => nodes.find((node) => node.type === "MenuItem" && /打开面板|收起面板/.test(textOf(node)));

test("行菜单「打开面板」和侧栏入口同一个条件：运行出错不影响，清单有错或不可用时没有", () => {
  // 拓展在 Codex 页面里运行出错（status failed + error），清单没问题：页面可用，面板能打开。
  const crashed = extension({ status: "failed", error: "TypeError: boom" });
  const available = (script: ReturnType<typeof extension>, enabled = true) => managerExtensionPages({ enabled, scripts: [script] }).some((item) => item.key === script.key);
  assert.equal(available(crashed), true);
  const row = renderRow({ script: crashed, globalEnabled: true, actions, managerPageAvailable: available(crashed) });
  const item = openPanel(row.render());
  assert.ok(item, "运行出错的拓展仍能打开面板");
  item.props.onClick();
  assert.ok(row.render().some((node) => node.type === "ExtensionManagerPanel" && node.props.scriptKey === "user:board"));
  // 清单有错：侧栏没有它的入口，行菜单里也没有「打开面板」。
  const broken = extension({ status: "failed", error: "坏清单", manifestError: "坏清单" });
  assert.equal(available(broken), false);
  assert.equal(openPanel(renderRow({ script: broken, globalEnabled: true, actions, managerPageAvailable: available(broken) }).render()), undefined);
  // 总开关关着：侧栏入口没有，这里也没有。
  assert.equal(available(extension(), false), false);
  assert.equal(openPanel(renderRow({ script: extension(), globalEnabled: false, actions, managerPageAvailable: false }).render()), undefined);
  // 页面把 App 算好的那一份传给每一行。
  assert.match(pageText, /managerPageAvailable=\{managerPages\.some\(\(page\) => page\.key === script\.key\)\}/);
  assert.match(pageText, /const managerPage = enabled && managerPageAvailable \? script\.package\?\.managerPage \?\? null : null;/);
  assert.match(appText, /<UserScriptsScreen [^\n]*managerPages=\{extensionPages\} managerPageConflicts=\{pageOverrideConflicts\}/);
  assert.match(appText, /const pageOverrideConflicts = useMemo\(\(\) => managerPageOverrideConflicts\(extensionPages\), \[extensionPages\]\);/);
});

test("顶替被别的拓展抢先时，行上有警告标签：说清哪一页、被谁抢先", () => {
  const warnBadges = (nodes: Element[]) => nodes.filter((node) => node.type === "CxBadge" && node.props.tone === "warn").map((node) => textOf(node));
  // 没有冲突：只有来源标签；能力说明里的路由 id 换成了页面名。
  let nodes = renderRow({ script: extension(), globalEnabled: true, actions, managerPageAvailable: true }).render();
  assert.deepEqual(warnBadges(nodes), []);
  const detail = nodes.find((node) => node.type === "span" && typeof node.props.title === "string" && node.props.title.includes("顶替管理器页面"));
  assert.ok(detail);
  assert.match(detail.props.title, /顶替管理器页面：用量、设置/);
  // 有冲突：从清单一路算出来的结果交给这一行。
  const first = { ...extension(), key: "user:first", name: "先来的" };
  const second = extension();
  const conflicts = managerPageOverrideConflicts(managerExtensionPages({ enabled: true, scripts: [first, second] }));
  assert.deepEqual(conflicts["user:board"].map((conflict) => conflict.routes), [["gatewayUsage", "gatewaySettings"]]);
  nodes = renderRow({
    script: second, globalEnabled: true, actions, managerPageAvailable: true,
    overrideConflicts: [{ by: "先来的", routes: ["gatewayUsage"] }, { by: "另一个", routes: ["hub", "unknownRoute"] }],
  }).render();
  assert.deepEqual(warnBadges(nodes), [
    "顶替「用量」未生效：已被「先来的」顶替",
    "顶替「本地服务总览、unknownRoute」未生效：已被「另一个」顶替",
  ]);
  // 资源超限的标签照旧是短标签，完整内容在悬停里。
  nodes = renderRow({
    globalEnabled: true, actions, managerPageAvailable: true,
    script: extension({ package: { ...extension().package, skippedAssets: ["big.png"] } }),
  }).render();
  const skipped = nodes.find((node) => node.type === "CxBadge" && node.props.tone === "warn");
  assert.equal(textOf(skipped), "资源超限");
  assert.equal(skipped?.props.title, "big.png");
  // 抢先者按本地列表里显示的名字说；只在 Codex 宿主下提示。
  assert.match(pageText, /\(managerPageConflicts\[key\] \?\? \[\]\)\.map\(/);
  assert.match(pageText, /by: winner \? localizedPackageText\(winner\.package\?\.locales, "title", winner\.name\) : conflict\.by\.title/);
  assert.equal(typeof EN_TEMPLATE["顶替「{0}」未生效：已被「{1}」顶替"], "string", "新文案有英文");
});

test("被顶替的页面有横幅：可以切回内置页面，也能再换回拓展页面", () => {
  const replaced = appText.indexOf("{extensionPageView ?? (<>");
  const head = appText.indexOf('<header className="cx-page-head"');
  assert.ok(head >= 0 && replaced > head);
  const restorable = appText.indexOf("{restorableOverride ? (", head);
  assert.ok(restorable > head && restorable < replaced);
  assert.match(appText, /<div className="extension-page-host">\n\s*\{overridingPage \? \(\n\s*<div className="extension-page-banner">/);
  assert.match(appText, /\$\{restorableOverride \? "has-override-banner" : ""\}/);
});

test("工作室选中功能只切换详情，搜索无匹配时不保留过期配置", () => {
  const first = extension();
  const memory = { ...first, key: "user:second", name: "Second", package: { ...first.package, id: "second" } };
  const changes: unknown[] = [];
  const screen = renderRow({
    settings: { user_scripts: { scripts: [first, memory] } },
    actions: { setUserScriptEnabled: (...args: unknown[]) => changes.push(args) },
  }, "UserScriptsScreen");
  const detail = () => screen.render().find((node) => node.type === "ScriptRow");
  assert.equal(detail()?.props.script, first);
  screen.render().find((node) => node.props["aria-pressed"] === false)!.props.onClick();
  assert.equal(detail()?.props.script, memory);
  assert.deepEqual(changes, []);
  screen.render().find((node) => node.type === "input" && node.props.type === "checkbox" && node.props["aria-label"] === "启用 Second")!.props.onChange();
  assert.deepEqual(changes, [[memory.key, false]]);
  screen.render().find((node) => node.type === "CxToolbar")!.props.onQuery("nonexistent");
  assert.equal(detail(), undefined);
});

test("详情默认打开所选拓展的参数，保存交给该拓展，失败时仍可重试", async () => {
  const cfg = { threshold: 120 };
  const pkg = { ...extension().package, config: cfg, configSchema: [{ key: "threshold", type: "number" }] };
  const writes: unknown[] = [];
  let ok = false;
  const row = renderRow({
    script: extension({ package: pkg }), onDraftChange: () => {}, globalEnabled: true,
    actions: { setExtensionConfig: async (...args: unknown[]) => { writes.push(args); return ok; } },
  });
  const form = () => row.render().find(node => node.type === "ExtensionConfigForm");
  assert.equal(form()?.props.values, cfg);
  const draft = { threshold: 200 };
  await form()!.props.onSave(draft);
  assert.ok(form());
  ok = true;
  await form()!.props.onSave(draft);
  assert.deepEqual(writes, [["user:board", draft], ["user:board", draft]]);
  assert.equal(form(), undefined);
});

test("筛选与搜索叠加，收起详情保留草稿，切换列表行重新展开", () => {
  const one = extension();
  const two = extension({ key: "user:two", name: "Second", enabled: false });
  const screen = renderRow({ settings: { user_scripts: { scripts: [one, two] } }, actions }, "UserScriptsScreen");
  const button = (label: string) => screen.render().find((n) =>
    n.type === "button" && (n.props["aria-label"] === label || textOf(n).startsWith(label)));
  const detail = () => screen.render().find((n) => n.type === "ScriptRow");
  button("收起详情")!.props.onClick();
  assert.equal(screen.render().find((n) => n.type === "aside")?.props.hidden, true);
  assert.equal(detail()?.props.script, one);
  button("Second")!.props.onClick();
  assert.equal(screen.render().find((n) => n.type === "aside")?.props.hidden, false);
  assert.equal(detail()?.props.script, two);
  button("已启用")!.props.onClick();
  assert.equal(detail()?.props.script, one);
  screen.render().find(n => n.type === "CxToolbar")!.props.onQuery("Second");
  assert.equal(detail(), undefined);
  button("已停用")!.props.onClick();
  assert.equal(detail()?.props.script, two);
  button("已启用")!.props.onClick();
  button("重置筛选")!.props.onClick();
  assert.equal(button("全部")?.props["aria-current"], "true");
  assert.equal(screen.render().find(n => n.type === "CxToolbar")?.props.query, "");
});

test("搜索、切换和收起参数时按拓展保留修改，取消或成功保存才清除", async () => {
  const pkg = { ...extension().package, config: { threshold: 120, other: 1 }, configSchema: [{ key: "threshold", type: "number" }] };
  const first = extension({ package: pkg });
  const second = extension({ key: "user:two", name: "Second", package: { ...pkg, id: "two" } });
  const inventory = { scripts: [first, second] };
  let ok = false;
  const writes: unknown[] = [];
  const screen = renderRow({ settings: { user_scripts: inventory }, actions: {
    setExtensionConfig: async (...args: unknown[]) => { writes.push(args); return ok; },
  } }, "UserScriptsScreen");
  const search = (text: string) => screen.render().find(n => n.type === "CxToolbar")!.props.onQuery(text);
  const row = () => renderRow(screen.render().find(n => n.type === "ScriptRow")!.props);
  const form = () => row().render().find(n => n.type === "ExtensionConfigForm")!.props;
  form().onChange("threshold", 200);
  search("no-match");
  assert.equal(screen.render().some(n => n.type === "ScriptRow"), false);
  search("Second");
  assert.equal(form().values.threshold, 120);
  form().onChange("threshold", 300);
  search("");
  pkg.config.other = 2;
  assert.equal(form().values.threshold, 200);
  assert.equal(form().values.other, 2);
  const pending = form().onSave(form().values);
  search("Second");
  assert.equal(form().saving, false);
  search("");
  assert.equal(form().saving, true);
  await form().onSave(form().values);
  await pending;
  assert.equal(form().saving, false);
  assert.equal(form().values.threshold, 200);
  ok = true;
  await form().onSave(form().values);
  assert.equal(form().values.threshold, 120, "成功后改用后端返回值");
  assert.deepEqual(structuredClone(writes), Array(2).fill([first.key, { threshold: 200, other: 2 }]));
  search("Second");
  assert.equal(form().values.threshold, 300);
  form().onCancel();
  assert.equal(form().values.threshold, 120);
  form().onChange("threshold", 400);
  second.package.version = "2.0.0";
  assert.equal(form().values.threshold, 120);
  form().onChange("threshold", 500);
  const previousSave = form().onSave(form().values);
  inventory.scripts = [first];
  screen.render();
  inventory.scripts = [first, second];
  assert.equal(form().values.threshold, 120);
  form().onChange("threshold", 600);
  await previousSave;
  assert.equal(form().values.threshold, 600, "旧保存完成时保留重装后的草稿");
});

test("主题包新增沿用清单默认值，重新打开能继续编辑未完成的内容", () => {
  const props = { items: [] as string[], defaultItem: "{}", onChange: (items: string[]) => { props.items = items; } };
  const editor = () => renderRow(props, "ThemePackages").render();
  editor().find(node => textOf(node) === "添加一项" && node.type === "button")!.props.onClick();
  assert.equal(props.items[0], "{}");
  editor().find(node => node.type === "textarea")!.props.onChange({ currentTarget: { value: "draft-123" } });
  assert.equal(editor().find(node => node.type === "textarea")?.props.value, "draft-123");
});

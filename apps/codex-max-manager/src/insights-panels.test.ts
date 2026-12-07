import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const folder = path.resolve(import.meta.dirname, "../../../assets/inject/renderer-inject");
const source = ["49-usage-dashboard.js", "49-plugin-panel.js"].map(name => readFileSync(path.join(folder, name), "utf8")).join("\n");
const api = vm.runInNewContext(`${source}\n({summary:codexMaxUsageSummary, plugins:codexMaxInstalledPlugins, requests:codexMaxUsageRequests, pluginIcon:codexMaxPluginIconHtml})`);
const usage = (inputTokens: number, cachedInputTokens: number, outputTokens: number, cachedKnown = true) => ({ inputTokens, cachedInputTokens, outputTokens, cachedKnown });
const row = (provider: string, model: string, tokens = usage(1000, 600, 200)) => ({ provider, model, recordCount: 1, usage: tokens });

test("daily, model and provider layers never double count; cached input is included in input", () => {
  const breakdowns = [row("a", "model"), row("b", "model")];
  const result = api.summary([{ date: "2026-12-07", usage: usage(2000, 1200, 400), models: breakdowns, breakdowns }]);
  assert.equal(result.input + result.output, 2400);
  assert.equal(result.records, 2);
  assert.equal(result.models.length, 2);
  assert.equal(result.days[0].cached, 1200);
  assert.equal(result.days[0].cacheKnown, true);
  assert.equal(result.days[0].items.length, 2);
  assert.equal(api.summary([{date:"2026-12-07",breakdowns}],"a","model").input,1000);
  const unknownDay = api.summary([{ date: "2026-12-07", breakdowns: [row("b", "model", usage(2000, 500, 300, false))] }]);
  assert.equal(unknownDay.days[0].cached, 0);
  assert.equal(unknownDay.days[0].cacheKnown, false);
});

test("pricing is scoped to provider/model, unknown rates and cache remain unpriced", () => {
  const a = JSON.stringify(["a", "model"]), b = JSON.stringify(["b", "model"]);
  const days = [{ date: "2026-12-07", breakdowns: [row("a", "model"), row("b", "model", usage(2000, 0, 300, false))] }];
  const result = api.summary(days, "", "", { [a]: { input: 10, cached: 1, output: 20 }, [b]: { input: 10, cached: 0, output: 20 } });
  assert.ok(Math.abs(result.estimatedCost - 0.0086) < 1e-12);
  assert.equal(result.pricedTokens, 1200);
  assert.equal(result.cacheKnown, false);
  assert.equal(api.summary(days,"","",{[a]:{input:0,cached:0,output:0}}).pricedTokens,1200);
  for (const cached of [null, "", -1, Infinity]) assert.equal(api.summary(days,"","",{[a]:{input:10,cached,output:20}}).pricedTokens,0);
});

test("installed plugins include disabled and custom sources, dedupe IDs, exclude catalog-only entries", () => {
  const installed = { id: "docs@openai-bundled", name: "docs", installed: true, enabled: false, interface: { displayName: "Documents", category: "Productivity", brandColor: "#2563EB" } };
  const badColor = { id: "x@my-market", name: "x", installed: true, enabled: true, interface: { brandColor: "red;background:url(evil)" } };
  const result = api.plugins({marketplaces:[{name:"openai-bundled",plugins:[installed,installed,{id:"ghost",name:"ghost",installed:false}]},{name:"my-market",plugins:[badColor]}]}, {enabled:true,scripts:[{key:"user:tool",name:"tool",source:"user",enabled:true},{key:"builtin:session-delete",name:"Delete",source:"builtin"}]});
  assert.equal(result.length,3);
  const docs = result.find((x:any)=>x.name==="docs");
  assert.equal(docs.group,"official");
  assert.equal(docs.enabled,false);
  assert.equal(docs.category,"Productivity");
  assert.equal(docs.brandColor,"#2563EB");
  assert.match(api.pluginIcon(docs, true), /<svg[^>]*>.*<\/svg>/, "插件目录与详情应使用矢量 SVG 图标");
  assert.match(api.pluginIcon(docs, false), /--cmp-c:#2563EB/);
  const custom = result.find((x:any)=>x.name==="x");
  assert.equal(custom.group,"custom");
  assert.equal(custom.brandColor,"", "非法 brandColor 必须过滤掉");
  assert.equal(result.find((x:any)=>x.name==="tool").group,"extensions");
});

test("recent requests obey selected date, model and provider without counting future records", () => {
  const now = new Date("2026-12-07T12:00:00");
  const entries = [{timestampMs:new Date("2026-12-07T10:00:00").getTime(),model:"m",relayId:"p"},{timestampMs:new Date("2026-12-01T10:00:00").getTime(),model:"m",relayId:"p"},{timestampMs:now.getTime()+1000,model:"m",relayId:"p"}];
  assert.equal(api.requests(entries,"today","p","m",now).length,1);
  assert.equal(api.requests(entries,"week","p","m",now).length,2);
  assert.equal(api.requests(entries,"all","other","m",now).length,0);
});

test("usage page releases its reader on close and respects the master enhancement switch", () => {
  let registered = 0, removed = 0, cleaned = 0;
  let page: any;
  const listeners: Array<() => void> = [];
  const disposers: Array<() => void> = [];
  const settings = { enhancementsEnabled: true };
  const context = vm.createContext({ codexPlusBackendSettings: settings, codexMaxUi: { text: (zh: string) => zh } });
  vm.runInContext(source, context);
  context.codexMaxRenderUsage = () => () => { cleaned += 1; };
  context.codexMaxUsageDashboardExtension({
    registerPage(definition: any) { registered += 1; page = definition; return () => { removed += 1; }; },
    on(_event: string, listener: () => void) { listeners.push(listener); },
    effect(fn: () => () => void) { disposers.push(fn()); },
  });
  assert.equal(registered, 1);
  assert.match(page.icon, /^<svg[\s>]/i, "用量统计图标应为矢量 SVG，不再使用模糊字符");
  page.render({ container: {} });
  page.onCleanup();
  assert.equal(cleaned, 1);
  settings.enhancementsEnabled = false;
  listeners.forEach(fn => fn());
  assert.equal(removed, 1);
  settings.enhancementsEnabled = true;
  listeners.forEach(fn => fn());
  assert.equal(registered, 2);
  page.render({ container: {} });
  disposers.forEach(fn => fn());
  assert.equal(cleaned, 2);
});

test("usage page keeps reading between index batches until pending files are exhausted", async () => {
  const nodes = new Map<string, any>();
  const node = (selector: string): any => {
    if (!nodes.has(selector)) nodes.set(selector, {
      value: selector === "[data-period]" ? "week" : "",
      style: {}, querySelector: node, querySelectorAll: () => [],
      addEventListener() {}, appendChild() {}, remove() {},
    });
    return nodes.get(selector);
  };
  const timers = new Map<number, () => Promise<void>>();
  let timerId = 0, reads = 0;
  const replies = [
    { complete: false, scan: { processing: true, indexedFiles: 0, discoveredFiles: 0, pendingFiles: 0 } },
    { complete: false, scan: { processing: false, indexedFiles: 4, discoveredFiles: 2317, pendingFiles: 2313 } },
    { complete: false, scan: { processing: false, indexedFiles: 1200, discoveredFiles: 2317, pendingFiles: 1117 } },
    { complete: true, scan: { processing: false, indexedFiles: 2317, discoveredFiles: 2317, pendingFiles: 0 } },
  ];
  const context = vm.createContext({
    document: { createElement: () => node("root") },
    codexMaxUi: { style() {}, text: (zh: string) => zh, escape: String, number: String, native: async () => ({}) },
    setTimeout: (fn: () => Promise<void>) => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
  });
  vm.runInContext(source, context);
  const dispose = context.codexMaxRenderUsage(node("container"), {
    storage: { get: () => ({}) },
    call: async (route: string) => route === "/usage/history"
      ? { status: "partial", days: [], ...replies[reads++] }
      : { entries: [] },
  });
  await new Promise(resolve => setImmediate(resolve));
  while (reads < replies.length) {
    assert.equal(timers.size, 1, `stopped polling after batch ${reads}: missing history remains`);
    await timers.values().next().value!();
  }
  assert.equal(timers.size, 0, "complete history should stop background reads");
  dispose();
});

test("plugin panel appends a native-cloned card beside 文件/终端/变更 without top-right or top-left launchers", () => {
  const mkNode = (tag: string, attrs: Record<string, string> = {}, text = "") => {
    const map = new Map<string, string>(Object.entries(attrs));
    const listeners = new Map<string, Array<(e?: any) => void>>();
    const node: any = {
      tagName: tag.toUpperCase(),
      style: {},
      children: [] as any[],
      parentElement: null as any,
      _text: text,
      _innerHTML: "",
      get textContent() { return this._text || this.children.map((c: any) => c.textContent).join(""); },
      set textContent(v: string) { this._text = v; },
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v: string) {
        this._innerHTML = v;
        if (/^<svg[\s>]/i.test(v.trim())) {
          const svg = mkNode("svg", { viewBox: "0 0 16 16" });
          svg._innerHTML = v;
          this.children = [svg];
          svg.parentElement = this;
        }
      },
      get firstElementChild() { return this.children[0] || null; },
      get isConnected() { return true; },
      setAttribute(k: string, v: string) { map.set(k, v); },
      getAttribute(k: string) { return map.get(k) ?? null; },
      removeAttribute(k: string) { map.delete(k); },
      hasAttribute(k: string) { return map.has(k); },
      appendChild(child: any) { child.parentElement = this; this.children.push(child); return child; },
      replaceWith(next: any) {
        const p = this.parentElement;
        if (!p) return;
        const idx = p.children.indexOf(this);
        if (idx >= 0) { next.parentElement = p; p.children[idx] = next; }
      },
      remove() {
        const p = this.parentElement;
        if (!p) return;
        const idx = p.children.indexOf(this);
        if (idx >= 0) p.children.splice(idx, 1);
        this.parentElement = null;
      },
      addEventListener(ev: string, fn: (e?: any) => void) {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      click() { (listeners.get("click") || []).forEach((fn) => fn()); },
      cloneNode() {
        const copy = mkNode(tag, Object.fromEntries(map), this._text);
        for (const child of this.children) copy.appendChild(child.cloneNode(true));
        return copy;
      },
      closest(sel: string) {
        for (let cur: any = this; cur; cur = cur.parentElement) {
          if (sel === "[data-codex-plus-ext]" && cur.hasAttribute("data-codex-plus-ext")) return cur;
          if (sel === '[data-app-shell-tab-panel-controller="right"]' && cur.getAttribute("data-app-shell-tab-panel-controller") === "right") return cur;
          if (sel === "[data-new-tab-scroll-root]" && cur.hasAttribute("data-new-tab-scroll-root")) return cur;
        }
        return null;
      },
      querySelectorAll(sel: string) {
        const parts = sel.split(",").map((s) => s.trim());
        const out: any[] = [];
        const walk = (n: any) => {
          for (const c of n.children) {
            if (parts.some((p) =>
              (p === "button" && c.tagName === "BUTTON")
              || (p === "span" && c.tagName === "SPAN")
              || (p === "svg" && c.tagName === "SVG")
              || (p === "[data-tooltip-enablement-target]" && c.hasAttribute("data-tooltip-enablement-target"))
              || (p === "[data-codex-max-plugin-tile]" && c.hasAttribute("data-codex-max-plugin-tile"))
              || (p === "[data-codex-max-plugin-launcher]" && c.hasAttribute("data-codex-max-plugin-launcher"))
              || (p === "[data-new-tab-scroll-root]" && c.hasAttribute("data-new-tab-scroll-root"))
            )) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel: string) { return this.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };

  const docRoot = mkNode("body");
  const legacyLauncher = mkNode("div", { "data-codex-max-plugin-launcher": "" });
  docRoot.appendChild(legacyLauncher);
  const tabPanel = mkNode("div", { "data-app-shell-tab-panel-controller": "right" });
  const scrollRoot = mkNode("div", { "data-new-tab-scroll-root": "true" });
  const grid = mkNode("div", { class: "grid grid-cols-2 gap-2 @md:grid-cols-4" });
  for (const label of ["文件", "终端", "变更"]) {
    const btn = mkNode("button", { class: "rounded-2xl", "data-state": "closed" });
    const inner = mkNode("div", { class: "bg-secondary-soft" });
    const iconRow = mkNode("span");
    iconRow.appendChild(mkNode("svg", { class: "Icon-X4VkKC" }));
    const labelSpan = mkNode("span", { "data-tooltip-enablement-target": "true" }, label);
    inner.appendChild(iconRow);
    inner.appendChild(labelSpan);
    btn.appendChild(inner);
    grid.appendChild(btn);
  }
  scrollRoot.appendChild(grid);
  tabPanel.appendChild(scrollRoot);
  docRoot.appendChild(tabPanel);

  let sidePanelCalls = 0;
  let openedHost: any = null;
  const docClicks: Array<(ev: any) => void> = [];
  const context = vm.createContext({
    document: {
      createElement: (tag: string) => mkNode(tag),
      querySelectorAll: (sel: string) => docRoot.querySelectorAll(sel),
    },
    codexPlusBackendSettings: { enhancementsEnabled: true },
    codexMaxUi: { style() {}, text: (zh: string) => zh },
    visibleElement: () => true,
    codexPlusComposerEditorFrom: () => null,
    codexPlusComposerActionHosts: () => [],
  });
  vm.runInContext(source, context);
  context.codexMaxRenderPlugins = (panel: any, _ctx: any, _ed: any, close: () => void, _eds: any, showClose: boolean) => {
    openedHost = { host: panel.parentElement, showClose, close };
    return () => {};
  };

  let disposeEffect: (() => void) | null = null;
  context.codexMaxPluginsExtension({
    registerSidePanel() { sidePanelCalls += 1; return () => {}; },
    listen(_target: any, ev: string, fn: (e: any) => void) { if (ev === "click") docClicks.push(fn); },
    onScan() {},
    on() {},
    effect(fn: () => () => void) { disposeEffect = fn(); },
  });

  assert.equal(sidePanelCalls, 0, "不应再向右上角注册 sidePanel 按钮");
  assert.equal(docRoot.querySelectorAll("[data-codex-max-plugin-launcher]").length, 0, "应清除旧版左上角白条");
  assert.equal(grid.children.length, 4, "应在「文件 / 终端 / 变更」旁边并排插入第 4 张插件卡片");
  const tile = grid.children[3];
  assert.equal(tile.getAttribute("data-codex-max-plugin-tile"), "");
  assert.equal(tile.getAttribute("data-state"), null);
  assert.equal(tile.querySelector("[data-tooltip-enablement-target]").textContent, "插件");
  assert.equal(tile.querySelector("svg").getAttribute("class"), "Icon-X4VkKC");

  tile.click();
  assert.equal(openedHost?.host, tabPanel, "点击卡片应在完整右侧标签页宿主中展开");
  assert.equal(openedHost?.showClose, true);
  assert.equal(tabPanel.getAttribute("data-codex-max-plugin-host"), "");
  // 点击插件面板内部带 role=tab 的元素不应误关面板，只有点击外部原生标签才关闭。
  const innerTab = { closest: (sel: string) => sel === '[role="tab"]' || sel === "[data-codex-max-plugin-content]" ? innerTab : null };
  docClicks.forEach((fn) => fn({ target: innerTab }));
  assert.equal(tabPanel.getAttribute("data-codex-max-plugin-host"), "", "点击插件面板内部按钮不应关闭工作台");
  const nativeTab = { closest: (sel: string) => sel === '[role="tab"]' ? nativeTab : null };
  docClicks.forEach((fn) => fn({ target: nativeTab }));
  assert.equal(tabPanel.getAttribute("data-codex-max-plugin-host"), null, "点击外部原生标签页应关闭插件工作台");

  disposeEffect?.();
  assert.equal(grid.children.length, 3, "停用或卸载时应移除注入的插件卡片");
});

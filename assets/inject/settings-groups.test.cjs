// codex-max 设置页分组导航（40-backend-settings.js「设置页分组导航」一段）的行为测试：
// 左栏列出哪些分组、默认选哪组、切换后右边只显示这一组并记住、记住的分组不在了落回第一组。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const shard = fs.readFileSync(require.resolve("./renderer-inject/40-backend-settings.js"), "utf8");
const start = shard.indexOf("  // ── 设置页分组导航");
const end = shard.indexOf("  function normalizeCodexPlusSettingsCatalog(", start);
assert.ok(start >= 0 && end > start, "settings group navigation block not found");
const source = shard.slice(start, end);

/** 够这段代码用的最小 DOM：属性、dataset、children、matches / closest / querySelector(All)。 */
class FakeElement {
  constructor(attrs = {}, children = []) {
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parent = null;
    this.scrollTop = 0;
    children.forEach((child) => this.append(child));
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) ?? undefined,
      set: (_, key, value) => { this.setAttribute(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(value)); return true; },
    });
  }
  append(child) { child.parent = this; this.children.push(child); return child; }
  replaceChildren(...nodes) { this.children = []; this.innerHTML = ""; nodes.forEach((node) => this.append(node)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  removeAttribute(name) { this.attrs.delete(name); }
  hasAttribute(name) { return this.attrs.has(name); }
  matchesSimple(selector) {
    const cls = selector.match(/^\.([\w-]+)$/);
    if (cls) return (this.getAttribute("class") || "").split(/\s+/).includes(cls[1]);
    const attr = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (!attr) throw new Error(`unsupported selector ${selector}`);
    return attr[2] === undefined ? this.hasAttribute(attr[1]) : this.getAttribute(attr[1]) === attr[2];
  }
  matches(selector) {
    const parts = selector.split(/\s*>\s*/);
    if (parts.length === 1) return this.matchesSimple(selector);
    return this.matchesSimple(parts[1]) && !!this.parent?.matchesSimple(parts[0]);
  }
  closest(selector) {
    for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
    return null;
  }
  descendants() { return this.children.flatMap((child) => [child, ...child.descendants()]); }
  querySelectorAll(selector) { return this.descendants().filter((node) => node.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

const group = (id, label, children = []) => new FakeElement({
  class: "codex-plus-settings-group", "data-codex-plus-settings-group": id, "data-codex-plus-settings-label": label, "data-active": "false",
}, children);

/** 拓展注册的设置分区的外壳：分组 + 挂载点（对应 renderCodexPlusSettingsSectionGroups 的产物）。 */
const sectionGroup = (registryId, label, icon) => {
  const node = group(`ext-section:${registryId}`, label, [new FakeElement({ "data-codex-plus-settings-section-mount": registryId })]);
  node.setAttribute("data-codex-plus-settings-extension", "true");
  node.setAttribute("data-codex-plus-settings-icon", icon);
  return node;
};

function harness({ stored = "", extMenu = false, sections = [] } = {}) {
  const storage = new Map(stored ? [["codex-plus-settings-group", stored]] : []);
  const registry = new Map(sections.map((section) => [section.id, { scriptKey: "builtin:test", order: 0, ...section }]));
  const panel = new FakeElement({ "data-codex-plus-panel": "home", "data-codex-plus-settings-paged": "true" }, [
    group("core", "常规"),
    group("plugins", "模型与插件"),
    ...sections.map((section) => sectionGroup(section.id, section.title, section.icon || "plugins")),
    group("ext-menu", "拓展设置", extMenu ? [new FakeElement({ "data-codex-plus-ext-menu": "true" })] : []),
    group("tools", "工具与关于"),
  ]);
  const body = new FakeElement({ class: "codex-plus-modal-body" }, [panel]);
  const nav = new FakeElement({ "data-codex-plus-page-nav-body": "true" });
  const root = new FakeElement({}, [body, nav]);
  body.scrollTop = 480;
  const context = vm.createContext({
    window: { localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) } },
    document: root,
    escapeHtml: (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    codexPlusRegistry: { settingsSections: registry },
    codexPlusExtensionItems: (map) => [...map.values()].sort((a, b) => a.order - b.order),
    runCodexPlusExtensionCallback: (scriptKey, label, fn) => {
      try { return { ok: true, value: fn() }; } catch (error) { return { ok: false, error: String(error?.message || error) }; }
    },
    closeCodexPlusPage: () => {},
    // 左栏最上面「页面」一节（收进 codex-max 入口的页面）：这段代码之外定义，这里给一项。
    codexPlusActiveEntry: () => "home",
    codexPlusFoldedPages: () => [{ entry: "provider", label: "供应商", icon: "<svg></svg>" }],
  });
  vm.runInContext(source, context);
  /** 把渲染出来的左栏按钮放进 nav，好让 sync 能找到它们。 */
  const renderNav = () => {
    const html = context.renderCodexPlusSettingsNavItems();
    nav.children = [];
    for (const [, id, active] of html.matchAll(/data-codex-plus-settings-nav="([^"]+)" data-active="(true|false)"/g)) {
      nav.append(new FakeElement({ "data-codex-plus-settings-nav": id, "data-active": active }));
    }
    return html;
  };
  const activeGroups = () => panel.children.filter((node) => node.getAttribute("data-active") === "true").map((node) => node.getAttribute("data-codex-plus-settings-group"));
  const mountOf = (registryId) => panel.querySelector(`[data-codex-plus-settings-section-mount="${registryId}"]`);
  return { context, panel, body, nav, storage, renderNav, activeGroups, mountOf };
}

test("左栏列出有内容的分组，没记住时选第一组", () => {
  const h = harness();
  const html = h.renderNav();
  assert.deepEqual([...html.matchAll(/data-codex-plus-settings-nav="([^"]+)"/g)].map((m) => m[1]), ["core", "plugins", "tools"], "没有拓展菜单项时不列「拓展设置」");
  assert.match(html, /<span class="codex-plus-page-nav-item-icon" aria-hidden="true"><svg [^]*?<\/svg><\/span><span class="codex-plus-page-nav-item-name">常规<\/span><\/button>/, "每项前面有图标");
  assert.match(html, /data-codex-plus-settings-nav="core" data-active="true" aria-current="page"/);
  h.context.syncCodexPlusSettingsGroups();
  assert.deepEqual(h.activeGroups(), ["core"]);
});

test("切换分组：右边只留这一组，左栏选中跟着走，记住选择并回到顶部", () => {
  const h = harness();
  h.renderNav();
  h.context.selectCodexPlusSettingsGroup("plugins");
  assert.deepEqual(h.activeGroups(), ["plugins"]);
  const current = h.nav.children.filter((button) => button.getAttribute("aria-current") === "page").map((button) => button.getAttribute("data-codex-plus-settings-nav"));
  assert.deepEqual(current, ["plugins"]);
  assert.equal(h.nav.children.find((button) => button.getAttribute("data-codex-plus-settings-nav") === "core").getAttribute("data-active"), "false");
  assert.equal(h.storage.get("codex-plus-settings-group"), "plugins");
  assert.equal(h.body.scrollTop, 0);
});

test("记住的分组还在就打开它；不在了（清单变了）落回第一组", () => {
  const remembered = harness({ stored: "tools" });
  remembered.context.syncCodexPlusSettingsGroups();
  assert.deepEqual(remembered.activeGroups(), ["tools"]);
  const gone = harness({ stored: "removed-group" });
  gone.context.syncCodexPlusSettingsGroups();
  assert.deepEqual(gone.activeGroups(), ["core"]);
  assert.match(gone.renderNav(), /data-codex-plus-settings-nav="core" data-active="true"/);
});

test("有拓展菜单项时左栏多出「拓展设置」，可以切过去", () => {
  const h = harness({ extMenu: true, stored: "ext-menu" });
  const html = h.renderNav();
  assert.match(html, /data-codex-plus-settings-nav="ext-menu" data-active="true"[^]*?>拓展设置</);
  h.context.syncCodexPlusSettingsGroups();
  assert.deepEqual(h.activeGroups(), ["ext-menu"]);
});

test("拓展注册的设置分区：左栏排在内置分组之后、带原生对应图标，选中才画，切走调清理并清空", () => {
  const calls = [];
  const hooks = {
    id: "builtin:feature-lab:settingsSection:feature-lab", title: "Feature Lab", icon: "feature-lab",
    render: ({ container }) => {
      calls.push("render");
      container.innerHTML = "<div>编辑器</div>";
      return () => calls.push("cleanup");
    },
  };
  const h = harness({ sections: [hooks] });
  const html = h.renderNav();
  assert.deepEqual([...html.matchAll(/data-codex-plus-settings-nav="([^"]+)"/g)].map((m) => m[1]),
    ["core", "plugins", `ext-section:${hooks.id}`, "tools"]);
  const hooksIcon = h.context.codexPlusSettingsGroupIcon("feature-lab");
  assert.ok(html.includes(hooksIcon), "分区用登记的原生图标");
  h.context.syncCodexPlusSettingsGroups();
  assert.deepEqual(calls, [], "没选中的分区不画");
  h.context.selectCodexPlusSettingsGroup(`ext-section:${hooks.id}`);
  assert.deepEqual(calls, ["render"]);
  assert.equal(h.mountOf(hooks.id).innerHTML, "<div>编辑器</div>");
  h.context.syncCodexPlusSettingsGroups();
  assert.deepEqual(calls, ["render"], "重复同步不重画");
  h.context.selectCodexPlusSettingsGroup("core");
  assert.deepEqual(calls, ["render", "cleanup"]);
  assert.equal(h.mountOf(hooks.id).innerHTML, "", "切走后清空，下次选中重画");
  h.context.selectCodexPlusSettingsGroup(`ext-section:${hooks.id}`);
  assert.deepEqual(calls, ["render", "cleanup", "render"]);
  h.context.unmountCodexPlusSettingsSections();
  assert.deepEqual(calls, ["render", "cleanup", "render", "cleanup"], "关页时也调清理");
});

test("拓展分区 render 抛错：分区里显示失败原因，不影响别的分组", () => {
  const broken = { id: "user:demo:settingsSection:x", scriptKey: "user:demo", title: "坏分区", render: () => { throw new Error("boom"); } };
  const h = harness({ sections: [broken], stored: `ext-section:${broken.id}` });
  h.context.syncCodexPlusSettingsGroups();
  assert.match(h.mountOf(broken.id).innerHTML, /拓展分区加载失败[^]*user:demo[^]*boom/);
  assert.deepEqual(h.activeGroups(), [`ext-section:${broken.id}`]);
});

test("左栏按区插小标题（照原生的「个人 / 集成 / 编码」），同一区只插一次", () => {
  const section = { id: "builtin:feature-lab:settingsSection:feature-lab", title: "Feature Lab", icon: "feature-lab", render: () => {} };
  const h = harness({ sections: [section], extMenu: true });
  const html = h.renderNav();
  const sequence = [...html.matchAll(/codex-plus-page-nav-section-title" role="presentation">([^<]+)<|data-codex-plus-settings-nav="([^"]+)"/g)]
    .map((m) => m[1] ? `#${m[1]}` : m[2]);
  assert.deepEqual(sequence, ["#通用", "core", "plugins", "#拓展", `ext-section:${section.id}`, "ext-menu", "#其他", "tools"]);
});

function featureHarness() {
  const h = harness();
  const ctx = h.context;
  const api = fs.readFileSync(require.resolve("./renderer-inject/91-extension-api.js"), "utf8");
  const registry = fs.readFileSync(require.resolve("./renderer-inject/01-registry.js"), "utf8");
  const take = (src, name) => src.match(new RegExp("^  function " + name + "\\([^]*?^  \\}", "m"))[0];
  const regs = ctx.codexPlusRegistry;
  Object.assign(regs, { pages: new Map(), navEntries: new Map(), featurePages: new Map() });
  let globalRefreshes = 0;
  ctx.codexPlusRefreshExtensionHosts = () => { globalRefreshes++; };
  ctx.codexPlusCurrentExtensionScriptKey = options => options.scriptKey;
  ctx.codexPlusExtensionPerScriptLimit = 16;
  ctx.codexPlusExtensionGlobalLimit = 64;
  ctx.codexPlusRegistryDiagnostics = () => {};
  ctx.markCodexPlusExtensionNode = (node, key) => node.setAttribute("data-codex-plus-ext", key);
  ctx.codexPlusExtensionIconMarkup = () => "<svg></svg>";
  ctx.document.createElement = () => {
    const node = new FakeElement();
    node.appendChild = child => node.append(child);
    node.remove = () => { node.parent.children.splice(node.parent.children.indexOf(node), 1); node.parent = null; };
    Object.defineProperties(node, {
      nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; } },
      parentElement: { get() { return this.parent; } },
    });
    return node;
  };
  h.panel.insertBefore = (node, before) => {
    if (node.parent) node.remove();
    node.parent = h.panel;
    h.panel.children.splice(before ? h.panel.children.indexOf(before) : h.panel.children.length, 0, node);
  };
  const remote = group("connections", "远程连接");
  h.panel.insertBefore(remote, h.panel.children[2]);
  Object.defineProperty(remote, "nextElementSibling", { get() { return h.panel.children[h.panel.children.indexOf(this) + 1]; } });
  const select = h.panel.querySelector.bind(h.panel);
  h.panel.querySelector = selector => selector.includes(",")
    ? h.panel.children.find(child => selector.split(", ").some(part => child.matches(part))) || null
    : select(selector);
  vm.runInContext(take(registry, "registerCodexPlusExtension") + "\n" + take(api, "codexPlusRegisterExtensionPage"), ctx);
  ctx.refreshCodexPlusSettingsNav = () => { h.renderNav(); ctx.syncCodexPlusSettingsGroups(); };
  const calls = [];
  const register = (id, options = {}) => ctx.codexPlusRegisterExtensionPage({
    title: id, render() { calls.push("open " + id); }, onCleanup() { calls.push("stop " + id); },
  }, { scriptKey: "installed:" + id, id, ...options });
  return { ...h, calls, register, regs, globalRefreshes: () => globalRefreshes };
}

test("功能页排在远程连接之后，按需挂载，重复同步不重复启动，切走与停用及时清理", () => {
  const h = featureHarness();
  const removeTasks = h.register("task-board");
  const removeUsage = h.register("usage-dashboard", { navLabel: "Usage analytics" });
  assert.equal(h.regs.navEntries.size, 0);
  assert.equal(h.globalRefreshes(), 0);
  assert.deepEqual(h.calls, []);
  const html = h.renderNav();
  assert.deepEqual([...html.matchAll(/data-codex-plus-settings-nav="([^"]+)"/g)].map(m => m[1]),
    ["core", "plugins", "connections", "feature:usage-dashboard", "feature:task-board", "tools"]);
  assert.equal((html.match(/>功能<\/div>/g) || []).length, 1);
  assert.match(html, /Usage analytics/);
  h.context.selectCodexPlusSettingsGroup("feature:usage-dashboard");
  for (let i = 0; i < 50; i++) h.context.refreshCodexPlusSettingsNav();
  assert.deepEqual(h.calls, ["open usage-dashboard"]);
  assert.equal(h.storage.has("codex-plus-settings-group"), false);
  h.context.selectCodexPlusSettingsGroup("feature:task-board");
  assert.deepEqual(h.calls, ["open usage-dashboard", "stop usage-dashboard", "open task-board"]);
  removeUsage();
  assert.equal(h.calls.length, 3);
  removeTasks();
  assert.equal(h.calls.at(-1), "stop task-board");
  assert.deepEqual(h.activeGroups(), ["core"]);
  assert.equal(h.regs.pages.size, 0);
  assert.equal(h.regs.featurePages.size, 0);
});

test("同名第三方页面和 nav:false 保持原有入口规则", () => {
  const h = featureHarness();
  const other = h.register("task-board", { scriptKey: "installed:another-package" });
  const hidden = h.register("usage-dashboard", { nav: false });
  assert.equal(h.regs.navEntries.size, 1);
  assert.equal(h.regs.pages.size, 2);
  assert.equal(h.regs.featurePages.size, 0);
  assert.doesNotMatch(h.renderNav(), /feature:(task-board|usage-dashboard)/);
  other();
  hidden();
  assert.equal(h.regs.pages.size, 0);
  assert.equal(h.regs.navEntries.size, 0);
});

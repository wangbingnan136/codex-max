import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const shard = (name: string) => readFileSync(new URL(`../../../assets/inject/renderer-inject/${name}`, import.meta.url), "utf8");
const refs = shard("60-session-runtime.js");
const deletion = shard("80-session-share.js");
const actionGroups = shard("90-action-groups.js");
const extensionHost = shard("92-extension-host.js");
const refHelpers = refs.slice(refs.indexOf("  function isClientNewThreadId(value)"), refs.indexOf("  if (window.__CODEX_PLUS_TEST_SESSION_REF__)"));
const singleFunction = (source: string, name: string) => source.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  \\}`, "m"))?.[0] ?? "";
const uuid = "11111111-1111-4111-8111-111111111111";
const otherUuid = "22222222-2222-4222-8222-222222222222";

class Element {
  nodeType = 1;
  attributes = new Map<string, string>();
  parentElement: Element | null = null;
  // 有 parentElement 时所在区域：侧栏列表（aside）或导航栏（nav rail）。
  region: "aside" | "rail" = "aside";
  visible = true;
  disabled = false;
  removed = false;
  clicks = 0;
  textContent = "";
  __reactFiber$fixture: any = null;
  constructor(attributes: Record<string, string> = {}) { for (const [key, value] of Object.entries(attributes)) this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key) ?? null; }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  removeAttribute(key: string) { this.attributes.delete(key); }
  querySelector() { return null; }
  querySelectorAll(_selector?: string): Element[] { return []; }
  get isConnected() { return !this.removed; }
  closest(selector: string): Element | null {
    if (selector === "[data-app-action-sidebar-thread-id]" && this.getAttribute("data-app-action-sidebar-thread-id") !== null) return this;
    if (selector.includes("data-codex-plus-ext") && this.getAttribute("data-codex-plus-ext")) return this;
    if (!this.parentElement) return null;
    if (selector.includes("aside") && this.region === "aside") return this.parentElement;
    if (selector.includes("nav") && this.region === "rail") return this.parentElement;
    return null;
  }
  contains() { return false; }
  blur() {}
  remove() { this.removed = true; }
  click() { this.clicks += 1; }
}

function row(id = uuid, host: string | null = null, props: any = null) {
  const element = new Element({ "data-app-action-sidebar-thread-id": id, href: `/thread/${id}` });
  if (host !== null) element.setAttribute("data-app-action-sidebar-thread-host-id", host);
  element.__reactFiber$fixture = { pendingProps: props, memoizedProps: null, return: null };
  return element;
}

function refFixture() {
  const context = vm.createContext({ selectors: { threadTitle: ".title" } });
  vm.runInContext(refHelpers, context);
  return (element: Element) => JSON.parse(JSON.stringify(context.sessionRefFromRow(element)));
}

// 26.930 静态原生合同：sidebarThreadRow({id,hostId,active})；kDo 的
// {conversationId,hostId,threadSummary} 以 hostId ?? threadSummary?.hostId 配对；
// 行组件还构造 {hostId,threadId:conversationId} locator。不是从 UUID 猜本机。
test("session host resolves paired native locators and thread summaries", () => {
  const resolve = refFixture();
  for (const props of [
    { conversationId: uuid, hostId: "local" },
    { threadId: uuid, hostId: "local" },
    { id: uuid, hostId: "local" },
    { conversationId: uuid, threadSummary: { id: uuid, hostId: "local" } },
    { conversationId: uuid, threadSummary: { hostId: "local" } },
    { thread: { id: uuid, hostId: "local" } },
    { children: { props: { threadId: uuid, hostId: "local" } } },
    { threadId: `local:${uuid}` },
  ]) assert.equal(resolve(row(uuid, null, props)).host_id, "local", JSON.stringify(props));
  assert.equal(resolve(row(uuid, null, { thread: { id: uuid, hostId: "ssh:fixture" } })).host_id, "ssh:fixture");
  assert.equal(resolve(row(`local:${uuid}`)).host_id, "local");
});

test("unknown, unrelated and conflicting host metadata remains refused", () => {
  const resolve = refFixture();
  for (const props of [
    null,
    { hostId: "local" },
    { threadId: otherUuid, hostId: "local" },
    { conversationId: uuid, hostId: "local", threadSummary: { id: uuid, hostId: "ssh:fixture" } },
    { conversationId: uuid, threadId: otherUuid, hostId: "local" },
    { conversationId: uuid, threadSummary: { id: otherUuid, hostId: "local" } },
  ]) assert.equal(resolve(row(uuid, null, props)).host_id, null, JSON.stringify(props));
  assert.equal(resolve(row(`local:${uuid}`, null, { threadId: uuid, hostId: "ssh:fixture" })).host_id, null);
  const element = row(uuid);
  element.__reactFiber$fixture.return = { pendingProps: { conversationId: otherUuid, hostId: "local" }, return: null };
  assert.equal(resolve(element).host_id, null);
});

// 删除流程（按钮、确认、移除行、新聊天跳转）在独立拓展 session-delete 里。这里只测宿主保留的部分：
// 当前行判定、已删会话的隐藏表与扫描标记、「删除时不再确认」偏好。
function hideFixture() {
  const rows = [row(uuid, "local"), row(otherUuid, "local")];
  const settings: Record<string, unknown> = {};
  const location: any = { href: "", pathname: "", search: "", hash: "" };
  const setLocation = (href: string) => { const url = new URL(href); Object.assign(location, { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash }); };
  setLocation(`app://-/thread/${uuid}`);
  const styles = new Map<string, Element & { id?: string }>();
  const head = { appendChild: (node: Element & { id?: string }) => { node.removed = false; node.remove = () => { node.removed = true; styles.delete(node.id ?? ""); }; styles.set(node.id ?? "", node); return node; } };
  const context = vm.createContext({ Element, HTMLElement: Element, URL, window: { location },
    CSS: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") },
    document: {
      activeElement: null, head,
      querySelector: (selector: string) => rows.find((element) => element.isConnected && selector.includes("data-codex-plus-deleted-session-row") && element.getAttribute("data-codex-plus-deleted-session-row") !== null) ?? null,
      getElementById: (id: string) => styles.get(id) ?? null,
      createElement: () => new Element(),
    }, selectors: { threadTitle: ".title", sidebarThread: "[data-app-action-sidebar-thread-id]" },
    sessionRows: () => rows.filter((element) => element.isConnected),
    codexPlusSettings: () => settings,
  });
  vm.runInContext(`${refHelpers}\n${singleFunction(refs, "locationThreadId")}\n${deletion.slice(deletion.indexOf("  function rowHref(row)"), deletion.indexOf("  function actionGroupFromRow(row)"))}`, context);
  return { context, settings, rows, styles, setLocation };
}

test("route identity must match rather than merely sharing the same pathname", () => {
  const f = hideFixture(); f.rows[0].attributes.delete("data-app-action-sidebar-thread-active");
  f.rows[0].setAttribute("href", `app://-/index.html?thread=${uuid}`);
  f.setLocation(`app://-/index.html?thread=${otherUuid}`);
  assert.equal(f.context.isCurrentSessionRow(f.rows[0], f.context.sessionRefFromRow(f.rows[0])), false);
});

test("hidden deleted threads use one uuid rule per thread until undo (#2614, #2671)", () => {
  const f = hideFixture();
  // 拓展确认本地删除后传入行上的原始 id 与后端返回的规范 uuid。
  const added = f.context.hideDeletedSessionRows(`local:${uuid}`, uuid);
  const style = f.styles.get("codex-plus-deleted-session-rows");
  assert.ok(style, "本地删除后应写入隐藏样式表");
  assert.equal(style.getAttribute("data-codex-plus-ext"), "deleted-session-rows");
  assert.match(style.textContent, new RegExp(`data-app-action-sidebar-thread-id\\$="${uuid}"`));
  assert.doesNotMatch(style.textContent, new RegExp(otherUuid), "不能隐藏其它会话");
  // 非 uuid 的 id 没有后缀可依，退回精确匹配原值。
  f.context.hideDeletedSessionRows("opaque-thread-key");
  assert.match(style.textContent, /data-app-action-sidebar-thread-id="opaque-thread-key"/);
  // 原始 id 与规范 uuid 归并为同一条后缀规则，外加 opaque 精确规则和一条扫描标记规则。
  assert.equal(style.textContent.split("\n").length, 3, "同一会话只留一条规则");
  f.context.unhideDeletedSessionRows([...added, "opaque-thread-key"]);
  assert.equal(f.styles.has("codex-plus-deleted-session-rows"), false, "撤销后应移除样式表");
  // 临时 client id 不进隐藏表。
  assert.deepEqual([...f.context.hideDeletedSessionRows(`client-new-thread:${uuid}`)], []);
});

test("sidebar rebuilds hide rows resolved to a deleted thread until undo (#2671)", () => {
  const f = hideFixture();
  f.context.hideDeletedSessionRows("", uuid);
  // 折叠再展开后 Codex 按缓存重建出的行：属性是临时 id，uuid 只在 React props 里。
  const rebuilt = row("client-new-thread:fixture", "local", { conversationId: uuid, hostId: "local" });
  rebuilt.setAttribute("href", "");
  f.rows.push(rebuilt);
  f.context.filterDeletedSessionRows();
  assert.equal(rebuilt.getAttribute("data-codex-plus-deleted-session-row"), "true");
  assert.equal(f.rows[1].getAttribute("data-codex-plus-deleted-session-row"), null, "其它会话不受影响");
  rebuilt.__reactFiber$fixture.pendingProps = { conversationId: otherUuid, hostId: "local" };
  f.context.filterDeletedSessionRows();
  assert.equal(rebuilt.getAttribute("data-codex-plus-deleted-session-row"), null);
  rebuilt.__reactFiber$fixture.pendingProps = { conversationId: uuid, hostId: "local" };
  f.context.filterDeletedSessionRows();
  assert.equal(rebuilt.getAttribute("data-codex-plus-deleted-session-row"), "true");
  f.context.unhideDeletedSessionRows([uuid]);
  assert.equal(rebuilt.getAttribute("data-codex-plus-deleted-session-row"), null);
});

test("observer callback hides rebuilt rows of a deleted thread before the first paint (#2791)", () => {
  const idle = hideFixture();
  const untouched = row(uuid, "local");
  idle.context.hideDeletedSessionRowsInMutations([{ type: "childList", addedNodes: [untouched], removedNodes: [] }]);
  assert.equal(untouched.getAttribute("data-codex-plus-deleted-session-row"), null, "没有删除记录时不解析任何行");
  const f = hideFixture();
  f.context.hideDeletedSessionRows(uuid, uuid);
  const rebuilt = row("client-new-thread:fixture", "local", { conversationId: uuid, hostId: "local" });
  rebuilt.setAttribute("href", "");
  const sibling = row(otherUuid, "local");
  const group = new Element();
  group.querySelectorAll = () => [rebuilt, sibling];
  f.context.hideDeletedSessionRowsInMutations([{ type: "childList", addedNodes: [group], removedNodes: [] }]);
  assert.equal(rebuilt.getAttribute("data-codex-plus-deleted-session-row"), "true");
  assert.equal(sibling.getAttribute("data-codex-plus-deleted-session-row"), null, "其它会话不受影响");
  rebuilt.__reactFiber$fixture.pendingProps = { conversationId: otherUuid, hostId: "local" };
  f.context.hideDeletedSessionRowsInMutations([{ type: "attributes", target: rebuilt, addedNodes: [], removedNodes: [] }]);
  assert.equal(rebuilt.getAttribute("data-codex-plus-deleted-session-row"), null);
  // 后缀规则不区分大小写，属性里是大写 uuid 的行也由样式表在首帧隐藏。
  assert.match(f.styles.get("codex-plus-deleted-session-rows")!.textContent, new RegExp(`thread-id\\$="${uuid}" i\\]`));
  // 观察器回调先同步过滤，再排常规扫描。
  const startup = shard("99-startup.js");
  const observer = startup.slice(startup.indexOf("new MutationObserver((mutations) => {"));
  const hideAt = observer.indexOf("hideDeletedSessionRowsInMutations(mutations)");
  const scanAt = observer.indexOf("scheduleScan(mutations);");
  assert.ok(hideAt > 0, "观察器回调里要同步过滤已删会话");
  assert.ok(scanAt > hideAt, "过滤要在排常规扫描之前");
});

test("quick delete preference skips confirmation only for local sessions (#48)", () => {
  const f = hideFixture();
  assert.equal(f.context.sessionDeleteSkipsConfirm("local"), false, "默认关闭");
  f.settings.sessionDeleteSkipConfirm = true;
  assert.equal(f.context.sessionDeleteSkipsConfirm("local"), true);
  assert.equal(f.context.sessionDeleteSkipsConfirm("ssh:fixture"), false, "远端会话无法撤销，始终确认");
});

function attachButtonFixture(id: string) {
  class ActionElement extends Element {
    dataset: Record<string, string> = {};
    children: ActionElement[] = [];
    className = "";
    appendChild(child: ActionElement) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
  }
  const element = new ActionElement({ "data-app-action-sidebar-thread-id": id });
  const body = new ActionElement();
  const mounted: string[] = [];
  const items = [
    { id: "delete", scriptKey: "user:my-delete", placement: "inline", uncreated: true },
    { id: "export", scriptKey: "builtin:session-export", placement: "menu" },
    { id: "custom-inline", scriptKey: "fixture", placement: "inline" },
  ].map((item) => ({ ...item, onMount: () => mounted.push(item.id), onActivate() {} }));
  const context = vm.createContext({
    Element: ActionElement,
    selectors: { threadTitle: ".title" },
    document: { body, createElement: () => new ActionElement() },
    codexPlusBackendSettings: {},
    codexPlusRegistry: { rowActions: items },
    codexPlusExtensionItems: (registered: unknown) => registered,
    actionGroupClass: "actions",
    actionButtonClass: "action",
    moreButtonClass: "more",
    moreMenuClass: "menu",
    codexActionGroupVersion: "fixture",
    removeActionGroups: () => { element.children = []; },
    actionGroupFromRow: () => null,
    configureSvgActionButton() {},
    ellipsisIconSvg: () => "",
    sessionRowActionIconMarkup: () => "",
    applyNativeSessionActionStyle() {},
    installMoreButtonEvents() {},
    installSessionMoreMenuAutoClose() {},
    sessionMoreMenuPool: () => body,
    installActionButtonEvents() {},
    syncNativeSessionActionStyle() {},
    installNativeSessionActionStyleSync() {},
    syncActionGroupLayout() {},
    setTimeout() {},
    runCodexPlusExtensionCallback: (_key: string, _name: string, callback: Function) => ({ ok: true, value: callback() }),
    markCodexPlusExtensionNode: (node: ActionElement, key: string) => node.setAttribute("data-codex-plus-ext", key),
    createSessionMoreMenuItem: () => new ActionElement(),
  });
  vm.runInContext(`${refHelpers}\n${singleFunction(actionGroups, "sessionRowActionItems")}\n${singleFunction(extensionHost, "appendCodexPlusExtensionRowActions")}\n${singleFunction(actionGroups, "attachButton")}`, context);
  context.attachButton(element);
  const inline = element.children.flatMap((group) => group.children)
    .map((button) => button.getAttribute("data-codex-plus-row-action")).filter(Boolean);
  const menu = body.children.flatMap((container) => container.children)
    .map((item) => item.dataset.codexPlusExtensionItem);
  return { element, inline, menu, mounted };
}

test("attachButton mounts only native deletion on an uncreated row", () => {
  for (const prefix of ["", "local:"]) {
    const f = attachButtonFixture(`${prefix}client-new-thread:${uuid}`);
    assert.deepEqual(f.inline, ["delete"]);
    assert.deepEqual(f.menu, []);
    assert.deepEqual(f.mounted, ["delete"]);
    assert.equal(f.element.children.length, 1);
  }
});

test("attachButton leaves unknown rows without actions and preserves formal row actions", () => {
  const unknown = attachButtonFixture("");
  assert.deepEqual(unknown.inline, []);
  assert.deepEqual(unknown.menu, []);
  assert.equal(unknown.element.children.length, 0);
  const formal = attachButtonFixture(uuid);
  assert.deepEqual(formal.inline, ["delete", "custom-inline"]);
  assert.deepEqual(formal.menu, ["export"]);
  assert.deepEqual(formal.mounted, ["delete", "custom-inline"]);
});

test("project badges use the project header or matching thread metadata, never a neighbouring thread", () => {
  const lookup = vm.runInNewContext(singleFunction(shard("92-extension-slots.js"), "sessionProjectLabel") + ";sessionProjectLabel");
  const labels = new Map([["repo", "自定义项目名"]]);
  const fixture = (id: string | null, props: object) => ({
    closest: () => id ? { getAttribute: () => id } : null,
    __reactFiber$test: { memoizedProps: props },
  });
  assert.equal(lookup(fixture("repo", {}), uuid, labels), "自定义项目名");
  assert.equal(lookup(fixture(null, { conversationId: uuid, hoverCardSource: { projectId: "repo" } }), uuid, labels), "自定义项目名");
  assert.equal(lookup(fixture(null, { conversationId: uuid, hoverCardProjectLabel: "置顶项目" }), uuid, labels), "置顶项目");
  assert.equal(lookup(fixture(null, { conversationId: otherUuid, hoverCardProjectLabel: "其他项目" }), uuid, labels), "");
});

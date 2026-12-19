import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";

const source = await readFile(new URL("../../../assets/inject/renderer-inject.js", import.meta.url), "utf8");

function functionSource(name: string) {
  const matches = Array.from(source.matchAll(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "gm")));
  assert.ok(matches.length, `missing ${name}`);
  return matches.at(-1)![0];
}

type Row = { id: string; parentElement: Host | null; attributes: Record<string, string>; firstElementChild: null; setAttribute(name: string, value: string): void; getAttribute(name: string): string | null; remove(): void; nextSibling: Row | null };
type Host = { children: Row[]; insertBefore(node: Row, before: Row): void; appendChild(node: Row): void };

/** 只模拟 refreshCodexPlusRailNavigation 用到的那一小块 DOM：一个父容器和里面按顺序排的行。 */
function harness({ rail }: { rail: boolean }) {
  const host: Host = {
    children: [],
    insertBefore(node, before) { node.remove(); this.children.splice(this.children.indexOf(before), 0, node); node.parentElement = this; },
    appendChild(node) { node.remove(); this.children.push(node); node.parentElement = this; },
  };
  const row = (id: string): Row => ({
    id, parentElement: null, attributes: {}, firstElementChild: null,
    setAttribute(name, value) { this.attributes[name] = value; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    remove() { const list = this.parentElement?.children; if (list) list.splice(list.indexOf(this), 1); this.parentElement = null; },
    get nextSibling() { const list = this.parentElement?.children ?? []; return list[list.indexOf(this) + 1] ?? null; },
  });
  const nativeRow = row("native");
  const codexMaxRow = Object.assign(row(rail ? "codex-plus-rail-nav" : "codex-plus-sidebar-nav"), {
    querySelector: (selector: string) => selector === "button" ? "codex-max-button" : null,
  });
  const trailing = row("native-after");
  [nativeRow, codexMaxRow, trailing].forEach((node) => host.appendChild(node));
  const railNode = rail ? { parentElement: host } : null;
  const created: Array<{ kind: string; template: unknown; label: string }> = [];
  const create = (kind: string) => ({ id, template, label }: { id: string; template: unknown; label: string }) => {
    created.push({ kind, template, label });
    return row(id);
  };
  const document = {
    querySelector: (selector: string) => selector === "nav[data-app-navigation-rail]" ? railNode : null,
    querySelectorAll: () => host.children.filter((node) => "data-codex-plus-ext-rail" in node.attributes),
    getElementById: (id: string) => host.children.find((node) => node.id === id) ?? null,
  };
  const entries = [
    { id: "ext:navEntry:board", label: "任务面板", pageId: "ext:page:board", scriptKey: "ext" },
    { id: "ext:navEntry:usage", label: "用量统计", pageId: "ext:page:usage", scriptKey: "ext" },
  ];
  const refresh = new Function(
    "document", "codexPlusRailSelector", "codexPlusSidebarNavId", "codexPlusRailNavId", "codexPlusExtensionRailAttribute",
    "codexPlusExtensionItems", "codexPlusRegistry", "codexPlusRailPrimaryAnchor", "codexPlusRailTemplateButton",
    "codexPlusNavEntryReusable", "createCodexPlusRailButton", "createCodexPlusSidebarNavRow",
    "codexPlusExtensionIconMarkup", "markCodexPlusExtensionNode",
    `${functionSource("codexPlusExtensionRailElementId")}\n${functionSource("refreshCodexPlusRailNavigation")}\nreturn refreshCodexPlusRailNavigation;`,
  )(
    document, "nav[data-app-navigation-rail]", "codex-plus-sidebar-nav", "codex-plus-rail-nav", "data-codex-plus-ext-rail",
    () => entries, { navEntries: new Map(), pages: new Map() }, () => nativeRow, () => "rail-template",
    () => true, create("rail"), create("sidebar"),
    () => "", () => {},
  ) as () => boolean;
  return { refresh, host, created, entries };
}

it("extension page entries become sidebar rows after codex-max when the shell has no icon rail", () => {
  const { refresh, host, created, entries } = harness({ rail: false });

  assert.equal(refresh(), true);
  assert.deepEqual(host.children.map((node) => node.id), [
    "native", "codex-plus-sidebar-nav",
    "codex-plus-ext-rail-ext_navEntry_board", "codex-plus-ext-rail-ext_navEntry_usage",
    "native-after",
  ]);
  // 用 codex-max 那一行当模板，外观才和它一致。
  assert.deepEqual(created, [
    { kind: "sidebar", template: "codex-max-button", label: "任务面板" },
    { kind: "sidebar", template: "codex-max-button", label: "用量统计" },
  ]);
  assert.equal(host.children[2].attributes["data-codex-plus-ext-rail"], "ext:navEntry:board");

  // 每轮扫描都会再调一次：不重复建，顺序不变。
  refresh();
  assert.equal(created.length, 2);
  assert.equal(host.children.length, 5);

  // 拓展注销后入口跟着消失。
  entries.pop();
  refresh();
  assert.deepEqual(host.children.map((node) => node.id), [
    "native", "codex-plus-sidebar-nav", "codex-plus-ext-rail-ext_navEntry_board", "native-after",
  ]);
});

it("extension page entries stay icon-rail buttons when the shell has a rail", () => {
  const { refresh, host, created } = harness({ rail: true });

  assert.equal(refresh(), true);
  assert.deepEqual(created.map(({ kind, template }) => [kind, template]), [["rail", "rail-template"], ["rail", "rail-template"]]);
  assert.deepEqual(host.children.map((node) => node.id), [
    "native", "codex-plus-rail-nav",
    "codex-plus-ext-rail-ext_navEntry_board", "codex-plus-ext-rail-ext_navEntry_usage",
    "native-after",
  ]);
});

it("the sidebar path refreshes extension entries and treats them as its own rows", () => {
  // 没有图标栏的分支也要补拓展入口，否则只有 codex-max 一行。
  assert.match(source, /removeCodexPlusRailNavigation\(\);\s*installCodexPlusSidebarNavigation\(\);[\s\S]{0,120}?refreshCodexPlusRailNavigation\(\);/);
  // 点自己的行不算「点了原生导航」，不该触发关页。
  assert.match(functionSource("installCodexPlusSidebarNavigation"), /closest\("\[data-codex-plus-sidebar-nav\]"\)\) return;/);
  assert.match(functionSource("installCodexPlusPageNavigationCloseHandler"), /nativeSidebarItem\.closest\("\[data-codex-plus-sidebar-nav\]"\)/);
  const row = functionSource("createCodexPlusSidebarNavRow");
  assert.match(row, /wrapper\.dataset\.codexPlusSidebarNav = "true";/);
  assert.match(row, /button\.removeAttribute\("data-active"\);/);
  assert.match(row, /\$\{escapeHtml\(label\)\}/);
  // 选中底色等样式对没有 id 的拓展行同样生效。
  assert.match(source, /:is\(#\$\{codexPlusSidebarNavId\}, \[data-codex-plus-sidebar-nav\]\) button\[data-active="true"\]/);
});

it("recovers a missing registered row without scheduling another scan for moves, replacements or disposal", () => {
  const id = "ext:navEntry:usage";
  const navEntries = new Map([[id, {}]]);
  const row = {
    id: "codex-plus-ext-rail-ext_navEntry_usage", nodeType: 1, isConnected: false,
    getAttribute: (name: string) => name === "data-codex-plus-ext-rail" ? id : null,
  };
  let replacement: object | null = null;
  const scan = new Function(
    "document", "codexPlusRegistry", "codexPlusExtensionRailAttribute",
    "isVirtualizedTurnMutation", "isChatContentMutation", "isExtensionUiNode",
    `${functionSource("shouldScheduleScan")}\nreturn shouldScheduleScan;`,
  )(
    { getElementById: () => replacement }, { navEntries }, "data-codex-plus-ext-rail",
    () => false, () => false, (node: unknown) => node === row,
  );
  const removed = [{ type: "childList", target: { nodeType: 1, isConnected: true }, addedNodes: [], removedNodes: [row] }];
  assert.equal(scan(removed), true, "a native redraw dropped the only entry");
  row.isConnected = true;
  assert.equal(scan(removed), false, "already reinserted");
  row.isConnected = false;
  replacement = {};
  assert.equal(scan(removed), false, "another row already replaced it");
  replacement = null;
  navEntries.clear();
  assert.equal(scan(removed), false, "the extension has unregistered");
});

it("resyncs the open extension after rebuilding its sidebar row, without selecting settings", () => {
  const pageId = "ext:page:usage";
  const calls: unknown[] = [];
  const parent = {};
  const row = { parentElement: parent, querySelector: () => null };
  const nav = { dataset: { codexPlusSidebarNavigationListener: "true" }, querySelectorAll: () => [{ parentElement: parent, querySelector: () => true }] };
  const overlay = { dataset: { codexPlusExtensionPage: pageId } };
  const document = {
    querySelector: (s: string) => s.startsWith("aside.") ? nav : s === ".overlay" ? overlay : null,
    querySelectorAll: () => [],
    getElementById: () => row,
  };
  const install = new Function(
    "document", "selectors", "codexPlusMenuId", "codexPlusSidebarNavId", "codexPlusPageClass",
    "codexPlusNavEntryReusable", "installCodexPlusRailNavigation", "removeCodexPlusRailNavigation",
    "refreshCodexPlusRailNavigation", "setCodexPlusSidebarNavActive", "setCodexPlusExtensionNavActive",
    `${functionSource("codexPlusActiveEntry")}\n${functionSource("installCodexPlusSidebarNavigation")}
     ${functionSource("installCodexPlusNavigationEntries")}\nreturn installCodexPlusNavigationEntries;`,
  )(
    document, {}, "menu", "sidebar", "overlay", () => true, () => false, () => {},
    () => calls.push("refresh"), () => calls.push("settings"), (id: string) => calls.push(id),
  );
  install();
  assert.deepEqual(calls, ["refresh", pageId]);
});

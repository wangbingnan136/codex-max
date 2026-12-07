// 后续建议是官方拓展包（assets/extensions/reply-suggestions）：往 turn/start 与 turn/steer
// 的 input 末尾补隐藏指令，从助手正文里解析 [[next:…]]，只在输入框上方给最后一条完整回复的建议，
// 流式输出时隐藏，点击只填输入框草稿。这里按拓展内核加载包的方式放进沙箱，验证这几件纯逻辑。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const manifest = JSON.parse(
  readFileSync(new URL("../../../assets/extensions/reply-suggestions/codexpp.json", import.meta.url), "utf8"),
) as { id: string; name: string; renderer: string[] };
const source = readFileSync(new URL("../../../assets/extensions/reply-suggestions/main.js", import.meta.url), "utf8");

function fakeNode(tag = "div") {
  const node: any = {
    tag, style: {}, dataset: {}, attributes: {} as Record<string, string>, handlers: {} as Record<string, Function>,
    className: "", title: "", type: "", children: [] as any[], parentElement: null, isConnected: true,
    appendChild(child: any) { node.children.push(child); child.parentElement = node; return child; },
    setAttribute(name: string, value: string) { node.attributes[name] = value; },
    getAttribute(name: string) { return Object.hasOwn(node.attributes, name) ? node.attributes[name] : null; },
    hasAttribute(name: string) { return Object.hasOwn(node.attributes, name); },
    addEventListener(name: string, handler: Function) { node.handlers[name] = handler; },
    remove() {},
    focus() {},
    getBoundingClientRect: () => ({ width: 600, height: 40 }),
  };
  let text = "";
  Object.defineProperty(node, "textContent", {
    get: () => text,
    set: (value: string) => { text = value; if (value === "") node.children.length = 0; },
  });
  return node;
}

/** 一条已渲染的助手消息；`final` 为 false 表示还在流式输出。 */
function assistantNode(text: string, final?: boolean) {
  const node = fakeNode();
  node.setAttribute("data-response-annotation-target", "msg");
  if (final !== undefined) node.setAttribute("data-final-response", String(final));
  node.textContent = text;
  return node;
}

function harness(messages: any[] = [], paragraphs: any[] = []) {
  const intercepts = new Map<string, Function>();
  const scans: Array<() => void> = [];
  const appended: any[] = [];
  const slots: any[] = [];
  const container = fakeNode();
  const editor = fakeNode("div");
  let focused = 0;
  editor.focus = () => { focused += 1; };
  const execCalls: Array<[string, string]> = [];
  const root = fakeNode();
  root.querySelectorAll = (selector: string) =>
    selector.includes("data-response-annotation-target") ? messages : [];
  const document = {
    head: { append: (node: any) => appended.push(node) },
    body: {},
    getElementById: () => null,
    createElement: (tag: string) => fakeNode(tag),
    querySelectorAll: (selector: string) => {
      if (selector.includes("data-codex-composer-root")) return [editor];
      if (selector === ".thread-scroll-container") return [root];
      if (selector.endsWith(" p")) return paragraphs;
      return [];
    },
    execCommand: (command: string, _ui: boolean, text: string) => { execCalls.push([command, text]); return true; },
  };
  const ctx = {
    toast: () => {},
    intercept: (name: string, handler: Function) => intercepts.set(name, handler),
    registerSlot: (definition: any) => {
      slots.push(definition);
      definition.render({ container });
      return () => {};
    },
    onScan: (handler: () => void) => { scans.push(handler); return Object.assign(() => {}, { run: handler }); },
    setInterval: () => () => {},
    effect: (fn: () => (() => void) | void) => fn(),
  };
  const expose = new Function(
    "codexPlus", "document",
    `${source}\nreturn { codexPlusReplySuggestionsInject, codexPlusReplySuggestionsParse, codexPlusReplySuggestionsHideMarkers };`,
  )({ extension: (apply: (value: typeof ctx) => void) => apply(ctx) }, document) as {
    codexPlusReplySuggestionsInject: (params: any) => any;
    codexPlusReplySuggestionsParse: (text: string) => string[];
    codexPlusReplySuggestionsHideMarkers: () => void;
  };
  return {
    expose, intercepts, scans, slots, container, editor, execCalls, appended,
    focused: () => focused,
    refresh: () => scans[0](),
  };
}

test("后续建议：清单登记为 reply-suggestions，默认注入 turn/start 与 turn/steer", () => {
  assert.equal(manifest.id, "reply-suggestions");
  assert.deepEqual(manifest.renderer, ["main.js"]);
  const h = harness();
  const handler = h.intercepts.get("codex/request");
  assert.ok(handler, "注册了 codex/request 中间件");
  const next = (value: any) => value;

  for (const method of ["turn/start", "turn/steer"]) {
    const out: any = handler!({ method, params: { input: [{ type: "text", text: "你好" }] } }, next);
    assert.equal(out.params.input.length, 2);
    assert.deepEqual(out.params.input[0], { type: "text", text: "你好" });
    assert.match(out.params.input[1].text, /^\n\[\[codex-max-next-instruction\]\]/);
    // 同一份参数再走一次不会重复追加。
    assert.equal(h.expose.codexPlusReplySuggestionsInject(out.params).input.length, 2);
  }

  const other: any = handler!({ method: "thread/start", params: { input: [] } }, next);
  assert.equal(other.params.input.length, 0, "其它请求不改");
  const noInput: any = handler!({ method: "turn/start", params: {} }, next);
  assert.deepEqual(noInput.params, {}, "没有 input 时原样放行");
});

test("后续建议：解析 [[next:…]]，去重并最多 4 条", () => {
  const h = harness();
  assert.deepEqual(
    h.expose.codexPlusReplySuggestionsParse("正文\n\n[[next:继续跑实验]] [[next: 先看结果 ]]"),
    ["继续跑实验", "先看结果"],
  );
  assert.deepEqual(h.expose.codexPlusReplySuggestionsParse("[[next:a]] [[next:a]]"), ["a"]);
  assert.deepEqual(
    h.expose.codexPlusReplySuggestionsParse("[[next:1]] [[next:2]] [[next:3]] [[next:4]] [[next:5]]"),
    ["1", "2", "3", "4"],
  );
  assert.deepEqual(h.expose.codexPlusReplySuggestionsParse("正文\n[[next:没闭合"), []);
  assert.deepEqual(h.expose.codexPlusReplySuggestionsParse(""), []);
});

test("后续建议：只藏独立的注入段落和 [[next:…]] 行，不碰正常正文", () => {
  const instruction = { style: {} as Record<string, string>, textContent: "\n[[codex-max-next-instruction]] 隐藏指令" };
  const suggestion = { style: {} as Record<string, string>, textContent: "[[next:继续]] [[next:看结果]]" };
  const body = { style: {} as Record<string, string>, textContent: "正常正文" };
  const prose = { style: {} as Record<string, string>, textContent: "可以写 [[next:示例]] 这种格式" };
  const h = harness([], [instruction, suggestion, body, prose]);
  h.expose.codexPlusReplySuggestionsHideMarkers();
  assert.equal(instruction.style.display, "none");
  assert.equal(suggestion.style.display, "none");
  assert.equal(body.style.display, undefined, "正常正文不动");
  assert.equal(prose.style.display, undefined, "正文中间提到格式也不整段藏");
});

test("后续建议：显示在输入框上方，最后一条完整助手回复才出现，点击填入草稿", () => {
  const reply = assistantNode("正文\n\n[[next:继续实验]] [[next:整理结果]]", true);
  const h = harness([reply]);
  assert.equal(h.slots.length, 1);
  assert.equal(h.slots[0].slot, "composer.above", "不再挂在消息下方");

  const row = h.container.children[0];
  assert.equal(row.className, "codex-plus-reply-suggestions");
  assert.deepEqual(row.children.map((button: any) => button.textContent), ["继续实验", "整理结果"]);
  row.children[0].handlers.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(h.focused(), 1, "先聚焦输入框");
  assert.deepEqual(h.execCalls, [["insertText", "继续实验"]]);
  assert.ok(h.appended.some((node) => node.id === "codex-plus-reply-suggestions-style"));
  assert.equal(h.scans.length, 1, "轻量扫描负责补藏用户气泡里的注入指令");
});

test("后续建议：流式输出、最后一条是用户消息或没有建议时不占位", () => {
  const streaming = assistantNode("正文 [[next:先别显示]]", false);
  const h = harness([streaming]);
  assert.equal(h.container.children.length, 0, "流式输出期间隐藏");

  streaming.setAttribute("data-final-response", "true");
  h.refresh();
  assert.equal(h.container.children.length, 1, "完成后补上");

  const user = fakeNode();
  user.setAttribute("data-local-conversation-user-anchor", "user");
  const h2 = harness([assistantNode("正文", true), user]);
  assert.equal(h2.container.children.length, 0, "新一轮用户消息出现后不显示上一轮建议");

  const none = harness([assistantNode("只有正文", true)]);
  assert.equal(none.container.children.length, 0, "没有合法建议时不画空行");
});

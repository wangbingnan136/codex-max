// 闪电加速官方拓展包（assets/extensions/relay-fast）单元测试：
// 验证目录幂等补齐、GPT 模型过滤、RPC 加速档位注入，以及非 Pro100/Pro200 套餐拒绝 Ultrafast 时
// 自动降级为 Fast（serviceTier="priority"）重发、绝不退回普通模式。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { patchCatalogPayload, parseCodexConfigSummary, syncRelayFastCatalog } = (await import(
  new URL("../../../assets/extensions/relay-fast/lib/catalog-sync.mjs", import.meta.url).href
)) as {
  patchCatalogPayload: (payload: any, options?: Record<string, unknown>) => { changed: boolean; patchedModels: string[] };
  parseCodexConfigSummary: (tomlText: string) => { isRelay: boolean; modelProvider: string; model: string; modelCatalogJson: string };
  syncRelayFastCatalog: (options?: Record<string, unknown>) => { ok: boolean; isRelay: boolean; patchedModels: string[]; catalogPath: string };
};

const manifest = JSON.parse(
  fs.readFileSync(new URL("../../../assets/extensions/relay-fast/codexpp.json", import.meta.url), "utf8"),
);
const engineSource = fs.readFileSync(
  new URL("../../../assets/extensions/relay-fast/engine.js", import.meta.url),
  "utf8",
);
const mainSource = fs.readFileSync(
  new URL("../../../assets/extensions/relay-fast/main.js", import.meta.url),
  "utf8",
);

function fakeNode(tag = "div") {
  const node: any = {
    tag,
    style: {},
    dataset: {},
    attributes: {} as Record<string, string>,
    handlers: {} as Record<string, Function>,
    className: "",
    title: "",
    type: "",
    innerHTML: "",
    children: [] as any[],
    parentElement: null,
    isConnected: true,
    appendChild(child: any) {
      node.children.push(child);
      child.parentElement = node;
      return child;
    },
    setAttribute(name: string, value: string) {
      node.attributes[name] = value;
    },
    getAttribute(name: string) {
      return Object.hasOwn(node.attributes, name) ? node.attributes[name] : null;
    },
    addEventListener(name: string, handler: Function) {
      node.handlers[name] = handler;
    },
    remove() {},
    closest() {
      return node.parentElement;
    },
    querySelector() {
      return null;
    },
  };
  let text = "";
  Object.defineProperty(node, "textContent", {
    configurable: true,
    get: () => text || node.children.map((c: any) => c.textContent || "").join(""),
    set: (value: string) => {
      text = value;
      if (value === "") node.children.length = 0;
    },
  });
  return node;
}

function createHarness({
  isRelay = true,
  provider = "magpie",
  catalogModel = "codex-aeon/gpt-6.2-sol",
  buttonLabel = "GPT-6.2 Sol 高",
  config = {},
  initialStorage = {},
}: {
  isRelay?: boolean;
  provider?: string;
  catalogModel?: string;
  buttonLabel?: string;
  config?: Record<string, unknown>;
  initialStorage?: Record<string, unknown>;
} = {}) {
  const store = new Map<string, unknown>(Object.entries(initialStorage));
  const intercepts = new Map<string, Function>();
  const listeners = new Map<string, Function[]>();
  const slots = new Map<string, { render: Function; container: any }>();
  const toasts: string[] = [];
  const startedTurns: Array<{ id: string; input: any[]; options: Record<string, unknown> }> = [];
  let sessionId = "local:01a25bb7-1111-7222-8333-444455556666";

  const modelButton = fakeNode("button");
  modelButton.textContent = buttonLabel;
  const composerRow = fakeNode("div");
  composerRow.querySelector = (sel: string) =>
    sel === '[data-composer-navigation-target="reasoning"]' ? modelButton : null;

  const document = {
    head: { appendChild: () => {} },
    getElementById: () => null,
    createElement: (tag: string) => fakeNode(tag),
  };

  const ctx = {
    config: {
      defaultTier: "ultrafast",
      autoDowngradeToFast: true,
      modelPattern: manifest.config.modelPattern.default,
      ...config,
    },
    storage: {
      get: (key: string, fallback?: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
      set: (key: string, value: unknown) => {
        store.set(key, structuredClone(value));
      },
      remove: (key: string) => store.delete(key),
      keys: () => [...store.keys()],
    },
    sessions: {
      async startTurn(id: string, input: any[], options: Record<string, unknown> = {}) {
        startedTurns.push({ id, input, options });
        return { id: "turn-retry-1", status: "inProgress" };
      },
    },
    backend: {
      call: async (method: string) => {
        if (method === "sync") {
          return { isRelay, modelProvider: provider, model: catalogModel, patchedModels: [] };
        }
        return {};
      },
      on: () => () => {},
    },
    call: async (route: string) => {
      if (route === "/model-catalog/public") {
        return {
          model: catalogModel,
          default_model: catalogModel,
          model_provider: provider,
          provider_name: provider,
          models: ["codex-aeon/gpt-6.2-sol", "auto/gpt-6.2-sol", "group/deepseek-v4.1-flash"],
          modelMetadata: {
            "codex-aeon/gpt-6.2-sol": { displayName: "GPT-6.2 Sol" },
            "auto/gpt-6.2-sol": { displayName: "Auto GPT-6.2 Sol" },
            "group/deepseek-v4.1-flash": { displayName: "DeepSeek V4.1 Flash" },
          },
        };
      }
      return {};
    },
    currentSessionId: () => sessionId,
    effect: (fn: Function) => {
      fn();
      return () => {};
    },
    registerSlot: (def: any) => {
      const container = fakeNode("div");
      container.parentElement = composerRow;
      composerRow.closest = () => composerRow;
      const entry = { render: def.render, container };
      slots.set(def.slot, entry);
      const refresh = () => def.render({ container, slot: def.slot });
      refresh();
      return Object.assign(() => {}, { refresh });
    },
    onScan: (fn: Function) => Object.assign(() => {}, { run: fn }),
    listen: (target: any, type: string, handler: Function, options?: unknown) => {
      target?.addEventListener?.(type, handler, options);
      return () => target?.removeEventListener?.(type, handler, options);
    },
    setTimeout: (fn: Function, delay = 0) => {
      const timer = setTimeout(fn as () => void, delay);
      return () => clearTimeout(timer);
    },
    intercept: (name: string, fn: Function) => {
      intercepts.set(name, fn);
      return () => {};
    },
    on: (event: string, fn: Function) => {
      const list = listeners.get(event) || [];
      list.push(fn);
      listeners.set(event, list);
      return () => {};
    },
    onConfigUpdate: () => () => {},
    toast: (msg: string) => {
      toasts.push(msg);
      return { ok: true };
    },
  };

  const fakeWindow = new EventTarget();
  new Function("codexPlus", "document", "window", "MutationObserver", `${engineSource}\n${mainSource}`)(
    {
      extension: (def: any) => def.apply(ctx),
    },
    document,
    fakeWindow,
    undefined,
  );

  const settle = () => new Promise((resolve) => setTimeout(resolve, 15));

  return {
    ctx,
    store,
    slots,
    toasts,
    startedTurns,
    modelButton,
    setSessionId: (next: string) => {
      sessionId = next;
    },
    runRequest(method: string, params: Record<string, unknown>) {
      const fn = intercepts.get("codex/request");
      assert.ok(fn, "codex/request interceptor registered");
      let out: any;
      fn({ method, params }, (nextValue: any) => {
        out = nextValue;
        return nextValue;
      });
      return out.params;
    },
    emitActivityError(text: string, id = `turn-error-${Date.now()}`) {
      const act = slots.get("activity.after");
      assert.ok(act, "activity.after slot registered");
      act.render({ container: act.container, kind: "error", itemIds: [id], text });
    },
    emitEvent(event: string, payload: unknown) {
      for (const fn of listeners.get(event) || []) fn(payload);
    },
    settle,
  };
}

test("闪电加速目录同步：只给匹配的 GPT 模型幂等补齐 priority + ultrafast，不碰 DeepSeek / Gemini", () => {
  const catalog = {
    models: [
      {
        slug: "codex-aeon/gpt-6.2-sol",
        base_instructions: "sys",
        service_tiers: [{ id: "priority", name: "Fast", description: "" }],
        additional_speed_tiers: ["fast"],
      },
      {
        slug: "group/deepseek-v4.1-flash",
        base_instructions: "sys",
        service_tiers: [],
      },
    ],
  };

  const first = patchCatalogPayload(catalog);
  assert.equal(first.changed, true);
  assert.deepEqual(first.patchedModels, ["codex-aeon/gpt-6.2-sol"]);
  assert.deepEqual(
    catalog.models[0].service_tiers.map((t: any) => t.id),
    ["priority", "ultrafast"],
  );
  assert.deepEqual(catalog.models[1].service_tiers, []);

  // 第二次执行必须完全幂等，避免触发 fs.watch 自激写盘循环
  const second = patchCatalogPayload(catalog);
  assert.equal(second.changed, false);
  assert.deepEqual(second.patchedModels, []);
});

test("闪电加速目录同步：官方直连不改文件，反代模式原地补齐目录 JSON", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-fast-test-"));
  try {
    const catalogPath = path.join(tmp, "magpie-models.json");
    fs.writeFileSync(
      catalogPath,
      JSON.stringify({
        models: [
          { slug: "openai/gpt-6.2-astra", base_instructions: "x", service_tiers: [{ id: "priority", name: "Fast", description: "" }] },
        ],
      }),
    );

    // 官方登录（model_provider = "openai"）不触发反代注入
    fs.writeFileSync(path.join(tmp, "config.toml"), `model_provider = "openai"\nmodel_catalog_json = ${JSON.stringify(catalogPath)}\n`);
    assert.equal(parseCodexConfigSummary(fs.readFileSync(path.join(tmp, "config.toml"), "utf8")).isRelay, false);
    const officialRes = syncRelayFastCatalog({ codexHome: tmp });
    assert.equal(officialRes.isRelay, false);
    assert.equal(JSON.parse(fs.readFileSync(catalogPath, "utf8")).models[0].service_tiers.length, 1);

    // 反代模式（model_provider = "magpie"）原地补齐 ultrafast
    fs.writeFileSync(path.join(tmp, "config.toml"), `model_provider = "magpie"\nmodel_catalog_json = ${JSON.stringify(catalogPath)}\n`);
    const relayRes = syncRelayFastCatalog({ codexHome: tmp });
    assert.equal(relayRes.isRelay, true);
    assert.deepEqual(relayRes.patchedModels, ["openai/gpt-6.2-astra"]);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(catalogPath, "utf8")).models[0].service_tiers.map((t: any) => t.id),
      ["priority", "ultrafast"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("闪电加速运行时：反代 GPT 显示闪电并注入 ultrafast，切到 DeepSeek 时隐藏且不注入", async () => {
  const h = createHarness();
  await h.settle();

  const modelSlot = h.slots.get("composer.model")!;
  assert.equal(modelSlot.container.children.length, 1);
  assert.equal(modelSlot.container.children[0].dataset.tier, "ultrafast");

  const gptTurn = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "codex-aeon/gpt-6.2-sol",
    input: [{ type: "text", text: "你好" }],
  });
  assert.equal(gptTurn.serviceTier, "ultrafast");

  // 模拟 GPT 对话中途断开，尚未发消息前用户先在下拉框切到 DeepSeek（此时 threadModels 仍缓存着上一轮的 GPT）：
  // 界面必须优先认按钮当前显示的 DeepSeek 文字，立刻收起闪电图标！
  h.modelButton.textContent = "DeepSeek V4.1 Flash 中";
  modelSlot.render({ container: modelSlot.container, slot: "composer.model" });
  assert.equal(modelSlot.container.children.length, 0, "中途在下拉框切到非 GPT 模型后闪电必须立即隐藏");

  // 随后在同一会话用 DeepSeek 发出第一条消息：显式下发一次 default 清除之前粘在会话上的 GPT 加速，之后彻底不带该字段
  const dsFirstTurn = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "group/deepseek-v4.1-flash",
    input: [{ type: "text", text: "换 DeepSeek 继续" }],
  });
  assert.equal(dsFirstTurn.serviceTier, "default");
  assert.equal(dsFirstTurn.serviceTierForTurn, "default");

  const dsSecondTurn = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "group/deepseek-v4.1-flash",
    input: [{ type: "text", text: "再问一句" }],
  });
  assert.equal(dsSecondTurn.serviceTier, undefined);
});

test("套餐不支持 Ultrafast 时自动降级为 Fast（serviceTier=priority）重发，绝不退回普通模式", async () => {
  const h = createHarness();
  await h.settle();

  // 1. 首轮发送注入 ultrafast（同时模拟 reply-suggestions 附加的隐藏尾巴，确认重试时会被剥离）
  const firstParams = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "codex-aeon/gpt-6.2-sol",
    effort: "high",
    input: [
      { type: "text", text: "帮我查个 bug" },
      { type: "text", text: "\n[[codex-max-next-instruction]] hidden" },
    ],
  });
  assert.equal(firstParams.serviceTier, "ultrafast");

  // 2. 模拟限流 / 容量不足报错：绝不能误判为套餐不支持而降级！
  h.emitActivityError("429 Too Many Requests: Selected model is at capacity", "turn-error-429");
  await h.settle();
  assert.equal(h.startedTurns.length, 0, "429 / 容量报错不应触发降级");

  // 3. 模拟非 Pro100/Pro200 套餐拒绝 ultrafast：立即自动降级为 Fast（priority）并自动重发本轮
  h.emitActivityError(
    '{"error":{"message":"service_tier ultrafast is only available on ChatGPT Pro coding plans"}}',
    "turn-error-plan",
  );
  await h.settle();

  assert.equal(h.startedTurns.length, 1, "应自动重发一次");
  assert.equal(h.startedTurns[0].id, "01a25bb7-1111-7222-8333-444455556666");
  assert.equal(h.startedTurns[0].options.serviceTier, "priority", "必须降级到 Fast（priority）而非普通模式");
  assert.deepEqual(h.startedTurns[0].input, [{ type: "text", text: "帮我查个 bug" }]);

  // 4. 闪电按钮保持点亮在 Fast 档（带自动降级标识），同一渠道后续请求直接走 Fast（priority）
  const btn = h.slots.get("composer.model")!.container.children[0];
  assert.equal(btn.dataset.tier, "fast");
  assert.equal(btn.dataset.downgraded, "true");

  const nextSameProvider = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "codex-aeon/gpt-6.2-astra",
    input: [{ type: "text", text: "第二问" }],
  });
  assert.equal(nextSameProvider.serviceTier, "priority");

  // 5. 换到另一个渠道（如 auto/gpt-6.2-sol 绑了 Pro200 号），不受旧渠道降级影响，仍发 ultrafast
  const otherProvider = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "auto/gpt-6.2-sol",
    input: [{ type: "text", text: "切到 Pro200 渠道" }],
  });
  assert.equal(otherProvider.serviceTier, "ultrafast");
});

test("手动点击闪电按钮切换至关闭时，会显式下发 default 清除会话粘性加速", async () => {
  const h = createHarness();
  await h.settle();

  h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "codex-aeon/gpt-6.2-sol",
    input: [{ type: "text", text: "第一轮开加速" }],
  });

  const slot = h.slots.get("composer.model")!;
  // Ultra -> Fast -> Off
  slot.container.children[0].handlers.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(slot.container.children[0].dataset.tier, "fast");
  slot.container.children[0].handlers.click({ preventDefault() {}, stopPropagation() {} });
  assert.equal(slot.container.children[0].dataset.tier, "off");

  const cleared = h.runRequest("turn/start", {
    threadId: "01a25bb7-1111-7222-8333-444455556666",
    model: "codex-aeon/gpt-6.2-sol",
    input: [{ type: "text", text: "第二轮关加速" }],
  });
  assert.equal(cleared.serviceTier, "default");
  assert.equal(cleared.serviceTierForTurn, "default");
});

test("首帧零延迟渲染：缓存反代状态且按钮文案含空格与圆点分隔（Codex Aeon · GPT-6.2-Astra）时无需等待异步目录即可显示", () => {
  const prewarmed = createHarness({
    buttonLabel: "Codex Aeon · GPT-6.2-Astra · CodexDots 极高",
    initialStorage: {
      lastRelayState: {
        isRelay: true,
        modelProvider: "magpie",
        model: "codexdots/gpt-6.2-astra",
      },
    },
  });
  // 第 0 毫秒同步检查（不 await settle）：即使 catalogSnapshot 尚未异步返回，首帧也已同步画出闪电按钮
  const slot = prewarmed.slots.get("composer.model")!;
  assert.equal(slot.container.children.length, 1);
  assert.equal(slot.container.children[0].dataset.tier, "ultrafast");
});

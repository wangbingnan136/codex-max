const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

const source = readFileSync(join(__dirname, "renderer-inject.js"), "utf8");
function part(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + 1);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

// 26.1215 的数字脚本只导出打包器。真实模块都在缓存里，请求类只由作用域中的 signal-family 持有。
function fixture() {
  const calls = [], imports = [], events = [], captures = [];
  const window = { setTimeout() {} };
  const url = "app://-/assets/123.abcdef.js";
  const scripts = [url, "https://example.invalid/assets/123.abc.js"].map(src => ({ src, type: "module" }));
  class Client {
    hostId = "local";
    async sendRequest(method, params, options, signal) {
      if (this.disposed) throw Error("AppServerRequestClient is missing a message dispatcher");
      return this.createRequest(method, params, options, signal);
    }
    createRequest(method, params, options, signal) {
      return { method, params, options, signal, host: this.hostId };
    }
  }
  const client = new Client();
  const subs = new Map();
  const dispatcher = {
    dispatchMessage(type, payload) { return { type, ...payload }; },
    subscribe(type, fn) {
      subs.set(type, fn);
      return () => subs.delete(type);
    },
  };
  const atom = { kind: "signal-family", scope: {} };
  const scope = { scope: atom.scope, get(key, host) {
    assert.equal(key, atom);
    assert.equal(host, "local");
    return client;
  } };
  const runtime = {
    m: {
      msg() {
        class Dispatcher {
          static getInstance() {}
          dispatchMessage() {}
          subscribe() {}
        }
        throw Error("mcp-request-delivery");
      },
      req() { throw Error("AppServerRequestClient is missing a message dispatcher"); },
      unrelated() { throw Error("must not execute a factory"); },
    },
    c: {
      msg: { exports: { randomKey: dispatcher } },
      req: { exports: { x: atom } },
      unrelated: { get exports() { throw Error("unrelated exports must not be read"); } },
    },
  };
  const code = [
    part("  const codexServiceTierRequestOverrideVersion =", "  [\"__codexPlusHtmlCenteredThreadWidth"),
    part("  const codexServiceTierModulePromises =", "  function codexSettingStorageFromModule("),
    part("  function applyCodexServiceTierRequestOverride(", "  async function loadBackendSettingsState("),
    part("  function dispatchCodexPlusMessage(", "  function uniqueValues("),
    part("  function codexThreadModelRequestState(", "  function threadIdVariants("),
    part("  function installCodexExtensionEventBridge(", "  function codexPlusApplyExtensionRequestMiddleware("),
  ].join("\n").replaceAll("import(", "importModule(");
  const run = new Function("window", "document", "performance", "importModule", "scope", "events", "calls", "captures", `
    const codexPlusRuntimeGeneration = window.__codexPlusRuntimeGeneration = (window.__codexPlusRuntimeGeneration || 0) + 1;
    const codexPlusInjectionStillCurrent = () => window.__codexPlusRuntimeGeneration === codexPlusRuntimeGeneration;
    const codexPlusNativeUsers = new Set(["fixture"]);
    const codexPlusExtensionInterceptors = new Set(["codex/exchange"]);
    const codexPlusFindAppScope = () => scope;
    const codexPlusExtensionWantsRequestMiddleware = () => true;
    const codexPlusApplyExtensionRequestMiddleware = (method, params) => {
      calls.push(["request", codexPlusRuntimeGeneration, method]);
      return { ...params, serviceTier: "priority" };
    };
    const codexPlusRunWaterfall = (key, value) => {
      calls.push([key, codexPlusRuntimeGeneration, value.method]);
      return value;
    };
    const codexPlusEmitExtensionEvent = key => calls.push([key, codexPlusRuntimeGeneration]);
    const sendCodexPlusDiagnostic = (key, value) => events.push([key, value]);
    const postJson = async path => captures.push(path);
    const registerNativeHostClient = () => true;
    const fetch = async () => ({ ok: false });
    ${code}
    return async function scan() {
      installCodexServiceTierDispatcherPatch();
      ensureCodexAppServerRuntimeInstalls();
      await Promise.all([serviceTierDispatcherPatchPromise, appServerModelRequestPatchPromise]);
    };
  `);
  const inject = () => run(window, { scripts, querySelectorAll: () => [] }, { getEntriesByType: () => [] },
    async src => {
      imports.push(src);
      assert.equal(src, url);
      return { __webpack_require__: runtime };
    }, scope, events, calls, captures);
  return { inject, client, dispatcher, events, calls, captures, imports, window, runtime, atom, subs, scripts };
}

test("numeric modules install both hooks and keep the native request signature", async () => {
  const h = fixture();
  const scan = h.inject();
  await Promise.all([scan(), scan()]);
  assert.ok(h.window.__codexServiceTierRequestOverrideInstalled, JSON.stringify(h.events));
  assert.ok(h.window.__codexPlusAppServerModelRequestPatchInstalled);
  assert.deepEqual(h.captures, []);
  assert.equal(h.imports.length, 1);
  assert.equal(h.events.some(([event]) => /failed|skipped|not_found/.test(event)), false);
  const result = h.dispatcher.dispatchMessage("mcp-request", { request: { method: "turn/start", params: {} } });
  assert.equal(result.request.params.serviceTier, "priority");
  const signal = {}, opts = { timeoutMs: 9000 };
  const request = await h.client.sendRequest("thread/start", { model: "test" }, opts, signal);
  assert.equal(request.signal, signal);
  assert.equal(request.options, opts);
  assert.equal(request.host, "local");
  assert.equal(request.params.serviceTier, "priority");
  assert.deepEqual(h.calls, [["request", 1, "turn/start"], ["codex/exchange", 1, "thread/start"], ["request", 1, "thread/start"]]);
  const remote = new h.client.constructor();
  remote.hostId = "remote-ssh:fixture";
  assert.equal((await remote.sendRequest("model/list", {})).host, remote.hostId);
});

test("discovers modules loaded after the initial scan without rerunning the entry", async () => {
  const h = fixture();
  const cache = h.runtime.c;
  h.runtime.c = {};
  const scan = h.inject();
  await scan();
  assert.equal(h.window.__codexServiceTierRequestOverrideInstalled, undefined);
  assert.equal(h.window.__codexPlusAppServerModelRequestPatchInstalled, undefined);
  // 旧版资源路径在 8 轮后停止全量查找，晚到的数字模块仍应能恢复。
  for (let i = 0; i < 11; i++) await scan();
  h.runtime.c = cache;
  await scan();
  assert.ok(h.window.__codexServiceTierRequestOverrideInstalled);
  assert.ok(h.window.__codexPlusAppServerModelRequestPatchInstalled);
  assert.equal(h.imports.length, 1);
});

test("keeps legacy capture available without a numeric module entry", async () => {
  const h = fixture();
  h.scripts.shift();
  const scan = h.inject();
  await scan();
  await scan();
  assert.deepEqual(h.imports, []);
  assert.deepEqual(h.captures, ["/extensions/request-capture"]);
});

test("reinjection replaces stale handlers without stacking wrappers or subscriptions", async () => {
  const h = fixture();
  await h.inject()();
  await h.inject()();
  await h.client.sendRequest("turn/start", {});
  h.dispatcher.dispatchMessage("start-thread-for-host", {});
  h.subs.get("turn/started")?.({});
  assert.deepEqual(h.calls, [
    ["codex/exchange", 2, "turn/start"], ["request", 2, "turn/start"],
    ["request", 2, "thread/start"], ["codex/turn/started", 2],
  ]);
});

test("does not wrap an unrelated client or a read-only prototype", async () => {
  for (const bad of ["unrelated", "readonly", "foreign", "readonly-create"]) {
    const h = fixture();
    if (bad === "unrelated") h.runtime.c.req.exports.x = { ...h.atom, scope: {} };
    else if (bad === "foreign") h.client.hostId = "other";
    else if (bad === "readonly-create") Object.defineProperty(Object.getPrototypeOf(h.client), "createRequest", { writable: false });
    else Object.freeze(Object.getPrototypeOf(h.client));
    const original = h.client.sendRequest;
    await h.inject()();
    assert.equal(h.client.sendRequest, original);
    assert.equal(h.window.__codexPlusAppServerModelRequestPatchInstalled, undefined);
    assert.equal(h.window.__codexPlusAppServerClientClass, undefined);
    assert.ok(h.captures.includes("/extensions/request-capture"));
  }
});

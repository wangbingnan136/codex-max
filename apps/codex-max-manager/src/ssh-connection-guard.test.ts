import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../../assets/inject/renderer-inject/83-ssh-connection-guard.js", import.meta.url), "utf8");
const { create, subscribe } = new Function(`${source}\nreturn { create: createCodexSshConnectionGuard, subscribe: subscribeCodexSshConnectionGuard };`)();
const A = "remote-ssh-discovered:alpha";
const B = "remote-ssh-codex-managed:beta";
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const host = (id: string, autoConnect = true) => ({ hostId: id, displayName: id, autoConnect });

function harness(options: { failures?: Map<string, number>; getState?: (id: string) => Promise<unknown>; setAutoConnect?: (request: any) => Promise<unknown> } = {}) {
  const failures = options.failures ?? new Map<string, number>();
  const writes: any[] = [];
  const paused: string[] = [];
  const errors: unknown[] = [];
  const guard = create({
    failures,
    getState: options.getState ?? (async () => ({ state: "disconnected" })),
    setAutoConnect: options.setAutoConnect ?? (async (request: any) => {
      writes.push(request);
      return { remoteConnections: [host(request.hostId, false)] };
    }),
    onPaused: (id: string) => paused.push(id),
    onError: (error: unknown) => errors.push(error),
  });
  guard.catalog({ ssh: [host(A), host(B)] });
  const state = (id: string, value: string | null) => guard.state(id, value === null ? null : { state: value });
  const fail = (id = A) => {
    state(id, "connecting");
    state(id, "error");
    state(id, "disconnected");
  };
  return { guard, failures, writes, paused, errors, state, fail };
}

test("真实连接事件序列：第三次失败才关闭，进程清理不清零，同一错误不重复计数", async () => {
  const h = harness();
  h.state(A, "error"); // 订阅时的旧快照不是一次新失败。
  h.fail();
  h.state(A, "error");
  h.state(A, "error");
  h.state(A, null);
  h.fail();
  await flush();
  assert.equal(h.failures.get(A), 2);
  assert.deepEqual(h.writes, []);
  h.fail();
  await flush();
  assert.deepEqual(h.writes, [{ hostId: A, autoConnect: false }]);
  assert.deepEqual(h.paused, [A]);
  h.fail();
  await flush();
  assert.equal(h.writes.length, 1);
});

test("不同主机独立计数，成功连接清零，手动重新启用有新的三次机会", async () => {
  const h = harness();
  h.fail(A); h.fail(B); h.fail(A);
  h.state(A, "connected");
  assert.equal(h.failures.has(A), false);
  h.fail(A); h.fail(A);
  await flush();
  assert.equal(h.writes.length, 0);
  assert.equal(h.failures.get(B), 1);
  h.fail(A);
  await flush();
  h.guard.catalog({ ssh: [host(A, false), host(B)] });
  h.guard.catalog({ ssh: [host(A), host(B)] });
  h.fail(A); h.fail(A);
  await flush();
  assert.equal(h.writes.length, 1);
  h.fail(A);
  await flush();
  assert.equal(h.writes.length, 2);
});

test("不处理本地、WSL、手机远控、已停用或不在SSH目录内的主机", async () => {
  const h = harness();
  const ignored = ["local", "remote-wsl:ubuntu", "remote-control:phone", "remote-ssh:missing", B];
  h.guard.catalog({ ssh: [host(A), host(B, false), ...ignored.slice(0, 3).map((id) => host(id))] });
  for (const id of ignored) for (let i = 0; i < 4; i++) h.fail(id);
  await flush();
  assert.equal(h.writes.length, 0);
  assert.equal(h.failures.size, 0);
});

test("重注入保留主机次数；暂停时仍核对最新状态", async () => {
  const h = harness();
  h.fail(); h.fail(); h.guard.dispose();
  const next = harness({ failures: h.failures });
  next.fail();
  await flush();
  assert.equal(next.writes.length, 1);
  const recovered = harness({ getState: async () => ({ state: "connected" }) });
  recovered.fail(); recovered.fail(); recovered.fail();
  await flush();
  assert.equal(recovered.writes.length, 0);
  assert.equal(recovered.failures.has(A), false);
});

test("异步核对期间成功、手动开关、卸载或新一轮连接时，不执行过期的暂停", async () => {
  for (const action of ["connected", "manual-toggle", "dispose", "connecting"]) {
    let resolve!: (snapshot: unknown) => void;
    const h = harness({ getState: () => new Promise((r) => { resolve = r; }) });
    h.fail(); h.fail(); h.fail();
    if (action === "manual-toggle") {
      h.guard.catalog({ ssh: [host(A, false), host(B)] });
      h.guard.catalog({ ssh: [host(A), host(B)] });
    } else if (action === "dispose") h.guard.dispose();
    else h.state(A, action);
    resolve({ state: "disconnected" });
    await flush();
    assert.deepEqual(h.writes, [], action);
  }
});

test("关闭失败或回执不确认时不报成功；下一次真实失败可以重试关闭", async () => {
  let calls = 0;
  const h = harness({ setAutoConnect: async () => {
    calls += 1;
    if (calls === 1) throw Error("RPC unavailable");
    return { remoteConnections: [host(A, calls === 2)] };
  } });
  h.fail(); h.fail(); h.fail(); await flush();
  assert.equal(h.paused.length, 0);
  h.fail(); await flush();
  assert.equal(h.paused.length, 0);
  h.fail(); await flush();
  assert.equal(h.errors.length, 2);
  assert.deepEqual(h.paused, [A]);
});

test("关闭请求返回前先收到目录变化，仍只通知一次；随后手动开启不被旧回执覆盖", async () => {
  for (const reenable of [false, true]) {
    let resolve!: (result: unknown) => void;
    const h = harness({ setAutoConnect: () => new Promise((r) => { resolve = r; }) });
    h.fail(); h.fail(); h.fail(); await flush();
    h.guard.catalog({ ssh: [host(A, false), host(B)] });
    if (reenable) h.guard.catalog({ ssh: [host(A), host(B)] });
    resolve({ remoteConnections: [host(A, false)] });
    await flush();
    assert.equal(h.paused.length, reenable ? 0 : 1);
    assert.equal(h.failures.has(A), false);
  }
});

test("卸载时取消全部原生订阅，异步返回的订阅也回收", async () => {
  for (const pending of [false, true]) {
    const controller = new AbortController();
    const h = harness();
    const released: string[] = [];
    let resolve!: (value: unknown) => void;
    let subscribedState = false;
    const ticket = (name: string) => ({ [Symbol.dispose]: () => released.push(name) });
    const services = {
      remoteConnections: { catalog: { subscribe: async (callback: any) => {
        callback({ ssh: [host(A)] });
        if (pending) return new Promise((r) => { resolve = r; });
        return ticket("catalog");
      } } },
      appServerLifecycle: { subscribeConnectionState: async () => { subscribedState = true; return ticket("states"); } },
    };
    const promise = subscribe(services, h.guard, controller.signal, (e: unknown) => h.errors.push(e));
    if (pending) { controller.abort(); resolve(ticket("catalog")); }
    const dispose = await promise;
    controller.abort(); dispose();
    assert.deepEqual(released.sort(), pending ? ["catalog"] : ["catalog", "states"]);
    assert.equal(subscribedState, !pending);
    h.fail(); h.fail(); h.fail(); await flush();
    assert.deepEqual(h.writes, []);
  }
});

test("内置拓展等待设置加载、尊重总开关，单次订阅并在停用后释放窗口锁", async () => {
  let catalogCallback: any;
  let stateCallback: any;
  let locks = 0;
  let unlocks = 0;
  let subscriptions = 0;
  let releases = 0;
  const writes: any[] = [];
  const errors: string[] = [];
  const events = new Map<string, () => void>();
  const cleanups: Array<() => void> = [];
  const ticket = () => ({ [Symbol.dispose]: () => { releases++; } });
  const services = {
    windowAppServerEvents: "all",
    remoteConnections: {
      catalog: { subscribe: async (fn: any) => { subscriptions++; catalogCallback = fn; fn({ ssh: [host(A)] }); return ticket(); } },
      getState: async () => ({ state: "disconnected" }),
      setAutoConnect: async (request: any) => { writes.push(request); return { remoteConnections: [host(A, false)] }; },
    },
    appServerLifecycle: { subscribeConnectionState: async (fn: any) => { subscriptions++; stateCallback = fn; return ticket(); } },
  };
  const settings = { enhancementsEnabled: true };
  const start = new Function("window", "navigator", "codexHostServices", "codexPlusBackendSettings", `${source}
    let codexPlusBackendSettingsLoaded = false;
    return {start:codexPlusSshConnectionGuardExtension, loaded(){codexPlusBackendSettingsLoaded=true;}};
  `)({}, { locks: { request: async (_name: string, _options: any, fn: () => Promise<void>) => { locks++; try { await fn(); } finally { unlocks++; } } } }, async () => services, settings);
  start.start({
    on: (name: string, fn: () => void) => events.set(name, fn),
    effect: (fn: () => () => void) => cleanups.push(fn()),
    fail: (message: string) => errors.push(message),
    toast: () => {},
  });
  assert.equal(locks, 0);
  start.loaded(); events.get("settings/loaded")!(); await flush();
  events.get("settings/loaded")!(); await flush();
  assert.equal(locks, 1);
  assert.equal(subscriptions, 2);
  for (let i = 0; i < 3; i++) { stateCallback(A, { state: "connecting" }); stateCallback(A, { state: "error" }); stateCallback(A, null); }
  await flush();
  assert.equal(writes.length, 1);
  settings.enhancementsEnabled = false; events.get("settings/changed")!(); await flush();
  assert.equal(releases, 2);
  assert.equal(unlocks, 1);
  catalogCallback({ ssh: [host(A)] });
  for (let i = 0; i < 3; i++) { stateCallback(A, { state: "connecting" }); stateCallback(A, { state: "error" }); }
  await flush();
  assert.equal(writes.length, 1);
  settings.enhancementsEnabled = true; events.get("settings/changed")!(); await flush();
  assert.equal(locks, 2);
  cleanups.forEach((fn) => fn()); await flush();
  assert.equal(releases, 4);
  assert.equal(unlocks, 2);
  assert.deepEqual(errors, []);
});

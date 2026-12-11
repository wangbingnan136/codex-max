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

test("支持自定义连接守护失败次数并向外暴露实时主机快照", async () => {
  let limit = 2;
  const writes: any[] = [];
  const paused: Array<[string, number]> = [];
  let changes = 0;
  const guard = create({
    failures: new Map(),
    maxFailures: () => limit,
    getState: async () => ({ state: "disconnected" }),
    setAutoConnect: async (request: any) => {
      writes.push(request);
      return { remoteConnections: [host(request.hostId, false)] };
    },
    onPaused: (id: string, count: number) => paused.push([id, count]),
    onError: () => {},
    onChange: () => { changes += 1; },
  });
  guard.catalog({ ssh: [host(A), host(B)] });
  guard.state(A, { state: "connecting" });
  guard.state(A, { state: "error" });
  guard.state(A, { state: "disconnected" });
  await flush();
  assert.equal(writes.length, 0);
  assert.equal(guard.snapshot().hosts[A].failures, 1);
  assert.equal(guard.snapshot().maxFailures, 2);

  guard.state(A, { state: "connecting" });
  guard.state(A, { state: "error" });
  await flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(paused, [[A, 2]]);
  assert.equal(guard.snapshot().hosts[A].autoConnect, false);
  assert.ok(changes > 0);

  // 动态调高阈值到 5 后，B 在第 2 次不会暂停，第 5 次才暂停。
  limit = 5;
  for (let i = 0; i < 4; i += 1) {
    guard.state(B, { state: "connecting" });
    guard.state(B, { state: "error" });
    guard.state(B, { state: "disconnected" });
  }
  await flush();
  assert.equal(writes.length, 1);
  guard.state(B, { state: "connecting" });
  guard.state(B, { state: "error" });
  await flush();
  assert.equal(writes.length, 2);
  assert.deepEqual(paused[1], [B, 5]);
});

test("远程连接工作台本地 SSH 命令解析覆盖常见云主机格式", () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const { parse } = new Function(`${wbSource}\nreturn { parse: parseCodexSshCommandLocal };`)();
  assert.deepEqual(parse("ssh -p 31245 root@connect.bjb1.seetacloud.com"), {
    alias: "connect-31245",
    hostname: "connect.bjb1.seetacloud.com",
    user: "root",
    port: 31245,
    identity: "",
  });
  assert.deepEqual(parse('ssh -i "~/.ssh/my key" -l ubuntu 10.0.0.9 -p2222'), {
    alias: "10-2222",
    hostname: "10.0.0.9",
    user: "ubuntu",
    port: 2222,
    identity: "~/.ssh/my key",
  });
  assert.deepEqual(parse("deploy@gpu.example.com:2200"), {
    alias: "gpu-2200",
    hostname: "gpu.example.com",
    user: "deploy",
    port: 2200,
    identity: "",
  });
  assert.equal(parse("   "), null);
});

test("删除服务器采用乐观秒响应：后台尚未返回时即关窗移出，部分失败时仅恢复失败项", async () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const calls: Array<{ path: string; payload: any }> = [];
  let resolveDelete!: (value: any) => void;
  const doc = { querySelectorAll: () => [], activeElement: null };
  const ctx = new Function("window", "document", "postJson", "showToast", `${wbSource}
    return { state: codexPlusSshState, confirmDelete: codexPlusSshConfirmDelete };
  `)({}, doc, (path: string, payload: any) => {
    calls.push({ path, payload });
    return new Promise((r) => { resolveDelete = r; });
  }, () => {});
  ctx.state.hosts = [
    { hostId: A, alias: "alpha", displayName: "alpha", hidden: true, status: "offline" },
    { hostId: B, alias: "beta", displayName: "beta", hidden: true, status: "offline" },
  ];
  ctx.state.filter = "hidden";
  ctx.state.selectedHostId = A;
  ctx.state.selectedBatchIds = new Set([A, B]);
  ctx.state.modal = { kind: "delete", hostIds: [A, B], loading: false, busy: false, error: "", plans: [], codexRunning: true };

  const pending = ctx.confirmDelete();
  // 后台请求尚未返回前，弹窗和列表条目已立刻更新。
  assert.equal(ctx.state.modal, null);
  assert.deepEqual(ctx.state.hosts, []);
  assert.equal(ctx.state.deletingIds.size, 2);

  // 模拟后台 A 成功、B 失败：只把 B 恢复回列表，不触发慢速全量 list。
  resolveDelete({
    status: "failed",
    message: "部分服务器删除失败。",
    results: [
      { hostId: A, displayName: "alpha", ok: true, message: "已安全移入废纸篓。" },
      { hostId: B, displayName: "beta", ok: false, message: "权限不足" },
    ],
  });
  await pending;

  assert.deepEqual(calls.map((c) => c.payload.action), ["delete"]);
  assert.deepEqual(ctx.state.hosts.map((h: any) => h.hostId), [B]);
  assert.equal(ctx.state.deletingIds.size, 0);
});

test("切换 SSH 主机重画工作台时保留外层页面和左侧主机列表的滚动位置", () => {
  const wbSource = readFileSync(new URL("../../../assets/inject/renderer-inject/46-remote-connections-page.js", import.meta.url), "utf8");
  const modalBody = { scrollTop: 240, isConnected: true };
  let currentList = { scrollTop: 180, isConnected: true };
  let currentDetail = { scrollTop: 95, isConnected: true };
  const node: any = {
    offsetHeight: 520,
    style: {},
    contains: () => false,
    closest: (sel: string) => (sel === ".codex-plus-modal-body" ? modalBody : null),
    querySelector: (sel: string) => (
      sel === ".codex-plus-ssh-host-list" ? currentList
        : sel === ".codex-plus-ssh-detail" ? currentDetail
          : null
    ),
    set innerHTML(_v: string) {
      // 模拟浏览器替换 innerHTML 后新建子节点导致 scrollTop 归零、外层被钳回顶部。
      currentList = { scrollTop: 0, isConnected: true };
      currentDetail = { scrollTop: 0, isConnected: true };
      modalBody.scrollTop = 0;
    },
  };
  const doc = {
    activeElement: null,
    querySelectorAll: (sel: string) => (sel === "[data-codex-plus-ssh-workbench]" ? [node] : []),
  };
  const ctx = new Function("window", "document", "escapeHtml", "codexPlusBackendSettings", `${wbSource}
    return { state: codexPlusSshState, refresh: refreshCodexPlusRemoteConnectionsView };
  `)({}, doc, (v: string) => String(v ?? ""), {});
  ctx.state.hosts = [{ hostId: A, alias: "alpha", displayName: "alpha", status: "offline", hidden: false, sshCommand: "ssh alpha" }];
  ctx.state.selectedHostId = A;

  ctx.refresh({ resetDetailScroll: true });

  assert.equal(modalBody.scrollTop, 240);
  assert.equal(currentList.scrollTop, 180);
  assert.equal(currentDetail.scrollTop, 0);
});

test("侧栏环境切换器准确识别本地与远程项目并按环境匹配过滤", () => {
  const envSource = readFileSync(new URL("../../../assets/inject/renderer-inject/84-sidebar-env-filter.js", import.meta.url), "utf8");
  const { classifyProject, classifyThread, matches, normalize, hostGone } = new Function(`${envSource}
    return {
      classifyProject: classifyCodexSidebarProject,
      classifyThread: classifyCodexSidebarThread,
      matches: codexPlusSidebarEnvMatches,
      normalize: normalizeCodexPlusSidebarEnv,
      hostGone: codexPlusSidebarEnvHostGone,
    };
  `)();

  // 记住的服务器被删后回到「全部」；主机清单还没加载时不能误判。
  const present = new Map([["remote-ssh-discovered:gpu", {}]]);
  assert.equal(hostGone("host:remote-ssh-discovered:old", 1, present), true);
  assert.equal(hostGone("host:remote-ssh-discovered:gpu", 1, present), false);
  assert.equal(hostGone("host:remote-ssh-discovered:old", 0, new Map()), false);
  assert.equal(hostGone("remote", 1, present), false);

  const makeEl = (attrs: Record<string, string>, fiberGroup?: any) => {
    const el: any = {
      getAttribute: (name: string) => (name in attrs ? attrs[name] : null),
      querySelector: () => null,
    };
    if (fiberGroup) {
      el.__reactFiber$test = { memoizedProps: { group: fiberGroup }, return: null };
    }
    return el;
  };

  const localProj = classifyProject(makeEl({ "data-sidebar-project-kind": "local" }, { projectKind: "local", label: "CodexPlusPlus" }));
  assert.deepEqual(localProj, { kind: "local", hostId: "local", hostLabel: null });

  const remoteProj = classifyProject(makeEl(
    { "data-sidebar-project-kind": "remote" },
    { projectKind: "remote", hostId: A, hostDisplayName: "alpha-gpu", label: "train" },
  ));
  assert.deepEqual(remoteProj, { kind: "remote", hostId: A, hostLabel: "alpha-gpu" });

  const remoteThread = classifyThread(makeEl({
    "data-app-action-sidebar-thread-host-id": B,
    "data-app-action-sidebar-thread-kind": "remote",
  }));
  assert.deepEqual(remoteThread, { kind: "remote", hostId: B, hostLabel: "beta" });

  assert.equal(normalize("local"), "local");
  assert.equal(normalize("remote"), "remote");
  assert.equal(normalize(`host:${A}`), `host:${A}`);
  assert.equal(normalize("invalid"), "all");

  assert.equal(matches("all", localProj), true);
  assert.equal(matches("all", remoteProj), true);
  assert.equal(matches("local", localProj), true);
  assert.equal(matches("local", remoteProj), false);
  assert.equal(matches("remote", localProj), false);
  assert.equal(matches("remote", remoteProj), true);
  assert.equal(matches(`host:${A}`, remoteProj), true);
  assert.equal(matches(`host:${A}`, remoteThread), false);
  assert.equal(matches(`host:${B}`, remoteThread), true);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

// Codex 页面里设置开关与后端的同步：用宿主仍保留的「删除时不再确认」开关测。
const fragment = (name: string) => readFileSync(new URL(`../../../assets/inject/renderer-inject/${name}`, import.meta.url), "utf8");

test("the in-app toggle persists a backend update rather than a temporary local preference", async () => {
  const style = fragment("10-style.js");
  const writes: unknown[] = [];
  const context = vm.createContext({ window: {}, codexPlusBackendSettings: {}, conversationViewDefaultWidth: 900,
    codexPlusSettingsKey: "settings", localStorage: { getItem: () => "{}", setItem: () => { throw new Error("must use backend"); } },
    setBackendSetting: async (key: string, value: unknown) => { writes.push([key, value]); },
    loadBackendSettings: async () => {}, syncStepwisePanel: () => {},
  });
  const start = style.indexOf("  function defaultCodexPlusSettings()");
  const end = style.indexOf("  function setCodexPlusSetting(key, value)", start);
  const setterStart = style.indexOf("  function setCodexPlusSetting(");
  const setterEnd = style.indexOf("  function syncStepwisePanel(", setterStart);
  vm.runInContext(`${style.slice(start, end)}\n${style.slice(setterStart, setterEnd)}`, context);
  context.setCodexPlusSetting("sessionDeleteSkipConfirm", true); await Promise.resolve();
  assert.deepEqual(writes, [["codexAppSessionDeleteSkipConfirm", true]]);
  // 设置页的开关按清单生成：清单字段映射到本页的 key，由 setCodexPlusSetting 写后端。
  const catalog = JSON.parse(readFileSync(new URL("../../../crates/codex-max-core/assets/enhancement-settings.json", import.meta.url), "utf8"));
  const item = catalog.items.find((entry: { key: string }) => entry.key === "codexAppSessionDeleteSkipConfirm");
  assert.ok(item?.surfaces.includes("codex"));
  assert.match(style, /sessionDeleteSkipConfirm: "codexAppSessionDeleteSkipConfirm"/);
});

test("backend refresh notifies extensions and skips failed heartbeat reads", async () => {
  const source = fragment("40-backend-settings.js");
  let loaded = true, toggleSyncs = 0;
  let settingsEvents = 0;
  const context = vm.createContext({ codexPlusSettings: () => ({ conversationView: false }),
    loadBackendSettingsState: async () => loaded, syncOfficialUsagePolicy: () => {},
    emitCodexPlusSettingsLoaded: () => { settingsEvents += 1; },
    renderCodexPlusMenu: () => {}, runScanStep: (fn: () => void) => fn(),
    syncCodexPlusBackendToggleButtons: () => { toggleSyncs += 1; },
  });
  const start = source.indexOf("  let syncBackendSettingsInFlight");
  const end = source.indexOf("  async function setBackendSetting(", start);
  vm.runInContext(source.slice(start, end), context);
  // 心跳读到设置后同步设置页开关（管理器里改的值实时反映到 Codex）；读取失败不动。
  await context.syncBackendSettingsFromHeartbeat(); assert.equal(toggleSyncs, 1);
  assert.equal(settingsEvents, 1);
  loaded = false; await context.syncBackendSettingsFromHeartbeat(); assert.equal(toggleSyncs, 1);
  assert.equal(settingsEvents, 1, "failed reads do not notify extensions");
});

test("heartbeat retries settings revisions after failed or overlapping reads", async () => {
  const source = fragment("40-backend-settings.js");
  let revision = "one";
  let reads = 0;
  const pending: Array<(value: boolean) => void> = [];
  const context = vm.createContext({
    window: { __codexPlusBackendGeneration: 1 },
    codexPlusBackendGeneration: 1, codexPlusBackendCheckInFlight: false,
    codexPlusBackendCheckSeq: 0, codexPlusBackendFailureCount: 0,
    codexPlusBackendStatus: { status: "ok" }, codexPlusBridgeFailureCount: 0,
    codexPlusSettingsCatalogStatus: { status: "ok" },
    codexPlusBackendSettingsRevision: "", codexPlusBackendSettingsLoaded: true,
    codexPlusBackendSettings: {}, CODEX_PLUS_BACKEND_FAILURE_THRESHOLD: 3,
    postJson: async () => ({
      status: "ok", settingsRevision: revision,
    }),
    loadBackendSettingsState: () => { reads++; return new Promise<boolean>(resolve => pending.push(resolve)); },
    syncOfficialUsagePolicy: () => {}, emitCodexPlusSettingsLoaded: () => {},
    syncCodexPlusBackendToggleButtons: () => {}, renderCodexPlusMenu: () => {},
    renderBackendStatus: () => {},
  });
  vm.runInContext(source.slice(source.indexOf("  let syncBackendSettingsInFlight"),
    source.indexOf("  async function setBackendSetting(")), context);
  vm.runInContext(source.slice(source.indexOf("  async function checkBackendStatus()"),
    source.indexOf("  async function openManagerFromCodex()")), context);
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

  await context.checkBackendStatus();
  assert.equal(reads, 1);
  pending.shift()!(false);
  await settle();
  await context.checkBackendStatus();
  assert.equal(reads, 2, "a failed read must retry even when the revision is unchanged");

  revision = "two";
  await context.checkBackendStatus();
  assert.equal(reads, 2, "a later heartbeat must not duplicate an in-flight read");
  pending.shift()!(true);
  await settle();
  await context.checkBackendStatus();
  assert.equal(reads, 3, "a newer revision observed during an in-flight read must be retried");
  pending.shift()!(true);
  await settle();
  await context.checkBackendStatus();
  assert.equal(reads, 3, "a successfully read revision should not trigger another read");

  revision = "";
  await context.checkBackendStatus();
  pending.shift()!(true);
  await settle();
  await context.checkBackendStatus();
  assert.equal(reads, 5, "old backends without a revision retain per-heartbeat reads");
  pending.shift()!(true);
  await settle();
});

test("optimistic backend writes apply to the page before their response arrives", async () => {
  const source = fragment("40-backend-settings.js");
  const applied: unknown[] = [];
  let finish: (value: unknown) => void = () => {};
  const context = vm.createContext({ codexPlusBackendSettingsSeq: 0, codexPlusBackendSettings: {},
    postJson: () => new Promise((resolve) => { finish = resolve; }),
    refreshCodexPlusBackendToggles: () => { applied.push(context.codexPlusBackendSettings.codexAppSessionDelete); },
  });
  const start = source.indexOf("  async function setBackendSetting(");
  const end = source.indexOf("  function refreshCodexPlusBackendToggles(", start);
  vm.runInContext(source.slice(start, end), context);
  const saved = context.setBackendSetting("codexAppSessionDelete", false);
  assert.deepEqual(applied, [false], "开关在响应回来之前已生效");
  finish({ codexAppSessionDelete: false }); await saved;
  assert.equal(context.codexPlusBackendSettings.codexAppSessionDelete, false);
});

test("heartbeat reports changed keys for settings changed outside the page", async () => {
  const source = fragment("40-backend-settings.js");
  const events: Array<[string, any]> = [];
  // 事件参数是沙箱里建的对象，原型不同，转成普通 JSON 再比。
  const plain = () => JSON.parse(JSON.stringify(events));
  const profile = (id: string) => ({ id, name: id.toUpperCase(), model: "m", contextWindow: "", autoCompactLimit: "" });
  let next: Record<string, unknown> = {};
  const context: any = vm.createContext({
    codexPlusSettings: () => ({ conversationView: false }),
    syncOfficialUsagePolicy: () => {}, renderCodexPlusMenu: () => {}, syncCodexPlusBackendToggleButtons: () => {},
    loadCodexModelCatalog: async () => {},
    codexPlusEmitExtensionEvent: (event: string, [detail]: unknown[]) => events.push([event, detail]),
    codexPlusBackendSettingsLoaded: false,
    codexPlusBackendSettings: {},
  });
  context.loadBackendSettingsState = async () => {
    context.codexPlusBackendSettings = { ...context.codexPlusBackendSettings, ...next };
    context.codexPlusBackendSettingsLoaded = true;
    return true;
  };
  vm.runInContext(source.slice(source.indexOf("  function emitCodexPlusSettingsLoaded("), source.indexOf("  /**\n   * 在 Codex 页面里改了一项设置后")), context);
  vm.runInContext(source.slice(source.indexOf("  let syncBackendSettingsInFlight"), source.indexOf("  async function setBackendSetting(")), context);

  // 第一次读到设置：不带 changedKeys，也不发供应商事件。
  next = { codexAppTurnRewind: false };
  await context.syncBackendSettingsFromHeartbeat();
  assert.deepEqual(plain(), [["settings/loaded", { reason: "heartbeat" }]]);

  // 没变：changedKeys 为空数组。
  events.length = 0;
  await context.syncBackendSettingsFromHeartbeat();
  assert.deepEqual(plain(), [["settings/loaded", { reason: "heartbeat", changedKeys: [] }]]);

  // 管理器里改了设置：只报字段名，不再有供应商事件。
  events.length = 0;
  next = { codexAppTurnRewind: true };
  await context.syncBackendSettingsFromHeartbeat();
  assert.deepEqual(events.map(([event]) => event), ["settings/loaded"]);
  assert.deepEqual(plain()[0][1].changedKeys, ["codexAppTurnRewind"]);
});

test("心跳状态未变时不重复写页面，降级、恢复和重建后仍刷新", () => {
  let writes = 0;
  const track = <T extends object>(target: T) => new Proxy(target, {
    set(obj, key, value) { writes++; return Reflect.set(obj, key, value); },
  });
  const node = () => track({ dataset: track({ status: "" }), title: "", textContent: "" });
  const version = node(), label = node(), indicator = node();
  let sidebar = node();
  const context = vm.createContext({
    codexPlusBackendStatus: { status: "ok", version: "1", message: "已连接" },
    codexPlusBridgeFailureCount: 0, CODEX_PLUS_BRIDGE_FAILURE_THRESHOLD: 3,
    codexPlusSidebarNavId: "nav", codexPlusVersion: "",
    document: {
      querySelectorAll: (s: string) => [s.includes("version") ? version : indicator],
      querySelector: (s: string) => s.startsWith("#") ? sidebar : label,
    },
  });
  const source = fragment("40-backend-settings.js");
  vm.runInContext(source.slice(source.indexOf("  function renderBackendStatus()"),
    source.indexOf("  function withBackendTimeout(")), context);
  context.renderBackendStatus();
  assert.equal(version.textContent, "codex-max 1");
  assert.equal(label.textContent, "已连接");
  assert.equal(sidebar.dataset.status, "ok");
  writes = 0;
  for (let i = 0; i < 12; i++) context.renderBackendStatus();
  assert.equal(writes, 0);
  sidebar = node();
  context.renderBackendStatus();
  assert.equal(sidebar.dataset.status, "ok");
  context.codexPlusBridgeFailureCount = 3;
  context.renderBackendStatus();
  assert.equal(indicator.dataset.status, "degraded");
  assert.match(label.textContent, /降级/);
  context.codexPlusBridgeFailureCount = 0;
  context.codexPlusBackendStatus.version = "2";
  context.renderBackendStatus();
  assert.equal(version.textContent, "codex-max 2");
  assert.equal(indicator.title, "后端已连接");
  assert.equal(label.textContent, "已连接");
});

test("心跳完成或报错后撤销计时器，卡住时两秒超时", async () => {
  const timers = new Set<() => void>();
  const context = vm.createContext({
    setTimeout(fn: () => void, ms: number) {
      assert.equal(ms, 2000);
      timers.add(fn);
      return fn;
    },
    clearTimeout: (fn: () => void) => timers.delete(fn),
  });
  const source = fragment("40-backend-settings.js");
  vm.runInContext(source.slice(source.indexOf("  function withBackendTimeout("),
    source.indexOf("  async function checkBackendStatus()")), context);
  assert.equal(await context.withBackendTimeout(Promise.resolve("ok")), "ok");
  assert.equal(timers.size, 0);
  await assert.rejects(context.withBackendTimeout(Promise.reject(new Error("offline"))), /offline/);
  assert.equal(timers.size, 0);
  const stalled = context.withBackendTimeout(new Promise(() => {}));
  assert.equal(timers.size, 1);
  for (const fn of timers) fn();
  assert.equal((await stalled).timeout, true);
  assert.equal(timers.size, 0);
});

test("backend heartbeat checks immediately, then at five-second intervals", () => {
  const source = fragment("40-backend-settings.js");
  const window = { __codexPlusBackendGeneration: 2 };
  const intervals: Array<{ tick: () => void; delay: number }> = [];
  let checks = 0;
  const context = vm.createContext({ window, codexPlusBackendGeneration: 2,
    setInterval: (tick: () => void, delay: number) => intervals.push({ tick, delay }),
    checkBackendStatus: () => { checks++; },
  });
  vm.runInContext(source.slice(source.indexOf("  function scheduleBackendHeartbeat("),
    source.indexOf("  function userScriptStatusLabel(")) + "\nscheduleBackendHeartbeat(); scheduleBackendHeartbeat();", context);
  assert.equal(checks, 1);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].delay, 5000);
  intervals[0].tick();
  assert.equal(checks, 2);
});



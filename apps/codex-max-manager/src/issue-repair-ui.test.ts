import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { rebaseSettingsEdits } from "./settings-rebase.ts";
import { readAppSource } from "./app-source.test-helper.ts";

test("all full saves require their own revision and conflicts preserve the caller draft", async () => {
  const source = readAppSource();
  const app = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let initializer = "";
  const find = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(app) === "call") initializer = node.initializer?.getText(app) || "";
    ts.forEachChild(node, find);
  };
  find(app);
  assert.ok(initializer);
  let request: any;
  // 冲突自动恢复在真实组件里会拉最新设置重试；这里注入不可恢复的桩，
  // 验证恢复失败时仍按原逻辑抛 settings_revision_conflict 并保留草稿。
  const context = vm.createContext({
    invoke: async (_command: string, args: unknown) => { request = args; return { message: "settings_revision_conflict: newer settings exist", status: "failed" }; },
    retrySaveSettingsAfterConflict: async () => null,
  });
  vm.runInContext(ts.transpileModule(`const call = ${initializer}; globalThis.callTest = call;`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const draft = { revision: "old", model: "draft-model" };
  await assert.rejects(context.callTest("save_settings", { settings: draft }), /settings_revision_conflict/);
  assert.equal(request.expectedRevision, "old");
  assert.deepEqual(draft, { revision: "old", model: "draft-model" });
  await assert.rejects(context.callTest("save_settings", { settings: { model: "unversioned" } }));
  assert.equal(request.expectedRevision, "");
});

function settingsActions(context: vm.Context) {
  const source = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const app = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = new Set(["saveSettingsValue", "saveCodexAppPath", "saveManualCodexAppPath", "clearCodexAppPath", "chooseCodexAppPath", "switchTool"]);
  const bodies: string[] = [];
  function find(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && node.initializer) {
      const name = node.name.getText(app);
      if (names.has(name)) bodies.push(`const ${name} = ${node.initializer.getText(app)};`);
    }
    ts.forEachChild(node, find);
  }
  find(app);
  assert.equal(bodies.length, names.size);
  const code = bodies.join("\n") + `\nObject.assign(globalThis, { ${[...names].join(", ")} });`;
  vm.runInContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
}

test("failed path saves, clears and tool switches keep drafts and never signal success", async () => {
  const notices: string[] = [];
  const context = vm.createContext({
    settingsForm: { codexAppPath: "old.app", updateAutoDownload: false },
    launchForm: { appPath: "draft.app" }, activeTool: "codex", toolEntries: [],
    run: (fn: () => unknown) => fn(), t: (s: string) => s, normalizeSettings: (s: unknown) => s,
    open: async () => "selected.app", isSuccessStatus: (s: string) => s === "ok",
    call: async () => ({ status: "failed", message: "写盘失败", settings: { codexAppPath: "old.app", updateAutoDownload: true } }),
    showNotice: (_title: string, message: string) => notices.push(message),
    // 失败时不应调用下面这些状态更新。
    setSettings: assert.fail, setSettingsForm: assert.fail, setLaunchForm: assert.fail,
    setActiveTool: assert.fail, navigate: assert.fail, refreshOverview: assert.fail,
  });
  settingsActions(context);
  await context.saveManualCodexAppPath();
  await context.clearCodexAppPath();
  await context.chooseCodexAppPath("file");
  await context.switchTool("other", "home");
  assert.deepEqual(notices, Array(4).fill("写盘失败"));
  assert.equal(context.launchForm.appPath, "draft.app");
  assert.equal(context.settingsForm.updateAutoDownload, false);

  Object.assign(context, {
    call: async (_: string, args: object) => ({ ...args, status: "ok" }),
    setSettings: () => {}, setSettingsForm: () => {}, refreshOverview: async () => {},
    setLaunchForm: (update: (v: object) => object) => { context.launchForm = update(context.launchForm); },
  });
  await context.chooseCodexAppPath("file");
  assert.equal(context.launchForm.appPath, "selected.app");
  assert.match(notices.at(-1)!, /已保存/);
  await context.clearCodexAppPath();
  assert.equal(context.launchForm.appPath, "");
  assert.match(notices.at(-1)!, /已清除/);
});

test("desktop settings events and focus refresh external changes while preserving local drafts", async () => {
  const backend = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
  assert.match(backend, /set_external_settings_change_listener\(move \|\| \{[^}]*emit\("codex-plus-settings-changed"/);
  const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
  const start = app.lastIndexOf("  useEffect(() => {", app.indexOf("const syncExternalSettings"));
  const effect = app.slice(start, app.indexOf("  }, []);", start) + "  }, []);".length);
  const previous = { revision: "1", toggle: false, other: false, codexAppPath: "old.app" };
  let form = { ...previous, other: true };
  let launch = { appPath: "draft.app" };
  let latest = { ...previous, revision: "2", toggle: true, codexAppPath: "new.app" };
  const settingsRef = { current: { settings: previous } };
  const handlers = new Map<string, () => void>();
  const context = vm.createContext({
    settingsRef, rebaseSettingsEdits,
    useEffect: (fn: () => void) => fn(),
    window: { addEventListener: (name: string, fn: () => void) => handlers.set(name, fn) },
    listen: async (name: string, fn: () => void) => { handlers.set(name, fn); },
    call: async () => ({ settings: latest, status: "ok" }),
    isSuccessStatus: (s: string) => s === "ok", normalizeSettings: (s: unknown) => s,
    setSettings: (result: typeof settingsRef.current) => { settingsRef.current = result; },
    setSettingsForm: (fn: (v: typeof form) => typeof form) => { form = fn(form); },
    setLaunchForm: (fn: (v: typeof launch) => typeof launch) => { launch = fn(launch); },
  });
  vm.runInContext(ts.transpileModule(effect, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  handlers.get("codex-plus-settings-changed")!();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(form, { ...latest, other: true });
  assert.equal(launch.appPath, "draft.app");
  latest = { ...latest, toggle: false, revision: "3" };
  await handlers.get("focus")!();
  assert.deepEqual(form, { ...latest, other: true });
});

test("partial deletion exposes undo and a failed undo keeps the same token for retry", async () => {
  const fragment = (name: string) => readFileSync(new URL(`../../../assets/inject/renderer-inject/${name}.js`, import.meta.url), "utf8");
  const runtime = fragment("60-session-runtime");
  const share = fragment("80-session-share");
  let click!: () => Promise<void>;
  let removed = false;
  const button = {
    disabled: false, textContent: "",
    addEventListener: (_: string, handler: typeof click) => { click = handler; },
    remove: () => { removed = true; },
  };
  const tokens: string[] = [];
  const context = vm.createContext({
    window: { __codexSessionDeleteBridge: async (path: string, body: { undo_token: string }) => {
      if (path === "/delete") return { status: "failed", session_id: "session", undo_token: "token" };
      tokens.push(body.undo_token);
      if (tokens.length === 1) throw Error("临时失败");
      return { status: "undone" };
    } },
    document: {
      querySelectorAll: () => [], body: { appendChild() {} },
      createElement: (tag: string) => tag === "button" ? button : { appendChild() {} },
    },
    recordCodexPlusBridgeSuccess() {}, recordCodexPlusBridgeFailure() {}, sendCodexPlusDiagnostic() {},
    layoutCodexPlusToasts() {}, codexPlusToastLimit: 4, codexPlusToastIcons: {},
    setTimeout() {}, clearTimeout() {}, refreshRecentConversationsForHost: async () => true,
  });
  vm.runInContext(runtime.slice(runtime.indexOf("  function deletePayloadHost("), runtime.indexOf("  async function deleteRemoteSession("))
    + runtime.slice(runtime.indexOf("  async function postJson("), runtime.indexOf("  let codexStateApiPromise"))
    + share.slice(share.indexOf("  function showToast("), share.indexOf("  function visibleElement(")), context);
  const result = await context.postJson("/delete", { host_id: "local", session_id: "session" });
  assert.equal(result.status, "failed");
  await Promise.all([click(), click()]);
  assert.deepEqual(tokens, ["token"]);
  assert.equal(button.textContent, "重试撤销");
  assert.equal(button.disabled, false);
  assert.equal(removed, false);
  await click();
  assert.deepEqual(tokens, ["token", "token"]);
  assert.equal(removed, true);
});

test("bug04: skipping an update rebases local drafts onto fresh external settings instead of clobbering them", async () => {
  const source = readAppSource();
  const app = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let initializer = "";
  const find = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(app) === "skipUpdateVersion") {
      initializer = node.initializer?.getText(app) || "";
    }
    ts.forEachChild(node, find);
  };
  find(app);
  assert.ok(initializer);
  const previous = { revision: "r1", updateAutoCheck: true, updateSkippedVersion: "", codexExtraArgs: "" };
  let form = { ...previous, codexExtraArgs: "--draft" };
  const fresh = { revision: "r3", updateAutoCheck: false, updateSkippedVersion: "v1.2.3", codexExtraArgs: "" };
  const settingsRef = { current: { settings: previous } };
  const context = vm.createContext({
    settingsRef, rebaseSettingsEdits,
    updateNotifications: { current: { skipVersion: () => {} } },
    setUpdatePrompt: () => {},
    call: async () => ({ status: "ok", message: "", settings: fresh }),
    isSuccessStatus: (s: string) => s === "ok",
    normalizeSettings: (s: unknown) => s,
    setSettings: (result: typeof settingsRef.current) => { settingsRef.current = result; },
    setSettingsForm: (fn: (v: typeof form) => typeof form) => { form = fn(form); },
    showNotice: assert.fail,
    t: (s: string) => s,
    stringifyError: String,
  });
  vm.runInContext(
    ts.transpileModule(`const skipUpdateVersion = ${initializer}; globalThis.skipUpdateVersion = skipUpdateVersion;`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context,
  );
  await context.skipUpdateVersion("v1.2.3");
  assert.equal(form.updateAutoCheck, false, "external updateAutoCheck=false must not be overwritten");
  assert.equal(form.codexExtraArgs, "--draft", "unsaved local draft must be preserved");
  assert.equal(form.updateSkippedVersion, "v1.2.3");
  assert.equal(form.revision, "r3");
});

test("bug17 & bug18: setBackendSetting reverts on failed response and tracks rapid writes per key", async () => {
  const fragment = readFileSync(new URL("../../../assets/inject/renderer-inject/40-backend-settings.js", import.meta.url), "utf8");
  const slice = fragment.slice(
    fragment.indexOf("  async function setBackendSetting("),
    fragment.indexOf("  /**", fragment.indexOf("  async function setBackendSetting(")),
  );
  const events: Array<{ key: string; value: unknown; persisted: boolean }> = [];
  let responder!: (payload: Record<string, unknown>) => Promise<unknown>;
  const context = vm.createContext({
    codexPlusBackendSettingsSeq: 0,
    codexPlusBackendSettingsLoaded: true,
    codexPlusBackendSettings: { enhancementsEnabled: true, flagA: true, flagB: true },
    codexPlusBackendSettingsSnapshot: () => context.codexPlusBackendSettings,
    emitCodexPlusSettingsChanged: (key: string, value: unknown, persisted: boolean) => {
      events.push({ key, value, persisted });
    },
    refreshCodexPlusBackendToggles: () => {},
    postJson: (_path: string, payload: Record<string, unknown>) => responder(payload),
  });
  vm.runInContext(slice, context);

  // Bug 17: 后端返回 status:"failed" 时必须报错、撤回状态，且绝不发送 persisted:true。
  responder = async () => ({ status: "failed", session_id: "", message: "写入失败" });
  await assert.rejects(context.setBackendSetting("flagA", false), /写入失败/);
  assert.equal(context.codexPlusBackendSettings.flagA, true);
  assert.ok(events.every((e) => !e.persisted), `unexpected persisted event: ${JSON.stringify(events)}`);

  // Bug 18: 两个不同开关并发修改并全部成功时，两个键都必须发出 persisted:true 且互不覆盖。
  events.length = 0;
  let finishA!: (v: unknown) => void;
  let finishB!: (v: unknown) => void;
  responder = (payload) => new Promise((resolve) => {
    if ("flagA" in payload) finishA = resolve;
    else finishB = resolve;
  });
  const writeA = context.setBackendSetting("flagA", false);
  const writeB = context.setBackendSetting("flagB", false);
  finishA({ status: "ok", enhancementsEnabled: true, flagA: false, flagB: true });
  await writeA;
  assert.equal(context.codexPlusBackendSettings.flagB, false, "in-flight flagB must not be clobbered by flagA response");
  finishB({ status: "ok", enhancementsEnabled: true, flagA: false, flagB: false });
  await writeB;
  const persistedKeys = events.filter((e) => e.persisted).map((e) => e.key);
  assert.deepEqual(persistedKeys, ["flagA", "flagB"]);
});

test("bug19: normalized empty codexAppPath preserves user input and warns instead of claiming saved", async () => {
  const notices: Array<{ message: string; status?: string }> = [];
  const context = vm.createContext({
    settingsForm: { codexAppPath: "" },
    launchForm: { appPath: "/bad/not-codex.app" },
    activeTool: "codex", toolEntries: [],
    run: (fn: () => unknown) => fn(), t: (s: string) => s, normalizeSettings: (s: unknown) => s,
    open: async () => null, isSuccessStatus: (s: string) => s === "ok",
    call: async () => ({ status: "ok", message: "", settings: { codexAppPath: "" } }),
    showNotice: (_title: string, message: string, status?: string) => notices.push({ message, status }),
    setSettings: () => {}, setSettingsForm: () => {}, refreshOverview: async () => {},
    setLaunchForm: (update: (v: { appPath: string }) => { appPath: string }) => { context.launchForm = update(context.launchForm); },
    setActiveTool: () => {}, navigate: () => {},
  });
  settingsActions(context);
  await context.saveManualCodexAppPath();
  assert.equal(context.launchForm.appPath, "/bad/not-codex.app", "invalid input should be kept for correction");
  assert.equal(notices.at(-1)?.status, "failed");
  assert.match(notices.at(-1)!.message, /自动探测/);
  assert.doesNotMatch(notices.at(-1)!.message, /已保存/);
});

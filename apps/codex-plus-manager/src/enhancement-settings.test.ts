import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";
import {
  enhancementCatalog,
  enhancementCatalogStrings,
  isEnhancementItemVisible,
} from "./enhancement-catalog.ts";
import { EN_PLAIN } from "./i18n-en.ts";
import { readAppSource } from "./app-source.test-helper.ts";

const appSource = readAppSource();
const app = ts.createSourceFile("App.tsx", appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function descendants(node: ts.Node): ts.Node[] {
  const result: ts.Node[] = [];
  const visit = (child: ts.Node) => {
    result.push(child);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return result;
}

function component(name: string): ts.FunctionDeclaration {
  const declaration = app.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration && ts.isFunctionDeclaration(declaration), `missing ${name}`);
  return declaration;
}

function elements(node: ts.Node): Array<ts.JsxOpeningElement | ts.JsxSelfClosingElement> {
  return descendants(node).filter((child): child is ts.JsxOpeningElement | ts.JsxSelfClosingElement =>
    ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child),
  );
}

function attribute(element: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string): string | undefined {
  const property = element.attributes.properties.find((node) => ts.isJsxAttribute(node) && node.name.getText(app) === name);
  if (!property || !ts.isJsxAttribute(property)) return undefined;
  const initializer = property.initializer;
  if (initializer && ts.isJsxExpression(initializer)) return initializer.expression?.getText(app);
  return initializer && ts.isStringLiteral(initializer) ? initializer.text : undefined;
}

test("retired enhancements have no settings, navigation or command references in the manager UI", () => {
  const retired = new Set([
    "codexAppZedRemoteOpen", "zedRemoteOpenStrategy", "zedRemoteProjectRegistryEnabled", "zedRemoteSyncToZedSettings",
    "codexAppUpstreamWorktreeCreate", "codexAppNativeMenuLocalization",
    "codexAppFastStartup", "快速启动",
    "codexAppServiceTierControls", "Fast 按钮",
    "ZedRemoteScreen", "ZedRemoteProjectSection", "zedRemote", "list_zed_remote_projects", "open_zed_remote", "forget_zed_remote_project",
    "launchMode", "LaunchMode", "ModeSelector", "saveLaunchMode", "setLaunchMode", "patchMode",
    "repairPluginMarketplace", "refreshRemotePluginMarketplace", "repairRemotePluginMarketplace",
    "PluginMarketplaceRepairResult", "PluginMarketplaceStatusResult", "RemotePluginMarketplaceResult",
    "pluginMarketplaceProgress", "remotePluginMarketplace", "remotePluginMarketplaceProgress",
    "setPluginMarketplaceProgress", "setRemotePluginMarketplace", "setRemotePluginMarketplaceProgress",
    "repair_plugin_marketplace", "plugin_marketplace_status", "remote_plugin_marketplace_status", "repair_remote_plugin_marketplace",
    "修复插件市场", "官方远端插件缓存", "插件市场修复进度", "官方远端插件缓存进度", "释放并注册内置缓存",
    "managerStandaloneGroup", "codexAppStandaloneQuotaUnlock", "keepProjectsWithoutAccount",
    "codexAppNativeFastUnlock", "codexAppOfflineAutoReview", "codexAppStatsigOverrides",
  ]);
  const references = descendants(app)
    .filter((node) => ts.isIdentifier(node) || ts.isStringLiteral(node))
    .map((node) => (node as ts.Identifier | ts.StringLiteral).text)
    .filter((name) => retired.has(name));
  assert.deepEqual([...new Set(references)], []);
});

// 管理器里只留增强总开关和会话维护页的两个开关；其余都在 Codex 的 Codex++ 设置页里。
const MANAGER_KEYS = ["enhancementsEnabled", "sessionIndexRepairEnabled", "providerSyncEnabled", "threadModelFollowSwitchEnabled"];

test("the manager keeps only the master switch and session maintenance; everything else is Codex-only", () => {
  const managerKeys = enhancementCatalog.items.filter((item) => item.surfaces.includes("manager")).map((item) => item.key);
  assert.deepEqual([...managerKeys].sort(), [...MANAGER_KEYS].sort());
  for (const item of enhancementCatalog.items) {
    assert.ok(item.surfaces.includes("codex"), `${item.key} must be editable in the Codex settings page`);
    if (!MANAGER_KEYS.includes(item.key)) assert.deepEqual(item.surfaces, ["codex"], `${item.key} is Codex-only`);
    const standalone = enhancementCatalog.groups.find((group) => group.id === item.group)?.standalone === true;
    assert.notEqual(standalone, true, `${item.key} must not live in a standalone group`);
  }
  for (const platform of ["windows", "macos", "linux"] as const) {
    assert.equal(
      enhancementCatalog.items.filter((item) => isEnhancementItemVisible(item, "manager", platform)).length,
      MANAGER_KEYS.length,
      platform,
    );
  }

  // 启动急救页：没有页签、没有设置项清单控件，只留总开关与本地拓展开关。
  const enhance = component("EnhanceScreen");
  for (const role of ["tablist", "tab", "tabpanel"]) {
    assert.ok(!elements(enhance).some((element) => attribute(element, "role") === role), `EnhanceScreen has no ${role}`);
  }
  assert.ok(!elements(enhance).some((element) => element.tagName.getText(app) === "EnhancementSettingControl"));
  assert.ok(!elements(enhance).some((element) => element.tagName.getText(app) === "FeatureGroup"));
  assert.ok(!app.statements.some((node) => ts.isFunctionDeclaration(node) && node.name?.text === "EnhancementSettingControl"));
  const moved = elements(enhance).find((element) => attribute(element, "data-enhance-moved") === "codex");
  assert.ok(moved, "the enhancement page points to the Codex settings page");
  assert.ok(!appSource.includes("enhancementTab"), "the manager no longer remembers an enhancement tab");
});

test("启动急救页保留总开关、本地拓展开关与「下次启动跳过拓展」", () => {
  const enhance = component("EnhanceScreen");
  const calls = descendants(enhance).filter(ts.isCallExpression).map((node) => node.expression.getText(app));
  for (const name of ["actions.setUserScriptsEnabled", "actions.setUserScriptsSkipNextStart"]) {
    assert.ok(calls.includes(name), name);
  }
  const titles = elements(enhance)
    .filter((element) => element.tagName.getText(app) === "FeatureToggle")
    .map((element) => attribute(element, "title"));
  assert.deepEqual(titles, ['t(masterItem.title)', 't("启用本地拓展")', 't("下次启动跳过拓展")']);
  assert.match(appSource, /title=\{t\(masterItem\.title\)\}/);
  assert.match(appSource, /detail=\{t\(masterItem\.description\)\}/);
  assert.ok(!app.statements.some((node) => ts.isFunctionDeclaration(node) && node.name?.text === "DreamSkinRescueScreen"));
});

test("every catalog string the manager shows has an English translation", () => {
  const missing = enhancementCatalogStrings().filter((text) => !EN_PLAIN[text]);
  assert.deepEqual(missing, []);
});

test("enhancement settings save automatically and show a permanent status at the top", () => {
  const enhance = component("EnhanceScreen");
  assert.equal(elements(enhance).filter((element) => attribute(element, "onClick")?.includes("actions.saveSettings(")).length, 0);
  const calls = descendants(enhance).filter(ts.isCallExpression);
  assert.ok(calls.some((node) => node.expression.getText(app) === "useEnhanceAutoSave"
    && node.arguments.map((arg) => arg.getText(app)).join(", ") === "dirty, form, actions.autoSaveSettings"));
  const status = elements(enhance).filter((element) => element.tagName.getText(app) === "AutoSaveStatus");
  assert.equal(status.length, 1);
  assert.equal(attribute(status[0], "state"), "autoSave");
  const autoSave = appSource.slice(appSource.indexOf("const autoSaveSettings = async"), appSource.indexOf("const beginWeixinQrLogin"));
  assert.doesNotMatch(autoSave, /showNotice\(|dictationSettingsIssue/);
  assert.match(autoSave, /backendSettingsEqual\(current, snapshot\) \? saved : \{ \.\.\.current, revision: saved\.revision \}/);
});

test("manager deep links only pick the route", () => {
  const navigation = descendants(app).find((node) => ts.isVariableDeclaration(node)
    && ts.isIdentifier(node.name) && node.name.text === "consumePendingManagerNavigation");
  assert.ok(navigation);
  const calls = descendants(navigation).filter(ts.isCallExpression).map((node) => node.expression.getText(app));
  assert.ok(calls.includes("navigate"));
  assert.ok(!calls.includes("setRoute"));
  assert.ok(!calls.includes("setEnhancementTab"));
});

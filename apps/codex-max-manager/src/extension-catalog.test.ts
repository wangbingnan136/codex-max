import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { EN_PLAIN } from "./i18n-en.ts";

const catalogText = readFileSync(new URL("./ExtensionCatalog.tsx", import.meta.url), "utf8");
const pageText = readFileSync(new URL("./ExtensionsPage.tsx", import.meta.url), "utf8");
const module = ts.transpileModule(catalogText, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
const context = vm.createContext({ exports: {}, require: () => ({}), window: {}, import: () => Promise.reject(new Error("unused")) });
vm.runInContext(module, context);
const helpers = context.exports as { errorText: (value: unknown) => string; uniquePermissions: (items: Array<{ permissions: string[] }>) => string[]; uniqueNewPermissions: (items: Array<{ newPermissions: string[] }>) => string[] };

test("目录按需加载，普通预览不初始化 Tauri", () => {
  assert.match(catalogText, /const \[loading, setLoading\] = useState\(true\)/);
  assert.match(pageText, /\{catalogOpen \? <ExtensionCatalog/);
  assert.doesNotMatch(catalogText, /^import \{ invoke \}/m);
  assert.match(catalogText, /__TAURI_INTERNALS__/);
  assert.match(catalogText, /tauriInvoke<\{ entries: CatalogEntry\[\]; notices: string\[\] \}>\("extension_catalog"\)/);
  assert.match(catalogText, /notices\.map/);
});

test("安装、本地导入、推荐组合与手动更新走指定契约", () => {
  for (const command of ["preview_extension_install", "install_extension_package", "extension_catalog"]) assert.ok(catalogText.includes(`"${command}"`));
  assert.match(catalogText, /open\(\{ multiple: false, directory: false, filters: \[\{ name: "ZIP", extensions: \["zip"\] \}\] \}\)/);
  assert.match(catalogText, /entry\.recommended && !entry\.installedVersion/);
  assert.match(catalogText, /source: preview\.source, sha256: preview\.sha256, allowNewPermissions/);
  assert.match(catalogText, /entry\.updateAvailable \? t\("更新"\)/);
  assert.match(catalogText, /await actions\.refreshCurrent\(\); await refresh\(\)/);
});

test("组合逐项提交，新权限默认不勾选且必须确认，失败逐项显示", () => {
  assert.match(catalogText, /for \(const preview of previews\)/);
  assert.match(catalogText, /messages\.push\(`\$\{preview\.name\}：\$\{t\("安装失败"\)\}/);
  assert.match(catalogText, /useState\(false\)/);
  assert.match(catalogText, /newPermissions\.length > 0 && !allowNewPermissions/);
  assert.match(catalogText, /result\.restartRequired/);
  assert.deepEqual(Array.from(helpers.uniquePermissions([{ permissions: ["network", "files"] }, { permissions: ["network"] }])), ["network", "files"]);
  assert.deepEqual(Array.from(helpers.uniqueNewPermissions([{ newPermissions: ["files"] }, { newPermissions: ["files", "shell"] }])), ["files", "shell"]);
  assert.equal(helpers.errorText("网络不可用"), "网络不可用");
});

test("通用展示与两类删除路径分离", () => {
  for (const obsolete of ["featureSummary", "FeaturePreview", "memory-guard", "color-themes", "reply-suggestions", "usage-statusline", "relay-fast", "dot-chat"]) assert.ok(!pageText.includes(obsolete), obsolete);
  assert.match(pageText, /const canDelete = script\.source === "user"/);
  assert.match(pageText, /actions\.deleteUserScript\(script\.key\)/);
  assert.match(pageText, /script\.source === "installed" && script\.key === `installed:\$\{script\.package\?\.id \?\? ""\}`/);
  assert.match(pageText, /"uninstall_extension_package", \{ id: pkg\.id, purge \}/);
  assert.match(pageText, /setPurge\(false\)/);
  assert.doesNotMatch(pageText + catalogText, /window\.confirm/);
  for (const key of ["官方目录与导入", "确认安装并启用", "确认卸载", "同时清除该拓展的个人偏好", "我允许上述新增权限"]) assert.equal(typeof EN_PLAIN[key], "string");
});

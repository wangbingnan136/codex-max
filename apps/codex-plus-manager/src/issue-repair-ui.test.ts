import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { parseModelMetadataDocument } from "./model-metadata.ts";
import { enhancementItem } from "./enhancement-catalog.ts";
import { readAppSource } from "./app-source.test-helper.ts";

test("metadata rejects invalid final critical types and retains empty instructions", () => {
  for (const metadata of [{ base_instructions: null }, { supports_parallel_tool_calls: "true" }]) {
    assert.equal(parseModelMetadataDocument(JSON.stringify({ models: [{ slug: "custom", ...metadata }] }), "custom").ok, false);
  }
  assert.equal(parseModelMetadataDocument(JSON.stringify({ models: [{ slug: "custom", base_instructions: "", supports_parallel_tool_calls: false }] }), "custom").ok, true);
});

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

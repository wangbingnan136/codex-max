import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readAppSource } from "./app-source.test-helper.ts";

const app = readAppSource();

test("the old enhancement tabs, service panels and built-in extension cards leave no styles behind", () => {
  // 这些界面已经搬进 Codex 的 codex-max 设置页，管理器里不再渲染，对应样式一并删掉。
  const sheets = ["./styles.css", "./cursor-ui.css", "./cx-pages-agents.css"]
    .map((path) => readFileSync(new URL(path, import.meta.url), "utf8")).join("\n");
  for (const name of ["enhance-tabs", "enhance-tab-panel", "enhance-feature-groups", "enhance-service-panel",
    "stepwise-settings-block", "stepwise-advanced", "cx-enhance-pane", "builtin-extensions-title", "feature-switch-grid"]) {
    assert.doesNotMatch(sheets, new RegExp(`\\.${name}(?![\\w-])`), name);
  }
});

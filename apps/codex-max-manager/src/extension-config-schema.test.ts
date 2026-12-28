import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, test } from "node:test";
import { themePreview } from "./theme-preview.ts";
import { schemasteryFields } from "./extension-config-schema.ts";

describe("dsh 插件 Config → 设置表单字段", () => {
  it("按 Schemastery JSON 生成字段：文本框、密钥、数字范围、下拉、数组、嵌套对象", () => {
    const fields = schemasteryFields({
      type: "object",
      dict: {
        text: { type: "string", meta: { description: "人设", role: "textarea" } },
        key: { type: "string", meta: { required: true, role: "secret" } },
        n: { type: "number", meta: { default: 2, min: 1, max: 5 } },
        level: { type: "union", list: [{ type: "const", value: "a" }, { type: "const", value: "b", meta: { description: "B 档" } }], meta: { default: "a" } },
        tags: { type: "array", inner: { type: "string" } },
        nested: { type: "object", dict: { on: { type: "boolean", meta: { default: true } } } },
        mixed: { type: "union", list: [{ type: "string" }, { type: "number" }] },
        hidden: { type: "string", meta: { hidden: true } },
        any: { type: "any" },
      },
    });
    assert.deepEqual(fields.map((field) => [field.key, field.type]), [
      ["text", "text"], ["key", "string"], ["n", "number"], ["level", "select"], ["tags", "array"], ["nested", "object"],
    ]);
    assert.equal(fields[0].description, "人设");
    assert.equal(fields[1].secret, true);
    assert.deepEqual([fields[2].min, fields[2].max, fields[2].default], [1, 5, 2]);
    assert.deepEqual(fields[3].options, [{ value: "a", label: "a" }, { value: "b", label: "B 档" }]);
    assert.equal(fields[4].items?.type, "string");
    assert.deepEqual(fields[4].default, []);
    assert.equal(fields[5].properties?.[0].type, "boolean");
  });

  it("顶层不是 object 或没有字段时返回空数组（退回 JSON 编辑）", () => {
    assert.deepEqual(schemasteryFields(undefined), []);
    assert.deepEqual(schemasteryFields({ type: "string" }), []);
    assert.deepEqual(schemasteryFields({ type: "object", dict: { any: { type: "any" } } }), []);
  });
});

test("string 字段写 format: file 时表单给路径框和「选择文件」，选择器按 extensions 过滤", () => {
  const form = readFileSync(new URL("./extension-config-form.tsx", import.meta.url), "utf8");
  // 本地也覆盖 Windows checkout 的 CRLF，避免只在 CI 暴露换行差异。
  for (const eol of ["\n", "\r\n"]) {
    assert.match(form.replace(/\r?\n/g, eol), /if \(field\.type === "string" && field\.format === "file"\) \{\r?\n\s+return <ExtensionConfigFileInput /);
  }
  assert.match(form, /filters: extensions \? \[\{ name: title, extensions \}\] : undefined/);
  assert.match(form, /if \(typeof selected === "string" && selected\.trim\(\)\) onChange\(selected\.trim\(\)\);/);
});

test("主题缩略图只接受色值，双模式独立，单模式复用，异常输入仍可编辑", () => {
  const light = { bg: "#ffffff", sidebar: "#f9f9f9", accent: "#0285ff", fg: "#1A1C1F" };
  const dark = { ...light, bg: "#181818" };
  const basic = { schema: 1, name: "测试" };
  const parse = (input: unknown) => themePreview(JSON.stringify(input));
  assert.deepEqual(parse({ ...basic, light, dark }), { name: "测试", light, dark });
  assert.deepEqual(parse({ ...basic, light })?.dark, light);
  assert.deepEqual(parse({ ...basic, dark })?.light, dark);
  assert.equal(parse({ ...basic, light: { ...light, accent: "url(https://invalid)" } }), null);
  for (const invalid of [null, 2, "", "{", "x".repeat(8193), "[]", "{}"]) assert.equal(themePreview(invalid), null);
});

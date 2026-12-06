import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readAppSource } from "./app-source.test-helper.ts";

/**
 * 「连接与供应商」页不再分「无需转换 / 模型聚合 / 需协议转换 / 故障转移 / 共享」五个分页：
 * 顶部选连接方式（聚合 / 直连），下面一份供应商列表。这里守住分页别被加回来。
 */
const source = readAppSource();

test("provider page has a connection mode instead of provider view tabs", () => {
  assert.doesNotMatch(source, /as ListView\[\]/);
  assert.doesNotMatch(source, /onChange=\{selectProviderView\}/);
  assert.match(source, /aria-label=\{label\} className="mg-segmented cx-connection-switch" role="radiogroup"/);
  assert.match(source, /<ConnectionModeSwitch[\s\S]*?label=\{t\("Codex 的连接方式"\)\}/);
  // 直连时需协议转换、模型路由、直连聚合的那几家标「需 Codex++」：它们离不开 Codex++ 的本地代理。
  assert.match(source, /!gatewayManaged && relayProviderView\(profile\) !== "direct" \? \(/);
});


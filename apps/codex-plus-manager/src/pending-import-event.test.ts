import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { readAppSource } from "./app-source.test-helper.ts";

const read = async (path: string) => (await readFile(new URL(path, import.meta.url), "utf8")).replace(/\r\n/g, "\n");

it("App 级轮询走 usePolling（窗口不可见暂停），数据没变沿用旧引用；聚焦刷新概览有节流", async () => {
  const app = readAppSource();
  assert.match(app, /usePolling\(async \(\) => \{\n\s*const result = await invoke<AutoTakeoverResult>\("load_auto_takeover_state"\);\n\s*if \(autoTakeoverPollingRef\.current\) setAutoTakeoverState\(\(previous\) => keepIfSame\(previous, result\)\);\n\s*\}, 3000, \{ enabled: autoTakeoverPolling \}\);/);
  assert.match(app, /setWeixinStatus\(\(previous\) => keepIfSame\(previous, result\)\);\n\s*\}, 2_000, \{ enabled: route === "weixin", immediate: false \}\);/);
  assert.match(app, /if \(now - lastRefreshAt < FOCUS_REFRESH_MIN_INTERVAL_MS\) return;/);
  // App 里不再有裸 setInterval 轮询这些命令。
  assert.doesNotMatch(app, /window\.setInterval\(load, 3000\)/);
  assert.doesNotMatch(app, /window\.setInterval\(\(\) => void refreshWeixinStatus/);
});

it("顶栏操作按钮在 layout effect 里找挂载点，切页时不晚一帧", async () => {
  const source = await read("./TopbarActions.tsx");
  assert.match(source, /useLayoutEffect\(\(\) => \{\n\s*setSlot\(document\.querySelector\("\[data-topbar-actions\]"\)\);/);
  assert.doesNotMatch(source, /\buseEffect\b/);
});

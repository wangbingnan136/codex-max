import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseThemePreference, resolveTheme, THEME_STORAGE_KEY, toggledThemePreference } from "./theme-mode.ts";

test("入口分块加载前应用与管理器相同的主题，存储不可用时跟随系统", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const boot = new Function("window", "document", html.split("<script>")[1].split("</script>")[0]);
  for (const raw of ["dark", "light", "system", "invalid", null]) {
    for (const matches of [false, true]) {
      const classes: string[] = [];
      boot({
        addEventListener() {}, matchMedia: () => ({ matches }),
        localStorage: raw === null ? null : { getItem: (key: string) => key === THEME_STORAGE_KEY ? raw : null },
      }, { documentElement: { classList: { add: (name: string) => classes.push(name) } } });
      assert.deepEqual(classes, [resolveTheme(parseThemePreference(raw), matches)]);
    }
  }
});

test("老用户存的固定主题原样沿用，没存过或存坏了默认跟随系统", () => {
  assert.equal(parseThemePreference("dark"), "dark");
  assert.equal(parseThemePreference("light"), "light");
  assert.equal(parseThemePreference("system"), "system");
  assert.equal(parseThemePreference(null), "system");
  assert.equal(parseThemePreference("blue"), "system");
});

test("跟随系统时按系统外观解析，固定模式不受系统影响", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("light", true), "light");
});

test("快捷切换按当前看到的颜色切到另一种固定模式", () => {
  assert.equal(toggledThemePreference("dark"), "light");
  assert.equal(toggledThemePreference("light"), "dark");
});

// 配色主题拓展（assets/extensions/color-themes）：四套主题都要有深浅两版，
// 正文、次要文字、链接色按 WCAG AA（4.5:1）复算；CSS 只写 Codex 颜色变量，不写组件选择器。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file: string) => readFileSync(new URL(`../../../assets/extensions/color-themes/${file}`, import.meta.url), "utf8");
const palettes = read("themes.js");
const main = read("main.js");

type Palette = Record<"bg" | "sidebar" | "card" | "popover" | "fg" | "muted" | "border" | "accent" | "accentText" | "accentFg", string>;
type Theme = { name: string; description: string; light: Palette; dark: Palette };
type Palettes = {
  codexPlusColorThemes: Record<string, Theme>;
  codexPlusColorThemeVariables: (theme: Theme, mode: "light" | "dark") => Record<string, string>;
  codexPlusColorThemeCss: (theme: Theme) => string;
};

const scope = new Function(`${palettes}\nreturn { codexPlusColorThemes, codexPlusColorThemeVariables, codexPlusColorThemeCss };`)() as Palettes;

/** WCAG 相对亮度与对比度；主题颜色都是 #rrggbb。 */
function luminance(hex: string): number {
  const [r, g, b] = hex.replace("#", "").match(/../g)!.map((part) => parseInt(part, 16) / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test("四套主题各有深浅两版，正文与次要文字达到 WCAG AA", () => {
  const ids = Object.keys(scope.codexPlusColorThemes);
  assert.deepEqual(ids, ["aurora", "vesper", "kanagawa", "everforest"]);

  for (const id of ids) {
    const theme = scope.codexPlusColorThemes[id];
    assert.ok(theme.name && theme.description, `${id} 需要名称与说明`);
    for (const mode of ["light", "dark"] as const) {
      const palette = theme[mode];
      const code = mode === "dark" ? palette.card : palette.sidebar;
      const label = `${theme.name}/${mode}`;
      assert.ok(contrast(palette.fg, palette.bg) >= 4.5, `${label} 正文对比度不足`);
      assert.ok(contrast(palette.muted, palette.bg) >= 4.5, `${label} 次要文字对比度不足`);
      assert.ok(contrast(palette.muted, code) >= 4.5, `${label} 代码块上的次要文字对比度不足`);
      assert.ok(contrast(palette.accentText, palette.bg) >= 4.5, `${label} 链接色对比度不足`);
      assert.ok(contrast(palette.accentFg, palette.accent) >= 4.5, `${label} 强调色上的文字对比度不足`);
    }

    const css = scope.codexPlusColorThemeCss(theme);
    // 每条规则都从 :root 起头，只有变量，没有组件选择器。
    assert.ok(css.split("\n").every((line) => line.startsWith(":root")), `${theme.name} 写了组件选择器`);
    assert.match(css, /^:root\[data-theme="light"\],:root:not\(\[data-theme="dark"\]\)\{/m);
    assert.match(css, /^:root\[data-theme="dark"\]\{/m);
  }
});

test("主题映射覆盖 Codex 的主表面、文字、边框与强调色变量", () => {
  for (const theme of Object.values(scope.codexPlusColorThemes)) {
    for (const mode of ["light", "dark"] as const) {
      const palette = theme[mode];
      const variables = scope.codexPlusColorThemeVariables(theme, mode);
      assert.equal(variables["--color-surface"], palette.bg, "聊天主表面");
      assert.equal(variables["--color-token-main-surface-primary"], palette.bg);
      assert.equal(variables["--color-token-side-bar-background"], palette.sidebar, "侧栏");
      assert.equal(variables["--color-surface-tertiary"], palette.sidebar, "页面外框");
      assert.equal(variables["--color-surface-elevated-secondary"], palette.card, "输入框");
      assert.equal(variables["--color-token-text-primary"], palette.fg, "正文");
      assert.equal(variables["--color-token-text-secondary"], palette.muted, "次要文字");
      assert.equal(variables["--color-token-border"], palette.border, "边框");
      assert.equal(variables["--color-accent"], palette.accent, "强调色");
      assert.equal(variables["--color-token-focus-border"], palette.accent);
    }
  }
});

test("拓展注册四套主题，并在设置页加「配色主题」分区", () => {
  const registered: Array<{ id: string; name: string; css: string }> = [];
  const section: { value: { title?: string; render?: unknown; options?: { id?: string } } | null } = { value: null };
  const ctx = {
    registerTheme: (definition: { id: string; name: string; css: string }) => registered.push(definition),
    registerSettingsSection: (definition: { title?: string; render?: unknown }, options?: { id?: string }) => {
      section.value = { ...definition, options };
    },
    themes: { current: null },
  };
  new Function("codexPlus", `${palettes}\n${main}`)({ extension: (apply: (value: typeof ctx) => void) => apply(ctx) });

  assert.deepEqual(registered.map((theme) => theme.id), [
    "color-theme-aurora", "color-theme-vesper", "color-theme-kanagawa", "color-theme-everforest",
  ]);
  assert.deepEqual(registered.map((theme) => theme.name), ["极光琉璃", "黑金暮影", "神奈川浪", "苍松雾林"]);
  assert.ok(registered.every((theme) => theme.css.includes("data-theme")));
  assert.equal(section.value?.title, "配色主题");
  assert.equal(section.value?.options?.id, "appearance", "沿用原生「外观」分区的图标");
  assert.equal(typeof section.value?.render, "function");
});

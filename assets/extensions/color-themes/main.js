// 配色主题（随附拓展）：在 codex-max 设置页加一个「配色主题」分组。
// 选择立即生效，主题接口把它记在本机（localStorage["codexPlusExtensionTheme"]），
// 下次启动时 registerTheme 会自动把记住的那一套重新画上；「默认」会清掉这个记录。
codexPlus.extension((ctx) => {
  // 主题 id 带前缀，避免和第三方拓展的主题重名。
  const themeId = (key) => `color-theme-${key}`;

  for (const [key, theme] of Object.entries(codexPlusColorThemes)) {
    ctx.registerTheme({
      id: themeId(key),
      name: theme.name,
      css: codexPlusColorThemeCss(theme),
    });
  }

  const optionHtml = (value, name, description, checked, swatches) => `
    <label class="codex-plus-row" style="cursor:pointer">
      <span style="min-width:0">
        <span class="codex-plus-row-title" style="display:block">${name}</span>
        <span class="codex-plus-row-description" style="display:block">${description}</span>
      </span>
      <span style="display:flex;align-items:center;gap:10px">
        ${swatches}
        <input type="radio" name="codex-plus-color-theme" data-color-theme="${value}" ${checked ? "checked" : ""} style="margin:0">
      </span>
    </label>`;

  // 注册项 id 用 appearance：sectionKey 跟着变成 appearance，沿用 Codex 原生「外观」分区的图标。
  ctx.registerSettingsSection({
    title: "配色主题",
    render: ({ container }) => {
      // 当前外观决定色板小圆点用深色版还是浅色版。
      const mode = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      const current = ctx.themes.current || "";
      const known = Object.keys(codexPlusColorThemes).some((key) => themeId(key) === current);
      // 当前是第三方主题时不冒充「默认」：两个都不选中，用户点哪个就换成哪个。
      const selected = known ? current : current ? "other" : "";

      const options = [
        optionHtml("", "默认（Codex 原样）", "不替换任何颜色", selected === "", ""),
        ...Object.entries(codexPlusColorThemes).map(([key, theme]) => {
          const palette = theme[mode];
          const dots = ["bg", "sidebar", "accent", "fg"]
            .map((role) => `<span aria-hidden="true" style="width:10px;height:10px;border-radius:50%;background:${palette[role]};box-shadow:inset 0 0 0 1px rgba(127,127,127,.35)"></span>`)
            .join("");
          return optionHtml(
            themeId(key),
            theme.name,
            theme.description,
            selected === themeId(key),
            `<span aria-hidden="true" style="display:inline-flex;gap:3px">${dots}</span>`,
          );
        }),
      ].join("");

      container.innerHTML = `<div class="codex-plus-settings-card" data-codex-plus-ext="color-themes" role="radiogroup" aria-label="配色主题">${options}</div>`;
      container.querySelectorAll("input[data-color-theme]").forEach((input) => {
        input.addEventListener("change", () => {
          if (input.checked) ctx.themes.apply(input.dataset.colorTheme || null);
        });
      });
    },
  }, { id: "appearance" });
});

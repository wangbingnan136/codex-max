// 只提取展示需要的色值。完整主题校验及应用由拓展负责，管理器不改写原始 JSON。
const colorPattern = /^#[0-9a-f]{6}$/i;

function palette(value: unknown) {
  if (typeof value !== "object" || !value) return null;
  const { bg, sidebar, accent, fg } = value as Record<string, unknown>;
  const color = (v: unknown): v is string => typeof v === "string" && colorPattern.test(v);
  return color(bg) && color(sidebar) && color(accent) && color(fg) ? { bg, sidebar, accent, fg } : null;
}

export function themePreview(value: unknown) {
  if (typeof value !== "string" || value.length > 8192) return null;
  try {
    const data = JSON.parse(value);
    if (data?.schema !== 1 || typeof data.name !== "string" || !data.name.trim() || data.name.length > 64) return null;
    const light = palette(data.light);
    const dark = palette(data.dark);
    if (!light && !dark) return null;
    return { name: data.name.trim() as string, light: light ?? dark!, dark: dark ?? light! };
  } catch {
    return null;
  }
}

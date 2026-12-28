import { useState, type CSSProperties } from "react";
import { ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";
import { t, tf } from "./i18n";
import { themePreview } from "./theme-preview";

type Preview = NonNullable<ReturnType<typeof themePreview>>;

// 示意图只使用本地色板。墙纸与当前启用主题归 Codex 外观设置管理。
function ThemeSample({ preview }: { preview: Preview }) {
  const vars = Object.fromEntries((["light", "dark"] as const).flatMap((mode) =>
    Object.entries(preview[mode]).map(([role, hex]) => [`--${mode}-${role}`, hex]),
  )) as CSSProperties;
  return (
    <svg className="studio-theme-sample" aria-hidden="true" viewBox="0 0 320 150" preserveAspectRatio="xMidYMid slice" style={vars}>
      <rect width="320" height="150" fill="var(--sky)" />
      <circle cx="211" cy="48" r="14" fill="var(--sun)" />
      <path d="M0 44 36 66 65 52 113 77 140 64 180 83 211 69 229 76 265 53 298 65 320 41V150H0Z" fill="var(--mountain)" opacity=".33" />
      <path d="M0 58 37 75 53 71 94 87 126 80 175 97 216 82 239 88 267 72 294 66 320 48V150H0Z" fill="var(--mountain)" opacity=".52" />
      <path d="M0 82Q52 84 95 97T184 102Q219 93 253 94T320 73V150H0Z" fill="var(--mountain)" />
      <path d="M0 99H320V150H0Z" fill="var(--sky)" opacity=".85" />
      <path d="M0 86Q46 97 122 110L61 116Q152 128 178 150H0ZM320 83Q292 106 226 110L264 116Q204 127 191 150H320Z" fill="var(--bank)" />
    </svg>
  );
}

export function ThemePackages({ items, defaultItem, onChange, id }: {
  defaultItem: string;
  items: string[];
  onChange: (values: string[]) => void;
  id: string;
}) {
  const previews = items.map(themePreview);
  const unfinished = previews.indexOf(null);
  const [selected, setSelected] = useState(Math.max(0, unfinished));
  const [editing, setEditing] = useState<number | null>(unfinished < 0 ? null : unfinished);
  const preview = previews[selected];
  return (
    <div className="studio-packages" id={id}>
      {preview && <figure aria-label={t("主题预览")}><ThemeSample preview={preview} /></figure>}
      {items.map((entry, index) => {
        const item = previews[index];
        const open = editing === index;
        const name = item?.name || `${t("主题包内容")} ${index + 1}`;
        return (
          <div key={index} className="studio-package" data-selected={selected === index}>
            <div className="studio-package-line">
              <button className="studio-package-name" type="button" title={name} aria-pressed={selected === index}
                onClick={() => { setSelected(index); setEditing(item ? null : index); }}>
                {item && <ThemeSample preview={item} />}<span>{name}</span>
              </button>
              <button type="button" className="cx-icon-button" aria-expanded={open}
                title={open ? t("收起编辑器") : t("编辑主题包")} aria-label={`${open ? t("收起编辑器") : t("编辑主题包")} ${name}`}
                onClick={() => { setSelected(index); setEditing(open ? null : index); }}>
                {open ? <ChevronDown /> : <Pencil />}
              </button>
              <button className="cx-icon-button" aria-label={tf("删除第 {0} 项", [index + 1])} title={t("删除")}
                onClick={() => {
                  setSelected((current) => Math.max(0, current - Number(index <= current)));
                  setEditing((current) => current === null || current === index ? null : current - Number(index < current));
                  onChange(items.filter((_, position) => position !== index));
                }} type="button"><Trash2 /></button>
            </div>
            {open && <textarea aria-label={name} className="extension-config-textarea" rows={5} spellCheck={false}
              value={entry} onChange={(event) => onChange(items.map((raw, i) => i === index ? event.currentTarget.value : raw))} />}
          </div>
        );
      })}
      <button type="button" className="cx-secondary" onClick={() => {
        setSelected(items.length); setEditing(items.length); onChange([...items, defaultItem]);
      }}><Plus size={15} />{t("添加一项")}</button>
    </div>
  );
}

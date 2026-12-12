import { Blocks, Download, PackageOpen, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { t, tf } from "@/i18n";
import type { Actions } from "./app-types";
import { CxBanner, CxEmpty } from "./cx-layout";
import "./ExtensionCatalog.css";

export type CatalogEntry = { id: string; name: string; version: string; description: string; recommended: boolean; installedVersion?: string | null; updateAvailable: boolean };
export type InstallPreview = { id: string; name: string; version: string; description: string; permissions: string[]; newPermissions: string[]; sha256: string; installedVersion?: string | null; source: string };
type InstallResult = { message: string; restartRequired: boolean };

export function errorText(failure: unknown): string { return String(failure); }
export function uniquePermissions(previews: InstallPreview[]): string[] { return [...new Set(previews.flatMap((item) => item.permissions))]; }
export function uniqueNewPermissions(previews: InstallPreview[]): string[] { return [...new Set(previews.flatMap((item) => item.newPermissions))]; }

async function tauriInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) throw new Error(t("目录操作需要在 codex-max 桌面应用中完成。"));
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export function ExtensionCatalog({ actions, onClose }: { actions: Actions; onClose: () => void }) {
  const [entries, setEntries] = useState<CatalogEntry[]>([]);
  const [notices, setNotices] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [previews, setPreviews] = useState<InstallPreview[] | null>(null);
  const [busy, setBusy] = useState("");
  const [allowNewPermissions, setAllowNewPermissions] = useState(false);
  const [results, setResults] = useState<string[]>([]);
  const [restartRequired, setRestartRequired] = useState(false);

  const refresh = async () => {
    setLoading(true); setError("");
    try {
      const catalog = await tauriInvoke<{ entries: CatalogEntry[]; notices: string[] }>("extension_catalog");
      setEntries(catalog.entries); setNotices(catalog.notices);
    } catch (failure) { setError(errorText(failure)); } finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  const finish = async (messages: string[], restart: boolean) => {
    setResults(messages); setRestartRequired(restart); setPreviews(null); setAllowNewPermissions(false);
    await actions.refreshCurrent(); await refresh();
  };
  const previewOne = async (source: string, key: string) => {
    setBusy(key); setError(""); setResults([]); setAllowNewPermissions(false);
    try { setPreviews([{ ...await tauriInvoke<Omit<InstallPreview, "source">>("preview_extension_install", { source }), source }]); }
    catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  };
  const importLocal = async () => {
    setBusy("import"); setError(""); setResults([]);
    try {
      if (!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) throw new Error(t("目录操作需要在 codex-max 桌面应用中完成。"));
      const { open } = await import("@tauri-apps/plugin-dialog");
      const source = await open({ multiple: false, directory: false, filters: [{ name: "ZIP", extensions: ["zip"] }] });
      if (source) await previewOne(source, "import");
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  };
  const previewRecommended = async () => {
    const recommended = entries.filter((entry) => entry.recommended && !entry.installedVersion);
    setBusy("recommended"); setError(""); setResults([]); setAllowNewPermissions(false);
    try {
      const next = await Promise.all(recommended.map(async (entry) => ({ ...await tauriInvoke<Omit<InstallPreview, "source">>("preview_extension_install", { source: entry.id }), source: entry.id })));
      if (!next.length) throw new Error(t("当前没有可安装的推荐拓展。"));
      setPreviews(next);
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  };
  const install = async () => {
    if (!previews) return;
    setBusy("install"); setError("");
    const messages: string[] = []; let restart = false;
    try {
      for (const preview of previews) {
        try {
          const result = await tauriInvoke<InstallResult>("install_extension_package", { source: preview.source, sha256: preview.sha256, allowNewPermissions });
          messages.push(`${preview.name}：${result.message}`); restart ||= result.restartRequired;
        } catch (failure) { messages.push(`${preview.name}：${t("安装失败")} ${errorText(failure)}`); }
      }
      await finish(messages, restart);
    } catch (failure) { setError(errorText(failure)); } finally { setBusy(""); }
  };
  const newPermissions = previews ? uniqueNewPermissions(previews) : [];
  return <section className="extension-catalog" role="dialog" aria-modal="true" aria-label={t("官方目录与导入")}>
    <header><div><h2>{t("官方目录与导入")}</h2><p>{t("新装拓展默认启用，升级保留原有开关。")}</p></div><button className="mg-icon-button" type="button" onClick={onClose} disabled={!!busy} aria-label={t("关闭目录")}><X /></button></header>
    <div className="extension-catalog-body">
      {!previews && <div className="extension-catalog-actions"><button className="cx-secondary" type="button" onClick={() => void importLocal()} disabled={!!busy}><PackageOpen />{t("导入本地 ZIP")}</button><button className="cx-secondary" type="button" onClick={() => void previewRecommended()} disabled={!!busy || loading}><Download />{t("安装推荐组合")}</button><button className="mg-icon-button" type="button" title={t("刷新目录")} onClick={() => void refresh()} disabled={!!busy || loading}><RefreshCw /></button></div>}
      {notices.map((notice) => <CxBanner key={notice} tone="warn" title={t("目录提示")} detail={notice} />)}
      {error ? <p className="studio-error" role="alert">{error}</p> : null}
      {results.length ? <div className="extension-catalog-results" role="status">{results.map((message) => <p key={message}>{message}</p>)}</div> : null}
      {restartRequired ? <CxBanner tone="warn" title={t("等待重启 Codex")} detail={t("请在方便时重启 Codex，让待处理的变更生效。")} /> : null}
      {previews ? null : loading ? <p role="status">{t("正在读取目录…")}</p> : <div className="extension-catalog-list">
        {entries.map((entry) => <article className="extension-catalog-row" key={entry.id}><Blocks /><div><strong>{entry.name}</strong><small>{entry.description || entry.id}</small><small>{entry.installedVersion ? tf("已安装 v{0}", [entry.installedVersion]) : tf("目录版本 v{0}", [entry.version])}{entry.updateAvailable ? ` · ${t("有更新，可手动安装")}` : ""}</small></div><button className={entry.updateAvailable ? "cx-primary" : "cx-secondary"} type="button" disabled={!!busy || Boolean(entry.installedVersion && !entry.updateAvailable)} onClick={() => void previewOne(entry.id, entry.id)}>{busy === entry.id ? t("读取中…") : entry.updateAvailable ? t("更新") : entry.installedVersion ? t("已安装") : t("安装")}</button></article>)}
        {!entries.length && !error ? <CxEmpty title={t("目录暂时为空，可导入本地 ZIP。")} /> : null}
      </div>}
      {previews ? <section className="extension-catalog-preview"><h3>{previews.length > 1 ? t("确认安装推荐组合") : tf("确认安装「{0}」", [previews[0].name])}</h3>{previews.map((preview) => <div key={preview.id}><strong>{preview.name} v{preview.version}</strong><p>{preview.description}</p><small>{preview.installedVersion ? tf("当前版本 v{0}，更新会保留原有开关。", [preview.installedVersion]) : null}</small>
        <p>{preview.source === preview.id ? t("官方拓展目录") : t("本地 ZIP")} · {preview.source}</p>
        <small>SHA-256 · {preview.sha256}</small>
      </div>)}<strong>{t("来源与权限")}</strong><p>{t("拓展可运行代码，请只安装信任的来源。")}</p><ul>{uniquePermissions(previews).map((permission) => <li key={permission}>{permission}</li>)}</ul>{newPermissions.length ? <><p className="studio-error">{t("本次包含新权限，必须单独确认。")}</p><ul>{newPermissions.map((permission) => <li key={permission}>{permission}</li>)}</ul><label><input type="checkbox" checked={allowNewPermissions} onChange={(event) => setAllowNewPermissions(event.currentTarget.checked)} />{t("我允许上述新增权限")}</label></> : null}<div className="extension-catalog-preview-actions"><button className="cx-secondary" type="button" onClick={() => setPreviews(null)} disabled={busy === "install"}>{t("取消")}</button><button className="cx-primary" type="button" onClick={() => void install()} disabled={busy === "install" || (newPermissions.length > 0 && !allowNewPermissions)}>{busy === "install" ? t("安装中…") : previews.some((p) => p.installedVersion) ? t("确认更新") : t("确认安装并启用")}</button></div></section> : null}
    </div>
  </section>;
}

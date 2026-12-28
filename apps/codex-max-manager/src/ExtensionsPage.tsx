// 拓展页（本地拓展、内置拓展）与启动急救页。
import { invoke } from "@tauri-apps/api/core";
import { Blocks, Check, PowerOff, RefreshCw, Settings, Sparkles, Trash2, AppWindow, ArrowUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ExtensionConfigForm } from "./extension-config-form";
import { ExtensionManagerPanel } from "./ExtensionManagerPanel";
import { TopbarActions } from "./TopbarActions";
import { localScriptState, type LocalScriptState } from "./extension-manager-pages";
import { Menu, MenuItem } from "./ManagementPages";
import {
  enhancementItem,
} from "./enhancement-catalog";
import { getLanguage, t, tf } from "@/i18n";
import { CxBadge, CxBanner, CxCard, CxEmpty, CxSection, CxToolbar } from "./cx-layout";
import {
  ClipboardList, Columns2, Cpu, FileDown, GitBranch, Image, MessageSquareText, Palette, PanelRight, Plus,
  Puzzle, RotateCcw, Server, ShieldCheck, Zap, type LucideIcon,
} from "lucide-react";
import * as AgentCx from "./cx-layout"; // cx-pages:agents：Agent 页面在函数内解构，避免和别的分组的具名导入重名
import type { Actions, BackendSettings, BuiltinExtension, SettingsResult, UserScriptInventory } from "./app-types";
import type { ManagerExtensionPage, ManagerPageConflict } from "./extension-manager-pages";
import { isKnownRoute, routeTitle } from "./routes";
import { AutoSaveStatus, ToggleVisual, useEnhanceAutoSave } from "./app-shared";
import { ExtensionCatalog } from "./ExtensionCatalog";

/// 「启动急救」页：把所有能让 Codex 恢复启动 / 恢复正常显示的开关放在一处——
/// 增强总开关（关掉后 Codex 不再注入，没法在 Codex 里再打开）、总开关关掉后仍生效的独立模式补丁、
/// 本地拓展总开关与「下次启动跳过拓展」。其余内置拓展的开关只在 Codex 里的 codex-max 设置页里改。
export function EnhanceScreen({
  dirty,
  form,
  onFormChange: applyForm,
  settings,
  launchPending,
  actions,
}: {
  dirty: boolean;
  form: BackendSettings;
  onFormChange: (value: BackendSettings) => void;
  settings: SettingsResult | null;
  launchPending: boolean;
  actions: Actions;
}) {
  const { CxBanner, CxCard, CxSection } = AgentCx;
  const onFormChange = applyForm;
  const autoSave = useEnhanceAutoSave(dirty, form, actions.autoSaveSettings);
  const masterEnabled = form.enhancementsEnabled;
  const masterItem = enhancementItem("enhancementsEnabled");
  const inventory = settings?.user_scripts;
  const localEnabled = inventory?.enabled !== false;
  const skipNextStart = Boolean(inventory?.skip_next_start);
  return (
    <div className="settings-page enhance-page sectioned-page cx-enhance-page">
      <div className="cx-enhance-bar" id="enhance-page-controls">
        <span className="cx-toolbar-spacer" />
        <span className="enhance-save-actions cx-enhance-save">
          <AutoSaveStatus state={autoSave} />
        </span>
      </div>
      <div className="sectioned-body cx-enhance-body">
      {masterEnabled ? null : (
        <CxBanner icon={<PowerOff />} title={t("内置拓展已全部暂停")} detail={t("独立模式里的补丁仍然生效；服务配置会保留。")} tone="warn">
          <button className="cx-primary" onClick={() => onFormChange({ ...form, enhancementsEnabled: true })} type="button">{t("全部启用")}</button>
        </CxBanner>
      )}
      <CxCard>
        <div className="feature-toggle cx-enhance-moved" data-enhance-moved="codex">
          <span>
            <strong>{t("Codex 打不开或显示异常时在这里处理")}</strong>
            <small>{t("这里只放能让 Codex 恢复启动的开关；各项内置拓展的开关在 Codex 左侧栏的「codex-max」设置页里。")}</small>
          </span>
        </div>
      </CxCard>
      {/* 总开关和下面几组一样放进卡片：一行标题 + 说明，右侧开关。 */}
      <CxSection className="cx-feature-group" id="enhance-group-master" title={t("内置拓展")}>
        <CxCard className="cx-feature-card">
          <FeatureToggle
            checked={form.enhancementsEnabled}
            detail={t(masterItem.description)}
            onChange={(value) => onFormChange({ ...form, enhancementsEnabled: value })}
            title={t(masterItem.title)}
          />
        </CxCard>
      </CxSection>
      {/* 本地拓展的整体开关立即生效（不走设置表单的自动保存），和「万物皆拓展」页的三点菜单是同一份状态。 */}
      <CxSection className="cx-feature-group" id="enhance-group-extensions" title={t("本地拓展")}>
        <CxCard className="cx-feature-card">
          <FeatureToggle
            checked={localEnabled}
            detail={t("关掉后 Codex 不再注入任何本地拓展；各拓展的启停设置不会改变")}
            disabled={!inventory}
            onChange={(value) => void actions.setUserScriptsEnabled(value)}
            title={t("启用本地拓展")}
          />
          <FeatureToggle
            checked={skipNextStart}
            detail={t("拓展导致黑屏或卡死时，下一次启动先跳过拓展；各拓展的启停设置不会改变")}
            disabled={!inventory}
            onChange={(value) => void actions.setUserScriptsSkipNextStart(value)}
            title={t("下次启动跳过拓展")}
          />
        </CxCard>
      </CxSection>
      </div>
    </div>
  );
}

type ConfigDraft = { changes: Record<string, unknown>; saving?: boolean };

export function UserScriptsScreen({ settings, onOpenRescue, onOpenPluginMarket, actions, managerPages = [], managerPageConflicts = {} }: {
  settings: SettingsResult | null; onOpenRescue: () => void; onOpenPluginMarket?: () => void; actions: Actions;
  /** 当前可用的拓展管理器页面与顶替冲突：App 算好的那一份（侧栏入口、⌘K、顶替都用它），行菜单「打开面板」和冲突提示与之一致。 */
  managerPages?: ManagerExtensionPage[];
  managerPageConflicts?: Record<string, ManagerPageConflict[]>;
}) {
  const [reloading, setReloading] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const reload = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      await actions.reloadUserScripts();
    } finally {
      setReloading(false);
    }
  };
  const inventory = settings?.user_scripts;
  const scripts = inventory?.scripts ?? [];
  // 仅缓存改过的字段，搜索或切换详情时保留，拓展移除或升级时丢弃。
  const [drafts, setDrafts] = useState(() => new Map<string, ConfigDraft>());
  const draftKey = (script: (typeof scripts)[number]) => JSON.stringify([script.key, script.package?.id, script.package?.version]);
  useEffect(() => {
    setDrafts((current) => {
      if (!current.size) return current;
      const installed = new Set(scripts.map(draftKey));
      const remaining = new Map([...current].filter(([key]) => installed.has(key)));
      return remaining.size === current.size ? current : remaining;
    });
  }, [inventory?.scripts]);
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const localEnabled = inventory?.enabled !== false;
  const skipNextStart = Boolean(inventory?.skip_next_start);
  const [filter, setFilter] = useState<"all" | "on" | "off">("all");
  const [detailsHidden, setDetailsHidden] = useState(false);
  const matches = (query
    ? scripts.filter((script) => [script.name, script.key, script.package?.id, script.package?.description,
      localizedPackageText(script.package?.locales, "title", ""), localizedPackageText(script.package?.locales, "description", "")].filter(Boolean).join(" ").toLocaleLowerCase().includes(query))
    : scripts);
  const enabledCount = matches.filter((item) => item.enabled).length;
  const localScripts = filter === "all" ? matches : matches.filter((item) => item.enabled === (filter === "on"));
  const filters = [
    { id: "all", label: t("全部"), count: matches.length },
    { id: "on", label: t("已启用"), count: enabledCount },
    { id: "off", label: t("已停用"), count: matches.length - enabledCount },
  ] as const;
  const [selection, setSelection] = useState<string | null>(null);
  const selected = localScripts.find((item) => item.key === selection) ?? localScripts[0];
  const inspector = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const select = (key: string) => {
    setDetailsHidden(false);
    setSelection(key);
    if (window.matchMedia("(max-width: 900px)").matches) {
      requestAnimationFrame(() => {
        inspector.current?.focus({ preventScroll: true });
        inspector.current?.scrollIntoView({ block: "start" });
      });
    }
  };
  // 抢先顶替的拓展按本地列表里显示的名字说，找不到（不该发生）时退回它的页面标题。
  const overrideConflictsFor = (key: string) => (managerPageConflicts[key] ?? []).map((conflict) => {
    const winner = (inventory?.scripts ?? []).find((item) => item.key === conflict.by.key);
    return { by: winner ? localizedPackageText(winner.package?.locales, "title", winner.name) : conflict.by.title, routes: conflict.routes };
  });
  const scriptRow = (script: (typeof scripts)[number]) => (
    <ScriptRow
      key={draftKey(script)}
      script={script}
      draft={drafts.get(draftKey(script))}
      onDraftChange={(next, expected) => setDrafts((current) => {
        const key = draftKey(script);
        // 移除后重新安装同版本时，旧的保存结果不能覆盖新草稿。
        if (expected && current.get(key) !== expected) return current;
        const updated = new Map(current);
        if (next) updated.set(key, next);
        else updated.delete(key);
        return updated;
      })}
      globalEnabled={localEnabled}
      actions={actions}
      managerPageAvailable={managerPages.some((page) => page.key === script.key)}
      overrideConflicts={overrideConflictsFor(script.key)}
    />
  );
  return (
    <div className="tp-page cx-page user-scripts-page">
      <TopbarActions>
        <button className="cx-secondary" disabled={reloading} onClick={() => void reload()} title={t("应用本地拓展及开关；旧版脚本可能需要刷新 Codex 页面")} type="button">
          <RefreshCw className={reloading ? "animate-spin" : ""} />
          {t("热重载")}
        </button>
        <button className="cx-primary" onClick={() => setCatalogOpen(true)} type="button" title={t("官方目录与导入")}>
          <Plus />{t("导入")}
        </button>
        {/* 不常用的整体开关收进三点菜单；关着时页面顶部会有一条提示带「启用」。 */}
        <Menu label={t("更多操作")}>
          <MenuItem onClick={() => void actions.refreshCurrent()}>{t("刷新列表")}</MenuItem>
          <MenuItem checked={localEnabled} disabled={!inventory} onClick={() => void actions.setUserScriptsEnabled(!localEnabled)}>{t("启用本地拓展")}</MenuItem>
          <MenuItem checked={skipNextStart} disabled={!inventory} onClick={() => void actions.setUserScriptsSkipNextStart(!skipNextStart)}>{t("下次启动跳过拓展")}</MenuItem>
          {/* 这两个整体开关在「启动急救」页里也有一份（Codex 打不开时从那里一起处理）。 */}
          <MenuItem onClick={onOpenRescue}>{t("打开启动急救")}</MenuItem>
        </Menu>
      </TopbarActions>
      {catalogOpen ? <ExtensionCatalog actions={actions} onClose={() => setCatalogOpen(false)} /> : null}
      <div className="studio-columns" data-details={!!selected && !detailsHidden}>
        <div className="studio-list" ref={list} tabIndex={-1}>
          <div className="studio-filters">
            <nav aria-label={t("筛选拓展")}>
              {filters.map(({ id, label, count }) => (
                <button key={id} type="button" aria-current={id === filter ? "true" : undefined} onClick={() => setFilter(id)}>
                  {label}<small>{count}</small>
                </button>
              ))}
            </nav>
            <CxToolbar onQuery={setSearch} placeholder={t("搜索拓展")} query={search} />
            {selected && detailsHidden ? <button type="button" className="cx-icon-button" onClick={() => select(selected.key)}
              title={t("展开详情")} aria-label={t("展开详情")}><PanelRight /></button> : null}
          </div>
          {/* 顶部最多一条状态提示：整体关闭优先，其次是「下次启动跳过」。 */}
          {inventory && !localEnabled ? (
            <CxBanner
              detail={t("拓展开着，但「启用本地拓展」整体开关关着，暂不注入")}
              icon={<PowerOff />}
              title={t("本地拓展已整体关闭")}
              tone="warn"
            >
              <button className="cx-secondary" onClick={() => void actions.setUserScriptsEnabled(true)} type="button">{t("启用")}</button>
            </CxBanner>
          ) : skipNextStart ? (
            <CxBanner detail={t("拓展导致黑屏或卡死时，下一次启动先跳过拓展；各拓展的启停设置不会改变")} icon={<PowerOff />} title={t("下次启动会跳过拓展")} tone="warn">
              <button className="cx-secondary" onClick={() => void actions.setUserScriptsSkipNextStart(false)} type="button">{t("取消跳过")}</button>
            </CxBanner>
          ) : null}
          {inventory?.migration_notices?.map((notice) => (
            <CxBanner key={notice} title={t("目录提示")} detail={notice} tone="warn" />
          ))}
          {localScripts.map((script) => {
            const active = script.key === selected?.key;
            const title = localizedPackageText(script.package?.locales, "title", script.name);
            const desc = localizedPackageText(script.package?.locales, "description", script.package?.description ?? "");
            return <div className="studio-feature" key={script.key} data-selected={active}>
              <button type="button" aria-pressed={active} aria-controls="studio-inspector" onClick={() => select(script.key)}>
                <FeatureGlyph name={title} id={script.package?.id} />
                <span className="studio-feature-copy"><strong>{title}</strong><small title={desc || script.key}>{desc || script.key}</small></span>
              </button>
              <label className="relay-bare-switch">
                <input type="checkbox" aria-label={tf("启用 {0}", [title])} checked={script.enabled} onChange={() => void actions.setUserScriptEnabled(script.key, !script.enabled)} />
                <ToggleVisual />
              </label>
            </div>;
          })}
          {!inventory ? <p role="status" className="studio-hint">{t("正在读取拓展…")}</p> : !localScripts.length ? (
            <CxCard>
              <CxEmpty title={query || filter !== "all" ? t("没有匹配的拓展。") : t("还没有本地拓展。")}>
                {query || filter !== "all" ? <button className="cx-secondary" onClick={() => { setSearch(""); setFilter("all"); }} type="button">{t("重置筛选")}</button> : null}
              </CxEmpty>
            </CxCard>
          ) : null}
          {inventory?.builtins?.length ? <BuiltinExtensionsSummary builtins={inventory.builtins} /> : null}
          <div className="studio-links"><ExtensionCreatorCard />{onOpenPluginMarket && <button type="button" className="cx-link" onClick={onOpenPluginMarket}>{t("Codex 插件")}</button>}</div>
        </div>
        {selected && <aside id="studio-inspector" key={selected.key} className="studio-inspector" hidden={detailsHidden} ref={inspector} tabIndex={-1} aria-label={t("功能详情")}>
          <div className="studio-inspector-bar" data-tauri-drag-region="deep">
            <strong>{t("拓展详情")}</strong>
            <button type="button" className="cx-icon-button" onClick={() => {
              setDetailsHidden(true);
              list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
            }}
              title={t("收起详情")} aria-label={t("收起详情")}><PanelRight /></button>
          </div>
          {scriptRow(selected)}
          <button type="button" className="cx-link studio-back" onClick={() => list.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()}><ArrowUp size={14}/>{t("返回功能列表")}</button>
        </aside>}
      </div>
    </div>
  );
}

function FeatureToggle({
  title,
  detail,
  checked,
  disabled = false,
  onChange,
}: {
  title: string;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const { CxBadge } = AgentCx;
  // 「（实验）」从标题里拿出来做成小标签；说明里写了要重启 Codex 的，标题旁加「需重启」。
  const experimental = EXPERIMENTAL_TITLE.test(title);
  const needsRestart = RESTART_HINT.test(detail);
  return (
    <label className={`feature-toggle ${disabled ? "disabled" : ""}`}>
      <input
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
        type="checkbox"
      />
      <span>
        <strong>
          {experimental ? title.replace(EXPERIMENTAL_TITLE, "") : title}
          {experimental ? <CxBadge tone="warn">{t("实验")}</CxBadge> : null}
          {needsRestart ? <CxBadge>{t("需重启")}</CxBadge> : null}
        </strong>
        <small title={detail}>{detail}</small>
      </span>
      <ToggleVisual />
    </label>
  );
}

const EXPERIMENTAL_TITLE = /\s*(?:（实验性?）|\(experimental\))$/i;
const RESTART_HINT = /重启 ?Codex|重新启动 ?Codex|下次启动 ?Codex|restart(?:ing)? Codex|relaunch/i;

/// 本地脚本合并状态的文案与悬停说明。
function localScriptStateLabel(state: LocalScriptState): { label: string; hint: string } {
  switch (state) {
    case "off":
      return { label: t("已关闭"), hint: t("该拓展已关闭，不会注入 Codex") };
    case "globalOff":
      return { label: t("整体已关闭"), hint: t("拓展开着，但「启用本地拓展」整体开关关着，暂不注入") };
    case "loaded":
      return { label: t("已加载"), hint: t("已在 Codex 里运行") };
    case "loading":
      return { label: t("加载中"), hint: t("正在 Codex 里加载") };
    case "failed":
      return { label: t("加载失败"), hint: t("拓展在 Codex 里运行出错") };
    case "unknown":
      return { label: t("状态待确认"), hint: t("请检查实际效果") };
    case "notLoaded":
      return { label: t("未加载"), hint: t("Codex 未运行或尚未热重载拓展") };
  }
}

type ExtensionCreatorStatus = {
  status: "connected" | "not_connected" | "disconnected" | "conflict";
  message: string;
  configPath?: string;
  extensionsDirectory?: string;
};

// 只按功能类别选图标，第三方拓展和本地脚本同样适用，不依赖某个包的 ID。
const featureIcons: Array<[RegExp, LucideIcon]> = [
  [/theme|palette|配色|主题/i, Palette],
  [/image|photo|图片|附件/i, Image],
  [/export|markdown|导出/i, FileDown],
  [/memory|cpu|内存/i, Cpu],
  [/orchestrat|swarm|协作|编排/i, GitBranch],
  [/plan|task|计划|任务/i, ClipboardList],
  [/fast|speed|加速/i, Zap],
  [/ssh|server|服务器/i, Server],
  [/rollback|rewind|回退/i, RotateCcw],
  [/sidebar|width|侧栏|宽度/i, Columns2],
  [/chat|suggest|message|对话|建议/i, MessageSquareText],
  [/guard|security|安全|守护/i, ShieldCheck],
];

function FeatureGlyph({ name, id }: { name: string; id?: string }) {
  const label = `${id ?? ""} ${name}`;
  const Icon = featureIcons.find(([pattern]) => pattern.test(label))?.[1] ?? Puzzle;
  return <span className="studio-glyph"><Icon aria-hidden="true" size={19} strokeWidth={1.7} /></span>;
}

/// 工具条右侧的主按钮「对话造拓展」：一键把拓展创作 MCP 接入 Codex；接入后按钮变成「已接入」，再点一次取消接入。
/// 说明放在悬停里，不再单独占一张卡。
function ExtensionCreatorCard() {
  const [state, setState] = useState<ExtensionCreatorStatus | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState("");
  const request = async (action: "status" | "connect" | "disconnect") => {
    setBusy(action === "status" ? null : action);
    setError("");
    try {
      setState(await invoke<ExtensionCreatorStatus>("extension_creator_request", { action }));
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    void request("status");
  }, []);
  const connected = state?.status === "connected";
  const hint = error || (connected
    ? t("新开一个 Codex 对话，说「帮我做个拓展：…」即可；不造拓展时可取消接入，省下工具说明占用的上下文")
    : state?.status === "disconnected" ? t("已取消接入，新开的 Codex 对话不再加载拓展创作工具；要造拓展时再接入")
    : state?.status === "conflict" ? state.message : t("在 Codex 对话里描述需求，agent 直接写出拓展并热重载"));
  return (
    <button
      aria-pressed={connected}
      className={connected ? "cx-secondary ext-creator" : "cx-primary ext-creator"}
      data-error={error ? "true" : undefined}
      data-status={state?.status ?? "loading"}
      disabled={busy !== null || !state || (!connected && state.status === "conflict")}
      onClick={() => void request(connected ? "disconnect" : "connect")}
      title={`${hint}${connected ? `\n${t("再点一次取消接入")}` : ""}${state?.extensionsDirectory ? `\n${state.extensionsDirectory}` : ""}`}
      type="button"
    >
      {connected ? <Check /> : <Sparkles />}
      {busy === "connect" ? t("接入中…") : busy === "disconnect" ? t("取消中…") : connected ? t("对话造拓展已接入") : t("对话造拓展")}
    </button>
  );
}

/// 拓展包 locale/<语言>.json 里的本地化名称与描述：先找当前界面语言，再找 en，最后用清单原值。
function localizedPackageText(
  locales: Record<string, { title?: string | null; description?: string | null }> | undefined,
  field: "title" | "description",
  fallback: string,
): string {
  if (!locales) return fallback;
  for (const lang of [getLanguage(), "en"]) {
    const hit = Object.keys(locales).find((key) => key.toLowerCase() === lang || key.toLowerCase().startsWith(`${lang}-`));
    const value = hit ? locales[hit]?.[field] : null;
    if (typeof value === "string" && value.trim()) return value;
  }
  return fallback;
}

/// 本地拓展列表底部的内置拓展摘要：codex-max 自带的功能都是内置拓展，开关与参数统一在 Codex 里的 codex-max 设置页管理，
/// 这里只给个数和被顶替的项（只读，不可点），免得两处各有一套开关。
function BuiltinExtensionsSummary({ builtins }: { builtins: BuiltinExtension[] }) {
  const enabled = builtins.filter((builtin) => builtin.enabled && !builtin.replacedBy).length;
  const replaced = builtins.filter((builtin) => builtin.replacedBy);
  return (
    <div className="studio-builtins">
      <span><Blocks aria-hidden="true" size={14} />{t("内置拓展")} <strong>{enabled} / {builtins.length}</strong></span>
      <small>{t("在 Codex 内管理")}</small>
      {replaced.length > 0 && <small>{tf("已被顶替：{0}", [replaced.map((builtin) => `${t(builtin.name)} → ${String(builtin.replacedBy).replace(/^user:/, "")}`).join("、")])}</small>}
    </div>
  );
}

/// 清单 manager.replaces 里的路由 id 换成界面上的页面名（不认得的照原样）；
/// 本地服务的几个页签带上「本地服务」，免得「设置」「路由」看不出是哪一页。
function managerRouteLabel(id: string): string {
  if (!isKnownRoute(id)) return id;
  return routeTitle(id);
}

/// 当前选中拓展的状态、参数和管理操作。
function ScriptRow({ script, globalEnabled, actions, draft, onDraftChange, managerPageAvailable = false, overrideConflicts = [] }: {
  draft?: ConfigDraft;
  onDraftChange: (next: ConfigDraft | undefined, expected?: ConfigDraft) => void;
  script: NonNullable<UserScriptInventory["scripts"]>[number]; globalEnabled: boolean; actions: Actions;
  /** 这个拓展的管理器页面当前可用（启用中、清单无误、总开关开着；和侧栏入口同一个判断）。 */
  managerPageAvailable?: boolean;
  /** 声明了顶替、但被先声明的拓展抢先的管理器页面：`by` 是抢先那个拓展的名字。 */
  overrideConflicts?: Array<{ by: string; routes: string[] }>;
}) {
  const enabled = script.enabled;
  const isPackage = script.kind === "package";
  const source = isPackage
    ? tf("拓展包 · {0}", [script.package?.version || t("未知版本")])
    : script.source === "builtin" ? t("内置") : t("用户");
  // 拓展包是文件夹：后端整个移进废纸篓（可找回，#2919），单文件脚本直接删除。
  const canDelete = script.source === "user";
  const canUninstall = script.source === "installed" && script.key === `installed:${script.package?.id ?? ""}`;
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [purge, setPurge] = useState(false);
  const [uninstallBusy, setUninstallBusy] = useState(false);
  const [uninstallError, setUninstallError] = useState("");
  const state = localScriptState(script, globalEnabled);
  const { label, hint } = localScriptStateLabel(state);
  const stateHint = state === "failed" && script.error ? `${hint}\n${script.error}` : hint;
  const configSchema = script.package?.configSchema ?? [];
  // 拓展自己的设置页（settings.page）优先，没有时用按清单 config 生成的通用表单。
  const settingsPage = !!script.package?.settingsPage;
  const hasSettings = settingsPage || configSchema.length > 0;
  const [configOpen, setConfigOpen] = useState(true);
  // 拓展自己的管理器面板（manager.page）：和侧栏入口、顶替同一个条件才能打开（启用中、清单无误）。
  // 拓展在 Codex 页面里运行出错（script.error）不影响它的面板，两处不会一个有一个没有。
  const managerPage = enabled && managerPageAvailable ? script.package?.managerPage ?? null : null;
  const [panelOpen, setPanelOpen] = useState(false);
  const displayName = localizedPackageText(script.package?.locales, "title", script.name);
  const displayDescription = localizedPackageText(script.package?.locales, "description", script.package?.description ?? "");
  // 拓展声明的能力，排成一行小标签；警示类（资源超限、顶替管理器页面被别的拓展抢先）用警告色。
  const pkg = script.package;
  const joined = (parts: unknown[]) => parts.filter((part): part is string => typeof part === "string" && part !== "").join("、");
  // badge：警示类标签在标题旁显示的文字（没给时就是 text）。
  type CapabilityTag = { text: string; tone?: "warn"; title?: string; badge?: string };
  const capabilityCandidates: Array<CapabilityTag | null> = [
    pkg?.hookEvents?.length ? { text: tf("Codex 钩子：{0}", [pkg.hookEvents.join("、")]) } : null,
    pkg?.tools?.length ? { text: tf("模型工具：{0}", [pkg.tools.join("、")]) } : null,
    pkg?.backend ? { text: t("常驻后台") } : null,
    pkg?.services?.length ? { text: tf("提供服务：{0}", [pkg.services.join("、")]) } : null,
    pkg?.toolPipeline && (pkg.toolPipeline.preExecute || pkg.toolPipeline.execute || pkg.toolPipeline.postExecute)
      ? { text: tf("工具管道：{0}", [joined([pkg.toolPipeline.preExecute && t("改参数"), pkg.toolPipeline.execute && t("代为执行"), pkg.toolPipeline.postExecute && t("改结果")])]) }
      : null,
    pkg?.codex?.skills?.length ? { text: tf("技能：{0}", [pkg.codex.skills.join("、")]) } : null,
    pkg?.codex?.agents?.length ? { text: tf("子 agent：{0}", [pkg.codex.agents.join("、")]) } : null,
    pkg?.codex?.mcpServers?.length ? { text: tf("MCP 服务器：{0}", [pkg.codex.mcpServers.join("、")]) } : null,
    pkg?.codex?.instructions ? { text: t("全局指令") } : null,
    pkg?.codex?.prompts?.length || pkg?.codex?.resources?.length
      ? { text: tf("提示词 / 资源：{0}", [[...(pkg.codex.prompts ?? []), ...(pkg.codex.resources ?? [])].join("、")]) }
      : null,
    pkg?.schedules?.length ? { text: tf("定时任务：{0}", [pkg.schedules.map((item) => item.at ? `${item.method} ${item.at}` : tf("{0} 每 {1} 分钟", [item.method, String(item.everyMinutes ?? "")])).join("、")]) } : null,
    pkg?.http ? { text: tf("HTTP 路由：/ext/{0}/", [pkg.id]) } : null,
    pkg?.launch?.before || pkg?.launch?.after || pkg?.launch?.args?.length
      ? { text: tf("启动前后：{0}", [joined([!!pkg.launch.before && t("启动前脚本"), !!pkg.launch.after && t("退出后脚本"), !!pkg.launch.args?.length && tf("启动参数 {0}", [pkg.launch.args.join(" ")])])]) }
      : null,
    pkg?.preload?.scripts ? { text: t("页面最早期脚本") } : null,
    pkg?.replaces?.length ? { text: tf("顶替内置拓展：{0}", [pkg.replaces.join("、")]) } : null,
    pkg?.managerPage?.replaces?.length ? { text: tf("顶替管理器页面：{0}", [pkg.managerPage.replaces.map(managerRouteLabel).join("、")]) } : null,
    pkg?.routes?.length ? { text: tf("数据路由：{0}", [pkg.routes.join("、")]) } : null,
    pkg?.skippedAssets?.length
      ? { text: tf("资源超出大小上限未加载：{0}", [pkg.skippedAssets.join("、")]), tone: "warn" as const, title: pkg.skippedAssets.join("\n"), badge: t("资源超限") }
      : null,
    // 两个拓展顶替同一页时先声明的生效：这里说清哪一页没顶替上、被谁抢先。
    ...overrideConflicts.map((conflict) => ({
      text: tf("顶替「{0}」未生效：已被「{1}」顶替", [conflict.routes.map(managerRouteLabel).join("、"), conflict.by]),
      tone: "warn" as const,
    })),
  ];
  const capabilityTags = capabilityCandidates.filter((tag): tag is CapabilityTag => tag !== null);
  // 一行只放一句说明：有描述用描述，没有就列能力；完整的能力清单放进悬停。警示类能力单独打橙色标签。
  const plainTags = capabilityTags.filter((tag) => tag.tone !== "warn");
  const warnTags = capabilityTags.filter((tag) => tag.tone === "warn");
  const detailText = displayDescription || plainTags.map((tag) => tag.text).join(" · ");
  const detailHover = [displayDescription, ...plainTags.map((tag) => tag.text)].filter(Boolean).join("\n");
  return (
    <>
      <header className="studio-detail-head"><FeatureGlyph name={displayName} id={pkg?.id} /><div>
        <h2>{displayName}</h2><small title={stateHint}>{pkg?.version ? `v${pkg.version}` : source} · {label}</small>
      </div></header>
      <p className="studio-description"><span title={detailHover}>{detailText || script.key}</span></p>
      {warnTags.map((tag) => <CxBadge key={tag.text} title={tag.title ?? tag.text} tone="warn">{tag.badge ?? tag.text}</CxBadge>)}
      {script.error && <p className="studio-error" role="status">{script.error}</p>}
      <div className="studio-detail-tools"><strong>{t("参数设置")}</strong>
      {hasSettings ? (
        <button
          type="button"
          className="mg-icon-button"
          title={configOpen ? t("收起设置") : t("设置")}
          aria-label={tf("{0} 设置", [displayName])}
          aria-expanded={configOpen}
          data-active={configOpen || undefined}
          onClick={() => setConfigOpen((open) => !open)}
        >
          <Settings size={16} />
        </button>
      ) : null}
      {canDelete || canUninstall || managerPage ? (
        <Menu label={tf("{0} 的更多操作", [displayName])}>
          {managerPage ? (
            <MenuItem onClick={() => setPanelOpen((open) => !open)}>
              <span className="user-script-menu-item"><AppWindow className="h-4 w-4" />{panelOpen ? t("收起面板") : t("打开面板")}</span>
            </MenuItem>
          ) : null}
          {canDelete ? (
            <MenuItem danger onClick={() => void actions.deleteUserScript(script.key)}>
              <span className="user-script-menu-item"><Trash2 className="h-4 w-4" />{t("删除")}</span>
            </MenuItem>
          ) : null}
          {canUninstall ? (
            <MenuItem danger onClick={() => { setPurge(false); setUninstallError(""); setUninstallOpen(true); }}>
              <span className="user-script-menu-item"><Trash2 className="h-4 w-4" />{t("卸载拓展")}</span>
            </MenuItem>
          ) : null}
        </Menu>
      ) : <span className="user-script-menu-spacer" aria-hidden="true" />}
    </div>
    {!hasSettings && <p className="studio-description">{t("该功能没有额外参数。")}</p>}
    {uninstallOpen && canUninstall && pkg?.id ? <section className="extension-inline-confirm" aria-label={t("确认卸载")}>
      <strong>{tf("卸载「{0}」？", [displayName])}</strong>
      <p>{t("将移除拓展包、缓存和专属登录凭据，保留 Codex 主账号和个人偏好。")}</p>
      <label><input type="checkbox" checked={purge} onChange={(event) => setPurge(event.currentTarget.checked)} />{t("同时清除该拓展的个人偏好")}</label>
      {uninstallError ? <p className="studio-error" role="alert">{uninstallError}</p> : null}
      <div><button className="cx-secondary" type="button" disabled={uninstallBusy} onClick={() => setUninstallOpen(false)}>{t("取消")}</button>
      <button className="cx-danger" type="button" disabled={uninstallBusy} onClick={() => void (async () => {
        setUninstallBusy(true); setUninstallError("");
        try {
          const result = await invoke<{ message: string; restartRequired: boolean }>("uninstall_extension_package", { id: pkg.id, purge });
          await actions.refreshCurrent();
          actions.showExtensionNotice(displayName, result.message);
          setUninstallOpen(false);
        } catch (failure) { setUninstallError(String(failure)); } finally { setUninstallBusy(false); }
      })()}>{uninstallBusy ? t("卸载中…") : t("确认卸载")}</button></div>
    </section> : null}
    {panelOpen && managerPage ? (
      <ExtensionManagerPanel
        scriptKey={script.key}
        config={script.package?.config ?? {}}
        onSaveConfig={(values) => actions.setExtensionConfig(script.key, values, { merge: true })}
        onToast={(message) => actions.showExtensionNotice(managerPage.title || displayName, message)}
        // 行内展开和整页打开是同一个面板：清单声明的只读数据、跳转都要能用（只声明 page 的拓展只有这一个入口）。
        dataSources={managerPage.data ?? []}
        onNavigate={actions.navigateFromExtension}
      />
    ) : null}
    {configOpen && settingsPage ? (
      <ExtensionManagerPanel
        kind="settings"
        scriptKey={script.key}
        config={script.package?.config ?? {}}
        onSaveConfig={(values) => actions.setExtensionConfig(script.key, values, { silent: true, merge: true })}
        onToast={(message) => actions.showExtensionNotice(displayName, message)}
      />
    ) : null}
    {configOpen && !settingsPage && configSchema.length ? (
      <ExtensionConfigForm
        fields={configSchema}
        values={draft ? { ...pkg?.config, ...draft.changes } : pkg?.config ?? {}}
        saving={draft?.saving === true}
        onChange={(key, value) => onDraftChange({ changes: { ...draft?.changes, [key]: value } })}
        onCancel={() => { onDraftChange(undefined); setConfigOpen(false); }}
        onSave={async (values) => {
          if (draft?.saving) return;
          const pending = { changes: draft?.changes ?? {}, saving: true };
          onDraftChange(pending);
          let saved = false;
          try {
            saved = await actions.setExtensionConfig(script.key, values);
            if (saved) setConfigOpen(false);
          } finally {
            onDraftChange(saved ? undefined : draft, pending);
          }
        }}
      />
    ) : null}
    <button type="button" className="studio-feature-action" data-enabled={enabled} onClick={() => void actions.setUserScriptEnabled(script.key, !enabled)}>
      {enabled ? t("停用此功能") : t("启用此功能")}
    </button>
    </>
  );
}

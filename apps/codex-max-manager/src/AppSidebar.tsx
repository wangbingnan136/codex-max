// 主界面侧栏与设置模式目录、Agent 页签。
import {
  ArrowLeft,
  PanelLeft,
  RotateCw,
  SquareTerminal,
  Settings2,
  BookOpen,
  Download,
  Info,
  ScrollText,
  GitBranch,
  Layers3,
  Languages,
  List,
  Loader2,
  Palette,
  FileCode2,
  Moon,
  PawPrint,
  Network,
  Search,
  Settings,
  Store,
  Sun,
  Trash2,
  Wrench,
  ArrowUp,
  AppWindow,
  Server,
  Waypoints,
  Plug,
  Split,
  BarChart3,
  MessagesSquare,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { managerNavPages, type ManagerExtensionPage, type ManagerNavGroup } from "./extension-manager-pages";
import { useRef, useState } from "react";
import { paletteShortcut } from "./command-palette-model";
import { getLanguage, t, tf, toggleLanguage } from "@/i18n";
import type { AutoTakeoverResult, Theme, ToolEntry } from "./app-types";
import { APP_LOGO_URL, autoTakeoverView, ToggleVisual } from "./app-shared";
import { useSideIndicator } from "./side-indicator";
import { type Route, routes, settingsModeRoutes, studioNavigationRoutes } from "./routes";
import "./studio-sidebar.css";

/**
 * 设置模式（参照 Cursor）：侧栏换成「返回 + 搜索设置 + 平铺分类」，每个分类单独成页。
 * 应用级设置（整体设置页）按分组拆成几个分类，只显示选中的那几张卡片；其余分类各是一条路由。
 */
type SettingsNavEntry = {
  key: string;
  label: string;
  icon: LucideIcon;
  route: Route;
  /** route 为 settings 时只显示这些卡片（卡片 id）。 */
  sections?: string[];
  group: "app" | "tools" | "beta";
  keywords?: string;
};


export function settingsNavEntries(codexAvailable: boolean): SettingsNavEntry[] {
  const entries: SettingsNavEntry[] = [
    { key: "general", label: t("通用"), icon: Settings2, route: "settings", sections: ["app-settings-general"], group: "app", keywords: "theme mode tour agent hide sidebar claude codex 主题 模式 引导 托盘 隐藏 侧栏" },
    { key: "config", label: t("配置文件"), icon: FileCode2, route: "settings", sections: ["app-settings-config"], group: "app", keywords: "backup import export 备份 导入 导出 路径" },
    { key: "update", label: t("版本与更新"), icon: Download, route: "settings", sections: ["app-settings-update"], group: "app", keywords: "update version 更新 版本" },
    { key: "logs", label: t("日志与诊断"), icon: ScrollText, route: "settings", sections: ["app-settings-logs", "app-settings-diagnostics"], group: "app", keywords: "logs diagnostics 日志 诊断" },
    { key: "about", label: t("关于"), icon: Info, route: "settings", sections: ["app-settings-about"], group: "app", keywords: "about github 关于" },
    { key: "codex", label: "Codex", icon: SquareTerminal, route: "agentSettings", group: "tools", keywords: "codex launch args takeover 启动参数 接管 维护 修复" },
    { key: "cache", label: t("缓存清理"), icon: Trash2, route: "agentCache", group: "tools", keywords: "cache clean 缓存 清理" },
    { key: "servers", label: t("服务器"), icon: Server, route: "servers", group: "tools", keywords: "ssh server host skill 服务器 主机 同步" },
    { key: "agentCollaboration", label: t("Agent 协作"), icon: GitBranch, route: "agentCollaboration", group: "beta", keywords: "collaboration 协作" },
  ];
  return entries.filter((entry) => entry.key !== "codex" || codexAvailable);
}
/** 设置分类当前是哪一个：整体设置页按显示的卡片判断，其余按路由。 */
export function activeSettingsEntry(entries: SettingsNavEntry[], route: Route, settingsSections: string[]) {
  if (route === "settings") return entries.find((entry) => entry.route === "settings" && entry.sections?.[0] === settingsSections[0])?.key ?? "general";
  return entries.find((entry) => entry.route === route)?.key ?? null;
}

export function AppSidebar({
  tools,
  route,
  theme,
  version,
  onNavigate,
  onToggleTheme,
  onOpenPalette,
  pendingUpdateVersion,
  pendingUpdateReady = false,
  pendingUpdateProgress = null,
  onOpenUpdate,
  codexRun,
  autoTakeover,
  autoTakeoverOn,
  onToggleAutoTakeover,
  extensionPages = [],
  activeExtensionKey = null,
  onOpenExtensionPage,
  settingsSections = ["app-settings-general"],
  onOpenSettings,
  onExitSettings,
}: {
  /** 拓展贡献的管理器页面：声明了 manager.nav 的放进对应分组。 */
  extensionPages?: ManagerExtensionPage[];
  activeExtensionKey?: string | null;
  onOpenExtensionPage?: (key: string) => void;
  codexRun: { running: boolean | null; unattached: boolean; busy: boolean; unavailableReason: string | null; onStart: () => void; onRestart: () => void };
  autoTakeover: AutoTakeoverResult | null;
  autoTakeoverOn: boolean | null;
  onToggleAutoTakeover: (enabled: boolean) => void;
  tools: ToolEntry[];
  route: Route;
  theme: Theme;
  version: string;
  onNavigate: (route: Route) => void;
  onToggleTheme: () => void;
  onOpenPalette: () => void;
  /** 后台检查到的新版本号；没有新版本时为 null。 */
  pendingUpdateVersion: string | null;
  /** 新版本的安装包已经在后台下好：卡片直接写「点击安装」。 */
  pendingUpdateReady?: boolean;
  /** 后台正在下载安装包：0–100，进度未知时为 -1；没在下载为 null。 */
  pendingUpdateProgress?: number | null;
  onOpenUpdate: () => void;
  /** 整体设置页当前显示的卡片。 */
  settingsSections?: string[];
  /** 打开某个设置分类（整体设置页的分类带卡片 id）。 */
  onOpenSettings?: (route: Route, sections?: string[]) => void;
  /** 设置模式左上角「返回」：回到进设置前的页面。 */
  onExitSettings?: () => void;
}) {
  const [compact, setCompact] = useState(false);
  const [settingsQuery, setSettingsQuery] = useState("");
  const settingsMode = settingsModeRoutes.has(route);
  const languageLabel = getLanguage() === "en" ? t("切换到中文") : t("切换到英文");
  const themeLabel = theme === "dark" ? t("切换到浅色") : t("切换到深色");
  const openSettings = (entryRoute: Route, sections?: string[]) => (onOpenSettings ? onOpenSettings(entryRoute, sections) : onNavigate(entryRoute));
  const navRef = useRef<HTMLElement>(null);
  useSideIndicator(navRef, [settingsMode, route, settingsSections.join(","), activeExtensionKey ?? ""].join("|"));

  if (settingsMode) {
    const codexAvailable = tools.some((tool) => tool.id === "codex" && tool.switchable);
    const entries = settingsNavEntries(codexAvailable);
    const activeKey = activeSettingsEntry(entries, route, settingsSections);
    const query = settingsQuery.trim().toLowerCase();
    const shown = query ? entries.filter((entry) => `${entry.label} ${entry.keywords ?? ""}`.toLowerCase().includes(query)) : entries;
    const groups: Array<{ id: SettingsNavEntry["group"]; label: string }> = [
      { id: "app", label: t("应用设置") },
      { id: "tools", label: t("工具") },
      { id: "beta", label: t("实验功能") },
    ];
    return (
      <aside className="side cx-side" data-mode="settings">
        <div aria-hidden="true" className="cx-titlebar-drag" data-tauri-drag-region />
        <button className="cx-side-back" onClick={onExitSettings} type="button">
          <ArrowLeft aria-hidden="true" />
          <span>{t("返回")}</span>
        </button>
        <label className="cx-side-search">
          <Search aria-hidden="true" />
          <input
            aria-label={t("搜索设置")}
            onChange={(event) => setSettingsQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && shown[0]) openSettings(shown[0].route, shown[0].sections);
              if (event.key === "Escape") setSettingsQuery("");
            }}
            placeholder={t("搜索设置")}
            value={settingsQuery}
          />
        </label>
        <nav aria-label={t("设置分类")} className="cx-side-nav" data-tour="settings" ref={navRef}>
          <i aria-hidden="true" className="cx-side-indicator" />
          {groups.map((group) => {
            const items = shown.filter((entry) => entry.group === group.id);
            if (!items.length) return null;
            return (
              <div className="cx-side-group" key={group.id}>
                <div className="cx-side-heading">{group.label}</div>
                {items.map((entry) => {
                  const Icon = entry.icon;
                  const selected = entry.key === activeKey;
                  return (
                    <button
                      aria-current={selected ? "page" : undefined}
                      className={`cx-side-item ${selected ? "active" : ""}`}
                      data-settings-entry={entry.key}
                      key={entry.key}
                      onClick={() => openSettings(entry.route, entry.sections)}
                      type="button"
                    >
                      <Icon aria-hidden="true" className="cx-side-icon" />
                      <span className="cx-side-label">{entry.label}</span>
                      {entry.group === "beta" ? <small className="studio-beta">Beta</small> : null}
                      {/* 有新版本：「版本与更新」后面一个点，进设置也看得到。 */}
                      {entry.key === "update" && pendingUpdateVersion ? <i aria-label={tf("新版本 {0}", [pendingUpdateVersion])} className="side-dot" data-tone="ok" title={tf("新版本 {0}", [pendingUpdateVersion])} /> : null}
                    </button>
                  );
                })}
              </div>
            );
          })}
          {!shown.length ? <p className="cx-side-empty">{t("没有匹配的设置")}</p> : null}
        </nav>
        <footer className="cx-side-foot">
          <span className="cx-side-version">{version ? `codex-max ${version}` : "codex-max"}</span>
          <button aria-label={languageLabel} className="cx-icon-button" onClick={() => void toggleLanguage()} title={languageLabel} type="button">
            <Languages aria-hidden="true" />
          </button>
          <button aria-label={themeLabel} className="cx-icon-button" onClick={onToggleTheme} title={themeLabel} type="button">
            {theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          </button>
        </footer>
      </aside>
    );
  }

  // 声明在 gateway 分组的拓展页面并进其余拓展页面那一节：`gateway` 是已发布的清单分组名，照旧认。
  const extensionItems = (["gateway", "management", "tools"] as ManagerNavGroup[]).flatMap((group) => managerNavPages(extensionPages, group));
  const renderRoute = (routeId: Route) => {
    const item = routes.find((candidate) => candidate.id === routeId);
    if (!item) return null;
    const Icon = item.icon;
    const selected = route === routeId;
    return (
      <button
        aria-current={selected ? "page" : undefined}
        className={`cx-side-item ${selected ? "active" : ""}`}
        data-nav={routeId}
        key={routeId}
        onClick={() => onNavigate(routeId)}
        title={item.label}
        type="button"
      >
        <Icon aria-hidden="true" className="cx-side-icon" />
        <span className="cx-side-label">{item.label}</span>
      </button>
    );
  };
  const renderExtensionPage = (page: ManagerExtensionPage) => {
    const Icon = managerPageIcon(page.icon);
    const selected = activeExtensionKey === page.key;
    return (
      <button
        aria-current={selected ? "page" : undefined}
        className={`cx-side-item ${selected ? "active" : ""}`}
        data-extension-page={page.key}
        key={page.key}
        onClick={() => onOpenExtensionPage?.(page.key)}
        title={page.title}
        type="button"
      >
        <Icon aria-hidden="true" className="cx-side-icon" />
        <span className="cx-side-label">{page.title}</span>
      </button>
    );
  };

  const unattached = codexRun.running === true && codexRun.unattached;
  const runLabel = codexRun.busy ? t("处理中…") : unattached ? t("重启并挂载") : codexRun.running ? t("重启") : t("启动");
  const runUnavailable = !codexRun.running && Boolean(codexRun.unavailableReason);
  const takeoverStatus = autoTakeoverOn && autoTakeover ? autoTakeoverView(autoTakeover) : null;

  return (
    <aside className="side cx-side studio-side" data-mode="main" data-compact={compact}>
      <div aria-hidden="true" className="cx-titlebar-drag" data-tauri-drag-region />
      <div className="studio-side-brand">
        <img alt="" aria-hidden="true" className="studio-side-logo" src={APP_LOGO_URL} />
        <span>Codex Max</span>
        <button className="cx-icon-button" type="button" onClick={() => setCompact(!compact)}
          aria-label={compact ? t("展开侧栏") : t("收起侧栏")} aria-expanded={!compact}
          title={compact ? t("展开侧栏") : t("收起侧栏")}>
          <PanelLeft aria-hidden="true" />
        </button>
      </div>
      <button className="cx-side-search cx-side-search-button" aria-label={t("搜索页面和操作")} title={t("搜索页面和操作")} data-tour="palette" onClick={onOpenPalette} type="button">
        <Search aria-hidden="true" />
        <span>{t("搜索页面和操作")}</span>
        <kbd>{paletteShortcut}</kbd>
      </button>

      <nav aria-label={t("主导航")} className="cx-side-nav" ref={navRef}>
        <i aria-hidden="true" className="cx-side-indicator" />
        <div className="cx-side-group studio-primary-nav">{studioNavigationRoutes.map(renderRoute)}</div>

        {extensionItems.length ? (
          <div className="cx-side-group">
            <div className="cx-side-heading"><span>{t("拓展页面")}</span></div>
            {extensionItems.map(renderExtensionPage)}
          </div>
        ) : null}
      </nav>

      {pendingUpdateVersion ? (
        <button className="cx-side-card" onClick={onOpenUpdate} type="button">
          <span className="cx-side-card-title"><ArrowUp aria-hidden="true" />{pendingUpdateReady ? tf("新版本 {0} 已下载", [pendingUpdateVersion]) : pendingUpdateProgress !== null ? tf("正在下载新版本 {0}", [pendingUpdateVersion]) : tf("新版本 {0}", [pendingUpdateVersion])}</span>
          <span className="cx-side-card-action">
            {pendingUpdateReady ? t("点击安装") : pendingUpdateProgress !== null ? (pendingUpdateProgress >= 0 ? `${Math.round(pendingUpdateProgress)}%` : t("下载中…")) : t("查看更新")}
          </span>
        </button>
      ) : null}
      <section aria-label="Codex" className="studio-status-card" data-tour="agents">
        <div className="studio-status-row">
          <span className="studio-status-label" role="status">
            <i aria-hidden="true" className="studio-status-dot" data-running={codexRun.running === true} data-unattached={unattached} />
            <span>
              {codexRun.running === null ? `Codex ${t("状态未知")}` : codexRun.running ? t("Codex 运行中") : t("Codex 未运行")}
              {unattached ? ` · ${t("未挂载")}` : null}
            </span>
          </span>
          <span title={unattached ? t("Codex 不是经 codex-max 启动的，增强脚本未挂载 · 点此重启并挂载") : runUnavailable ? codexRun.unavailableReason ?? undefined : undefined}>
            <button
              aria-label={codexRun.busy || unattached ? runLabel : codexRun.running ? t("重启 Codex") : t("启动 Codex")}
              className="studio-status-action"
              title={unattached ? undefined : runUnavailable ? codexRun.unavailableReason ?? undefined : runLabel}
              disabled={codexRun.busy || runUnavailable}
              onClick={codexRun.running ? codexRun.onRestart : codexRun.onStart}
              type="button"
            >
              {codexRun.busy ? <Loader2 aria-hidden="true" className="animate-spin" size={15} /> : codexRun.running && !unattached ? <RotateCw size={15} aria-hidden="true" /> : runLabel}
            </button>
          </span>
        </div>
        <div className="studio-status-row studio-takeover-row">
          <span className="studio-takeover-label" title={takeoverStatus?.detail}>
            <span className="studio-takeover-title">
              <Zap aria-hidden="true" className="studio-takeover-bolt" />
              <span>{t("自动接管")}</span>
            </span>
            {takeoverStatus ? <small data-status={takeoverStatus.status}>{takeoverStatus.label}</small> : null}
          </span>
          <label className="relay-bare-switch" title={t("开启后，你自己启动官方 App 时 codex-max 会自动接管。官方 App 已在运行且没有调试端口时，会先退出再带参数重开（可能中断正在进行的操作）。")}>
            <input
              aria-label={t("自动接管")}
              checked={autoTakeoverOn === true}
              disabled={autoTakeoverOn === null}
              onChange={(event) => onToggleAutoTakeover(event.currentTarget.checked)}
              role="switch"
              type="checkbox"
            />
            <ToggleVisual />
          </label>
        </div>
      </section>
      <footer className="cx-side-foot studio-side-footer">
        <button
          aria-label={t("设置")}
          className="cx-icon-button studio-settings-button"
          data-tour="settings"
          onClick={() => openSettings("settings", ["app-settings-general"])}
          title={t("设置")}
          type="button"
        >
          <Settings aria-hidden="true" />
          <span>{t("设置")}</span>
          <span className="cx-side-version">{version ? `v${version}` : ""}</span>
        </button>
      </footer>
    </aside>
  );
}

/** 拓展页面的侧栏图标（清单 manager.icon）：只认这几个名字，其余用默认图标。 */
const MANAGER_PAGE_ICONS: Record<string, LucideIcon> = {
  "app-window": AppWindow, "bar-chart": BarChart3, list: List, server: Server, store: Store, palette: Palette,
  network: Network, book: BookOpen, waypoints: Waypoints, plug: Plug, split: Split, messages: MessagesSquare,
  paw: PawPrint, "git-branch": GitBranch, wrench: Wrench, settings: Settings, code: FileCode2, layers: Layers3,
};
function managerPageIcon(name: string | null): LucideIcon {
  return (name && MANAGER_PAGE_ICONS[name]) || AppWindow;
}

// 首页：Codex 启动台 + 薄型概览状态条。
import { ChevronRight, Play, RotateCcw } from "lucide-react";
import { AgentGlyph } from "./shared-ui";
import { t } from "@/i18n";
import { CxSection, CxStatusIcon } from "./cx-layout";
import type { Actions, AutoTakeoverResult, ToolEntry } from "./app-types";
import { autoTakeoverView, enhancementPlatform, StatusBadge, ToggleVisual } from "./app-shared";
import { type Route, type ToolId } from "./routes";

/// 首页：整个程序的落脚页。
/// - 顶层：Codex 启动台（自动接管底栏）
/// - 中层：万物皆拓展入口
export function HomeScreen({
  actions,
  tools,
  codexRunning,
  launchPending,
  onLaunchCodex,
  onNavigate,
  onOpenAgent,
  autoTakeover,
  autoTakeoverOn,
  watcherEnabled,
}: {
  actions: Actions;
  tools: ToolEntry[];
  codexRunning: boolean;
  launchPending: boolean;
  onLaunchCodex: () => void;
  onNavigate: (route: Route) => void;
  onOpenAgent: (agent: ToolId, destination?: Route) => void;
  autoTakeover: AutoTakeoverResult | null;
  /** 设置还没读到时为 null，开关先禁用。 */
  autoTakeoverOn: boolean | null;
  watcherEnabled: boolean | null;
}) {
  // Codex 自动接管状态与提示：收进 Codex 卡底栏，异常或未开登录自启时再展开提醒。
  const takeover = autoTakeoverView(autoTakeover);
  const takeoverNeedsLogin = autoTakeoverOn === true && watcherEnabled === false;
  const codexOffTip = enhancementPlatform === "windows"
    ? t("打开后，直接打开 Codex（开始菜单、任务栏）也会自动接管并注入增强，不用再从 codex-max 启动。")
    : t("打开后，直接打开 Codex（Dock、启动台）也会自动接管并注入增强，不用再从 codex-max 启动。");
  const codexWarnTip = t("官方 App 已在运行且没有调试端口时，会先退出再带参数重开（可能中断正在进行的操作）。");
  const codexTakeoverNote = autoTakeoverOn === true && (takeover.status !== "ok" || takeoverNeedsLogin)
    ? [takeover.detail, takeoverNeedsLogin ? t("codex-max 没有设为登录时打开，退出 codex-max 后不会接管。") : ""].filter(Boolean).join(" ")
    : "";

  const renderAgentCard = (tool: ToolEntry) => {
    if (tool.id === "codex") {
      return (
        <div className="home-agent-card" key={tool.id}>
          <div className="home-agent-top">
            <div className="home-agent-identity" onClick={() => onOpenAgent(tool.id)} role="button" tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpenAgent(tool.id); } }}>
              <CxStatusIcon tone={codexRunning ? "ok" : "off"}>
                <AgentGlyph agent="codex" className="home-agent-glyph" />
              </CxStatusIcon>
              <div className="home-agent-title-wrap">
                <div className="home-agent-title-row">
                  <strong>{tool.name}</strong>
                  <span className={`home-status-pill${codexRunning ? " is-ok" : ""}`}>
                    <i aria-hidden="true" className="home-status-dot" />
                    {codexRunning ? t("运行中") : t("未运行")}
                  </span>
                </div>
                <span className="home-agent-sub">{t("桌面端增强 · 万物皆拓展")}</span>
              </div>
            </div>
            <button
              className={codexRunning ? "cx-secondary" : "cx-primary"}
              disabled={launchPending}
              onClick={onLaunchCodex}
              type="button"
            >
              {codexRunning ? <RotateCcw /> : <Play />}
              {codexRunning ? t("重启") : t("启动")}
            </button>
          </div>

          <div className="home-agent-links">
            {/* enhance 页现在是「启动急救」：只放让 Codex 恢复启动的开关，内置拓展开关在 Codex 里的 codex-max 设置页。 */}
            <button className="home-agent-link" onClick={() => onOpenAgent("codex", "enhance")} type="button">
              <span className="home-agent-link-k">{t("启动急救")}</span>
              <span className="home-agent-link-v">
                <span>{t("打不开或显示异常时")}</span>
                <ChevronRight aria-hidden="true" />
              </span>
            </button>
          </div>

          <div className="home-takeover-foot">
            <div className="home-takeover-main">
              <div className="home-takeover-title">
                <span>{t("自动接管 Codex")}</span>
                {autoTakeoverOn ? <StatusBadge status={takeover.status} label={takeover.label} /> : null}
                <span className="home-help-tip" title={`${codexOffTip}\n${codexWarnTip}`}>?</span>
              </div>
              <div className="home-takeover-controls">
                <label className="switch-row compact relay-master-switch relay-master-switch-compact home-takeover-switch">
                  <input
                    aria-label={t("开启自动接管")}
                    checked={autoTakeoverOn === true}
                    disabled={autoTakeoverOn === null}
                    onChange={(event) => void actions.setAutoTakeover(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  <ToggleVisual />
                </label>
              </div>
            </div>
            {codexTakeoverNote || takeoverNeedsLogin ? (
              <div className="home-takeover-extra">
                {codexTakeoverNote ? <p className="home-takeover-note">{codexTakeoverNote}</p> : null}
                {takeoverNeedsLogin ? (
                  <div className="home-takeover-actions">
                    <button className="cx-secondary" onClick={() => void actions.setWatcherEnabled(true)} type="button">
                      {t("登录时打开 codex-max")}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <div className="tp-page home-page">
      <CxSection title={t("状态")}>
        <div className="home-agent-grid">
          {tools.map(renderAgentCard)}
        </div>
      </CxSection>

      <div className="home-metrics" role="region" aria-label={t("状态")}>
        <button className="home-metric" onClick={() => onNavigate("userScripts")} type="button">
          <span className="home-metric-head">
            <span>{t("万物皆拓展")}</span>
            <ChevronRight aria-hidden="true" />
          </span>
          <span className="home-metric-val">
            <strong>{t("万物皆拓展")}</strong>
            <small>{t("界面、工具与钩子")}</small>
          </span>
        </button>

      </div>

    </div>
  );
}

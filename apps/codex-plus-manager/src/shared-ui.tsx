// 各页面共用的小组件：开关、Agent 图标。
import { useEffect, useState, type CSSProperties } from "react";

/** 品牌图标随应用打包，来源和许可见 assets/agents/LICENSE.txt。 */
const AGENT_ICONS: Record<string, string> = {
  claude: new URL("./assets/agents/claude.svg", import.meta.url).href,
  codex: new URL("./assets/agents/chatgpt.svg", import.meta.url).href,
};

/** 单色品牌图标用 mask 着色，深浅主题下都跟随文字颜色。 */
export function AgentGlyph({ agent, className = "" }: { agent: string; className?: string }) {
  const url = AGENT_ICONS[agent];
  if (!url) return <i aria-hidden="true" className={`hub-agent-glyph hub-agent-glyph-plain gw-agent-letter ${className}`}>{(agent.trim()[0] ?? "?").toUpperCase()}</i>;
  return <i aria-hidden="true" className={`hub-agent-glyph ${className}`} style={{ "--hub-icon": `url("${url}")` } as CSSProperties} />;
}

/**
 * `disabled`：长期不可用（灰色）。
 * `pending`：页面上有保存在进行（#2973）。此时只拦点击、不变灰，避免整页开关一起闪；
 * 被点的那个先乐观显示新状态，保存结束后以最新数据为准（失败即回滚）。
 */
export function Switch({ on, disabled, pending, label, title, onToggle }: { on: boolean; disabled?: boolean; pending?: boolean; label: string; title?: string; onToggle: () => void }) {
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  useEffect(() => {
    if (!pending) setOptimistic(null);
  }, [pending, on]);
  const shown = optimistic ?? on;
  return (
    <button
      aria-checked={shown}
      aria-disabled={pending || undefined}
      aria-label={label}
      className={`gw-switch ${shown ? "is-on" : ""}`}
      data-pending={pending ? "true" : undefined}
      disabled={disabled}
      onClick={() => {
        if (pending) return;
        setOptimistic(!on);
        onToggle();
      }}
      role="switch"
      title={title}
      type="button"
    >
      <span />
    </button>
  );
}

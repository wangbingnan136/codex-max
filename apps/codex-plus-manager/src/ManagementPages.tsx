/** 页面结构、尺寸参考 cc-switch v7 (MIT), Jason Young / farion1231。
 * https://github.com/farion1231/cc-switch — Codex 写入使用本仓库的原有后端。
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal, X } from "lucide-react";
import { t } from "./i18n";
import { TopbarActions } from "./TopbarActions";
import "./ManagementPages.css";

/** 弹窗底部的按钮：`primary` 是主操作，`danger` 是删除这类不可逆操作（红色，不用品牌色）。 */
export function Action({ children, onClick, disabled, primary = false, danger = false, title }: { children: ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; danger?: boolean; title?: string }) {
  return <button type="button" className={`mg-button ${danger ? "mg-danger-button" : primary ? "mg-primary" : ""}`.trim()} onClick={onClick} disabled={disabled} title={title}>{children}</button>;
}
/**
 * 管理页（会话、MCP、Skills）共用的按钮：默认 `cx-secondary`，`primary` 是 `cx-primary`；
 * `className` 整体替换样式（抽屉底部用 `mg-button`）；`danger` 加上删除这类操作的红色样式。
 */
/** 抽屉里的小搜索框（页面顶部的搜索用 CxToolbar）；有内容时带清除按钮。 */
function IconAction({ children, onClick, label, disabled }: { children: ReactNode; onClick: () => void; label: string; disabled?: boolean }) {
  return <button type="button" className="mg-icon-button" onClick={onClick} aria-label={label} title={label} disabled={disabled}>{children}</button>;
}
/**
 * 页面标题已经由外壳顶栏的面包屑显示，这里不再画第二条标题栏；
 * `icon`、`title` 保留给调用方表明页面身份，实际只把 `actions` 送进顶栏。
 */
export function PageHeader({ actions }: { icon?: ReactNode; title?: string; actions?: ReactNode }) {
  return <TopbarActions>{actions}</TopbarActions>;
}
export function Menu({ label = t("更多操作"), children }: { label?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // 菜单挂到 body 上、按按钮位置定位：放在 overflow: hidden 的卡片里（供应商行、连接方式）也不会被裁掉。
  const [position, setPosition] = useState<{ top: number; right: number; up: boolean } | null>(null);
  const place = () => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const up = window.innerHeight - box.bottom < 260 && box.top > window.innerHeight - box.bottom;
    setPosition({ top: up ? box.top - 4 : box.bottom + 4, right: Math.max(8, window.innerWidth - box.right), up });
  };
  // 绘制前先定好位：没有内联坐标时菜单按 .mg-menu 的 absolute right:0 top:34px 落在窗口右上角，会闪一帧。
  useLayoutEffect(() => {
    if (open) place();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const reposition = () => place();
    document.addEventListener("mousedown", close); document.addEventListener("keydown", escape);
    window.addEventListener("resize", reposition); document.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", reposition); document.removeEventListener("scroll", reposition, true);
    };
  }, [open]);
  const menu = open ? (
    <div
      className="mg-menu mg-menu-floating"
      onClick={() => setOpen(false)}
      ref={menuRef}
      role="menu"
      style={position ? { position: "fixed", top: position.top, right: position.right, transform: position.up ? "translateY(-100%)" : undefined } : undefined}
    >
      {children}
    </div>
  ) : null;
  // 单独渲染组件（测试）时没有 document：退回原地渲染。
  const portal = typeof document !== "undefined" && document.body && typeof createPortal === "function";
  return <div className="mg-menu-wrap" ref={ref}><button type="button" className="mg-icon-button" aria-label={label} aria-expanded={open} aria-haspopup="menu" onClick={(event) => { event.stopPropagation(); setOpen(!open); }}><MoreHorizontal size={17} /></button>{menu && portal ? createPortal(<div className="shell-portal">{menu}</div>, document.body) : menu}</div>;
}
/** 菜单项；传了 `checked` 就是单选项（例如 Skill 的分组），选中的项右侧打勾。 */
export function MenuItem({ children, onClick, disabled, danger, checked, title }: { children: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; title?: string }) {
  return <button type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} className={danger ? "mg-danger" : ""} disabled={disabled} onClick={onClick} title={title}>{children}</button>;
}
/** 菜单里的分组分隔线。 */
export function MenuSeparator() {
  return <div className="mg-menu-sep" role="separator" />;
}
/** 默认从右侧滑出；`modal` 改成居中弹窗：`confirm` 是确认框宽度，`form` 是表单宽度，`workspace` 是带侧栏的大弹窗。 */
export function ManagementDrawer({ title, onClose, children, footer, modal, dismissOnBackdrop = true }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; modal?: "confirm" | "form" | "workspace"; dismissOnBackdrop?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = ref.current;
    root?.querySelector<HTMLElement>("button, input, textarea, select")?.focus();
    const keyboard = (e: KeyboardEvent) => {
      // 多层抽屉只让最上层处理 Escape/Tab，保留下层页面的状态。
      const layers = document.querySelectorAll(".mg-drawer-backdrop");
      if (e.defaultPrevented || layers.item(layers.length - 1) !== root?.parentElement) return;
      if (e.key === "Escape") { e.preventDefault(); closeRef.current(); }
      if (e.key !== "Tab" || !root) return;
      const nodes = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]')];
      const first = nodes[0]; const last = nodes.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", keyboard);
    return () => { document.removeEventListener("keydown", keyboard); previous?.focus({ preventScroll: true }); };
  }, []);
  return <div className={"mg-drawer-backdrop" + (modal ? " mg-modal-backdrop" : "")} onMouseDown={(e) => { if (dismissOnBackdrop && e.target === e.currentTarget) onClose(); }}><section className={"mg-drawer" + (modal ? ` mg-modal mg-modal-${modal}` : "")} role="dialog" aria-modal="true" aria-label={title} ref={ref}><header><h2>{title}</h2><IconAction label={t("关闭窗口")} onClick={onClose}><X size={18} /></IconAction></header><div className="mg-drawer-body">{children}</div>{footer && <footer>{footer}</footer>}</section></div>;
}
export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) { return <label className="mg-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }

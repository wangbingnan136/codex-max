  /**
   * 原生悬浮侧栏开合用的弹簧（motion 的 spring，bounce 0.1）按同一条曲线采样成 linear()；
   * 原生打开 0.3s、收起 0.2s，卡片淡入淡出，同时横移 1.5 个 --spacing。
   */
  const codexPlusSidebarPeekEase = "linear(0, 0.07, 0.218, 0.383, 0.537, 0.666, 0.768, 0.844, 0.899, 0.937, 0.962, 0.979, 0.989, 0.995, 0.999, 1 75%, 1)";

  /**
   * 装上 / 换掉样式表。版本 = 手写版本号前缀 + 样式全文的哈希：改了任何 CSS，重新注入（不刷新页面）时
   * 都会换成新样式表。以前只比手写版本号，改样式忘了 +1 时新 JS 配旧样式，新界面全没样式。
   * 样式全文与哈希每次注入只算一次（挂在函数上）：installStyle 在每轮轻量扫描里都会调。
   */
  function installStyle() {
    if (!installStyle.sheet) {
      const text = `
      .${actionGroupClass} {
        position: absolute;
        right: var(--codex-session-actions-right, 28px);
        top: 50%;
        transform: translateY(-50%);
        z-index: 20;
        opacity: 0;
        pointer-events: none;
        display: inline-flex;
        align-items: center;
        gap: 2px;
        background: transparent;
      }
      .${actionButtonClass} {
        flex: 0 0 auto;
        -webkit-app-region: no-drag;
      }
      /* 外观优先套用同一行原生「置顶 / 归档」按钮的类名与 data-* 属性（见
         90-action-groups.js 的 syncNativeSessionActionStyle），套上后带
         data-codex-native-style，下面这组兜底规则就不再生效。兜底按 Codex 原生
         secondary / transparent / 3xs 图标按钮复刻：20px 方形、14px 图标、
         默认三级文字色，悬停只提亮颜色、不铺底色。 */
      .${actionButtonClass}:not([data-codex-native-style]) {
        position: relative;
        width: var(--control-size-4xs, 20px);
        height: var(--control-size-4xs, 20px);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border: 0;
        border-radius: var(--control-radius-sm, var(--radius-sm, 6px));
        background: transparent;
        color: var(--color-text-secondary-ghost, var(--color-text-tertiary, var(--color-token-text-tertiary, var(--codex-plus-text-tertiary, rgba(255,255,255,.5)))));
        font: inherit;
        padding: 0;
        cursor: default;
        text-align: center;
        transition: color var(--transition-duration-basic, .15s) var(--transition-ease-basic, ease);
      }
      .${actionButtonClass}:not([data-codex-native-style]) svg {
        display: block;
        width: var(--control-icon-size-xs, 14px);
        height: var(--control-icon-size-xs, 14px);
      }
      .codex-session-action-inner {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        height: 100%;
        pointer-events: none;
      }
      [data-codex-plus-ext="side-chat-save"] > .codex-plus-side-chat-save-spinner {
        display: inline-block;
        width: 12px;
        height: 12px;
        box-sizing: border-box;
        border: 1.5px solid currentColor;
        border-right-color: transparent;
        border-radius: 50%;
        margin-inline-start: 4px;
        vertical-align: -1px;
        animation: codex-plus-side-chat-save-spin .8s linear infinite;
      }
      @keyframes codex-plus-side-chat-save-spin { to { transform: rotate(360deg); } }
      /* 侧边对话父子口袋卡片：不搬动 Codex React 节点，在父行宿主容器内叠加折叠箭头与子对话列表，配色随当前主题变量自适应。 */
      :root {
        --codex-side-pocket-radius: var(--codex-plus-control-radius, 10px);
        --codex-side-pocket-border: color-mix(in srgb, var(--codex-plus-border) 84%, var(--codex-plus-text) 16%);
        --codex-side-pocket-active-border: color-mix(in srgb, var(--codex-plus-switch-on) 52%, var(--codex-plus-border));
        --codex-side-pocket-divider: color-mix(in srgb, var(--codex-plus-border) 78%, transparent);
        --codex-side-pocket-head-bg: color-mix(in srgb, var(--codex-plus-text) 5%, var(--codex-plus-bg-elevated));
        --codex-side-pocket-head-active-bg: color-mix(in srgb, var(--codex-plus-switch-on) 12%, var(--codex-plus-bg-elevated));
        --codex-side-pocket-body-bg: color-mix(in srgb, var(--codex-plus-bg-elevated) 72%, var(--codex-plus-bg-secondary));
        --codex-side-pocket-child-hover: var(--codex-plus-bg-hover);
        --codex-side-pocket-child-selected: color-mix(in srgb, var(--codex-plus-switch-on) 13%, transparent);
      }
      [data-codex-side-chat-parent="true"] {
        position: relative !important;
        padding-left: 18px !important;
        box-sizing: border-box;
      }
      [data-codex-side-chat-parent="true"][data-codex-side-chat-folded="false"] {
        margin-top: 3px;
        margin-bottom: 3px;
      }
      .codex-side-chat-fold-btn {
        position: absolute;
        left: 0;
        top: 6px;
        z-index: 6;
        width: 18px;
        height: 18px;
        padding: 0;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--codex-plus-text-tertiary);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        pointer-events: auto;
        opacity: .68;
        transition: opacity .14s ease, background-color .14s ease, color .14s ease;
        -webkit-app-region: no-drag;
      }
      [data-codex-side-chat-parent="true"]:hover .codex-side-chat-fold-btn,
      .codex-side-chat-fold-btn[data-folded="true"] {
        opacity: .92;
      }
      .codex-side-chat-fold-btn:hover,
      .codex-side-chat-fold-btn:focus-visible {
        opacity: 1 !important;
        color: var(--codex-plus-text);
        background: var(--codex-plus-bg-hover);
        outline: none;
      }
      .codex-side-chat-fold-chev {
        width: 12px;
        height: 12px;
        flex-shrink: 0;
        transition: transform .15s cubic-bezier(.22, 1, .36, 1);
      }
      .codex-side-chat-fold-btn[data-folded="true"] .codex-side-chat-fold-chev {
        transform: rotate(-90deg);
      }
      [data-codex-side-chat-parent="true"][data-codex-side-chat-folded="false"] > [data-app-action-sidebar-thread-id] {
        border: 1px solid var(--codex-side-pocket-border) !important;
        border-bottom: 1px solid var(--codex-side-pocket-divider) !important;
        border-radius: var(--codex-side-pocket-radius) var(--codex-side-pocket-radius) 0 0 !important;
        background-color: var(--codex-side-pocket-head-bg) !important;
        box-sizing: border-box !important;
      }
      [data-codex-side-chat-parent="true"][data-codex-side-chat-folded="false"][data-codex-side-chat-active="true"] > [data-app-action-sidebar-thread-id] {
        border-color: var(--codex-side-pocket-active-border) !important;
        border-bottom-color: var(--codex-side-pocket-divider) !important;
      }
      [data-codex-side-chat-parent="true"][data-codex-side-chat-folded="false"] > [data-app-action-sidebar-thread-id]:is([data-app-action-sidebar-thread-selected="true"], [aria-current="page"]) {
        background-color: var(--codex-side-pocket-head-active-bg) !important;
        border-color: var(--codex-side-pocket-active-border) !important;
        border-bottom-color: var(--codex-side-pocket-divider) !important;
      }
      .codex-side-chat-pocket {
        display: flex;
        flex-direction: column;
        border: 1px solid var(--codex-side-pocket-border);
        border-top: 0;
        border-radius: 0 0 var(--codex-side-pocket-radius) var(--codex-side-pocket-radius);
        background-color: var(--codex-side-pocket-body-bg);
        overflow: hidden;
        box-sizing: border-box;
        pointer-events: auto;
      }
      [data-codex-side-chat-parent="true"][data-codex-side-chat-active="true"] > .codex-side-chat-pocket {
        border-color: var(--codex-side-pocket-active-border);
      }
      [data-codex-side-chat-parent="true"][data-codex-side-chat-folded="true"] > .codex-side-chat-pocket {
        display: none !important;
      }
      .codex-side-chat-child-row {
        display: flex;
        align-items: center;
        gap: 6px;
        min-height: 28px;
        padding: 3px 8px 3px 16px;
        border: 0;
        background: transparent;
        color: var(--codex-plus-text-secondary);
        font: inherit;
        font-size: 12.5px;
        line-height: 18px;
        cursor: pointer;
        user-select: none;
        box-sizing: border-box;
        transition: background-color .12s ease, color .12s ease;
        -webkit-app-region: no-drag;
      }
      .codex-side-chat-child-row + .codex-side-chat-child-row {
        border-top: 1px solid color-mix(in srgb, var(--codex-side-pocket-divider) 55%, transparent);
      }
      .codex-side-chat-child-row:hover,
      .codex-side-chat-child-row:focus-visible {
        background-color: var(--codex-side-pocket-child-hover);
        color: var(--codex-plus-text);
        outline: none;
      }
      .codex-side-chat-child-row[data-selected="true"] {
        background-color: var(--codex-side-pocket-child-selected);
        color: var(--codex-plus-text);
        font-weight: 500;
      }
      .codex-side-chat-child-arrow {
        flex: 0 0 auto;
        color: var(--codex-plus-text-tertiary);
        font-size: 12px;
        line-height: 1;
        margin-top: -1px;
      }
      .codex-side-chat-child-title {
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: left;
      }
      .codex-side-chat-child-meta {
        flex: 0 0 auto;
        font-size: 11.5px;
        color: var(--codex-plus-text-tertiary);
        font-variant-numeric: tabular-nums;
        margin-inline-start: 4px;
        white-space: nowrap;
      }
      .codex-side-chat-child-running {
        display: inline-block;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--codex-plus-switch-on);
        animation: codex-side-chat-pulse 1.2s ease-in-out infinite;
      }
      @keyframes codex-side-chat-pulse {
        0%, 100% { opacity: .4; transform: scale(.88); }
        50% { opacity: 1; transform: scale(1.06); }
      }
      .codex-side-chat-child-actions {
        display: none;
        align-items: center;
        gap: 2px;
        flex: 0 0 auto;
        margin-inline-start: 4px;
      }
      .codex-side-chat-child-row:hover .codex-side-chat-child-meta,
      .codex-side-chat-child-row:focus-within .codex-side-chat-child-meta {
        display: none;
      }
      .codex-side-chat-child-row:hover .codex-side-chat-child-actions,
      .codex-side-chat-child-row:focus-within .codex-side-chat-child-actions {
        display: inline-flex;
      }
      .codex-side-chat-child-action {
        width: 20px;
        height: 20px;
        padding: 0;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--codex-plus-text-tertiary);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background-color .12s ease, color .12s ease;
      }
      .codex-side-chat-child-action:hover,
      .codex-side-chat-child-action:focus-visible {
        background: color-mix(in srgb, var(--codex-plus-text) 9%, transparent);
        color: var(--codex-plus-text);
        outline: none;
      }
      .codex-side-chat-child-action[data-action="delete"]:hover,
      .codex-side-chat-child-action[data-action="delete"]:focus-visible {
        color: var(--codex-plus-danger);
        background: var(--codex-plus-danger-bg);
      }
      .codex-side-chat-child-action svg {
        width: 13px;
        height: 13px;
        display: block;
      }
      .${actionButtonClass}:not([data-codex-native-style]):hover,
      .${actionButtonClass}:not([data-codex-native-style]):focus-visible,
      .${actionButtonClass}:not([data-codex-native-style])[aria-expanded="true"] {
        background: transparent;
        color: var(--color-text-secondary-ghost-hover, var(--color-text, var(--color-token-text-primary, #f4f4f5)));
        outline: none;
      }
      .${moreMenuClass} {
        position: fixed;
        z-index: 2147483201;
        min-width: 104px;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        box-shadow: var(--ui-menu-shadow, var(--shadow-300, 0 8px 24px rgba(0,0,0,.16)));
        padding: 4px;
      }
      .${moreMenuClass}[hidden] { display: none !important; }
      .${moreMenuClass}.codex-session-more-menu-open-up {
        transform: translateY(calc(-100% - 34px));
      }
      .codex-session-more-menu-item {
        width: 100%;
        border: 0;
        border-radius: var(--border-radius-sm, 6px);
        background: transparent;
        color: inherit;
        cursor: default;
        display: flex;
        align-items: center;
        gap: 8px;
        font: inherit;
        font-size: 13px;
        line-height: 18px;
        padding: 6px 8px;
        text-align: left;
      }
      .codex-session-more-menu-item:hover,
      .codex-session-more-menu-item:focus-visible {
        background: var(--codex-plus-bg-hover);
        outline: none;
      }
      .codex-session-more-menu-icon {
        width: 16px;
        text-align: center;
      }
      .${threadIdBadgeClass} {
        flex: 0 1 auto;
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: min(52%, 22ch);
        margin-right: 8px;
        color: var(--text-secondary, var(--color-token-text-secondary, var(--codex-plus-text-secondary, rgba(142,142,160,.95))));
        font: 11px/1.1 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
        letter-spacing: .01em;
        opacity: .9;
        white-space: pre;
        user-select: text;
      }
      ${selectors.sidebarThread} [data-codex-thread-id-badge-wrap="true"] {
        display: inline-flex;
        align-items: center;
        min-width: 0;
        max-width: 100%;
      }
      ${selectors.sidebarThread} [data-codex-thread-id-badge-wrap="true"] ${selectors.threadTitle},
      ${selectors.sidebarThread} [data-codex-thread-id-badge-wrap="true"] .truncate.select-none,
      ${selectors.sidebarThread} [data-codex-thread-id-badge-wrap="true"] .truncate.text-base {
        min-width: 0;
      }
      .codex-archive-row-button {
        border: 1px solid var(--color-token-border-light, var(--color-token-border-default, rgba(0,0,0,.12)));
        border-radius: var(--border-radius-sm, 6px);
        background: var(--color-token-bg-secondary, transparent);
        color: var(--color-token-text-secondary, inherit);
        font: inherit;
        font-size: 13px;
        line-height: 16px;
        padding: 3px 8px;
        cursor: pointer;
      }
      .codex-archive-row-button.${buttonClass} {
        border-color: var(--color-border-danger, #dc2626);
        background: var(--color-background-danger-soft, rgba(220,38,38,.1));
        color: var(--color-text-danger, #dc2626);
      }
      .codex-archive-row-button.${exportButtonClass} {
        border-color: var(--color-token-border-light, var(--color-token-border-default, rgba(0,0,0,.12)));
        background: var(--color-token-bg-secondary, transparent);
        color: var(--color-token-text-primary, inherit);
      }
      [data-codex-delete-row="true"]:hover .${actionGroupClass} {
        opacity: 1;
        pointer-events: auto;
      }
      [data-codex-delete-row="true"]:hover ${selectors.threadTitle},
      [data-codex-delete-row="true"]:focus-within ${selectors.threadTitle},
      [data-codex-delete-row="true"].codex-session-more-open ${selectors.threadTitle} {
        flex: 0 1 auto;
        width: var(--codex-session-title-max-width, auto);
        max-width: var(--codex-session-title-max-width, 100%);
        overflow: hidden;
      }
      [data-codex-delete-row="true"].codex-session-more-open .${actionGroupClass} {
        opacity: 1;
        pointer-events: auto;
        z-index: 2147483201;
      }
      [data-codex-delete-row="true"].codex-archive-confirm-visible .${actionGroupClass} {
        right: max(66px, var(--codex-session-actions-right, 28px));
      }
      .${actionTooltipClass} {
        position: fixed;
        z-index: 2147483201;
        max-width: min(220px, calc(100vw - 32px));
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-md, 6px);
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 13px;
        line-height: 16px;
        padding: 6px 8px;
        box-shadow: var(--tooltip-box-shadow, var(--shadow-200, 0 4px 12px rgba(0,0,0,.14)));
        pointer-events: none;
        white-space: nowrap;
      }
      .codex-archive-delete-all {
        border: 1px solid var(--color-border-danger, #dc2626);
        border-radius: var(--border-radius-sm, 6px);
        background: var(--color-background-danger-soft, rgba(220,38,38,.1));
        color: var(--color-text-danger, #dc2626);
        font: inherit;
        font-size: 13px;
        line-height: 16px;
        padding: 3px 8px;
        cursor: pointer;
      }
      .codex-archive-action-bar {
        position: fixed;
        right: 28px;
        top: 86px;
        z-index: 2147482999;
        box-shadow: 0 8px 24px rgba(0,0,0,.18);
      }
      /*
       * 提示照 Codex 原生（sonner 提示）：右上角、标题栏下面，浮层底色 + 自带 0.5px 描边的浮层阴影，最宽 320px。
       * 类型用前面的小图标区分（成功绿、警告橙、失败红），不再给整条描彩边。纵向位置由 layoutCodexPlusToasts 写 top。
       */
      .codex-delete-toast {
        position: fixed;
        top: 56px;
        right: 24px;
        /* 同页重新注入后，上一代脚本收提示时会给所有提示写行内 bottom（旧版从下往上排），
           和这里的 top 一起就把提示从上拉到下。行内样式只有 !important 压得住。 */
        bottom: auto !important;
        height: auto !important;
        z-index: 2147483000;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: 320px;
        padding: 10px 14px;
        border: 0;
        border-radius: calc(12px * var(--codex-corner-radius-scale, 1));
        background: var(--color-surface-elevated-secondary, var(--codex-plus-bg-elevated));
        color: var(--color-text-foreground, var(--codex-plus-text));
        font: inherit;
        font-size: 13px;
        line-height: 18px;
        overflow-wrap: anywhere;
        box-shadow: var(--shadow-dropdown-overlay, 0 0 0 .5px var(--codex-plus-border), 0 8px 24px rgba(0,0,0,.18));
        pointer-events: none;
        transition: top .2s ease;
        animation: codex-plus-toast-in .2s ease;
      }
      @keyframes codex-plus-toast-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
      .codex-delete-toast-icon { display: flex; flex: none; width: 16px; height: 16px; }
      .codex-delete-toast-icon svg { width: 16px; height: 16px; }
      .codex-delete-toast-text { min-width: 0; }
      .codex-delete-toast button { flex: none; margin-left: 4px; padding: 2px 8px; border: 0; border-radius: calc(8px * var(--codex-corner-radius-scale, 1)); background: var(--color-token-list-hover-background, var(--codex-plus-bg-hover)); color: inherit; font: inherit; font-size: 12px; cursor: pointer; pointer-events: auto; }
      .codex-delete-toast[data-toast-type="success"] .codex-delete-toast-icon { color: var(--codex-plus-success, #10a37f); }
      .codex-delete-toast[data-toast-type="warn"] .codex-delete-toast-icon,
      .codex-delete-toast[data-toast-type="warning"] .codex-delete-toast-icon { color: var(--codex-plus-warning, #d97706); }
      .codex-delete-toast[data-toast-type="error"] .codex-delete-toast-icon { color: var(--codex-plus-danger, #dc2626); }
      .codex-delete-confirm-overlay {
        position: fixed;
        inset: 0;
        z-index: 2147483200;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--modal-backdrop-dim-shadow, rgba(0,0,0,.32));
        backdrop-filter: blur(1px);
      }
      .codex-delete-confirm-content {
        width: min(420px, calc(100vw - 48px));
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-xl, 12px);
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 14px;
        box-shadow: var(--shadow-400, 0 16px 48px rgba(0,0,0,.2));
        padding: 20px;
      }
      .codex-delete-confirm-title { font-size: 16px; font-weight: 650; }
      .codex-delete-confirm-message { margin-top: 8px; color: var(--codex-plus-text-secondary); line-height: 1.45; }
      .codex-delete-confirm-actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 18px;
      }
      .codex-delete-confirm-actions button {
        min-height: 32px;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        padding: 5px 12px;
        background: var(--codex-plus-bg-secondary);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
      }
      .codex-delete-confirm-actions button:hover,
      .codex-delete-confirm-actions button:focus-visible {
        background: var(--codex-plus-bg-hover);
        outline: none;
      }
      .codex-delete-confirm-actions [data-codex-delete-confirm="true"] {
        border-color: var(--color-border-danger, #dc2626);
        background: var(--color-background-danger-solid, #dc2626);
        color: var(--color-text-danger-solid, #fff);
      }
      .codex-plus-modal-overlay {
        position: fixed;
        top: 0;
        left: 0;
        /*
         * overlay 自身带 zoom（见 applyCodexPlusZoom），而它的 inset: 0 与 100vw
         * 都按未缩放的视口算，再乘 zoom 就溢出（实测 zoom=1.2 时 100vw 得到 2072px，
         * 视口只有 1727px）。用 calc(100vw / var(--codex-plus-zoom)) 抵消；zoom 缺失
         * 时分母回落到 1，行为与改造前一致。
         * 内部子元素用百分比即可——它们在缩放空间里，百分比本来就对。
         * 注意：本段在 JS 模板字符串里，注释中不能出现反引号，否则会提前闭合。
         */
        width: calc(100vw / var(--codex-plus-zoom, 1));
        height: calc(100vh / var(--codex-plus-zoom, 1));
        z-index: 2147483646;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--modal-backdrop-dim-shadow, rgba(0,0,0,.32));
        backdrop-filter: blur(1px);
        pointer-events: auto;
        -webkit-app-region: no-drag;
      }
      .codex-plus-modal-content {
        width: min(520px, calc(100% - 48px));
        max-height: min(680px, calc(100% - 40px));
        display: flex;
        flex-direction: column;
        overflow: hidden;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-xl, 12px);
        background: var(--codex-plus-bg-primary);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 14px;
        box-shadow: var(--shadow-400, 0 16px 48px rgba(0,0,0,.2));
        pointer-events: auto;
        -webkit-app-region: no-drag;
      }
      .codex-plus-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 20px 8px;
        flex: 0 0 auto;
        -webkit-app-region: no-drag;
      }
      .codex-plus-modal-title { display: flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 600; }
      .codex-plus-backend-indicator { width: 8px; height: 8px; border-radius: 999px; background: var(--codex-plus-text-tertiary); display: inline-block; }
      .codex-plus-backend-indicator[data-status="ok"] { background: var(--codex-plus-success); }
      .codex-plus-backend-indicator[data-status="failed"] { background: var(--codex-plus-danger); }
      .codex-plus-backend-indicator[data-status="checking"] { background: var(--codex-plus-warning); }
      .codex-plus-backend-indicator[data-status="degraded"] { background: var(--codex-plus-warning); }
      #${codexPlusSidebarNavId} {
        position: relative;
        flex: 0 0 auto;
      }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-icon {
        width: 20px;
        height: 20px;
        flex: 0 0 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-icon svg {
        width: 19px;
        height: 19px;
        display: block;
      }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status {
        width: 7px;
        height: 7px;
        margin-left: auto;
        border-radius: 999px;
        background: #a1a1aa;
        opacity: .9;
      }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="ok"] {
        background: #34d399;
        box-shadow: 0 0 7px rgba(52,211,153,.7);
      }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="failed"] { background: #ef4444; }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="checking"] { background: #fbbf24; }
      #${codexPlusSidebarNavId} button[data-active="true"] {
        background: var(--codex-plus-bg-selected);
        color: var(--codex-plus-text);
      }

      /* Codex 的表单 reset 会把原生单选框 / 下拉箭头隐藏掉，这里只恢复本页自己的控件。 */

      .codex-plus-service-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; flex-shrink: 0; max-width: 60%; }

      .codex-plus-service-status { color: var(--codex-plus-text-secondary); font-size: 12px; }
      .codex-plus-service-status[data-tone="error"] { color: var(--codex-plus-danger, #dc2626); }

      /*
       * 新版导航图标栏里的 codex-max / 任务面板入口：原生按钮只放图标，
       * 这里对齐它的尺寸。
       *
       * 用 [data-codex-plus-rail] 而不是逐个列 id——早先按 id 写，加第三个入口时
       * 漏掉了对应的选择器，那个图标容器就没有 20px 约束、撑成整个按钮宽，
       * 表现为图标偏左不居中。
       */
      [data-codex-plus-rail] {
        position: relative;
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      [data-codex-plus-rail] > button {
        position: relative;
      }
      [data-codex-plus-rail] .codex-plus-rail-icon {
        width: 20px;
        height: 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      [data-codex-plus-rail] .codex-plus-rail-icon .codex-plus-ext-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      [data-codex-plus-rail] .codex-plus-rail-icon svg {
        width: 19px;
        height: 19px;
        display: block;
      }
      [data-codex-plus-rail] .codex-plus-rail-icon .codex-plus-rail-logo {
        width: 20px;
        height: 20px;
        display: block;
        pointer-events: none;
        user-select: none;
      }
      /* 图标栏是纯图标，状态点挂在按钮右上角，不占布局。 */
      #${codexPlusRailNavId} .codex-plus-sidebar-nav-status {
        position: absolute;
        top: 2px;
        right: 2px;
        margin-left: 0;
        width: 6px;
        height: 6px;
      }
      /*
       * 我们的页面是叠加在 Codex 之上的，Codex 并不知道，所以它自己那个
       * destination 的选中态会一直留着，看起来像 rail 上同时亮两个。
       * 页面打开时给根节点打标记，用 CSS 把原生选中项压成未选中；
       * 关掉页面即移除标记，原生状态自动恢复——比改它的按钮属性稳，
       * 不会和 React 的重渲染打架。
       * 颜色取自当前主题下真实未选中项（见 syncCodexPlusRailNativeSelection），
       * 主题切换时下次同步会重算。
       */
      html[data-codex-plus-page-open] nav[data-app-navigation-rail] [data-sidebar-destination][aria-current="page"] {
        color: var(--codex-plus-rail-dim, var(--codex-plus-text-tertiary, currentColor)) !important;
      }
      html[data-codex-plus-page-open] nav[data-app-navigation-rail] [data-sidebar-destination][aria-current="page"]::before {
        opacity: 0 !important;
      }
      html[data-codex-plus-page-open] nav[data-app-navigation-rail] [data-sidebar-destination][aria-current="page"] * {
        color: var(--codex-plus-rail-dim, var(--codex-plus-text-tertiary, currentColor)) !important;
      }
      /*
       * 页面 overlay 的 left 由 positionCodexPlusPage 按图标栏右边界算好写进来。
       *
       * 关键：写进来的必须是**布局坐标**（视觉值 / zoom），因为 overlay 自己在缩放
       * 空间里布局，宽度也要用同一个空间的量。width 的 calc(100vw / zoom - left - right)
       * 把右边贴到原生内容区的右边缘；三个量都除过 zoom，缩放后才正好补齐。
       * 注意：本段在 JS 模板字符串里，注释里不能出现反引号，否则会提前闭合。
       *
       * 右/下各留一圈槽（原生是 4px）并给四角加圆角，对齐官方面板的观感：
       * 官方页面面板 [_PageSurface_] 的 rect 与我们这块 overlay 完全相同（都是
       * [52, 44, 1663, 940]），四角 12px；它外面套了一个 padding: 0 4px 4px 0 的槽，
       * 右、下能看到底色。我们原先 right/bottom 贴 0 且无圆角，于是方角并且比官方
       * 多占 4px，用户反馈「少一个圆角」就是这个。
       * 圆角值由 positionCodexPlusPage 量官方面板写入，四个角一起用，不做左右区分。
       * overflow: hidden 让圆角真正裁到内容；内容都在 .codex-plus-modal-content 内，
       * 没有依赖溢出显示的全屏浮层，切掉是安全的。
       */
      .${codexPlusPageClass} {
        position: fixed;
        top: var(--codex-plus-page-top, 0px);
        right: var(--codex-plus-page-right, 0px);
        bottom: var(--codex-plus-page-bottom, 0px);
        left: var(--codex-plus-page-left, 0px);
        width: calc(100vw / var(--codex-plus-zoom, 1) - var(--codex-plus-page-left, 0px) - var(--codex-plus-page-right, 0px));
        height: calc(100vh / var(--codex-plus-zoom, 1) - var(--codex-plus-page-top, 0px) - var(--codex-plus-page-bottom, 0px));
        border-radius: var(--codex-plus-page-radius, 0px) var(--codex-plus-page-radius-end, var(--codex-plus-page-radius, 0px)) var(--codex-plus-page-radius-end, var(--codex-plus-page-radius, 0px)) var(--codex-plus-page-radius, 0px);
        overflow: hidden;
        /*
         * 功能页是覆盖在 Codex 内容区上的基础层，不能压过原生侧栏/顶部栏
         * 的 tooltip 和 menu；原生弹出层在页面打开时由下方规则提升。
         */
        z-index: 2147482000;
        display: block;
        background: var(--codex-plus-bg-primary, #fff);
        pointer-events: auto;
        -webkit-app-region: no-drag;
      }
      /* 图标栏按钮提示的兜底外观：找不到原生提示样式类时使用，数值量自原生提示。 */
      .codex-plus-rail-tooltip-fallback {
        max-width: 320px;
        padding: 5px 12px;
        border: 1px solid rgba(255, 255, 255, 0.05);
        border-radius: 20px;
        background: rgb(45, 45, 45);
        box-shadow: rgba(15, 23, 42, 0.2) 0 8px 18px 0;
        color: #fff;
        font-size: 13px;
        font-weight: 430;
        line-height: 18px;
        letter-spacing: -0.15px;
        white-space: nowrap;
      }
      ${codexPlusIsWindowsPlatform ? "" : `
      html[data-codex-plus-page-open] div:has(> [data-radix-popper-content-wrapper], > [role="tooltip"], > [role="menu"]):not(.${codexPlusPageClass} *) {
        z-index: 2147483645 !important;
      }
      `}
      html[data-codex-plus-page-open] [data-radix-popper-content-wrapper]:not(.${codexPlusPageClass} *),
      html[data-codex-plus-page-open] [role="tooltip"]:not(.${codexPlusPageClass} *),
      html[data-codex-plus-page-open] [role="menu"]:not(.${codexPlusPageClass} *),
      html[data-codex-plus-page-open] [class*="ApplicationMenuTopBar"],
      html[data-codex-plus-page-open] .app-header-tint {
        z-index: 2147483645 !important;
      }
      /*
       * 新外壳下页面从窗口顶边铺起（positionCodexPlusPage 量到标题栏叠在原生面板上时打 inset 标记）：
       * 原生标题栏本身透明、只有按钮接收点击，抬到页面之上就和原生面板上一样浮着；
       * 只比页面高一级，仍在我们的弹窗、提示之下。
       * 页面内容让出标题栏的高度；让出的那条不能再声明 no-drag，否则会盖掉标题栏的拖动区，
       * 页面开着时就拖不动窗口了，所以 no-drag 只给内容区里的元素。
       * 清掉要写 initial：Chromium 把写出来的 none 也算成 no-drag，只有 initial / unset 才真是「不声明」。
       */
      html[data-codex-plus-page-open] [data-app-shell-titlebar] {
        z-index: 2147482001 !important;
      }
      /* 覆盖页展开时隐藏标题栏里属于右侧分栏的新标签页条与右侧控件，避免浮在设置页/用量统计页顶部。 */
      html[data-codex-plus-page-open] [data-app-shell-titlebar] > [data-app-shell-header-slot="end"],
      html[data-codex-plus-page-open] [data-app-shell-titlebar] > div:has([role="tab"]),
      html[data-codex-plus-page-open] [data-app-shell-titlebar] > .border-t-hairline {
        visibility: hidden !important;
        pointer-events: none !important;
      }
      .${codexPlusPageClass}[data-codex-plus-titlebar="inset"],
      .${codexPlusPageClass}[data-codex-plus-titlebar="inset"] > .codex-plus-modal-content {
        -webkit-app-region: initial;
      }
      .${codexPlusPageClass}[data-codex-plus-titlebar="inset"] > .codex-plus-modal-content {
        box-sizing: border-box;
        padding-top: var(--codex-plus-page-inset-top, 0px);
      }
      .${codexPlusPageClass}[data-codex-plus-titlebar="inset"] > .codex-plus-modal-content > * {
        -webkit-app-region: no-drag;
      }
      .${codexPlusPageClass} .codex-plus-modal-content {
        width: auto;
        height: 100%;
        max-height: none;
        border: 0;
        border-radius: 0;
        background: var(--codex-plus-bg-primary, #fff);
        box-shadow: none;
      }
      .${codexPlusPageClass} .codex-plus-modal-header {
        width: 100%;
        margin: 0;
        padding: 16px 24px 10px;
      }
      .${codexPlusPageClass} .codex-plus-modal-body {
        width: 100%;
        margin: 0;
        padding: 4px 32px 32px;
      }
      /* 两栏：左侧自己的面板（导航 / 列表），右侧内容区。观感对齐 Codex 原生页面。 */
      .${codexPlusPageClass} .codex-plus-page-layout {
        display: flex;
        flex: 1 1 auto;
        min-height: 0;
        width: 100%;
      }
      :is(.${codexPlusPageClass}, .codex-plus-rail-peek) .codex-plus-page-nav {
        width: 260px;
        flex: 0 0 260px;
        display: flex;
        flex-direction: column;
        min-height: 0;
        border-right: 1px solid var(--codex-plus-border-subtle);
      }
      :is(.${codexPlusPageClass}, .codex-plus-rail-peek) .codex-plus-page-nav-header {
        flex: 0 0 auto;
        padding: 4px 16px 10px;
      }
      :is(.${codexPlusPageClass}, .codex-plus-rail-peek) .codex-plus-page-nav-title {
        font-size: 15px;
        font-weight: 600;
        color: var(--codex-plus-text);
      }
      :is(.${codexPlusPageClass}, .codex-plus-rail-peek) .codex-plus-page-nav-body {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 4px 10px 16px;
        scrollbar-width: thin;
        scrollbar-color: rgba(255,255,255,.28) transparent;
        /*
         * 左面板是导航/列表，不是内容：拖动时不该把条目文字或分组标题选蓝
         * （列表项本来就是整行可点，选中态由 data-active 表达）。
         * 右侧详情区不设，那里的描述文字要能复制。
         */
        user-select: none;
        -webkit-user-select: none;
      }
      .${codexPlusPageClass} .codex-plus-page-main {
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      .codex-plus-page-nav-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 7px 10px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--codex-plus-text-secondary);
        font: inherit;
        font-size: 13px;
        text-align: left;
        cursor: pointer;
      }
      .codex-plus-page-nav-item:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-page-nav-item[data-active="true"] {
        background: var(--codex-plus-bg-selected);
        color: var(--codex-plus-text);
      }

      .codex-plus-page-nav-item-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

      /* 左面板条目图标：市场里没有图标字段，统一用 VSCode 的默认扩展字形 */
      .codex-plus-page-nav-item-icon {
        flex: 0 0 auto;
        width: 22px;
        height: 22px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 5px;
        background: var(--codex-plus-bg-hover);
        color: var(--codex-plus-text-secondary);
      }
      .codex-plus-page-nav-item-icon svg { width: 14px; height: 14px; display: block; }
      .codex-plus-page-nav-item[data-active="true"] .codex-plus-page-nav-item-icon {
        color: var(--codex-plus-text);
      }

      /* issue #2359：原 #fbbf24 在浅色主题下对比度仅 1.56:1，改为随主题走的警告色。 */

      .codex-plus-modal-close {
        border: 0;
        background: transparent;
        color: #d1d5db;
        font-size: 20px;
        cursor: pointer;
        pointer-events: auto;
        -webkit-app-region: no-drag;
      }
      .codex-plus-modal-body {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-gutter: stable;
        padding: 4px 20px 16px;
        scrollbar-width: thin;
        scrollbar-color: rgba(255,255,255,.28) transparent;
      }
      .codex-plus-modal-body::-webkit-scrollbar { width: 10px; }
      .codex-plus-modal-body::-webkit-scrollbar-track { background: transparent; }
      .codex-plus-modal-body::-webkit-scrollbar-thumb {
        border: 2px solid transparent;
        border-radius: 999px;
        background: rgba(255,255,255,.28);
        background-clip: padding-box;
      }
      .codex-plus-modal-body::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,.38); background-clip: padding-box; }
      .codex-plus-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 0;
        border-top: 1px solid rgba(255,255,255,.1);
      }
      .codex-plus-row:first-child { border-top: 0; }
      .codex-plus-row-title { font-weight: 550; line-height: 1.35; }
      .codex-plus-row-description { margin-top: 2px; color: #a1a1aa; font-size: 13px; line-height: 1.4; }

      .codex-plus-toggle {
        width: 42px;
        height: 24px;
        border: 0;
        border-radius: 999px;
        background: #52525b;
        padding: 2px;
      }
      .codex-plus-toggle span {
        display: block;
        width: 20px;
        height: 20px;
        border-radius: 999px;
        background: white;
        transition: transform .12s ease;
      }
      .codex-plus-toggle,
      .codex-plus-action-button,
      .codex-plus-issue-button,
      .codex-plus-backend-status {
        flex-shrink: 0;
        align-self: center;
      }
      .codex-plus-toggle[data-enabled="true"] { background: #10a37f; }
      .codex-plus-toggle[data-enabled="true"] span { transform: translateX(18px); }
      .codex-plus-toggle[data-pending="true"],
      .codex-plus-toggle:disabled { cursor: not-allowed; opacity: .55; }
      .codex-plus-width-control { display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 176px; align-self: center; }
      .codex-plus-width-input {
        width: 78px;
        height: 26px;
        box-sizing: border-box;
        border: 1px solid rgba(255,255,255,.18);
        border-radius: 7px;
        background: rgba(255,255,255,.08);
        color: #f3f4f6;
        font-size: 13px;
        font-family: inherit;
        padding: 0 8px;
      }
      .codex-plus-width-input:disabled { opacity: .55; cursor: not-allowed; }

      .codex-plus-about { color: #a1a1aa; line-height: 1.5; }
      .codex-plus-panel[hidden] { display: none; }
      .codex-plus-action-button,
      .codex-plus-issue-button { border: 1px solid rgba(255,255,255,.18); border-radius: 7px; background: #3f3f46; color: #f3f4f6; font-size: 13px;
        font-family: inherit; padding: 6px 8px; }

      .codex-plus-backend-status { display: grid; gap: 4px; min-width: 132px; justify-items: end; }
      .codex-plus-backend-label { color: #a1a1aa; font-size: 13px; }
      .codex-plus-backend-label[data-status="ok"] { color: #34d399; }
      .codex-plus-backend-label[data-status="failed"] { color: #f87171; }
      .codex-plus-backend-label[data-status="degraded"] { color: #fbbf24; }

      /*
       * 注入面板的语义色板：前景/背景必须取自同一套 token，且都要能被主题切换带走。
       *
       * issue #2359（Windows 浅色主题下黑底黑字）：旧写法在中间塞了一整层
       * --token-* 回退名（--token-bg-primary / --token-text-primary /
       * --token-border / --token-list-hover-background / --token-text-default /
       * --token-bg-fog / --token-text-tertiary …）。实测 Codex 客户端（26.9xx）
       * 的产物里这些名字**一个都不存在**——真正在用的一套是 --color-token-*。
       * 于是三级回退链的中间那级永远落空，浅色主题下只靠最后一级写死的深色值
       * 兜底，前景与背景各自独立兜底时明度撞在一起，就成了黑底黑字。
       * 这里把死名删掉，直接接到确实存在、且**由 Codex 自己按主题重算**的
       * --color-token-* 上；末级兜底仅作最后保险，不再承担主题判断。
       */
      :root {
        --codex-plus-bg-primary: var(--color-token-bg-primary, var(--color-token-main-surface-primary, #fff));
        --codex-plus-bg-secondary: var(--color-token-bg-secondary, var(--codex-plus-bg-primary));
        --codex-plus-bg-elevated: var(--color-token-dropdown-background, var(--color-token-bg-secondary, var(--codex-plus-bg-primary)));
        --codex-plus-bg-hover: var(--color-token-interactive-bg-secondary-hover, var(--color-token-list-hover-background, rgba(0,0,0,.06)));
        --codex-plus-bg-selected: var(--color-token-interactive-bg-secondary-selected, var(--codex-plus-bg-hover));
        --codex-plus-text: var(--color-token-text-primary, var(--color-token-foreground, #171717));
        --codex-plus-text-secondary: var(--color-token-text-secondary, var(--codex-plus-text));
        --codex-plus-text-tertiary: var(--color-token-text-tertiary, var(--codex-plus-text-secondary));
        --codex-plus-border: var(--color-token-border-light, var(--color-token-border, var(--color-token-border-default, rgba(0,0,0,.12))));
        --codex-plus-border-subtle: var(--codex-plus-border);
        --codex-plus-focus: var(--color-token-focus-border, var(--color-border-focus, currentColor));
        --codex-plus-danger: var(--color-text-danger, #dc2626);
        --codex-plus-danger-bg: var(--color-background-danger-soft, rgba(220,38,38,.1));
        --codex-plus-success: var(--color-text-success, #15803d);
        --codex-plus-warning: var(--color-text-warning, #a16207);
        /*
         * 设置类页面（设置主页、任务面板）直接取 Codex 原生设置页用的那几个变量：
         * 开关是原生 Switch 的 --switch-*，卡片是 --color-background-panel，内容区是 --color-surface，
         * 左栏照原生侧栏「surface 65% 叠在工作区底色上」混出来。主题、强调色切换都跟着走。
         * 这几个名字以前只有引用、从没定义过，一直落在写死的兜底色上。
         */
        --codex-plus-switch-on: var(--switch-track-color-checked, var(--color-token-focus-border, #0285ff));
        --codex-plus-switch-off: var(--switch-track-color, color-mix(in oklab, var(--codex-plus-text) 10%, transparent));
        --codex-plus-switch-thumb: var(--switch-thumb-color, #fff);
        --codex-plus-settings-page-bg: var(--color-surface, var(--color-token-main-surface-primary, var(--codex-plus-bg-primary)));
        --codex-plus-settings-card-bg: var(--color-background-panel, var(--codex-plus-bg-secondary));
        --codex-plus-settings-card-border: var(--color-token-border, var(--codex-plus-border));
        --codex-plus-nav-bg: color-mix(in oklab, var(--codex-plus-settings-page-bg) 65%, var(--app-color-background-elevated-secondary-opaque, var(--codex-plus-bg-primary)));
        --codex-plus-nav-hover-bg: var(--color-background-secondary-ghost-hover, var(--codex-plus-bg-hover));
        --codex-plus-nav-selected-bg: var(--color-background-secondary-soft-alpha, var(--codex-plus-bg-selected));
        --codex-plus-control-bg: var(--color-background-primary-soft-alpha, transparent);
        --codex-plus-control-border: var(--color-token-border, var(--codex-plus-border));
        --codex-plus-button-bg: var(--color-background-secondary-soft-alt, color-mix(in oklab, var(--codex-plus-text) 5%, transparent));
        --codex-plus-button-hover-bg: var(--color-background-secondary-soft-hover, var(--codex-plus-bg-hover));
        /* 原生圆角都乘 --codex-corner-radius-scale：按钮 / 导航项 10px、卡片 16px（缩放 1.25 时即 12.5 / 20）。 */
        --codex-plus-control-radius: calc(10px * var(--codex-corner-radius-scale, 1));
        --codex-plus-card-radius: calc(16px * var(--codex-corner-radius-scale, 1));
      }
      :where(.${moreMenuClass}, .${actionTooltipClass}, .codex-delete-toast, .codex-delete-confirm-overlay, .codex-plus-modal-overlay, .${codexPlusPageClass}) {
        color: var(--codex-plus-text);
        font-family: inherit;
      }
      .${moreMenuClass} {
        border-color: var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        box-shadow: var(--ui-menu-shadow, var(--shadow-300, 0 8px 24px rgba(0,0,0,.16)));
      }
      .codex-session-more-menu-item { border-radius: var(--border-radius-sm, 6px); font-family: inherit; }
      .codex-session-more-menu-item:hover,
      .codex-session-more-menu-item:focus-visible { background: var(--codex-plus-bg-hover); }
      .${actionTooltipClass} {
        border-color: var(--codex-plus-border);
        border-radius: var(--border-radius-md, 6px);
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        font-family: inherit;
        font-size: 13px;
        line-height: 16px;
        padding: 6px 8px;
        box-shadow: var(--tooltip-box-shadow, var(--shadow-200, 0 4px 12px rgba(0,0,0,.14)));
      }
      .codex-delete-confirm-overlay,
      .codex-plus-modal-overlay { background: var(--color-background-surface-under, rgba(0,0,0,.32)); backdrop-filter: blur(1px); }
      .codex-delete-confirm-content,
      .codex-plus-modal-content {
        border-color: var(--codex-plus-border);
        border-radius: var(--border-radius-xl, 12px);
        background: var(--codex-plus-bg-primary);
        color: var(--codex-plus-text);
        font-family: inherit;
        box-shadow: var(--shadow-400, 0 16px 48px rgba(0,0,0,.2));
      }
      .codex-delete-confirm-message,
      .codex-plus-row-description,
      .codex-plus-about,
      .codex-plus-backend-label { color: var(--codex-plus-text-secondary); }
      .codex-delete-confirm-actions button,
      .codex-plus-action-button,
      .codex-plus-issue-button {
        min-height: 32px;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        background: var(--codex-plus-bg-secondary);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 13px;
        line-height: 18px;
        padding: 5px 10px;
      }
      .codex-delete-confirm-actions button:hover,
      .codex-delete-confirm-actions button:focus-visible,
      .codex-plus-action-button:hover,
      .codex-plus-action-button:focus-visible,
      .codex-plus-issue-button:hover,
      .codex-plus-issue-button:focus-visible,
      .codex-delete-confirm-actions [data-codex-delete-confirm="true"] {
        border-color: var(--color-border-danger, #dc2626);
        background: var(--color-background-danger-solid, #dc2626);
        color: var(--color-text-danger-solid, #fff);
      }
      .codex-plus-modal-close { border-color: var(--codex-plus-border); color: var(--codex-plus-text-secondary); border-radius: var(--border-radius-lg, 8px); }
      .codex-plus-modal-close:hover,
      .codex-plus-modal-close:focus-visible { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); outline: none; }
      .${codexPlusPageClass},
      .${codexPlusPageClass} .codex-plus-modal-content {
        background: var(--codex-plus-bg-primary) !important;
        color: var(--codex-plus-text) !important;
      }
      .${codexPlusPageClass} .codex-plus-modal-content { border-color: transparent; }
      /*
       * 新外壳下原生页面只有面板一个底色：positionCodexPlusPage 量到面板颜色时打 surface 标记，
       * 页面底、内容区、左栏、顶部页签栏和底部状态栏统一用它（内联的主题变量要用 !important 才压得住）。
       */
      .${codexPlusPageClass}[data-codex-plus-surface="native"] {
        --codex-plus-bg-primary: var(--codex-plus-shell-surface) !important;
        --codex-plus-settings-page-bg: var(--codex-plus-shell-surface) !important;
        --codex-plus-nav-bg: var(--codex-plus-shell-surface) !important;
      }
      .${codexPlusPageClass}[data-codex-plus-surface="native"] :is(.codex-plus-page-nav, .codex-plus-task-sidebar) {
        border-right-color: transparent !important;
      }
      /*
       * 侧栏展开时照原生页面画：原生是「侧栏一层灰，面板从侧栏右边起、带圆角」。
       * 有左栏的页面整块透明，左栏宽度对齐原生侧栏，于是左栏底下透出的就是原生侧栏的灰，
       * 内容区底下透出的就是原生面板，拐角是原生面板自己的圆角，颜色、半透明都和原生同源。
       * 被透出来的原生会话列表和原生页面内容在页面开着时藏起来（只是 visibility，不动布局）。
       * 没有左栏的页面仍是不透明的整块面板，不受影响。
       */
      .${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]:has(:is(.codex-plus-page-nav, .codex-plus-task-sidebar)) {
        border-radius: 0 !important;
        background: transparent !important;
      }
      .${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]:has(:is(.codex-plus-page-nav, .codex-plus-task-sidebar)) :is(.codex-plus-modal-content, .codex-plus-task-list-pane, .codex-plus-task-detail, .codex-plus-provider-tabs, .codex-plus-provider-footer, .codex-plus-task-status) {
        background: transparent !important;
        border-top-color: transparent !important;
        border-bottom-color: transparent !important;
      }
      .${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"] :is(.codex-plus-page-nav, .codex-plus-task-sidebar) {
        box-sizing: border-box;
        width: var(--codex-plus-native-sidebar-width) !important;
        flex-basis: var(--codex-plus-native-sidebar-width) !important;
        background: transparent !important;
      }
      html:has(.${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]) :is([data-sidebar-navigation-root], [data-app-shell-active-page]) {
        visibility: hidden !important;
      }
      /* 标题栏（侧栏开关、前进后退）挂在原生页面里面，单独放出来。 */
      html:has(.${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]) [data-app-shell-titlebar] {
        visibility: visible !important;
      }
      /*
       * 侧栏收起时原生侧栏是悬浮的：内容铺满，鼠标停在图标栏入口（或窗口左边缘）上才浮出一张圆角卡片，移开就收起。
       * 设置页的左栏照着浮（开合由 installCodexPlusNavPeek 打 data-codex-plus-nav-peek）。
       * 卡片的位置和样式照原生悬浮侧栏：上下左各留 4px（my-1 ms-1），圆角、底色、描边、阴影取原生的令牌。
       * modal-content 是 inline-size 容器，自带布局包含，就是卡片的定位参照。
       */
      .${codexPlusPageClass}[data-codex-plus-sidebar="floating"] .codex-plus-modal-content > .codex-plus-page-layout > .codex-plus-page-nav {
        position: absolute;
        z-index: 3;
        top: calc(var(--codex-plus-page-inset-top, 0px) + 4px);
        bottom: 4px;
        left: 4px;
        box-sizing: border-box;
        width: var(--codex-plus-native-peek-width, 284px) !important;
        flex-basis: auto !important;
        overflow: hidden;
        border-right: 0 !important;
        border-radius: var(--app-shell-sidebar-popover-radius, 12px);
        background: var(--app-shell-sidebar-popover-background, var(--codex-plus-nav-bg)) !important;
        box-shadow: inset 0 0 0 var(--hairline, .5px) var(--app-shell-sidebar-popover-border, var(--codex-plus-border)), var(--shadow-card, 0 8px 24px rgba(0, 0, 0, .24));
        opacity: 0;
        transform: translateX(calc(var(--spacing, 4px) * -1.5));
        visibility: hidden;
        pointer-events: none;
        transition: opacity .2s ${codexPlusSidebarPeekEase}, transform .2s ${codexPlusSidebarPeekEase}, visibility 0s linear .2s;
      }
      .${codexPlusPageClass}[data-codex-plus-sidebar="floating"][data-codex-plus-nav-peek="true"] .codex-plus-modal-content > .codex-plus-page-layout > .codex-plus-page-nav {
        opacity: 1;
        transform: none;
        visibility: visible;
        pointer-events: auto;
        transition: opacity .3s ${codexPlusSidebarPeekEase}, transform .3s ${codexPlusSidebarPeekEase};
      }
      /*
       * 别的入口（没打开的页面，或者正在看原生页面时）浮出的独立卡片（showCodexPlusRailPeek）：
       * 外框照原生悬浮侧栏，位置由脚本量好写在 left / top / bottom / width；里面的左栏和页面里的同一套样式。
       */
      .codex-plus-rail-peek {
        position: fixed;
        z-index: 2147482003;
        box-sizing: border-box;
        display: flex;
        overflow: hidden;
        border-radius: var(--app-shell-sidebar-popover-radius, 12px);
        background: var(--app-shell-sidebar-popover-background, var(--codex-plus-nav-bg));
        box-shadow: inset 0 0 0 var(--hairline, .5px) var(--app-shell-sidebar-popover-border, var(--codex-plus-border)), var(--shadow-card, 0 8px 24px rgba(0, 0, 0, .24));
        color: var(--codex-plus-text);
        opacity: 0;
        transform: translateX(calc(var(--spacing, 4px) * -1.5));
        visibility: hidden;
        pointer-events: none;
        transition: opacity .2s ${codexPlusSidebarPeekEase}, transform .2s ${codexPlusSidebarPeekEase}, visibility 0s linear .2s;
        -webkit-app-region: no-drag;
      }
      .codex-plus-rail-peek[data-open="true"] {
        opacity: 1;
        transform: none;
        visibility: visible;
        pointer-events: auto;
        transition: opacity .3s ${codexPlusSidebarPeekEase}, transform .3s ${codexPlusSidebarPeekEase};
      }
      .codex-plus-rail-peek-content { display: flex; flex: 1 1 auto; min-width: 0; min-height: 0; }
      .codex-plus-rail-peek .codex-plus-page-nav {
        width: 100% !important;
        flex: 1 1 auto !important;
        border-right: 0 !important;
        background: transparent !important;
      }
      /* 页面开着时鼠标停在原生入口上，原生悬浮侧栏（带 popover 底色的那张卡）要浮在页面之上，和在原生页面上一样。 */
      html[data-codex-plus-page-open]:has([data-sidebar-navigation-root][class*="sidebar-popover-background"]) aside.app-shell-left-panel {
        z-index: 2147482002 !important;
      }
      .codex-plus-modal-body { scrollbar-color: var(--codex-plus-text-tertiary) transparent; }
      .codex-plus-modal-body::-webkit-scrollbar-thumb { background: color-mix(in srgb, var(--codex-plus-text-tertiary) 45%, transparent); background-clip: padding-box; }
      .codex-plus-modal-body::-webkit-scrollbar-thumb:hover { background: var(--codex-plus-text-tertiary); background-clip: padding-box; }
      .codex-plus-row { border-top-color: var(--codex-plus-border-subtle); }
      .codex-plus-toggle { background: var(--color-background-secondary-solid, var(--codex-plus-text-tertiary)); }
      .codex-plus-toggle span { background: var(--color-token-bg-primary, #fff); box-shadow: var(--switch-thumb-shadow, 0 1px 2px rgba(0,0,0,.16)); }
      .codex-plus-toggle[data-enabled="true"] { background: var(--color-background-primary-solid, var(--color-background-success-solid, #10a37f)); }
      .codex-plus-width-input {
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        background: var(--codex-plus-bg-secondary);
        color: var(--codex-plus-text);
        font-family: inherit;
      }
      .codex-plus-width-input:focus { border-color: var(--codex-plus-focus); outline: 2px solid color-mix(in srgb, var(--codex-plus-focus) 25%, transparent); outline-offset: 0; }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status,
      .codex-plus-backend-indicator { box-shadow: none; }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="ok"],
      .codex-plus-backend-indicator[data-status="ok"] { background: var(--codex-plus-success); }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="failed"],
      .codex-plus-backend-indicator[data-status="failed"] { background: var(--codex-plus-danger); }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="checking"],
      .codex-plus-backend-indicator[data-status="checking"] { background: var(--codex-plus-warning); }
      #${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status[data-status="degraded"],
      .codex-plus-backend-indicator[data-status="degraded"] { background: var(--codex-plus-warning); }

      /*
       * 优惠条：暗底配橙色文字。
       *
       * 底色不能用 --codex-plus-danger-bg —— 它在当前主题下解析成浅粉（偏浅色主题
       * 的值），压在深色卡片上非常刺眼。改成用警告色按低透明度混出来，深浅主题
       * 都成立，也和原生「需要注意」的语义色同源。
       */

      .codex-plus-backend-label[data-status="ok"] { color: var(--codex-plus-success); }
      .codex-plus-backend-label[data-status="failed"] { color: var(--codex-plus-danger); }
      .codex-plus-backend-label[data-status="degraded"] { color: var(--codex-plus-warning); }

      /* codex-max 设置主页：对齐原生设置页，保持其它页面与弹窗的布局独立。 */
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] {
        background: var(--codex-plus-settings-page-bg, var(--codex-plus-bg-primary)) !important;
      }
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-modal-body {
        box-sizing: border-box;
        padding: 16px 20px 64px;
      }
      /*
       * 设置页左栏：尺寸、字号、选中态照原生设置页的侧栏（288 宽、30 高的行、14px、10px 圆角乘缩放），
       * 版本号与后端状态点在顶上，位置对应原生的「设置」标题。
       */
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav {
        box-sizing: border-box;
        width: 288px;
        flex-basis: 288px;
        background: var(--codex-plus-nav-bg);
      }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-header { padding: 14px 16px 10px; }
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-page-nav-header > .codex-plus-modal-header { padding: 0; }
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-page-nav-header .codex-plus-modal-title,
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content)[data-codex-plus-section-nav] .codex-plus-page-nav-title { font-family: var(--font-openai-sans, inherit); font-synthesis: weight style small-caps; font-size: 18px; font-weight: 600; line-height: 24px; }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-body { display: flex; flex-direction: column; gap: 1px; padding: 4px 8px 8px; }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item {
        box-sizing: border-box;
        height: 30px;
        min-height: 30px;
        padding: 5px 8px;
        border-radius: var(--codex-plus-control-radius);
        color: var(--codex-plus-text);
        font-size: 14px;
        font-weight: 400;
        line-height: 21px;
      }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item:hover { background: var(--codex-plus-nav-hover-bg); }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item[data-active="true"] { background: var(--codex-plus-nav-selected-bg); }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item-icon { width: 16px; height: 16px; border-radius: 0; background: none; color: inherit; }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item-icon svg { width: 16px; height: 16px; }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item-name { flex: 1 1 auto; min-width: 0; }
      /* 分区小标题照原生：14px/500、次要灰、30 高；分区之间空 16px，标题和第一项之间空 4px（nav-body 自带 1px 间距）。 */
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-section-title {
        display: flex;
        align-items: center;
        box-sizing: border-box;
        min-height: 30px;
        margin: 15px 0 3px;
        padding: 0 6px 0 8px;
        color: var(--codex-plus-text-tertiary);
        font-size: 14px;
        font-weight: 500;
        line-height: 21px;
      }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-section-title:first-child { margin-top: 0; }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content)[data-codex-plus-section-nav] .codex-plus-page-nav-title .codex-plus-feature-tag { margin-left: 6px; vertical-align: 3px; }
      /* 分页后横幅（出错、提示）在大标题上面，不再往上贴页面标题。 */
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-remote-banner { margin: 0 0 16px; }
      /* 窗口窄时左栏让出宽度，同设置页。三个页面的 modal-content 各自是 inline-size 容器。 */
      @container (max-width: 800px) {
        .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-section-nav] .codex-plus-page-nav { width: 220px; flex-basis: 220px; }
      }
      @container (max-width: 480px) {
        .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-section-nav] .codex-plus-page-nav { width: 168px; flex-basis: 168px; }
      }
      :is(.${codexPlusPageClass} .codex-plus-modal-content, .codex-plus-rail-peek-content):is([data-codex-plus-active-tab="home"], [data-codex-plus-section-nav]) .codex-plus-page-nav-item-name .codex-plus-feature-tag { margin-left: 6px; vertical-align: 1px; }

      /* 详情页左上角回列表。外面套一层 div，才能和下面的内容对齐在同一条居中的 760 栏里。 */

      .codex-plus-settings {
        width: 100%;
        max-width: 728px;
        min-width: 0;
        margin: 0 auto;
        container: codex-plus-settings / inline-size;
      }
      /* 远程连接双栏控制台需要横向空间，切到该分组时才放宽栏宽，不影响其它设置页。 */
      .codex-plus-settings[data-codex-plus-settings-paged="true"]:has(> .codex-plus-settings-group[data-codex-plus-settings-group="connections"][data-active="true"]) {
        max-width: 1120px;
      }
      .codex-plus-settings > .codex-plus-modal-header {
        width: 100%;
        box-sizing: border-box;
        padding: 0;
        margin: 0 0 48px;
        gap: 16px;
      }
      .codex-plus-settings .codex-plus-modal-title {
        min-width: 0;
        font-size: 28px;
        font-weight: 600;
        line-height: 36px;
        letter-spacing: -.02em;
        overflow-wrap: anywhere;
      }
      .codex-plus-settings-section { margin: 0 0 44px; }
      .codex-plus-settings-section:last-child { margin-bottom: 0; }
      /* 小节标题照原生：14px/500，46 高的标题行里文字居中、底下留 6px，紧贴卡片。 */
      .codex-plus-settings-section-title {
        display: flex;
        align-items: center;
        box-sizing: border-box;
        min-height: 46px;
        margin: 0;
        padding: 0 0 6px;
        color: var(--codex-plus-text);
        font-size: 14px;
        font-weight: 500;
        line-height: 21px;
      }
      .codex-plus-settings-section-description {
        margin: -4px 0 12px;
        color: var(--codex-plus-text-secondary);
        font-size: 12px;
        line-height: 16px;
      }
      .codex-plus-settings-group + .codex-plus-settings-group { margin-top: 48px; }
      .codex-plus-settings-group[data-codex-plus-settings-group="ext-menu"]:not(:has([data-codex-plus-ext-menu])) { display: none; }
      /* 分页：左栏选分组，右边只显示当前这一组；组里第一节的标题当页面标题，后面的服务配置节是小节。 */
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group:not([data-active="true"]) { display: none; }
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group { margin-top: 0; }
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group > .codex-plus-settings-section { margin-bottom: 44px; }
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group > .codex-plus-settings-section:last-child { margin-bottom: 0; }
      /*
       * 分页时组里第一节的标题当页面标题，位置照原生：60 高的标题块（上下 13px）、隔 21px 是 46 高的小节标题行。
       * 分组说明就放在那一行里（次要色），卡片和原生第一张卡片落在同一高度。
       */
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group > .codex-plus-settings-section:first-child > .codex-plus-settings-section-title {
        display: block;
        min-height: 0;
        padding: 13px 0;
        font-size: 28px;
        font-weight: 500;
        line-height: 1.2;
      }
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group > .codex-plus-settings-section:first-child > .codex-plus-settings-section-title + .codex-plus-settings-card { margin-top: 21px; }
      /* 拓展注册的设置分区（registerSettingsSection）：标题由外壳给，内容是拓展自己画的。 */
      .codex-plus-settings-section-title + .codex-plus-settings-extension-section { margin-top: 21px; }
      .codex-plus-settings-extension-section { min-width: 0; }
      .codex-plus-settings[data-codex-plus-settings-paged="true"] > .codex-plus-settings-group > .codex-plus-settings-section:first-child > .codex-plus-settings-section-description {
        display: flex;
        align-items: center;
        box-sizing: border-box;
        min-height: 46px;
        margin: 21px 0 0;
        padding: 0 0 6px;
        font-size: 13px;
        line-height: 18px;
      }
      .codex-plus-settings-card,
      .codex-plus-settings [data-codex-plus-ext-menu] {
        box-sizing: border-box;
        min-width: 0;
        padding: 0 16px;
        border: 1px solid var(--codex-plus-settings-card-border);
        border-radius: var(--codex-plus-card-radius);
        background: var(--codex-plus-settings-card-bg);
      }
      .codex-plus-settings > [data-codex-plus-ext-menu] { margin-top: 48px; }
      .codex-plus-settings .codex-plus-row {
        box-sizing: border-box;
        min-height: 52px;
        align-items: center;
        gap: 24px;
        padding: 12px 0;
        font-size: 13px;
        line-height: 18px;
      }
      .codex-plus-settings .codex-plus-row[hidden] { display: none; }
      /* 内置拓展的子选项缩进挂在所属拓展下面；被顶替时的小字用警示色。 */
      .codex-plus-settings .codex-plus-row[data-codex-plus-builtin-param] { padding-left: 20px; }
      .codex-plus-settings .codex-plus-row-description[data-codex-builtin-replaced]::after {
        content: " · " attr(data-codex-builtin-replaced);
        color: var(--color-token-text-warning, #d97706);
      }
      .codex-plus-settings .codex-plus-row > :first-child {
        flex: 1 1 auto;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .codex-plus-settings .codex-plus-row > :not(:first-child) { max-width: 48%; }
      /* 行高与原生 text-sm 一致：13px × 1.25/0.875。 */
      .codex-plus-settings .codex-plus-row-title { font-size: 13px; font-weight: 500; line-height: calc(1.25 / .875); }
      /* 设置项标题旁的小标签：实验 / 需重启，与管理器增强页一致。 */
      :is(.codex-plus-settings, .codex-plus-page-nav-title, .codex-plus-page-nav-item-name) .codex-plus-feature-tag {
        display: inline-flex;
        align-items: center;
        margin-left: 6px;
        padding: 0 5px;
        border: 1px solid var(--codex-plus-border);
        border-radius: 4px;
        color: var(--codex-plus-text-secondary);
        font-size: 10.5px;
        font-style: normal;
        font-weight: 500;
        line-height: 16px;
        vertical-align: 1px;
      }
      :is(.codex-plus-settings, .codex-plus-page-nav-title, .codex-plus-page-nav-item-name) .codex-plus-feature-tag[data-tone="experimental"] {
        border-color: color-mix(in srgb, var(--codex-plus-warning) 40%, transparent);
        color: var(--codex-plus-warning);
      }
      .codex-plus-settings .codex-plus-row-description,
      .codex-plus-settings .codex-plus-about {
        margin-top: 2px;
        color: var(--codex-plus-text-secondary);
        font-size: 12px;
        line-height: 16px;
        overflow-wrap: anywhere;
      }
      .codex-plus-settings .codex-plus-toggle {
        flex: 0 0 32px;
        width: 32px;
        height: 20px;
        min-height: 20px;
        box-sizing: border-box;
        padding: 2px;
        background: var(--codex-plus-switch-off);
        cursor: pointer;
      }
      .codex-plus-settings .codex-plus-toggle span {
        width: 16px;
        height: 16px;
        background: var(--codex-plus-switch-thumb);
        box-shadow: var(--switch-thumb-shadow, 0 1px 2px rgba(0,0,0,.2));
      }
      .codex-plus-settings .codex-plus-toggle[data-enabled="true"] { background: var(--codex-plus-switch-on); }
      .codex-plus-settings .codex-plus-toggle[data-enabled="true"] span { background: var(--switch-thumb-color-checked, var(--codex-plus-switch-thumb)); }
      .codex-plus-settings .codex-plus-toggle[data-enabled="true"] span { transform: translateX(12px); }
      .codex-plus-settings .codex-plus-toggle[data-pending="true"],
      .codex-plus-settings .codex-plus-toggle:disabled { cursor: not-allowed; opacity: .55; }
      .codex-plus-settings .codex-plus-retry-field { display: grid; gap: 3px; font-size: 12px; }
      .codex-plus-settings .codex-plus-width-control {
        flex: 0 1 auto;
        min-width: 0;
        flex-wrap: wrap;
        gap: 8px;
      }
      .codex-plus-settings .codex-plus-backend-status { overflow-wrap: anywhere; text-align: right; }
      .codex-plus-settings .codex-plus-action-button,
      .codex-plus-settings .codex-plus-issue-button,
      .codex-plus-settings .codex-plus-width-input {
        box-sizing: border-box;
        min-height: 28px;
        border: 1px solid var(--codex-plus-control-border);
        border-radius: var(--codex-plus-control-radius);
        background: var(--codex-plus-control-bg);
        color: var(--codex-plus-text);
        font-family: inherit;
        font-size: 13px;
        line-height: 18px;
      }
      .codex-plus-settings .codex-plus-action-button,
      .codex-plus-settings .codex-plus-issue-button {
        padding: 4px 10px;
        border-color: transparent;
        background: var(--codex-plus-button-bg);
      }
      .codex-plus-settings .codex-plus-width-input { height: 28px; padding: 0 10px; }
      .codex-plus-settings .codex-plus-width-input { width: 72px; min-width: 48px; }
      .codex-plus-settings .codex-plus-action-button,
      .codex-plus-settings .codex-plus-issue-button { white-space: normal; overflow-wrap: anywhere; }
      .codex-plus-settings .codex-plus-action-button:hover,
      .codex-plus-settings .codex-plus-action-button:focus-visible,
      .codex-plus-settings .codex-plus-issue-button:hover,
      .codex-plus-settings .codex-plus-issue-button:focus-visible {
        border-color: transparent;
        background: var(--codex-plus-button-hover-bg);
        color: var(--codex-plus-text);
      }
      .codex-plus-settings .codex-plus-width-input:focus { border-color: var(--color-token-input-border, var(--codex-plus-border)); outline: none; }
      .codex-plus-settings button:focus-visible,
      .codex-plus-settings input:focus-visible,
      .codex-plus-settings select:focus-visible {
        outline: 2px solid var(--codex-plus-focus);
        outline-offset: 2px;
      }
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] { container: codex-plus-settings-page / inline-size; }
      @container codex-plus-settings-page (max-width: 800px) {
        .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-modal-body { padding: 24px 16px 48px; }
        /* 窗口窄时左栏让出宽度，和原生侧栏可拖窄的观感一致。 */
        .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-page-nav { width: 220px; flex-basis: 220px; }
      }
      @container codex-plus-settings-page (max-width: 480px) {
        .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-modal-body { padding: 16px 12px 32px; }
        .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-page-nav { width: 168px; flex-basis: 168px; }
      }

      /* 有了目录左栏，内容区留白同设置主页，标题落在同一高度。 */

      .codex-plus-remote-banner { margin: -24px 0 24px; padding: 8px 12px; border-radius: 8px; font-size: 13px; line-height: 18px;
        background: var(--codex-plus-bg-elevated, var(--codex-plus-bg-hover)); color: var(--codex-plus-text-secondary); }
      .codex-plus-remote-banner[data-tone="warn"] { color: var(--codex-plus-warning); }
      .codex-plus-remote-banner[data-tone="ok"] { color: var(--codex-plus-success); }

      @container codex-plus-settings (max-width: 560px) {
        .codex-plus-settings .codex-plus-row { gap: 16px; }
      }
      /* 「任务面板」页（47-task-board-page.js）：侧栏｜列表｜详情三栏铺满，各栏自己滚动。 */
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="task-board"] {
        background: var(--codex-plus-settings-page-bg, var(--codex-plus-bg-primary)) !important;
      }
      .codex-plus-task-page [hidden] { display: none !important; }
      .codex-plus-task-page {
        --codex-plus-task-line: color-mix(in oklab, var(--codex-plus-text) 9%, transparent);
        --codex-plus-task-line-strong: color-mix(in oklab, var(--codex-plus-text) 18%, transparent);
        --codex-plus-task-tint: color-mix(in oklab, var(--codex-plus-text) 3.5%, transparent);
        --codex-plus-task-page-bg: var(--codex-plus-settings-page-bg, var(--codex-plus-bg-primary));
        --codex-plus-task-sidebar-bg: color-mix(in oklab, var(--codex-plus-text) 3%, var(--codex-plus-task-page-bg));
        --codex-plus-task-accent: var(--codex-plus-focus, #3b82f6);
        --codex-plus-task-selected: color-mix(in oklab, var(--codex-plus-task-accent) 20%, transparent);
      }
      .codex-plus-task-shell:focus, .codex-plus-task-detail:focus { outline: none; }
      .codex-plus-task-shell { display: flex; flex: 1; flex-direction: column; height: 100%; min-height: 0; font-size: 13px; line-height: 18px; color: var(--codex-plus-text); -webkit-user-select: none; user-select: none; container: codex-task-page / inline-size; }
      .codex-plus-task-shell :is(h2, h3, p) { margin: 0; }
      .codex-plus-task-shell svg { flex: none; }
      .codex-plus-task-shell :is(input, textarea) { -webkit-user-select: text; user-select: text; }
      .codex-plus-task-shell :is(input, textarea)::placeholder { color: var(--codex-plus-text-tertiary); opacity: 1; }
      .codex-plus-task-spacer { flex: 1; }
      .codex-plus-task-panes { display: flex; flex: 1; min-height: 0; }
      .codex-plus-task-count { color: var(--codex-plus-text-tertiary); font-size: 12px; font-variant-numeric: tabular-nums; }
      .codex-plus-task-page code { font-family: var(--codex-plus-font-mono, ui-monospace, Menlo, monospace); font-size: 11px; color: var(--codex-plus-text-tertiary); }
      /* 状态图标：空心虚线（收集）→ 空心（待办）→ 半满（进行中）→ 四分之三（待验收）；卡住、完成实心；已取消划斜线。 */
      .codex-plus-task-dot { --codex-plus-task-dot: var(--codex-plus-text-tertiary); display: inline-block; flex: none; box-sizing: border-box; width: 12px; height: 12px; padding: 1.5px; border: 1.5px solid var(--codex-plus-task-dot); border-radius: 50%; background: transparent; background-clip: content-box; }
      .codex-plus-task-dot[data-status="backlog"] { border-style: dashed; }
      .codex-plus-task-dot[data-status="todo"] { --codex-plus-task-dot: var(--codex-plus-text-secondary); }
      .codex-plus-task-dot[data-status="in_progress"] { --codex-plus-task-dot: var(--codex-plus-task-accent); background-image: conic-gradient(var(--codex-plus-task-dot) 0 50%, transparent 50%); }
      .codex-plus-task-dot[data-status="in_review"] { --codex-plus-task-dot: var(--codex-plus-warning); background-image: conic-gradient(var(--codex-plus-task-dot) 0 75%, transparent 75%); }
      .codex-plus-task-dot[data-status="blocked"] { --codex-plus-task-dot: var(--codex-plus-danger); background-color: var(--codex-plus-task-dot); }
      .codex-plus-task-dot[data-status="done"] { --codex-plus-task-dot: var(--codex-plus-success); padding: 0; background-color: var(--codex-plus-task-dot); }
      .codex-plus-task-dot[data-status="cancelled"] { padding: 0; background: linear-gradient(135deg, transparent 42%, var(--codex-plus-task-dot) 42% 58%, transparent 58%); }
      /* 左栏：分类侧栏，和 Codex 设置页的导航同一套底色和选中态。 */
      .codex-plus-task-sidebar { display: flex; flex: none; flex-direction: column; gap: 1px; width: 196px; box-sizing: border-box; padding: 14px 10px; overflow-y: auto; border-right: 1px solid var(--codex-plus-task-line); background: var(--codex-plus-nav-bg, var(--codex-plus-task-sidebar-bg)); }
      .codex-plus-task-sidebar-title { padding: 2px 8px 12px; font-size: 14px; font-weight: 600; }
      .codex-plus-task-sidebar-section { padding: 14px 8px 4px; color: var(--codex-plus-text-tertiary); font-size: 11px; font-weight: 600; }
      .codex-plus-task-sidebar-tip { margin-top: auto !important; padding: 12px 8px 0; color: var(--codex-plus-text-tertiary); font-size: 11px; line-height: 15px; opacity: 0; transition: opacity .15s; }
      .codex-plus-task-page[data-dragging="true"] .codex-plus-task-sidebar-tip { opacity: 1; }
      .codex-plus-task-nav { display: flex; flex: none; align-items: center; gap: 9px; height: 30px; padding: 0 8px; border: 0; border-radius: 7px; background: transparent; color: var(--codex-plus-text); font: inherit; text-align: left; cursor: pointer; }
      .codex-plus-task-nav:hover { background: var(--codex-plus-nav-hover-bg, var(--codex-plus-bg-hover)); }
      .codex-plus-task-nav[aria-current="true"] { background: var(--codex-plus-nav-selected-bg, var(--codex-plus-bg-selected)); font-weight: 550; }
      .codex-plus-task-nav:focus-visible { outline: 2px solid var(--codex-plus-task-accent); outline-offset: -2px; }
      .codex-plus-task-nav[data-over="true"] { background: var(--codex-plus-task-selected); box-shadow: inset 0 0 0 1px var(--codex-plus-task-accent); }
      .codex-plus-task-nav svg { width: 15px; height: 15px; color: var(--codex-plus-text-secondary); }
      .codex-plus-task-nav .codex-plus-task-dot { margin: 0 1.5px; }
      .codex-plus-task-nav-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-task-nav-count { color: var(--codex-plus-text-tertiary); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
      /* 中栏、右栏顶上同高的工具条，横线对齐。 */
      .codex-plus-task-pane-bar { display: flex; flex: none; align-items: center; gap: 8px; height: 48px; box-sizing: border-box; padding: 0 10px 0 16px; border-bottom: 1px solid var(--codex-plus-task-line); }
      .codex-plus-task-heading { font-size: 14px; font-weight: 600; white-space: nowrap; }
      .codex-plus-task-search { display: flex; align-items: center; gap: 6px; width: 180px; min-width: 100px; flex: 0 1 auto; height: 28px; box-sizing: border-box; padding: 0 8px; border: 1px solid transparent; border-radius: 7px; background: var(--codex-plus-task-tint); color: var(--codex-plus-text-tertiary); cursor: text; transition: border-color .12s, background-color .12s; }
      .codex-plus-task-search:focus-within { border-color: var(--codex-plus-task-accent); background: transparent; }
      .codex-plus-task-search svg { width: 14px; height: 14px; }
      .codex-plus-task-search input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: transparent; color: var(--codex-plus-text); font: inherit; font-size: 12.5px; }
      .codex-plus-task-icon-button { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent; color: var(--codex-plus-text-secondary); cursor: pointer; }
      .codex-plus-task-icon-button:hover { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); }
      .codex-plus-task-icon-button:focus-visible { outline: 2px solid var(--codex-plus-task-accent); outline-offset: -2px; }
      .codex-plus-task-icon-button[data-codex-task-action="delete"]:hover { color: var(--codex-plus-danger); }
      .codex-plus-task-icon-button svg { width: 16px; height: 16px; }
      .codex-plus-task-plain-button { height: 28px; padding: 0 10px; border: 1px solid var(--codex-plus-task-line); border-radius: 7px; background: transparent; color: var(--codex-plus-text-secondary); font: inherit; font-size: 12.5px; cursor: pointer; }
      .codex-plus-task-plain-button:hover { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); }
      .codex-plus-task-empty { display: flex; flex: 1; flex-direction: column; align-items: center; justify-content: center; gap: 6px; min-height: 160px; padding: 32px 20px; color: var(--codex-plus-text-tertiary); font-size: 12.5px; text-align: center; }
      .codex-plus-task-empty svg { width: 30px; height: 30px; margin-bottom: 4px; opacity: .6; }
      .codex-plus-task-empty strong { color: var(--codex-plus-text-secondary); font-size: 13px; font-weight: 550; }
      /* 中栏：任务列表。 */
      .codex-plus-task-list-pane { display: flex; flex: 1; min-width: 280px; min-height: 0; flex-direction: column; background: var(--codex-plus-task-page-bg); }
      .codex-plus-task-list-pane .codex-plus-remote-banner { margin: 8px 12px 0; }
      .codex-plus-task-main { display: flex; flex: 1; min-height: 0; flex-direction: column; overflow-y: auto; padding: 8px 8px 16px; scrollbar-width: thin; }
      .codex-plus-task-quick-add { display: flex; flex: none; align-items: center; gap: 10px; height: 34px; box-sizing: border-box; margin-bottom: 4px; padding: 0 10px; border: 1px solid transparent; border-radius: 8px; color: var(--codex-plus-text-tertiary); cursor: text; transition: background-color .12s, border-color .12s; }
      .codex-plus-task-quick-add:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-task-quick-add:focus-within { border-color: var(--codex-plus-task-accent); background: transparent; }
      .codex-plus-task-quick-add svg { width: 14px; height: 14px; }
      .codex-plus-task-quick-add input { flex: 1; min-width: 0; padding: 0; border: 0; outline: 0; background: transparent; color: var(--codex-plus-text); font: inherit; }
      .codex-plus-task-group { display: flex; flex: none; flex-direction: column; gap: 1px; }
      .codex-plus-task-group + .codex-plus-task-group { margin-top: 10px; }
      .codex-plus-task-group-head { position: sticky; top: -8px; z-index: 1; display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 10px; background: var(--codex-plus-task-page-bg); color: var(--codex-plus-text-secondary); font-size: 12px; font-weight: 600; }
      .codex-plus-task-row { display: grid; flex: none; width: 100%; grid-template-columns: 12px minmax(0, 1fr) auto; align-items: center; gap: 3px 10px; padding: 8px 10px 9px; border: 0; border-radius: 8px; background: transparent; color: var(--codex-plus-text); font: inherit; text-align: left; cursor: default; }
      .codex-plus-task-row:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-task-row:focus-visible { outline: none; }
      .codex-plus-task-row[data-selected="true"] { background: var(--codex-plus-task-selected); }
      .codex-plus-task-row[data-dragging="true"] { opacity: .4; }
      .codex-plus-task-row-title { overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-task-row-time { color: var(--codex-plus-text-tertiary); font-size: 11.5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .codex-plus-task-row-meta { display: flex; grid-column: 2 / 4; align-items: center; gap: 10px; min-width: 0; overflow: hidden; color: var(--codex-plus-text-tertiary); font-size: 11.5px; white-space: nowrap; }
      .codex-plus-task-row-excerpt { grid-column: 2 / 4; overflow: hidden; color: var(--codex-plus-text-tertiary); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-task-row[data-status="done"] .codex-plus-task-row-title { color: var(--codex-plus-text-secondary); }
      .codex-plus-task-row[data-status="cancelled"] .codex-plus-task-row-title { color: var(--codex-plus-text-tertiary); text-decoration: line-through; }
      .codex-plus-task-meta-item { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
      .codex-plus-task-meta-item > span { overflow: hidden; text-overflow: ellipsis; }
      .codex-plus-task-meta-item svg { width: 12px; height: 12px; }
      .codex-plus-task-meta-item[data-complete="true"] { color: var(--codex-plus-success); }
      .codex-plus-task-meta-item[data-tone="running"] { color: var(--codex-plus-task-accent); }
      .codex-plus-task-meta-item i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: codex-plus-task-pulse 1.4s ease-in-out infinite; }
      @keyframes codex-plus-task-pulse { 50% { opacity: .3; } }
      .codex-plus-task-more { align-self: center; margin-top: 8px; }
      /* 右栏：详情。 */
      .codex-plus-task-detail { display: flex; flex: none; flex-direction: column; width: clamp(300px, 36%, 440px); min-height: 0; border-left: 1px solid var(--codex-plus-task-line); background: var(--codex-plus-task-page-bg); }
      .codex-plus-task-detail .codex-plus-task-pane-bar { gap: 2px; padding: 0 8px 0 18px; }
      .codex-plus-task-detail .codex-plus-task-pane-bar code { font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-task-detail-body { display: flex; flex: 1; min-height: 0; flex-direction: column; gap: 16px; overflow-y: auto; padding: 16px 18px 20px; scrollbar-width: thin; }
      .codex-plus-task-title-input { display: block; box-sizing: border-box; width: calc(100% + 12px); min-height: 34px; margin: 0 -6px -6px; padding: 4px 6px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--codex-plus-text); font: inherit; font-size: 18px; font-weight: 600; line-height: 1.4; overflow: hidden; resize: none; field-sizing: content; }
      .codex-plus-task-title-input:hover { border-color: var(--codex-plus-task-line); }
      .codex-plus-task-title-input:focus { border-color: var(--codex-plus-task-accent); outline: none; }
      .codex-plus-task-props { display: grid; grid-template-columns: 44px minmax(0, 1fr); align-items: center; gap: 4px 12px; }
      .codex-plus-task-prop-label { color: var(--codex-plus-text-tertiary); font-size: 12px; }
      .codex-plus-task-prop-value { position: relative; display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 28px; }
      .codex-plus-task-prop-note { gap: 6px; color: var(--codex-plus-text-tertiary); font-size: 12px; white-space: nowrap; }
      .codex-plus-task-select { display: inline-flex; max-width: calc(100% + 8px); min-width: 0; align-items: center; gap: 7px; height: 28px; margin-left: -8px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--codex-plus-text); font: inherit; font-size: 12.5px; cursor: pointer; }
      .codex-plus-task-select:is(:hover, [aria-expanded="true"]) { background: var(--codex-plus-bg-hover); }
      .codex-plus-task-select:focus-visible { outline: 2px solid var(--codex-plus-task-accent); outline-offset: 0; }
      .codex-plus-task-select svg { width: 13px; height: 13px; color: var(--codex-plus-text-tertiary); }
      .codex-plus-task-menu { position: absolute; top: calc(100% + 4px); left: -8px; z-index: 5; display: flex; flex-direction: column; width: 280px; padding: 4px; border: 1px solid var(--codex-plus-task-line-strong); border-radius: 9px; background: var(--codex-plus-bg-elevated); box-shadow: 0 12px 32px rgba(0,0,0,.28), 0 2px 6px rgba(0,0,0,.14); }
      .codex-plus-task-menu button { display: grid; grid-template-columns: 12px auto minmax(0, 1fr); align-items: center; gap: 8px; height: 30px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--codex-plus-text); font: inherit; font-size: 12.5px; text-align: left; cursor: pointer; }
      .codex-plus-task-menu button:is(:hover, :focus-visible) { background: var(--codex-plus-bg-hover); outline: none; }
      .codex-plus-task-menu button[aria-checked="true"] { background: var(--codex-plus-task-selected); font-weight: 550; }
      .codex-plus-task-menu-hint { overflow: hidden; color: var(--codex-plus-text-tertiary); font-size: 11.5px; font-weight: 400; text-align: right; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-task-menu svg { width: 13px; height: 13px; color: var(--codex-plus-text-secondary); }
      .codex-plus-task-project-menu { width: min(360px, calc(100vw - 80px)); max-height: 320px; overflow-y: auto; }
      .codex-plus-task-menu-separator { flex: none; height: 1px; margin: 4px 6px; background: var(--codex-plus-task-line); }
      .codex-plus-task-menu-empty { padding: 8px; color: var(--codex-plus-text-tertiary); font-size: 12px; }
      .codex-plus-task-select > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-task-select > svg:first-child { color: var(--codex-plus-text-secondary); }
      .codex-plus-task-placeholder { color: var(--codex-plus-text-tertiary); }
      .codex-plus-task-primary { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; box-sizing: border-box; padding: 0 12px; border: 0; border-radius: 7px; background: var(--codex-plus-task-accent); color: #fff; font: inherit; font-size: 12.5px; font-weight: 550; white-space: nowrap; cursor: pointer; transition: filter .12s; }
      .codex-plus-task-primary:hover { filter: brightness(1.1); }
      .codex-plus-task-primary:focus-visible { outline: 2px solid var(--codex-plus-task-accent); outline-offset: 2px; }
      .codex-plus-task-primary:disabled { opacity: .5; cursor: default; }
      .codex-plus-task-primary svg { width: 11px; height: 11px; fill: currentColor; }
      .codex-plus-task-start { display: flex; flex-direction: column; gap: 6px; }
      .codex-plus-task-start-hint { color: var(--codex-plus-text-tertiary); font-size: 11.5px; line-height: 16px; }
      .codex-plus-task-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: -10px; padding-top: 14px; border-top: 1px solid var(--codex-plus-task-line); color: var(--codex-plus-text-secondary); font-size: 12px; font-weight: 550; }
      .codex-plus-task-section-head > :nth-child(2) { color: var(--codex-plus-text-tertiary); font-weight: 400; font-variant-numeric: tabular-nums; }
      .codex-plus-task-body-input { display: block; flex: none; box-sizing: border-box; width: calc(100% + 16px); min-height: 160px; margin: 0 -8px; padding: 8px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--codex-plus-text); font: inherit; font-size: 13px; line-height: 1.65; resize: none; field-sizing: content; }
      .codex-plus-task-body-input:hover { border-color: var(--codex-plus-task-line); }
      .codex-plus-task-body-input:focus { border-color: var(--codex-plus-task-accent); outline: none; }
      .codex-plus-task-runs { display: flex; flex: none; flex-direction: column; overflow: hidden; border: 1px solid var(--codex-plus-task-line); border-radius: 8px; }
      .codex-plus-task-run { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 4px 8px; padding: 8px 10px; border: 0; border-bottom: 1px solid var(--codex-plus-task-line); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .codex-plus-task-run:last-child { border-bottom: 0; }
      .codex-plus-task-run:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-task-run-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-task-run-time { color: var(--codex-plus-text-tertiary); font-size: 11.5px; white-space: nowrap; }
      .codex-plus-task-run-last { display: -webkit-box; grid-column: 1 / -1; overflow: hidden; color: var(--codex-plus-text-secondary); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
      .codex-plus-task-run-badge { display: inline-flex; flex: none; align-items: center; height: 20px; box-sizing: border-box; padding: 0 7px; border-radius: 5px; background: var(--codex-plus-bg-hover); color: var(--codex-plus-text-secondary); font-size: 11px; white-space: nowrap; }
      .codex-plus-task-run-badge[data-tone="running"] { background: color-mix(in srgb, var(--codex-plus-task-accent) 15%, transparent); color: var(--codex-plus-task-accent); }
      .codex-plus-task-run-badge[data-tone="done"] { background: color-mix(in srgb, var(--codex-plus-success) 13%, transparent); color: var(--codex-plus-success); }
      .codex-plus-task-run-badge[data-tone="warn"] { background: color-mix(in srgb, var(--codex-plus-warning) 13%, transparent); color: var(--codex-plus-warning); }
      /* 底部状态栏横跨三栏。 */
      .codex-plus-task-status { display: flex; flex: none; align-items: center; gap: 16px; height: 26px; padding: 0 14px; border-top: 1px solid var(--codex-plus-task-line); background: var(--codex-plus-nav-bg, var(--codex-plus-task-sidebar-bg)); color: var(--codex-plus-text-tertiary); font-size: 11.5px; font-variant-numeric: tabular-nums; }
      .codex-plus-task-status [data-tone="warn"] { color: var(--codex-plus-warning); }
      .codex-plus-task-status [data-tone="danger"] { color: var(--codex-plus-danger); }
      .codex-plus-task-dir { min-width: 0; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      @container codex-task-page (max-width: 820px) {
        .codex-plus-task-sidebar { width: 52px; padding: 14px 6px; }
        .codex-plus-task-sidebar :is(.codex-plus-task-sidebar-title, .codex-plus-task-sidebar-section, .codex-plus-task-sidebar-tip, .codex-plus-task-nav-label, .codex-plus-task-nav-count) { display: none; }
        .codex-plus-task-nav { justify-content: center; }
      }

      /* ── 远程连接双栏控制台（46-remote-connections-page.js）── */
      .codex-plus-ssh-threshold-controls { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .codex-plus-ssh-limit-input { width: 58px; height: 28px; padding: 0 8px; text-align: center; font-size: 12px; }
      .codex-plus-ssh-workbench-shell {
        border: 1px solid var(--codex-plus-settings-card-border);
        border-radius: var(--codex-plus-card-radius);
        background: var(--codex-plus-settings-card-bg);
        overflow: hidden;
      }
      .codex-plus-ssh-top-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 12px 16px;
        border-bottom: 1px solid var(--codex-plus-border-subtle);
      }
      .codex-plus-ssh-summary-badges,
      .codex-plus-ssh-inline-actions,
      .codex-plus-ssh-chips { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .codex-plus-ssh-badge {
        display: inline-flex;
        align-items: center;
        height: 22px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid var(--codex-plus-border);
        background: var(--codex-plus-button-bg);
        color: var(--codex-plus-text-secondary);
        font-size: 12px;
        line-height: 1;
        white-space: nowrap;
      }
      .codex-plus-ssh-badge[data-tone="ok"] {
        border-color: color-mix(in srgb, var(--codex-plus-success) 38%, transparent);
        background: color-mix(in srgb, var(--codex-plus-success) 12%, transparent);
        color: var(--codex-plus-success);
      }
      .codex-plus-ssh-badge[data-tone="warn"] {
        border-color: color-mix(in srgb, var(--codex-plus-warning) 40%, transparent);
        background: color-mix(in srgb, var(--codex-plus-warning) 12%, transparent);
        color: var(--codex-plus-warning);
      }
      .codex-plus-ssh-primary-btn,
      .codex-plus-ssh-danger-btn {
        min-height: 32px;
        padding: 5px 12px;
        border-radius: var(--border-radius-lg, 8px);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
      }
      .codex-plus-ssh-primary-btn {
        border: 1px solid var(--codex-plus-switch-on);
        background: var(--codex-plus-switch-on);
        color: #fff;
      }
      .codex-plus-ssh-primary-btn:hover:not(:disabled) { filter: brightness(1.08); }
      .codex-plus-ssh-danger-btn {
        border: 1px solid color-mix(in srgb, var(--codex-plus-danger) 55%, transparent);
        background: color-mix(in srgb, var(--codex-plus-danger) 12%, transparent);
        color: var(--codex-plus-danger);
      }
      .codex-plus-ssh-danger-btn:hover:not(:disabled) {
        background: var(--codex-plus-danger);
        color: #fff;
      }
      .codex-plus-ssh-primary-btn:disabled,
      .codex-plus-ssh-danger-btn:disabled { opacity: .45; cursor: not-allowed; }
      .codex-plus-action-button.is-active {
        border-color: var(--codex-plus-switch-on);
        background: color-mix(in srgb, var(--codex-plus-switch-on) 12%, transparent);
        color: var(--codex-plus-text);
      }
      .codex-plus-ssh-batch-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 16px;
        border-bottom: 1px solid var(--codex-plus-border-subtle);
        background: color-mix(in srgb, var(--codex-plus-switch-on) 8%, transparent);
        font-size: 13px;
      }
      .codex-plus-ssh-split {
        display: grid;
        grid-template-columns: 268px minmax(0, 1fr);
        min-height: 460px;
      }
      .codex-plus-ssh-master {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        border-right: 1px solid var(--codex-plus-border-subtle);
        background: color-mix(in srgb, var(--codex-plus-bg-secondary) 45%, transparent);
        min-width: 0;
      }
      .codex-plus-ssh-input {
        width: 100%;
        box-sizing: border-box;
        height: 32px;
        padding: 0 10px;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        background: var(--codex-plus-bg-primary);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 13px;
      }
      .codex-plus-ssh-input.is-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
      .codex-plus-ssh-input:focus { border-color: var(--codex-plus-switch-on); outline: none; }
      .codex-plus-ssh-filter-strip { display: flex; gap: 4px; flex-wrap: wrap; }
      .codex-plus-ssh-chip {
        height: 26px;
        padding: 0 9px;
        border: 1px solid var(--codex-plus-border);
        border-radius: 7px;
        background: transparent;
        color: var(--codex-plus-text-secondary);
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .codex-plus-ssh-chip:hover { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); }
      .codex-plus-ssh-chip.is-active {
        border-color: var(--codex-plus-switch-on);
        background: color-mix(in srgb, var(--codex-plus-switch-on) 14%, transparent);
        color: var(--codex-plus-text);
        font-weight: 500;
      }
      .codex-plus-ssh-host-list { display: flex; flex-direction: column; gap: 6px; overflow-y: auto; max-height: 540px; }
      .codex-plus-ssh-host-item {
        padding: 9px 10px;
        border: 1px solid transparent;
        border-radius: 10px;
        cursor: pointer;
        transition: background .12s, border-color .12s;
      }
      .codex-plus-ssh-host-item:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-ssh-host-item.is-selected {
        border-color: color-mix(in srgb, var(--codex-plus-switch-on) 50%, transparent);
        background: var(--codex-plus-bg-primary);
      }
      .codex-plus-ssh-host-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .codex-plus-ssh-host-title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .codex-plus-ssh-host-name { font-size: 13px; font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-ssh-host-tag { font-size: 12px; color: var(--codex-plus-text-secondary); flex-shrink: 0; }
      .codex-plus-ssh-host-sub { margin-top: 4px; font-size: 12px; color: var(--codex-plus-text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-ssh-mini-gpu { margin-top: 6px; display: flex; flex-direction: column; gap: 4px; }
      .codex-plus-ssh-mini-gpu-row { display: flex; justify-content: space-between; font-size: 12px; color: var(--codex-plus-text-secondary); font-variant-numeric: tabular-nums; }
      .codex-plus-ssh-dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; background: var(--codex-plus-text-tertiary); }
      .codex-plus-ssh-dot[data-tone="ok"] { background: var(--codex-plus-success); }
      .codex-plus-ssh-dot[data-tone="warn"] { background: var(--codex-plus-warning); }
      .codex-plus-ssh-bar { height: 6px; border-radius: 999px; background: var(--codex-plus-bg-hover); overflow: hidden; }
      .codex-plus-ssh-bar > span { display: block; height: 100%; border-radius: 999px; background: var(--codex-plus-success); }
      .codex-plus-ssh-bar > span[data-tone="warn"] { background: var(--codex-plus-warning); }
      .codex-plus-ssh-bar > span[data-tone="danger"] { background: var(--codex-plus-danger); }
      .codex-plus-ssh-detail { padding: 16px 18px; min-width: 0; display: flex; flex-direction: column; gap: 14px; }
      .codex-plus-ssh-detail-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .codex-plus-ssh-detail-id { min-width: 0; }
      .codex-plus-ssh-detail-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .codex-plus-ssh-detail-title-row h3 { margin: 0; font-size: 16px; font-weight: 600; }
      .codex-plus-ssh-detail-sub { margin-top: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--codex-plus-text-secondary); overflow-wrap: anywhere; }
      .codex-plus-ssh-autoconnect-pill {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        height: 32px;
        padding: 0 10px;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--border-radius-lg, 8px);
        background: var(--codex-plus-bg-secondary);
        font-size: 12px;
      }
      .codex-plus-ssh-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--codex-plus-border-subtle); padding-bottom: 8px; }
      .codex-plus-ssh-tab {
        height: 30px;
        padding: 0 12px;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--codex-plus-text-secondary);
        font: inherit;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
      }
      .codex-plus-ssh-tab:hover { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); }
      .codex-plus-ssh-tab.is-active { background: var(--codex-plus-bg-selected); color: var(--codex-plus-text); }
      .codex-plus-ssh-tab-body { display: flex; flex-direction: column; gap: 12px; }
      .codex-plus-ssh-panel-card {
        border: 1px solid var(--codex-plus-border-subtle);
        border-radius: 12px;
        background: var(--codex-plus-bg-primary);
        padding: 14px;
      }
      .codex-plus-ssh-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; font-size: 13px; font-weight: 550; }
      .codex-plus-ssh-subnote { margin-top: 2px; font-size: 12px; font-weight: 400; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
      .codex-plus-ssh-metric-card {
        border: 1px solid var(--codex-plus-border-subtle);
        border-radius: 10px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        background: var(--codex-plus-bg-secondary);
      }
      .codex-plus-ssh-metric-head { display: flex; justify-content: space-between; font-size: 12px; font-variant-numeric: tabular-nums; }
      .codex-plus-ssh-metric-foot { font-size: 12px; color: var(--codex-plus-text-secondary); font-variant-numeric: tabular-nums; }
      .codex-plus-ssh-kv-list { padding: 0 14px; }
      .codex-plus-ssh-kv-row {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 8px;
        padding: 10px 0;
        border-top: 1px solid var(--codex-plus-border-subtle);
        font-size: 12.5px;
      }
      .codex-plus-ssh-kv-row:first-child { border-top: 0; }
      .codex-plus-ssh-kv-row > span:first-child { color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-kv-row code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-wrap: anywhere; }
      .codex-plus-ssh-banner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid color-mix(in srgb, var(--codex-plus-warning) 40%, transparent);
        background: color-mix(in srgb, var(--codex-plus-warning) 10%, transparent);
        font-size: 12.5px;
      }
      .codex-plus-ssh-banner-actions { display: flex; gap: 8px; flex-wrap: wrap; }
      .codex-plus-ssh-muted-box { padding: 18px 12px; text-align: center; font-size: 12.5px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-toolbar-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
      .codex-plus-ssh-skill-list { padding: 0 14px; }
      .codex-plus-ssh-skill-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 0;
        border-top: 1px solid var(--codex-plus-border-subtle);
        cursor: pointer;
      }
      .codex-plus-ssh-skill-row:first-child { border-top: 0; }
      .codex-plus-ssh-skill-row.is-muted { opacity: .68; cursor: default; }
      .codex-plus-ssh-skill-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12.5px; }
      .codex-plus-ssh-skill-desc { margin-top: 2px; font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-noop { font-size: 12px; color: var(--codex-plus-text-tertiary); white-space: nowrap; }
      .codex-plus-ssh-check {
        appearance: none;
        -webkit-appearance: none;
        display: inline-grid;
        place-content: center;
        width: 16px;
        height: 16px;
        margin: 0;
        border: 1.5px solid var(--codex-plus-border);
        border-radius: 4px;
        background: var(--codex-plus-bg-primary);
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color .12s, border-color .12s;
      }
      .codex-plus-ssh-check:hover:not(:disabled) { border-color: var(--codex-plus-switch-on); }
      .codex-plus-ssh-check:checked {
        border-color: var(--codex-plus-switch-on);
        background: var(--codex-plus-switch-on);
      }
      .codex-plus-ssh-check:checked::after {
        content: "";
        width: 9px;
        height: 5px;
        border-left: 2px solid #fff;
        border-bottom: 2px solid #fff;
        transform: rotate(-45deg) translate(1px, -1px);
      }
      .codex-plus-ssh-check:disabled { opacity: .45; cursor: not-allowed; }
      .codex-plus-ssh-footnote { margin: 0; font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-diag-steps { display: flex; flex-direction: column; gap: 8px; }
      .codex-plus-ssh-diag-step {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 12px;
        border: 1px solid var(--codex-plus-border-subtle);
        border-radius: 10px;
        background: var(--codex-plus-bg-secondary);
      }
      .codex-plus-ssh-diag-icon {
        width: 22px;
        height: 22px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        font-weight: 600;
        flex-shrink: 0;
        background: var(--codex-plus-bg-hover);
        color: var(--codex-plus-text-secondary);
      }
      .codex-plus-ssh-diag-icon[data-tone="ok"] { background: color-mix(in srgb, var(--codex-plus-success) 16%, transparent); color: var(--codex-plus-success); }
      .codex-plus-ssh-diag-icon[data-tone="warn"] { background: color-mix(in srgb, var(--codex-plus-warning) 16%, transparent); color: var(--codex-plus-warning); }
      .codex-plus-ssh-diag-icon[data-tone="error"] { background: color-mix(in srgb, var(--codex-plus-danger) 16%, transparent); color: var(--codex-plus-danger); }
      .codex-plus-ssh-diag-content { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
      .codex-plus-ssh-diag-title { font-size: 13px; font-weight: 550; }
      .codex-plus-ssh-diag-summary { font-weight: 400; color: var(--codex-plus-text-secondary); margin-left: 6px; }
      .codex-plus-ssh-diag-detail { font-size: 12px; color: var(--codex-plus-text-secondary); overflow-wrap: anywhere; }
      .codex-plus-ssh-diag-fix { margin-top: 4px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .codex-plus-ssh-diag-fix code {
        padding: 4px 8px;
        border-radius: 6px;
        background: var(--codex-plus-bg-primary);
        border: 1px solid var(--codex-plus-border-subtle);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
        overflow-wrap: anywhere;
      }
      .codex-plus-ssh-danger-card {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        border-color: color-mix(in srgb, var(--codex-plus-danger) 30%, transparent);
      }
      .codex-plus-ssh-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147482100;
        background: rgba(0, 0, 0, .42);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .codex-plus-ssh-modal {
        width: min(560px, 100%);
        max-height: 84vh;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--codex-plus-border);
        border-radius: 14px;
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        box-shadow: 0 18px 48px rgba(0, 0, 0, .28);
        overflow: hidden;
      }
      .codex-plus-ssh-modal-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding: 16px 18px 12px;
        border-bottom: 1px solid var(--codex-plus-border-subtle);
      }
      .codex-plus-ssh-modal-head h3 { margin: 0; font-size: 15px; font-weight: 600; }
      .codex-plus-ssh-modal-head p { margin: 4px 0 0; font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-modal-body { padding: 14px 18px; overflow-y: auto; display: flex; flex-direction: column; gap: 12px; }
      .codex-plus-ssh-modal-foot {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 10px;
        padding: 12px 18px;
        border-top: 1px solid var(--codex-plus-border-subtle);
      }
      .codex-plus-ssh-field { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
      .codex-plus-ssh-checkbox-line { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; cursor: pointer; }
      .codex-plus-ssh-plan-card {
        border: 1px solid var(--codex-plus-border-subtle);
        border-radius: 10px;
        background: var(--codex-plus-bg-secondary);
        padding: 10px 12px;
        font-size: 12px;
      }
      .codex-plus-ssh-plan-card ul { margin: 6px 0 0; padding-left: 16px; display: flex; flex-direction: column; gap: 4px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-plan-card code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; overflow-wrap: anywhere; }
      @container codex-plus-settings (max-width: 760px) {
        .codex-plus-ssh-split { grid-template-columns: 1fr; }
        .codex-plus-ssh-master { border-right: 0; border-bottom: 1px solid var(--codex-plus-border-subtle); }
        .codex-plus-ssh-form-grid { grid-template-columns: 1fr; }
      }

      /* ── Codex 左侧栏环境切换器（84-sidebar-env-filter.js）── */
      [data-codex-plus-env-hidden="true"] { display: none !important; }
      [data-codex-plus-env-badge]::after {
        content: attr(data-codex-plus-env-badge);
        display: inline-flex;
        align-items: center;
        max-width: 112px;
        margin-left: 6px;
        padding: 0 6px;
        height: 17px;
        border-radius: 999px;
        border: 1px solid var(--codex-plus-border-subtle);
        background: var(--codex-plus-bg-secondary);
        color: var(--codex-plus-text-secondary);
        font-size: 11px;
        font-weight: 400;
        line-height: 1;
        vertical-align: middle;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .codex-plus-env-root {
        position: relative;
        margin-top: 4px;
        font-family: inherit;
        color: var(--codex-plus-text);
      }
      .codex-plus-env-trigger-row {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .codex-plus-env-trigger {
        flex: 1 1 auto;
        min-width: 0;
        height: 30px;
        padding: 0 9px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        border: 1px solid var(--codex-plus-settings-card-border, var(--codex-plus-border));
        border-radius: var(--codex-plus-control-radius, 8px);
        background: var(--codex-plus-settings-card-bg, var(--codex-plus-bg-secondary));
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 12.5px;
        cursor: pointer;
        transition: background-color .12s, border-color .12s;
      }
      .codex-plus-env-trigger:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-env-trigger[data-filtered="true"] {
        border-color: color-mix(in srgb, var(--codex-plus-switch-on) 55%, transparent);
        background: color-mix(in srgb, var(--codex-plus-switch-on) 10%, var(--codex-plus-bg-secondary));
      }
      .codex-plus-env-trigger-left {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .codex-plus-env-trigger-left svg { flex-shrink: 0; color: var(--codex-plus-text-secondary); }
      .codex-plus-env-trigger[data-filtered="true"] .codex-plus-env-trigger-left svg { color: var(--codex-plus-switch-on); }
      .codex-plus-env-trigger-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: 500;
      }
      .codex-plus-env-caret { flex-shrink: 0; color: var(--codex-plus-text-secondary); }
      .codex-plus-env-reset {
        flex: 0 0 28px;
        height: 30px;
        border: 1px solid var(--codex-plus-border);
        border-radius: var(--codex-plus-control-radius, 8px);
        background: var(--codex-plus-bg-secondary);
        color: var(--codex-plus-text-secondary);
        font-size: 15px;
        line-height: 1;
        cursor: pointer;
      }
      .codex-plus-env-reset:hover { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); }
      .codex-plus-env-empty-bar {
        margin-top: 6px;
        padding: 5px 8px;
        border-radius: 8px;
        border: 1px solid var(--codex-plus-border-subtle);
        background: var(--codex-plus-bg-secondary);
        color: var(--codex-plus-text-secondary);
        font-size: 12px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
      }
      .codex-plus-env-inline-link {
        border: 0;
        background: transparent;
        color: var(--codex-plus-switch-on);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        padding: 0;
        flex-shrink: 0;
      }
      .codex-plus-env-inline-link:hover { text-decoration: underline; }
      .codex-plus-env-menu {
        position: absolute;
        left: 0;
        right: 0;
        top: calc(100% + 4px);
        z-index: 40;
        padding: 5px;
        border: 1px solid var(--codex-plus-border);
        border-radius: 12px;
        background: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
        box-shadow: 0 12px 32px rgba(0, 0, 0, .22);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .codex-plus-env-option,
      .codex-plus-env-more-btn,
      .codex-plus-env-footer-btn {
        width: 100%;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 12.5px;
        cursor: pointer;
      }
      .codex-plus-env-option {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        text-align: left;
      }
      .codex-plus-env-option:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-env-option[data-active="true"] {
        background: var(--codex-plus-bg-selected);
        font-weight: 550;
      }
      .codex-plus-env-opt-left {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .codex-plus-env-opt-left svg { flex-shrink: 0; color: var(--codex-plus-text-secondary); }
      .codex-plus-env-opt-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .codex-plus-env-opt-count {
        flex-shrink: 0;
        font-size: 11.5px;
        color: var(--codex-plus-text-secondary);
        font-variant-numeric: tabular-nums;
      }
      .codex-plus-env-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        flex-shrink: 0;
        background: var(--codex-plus-text-tertiary);
      }
      .codex-plus-env-dot[data-online="true"] { background: var(--codex-plus-success); }
      .codex-plus-env-sep { height: 1px; margin: 4px 4px; background: var(--codex-plus-border-subtle); }
      .codex-plus-env-menu-heading {
        padding: 2px 8px 3px;
        font-size: 11.5px;
        color: var(--codex-plus-text-secondary);
      }
      .codex-plus-env-search {
        width: 100%;
        box-sizing: border-box;
        height: 28px;
        margin: 2px 0 4px;
        padding: 0 8px;
        border: 1px solid var(--codex-plus-border);
        border-radius: 7px;
        background: var(--codex-plus-bg-primary);
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 12px;
      }
      .codex-plus-env-search:focus { border-color: var(--codex-plus-switch-on); outline: none; }
      .codex-plus-env-host-scroll {
        max-height: 230px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 1px;
      }
      .codex-plus-env-menu-empty { padding: 8px; text-align: center; font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-env-more-btn,
      .codex-plus-env-footer-btn {
        padding: 6px 8px;
        text-align: center;
        font-size: 12px;
        color: var(--codex-plus-text-secondary);
      }
      .codex-plus-env-more-btn:hover,
      .codex-plus-env-footer-btn:hover { background: var(--codex-plus-bg-hover); color: var(--codex-plus-text); }

      /* 原生下拉的弹出层不跟主题：深色下选项是浅色字配白底，没选中的项几乎看不见。
         选项显式用 Codex 下拉菜单的底色与正文色。 */
      :is(.${codexPlusPageClass}, .codex-plus-modal-overlay) select option {
        background-color: var(--codex-plus-bg-elevated);
        color: var(--codex-plus-text);
      }


    `;
      // 32 位 FNV-1a，只用来区分样式表内容。
      let hash = 0x811c9dc5;
      for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
      }
      installStyle.sheet = { text, version: `${codexDeleteStyleVersion}-${(hash >>> 0).toString(36)}` };
    }
    const { text, version } = installStyle.sheet;
    const existingStyle = document.getElementById(styleId);
    if (existingStyle?.dataset.codexDeleteStyleVersion === version) return;
    existingStyle?.remove();
    const style = document.createElement("style");
    style.id = styleId;
    style.dataset.codexDeleteStyleVersion = version;
    style.textContent = text;
    document.documentElement.appendChild(style);
  }

  function syncCodexPlusPagePopupStyle(open) {
    const id = `${styleId}-page-popups`;
    const existing = document.getElementById(id);
    if (!codexPlusIsWindowsPlatform || !open) {
      existing?.remove();
      return;
    }
    if (existing) return;
    // Windows 仅在管理页打开时提升原生弹层的直接定位容器。即使根条件不命中，
    // 常驻的 :has() 仍会增加聊天 DOM 变化时的样式失效开销。
    const style = document.createElement("style");
    style.id = id;
    style.setAttribute("data-codex-plus-ext", "page-popup-style");
    style.textContent = `
      html[data-codex-plus-page-open] div:has(> [data-radix-popper-content-wrapper], > [role="tooltip"], > [role="menu"]):not(.${codexPlusPageClass} *) {
        z-index: 2147483645 !important;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function defaultCodexPlusSettings() {
    // capacityAutoRetry* 必须写成字面量：多个测试把 defaultCodexPlusSettings
    // 切片到不带 prelude 的沙箱里执行，
    // 引用 prelude 常量会直接 ReferenceError。与 00-prelude.js 里
    // capacityAutoRetryDefaultMaxAttempts / capacityAutoRetryDefaultIntervalSeconds 的一致性
    // 由 capacity-auto-retry.test.ts 的防漂移用例守住。
    return { sideChatSave: true, sessionDelete: true, sessionDeleteSkipConfirm: false, markdownExport: true, threadIdBadge: false, conversationView: false, conversationViewMaxWidth: conversationViewDefaultWidth, threadScrollRestore: true, nativeMenuPlacement: true, turnRewind: false, capacityAutoRetry: false, capacityAutoRetryMaxAttempts: 15, capacityAutoRetryIntervalSeconds: 0 };
  }

  const codexPlusBackendSettingMap = {
    sessionDelete: "codexAppSessionDelete",
    sessionDeleteSkipConfirm: "codexAppSessionDeleteSkipConfirm",
    sideChatSave: "codexAppSideChatSave",
    markdownExport: "codexAppMarkdownExport",
    threadIdBadge: "codexAppThreadIdBadge",
    conversationView: "codexAppConversationView",
    threadScrollRestore: "codexAppThreadScrollRestore",
    nativeMenuPlacement: "codexAppNativeMenuPlacement",
    capacityAutoRetry: "codexAppCapacityAutoRetry",
    turnRewind: "codexAppTurnRewind",
  };
  const codexPlusBackendMappedSettings = new Set(Object.keys(codexPlusBackendSettingMap));

  function backendCodexPlusSettings() {
    const settings = {};
    Object.entries(codexPlusBackendSettingMap).forEach(([localKey, backendKey]) => {
      const value = codexPlusBackendSettings[backendKey];
      if (typeof value === "boolean" || typeof value === "string" || (value && typeof value === "object" && !Array.isArray(value))) {
        settings[localKey] = value;
      }
    });
    return settings;
  }

  /**
   * 功能侧读到的设置：设置项开着、且对应的内置拓展在用（没停用、没被顶替）才算开。
   * 设置页的开关要显示 / 切换用户自己存的值，传 { ignoreBuiltins: true }。
   * 映射写在函数里：多个测试把本函数单独切片到沙箱里执行。
   */
  function codexPlusSettings(options) {
    const withBuiltins = (settings) => {
      const inactive = globalThis.__codexPlusBuiltinInactive;
      if (options?.ignoreBuiltins || !inactive?.size) return settings;
      const builtinSettings = {
        sessionDelete: "session-delete",
        markdownExport: "markdown-export",
        threadIdBadge: "thread-id-badge",
        threadScrollRestore: "thread-scroll-restore",
        conversationView: "conversation-view",
      };
      Object.entries(builtinSettings).forEach(([key, id]) => {
        if (inactive.has(id)) settings[key] = false;
      });
      return settings;
    };
    if (codexPlusBackendSettings.enhancementsEnabled === false) {
      return {
        sessionDelete: false,
        sessionDeleteSkipConfirm: false,
        markdownExport: false,
        sideChatSave: false,
        threadIdBadge: false,
        conversationView: false,
        conversationViewMaxWidth: conversationViewDefaultWidth,
        threadScrollRestore: false,
        nativeMenuPlacement: false,
        capacityAutoRetry: false,
        turnRewind: false,
        capacityAutoRetryMaxAttempts: 15,
        capacityAutoRetryIntervalSeconds: 0,
      };
    }
    try {
      const settings = { ...defaultCodexPlusSettings(), ...JSON.parse(localStorage.getItem(codexPlusSettingsKey) || "{}"), ...backendCodexPlusSettings() };
      delete settings.customLayout;
      delete settings.serviceTierControls;
      return withBuiltins(settings);
    } catch {
      const settings = { ...defaultCodexPlusSettings(), ...backendCodexPlusSettings() };
      return withBuiltins(settings);
    }
  }

  function setCodexPlusSetting(key, value) {
    const backendKey = codexPlusBackendSettingMap[key];
    if (backendKey) {
      // 跟着开关走的功能由各自的内置拓展订阅 setBackendSetting 发的 settings/changed，这里不点名。
      void setBackendSetting(backendKey, value).catch(() => {
        void loadBackendSettings();
      });
      return;
    }
    let stored = {};
    try {
      stored = JSON.parse(localStorage.getItem(codexPlusSettingsKey) || "{}");
    } catch {
      stored = {};
    }
    const next = { ...stored, [key]: value };
    localStorage.setItem(codexPlusSettingsKey, JSON.stringify(next));
    if (typeof emitCodexPlusSettingsChanged === "function") emitCodexPlusSettingsChanged(key, value, true);
    renderCodexPlusMenu();
    scan();
  }

  /** 滚动位置恢复关掉时（设置关、或内置拓展停用）撤掉排着的保存 / 恢复定时器，作废进行中的轮次。 */
  function stopThreadScrollRestore() {
    if (window.__codexThreadScrollRuntime?.activeScroller) bindThreadScrollListener(null);
    clearTimeout(window.__codexThreadScrollSaveTimer);
    window.__codexThreadScrollSaveTimer = null;
    window.__codexThreadScrollRestoreRevision = (window.__codexThreadScrollRestoreRevision || 0) + 1;
    window.__codexThreadScrollSyncRevision = (window.__codexThreadScrollSyncRevision || 0) + 1;
    (window.__codexThreadScrollRestoreTimers || []).forEach((timer) => clearTimeout(timer));
    window.__codexThreadScrollRestoreTimers = [];
    (window.__codexThreadScrollSyncTimers || []).forEach((timer) => clearTimeout(timer));
    window.__codexThreadScrollSyncTimers = [];
    window.__codexThreadScrollRuntime = null;
  }

  function normalizeConversationViewWidth(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const number = Number(value);
    if (!Number.isFinite(number)) return null;
    return Math.max(conversationViewMinWidth, Math.min(conversationViewMaxAllowedWidth, Math.round(number)));
  }

  function conversationViewWidth() {
    const settingsWidth = normalizeConversationViewWidth(codexPlusSettings().conversationViewMaxWidth);
    if (settingsWidth) return settingsWidth;
    const legacyWidth = normalizeConversationViewWidth(localStorage.getItem(conversationViewLegacyWidthKey));
    return legacyWidth || conversationViewDefaultWidth;
  }

  function refreshConversationViewControls() {
    const enabled = !!codexPlusSettings().conversationView;
    const width = conversationViewWidth();
    document.querySelectorAll("[data-codex-plus-conversation-view-width]").forEach((input) => {
      input.value = String(width);
      input.disabled = !enabled;
    });
  }

  function setConversationViewWidth(value) {
    const width = normalizeConversationViewWidth(value);
    if (!width) return;
    setCodexPlusSetting("conversationViewMaxWidth", width);
  }

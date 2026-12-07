  // 两个按需打开的页面共用样式与只读原生请求；不启动常驻扫描或模型回合。
  const codexMaxUi = {
    text(zh, en) { return /^zh/i.test(document.documentElement.lang || navigator.language || "") ? zh : en; },
    escape(value) { return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); },
    number(value) { return Number.isFinite(value) ? new Intl.NumberFormat(navigator.language, { notation: "compact", maximumFractionDigits: 2 }).format(value) : "—"; },
    button(label, action) { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.addEventListener("click", action); return b; },
    style() {
      const css = `
        .cm-insights{--cm-bg:var(--codex-plus-settings-card-bg,var(--color-background-panel,var(--color-surface,#fff)));--cm-canvas:var(--codex-plus-settings-page-bg,var(--color-surface,transparent));--cm-soft:color-mix(in srgb,currentColor 4.5%,transparent);--cm-hover:color-mix(in srgb,currentColor 7.5%,transparent);--cm-muted:var(--codex-plus-text-secondary,var(--color-text-secondary,#66736e));--cm-faint:var(--codex-plus-text-tertiary,color-mix(in srgb,currentColor 48%,transparent));--cm-line:var(--codex-plus-settings-card-border,color-mix(in srgb,currentColor 11%,transparent));--cm-line-strong:color-mix(in srgb,currentColor 18%,transparent);--cm-accent:#0284c7;--cm-accent-2:#16a34a;--cm-accent-3:#7c3aed;--cm-ok:var(--codex-plus-success,#16a34a);--cm-warn:var(--codex-plus-warning,#d97706);--cm-err:var(--codex-plus-danger,#dc2626);color:var(--codex-plus-text,var(--color-text-primary,inherit));font-family:inherit;font-size:13px;line-height:1.5;min-width:0;container-type:inline-size}
        .dark .cm-insights,[data-theme="dark"] .cm-insights{--cm-accent:#38bdf8;--cm-accent-2:#4ade80;--cm-accent-3:#a78bfa}
        @media (prefers-color-scheme:dark){:root:not([data-theme="light"]):not(.light) .cm-insights{--cm-accent:#38bdf8;--cm-accent-2:#4ade80;--cm-accent-3:#a78bfa}}
        .cm-insights,.cm-insights *{box-sizing:border-box}.cm-insights h2{font-size:21px;margin:0;font-weight:650}.cm-insights h3{font-size:14px;margin:0 0 12px}.cm-insights p{margin:8px 0;overflow-wrap:anywhere}
        .cm-insights button,.cm-insights select,.cm-insights input{font:inherit;color:inherit;background:var(--cm-bg);border:1px solid var(--cm-line);border-radius:8px;padding:6px 10px;min-width:0}.cm-insights button{cursor:pointer}.cm-insights button:hover{background:var(--cm-hover)}.cm-insights button:disabled{opacity:.45;cursor:default}.cm-insights :focus-visible{outline:2px solid var(--cm-accent);outline-offset:2px}.cm-insights button[aria-selected=true]{background:color-mix(in srgb,var(--cm-accent) 13%,var(--cm-bg));border-color:var(--cm-accent)}
        .cm-insights .cm-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:16px}.cm-insights .cm-toolbar h2{flex:1}.cm-insights .cm-muted{color:var(--cm-muted);font-size:12px}.cm-insights .cm-card{border:1px solid var(--cm-line);border-radius:12px;padding:16px;background:var(--cm-bg);margin-bottom:14px}.cm-insights .cm-note{padding:10px 12px;border-left:3px solid var(--cm-warn);border-radius:0 8px 8px 0;background:color-mix(in srgb,var(--cm-warn) 9%,transparent);margin-bottom:12px;white-space:pre-wrap;font-size:12px}.cm-insights .cm-table{overflow:auto}.cm-insights table{border-collapse:collapse;width:100%;text-align:left;font-size:12px}.cm-insights th,.cm-insights td{padding:8px 9px;border-bottom:1px solid var(--cm-line);white-space:nowrap}.cm-insights td:first-child{white-space:normal;overflow-wrap:anywhere;max-width:320px}.cm-insights th{font-weight:550;color:var(--cm-muted)}
        .cm-insights .cm-list{display:grid;gap:8px}.cm-insights .cm-plugin{text-align:left;width:100%;display:flex;align-items:center;gap:12px;padding:14px}.cm-insights .cm-plugin-icon{width:36px;height:36px;flex:none;display:grid;place-items:center;border-radius:10px;background:color-mix(in srgb,currentColor 6%,transparent);font-size:18px}.cm-insights .cm-plugin-copy{min-width:0;flex:1}.cm-insights .cm-plugin-copy strong{display:block}.cm-insights .cm-plugin-copy small{display:block;color:var(--cm-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cm-insights .cm-badge{font-size:11px;border:1px solid var(--cm-line);padding:2px 6px;border-radius:5px;white-space:nowrap}.cm-insights .cm-detail{white-space:pre-wrap;overflow-wrap:anywhere}.cm-insights .cm-actions{display:flex;flex-wrap:wrap;gap:8px}.cm-insights .cm-skill{padding:13px 0;border-bottom:1px solid var(--cm-line)}
        [data-codex-max-plugin-host]>:not([data-codex-max-plugin-content]){display:none!important}.cm-plugin-native{position:absolute;inset:0;z-index:20;overflow:hidden;display:flex;flex-direction:column;background:var(--color-surface,#fff)}
        /* 插件双栏工作台（方案 C）：宽屏左目录右详情，窄屏自动切单列钻取 */
        .cm-plugins{display:flex;flex-direction:column;height:100%;min-height:0;width:100%}
        .cm-plugins .cmp-head{flex:none;padding:14px 20px 12px;border-bottom:1px solid var(--cm-line);display:flex;flex-direction:column;gap:10px}
        .cm-plugins .cmp-head-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
        .cm-plugins .cmp-title-wrap{display:flex;align-items:center;gap:8px;min-width:0}
        .cm-plugins .cmp-title-wrap h2{font-size:16px;font-weight:650;margin:0;line-height:1.3}
        .cm-plugins .cmp-count{font-size:11.5px;font-variant-numeric:tabular-nums;padding:1px 8px;border-radius:999px;background:var(--cm-soft);color:var(--cm-muted)}
        .cm-plugins .cmp-icon-btn{width:28px;height:28px;padding:0;border:0;border-radius:8px;background:var(--cm-soft);color:inherit;display:inline-flex;align-items:center;justify-content:center;flex:none}
        .cm-plugins .cmp-icon-btn:hover{background:var(--cm-hover)}
        .cm-plugins .cmp-controls{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .cm-plugins .cmp-search-wrap{position:relative;flex:1;min-width:170px}
        .cm-plugins .cmp-search-ico{position:absolute;left:11px;top:50%;transform:translateY(-50%);width:14px;height:14px;color:var(--cm-faint);pointer-events:none;display:inline-flex;align-items:center;justify-content:center}
        .cm-plugins .cmp-search{width:100%;padding:6px 12px 6px 30px;border-radius:999px;font-size:12.5px;background:var(--cm-bg);border:1px solid var(--cm-line);outline:none}
        .cm-plugins .cmp-search:focus{border-color:var(--cm-accent)}
        .cm-plugins .cmp-pills{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:999px;background:var(--cm-soft);border:1px solid var(--cm-line);overflow-x:auto;max-width:100%}
        .cm-plugins .cmp-pills button{border:0;background:transparent;color:var(--cm-muted);padding:4px 10px;border-radius:999px;font-size:12px;line-height:16px;white-space:nowrap}
        .cm-plugins .cmp-pills button:hover{color:inherit;background:transparent}
        .cm-plugins .cmp-pills button[aria-pressed=true]{background:var(--cm-bg);color:inherit;font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.07)}
        .cm-plugins .cmp-status{margin:0;padding:0 20px}.cm-plugins .cmp-status:empty{display:none}.cm-plugins .cmp-status.cm-note{margin:10px 20px 0;padding:8px 12px}
        .cm-plugins .cmp-split{flex:1;min-height:0;display:flex;overflow:hidden}
        .cm-plugins .cmp-nav{width:264px;flex:none;border-right:1px solid var(--cm-line);overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:2px;background:color-mix(in srgb,currentColor 2%,transparent)}
        .cm-plugins .cmp-group-title{font-size:11px;font-weight:600;color:var(--cm-faint);padding:8px 8px 4px;display:flex;align-items:center;justify-content:space-between}
        .cm-plugins .cmp-group-title:first-child{padding-top:2px}
        .cm-plugins .cmp-row{width:100%;text-align:left;border:1px solid transparent;border-radius:11px;padding:8px 9px;background:transparent;display:flex;align-items:center;gap:10px;transition:background-color .12s,border-color .12s}
        .cm-plugins .cmp-row:hover{background:var(--cm-soft)}
        .cm-plugins .cmp-row[aria-selected=true]{background:var(--cm-bg);border-color:var(--cm-line-strong);box-shadow:0 1px 3px rgba(0,0,0,.05)}
        .cm-plugins .cmp-row-copy{min-width:0;flex:1}
        .cm-plugins .cmp-row-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
        .cm-plugins .cmp-row-name{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .cm-plugins .cmp-row-sub{font-size:11.5px;color:var(--cm-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
        .cm-plugins .cmp-dot{width:6px;height:6px;border-radius:999px;flex:none;background:var(--cm-ok)}
        .cm-plugins .cmp-dot.is-off{background:var(--cm-faint);opacity:.55}
        .cm-plugins .cmp-ico{--cmp-ink:var(--cmp-c,var(--cm-accent));width:28px;height:28px;border-radius:8px;flex:none;display:inline-flex;align-items:center;justify-content:center;color:var(--cmp-ink);background:color-mix(in srgb,var(--cmp-ink) 14%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--cmp-ink) 22%,transparent)}
        .cm-plugins .cmp-ico.is-lg{width:46px;height:46px;border-radius:13px}
        .cm-plugins .cmp-ico svg{width:15px;height:15px;display:block}.cm-plugins .cmp-ico.is-lg svg{width:23px;height:23px}
        .dark .cm-plugins .cmp-ico,[data-theme="dark"] .cm-plugins .cmp-ico{--cmp-ink:color-mix(in srgb,var(--cmp-c,var(--cm-accent)) 62%,#fff)}
        @media (prefers-color-scheme:dark){:root:not([data-theme="light"]):not(.light) .cm-plugins .cmp-ico{--cmp-ink:color-mix(in srgb,var(--cmp-c,var(--cm-accent)) 62%,#fff)}}
        .cm-plugins .cmp-main{flex:1;min-width:0;overflow-y:auto;padding:20px 24px}
        .cm-plugins .cmp-detail-wrap{max-width:680px;display:flex;flex-direction:column;gap:14px}
        .cm-plugins .cmp-mobile-back{display:none;align-self:flex-start;padding:5px 10px;border-radius:8px;font-size:12px;background:var(--cm-soft);border:0}
        .cm-plugins .cmp-card{background:var(--cm-bg);border:1px solid var(--cm-line);border-radius:14px;padding:16px 18px}
        .cm-plugins .cmp-hero{display:flex;align-items:flex-start;gap:14px}
        .cm-plugins .cmp-hero-copy{min-width:0;flex:1}
        .cm-plugins .cmp-hero-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .cm-plugins .cmp-hero-title h3{font-size:17px;font-weight:650;margin:0;line-height:1.3}
        .cm-plugins .cmp-tag{font-size:11.5px;padding:2px 8px;border-radius:999px;background:var(--cm-soft);color:var(--cm-muted);white-space:nowrap}
        .cm-plugins .cmp-tag.is-on{background:color-mix(in srgb,var(--cm-ok) 13%,transparent);color:var(--cm-ok)}
        .cm-plugins .cmp-hero-meta{font-size:12px;color:var(--cm-muted);margin-top:3px}
        .cm-plugins .cmp-hero-desc{font-size:13px;line-height:1.6;margin:10px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}
        .cm-plugins .cmp-act-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px}
        .cm-plugins .cmp-act-head strong{font-size:13px}
        .cm-plugins .cmp-target{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--cm-muted)}
        .cm-plugins .cmp-target select{padding:4px 8px;font-size:12px;border-radius:8px;max-width:210px}
        .cm-plugins .cmp-btn-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .cm-plugins .cmp-btn-primary{background:var(--color-accent,var(--cm-accent));color:var(--color-token-on-accent,#fff);border-color:transparent;font-weight:550;padding:6px 14px;border-radius:9px}
        .cm-plugins .cmp-btn-primary:hover{filter:brightness(1.07);background:var(--color-accent,var(--cm-accent))}
        .cm-plugins .cmp-btn-soft{background:var(--cm-soft);border-color:transparent;padding:6px 12px;border-radius:9px}
        .cm-plugins .cmp-btn-soft:hover{background:var(--cm-hover)}
        .cm-plugins .cmp-sec-title{font-size:12px;font-weight:600;color:var(--cm-muted);margin:2px 2px 8px}
        .cm-plugins .cmp-prompt-list{display:flex;flex-direction:column;gap:8px}
        .cm-plugins .cmp-prompt{width:100%;text-align:left;padding:11px 14px;border-radius:12px;background:var(--cm-bg);border:1px solid var(--cm-line);display:flex;align-items:center;justify-content:space-between;gap:12px}
        .cm-plugins .cmp-prompt:hover{border-color:var(--cm-line-strong);background:var(--cm-hover)}
        .cm-plugins .cmp-prompt-txt{font-size:12.5px;line-height:1.5;overflow-wrap:anywhere}
        .cm-plugins .cmp-prompt-act{flex:none;font-size:11.5px;padding:3px 9px;border-radius:7px;background:var(--cm-soft);color:var(--color-accent,var(--cm-accent));font-weight:550}
        .cm-plugins .cmp-skill-grid{display:flex;flex-direction:column;gap:8px}
        .cm-plugins .cmp-skill-card{padding:12px 14px;border-radius:12px;background:var(--cm-bg);border:1px solid var(--cm-line);display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
        .cm-plugins .cmp-skill-copy{min-width:0;flex:1}.cm-plugins .cmp-skill-copy strong{display:block;font-size:12.5px}.cm-plugins .cmp-skill-copy p{margin:3px 0 0;font-size:12px;color:var(--cm-muted)}
        .cm-plugins .cmp-meta-pills{display:flex;flex-wrap:wrap;gap:6px}
        .cm-plugins .cmp-empty{padding:40px 16px;text-align:center;color:var(--cm-muted);font-size:12.5px}
        :root[data-codex-plus-theme="color-theme-wallpaper"] .cm-plugins .cmp-card,:root[data-codex-plus-theme="color-theme-wallpaper"] .cm-plugins .cmp-prompt,:root[data-codex-plus-theme="color-theme-wallpaper"] .cm-plugins .cmp-skill-card,:root[data-codex-plus-theme="color-theme-wallpaper"] .cm-plugins .cmp-row[aria-selected=true]{backdrop-filter:blur(12px)}
        @container(max-width:640px){.cm-plugins .cmp-head{padding:12px 14px}.cm-plugins .cmp-nav{width:100%;border-right:0;background:transparent}.cm-plugins .cmp-main{display:none;padding:14px}.cm-plugins.is-detail .cmp-nav{display:none}.cm-plugins.is-detail .cmp-main{display:block}.cm-plugins .cmp-mobile-back{display:inline-flex}}
        /* 用量统计：高密监控台（方案 D） */
        .cm-usage{padding:16px 20px 28px;max-width:1460px;margin:0 auto;width:100%;position:relative}
        .cm-usage .cmu-num{font-variant-numeric:tabular-nums}.cm-usage .cmu-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
        .cm-usage .cmu-topbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 12px;border-radius:11px;background:var(--cm-bg);border:1px solid var(--cm-line);margin-bottom:12px}
        .cm-usage .cmu-topbar-right{margin-left:auto;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
        .cm-usage .cmu-seg{display:inline-flex;padding:2px;border-radius:8px;background:var(--cm-soft);border:1px solid var(--cm-line);gap:2px}
        .cm-usage .cmu-seg button{border:0;background:transparent;color:var(--cm-muted);padding:4px 9px;border-radius:6px;font-size:12px;font-weight:500}
        .cm-usage .cmu-seg button:hover{color:inherit;background:transparent}.cm-usage .cmu-seg button[aria-selected=true]{background:var(--cm-bg);color:inherit;box-shadow:0 1px 2px rgba(0,0,0,.08)}
        .cm-usage .cmu-select{padding:5px 10px;font-size:12px;max-width:190px}.cm-usage .cmu-btn{padding:5px 10px;font-size:12px;font-weight:500}
        .cm-usage .cmu-btn-primary{background:var(--cm-accent);border-color:transparent;color:#fff;font-weight:550;padding:6px 13px}.cm-usage .cmu-btn-primary:hover{filter:brightness(1.07);background:var(--cm-accent)}
        .cm-usage .cmu-btn-ghost{border-color:transparent;background:transparent;color:var(--cm-accent);padding:3px 7px;font-size:12px}.cm-usage .cmu-btn-ghost:hover{background:var(--cm-soft)}
        .cm-usage .cmu-pill{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:500;padding:3px 9px;border-radius:999px;white-space:nowrap;border:1px solid transparent;background:var(--cm-soft);color:var(--cm-muted)}
        .cm-usage button.cmu-pill{cursor:pointer}.cm-usage button.cmu-pill:hover{filter:brightness(.96)}
        .cm-usage .cmu-pill-ok{background:color-mix(in srgb,var(--cm-ok) 12%,transparent);color:var(--cm-ok)}.cm-usage .cmu-pill-warn{background:color-mix(in srgb,var(--cm-warn) 13%,transparent);color:var(--cm-warn)}.cm-usage .cmu-pill-err{background:color-mix(in srgb,var(--cm-err) 13%,transparent);color:var(--cm-err)}
        .cm-usage .cmu-dot{width:6px;height:6px;border-radius:50%;background:currentColor;flex:none}
        .cm-usage .cmu-mini-prog{width:42px;height:4px;border-radius:99px;background:color-mix(in srgb,currentColor 20%,transparent);overflow:hidden;display:inline-block;vertical-align:middle}
        .cm-usage .cmu-mini-prog>i{display:block;height:100%;background:currentColor;border-radius:99px}
        .cm-usage .cmu-popover{background:var(--cm-bg);border:1px solid var(--cm-line);border-radius:10px;padding:10px 14px;margin-bottom:12px;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
        .cm-usage .cmu-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:12px}
        .cm-usage .cmu-kpi{background:var(--cm-bg);border:1px solid var(--cm-line);border-radius:10px;padding:11px 14px;min-width:0}
        .cm-usage .cmu-kpi-k{font-size:11.5px;color:var(--cm-muted);display:flex;justify-content:space-between;align-items:center;gap:6px}
        .cm-usage .cmu-kpi-v{font-size:23px;font-weight:700;letter-spacing:-.02em;line-height:1.25;margin:3px 0 2px;font-variant-numeric:tabular-nums}
        .cm-usage .cmu-kpi-s{font-size:11px;color:var(--cm-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .cm-usage .cmu-spotlight{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 13px;border-radius:10px;background:color-mix(in srgb,var(--cm-accent) 10%,var(--cm-bg));border:1px solid color-mix(in srgb,var(--cm-accent) 30%,transparent);margin-bottom:12px;font-size:12px}
        .cm-usage .cmu-bento{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:12px}
        .cm-usage .cmu-panel{background:var(--cm-bg);border:1px solid var(--cm-line);border-radius:11px;padding:14px 16px;min-width:0}
        .cm-usage .cmu-span-7{grid-column:span 7}.cm-usage .cmu-span-5{grid-column:span 5}.cm-usage .cmu-span-12{grid-column:span 12}
        .cm-usage .cmu-panel-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:11px;flex-wrap:wrap}
        .cm-usage .cmu-panel-h h3{margin:0;font-size:13px;font-weight:620}
        .cm-usage .cmu-r{text-align:right}.cm-usage tr.cmu-row-sel td{background:color-mix(in srgb,var(--cm-accent) 10%,transparent)}
        .cm-usage tbody tr[data-click]:hover td{background:var(--cm-soft);cursor:pointer}
        .cm-usage .cmu-bar-track{height:3px;width:100%;max-width:120px;background:var(--cm-line);border-radius:99px;margin-top:4px;overflow:hidden}.cm-usage .cmu-bar-track>i{display:block;height:100%;background:var(--cm-accent);border-radius:99px}
        .cm-usage .cmu-cal-layout{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap}
        .cm-usage .cmu-cal-main{flex:1;min-width:220px;overflow-x:auto}
        .cm-usage .cmu-cal-grid{display:flex;gap:6px;align-items:flex-start}
        .cm-usage .cmu-cal-days{display:grid;grid-template-rows:repeat(7,13px);gap:3px;padding-top:17px;font-size:10px;color:var(--cm-faint);user-select:none}
        .cm-usage .cmu-cal-days span{line-height:13px}
        .cm-usage .cmu-cal-months{display:flex;gap:3px;height:14px;margin-bottom:3px;font-size:10px;color:var(--cm-faint)}
        .cm-usage .cmu-cal-months span{width:13px;flex:none;white-space:nowrap;overflow:visible}
        .cm-usage .cmu-cal-cols{display:flex;gap:3px}.cm-usage .cmu-cal-col{display:grid;grid-template-rows:repeat(7,13px);gap:3px}
        .cm-usage .cmu-cell{width:13px;height:13px;border-radius:3px;border:1px solid transparent;cursor:pointer}
        .cm-usage .cmu-cell.empty{opacity:0;pointer-events:none}
        .cm-usage .cmu-cell.l0{background:var(--cm-soft);border-color:var(--cm-line)}
        .cm-usage .cmu-cell.l1{background:color-mix(in srgb,var(--cm-accent) 24%,var(--cm-bg))}
        .cm-usage .cmu-cell.l2{background:color-mix(in srgb,var(--cm-accent) 46%,var(--cm-bg))}
        .cm-usage .cmu-cell.l3{background:color-mix(in srgb,var(--cm-accent) 72%,var(--cm-bg))}
        .cm-usage .cmu-cell.l4{background:var(--cm-accent)}
        .cm-usage .cmu-cell:hover,.cm-usage .cmu-cell.sel{border-color:currentColor;transform:scale(1.18)}
        .cm-usage .cmu-cal-legend{display:flex;align-items:center;gap:4px;font-size:10.5px;color:var(--cm-faint);margin-top:8px}
        .cm-usage .cmu-cal-legend i{width:10px;height:10px;border-radius:2px;display:inline-block}
        .cm-usage .cmu-cal-side{width:136px;flex:none;display:flex;flex-direction:column;gap:8px;padding-left:12px;border-left:1px solid var(--cm-line)}
        .cm-usage .cmu-stat-tile{background:var(--cm-soft);border-radius:8px;padding:8px 10px}
        .cm-usage .cmu-stat-tile strong{display:block;font-size:15px;font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums}
        .cm-usage .cmu-hb{display:flex;gap:3px;height:24px;align-items:stretch;margin-bottom:10px}
        .cm-usage .cmu-hb-bar{flex:1;min-width:3px;max-width:28px;border-radius:3px;cursor:pointer;opacity:.88;border:0;padding:0}
        .cm-usage .cmu-hb-bar:hover,.cm-usage .cmu-hb-bar.sel{opacity:1;outline:1.5px solid currentColor}
        .cm-usage .cmu-hb-ok{background:var(--cm-ok)}.cm-usage .cmu-hb-retry{background:var(--cm-warn)}.cm-usage .cmu-hb-err{background:var(--cm-err)}
        .cm-usage .cmu-req-split{display:grid;grid-template-columns:1.15fr .85fr;gap:10px;align-items:start}
        .cm-usage .cmu-req-list{max-height:190px;overflow:auto;border:1px solid var(--cm-line);border-radius:8px}
        .cm-usage .cmu-req-detail{background:var(--cm-soft);border:1px solid var(--cm-line);border-radius:8px;padding:10px 12px;font-size:12px;min-height:190px}
        .cm-usage .cmu-err-box{margin-top:7px;padding:8px 10px;border-radius:7px;background:color-mix(in srgb,var(--cm-err) 11%,transparent);color:var(--cm-err);font-size:11px;white-space:pre-wrap;word-break:break-word;max-height:120px;overflow:auto}
        .cm-usage .cmu-drawer-mask{position:fixed;inset:0;z-index:2147482900;background:rgba(0,0,0,.32);display:flex;justify-content:flex-end}
        .cm-usage .cmu-drawer{width:min(520px,96vw);height:100%;background:var(--cm-bg);border-left:1px solid var(--cm-line);padding:18px 20px;overflow-y:auto;box-shadow:-8px 0 28px rgba(0,0,0,.2)}
        .cm-usage .cmu-price-in{width:76px;padding:4px 7px;text-align:right;font-size:12px}
        .cm-usage .cmu-tip{position:fixed;z-index:2147482950;pointer-events:none;background:#161c19;color:#f3f7f5;padding:8px 11px;border-radius:8px;font-size:11.5px;line-height:1.5;box-shadow:0 8px 24px rgba(0,0,0,.3);max-width:250px;display:none}
        .cm-usage .cmu-tip.show{display:block}.cm-usage .cmu-tip-row{display:flex;justify-content:space-between;gap:12px}
        .cm-usage .cmu-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
        @container(max-width:980px){.cm-usage .cmu-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.cm-usage .cmu-span-7,.cm-usage .cmu-span-5{grid-column:span 12}.cm-usage .cmu-req-split{grid-template-columns:1fr}}
        @container(max-width:560px){.cm-usage{padding:12px}.cm-usage .cmu-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.cm-usage .cmu-kpi-v{font-size:19px}.cm-usage .cmu-cal-side{width:100%;flex-direction:row;border-left:0;border-top:1px solid var(--cm-line);padding:10px 0 0}.cm-usage .cmu-stat-tile{flex:1}.cm-usage .cmu-topbar-right{margin-left:0}}
      `;
      let style = document.getElementById("codex-max-insights-style");
      if (style) { if (style.textContent !== css) style.textContent = css; return; }
      style = document.createElement("style"); style.id = "codex-max-insights-style";
      style.setAttribute("data-codex-plus-ext", "builtin:insights");
      style.textContent = css;
      document.head.appendChild(style);
    },
    async native(method, params = {}) {
      let operation, client;
      try {
        const services = await codexHostServices();
        operation = services.appServerManagers.open("local");
        const connection = await operation;
        client = connection?.manager;
        if (connection?.status !== "ready" || !client || await client.getHostId() !== "local") throw Error("本机 Codex 尚未连接");
        return await client.sendRequest(method, params);
      } finally {
        try { client?.[Symbol.dispose]?.(); } catch {}
        try { operation?.[Symbol.dispose]?.(); } catch {}
      }
    },
  };

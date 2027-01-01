(() => {
  // The launcher targets the Codex app page, but keep a renderer-side guard
  // so this bundle cannot create UI in embedded browser documents.
  const codexPlusIsNodeTestHarness = typeof process === "object" && !!process.versions?.node;
  if (!codexPlusIsNodeTestHarness && (window.top !== window || window.self !== window || !window.electronBridge || !/^app:\/\/\-\//i.test(window.location.href))) return;
  const codexPlusIsWindowsPlatform = /\bWindows\b/i.test(navigator.userAgent || "");
  const codexPlusIsMacPlatform = /\bMacintosh\b/i.test(navigator.userAgent || "");
  // 每个注入实例的代际。重新注入会带一整套新的闭包，但旧实例留在页面上的定时器、
  // 订阅循环还活着，且它们只认自己闭包里的标志位——每注入一次就多叠一套轮询
  // （实测三份叠起来把 /extensions/history 顶到 544 次/分钟）。所有常驻循环都拿它自检。
  const codexPlusRuntimeGeneration = (window.__codexPlusRuntimeGeneration || 0) + 1;
  window.__codexPlusRuntimeGeneration = codexPlusRuntimeGeneration;

  const helperBase = window.__CODEX_SESSION_DELETE_HELPER__ || "http://127.0.0.1:57321";
  const buttonClass = "codex-delete-button";
  const actionButtonClass = "codex-session-action-button";
  const actionGroupClass = "codex-session-actions";
  const moreButtonClass = "codex-session-more-button";
  const moreMenuClass = "codex-session-more-menu";
  const actionTooltipClass = "codex-session-action-tooltip";
  // 已发布的旧类名保留兼容；对应功能不再安装。
  const sessionShareButtonClass = "codex-session-share-button";
  const upstreamWorktreeDialogClass = "codex-upstream-worktree-dialog";
  const upstreamBranchOptionAttribute = "data-codex-upstream-branch-option";
  const styleId = "codex-delete-style";
  // 样式表版本的前缀。installStyle 会再拼上样式全文的哈希，改 CSS 不用再手动 +1；
  // 只有样式表结构本身要强制换新（与内容无关）时才动它。
  const codexDeleteStyleVersion = "41";
  const codexPlusMenuId = "codex-plus-menu";
  const codexPlusMenuFloatingClass = "codex-plus-menu-floating";
  const codexPlusSidebarNavId = "codex-plus-sidebar-nav";
  const codexPlusPageClass = "codex-plus-page-overlay";
  // 新版 Codex 在最左侧多出一条导航图标栏（navigation rail）。
  const codexPlusRailNavId = "codex-plus-rail-nav";
  const codexPlusRailSelector = "nav[data-app-navigation-rail]";
  const codexPlusRailDestinationSelector = "[data-sidebar-destination]";
  // Codex 的界面缩放是给内层布局节点设 CSS zoom，不是改 documentElement。
  // 我们的 overlay 挂在 body 下、落在那棵缩放子树之外，只能自己读这个变量跟随。
  const codexPlusWindowZoomVar = "--codex-window-zoom";
  // 用到 ctx.native 的拓展（按 scriptKey）。有拓展在用时宿主才捕获原生请求客户端；页面变更监听挂在宿主的 MutationObserver 上。
  const codexPlusNativeUsers = new Set();
  const codexPlusMutationListeners = new Set();
  const codexActionGroupVersion = "8";
  const codexArchiveRowActionsVersion = "1";
  const codexArchiveDeleteAllVersion = "2";
  const codexServiceTierBadgeClass = "codex-service-tier-badge";
  const codexServiceTierBadgeVersion = "3";
  let codexPlusVersion = window.__CODEX_PLUS_VERSION__ || "unknown";
  const codexPlusBuild = window.__CODEX_PLUS_BUILD__ || "unknown";
  const codexPlusSettingsKey = "codexPlusSettings";
  // 重连后中间件表也换了，不能复用上一代闭包。重新包装时始终从原方法开始。
  const codexServiceTierRequestOverrideVersion = `11:${codexPlusRuntimeGeneration}`;
  const codexAppServerModelRequestPatchVersion = `52:${codexPlusRuntimeGeneration}`;
  const codexAppServerClientCaptureMarker = "AppServerRequestClient is missing a message dispatcher";
  const codexAppServerClientCaptureAnchor = "async sendRequest(";
  ["__codexPlusHtmlCenteredThreadWidth", "__codexPlusViewportCenteredThreadWidth", "__codexPlusBoundedThreadCenter"].forEach((key) => {
    try {
      window[key]?.cleanup?.();
    } catch (_) {}
  });
  try {
    window.__codexPlusConversationViewCleanup?.();
  } catch (_) {}
  window.__codexPlusConversationViewCleanup = null;
  const selectors = {
    sidebarThread: "[data-app-action-sidebar-thread-id]",
    threadTitle: "[data-thread-title]",
    legacyAppHeader: '[class*="ApplicationMenuTopBar"], .app-header-tint',
    get appHeader() { return this.legacyAppHeader + ", [data-app-shell-titlebar]"; },
    archiveNav: 'button[aria-label="已归档对话"], button[aria-label="Archived conversations"]',
    pluginNavButton: 'nav[role="navigation"] button.h-token-nav-row.w-full',
    pluginSvgPath: 'svg path[d^="M7.94562 14.0277"]',
  };

  // #3036 / #3078：经 codex-max 启动后新建对话报「Maximum call stack size exceeded」。页面里的异常不进日志，
  // 定位不到是哪一段在递归。这里只做记录：发往 app-server 的几处包装捕获到栈溢出时，把栈的前几十行写进
  // codex-plus.log（renderer stack_overflow），然后原样抛出；返回值、this 和原函数上的标记属性都不变。
  const codexPlusStackOverflowSeen = window.__codexPlusStackOverflowSeen || (window.__codexPlusStackOverflowSeen = new Set());

  function codexPlusIsStackOverflow(error) {
    return error?.name === "RangeError" && /maximum call stack/i.test(String(error?.message || ""));
  }

  function codexPlusNoteStackOverflow(where, method, error) {
    try {
      if (!codexPlusIsStackOverflow(error)) return;
      const key = `${where}|${method || ""}`;
      // 每个入口只记一次，同一页面最多 16 条，避免反复重试刷屏。
      if (codexPlusStackOverflowSeen.has(key) || codexPlusStackOverflowSeen.size >= 16) return;
      codexPlusStackOverflowSeen.add(key);
      sendCodexPlusDiagnostic("stack_overflow", {
        where,
        method: String(method || "").slice(0, 120),
        stack: String(error?.stack || "").split("\n").slice(0, 40).join("\n").slice(0, 6000),
      });
    } catch (_) {}
  }

  /** 给 target[key] 上已经装好的函数套一层只记录栈溢出的外壳；已经套过就不再套。 */
  function codexPlusTraceStackOverflow(target, key, where) {
    try {
      const fn = target?.[key];
      if (typeof fn !== "function" || fn.__codexPlusStackOverflowTraced) return false;
      const traced = function codexPlusStackOverflowTraced(...args) {
        const method = typeof args[0] === "string" ? args[0] : "";
        let result;
        try {
          result = fn.apply(this, args);
        } catch (error) {
          codexPlusNoteStackOverflow(where, method, error);
          throw error;
        }
        // 只旁听失败，不替换返回的 Promise（调用方可能依赖它本身）。
        if (result && typeof result.then === "function") {
          try {
            result.then(undefined, (error) => codexPlusNoteStackOverflow(where, method, error));
          } catch (_) {}
        }
        return result;
      };
      Object.assign(traced, fn);
      traced.__codexPlusStackOverflowTraced = fn;
      target[key] = traced;
      // 不可写的对象在非严格模式下赋值会静默失败，回读确认。
      return target[key] === traced;
    } catch (_) {
      return false;
    }
  }

  // 没被 Codex 自己接住的栈溢出（事件回调、未处理的 Promise）也记一笔。
  try {
    if (window.__codexPlusStackOverflowListeners) {
      window.removeEventListener("error", window.__codexPlusStackOverflowListeners.error, true);
      window.removeEventListener("unhandledrejection", window.__codexPlusStackOverflowListeners.rejection, true);
    }
    window.__codexPlusStackOverflowListeners = {
      error: (event) => codexPlusNoteStackOverflow("window.error", "", event?.error),
      rejection: (event) => codexPlusNoteStackOverflow("unhandledrejection", "", event?.reason),
    };
    window.addEventListener("error", window.__codexPlusStackOverflowListeners.error, true);
    window.addEventListener("unhandledrejection", window.__codexPlusStackOverflowListeners.rejection, true);
  } catch (_) {}
  /**
   * 拓展注册中心。
   *
   * 第三方用户脚本通过挂到 window 上的 `codexPlus` 对象注册 UI 项，注册结果
   * 落在这里。注册中心只存数据与回调，不做任何渲染——渲染由各消费方在合适的
   * 时机读表完成。这样「内置项」和「第三方项」不会产生两条代码路径。
   *
   * 生命周期约定（很重要）：
   *   注册表持久，DOM 瞬态。
   *
   * codex-max 的 UI 宿主会被反复重建（overlay 每次打开都清空重建、会话行按钮在
   * 版本号变化时整组重建），所以任何消费方都不能缓存 DOM 引用，必须每次从注册
   * 表读数据全量重建。反过来说，第三方脚本不需要关心 DOM 何时被销毁。
   *
   * 注意：注册中心本身不持有 DOM，也不在模块顶层读 DOM，因此可以安全地放在
   * prelude 之后的最前面——此时常量已声明，而所有顶层启动语句都还没执行。
   */
  const codexPlusRegistry = {
    rowActions: new Map(),
    navEntries: new Map(),
    featurePages: new Map(),
    pages: new Map(),
    menuItems: new Map(),
    composerActions: new Map(),
    commands: new Map(),
    messageActions: new Map(),
    messageDecorations: new Map(),
    sidePanels: new Map(),
    slots: new Map(),
    inputTriggers: new Map(),
    shortcuts: new Map(),
    themes: new Map(),
    settingsPanels: new Map(),
    settingsSections: new Map(),
  };

  /** 每个脚本最多注册多少项、全局最多多少项，防止劣质拓展把扫描拖慢。 */
  const codexPlusExtensionPerScriptLimit = 16;
  const codexPlusExtensionGlobalLimit = 64;

  /**
   * 必须被扫描调度忽略的选择器。
   *
   * 这些节点由 codex-max 自己（或拓展）插入到 Codex 的容器里，而容器本身是
   * scan-relevant 的。如果不排除，就会形成「写入 → 观察到自己的写入 → 200ms
   * 后再 scan → 再写入」的自喂循环：空闲时也每秒全量扫描五次，macOS 上足以
   * 吃满一个核（issue #1960）。
   *
   * 内置项在这里，拓展项通过 registerCodexPlusExtensionSelector 动态加入。
   * 拓展自带的选择器一律是 `[data-codex-plus-ext="<脚本 key>"]`，由接口层在
   * 注册时自动加上，拓展作者不需要也不应该自己维护这个列表。
   */
  const codexPlusExtensionSelectors = new Set();
  let codexPlusExtensionSelectorCache = null;

  function registerCodexPlusExtensionSelector(selector) {
    if (typeof selector !== "string" || !selector.trim()) return false;
    if (codexPlusExtensionSelectors.has(selector)) return true;
    if (codexPlusExtensionSelectors.size >= codexPlusExtensionGlobalLimit) {
      return false;
    }
    // 提前验证选择器语法：非法选择器会在 closest() 里抛错，而 closest() 跑在
    // 每次 mutation 上，一个坏选择器能把整个页面卡死。
    try {
      document.createDocumentFragment().querySelector(selector);
    } catch {
      return false;
    }
    codexPlusExtensionSelectors.add(selector);
    codexPlusExtensionSelectorCache = null;
    return true;
  }

  /**
   * 拼给 closest() 用的选择器串。Set 变化时重建、否则复用——closest() 传一个
   * 逗号串比逐个调用快得多，而这里每次 DOM 变更都会走一遍。
   */
  function codexPlusExtensionSelector() {
    if (codexPlusExtensionSelectorCache !== null) return codexPlusExtensionSelectorCache;
    codexPlusExtensionSelectorCache = [...codexPlusExtensionSelectors].join(", ");
    return codexPlusExtensionSelectorCache;
  }

  function isCodexPlusExtensionNode(node) {
    const selector = codexPlusExtensionSelector();
    if (!selector) return false;
    return !!node?.closest?.(selector);
  }

  /**
   * 注册一项通用扩展数据。返回 dispose 函数。
   *
   * 所有类别共用同一套校验与配额，免得每个 register* 各写一遍。`kind` 只用于
   * 诊断与配额统计，不参与渲染。
   */
  function registerCodexPlusExtension(kind, registry, id, definition, scriptKey) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("拓展项 id 不能为空");
    }
    if (registry.has(id)) {
      throw new Error(`拓展项 id 已被占用：${id}`);
    }
    const owned = [...registry.values()].filter((item) => item.scriptKey === scriptKey).length;
    if (owned >= codexPlusExtensionPerScriptLimit) {
      throw new Error(`每个脚本最多注册 ${codexPlusExtensionPerScriptLimit} 项`);
    }
    if (registry.size >= codexPlusExtensionGlobalLimit) {
      throw new Error(`拓展项总数已达上限 ${codexPlusExtensionGlobalLimit}`);
    }
    // 每个类别至少要有一个可调用的钩子，否则注册进来也渲染不出东西。
    // 菜单项的开关形态是 onChange，页面/入口是 render，斜杠命令与快捷键是 run，输入触发是 items，其余是 onActivate。
    // 主题是纯样式，没有回调。
    const callbacks = ["render", "onActivate", "onChange", "onCleanup", "run", "items"];
    if (definition && kind !== "theme" && !callbacks.some((name) => typeof definition[name] === "function")) {
      throw new Error(`拓展项 ${id} 必须提供 ${callbacks.join(" / ")} 之一`);
    }
    const order = Number.isFinite(definition?.order) ? Number(definition.order) : 0;
    // 内置项（内置拓展，scriptKey 为 builtin:*）占用 0~999，第三方从 1000 起，避免插到内置项前面破坏既有布局。
    const minOrder = String(scriptKey || "").startsWith("builtin:") ? 0 : 1000;
    const normalized = { ...definition, kind, id, order: Math.max(minOrder, order), scriptKey };
    registry.set(id, normalized);
    codexPlusRegistryDiagnostics(kind, "register", id, scriptKey);
    return () => {
      if (registry.get(id) === normalized) {
        registry.delete(id);
        codexPlusRegistryDiagnostics(kind, "dispose", id, scriptKey);
      }
    };
  }

  /** 按 order 排序的注册项快照。消费方每次渲染时取，不要缓存结果。 */
  function codexPlusExtensionItems(registry) {
    return [...registry.values()].sort((left, right) => left.order - right.order);
  }

  function codexPlusRegistryDiagnostics(kind, action, id, scriptKey) {
    const entry = {
      kind,
      action,
      id,
      script_key: scriptKey || "",
      at: Date.now(),
      // 不抛错：诊断通道本身出问题时不该影响注册。
    };
    window.__codexPlusRegistryLog = window.__codexPlusRegistryLog || [];
    window.__codexPlusRegistryLog.push(entry);
    if (window.__codexPlusRegistryLog.length > 200) window.__codexPlusRegistryLog.shift();
    try {
      window.__codexSessionDeleteBridge?.("/diagnostics/log", {
        event: "extension_registry",
        detail: entry,
      })?.catch?.(() => {});
    } catch {}
  }

  /**
   * 带着归属信息执行拓展提供的回调。
   *
   * 拓展代码可能抛错、也可能返回坏数据。这里统一兜住：错误记进该脚本的状态
   * 通道（和用户脚本自身的失败上报同一个字段），并由调用方决定如何降级展示。
   * 返回值约定：成功返回 { ok: true, value }，失败返回 { ok: false, error }。
   */
  function runCodexPlusExtensionCallback(scriptKey, label, callback) {
    try {
      return { ok: true, value: callback() };
    } catch (error) {
      const message = String(error?.stack || error?.message || error);
      codexPlusMarkExtensionFailure(scriptKey, `${label}: ${message}`);
      return { ok: false, error: message };
    }
  }

  /**
   * 把拓展的失败写进用户脚本运行时状态。
   *
   * 复用 wrap_script 已经建立的上报通道：管理页读的就是
   * window.__codexPlusUserScripts.scripts[key].error。这样拓展的 UI 错误和
   * 脚本本身抛错在用户看来是同一件事，不需要第二套排查入口。
   */
  function codexPlusMarkExtensionFailure(scriptKey, message) {
    if (!scriptKey) {
      // 没有归属脚本的失败（RPC 拦截层、请求中间件这些内核环节）没有脚本状态可写，记进诊断日志。
      codexPlusLogKernelFailure(message);
      return;
    }
    const record = window.__codexPlusUserScripts?.scripts?.[scriptKey];
    if (record) {
      record.error = message;
      // 不覆盖 status：脚本本身可能已成功加载，失败的只是它注册的某一项 UI。
      record.extensionError = message;
    }
    window.__codexPlusExtensionFailures = window.__codexPlusExtensionFailures || [];
    window.__codexPlusExtensionFailures.push({ script_key: scriptKey, message, at: Date.now() });
    if (window.__codexPlusExtensionFailures.length > 100) window.__codexPlusExtensionFailures.shift();
  }

  /** 内核失败日志的限流窗口：同一条 message 一个窗口内只记一次，一个窗口最多记这么多条。 */
  const codexPlusKernelFailureWindowMs = 60_000;
  const codexPlusKernelFailureWindowLimit = 20;
  const codexPlusKernelFailureWindow = { startedAt: 0, seen: new Set(), suppressed: 0 };

  /**
   * 把没有归属脚本的失败写进诊断日志（事件 `extension.kernel_failure`）。
   *
   * 调用点在 RPC 帧拦截这类热路径上，每一帧都可能触发，所以必须限流；被限流掉的条数
   * 记在下一条写出去的日志里（suppressed）。先登记再发送：发送途中即使又绕回这里，
   * 同一条 message 也已经在窗口里，不会递归。本函数不抛错，也不回调 codexPlusMarkExtensionFailure。
   */
  function codexPlusLogKernelFailure(message) {
    try {
      const text = String(message ?? "").slice(0, 2000);
      const state = codexPlusKernelFailureWindow;
      const now = Date.now();
      if (now - state.startedAt >= codexPlusKernelFailureWindowMs || now < state.startedAt) {
        state.startedAt = now;
        state.seen.clear();
      }
      if (state.seen.has(text) || state.seen.size >= codexPlusKernelFailureWindowLimit) {
        state.suppressed += 1;
        return;
      }
      state.seen.add(text);
      const detail = { message: text, suppressed: state.suppressed };
      state.suppressed = 0;
      // 完整产物里走统一的诊断上报（桥没连上时它会退到本地服务）；单独执行本分片时直接走桥。
      if (typeof sendCodexPlusDiagnostic === "function") {
        Promise.resolve(sendCodexPlusDiagnostic("extension.kernel_failure", detail)).catch(() => {});
        return;
      }
      window.__codexSessionDeleteBridge?.("/diagnostics/log", {
        event: "extension.kernel_failure",
        detail,
      })?.catch?.(() => {});
    } catch {}
  }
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
      /* 拓展页面在侧栏里的行没有这个 id，靠属性认；:is() 保住原来 id 级别的优先级。 */
      :is(#${codexPlusSidebarNavId}, [data-codex-plus-sidebar-nav]) {
        position: relative;
        flex: 0 0 auto;
      }
      :is(#${codexPlusSidebarNavId}, [data-codex-plus-sidebar-nav]) .codex-plus-sidebar-nav-icon {
        width: 20px;
        height: 20px;
        flex: 0 0 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      :is(#${codexPlusSidebarNavId}, [data-codex-plus-sidebar-nav]) .codex-plus-sidebar-nav-icon svg {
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
      :is(#${codexPlusSidebarNavId}, [data-codex-plus-sidebar-nav]) button[data-active="true"] {
        background: var(--codex-plus-bg-selected);
        color: var(--codex-plus-text);
      }

      /* Codex 的表单 reset 会把原生单选框 / 下拉箭头隐藏掉，这里只恢复本页自己的控件。 */

      .codex-plus-service-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; flex-shrink: 0; max-width: 60%; }

      .codex-plus-service-status { color: var(--codex-plus-text-secondary); font-size: 12px; }
      .codex-plus-service-status[data-tone="error"] { color: var(--codex-plus-danger, #dc2626); }

      /*
       * 新版导航图标栏里的 codex-max 入口：原生按钮只放图标，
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
      .${codexPlusPageClass}[data-codex-plus-titlebar="inset"][data-codex-plus-titlebar-behind] {
        clip-path: inset(var(--codex-plus-page-inset-top) 0 0 0);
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
         * 设置主页直接取 Codex 原生设置页用的那几个变量：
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
      .${codexPlusPageClass}[data-codex-plus-surface="native"] .codex-plus-page-nav {
        border-right-color: transparent !important;
      }
      /*
       * 侧栏展开时照原生页面画：原生是「侧栏一层灰，面板从侧栏右边起、带圆角」。
       * 有左栏的页面整块透明，左栏宽度对齐原生侧栏，于是左栏底下透出的就是原生侧栏的灰，
       * 内容区底下透出的就是原生面板，拐角是原生面板自己的圆角，颜色、半透明都和原生同源。
       * 被透出来的原生会话列表和原生页面内容在页面开着时藏起来（只是 visibility，不动布局）。
       * 没有左栏的页面仍是不透明的整块面板，不受影响。
       */
      .${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]:has(.codex-plus-page-nav) {
        border-radius: 0 !important;
        background: transparent !important;
      }
      .${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]:has(.codex-plus-page-nav) :is(.codex-plus-modal-content, .codex-plus-provider-tabs, .codex-plus-provider-footer) {
        background: transparent !important;
        border-top-color: transparent !important;
        border-bottom-color: transparent !important;
      }
      .${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"] .codex-plus-page-nav {
        box-sizing: border-box;
        width: var(--codex-plus-native-sidebar-width) !important;
        flex-basis: var(--codex-plus-native-sidebar-width) !important;
        background: transparent !important;
      }
      /*
       * 根节点上的标记由 syncCodexPlusPageNativeSidebar 在「原生外壳 + 侧栏展开」的页面开着时打上。
       * 别改回在 html 上挂 :has() 的写法：根节点一旦挂上它，页面任何一处增删节点都要重算几百个元素的样式。
       */
      html[data-codex-plus-page-native-sidebar] :is([data-sidebar-navigation-root], [data-app-shell-active-page]) {
        visibility: hidden !important;
      }
      /* 标题栏（侧栏开关、前进后退）挂在原生页面里面，单独放出来。 */
      html[data-codex-plus-page-native-sidebar] [data-app-shell-titlebar] {
        visibility: visible !important;
      }
      html[data-codex-plus-page-native-sidebar] :is(.app-header-tint, [class*="ApplicationMenuTopBar"]) {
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
      /*
       * 页面开着时鼠标停在原生入口上，原生悬浮侧栏（带 popover 底色的那张卡）要浮在页面之上，和在原生页面上一样。
       * :has() 挂在侧栏自己身上（那张卡就在侧栏里面），不挂在根节点上，理由同上。
       */
      html[data-codex-plus-page-open] aside.app-shell-left-panel:has([data-sidebar-navigation-root][class*="sidebar-popover-background"]) {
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
      /* 已选的功能页使用整个右栏。通过导航状态定位，流式输出时不向上查找页面内容。 */
      .${codexPlusPageClass} .codex-plus-modal-content[data-codex-plus-active-tab="home"] .codex-plus-modal-body[data-codex-plus-feature-view] {
        padding: 0;
        min-width: 0;
        scrollbar-gutter: auto;
      }
      [data-codex-plus-feature-view] > .codex-plus-settings { max-width: none; }
      [data-codex-plus-feature-view="task-board"] > .codex-plus-settings,
      [data-codex-plus-feature="task-board"], [data-codex-plus-feature-mount="task-board"] {
        min-width: 0;
        min-height: 0;
        height: 100%;
      }
      /* 任务面板自带分类栏。内嵌后不再占用原生侧栏的宽度，窄窗口将详情排到列表下方。 */
      .${codexPlusPageClass} [data-codex-plus-feature-mount="task-board"] [data-codex-task-shell] [data-codex-task-sidebar] {
        width: 196px !important;
        flex-basis: 196px !important;
      }
      @container codex-plus-settings (max-width: 820px) {
        .${codexPlusPageClass} [data-codex-plus-feature-mount="task-board"] [data-codex-task-shell] [data-codex-task-sidebar] {
          width: 52px !important;
          flex-basis: 52px !important;
        }
      }
      @container codex-plus-settings (max-width: 659px) {
        [data-codex-plus-feature-mount="task-board"] [data-codex-task-shell] > :first-child {
          display: grid;
          grid-template-columns: 52px minmax(0, 1fr);
          grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
        }
        [data-codex-plus-feature-mount="task-board"] [data-codex-task-sidebar] { grid-row: 1 / 3; }
        [data-codex-plus-feature-mount="task-board"] [data-codex-task-sidebar] + section { min-width: 0; }
        [data-codex-plus-feature-mount="task-board"] [data-codex-task-detail] {
          min-width: 0;
          width: 100%;
          border-top: 1px solid var(--codex-plus-border);
        }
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
      .codex-plus-ssh-context-menu {
        position: fixed;
        z-index: 100020;
        min-width: 184px;
        padding: 5px;
        border: 1px solid var(--codex-plus-border);
        border-radius: 10px;
        background: var(--codex-plus-bg-primary);
        box-shadow: 0 12px 32px rgba(0, 0, 0, .18);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .codex-plus-ssh-context-item {
        width: 100%;
        text-align: left;
        padding: 7px 10px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--codex-plus-text);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
      }
      .codex-plus-ssh-context-item:hover { background: var(--codex-plus-bg-hover); }
      .codex-plus-ssh-context-item.is-danger { color: var(--codex-plus-danger); }
      .codex-plus-ssh-context-item.is-danger:hover {
        background: color-mix(in srgb, var(--codex-plus-danger) 12%, transparent);
      }
      .codex-plus-ssh-context-sep {
        height: 1px;
        margin: 4px 6px;
        background: var(--codex-plus-border-subtle);
      }
      .codex-plus-ssh-modal-sm { max-width: 440px; }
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
        transition: background-color .18s ease, border-color .18s ease;
      }
      .codex-plus-ssh-diag-step[data-tone="ok"] {
        border-color: color-mix(in srgb, var(--codex-plus-success) 30%, var(--codex-plus-border-subtle));
      }
      .codex-plus-ssh-diag-step.is-just-fixed {
        border-color: color-mix(in srgb, var(--codex-plus-success) 52%, transparent);
        background: color-mix(in srgb, var(--codex-plus-success) 8%, var(--codex-plus-bg-secondary));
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
      .codex-plus-ssh-diag-icon[data-tone="running"] { background: color-mix(in srgb, var(--codex-plus-switch-on) 16%, transparent); color: var(--codex-plus-switch-on); }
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
      .codex-plus-ssh-diag-status { font-size: 12px; margin-top: 2px; overflow-wrap: anywhere; }
      .codex-plus-ssh-diag-status.is-running { color: var(--codex-plus-switch-on); }
      .codex-plus-ssh-diag-status.is-error { color: var(--codex-plus-danger); }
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
      .codex-plus-ssh-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr)); gap: 10px; }
      .codex-plus-ssh-form-note { margin: -6px 0 0 24px; font-size: 12px; color: var(--codex-plus-text-secondary); }
      .codex-plus-ssh-modal > .codex-plus-ssh-banner { margin: 0 18px 12px; overflow-wrap: anywhere; }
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
      }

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
    return { sessionDeleteSkipConfirm: false, nativeMenuPlacement: true };
  }

  const codexPlusBackendSettingMap = {
    sessionDeleteSkipConfirm: "codexAppSessionDeleteSkipConfirm",
    nativeMenuPlacement: "codexAppNativeMenuPlacement",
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

  /** 宿主仍保留的两项页面偏好。映射写在函数里：多个测试把本函数单独切片到沙箱里执行。 */
  function codexPlusSettings() {
    if (codexPlusBackendSettings.enhancementsEnabled === false) {
      return { sessionDeleteSkipConfirm: false, nativeMenuPlacement: false };
    }
    try {
      const settings = { ...defaultCodexPlusSettings(), ...JSON.parse(localStorage.getItem(codexPlusSettingsKey) || "{}"), ...backendCodexPlusSettings() };
      delete settings.customLayout;
      delete settings.serviceTierControls;
      return settings;
    } catch {
      return { ...defaultCodexPlusSettings(), ...backendCodexPlusSettings() };
    }
  }

  function setCodexPlusSetting(key, value) {
    const backendKey = codexPlusBackendSettingMap[key];
    if (backendKey) {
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
  function renderCodexPlusMenu() {
    const settings = codexPlusSettings();
    document.querySelectorAll(".codex-plus-toggle[data-codex-plus-setting]").forEach((button) => {
      const key = button.getAttribute("data-codex-plus-setting");
      const waitsForBackend = codexPlusBackendMappedSettings.has(key) && !codexPlusBackendSettingsLoaded;
      button.dataset.enabled = String(!!settings[key]);
      button.setAttribute("aria-checked", button.dataset.enabled);
      button.dataset.pending = String(waitsForBackend);
      button.disabled = waitsForBackend || button.dataset.relayUnneeded === "true";
    });
    if (typeof syncCodexAmbientSuggestionsToggles === "function") syncCodexAmbientSuggestionsToggles();
  }

  let codexPlusBackendSettings = { enhancementsEnabled: true, codexAppVersion: "" };
  let codexPlusBackendSettingsSeq = 0;
  let codexPlusBackendSettingsLoaded = false;
  const codexServiceTierModulePromises = new Map();
  // namePart -> { at, attempts, error }，见 loadCodexAppModule 里的说明。
  // 挂在 window 上跨重注入保留：否则每次重注入都会清空失败记录，重新全量 fetch asset
  // （issue #2330 / #2169：桥接看门狗重注入后 asset rescan 被重新跑满）。
  const codexAppModuleFailures = window.__codexPlusAppModuleFailures || (window.__codexPlusAppModuleFailures = new Map());
  // namePart -> { at, url }：codexAppAssetUrlFromScriptText 的查找结果，未命中也缓存，
  // 同样跨重注入保留（有调用方会绕过 asset loader 直接调它）。
  const codexAppAssetUrlLookups = window.__codexPlusAssetUrlLookups || (window.__codexPlusAssetUrlLookups = new Map());
  const codexAppModuleRetryCooldownMs = 30000;
  const codexAppModuleMaxAttempts = 8;
  const codexServiceTierSupportedFastModels = new Set(["gpt-5.4", "gpt-5.5"]);
  // 这里只放确认支持 priority service tier 的官方模型——这个集合同时用于生成
  // 「Fast 仅支持 …」的提示文案，塞进没验证过的模型等于对用户做出错误承诺。
  // 第三方模型（deepseek 等）走下面 codexServiceTierFastSupportedForModel 里的
  // 模型元数据判定：上游自己声明了 priority 才认。
  ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"].forEach((model) => codexServiceTierSupportedFastModels.add(model));

  function uniqueCodexAppAssetUrls(urls) {
    return Array.from(new Set((urls || []).filter((url) => typeof url === "string" && url.includes("/assets/") && url.split("?")[0].endsWith(".js"))));
  }

  function codexAppAssetCandidateUrls() {
    return uniqueCodexAppAssetUrls([
      ...Array.from(document.scripts || []).map((script) => script.src),
      ...Array.from(document.querySelectorAll("link[href]") || []).map((link) => link.href),
      ...performance.getEntriesByType("resource").map((entry) => entry.name),
    ]);
  }

  function codexAppAssetUrl(namePart) {
    if (!namePart) return "";
    return codexAppAssetCandidateUrls().find((url) => url.includes(namePart)) || "";
  }

  async function codexAppAssetUrlFromScriptText(namePart) {
    if (!namePart) return "";
    // 有调用方会绕过 asset loader 直接调这里，
    // 没有缓存时每次注入都要把全部 app asset fetch 一遍（issue #2330）。
    // 未命中同样缓存：冷却期内不重复扫描。
    const cached = codexAppAssetUrlLookups.get(namePart);
    if (cached && (cached.url || Date.now() - cached.at < codexAppModuleRetryCooldownMs)) {
      return cached.url;
    }
    const url = await scanCodexAppAssetUrlFromScriptText(namePart);
    codexAppAssetUrlLookups.set(namePart, { at: Date.now(), url });
    return url;
  }

  async function scanCodexAppAssetUrlFromScriptText(namePart) {
    const scripts = codexAppAssetCandidateUrls();
    const escaped = String(namePart).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`["'](\\./(?:assets/)?${escaped}[^"']+\\.js)["']`),
      new RegExp(`["'](\\.?/assets/${escaped}[^"']+\\.js)["']`),
      new RegExp(`["']([^"']*/assets/${escaped}[^"']+\\.js)["']`),
    ];
    for (const src of scripts) {
      try {
        const text = await fetch(src).then((response) => response.ok ? response.text() : "");
        if (!text) continue;
        for (const pattern of patterns) {
          const match = text.match(pattern);
          if (!match) continue;
          return new URL(match[1], src).href;
        }
      } catch {
      }
    }
    return "";
  }

  // issue #1960：失败必须被记住。之前失败只是把 promise 从 map 里删掉，
  // 于是任何调用方下一次重试都会重新走 codexAppAssetUrlFromScriptText()，
  // 把全部 app asset（实测 121 个）重新 fetch 一遍再跑三条正则。
  // 这个 loader 有四个调用方，其中 installCodexServiceTierDispatcherPatch()
  // 挂在 scanLightweight() 里、每轮 scan 都试三个前缀，Codex 侧改名后就成了永不停止的重扫：
  // 实测空闲时 301 次请求/秒，主线程 TaskOtherDuration 占满一半 CPU，JS 堆每秒涨约 1MB，
  // Sentry 又给每个请求记一条 breadcrumb 并回同步一次 scope，把量再翻一倍推给 browser 进程。
  // 记住失败 + 冷却重试，让下游即便还在轮询也只会周期性地试一次。
  // 「这个 asset 找不到」是可预期的、会随 Codex 版本变化的情形，
  // 不是异常。用结构化标记而不是靠 message 字符串比对来区分：字符串比对让
  // loadOptionalCodexAppModule 的「可选」语义只对精确复刻了那段 message 的调用方生效，
  // 任何一个自己抛错或包了一层的调用方都会漏判，把可选依赖的缺失当成硬失败中断整条流程
  // （issue #1316 的「未找到 Codex App asset: vscode-api-」就是这么冒到用户面前的）。
  function codexAppAssetMissingError(namePart) {
    const error = new Error(`未找到 Codex App asset: ${namePart}`);
    error.code = "CODEX_PLUS_ASSET_MISSING";
    error.assetNamePart = namePart;
    return error;
  }

  function isCodexAppAssetMissingError(error) {
    return !!error && (error.code === "CODEX_PLUS_ASSET_MISSING" || error.name === "CodexPlusAssetMissingError");
  }

  async function loadCodexAppModule(namePart) {
    if (!codexServiceTierModulePromises.has(namePart)) {
      const failure = codexAppModuleFailures.get(namePart);
      if (failure
          && (failure.attempts >= codexAppModuleMaxAttempts
            || Date.now() - failure.at < codexAppModuleRetryCooldownMs)) {
        throw failure.error;
      }
      const promise = Promise.resolve().then(async () => {
        const url = codexAppAssetUrl(namePart) || await codexAppAssetUrlFromScriptText(namePart);
        if (!url) throw codexAppAssetMissingError(namePart);
        return await import(url);
      }).then((module) => {
        // Codex 更新后 asset 可能又出现，成功时把失败记录清掉，冷却计数重新开始。
        codexAppModuleFailures.delete(namePart);
        return module;
      }).catch((error) => {
        codexServiceTierModulePromises.delete(namePart);
        codexAppModuleFailures.set(namePart, {
          at: Date.now(),
          attempts: (codexAppModuleFailures.get(namePart)?.attempts || 0) + 1,
          error,
        });
        throw error;
      });
      codexServiceTierModulePromises.set(namePart, promise);
    }
    return await codexServiceTierModulePromises.get(namePart);
  }

  async function loadOptionalCodexAppModule(namePart) {
    try {
      return await loadCodexAppModule(namePart);
    } catch (error) {
      // 结构化标记优先；保留字符串兜底以便老缓存里的 Error 也能被认出来。
      if (isCodexAppAssetMissingError(error)) return null;
      if (String(error?.message || error).includes(`未找到 Codex App asset: ${namePart}`)) return null;
      throw error;
    }
  }

  // 26.1215 的 Rspack 入口只导出 __webpack_require__，分发器和客户端藏在已加载模块中。
  // 两条路径共享一次查找。只读当前应用的模块缓存，不执行工厂，也不遍历无关模块的导出。
  let codexRequestRuntimePromise = null;
  let codexRequestRuntime = null;
  const codexRequestProbeState = new Map();
  // 旧资源查找达到上限后，只探测新出现的入口或缓存。相同缓存低频重查，等待 scope 就绪。
  function codexRequestCacheReadyForProbe(kind) {
    const cache = codexRequestRuntime?.c;
    const count = document.scripts?.length || 0;
    const previous = codexRequestProbeState.get(kind);
    const now = Date.now();
    if (previous && cache === previous.cache && count === previous.count && now < previous.next) return false;
    codexRequestProbeState.set(kind, { cache, count, next: now + 3000 });
    return !!cache || count > 0;
  }

  const codexCheckedRequestFactories = new WeakSet();
  const codexRequestModules = { dispatchers: [], clients: [] };

  async function loadCodexRequestRuntime() {
    const entries = Array.from(document.scripts || []).filter(({ type, src }) =>
      type === "module" && /^app:\/\/-\/assets\/\d+\.[a-f\d]+\.js$/.test(src));
    for (const { src } of entries.reverse()) {
      try {
        const runtime = (await import(src)).__webpack_require__;
        if (runtime?.m && runtime.c) return runtime;
      } catch {}
    }
    return null;
  }

  async function codexLoadedRequestModules() {
    if (!codexRequestRuntimePromise) {
      codexRequestRuntimePromise = loadCodexRequestRuntime().then((runtime) => {
        codexRequestRuntime = runtime;
        if (!runtime) codexRequestRuntimePromise = null; // 入口也可能尚未挂载
        return runtime;
      });
    }
    const runtime = await codexRequestRuntimePromise;
    if (!runtime) return codexRequestModules;
    for (const key of Object.keys(runtime.c)) {
      const factory = runtime.m[key];
      if (typeof factory !== "function" || codexCheckedRequestFactories.has(factory)) continue;
      try {
        const source = Function.prototype.toString.call(factory);
        const isClient = source.includes(codexAppServerClientCaptureMarker);
        const isDispatcher = source.includes("mcp-request-delivery") && source.includes("dispatchMessage(")
          && source.includes("subscribe(");
        if (isClient || isDispatcher) {
          const module = runtime.c[key]?.exports;
          if (!module) continue;
          if (isDispatcher) codexRequestModules.dispatchers.push(module);
          if (isClient) codexRequestModules.clients.push(module);
        }
        codexCheckedRequestFactories.add(factory);
      } catch {}
    }
    return codexRequestModules;
  }

  function codexScopedRequestClient(modules, hostId = "local") {
    if (!modules.length) return null;
    const scope = codexPlusFindAppScope();
    if (!scope?.scope) return null;
    for (const module of modules) {
      for (const key of Object.keys(module)) {
        try {
          const atom = module[key];
          if (atom?.kind !== "signal-family" || atom.scope !== scope.scope) continue;
          // 默认用 local 定位真实的类。所有主机共用该类，不缓存 scope 或绑定到某台主机的方法。
          const client = scope.get(atom, hostId);
          if (client?.hostId !== hostId || client.disposed === true) continue;
          const proto = Object.getPrototypeOf(client);
          if (!proto || proto === Object.prototype || proto.constructor?.prototype !== proto
              || !Function.prototype.toString.call(proto.constructor).includes(codexAppServerClientCaptureMarker)
              || typeof proto.sendRequest !== "function" || typeof proto.createRequest !== "function"
              || Object.hasOwn(client, "sendRequest") || Object.hasOwn(client, "createRequest")) continue;
          return client;
        } catch {}
      }
    }
    return null;
  }

  function appServerFallbackAssetUrls() {
    const urls = codexAppAssetCandidateUrls();
    const preferred = urls.filter((url) => {
      const name = (url.split("/").pop() || "").toLowerCase();
      return /use-host-config|app-server-manager-signals|app-initial|app-main|page-|chatg|signals|server-manager/.test(name);
    });
    // Prefer known request-client modules, then the larger application bundles.
    preferred.sort((left, right) => {
      const score = (url) => {
        const name = (url.split("/").pop() || "").toLowerCase();
        if (name.includes("use-host-config")) return 0;
        if (name.includes("app-server-manager-signals")) return 1;
        if (name.includes("app-initial") && name.includes("app-main")) return 3;
        if (name.includes("app-main")) return 4;
        return 5;
      };
      return score(left) - score(right) || right.length - left.length;
    });
    return preferred.slice(0, 16);
  }

  function collectAppServerRequestCandidatesFromModule(module) {
    const candidates = [];
    const seen = new Set();
    const push = (value) => {
      if (!value || typeof value !== "object" || seen.has(value)) return;
      seen.add(value);
      candidates.push(value);
    };
    for (const value of Object.values(module || {})) {
      push(value);
      if (!value || typeof value !== "object") continue;
      if (typeof value.get === "function") {
        try { push(value.get()); } catch {}
        try { push(value.get("local")); } catch {}
      }
      try {
        for (const nested of Object.values(value).slice(0, 100)) push(nested);
      } catch {}
    }
    return candidates;
  }

  async function loadAppServerRequestModules() {
    const modules = [];
    const sources = [];
    const seenModules = new Set();
    const seenUrls = new Set();
    const pushModule = (module, source) => {
      if (!module || typeof module !== "object" || seenModules.has(module)) return;
      seenModules.add(module);
      modules.push(module);
      sources.push(source);
    };
    for (const assetPrefix of ["use-host-config-", "app-server-manager-signals-"]) {
      try {
        const module = await loadOptionalCodexAppModule(assetPrefix);
        if (module) pushModule(module, assetPrefix);
      } catch {
      }
    }
    for (const url of appServerFallbackAssetUrls()) {
      if (seenUrls.has(url)) continue;
      seenUrls.add(url);
      try {
        pushModule(await import(url), url);
      } catch {
      }
    }
    return { modules, sources };
  }

  async function loadAppServerRequestCandidates(cacheOnly = false) {
    const { clients } = await codexLoadedRequestModules();
    const scoped = codexScopedRequestClient(clients);
    if (scoped) {
      return { modules: clients, candidates: [scoped], sources: ["rspack"], discovery: "signal-family" };
    }
    if (cacheOnly) return { modules: [], candidates: [], sources: [], discovery: "rspack" };
    const { modules, sources } = await loadAppServerRequestModules();
    const candidates = [];
    const seen = new Set();
    for (const module of modules) {
      for (const candidate of collectAppServerRequestCandidatesFromModule(module)) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        candidates.push(candidate);
      }
    }
    const usedFallback = sources.some((source) => !source.endsWith("-"));
    return { modules, candidates, sources, discovery: usedFallback ? "fallback" : "named-assets" };
  }

  function codexSettingStorageFromModule(module, assetPrefix = "") {
    const values = module && typeof module === "object" ? Object.values(module) : [];
    const functionSource = (candidate) => {
      if (typeof candidate !== "function") return "";
      try {
        return String(candidate);
      } catch (_) {
        return "";
      }
    };
    const getSettingByCapability = () => values.find((candidate) => {
      const source = functionSource(candidate);
      return source.includes("get-setting") && source.includes("params") && source.includes("key");
    });
    const setSettingByCapability = () => values.find((candidate) => {
      const source = functionSource(candidate);
      return source.includes("set-setting") && source.includes("params") && source.includes("key");
    });
    let getSetting = null;
    let setSetting = null;
    if (assetPrefix.startsWith("setting-storage-")) {
      getSetting = typeof module?.n === "function" ? module.n : getSettingByCapability();
      setSetting = typeof module?.s === "function" ? module.s : setSettingByCapability();
    } else if (assetPrefix.startsWith("app-initial-")) {
      getSetting = typeof module?.jut === "function" ? module.jut : getSettingByCapability();
      setSetting = typeof module?.Put === "function" ? module.Put : setSettingByCapability();
    } else {
      getSetting = getSettingByCapability();
      setSetting = setSettingByCapability();
    }
    return typeof getSetting === "function" && typeof setSetting === "function"
      ? { n: getSetting, s: setSetting, assetPrefix }
      : null;
  }

  // issue #686：Codex 设置页「主页建议」（旧名 Context-aware suggestions）只对 ChatGPT 订阅 /
  // API Key 登录显示，中转模式下整行隐藏，用户关不掉，后台仍按这个设置持续生成建议、耗 token。
  // 设置键是 `ambient-suggestions-enabled`（默认开启）：Codex 自己的开关、首页取建议、主进程的
  // 后台刷新都按它门控。26.10 起 Codex 设置改由宿主服务读写：app-shared-* 导出一个活绑定，
  // 指向 { settings, applicationState, ... } 宿主服务对象，Codex 的开关就是
  // settings.write(key, value)，读取是 settings.readAll().values。导出名每次构建都会重排，
  // 只能按形状找。找不到宿主服务（旧版）时退回 get-setting / set-setting 状态 API。
  const codexAmbientSuggestionsSettingKey = "ambient-suggestions-enabled";
  let codexAmbientSuggestionsState = { status: "idle", enabled: true, message: "" };
  let codexAmbientSuggestionsLoadPromise = null;

  function codexHostServicesFromModule(module) {
    const values = module && typeof module === "object" ? Object.values(module) : [];
    for (const candidate of values) {
      // 宿主服务对象本身是普通对象，成员才是 RPC stub（函数形态的 Proxy）：
      // 只认 own key，不去探 stub 上的任意属性（stub 对任何属性都会返回一个可调用对象）。
      if (!candidate || typeof candidate !== "object") continue;
      try {
        const own = (key) => Object.prototype.hasOwnProperty.call(candidate, key);
        if (!own("settings") || !own("applicationState")) continue;
        const settings = candidate.settings;
        if (settings && typeof settings.write === "function" && typeof settings.readAll === "function") return candidate;
      } catch {
        // 26.908 起的 RPC stub 被检查时也可能抛错，跳过即可。
      }
    }
    return null;
  }

  async function codexHostServices() {
    const errors = [];
    for (const assetPrefix of ["app-shared-", "app-initial-"]) {
      try {
        const module = await loadCodexAppModule(assetPrefix);
        const host = codexHostServicesFromModule(module);
        if (host) return host;
        errors.push(`${assetPrefix}: host services unavailable`);
      } catch (error) {
        errors.push(`${assetPrefix}: ${error?.message || String(error)}`);
      }
    }
    for (const { src } of document.querySelectorAll('script[type="module"][src]')) {
      if (!/^app:\/\/-\/assets\/\d+\.[a-f\d]+\.js$/.test(src)) continue;
      const { __webpack_require__: runtime } = await import(src);
      for (const { exports } of Object.values(runtime?.c || {})) {
        if (!exports || !Object.hasOwn(exports, "appServices") || !Object.hasOwn(exports, "setAppServices")) continue;
        const services = exports.appServices;
        if (typeof services?.settings?.readAll === "function" && typeof services.settings.write === "function") return services;
      }
    }
    throw new Error(`Codex 宿主服务不可用 (${errors.join("; ")})`);
  }

  async function readCodexAppSetting(key) {
    let hostError = null;
    try {
      const host = await codexHostServices();
      const all = await host.settings.readAll();
      return all?.values?.[key];
    } catch (error) {
      hostError = error;
    }
    try {
      const response = await codexStateCall("get-setting", { params: { key } });
      return response && Object.prototype.hasOwnProperty.call(response, "value") ? response.value : response;
    } catch (error) {
      throw hostError || error;
    }
  }

  async function writeCodexAppSetting(key, value) {
    let host = null;
    try {
      host = await codexHostServices();
    } catch {
      host = null;
    }
    if (host) {
      await host.settings.write(key, value);
      return;
    }
    await codexStateCall("set-setting", { params: { key, value } });
  }

  function codexAmbientSuggestionsDescription() {
    const state = codexAmbientSuggestionsState;
    if (state.status === "unavailable") {
      return `当前 Codex 版本读不到这项设置${state.message ? `：${state.message}` : ""}。`;
    }
    return "Codex 首页会根据项目文件和已连接应用生成「下一步做什么」的建议，会在后台持续调用模型、消耗 token。中转模式下 Codex 设置页隐藏了这个开关，可以在这里关闭。";
  }

  /** 增强面板里的一行：直接读写 Codex 自己的设置，不经过 codex-max 后端。 */
  function renderCodexAmbientSuggestionsRow() {
    const state = codexAmbientSuggestionsState;
    const pending = state.status === "idle" || state.status === "loading" || state.status === "saving";
    const title = "上下文感知建议（Context-aware suggestions）";
    return `
                <div class="codex-plus-row" data-codex-plus-setting-row="codexAppAmbientSuggestions">
                  <div><div class="codex-plus-row-title">${escapeHtml(title)}</div><div class="codex-plus-row-description" data-codex-app-ambient-suggestions-description="true">${escapeHtml(codexAmbientSuggestionsDescription())}</div></div>
                  <button type="button" class="codex-plus-toggle" data-codex-app-ambient-suggestions="true" role="switch" aria-checked="${String(!!state.enabled)}" aria-label="${escapeHtml(title)}" data-enabled="${String(!!state.enabled)}" data-pending="${String(pending)}"${state.status === "unavailable" ? " disabled" : ""}><span></span></button>
                </div>`;
  }

  /** 只把缓存的状态同步到已渲染的开关上，不发请求；renderCodexPlusMenu 每次都会调。 */
  function syncCodexAmbientSuggestionsToggles() {
    const state = codexAmbientSuggestionsState;
    const pending = state.status === "idle" || state.status === "loading" || state.status === "saving";
    document.querySelectorAll("[data-codex-app-ambient-suggestions]").forEach((button) => {
      button.dataset.enabled = String(!!state.enabled);
      button.setAttribute("aria-checked", button.dataset.enabled);
      button.dataset.pending = String(pending);
      button.disabled = state.status === "unavailable";
    });
    const description = codexAmbientSuggestionsDescription();
    document.querySelectorAll("[data-codex-app-ambient-suggestions-description]").forEach((node) => {
      if (node.textContent !== description) node.textContent = description;
    });
  }

  /** 打开增强面板时读一次；读不到（宿主服务尚未就绪）时下次打开再试。 */
  function loadCodexAmbientSuggestionsSetting() {
    if (codexAmbientSuggestionsLoadPromise) return codexAmbientSuggestionsLoadPromise;
    if (codexAmbientSuggestionsState.status === "saving") return Promise.resolve();
    codexAmbientSuggestionsState = { ...codexAmbientSuggestionsState, status: "loading", message: "" };
    syncCodexAmbientSuggestionsToggles();
    codexAmbientSuggestionsLoadPromise = readCodexAppSetting(codexAmbientSuggestionsSettingKey)
      .then((value) => {
        // 未写过时 Codex 按默认值（开启）处理，只有明确的 false 才算关闭。
        codexAmbientSuggestionsState = { status: "ready", enabled: value !== false, message: "" };
      })
      .catch((error) => {
        codexAmbientSuggestionsState = { status: "unavailable", enabled: true, message: error?.message || String(error) };
        sendCodexPlusDiagnostic("ambient_suggestions_setting_unavailable", { errorMessage: codexAmbientSuggestionsState.message });
      })
      .finally(() => {
        codexAmbientSuggestionsLoadPromise = null;
        syncCodexAmbientSuggestionsToggles();
      });
    return codexAmbientSuggestionsLoadPromise;
  }

  async function setCodexAmbientSuggestionsEnabled(enabled) {
    const previous = codexAmbientSuggestionsState.enabled;
    codexAmbientSuggestionsState = { status: "saving", enabled: !!enabled, message: "" };
    syncCodexAmbientSuggestionsToggles();
    try {
      await writeCodexAppSetting(codexAmbientSuggestionsSettingKey, !!enabled);
      codexAmbientSuggestionsState = { status: "ready", enabled: !!enabled, message: "" };
      sendCodexPlusDiagnostic("ambient_suggestions_setting_saved", { enabled: !!enabled });
    } catch (error) {
      codexAmbientSuggestionsState = { status: "ready", enabled: previous, message: "" };
      showToast(`上下文感知建议保存失败：${error?.message || String(error)}`, { type: "error" });
    } finally {
      syncCodexAmbientSuggestionsToggles();
    }
  }

  function normalizeCodexServiceTierModelName(model) {
    return String(model || "").trim().toLowerCase();
  }

  function codexServiceTierModelFromValue(value, visited = new WeakSet(), depth = 0) {
    if (typeof value === "string") return value.trim();
    if (!value || typeof value !== "object" || visited.has(value) || depth > 3) return "";
    visited.add(value);
    for (const key of ["model", "modelId", "model_id", "selectedModel", "selected_model", "defaultModel", "default_model"]) {
      const model = codexServiceTierModelFromValue(value[key], visited, depth + 1);
      if (model) return model;
    }
    for (const key of ["params", "request", "payload", "body", "config", "options"]) {
      const model = codexServiceTierModelFromValue(value[key], visited, depth + 1);
      if (model) return model;
    }
    return "";
  }

  // 供应商配置已从 codex-max 移除：没有「当前供应商的默认模型」可兜底。
  function codexServiceTierCurrentModelName() {
    return "";
  }

  // threadId -> 模型名。挂在 window 上跨重注入保留（重注入不该丢掉已知的线程模型）。
  // 只在请求路径观测到模型时写入，用于让界面判定跟上线程当前模型（issue #1463）。
  const codexServiceTierThreadModels = window.__codexPlusServiceTierThreadModels
    || (window.__codexPlusServiceTierThreadModels = new Map());

  // 线程中途换模型后，全局 catalog 的 model 字段往往还没更新，直接拿它判 Fast 可用性
  // 会落后一拍。因此界面优先读「当前线程最近一次实际请求用的模型」，读不到才回落全局。
  function codexServiceTierUiModelName(threadId = "") {
    const key = typeof validThreadScrollSessionKey === "function"
      ? validThreadScrollSessionKey(threadId)
      : String(threadId || "");
    if (key) {
      const cached = codexServiceTierThreadModels.get(key);
      if (cached) return cached;
    }
    return codexServiceTierCurrentModelName();
  }

  function codexServiceTierRememberThreadModel(threadId, modelName) {
    const key = typeof validThreadScrollSessionKey === "function"
      ? validThreadScrollSessionKey(threadId)
      : String(threadId || "");
    const model = codexServiceTierModelFromValue(modelName);
    if (!key || !model) return;
    codexServiceTierThreadModels.set(key, model);
    // 简易上界，避免长会话里 Map 无限增长；Map 的插入序即写入序，删最旧的即可。
    while (codexServiceTierThreadModels.size > 64) {
      const oldest = codexServiceTierThreadModels.keys().next().value;
      if (oldest === undefined) break;
      codexServiceTierThreadModels.delete(oldest);
    }
  }

  function codexServiceTierFastSupportedForModel(modelName) {
    const normalized = normalizeCodexServiceTierModelName(modelName);
    if (!normalized) return false;
    // 不按名字猜：模型叫 deepseek 不代表它的中转站支持 priority tier。
    // 只认上游模型元数据里明确声明的 priority。
    try {
      const metadata = typeof codexPlusModelMetadata === "function" ? codexPlusModelMetadata(modelName) : null;
      if (typeof metadata?.prioritySupportOverride === "boolean") return metadata.prioritySupportOverride;
      const tierIs = (tier, expected) => String(typeof tier === "string" ? tier : tier?.id || "").trim().toLowerCase() === expected;
      if (Array.isArray(metadata?.serviceTiers) && metadata.serviceTiers.some((tier) => tierIs(tier, "priority"))) return true;
      if (Array.isArray(metadata?.additionalSpeedTiers) && metadata.additionalSpeedTiers.some((tier) => tierIs(tier, "fast"))) return true;
    } catch {}
    // 未声明仍沿用已验证的内置模型；第三方模型不能因名字含 fast 就自动放行。
    return codexServiceTierSupportedFastModels.has(normalized);
  }

  // UI 侧「Fast 是否可用」的唯一判据。这里必须复用 codexServiceTierFastSupportedForModel，
  // 不能再自己对照 codexServiceTierSupportedFastModels：那套只认内置名单，中转场景下
  // 模型名带前缀（或仅靠上游元数据声明 priority）时，界面会判「不支持/未读取」，而真正
  // 发请求的路径却按同一模型放了 service_tier=priority——两条判据不一致就会自相矛盾
  // （issue #772）。
  //
  // 默认模型名优先取最近一次在线程里观测到的模型（见 codexServiceTierRememberThreadModel），
  // 只有完全没观测过时才回落到全局 catalog——否则线程中途换模型后 UI 会落后一拍
  // （issue #1463）。
  function codexServiceTierFastAvailability(modelName = codexServiceTierUiModelName()) {
    const normalizedModel = normalizeCodexServiceTierModelName(modelName);
    return {
      modelName: modelName || "",
      supported: !!normalizedModel && codexServiceTierFastSupportedForModel(modelName),
    };
  }
  // 所有发往 app-server 的请求都经过这里，交给拓展的 codex/request 中间件。
  function applyCodexServiceTierRequestOverride(method, params, threadIdHint = "") {
    // typeof 守卫：测试会单独执行本分片，那时拓展内核不在作用域里。
    return typeof codexPlusApplyExtensionRequestMiddleware === "function"
      ? codexPlusApplyExtensionRequestMiddleware(method, params)
      : params;
  }

  function codexServiceTierRequestOverride(message, skipFetchEnvelope = false) {
    if (!message || typeof message !== "object") return message;
    if (!skipFetchEnvelope && message.type === "fetch" && typeof message.url === "string") {
      const urlPrefix = "vscode://codex/";
      if (!message.url.startsWith(urlPrefix)) return message;
      const requestType = message.url.slice(urlPrefix.length).split(/[?#]/, 1)[0];
      let params = null;
      let bodyWasString = false;
      if (typeof message.body === "string") {
        try {
          params = JSON.parse(message.body);
          bodyWasString = true;
        } catch (_) {
          return message;
        }
      } else if (message.body && typeof message.body === "object") {
        params = message.body;
      } else {
        return message;
      }
      if (!params || typeof params !== "object" || Array.isArray(params)) return message;
      const bodyHadType = Object.prototype.hasOwnProperty.call(params, "type");
      const originalBodyType = params.type;
      const logicalMessage = { ...params, type: requestType };
      const patchedMessage = codexServiceTierRequestOverride(logicalMessage, true);
      if (patchedMessage === logicalMessage) return message;
      const nextParams = { ...patchedMessage };
      delete nextParams.type;
      if (bodyHadType) nextParams.type = originalBodyType;
      return {
        ...message,
        body: bodyWasString ? JSON.stringify(nextParams) : nextParams,
      };
    }
    if (message.type === "send-cli-request-for-host") {
      const method = String(message.method || "");
      const params = applyCodexServiceTierRequestOverride(method, message.params);
      return params === message.params ? message : { ...message, params };
    }
    if (message.type === "mcp-request" && message.request && typeof message.request === "object") {
      const method = String(message.request.method || "");
      const params = applyCodexServiceTierRequestOverride(method, message.request.params);
      if (params === message.request.params) return message;
      return { ...message, request: { ...message.request, params } };
    }
    if (message.type === "worker-request" && message.request && typeof message.request === "object") {
      const method = String(message.request.method || "");
      const params = applyCodexServiceTierRequestOverride(method, message.request.params);
      if (params === message.request.params) return message;
      return { ...message, request: { ...message.request, params } };
    }
    if (message.type === "thread-prewarm-start" && message.request && typeof message.request === "object") {
      const params = applyCodexServiceTierRequestOverride("thread/start", message.request.params);
      if (params === message.request.params) return message;
      return { ...message, request: { ...message.request, params } };
    }
    if (message.type === "start-conversation") {
      const nextMessage = applyCodexServiceTierRequestOverride("thread/start", message);
      return nextMessage === message ? message : nextMessage;
    }
    if (message.type === "prewarm-thread-start-for-host" && message.params && typeof message.params === "object") {
      const params = applyCodexServiceTierRequestOverride("thread/start", message.params);
      return params === message.params ? message : { ...message, params };
    }
    if (message.type === "start-thread-for-host") {
      const params = applyCodexServiceTierRequestOverride("thread/start", message);
      return params === message ? message : params;
    }
    if (message.type === "start-turn-for-host" && message.params && typeof message.params === "object") {
      const params = applyCodexServiceTierRequestOverride("turn/start", message.params, message.conversationId);
      return params === message.params ? message : { ...message, params };
    }
    return message;
  }

  function codexServiceTierDispatcherFromModule(module) {
    const directSingleton = module?.idt;
    if (directSingleton
        && typeof directSingleton === "object"
        && typeof directSingleton.dispatchMessage === "function"
        && typeof directSingleton.subscribe === "function") {
      return directSingleton;
    }
    const values = module && typeof module === "object" ? Object.values(module) : [];
    const singleton = values.find((candidate) => candidate
      && typeof candidate === "object"
      && typeof candidate.dispatchMessage === "function"
      && typeof candidate.subscribe === "function");
    if (singleton) return singleton;
    const dispatcherClass = values.find((candidate) => typeof candidate === "function"
      && typeof candidate.getInstance === "function"
      && typeof candidate.prototype?.dispatchMessage === "function");
    return dispatcherClass?.getInstance?.() || null;
  }

  const serviceTierDispatcherPatchMaxMisses = 8;
  let serviceTierDispatcherPatchMissCount = 0;
  let serviceTierDispatcherPatchDisabled = false;
  let serviceTierDispatcherPatchPromise = null;

  function codexServiceTierDispatcherPatchable(dispatcher) {
    if (!dispatcher || typeof dispatcher !== "object") return false;
    try {
      if (!Object.isExtensible(dispatcher)) return false;
      for (const key of ["__codexServiceTierOriginalDispatchMessage", "dispatchMessage"]) {
        const descriptor = Object.getOwnPropertyDescriptor(dispatcher, key);
        if (descriptor && descriptor.writable === false && typeof descriptor.set !== "function") return false;
      }
      return true;
    } catch {
      // Codex 26.908 RPC stubs can throw even while being inspected.
      return false;
    }
  }

  // issue #1960：这是 installAppServerModelRequestPatch（#1324）和插件市场那两层的同一个缺陷。
  // 补丁挂在 scanLightweight() 里每轮都跑，而早退守卫只在装上之后才写入，
  // Codex 侧 asset 改名后就永远装不上，于是每轮 scan 重新拉一遍全部 app asset，
  // 而且每轮都发一条相同的诊断。首次失败仍上报以便定位，之后噤声，连续失败够多次就停掉这一层。
  function installCodexServiceTierDispatcherPatch() {
    if (window.__codexServiceTierRequestOverrideInstalled === codexServiceTierRequestOverrideVersion) return;
    if (serviceTierDispatcherPatchDisabled && (typeof codexRequestCacheReadyForProbe !== "function"
        || !codexRequestCacheReadyForProbe("dispatcher"))) return;
    // 上一轮没跑完就不要再起一轮：loadDispatcher() 会依次试四个前缀，
    // 没有这道去重时 scan 的频率就直接变成并发全量扫描的频率。
    if (serviceTierDispatcherPatchPromise) return;
    const loadDispatcher = async () => {
      const errors = [];
      if (typeof codexLoadedRequestModules === "function") {
        const { dispatchers } = await codexLoadedRequestModules();
        for (const module of dispatchers) {
          try {
            const dispatcher = codexServiceTierDispatcherFromModule(module);
            if (codexServiceTierDispatcherPatchable(dispatcher)) return { dispatcher, assetPrefix: "rspack" };
          } catch {}
        }
      }
      if (serviceTierDispatcherPatchDisabled) return null;
      // 26.1016 起 dispatcher 类定义并导出在 app-shared-*，app-initial-* 只导入不再导出，
      // setting-storage-* / vscode-api-* 也已不存在；缺这个前缀整层请求改写都装不上（#2657）。
      for (const assetPrefix of ["setting-storage-", "vscode-api-", "app-initial-", "app-shared-"]) {
        try {
          const module = await loadCodexAppModule(assetPrefix);
          const dispatcher = codexServiceTierDispatcherFromModule(module);
          if (dispatcher) return { dispatcher, assetPrefix };
          errors.push(`${assetPrefix}: dispatcher export unavailable`);
        } catch (error) {
          errors.push(`${assetPrefix}: ${error?.message || String(error)}`);
        }
      }
      throw new Error(`Codex dispatcher unavailable (${errors.join("; ")})`);
    };
    const patch = async () => {
      try {
        const result = await loadDispatcher();
        if (!result) return;
        const { dispatcher, assetPrefix } = result;
        if (typeof codexPlusInjectionStillCurrent === "function" && !codexPlusInjectionStillCurrent()) return;
        // 拓展的会话事件（ctx.on("session/event" / "agent/status" …)）订阅同一个分发器；幂等，分发器不变时不重复订阅。
        if (typeof installCodexExtensionEventBridge === "function") installCodexExtensionEventBridge(dispatcher);
        if (!codexServiceTierDispatcherPatchable(dispatcher)) {
          throw new Error(`dispatcher is a non-writable RPC stub (${assetPrefix})`);
        }
        if (!dispatcher.__codexServiceTierOriginalDispatchMessage) {
          dispatcher.__codexServiceTierOriginalDispatchMessage = dispatcher.dispatchMessage.bind(dispatcher);
        }
        dispatcher.dispatchMessage = (type, payload) => {
          return dispatchCodexPlusMessage(dispatcher, type, payload);
        };
        if (typeof codexPlusTraceStackOverflow === "function") codexPlusTraceStackOverflow(dispatcher, "dispatchMessage", "dispatcher.dispatchMessage");
        window.__codexServiceTierRequestOverrideInstalled = codexServiceTierRequestOverrideVersion;
        serviceTierDispatcherPatchMissCount = 0;
        sendCodexPlusDiagnostic("service_tier_dispatcher_patch_installed", { assetPrefix });
      } catch (error) {
        serviceTierDispatcherPatchMissCount += 1;
        if (serviceTierDispatcherPatchMissCount === 1) {
          sendCodexPlusDiagnostic("service_tier_dispatcher_patch_failed", {
            errorName: error?.name || "",
            errorMessage: error?.message || String(error),
          });
        }
        if (serviceTierDispatcherPatchMissCount >= serviceTierDispatcherPatchMaxMisses
            && !serviceTierDispatcherPatchDisabled) {
          serviceTierDispatcherPatchDisabled = true;
          sendCodexPlusDiagnostic("service_tier_dispatcher_patch_skipped", {
            misses: serviceTierDispatcherPatchMissCount,
          });
        }
      } finally {
        serviceTierDispatcherPatchPromise = null;
      }
    };
    serviceTierDispatcherPatchPromise = patch();
  }

  const codexAppServerPreparationTimeoutMs = 2000;
  // 「读不到就开不了聊天」的准备读取的截止（#3137）：新建聊天读运行时上下文所需的模型目录、网关连接代数。
  // 桥接偶发 2–3 秒才回包，2 秒截止会把迟到的成功当失败，这两处显式放宽到有界的 8 秒。
  // 其余读取（模型列表、白名单、会话元数据、设置）读不到也能降级，仍按默认 2 秒，桥接卡住时不拖住原生请求。
  const codexBridgePreparationReadTimeoutMs = 8000;

  // 发送前只读取辅助配置；桥接无回包时及时降级，迟到的结果也不再应用。
  // 写 RPC（尤其 thread/resume）不能这样竞速，否则会在 turn/start 后迟到修改会话。
  async function readCodexAppServerPreparation(path, payload, timeoutMs = codexAppServerPreparationTimeoutMs) {
    let timeoutId;
    try {
      return await Promise.race([
        postJson(path, payload),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            sendCodexPlusDiagnostic("app_server_preparation_read_timeout", { path, timeoutMs });
            reject(new Error(`codex-max preparation read timed out: ${path}`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function loadBackendSettingsState(timeoutMs = 0) {
    const seq = codexPlusBackendSettingsSeq;
    try {
      const settings = await (timeoutMs > 0
        ? readCodexAppServerPreparation("/settings/get", {}, timeoutMs)
        : postJson("/settings/get", {}));
      if (!settings || typeof settings !== "object" || !("enhancementsEnabled" in settings)) {
        throw new Error("invalid backend settings response");
      }
      if (seq !== codexPlusBackendSettingsSeq) {
        return false;
      }
      codexPlusBackendSettings = { ...codexPlusBackendSettings, ...settings };
      codexPlusBackendSettingsLoaded = true;
    } catch (_) {
      return false;
    }
    return true;
  }
  async function loadBackendSettings() {
    const loaded = await loadBackendSettingsState();
    refreshCodexPlusBackendToggles();
    if (loaded) syncOfficialUsagePolicy();
    // 后端可用后预取设置项清单，首次打开设置页时不必再等一次请求。
    if (loaded && typeof loadCodexPlusSettingsCatalog === "function") void loadCodexPlusSettingsCatalog();
    // 跟着设置走的功能（如轮次回退）由各自的内置拓展订阅。
    if (loaded) emitCodexPlusSettingsLoaded("startup");
    return loaded;
  }

  /**
   * 读到后端设置（启动或心跳）后发公开事件 `settings/loaded`，参数 `{ reason: "startup" | "heartbeat", changedKeys? }`。
   * 内置拓展与第三方拓展都经 ctx.on 订阅，拓展卸下时订阅跟着撤掉。
   * typeof 守卫：本分片会被切片到不带拓展内核的沙箱里执行。
   */
  function emitCodexPlusSettingsLoaded(reason, changedKeys) {
    if (typeof codexMaxConnections !== "undefined") {
      codexMaxConnections.forget(codexPlusBackendSettings.pendingRemovedServers);
    }
    if (typeof codexPlusEmitExtensionEvent !== "function") return;
    // 心跳带上这次变了的字段名（管理器里改的设置靠它识别）；启动时第一次读到设置不带。
    const detail = Array.isArray(changedKeys) ? { reason, changedKeys } : { reason };
    codexPlusEmitExtensionEvent("settings/loaded", [detail]);
  }

  /** 两份设置之间值变了的顶层字段名。只给名字不给值，免得经事件把设置内容交给拓展。 */
  function codexPlusChangedBackendSettingKeys(previous, next) {
    const keys = new Set([...Object.keys(previous || {}), ...Object.keys(next || {})]);
    const changed = [];
    for (const key of keys) {
      let before;
      let after;
      try {
        before = JSON.stringify(previous?.[key]);
        after = JSON.stringify(next?.[key]);
      } catch {
        continue;
      }
      if (before !== after) changed.push(key);
    }
    return changed;
  }

  /**
   * 在 Codex 页面里改了一项设置后发公开事件 `settings/changed`，参数 `{ key, value, persisted }`：
   * key 是改动的设置字段（存在 codex-max 后端的用后端字段名，如 codexAppSessionDelete；只存页面本地的用页面键名）；
   * 先按新值发一次 persisted: false（这时读设置已是新值），写进后端后再发一次 persisted: true。
   * 跟着设置走的内置拓展订阅它，内核不再逐个点名功能。
   */
  function emitCodexPlusSettingsChanged(key, value, persisted) {
    if (typeof codexPlusEmitExtensionEvent === "function") codexPlusEmitExtensionEvent("settings/changed", [{ key, value, persisted: persisted === true }]);
  }

  /**
   * 启动期读取后端设置的重试间隔；返回 -1 表示停止。
   * 前 60 次每 250ms 一次（约 15 秒，覆盖常规启动）；之后按指数退避到 5 秒封顶再试 30 次，
   * 重启 Codex 后首次桥接超时、页面被启动壳自救重载这类慢启动也能补上设置与皮肤（#2680）。
   */
  function backendSettingsStartupRetryDelay(attempt) {
    if (attempt < 60) return 250;
    if (attempt >= 90) return -1;
    return Math.min(5000, 250 * 2 ** (attempt - 59));
  }

  function loadBackendSettingsForStartup(attempt = 0) {
    loadBackendSettings().then((loaded) => {
      if (loaded) {
        scan();
        return;
      }
      const delay = backendSettingsStartupRetryDelay(attempt);
      if (delay >= 0) {
        setTimeout(() => loadBackendSettingsForStartup(attempt + 1), delay);
      }
    });
  }

  let syncBackendSettingsInFlight = false;
  /** 已读到过的后端设置（对象引用，之后的写入都换新对象，不会改到它）；还没读到过时为 null。 */
  function codexPlusBackendSettingsSnapshot() {
    if (typeof codexPlusBackendSettingsLoaded === "undefined" || codexPlusBackendSettingsLoaded !== true) return null;
    return typeof codexPlusBackendSettings === "object" && codexPlusBackendSettings ? codexPlusBackendSettings : null;
  }

  async function syncBackendSettingsFromHeartbeat() {
    if (syncBackendSettingsInFlight) return false;
    syncBackendSettingsInFlight = true;
    try {
      // 记下读之前的设置：loadBackendSettingsState 换成新对象，旧引用里还是上一次的值。
      // 下面的 typeof 守卫：本段会被切片到只给了少量依赖的沙箱里测。
      const previous = codexPlusBackendSettingsSnapshot();
      const loaded = await loadBackendSettingsState();
      if (loaded) {
        syncOfficialUsagePolicy();
        const next = previous ? codexPlusBackendSettingsSnapshot() : null;
        // 启动期读取全部失败时，心跳是之后唯一的设置来源；跟着设置走的功能（含梦皮 #2680、对话宽度）由内置拓展订阅。
        emitCodexPlusSettingsLoaded("heartbeat", previous && next && typeof codexPlusChangedBackendSettingKeys === "function"
          ? codexPlusChangedBackendSettingKeys(previous, next)
          : undefined);
        // 管理器里改的设置：设置页开着时，开关与随总开关切换的说明也跟着变。
        syncCodexPlusBackendToggleButtons();
        renderCodexPlusMenu();
      }
      return loaded;
    } finally {
      syncBackendSettingsInFlight = false;
    }
  }

  async function setBackendSetting(key, value) {
    const seq = ++codexPlusBackendSettingsSeq;
    const keySeqs = setBackendSetting._keySeqs || (setBackendSetting._keySeqs = new Map());
    const pending = setBackendSetting._pending || (setBackendSetting._pending = new Map());
    const rollback = setBackendSetting._rollback || (setBackendSetting._rollback = new Map());
    const keySeq = (keySeqs.get(key) || 0) + 1;
    keySeqs.set(key, keySeq);
    const previous = typeof codexPlusBackendSettingsSnapshot === "function"
      ? codexPlusBackendSettingsSnapshot()
      : (typeof codexPlusBackendSettings === "object" && codexPlusBackendSettings ? codexPlusBackendSettings : null);
    if (!pending.has(key)) {
      const hadPrevious = Boolean(previous && Object.prototype.hasOwnProperty.call(previous, key));
      rollback.set(key, { hadPrevious, value: hadPrevious ? previous[key] : undefined });
    }
    pending.set(key, keySeq);
    codexPlusBackendSettings = { ...codexPlusBackendSettings, [key]: value };
    codexPlusBackendSettingsLoaded = true;
    if (typeof emitCodexPlusSettingsChanged === "function") emitCodexPlusSettingsChanged(key, value, false);
    refreshCodexPlusBackendToggles();
    try {
      const settings = await postJson("/settings/set", { [key]: value });
      const ok = Boolean(
        settings &&
        typeof settings === "object" &&
        settings.status !== "failed" &&
        ("enhancementsEnabled" in settings || Object.prototype.hasOwnProperty.call(settings, key)),
      );
      if (!ok) {
        throw new Error(settings?.message || "保存设置失败");
      }
      if (keySeq === keySeqs.get(key)) {
        pending.delete(key);
        rollback.delete(key);
        const merged = { ...codexPlusBackendSettings, ...settings };
        for (const pendingKey of pending.keys()) {
          if (Object.prototype.hasOwnProperty.call(codexPlusBackendSettings, pendingKey)) {
            merged[pendingKey] = codexPlusBackendSettings[pendingKey];
          }
        }
        codexPlusBackendSettings = merged;
        const persistedValue = Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : value;
        if (typeof emitCodexPlusSettingsChanged === "function") emitCodexPlusSettingsChanged(key, persistedValue, true);
      }
      return settings;
    } catch (error) {
      if (keySeq === keySeqs.get(key)) {
        const saved = rollback.get(key);
        pending.delete(key);
        rollback.delete(key);
        if (saved?.hadPrevious) {
          codexPlusBackendSettings = { ...codexPlusBackendSettings, [key]: saved.value };
          if (typeof emitCodexPlusSettingsChanged === "function") emitCodexPlusSettingsChanged(key, saved.value, false);
        } else {
          const reverted = { ...codexPlusBackendSettings };
          delete reverted[key];
          codexPlusBackendSettings = reverted;
          if (typeof loadBackendSettingsState === "function") {
            void loadBackendSettingsState().then((loaded) => {
              if (loaded) refreshCodexPlusBackendToggles();
            });
          }
        }
      }
      throw error;
    } finally {
      refreshCodexPlusBackendToggles();
    }
  }

  /**
   * 把直接写后端字段的开关同步成当前值。心跳每 5 秒也会调用，
   * 值没变就不写属性，避免无谓的 DOM 变更触发扫描。
   */
  function syncCodexPlusBackendToggleButtons() {
    document.querySelectorAll(".codex-plus-toggle[data-codex-backend-setting]").forEach((button) => {
      const key = button.getAttribute("data-codex-backend-setting");
      const enabled = String(!!codexPlusBackendSettings[key]);
      if (button.dataset.enabled === enabled) return;
      button.dataset.enabled = enabled;
      button.setAttribute("aria-checked", enabled);
    });
    syncCodexPlusSettingsCatalogDescriptions();
  }

  /** 刷新设置页的开关与菜单。跟着设置走的功能由内置拓展订阅 settings/loaded、settings/changed 自己对齐，这里不点名。 */
  function refreshCodexPlusBackendToggles() {
    syncCodexPlusBackendToggleButtons();
    if (typeof syncCodexPlusSshGuardThresholdControls === "function") syncCodexPlusSshGuardThresholdControls();
    renderCodexPlusMenu();
    scan();
  }

  // codex-max 的 logo（apps/codex-max-manager/src/assets/codex-plus-logo.png 缩到 48px），图标栏入口用。
  const codexPlusLogoDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAABGdBTUEAALGPC/xhBQAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAARGVYSWZNTQAqAAAACAABh2kABAAAAAEAAAAaAAAAAAADoAEAAwAAAAEAAQAAoAIABAAAAAEAAAAwoAMABAAAAAEAAAAwAAAAANs3bAwAAAHJaVRYdFhNTDpjb20uYWRvYmUueG1wAAAAAAA8eDp4bXBtZXRhIHhtbG5zOng9ImFkb2JlOm5zOm1ldGEvIiB4OnhtcHRrPSJYTVAgQ29yZSA2LjAuMCI+CiAgIDxyZGY6UkRGIHhtbG5zOnJkZj0iaHR0cDovL3d3dy53My5vcmcvMTk5OS8wMi8yMi1yZGYtc3ludGF4LW5zIyI+CiAgICAgIDxyZGY6RGVzY3JpcHRpb24gcmRmOmFib3V0PSIiCiAgICAgICAgICAgIHhtbG5zOmV4aWY9Imh0dHA6Ly9ucy5hZG9iZS5jb20vZXhpZi8xLjAvIj4KICAgICAgICAgPGV4aWY6Q29sb3JTcGFjZT4xPC9leGlmOkNvbG9yU3BhY2U+CiAgICAgICAgIDxleGlmOlBpeGVsWERpbWVuc2lvbj42NDwvZXhpZjpQaXhlbFhEaW1lbnNpb24+CiAgICAgICAgIDxleGlmOlBpeGVsWURpbWVuc2lvbj42NDwvZXhpZjpQaXhlbFlEaW1lbnNpb24+CiAgICAgIDwvcmRmOkRlc2NyaXB0aW9uPgogICA8L3JkZjpSREY+CjwveDp4bXBtZXRhPgohBDnEAAAO70lEQVRoBe1ZfYxc1X099703M7uz37tmbWNwvpqQYEgIBgIJCdAQUoJCSgIViSpS1YWglv+qNgpSIqq2EYRISQQoQlEai5oSiNoGUKzWpkCBJDSJFejiYIxtdm3vendnd3Zndr7nvXt7zp2ZYHttszUmUqVe7Xtv3nv3/u45v/v7um+B/+PN/K7xu69/fATp5gY07LS5/bndb3b+3xkBd9e1fYgWb3BJcotJkvcjsTM2dk87434cZoefMH+1rXwyZN5yAvk7rxwYCmqfcc7eaqzdCGfTiC1gHOB02DIS7ERottSDYGtmFPvNl3Y0V0rmLSPg7r6qB7Z0tXPuZiTxJ4yzxsUOhEzwrZMRAT5pXS25YNKE0aN89q+FTM+Owa88t6CeJ2qnnEALePF6WHsTbHIZUYWuSXACawzhBjBhCBMYXgErNs2ER5Nv2Cdkn9hVCXonu29FmH3Y3PFfvzkeiVNGIH/nxoEhE15BDH/pbHIRNZ4WMCslE4k3F15NIAIBGuU6KvkK+lYPwWQzQEwScQNokIiliZFIa0wwA2OfSSrxD57dsXv7FU8jPpzMKSHQuOP8i1P93V9F3LyKR+QI3DkBkK2LAEHzanhqVhrITxUxtTcPu1TBhvVppEdHgNNWAdkudiLjep2YEw51SBoJSvkyDk6Ux1854D7+ud2FfYcTiA6/ObnfRLp3zW3ojT7levvhhvqBNIE36m0CAQKaS1xtIDe+gEP78igVG4g5LBXQcvg8k5uFzeeBTDcwNAhz2hCDlMPs3hwm9pewVIwZdU2qHkXscGQ7BQSAoJkYzBaRHMrDZboQSKPD/TBRhKRcwczELI9FlItNbxUhTYgKhu0bQdKf4o9ZICHhGolPVYC5eZAr9kzVkJBomv0zqcDVTfpI9Lw7JQSIiutNM6FLukoFdk8J6EojGRzCPiLJ5wiKb0PavxpholmL0XPFFUjfchvszieBX/wEmHwFLqFbx9R4mSIpU6ukFWSsIvzlBFoSvdiTPhkLOmw9YbRUpCGRFPVCp6zvn0ZhroKIGozkwIxEjuASHgo8JoiQeu9GBJ//G+CvHwRG38Y+0oUB/3xUCjSO0HRoDY5GedIr4J66PMLz9lzgkj91xdWfsjnaMKOKqytISF/tiBOQlP4IPggjdL3nHFTm8qjPH0Czwaij6JNuwPQNw6VbJu6EnuM9ai+NJ0GnnKPbSRBg8v/GJR+0v6h+kdr6vDHJachQDMNhNMDctVjmUSORBu28Hf+pSxm9DUKcfuvtyKx5ByZ+tBm2Z0jMWsjkFD5XkDwJcCF9450yB7E7NLA8Qa+YADVo4rsv+lgQX3ALjfhKJp1Rac8q0BOo1046jWAVo85ANxyjS5QnkUIZ5XKMiF2ikKsQpTF0zoU8zmNkKvNe2YwvpfFEeYAH0YuLkpzSQcDQyh7H8IAVOLH7weVdmK9eYO+68OYwsdfRUfsY0zxwJ/CdldYSa+mlbRIx6RSyXJEPrBnE+L4lzE4UUG2Pk2rl9yH7OIJn4qPTZ+Gu3ASzfTPcgZdhmeiSJEUu1LGmEcFjNNI/dnOP3BDesbHvI6g0b6fX/R3N5UOmmWSsJpTGify3ZnqEcDFSUSDnYwjMpDC6rhcjp/dDvj0UVpHu7wUGR+nsBO1i9pI49n7fh2EuvhZY9XYUSTasF5jUqn4l2KHUbJot/zTXYMx9vS2jRVsz+O7VV6Gy+OeI48u4kANQLZMwuyYtjfvhHnRnOJ9To94UxM3bk57xvQgTokxF0clVq7yPUB98Fxof+TP0XnI1Iw8dn1lbYRN0dJgMkkoRwf234KWHHkGu3k1TMocqdXzyml3lsdfh+/U+/JYm+MW1Z+O18fuZQa5FkBqwnMy2NerTvPTFe9UzAYO0STERpVnLcGJDJ2XQbmnT67VFmHURbJPhs85EFmU4JoSdfAHFJzbD5g4y4fGZFMIizxmZTA1Rhv5EuZTgp6USjA2VFY5syx6YuNHn9u4fxI6dSF47BFeidkImEKV5lY9sgSpG1ii5PfNYZLo3VD4yNIcU+4kAfUHKb83OH/INIaHPKA84On92cBBnmH2IHv0yzAuPwlbKaD7+XZixbQyt7MO5tOpqGto5+5+HnUj3qBakOJY2IyGTJDA5DfT2sj4ZRsCDqkThQA77d80hN1vB2n6DwdIcayCGxFHadU8fl5HVMCtLAVBt5s1DpBhafO0vbbdNrfSrZzG57ZdY97UtcI89gOb0HmQuvwrRpdcDlSUmL0UgBdEgCOjTR6E9TimhdbE8RXQshbjSElyRxzRrmlrEqLLgi60m1VxrcIIa65jZHGsY1kIkYtashusm6RTjdr1GMppWnqDVay16tVjHwb2LOHhwCc3MINYwfJpUN6q5EuKt/4LKM0+gUDUoum7FNQ7X+NQKCWgq/VF7ztsmidBsDMHUcq2CTCne0e6TQRZkdp6imbjofC7H1VBWVnnMos509xA1CSbasJBwoYrZySVMHiihVKFyCCzqobkQY2xZbnNe1zCY5vvJRgopX4bwpXDQ3Y5uy02IziahQu91JhJ+lOITIUgQnyicJlEfhv/i64jWk8R/PAD85hlqvETT4YgZlsizc978gjPX0gxCHNo1RY2XUKnQtiknpAIs+yoPJI0aGqyllMe85dPkaADehNRXC5A0yOyotpyAgjW3d1RniwjB+mxICV6wCPBPGEUxNTSC4KJPAxv/AO7Fp+C+fRMj9iLNjyFTobdQgCuXMbHgMD7f5FACV/ZtK0blRVCvIHjsTmQK46hSfszpVaErE7fMh6hZU6Wi5Uvg3x9Byq8A3YaApXnhnV2ymKhwUsX0apMVBEsICvfm5XvxTia27vd8NJKHOt4HDJcBs61WLWb5qWtIzVKkH+tX2Ido4pt4CSPZCtad2cU9TUT+6icM7MUwzNn5NYaF71FtOQEJJ/LWlwKvbEznG3jevRuNL92L6PdvQNA7jJibj1grJZadprCnwZxaID17aYDmqHpGfaUYVSDqplJEBZ+/idmPq96VTcF2RahSgkwozSNGUKgm+N68DV7tTNW5HtOEDA3Ra8eDoDVwtnQ3o8Gln8GZn/gChvfswsEfP4zZl19Cz7ozCIB+4/2jDZoXv36MUsSph/7QnVaudcc3JNemirjSRKluMV6wmFqwyFC1oXG1ehI+XrX41md3lZ8Hyi1xXmbrtJwATUhakla8M3pBrLV4NZZ1CzXZ854NeO+X/x7vlu3Snm3MTXiqixqlNpU/NN4rtjWftK+F0PoLvG68gvhayVt34/MJitwUVZu09cAkDNHba3F4z6dfrvwbR2joMdtyAuom/O3uuno+EqGMzGyikGgdw6LKCFWSHhY7MGS6kfVAboqDmMzkyKwm5SvSvExHSbnFRKR4Q+F6lK8ySPB9lnaTmOjFUpK67bqXC3v56oTtmD4g+L/VFH909aWwOplC8Ow/ws1IJofxA0HL0QWEjxQ6Bpitv/IQzM3fhj37owTM+M5q0tu9yghB4UkK6TQNlb8p0kmbyhWMUsXBVUPznT4nunIBj2xfPSd7RuCSP+ak3VK6Pu309Xfh9LUZhDMvwr36n9x876TJRwiGV3NVuArqxIm9xWd7EagsvvQ6mLMuYQafR8DyYL5sUOCW1mvdoxaXtgfoXo2aiLhE/IKy3ybRjx6YXNIXuhO245iQ1MQ/bzv8wVIhPjQHU6AjU2a4MIN47ElM956P0269C139/B6kCKRGk3JJCUFXF8yHroEpzsD++t/5gqbkxYqEZLfNyYPXqRWdZGbezlhSraQtIyBLaD2UJM+jdVW4KyzB8nC93XhpqoGJoIIrb+InE1aWflclZCFLY42jYyNQEUTT4VAB9i+8NGFsEfErRyfnt1/fQf7C/qa66OvZdu/jX5b7gLajsldO2JqYgvnb5wWWyo5HUqqiyP1uQPPxJsEO2guYGsk8+T1+kfoZn/NeqlDy4/yC0/YsD1RGZ9thllmCctlBCmixdN2Mobx5w7ZsBfhxlapxXG9OSBaeCE8SzTve63XHDNpzCB19wi7Mo7nlmwgH0oguuhq4fBNHaaRktQ8PkvI0xmNUhGr/7PSltJo+ya2gLSPQiE2OaXxPyrgPKgvWhZGTWiGQgWo2z04/2cEHcj1kPOD7ZqGO5v59CA/sR/qFp5hK+/nq9Vih9Qja2LR63uYp25sOpaT5rMR/elRNF435jdsyExr8SWFfoZm9cbYe/W0lDiaUwLRF9/iJU0TESS5huG/F/EHecUtJMr7cIye9j5caqP33GGq//jmjCsOpuPPQR9uYN3L5mL91r0OrrXkmm27stYr9xh/t2Efhb9xeV81hfe9+tTL/zT2Np64Z7drOEkxl+Nu7A9cjtgIuElF/Fu9Yl8Lgwhgnr8EMr+N3UX4K2fYgt7ScW/tbgVa5TI3P0z0W6NcyRhH0J/+DQYM1fyV2S69W7SNbppOv3TdVe/YwOCf8uSI7++eLB85/f3dj00gq+WyvcWsSIou56U6vYSm9agBBN5159TuRDLwL1Yc3wy1xU9Pe3CsQCPJu7nEmiqxQOaN3Az7V6soMZxOMPVeI7/mHmURlA/ewx/gEdxwaKyLQGbvlvOyFZ/UmN56ZxvVDUbK+Qe1afvcJVw0hs5ZbSVa7lbFxVhoq7lq2pFWQaeyaZ72zFMhTPIk0mbBKn95VdQ/+cK75yO4qdvPVEo92QunMeuLr/4pAW1T0nXOzH/jYoNt0eir+XG9oRxV2E34CCXv4PYf/D7D6LySbd3IS4X8D8ErOYaLED118zpIwOZTgZ9sX7b2P55Pn+EhlA/diLevidcXtZAh0hIf3nt19waUj7k/Wpu0f9gcyLYu613enS8dcHPiPGUySwHxsD75SNQ/dOxX/kG7xGntK68p4J9XeDIHOhOb752Q3ntuf3Lgu424Yitx6VsT6mEd1trw0w3g/ljeNn85h69YC7n+6GP+Kg/lfEPI9Ca13Jtb1VBDoyAvv29Bz7sWD8aa1KXd9NrBr5LDaqO8tm52Pztjv33fAPsavnZMc8KaBdyZ9K67mnrOyF7z44cx3Dl2WGtt2XmrzRwdS53Mifl85pQp7K7AfKfNb78uuBTbIb/+/HU8D/wMq1TmUmouq+wAAAABJRU5ErkJggg==";
  let codexPlusBackendStatus = window.__codexPlusBackendStatus || { status: "checking", message: "正在检查后端…" };
  let codexPlusBackendCheckSeq = 0;
  let codexPlusBackendCheckInFlight = false;
  let codexPlusBackendFailureCount = 0;
  /** 上次心跳成功读取的设置版本。 */
  let codexPlusBackendSettingsRevision = "";
  const CODEX_PLUS_BACKEND_FAILURE_THRESHOLD = 3;
  // 桥接通道（binding）与后端可用性分开统计：HTTP 回落成功会让后端状态保持绿色，
  // 但桥接持续失败时必须把降级呈现出来，否则启动器侧的重注入修复循环对用户完全不可见（issue #2169）。
  let codexPlusBridgeFailureCount = 0;
  const CODEX_PLUS_BRIDGE_FAILURE_THRESHOLD = 3;
  const codexPlusBackendGeneration = (Number(window.__codexPlusBackendGeneration) || 0) + 1;
  window.__codexPlusBackendGeneration = codexPlusBackendGeneration;

  function recordCodexPlusBridgeHealth(field) {
    if (codexPlusBackendGeneration !== window.__codexPlusBackendGeneration) return;
    const health = window.__codexPlusBridgeHealth || (window.__codexPlusBridgeHealth = {});
    health[field] = Date.now();
  }

  function recordCodexPlusBridgeSuccess() {
    recordCodexPlusBridgeHealth("lastSuccessAt");
    if (codexPlusBackendGeneration === window.__codexPlusBackendGeneration) {
      const health = window.__codexPlusBridgeHealth || (window.__codexPlusBridgeHealth = {});
      health.failures = 0;
    }
    codexPlusBridgeFailureCount = 0;
  }

  function recordCodexPlusBridgeAttempt() {
    recordCodexPlusBridgeHealth("lastAttemptAt");
  }

  function recordCodexPlusBridgeFailure() {
    codexPlusBridgeFailureCount += 1;
    if (codexPlusBackendGeneration !== window.__codexPlusBackendGeneration) return;
    // 看门狗只能读到 window 上的 health 快照：不落 failures/lastFailureAt，
    // CDP 连接断掉后它会一直把“还在尝试”当成桥接存活，永久不重注入。
    const health = window.__codexPlusBridgeHealth || (window.__codexPlusBridgeHealth = {});
    health.lastFailureAt = Date.now();
    health.failures = codexPlusBridgeFailureCount;
  }

  function renderBackendStatus() {
    const bridgeDegraded = codexPlusBridgeFailureCount >= CODEX_PLUS_BRIDGE_FAILURE_THRESHOLD;
    const rawStatus = codexPlusBackendStatus.status || "failed";
    const status = bridgeDegraded && rawStatus === "ok" ? "degraded" : rawStatus;
    if (codexPlusBackendStatus.version) {
      codexPlusVersion = codexPlusBackendStatus.version;
      document.querySelectorAll("[data-codex-plus-version]").forEach((node) => {
        const version = `codex-max ${codexPlusVersion}`;
        if (node.textContent !== version) node.textContent = version;
      });
    }
    const labelFallback = status === "ok" ? "后端已连接" : status === "degraded" ? "桥接降级，自动修复中" : status === "checking" ? "正在检查后端…" : "未连接";
    const label = document.querySelector("[data-codex-backend-status]");
    if (label) {
      const message = status === "degraded" ? labelFallback : (codexPlusBackendStatus.message || labelFallback);
      if (label.dataset.status !== status) label.dataset.status = status;
      if (label.textContent !== message) label.textContent = message;
    }
    // 只跳过相同的写入，侧栏被原生页面重建后仍需初始化新节点。
    const title = status === "ok" ? "后端已连接" : status === "degraded" ? "后端可达，桥接降级，正在自动修复" : status === "checking" ? "正在检查后端" : "未连接";
    const updateIndicator = (indicator) => {
      if (indicator.dataset.status !== status) indicator.dataset.status = status;
      if (indicator.title !== title) indicator.title = title;
    };
    document.querySelectorAll("[data-codex-backend-indicator]").forEach(updateIndicator);
    const sidebarStatus = document.querySelector(`#${codexPlusSidebarNavId} .codex-plus-sidebar-nav-status`);
    if (sidebarStatus) updateIndicator(sidebarStatus);
  }

  function withBackendTimeout(request) {
    let timer;
    return Promise.race([
      request,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ status: "failed", message: "后端检查超时", timeout: true }), 2000);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async function checkBackendStatus() {
    if (codexPlusBackendCheckInFlight) return;
    codexPlusBackendCheckInFlight = true;
    const seq = ++codexPlusBackendCheckSeq;
    const wasReady = codexPlusBackendStatus?.status === "ok" && codexPlusBridgeFailureCount === 0;
    try {
      const nextStatus = await postJson("/backend/status", {});
      if (seq !== codexPlusBackendCheckSeq || codexPlusBackendGeneration !== window.__codexPlusBackendGeneration) return;
      if (nextStatus?.status === "ok") {
        codexPlusBackendFailureCount = 0;
        codexPlusBackendStatus = window.__codexPlusBackendStatus = nextStatus;
        // HTTP 回落也能返回 ok，但只有桥接真正恢复后才补拉失败的清单。
        if (codexPlusBridgeFailureCount === 0 && codexPlusSettingsCatalogStatus.status === "failed"
            && (!wasReady || codexPlusSettingsCatalogStatus.retryOnHeartbeat)) {
          void loadCodexPlusSettingsCatalog(true);
        }
        // 设置没变就不拉 /settings/get：那份 JSON 有 166 KB，五秒一次的编解码本身就够把
        // 渲染进程主线程切碎。后端在 status 里带上快照版本，这里只比对字符串。
        // 老后端不带版本（空串）时退回原来的每次全量拉取，行为不变。
        const revision = typeof nextStatus.settingsRevision === "string" ? nextStatus.settingsRevision : "";
        const settingsStale = !revision
          || !codexPlusBackendSettingsLoaded
          || revision !== codexPlusBackendSettingsRevision;
        if (settingsStale) {
          void syncBackendSettingsFromHeartbeat().then((loaded) => {
            if (loaded && codexPlusBackendGeneration === window.__codexPlusBackendGeneration) {
              codexPlusBackendSettingsRevision = revision;
            }
          }).catch(() => {});
        }
      } else {
        codexPlusBackendFailureCount += 1;
        sendCodexPlusDiagnostic("backend_check_failed", {
          status: nextStatus?.status || "unknown",
          message: nextStatus?.message || "",
          timeout: !!nextStatus?.timeout,
          consecutiveFailures: codexPlusBackendFailureCount,
        });
        if (codexPlusBackendFailureCount >= CODEX_PLUS_BACKEND_FAILURE_THRESHOLD) {
          codexPlusBackendStatus = window.__codexPlusBackendStatus = nextStatus;
        }
      }
      renderBackendStatus();
    } finally {
      codexPlusBackendCheckInFlight = false;
    }
  }

  async function openManagerFromCodex() {
    const result = await postJson("/manager/open", {});
    if (result.status === "ok") {
      showToast("管理工具已打开", null);
    } else {
      showToast(result.message || "打开管理工具失败", null);
    }
  }

  function scheduleBackendHeartbeat() {
    if (codexPlusBackendGeneration !== window.__codexPlusBackendGeneration) return;
    if (window.__codexPlusBackendHeartbeat &&
        window.__codexPlusBackendHeartbeatGeneration === codexPlusBackendGeneration) return;
    if (window.__codexPlusBackendHeartbeat) clearInterval(window.__codexPlusBackendHeartbeat);
    window.__codexPlusBackendHeartbeatGeneration = codexPlusBackendGeneration;
    window.__codexPlusBackendHeartbeat = setInterval(checkBackendStatus, 5000);
    checkBackendStatus();
  }

  /** 左面板内容：设置页的分组导航（分组从 root 里已渲染的页面读）。 */
  function renderCodexPlusPageNavItems(tab, root = document) {
    return renderCodexPlusSettingsNavItems(root);
  }

  /**
   * 页面模式下把单栏内容改造成两栏：左面板 + 右内容区。
   *
   * 只搬动已有的 .codex-plus-modal-body，不重建里面那些 data-codex-* 挂载点，
   * 免得各类 toggle 的 querySelector 找不到目标。
   */
  function installCodexPlusPageLayout(overlay, tab) {
    if (!overlay || overlay.querySelector(".codex-plus-page-layout")) return;
    const content = overlay.querySelector(".codex-plus-modal-content");
    const body = content?.querySelector(".codex-plus-modal-body");
    if (!content || !body) return;
    const layout = document.createElement("div");
    layout.className = "codex-plus-page-layout";
    const main = document.createElement("div");
    main.className = "codex-plus-page-main";
    // 设置页的左面板是分组导航（和 Codex 自己的设置页一样，右边一次只看一组）。
    if (tab === "home") {
      const nav = document.createElement("nav");
      nav.className = "codex-plus-page-nav";
      nav.setAttribute("aria-label", "codex-max 设置分组");
      nav.innerHTML = `
        <div class="codex-plus-page-nav-header" data-codex-plus-settings-nav-header="true"></div>
        <div class="codex-plus-page-nav-body" data-codex-plus-page-nav-body="true">${renderCodexPlusPageNavItems(tab, overlay)}</div>
      `;
      // 版本号与后端状态点放在左栏顶上，右边只留当前分组。
      const header = content.querySelector(".codex-plus-modal-header");
      if (header) nav.firstElementChild.appendChild(header);
      body.querySelector(".codex-plus-settings")?.setAttribute("data-codex-plus-settings-paged", "true");
      layout.appendChild(nav);
    }
    content.appendChild(layout);
    layout.appendChild(main);
    main.appendChild(body);
    if (tab === "home") syncCodexPlusSettingsGroups(overlay);
  }

  /** 左面板内容随当前分组刷新（切 tab 后调用）。 */
  function refreshCodexPlusPageNav(tab = "home") {
    const body = document.querySelector("[data-codex-plus-page-nav-body]");
    if (!body) return;
    body.innerHTML = renderCodexPlusPageNavItems(tab);
    if (tab === "home" && typeof syncCodexPlusSettingsGroups === "function") syncCodexPlusSettingsGroups();
  }

  function selectCodexPlusTab(tab) {
    const normalized = codexPlusModalTab(tab);
    document.querySelectorAll(".codex-plus-modal-content").forEach((modal) => {
      modal.dataset.codexPlusActiveTab = normalized;
    });
    document.querySelectorAll("[data-codex-plus-panel]").forEach((panel) => {
      panel.hidden = codexPlusModalTab(panel.getAttribute("data-codex-plus-panel")) !== normalized;
    });
    refreshCodexPlusPageNav(normalized);
  }

  /** rail 入口对应一个页面，激活态用 tab 判断。 */
  function codexPlusActiveEntry() {
    const overlay = document.querySelector(`.${codexPlusPageClass}`);
    if (!overlay) return null;
    return "home";
  }

  function setCodexPlusSidebarNavActive(active, entry = "home") {
    const nav = document.getElementById(codexPlusSidebarNavId);
    const button = nav?.querySelector("button");
    if (button) {
      const on = Boolean(active) && entry === "home";
      button.dataset.active = String(on);
      if (on) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    // codex-max 入口在设置页和收进它里面的页面（供应商、远程控制）打开时都亮。
    [
      [codexPlusRailNavId, ["home"]],
    ].forEach(([id, entries]) => {
      const railButton = document.querySelector(`#${id} > button`);
      if (!railButton) return;
      const on = Boolean(active) && entries.includes(entry);
      railButton.dataset.active = String(on);
      if (on) railButton.setAttribute("aria-current", "page");
      else railButton.removeAttribute("aria-current");
      // 原生 rail 按钮的选中色由 data-selected 驱动（且需无 data-suppress-active-style）。
      if (on) railButton.setAttribute("data-selected", "");
      else railButton.removeAttribute("data-selected");
    });
    // 关闭页面或切回内置入口时，一并清掉拓展入口残留的选中态，避免切回首页后图标栏仍亮灰底。
    document.querySelectorAll?.('[data-codex-plus-ext-rail-active="true"]').forEach((node) => {
      node.removeAttribute("data-codex-plus-ext-rail-active");
      const extButton = node.querySelector("button") || node;
      if (!extButton) return;
      if (extButton.dataset) extButton.dataset.active = "false";
      extButton.removeAttribute("data-selected");
      extButton.removeAttribute("aria-current");
    });
    syncCodexPlusRailNativeSelection();
  }

  /**
   * 我们的页面是叠加在 Codex 上的，Codex 不知道，所以它自己那个 destination
   * 的选中态会一直留着，表现为 rail 上同时亮两个。页面打开时给根节点打标记，
   * 由 CSS 把原生选中项压成未选中；关掉即移除标记，原生状态自动恢复。
   *
   * 未选中的颜色取自当前主题下真实的未选中项，避免把深浅色写死。
   */
  function syncCodexPlusRailNativeSelection() {
    const root = document.documentElement;
    if (!root) return;
    const open = Boolean(document.querySelector(`.${codexPlusPageClass}`));
    syncCodexPlusPagePopupStyle(open);
    syncCodexPlusPageNativeSidebar();
    if (!open) {
      root.removeAttribute("data-codex-plus-page-open");
      root.style.removeProperty("--codex-plus-rail-dim");
      return;
    }
    const rail = document.querySelector(codexPlusRailSelector);
    const unselected = rail?.querySelector(`${codexPlusRailDestinationSelector}:not([aria-current="page"])`);
    const dim = unselected ? getComputedStyle(unselected).color : "";
    if (dim) root.style.setProperty("--codex-plus-rail-dim", dim);
    root.setAttribute("data-codex-plus-page-open", "");
    // 先应用标题栏的置顶样式，再检测原生返回按钮是否仍被遮住。
    syncCodexPlusPageBackButton();
  }

  /**
   * 「原生外壳 + 侧栏展开」的页面开着时给根节点打标记，CSS 据此藏起被页面透出来的原生会话列表和页面内容。
   * 不写成 html:has(页面…)：根节点上的 :has() 会让页面任何一处增删节点都重算几百个元素的样式，
   * 而聊天滚动、流式输出一直在增删节点。只在状态变化时写 DOM。
   */
  function syncCodexPlusPageNativeSidebar() {
    const root = document.documentElement;
    if (!root) return;
    const on = Boolean(document.querySelector(`.${codexPlusPageClass}[data-codex-plus-surface="native"][data-codex-plus-sidebar="open"]`));
    if (on === root.hasAttribute("data-codex-plus-page-native-sidebar")) return;
    if (on) root.setAttribute("data-codex-plus-page-native-sidebar", "");
    else root.removeAttribute("data-codex-plus-page-native-sidebar");
  }

  function codexPlusVisibleTitlebar() {
    return Array.from(document.querySelectorAll("[data-app-shell-titlebar]")).find((node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0
        && rect.left < window.innerWidth && rect.top < window.innerHeight && !node.closest?.("[inert]");
    }) || null;
  }

  function positionCodexPlusPage(overlay) {
    if (!overlay?.classList?.contains(codexPlusPageClass)) return;
    const sidebar = document.querySelector("aside.app-shell-left-panel");
    const rect = sidebar?.getBoundingClientRect?.();
    const main = document.querySelector("main");
    const rail = document.querySelector(codexPlusRailSelector);
    const railRect = rail?.getBoundingClientRect?.();
    const zoom = codexPlusWindowZoom();
    const pageSurface = document.querySelector('[class*="_PageSurface_"], [class^="PageSurface-"], [class*=" PageSurface-"]');
    // 26.1117 起的外壳没有 _PageSurface_：原生内容面板 [data-app-shell-surface-backing] 从窗口顶边铺起，
    // 顶部那条标题栏（侧栏开关、前进后退，可拖动窗口）是透明地叠在面板与侧栏上的。
    // overlay 若仍从标题栏下沿开始，上面就露出一条「侧栏那段发灰、面板那段发黑、拐角落在侧栏右边」的
    // 原生底色——用户截图圈出的「顶上多出来一块黑的」就是它。这种外壳下改成和原生面板一样从标题栏
    // 顶边铺起，由 CSS 把标题栏抬到 overlay 之上，内容整体下移标题栏的高度，按钮和拖动都照旧。
    // 外壳里常同时挂着两个标题栏，前一个是 0×0 的空壳，要取真正有尺寸的那个。
    const titlebar = pageSurface ? null : codexPlusVisibleTitlebar();
    const titlebarRect = titlebar?.getBoundingClientRect?.();
    const backing = titlebarRect && titlebarRect.height > 0
      ? document.querySelector("[data-app-shell-surface-backing]")
      : null;
    const backingRect = backing?.getBoundingClientRect?.();
    const underTitlebar = Boolean(backingRect && backingRect.height > 0 && backingRect.top <= titlebarRect.top);
    const hasNavigationRail = Boolean(railRect && railRect.width > 0);
    // 有图标栏时从图标栏右边铺起，覆盖中间的原生内容侧栏。
    // 没有图标栏的降级外壳把原生功能菜单放在宽侧栏里，必须保留它，所以仍从 aside 右边铺起。
    const left = hasNavigationRail
      ? Math.max(0, railRect.right)
      : (rect && rect.width > 0 ? Math.max(0, rect.right) : 0);
    // 量出来的是视觉坐标，而 overlay 在缩放空间里布局，所以统一折算成布局坐标。
    // CSS 的 calc(100vw / zoom - left) 用的也是这个空间的量，两边才配得上。
    const layoutLeft = zoom === 1 ? left : left / zoom;
    overlay.style.setProperty("--codex-plus-page-left", `${layoutLeft}px`);
    overlay.style.left = `${layoutLeft}px`;
    // 旧外壳：官方顶部有一条 header（返回/前进/隐藏侧边栏），图标栏与侧边栏都从它的下沿开始。
    // 我们的 overlay 若从 y=0 铺满就会把整条 header 盖住——用户反馈「比官方少了一条顶部栏」
    // 就是这个原因。这里同样量图标栏的顶边（而非硬编码高度），让 overlay 从 header 下沿开始。
    const top = underTitlebar
      ? Math.max(0, titlebarRect.top)
      : railRect && railRect.height > 0
        ? Math.max(0, railRect.top)
        : (rect && rect.height > 0 ? Math.max(0, rect.top) : 0);
    const layoutTop = zoom === 1 ? top : top / zoom;
    overlay.style.setProperty("--codex-plus-page-top", `${layoutTop}px`);
    overlay.style.top = `${layoutTop}px`;
    const insetTop = underTitlebar ? Math.max(0, titlebarRect.bottom - top) : 0;
    overlay.style.setProperty("--codex-plus-page-inset-top", `${zoom === 1 ? insetTop : insetTop / zoom}px`);
    if (underTitlebar) overlay.dataset.codexPlusTitlebar = "inset";
    else delete overlay.dataset.codexPlusTitlebar;
    // 右侧与下方官方各留了一圈槽：整行的 [data-app-shell-workspace-row] 比视口小
    // （真机 1715x984 / 视口 1719x988，即右、下各 4px），官方内容面板正好收在行的右下角。
    // 我们原先 right/bottom 都贴 0，于是比官方多占这 4px。这里量取而不是硬编码 4。
    const row = document.querySelector("[data-app-shell-workspace-row]");
    const rowRect = row?.getBoundingClientRect?.();
    const rightGutter = rowRect && rowRect.width > 0 ? Math.max(0, window.innerWidth - rowRect.right) : 0;
    const bottomGutter = rowRect && rowRect.height > 0 ? Math.max(0, window.innerHeight - rowRect.bottom) : 0;
    const layoutRight = zoom === 1 ? rightGutter : rightGutter / zoom;
    const layoutBottom = zoom === 1 ? bottomGutter : bottomGutter / zoom;
    overlay.style.setProperty("--codex-plus-page-right", `${layoutRight}px`);
    overlay.style.setProperty("--codex-plus-page-bottom", `${layoutBottom}px`);
    overlay.style.right = `${layoutRight}px`;
    overlay.style.bottom = `${layoutBottom}px`;
    // 圆角同样量取官方面板自身的值，不写死 12px。
    // 这里量的是 _PageSurface_：官方那个与我们 overlay 同格子的页面面板（rect 都是
    // [52, 44, 1663, 940]），它四角同为 12px，左侧那一角也真实可见——真机像素扫描确认
    // 官方左边缘从 y=44 的 x=62 收到 y=54 的 x=52，是一条完整的弧。
    // 别改用 main[data-app-shell-main-surface] 的 --app-shell-main-surface-clip-start-radius：
    // 那个元素左边缘在 362（缩在侧边栏后面），左侧还用 inset 负内缩把圆角裁掉，start 恒为 0，
    // 会让人误判左侧不该圆——第一版就是这么写错的，用户反馈「少一个圆角」正是缺了左边两个角。
    // 类名是 CSS Modules 的哈希名，但 PageSurface 这个名字稳定，且不会命中 PageSurfaceLayout
    //（新旧两种哈希格式 `_PageSurface_xx` / `PageSurface-xx` 都认，#2893）。量到的是视觉值，同样折算成布局坐标。
    // 读不到就保持 0，不做猜测。
    // 新外壳没有 _PageSurface_，量原生面板 backing：它只圆起始一侧（右、下贴着窗口边）。
    // 侧栏开着时 backing 起点在侧栏右边、比我们靠右，我们这块就像面板提前从图标栏边上开始，左侧照它圆；
    // 侧栏收起时 backing 一直铺到图标栏底下，我们与它连成一片，左侧不圆，免得多出一道拐角。
    const pageSurfaceStyle = pageSurface ? getComputedStyle(pageSurface) : null;
    const mainSurfaceStyle = (() => {
      const main = document.querySelector("main[data-app-shell-main-surface]");
      return main ? getComputedStyle(main) : null;
    })();
    const radius = underTitlebar
      ? (backingRect.left > left + 1 ? parseFloat(getComputedStyle(backing).borderTopLeftRadius || "") || 0 : 0)
      : parseFloat(pageSurfaceStyle?.borderTopLeftRadius || "") ||
        parseFloat(mainSurfaceStyle?.getPropertyValue("--app-shell-main-surface-clip-end-radius") || "") ||
        0;
    const layoutRadius = zoom === 1 ? radius : radius / zoom;
    overlay.style.setProperty("--codex-plus-page-radius", `${layoutRadius}px`);
    if (underTitlebar) overlay.style.setProperty("--codex-plus-page-radius-end", "0px");
    else overlay.style.removeProperty("--codex-plus-page-radius-end");
    // 新外壳的原生页面整块就是面板一个底色（侧栏收起时连图标栏底下都是它）。
    // 我们的页面底、左栏、顶栏统一取面板的实际颜色，不再用比它深的正文令牌和比它浅的侧栏令牌。
    // 面板被皮肤画成透明时不取，免得页面透出底下的原生内容。
    const surface = underTitlebar ? getComputedStyle(backing).backgroundColor : "";
    if (surface && !/^transparent$|,\s*0\)$|\/\s*0\)$/.test(surface)) {
      overlay.style.setProperty("--codex-plus-shell-surface", surface);
      overlay.dataset.codexPlusSurface = "native";
    } else {
      overlay.style.removeProperty("--codex-plus-shell-surface");
      delete overlay.dataset.codexPlusSurface;
    }
    // 有图标栏时看 backing 是否从图标栏右边开始；没有图标栏的降级外壳不参与覆盖，
    // 原生宽侧栏里的功能菜单必须保留，codex-max 左栏改在页面内部正常排版。
    const sidebarOpen = underTitlebar && hasNavigationRail && backingRect.left > left + 1;
    // 侧栏展开时原生面板从侧栏右边起：记下侧栏宽度，CSS 让有左栏的页面照原生「左灰右黑带圆角」画。
    if (sidebarOpen) {
      overlay.dataset.codexPlusSidebar = "open";
      const sidebarWidth = backingRect.left - left;
      overlay.style.setProperty("--codex-plus-native-sidebar-width", `${zoom === 1 ? sidebarWidth : sidebarWidth / zoom}px`);
    } else if (underTitlebar && hasNavigationRail) {
      // 侧栏收起时原生侧栏是悬浮的：鼠标移到图标栏入口上才浮出一张卡片，宽 = 侧栏宽 − 左边 4px 的缝。
      // 收起后原生侧栏仍按原宽排着（只是被裁掉），量它；左栏照着浮（installCodexPlusNavPeek）。
      overlay.dataset.codexPlusSidebar = "floating";
      overlay.style.removeProperty("--codex-plus-native-sidebar-width");
      const navWidth = document.querySelector("[data-sidebar-navigation-root]")?.getBoundingClientRect().width || 0;
      if (navWidth > 4) overlay.style.setProperty("--codex-plus-native-peek-width", `${(zoom === 1 ? navWidth : navWidth / zoom) - 4}px`);
      else overlay.style.removeProperty("--codex-plus-native-peek-width");
    } else if (underTitlebar) {
      // 降级外壳没有图标栏：overlay 已在原生侧栏右边，codex-max 左栏作为页面内部一列，
      // 不能隐藏原生侧栏，也不能误用 floating（那会把整列导航藏起来）。
      overlay.dataset.codexPlusSidebar = "detached";
      overlay.style.removeProperty("--codex-plus-native-sidebar-width");
      overlay.style.removeProperty("--codex-plus-native-peek-width");
    } else {
      delete overlay.dataset.codexPlusSidebar;
      overlay.style.removeProperty("--codex-plus-native-sidebar-width");
      overlay.style.removeProperty("--codex-plus-native-peek-width");
    }
    syncCodexPlusPageNativeSidebar();
    // 侧栏开合时 aside 本身的尺寸不一定变，原生面板 backing 的宽度一定变，所以也盯着它。
    const surfaceBacking = document.querySelector("[data-app-shell-surface-backing]");
    if (window.__codexPlusPageLayoutObserver &&
        (window.__codexPlusPageLayoutTargets?.main !== main ||
         window.__codexPlusPageLayoutTargets?.sidebar !== sidebar ||
         window.__codexPlusPageLayoutTargets?.rail !== rail ||
         window.__codexPlusPageLayoutTargets?.backing !== surfaceBacking ||
         window.__codexPlusPageLayoutTargets?.titlebar !== titlebar)) {
      window.__codexPlusPageLayoutObserver.disconnect();
      for (const target of new Set([main, sidebar, rail, surfaceBacking, titlebar])) {
        if (target) window.__codexPlusPageLayoutObserver.observe(target);
      }
      window.__codexPlusPageLayoutTargets = { overlay, main, sidebar, rail, backing: surfaceBacking, titlebar };
      observeCodexPlusTitlebarChanges(overlay);
    }
  }

  /**
   * 页面开着时 Codex 可能整块重建外壳：图标栏、原生面板都换成新节点。ResizeObserver 还盯着旧节点，
   * 页面就停在重建那一刻量到的位置——实测重建中途量到的全是 0，页面从窗口左上角铺满，
   * 盖住图标栏和标题栏，顶上的切换压在红绿灯底下。每轮扫描比一下量的还是不是现在这批节点，换了就重量。
   */
  function refreshCodexPlusPagePosition() {
    // 页面若没走关页流程就被摘掉，根节点上的标记会一直藏着原生内容；每轮扫描对一次。
    syncCodexPlusPageNativeSidebar();
    const overlay = document.querySelector(`.${codexPlusPageClass}`);
    if (!overlay) return;
    const targets = window.__codexPlusPageLayoutTargets || {};
    const pageSurface = document.querySelector('[class*="_PageSurface_"], [class^="PageSurface-"], [class*=" PageSurface-"]');
    const titlebar = pageSurface ? null : codexPlusVisibleTitlebar();
    if (targets.rail === document.querySelector(codexPlusRailSelector)
      && targets.backing === document.querySelector("[data-app-shell-surface-backing]")
      && targets.main === document.querySelector("main")
      && targets.sidebar === document.querySelector("aside.app-shell-left-panel")
      && targets.titlebar === titlebar) return;
    positionCodexPlusPage(overlay);
    syncCodexPlusPageBackButton(true);
  }

  // 只在覆盖页打开时观察标题栏及其祖先。标题栏被隐藏、切换层级或原生按钮重新禁用时，
  // 直接校正当前页面，不让对话区的文字和样式变化触发全页扫描。
  function observeCodexPlusTitlebarChanges(overlay) {
    window.__codexPlusHeaderObserver?.disconnect();
    const observer = new MutationObserver((records) => {
      if (!overlay.isConnected || window.__codexPlusHeaderObserver !== observer) return;
      const layout = records.some(({ attributeName }) => ["hidden", "inert", "style", "class"].includes(attributeName));
      if (layout) positionCodexPlusPage(overlay);
      if (layout || records.some(({ target, attributeName }) =>
        target === window.__codexPlusPageBackButtonState?.button && target.hasAttribute(attributeName))) {
        syncCodexPlusPageBackButton(layout);
      }
    });
    window.__codexPlusHeaderObserver = observer;
    const layoutAttributes = ["hidden", "inert", "style", "class"];
    const ancestors = new Set();
    for (const header of document.querySelectorAll(selectors.appHeader)) {
      if (overlay.contains(header)) continue;
      observer.observe(header, {
        subtree: true, attributes: true,
        attributeFilter: [...layoutAttributes, "disabled", "aria-disabled", "data-disabled", "tabindex"],
      });
      for (let node = header.parentElement; node && node !== document.body; node = node.parentElement) {
        ancestors.add(node);
      }
    }
    for (const node of ancestors) observer.observe(node, { attributes: true, attributeFilter: layoutAttributes });
  }

  function observeCodexPlusPageLayout(overlay) {
    window.__codexPlusPageLayoutObserver?.disconnect();
    window.removeEventListener("resize", window.__codexPlusPageResizeHandler);
    const reposition = () => {
      if (overlay.isConnected) {
        positionCodexPlusPage(overlay);
        syncCodexPlusPageBackButton(true);
      }
    };
    window.__codexPlusPageLayoutObserver = new ResizeObserver(reposition);
    window.__codexPlusPageLayoutTargets = {};
    window.__codexPlusPageResizeHandler = reposition;
    window.addEventListener("resize", reposition);
    positionCodexPlusPage(overlay);
    installCodexPlusNavPeek();
  }

  /**
   * 侧栏收起时照原生悬浮：鼠标停在图标栏的哪个入口上，就浮出那个入口自己的侧栏卡片，换一个入口卡片跟着换，
   * 移开一会儿收起。当前页面的入口（以及窗口左边缘 4px）浮出页面自己的左栏（CSS 见 data-codex-plus-sidebar="floating"，
   * 这里打 data-codex-plus-nav-peek）；别的入口——没打开的、或者正在看原生页面时——浮出独立卡片（showCodexPlusRailPeek）。
   * 侧栏展开时不浮，和原生一样。
   * 只认 pointermove / 离开窗口，监听挂在 document 上；同一代注入只装一次，重复注入时换成新一代的处理函数。
   */
  function installCodexPlusNavPeek() {
    if (window.__codexPlusNavPeekHandler && window.__codexPlusNavPeekGeneration === codexPlusBackendGeneration) return;
    document.removeEventListener("pointermove", window.__codexPlusNavPeekHandler, true);
    document.removeEventListener("pointerout", window.__codexPlusNavPeekHandler, true);
    window.__codexPlusNavPeekGeneration = codexPlusBackendGeneration;
    // shown / pending：null 是收起，"page" 是页面自己的左栏，其余是图标栏入口的 id（独立卡片）。
    let shown = null;
    let pending = null;
    let timer = null;
    const pageCard = () => {
      const overlay = document.querySelector(`.${codexPlusPageClass}[data-codex-plus-sidebar="floating"]`);
      const card = overlay?.querySelector(".codex-plus-modal-content > .codex-plus-page-layout > .codex-plus-page-nav");
      return card ? { overlay, card } : null;
    };
    // 原生悬浮卡片开着（收起动画没走完也算）：卡片上带着 popover 底色。
    const nativePeekOpen = () => Boolean(document.querySelector('[data-sidebar-navigation-root][class*="sidebar-popover-background"]'));
    // 原生在入口之间换卡片只换内容、不重播开合动画：卡片已经浮着（我们的或原生的）时换成我们的另一张就直接换（snap）。
    // 只有从无到有、从有到无才淡入淡出。
    const apply = (next, snap) => {
      timer = null;
      const page = pageCard();
      if (next === "page" && !page) next = null;
      if (next !== null && next !== "page" && !showCodexPlusRailPeek(next, true, snap)) next = null;
      if (next === null || next === "page") hideCodexPlusRailPeek(snap);
      if (page) {
        if (snap) page.card.style.transition = "none";
        if (next === "page") page.overlay.dataset.codexPlusNavPeek = "true";
        else delete page.overlay.dataset.codexPlusNavPeek;
        if (snap) {
          void page.card.offsetWidth;
          page.card.style.removeProperty("transition");
        }
      }
      shown = next;
    };
    window.__codexPlusNavPeekHandler = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const leavingWindow = event.type === "pointerout" && !event.relatedTarget;
      const railButton = target?.closest("[data-codex-plus-rail] > button");
      // 鼠标每动一下都会进来：不在图标栏、我们的页面或窗口左边缘上时，不必查整页有没有左栏卡片。
      const page = railButton || event.clientX <= 4 || target?.closest(`.${codexPlusPageClass}`) ? pageCard() : null;
      const peek = document.getElementById(codexPlusRailPeekId);
      let next = null;
      if (!leavingWindow) {
        if (railButton) {
          // 收进 codex-max 的页面（供应商等）最左边也是 codex-max 的分组栏，所以和设置页一样浮它自己的左栏。
          if (codexPlusSidebarFloating()) next = page && railButton.getAttribute("aria-current") === "page" ? "page" : railButton.parentElement.id;
        } else if (page?.card.contains(target)) next = "page";
        else if (peek?.dataset.open === "true" && peek.contains(target)) next = shown;
        else if (page && event.clientX <= 4) next = "page";
      }
      if (next === shown) {
        clearTimeout(timer);
        timer = null;
        return;
      }
      if (timer && next === pending) return;
      clearTimeout(timer);
      pending = next;
      // 卡片浮着时换入口是立刻的。移到原生入口上时我们的马上收；原生卡片要等一下才出来（从无到有，带动画），我们的照常淡出，不留空档。
      const swapping = next !== null && (shown !== null || nativePeekOpen());
      const delay = next === null
        ? (target?.closest(codexPlusRailDestinationSelector) ? 0 : 250)
        : (swapping || page?.card.contains(target) ? 0 : 120);
      timer = setTimeout(() => apply(next, swapping), delay);
    };
    document.addEventListener("pointermove", window.__codexPlusNavPeekHandler, true);
    document.addEventListener("pointerout", window.__codexPlusNavPeekHandler, true);
  }

  /** 侧栏收起：原生面板一直铺到图标栏右边（展开时它从侧栏右边起）。旧外壳没有这块面板，不算。 */
  function codexPlusSidebarFloating() {
    const rail = document.querySelector(codexPlusRailSelector)?.getBoundingClientRect();
    const backing = document.querySelector("[data-app-shell-surface-backing]")?.getBoundingClientRect();
    return Boolean(rail?.width > 0 && backing?.width > 0 && backing.left <= rail.right + 1);
  }

  const codexPlusRailPeekId = "codex-plus-rail-peek";

  /**
   * 图标栏入口的悬浮卡片内容：标题、左栏条目和点一项要做的事（打开那一页并停在那一组）。
   * 条目和页面里的左栏同一套标记，样式也共用（10-style.js 里 .codex-plus-rail-peek-content）。
   */
  function codexPlusRailPeekSpec(railId, load = true) {
    // 条目要等后台读完（设置项清单、用户拓展）：读完时卡片还开着就照新数据重画（重画不再触发读取）。
    const refreshAfter = (loader) => {
      if (!load) return;
      Promise.resolve(loader()).then(() => {
        const peek = document.getElementById(codexPlusRailPeekId);
        if (peek?.dataset.open === "true" && peek.dataset.railId === railId) showCodexPlusRailPeek(railId, false);
      }, () => {});
    };
    if (railId === codexPlusRailNavId) {
      if (!codexPlusSettingsCatalog) refreshAfter(loadCodexPlusSettingsCatalog);
      return {
        label: "codex-max 设置分组",
        titleHtml: `codex-max ${escapeHtml(codexPlusVersion)}`,
        attrs: ' data-codex-plus-active-tab="home" data-codex-plus-section-nav="true"',
        items: codexPlusSettingsPeekNavItems(),
        pick(button) {
          const id = button.getAttribute("data-codex-plus-settings-nav");
          if (!id) return;
          openCodexPlusPage();
          selectCodexPlusSettingsGroup(id);
        },
      };
    }
    return null;
  }

  /**
   * 设置页没打开时的分组导航：分组外壳照设置页的顺序拼一份（不画里面的设置项），
   * 交给 renderCodexPlusSettingsNavItems，小标题、图标、选中态和页面里的左栏一样。
   */
  function codexPlusSettingsPeekNavItems() {
    const catalog = codexPlusSettingsCatalog;
    const groups = catalog
      ? catalog.groups.map((group) => renderCodexPlusSettingsGroup(group.id, group.title, "")).join("")
      : renderCodexPlusSettingsGroup("core", "常规", "");
    const menu = codexPlusExtensionItems(codexPlusRegistry.menuItems).length ? '<div data-codex-plus-ext-menu="true"></div>' : "";
    const root = document.createElement("div");
    root.innerHTML = `<div data-codex-plus-panel="home">${groups}${renderCodexPlusSettingsSectionGroups()}${renderCodexPlusSettingsGroup("ext-menu", "拓展设置", menu)}${renderCodexPlusSettingsGroup("tools", "工具与关于", "")}</div>`;
    return renderCodexPlusSettingsNavItems(root);
  }

  /**
   * 浮出入口的独立卡片，位置照原生悬浮侧栏：图标栏右边起，上下左各留 4px，宽 = 原生侧栏宽 − 4。
   * snap：从另一张浮着的卡片换过来，直接出现，不淡入。
   */
  function showCodexPlusRailPeek(railId, load = true, snap = false) {
    const spec = codexPlusRailPeekSpec(railId, load);
    const rail = document.querySelector(codexPlusRailSelector)?.getBoundingClientRect();
    if (!spec || !rail || rail.width <= 0) return false;
    let peek = document.getElementById(codexPlusRailPeekId);
    // 上一代注入留下的卡片绑着旧闭包，换掉。
    if (peek && peek.__codexPlusGeneration !== codexPlusBackendGeneration) {
      peek.remove();
      peek = null;
    }
    if (!peek) {
      peek = document.createElement("div");
      peek.id = codexPlusRailPeekId;
      peek.__codexPlusGeneration = codexPlusBackendGeneration;
      peek.className = "codex-plus-rail-peek";
      markCodexPlusExtensionNode(peek, "builtin-rail-peek");
      peek.addEventListener("click", (event) => {
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        const pick = peek.__codexPlusPick;
        if (!button || !pick) return;
        hideCodexPlusRailPeek(true);
        pick(button);
        // 新开的页面左栏接着浮在鼠标底下，和在原生卡片里点一项一样。
        const overlay = document.querySelector(`.${codexPlusPageClass}[data-codex-plus-sidebar="floating"]`);
        if (overlay) overlay.dataset.codexPlusNavPeek = "true";
      });
      document.body.appendChild(peek);
    }
    applyCodexPlusTheme(peek);
    const zoom = applyCodexPlusZoom(peek);
    const navWidth = document.querySelector("[data-sidebar-navigation-root]")?.getBoundingClientRect().width || 288;
    peek.style.left = `${(rail.right + 4) / zoom}px`;
    peek.style.top = `${(rail.top + 4) / zoom}px`;
    peek.style.bottom = `${(window.innerHeight - rail.bottom + 4) / zoom}px`;
    peek.style.width = `${(navWidth - 4) / zoom}px`;
    peek.innerHTML = `<div class="codex-plus-rail-peek-content"${spec.attrs}><nav class="codex-plus-page-nav" aria-label="${escapeHtml(spec.label)}">
      <div class="codex-plus-page-nav-header"><div class="codex-plus-page-nav-title">${spec.titleHtml}</div></div>
      <div class="codex-plus-page-nav-body">${spec.items}</div></nav></div>`;
    peek.__codexPlusPick = spec.pick;
    peek.dataset.railId = railId;
    if (peek.dataset.open !== "true") {
      // 先按收起的样子排一次，打开才有淡入。
      void peek.offsetWidth;
      if (snap) peek.style.transition = "none";
      peek.dataset.open = "true";
      if (snap) {
        void peek.offsetWidth;
        peek.style.removeProperty("transition");
      }
    }
    return true;
  }

  function hideCodexPlusRailPeek(instant = false) {
    const peek = document.getElementById(codexPlusRailPeekId);
    if (!peek) return;
    if (instant) peek.remove();
    else peek.dataset.open = "false";
  }

  function codexPlusHostUsesLightTheme() {
    const root = document.documentElement;
    const body = document.body;
    const explicitTheme = [
      root?.getAttribute("data-theme"),
      body?.getAttribute("data-theme"),
      root?.getAttribute("data-color-scheme"),
      body?.getAttribute("data-color-scheme"),
    ].filter(Boolean).join(" ").toLowerCase();
    if (/\b(light|light-mode|theme-light)\b/.test(explicitTheme)) return true;
    if (/\b(dark|dark-mode|theme-dark)\b/.test(explicitTheme)) return false;

    const themeClasses = [root?.className, body?.className]
      .filter((value) => typeof value === "string")
      .join(" ")
      .toLowerCase();
    if (/(^|\s)(light|light-mode|theme-light)(\s|$)/.test(themeClasses)) return true;
    if (/(^|\s)(dark|dark-mode|theme-dark)(\s|$)/.test(themeClasses)) return false;

    return !window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
  }

  /**
   * 取 Codex 当前的界面缩放系数。
   *
   * Codex 的界面缩放的实现是给内层布局节点设 CSS `zoom`（例如 1.2），而不是改
   * documentElement，所以固定在 body 下的 overlay 不会自动跟随。这里把它读出来，
   * 由 applyCodexPlusZoom 自己套上。
   */
  function codexPlusWindowZoom() {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(codexPlusWindowZoomVar);
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : 1;
  }

  /**
   * 让 overlay 跟随 Codex 的界面缩放，并保持满屏。
   *
   * 直接给 fixed 元素设 zoom 的话，它自身的 `inset: 0` / `100vw` 都还是按未缩放的
   * 视口算，再乘 zoom 就溢出（实测 zoom=1.2 时 100vw 得到 2072px，视口只有 1727）。
   * 所以 overlay 自身的尺寸改用 `calc(100vw / var(--codex-plus-zoom))` 抵消，
   * 内部子元素则用百分比——它们在缩放空间里，百分比本来就对。
   *
   * 字号不在这里动：由 CSS 跟随 zoom 自然放大，与原生行为一致。
   */
  function applyCodexPlusZoom(overlay) {
    if (!overlay?.style) return 1;
    const zoom = codexPlusWindowZoom();
    overlay.style.setProperty("--codex-plus-zoom", String(zoom));
    if (zoom === 1) {
      overlay.style.removeProperty("zoom");
      return 1;
    }
    overlay.style.setProperty("zoom", String(zoom));
    return zoom;
  }

  /**
   * 用 Codex 自己的语义令牌刷新 overlay 的变量。
   *
   * 早先这里内联写死了一套 zinc 调色板（深色正文 #f3f4f6、次要 #a1a1aa），
   * 内联优先级最高，把样式表里本来正确的令牌链整个盖掉了，表现为我们的文字
   * 比原生偏白偏冷。现在改成读宿主算好的值——取不到才回落到兜底色，
   * 这样浅色/深色主题都跟原生同源，也不会在 Codex 调色板变动后失配。
   */
  function applyCodexPlusTheme(overlay) {
    if (!overlay?.style) return;
    const light = codexPlusHostUsesLightTheme();
    const host = getComputedStyle(document.documentElement);
    const read = (names, fallback) => {
      for (const name of names) {
        const value = host.getPropertyValue(name).trim();
        if (value && value !== "transparent" && value !== "rgba(0, 0, 0, 0)") return value;
      }
      return fallback;
    };
    // 全屏覆盖页与弹窗直接叠在聊天正文上：壁纸主题把宿主表面令牌改成半透明 rgba 后，这里必须叠回不透明底，免得底下聊天字透上来重影。
    const readSolid = (names, fallback) => {
      const value = read(names, "");
      if (!value) return fallback;
      const match = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i);
      if (!match || match[4] === undefined) return value;
      const alpha = match[4].endsWith("%") ? parseFloat(match[4]) / 100 : parseFloat(match[4]);
      if (!(alpha < 1)) return value;
      if (alpha <= 0) return fallback;
      const base = light ? 255 : 20;
      const mix = (channel) => Math.round(parseFloat(channel) * alpha + base * (1 - alpha));
      return `rgb(${mix(match[1])}, ${mix(match[2])}, ${mix(match[3])})`;
    };
    const variables = {
      "--codex-plus-bg-primary": readSolid(
        ["--color-token-bg-primary", "--token-bg-primary", "--app-color-background-surface"],
        light ? "#ffffff" : "#141414",
      ),
      "--codex-plus-bg-secondary": readSolid(
        ["--color-token-bg-secondary", "--token-bg-secondary", "--color-surface-secondary"],
        light ? "#f7f7f7" : "#2f2f2f",
      ),
      "--codex-plus-bg-elevated": readSolid(
        ["--color-token-dropdown-background", "--color-surface-elevated-secondary", "--color-token-bg-elevated-secondary"],
        light ? "#ffffff" : "#2f2f2f",
      ),
      // 设置页使用独立 surface，正文背景令牌在部分版本中比原生设置页更深。
      "--codex-plus-settings-page-bg": readSolid(
        ["--color-background-surface", "--app-color-background-surface"],
        light ? "#ffffff" : "#181818",
      ),
      "--codex-plus-nav-bg": readSolid(
        ["--color-token-side-bar-background", "--color-token-sidebar-background", "--color-background-sidebar"],
        light ? "#f7f7f7" : "#1e1e1e",
      ),
      "--codex-plus-nav-selected-bg": read(
        ["--color-token-interactive-bg-secondary-selected", "--color-background-primary-soft-active"],
        light ? "#e9e9e9" : "#2f2f2f",
      ),
      "--codex-plus-settings-card-bg": readSolid(
        ["--color-background-surface-secondary", "--color-background-surface-raised", "--color-surface-elevated"],
        light ? "#f7f7f7" : "#232323",
      ),
      // 开关先取原生 Switch 自己的 --switch-* 变量（和 10-style.js 里的定义同一条链）。
      // 不能用 --color-background-accent-solid：新版 Codex 深色主题下它是 #ffffff，开着的开关会变成白底白点。
      "--codex-plus-switch-on": read(
        ["--switch-track-color-checked"],
        light ? "#0169cc" : "#0285ff",
      ),
      "--codex-plus-switch-off": read(
        ["--switch-track-color", "--color-background-switch-off", "--color-background-secondary-solid"],
        light ? "#dedede" : "#3a3a3a",
      ),
      "--codex-plus-switch-thumb": read(
        ["--switch-thumb-color", "--color-background-switch-thumb"],
        "#ffffff",
      ),
      "--codex-plus-bg-hover": read(
        ["--color-token-interactive-bg-secondary-hover", "--color-background-primary-soft-hover", "--token-list-hover-background"],
        light ? "rgba(0,0,0,.06)" : "rgba(255,255,255,.08)",
      ),
      "--codex-plus-bg-selected": read(
        ["--color-token-interactive-bg-secondary-selected", "--color-background-primary-soft-active"],
        light ? "rgba(0,0,0,.08)" : "rgba(255,255,255,.12)",
      ),
      "--codex-plus-text": read(
        ["--color-token-text-primary", "--color-text-primary", "--token-text-primary"],
        light ? "#171717" : "#dfdfdf",
      ),
      "--codex-plus-text-secondary": read(
        ["--color-token-text-secondary", "--color-text-secondary-solid", "--color-text-secondary"],
        light ? "#5d5d5d" : "rgba(255,255,255,.71)",
      ),
      "--codex-plus-text-tertiary": read(
        ["--color-token-text-tertiary", "--color-text-tertiary"],
        light ? "#8a8a8a" : "rgba(255,255,255,.498)",
      ),
      "--codex-plus-border": read(
        ["--color-token-border-default", "--color-token-border", "--color-border-primary-outline"],
        light ? "rgba(0,0,0,.12)" : "rgba(255,255,255,.084)",
      ),
      "--codex-plus-border-subtle": read(
        ["--color-token-border-subtle", "--color-border-disabled"],
        light ? "rgba(0,0,0,.08)" : "rgba(255,255,255,.06)",
      ),
      "--codex-plus-danger": read(
        ["--color-text-danger", "--color-token-text-error"],
        light ? "#dc2626" : "#ff6764",
      ),
      "--codex-plus-success": read(
        ["--color-text-success", "--app-color-text-success"],
        light ? "#15803d" : "#40c977",
      ),
      "--codex-plus-warning": read(
        ["--color-text-warning", "--color-text-caution-surface"],
        light ? "#a16207" : "#ffc300",
      ),
    };
    Object.entries(variables).forEach(([name, value]) => overlay.style.setProperty(name, value));
    overlay.dataset.codexPlusTheme = light ? "light" : "dark";
  }

  /** 规范化页面/tab 名：现在只剩设置主页。 */
  function codexPlusModalTab(tab) {
    return "home";
  }

  // ── 设置项清单 ──────────────────────────────────────────────────────────────
  // 设置页里每个开关的标题、说明、分组都来自后端 /settings/catalog，
  // 与管理器「Codex → 内置拓展」页 import 的是同一份 JSON（crates/codex-max-core/assets/enhancement-settings.json）。
  // 这里不写任何一份设置文案：拿不到清单时只显示原因与重试，绝不退回写死的副本。
  let codexPlusSettingsCatalog = null;
  // idle / loading / failed / ok。idle 与 loading 渲染相同的“正在读取”。
  let codexPlusSettingsCatalogStatus = { status: "idle", message: "" };
  let codexPlusSettingsCatalogRequest = null;

  // ── 设置页分组导航 ──────────────────────────────────────────────────────────
  // 页面模式下左栏列出各分组，右边一次只显示一组（data-active），选中的分组记在 localStorage 里。
  // 分组列表从已渲染的 DOM 里读：清单分组、「工具与关于」、有拓展菜单项时的「拓展设置」。
  const codexPlusSettingsGroupStorageKey = "codex-plus-settings-group";
  let codexPlusSettingsActiveGroup = (() => {
    try { return String(window.localStorage.getItem(codexPlusSettingsGroupStorageKey) || ""); } catch { return ""; }
  })();

  function codexPlusSettingsGroupNodes(root = document) {
    const panel = root.querySelector('[data-codex-plus-panel="home"]');
    if (!panel) return [];
    return [...panel.children].filter((node) => node.matches("[data-codex-plus-settings-group]")
      && (node.getAttribute("data-codex-plus-settings-group") !== "ext-menu" || !!node.querySelector("[data-codex-plus-ext-menu]")));
  }

  /** 记住的分组不在了（清单变了、拓展菜单撤了）就落到第一组。 */
  function codexPlusResolvedSettingsGroup(groups) {
    const ids = groups.map((node) => node.getAttribute("data-codex-plus-settings-group"));
    return ids.includes(codexPlusSettingsActiveGroup) ? codexPlusSettingsActiveGroup : ids[0] || "";
  }

  /**
   * 左栏分组图标：直接用 Codex 原生设置页左栏的那套 16px 图标（从原生设置页 DOM 拷出的 SVG，
   * 填充色跟 currentColor），和原生观感一致。值是 [viewBox, 内容]。
   * 清单里新加的分组没登记就用「常规」的齿轮兜底。
   */
  const codexPlusSettingsGroupIcons = {
    "core": ['0 0 16 16', '<path fill-rule="evenodd" clip-rule="evenodd" d="M8.00062 5.2793C9.50689 5.2793 10.7289 6.50063 10.7291 8.00684C10.7289 9.51311 9.50693 10.7354 8.00062 10.7354C6.49463 10.735 5.27328 9.51288 5.27308 8.00684C5.27335 6.50086 6.49467 5.27967 8.00062 5.2793ZM8.00062 6.33008C7.07457 6.33045 6.32413 7.08076 6.32386 8.00684C6.32406 8.93298 7.07453 9.68421 8.00062 9.68458C8.92703 9.68458 9.67816 8.93321 9.67836 8.00684C9.67809 7.08053 8.92699 6.33008 8.00062 6.33008Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M8.59633 1.24024C9.07592 1.24041 9.51987 1.49643 9.75941 1.91309C9.97218 2.28352 10.2906 2.83779 10.5465 3.28223C10.5982 3.37176 10.694 3.42675 10.7985 3.42676L12.3795 3.42774C12.8587 3.42793 13.3021 3.68368 13.5416 4.09864L14.1295 5.11719C14.3672 5.52926 14.3684 6.03653 14.1334 6.4502L13.2536 8.00098L14.1334 9.54786C14.3685 9.96173 14.3675 10.4706 14.1295 10.8828L13.5416 11.9014C13.302 12.3162 12.8586 12.5721 12.3795 12.5723L10.7975 12.5713C10.6934 12.5715 10.5981 12.6276 10.5465 12.7168C10.2906 13.1614 9.97118 13.7156 9.75844 14.0859C9.51881 14.5027 9.07511 14.7588 8.59535 14.7588C8.17471 14.7588 7.8383 14.7578 7.40492 14.7578C6.92515 14.7578 6.48146 14.5027 6.24183 14.0859C6.02905 13.7155 5.70972 13.1614 5.45375 12.7168C5.40213 12.6273 5.3062 12.5713 5.20179 12.5713H3.62172C3.14243 12.5713 2.69927 12.3155 2.45961 11.9004L1.87172 10.8818C1.63401 10.4698 1.63199 9.96251 1.86683 9.54883L2.74769 7.99903L1.86683 6.4502C1.63181 6.03636 1.63375 5.52838 1.87172 5.11622L2.45961 4.09864C2.69922 3.68389 3.14176 3.42795 3.62074 3.42774H5.20179C5.30622 3.42774 5.4021 3.37172 5.45375 3.28223C5.70967 2.83774 6.0281 2.28351 6.24086 1.91309C6.48037 1.49635 6.92432 1.24044 7.40394 1.24024C7.83772 1.24023 8.1753 1.24023 8.59633 1.24024ZM7.40492 2.29004C7.2999 2.29005 7.20281 2.34636 7.15101 2.43653C6.93819 2.80705 6.62008 3.3617 6.3639 3.80665C6.12441 4.22231 5.6814 4.47732 5.20277 4.47754H3.62172C3.51764 4.47754 3.42093 4.533 3.36879 4.62305L2.7809 5.64161C2.72924 5.73111 2.72899 5.84174 2.77992 5.93165L3.80629 7.73926C3.84008 7.79878 3.86295 7.86417 3.87172 7.93165L3.87562 7.99903C3.87565 8.06763 3.86231 8.13613 3.83656 8.19922L3.80629 8.25977L2.77894 10.0674C2.72805 10.1573 2.72924 10.2679 2.7809 10.3574L3.36879 11.376C3.42092 11.4661 3.51761 11.5215 3.62172 11.5215H5.20179C5.68071 11.5215 6.12432 11.7765 6.3639 12.1924C6.62013 12.6374 6.93914 13.1919 7.15199 13.5625C7.20372 13.6524 7.29923 13.7088 7.40394 13.709C7.83771 13.709 8.17531 13.708 8.59633 13.708C8.70115 13.7078 8.79754 13.6525 8.84926 13.5625C9.06202 13.1921 9.38023 12.6382 9.63636 12.1934C9.87592 11.7773 10.3195 11.5215 10.7985 11.5215H12.3795C12.4834 11.5213 12.5794 11.4658 12.6315 11.376L13.2194 10.3574C13.271 10.2679 13.2714 10.1573 13.2203 10.0674L12.193 8.25977C12.1481 8.18049 12.1256 8.09011 12.1256 7.99903C12.1257 7.9079 12.149 7.81751 12.194 7.73829L13.2203 5.93165C13.2712 5.84187 13.2708 5.73203 13.2194 5.64258L12.6315 4.62403C12.5794 4.53379 12.4828 4.47754 12.3786 4.47754L10.7985 4.47852C10.3197 4.47852 9.87697 4.22238 9.63734 3.80665C9.38106 3.36152 9.0621 2.80612 8.84926 2.43555C8.79741 2.3456 8.70021 2.29005 8.59535 2.29004C8.17471 2.29004 7.8383 2.29004 7.40492 2.29004Z" fill="currentColor"></path>'], // 原生「常规」
    "plugins": ['0 0 16 16', '<path fill-rule="evenodd" clip-rule="evenodd" d="M8.25031 1.46094C12.2175 1.46116 14.7053 4.56317 14.4573 8.11328C14.3646 9.44154 13.6395 10.4315 12.6556 10.834C11.7842 11.1903 10.7744 11.0568 9.95637 10.3848C9.43406 10.8255 8.8274 11.1141 8.19465 11.167C7.46206 11.2281 6.74478 10.9691 6.16535 10.3672L6.16145 10.3623C6.16145 10.3623 6.15859 10.3586 6.15656 10.3564C6.15204 10.3517 6.14556 10.344 6.13703 10.335C6.11976 10.3167 6.09427 10.29 6.06281 10.2568C5.9996 10.1901 5.90986 10.0966 5.80793 9.98926C5.60368 9.77412 5.34664 9.50307 5.1341 9.28125C4.86457 8.99958 4.87183 8.55158 5.15363 8.28027L5.31672 8.12207L4.72004 7.50195C4.5193 7.29309 4.52604 6.96077 4.73469 6.75977C4.94359 6.55869 5.27678 6.56454 5.47785 6.77344L6.07453 7.39355L7.51789 6.00391L6.92121 5.38379C6.72021 5.17497 6.72621 4.8427 6.93488 4.6416C7.14378 4.44052 7.47697 4.44638 7.67805 4.65527L8.27473 5.27539L8.44465 5.1123C8.72754 4.84001 9.17872 4.85048 9.44953 5.13477L10.4808 6.21777C11.074 6.8285 11.3084 7.55474 11.2132 8.28613C11.1518 8.75707 10.9544 9.20384 10.6683 9.60938C11.1897 10.0141 11.7752 10.0597 12.2581 9.8623C12.8307 9.6281 13.3423 9.01591 13.4105 8.04004C13.6191 5.05211 11.5645 2.51194 8.25031 2.51172C5.3194 2.51172 2.78634 4.7507 2.58918 7.57031C2.36888 10.7251 4.6005 13.3876 7.99836 13.3877C9.02878 13.3877 10.0514 13.1687 10.8314 12.7041C11.0805 12.5558 11.4027 12.6377 11.5511 12.8867C11.6992 13.1357 11.6174 13.4581 11.3685 13.6064C10.3813 14.1943 9.15795 14.4375 7.99836 14.4375C3.956 14.4374 1.28142 11.2234 1.54133 7.49805C1.77976 4.08387 4.81315 1.46094 8.25031 1.46094ZM6.12727 8.80176C6.27942 8.9613 6.43614 9.12597 6.56965 9.2666C6.67197 9.37438 6.76112 9.46823 6.82453 9.53516C6.856 9.56836 6.88138 9.59493 6.89875 9.61328L6.9261 9.6416C7.2937 10.0219 7.7023 10.154 8.10774 10.1201C8.52986 10.0848 8.998 9.86387 9.43293 9.44531C9.87269 9.02201 10.1181 8.56488 10.1722 8.14941C10.2235 7.75361 10.1099 7.34127 9.72492 6.94629L9.72102 6.94238L8.9261 6.10742L6.12727 8.80176Z" fill="currentColor"></path>'], // 原生「插件」
    "input": ['0 0 20 20', '<path d="M15.9951 7.33002C15.9951 6.61898 15.9942 6.12565 15.9629 5.74213C15.9398 5.46008 15.9021 5.27068 15.8506 5.12689L15.7949 4.99701C15.6409 4.69476 15.4068 4.44188 15.1191 4.26556L14.9932 4.19525C14.8352 4.11475 14.6237 4.05799 14.248 4.02728C13.8645 3.99595 13.3712 3.99506 12.6602 3.99506H7.33008C6.61904 3.99506 6.12571 3.99595 5.74219 4.02728C5.36648 4.05799 5.15508 4.11474 4.99707 4.19525C4.65183 4.37117 4.37124 4.65177 4.19531 4.99701C4.1148 5.15502 4.05805 5.36642 4.02734 5.74213C3.99601 6.12565 3.99512 6.61898 3.99512 7.33002V12.6601C3.99512 13.3711 3.99601 13.8645 4.02734 14.248C4.05805 14.6236 4.11481 14.8351 4.19531 14.9931L4.26563 15.1191C4.44194 15.4067 4.69482 15.6409 4.99707 15.7949L5.12695 15.8505C5.27074 15.902 5.46014 15.9398 5.74219 15.9628C6.12571 15.9942 6.61904 15.9951 7.33008 15.9951H12.6602C13.3712 15.9951 13.8645 15.9942 14.248 15.9628C14.6237 15.9321 14.8352 15.8754 14.9932 15.7949L15.1191 15.7245C15.4068 15.5482 15.6409 15.2953 15.7949 14.9931L15.8506 14.8632C15.9021 14.7194 15.9398 14.53 15.9629 14.248C15.9942 13.8645 15.9951 13.3711 15.9951 12.6601V7.33002ZM17.3252 12.6601C17.3252 13.3492 17.3258 13.9062 17.2891 14.3564C17.2563 14.757 17.1911 15.1178 17.0469 15.454L16.9805 15.5966C16.7149 16.1179 16.3105 16.5542 15.8145 16.8583L15.5967 16.9804C15.2201 17.1722 14.8142 17.2516 14.3564 17.289C13.9062 17.3258 13.3492 17.3251 12.6602 17.3251H7.33008C6.64099 17.3251 6.08403 17.3258 5.63379 17.289C5.23315 17.2563 4.87242 17.191 4.53613 17.0468L4.39356 16.9804C3.87229 16.7148 3.43595 16.3104 3.13184 15.8144L3.00977 15.5966C2.81795 15.22 2.73859 14.8142 2.70117 14.3564C2.66439 13.9062 2.66504 13.3492 2.66504 12.6601V7.33002C2.66504 6.64093 2.66439 6.08397 2.70117 5.63373C2.73858 5.17594 2.81796 4.77011 3.00977 4.39349C3.31321 3.79796 3.79802 3.31314 4.39356 3.00971C4.77017 2.8179 5.176 2.73852 5.63379 2.70111C6.08403 2.66433 6.64099 2.66498 7.33008 2.66498H12.6602C13.3492 2.66498 13.9062 2.66433 14.3564 2.70111C14.8142 2.73853 15.2201 2.81789 15.5967 3.00971L15.8145 3.13178C16.3105 3.43589 16.7149 3.87223 16.9805 4.39349L17.0469 4.53607C17.1911 4.87236 17.2563 5.23309 17.2891 5.63373C17.3258 6.08397 17.3252 6.64093 17.3252 7.33002V12.6601Z" fill="currentColor"></path><path d="M7.42654 10.6038L9.90146 6.85396C10.1554 6.46917 10.7538 6.7207 10.6565 7.17136L10.3159 8.75002H12.2258C12.5577 8.75002 12.7564 9.11918 12.5736 9.3962L10.0987 13.1461C9.8447 13.5309 9.24637 13.2793 9.34362 12.8287L9.68427 11.25H7.7743C7.44238 11.25 7.24371 10.8809 7.42654 10.6038Z" fill="currentColor"></path>'], // 原生「键盘快捷键」
    "chat": ['0 0 16 16', '<path d="M9.33423 8.14124C9.6238 8.14167 9.85864 8.37695 9.85864 8.66663C9.85864 8.9563 9.6238 9.19158 9.33423 9.19202H6.66724C6.37729 9.19202 6.14185 8.95658 6.14185 8.66663C6.14185 8.37668 6.37729 8.14124 6.66724 8.14124H9.33423Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M12.3333 2.14124C13.3595 2.14124 14.1915 2.97346 14.1917 3.99963V4.66663C14.1917 5.11035 14.0352 5.51699 13.7756 5.83655V11.3336C13.7755 12.7279 12.6445 13.8589 11.2502 13.859H4.75024C3.35584 13.859 2.22504 12.728 2.22485 11.3336V5.83752C1.96478 5.51781 1.80786 5.11082 1.80786 4.66663V3.99963C1.80804 2.97356 2.64019 2.14141 3.66626 2.14124H12.3333ZM12.7249 6.48206C12.5985 6.50918 12.4677 6.52502 12.3333 6.52502H3.66626C3.53214 6.525 3.4017 6.50907 3.27563 6.48206V11.3336C3.27582 12.1481 3.93574 12.8082 4.75024 12.8082H11.2502C12.0646 12.8081 12.7247 12.148 12.7249 11.3336V6.48206ZM3.66626 3.19202C3.22009 3.19219 2.85882 3.55346 2.85864 3.99963V4.66663C2.85864 4.94388 2.99856 5.18793 3.21118 5.33362H3.27563V5.37366C3.39145 5.43793 3.5244 5.47516 3.66626 5.47522H12.3333C12.4754 5.47522 12.6088 5.43811 12.7249 5.37366V5.33362H12.7903C13.0026 5.18786 13.1418 4.94346 13.1418 4.66663V3.99963C13.1417 3.55335 12.7796 3.19202 12.3333 3.19202H3.66626Z" fill="currentColor"></path>'], // 原生「已归档的聊天」
    "appearance": ['0 0 16 16', '<path d="M8 13.1406C8.28995 13.1406 8.52539 13.3761 8.52539 13.666V14.666C8.52539 14.956 8.28995 15.1914 8 15.1914C7.71016 15.1913 7.47461 14.9559 7.47461 14.666V13.666C7.47461 13.3761 7.71016 13.1408 8 13.1406Z" fill="currentColor"></path><path d="M11.7393 11.7324C11.9442 11.5276 12.2764 11.5268 12.4814 11.7314L13.0908 12.3418C13.2957 12.5468 13.2957 12.879 13.0908 13.084C12.8858 13.289 12.5527 13.289 12.3477 13.084L11.7383 12.4746C11.5336 12.2696 11.5344 11.9373 11.7393 11.7324Z" fill="currentColor"></path><path d="M3.52539 11.7305C3.73042 11.5258 4.06362 11.5256 4.26855 11.7305C4.47348 11.9354 4.47329 12.2686 4.26855 12.4736L3.6582 13.084C3.45313 13.2884 3.12085 13.2878 2.91602 13.083C2.71123 12.8782 2.71061 12.5459 2.91504 12.3408L3.52539 11.7305Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M8 4.14258C10.1307 4.14271 11.8582 5.87031 11.8584 8.00098C11.8584 10.1318 10.1308 11.8592 8 11.8594C5.86925 11.8592 4.1416 10.1318 4.1416 8.00098C4.14178 5.87034 5.86936 4.14275 8 4.14258ZM8 5.19336C6.44926 5.19354 5.19256 6.45023 5.19238 8.00098C5.19238 9.55187 6.44915 10.8094 8 10.8096C9.55089 10.8094 10.8086 9.5519 10.8086 8.00098C10.8084 6.45021 9.55078 5.19349 8 5.19336Z" fill="currentColor"></path><path d="M2.33691 7.47363C2.62681 7.47366 2.86225 7.70817 2.8623 7.99805C2.86228 8.28798 2.62684 8.52344 2.33691 8.52344H1.33691C1.04698 8.52341 0.811523 8.28797 0.811523 7.99805C0.811552 7.70811 1.04699 7.47266 1.33691 7.47266L2.33691 7.47363Z" fill="currentColor"></path><path d="M14.6699 7.47363C14.9598 7.47366 15.1953 7.70817 15.1953 7.99805C15.1953 8.28798 14.9598 8.52344 14.6699 8.52344H13.6699C13.3801 8.52328 13.1445 8.28789 13.1445 7.99805C13.1446 7.7082 13.3801 7.47279 13.6699 7.47266L14.6699 7.47363Z" fill="currentColor"></path><path d="M12.3438 2.91211C12.5488 2.70739 12.882 2.70723 13.0869 2.91211C13.2918 3.11704 13.2916 3.45022 13.0869 3.65527L12.4766 4.26562C12.2715 4.47007 11.9392 4.46948 11.7344 4.26465C11.5296 4.05981 11.529 3.72752 11.7334 3.52246L12.3438 2.91211Z" fill="currentColor"></path><path d="M2.9209 2.91211C3.12582 2.70728 3.45807 2.70648 3.66309 2.91113L4.27246 3.52148C4.47736 3.72648 4.47733 4.05867 4.27246 4.26367C4.06743 4.46866 3.7343 4.46868 3.5293 4.26367L2.91992 3.6543C2.71523 3.44924 2.71599 3.11702 2.9209 2.91211Z" fill="currentColor"></path><path d="M8 0.808594C8.28995 0.808594 8.52539 1.04403 8.52539 1.33398V2.33398C8.52539 2.62393 8.28995 2.85938 8 2.85938C7.71016 2.85924 7.47461 2.62385 7.47461 2.33398V1.33398C7.47461 1.04412 7.71016 0.808726 8 0.808594Z" fill="currentColor"></path>'], // 原生「外观」
    "standalone": ['0 0 16 16', '<path d="M5.13802 4.65365C5.51357 4.65365 5.81771 4.95778 5.81771 5.33333C5.8177 5.70888 5.51357 6.01302 5.13802 6.01302C4.76258 6.0129 4.45834 5.7088 4.45833 5.33333C4.45833 4.95786 4.76257 4.65377 5.13802 4.65365Z" fill="currentColor"></path><path d="M10.6667 4.79948C10.9612 4.79948 11.2005 5.03878 11.2005 5.33333C11.2005 5.62789 10.9612 5.86719 10.6667 5.86719H8C7.70545 5.86719 7.46615 5.62789 7.46615 5.33333C7.46615 5.03878 7.70545 4.79948 8 4.79948H10.6667Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M10.0664 2.13281C10.8043 2.13281 11.3906 2.13336 11.862 2.17188C12.3394 2.21092 12.747 2.29181 13.1198 2.48177C13.7218 2.78855 14.2115 3.2782 14.5182 3.88021C14.7082 4.25302 14.7891 4.66056 14.8281 5.13802C14.8666 5.60945 14.8672 6.19566 14.8672 6.93359V9.06641C14.8672 9.80434 14.8666 10.3906 14.8281 10.862C14.7891 11.3394 14.7082 11.747 14.5182 12.1198C14.2115 12.7218 13.7218 13.2115 13.1198 13.5182C12.747 13.7082 12.3394 13.7891 11.862 13.8281C11.3906 13.8666 10.8043 13.8672 10.0664 13.8672H5.93359C5.19566 13.8672 4.60945 13.8666 4.13802 13.8281C3.66056 13.7891 3.25302 13.7082 2.88021 13.5182C2.2782 13.2115 1.78855 12.7218 1.48177 12.1198C1.29181 11.747 1.21092 11.3394 1.17188 10.862C1.13336 10.3906 1.13281 9.80434 1.13281 9.06641V6.93359C1.13281 6.19566 1.13336 5.60945 1.17188 5.13802C1.21092 4.66056 1.29181 4.25302 1.48177 3.88021C1.78855 3.2782 2.2782 2.78855 2.88021 2.48177C3.25302 2.29181 3.66056 2.21092 4.13802 2.17188C4.60945 2.13336 5.19566 2.13281 5.93359 2.13281H10.0664ZM5.93359 3.20052C5.17806 3.20052 4.64318 3.20023 4.22526 3.23438C3.81359 3.26801 3.56208 3.33166 3.36458 3.43229C2.96325 3.63681 2.63681 3.96325 2.43229 4.36458C2.33166 4.56208 2.26801 4.81359 2.23438 5.22526C2.20023 5.64318 2.20052 6.17806 2.20052 6.93359V9.06641C2.20052 9.82194 2.20023 10.3568 2.23438 10.7747C2.26801 11.1864 2.33166 11.4379 2.43229 11.6354C2.63681 12.0368 2.96325 12.3632 3.36458 12.5677C3.56208 12.6683 3.81359 12.732 4.22526 12.7656C4.64318 12.7998 5.17806 12.7995 5.93359 12.7995H10.0664C10.8219 12.7995 11.3568 12.7998 11.7747 12.7656C12.1864 12.732 12.4379 12.6683 12.6354 12.5677C13.0368 12.3632 13.3632 12.0368 13.5677 11.6354C13.6683 11.4379 13.732 11.1864 13.7656 10.7747C13.7998 10.3568 13.7995 9.82194 13.7995 9.06641V6.93359C13.7995 6.17806 13.7998 5.64318 13.7656 5.22526C13.732 4.81359 13.6683 4.56208 13.5677 4.36458C13.3632 3.96325 13.0368 3.63681 12.6354 3.43229C12.4379 3.33166 12.1864 3.26801 11.7747 3.23438C11.3568 3.20023 10.8219 3.20052 10.0664 3.20052H5.93359Z" fill="currentColor"></path>'], // 原生「浏览器」
    "tools": ['0 0 16 16', '<path d="M10.666 9.6416C10.956 9.6416 11.1914 9.87704 11.1914 10.167C11.1913 10.4568 10.9559 10.6924 10.666 10.6924H5.33301C5.04325 10.6923 4.80775 10.4567 4.80762 10.167C4.80762 9.87712 5.04317 9.64173 5.33301 9.6416H10.666Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M12.1338 2.47461C13.4543 2.47486 14.5251 3.54569 14.5254 4.86621V11.1338C14.5251 12.4543 13.4543 13.5251 12.1338 13.5254H3.86621C2.54569 13.5251 1.47486 12.4543 1.47461 11.1338V4.86621C1.47486 3.54569 2.54569 2.47486 3.86621 2.47461H12.1338ZM3.86621 3.52539C3.12559 3.52564 2.52564 4.12559 2.52539 4.86621V11.1338C2.52564 11.8744 3.12559 12.4744 3.86621 12.4746H12.1338C12.8744 12.4744 13.4744 11.8744 13.4746 11.1338V4.86621C13.4744 4.12559 12.8744 3.52564 12.1338 3.52539H3.86621Z" fill="currentColor"></path>'], // 原生「环境」
    "ext-menu": ['0 0 16 16', '<path d="M1.66699 9.53271C1.95694 9.53271 2.19238 9.76816 2.19238 10.0581V10.1333C2.19238 10.7019 2.19268 11.0977 2.21777 11.4048C2.24238 11.7054 2.28759 11.876 2.35254 12.0034C2.49394 12.2808 2.71971 12.5066 2.99707 12.6479C3.12456 12.7129 3.29503 12.7581 3.5957 12.7827C3.90287 12.8078 4.29849 12.8081 4.86719 12.8081H5C5.28995 12.8081 5.52539 13.0435 5.52539 13.3335C5.52526 13.6233 5.28987 13.8589 5 13.8589H4.86719C4.31586 13.8589 3.87056 13.859 3.51074 13.8296C3.14481 13.7997 2.82074 13.7364 2.52051 13.5835C2.0455 13.3415 1.65907 12.955 1.41699 12.48C1.26404 12.1798 1.20081 11.8556 1.1709 11.4897C1.14151 11.13 1.1416 10.6845 1.1416 10.1333V10.0581C1.1416 9.76816 1.37704 9.53271 1.66699 9.53271Z" fill="currentColor"></path><path d="M14.333 9.4751C14.623 9.4751 14.8584 9.71054 14.8584 10.0005V10.1333C14.8584 10.6845 14.8585 11.13 14.8291 11.4897C14.7992 11.8556 14.736 12.1798 14.583 12.48C14.3409 12.9549 13.9545 13.3415 13.4795 13.5835C13.1793 13.7364 12.8552 13.7997 12.4893 13.8296C12.1294 13.859 11.6841 13.8589 11.1328 13.8589H10.833C10.5432 13.8589 10.3078 13.6233 10.3076 13.3335C10.3076 13.0435 10.5431 12.8081 10.833 12.8081H11.1328C11.7015 12.8081 12.0971 12.8078 12.4043 12.7827C12.705 12.7581 12.8754 12.7129 13.0029 12.6479C13.2803 12.5066 13.5061 12.2807 13.6475 12.0034C13.7124 11.876 13.7576 11.7053 13.7822 11.4048C13.8073 11.0977 13.8076 10.7019 13.8076 10.1333V10.0005C13.8076 9.71054 14.0431 9.4751 14.333 9.4751Z" fill="currentColor"></path><path d="M5 2.14111C5.28995 2.14111 5.52539 2.37655 5.52539 2.6665C5.52539 2.95645 5.28995 3.19189 5 3.19189H4.86719C4.29847 3.19189 3.90287 3.19219 3.5957 3.21729C3.29495 3.24189 3.12457 3.28709 2.99707 3.35205C2.71964 3.49344 2.49393 3.71915 2.35254 3.99658C2.28757 4.12408 2.24238 4.29447 2.21777 4.59521C2.19268 4.90238 2.19238 5.29798 2.19238 5.8667V5.99951C2.19238 6.28946 1.95694 6.5249 1.66699 6.5249C1.37704 6.5249 1.1416 6.28946 1.1416 5.99951V5.8667C1.1416 5.31536 1.14151 4.87008 1.1709 4.51025C1.2008 4.14428 1.264 3.82028 1.41699 3.52002C1.65907 3.04494 2.04543 2.65858 2.52051 2.4165C2.82077 2.26352 3.14477 2.20031 3.51074 2.17041C3.87057 2.14102 4.31585 2.14111 4.86719 2.14111H5Z" fill="currentColor"></path><path d="M11.1338 2.14111C11.6847 2.14111 12.1296 2.14105 12.4893 2.17041C12.8551 2.2003 13.1793 2.26361 13.4795 2.4165C13.9545 2.65855 14.3409 3.045 14.583 3.52002C14.736 3.82028 14.7992 4.14428 14.8291 4.51025C14.8585 4.8701 14.8584 5.31531 14.8584 5.8667V5.99951C14.8584 6.28946 14.623 6.52491 14.333 6.5249C14.0432 6.52473 13.8086 6.28936 13.8086 5.99951V5.8667C13.8086 5.29797 13.8083 4.90239 13.7832 4.59521C13.7586 4.29445 13.7124 4.12409 13.6475 3.99658C13.506 3.71918 13.2804 3.49342 13.0029 3.35205C12.8754 3.2871 12.7052 3.24187 12.4043 3.21729C12.0972 3.19219 11.7023 3.19189 11.1338 3.19189H11C10.7101 3.19189 10.4746 2.95645 10.4746 2.6665C10.4746 2.37655 10.7101 2.14111 11 2.14111H11.1338Z" fill="currentColor"></path><path d="M4.38672 4.55615C4.7326 4.55631 5.01255 4.83625 5.0127 5.18213C5.0127 5.52813 4.73269 5.80893 4.38672 5.80908C4.04062 5.80908 3.75977 5.52823 3.75977 5.18213C3.75991 4.83615 4.04071 4.55615 4.38672 4.55615Z" fill="currentColor"></path><path d="M6.69238 4.55615C7.03839 4.55615 7.31919 4.83615 7.31934 5.18213C7.31934 5.52823 7.03848 5.80908 6.69238 5.80908C6.34638 5.80897 6.06641 5.52816 6.06641 5.18213C6.06655 4.83622 6.34646 4.55626 6.69238 4.55615Z" fill="currentColor"></path><path d="M8.99902 4.55615C9.3449 4.55631 9.62486 4.83625 9.625 5.18213C9.625 5.52813 9.34499 5.80893 8.99902 5.80908C8.65293 5.80908 8.37207 5.52823 8.37207 5.18213C8.37221 4.83615 8.65301 4.55615 8.99902 4.55615Z" fill="currentColor"></path>'], // 原生「应用快照」
    // 拓展注册的设置分区（registerSettingsSection）：内置的两个用原生对应页的图标，其余用「插件」。
    "feature-lab": ['0 0 16 16', '<path d="M10.7639 7.975C11.0539 7.975 11.2893 8.21044 11.2893 8.50039C11.2891 8.79017 11.0537 9.02578 10.7639 9.02578H8.69751C8.40779 9.02565 8.17232 8.79009 8.17212 8.50039C8.17212 8.21052 8.40767 7.97513 8.69751 7.975H10.7639Z" fill="currentColor"></path><path d="M5.02661 5.46231C5.23163 5.25729 5.56377 5.2573 5.7688 5.46231L6.98462 6.67813C7.25433 6.94821 7.25444 7.38565 6.98462 7.65567L5.7688 8.87149C5.56381 9.07623 5.23158 9.07627 5.02661 8.87149C4.82168 8.66653 4.82182 8.33433 5.02661 8.1293L5.98853 7.16641L5.02661 6.20449C4.82163 5.99949 4.82165 5.66733 5.02661 5.46231Z" fill="currentColor"></path><path fill-rule="evenodd" clip-rule="evenodd" d="M7.2561 1.13418C7.73078 0.92667 8.2717 0.926585 8.74634 1.13418L12.7405 2.88125C13.4166 3.17717 13.8536 3.84633 13.8538 4.58438V8.38125C13.8538 10.1831 13.2191 11.5903 12.2014 12.6684C11.1953 13.7339 9.83514 14.4574 8.40356 14.9564L8.39966 14.9574C8.14413 15.044 7.86712 15.041 7.61353 14.9496C6.17841 14.454 4.81353 13.7338 3.80396 12.6693C2.78265 11.5924 2.14575 10.1849 2.14575 8.38125V4.58438C2.14594 3.84613 2.58358 3.17705 3.26001 2.88125L7.2561 1.13418ZM8.32544 2.0961C8.11904 2.00585 7.88342 2.00589 7.677 2.0961L3.68091 3.84414C3.38676 3.97277 3.19672 4.26336 3.19653 4.58438V8.38125C3.19653 9.91061 3.72656 11.0608 4.56665 11.9467C5.31218 12.7326 6.31853 13.3274 7.45923 13.7748L7.9563 13.9574L7.96802 13.9613C7.99845 13.9726 8.03201 13.9737 8.06274 13.9633C9.40244 13.4958 10.5895 12.8452 11.4377 11.9467C12.2751 11.0596 12.804 9.90981 12.804 8.38125V4.58438C12.8038 4.26348 12.6136 3.97187 12.3196 3.84317L8.32544 2.0961Z" fill="currentColor"></path>'], // 原生「配置」
    "ext-permissions": ['0 0 20 20', '<path fill-rule="evenodd" clip-rule="evenodd" d="M6.99512 2.7002C7.44919 2.7002 7.89367 2.83504 8.27148 3.08691L9.93164 4.19336C10.1014 4.30652 10.3009 4.36719 10.5049 4.36719H15.2998C16.8645 4.36719 18.1335 5.6356 18.1338 7.2002V14.334C18.1338 15.9723 16.8053 17.3006 15.167 17.3008H4.83301C3.19471 17.3006 1.86621 15.9723 1.86621 14.334V5.66699C1.86639 4.0288 3.19482 2.70037 4.83301 2.7002H6.99512ZM16.8662 9.80078H3.13379V14.334C3.13379 15.2728 3.89427 16.034 4.83301 16.0342H15.167C16.1057 16.034 16.8662 15.2728 16.8662 14.334V9.80078ZM3.13379 8.5332H16.8662V7.2002C16.866 6.33516 16.1649 5.63379 15.2998 5.63379H10.5049C10.0508 5.63379 9.60633 5.49992 9.22852 5.24805L7.56836 4.14062C7.39867 4.02757 7.19902 3.96777 6.99512 3.96777H4.83301C3.89438 3.96795 3.13396 4.72837 3.13379 5.66699V8.5332Z" fill="currentColor"></path>'], // 原生「存储」
  };

  function codexPlusSettingsGroupIcon(id) {
    const [viewBox, glyph] = codexPlusSettingsGroupIcons[id] || codexPlusSettingsGroupIcons.core;
    return `<svg viewBox="${viewBox}" width="16" height="16" fill="none">${glyph}</svg>`;
  }

  /**
   * 左栏分区小标题，照原生设置页的「个人 / 集成 / 编码」。分组按 DOM 顺序排，换区时插一条小标题；
   * 拓展注册的分区与「拓展设置」归「拓展」，清单里新加、没登记的分组归「功能」。
   */
  const codexPlusSettingsNavSections = {
    core: "通用", plugins: "通用", input: "通用", chat: "通用", appearance: "通用",
    standalone: "功能",
    "ext-permissions": "拓展", "ext-menu": "拓展",
    tools: "其他",
  };

  function codexPlusSettingsNavSection(id) {
    if (String(id).startsWith("ext-section:")) return "拓展";
    return codexPlusSettingsNavSections[id] || "功能";
  }

  // 只在打开/更新设置导航时同步两个空挂载点。清单异步抵达时保留已挂载的页面及其草稿。
  function syncCodexPlusFeatureGroups(root) {
    const pages = codexPlusRegistry.featurePages;
    if (!pages) return;
    const panel = root.querySelector('[data-codex-plus-panel="home"]');
    if (!panel) return;
    for (const key of ["usage-dashboard", "task-board"]) {
      const entry = pages.get(key);
      let group = panel.querySelector(`[data-codex-plus-feature="${key}"]`);
      if (group && group.__codexPlusFeature !== entry) {
        unmountCodexPlusSettingsSections(group);
        group.remove();
        if (!entry && codexPlusSettingsActiveGroup === "feature:" + key) codexPlusSettingsActiveGroup = "";
        group = null;
      }
      if (!entry) continue;
      if (!group) {
        group = document.createElement("div");
        group.className = "codex-plus-settings-group";
        group.dataset.codexPlusFeature = key;
        group.dataset.codexPlusSettingsGroup = "feature:" + key;
        group.dataset.codexPlusSettingsLabel = entry.label;
        group.__codexPlusFeature = entry;
        const mount = document.createElement("div");
        mount.dataset.codexPlusSettingsSectionMount = entry.pageId;
        mount.dataset.codexPlusFeatureMount = key;
        markCodexPlusExtensionNode(mount, entry.scriptKey);
        group.appendChild(mount);
        panel.appendChild(group);
      }
    }
  }

  // 调整按钮顺序时不搬动已挂载的页面，否则标题编辑框会失焦并提前提交草稿。
  function codexPlusOrderedSettingsNavGroups(root) {
    syncCodexPlusFeatureGroups(root);
    const groups = codexPlusSettingsGroupNodes(root);
    if (!codexPlusRegistry.featurePages?.size) return groups;
    const features = groups.filter(node => node.__codexPlusFeature);
    const rest = groups.filter(node => !node.__codexPlusFeature);
    const remote = rest.findIndex(node => node.dataset.codexPlusSettingsGroup === "connections");
    const fallback = rest.findIndex(node => ["拓展", "其他"].includes(codexPlusSettingsNavSection(node.dataset.codexPlusSettingsGroup)));
    const index = remote >= 0 ? remote + 1 : fallback >= 0 ? fallback : rest.length;
    features.sort((a, b) => a.dataset.codexPlusFeature === b.dataset.codexPlusFeature ? 0
      : a.dataset.codexPlusFeature === "usage-dashboard" ? -1 : 1);
    rest.splice(index, 0, ...features);
    return rest;
  }

  function renderCodexPlusSettingsNavItems(root = document) {
    const groups = codexPlusOrderedSettingsNavGroups(root);
    const active = codexPlusResolvedSettingsGroup(groups);
    let section = "";
    return groups.map((node) => {
      const id = node.getAttribute("data-codex-plus-settings-group");
      const label = node.getAttribute("data-codex-plus-settings-label") || id;
      const current = id === active;
      const nextSection = codexPlusSettingsNavSection(id);
      const icon = node.__codexPlusFeature
        ? codexPlusExtensionIconMarkup(node.__codexPlusFeature)
        : codexPlusSettingsGroupIcon(node.getAttribute("data-codex-plus-settings-icon") || id);
      const title = nextSection !== section
        ? `
      <div class="codex-plus-page-nav-section-title" role="presentation">${escapeHtml(nextSection)}</div>`
        : "";
      section = nextSection;
      return `${title}
      <button type="button" class="codex-plus-page-nav-item" data-codex-plus-settings-nav="${escapeHtml(id)}" data-active="${String(current)}"${current ? ' aria-current="page"' : ""}><span class="codex-plus-page-nav-item-icon" aria-hidden="true">${icon}</span><span class="codex-plus-page-nav-item-name">${escapeHtml(label)}</span></button>`;
    }).join("");
  }

  /** 把当前分组写回页面：分组的 data-active、左栏选中态。重建分组或左栏后都要调一次。 */
  function syncCodexPlusSettingsGroups(root = document) {
    const active = codexPlusResolvedSettingsGroup(codexPlusSettingsGroupNodes(root));
    root.querySelectorAll('[data-codex-plus-panel="home"] > [data-codex-plus-settings-group]').forEach((node) => {
      const value = String(node.getAttribute("data-codex-plus-settings-group") === active);
      if (node.dataset.active !== value) node.dataset.active = value;
      if (node.getAttribute("data-codex-plus-settings-group") === "ext-permissions") {
        const details = node.querySelector("[data-codex-plus-usage-storage]");
        const visible = value === "true" || !node.closest('[data-codex-plus-settings-paged="true"]');
        if (details && details.dataset.active !== String(visible)) {
          details.dataset.active = String(visible);
          if (visible && !details.dataset.loading) void loadCodexPlusUsageStorage(details);
        }
      }
      if (node.getAttribute("data-codex-plus-settings-group") === "connections") {
        const visible = value === "true" || !node.closest('[data-codex-plus-settings-paged="true"]');
        if (visible && typeof activateCodexPlusRemoteConnectionsWorkbench === "function") {
          activateCodexPlusRemoteConnectionsWorkbench();
        }
      }
    });
    root.querySelectorAll("[data-codex-plus-settings-nav]").forEach((button) => {
      const current = button.getAttribute("data-codex-plus-settings-nav") === active;
      if (button.dataset.active !== String(current)) button.dataset.active = String(current);
      if (current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const body = root.querySelector('[data-codex-plus-panel="home"]')?.closest(".codex-plus-modal-body");
    if (body) {
      const feature = active.startsWith("feature:") ? active.slice(8) : "";
      if (feature && body.dataset.codexPlusFeatureView !== feature) body.dataset.codexPlusFeatureView = feature;
      if (!feature && body.dataset.codexPlusFeatureView) body.removeAttribute("data-codex-plus-feature-view");
    }
    syncCodexPlusSettingsSectionMounts(root);
  }

  function selectCodexPlusSettingsGroup(id) {
    if (id !== "connections" && typeof closeCodexPlusRemoteConnectionsModal === "function") {
      closeCodexPlusRemoteConnectionsModal();
    }
    codexPlusSettingsActiveGroup = String(id || "");
    // 大页面只在本次点击时挂载，重开设置不自动启动历史读取或任务轮询。
    if (!codexPlusSettingsActiveGroup.startsWith("feature:")) {
      try { window.localStorage.setItem(codexPlusSettingsGroupStorageKey, codexPlusSettingsActiveGroup); } catch {}
    }
    syncCodexPlusSettingsGroups();
    // 换一组从顶上看起。
    const body = document.querySelector('[data-codex-plus-panel="home"]')?.closest(".codex-plus-modal-body");
    if (body) body.scrollTop = 0;
  }

  /** 分组列表变了（清单读完、拓展菜单增减）时重画左栏；不在设置页时左栏属于别的页面，不动。 */
  function refreshCodexPlusSettingsNav() {
    if (document.querySelector(".codex-plus-modal-content")?.dataset.codexPlusActiveTab !== "home") return;
    const body = document.querySelector("[data-codex-plus-page-nav-body]");
    if (body) body.innerHTML = renderCodexPlusSettingsNavItems();
    syncCodexPlusSettingsGroups();
  }

  // ── 拓展注册的设置分区（registerSettingsSection，92-extension-views.js 登记）────────────
  // 一个分区一组，排在清单分组之后、「工具与关于」之前。外壳（标题 + 挂载点）随设置页重建；
  // 内容只在选中时调 render 画，切走或关页时调清理函数并清空——注册表持久、DOM 瞬态。
  const codexPlusSettingsSectionGroupPrefix = "ext-section:";

  function codexPlusSettingsSectionItems() {
    return codexPlusExtensionItems(codexPlusRegistry.settingsSections);
  }

  /** 分区列表的指纹：没变就不动 DOM，已经画好的分区（比如编辑到一半的 Hooks）不会被别的拓展注册冲掉。 */
  function codexPlusSettingsSectionsFingerprint() {
    return codexPlusSettingsSectionItems().map((item) => `${item.id}\u0000${item.title || ""}`).join("\u0001");
  }

  function renderCodexPlusSettingsSectionGroups() {
    return codexPlusSettingsSectionItems().map((item) => {
      const title = String(item.title || item.sectionKey || item.id);
      const icon = Object.prototype.hasOwnProperty.call(codexPlusSettingsGroupIcons, item.sectionKey) ? item.sectionKey : "plugins";
      return renderCodexPlusSettingsGroup(`${codexPlusSettingsSectionGroupPrefix}${item.id}`, title, `
            <section class="codex-plus-settings-section" aria-label="${escapeHtml(title)}">
              <h2 class="codex-plus-settings-section-title">${escapeHtml(title)}</h2>
              <div class="codex-plus-settings-extension-section" data-codex-plus-settings-section-mount="${escapeHtml(item.id)}" ${codexPlusExtensionConstants.extensionAttribute}="${escapeHtml(item.scriptKey || "")}"></div>
            </section>`, ` data-codex-plus-settings-extension="true" data-codex-plus-settings-icon="${escapeHtml(icon)}"`);
    }).join("");
  }

  function mountCodexPlusSettingsSection(mount) {
    const isFeature = mount.hasAttribute("data-codex-plus-feature-mount");
    const registry = isFeature ? codexPlusRegistry.pages : codexPlusRegistry.settingsSections;
    const item = registry.get(mount.getAttribute("data-codex-plus-settings-section-mount"));
    if (!item) return;
    mount.__codexPlusSectionMounted = true;
    mount.__codexPlusSectionOwner = item.scriptKey;
    if (isFeature) mount.__codexPlusSectionCleanup = item.onCleanup;
    const outcome = runCodexPlusExtensionCallback(item.scriptKey, "settingsSection.render", () =>
      item.render({ container: mount, close: () => {
        if (mount.isConnected && mount.__codexPlusSectionMounted) closeCodexPlusPage();
      }, script: item.scriptKey }));
    if (outcome.ok && typeof outcome.value === "function") mount.__codexPlusSectionCleanup = outcome.value;
    if (!outcome.ok) {
      mount.innerHTML = `
              <div class="codex-plus-settings-card"><div class="codex-plus-row"><div><div class="codex-plus-row-title">拓展分区加载失败</div><div class="codex-plus-row-description">${escapeHtml(item.scriptKey || "")}：${escapeHtml(outcome.error)}</div></div></div></div>`;
    }
  }

  function unmountCodexPlusSettingsSection(mount) {
    const cleanup = mount.__codexPlusSectionCleanup;
    mount.__codexPlusSectionCleanup = null;
    mount.__codexPlusSectionMounted = false;
    if (typeof cleanup === "function") {
      runCodexPlusExtensionCallback(mount.__codexPlusSectionOwner || "", "settingsSection.cleanup", cleanup);
    }
    mount.replaceChildren();
  }

  /** 分页时只画当前选中的那组；不分页（弹窗）时每组都显示，全都画。 */
  function syncCodexPlusSettingsSectionMounts(root = document) {
    const pending = [];
    root.querySelectorAll("[data-codex-plus-settings-section-mount]").forEach((mount) => {
      const group = mount.closest("[data-codex-plus-settings-group]");
      const paged = !!mount.closest('[data-codex-plus-settings-paged="true"]');
      const visible = paged ? group?.getAttribute("data-active") === "true"
        : !mount.hasAttribute("data-codex-plus-feature-mount");
      if (visible && !mount.__codexPlusSectionMounted) pending.push(mount);
      else if (!visible && mount.__codexPlusSectionMounted) unmountCodexPlusSettingsSection(mount);
    });
    // 页面顺序与按钮顺序可以不同，切换时先停止旧轮询再挂新页。
    for (const mount of pending) mountCodexPlusSettingsSection(mount);
  }

  /** 关页前把画着的分区都收掉，让拓展的清理函数有机会跑。 */
  function unmountCodexPlusSettingsSections(root = document) {
    root.querySelectorAll("[data-codex-plus-settings-section-mount]").forEach((mount) => {
      if (mount.__codexPlusSectionMounted) unmountCodexPlusSettingsSection(mount);
    });
  }

  /** 注册 / 撤销分区后重建分区外壳（指纹没变就跳过），再重画左栏。 */
  function refreshCodexPlusSettingsSections() {
    const fingerprint = codexPlusSettingsSectionsFingerprint();
    let changed = false;
    document.querySelectorAll('[data-codex-plus-panel="home"]').forEach((panel) => {
      if (panel.getAttribute("data-codex-plus-settings-sections") === fingerprint) return;
      const anchor = panel.querySelector('[data-codex-plus-settings-group="ext-menu"], [data-codex-plus-settings-tools]');
      if (!anchor) return;
      panel.querySelectorAll("[data-codex-plus-settings-extension]").forEach((node) => {
        unmountCodexPlusSettingsSections(node);
        node.remove();
      });
      anchor.insertAdjacentHTML("beforebegin", renderCodexPlusSettingsSectionGroups());
      panel.setAttribute("data-codex-plus-settings-sections", fingerprint);
      changed = true;
    });
    if (changed) refreshCodexPlusSettingsNav();
  }

  function normalizeCodexPlusSettingsCatalog(value) {
    if (!value || typeof value !== "object" || !Array.isArray(value.groups) || !Array.isArray(value.items)) return null;
    const groups = value.groups.filter((group) => group && typeof group.id === "string" && typeof group.title === "string");
    const items = value.items.filter((item) => item && typeof item.key === "string" && typeof item.group === "string"
      && typeof item.title === "string" && Array.isArray(item.surfaces));
    return groups.length && items.length ? { groups, items } : null;
  }

  function codexPlusSettingsCatalogItemVisible(item) {
    const platform = codexPlusIsWindowsPlatform ? "windows" : codexPlusIsMacPlatform ? "macos" : "linux";
    return item.surfaces.includes("codex") && (!Array.isArray(item.platforms) || item.platforms.includes(platform));
  }

  /** 重连打断读取时立即重试一次；仍被打断则留给下一次健康心跳，不循环轮询。 */
  function loadCodexPlusSettingsCatalog(fromHeartbeat = false) {
    if (codexPlusSettingsCatalog) return Promise.resolve(codexPlusSettingsCatalog);
    if (codexPlusSettingsCatalogRequest) return codexPlusSettingsCatalogRequest;
    const retrying = codexPlusSettingsCatalogStatus.status === "failed";
    codexPlusSettingsCatalogStatus = { status: "loading", message: "" };
    if (retrying) refreshCodexPlusSettingsCatalogView();
    const current = () => codexPlusBackendGeneration === window.__codexPlusBackendGeneration;
    const interrupted = (result) => result?.status === "failed" && result.message === "桥接已重新连接";
    codexPlusSettingsCatalogRequest = Promise.resolve()
      .then(() => postJson("/settings/catalog", {}))
      .then((result) => current() && !fromHeartbeat && interrupted(result) ? postJson("/settings/catalog", {}) : result)
      .then((result) => {
        const catalog = normalizeCodexPlusSettingsCatalog(result);
        if (catalog) {
          codexPlusSettingsCatalog = catalog;
          codexPlusSettingsCatalogStatus = { status: "ok", message: "" };
          return;
        }
        const message = result?.status === "failed" && result.message ? String(result.message) : "后端返回的设置项清单格式不正确";
        codexPlusSettingsCatalogStatus = { status: "failed", message, retryOnHeartbeat: !fromHeartbeat && interrupted(result) };
      }, (error) => {
        codexPlusSettingsCatalogStatus = { status: "failed", message: error?.message || String(error) };
      })
      .then(() => {
        codexPlusSettingsCatalogRequest = null;
        if (!current()) return null;
        if (codexPlusSettingsCatalogStatus.status === "failed") {
          sendCodexPlusDiagnostic("settings_catalog_load_failed", { message: codexPlusSettingsCatalogStatus.message });
        }
        refreshCodexPlusSettingsCatalogView();
        return codexPlusSettingsCatalog;
      });
    return codexPlusSettingsCatalogRequest;
  }

  function renderCodexPlusSettingsSection(title, rows, description = "") {
    const label = escapeHtml(title);
    return `
            <section class="codex-plus-settings-section" aria-label="${label}" data-codex-plus-settings-catalog="section">
              <h2 class="codex-plus-settings-section-title">${label}</h2>${description ? `
              <p class="codex-plus-settings-section-description">${escapeHtml(description)}</p>` : ""}
              <div class="codex-plus-settings-card">${rows}</div>
            </section>`;
  }

  /** 一个分组：清单分组（连同接在后面的服务配置节）或「工具与关于」，左栏里一项对应一个。 */
  function renderCodexPlusSettingsGroup(id, label, content, attrs = "") {
    return `
          <div class="codex-plus-settings-group" data-codex-plus-settings-group="${escapeHtml(id)}" data-codex-plus-settings-label="${escapeHtml(label)}" data-active="${String(id === codexPlusSettingsActiveGroup)}"${attrs}>${content}
          </div>`;
  }

  /** 后端连接状态不是设置项，固定放在第一组的最前面（清单读取失败时也要能看到它）。 */
  function renderCodexPlusBackendStatusRow() {
    return `
                <div class="codex-plus-row">
                  <div><div class="codex-plus-row-title">后端连接</div><div class="codex-plus-row-description">每 5 秒检查一次 launcher 后端状态。</div></div>
                  <div class="codex-plus-backend-status">
                    <div class="codex-plus-backend-label" data-codex-backend-status="true" data-status="checking">正在检查后端…</div>
                  </div>
                </div>`;
  }

  /** 清单 key 是 BackendSettings 字段；能映射到本页设置 key 的走 setCodexPlusSetting（带即时副作用）。 */
  function codexPlusLocalSettingKey(backendKey) {
    return Object.keys(codexPlusBackendSettingMap).find((key) => codexPlusBackendSettingMap[key] === backendKey) || "";
  }

  function codexPlusSettingsCatalogDescription(item) {
    const enhancementsOn = codexPlusBackendSettings.enhancementsEnabled !== false;
    return (enhancementsOn && item.descriptionWhenEnhancementsOn) || item.description || "";
  }

  /** 总开关变化后刷新带两套说明的行。 */
  function syncCodexPlusSettingsCatalogDescriptions() {
    if (!codexPlusSettingsCatalog) return;
    document.querySelectorAll("[data-codex-plus-setting-description]").forEach((node) => {
      const key = node.getAttribute("data-codex-plus-setting-description");
      const item = codexPlusSettingsCatalog.items.find((candidate) => candidate.key === key);
      const description = item ? codexPlusSettingsCatalogDescription(item) : "";
      if (item && node.textContent !== description) node.textContent = description;
    });
  }

  // 与管理器增强页一致：「（实验）」从标题里拿出来做成小标签；说明里写了要重启 Codex 的，标题旁加「需重启」。
  const codexPlusExperimentalTitle = /\s*(?:（实验性?）|\(experimental\))$/i;
  const codexPlusRestartHint = /重启 ?Codex|重新启动 ?Codex|下次启动 ?Codex|restart(?:ing)? Codex|relaunch/i;

  function renderCodexPlusSettingsCatalogTitle(item, description) {
    const experimental = codexPlusExperimentalTitle.test(item.title);
    const tags = [
      experimental ? '<em class="codex-plus-feature-tag" data-tone="experimental">实验</em>' : "",
      item.restart === true || codexPlusRestartHint.test(description) ? '<em class="codex-plus-feature-tag">需重启</em>' : "",
    ].join("");
    return escapeHtml(experimental ? item.title.replace(codexPlusExperimentalTitle, "") : item.title) + tags;
  }

  async function loadCodexPlusUsageStorage(details) {
    const size = details.querySelector("[data-usage-storage-bytes]");
    const path = details.querySelector("[data-usage-storage-directory]");
    details.dataset.loading = "true";
    try {
      const result = await postJson("/settings/usage-history-storage", {});
      if (result.status !== "ok" || !Number.isSafeInteger(result.bytes) || result.bytes < 0 || typeof result.directory !== "string") {
        throw new Error(result.message || "未取得用量库存储信息");
      }
      size.textContent = result.bytes < 1024 ** 2
        ? `${result.bytes.toLocaleString()} B`
        : `${(result.bytes / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`;
      path.textContent = result.directory;
    } catch (error) {
      size.textContent = "读取失败";
      path.textContent = error.message;
    } finally {
      delete details.dataset.loading;
    }
  }

  function renderCodexPlusSettingsCatalogRow(item) {
    const title = escapeHtml(item.title);
    let control = "";
    if (item.control === "bool") {
      const localKey = codexPlusLocalSettingKey(item.key);
      const binding = localKey ? `data-codex-plus-setting="${escapeHtml(localKey)}"` : `data-codex-backend-setting="${escapeHtml(item.key)}"`;
      const toggle = `<button type="button" class="codex-plus-toggle" ${binding} role="switch" aria-checked="false" aria-label="${title}"><span></span></button>`;
      control = toggle;
    }
    // 不认识的控件类型宁可不显示，也不显示一个点了不生效的行。
    if (!control) return "";
    // 独立模式补丁在增强开启时换一句说明，与管理器一致；切换由 syncCodexPlusSettingsCatalogDescriptions 完成。
    const rawDescription = codexPlusSettingsCatalogDescription(item);
    const description = escapeHtml(rawDescription);
    const descriptionData = item.descriptionWhenEnhancementsOn ? ` data-codex-plus-setting-description="${escapeHtml(item.key)}"` : "";
    const storage = item.key === "usageHistoryEnabled" ? `
                <div class="codex-plus-row" data-codex-plus-usage-storage>
                  <div role="status">
                    <div class="codex-plus-row-title">用量库占用 <span data-usage-storage-bytes>正在读取</span></div>
                    <div class="codex-plus-row-description">保存目录 <span data-usage-storage-directory></span></div>
                  </div>
                </div>` : "";
    return `
                <div class="codex-plus-row" data-codex-plus-setting-row="${escapeHtml(item.key)}">
                  <div><div class="codex-plus-row-title">${renderCodexPlusSettingsCatalogTitle(item, rawDescription)}</div><div class="codex-plus-row-description"${descriptionData}>${description}</div></div>
                  ${control}
                </div>${storage}`;
  }

  /** 一组里的行，按清单顺序。 */
  function renderCodexPlusSettingsGroupRows(catalog, group) {
    return catalog.items.filter((item) => item.group === group.id && codexPlusSettingsCatalogItemVisible(item))
      .map((item) => renderCodexPlusSettingsCatalogRow(item)).filter(Boolean);
  }

  /** 设置页主体：清单就绪时按分组生成，否则显示读取中 / 读取失败与重试。 */
  function renderCodexPlusSettingsCatalogSections() {
    const catalog = codexPlusSettingsCatalog;
    if (!catalog) {
      const failed = codexPlusSettingsCatalogStatus.status === "failed";
      const message = codexPlusSettingsCatalogStatus.message;
      const state = failed
        ? `
                <div class="codex-plus-row" data-codex-plus-settings-catalog-state="failed" role="alert">
                  <div><div class="codex-plus-row-title">设置项读取失败</div><div class="codex-plus-row-description">无法从 codex-max 后端读取设置项清单${message ? `：${escapeHtml(message)}` : ""}。确认后端已连接后重试。</div></div>
                  <button type="button" class="codex-plus-action-button" data-codex-plus-settings-catalog-retry="true">重试</button>
                </div>`
        : `
                <div class="codex-plus-row" data-codex-plus-settings-catalog-state="loading" role="status">
                  <div><div class="codex-plus-row-title">正在读取设置项…</div><div class="codex-plus-row-description">设置项清单由 codex-max 后端提供，读取完成后显示。</div></div>
                </div>`;
      return renderCodexPlusSettingsGroup("core", "常规", renderCodexPlusSettingsSection("设置", renderCodexPlusBackendStatusRow() + state),
        ' data-codex-plus-settings-catalog="group"');
    }
    // #686：「上下文感知建议」读写的是 Codex 自己的设置，不在后端清单里；放进 chat 组，
    // 清单没有这一组时放第一组，保证总能看到。
    const ambientGroupId = catalog.groups.some((group) => group.id === "chat")
      ? "chat"
      : catalog.groups[0]?.id;
    return catalog.groups.map((group, index) => {
      const rows = renderCodexPlusSettingsGroupRows(catalog, group);
      if (group.id === ambientGroupId) rows.push(renderCodexAmbientSuggestionsRow());
      if (group.id === "connections" && typeof renderCodexPlusSshGuardThresholdRow === "function") {
        rows.push(renderCodexPlusSshGuardThresholdRow());
      }
      if (index === 0) rows.unshift(renderCodexPlusBackendStatusRow());
      const section = rows.length ? renderCodexPlusSettingsSection(group.title, rows.join(""), group.description || "") : "";
      // 会话维护一节（46-service-settings.js）挂在「会话」分组后面；远程连接工作台（46-remote-connections-page.js）挂在「远程连接」分组后面。
      const service = typeof renderCodexPlusServiceSettingsAfterGroup === "function" ? renderCodexPlusServiceSettingsAfterGroup(group.id) : "";
      const workbench = group.id === "connections" && typeof renderCodexPlusRemoteConnectionsWorkbench === "function"
        ? renderCodexPlusRemoteConnectionsWorkbench()
        : "";
      return section || service || workbench
        ? renderCodexPlusSettingsGroup(group.id, group.title, section + service + workbench, ' data-codex-plus-settings-catalog="group"')
        : "";
    }).join("");
  }

  /** 清单状态变化后重建设置页里由清单生成的部分，并把开关状态同步回来。 */
  function refreshCodexPlusSettingsCatalogView() {
    let rendered = false;
    document.querySelectorAll('[data-codex-plus-panel="home"]').forEach((panel) => {
      // 顺序：清单分组 → 拓展分区 → 拓展设置 → 工具与关于。清单分组插在后三者里最靠前的那个前面。
      const anchor = panel.querySelector('[data-codex-plus-settings-extension], [data-codex-plus-settings-group="ext-menu"], [data-codex-plus-settings-tools]');
      if (!anchor) return;
      const retryFocused = !!document.activeElement?.closest?.("[data-codex-plus-settings-catalog-retry]");
      panel.querySelectorAll("[data-codex-plus-settings-catalog]").forEach((node) => node.remove());
      anchor.insertAdjacentHTML("beforebegin", renderCodexPlusSettingsCatalogSections());
      if (retryFocused) {
        panel.querySelector("[data-codex-plus-settings-catalog-retry], [data-codex-plus-settings-catalog] .codex-plus-toggle")?.focus({ preventScroll: true });
      }
      rendered = true;
    });
    if (!rendered) return;
    // 清单读完后分组才齐：左栏跟着重画，记住的分组也在这时才能落位。
    refreshCodexPlusSettingsNav();
    syncCodexPlusSettingsGroups();
    renderBackendStatus();
    refreshCodexPlusBackendToggles();
    syncCodexAmbientSuggestionsToggles();
  }

  function openCodexPlusModal(options = {}) {
    const pageMode = options.page === true;
    const initialTab = codexPlusModalTab(options.tab);
    closeCodexPlusPage();
    document.querySelectorAll(".codex-plus-modal-overlay").forEach((node) => node.remove());
    document.querySelectorAll(`.${codexPlusPageClass}, [data-codex-plus-dialog="true"]`).forEach((node) => node.remove());
    const overlay = document.createElement("div");
    if (codexPlusSettingsActiveGroup.startsWith("feature:")) codexPlusSettingsActiveGroup = "";
    overlay.className = pageMode ? codexPlusPageClass : "codex-plus-modal-overlay";
    overlay.dataset.codexPlusPage = String(pageMode);
    applyCodexPlusTheme(overlay);
    // 跟随 Codex 的界面缩放。必须在写 innerHTML 之前设好，否则内部那些
    // calc(100% / var(--codex-plus-zoom-inverse)) 会先按 1 算一遍再被 zoom 放大。
    applyCodexPlusZoom(overlay);
    // 下拉箭头与勾选图标使用已安装的 Lucide ChevronDown / Check（ISC）路径。
    overlay.innerHTML = `
      <div class="codex-plus-modal-content" role="dialog" aria-modal="true" aria-label="codex-max">
        <div class="codex-plus-modal-header">
          <div class="codex-plus-modal-title"><span class="codex-plus-backend-indicator" data-codex-backend-indicator="true" data-status="checking"></span><span data-codex-plus-version="true">codex-max ${codexPlusVersion}</span></div>
          ${pageMode ? "" : `<button type="button" class="codex-plus-modal-close" aria-label="关闭">×</button>`}
        </div>
        <div class="codex-plus-modal-body">
          <div class="codex-plus-panel codex-plus-settings" data-codex-plus-panel="home" data-codex-plus-settings-sections="${escapeHtml(codexPlusSettingsSectionsFingerprint())}">
            ${renderCodexPlusSettingsCatalogSections()}
            ${renderCodexPlusSettingsSectionGroups()}
            <div class="codex-plus-settings-group" data-codex-plus-settings-group="ext-menu" data-codex-plus-settings-label="拓展设置" data-active="${String(codexPlusSettingsActiveGroup === "ext-menu")}">
            <section class="codex-plus-settings-section" aria-label="拓展设置" data-codex-plus-ext-menu-host="true">
              <h2 class="codex-plus-settings-section-title">拓展设置</h2>
              <p class="codex-plus-settings-section-description">已启用的拓展注册的开关与操作。</p>
            ${renderCodexPlusExtensionMenuRows()}
            </section>
            </div>
            <div class="codex-plus-settings-group" data-codex-plus-settings-group="tools" data-codex-plus-settings-label="工具与关于" data-active="${String(codexPlusSettingsActiveGroup === "tools")}" data-codex-plus-settings-tools="true">
            <section class="codex-plus-settings-section" aria-label="工具与关于">
              <h2 class="codex-plus-settings-section-title">工具与关于</h2>
              <div class="codex-plus-settings-card">
                <div class="codex-plus-row">
                  <div><div class="codex-plus-row-title">管理工具</div><div class="codex-plus-row-description">增强总开关、供应商、本地服务与会话维护在管理工具里设置。</div></div>
                  <button type="button" class="codex-plus-action-button" data-codex-open-manager="true">打开管理工具</button>
                </div>
                <div class="codex-plus-row">
                  <div><div class="codex-plus-row-title">打开 DevTools</div><div class="codex-plus-row-description">打开当前 Codex 页面开发者工具，方便查看用户拓展报错。</div></div>
                  <button type="button" class="codex-plus-action-button" data-codex-open-devtools="true">打开 DevTools</button>
                </div>
                <div class="codex-plus-row">
                  <div><div class="codex-plus-row-title">关于 codex-max</div><div class="codex-plus-about">codex-max 是通过外部 launcher 注入的增强菜单，不修改 Codex App 原始安装文件。<br>Build: <span data-codex-plus-build="true">${codexPlusBuild}</span><br>GitHub: <a href="https://github.com/wangbingnan136/codex-max" target="_blank" rel="noreferrer">https://github.com/wangbingnan136/codex-max</a><br>Telegram: <a href="https://t.me/codex-max" target="_blank" rel="noreferrer">https://t.me/codex-max</a></div></div>
                </div>
                <div class="codex-plus-row">
                  <div><div class="codex-plus-row-title">提出问题</div><div class="codex-plus-row-description">打开 GitHub Issues 反馈问题或建议。</div></div>
                  <button type="button" class="codex-plus-issue-button" data-codex-plus-issue="true">提出问题</button>
                </div>
              </div>
            </section>
            </div>
          </div>
        </div>
      </div>
    `;
    overlay.querySelectorAll(".codex-plus-toggle[data-codex-plus-setting], .codex-plus-toggle[data-codex-backend-setting]").forEach((button) => {
      button.setAttribute("role", "switch");
      button.setAttribute("aria-checked", "false");
      button.setAttribute("aria-label", button.closest(".codex-plus-row")?.querySelector(".codex-plus-row-title")?.textContent || "设置");
    });
    const closeButton = overlay.querySelector(".codex-plus-modal-close");
    closeButton?.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (typeof closeCodexPlusRemoteConnectionsModal === "function") closeCodexPlusRemoteConnectionsModal();
      overlay.remove();
      if (pageMode) setCodexPlusSidebarNavActive(false);
    }, true);
    const onOverlayInput = (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (typeof handleCodexPlusRemoteConnectionsInput === "function" && handleCodexPlusRemoteConnectionsInput(target)) return;
      if (typeof handleCodexPlusServiceSettingsChange === "function" && handleCodexPlusServiceSettingsChange(target)) return;
    };
    // 拼音组字期间重绘会替换输入框、打断输入法；组字结束再按最终文字处理。
    overlay.addEventListener("input", (event) => {
      if (!event.isComposing) onOverlayInput(event);
    }, true);
    overlay.addEventListener("compositionend", onOverlayInput, true);
    overlay.addEventListener("change", (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (typeof handleCodexPlusRemoteConnectionsChange === "function" && handleCodexPlusRemoteConnectionsChange(target)) return;
    }, true);
    overlay.addEventListener("contextmenu", (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      if (typeof handleCodexPlusRemoteConnectionsContextMenu === "function" && handleCodexPlusRemoteConnectionsContextMenu(event, target)) return;
    }, true);
    overlay.addEventListener("keydown", (event) => {
      if (typeof handleCodexPlusRemoteConnectionsKeyDown === "function" && handleCodexPlusRemoteConnectionsKeyDown(event)) return;
    }, true);
    overlay.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      // 拓展注册的菜单项。放在最前面是因为它的判定完全基于自己的 data 属性，
      // 与下面那些内置分支不会重叠；万一将来重叠，也应当由拓展优先拿到。
      if (handleCodexPlusExtensionMenuClick(target)) return;
      if (typeof handleCodexPlusRemoteConnectionsClick === "function" && handleCodexPlusRemoteConnectionsClick(target)) return;
      if (typeof handleCodexPlusServiceSettingsClick === "function" && handleCodexPlusServiceSettingsClick(target)) return;
      // 设置页左栏：切换右边显示的分组。
      const settingsNav = target?.closest("[data-codex-plus-settings-nav]");
      if (settingsNav) {
        selectCodexPlusSettingsGroup(settingsNav.getAttribute("data-codex-plus-settings-nav"));
        return;
      }
      if (target?.closest("[data-codex-plus-settings-catalog-retry]")) {
        void loadCodexPlusSettingsCatalog();
        return;
      }
      if (target?.closest("[data-codex-open-devtools]")) {
        postJson("/devtools/open", {});
        return;
      }
      if (target?.closest("[data-codex-open-manager]")) {
        openManagerFromCodex();
        return;
      }
      const issueButton = target?.closest("[data-codex-plus-issue]");
      if (issueButton) {
        const issueUrl = "https://github.com/wangbingnan136/codex-max/issues";
        window.open(issueUrl, "_blank");
        return;
      }
      const ambientToggle = target?.closest("[data-codex-app-ambient-suggestions]");
      if (ambientToggle) {
        if (ambientToggle.disabled || ambientToggle.dataset.pending === "true") return;
        void setCodexAmbientSuggestionsEnabled(ambientToggle.dataset.enabled !== "true");
        return;
      }
      const toggle = target?.closest("[data-codex-plus-setting]");
      if (toggle) {
        if (toggle.disabled || toggle.dataset.pending === "true") return;
        const key = toggle.getAttribute("data-codex-plus-setting");
        setCodexPlusSetting(key, !codexPlusSettings()[key]);
        return;
      }
      const backendToggle = target?.closest("[data-codex-backend-setting]");
      if (backendToggle) {
        const key = backendToggle.getAttribute("data-codex-backend-setting");
        const next = !codexPlusBackendSettings[key];
        void setBackendSetting(key, next).catch(() => {});
        return;
      }
    }, true);
    document.body.appendChild(overlay);
    if (pageMode) {
      observeCodexPlusPageLayout(overlay);
      // 必须在 selectCodexPlusTab 之前建好两栏，否则刷新左面板时找不到容器。
      installCodexPlusPageLayout(overlay, initialTab);
    }
    selectCodexPlusTab(initialTab);
    // 必须在 selectCodexPlusTab 之后：激活态要靠 data-codex-plus-active-tab
    // 判断当前是 codex-max 还是「拓展」，提前调用会永远落到 home 上。
    if (pageMode) setCodexPlusSidebarNavActive(true, codexPlusActiveEntry() || "home");
    renderCodexPlusMenu();
    refreshCodexPlusBackendToggles();
    renderBackendStatus();
    // 每次打开都重读一次：用户可能在 Codex 设置页（官方登录时可见）改过。
    void loadCodexAmbientSuggestionsSetting();
    // 清单已缓存时上面的模板已经按清单渲染；否则读完后再替换“正在读取”占位。
    if (!codexPlusSettingsCatalog) void loadCodexPlusSettingsCatalog();
  }

  function openCodexPlusPage() {
    openCodexPlusModal({ page: true });
  }

  function closeCodexPlusPage() {
    clearTimeout(window.__codexPlusPageNavigationCloseTimer);
    window.__codexPlusPageNavigationCloseTimer = null;
    window.removeEventListener("resize", window.__codexPlusPageResizeHandler);
    window.__codexPlusPageResizeHandler = null;
    window.__codexPlusPageLayoutObserver?.disconnect();
    window.__codexPlusPageLayoutObserver = null;
    window.__codexPlusHeaderObserver?.disconnect();
    window.__codexPlusHeaderObserver = null;
    window.__codexPlusPageLayoutTargets = null;
    // typeof 守卫：测试会把关页函数单独切出来执行。
    if (typeof unmountCodexPlusSettingsSections === "function") unmountCodexPlusSettingsSections();
    if (typeof closeCodexPlusRemoteConnectionsModal === "function") closeCodexPlusRemoteConnectionsModal();
    document.querySelectorAll(`.${codexPlusPageClass}`).forEach((node) => node.remove());
    setCodexPlusSidebarNavActive(false);
    restoreCodexPlusPageBackButton();
  }

  function codexPlusNativeBackButton() {
    const labels = new Set(["back", "go back", "返回", "后退"]);
    const selector = selectors.appHeader.split(",").map((header) => `${header.trim()} button`).join(", ");
    const buttons = Array.from(document.querySelectorAll(selector))
      .filter((button) => !button.closest(`.${codexPlusPageClass}, [data-codex-plus-ext]`));
    // 宿主的前进按钮复用返回箭头并水平翻转；路径识别不依赖界面语言。
    const backIcon = 'svg:not([class~="-scale-x-100"]) path[d^="M6.96231 2.96214C7.16727 2.7574"]';
    // 同时挂载的隐藏标题栏可能排在可见标题栏前面。只量候选按钮，保留图标优先的匹配顺序。
    const visible = (button) => {
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0
        && rect.right > 0 && rect.bottom > 0
        && rect.left < window.innerWidth && rect.top < window.innerHeight
        && getComputedStyle(button).visibility === "visible"
        && !button.closest("[inert]");
    };
    return buttons.find((button) => button.querySelector(backIcon) && visible(button))
      || buttons.find((button) => labels.has(String(button.getAttribute("aria-label") || button.title || "").trim().toLowerCase()) && visible(button))
      || null;
  }

  function restoreCodexPlusPageBackButton() {
    const state = window.__codexPlusPageBackButtonState;
    window.__codexPlusPageBackButtonState = null;
    if (!state) return;
    for (const [name, value] of state.attributes) {
      if (value === null) state.button.removeAttribute(name);
      else state.button.setAttribute(name, value);
    }
  }

  function syncCodexPlusPageBackButton(verifyTitlebarLayer = false) {
    if (window.__codexPlusPageNavigationCloseTimer != null) return;
    const page = document.querySelector(`.${codexPlusPageClass}`);
    if (!page) {
      restoreCodexPlusPageBackButton();
      return;
    }
    const button = codexPlusNativeBackButton();
    if (!button) {
      restoreCodexPlusPageBackButton();
      return;
    }
    const changed = window.__codexPlusPageBackButtonState?.button !== button;
    if (changed) {
      restoreCodexPlusPageBackButton();
      window.__codexPlusPageBackButtonState = {
        button,
        attributes: ["disabled", "aria-disabled", "tabindex", "data-disabled"]
          .map((name) => [name, button.getAttribute(name)]),
      };
    }
    // 原生界面可能在覆盖页打开期间重新写入禁用状态，关页时要还原最新值。
    if (!changed) {
      for (const attribute of window.__codexPlusPageBackButtonState.attributes) {
        const value = button.getAttribute(attribute[0]);
        if (value !== null) attribute[1] = value;
      }
    }
    // 覆盖页自身可返回，即使原生历史尚无上一页也必须能点击。
    button.removeAttribute("disabled");
    button.removeAttribute("aria-disabled");
    button.removeAttribute("data-disabled");
    if (button.getAttribute("tabindex") === "-1") button.removeAttribute("tabindex");
    // 标题栏位于独立层叠上下文时，单独提高按钮的 z-index 仍会被页面挡住。
    // 先撤销上一轮裁切再判断遮挡，避免连续测量交替打开、关闭裁切。
    if ((changed || verifyTitlebarLayer) && page.dataset?.codexPlusTitlebar === "inset") {
      delete page.dataset.codexPlusTitlebarBehind;
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (page.contains(hit)) {
        const header = button.closest(selectors.appHeader);
        const zoom = Number(page.style.getPropertyValue("--codex-plus-zoom")) || 1;
        const inset = (header.getBoundingClientRect().bottom - page.getBoundingClientRect().top) / zoom;
        page.style.setProperty("--codex-plus-page-inset-top", `${Math.max(0, inset)}px`);
        page.dataset.codexPlusTitlebarBehind = "true";
      }
    }
  }

  function closeCodexPlusPageAfterNativeNavigation() {
    const page = document.querySelector(`.${codexPlusPageClass}`);
    if (!page) return;
    clearTimeout(window.__codexPlusPageNavigationCloseTimer);
    // 原生导航前撤销临时属性，避免延迟关闭覆盖导航提交后的返回状态。
    restoreCodexPlusPageBackButton();
    const timer = setTimeout(() => {
      if (window.__codexPlusPageNavigationCloseTimer !== timer) return;
      window.__codexPlusPageNavigationCloseTimer = null;
      if (document.querySelector(`.${codexPlusPageClass}`) === page) closeCodexPlusPage();
    }, 0);
    window.__codexPlusPageNavigationCloseTimer = timer;
  }

  function installCodexPlusPageNavigationCloseHandler() {
    syncCodexPlusPageBackButton();
    document.removeEventListener("click", window.__codexPlusPageNavigationCloseHandler, true);
    window.removeEventListener("click", window.__codexPlusPageNavigationCloseHandler, true);
    window.__codexPlusPageNavigationCloseHandler = (event) => {
      if (!document.querySelector(`.${codexPlusPageClass}`)) return;
      const target = event.target instanceof Element ? event.target : event.target?.parentElement;
      const button = target?.closest("button");
      const nativeButton = button?.closest(selectors.appHeader) && !button.closest(`.${codexPlusPageClass}, [data-codex-plus-ext]`);
      if (nativeButton && button === codexPlusNativeBackButton()) {
        // 原生界面仍在覆盖页下方，关闭即可；继续后退会跳过进入前的界面。
        event.preventDefault();
        event.stopImmediatePropagation();
        closeCodexPlusPage();
        return;
      }
      // 前进由原生处理。必须在原生历史更新前撤销临时启用，否则关页会把返回重新禁用。
      if (nativeButton) {
        const label = String(button.getAttribute("aria-label") || button.title || "").trim();
        if (/^(?:forward|go forward|前进)$/i.test(label)
            || button.querySelector('svg[class~="-scale-x-100"] path[d^="M6.96231 2.96214C7.16727 2.7574"]')) {
          closeCodexPlusPageAfterNativeNavigation();
          return;
        }
      }
      // 侧栏收起时原生侧栏能悬浮在页面之上（10-style.js），点里面的入口同样是去原生页面。
      const nativeSidebarItem = target?.closest("[data-sidebar-navigation-root] :is(button, a)");
      if (!target?.closest(selectors.sidebarThread) && !(nativeSidebarItem && !nativeSidebarItem.closest("[data-codex-plus-sidebar-nav]"))) return;
      // Let Codex's own click handler update its route before removing our page.
      closeCodexPlusPageAfterNativeNavigation();
    };
    window.addEventListener("click", window.__codexPlusPageNavigationCloseHandler, true);
  }

  /**
   * 侧栏里的一行入口：codex-max 自己的入口，以及没有图标栏的外壳里拓展页面的入口。
   * 复制一个原生行当模板，外观跟着 Codex 走。
   */
  function createCodexPlusSidebarNavRow({ id, template, label, iconMarkup, withStatus, onActivate }) {
    const wrapper = document.createElement("div");
    wrapper.id = id;
    wrapper.__codexPlusGeneration = codexPlusBackendGeneration;
    wrapper.dataset.codexPlusSidebarNav = "true";
    const button = (template || document.createElement("button")).cloneNode(true);
    if (!(button instanceof HTMLElement)) return null;
    if (!button.className) button.className = "h-token-nav-row w-full flex items-center gap-2 px-3 py-2 text-sm";
    button.type = "button";
    button.removeAttribute("data-state");
    button.removeAttribute("data-sidebar-destination");
    button.removeAttribute("aria-current");
    // 模板可能是正选中的 codex-max 行，选中态不能跟着复制过来。
    button.removeAttribute("data-active");
    button.removeAttribute("disabled");
    button.removeAttribute("aria-disabled");
    button.setAttribute("aria-label", label);
    button.textContent = "";
    button.innerHTML = `<span class="codex-plus-sidebar-nav-icon" aria-hidden="true">${iconMarkup}</span><span class="truncate">${escapeHtml(label)}</span>`
      + (withStatus
        ? `<span class="codex-plus-sidebar-nav-status" data-status="${codexPlusBackendStatus.status || "checking"}" aria-hidden="true"></span>`
        : "");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onActivate();
    }, true);
    wrapper.appendChild(button);
    return wrapper;
  }

  function installCodexPlusSidebarNavigation() {
    document.querySelectorAll(`#${codexPlusMenuId}, [data-codex-plus-menu="true"]`).forEach((node) => node.remove());
    // 旧版的侧边栏会话列表在 aside 里带 role="navigation"。新版把这个 role 挪去了
    // 缩略图面板/演示目录，所以留一条限定在 aside 内的兜底。
    // 注意：新版图标栏也是 aside 里的 <nav>，且文档顺序在前，而 querySelector 的选择器
    // 列表是按文档顺序取首个命中项的——必须显式排除图标栏，否则会挂到它上面。
    const navigation = document.querySelector('aside.app-shell-left-panel nav[role="navigation"]')
      || Array.from(document.querySelectorAll("aside.app-shell-left-panel nav"))
        .find((nav) => !nav.hasAttribute("data-app-navigation-rail"))
      || null;
    if (!navigation) return;
    const navButtons = Array.from(navigation.querySelectorAll("button"));
    const pluginButton = navButtons.find((button) => {
      if (button.querySelector(selectors.pluginSvgPath)) return true;
      const label = (button.getAttribute("aria-label") || button.textContent || "").trim();
      return /^(插件|Plugins)$/i.test(label);
    });
    const insertionButton = pluginButton || navButtons.find((button) => {
      const label = (button.getAttribute("aria-label") || button.textContent || "").replace(/\s+/g, " ").trim();
      return /^(已安排|Scheduled|拉取请求|Pull requests|新对话|New chat)$/i.test(label);
    });
    if (navigation.dataset.codexPlusSidebarNavigationListener !== "true") {
      navigation.dataset.codexPlusSidebarNavigationListener = "true";
      navigation.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : event.target?.parentElement;
        if (target?.closest("[data-codex-plus-sidebar-nav]")) return;
        if (target?.closest("button, a")) closeCodexPlusPageAfterNativeNavigation();
      }, true);
    }
    let wrapper = document.getElementById(codexPlusSidebarNavId);
    const parent = insertionButton?.parentElement || navigation;
    if (!wrapper || wrapper.parentElement !== parent || !codexPlusNavEntryReusable(wrapper)) {
      wrapper?.remove();
      wrapper = createCodexPlusSidebarNavRow({
        id: codexPlusSidebarNavId,
        template: insertionButton,
        label: "codex-max",
        iconMarkup: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M3 12h18M5.5 5.5l13 13M18.5 5.5l-13 13"/></svg>',
        withStatus: true,
        onActivate: () => openCodexPlusPage(),
      });
      if (!wrapper) return;
      if (insertionButton?.nextSibling) {
        parent.insertBefore(wrapper, insertionButton.nextSibling);
      } else {
        parent.appendChild(wrapper);
      }
    }
    const status = wrapper.querySelector(".codex-plus-sidebar-nav-status");
    if (status) status.dataset.status = codexPlusBackendStatus.status || "checking";
  }

  function removeCodexPlusRailNavigation() {
    document.getElementById(codexPlusRailNavId)?.remove();
  }

  function detachCodexPlusSidebarNavigation() {
    document.getElementById(codexPlusSidebarNavId)?.remove();
  }

  /**
   * 挑一个原生 rail 按钮当模板。
   *
   * 优先 builtin:projects——它在 primary 区，且不像 builtin:library 那样会走
   * tooltip/triggerRef 的特殊分支。找不到就退回第一个可见 destination。
   */
  function codexPlusRailTemplateButton(rail) {
    const preferred = rail.querySelector(`${codexPlusRailDestinationSelector}[data-sidebar-destination="builtin:projects"]`);
    if (preferred) return preferred;
    const candidates = Array.from(rail.querySelectorAll(codexPlusRailDestinationSelector))
      .filter((node) => node.closest("nav") === rail);
    // 优先挑未选中的：clone 会把选中态的属性和配色一起带过来，
    // 表现为入口在没有任何页面打开时也显示成选中。
    const isSelected = (node) => node.getAttribute("aria-current") === "page" || node.hasAttribute("data-selected");
    return candidates.find((node) => !isSelected(node)) || candidates[0] || null;
  }

  function codexPlusRailPrimaryAnchor(rail) {
    const fixedIds = [
      'builtin:home',
      'builtin:customize',
    ];
    const buttons = Array.from(rail.querySelectorAll(codexPlusRailDestinationSelector));
    return buttons.find((node) => {
      const id = node.getAttribute("data-sidebar-destination") || "";
      return id && !fixedIds.includes(id);
    }) || null;
  }

  /**
   * 入口按钮能否沿用。
   *
   * 同页重复注入（codex-max 重启 / 升级而 Codex 没重启）时，上一次注入建的入口按钮还在，
   * 按钮上绑的是旧闭包：点「拓展」打开的仍是旧版页面，里面的开关也走旧逻辑。
   * 按钮记下建它的注入代次；最新一代遇到别代的按钮就重建。旧代即便还在跑也不重建，
   * 免得两代来回抢同一个 id。
   */
  function codexPlusNavEntryReusable(node) {
    return node.__codexPlusGeneration === codexPlusBackendGeneration
      || codexPlusBackendGeneration !== window.__codexPlusBackendGeneration;
  }

  function createCodexPlusRailButton({ id, template, label, iconMarkup, withStatus, onActivate }) {
    const wrapper = document.createElement("div");
    wrapper.id = id;
    wrapper.__codexPlusGeneration = codexPlusBackendGeneration;
    wrapper.dataset.codexPlusRail = "home";
    // 模板拿不到时不回退到旧模式，而是自建一个按钮：rail 上 destination 可能在
    // 登录态/接口就绪前还是空的，那只是暂时状态，不该让入口整个消失。
    const button = template
      ? template.cloneNode(true)
      : document.createElement("button");
    if (!(button instanceof HTMLElement)) return null;
    button.type = "button";
    // 留着 data-sidebar-destination 会被 Codex 的自定义/排序逻辑当成真的 destination。
    button.removeAttribute("data-sidebar-destination");
    // 留着悬浮区标记，侧栏收起时鼠标停在我们的入口上会浮出模板那一项（如「定时任务」）的原生侧栏。
    button.removeAttribute("data-slate-sidebar-peek-area");
    button.removeAttribute("data-slate-sidebar-peek-product-mode");
    button.removeAttribute("aria-expanded");
    button.removeAttribute("data-state");
    button.removeAttribute("disabled");
    button.removeAttribute("aria-disabled");
    // 选中态由 data-selected 驱动，但它只在没有 data-suppress-active-style 时生效。
    // 模板若是未选中的按钮，会带着 suppress 过来，压制掉我们的选中样式——
    // 必须移除，否则按钮永远停在未选中的暗色。
    button.removeAttribute("data-suppress-active-style");
    // 起始为未选中；激活态由 setCodexPlusSidebarNavActive 切换 data-selected。
    button.removeAttribute("data-selected");
    button.removeAttribute("aria-current");
    button.setAttribute("aria-label", label);
    // 不用 title：那会弹出系统自带的提示框，样式和位置都和原生按钮不一样。
    button.removeAttribute("title");
    attachCodexPlusRailTooltip(button, label);
    button.textContent = "";
    // 原生 rail 按钮是纯图标，没有文字标签，所以只放图标 + 状态点。
    button.innerHTML = `<span class="codex-plus-rail-icon" aria-hidden="true">${iconMarkup}</span>`
      + (withStatus
        ? `<span class="codex-plus-sidebar-nav-status" data-status="${codexPlusBackendStatus.status || "checking"}" aria-hidden="true"></span>`
        : "");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onActivate();
    }, true);
    wrapper.appendChild(button);
    return wrapper;
  }

  /**
   * 图标栏按钮的悬浮提示，外观与行为对齐原生按钮。
   *
   * 原生按钮的提示由 React（Radix Tooltip）渲染，我们复制出来的按钮接不上它，
   * 所以自己画：直接复用原生提示的样式类（深浅主题、版本更新都跟着走），找不到时
   * 用量出来的数值兜底。位置与时机照原生：按钮右侧 2px、垂直居中；悬停约 150ms
   * 出现，在相邻按钮间移动时（300ms 内）立即出现；按下、移出、失焦即消失。
   */
  const codexPlusRailTooltipDelayMs = 150;
  const codexPlusRailTooltipSkipDelayMs = 300;
  const codexPlusRailTooltipSideOffset = 2;
  const codexPlusComposerTooltipSideOffset = 6;
  let codexPlusRailTooltipTimer = null;
  let codexPlusRailTooltipHiddenAt = 0;
  let codexPlusRailTooltipOwner = null;
  let codexPlusNativeTooltipClassCache;

  /**
   * 原生提示的样式类名带构建哈希（如 _Tooltip_11i4f_2），每个版本都可能变，只能运行时找。
   * 它独有一条 `[data-side="bottom"][data-default-side-offset="true"]` 变体，用来和
   * 其它同名前缀的组件区分开。规则可能嵌在 @layer / @supports 里，要递归找。
   */
  function codexPlusNativeTooltipClass(sheets = document.styleSheets) {
    if (codexPlusNativeTooltipClassCache !== undefined) return codexPlusNativeTooltipClassCache;
    const signature = /^\.(_Tooltip_[\w-]+)\[data-side="bottom"\]\[data-default-side-offset="true"\]$/;
    let found = "";
    const walk = (rules) => {
      for (const rule of rules || []) {
        if (found) return;
        const match = signature.exec(rule.selectorText || "");
        if (match) found = match[1];
        else if (rule.cssRules) walk(rule.cssRules);
      }
    };
    for (const sheet of sheets || []) {
      try {
        walk(sheet.cssRules);
      } catch {}
      if (found) break;
    }
    // 只缓存找到的结果：样式表可能晚于第一次悬停才加载完。
    if (found) codexPlusNativeTooltipClassCache = found;
    return found;
  }

  function hideCodexPlusRailTooltip() {
    clearTimeout(codexPlusRailTooltipTimer);
    codexPlusRailTooltipTimer = null;
    const node = document.getElementById("codex-plus-rail-tooltip");
    if (node) {
      node.remove();
      codexPlusRailTooltipHiddenAt = Date.now();
    }
    codexPlusRailTooltipOwner = null;
  }

  function showCodexPlusRailTooltip(button, label, side = "right") {
    if (!button.isConnected || codexPlusRailTooltipOwner !== button) return;
    document.getElementById("codex-plus-rail-tooltip")?.remove();
    const nativeClass = codexPlusNativeTooltipClass();
    const zoom = codexPlusWindowZoom();
    const wrapper = document.createElement("div");
    wrapper.id = "codex-plus-rail-tooltip";
    markCodexPlusExtensionNode(wrapper, "builtin-rail-tooltip");
    // 挂在 body 下、不在 Codex 的缩放容器里，所以自己套上界面缩放，坐标相应除回去。
    wrapper.style.cssText = `position:fixed;left:0;top:0;z-index:2147483645;pointer-events:none;zoom:${zoom};`;
    const tip = document.createElement("div");
    tip.setAttribute("role", "tooltip");
    tip.className = nativeClass || "codex-plus-rail-tooltip-fallback";
    Object.assign(tip.dataset, { side, align: "center", state: "delayed-open", gutterSize: "md", defaultSideOffset: "true", clickable: "false" });
    tip.textContent = label;
    wrapper.appendChild(tip);
    document.body.appendChild(wrapper);
    const anchor = button.getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    // 图标栏的提示在右侧，输入区按钮的提示在上方，标题栏与消息操作行的在下方（与原生对应位置的按钮一致）。
    // 上下方向的提示按窗口宽度收进来：贴着窗口右边的按钮不能把提示挤出窗外。
    const vertical = side === "top" || side === "bottom";
    const left = vertical
      ? Math.min(Math.max(4, anchor.left + (anchor.width - box.width) / 2), window.innerWidth - box.width - 4) / zoom
      : (anchor.right + codexPlusRailTooltipSideOffset) / zoom;
    const top = side === "top"
      ? (anchor.top - box.height - codexPlusComposerTooltipSideOffset) / zoom
      : side === "bottom"
        ? (anchor.bottom + codexPlusComposerTooltipSideOffset) / zoom
        : (anchor.top + (anchor.height - box.height) / 2) / zoom;
    wrapper.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    button.setAttribute("aria-describedby", wrapper.id);
  }

  /**
   * 窗口失焦、滚动时收起提示。按钮所在的 rail 被 Codex 重建时不会再收到 pointerleave，
   * 这两个全局时机兜底。同页重复注入时先摘掉旧监听。
   */
  function installCodexPlusRailTooltipDismiss() {
    if (window.__codexPlusRailTooltipDismiss === hideCodexPlusRailTooltip) return;
    window.removeEventListener("blur", window.__codexPlusRailTooltipDismiss);
    document.removeEventListener("scroll", window.__codexPlusRailTooltipDismiss, true);
    window.__codexPlusRailTooltipDismiss = hideCodexPlusRailTooltip;
    window.addEventListener("blur", hideCodexPlusRailTooltip);
    document.addEventListener("scroll", hideCodexPlusRailTooltip, true);
  }

  function attachCodexPlusRailTooltip(button, label, side = "right") {
    installCodexPlusRailTooltipDismiss();
    const open = () => {
      clearTimeout(codexPlusRailTooltipTimer);
      codexPlusRailTooltipOwner = button;
      const instant = Date.now() - codexPlusRailTooltipHiddenAt < codexPlusRailTooltipSkipDelayMs
        || !!document.getElementById("codex-plus-rail-tooltip");
      if (instant) showCodexPlusRailTooltip(button, label, side);
      else codexPlusRailTooltipTimer = setTimeout(() => showCodexPlusRailTooltip(button, label, side), codexPlusRailTooltipDelayMs);
    };
    const close = () => {
      if (codexPlusRailTooltipOwner !== button) return;
      button.removeAttribute("aria-describedby");
      hideCodexPlusRailTooltip();
    };
    button.addEventListener("pointerenter", open);
    button.addEventListener("pointerleave", close);
    button.addEventListener("focus", () => {
      if (button.matches?.(":focus-visible")) open();
    });
    button.addEventListener("blur", close);
    // 按下就收起，和原生一致；点击后页面切换，提示不该留在原处。
    button.addEventListener("pointerdown", close);
  }

  /** codex-max 自己各页面的图标：图标栏的 codex-max 入口用 logo，收进去的页面在左栏「页面」一节里用其余几个。 */
  function codexPlusPageIcons() {
    return {
      // codex-max 入口直接用 codex-max 自己的 logo（彩色），一眼能和原生入口区分开。
      home: `<img class="codex-plus-rail-logo" src="${codexPlusLogoDataUrl}" alt="" draggable="false">`,
    };
  }

  /** 把 codex-max 入口挂到新版图标栏。
   *
   * Codex 的 rail 渲染晚于注入，所以这里每次 scan 都会被调用；靠 id 判存避免重复插入。
   */
  function installCodexPlusRailNavigation() {
    document.querySelectorAll(`#${codexPlusMenuId}, [data-codex-plus-menu="true"]`).forEach((node) => node.remove());
    const rail = document.querySelector(codexPlusRailSelector);
    if (!rail) return false;
    // 注意：模板按钮可能在 rail 还没渲染出 destination 时拿不到（登录态/接口未就绪）。
    // 那只是暂时状态，不能因此判定"没有 rail"而回退旧模式，否则入口会整个消失。
    const template = codexPlusRailTemplateButton(rail);

    // 旧逻辑把"点原生导航就关掉 codex-max 页面"的监听挂在侧边栏的 navigation 上，
    // 但 rail 模式下那个函数会提前 return，监听压根装不上，所以这里补一份。
    if (rail.dataset.codexPlusRailNavigationListener !== "true") {
      rail.dataset.codexPlusRailNavigationListener = "true";
      rail.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : event.target?.parentElement;
        if (target?.closest(`#${codexPlusRailNavId}`)) return;
        // 拓展入口的 id 是动态生成的，不在上面三个之内。不排除它，点拓展入口会被
        // 当成「点了原生导航按钮」，刚打开的拓展页面立刻被关掉。
        if (target?.closest(`[${codexPlusExtensionConstants.extensionAttribute}]`)) return;
        if (target?.closest("button, a")) closeCodexPlusPageAfterNativeNavigation();
      }, true);
    }

    const icons = codexPlusPageIcons();
    const specs = [
      { id: codexPlusRailNavId, label: "codex-max", iconMarkup: icons.home, withStatus: true, onActivate: openCodexPlusPage },
    ];

    const anchor = codexPlusRailPrimaryAnchor(rail);
    // 插到锚点所在的父容器里，而不是 nav 顶层：原生按钮可能嵌在 nav 内部的分组 div 中，
    // 直接插顶层会破坏它的 flex 布局。
    const host = anchor?.parentElement || rail;
    let cursor = anchor;
    specs.forEach((spec) => {
      let wrapper = document.getElementById(spec.id);
      if (!wrapper || wrapper.parentElement !== host || !codexPlusNavEntryReusable(wrapper)) {
        wrapper?.remove();
        wrapper = createCodexPlusRailButton({ ...spec, template });
        if (!wrapper) return;
      }
      // 紧跟在 primary 区锚点后面。
      if (cursor?.nextSibling) {
        host.insertBefore(wrapper, cursor.nextSibling);
      } else if (cursor) {
        host.appendChild(wrapper);
      } else {
        host.insertBefore(wrapper, host.firstElementChild);
      }
      cursor = wrapper;
    });

    const status = document.getElementById(codexPlusRailNavId)?.querySelector(".codex-plus-sidebar-nav-status");
    if (status) status.dataset.status = codexPlusBackendStatus.status || "checking";
    // 侧栏收起时入口浮出各自的侧栏卡片，原生页面上也要有，所以随入口一起装。
    installCodexPlusNavPeek();
    // 每轮扫描顺带检查开着的页面量的是不是现在这批外壳节点（Codex 重建外壳后要重量位置）。
    refreshCodexPlusPagePosition();
    return true;
  }

  /** 图标栏存在时走它，否则回退到旧版宽面板侧边栏入口。两条路径互斥，不会重复出现。 */
  // codex-max 设置页的「会话维护」一节：修复会话索引、查看最近报告、跳到管理器会话页。
  // 语音输入、下一步建议与原生浏览器状态的服务配置已随对应功能下线。

  const codexPlusServiceSettingsState = {
    sessionIndexReport: undefined,
    sessionIndexReportLoading: false,
    sessionIndexReportError: "",
    sessionIndexRepairBusy: false,
    sessionIndexRepairMessage: "",
    sessionIndexRepairFailed: false,
  };

  function renderCodexPlusServiceRow(title, description, control, attrs = "") {
    return `
                <div class="codex-plus-row"${attrs}>
                  <div><div class="codex-plus-row-title">${escapeHtml(title)}</div>${description ? `<div class="codex-plus-row-description">${escapeHtml(description)}</div>` : ""}</div>
                  <div class="codex-plus-service-controls">${control}</div>
                </div>`;
  }

  function renderCodexPlusServiceStatus(text, failed, attr) {
    return `<span class="codex-plus-service-status"${attr} data-tone="${failed ? "error" : "ok"}">${escapeHtml(text || "")}</span>`;
  }

  function codexPlusFormatSessionReportTime(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return "旧版报告未记录时间";
    return new Date(value).toLocaleString("zh-CN", { hour12: false });
  }

  /** 最近一次修复报告的一行摘要（和管理器报告卡片的数字一致）。 */
  function codexPlusSessionIndexReportText(state) {
    if (state.sessionIndexReportError) return state.sessionIndexReportError;
    const report = state.sessionIndexReport;
    if (report === undefined) return "正在读取…";
    if (!report) return "还没有检查记录。";
    const count = (value) => Number(value) || 0;
    return `最后检查：${codexPlusFormatSessionReportTime(report.checkedAtMs)} · 恢复消息 ${count(report.repairedItems)} · 已存在 ${count(report.alreadyPresent)}`
      + ` · 短暂等待 ${count(report.deferredItems)} · 需核查 ${count(report.skippedItems)}`;
  }

  function renderCodexPlusSessionMaintenanceSection() {
    const state = codexPlusServiceSettingsState;
    const busy = state.sessionIndexRepairBusy;
    const report = state.sessionIndexReport;
    const rows = [
      renderCodexPlusServiceRow(
        "修复会话索引",
        "立即检查一次：只恢复有本地原文且能确认位置的消息，不改写会话归属；已打开的会话可能要重新打开才显示。",
        renderCodexPlusServiceStatus(busy ? "正在检查索引…" : state.sessionIndexRepairMessage, !busy && state.sessionIndexRepairFailed, 'data-codex-plus-session-repair-status="true"')
          + `<button type="button" class="codex-plus-action-button" data-codex-plus-session-repair="true"${busy ? " disabled" : ""}>${busy ? "正在检查…" : "修复会话索引"}</button>`,
      ),
      renderCodexPlusServiceRow("最近一次检查", codexPlusSessionIndexReportText(state), "",
        ` data-codex-plus-session-report="true" role="${state.sessionIndexReportError ? "alert" : "status"}"`),
    ];
    // 中止原因和警告单独成行，和管理器一样按需要处理的问题显示。
    if (report?.abortedReason) {
      rows.push(renderCodexPlusServiceRow("修复已中止", String(report.abortedReason), "", ' role="alert"'));
    }
    for (const warning of Array.isArray(report?.warnings) ? report.warnings : []) {
      rows.push(renderCodexPlusServiceRow("修复警告", String(warning), "", ' role="alert"'));
    }
    return `
            <section class="codex-plus-settings-section" aria-label="会话维护" data-codex-plus-settings-catalog="section" data-codex-plus-service-section="session-maintenance">
              <h2 class="codex-plus-settings-section-title">会话维护</h2>
              <div class="codex-plus-settings-card">${rows.join("")}</div>
            </section>`;
  }

  /** 设置页第一次画到「会话维护」时读一次最近的报告；之后靠修复结果更新，不轮询。 */
  function codexPlusEnsureSessionIndexReportLoaded() {
    const state = codexPlusServiceSettingsState;
    if (state.sessionIndexReport !== undefined || state.sessionIndexReportLoading) return;
    state.sessionIndexReportLoading = true;
    void Promise.resolve()
      .then(() => postJson("/session-index/report", {}))
      .then((result) => {
        if (result?.status === "ok") {
          state.sessionIndexReport = result.report && typeof result.report === "object" ? result.report : null;
          state.sessionIndexReportError = "";
        } else {
          state.sessionIndexReportError = result?.message || "读取会话索引修复报告失败";
        }
      }, (error) => {
        state.sessionIndexReportError = error?.message || "读取会话索引修复报告失败";
      })
      .then(() => {
        state.sessionIndexReportLoading = false;
        refreshCodexPlusServiceSection("session-maintenance");
      });
  }

  async function repairCodexPlusSessionIndex() {
    const state = codexPlusServiceSettingsState;
    if (state.sessionIndexRepairBusy) return;
    state.sessionIndexRepairBusy = true;
    state.sessionIndexRepairMessage = "";
    refreshCodexPlusServiceSection("session-maintenance");
    try {
      const result = await postJson("/session-index/repair", {});
      if (result?.status === "ok") {
        if (result.report && typeof result.report === "object") {
          state.sessionIndexReport = result.report;
          state.sessionIndexReportError = "";
        }
        state.sessionIndexRepairMessage = result.message || "检查完成";
        state.sessionIndexRepairFailed = false;
      } else {
        state.sessionIndexRepairMessage = result?.message || "修复会话索引失败";
        state.sessionIndexRepairFailed = true;
      }
    } catch (error) {
      state.sessionIndexRepairMessage = error?.message || "修复会话索引失败";
      state.sessionIndexRepairFailed = true;
    } finally {
      state.sessionIndexRepairBusy = false;
      refreshCodexPlusServiceSection("session-maintenance");
    }
  }

  /** 清单分组后面接的服务配置节；只有「会话」组有「会话维护」。 */
  function renderCodexPlusServiceSettingsAfterGroup(groupId) {
    if (groupId !== "chat") return "";
    // 渲染完再读报告：读完要按 data-codex-plus-service-section 找到这一节重画。
    setTimeout(codexPlusEnsureSessionIndexReportLoaded, 0);
    return renderCodexPlusSessionMaintenanceSection();
  }

  /** 重建一节；焦点在节内的按钮上时，重建后放回同一个元素。 */
  function refreshCodexPlusServiceSection(section) {
    document.querySelectorAll(`[data-codex-plus-service-section="${section}"]`).forEach((node) => {
      const active = document.activeElement && node.contains(document.activeElement) ? document.activeElement : null;
      const focusAttr = active ? [...active.attributes].find((attr) => attr.name.startsWith("data-codex-plus-")) : null;
      node.insertAdjacentHTML("afterend", renderCodexPlusSessionMaintenanceSection());
      const next = node.nextElementSibling;
      node.remove();
      if (focusAttr && next) next.querySelector(`[${focusAttr.name}="${CSS.escape(focusAttr.value)}"]`)?.focus({ preventScroll: true });
    });
  }

  /** 设置页 change 事件：本节没有输入框，留给清单里的开关处理。 */
  function handleCodexPlusServiceSettingsChange() {
    return false;
  }

  /** 设置页 click 事件里本节的按钮。处理了返回 true。 */
  function handleCodexPlusServiceSettingsClick(target) {
    if (target?.closest?.("[data-codex-plus-session-repair]")) {
      void repairCodexPlusSessionIndex();
      return true;
    }
    return false;
  }
  // 「远程连接」双栏控制台（方案 B）：左栏筛选/搜索/批量管理，右栏概览资源、Skill 同步、四步分层诊断与安全清理。
  // 只在用户打开「远程连接」分组或手动点击刷新时探测，不做后台静默轮询。

  const codexPlusSshState = {
    hosts: null,
    loading: false,
    probingIds: new Map(), // hostId -> 当前探测批次，删除或重新配置后旧结果作废
    error: "",
    notice: null,
    filter: "all", // all | online | issue | hidden
    search: "",
    selectedHostId: "",
    detailTab: "overview", // overview | skills | diagnose
    batchMode: false,
    selectedBatchIds: new Set(),
    deletingIds: new Set(),
    removedIds: new Set(),
    // hostId -> { loading, error, data: { skills, remoteOnly }, filter, selected: Set, pushing }
    skillsByHost: new Map(),
    // hostId -> { loading, error, data: HostDiagnostics, fixingAll, fixingStep, stepErrors, recentlyFixed }
    diagByHost: new Map(),
    // live Codex native SSH state: hostId -> { autoConnect, displayName, state, failures }
    nativeHosts: new Map(),
    nativeReady: false,
    autoConnectPending: new Set(),
    contextMenu: null, // null | { hostId, x, y }
    modal: null, // null | { kind: "upsert" | "rename" | "delete" | "batchSkill" | "confirmSkillPush", ... }
  };

  // 与保存共用 Rust 解析器。旧请求晚到、弹窗关闭或手动编辑均不能覆盖用户的新值。
  function parseCodexSshCommand(modal) {
    modal.error = "";
    modal.parseFailed = false;
    const raw = modal.raw.trim();
    if (!raw) {
      modal.parsing = null;
      refreshCodexPlusRemoteConnectionsView();
      return;
    }
    const fields = ["alias", "hostname", "user", "port", "identity"];
    const before = Object.fromEntries(fields.map(field => [field, modal[field]]));
    const request = postJson("/servers", { action: "parseCommand", raw }).then((response) => {
      if (codexPlusSshState.modal !== modal || modal.parsing !== request) return;
      if (response?.status !== "ok" || !response.parsed) throw new Error(response?.message || "SSH 命令解析失败");
      for (const field of fields) {
        if (modal[field] === before[field]) modal[field] = String(response.parsed[field] ?? "");
      }
    }).catch((error) => {
      if (codexPlusSshState.modal !== modal || modal.parsing !== request) return;
      modal.parseFailed = true;
      modal.error = error?.message || String(error);
    }).finally(() => {
      if (codexPlusSshState.modal !== modal || modal.parsing !== request) return;
      modal.parsing = null;
      refreshCodexPlusRemoteConnectionsView();
    });
    modal.parsing = request;
  }

  function codexPlusSshFormatBytes(value) {
    if (!Number.isFinite(value) || value < 0) return "—";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let num = value;
    let unit = 0;
    while (num >= 1024 && unit < units.length - 1) { num /= 1024; unit += 1; }
    return `${num.toFixed(unit ? 1 : 0)} ${units[unit]}`;
  }

  function codexPlusSshPct(used, total) {
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((used / total) * 100)));
  }

  function codexPlusSshBarTone(percent) {
    if (percent >= 85) return "danger";
    if (percent >= 65) return "warn";
    return "ok";
  }

  function codexPlusSshGuardLimit() {
    if (typeof normalizeCodexSshGuardMaxFailures === "function") {
      return normalizeCodexSshGuardMaxFailures(codexPlusBackendSettings?.sshConnectionGuardMaxFailures);
    }
    const n = Number(codexPlusBackendSettings?.sshConnectionGuardMaxFailures);
    return Number.isFinite(n) && n >= 1 ? Math.min(20, Math.round(n)) : 3;
  }

  function syncCodexPlusSshDirectory(snapshot) {
    if (!snapshot?.ready || !snapshot.hosts) return;
    codexPlusSshState.nativeHosts = new Map(Object.entries(snapshot.hosts));
    codexPlusSshState.nativeReady = true;
  }

  async function refreshCodexPlusSshNativeCatalog() {
    if (typeof codexMaxConnections === "undefined") return;
    syncCodexPlusSshDirectory(await codexMaxConnections.first());
  }

  function codexPlusSshNativeInfo(hostId) {
    if (typeof codexMaxConnections !== "undefined") {
      const current = codexMaxConnections.snapshot();
      if (current.ready) return current.hosts[hostId]?.localOnly ? null : current.hosts[hostId] || null;
    }
    const host = codexPlusSshState.nativeHosts.get(hostId);
    return host?.localOnly ? null : host || null;
  }

  function codexPlusSshStatusInfo(host) {
    const native = codexPlusSshNativeInfo(host.hostId);
    if (host.status === "missingConfig") return { label: "缺少配置", tone: "warn" };
    if (host.status === "online") return { label: "在线", tone: "ok" };
    if (host.status === "needPassword") return { label: "需要密码", tone: "warn" };
    if (native && native.autoConnect === false && host.inCodexState && host.status === "offline") {
      return { label: "已暂停", tone: "warn" };
    }
    return { label: "离线", tone: "neutral" };
  }

  function codexPlusSshNativeErrorDetail(native) {
    const code = native?.errorCode || "";
    if (code === "login-required") {
      return {
        short: "需要登录",
        detail: "Codex 远端未登录（login-required），新建项目时无法选择此服务器。请在「诊断与清理」检查网关与隧道，或在 Codex 原生 SSH 设置完成登录。",
      };
    }
    if (code === "remote-codex-not-found") {
      return {
        short: "缺 Codex CLI",
        detail: "远端未找到 codex 命令，新建项目时无法选择此服务器。请去「诊断与清理」一键安装或对齐版本。",
      };
    }
    if (code === "update-required") {
      return {
        short: "版本过旧",
        detail: "远端 Codex 版本不兼容，新建项目时无法选择此服务器。请去「诊断与清理」对齐版本。",
      };
    }
    if (code === "restart-required") {
      return {
        short: "需重启服务",
        detail: "远端 Codex 服务需要重启后才能继续使用，目前新建项目时无法选择此服务器。",
      };
    }
    if (code === "connection-failed") {
      return {
        short: "连接失败",
        detail: "Codex 连接远端失败，新建项目时无法选择此服务器。",
      };
    }
    return {
      short: "连接出错",
      detail: "Codex 远端连接异常，新建项目时无法选择此服务器。",
    };
  }

  function codexPlusSshNativeStateLabel(native) {
    if (!native) return "";
    if (native.state === "connected") return "Codex 已连接";
    if (native.state === "connecting") return "Codex 连接中";
    if (native.state === "error") {
      const limit = codexPlusSshGuardLimit();
      const err = codexPlusSshNativeErrorDetail(native);
      const label = native.errorCode ? `Codex ${err.short}` : "Codex 连接出错";
      return native.failures > 0 ? `${label} (${native.failures}/${limit})` : label;
    }
    return native.autoConnect ? "自动连接已开" : "自动连接已关";
  }

  function codexPlusSshSourceLabel(host) {
    if (host.source === "sshConfig" || (!host.inCodexState && host.inSshConfig)) return "SSH Config";
    if (host.inSshConfig) return "Codex + SSH Config";
    return host.source === "discovered" ? "Codex 记录" : host.source || "Codex 连接";
  }

  function codexPlusSshToast(message, isError = false) {
    if (typeof showToast === "function") {
      showToast(message, isError ? { tone: "error" } : {});
    }
  }

  function codexPlusSshCopyText(text, successMsg) {
    const value = String(text || "");
    if (!value) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value).then(
        () => codexPlusSshToast(successMsg || "已复制到剪贴板"),
        () => codexPlusSshToast("复制失败，请手动选中复制", true),
      );
      return;
    }
    codexPlusSshToast("当前环境不支持剪贴板写入", true);
  }

  async function codexPlusSshLoadAll() {
    if (codexPlusSshState.loading) return;
    codexPlusSshState.loading = true;
    codexPlusSshState.error = "";
    refreshCodexPlusRemoteConnectionsView();
    try {
      await refreshCodexPlusSshNativeCatalog();
      const result = await postJson("/servers", { action: "list" });
      if (result?.status !== "ok") throw new Error(result?.message || "读取服务器列表失败");
      const rawHosts = Array.isArray(result.hosts) ? result.hosts : [];
      const saved = rawHosts.filter((h) => !codexPlusSshState.removedIds.has(h.hostId));
      codexPlusSshState.probingIds.clear();
      codexPlusSshState.hosts = saved.filter((h) => !codexPlusSshState.deletingIds.has(h.hostId));
      if (typeof codexMaxConnections !== "undefined") codexMaxConnections.setSaved?.(saved);
      if (!codexPlusSshState.hosts.some((h) => h.hostId === codexPlusSshState.selectedHostId)) {
        codexPlusSshState.selectedHostId = codexPlusSshState.hosts.find((h) => !h.hidden)?.hostId
          || codexPlusSshState.hosts[0]?.hostId || "";
      }
    } catch (error) {
      codexPlusSshState.error = error?.message || String(error);
    } finally {
      codexPlusSshState.loading = false;
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshProbeIds(hostIds) {
    if (codexPlusSshState.loading) return;
    const pending = codexPlusSshState.probingIds;
    const available = new Set((codexPlusSshState.hosts || []).map((h) => h.hostId));
    const ids = [...new Set(hostIds || [])].filter((id) => id && available.has(id) && !pending.has(id));
    if (!ids.length) return;
    const batch = Symbol();
    const current = (id) => pending.get(id) === batch;
    ids.forEach((id) => pending.set(id, batch));
    codexPlusSshState.error = "";
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", { action: "probe", hostIds: ids });
      const active = ids.filter(current);
      if (!active.length) return;
      if (result?.status !== "ok" || !Array.isArray(result.hosts)) throw new Error(result?.message || "重新探测失败");
      const hosts = result.hosts.filter((h) => current(h?.hostId));
      const byId = new Map(hosts.map((h) => [h.hostId, h]));
      if (typeof codexMaxConnections !== "undefined" && hosts.length) codexMaxConnections.setSaved?.(hosts, false);
      codexPlusSshState.hosts = (codexPlusSshState.hosts || []).map((h) => byId.get(h.hostId) || h);
      if (byId.size !== active.length) throw new Error("部分服务器未返回探测结果，请刷新列表");
      codexPlusSshToast(`已完成 ${byId.size} 台服务器探测`);
    } catch (error) {
      if (ids.some(current)) codexPlusSshState.error = error?.message || String(error);
    } finally {
      ids.filter(current).forEach((id) => pending.delete(id));
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshToggleAutoConnect(hostId) {
    if (codexPlusSshState.autoConnectPending.has(hostId)) return;
    const native = codexPlusSshNativeInfo(hostId);
    if (!native) {
      codexPlusSshToast("请先在 Codex 原生 SSH 里连接该主机一次后再切换自动连接", true);
      return;
    }
    const next = !native.autoConnect;
    codexPlusSshState.autoConnectPending.add(hostId);
    refreshCodexPlusRemoteConnectionsView();
    try {
      const services = await codexHostServices();
      if (!services?.remoteConnections?.setAutoConnect) throw new Error("当前 Codex 版本不支持自动连接控制");
      const result = await services.remoteConnections.setAutoConnect({ hostId, autoConnect: next });
      const saved = result?.remoteConnections?.find((h) => h.hostId === hostId);
      const confirmed = typeof saved?.autoConnect === "boolean" ? saved.autoConnect : next;
      codexPlusSshState.nativeHosts.set(hostId, { ...native, autoConnect: confirmed, failures: confirmed ? 0 : native.failures });
      codexPlusSshToast(confirmed ? "已开启自动连接" : "已暂停自动连接");
    } catch (error) {
      codexPlusSshToast(`切换自动连接失败：${error?.message || String(error)}`, true);
    } finally {
      codexPlusSshState.autoConnectPending.delete(hostId);
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshConnectNow(hostId) {
    if (!hostId || codexPlusSshState.autoConnectPending.has(hostId)) return;
    const host = (codexPlusSshState.hosts || []).find((h) => h.hostId === hostId);
    const native = codexPlusSshNativeInfo(hostId);
    codexPlusSshState.autoConnectPending.add(hostId);
    refreshCodexPlusRemoteConnectionsView();
    try {
      const services = await codexHostServices();
      if (native && typeof services?.remoteConnections?.setAutoConnect === "function") {
        await services.remoteConnections.setAutoConnect({ hostId, autoConnect: true });
        codexPlusSshState.nativeHosts.set(hostId, { ...native, autoConnect: true, failures: 0 });
        codexPlusSshToast(`正在连接「${host?.displayName || host?.alias || hostId}」…`);
      } else if (host?.alias && typeof services?.sshConnections?.add === "function") {
        await services.sshConnections.add({ sshAlias: host.alias, autoConnect: true, waitForMetadata: true });
        codexPlusSshToast(`已触发连接「${host.displayName || host.alias}」`);
      } else {
        throw new Error("当前 Codex 版本不支持直接发起 SSH 连接");
      }
    } catch (error) {
      codexPlusSshToast(`连接失败：${error?.message || String(error)}`, true);
    } finally {
      codexPlusSshState.autoConnectPending.delete(hostId);
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshToggleHidden(host) {
    const next = !host.hidden;
    try {
      const result = await postJson("/servers", { action: "setHidden", hostId: host.hostId, hidden: next });
      if (result?.status !== "ok") throw new Error(result?.message || "操作失败");
      codexPlusSshState.hosts = (codexPlusSshState.hosts || []).map((h) => (
        h.hostId === host.hostId ? { ...h, hidden: next } : h
      ));
      codexPlusSshToast(next ? `已隐藏「${host.displayName || host.alias}」` : `已取消隐藏「${host.displayName || host.alias}」`);
      refreshCodexPlusRemoteConnectionsView();
    } catch (error) {
      codexPlusSshToast(error?.message || String(error), true);
    }
  }

  async function codexPlusSshOpenTerminal(hostId) {
    try {
      const result = await postJson("/servers", { action: "openTerminal", hostId });
      if (result?.status !== "ok") throw new Error(result?.message || "打开终端失败");
      codexPlusSshToast("已拉起系统终端");
    } catch (error) {
      codexPlusSshToast(error?.message || String(error), true);
    }
  }

  async function codexPlusSshCompareSkills(hostId) {
    const prev = codexPlusSshState.skillsByHost.get(hostId) || { filter: "all", selected: new Set(), data: null };
    if (prev.loading) return;
    codexPlusSshState.skillsByHost.set(hostId, { ...prev, loading: true, error: "", pushing: false });
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", { action: "compareSkills", hostId });
      if (result?.status !== "ok") throw new Error(result?.message || "比对 Skill 失败");
      const skills = Array.isArray(result.skills) ? result.skills : [];
      const remoteOnly = Array.isArray(result.remoteOnly) ? result.remoteOnly : [];
      const current = codexPlusSshState.skillsByHost.get(hostId) || prev;
      const selectable = new Set(skills.filter((s) => s.status !== "same").map((s) => s.name));
      const nextSelected = new Set([...current.selected].filter((name) => selectable.has(name)));
      codexPlusSshState.skillsByHost.set(hostId, {
        ...current,
        loading: false,
        error: "",
        data: { skills, remoteOnly },
        selected: nextSelected,
      });
    } catch (error) {
      const current = codexPlusSshState.skillsByHost.get(hostId) || prev;
      codexPlusSshState.skillsByHost.set(hostId, {
        ...current,
        loading: false,
        error: error?.message || String(error),
      });
    }
    refreshCodexPlusRemoteConnectionsView();
  }

  async function codexPlusSshPushSkills(hostIds, names) {
    const ids = (hostIds || []).filter(Boolean);
    const list = (names || []).filter(Boolean);
    if (!ids.length || !list.length) return;
    ids.forEach((id) => {
      const entry = codexPlusSshState.skillsByHost.get(id);
      if (entry) codexPlusSshState.skillsByHost.set(id, { ...entry, pushing: true });
    });
    if (codexPlusSshState.modal?.kind === "batchSkill") codexPlusSshState.modal.busy = true;
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", { action: "syncSkills", hostIds: ids, names: list });
      const ok = result?.status === "ok";
      const summary = Array.isArray(result?.results)
        ? result.results.filter((r) => !r.ok).map((r) => `${r.displayName}：${r.message}`).join("；")
        : "";
      codexPlusSshToast(ok ? `已推送 ${list.length} 个 Skill` : (summary || result?.message || "推送失败"), !ok);
      codexPlusSshState.modal = null;
      for (const id of ids) {
        const entry = codexPlusSshState.skillsByHost.get(id);
        if (entry) codexPlusSshState.skillsByHost.set(id, { ...entry, pushing: false, selected: new Set() });
      }
      if (ids.includes(codexPlusSshState.selectedHostId) && codexPlusSshState.detailTab === "skills") {
        void codexPlusSshCompareSkills(codexPlusSshState.selectedHostId);
      }
    } catch (error) {
      codexPlusSshToast(error?.message || String(error), true);
      ids.forEach((id) => {
        const entry = codexPlusSshState.skillsByHost.get(id);
        if (entry) codexPlusSshState.skillsByHost.set(id, { ...entry, pushing: false });
      });
      if (codexPlusSshState.modal?.kind === "batchSkill") codexPlusSshState.modal.busy = false;
    }
    refreshCodexPlusRemoteConnectionsView();
  }

  function codexPlusSshWithTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]).finally(() => clearTimeout(timer));
  }

  function codexPlusSshNormalizeLiveModel(item) {
    if (!item || typeof item !== "object") return null;
    const rawId = item.id || item.model || item.slug;
    if (typeof rawId !== "string" || !rawId.trim()) return null;
    const id = rawId.trim();
    return {
      id,
      model: String(item.model || id).trim(),
      displayName: String(item.displayName || item.display_name || id).trim(),
      description: String(item.description || "").trim(),
      hidden: !!item.hidden,
      defaultReasoningEffort: String(item.defaultReasoningEffort || item.default_reasoning_effort || "").trim(),
      supportedReasoningEfforts: Array.isArray(item.supportedReasoningEfforts)
        ? item.supportedReasoningEfforts
          .filter((e) => e && typeof e === "object" && (e.reasoningEffort || e.reasoning_effort))
          .map((e) => ({
            reasoningEffort: String(e.reasoningEffort || e.reasoning_effort).trim(),
            description: String(e.description || "").trim(),
          }))
        : [],
      inputModalities: Array.isArray(item.inputModalities) ? item.inputModalities.map(String) : [],
      serviceTiers: Array.isArray(item.serviceTiers) ? item.serviceTiers.map(String) : [],
      additionalSpeedTiers: Array.isArray(item.additionalSpeedTiers) ? item.additionalSpeedTiers.map(String) : [],
      defaultServiceTier: item.defaultServiceTier ?? null,
      availabilityNux: item.availabilityNux ?? null,
      upgrade: item.upgrade ?? null,
    };
  }

  function codexPlusSshBudgetedRequest(request, timeout, remaining) {
    const ms = remaining ? Math.min(timeout, remaining()) : timeout;
    if (ms <= 0) return Promise.resolve(null);
    return codexPlusSshWithTimeout(request(), ms);
  }

  async function codexPlusSshReadLiveModels(hostId, forSync = false, remaining = null) {
    if (!hostId || typeof codexHostServices !== "function") return null;
    let op = null;
    let mgr = null;
    try {
      const services = await codexPlusSshBudgetedRequest(codexHostServices, 6000, remaining);
      if (typeof services?.appServerManagers?.open !== "function") return null;
      if (hostId !== "local") {
        const st = typeof services?.remoteConnections?.getState === "function"
          ? await codexPlusSshBudgetedRequest(() => services.remoteConnections.getState(hostId), 4000, remaining)
          : null;
        if (st?.state !== "connected") return null;
      }
      if (remaining && remaining() <= 0) return null;
      op = services.appServerManagers.open(hostId);
      const conn = await codexPlusSshBudgetedRequest(() => op, 6000, remaining);
      mgr = conn?.manager || null;
      if (!mgr || conn?.status !== "ready" || typeof mgr.sendRequest !== "function") return null;

      const models = [];
      const seen = new Set();
      const cursors = new Set();
      let cursor;
      for (let page = 0; page < 10; page += 1) {
        const params = cursor ? { includeHidden: true, limit: 100, cursor } : { includeHidden: true, limit: 100 };
        const res = await codexPlusSshBudgetedRequest(() => mgr.sendRequest("model/list", params), 6000, remaining);
        const rows = res?.data ?? res?.models;
        if (!Array.isArray(rows) || res.error) throw new Error("incomplete model/list");
        for (const raw of rows) {
          const item = codexPlusSshNormalizeLiveModel(raw);
          if (!item) throw new Error("invalid model/list entry");
          if (!seen.has(item.id)) {
            seen.add(item.id);
            models.push(item);
          }
        }
        cursor = res.nextCursor;
        if (cursor == null || cursor === "") {
          if (!models.length) throw new Error("empty model/list");
          return models;
        }
        if (typeof cursor !== "string" || cursors.has(cursor)) break;
        cursors.add(cursor);
      }
      throw new Error("unfinished model/list");
    } catch {
      // 没有原生接口时可使用磁盘目录；已经开始读取却失败时，不能用半份列表覆盖远端。
      if (forSync) throw new Error("未读到完整的本机模型列表，已停止同步，请稍后重试");
      return null;
    } finally {
      try { mgr?.[Symbol.dispose]?.(); } catch {}
      try { op?.[Symbol.dispose]?.(); } catch {}
    }
  }

  async function codexPlusSshCheckRemoteIdle(hostId) {
    const native = codexPlusSshNativeInfo(hostId);
    const fallback = { connected: false, autoConnect: !!native?.autoConnect, idle: null };
    if (!hostId || typeof codexHostServices !== "function") return fallback;
    let op = null;
    let mgr = null;
    try {
      const services = await codexHostServices();
      const st = typeof services?.remoteConnections?.getState === "function"
        ? await codexPlusSshWithTimeout(services.remoteConnections.getState(hostId).catch(() => null), 4000)
        : null;
      if (st?.state === "error" && st?.error?.code === "login-required") {
        // 登录失败只能说明当前客户端未连上，其他客户端可能仍有任务。不要授权重启远端服务。
        return { ...fallback, loginRequired: true };
      }
      if (st?.state !== "connected") return fallback;
      if (typeof services?.appServerManagers?.open !== "function") {
        return { connected: true, autoConnect: !!native?.autoConnect, idle: null };
      }
      op = services.appServerManagers.open(hostId);
      const conn = await codexPlusSshWithTimeout(op, 6000);
      mgr = conn?.manager || null;
      if (!mgr || conn?.status !== "ready" || typeof mgr.sendRequest !== "function") {
        return { connected: true, autoConnect: !!native?.autoConnect, idle: null };
      }
      const loaded = await codexPlusSshWithTimeout(mgr.sendRequest("thread/loaded/list", {}), 5000);
      if (!Array.isArray(loaded?.data) || loaded.nextCursor || loaded.error) {
        return { connected: true, autoConnect: !!native?.autoConnect, idle: null };
      }
      for (const threadId of loaded.data) {
        if (typeof threadId !== "string" || !threadId.trim()) return { ...fallback, connected: true };
        const detail = await codexPlusSshWithTimeout(
          mgr.sendRequest("thread/read", { threadId, includeTurns: false }).catch(() => null),
          4000,
        );
        const statusType = detail?.thread?.status?.type || detail?.status?.type || "";
        if (!statusType || detail?.error) return { ...fallback, connected: true };
        if (statusType !== "idle") {
          return { connected: true, autoConnect: !!native?.autoConnect, idle: false };
        }
      }
      return { connected: true, autoConnect: !!native?.autoConnect, idle: true };
    } catch {
      return fallback;
    } finally {
      try { mgr?.[Symbol.dispose]?.(); } catch {}
      try { op?.[Symbol.dispose]?.(); } catch {}
    }
  }

  function codexPlusSshInvalidateRemoteModelCache(hostId) {
    if (!hostId) return;
    try {
      let qc = typeof findCodexQueryClient === "function" ? findCodexQueryClient() : null;
      if (!qc && typeof document !== "undefined") {
        const el = document.querySelector?.("[data-sidebar-navigation-root]") || document.body?.firstElementChild;
        const fk = el && Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
        let cur = fk ? el[fk] : null;
        while (cur) {
          const val = cur.memoizedProps?.value || cur.memoizedProps?.client;
          if (val && typeof val.getQueryCache === "function" && typeof val.invalidateQueries === "function") {
            qc = val;
            break;
          }
          cur = cur.return;
        }
      }
      if (!qc) return;
      for (const query of qc.getQueryCache().getAll() || []) {
        const key = query?.queryKey;
        if (Array.isArray(key) && key[0] === "models" && key[1] === "list" && key[2] === hostId) {
          void Promise.resolve(qc.invalidateQueries({ queryKey: key, exact: true })).catch(() => {});
        }
      }
    } catch {}
  }

  function codexPlusSshModelsMatch(localList, remoteList) {
    if (!Array.isArray(localList) || !Array.isArray(remoteList) || !localList.length) return false;
    if (localList.length !== remoteList.length) return false;
    const localMap = new Map(localList.map((m) => [m.id, !!m.hidden]));
    if (localMap.size !== remoteList.length) return false;
    for (const m of remoteList) {
      if (!localMap.has(m.id) || localMap.get(m.id) !== !!m.hidden) return false;
    }
    return true;
  }

  async function codexPlusSshRestartAutoConnect(remote, hostId, remaining) {
    const pending = codexPlusSshState.autoConnectPending;
    if (pending.has(hostId) || codexPlusSshHostRemoved(hostId)) return false;
    pending.add(hostId);
    try {
      refreshCodexPlusRemoteConnectionsView();
      // 给恢复原开关留出时间。超时不当成成功，原生成功回执可以为空。
      if (remaining() < 5000) return false;
      const toggle = (autoConnect) => codexPlusSshBudgetedRequest(
        async () => ({ value: await remote.setAutoConnect({ hostId, autoConnect }) }),
        3000, remaining);
      const pauseReply = await toggle(false);
      if (!pauseReply) return false;
      const paused = pauseReply.value;
      if (paused?.remoteConnections?.find((h) => h.hostId === hostId)?.autoConnect === true) return false;
      await new Promise((r) => setTimeout(r, 900));
      // 只补试恢复，不重复暂停。清理中的主机不能重新开启。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (codexPlusSshHostRemoved(hostId)) return false;
        try {
          const resumeReply = await toggle(true);
          if (!resumeReply) return false;
          const result = resumeReply.value;
          if (result?.remoteConnections?.find((h) => h.hostId === hostId)?.autoConnect !== false) return true;
        } catch { /* 短暂断连会导致首次恢复失败 */ }
      }
      return false;
    } finally {
      pending.delete(hostId);
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshRefreshRemoteAfterModelSync(hostId, liveLocal, idleInfo, needsDesktopReconnect) {
    codexPlusSshInvalidateRemoteModelCache(hostId);
    if (typeof codexHostServices !== "function") return null;
    // 从第一次查询开始共用 20 秒，状态请求、开关恢复和模型分页都不能另起计时。
    const end = performance.now() + 20000;
    const remaining = () => Math.max(0, end - performance.now());
    const selected = codexPlusSshState.selectedHostId;
    const current = () => remaining() > 0 && !codexPlusSshHostRemoved(hostId)
      && (!selected || codexPlusSshState.selectedHostId === selected);
    const read = () => codexPlusSshReadLiveModels(hostId, false, () => current() ? remaining() : 0);
    const delay = (ms) => new Promise(resolve => setTimeout(resolve, Math.min(ms, remaining())));
    try {
      const services = await codexPlusSshBudgetedRequest(codexHostServices, 6000, remaining);
      if (!services || !current()) return null;
      const remote = services.remoteConnections;
      const canBounce = (idleInfo?.idle === true || idleInfo?.loginRequired) && idleInfo.autoConnect
        && typeof remote?.setAutoConnect === "function";

      if (idleInfo?.connected && !needsDesktopReconnect) {
        await delay(600);
        const liveNow = await read();
        if (!current()) return null;
        if (liveNow && (!liveLocal?.length || codexPlusSshModelsMatch(liveLocal, liveNow))) {
          codexPlusSshInvalidateRemoteModelCache(hostId);
          return liveNow;
        }
      }

      if (idleInfo?.loginRequired) {
        if (!canBounce || typeof remote.getState !== "function") return null;
        // 同步期间可能已自行恢复、开始新一轮连接或被用户暂停。
        const latest = await codexPlusSshBudgetedRequest(() => remote.getState(hostId), 3000, remaining);
        if (!current()) return null;
        if (latest?.state === "connected") return await read();
        if (latest?.state !== "error" || latest.error?.code !== "login-required") return null;
      }
      if (canBounce && codexPlusSshNativeInfo(hostId)?.autoConnect) {
        if (!await codexPlusSshRestartAutoConnect(remote, hostId, remaining)) return null;
        if (typeof remote.getState !== "function") return null;
        for (let i = 0; i < 40 && current(); i += 1) {
          await delay(500);
          if (!current()) return null;
          const st = await codexPlusSshBudgetedRequest(() => remote.getState(hostId), 3000, remaining)
            .catch(() => null);
          if (st?.state === "connected" && current()) {
            codexPlusSshInvalidateRemoteModelCache(hostId);
            return await read();
          }
        }
        return null;
      }

      // 桌面连接尚未重载时，旧进程返回的同名列表不能证明新设置已经生效。
      return needsDesktopReconnect ? null : await read();
    } catch {
      return null;
    }
  }

  async function codexPlusSshRunDiagnose(hostId) {
    const prev = codexPlusSshState.diagByHost.get(hostId);
    if (prev?.loading || prev?.fixingAll || prev?.fixingStep) return;
    codexPlusSshState.diagByHost.set(hostId, {
      loading: true,
      error: "",
      data: prev?.data || null,
      fixingAll: false,
      fixingStep: "",
      stepErrors: {},
      recentlyFixed: new Set(),
    });
    refreshCodexPlusRemoteConnectionsView();
    try {
      const [liveLocalModels, liveRemoteModels] = await Promise.all([
        codexPlusSshReadLiveModels("local"),
        codexPlusSshReadLiveModels(hostId),
      ]);
      const result = await postJson("/servers", {
        action: "diagnose",
        hostId,
        ...(liveLocalModels ? { liveLocalModels } : {}),
        ...(liveRemoteModels ? { liveRemoteModels } : {}),
      });
      if (result?.status !== "ok" || !result.diagnostics) throw new Error(result?.message || "诊断失败");
      codexPlusSshState.diagByHost.set(hostId, {
        loading: false,
        error: "",
        data: result.diagnostics,
        fixingAll: false,
        fixingStep: "",
        stepErrors: {},
        recentlyFixed: new Set(),
      });
    } catch (error) {
      codexPlusSshState.diagByHost.set(hostId, {
        loading: false,
        error: error?.message || String(error),
        data: prev?.data || null,
        fixingAll: false,
        fixingStep: "",
        stepErrors: prev?.stepErrors || {},
        recentlyFixed: prev?.recentlyFixed || new Set(),
      });
    }
    refreshCodexPlusRemoteConnectionsView();
  }

  function codexPlusSshHostRemoved(hostId) {
    return Array.isArray(codexPlusSshState.hosts)
      && !codexPlusSshState.hosts.some((h) => h.hostId === hostId);
  }

  function codexPlusSshNextFixableStep(steps, attempted) {
    const order = ["ssh", "codex", "tunnel", "models"];
    const ordered = [...(steps || [])].sort((a, b) => {
      const ai = order.indexOf(a.id);
      const bi = order.indexOf(b.id);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });
    return ordered.find((step) => (
      step && step.status !== "ok" && step.fixAction && !attempted.has(`${step.id}:${step.fixAction}`)
    )) || null;
  }

  async function codexPlusSshRepairAll(hostId) {
    if (!hostId) return;
    const prev = codexPlusSshState.diagByHost.get(hostId);
    if (!prev?.data?.steps?.length || prev.loading || prev.fixingAll || prev.fixingStep) return;

    const attempted = new Set();
    let fixedCount = 0;
    let failedCount = 0;
    let stepErrors = {};
    let recentlyFixed = new Set(prev.recentlyFixed || []);
    let latestData = prev.data;

    while (true) {
      if (codexPlusSshHostRemoved(hostId)) return;
      const next = codexPlusSshNextFixableStep(latestData?.steps, attempted);
      if (!next) break;

      attempted.add(`${next.id}:${next.fixAction}`);
      delete stepErrors[next.id];
      recentlyFixed.delete(next.id);
      codexPlusSshState.diagByHost.set(hostId, {
        loading: false,
        error: "",
        data: latestData,
        fixingAll: true,
        fixingStep: next.id,
        stepErrors: { ...stepErrors },
        recentlyFixed: new Set(recentlyFixed),
      });
      refreshCodexPlusRemoteConnectionsView();

      try {
        const isModelsSync = next.id === "models" || next.fixAction === "models_sync";
        let liveLocalModels = null;
        let idleInfo = null;
        if (isModelsSync) {
          [liveLocalModels, idleInfo] = await Promise.all([
            codexPlusSshReadLiveModels("local", true),
            codexPlusSshCheckRemoteIdle(hostId),
          ]);
          if (codexPlusSshHostRemoved(hostId)) return;
          if (idleInfo.idle === false) throw new Error("远端有正在运行的对话，未同步，请等对话结束后再试");
        }
        const result = await postJson("/servers", {
          action: "repairStep",
          hostId,
          stepId: next.id,
          fixAction: next.fixAction,
          ...(liveLocalModels ? { liveLocalModels } : {}),
          ...(idleInfo && typeof idleInfo.idle === "boolean" ? { remoteIdle: idleInfo.idle } : {}),
        });
        if (codexPlusSshHostRemoved(hostId)) return;
        if (result?.status !== "ok") throw new Error(result?.message || "后台修复失败");
        const verifyLive = isModelsSync && result.fixed && (
          idleInfo.connected
          || (idleInfo.loginRequired && idleInfo.autoConnect)
          || result.needsDesktopReconnect
        );
        // 需要实时复核时保留原警告，不把中间的磁盘检查结果显示为成功。
        if (result.diagnostics && !verifyLive) latestData = result.diagnostics;

        let stepFixed = !!result.fixed;
        let stepMessage = result.message || "已执行修复，但该项仍未通过体检";

        if (verifyLive) {
          const liveRemoteAfter = await codexPlusSshRefreshRemoteAfterModelSync(
            hostId,
            liveLocalModels,
            idleInfo,
            !!result.needsDesktopReconnect,
          );
          if (codexPlusSshHostRemoved(hostId)) return;
          if (!liveRemoteAfter) throw new Error("已同步配置，尚未确认远端生效；请手动重连后重新体检");
          const liveLocalAfter = await codexPlusSshReadLiveModels("local") || liveLocalModels;
          if (codexPlusSshHostRemoved(hostId)) return;
          const verified = await postJson("/servers", {
            action: "diagnose",
            hostId,
            ...(liveLocalAfter ? { liveLocalModels: liveLocalAfter } : {}),
            liveRemoteModels: liveRemoteAfter,
          });
          if (codexPlusSshHostRemoved(hostId)) return;
          const verifiedModels = verified?.diagnostics?.steps?.find((s) => s.id === "models");
          if (verified?.status !== "ok" || !verifiedModels) {
            throw new Error(verified?.message || "已同步配置，但未能复核远端模型，请重新体检");
          }
          latestData = verified.diagnostics;
          stepFixed = verifiedModels.status === "ok";
          if (!stepFixed) stepMessage = verifiedModels.summary || "远端运行中模型列表仍与本机不一致";
        }

        if (stepFixed) {
          fixedCount += 1;
          delete stepErrors[next.id];
          recentlyFixed.add(next.id);
          if (latestData?.latencyMs != null && Array.isArray(codexPlusSshState.hosts)) {
            codexPlusSshState.hosts = codexPlusSshState.hosts.map((h) => (
              h.hostId === hostId
                ? { ...h, status: "online", latencyMs: latestData.latencyMs, error: "" }
                : h
            ));
          }
        } else {
          failedCount += 1;
          stepErrors[next.id] = stepMessage;
        }
      } catch (error) {
        if (codexPlusSshHostRemoved(hostId)) return;
        failedCount += 1;
        stepErrors[next.id] = error?.message || String(error);
      }

      codexPlusSshState.diagByHost.set(hostId, {
        loading: false,
        error: "",
        data: latestData,
        fixingAll: true,
        fixingStep: "",
        stepErrors: { ...stepErrors },
        recentlyFixed: new Set(recentlyFixed),
      });
      refreshCodexPlusRemoteConnectionsView();
    }

    if (codexPlusSshHostRemoved(hostId)) return;
    codexPlusSshState.diagByHost.set(hostId, {
      loading: false,
      error: "",
      data: latestData,
      fixingAll: false,
      fixingStep: "",
      stepErrors: { ...stepErrors },
      recentlyFixed: new Set(recentlyFixed),
    });
    if (fixedCount > 0 && failedCount === 0) {
      codexPlusSshToast(fixedCount === 1 ? "已完成修复，体检已通过" : `已按顺序完成全部 ${fixedCount} 项修复`);
    } else if (fixedCount > 0 && failedCount > 0) {
      codexPlusSshToast(`已修复 ${fixedCount} 项，另有 ${failedCount} 项未通过，请查看红字提示`, true);
    } else if (failedCount > 0) {
      codexPlusSshToast("自动修复未通过，请查看步骤下方的错误原因", true);
    }
    refreshCodexPlusRemoteConnectionsView();
  }

  async function codexPlusSshOpenDeleteModal(hostIds, fullCleanup = false) {
    const ids = [...new Set((hostIds || []).filter(Boolean))];
    if (!ids.length) return;
    codexPlusSshState.contextMenu = null;
    const modal = { kind: "delete", hostIds: ids, fullCleanup, loading: true, busy: false, error: "", plans: [], codexRunning: false };
    codexPlusSshState.modal = modal;
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", { action: "previewRemoval", hostIds: ids, fullCleanup });
      if (codexPlusSshState.modal !== modal) return;
      if (result?.status !== "ok" || !Array.isArray(result.hosts) || result.hosts.length !== ids.length
          || ids.some((id, i) => result.hosts[i]?.hostId !== id)) {
        throw new Error(result?.message || "清理清单不完整，请重试");
      }
      modal.plans = result.hosts;
      modal.codexRunning = !!result.codexRunning;
    } catch (error) {
      modal.error = error?.message || String(error);
    } finally {
      modal.loading = false;
      if (codexPlusSshState.modal === modal) refreshCodexPlusRemoteConnectionsView();
    }
  }

  function codexPlusSshApplyRemovedIds(removedIds) {
    if (!removedIds || !removedIds.size) return;
    codexPlusSshState.hosts = (codexPlusSshState.hosts || []).filter((h) => !removedIds.has(h.hostId));
    removedIds.forEach((id) => {
      codexPlusSshState.selectedBatchIds.delete(id);
      codexPlusSshState.skillsByHost.delete(id);
      codexPlusSshState.diagByHost.delete(id);
      codexPlusSshState.probingIds.delete(id);
    });
    if (removedIds.has(codexPlusSshState.selectedHostId)) {
      const remaining = codexPlusSshState.hosts || [];
      const inCurrentFilter = remaining.find((h) => (
        codexPlusSshState.filter === "hidden" ? h.hidden
          : codexPlusSshState.filter === "online" ? h.status === "online"
            : codexPlusSshState.filter === "issue" ? (h.status !== "online" && !h.hidden)
              : !h.hidden
      ));
      codexPlusSshState.selectedHostId = inCurrentFilter?.hostId || remaining[0]?.hostId || "";
    }
  }

  function codexPlusSshMergeUpsertedHost(savedHost, originalAlias, originalHostId = "") {
    if (!savedHost || !savedHost.hostId) return false;
    const list = Array.isArray(codexPlusSshState.hosts) ? [...codexPlusSshState.hosts] : [];
    const oldId = originalHostId || (originalAlias ? `remote-ssh-discovered:${originalAlias}` : "");
    const matchesOld = (h) => (
      h.hostId === savedHost.hostId
      || (oldId && h.hostId === oldId)
      || (originalAlias && h.alias === originalAlias)
    );
    const existingIdx = list.findIndex(matchesOld);
    if (existingIdx >= 0) {
      const prev = list[existingIdx];
      codexPlusSshState.probingIds.delete(prev.hostId);
      list[existingIdx] = savedHost;
      // 同步移除可能残留的另一条旧记录，保证改名只原地更新不产生副本。
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (i !== existingIdx && matchesOld(list[i])) {
          codexPlusSshState.probingIds.delete(list[i].hostId);
          list.splice(i, 1);
        }
      }
    } else list.unshift(savedHost);
    codexPlusSshState.hosts = list;
    codexPlusSshState.selectedHostId = savedHost.hostId;
    return true;
  }

  function codexPlusSshMigrateHostCaches(oldHostId, newHostId) {
    if (!oldHostId || !newHostId || oldHostId === newHostId) return;
    if (codexPlusSshState.skillsByHost.has(oldHostId)) {
      codexPlusSshState.skillsByHost.set(newHostId, codexPlusSshState.skillsByHost.get(oldHostId));
      codexPlusSshState.skillsByHost.delete(oldHostId);
    }
    if (codexPlusSshState.diagByHost.has(oldHostId)) {
      codexPlusSshState.diagByHost.set(newHostId, codexPlusSshState.diagByHost.get(oldHostId));
      codexPlusSshState.diagByHost.delete(oldHostId);
    }
    if (codexPlusSshState.selectedBatchIds.has(oldHostId)) {
      codexPlusSshState.selectedBatchIds.delete(oldHostId);
      codexPlusSshState.selectedBatchIds.add(newHostId);
    }
    codexPlusSshState.probingIds.delete(oldHostId);
  }

  async function codexPlusSshSyncRenamedHost(savedHost, renamedFrom) {
    const oldHostId = renamedFrom?.hostId || "";
    const oldAlias = renamedFrom?.alias || "";
    const newHostId = savedHost?.hostId || "";
    if (!oldHostId || !newHostId || oldHostId === newHostId) return true;
    const prevNative = codexPlusSshNativeInfo(oldHostId);
    const wasInCodex = !!prevNative || !!renamedFrom?.inCodexState;
    const prevAutoConnect = !!prevNative?.autoConnect;
    let removedLive = false;
    const incomplete = (message) => {
      // SSH 文件已写入。保留旧原生记录和缓存，另列出新配置，让用户能手动重连。
      codexPlusSshMergeUpsertedHost(savedHost, "");
      codexPlusSshState.error = message;
      codexPlusSshToast(message, true);
      refreshCodexPlusRemoteConnectionsView();
      return false;
    };
    if (wasInCodex) {
      let ssh;
      try {
        ssh = (await codexHostServices())?.sshConnections;
        const added = savedHost.alias && await ssh?.add?.({
          sshAlias: savedHost.alias,
          displayName: savedHost.displayName || savedHost.alias,
          autoConnect: prevAutoConnect,
          waitForMetadata: true,
        });
        // 部分原生版本只通过目录事件确认。没有明确的新记录时不能移除旧 ID。
        const confirmedId = added?.hostId ?? added?.connection?.hostId;
        if (added === false || added?.success === false || added?.ok === false || added?.error
            || added?.status === "failed" || (confirmedId ? confirmedId !== newHostId
              : !savedHost.alias || !ssh?.add || !codexPlusSshNativeInfo(newHostId))) {
          throw new Error("未确认新连接");
        }
      } catch {
        return incomplete("SSH 配置已改名，Codex 未确认新连接。旧记录已保留，请使用新名称手动连接。");
      }
      try {
        removedLive = !!oldAlias && await ssh.remove?.({ hostId: oldHostId, sshAlias: oldAlias }) === true;
      } catch { /* 旧版原生接口不支持移除时，改用下次启动清理。 */ }
      if (!removedLive) {
        try {
          const queued = await postJson("/servers", { action: "finalizeRename", oldHostId, newHostId });
          if (queued?.status !== "ok") throw new Error("未登记");
        } catch {
          return incomplete("新连接已添加，旧记录清理未完成。请刷新后检查两个名称。");
        }
      }
    } else if (typeof codexHostServices === "function") {
      try { await (await codexHostServices())?.sshConnections?.refresh?.(); } catch {}
    }

    codexPlusSshState.removedIds.add(oldHostId);
    codexPlusSshMigrateHostCaches(oldHostId, newHostId);
    if (wasInCodex && !removedLive) {
      codexPlusSshState.nativeHosts.delete(oldHostId);
      if (typeof codexMaxConnections !== "undefined") {
        codexMaxConnections.forget?.([oldHostId]);
        codexMaxConnections.remember?.(savedHost);
      }
    } else {
      codexPlusSshState.nativeHosts.delete(oldHostId);
      if (wasInCodex) {
        codexPlusSshState.nativeHosts.set(newHostId, {
          displayName: savedHost.displayName || savedHost.alias || newHostId,
          autoConnect: prevAutoConnect,
          state: prevAutoConnect ? "connecting" : "disconnected",
          failures: 0,
        });
      }
      if (typeof codexMaxConnections !== "undefined") {
        codexMaxConnections.rename?.(oldHostId, savedHost);
      }
    }
    if (typeof forgetCodexSshAutoProjectHosts === "function") forgetCodexSshAutoProjectHosts([oldHostId]);
    return true;
  }

  async function codexPlusSshConfirmDelete() {
    const modal = codexPlusSshState.modal;
    if (!modal || modal.kind !== "delete" || modal.loading || modal.error || modal.busy
        || modal.plans.length !== modal.hostIds.length
        || modal.hostIds.some((id, i) => modal.plans[i]?.hostId !== id)) return;
    const targetIds = [...modal.hostIds];
    if (!targetIds.length) return;
    const targetSet = new Set(targetIds);
    const snapshots = new Map(
      (codexPlusSshState.hosts || [])
        .filter((h) => targetSet.has(h.hostId))
        .map((h) => [h.hostId, h]),
    );

    // 乐观秒响应：先立刻关弹窗并从界面移除，真正的文件/隧道清理放到后台异步执行。
    targetIds.forEach((id) => codexPlusSshState.deletingIds.add(id));
    codexPlusSshApplyRemovedIds(targetSet);
    codexPlusSshState.modal = null;
    refreshCodexPlusRemoteConnectionsView();

    let results = [];
    let error = "";
    try {
      const response = await postJson("/servers", { action: "delete", hostIds: targetIds, fullCleanup: !!modal.fullCleanup, confirmedPlans: modal.plans });
      results = Array.isArray(response?.results) ? response.results : [];
      if (response?.status !== "ok") error = response?.message || "清理失败";
    } catch (err) {
      error = err?.message || String(err);
    }
    // 只在收到逐台成功回执后才同步侧栏和自动连接。未返回结果的主机也要恢复。
    const successful = new Set(results.filter((r) => r?.ok === true && targetSet.has(r.hostId)).map((r) => r.hostId));
    const toPause = [...successful].filter((id) => codexPlusSshNativeInfo(id)?.autoConnect === true);
    targetIds.forEach((id) => codexPlusSshState.deletingIds.delete(id));
    if (successful.size) {
      successful.forEach((id) => {
        codexPlusSshState.removedIds.add(id);
        codexPlusSshState.nativeHosts.delete(id);
      });
      if (typeof forgetCodexSshAutoProjectHosts === "function") forgetCodexSshAutoProjectHosts(successful);
      if (typeof codexMaxConnections !== "undefined") codexMaxConnections.forget?.(successful);
      if (toPause.length && typeof codexHostServices === "function") {
        void codexHostServices().then(async (services) => {
          for (const hostId of toPause) {
            try { await services.remoteConnections.setAutoConnect({ hostId, autoConnect: false }); }
            catch { codexPlusSshToast("暂停自动连接失败，请重启 Codex 完成清理", true); }
          }
        }).catch(() => {});
      }
    }
    if (successful.size !== targetIds.length) {
      const existing = new Set((codexPlusSshState.hosts || []).map((h) => h.hostId));
      const restored = [...snapshots.values()].filter((h) => !successful.has(h.hostId) && !existing.has(h.hostId));
      codexPlusSshState.hosts = [...restored, ...(codexPlusSshState.hosts || [])];
      const details = results.filter((r) => r && !r.ok).map((r) => `${r.displayName || r.hostId}：${r.message}`).join("；");
      codexPlusSshToast(`部分记录未清除：${details || error || "未收到确认，请刷新"}`, true);
    } else {
      codexPlusSshToast(results.some((r) => r.pending)
        ? "已从列表移除，下次通过 codex-max 启动时清除 Codex 保存的连接"
        : `已清除 ${successful.size} 台服务器记录`);
    }
    refreshCodexPlusRemoteConnectionsView();
  }

  function codexPlusSshOpenUpsertModal(host) {
    codexPlusSshState.contextMenu = null;
    codexPlusSshState.modal = {
      kind: "upsert",
      editing: !!host,
      originalAlias: host?.alias || "",
      originalHostId: host?.hostId || "",
      raw: "",
      alias: host?.alias || "",
      hostname: host?.status === "missingConfig" ? "" : host?.hostname || "",
      user: host ? host.user || "" : "root",
      port: host?.port ? String(host.port) : "22",
      identity: host?.identity || "",
      password: "",
      installKey: false,
      trustFingerprint: "",
      testAfterSave: true,
      busy: false,
      error: "",
    };
    refreshCodexPlusRemoteConnectionsView();
  }

  function codexPlusSshOpenRenameModal(host) {
    if (!host) return;
    codexPlusSshState.contextMenu = null;
    if (!host.inSshConfig) {
      // 未写入 ~/.ssh/config 的主机先进入编辑框补全地址并一并改名，避免改完仍缺配置。
      codexPlusSshOpenUpsertModal(host);
      return;
    }
    codexPlusSshState.modal = {
      kind: "rename",
      hostId: host.hostId,
      originalAlias: host.alias || "",
      newAlias: host.alias || host.displayName || "",
      busy: false,
      error: "",
    };
    refreshCodexPlusRemoteConnectionsView();
    const input = document.querySelector?.("[data-codex-ssh-rename-input]");
    if (input) {
      input.focus?.();
      input.select?.();
    }
  }

  async function codexPlusSshSubmitRename() {
    const modal = codexPlusSshState.modal;
    if (!modal || modal.kind !== "rename" || modal.busy) return;
    const newAlias = String(modal.newAlias || "").trim();
    if (!newAlias) {
      modal.error = "请输入新的服务器名称";
      refreshCodexPlusRemoteConnectionsView();
      return;
    }
    if (newAlias === modal.originalAlias) {
      codexPlusSshState.modal = null;
      refreshCodexPlusRemoteConnectionsView();
      return;
    }
    const prevHost = (codexPlusSshState.hosts || []).find((h) => h.hostId === modal.hostId) || null;
    modal.busy = true;
    modal.error = "";
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", {
        action: "rename",
        hostId: modal.hostId,
        newAlias,
      });
      if (codexPlusSshState.modal !== modal) return;
      if (result?.status !== "ok" || !result.host) throw new Error(result?.message || "重命名失败");
      const mergedHost = prevHost
        ? {
          ...result.host,
          status: prevHost.status,
          stats: prevHost.stats,
          latencyMs: prevHost.latencyMs,
          error: prevHost.error,
        }
        : result.host;
      const renamedFrom = result.renamedFrom || (modal.hostId !== mergedHost.hostId
        ? { hostId: modal.hostId, alias: modal.originalAlias, inCodexState: !!prevHost?.inCodexState }
        : null);
      const synced = !renamedFrom || await codexPlusSshSyncRenamedHost(mergedHost, renamedFrom);
      if (codexPlusSshState.modal === modal) codexPlusSshState.modal = null;
      if (synced) {
        codexPlusSshState.removedIds.delete(mergedHost.hostId);
        codexPlusSshMergeUpsertedHost(mergedHost, modal.originalAlias, modal.hostId);
        codexPlusSshToast("已重命名为「" + newAlias + "」");
      }
      refreshCodexPlusRemoteConnectionsView();
    } catch (error) {
      if (codexPlusSshState.modal !== modal) return;
      modal.busy = false;
      modal.error = error?.message || String(error);
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshSubmitUpsert() {
    const modal = codexPlusSshState.modal;
    if (!modal || modal.kind !== "upsert" || modal.busy) return;
    if (modal.parsing) await modal.parsing;
    if (codexPlusSshState.modal !== modal || modal.busy || modal.parsing || modal.parseFailed) return;
    const alias = String(modal.alias || "").trim();
    const hostname = String(modal.hostname || "").trim();
    const user = String(modal.user || "").trim();
    const portNum = modal.port ? Number(modal.port) : 22;
    const identity = String(modal.identity || "").trim();
    if (!alias || !hostname) {
      modal.error = "请填写别名和服务器地址（也可以直接粘贴 ssh 命令自动解析）";
      refreshCodexPlusRemoteConnectionsView();
      return;
    }
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      modal.error = "端口号需在 1 到 65535 之间";
      refreshCodexPlusRemoteConnectionsView();
      return;
    }
    const password = modal.password;
    if (modal.installKey && !password) {
      modal.error = "请填写 SSH 登录密码，或取消勾选配置免密登录";
      refreshCodexPlusRemoteConnectionsView();
      return;
    }
    modal.password = "";
    modal.busy = true;
    modal.error = "";
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", {
        action: "upsert",
        originalAlias: modal.originalAlias || undefined,
        ...(modal.originalHostId ? { originalHostId: modal.originalHostId } : {}),
        alias,
        hostname,
        user,
        port: portNum,
        identity,
        ...(password ? { password, installKey: modal.installKey, trustFingerprint: modal.trustFingerprint } : {}),
        testAfterSave: !!modal.testAfterSave,
      });
      if (codexPlusSshState.modal !== modal) return;
      if (result?.status === "confirmHost" && result.fingerprint) {
        modal.busy = false;
        modal.password = password;
        modal.trustFingerprint = result.fingerprint;
        refreshCodexPlusRemoteConnectionsView();
        return;
      }
      if (result?.status !== "ok") throw new Error(result?.message || "保存失败");
      const originalAlias = modal.originalAlias;
      const originalHostId = modal.originalHostId;
      const wasEditing = !!modal.editing;
      const renamedFrom = result.renamedFrom || (
        wasEditing && originalAlias && originalAlias !== alias && result.host?.hostId && originalHostId && originalHostId !== result.host.hostId
          ? { hostId: originalHostId, alias: originalAlias, inCodexState: !!codexPlusSshNativeInfo(originalHostId) }
          : null
      );
      const synced = !renamedFrom || await codexPlusSshSyncRenamedHost(result.host, renamedFrom);
      if (codexPlusSshState.modal === modal) codexPlusSshState.modal = null;
      if (!synced) {
        refreshCodexPlusRemoteConnectionsView();
        return;
      }
      const passwordOnly = !!password && !modal.installKey;
      const keyFailed = modal.installKey && result.host?.status !== "online";
      if (passwordOnly) codexPlusSshToast("密码验证成功，已保存配置。下次自动连接需要免密登录。");
      else if (keyFailed) codexPlusSshToast("配置已保存，但免密登录未通过，请检查服务器的公钥设置。", true);
      else codexPlusSshToast(wasEditing ? `已更新「${alias}」配置` : `已添加「${alias}」到 ~/.ssh/config`);
      if (codexPlusSshMergeUpsertedHost(result.host, originalAlias, originalHostId)) {
        codexPlusSshState.removedIds.delete(result.host.hostId);
        if (!renamedFrom) {
          if (typeof codexMaxConnections !== "undefined") codexMaxConnections.remember?.(result.host);
          // 通知 Codex 原生 SSH 列表刷新；新增且已连通的主机直接接入自动连接，连通后会自动在「项目」里显示远程项目。
          if (typeof codexHostServices === "function") {
            void codexHostServices().then((services) => {
              if (!passwordOnly && !wasEditing && result.host?.status === "online" && typeof services?.sshConnections?.add === "function") {
                return services.sshConnections.add({ sshAlias: alias, autoConnect: true, waitForMetadata: true });
              }
              return services?.sshConnections?.refresh?.();
            }).catch(() => {});
          }
        }
        refreshCodexPlusRemoteConnectionsView();
      } else {
        codexPlusSshState.selectedHostId = `remote-ssh-discovered:${alias}`;
        await codexPlusSshLoadAll();
      }
    } catch (error) {
      if (codexPlusSshState.modal !== modal) return;
      modal.busy = false;
      modal.trustFingerprint = "";
      modal.error = error?.message || String(error);
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  async function codexPlusSshOpenBatchSkillModal(hostIds) {
    const ids = (hostIds || []).filter(Boolean);
    if (!ids.length) return;
    const hosts = (codexPlusSshState.hosts || []).filter((h) => ids.includes(h.hostId));
    const sample = hosts.find((h) => h.status === "online") || hosts[0];
    if (!sample) return;
    codexPlusSshState.modal = {
      kind: "batchSkill",
      hostIds: ids,
      sampleHostName: sample.displayName || sample.alias,
      loading: true,
      busy: false,
      error: "",
      skills: [],
      selected: new Set(),
    };
    refreshCodexPlusRemoteConnectionsView();
    try {
      const result = await postJson("/servers", { action: "compareSkills", hostId: sample.hostId });
      if (result?.status !== "ok") throw new Error(result?.message || "读取 Skill 列表失败");
      const skills = Array.isArray(result.skills) ? result.skills : [];
      if (codexPlusSshState.modal?.kind === "batchSkill") {
        codexPlusSshState.modal.loading = false;
        codexPlusSshState.modal.skills = skills;
        codexPlusSshState.modal.selected = new Set(
          skills.filter((s) => s.status === "missing" || s.status === "different").map((s) => s.name),
        );
      }
    } catch (error) {
      if (codexPlusSshState.modal?.kind === "batchSkill") {
        codexPlusSshState.modal.loading = false;
        codexPlusSshState.modal.error = error?.message || String(error);
      }
    }
    refreshCodexPlusRemoteConnectionsView();
  }

  function renderCodexPlusSshGuardThresholdRow() {
    if (typeof codexPlusExtensionInstances !== "undefined" &&
        ![...codexPlusExtensionInstances].some(item => item.manifest?.permissions?.routes?.includes("/connections/pause"))) return "";
    const limit = codexPlusSshGuardLimit();
    const presets = [2, 3, 5].map((n) => (
      `<button type="button" class="codex-plus-ssh-chip${limit === n ? " is-active" : ""}" data-codex-ssh-guard-limit="${n}">${n} 次</button>`
    )).join("");
    return `
                <div class="codex-plus-row" data-codex-plus-builtin-param="true" data-codex-ssh-guard-threshold-row="true">
                  <div>
                    <div class="codex-plus-row-title">连续失败触发暂停次数</div>
                    <div class="codex-plus-row-description">连续连接失败达到该次数后，自动关闭对应主机的自动连接（可设 1 到 20 次）。</div>
                  </div>
                  <div class="codex-plus-ssh-threshold-controls">
                    ${presets}
                    <input type="number" min="1" max="20" step="1" class="codex-plus-width-input codex-plus-ssh-limit-input" data-codex-ssh-guard-limit-input="true" value="${limit}" aria-label="连续失败触发暂停次数" />
                  </div>
                </div>`;
  }

  function renderCodexPlusSshOverviewTab(host, statusInfo, native) {
    const stats = host.stats;
    const isProbing = codexPlusSshState.loading || codexPlusSshState.probingIds.has(host.hostId);
    const nativeError = host.status === "online" && native?.state === "error"
      ? codexPlusSshNativeErrorDetail(native)
      : null;
    const alertHtml = host.status !== "online" ? `
      <div class="codex-plus-ssh-banner" data-tone="${statusInfo.tone}">
        <div class="codex-plus-ssh-banner-text">${escapeHtml(host.error || `当前状态：${statusInfo.label}`)}</div>
        <div class="codex-plus-ssh-banner-actions">
          ${host.status === "needPassword" && host.alias ? `<button type="button" class="codex-plus-action-button" data-codex-ssh-open-edit="${escapeHtml(host.hostId)}">输入 SSH 密码</button>` : ""}
          ${native && native.autoConnect === false ? `<button type="button" class="codex-plus-action-button" data-codex-ssh-toggle-auto="${escapeHtml(host.hostId)}">重新开启自动连接</button>` : ""}
          <button type="button" class="codex-plus-action-button" data-codex-ssh-tab="diagnose">去四步排障</button>
        </div>
      </div>` : nativeError ? `
      <div class="codex-plus-ssh-banner" data-tone="warn" data-codex-ssh-native-error="true">
        <div class="codex-plus-ssh-banner-text">${escapeHtml(nativeError.detail)}</div>
        <div class="codex-plus-ssh-banner-actions">
          ${native.autoConnect === false ? `<button type="button" class="codex-plus-action-button" data-codex-ssh-toggle-auto="${escapeHtml(host.hostId)}">重新开启自动连接</button>` : ""}
          <button type="button" class="codex-plus-action-button" data-codex-ssh-tab="diagnose">去四步排障</button>
        </div>
      </div>` : "";

    let metricsHtml = `<div class="codex-plus-ssh-muted-box">${host.status === "online" ? "登录成功，本次未采集硬件状态。" : "服务器当前不可达或尚未免密，暂未采集 GPU / 内存 / 磁盘数据。"}</div>`;
    if (stats) {
      const gpuCards = (stats.gpus || []).map((g, idx) => {
        const vp = codexPlusSshPct(g.memoryUsedMib, g.memoryTotalMib);
        return `
          <div class="codex-plus-ssh-metric-card">
            <div class="codex-plus-ssh-metric-head">
              <strong>GPU ${idx}</strong>
              <span>算力 ${g.utilPercent}%</span>
            </div>
            <div class="codex-plus-ssh-bar"><span data-tone="${codexPlusSshBarTone(vp)}" style="width:${vp}%"></span></div>
            <div class="codex-plus-ssh-metric-foot">显存 ${codexPlusSshFormatBytes(g.memoryUsedMib * 1024 * 1024)} / ${codexPlusSshFormatBytes(g.memoryTotalMib * 1024 * 1024)}</div>
          </div>`;
      }).join("");
      const memPct = codexPlusSshPct(stats.memoryUsedKb, stats.memoryTotalKb);
      const diskPct = codexPlusSshPct(stats.diskUsedKb, stats.diskTotalKb);
      metricsHtml = `
        <div class="codex-plus-ssh-metrics-grid">
          ${gpuCards || `<div class="codex-plus-ssh-metric-card"><div class="codex-plus-ssh-metric-head"><strong>GPU</strong><span>无独立 GPU</span></div><div class="codex-plus-ssh-metric-foot">未检测到 nvidia-smi 设备</div></div>`}
          <div class="codex-plus-ssh-metric-card">
            <div class="codex-plus-ssh-metric-head"><strong>内存</strong><span>${stats.memoryTotalKb ? `${memPct}%` : "—"}</span></div>
            <div class="codex-plus-ssh-bar"><span data-tone="${codexPlusSshBarTone(memPct)}" style="width:${memPct}%"></span></div>
            <div class="codex-plus-ssh-metric-foot">${stats.memoryUsedKb != null && stats.memoryTotalKb != null ? `${codexPlusSshFormatBytes(stats.memoryUsedKb * 1024)} / ${codexPlusSshFormatBytes(stats.memoryTotalKb * 1024)}` : "—"}</div>
          </div>
          <div class="codex-plus-ssh-metric-card">
            <div class="codex-plus-ssh-metric-head"><strong>家目录磁盘</strong><span>${stats.diskTotalKb ? `${diskPct}%` : "—"}</span></div>
            <div class="codex-plus-ssh-bar"><span data-tone="${codexPlusSshBarTone(diskPct)}" style="width:${diskPct}%"></span></div>
            <div class="codex-plus-ssh-metric-foot">${stats.diskUsedKb != null && stats.diskTotalKb != null ? `${codexPlusSshFormatBytes(stats.diskUsedKb * 1024)} / ${codexPlusSshFormatBytes(stats.diskTotalKb * 1024)}` : "—"}</div>
          </div>
        </div>`;
    }

    const endpoint = `${host.user ? `${host.user}@` : ""}${host.hostname || host.alias || host.hostId}${host.port ? `:${host.port}` : ""}`;
    const forwards = Array.isArray(host.remoteForwards) && host.remoteForwards.length
      ? host.remoteForwards.join("；")
      : "无（直连或由远端网关处理）";

    return `
      <div class="codex-plus-ssh-tab-body">
        ${alertHtml}
        <div class="codex-plus-ssh-panel-card">
          <div class="codex-plus-ssh-card-head">
            <span>资源占用</span>
            <button type="button" class="codex-plus-action-button" data-codex-ssh-probe-one="${escapeHtml(host.hostId)}"${isProbing ? " disabled" : ""}>${isProbing ? "探测中…" : "刷新此主机"}</button>
          </div>
          ${metricsHtml}
        </div>
        <div class="codex-plus-ssh-panel-card codex-plus-ssh-kv-list">
          <div class="codex-plus-ssh-kv-row"><span>SSH 命令</span><code>${escapeHtml(host.sshCommand)}</code></div>
          <div class="codex-plus-ssh-kv-row"><span>主机与端口</span><code>${escapeHtml(endpoint)}</code></div>
          <div class="codex-plus-ssh-kv-row"><span>密钥文件</span><code>${escapeHtml(host.identity || "默认密钥 / SSH Agent")}</code></div>
          <div class="codex-plus-ssh-kv-row"><span>反向转发配置</span><span>${escapeHtml(forwards)}</span></div>
          <div class="codex-plus-ssh-kv-row"><span>最近探测延迟</span><span>${host.latencyMs != null ? `${host.latencyMs} ms` : "—"}</span></div>
        </div>
      </div>`;
  }

  function renderCodexPlusSshSkillsTab(host) {
    const entry = codexPlusSshState.skillsByHost.get(host.hostId);
    if (!entry) {
      return `
        <div class="codex-plus-ssh-tab-body">
          <div class="codex-plus-ssh-muted-box">正在准备比对本机与「${escapeHtml(host.displayName || host.alias)}」的 Skill…</div>
        </div>`;
    }
    const localRows = entry.data?.skills || [];
    const allRows = [
      ...localRows,
      ...(entry.data?.remoteOnly || []).map((name) => ({ name, status: "remoteOnly" })),
    ];
    const filter = entry.filter || "all";
    const shown = filter === "all" ? allRows : allRows.filter((r) => r.status === filter);
    const missingNames = localRows.filter((r) => r.status === "missing").map((r) => r.name);
    const countOf = (st) => allRows.filter((r) => r.status === st).length;
    const selectedCount = entry.selected ? entry.selected.size : 0;

    const statusLabel = (st) => (st === "missing" ? "缺少" : st === "different" ? "内容不同" : st === "remoteOnly" ? "仅服务器有" : "已一致");
    const statusDesc = (st) => (st === "missing" ? "服务器上没有这个 Skill" : st === "different" ? "服务器上已有同名 Skill，内容不同" : st === "remoteOnly" ? "只在服务器上存在，推送不会删除它" : "与本机内容完全一致");

    return `
      <div class="codex-plus-ssh-tab-body">
        <div class="codex-plus-ssh-toolbar-row">
          <div class="codex-plus-ssh-chips">
            ${[
              ["all", `全部 (${allRows.length})`],
              ["missing", `缺少 (${countOf("missing")})`],
              ["different", `不同 (${countOf("different")})`],
              ["same", `已一致 (${countOf("same")})`],
              ["remoteOnly", `仅服务器 (${countOf("remoteOnly")})`],
            ].map(([k, lbl]) => `<button type="button" class="codex-plus-ssh-chip${filter === k ? " is-active" : ""}" data-codex-ssh-skill-filter="${k}">${lbl}</button>`).join("")}
          </div>
          <div class="codex-plus-ssh-inline-actions">
            <button type="button" class="codex-plus-action-button" data-codex-ssh-skill-select-missing="${escapeHtml(host.hostId)}"${!missingNames.length || entry.pushing ? " disabled" : ""}>全选缺少 (${missingNames.length})</button>
            <button type="button" class="codex-plus-action-button" data-codex-ssh-skill-reload="${escapeHtml(host.hostId)}"${entry.loading || entry.pushing ? " disabled" : ""}>${entry.loading ? "比对中…" : "重新比对"}</button>
            <button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-skill-push="${escapeHtml(host.hostId)}"${!selectedCount || entry.pushing ? " disabled" : ""}>${entry.pushing ? "推送中…" : `推送所选 (${selectedCount})`}</button>
          </div>
        </div>
        ${entry.error ? `<div class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(entry.error)}</div></div>` : ""}
        <div class="codex-plus-ssh-panel-card codex-plus-ssh-skill-list">
          ${entry.loading && !entry.data ? `<div class="codex-plus-ssh-muted-box">正在计算本机与远端 Skill 哈希…</div>` : ""}
          ${!entry.loading && entry.data && shown.length === 0 ? `<div class="codex-plus-ssh-muted-box">当前筛选下没有 Skill。</div>` : ""}
          ${shown.map((row) => {
            const pickable = row.status === "missing" || row.status === "different";
            const checked = entry.selected?.has(row.name);
            return `
              <label class="codex-plus-ssh-skill-row${pickable ? "" : " is-muted"}">
                <div class="codex-plus-ssh-skill-meta">
                  <div class="codex-plus-ssh-skill-title">
                    <code>${escapeHtml(row.name)}</code>
                    <span class="codex-plus-ssh-badge" data-tone="${row.status === "same" ? "ok" : row.status === "missing" || row.status === "different" ? "warn" : "neutral"}">${statusLabel(row.status)}</span>
                  </div>
                  <div class="codex-plus-ssh-skill-desc">${statusDesc(row.status)}</div>
                </div>
                ${pickable ? `<input type="checkbox" class="codex-plus-ssh-check" data-codex-ssh-skill-check="${escapeHtml(row.name)}"${checked ? " checked" : ""}${entry.pushing ? " disabled" : ""} />` : `<span class="codex-plus-ssh-noop">无需操作</span>`}
              </label>`;
          }).join("")}
        </div>
        <p class="codex-plus-ssh-footnote">只单向推送勾选的 Skill 目录到远端 \${CODEX_HOME:-$HOME/.codex}/skills，服务器上未勾选或独有的 Skill 不会被删除。</p>
      </div>`;
  }

  function renderCodexPlusSshDiagnoseTab(host) {
    const diag = codexPlusSshState.diagByHost.get(host.hostId);
    const native = codexPlusSshNativeInfo(host.hostId);
    const nativeError = native?.state === "error" ? codexPlusSshNativeErrorDetail(native) : null;
    const steps = diag?.data?.steps || [];
    const fixingAll = !!diag?.fixingAll;
    const fixingStep = diag?.fixingStep || "";
    const stepErrors = diag?.stepErrors || {};
    const recentlyFixed = diag?.recentlyFixed || new Set();
    const fixableCount = steps.filter((s) => s.status !== "ok" && s.fixAction).length;
    const iconFor = (st, running) => (running ? "…" : st === "ok" ? "✓" : st === "warn" ? "!" : st === "error" ? "×" : "—");
    return `
      <div class="codex-plus-ssh-tab-body">
        <div class="codex-plus-ssh-panel-card">
          <div class="codex-plus-ssh-card-head">
            <div>
              <strong>四步全链路分层体检</strong>
              <div class="codex-plus-ssh-subnote">逐层检查 SSH 免密、远端 Codex 版本、代理隧道与网关、模型目录和设置。体检只读。「一键修复」会同步本机的上下文窗口、自动压缩线、工具输出上限、推理强度和说话风格；本机未设置的项也会从远端顶层配置移除。</div>
            </div>
            <div class="codex-plus-ssh-inline-actions">
              ${fixableCount > 0 || fixingAll ? `<button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-fix-all="${escapeHtml(host.hostId)}"${fixingAll || diag?.loading ? " disabled" : ""}>${fixingAll ? "正在按序修复…" : `一键修复${fixableCount > 1 ? ` (${fixableCount})` : ""}`}</button>` : ""}
              <button type="button" class="${fixableCount > 0 || fixingAll ? "codex-plus-action-button" : "codex-plus-ssh-primary-btn"}" data-codex-ssh-run-diag="${escapeHtml(host.hostId)}"${diag?.loading || fixingAll ? " disabled" : ""}>${diag?.loading ? "体检中…" : steps.length ? "重新体检" : "开始四步体检"}</button>
            </div>
          </div>
          ${nativeError ? `<div class="codex-plus-ssh-banner" data-tone="warn" data-codex-ssh-native-error="true"><div class="codex-plus-ssh-banner-text"><strong>${escapeHtml(codexPlusSshNativeStateLabel(native))}：</strong>${escapeHtml(nativeError.detail)}</div></div>` : ""}
          ${diag?.error ? `<div class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(diag.error)}</div></div>` : ""}
          ${diag?.loading && !steps.length ? `<div class="codex-plus-ssh-muted-box">正在通过单次 SSH 采集四层状态…</div>` : ""}
          ${!diag?.loading && !steps.length ? `<div class="codex-plus-ssh-muted-box">点击右上角「开始四步体检」，快速定位「已连接但不能聊天」到底断在哪一层。</div>` : ""}
          ${steps.length ? `
            <div class="codex-plus-ssh-diag-steps">
              ${steps.map((step, idx) => {
                const isThisFixing = fixingStep === step.id;
                const tone = isThisFixing ? "running" : step.status;
                const justFixed = !isThisFixing && step.status === "ok" && recentlyFixed.has(step.id);
                const stepErr = stepErrors[step.id] || "";
                return `
                <div class="codex-plus-ssh-diag-step${justFixed ? " is-just-fixed" : ""}" data-tone="${escapeHtml(tone)}">
                  <span class="codex-plus-ssh-diag-icon" data-tone="${escapeHtml(tone)}">${iconFor(step.status, isThisFixing)}</span>
                  <div class="codex-plus-ssh-diag-content">
                    <div class="codex-plus-ssh-diag-title">${idx + 1}. ${escapeHtml(step.title)} <span class="codex-plus-ssh-diag-summary">${escapeHtml(isThisFixing ? "正在后台修复…" : step.summary)}</span></div>
                    <div class="codex-plus-ssh-diag-detail">${escapeHtml(step.detail)}</div>
                    ${step.fixCommand ? `
                      <div class="codex-plus-ssh-diag-fix">
                        <code>${escapeHtml(step.fixCommand)}</code>
                        <button type="button" class="codex-plus-action-button" data-codex-ssh-copy-text="${escapeHtml(step.fixCommand)}">${escapeHtml(step.fixLabel || "复制修复命令")}</button>
                      </div>` : ""}
                    ${isThisFixing ? `<div class="codex-plus-ssh-diag-status is-running">正在后台自动修复并复检，完成后自动继续下一项…</div>` : ""}
                    ${!isThisFixing && stepErr ? `<div class="codex-plus-ssh-diag-status is-error">${escapeHtml(stepErr)}</div>` : ""}
                  </div>
                </div>`;
              }).join("")}
            </div>` : ""}
        </div>

        <div class="codex-plus-ssh-panel-card codex-plus-ssh-danger-card">
          <div>
            <strong>隐藏或安全删除服务器</strong>
            <div class="codex-plus-ssh-subnote">清除连接及对应的 SSH 配置前可预览清单。默认保留密钥、known_hosts 和隧道文件。</div>
          </div>
          <div class="codex-plus-ssh-inline-actions">
            <button type="button" class="codex-plus-action-button" data-codex-ssh-toggle-hidden="${escapeHtml(host.hostId)}">${host.hidden ? "取消隐藏" : "隐藏主机"}</button>
            <button type="button" class="codex-plus-ssh-danger-btn" data-codex-ssh-delete-one="${escapeHtml(host.hostId)}">安全删除</button>
          </div>
        </div>
      </div>`;
  }

  function renderCodexPlusSshModal() {
    const modal = codexPlusSshState.modal;
    if (!modal) return "";
    if (modal.kind === "upsert") {
      const hostname = modal.hostname.trim();
      const address = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
      const destination = `${modal.user.trim() || "本机用户名"}@${address}:${Number(modal.port) || 22}`;
      return `
        <div class="codex-plus-ssh-modal-backdrop" data-codex-plus-ssh-modal="true">
          <div class="codex-plus-ssh-modal" role="dialog" aria-modal="true" aria-label="${modal.editing ? "编辑 SSH 服务器" : "添加 SSH 服务器"}">
            <div class="codex-plus-ssh-modal-head">
              <div>
                <h3>${modal.editing ? "编辑 SSH 服务器" : "添加 SSH 服务器"}</h3>
                <p>粘贴 SSH 命令可自动填表。保存前会将原 ~/.ssh/config 备份到废纸篓。</p>
              </div>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true">关闭</button>
            </div>
            <div class="codex-plus-ssh-modal-body">
              <label class="codex-plus-ssh-field">
                <span>粘贴 SSH 命令快速解析（可选）</span>
                <input type="text" class="codex-plus-ssh-input is-mono" data-codex-ssh-form-field="raw" value="${escapeHtml(modal.raw)}" placeholder="例如：ssh -p 31245 root@connect.bjb1.seetacloud.com" />
              </label>
              <div class="codex-plus-ssh-form-grid">
                <label class="codex-plus-ssh-field">
                  <span>别名（Host）</span>
                  <input type="text" class="codex-plus-ssh-input" data-codex-ssh-form-field="alias" value="${escapeHtml(modal.alias)}" placeholder="autodl-4090" />
                </label>
                <label class="codex-plus-ssh-field">
                  <span>用户名（User）</span>
                  <input type="text" class="codex-plus-ssh-input" data-codex-ssh-form-field="user" value="${escapeHtml(modal.user)}" placeholder="密码直连留空使用本机用户名" />
                </label>
                <label class="codex-plus-ssh-field">
                  <span>服务器地址（HostName）</span>
                  <input type="text" class="codex-plus-ssh-input is-mono" data-codex-ssh-form-field="hostname" value="${escapeHtml(modal.hostname)}" placeholder="connect.bjb1.seetacloud.com" />
                </label>
                <label class="codex-plus-ssh-field">
                  <span>端口（Port）</span>
                  <input type="number" min="1" max="65535" class="codex-plus-ssh-input is-mono" data-codex-ssh-form-field="port" value="${escapeHtml(modal.port)}" />
                </label>
              </div>
              <div class="codex-plus-ssh-form-grid">
                <label class="codex-plus-ssh-field">
                  <span>SSH 登录密码（可选）</span>
                  <input type="password" class="codex-plus-ssh-input" data-codex-ssh-form-field="password" autocomplete="off" spellcheck="false" placeholder="仅本次登录使用，不保存" />
                </label>
                <label class="codex-plus-ssh-field">
                  <span>密钥文件路径（可选）</span>
                  <input type="text" class="codex-plus-ssh-input is-mono" data-codex-ssh-form-field="identity" value="${escapeHtml(modal.identity)}" placeholder="~/.ssh/id_ed25519" />
                </label>
              </div>
              <label class="codex-plus-ssh-checkbox-line">
                <input type="checkbox" class="codex-plus-ssh-check" data-codex-ssh-form-field="installKey"${modal.installKey ? " checked" : ""} />
                <span>用密码登录并将公钥添加到服务器，供 Codex 自动连接</span>
              </label>
              ${modal.installKey ? `<p class="codex-plus-ssh-form-note">留空会新建专用密钥，也可填写已有私钥的绝对路径或 ~/ 路径。只上传公钥，删除本机连接不会撤销它。</p>` : ""}
              <label class="codex-plus-ssh-checkbox-line">
                <input type="checkbox" class="codex-plus-ssh-check" data-codex-ssh-form-field="testAfterSave"${modal.testAfterSave ? " checked" : ""} />
                <span>登录后探测服务器硬件状态</span>
              </label>
            </div>
            ${modal.trustFingerprint ? `<div role="alert" class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">首次连接 ${escapeHtml(destination)}，请向服务商核对主机指纹，确认一致后再继续。<br><code>${escapeHtml(modal.trustFingerprint)}</code></div></div>` : ""}
            ${modal.error ? `<div role="alert" class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(modal.error)}</div></div>` : ""}
            <div class="codex-plus-ssh-modal-foot">
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true"${modal.busy ? " disabled" : ""}>取消</button>
              <button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-upsert-submit="true"${modal.busy ? " disabled" : ""}>${modal.busy ? "正在连接并保存…" : modal.trustFingerprint ? "信任此指纹并保存" : modal.editing ? "保存修改" : "保存并添加"}</button>
            </div>
          </div>
        </div>`;
    }

    if (modal.kind === "rename") {
      return `
        <div class="codex-plus-ssh-modal-backdrop" data-codex-plus-ssh-modal="true">
          <div class="codex-plus-ssh-modal codex-plus-ssh-modal-sm" role="dialog" aria-modal="true" aria-label="重命名 SSH 服务器">
            <div class="codex-plus-ssh-modal-head">
              <div>
                <h3>重命名服务器</h3>
                <p>原地修改别名并同步更新 Codex 连接记录，不会复制出新条目。</p>
              </div>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true"${modal.busy ? " disabled" : ""}>关闭</button>
            </div>
            <div class="codex-plus-ssh-modal-body">
              <label class="codex-plus-ssh-field">
                <span>新名称（SSH Host 别名）</span>
                <input type="text" class="codex-plus-ssh-input" data-codex-ssh-rename-input="true" value="${escapeHtml(modal.newAlias)}" placeholder="例如：autodl-4090" />
              </label>
            </div>
            ${modal.error ? `<div role="alert" class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(modal.error)}</div></div>` : ""}
            <div class="codex-plus-ssh-modal-foot">
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true"${modal.busy ? " disabled" : ""}>取消</button>
              <button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-rename-submit="true"${modal.busy ? " disabled" : ""}>${modal.busy ? "正在重命名…" : "保存名称"}</button>
            </div>
          </div>
        </div>`;
    }

    if (modal.kind === "delete") {
      return `
        <div class="codex-plus-ssh-modal-backdrop" data-codex-plus-ssh-modal="true" data-codex-ssh-modal-close-backdrop="true">
          <div class="codex-plus-ssh-modal" role="dialog" aria-modal="true" aria-label="确认安全删除服务器">
            <div class="codex-plus-ssh-modal-head">
              <div>
                <h3>确认清除 SSH 记录（${modal.hostIds.length} 台）</h3>
                <p>清除连接记录及匹配的 ~/.ssh/config 配置，先备份到 ~/.Trash。保留项目、会话和远端文件。</p>
              </div>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true">关闭</button>
            </div>
            <div class="codex-plus-ssh-modal-body">
              <label><input type="checkbox" data-codex-ssh-full-cleanup="true"${modal.fullCleanup ? " checked" : ""} /> 同时清理未共享的密钥、known_hosts 记录和旧隧道文件</label>
              ${modal.loading ? `<div class="codex-plus-ssh-muted-box">正在扫描本机配置与隧道痕迹…</div>` : ""}
              ${modal.error ? `<div class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(modal.error)}</div></div>` : ""}
              ${!modal.loading && modal.plans.length ? modal.plans.map((plan) => `
                <div class="codex-plus-ssh-plan-card">
                  <strong>${escapeHtml(plan.displayName || plan.alias || plan.hostId)}</strong>
                  <ul>${(plan.items || []).map((item) => `<li>${escapeHtml(item.label)}：<code>${escapeHtml(item.path)}</code></li>`).join("") || "<li>仅移除主机条目</li>"}</ul>
                </div>`).join("") : ""}
              ${modal.plans.some((plan) => plan.items?.some((item) => item.pending)) ? `<p class="codex-plus-ssh-footnote">两边列表会立即更新。请完全退出 Codex，下次通过 codex-max 启动时清除保存的连接。</p>` : ""}
            </div>
            <div class="codex-plus-ssh-modal-foot">
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true"${modal.busy ? " disabled" : ""}>取消</button>
              <button type="button" class="codex-plus-ssh-danger-btn" data-codex-ssh-delete-confirm="true"${modal.loading || modal.busy || modal.error || modal.plans.length !== modal.hostIds.length ? " disabled" : ""}>${modal.busy ? "正在清理…" : "确认清除"}</button>
            </div>
          </div>
        </div>`;
    }

    if (modal.kind === "batchSkill") {
      const selectable = (modal.skills || []).filter((s) => s.status !== "same");
      return `
        <div class="codex-plus-ssh-modal-backdrop" data-codex-plus-ssh-modal="true" data-codex-ssh-modal-close-backdrop="true">
          <div class="codex-plus-ssh-modal" role="dialog" aria-modal="true" aria-label="批量推送 Skill">
            <div class="codex-plus-ssh-modal-head">
              <div>
                <h3>批量推送 Skill 到 ${modal.hostIds.length} 台服务器</h3>
                <p>参考「${escapeHtml(modal.sampleHostName)}」的比对结果勾选要推送的本机 Skill，绝不删除远端已有 Skill。</p>
              </div>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true">关闭</button>
            </div>
            <div class="codex-plus-ssh-modal-body">
              ${modal.loading ? `<div class="codex-plus-ssh-muted-box">正在读取可同步的 Skill 列表…</div>` : ""}
              ${modal.error ? `<div class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(modal.error)}</div></div>` : ""}
              ${!modal.loading && modal.skills.length ? `
                <div class="codex-plus-ssh-panel-card codex-plus-ssh-skill-list">
                  ${modal.skills.map((s) => `
                    <label class="codex-plus-ssh-skill-row">
                      <div class="codex-plus-ssh-skill-meta">
                        <div class="codex-plus-ssh-skill-title"><code>${escapeHtml(s.name)}</code></div>
                      </div>
                      <input type="checkbox" class="codex-plus-ssh-check" data-codex-ssh-batch-skill-check="${escapeHtml(s.name)}"${modal.selected.has(s.name) ? " checked" : ""}${modal.busy ? " disabled" : ""} />
                    </label>`).join("")}
                </div>` : (!modal.loading && !modal.error ? `<div class="codex-plus-ssh-muted-box">本机没有可推送的 Skill。</div>` : "")}
            </div>
            <div class="codex-plus-ssh-modal-foot">
              <span class="codex-plus-ssh-footnote">已选 ${modal.selected.size} / ${modal.skills.length} 个（参考差异 ${selectable.length} 个）</span>
              <div class="codex-plus-ssh-inline-actions">
                <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true"${modal.busy ? " disabled" : ""}>取消</button>
                <button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-batch-skill-submit="true"${modal.busy || !modal.selected.size ? " disabled" : ""}>${modal.busy ? "推送中…" : `推送到 ${modal.hostIds.length} 台`}</button>
              </div>
            </div>
          </div>
        </div>`;
    }
    if (modal.kind === "confirmSkillPush") {
      return `
        <div class="codex-plus-ssh-modal-backdrop" data-codex-plus-ssh-modal="true" data-codex-ssh-modal-close-backdrop="true">
          <div class="codex-plus-ssh-modal" role="dialog" aria-modal="true" aria-label="确认推送 Skill">
            <div class="codex-plus-ssh-modal-head">
              <div>
                <h3>确认推送 ${modal.names.length} 个 Skill 到「${escapeHtml(modal.hostName)}」</h3>
                <p>将覆盖服务器上同名的 Skill 目录；未选中的与服务器独有的 Skill 不会被改动或删除。</p>
              </div>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true">关闭</button>
            </div>
            <div class="codex-plus-ssh-modal-body">
              <div class="codex-plus-ssh-plan-card">
                <ul>${modal.names.map((name) => `<li><code>${escapeHtml(name)}</code></li>`).join("")}</ul>
              </div>
            </div>
            <div class="codex-plus-ssh-modal-foot">
              <button type="button" class="codex-plus-action-button" data-codex-ssh-modal-close="true"${modal.busy ? " disabled" : ""}>取消</button>
              <button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-skill-push-confirm="true"${modal.busy ? " disabled" : ""}>${modal.busy ? "推送中…" : "确认推送"}</button>
            </div>
          </div>
        </div>`;
    }
    return "";
  }

  function renderCodexPlusSshContextMenu() {
    const menu = codexPlusSshState.contextMenu;
    if (!menu || !menu.hostId) return "";
    const host = (codexPlusSshState.hosts || []).find((h) => h.hostId === menu.hostId);
    if (!host) return "";
    const native = codexPlusSshNativeInfo(host.hostId);
    const vw = typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" && Number.isFinite(window.innerHeight) ? window.innerHeight : 800;
    const left = Math.max(8, Math.min(Number(menu.x) || 0, vw - 208));
    const top = Math.max(8, Math.min(Number(menu.y) || 0, vh - 330));
    const id = escapeHtml(host.hostId);
    const canReconnect = (!native && !!host.alias) || (native && native.state !== "connected");
    return `
      <div class="codex-plus-ssh-context-menu" role="menu" data-codex-ssh-context-menu="true" style="left:${left}px;top:${top}px;">
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="rename" data-codex-ssh-ctx-host="${id}">重命名</button>
        ${host.inSshConfig || host.alias ? `<button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="edit" data-codex-ssh-ctx-host="${id}">编辑配置</button>` : ""}
        <div class="codex-plus-ssh-context-sep"></div>
        ${canReconnect ? `<button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="connect" data-codex-ssh-ctx-host="${id}">立即连接</button>` : ""}
        ${native ? `<button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="toggleAuto" data-codex-ssh-ctx-host="${id}">${native.autoConnect ? "暂停自动连接" : "开启自动连接"}</button>` : ""}
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="probe" data-codex-ssh-ctx-host="${id}">刷新此主机</button>
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="diagnose" data-codex-ssh-ctx-host="${id}">四步诊断</button>
        <div class="codex-plus-ssh-context-sep"></div>
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="copy" data-codex-ssh-ctx-host="${id}">复制 SSH 命令</button>
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="terminal" data-codex-ssh-ctx-host="${id}">在终端打开</button>
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item" data-codex-ssh-ctx-action="toggleHidden" data-codex-ssh-ctx-host="${id}">${host.hidden ? "取消隐藏" : "隐藏主机"}</button>
        <div class="codex-plus-ssh-context-sep"></div>
        <button type="button" role="menuitem" class="codex-plus-ssh-context-item is-danger" data-codex-ssh-ctx-action="delete" data-codex-ssh-ctx-host="${id}">安全删除</button>
      </div>`;
  }

  function codexPlusSshFilteredHosts(all) {
    const query = codexPlusSshState.search.trim().toLowerCase();
    return all.filter((h) => {
      if (codexPlusSshState.filter === "online" && h.status !== "online") return false;
      if (codexPlusSshState.filter === "issue" && (h.status === "online" || h.hidden)) return false;
      if (codexPlusSshState.filter === "hidden" && !h.hidden) return false;
      if (codexPlusSshState.filter === "all" && h.hidden) return false;
      if (query) {
        const hay = `${h.displayName || ""} ${h.alias || ""} ${h.hostname || ""} ${h.sshCommand || ""}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }

  function renderCodexPlusRemoteConnectionsWorkbenchInner() {
    const all = codexPlusSshState.hosts || [];
    const onlineCount = all.filter((h) => h.status === "online").length;
    const issueCount = all.filter((h) => h.status !== "online" && !h.hidden).length;
    const hiddenCount = all.filter((h) => h.hidden).length;
    const filtered = codexPlusSshFilteredHosts(all);
    const active = filtered.find((h) => h.hostId === codexPlusSshState.selectedHostId) || filtered[0] || null;
    if (active && active.hostId !== codexPlusSshState.selectedHostId) {
      codexPlusSshState.selectedHostId = active.hostId;
    }

    const batchPicked = [...codexPlusSshState.selectedBatchIds].filter((id) => all.some((h) => h.hostId === id));
    const canProbeBatch = !codexPlusSshState.loading && batchPicked.some((id) => !codexPlusSshState.probingIds.has(id));
    const issueIds = filtered.filter((h) => h.status !== "online").map((h) => h.hostId);
    const missingCount = filtered.filter((h) => h.status === "missingConfig").length;

    const activeStatus = active ? codexPlusSshStatusInfo(active) : null;
    const activeNative = active ? codexPlusSshNativeInfo(active.hostId) : null;
    const activeAutoPending = active ? codexPlusSshState.autoConnectPending.has(active.hostId) : false;

    let detailBody = "";
    if (!codexPlusSshState.hosts) {
      detailBody = `<div class="codex-plus-ssh-muted-box">${codexPlusSshState.loading ? "正在并行探测已保存的 SSH 服务器…" : "正在加载服务器清单…"}</div>`;
    } else if (!active && all.length) {
      detailBody = '<div class="codex-plus-ssh-muted-box">请调整搜索或筛选条件。</div>';
    } else if (!active) {
      detailBody = `<div class="codex-plus-ssh-muted-box">还没有找到 SSH 服务器，点右上角「+ 添加服务器」粘贴一条 ssh 命令即可开始。</div>`;
    } else if (codexPlusSshState.detailTab === "skills") {
      detailBody = renderCodexPlusSshSkillsTab(active);
    } else if (codexPlusSshState.detailTab === "diagnose") {
      detailBody = renderCodexPlusSshDiagnoseTab(active);
    } else {
      detailBody = renderCodexPlusSshOverviewTab(active, activeStatus, activeNative);
    }

    return `
      <div class="codex-plus-ssh-workbench-shell">
        <div class="codex-plus-ssh-top-bar">
          <div class="codex-plus-ssh-summary-badges">
            <span class="codex-plus-ssh-badge" data-tone="ok">在线 ${onlineCount}</span>
            ${issueCount ? `<span class="codex-plus-ssh-badge" data-tone="warn">需关注 ${issueCount}</span>` : ""}
            <span class="codex-plus-ssh-badge" data-tone="neutral">共 ${all.length} 台</span>
          </div>
          <div class="codex-plus-ssh-inline-actions">
            <button type="button" class="codex-plus-action-button${codexPlusSshState.batchMode ? " is-active" : ""}" data-codex-ssh-toggle-batch="true">${codexPlusSshState.batchMode ? "退出批量" : "批量操作"}</button>
            <button type="button" class="codex-plus-action-button" data-codex-ssh-refresh="true"${codexPlusSshState.loading ? " disabled" : ""}>${codexPlusSshState.loading ? "探测中…" : "全部刷新"}</button>
            <button type="button" class="codex-plus-ssh-primary-btn" data-codex-ssh-open-add="true">+ 添加服务器</button>
          </div>
        </div>

        ${codexPlusSshState.error ? `<div class="codex-plus-ssh-banner" data-tone="warn"><div class="codex-plus-ssh-banner-text">${escapeHtml(codexPlusSshState.error)}</div></div>` : ""}

        ${codexPlusSshState.batchMode ? `
          <div class="codex-plus-ssh-batch-bar">
            <span>已选 <strong>${batchPicked.length}</strong> 台服务器</span>
            <div class="codex-plus-ssh-inline-actions">
              ${missingCount ? `<button type="button" class="codex-plus-action-button" data-codex-ssh-batch-select-missing="true">只选缺少配置 (${missingCount})</button>` : ""}
              <button type="button" class="codex-plus-action-button" data-codex-ssh-batch-select-issues="true"${!issueIds.length ? " disabled" : ""}>选异常/离线 (${issueIds.length})</button>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-batch-probe="true"${canProbeBatch ? "" : " disabled"}>批量重测</button>
              <button type="button" class="codex-plus-action-button" data-codex-ssh-batch-skill="true"${!batchPicked.length ? " disabled" : ""}>批量推 Skill</button>
              <button type="button" class="codex-plus-ssh-danger-btn" data-codex-ssh-batch-delete="true"${!batchPicked.length ? " disabled" : ""}>批量清除</button>
            </div>
          </div>` : ""}

        <div class="codex-plus-ssh-split">
          <aside class="codex-plus-ssh-master" aria-label="服务器列表">
            <input type="search" class="codex-plus-ssh-input" data-codex-ssh-search="true" value="${escapeHtml(codexPlusSshState.search)}" placeholder="搜索主机名或地址…" aria-label="搜索服务器" />
            <div class="codex-plus-ssh-filter-strip">
              ${[
                ["all", hiddenCount ? "未隐藏" : "全部"],
                ["online", "在线"],
                ["issue", "异常"],
                ["hidden", hiddenCount ? `已隐藏 (${hiddenCount})` : "已隐藏"],
              ].map(([k, lbl]) => `<button type="button" class="codex-plus-ssh-chip${codexPlusSshState.filter === k ? " is-active" : ""}" data-codex-ssh-filter="${k}">${lbl}</button>`).join("")}
            </div>
            <div class="codex-plus-ssh-host-list">
              ${!codexPlusSshState.hosts ? `<div class="codex-plus-ssh-muted-box">读取中…</div>` : ""}
              ${codexPlusSshState.hosts && !filtered.length ? `<div class="codex-plus-ssh-muted-box">没有匹配的服务器</div>` : ""}
              ${filtered.map((h) => {
                const st = codexPlusSshStatusInfo(h);
                const nat = codexPlusSshNativeInfo(h.hostId);
                const selected = active && active.hostId === h.hostId;
                const batchChecked = codexPlusSshState.selectedBatchIds.has(h.hostId);
                const gpu0 = h.stats?.gpus?.[0];
                const probing = codexPlusSshState.probingIds.has(h.hostId);
                const rightTag = nat?.state === "connected"
                  ? "已连接"
                  : nat?.state === "error"
                    ? (nat.errorCode === "login-required" ? "需要登录" : "连接出错")
                    : nat
                      ? (nat.autoConnect ? "自动" : "手动")
                      : "";
                return `
                  <div class="codex-plus-ssh-host-item${selected ? " is-selected" : ""}" data-codex-ssh-select-host="${escapeHtml(h.hostId)}">
                    <div class="codex-plus-ssh-host-top">
                      <div class="codex-plus-ssh-host-title-wrap">
                        ${codexPlusSshState.batchMode ? `<input type="checkbox" class="codex-plus-ssh-check" data-codex-ssh-batch-check="${escapeHtml(h.hostId)}"${batchChecked ? " checked" : ""} />` : `<span class="codex-plus-ssh-dot" data-tone="${st.tone}"></span>`}
                        <span class="codex-plus-ssh-host-name">${escapeHtml(h.displayName || h.alias || h.hostId)}</span>
                      </div>
                      ${rightTag ? `<span class="codex-plus-ssh-host-tag">${rightTag}</span>` : ""}
                    </div>
                    ${probing ? `<div class="codex-plus-ssh-host-sub">正在探测…</div>` : gpu0 ? `
                      <div class="codex-plus-ssh-mini-gpu">
                        <div class="codex-plus-ssh-mini-gpu-row">
                          <span>GPU 0</span>
                          <span>${gpu0.utilPercent}%</span>
                        </div>
                        <div class="codex-plus-ssh-bar"><span data-tone="${codexPlusSshBarTone(gpu0.utilPercent)}" style="width:${gpu0.utilPercent}%"></span></div>
                      </div>` : `<div class="codex-plus-ssh-host-sub">${escapeHtml(h.status === "online" ? (h.hostname || "在线") : st.label)}</div>`}
                  </div>`;
              }).join("")}
            </div>
          </aside>

          <div class="codex-plus-ssh-detail">
            ${active ? `
              <div class="codex-plus-ssh-detail-head">
                <div class="codex-plus-ssh-detail-id">
                  <div class="codex-plus-ssh-detail-title-row">
                    <span class="codex-plus-ssh-dot" data-tone="${activeStatus.tone}"></span>
                    <h3>${escapeHtml(active.displayName || active.alias || active.hostId)}</h3>
                    <span class="codex-plus-ssh-badge" data-tone="${activeStatus.tone}">${activeStatus.label}</span>
                    <span class="codex-plus-ssh-badge" data-tone="neutral">${escapeHtml(codexPlusSshSourceLabel(active))}</span>
                    ${activeNative ? `<span class="codex-plus-ssh-badge" data-tone="${activeNative.state === "connected" ? "ok" : activeNative.state === "error" ? "warn" : "neutral"}">${escapeHtml(codexPlusSshNativeStateLabel(activeNative))}</span>` : ""}
                  </div>
                  <div class="codex-plus-ssh-detail-sub">${escapeHtml(active.sshCommand)}</div>
                </div>
                <div class="codex-plus-ssh-inline-actions">
                  <button type="button" class="codex-plus-ssh-danger-btn" data-codex-ssh-delete-one="${escapeHtml(active.hostId)}">清除记录</button>
                  ${active.inSshConfig || active.alias ? `<button type="button" class="codex-plus-action-button" data-codex-ssh-open-edit="${escapeHtml(active.hostId)}">编辑</button>` : ""}
                  <button type="button" class="codex-plus-action-button" data-codex-ssh-copy-text="${escapeHtml(active.sshCommand)}">复制 SSH</button>
                  <button type="button" class="codex-plus-action-button" data-codex-ssh-open-term="${escapeHtml(active.hostId)}">在终端打开</button>
                  <div class="codex-plus-ssh-autoconnect-pill" title="${activeNative ? "控制 Codex 是否自动连接此主机" : "需先在 Codex 原生 SSH 里连接一次后才能切换自动连接"}">
                    <span>自动连接</span>
                    <button type="button" class="codex-plus-toggle" data-codex-ssh-toggle-auto="${escapeHtml(active.hostId)}" role="switch" aria-label="自动连接" aria-checked="${String(!!activeNative?.autoConnect)}" data-enabled="${String(!!activeNative?.autoConnect)}" data-pending="${String(activeAutoPending)}"${!activeNative || activeAutoPending ? " disabled" : ""}><span></span></button>
                  </div>
                </div>
              </div>
              <div class="codex-plus-ssh-tabs" role="tablist">
                <button type="button" role="tab" class="codex-plus-ssh-tab${codexPlusSshState.detailTab === "overview" ? " is-active" : ""}" data-codex-ssh-tab="overview">概览与资源</button>
                <button type="button" role="tab" class="codex-plus-ssh-tab${codexPlusSshState.detailTab === "skills" ? " is-active" : ""}" data-codex-ssh-tab="skills">Skill 同步</button>
                <button type="button" role="tab" class="codex-plus-ssh-tab${codexPlusSshState.detailTab === "diagnose" ? " is-active" : ""}" data-codex-ssh-tab="diagnose">诊断与清理</button>
              </div>` : ""}
            ${detailBody}
          </div>
        </div>
      </div>
      ${renderCodexPlusSshContextMenu()}
      ${renderCodexPlusSshModal()}`;
  }

  function renderCodexPlusRemoteConnectionsWorkbench() {
    return `
            <section class="codex-plus-settings-section" aria-label="服务器控制台" data-codex-plus-settings-catalog="section" data-codex-plus-ssh-workbench="true">
              ${renderCodexPlusRemoteConnectionsWorkbenchInner()}
            </section>`;
  }

  function syncCodexPlusSshGuardThresholdControls() {
    document.querySelectorAll("[data-codex-ssh-guard-threshold-row]").forEach((row) => {
      const limit = codexPlusSshGuardLimit();
      row.querySelectorAll("[data-codex-ssh-guard-limit]").forEach((btn) => {
        btn.classList.toggle("is-active", Number(btn.getAttribute("data-codex-ssh-guard-limit")) === limit);
      });
      const input = row.querySelector("[data-codex-ssh-guard-limit-input]");
      if (input && document.activeElement !== input) input.value = String(limit);
    });
  }

  function refreshCodexPlusRemoteConnectionsView(options = {}) {
    document.querySelectorAll("[data-codex-plus-ssh-workbench]").forEach((node) => {
      const modalBody = node.closest?.(".codex-plus-modal-body") || null;
      const outerScrollTop = modalBody ? modalBody.scrollTop : null;
      const listScrollTop = node.querySelector?.(".codex-plus-ssh-host-list")?.scrollTop ?? null;
      const detailScrollTop = options.resetDetailScroll ? 0 : (node.querySelector?.(".codex-plus-ssh-detail")?.scrollTop ?? null);
      const modalScrollTop = node.querySelector?.(".codex-plus-ssh-modal-body")?.scrollTop ?? null;
      const prevHeight = node.offsetHeight || 0;

      const activeEl = document.activeElement;
      let focusSelector = "";
      let selStart = null;
      let selEnd = null;
      if (activeEl && node.contains(activeEl)) {
        if (activeEl.matches?.("[data-codex-ssh-search]")) {
          focusSelector = "[data-codex-ssh-search]";
          selStart = activeEl.selectionStart;
          selEnd = activeEl.selectionEnd;
        } else if (activeEl.matches?.("[data-codex-ssh-rename-input]")) {
          focusSelector = "[data-codex-ssh-rename-input]";
          selStart = activeEl.selectionStart;
          selEnd = activeEl.selectionEnd;
        } else if (activeEl.hasAttribute?.("data-codex-ssh-form-field")) {
          const field = activeEl.getAttribute("data-codex-ssh-form-field");
          focusSelector = `[data-codex-ssh-form-field="${CSS.escape(field)}"]`;
          selStart = activeEl.selectionStart;
          selEnd = activeEl.selectionEnd;
        }
      }

      // 替换 innerHTML 期间暂时锁住最小高度，避免外层滚动容器瞬间塌陷把 scrollTop 钳回顶部。
      if (prevHeight > 0 && node.style) node.style.minHeight = `${prevHeight}px`;
      node.innerHTML = renderCodexPlusRemoteConnectionsWorkbenchInner();
      // 异步解析或刷新会重建表单。只恢复输入框的属性值，不能把密码拼进 HTML。
      const form = codexPlusSshState.modal;
      if (form?.kind === "upsert") {
        const input = node.querySelector?.('[data-codex-ssh-form-field="password"]');
        if (input && form.password) input.value = form.password;
        if (form.busy) node.querySelectorAll("[data-codex-ssh-form-field], [data-codex-ssh-modal-close]").forEach(el => { el.disabled = true; });
      }

      const nextList = node.querySelector?.(".codex-plus-ssh-host-list");
      if (nextList && listScrollTop !== null) nextList.scrollTop = listScrollTop;
      const nextDetail = node.querySelector?.(".codex-plus-ssh-detail");
      if (nextDetail && detailScrollTop !== null) nextDetail.scrollTop = detailScrollTop;
      const nextModal = node.querySelector?.(".codex-plus-ssh-modal-body");
      if (nextModal && modalScrollTop !== null) nextModal.scrollTop = modalScrollTop;
      if (modalBody && outerScrollTop !== null) modalBody.scrollTop = outerScrollTop;
      if (node.style) node.style.minHeight = "";
      if (modalBody && outerScrollTop !== null && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (modalBody.isConnected) modalBody.scrollTop = outerScrollTop;
          if (nextList?.isConnected && listScrollTop !== null) nextList.scrollTop = listScrollTop;
        });
      }

      if (focusSelector) {
        const next = node.querySelector(focusSelector);
        if (next) {
          next.focus({ preventScroll: true });
          if (typeof selStart === "number" && typeof next.setSelectionRange === "function") {
            try { next.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
          }
        }
      }
    });
    syncCodexPlusSshGuardThresholdControls();
  }

  function onCodexPlusSshGuardUpdate() {
    if (document.querySelector('[data-codex-plus-settings-group="connections"][data-active="true"]')) {
      syncCodexPlusSshDirectory(codexMaxConnections.snapshot());
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  function activateCodexPlusRemoteConnectionsWorkbench() {
    // 重新注入后换绑到这一代的处理函数，旧闭包不再拿过期状态重绘控制台。
    if (window.__codexPlusSshGuardListener !== onCodexPlusSshGuardUpdate && typeof window.addEventListener === "function") {
      window.removeEventListener("codex-plus:connections-changed", window.__codexPlusSshGuardListener);
      window.__codexPlusSshGuardListener = onCodexPlusSshGuardUpdate;
      window.addEventListener("codex-plus:connections-changed", onCodexPlusSshGuardUpdate);
    }
    if (codexPlusSshState.hosts === null && !codexPlusSshState.loading) {
      void codexPlusSshLoadAll();
    } else {
      syncCodexPlusSshDirectory(codexMaxConnections.snapshot());
      refreshCodexPlusRemoteConnectionsView();
    }
  }

  function closeCodexPlusRemoteConnectionsModal() {
    const hadMenu = !!codexPlusSshState.contextMenu;
    codexPlusSshState.contextMenu = null;
    if (!codexPlusSshState.modal) {
      if (hadMenu) refreshCodexPlusRemoteConnectionsView();
      return;
    }
    if (codexPlusSshState.modal.kind === "upsert") codexPlusSshState.modal.password = "";
    codexPlusSshState.modal = null;
    refreshCodexPlusRemoteConnectionsView();
  }

  function handleCodexPlusRemoteConnectionsContextMenu(event, target) {
    const hostCard = target?.closest?.("[data-codex-ssh-select-host]");
    if (!hostCard) {
      if (codexPlusSshState.contextMenu) {
        codexPlusSshState.contextMenu = null;
        refreshCodexPlusRemoteConnectionsView();
      }
      return false;
    }
    const hostId = hostCard.getAttribute("data-codex-ssh-select-host");
    if (!hostId) return false;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    codexPlusSshState.selectedHostId = hostId;
    codexPlusSshState.contextMenu = {
      hostId,
      x: Number(event?.clientX) || 0,
      y: Number(event?.clientY) || 0,
    };
    refreshCodexPlusRemoteConnectionsView();
    return true;
  }

  function handleCodexPlusRemoteConnectionsKeyDown(event) {
    if (event?.key === "Escape") {
      if (codexPlusSshState.contextMenu) {
        event.preventDefault?.();
        event.stopPropagation?.();
        codexPlusSshState.contextMenu = null;
        refreshCodexPlusRemoteConnectionsView();
        return true;
      }
      if (codexPlusSshState.modal && !codexPlusSshState.modal.busy) {
        if (codexPlusSshState.modal.kind === "upsert" || codexPlusSshState.modal.kind === "rename") {
          return false;
        }
        event.preventDefault?.();
        event.stopPropagation?.();
        closeCodexPlusRemoteConnectionsModal();
        return true;
      }
    }
    if (event?.key === "Enter" && codexPlusSshState.modal?.kind === "rename" && !codexPlusSshState.modal.busy) {
      if (event.target?.matches?.("[data-codex-ssh-rename-input]")) {
        event.preventDefault?.();
        void codexPlusSshSubmitRename();
        return true;
      }
    }
    return false;
  }

  function handleCodexPlusRemoteConnectionsInput(target) {
    if (target?.matches?.("[data-codex-ssh-search]")) {
      codexPlusSshState.search = target.value;
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    if (target?.matches?.("[data-codex-ssh-rename-input]") && codexPlusSshState.modal?.kind === "rename") {
      if (!codexPlusSshState.modal.busy) {
        codexPlusSshState.modal.newAlias = target.value;
        codexPlusSshState.modal.error = "";
      }
      return true;
    }
    const field = target?.getAttribute?.("data-codex-ssh-form-field");
    if (field && codexPlusSshState.modal?.kind === "upsert") {
      const modal = codexPlusSshState.modal;
      if (modal.busy) return true;
      if (field === "testAfterSave" || field === "installKey") {
        modal[field] = !!target.checked;
        if (field === "installKey") refreshCodexPlusRemoteConnectionsView();
        return true;
      }
      const changedTarget = ["raw", "alias", "hostname", "port", "user"].includes(field)
        && modal[field] !== target.value && (modal.password || modal.trustFingerprint || modal.installKey);
      const changedKey = field === "identity" && modal[field] !== target.value && modal.installKey;
      if (changedTarget) {
        modal.password = "";
        modal.trustFingerprint = "";
      }
      if (changedTarget || changedKey) modal.installKey = false;
      modal[field] = target.value;
      const clearedPassword = field === "password" && !modal.password && modal.trustFingerprint;
      if (clearedPassword) modal.trustFingerprint = "";
      if (changedTarget || changedKey || clearedPassword) refreshCodexPlusRemoteConnectionsView();
      if (field === "raw") parseCodexSshCommand(modal);
      return true;
    }
    return false;
  }

  function handleCodexPlusRemoteConnectionsChange(target) {
    if (target?.matches?.("[data-codex-ssh-guard-limit-input]")) {
      const next = Math.max(1, Math.min(20, Math.round(Number(target.value) || 3)));
      target.value = String(next);
      void setBackendSetting("sshConnectionGuardMaxFailures", next).then(() => {
        codexPlusSshToast(`已将连接守护阈值设为连续失败 ${next} 次`);
        refreshCodexPlusRemoteConnectionsView();
      }).catch(() => {
        codexPlusSshToast("保存连接守护阈值失败");
        refreshCodexPlusRemoteConnectionsView();
      });
      return true;
    }
    if (target?.matches?.("[data-codex-ssh-full-cleanup]") && codexPlusSshState.modal?.kind === "delete") {
      void codexPlusSshOpenDeleteModal(codexPlusSshState.modal.hostIds, !!target.checked);
      return true;
    }
    const batchCheck = target?.getAttribute?.("data-codex-ssh-batch-check");
    if (batchCheck) {
      if (target.checked) codexPlusSshState.selectedBatchIds.add(batchCheck);
      else codexPlusSshState.selectedBatchIds.delete(batchCheck);
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    const skillCheck = target?.getAttribute?.("data-codex-ssh-skill-check");
    if (skillCheck) {
      const entry = codexPlusSshState.skillsByHost.get(codexPlusSshState.selectedHostId);
      if (entry) {
        if (target.checked) entry.selected.add(skillCheck);
        else entry.selected.delete(skillCheck);
        refreshCodexPlusRemoteConnectionsView();
      }
      return true;
    }
    const batchSkillCheck = target?.getAttribute?.("data-codex-ssh-batch-skill-check");
    if (batchSkillCheck && codexPlusSshState.modal?.kind === "batchSkill") {
      if (target.checked) codexPlusSshState.modal.selected.add(batchSkillCheck);
      else codexPlusSshState.modal.selected.delete(batchSkillCheck);
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    return false;
  }

  function handleCodexPlusRemoteConnectionsClick(target) {
    const ctxBtn = target?.closest?.("[data-codex-ssh-ctx-action]");
    if (ctxBtn) {
      const action = ctxBtn.getAttribute("data-codex-ssh-ctx-action");
      const hostId = ctxBtn.getAttribute("data-codex-ssh-ctx-host") || "";
      const host = (codexPlusSshState.hosts || []).find((h) => h.hostId === hostId);
      codexPlusSshState.contextMenu = null;
      if (!host) {
        refreshCodexPlusRemoteConnectionsView();
        return true;
      }
      if (action === "rename") codexPlusSshOpenRenameModal(host);
      else if (action === "edit") codexPlusSshOpenUpsertModal(host);
      else if (action === "connect") void codexPlusSshConnectNow(hostId);
      else if (action === "toggleAuto") void codexPlusSshToggleAutoConnect(hostId);
      else if (action === "probe") void codexPlusSshProbeIds([hostId]);
      else if (action === "diagnose") {
        codexPlusSshState.selectedHostId = hostId;
        codexPlusSshState.detailTab = "diagnose";
        refreshCodexPlusRemoteConnectionsView({ resetDetailScroll: true });
        if (!codexPlusSshState.diagByHost.has(hostId)) void codexPlusSshRunDiagnose(hostId);
      } else if (action === "copy") {
        codexPlusSshCopyText(host.sshCommand, "已复制命令到剪贴板");
        refreshCodexPlusRemoteConnectionsView();
      } else if (action === "terminal") {
        void codexPlusSshOpenTerminal(hostId);
        refreshCodexPlusRemoteConnectionsView();
      } else if (action === "toggleHidden") void codexPlusSshToggleHidden(host);
      else if (action === "delete") void codexPlusSshOpenDeleteModal([hostId]);
      return true;
    }
    if (codexPlusSshState.contextMenu && !target?.closest?.("[data-codex-ssh-context-menu]")) {
      codexPlusSshState.contextMenu = null;
      refreshCodexPlusRemoteConnectionsView();
    }
    if (target?.closest?.("[data-codex-ssh-rename-submit]")) {
      void codexPlusSshSubmitRename();
      return true;
    }
    const limitBtn = target?.closest?.("[data-codex-ssh-guard-limit]");
    if (limitBtn) {
      const next = Number(limitBtn.getAttribute("data-codex-ssh-guard-limit"));
      if (Number.isInteger(next) && next >= 1 && next <= 20) {
        void setBackendSetting("sshConnectionGuardMaxFailures", next).then(() => {
          codexPlusSshToast(`已将连接守护阈值设为连续失败 ${next} 次`);
          refreshCodexPlusRemoteConnectionsView();
        }).catch(() => {
          codexPlusSshToast("保存连接守护阈值失败");
          refreshCodexPlusRemoteConnectionsView();
        });
      }
      return true;
    }
    if (target?.matches?.("[data-codex-ssh-modal-close-backdrop]") || target?.closest?.("[data-codex-ssh-modal-close]")) {
      const modal = codexPlusSshState.modal;
      if (!modal?.busy) closeCodexPlusRemoteConnectionsModal();
      return true;
    }
    if (target?.matches?.("[data-codex-plus-ssh-modal]")) {
      // 添加/编辑/重命名表单固定展示，点空白遮罩不误关、也不穿透到下层。
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-refresh]")) {
      void codexPlusSshLoadAll();
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-toggle-batch]")) {
      codexPlusSshState.batchMode = !codexPlusSshState.batchMode;
      if (!codexPlusSshState.batchMode) codexPlusSshState.selectedBatchIds.clear();
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-open-add]")) {
      codexPlusSshOpenUpsertModal(null);
      return true;
    }
    const editBtn = target?.closest?.("[data-codex-ssh-open-edit]");
    if (editBtn) {
      const host = (codexPlusSshState.hosts || []).find((h) => h.hostId === editBtn.getAttribute("data-codex-ssh-open-edit"));
      if (host) codexPlusSshOpenUpsertModal(host);
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-upsert-submit]")) {
      void codexPlusSshSubmitUpsert();
      return true;
    }
    const filterBtn = target?.closest?.("[data-codex-ssh-filter]");
    if (filterBtn) {
      codexPlusSshState.filter = filterBtn.getAttribute("data-codex-ssh-filter") || "all";
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-check]")) {
      return true;
    }
    const hostCard = target?.closest?.("[data-codex-ssh-select-host]");
    if (hostCard) {
      const id = hostCard.getAttribute("data-codex-ssh-select-host");
      if (id && id !== codexPlusSshState.selectedHostId) {
        codexPlusSshState.selectedHostId = id;
        refreshCodexPlusRemoteConnectionsView({ resetDetailScroll: true });
        if (codexPlusSshState.detailTab === "skills" && !codexPlusSshState.skillsByHost.has(id)) {
          void codexPlusSshCompareSkills(id);
        }
      }
      return true;
    }
    const tabBtn = target?.closest?.("[data-codex-ssh-tab]");
    if (tabBtn) {
      const tab = tabBtn.getAttribute("data-codex-ssh-tab") || "overview";
      codexPlusSshState.detailTab = tab;
      refreshCodexPlusRemoteConnectionsView();
      const id = codexPlusSshState.selectedHostId;
      if (tab === "skills" && id && !codexPlusSshState.skillsByHost.has(id)) {
        void codexPlusSshCompareSkills(id);
      } else if (tab === "diagnose" && id && !codexPlusSshState.diagByHost.has(id)) {
        void codexPlusSshRunDiagnose(id);
      }
      return true;
    }
    const autoBtn = target?.closest?.("[data-codex-ssh-toggle-auto]");
    if (autoBtn) {
      if (!autoBtn.disabled) void codexPlusSshToggleAutoConnect(autoBtn.getAttribute("data-codex-ssh-toggle-auto"));
      return true;
    }
    const copyBtn = target?.closest?.("[data-codex-ssh-copy-text]");
    if (copyBtn) {
      codexPlusSshCopyText(copyBtn.getAttribute("data-codex-ssh-copy-text"), "已复制命令到剪贴板");
      return true;
    }
    const termBtn = target?.closest?.("[data-codex-ssh-open-term]");
    if (termBtn) {
      void codexPlusSshOpenTerminal(termBtn.getAttribute("data-codex-ssh-open-term"));
      return true;
    }
    const probeOne = target?.closest?.("[data-codex-ssh-probe-one]");
    if (probeOne) {
      void codexPlusSshProbeIds([probeOne.getAttribute("data-codex-ssh-probe-one")]);
      return true;
    }
    const hideBtn = target?.closest?.("[data-codex-ssh-toggle-hidden]");
    if (hideBtn) {
      const host = (codexPlusSshState.hosts || []).find((h) => h.hostId === hideBtn.getAttribute("data-codex-ssh-toggle-hidden"));
      if (host) void codexPlusSshToggleHidden(host);
      return true;
    }
    const delOne = target?.closest?.("[data-codex-ssh-delete-one]");
    if (delOne) {
      void codexPlusSshOpenDeleteModal([delOne.getAttribute("data-codex-ssh-delete-one")]);
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-delete-confirm]")) {
      void codexPlusSshConfirmDelete();
      return true;
    }
    const skillFilter = target?.closest?.("[data-codex-ssh-skill-filter]");
    if (skillFilter) {
      const entry = codexPlusSshState.skillsByHost.get(codexPlusSshState.selectedHostId);
      if (entry) {
        entry.filter = skillFilter.getAttribute("data-codex-ssh-skill-filter") || "all";
        refreshCodexPlusRemoteConnectionsView();
      }
      return true;
    }
    const skillReload = target?.closest?.("[data-codex-ssh-skill-reload]");
    if (skillReload) {
      void codexPlusSshCompareSkills(skillReload.getAttribute("data-codex-ssh-skill-reload"));
      return true;
    }
    const skillMissing = target?.closest?.("[data-codex-ssh-skill-select-missing]");
    if (skillMissing) {
      const id = skillMissing.getAttribute("data-codex-ssh-skill-select-missing");
      const entry = codexPlusSshState.skillsByHost.get(id);
      if (entry?.data?.skills) {
        entry.selected = new Set(entry.data.skills.filter((s) => s.status === "missing").map((s) => s.name));
        refreshCodexPlusRemoteConnectionsView();
      }
      return true;
    }
    const skillPush = target?.closest?.("[data-codex-ssh-skill-push]");
    if (skillPush) {
      const id = skillPush.getAttribute("data-codex-ssh-skill-push");
      const entry = codexPlusSshState.skillsByHost.get(id);
      const host = (codexPlusSshState.hosts || []).find((h) => h.hostId === id);
      if (entry?.selected?.size) {
        codexPlusSshState.modal = {
          kind: "confirmSkillPush",
          hostId: id,
          hostName: host?.displayName || host?.alias || id,
          names: [...entry.selected],
          busy: false,
        };
        refreshCodexPlusRemoteConnectionsView();
      }
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-skill-push-confirm]")) {
      if (codexPlusSshState.modal?.kind === "confirmSkillPush") {
        codexPlusSshState.modal.busy = true;
        void codexPlusSshPushSkills([codexPlusSshState.modal.hostId], codexPlusSshState.modal.names);
      }
      return true;
    }
    const diagBtn = target?.closest?.("[data-codex-ssh-run-diag]");
    if (diagBtn) {
      void codexPlusSshRunDiagnose(diagBtn.getAttribute("data-codex-ssh-run-diag"));
      return true;
    }
    const fixAllBtn = target?.closest?.("[data-codex-ssh-fix-all]");
    if (fixAllBtn) {
      if (!fixAllBtn.disabled) {
        void codexPlusSshRepairAll(fixAllBtn.getAttribute("data-codex-ssh-fix-all"));
      }
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-select-missing]")) {
      codexPlusSshState.selectedBatchIds = new Set(codexPlusSshFilteredHosts(codexPlusSshState.hosts || [])
        .filter((h) => h.status === "missingConfig").map((h) => h.hostId));
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-select-issues]")) {
      const all = codexPlusSshState.hosts || [];
      codexPlusSshFilteredHosts(all).filter((h) => h.status !== "online")
        .forEach((h) => codexPlusSshState.selectedBatchIds.add(h.hostId));
      refreshCodexPlusRemoteConnectionsView();
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-probe]")) {
      void codexPlusSshProbeIds([...codexPlusSshState.selectedBatchIds]);
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-skill]")) {
      void codexPlusSshOpenBatchSkillModal([...codexPlusSshState.selectedBatchIds]);
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-skill-submit]")) {
      if (codexPlusSshState.modal?.kind === "batchSkill") {
        void codexPlusSshPushSkills(codexPlusSshState.modal.hostIds, [...codexPlusSshState.modal.selected]);
      }
      return true;
    }
    if (target?.closest?.("[data-codex-ssh-batch-delete]")) {
      void codexPlusSshOpenDeleteModal([...codexPlusSshState.selectedBatchIds]);
      return true;
    }
    return false;
  }
  function installCodexPlusNavigationEntries() {
    if (installCodexPlusRailNavigation()) {
      detachCodexPlusSidebarNavigation();
      // 拓展入口跟着内置入口一起补。冷启动时内置入口常由启动补扫装上，那条路径
      // 不走完整 scan；拓展入口若只在 scan 里补，页面空闲时会一直缺失。
      // 内部靠 id 幂等，每轮调用不会重复插入。
      refreshCodexPlusRailNavigation();
      return;
    }
    removeCodexPlusRailNavigation();
    installCodexPlusSidebarNavigation();
    // 没有图标栏时拓展入口跟在侧栏的 codex-max 行后面，同样每轮补。
    refreshCodexPlusRailNavigation();
    // 等入口补齐再恢复选中态，避免扫描时把拓展页面当成设置页。
    const overlay = document.querySelector(`.${codexPlusPageClass}`);
    const pageId = overlay?.dataset.codexPlusExtensionPage;
    if (pageId) {
      if (!document.querySelector('[data-codex-plus-ext-rail-active="true"]')) setCodexPlusExtensionNavActive(pageId);
    } else {
      setCodexPlusSidebarNavActive(!!overlay);
    }
  }
  // 会话行与会话身份、原生 host 客户端、会话 ID 角标、后端桥接与滚动位置恢复。
  // 原先和插件市场补丁挤在同一个分片；插件解锁删除后只保留这些共用运行时。
  let cachedSessionRows = [];
  let cachedSessionRowsAt = 0;

  function sessionRows(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && now - cachedSessionRowsAt < 150) {
      cachedSessionRows = cachedSessionRows.filter((row) => row.isConnected);
      if (cachedSessionRows.length > 0) return cachedSessionRows;
    }

    cachedSessionRows = Array.from(document.querySelectorAll(selectors.sidebarThread));
    cachedSessionRowsAt = now;
    return cachedSessionRows;
  }

  function archivePageHintVisible() {
    if (window.location.href.includes("archive")) return true;
    if (document.querySelector('[data-codex-archive-page-row="true"], [data-codex-archive-delete-all]')) return true;
    const archiveNav = document.querySelector(selectors.archiveNav);
    if (archiveNav?.className?.includes?.("bg-token-list-hover-background")) return true;
    return !!Array.from(document.querySelectorAll("h1, h2, h3")).find((element) => (element.textContent || "").trim() === "已归档对话");
  }

  function archiveRowFromUnarchiveButton(button) {
    return button.closest('[data-codex-archive-page-row="true"]')
      || button.closest('[role="listitem"], [role="row"]')
      || button.closest(".flex.w-full.items-center.justify-between")
      || button.parentElement;
  }

  function archivedPageRows() {
    if (!archivePageHintVisible()) return [];
    const rows = Array.from(document.querySelectorAll("button")).filter((button) => (button.textContent || "").trim() === "取消归档").map(archiveRowFromUnarchiveButton).filter(Boolean);
    rows.forEach((row) => {
      row.dataset.codexArchivePageRow = "true";
      row.setAttribute("data-codex-archive-page-row", "true");
    });
    return rows;
  }

  function isClientNewThreadId(value) {
    return /^(?:local:)?client-new-thread:/i.test(String(value || "").trim());
  }

  function normalizedCodexThreadUuid(value) {
    const id = String(value || "").trim().replace(/^local:/i, "");
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : "";
  }

  // 26.1215 的行组件在约 20 层包装之上。第 16 层起只认明确绑定的行，遇到列表即停。
  const sidebarRowFiberMaxDepth = 36;

  function isSidebarListContainerProps(props) {
    return props && typeof props === "object" && ("data-sidebar-archive-list" in props
      || "data-sidebar-nav-list" in props || "archiveListId" in props || "orderedItemIds" in props
      || "displayedRecentKeys" in props || "conversationByKey" in props || Array.isArray(props.keys));
  }

  function sidebarRowBinding(props, rawId) {
    let matched = false;
    for (const key of [props.dataAttributes?.["data-app-action-sidebar-thread-id"], props.sidebarThreadKey, props.threadKey, props.entry?.key]) {
      if (typeof key !== "string" || !key.trim()) continue;
      if (key.trim() !== rawId) return "mismatch";
      matched = true;
    }
    return matched ? "matched" : "unscoped";
  }

  function sidebarRowRecords(row, rawId) {
    const records = [];
    const temporary = isClientNewThreadId(rawId);
    const fiberKey = Object.getOwnPropertyNames(row).find((key) => key.startsWith("__reactFiber$"));
    let fiber = fiberKey ? row[fiberKey] : null;
    for (let depth = 0; fiber && depth < sidebarRowFiberMaxDepth; depth += 1, fiber = fiber.return) {
      const { pendingProps, memoizedProps } = fiber;
      if (isSidebarListContainerProps(memoizedProps) || isSidebarListContainerProps(pendingProps)) break;
      for (const parent of pendingProps === memoizedProps ? [pendingProps] : [pendingProps, memoizedProps]) {
        if (!parent || typeof parent !== "object") continue;
        let bound = false;
        for (const props of [parent, parent.children?.props]) {
          if (!props || typeof props !== "object" || isSidebarListContainerProps(props)) continue;
          const binding = sidebarRowBinding(props, rawId);
          if (binding === "mismatch") return temporary ? null : records;
          if (temporary && (props.pending || props.task?.clientThreadId
              || (props.entry?.pendingThreadStart && !props.entry.conversationId))) return null;
          bound ||= binding === "matched";
          if (depth < 16 || bound) records.push(props);
        }
      }
    }
    return records;
  }

  function reactConversationIdFromRow(row, rawId, records, canonicalHrefId) {
    // 正式链接已出现时不能再关闭草稿；React 尚未就绪时只返回链接编号，不授予删除所需的主机归属。
    if (!records) return canonicalHrefId;
    const candidates = new Map();
    const add = (value) => {
      const id = normalizedCodexThreadUuid(value);
      if (id && !candidates.has(id.toLowerCase())) candidates.set(id.toLowerCase(), id);
    };
    // 正式行有时仍用 client-new-thread:<clientUuid>；绝不把 clientUuid 当成正式编号。
    add(row.getAttribute("data-sidebar-archive-thread-id"));
    add(canonicalHrefId);
    for (const props of records) {
      add(props.conversationId);
      add(props.dataAttributes?.["data-sidebar-archive-thread-id"]);
      add(props.entry?.conversationId);
      if (typeof props.href === "string" && sidebarRowBinding(props, rawId) === "matched") {
        if (/(?:^|[=/])(?:local:)?client-new-thread:/i.test(props.href)) return "";
        add(props.href.match(/\/([0-9a-f-]{36})(?:[/?#]|$)/i)?.[1]);
      }
    }
    if (candidates.size !== 1) return "";
    const id = candidates.values().next().value;
    return rawId.toLowerCase().endsWith(`:${id.toLowerCase()}`) ? "" : id;
  }

  function sessionRefFromRow(row) {
    const href = row.getAttribute("href") || row.querySelector("a")?.getAttribute("href") || "";
    const idMatch = href.match(/(?:session|conversation|thread)[=/:-]([A-Za-z0-9_.-]+)/i) || href.match(/([A-Za-z0-9_-]{8,})$/);
    const codexThreadId = row.getAttribute("data-app-action-sidebar-thread-id") || "";
    const scopedThread = codexThreadId.match(/^(.+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    const fallbackId = row.getAttribute("data-session-id") || row.getAttribute("data-testid") || "";
    const placeholderThreadId = isClientNewThreadId(codexThreadId);
    const hrefId = idMatch && idMatch[1];
    const canonicalHrefId = normalizedCodexThreadUuid(hrefId);
    const hrefIsTemporary = isClientNewThreadId(href)
      || isClientNewThreadId(hrefId)
      || /(?:^|[=/])(?:local:)?client-new-thread:/i.test(href);
    const records = sidebarRowRecords(row, codexThreadId);
    const sessionId = placeholderThreadId
      ? (hrefIsTemporary ? "" : reactConversationIdFromRow(row, codexThreadId, records, canonicalHrefId))
      : normalizedCodexThreadUuid(codexThreadId)
        || (scopedThread ? scopedThread[2] : "")
        || canonicalHrefId
        || codexThreadId
        || hrefId
        || fallbackId;
    const titleNode = row.querySelector(`${selectors.threadTitle}, .truncate.select-none, .truncate.text-base`);
    const rawTitle = (titleNode?.textContent || (titleNode ? "" : (row.textContent || "Untitled session")));
    const title = (titleNode ? rawTitle : rawTitle.replace(/\s*(导出|删除|移动|移出项目)(\s*(导出|删除|移动|移出项目))*$/g, "")).trim().slice(0, 160);
    const host = sessionId ? sessionHostEvidenceFromRow(row, sessionId, records).hostId : null;
    return { session_id: sessionId, title, host_id: host };
  }

  function sessionHostEvidenceFromRow(row, sessionId, records = sidebarRowRecords(row, row.getAttribute("data-app-action-sidebar-thread-id"))) {
    const hosts = new Set();
    let matchingMetadata = 0;
    let identityConflict = !records;
    const add = (value) => {
      if (typeof value === "string" && value.trim()) hosts.add(value.trim());
    };
    const identity = (value) => {
      if (typeof value !== "string" || !value.trim() || isClientNewThreadId(value)) return null;
      const raw = value.trim();
      const scoped = raw.match(/^(.+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
      const id = normalizedCodexThreadUuid(raw) || scoped?.[2];
      return id ? { id: id.toLowerCase(), host: scoped?.[1] } : raw === sessionId ? { id: raw, host: null } : null;
    };
    const canonicalWanted = normalizedCodexThreadUuid(sessionId);
    const wanted = canonicalWanted ? canonicalWanted.toLowerCase() : sessionId || "";
    const identities = (record) => [record?.conversationId, record?.threadId, record?.id,
      record?.dataAttributes?.["data-sidebar-archive-thread-id"]].map(identity).filter(Boolean);
    const collect = (record) => {
      if (!record || typeof record !== "object") return;
      const ownIds = identities(record);
      const matched = ownIds.some((candidate) => candidate.id === wanted);
      const nested = [record.threadSummary, record.thread, record.target, record.entry].filter((value) => value && typeof value === "object");
      const allIds = [...ownIds, ...nested.flatMap(identities)];
      if (allIds.some((candidate) => candidate.id === wanted) && allIds.some((candidate) => candidate.id !== wanted)) {
        identityConflict = true;
        return;
      }
      if (matched) {
        matchingMetadata += 1;
        add(record.hostId);
        add(record.dataAttributes?.["data-app-action-sidebar-thread-host-id"]);
        ownIds.forEach((candidate) => add(candidate.host));
        // 26.930 原生 sidebar 行的 {conversationId,hostId,threadSummary}：
        // hostId ?? threadSummary?.hostId。summary 没有自己的 id 时仍属于这条会话。
        if (record.threadSummary && !["conversationId", "threadId", "id"].some((key) => typeof record.threadSummary[key] === "string" && record.threadSummary[key].trim())) add(record.threadSummary.hostId);
      }
      for (const child of nested) {
        const childIds = identities(child);
        if (!childIds.some((candidate) => candidate.id === wanted)) continue;
        matchingMetadata += 1;
        add(child.hostId);
        childIds.forEach((candidate) => add(candidate.host));
      }
    };
    const nativeHost = row.getAttribute("data-app-action-sidebar-thread-host-id");
    add(nativeHost);
    const rawId = row.getAttribute("data-app-action-sidebar-thread-id");
    const rowIdentity = identity(rawId);
    // 新版 Codex 的行 id 是「类型:编号」，远端对话也写成 local:<uuid>；原生给了主机属性时，local 前缀不说明归属。
    const rowHost = rowIdentity?.host;
    if (rowIdentity?.id === wanted && !(nativeHost?.trim() && rowHost === "local")) add(rowHost);
    // 只接受同一条会话的成对身份。原生 locator 为 {hostId,threadId}，
    // sidebarThreadRow 为 {hostId,id}；bare UUID 或不相关祖先的 hostId 都不说明归属。
    for (const props of records || []) collect(props);
    if (isClientNewThreadId(rawId)) {
      // React 复用行时属性可能先被清空，旧组件还留着上一条会话；等两边一致后再允许删除。
      const archive = row.getAttribute("data-sidebar-archive-thread-id");
      if (archive && !matchingMetadata) identityConflict = true;
      for (const props of records || []) {
        const attrs = props.dataAttributes;
        if ((attrs?.["data-app-action-sidebar-thread-host-id"] && !nativeHost?.trim())
            || (attrs?.["data-sidebar-archive-thread-id"] && !archive)) identityConflict = true;
      }
    }
    const conflict = identityConflict || hosts.size > 1;
    return {
      hostId: !conflict && hosts.size === 1 ? [...hosts][0] : null,
      reason: conflict ? "conflicting" : hosts.size === 1 ? "resolved" : "unknown",
      hostCount: hosts.size,
      matchingMetadata,
    };
  }

  if (window.__CODEX_PLUS_TEST_SESSION_REF__) {
    window.__codexPlusSessionRefTest = {
      fromRow: sessionRefFromRow,
    };
  }

  // 注册数据跨重注入保留；只存弱引用，不缓存会重建的 sidebar DOM。
  const codexNativeHostClients = window.__codexPlusNativeHostClients instanceof Map
    ? window.__codexPlusNativeHostClients
    : (window.__codexPlusNativeHostClients = new Map());
  const codexNativeHostClientLimit = 32;

  function bindNativeHostClient(hostId, client, getterBound = false) {
    if (typeof hostId !== "string" || !hostId.trim() || !client || typeof client.sendRequest !== "function") return false;
    hostId = hostId.trim();
    if (typeof client.hostId === "string" && client.hostId !== hostId) return false;
    if (!getterBound && client.hostId !== hostId) return false;
    codexNativeHostClients.delete(hostId);
    codexNativeHostClients.set(hostId, {
      hostId, getterBound,
      ref: typeof WeakRef === "function" ? new WeakRef(client) : { deref: () => client },
    });
    while (codexNativeHostClients.size > codexNativeHostClientLimit) {
      codexNativeHostClients.delete(codexNativeHostClients.keys().next().value);
    }
    return true;
  }

  function registerNativeHostClient(client) {
    try {
      // 已安装客户端的 RequestClient 构造器把 hostId 绑定到 dispatcher。
      // 普通 HTTP/IPC duck-type sendRequest 对象不能充当这个删除客户端。
      if (!Function.prototype.toString.call(client?.constructor).includes(codexAppServerClientCaptureMarker)) return false;
      return bindNativeHostClient(client.hostId, client);
    } catch { return false; }
  }

  function nativeHostClient(hostId) {
    const entry = codexNativeHostClients.get(hostId);
    const client = entry?.ref?.deref();
    // AppScope 的 forHost RPC proxy 每次操作现取，避免跨账号/树重建复用旧 scope。
    if (entry?.getterBound) return null;
    if (!client || client.disposed === true || (typeof client.hostId === "string" && client.hostId !== hostId)
        || (!entry.getterBound && client.hostId !== hostId)) {
      codexNativeHostClients.delete(hostId);
      return null;
    }
    return client;
  }

  async function discoverNativeHostClient(ref) {
    // 原生 DeleteThreadDialog 的实装：getter(scope, hostId).sendRequest("thread/delete", {threadId})。
    // getter 读取 AppScope 的 manager RPC，再 forHost(hostId)。只接受这个已验证的签名。
    try {
      const scoped = codexScopedRequestClient((await codexLoadedRequestModules()).clients, ref.host_id);
      if (scoped) return scoped;
    } catch { /* 旧版仍可从 app-shared 获取当前主机的客户端 */ }
    const module = await loadOptionalCodexAppModule("app-shared-");
    const values = Object.values(module || {});
    const getters = values.filter((value) => {
      if (typeof value !== "function") return false;
      const source = Function.prototype.toString.call(value);
      return source.includes("AppServerManager RPC is not connected") && /\.forHost\(/.test(source);
    });
    if (!getters.length) return null;
    for (const row of sessionRows(true)) {
      const rowRef = sessionRefFromRow(row);
      if (rowRef.session_id !== ref.session_id || rowRef.host_id !== ref.host_id) continue;
      const fiberKey = Object.getOwnPropertyNames(row).find((key) => key.startsWith("__reactFiber$"));
      let fiber = fiberKey ? row[fiberKey] : null;
      for (let depth = 0; fiber && depth < sidebarRowFiberMaxDepth; depth += 1, fiber = fiber.return) {
        if (isSidebarListContainerProps(fiber.memoizedProps) || isSidebarListContainerProps(fiber.pendingProps)) break;
        let hook = fiber.memoizedState;
        for (let index = 0; hook && index < 64; index += 1, hook = hook.next) {
          const scope = Array.isArray(hook.memoizedState) ? hook.memoizedState[0] : hook.memoizedState?.current;
          if (!scope || typeof scope.get !== "function" || !values.includes(scope.scope)) continue;
          for (const getter of getters) {
            try {
              const client = getter(scope, ref.host_id);
              if (bindNativeHostClient(ref.host_id, client, true)) return client;
            } catch {}
          }
        }
      }
    }
    return null;
  }

  function deletePayloadHost(payload) {
    if (!payload || typeof payload !== "object") return null;
    const parse = (value) => typeof value === "string" && value.trim() ? value.trim() : null;
    const snake = parse(payload?.host_id);
    const camel = parse(payload?.hostId);
    if (payload && "host_id" in payload && "hostId" in payload && snake !== camel) return null;
    return snake || camel;
  }

  async function deleteRemoteSession(ref) {
    const failed = (message) => ({ status: "failed", session_id: ref.session_id, message, undo_token: null, backup_path: null });
    if (!ref.host_id || ref.host_id === "local" || !normalizedCodexThreadUuid(ref.session_id)) {
      return failed("无法安全确定远端会话归属，未进行本地删除");
    }
    // 旧代理可能忽略 timeoutMs。客户端查找和请求共用上限，查找超时后不再发出删除。
    const timeoutMs = 30000;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("native deletion timeout")), timeoutMs);
    });
    try {
      const client = await Promise.race([discoverNativeHostClient(ref).catch(() => null), timeout])
        || nativeHostClient(ref.host_id);
      if (!client) return failed("当前未找到对应主机的原生删除客户端；请使用 Codex 原生删除，未进行本地回退");
      const result = await Promise.race([
        client.sendRequest("thread/delete", { threadId: ref.session_id }, { timeoutMs }), timeout,
      ]);
      if (result == null || result.error || result.timeout || result.status === "failed") throw new Error("native deletion failed");
      // 原生 thread/deleted 通知由同 host manager 清理缓存；这里不碰本地库或伪造 undo。
      return { status: "server_deleted", session_id: ref.session_id, message: "远端任务及子任务已永久删除，无法撤销", undo_token: null, backup_path: null };
    } catch {
      return failed("远端删除结果未确认，未进行本地回退；请先刷新远端状态再决定是否重试");
    } finally {
      clearTimeout(timer);
    }
  }

  if (window.__CODEX_PLUS_TEST_SESSION_REF__) {
    Object.assign(window.__codexPlusSessionRefTest, {
      registerNativeHostClient, deleteRemoteSession, deletePayloadHost,
    });
  }

  function codexPlusDiagnosticPayload(event, detail) {
    return {
      event,
      detail: detail || {},
      helperBase,
      hasBridge: !!window.__codexSessionDeleteBridge,
      location: window.location?.href || "",
      userAgent: navigator.userAgent || "",
      timestamp: new Date().toISOString(),
    };
  }

  async function sendCodexPlusDiagnostic(event, detail) {
    const payload = codexPlusDiagnosticPayload(event, detail);
    if (window.__CODEX_PLUS_TEST_SERVICE_TIER__) {
      window.__codexPlusServiceTierTestDiagnostics = window.__codexPlusServiceTierTestDiagnostics || [];
      window.__codexPlusServiceTierTestDiagnostics.push(payload);
      return;
    }
    if (window.__codexSessionDeleteBridge) {
      try {
        const response = await window.__codexSessionDeleteBridge("/diagnostics/log", payload);
        if (response?.status === "ok") return;
      } catch (_) {}
    }
    const body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([body], { type: "application/json" });
        if (navigator.sendBeacon(`${helperBase}/diagnostics/log`, blob)) return;
      }
    } catch (_) {}
    fetch(`${helperBase}/diagnostics/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  sendCodexPlusDiagnostic("script_loaded", {
    version: codexPlusVersion,
    build: codexPlusBuild,
  });

  function locationThreadId() {
    const source = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const match = source.match(/(?:session|conversation|thread)(?:\/|=|:|-)([A-Za-z0-9_.-]+)/i)
      || source.match(/\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:[/?#]|$)/)
      || source.match(/\/([A-Za-z0-9_-]{24,})(?:[/?#]|$)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  function validThreadScrollSessionKey(sessionId) {
    const key = sessionKey(sessionId);
    if (!key || key === "__proto__" || key === "prototype" || key === "constructor") return "";
    return /^[A-Za-z0-9_.-]{8,128}$/.test(key) ? key : "";
  }

  function currentSessionRef() {
    const rows = sessionRows();
    const route = locationThreadId();
    const id = normalizedCodexThreadUuid(route) || route;
    for (const row of rows) {
      const active = row.getAttribute("data-app-action-sidebar-thread-active");
      if (active === "false") continue;
      if (!id && active !== "true" && !["page", "true"].includes(row.getAttribute("aria-current"))) continue;
      // 临时行可能已关联正式会话，只有明确的正式编号不匹配时才能提前排除。
      if (id) {
        const own = normalizedCodexThreadUuid(row.getAttribute("data-app-action-sidebar-thread-id"));
        if (own && own !== id) continue;
      }
      const ref = sessionRefFromRow(row);
      if (ref.session_id && isCurrentSessionRow(row, ref)) return ref;
    }
    return { session_id: route, title: "" };
  }

  async function postJson(path, payload) {
    if (path === "/delete") {
      const hostId = deletePayloadHost(payload);
      if (!hostId) return { status: "failed", message: "无法确定会话主机归属，未删除", session_id: payload?.session_id || "" };
      if (hostId !== "local") return deleteRemoteSession({ ...payload, host_id: hostId });
    }
    async function fetchBackendStatusFromHelper(path, payload) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timeoutId = setTimeout(() => controller?.abort(), 2000);
      try {
        const response = await fetch(`${helperBase}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload || {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
        return await response.json();
      } catch (error) {
        return {
          status: "failed",
          message: error?.name === "AbortError" ? "后端检查超时" : "未连接",
          timeout: error?.name === "AbortError",
        };
      } finally {
        clearTimeout(timeoutId);
      }
    }
    const bridge = typeof codexMaxHostBridge === "function" ? codexMaxHostBridge : window.__codexSessionDeleteBridge;
    if (!bridge) {
      recordCodexPlusBridgeFailure();
      if (path === "/backend/status") {
        return await fetchBackendStatusFromHelper(path, payload);
      }
      sendCodexPlusDiagnostic("bridge_missing_for_route", { path });
      return { status: "failed", message: "桥接不可用，请重启启动器" };
    }
    function bridgeWithBackendTimeout(path, payload) {
      let request;
      try {
        request = bridge(path, payload);
      } catch (error) {
        recordCodexPlusBridgeFailure();
        return Promise.resolve({ status: "failed", message: error?.message || "未连接" });
      }
      return withBackendTimeout(request);
    }
    try {
      if (path === "/backend/status") {
        const result = await bridgeWithBackendTimeout(path, payload);
        if (result?.status === "ok") {
          recordCodexPlusBridgeSuccess();
          return result;
        }
        recordCodexPlusBridgeFailure();
        if (result?.timeout) {
          // 超时也要记 lastAttemptAt：15 秒内的尝试视为桥还活着，
          // 避免页面忙碌时被看门狗误判为桥已死而重复注入整份脚本（issue #2169 / #2274）。
          recordCodexPlusBridgeAttempt();
          sendCodexPlusDiagnostic("backend_bridge_timeout", { path });
        }
        const fallback = await fetchBackendStatusFromHelper(path, payload);
        if (fallback?.status === "ok") {
          sendCodexPlusDiagnostic("backend_status_bridge_failed_http_fallback_ok", {
            path,
            httpStatus: 200,
            responseStatus: fallback.status || "",
          });
          return fallback;
        }
        sendCodexPlusDiagnostic("backend_status_bridge_and_http_failed", {
          path,
          errorName: "",
          errorMessage: "",
        });
        return fallback;
      }
      const bridgeResult = await bridge(path, payload);
      recordCodexPlusBridgeSuccess();
      // 旧版删除拓展遇到失败只显示错误。多库部分成功时，宿主另给已完成部分的撤销入口。
      if (path === "/delete" && (bridgeResult?.status === "failed" || bridgeResult?.status === "partial")
          && bridgeResult.undo_token && bridgeResult.session_id === payload.session_id) {
        showToast("可以撤销本次已完成的本地删除", {
          undoToken: bridgeResult.undo_token, durationMs: 30000,
        });
      }
      return bridgeResult;
    } catch (error) {
      recordCodexPlusBridgeFailure();
      sendCodexPlusDiagnostic("bridge_call_failed", {
        path,
        errorName: error?.name || "",
        errorMessage: error?.message || String(error),
      });
      if (path === "/backend/status") {
        const fallback = await fetchBackendStatusFromHelper(path, payload);
        if (fallback?.status === "ok") {
          sendCodexPlusDiagnostic("backend_status_bridge_failed_http_fallback_ok", {
            path,
            httpStatus: 200,
            responseStatus: fallback.status || "",
          });
          return fallback;
        }
        sendCodexPlusDiagnostic("backend_status_bridge_and_http_failed", {
          path,
          errorName: error?.name || "",
          errorMessage: error?.message || String(error),
        });
        return fallback;
      }
      throw error;
    }
  }

  let codexStateApiPromise = null;
  let chatsSortInFlight = false;
  let chatsSortSignature = "";
  let chatsSortLastFetchAt = 0;

  function codexStateApiFromModule(module, assetPrefix = "") {
    if (assetPrefix.startsWith("vscode-api-")) {
      return typeof module?.n === "function" ? module.n : null;
    }
    if (assetPrefix.startsWith("app-initial-")) {
      return typeof module?.qut === "function" ? module.qut : null;
    }
    if (assetPrefix.startsWith("app-shared-")) {
      return codexStateCallByCapability(module);
    }
    return null;
  }

  // issue #2399：26.930 起 state API 随 AppServerRequestClient 一起搬进 app-shared-*，
  // 而这批产物每次构建都会重排压缩导出名（旧版是 qut），按字面量取必然落空。
  // 改成按能力找：函数源码里带 get-global-state / set-global-state 的就是它。
  function codexStateCallByCapability(module) {
    const values = module && typeof module === "object" ? Object.values(module) : [];
    return values.find((candidate) => {
      if (typeof candidate !== "function") return false;
      let source = "";
      try {
        source = String(candidate);
      } catch {
        return false;
      }
      return source.includes("get-global-state")
        && source.includes("set-global-state")
        && source.includes("params");
    }) || null;
  }

  async function codexStateApi() {
    codexStateApiPromise = codexStateApiPromise || (async () => {
      const errors = [];
      // 前三项是历史前缀（列表字面量本身是契约的一部分，不要改写）；
      // app-shared- 是 26.930+ 的新位置，靠内容识别，不依赖压缩导出名。
      for (const assetPrefix of [...["vscode-api-", "app-initial-"], "app-shared-"]) {
        try {
          const api = await loadCodexAppModule(assetPrefix);
          const call = codexStateApiFromModule(api, assetPrefix);
          if (typeof call === "function") return call;
          errors.push(`${assetPrefix}: state export unavailable`);
        } catch (error) {
          errors.push(`${assetPrefix}: ${error?.message || String(error)}`);
        }
      }
      throw new Error(`Codex 状态 API 不可用 (${errors.join("; ")})`);
    })();
    return await codexStateApiPromise;
  }

  async function codexStateCall(method, params) {
    const call = await codexStateApi();
    return await call(method, params);
  }

  // app-server 请求补丁、会话上下文与模型目录运行时。
  // 原先和「模型白名单解锁」同在一个分片；解锁删除后保留会话/拓展/服务层级都依赖的这部分。
  function dispatchCodexPlusMessage(dispatcher, type, payload) {
    const message = codexServiceTierRequestOverride({ ...(payload || {}), type });
    const nextType = message?.type || type;
    const { type: _type, ...nextPayload } = message || {};
    return dispatcher.__codexServiceTierOriginalDispatchMessage(nextType, nextPayload);
  }

  function uniqueValues(values) {
    return Array.from(new Set(values.filter((value) => typeof value === "string" && value.trim().length > 0)));
  }

  const previousCodexModelCatalogRuntime = window.__codexPlusModelCatalogRuntime;
  let codexModelCatalog = previousCodexModelCatalogRuntime?.catalog || { status: "loading", model: "", default_model: "", model_provider: "", codex_model_provider: "", provider_name: "", models: [], sources: [], responses_api: { status: "unknown", message: "" } };
  let codexModelCatalogLoadedAt = previousCodexModelCatalogRuntime?.loadedAt || 0;
  let codexModelCatalogPromise = null;
  let codexModelCatalogRevision = 0;
  // 仅交接数据与函数，不交接 DOM；旧闭包的迟到请求不能重新发布目录。
  const codexModelCatalogRuntime = {
    catalog: codexModelCatalog,
    loadedAt: codexModelCatalogLoadedAt,
    source: previousCodexModelCatalogRuntime?.source || "",
    settingsKey: previousCodexModelCatalogRuntime?.settingsKey || "",
    // 当前成功快照是在哪套供应商 / 目录指纹下读到的；判断不出归属时为空。
    catalogIdentity: previousCodexModelCatalogRuntime?.catalogIdentity || "",
    retryAt: previousCodexModelCatalogRuntime?.retryAt || 0,
    failure: previousCodexModelCatalogRuntime?.failure || null,
    refresh: () => loadCodexModelCatalog(true),
  };
  window.__codexPlusModelCatalogRuntime = codexModelCatalogRuntime;

  if (window.__CODEX_PLUS_TEST_SERVICE_TIER__) {
    window.__codexPlusServiceTierTest = {
      applyServiceTierOverride: (method, params, threadIdHint = "") => applyCodexServiceTierRequestOverride(method, params, threadIdHint),
      dispatchMessage: (dispatcher, type, payload) => dispatchCodexPlusMessage(dispatcher, type, payload),
      requestOverride: (message) => codexServiceTierRequestOverride(message),
      diagnostics: () => [...(window.__codexPlusServiceTierTestDiagnostics || [])],
      fastAvailability: (modelName = codexServiceTierCurrentModelName()) => codexServiceTierFastAvailability(modelName),
      modelDescriptor: (modelName) => codexPlusModelDescriptor(modelName),
      setModelCatalog: (catalog = {}) => {
        codexModelCatalog = {
          status: "ok",
          model: "",
          default_model: "",
          model_provider: "",
          codex_model_provider: "",
          provider_name: "",
          models: [],
          sources: [],
          responses_api: { status: "unknown", message: "" },
          ...catalog,
        };
        codexModelCatalogLoadedAt = Date.now();
        codexModelCatalogRuntime.catalog = codexModelCatalog;
        codexModelCatalogRuntime.loadedAt = codexModelCatalogLoadedAt;
        codexModelCatalogPromise = null;
      },
      loadModelCatalog: (force = false) => loadCodexModelCatalog(force),
      setBackendSettings: (settings = {}) => {
        codexPlusBackendSettings = { ...codexPlusBackendSettings, ...settings };
        codexPlusBackendSettingsLoaded = true;
      },
      settingStorageFromModule: codexSettingStorageFromModule,
      stateApiFromModule: codexStateApiFromModule,
      dispatcherFromModule: codexServiceTierDispatcherFromModule,
      patchAppServerClient: patchAppServerModelRequestClient,
      locateAppServerClientBreakpoint: locateCodexAppServerClientBreakpoint,
      installAppServerClientPrototypePatch: installCodexAppServerClientPrototypePatch,
      appServerClientPrototypeState: () => ({
        hasClass: typeof window.__codexPlusAppServerClientClass === "function",
        installed: window.__codexPlusAppServerClientPrototypePatchInstalled || null,
      }),
    };
    return;
  }

  // 模型目录只来自 Codex 自己的 config.toml：设置里不再有影响目录的供应商字段。
  function codexModelSettingsSource(_settings) {
    return "";
  }

  function codexModelSettingsKey(_settings) {
    return "";
  }

  function codexModelCatalogIdentity(settings) {
    return JSON.stringify([codexModelSettingsSource(settings), codexModelSettingsKey(settings)]);
  }

  function refreshCodexNativeModelQueries() {
    const client = typeof findCodexQueryClient === "function" ? findCodexQueryClient() : null;
    if (typeof client?.invalidateQueries !== "function") return;
    for (const query of client.getQueryCache?.()?.getAll?.() || []) {
      const key = query.queryKey;
      if (!Array.isArray(key) || !key.some((part) => typeof part === "string"
          && /^(models|model-list|list-models-for-host|available-models)$/u.test(part))) continue;
      if (!key.some((part) => part === "local" || part?.hostId === "local")) continue;
      try {
        Promise.resolve(client.invalidateQueries({ queryKey: key, exact: true }))
          .catch(() => {});
      }
      catch {}
    }
  }

  function scheduleCodexModelCatalogRetry() {
    const failure = codexModelCatalogRuntime.failure;
    if (!failure) return;
    const retryAt = codexModelCatalogRuntime.retryAt;
    window.setTimeout(() => {
      if (window.__codexPlusModelCatalogRuntime !== codexModelCatalogRuntime
          || codexModelCatalogRuntime.failure !== failure
          || codexModelCatalogRuntime.retryAt !== retryAt) return;
      if (Date.now() < retryAt) {
        scheduleCodexModelCatalogRetry();
        return;
      }
      void loadCodexModelCatalog();
    }, Math.max(0, retryAt - Date.now()));
  }

  scheduleCodexModelCatalogRetry();

  // timeoutMs 不传时按准备读取的默认 2 秒截止：模型列表、白名单解锁等读不到也能降级，桥接卡住时不能拖住原生请求。
  // 只有新建聊天读运行时上下文（读不到就开不了聊天，#3137）才显式放宽到 codexBridgePreparationReadTimeoutMs。
  async function loadCodexModelCatalog(force = false, timeoutMs) {
    if (window.__codexPlusModelCatalogRuntime !== codexModelCatalogRuntime) return codexModelCatalog;
    if (!force && codexModelCatalogPromise) return codexModelCatalogPromise;
    if (!force && Date.now() < codexModelCatalogRuntime.retryAt) return codexModelCatalogRuntime.failure || codexModelCatalog;
    if (!force && codexModelCatalogLoadedAt && Date.now() - codexModelCatalogLoadedAt < 10000) return codexModelCatalog;
    const revision = ++codexModelCatalogRevision;
    const current = () => revision === codexModelCatalogRevision
      && window.__codexPlusModelCatalogRuntime === codexModelCatalogRuntime;
    const latest = () => window.__codexPlusModelCatalogRuntime === codexModelCatalogRuntime
      ? codexModelCatalogPromise || codexModelCatalogRuntime.failure || codexModelCatalog
      : codexModelCatalog;
    let identity = "";
    if (codexPlusBackendSettingsLoaded) {
      codexModelCatalogRuntime.source = codexModelSettingsSource(codexPlusBackendSettings);
      codexModelCatalogRuntime.settingsKey = codexModelSettingsKey(codexPlusBackendSettings);
      identity = codexModelCatalogIdentity(codexPlusBackendSettings);
    }
    let failedCatalog = null;
    const request = readCodexAppServerPreparation("/codex-model-catalog", {}, timeoutMs)
      .then(async (result) => {
        if (!current()) return latest();
        const nextCatalog = result && typeof result === "object" ? result : { status: "failed", models: [] };
        if (!["ok", "not_applied", "not_configured"].includes(nextCatalog.status) || !Array.isArray(nextCatalog.models)) {
          failedCatalog = nextCatalog;
          throw new Error(nextCatalog.message || "Model catalog is temporarily unavailable");
        }
        if (!nextCatalog.models.length && nextCatalog.status === "not_configured") {
          try {
            const settingsResp = await readCodexAppServerPreparation("/settings/get", {}, timeoutMs);
            if (settingsResp && settingsResp.relayProfiles && Array.isArray(settingsResp.relayProfiles)) {
              const activeId = settingsResp.activeRelayId || "";
              const profile = settingsResp.relayProfiles.find(p => p.id === activeId);
              if (profile && profile.modelList) {
                const extraModels = profile.modelList.split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
                if (extraModels.length > 0) {
                  nextCatalog.models = extraModels;
                  nextCatalog.default_model = nextCatalog.default_model || extraModels[0];
                  sendCodexPlusDiagnostic("model_catalog_fallback_applied", { count: extraModels.length });
                }
              }
            }
          } catch (fallbackError) {
            sendCodexPlusDiagnostic("model_catalog_fallback_error", { error: String(fallbackError?.message || fallbackError) });
          }
        }
        if (!current()) return latest();
        const previousCatalog = codexModelCatalog;
        const changed = JSON.stringify(previousCatalog) !== JSON.stringify(nextCatalog);
        codexModelCatalog = codexModelCatalogRuntime.catalog = nextCatalog;
        codexModelCatalogRuntime.catalogIdentity = identity;
        codexModelCatalogLoadedAt = codexModelCatalogRuntime.loadedAt = Date.now();
        codexModelCatalogRuntime.retryAt = 0;
        codexModelCatalogRuntime.failure = null;
        if (changed) {
          refreshCodexNativeModelQueries();
        }
        renderCodexPlusMenu();
        return codexModelCatalog;
      })
      .catch((error) => {
        if (!current()) return latest();
        const failure = { status: "failed", message: String(error?.message || error),
          model: typeof failedCatalog?.model === "string" ? failedCatalog.model : "",
          default_model: typeof failedCatalog?.default_model === "string" ? failedCatalog.default_model : "",
          models: [], sources: [] };
        if (!["ok", "not_applied"].includes(codexModelCatalog.status)) {
          codexModelCatalog = codexModelCatalogRuntime.catalog = failure;
        }
        codexModelCatalogLoadedAt = codexModelCatalogRuntime.loadedAt = 0;
        codexModelCatalogRuntime.retryAt = Date.now() + 10000;
        codexModelCatalogRuntime.failure = failure;
        scheduleCodexModelCatalogRetry();
        return failure;
      })
      .finally(() => {
        if (codexModelCatalogPromise === request) codexModelCatalogPromise = null;
      });
    codexModelCatalogPromise = request;
    return codexModelCatalogPromise;
  }

  function codexPlusModelMetadata(modelName) {
    const metadata = codexModelCatalog.modelMetadata || codexModelCatalog.model_metadata;
    const normalizedName = codexServiceTierModelFromValue(modelName);
    const exact = metadata && typeof metadata === "object" ? metadata[normalizedName] : null;
    const matchedKey = !exact && metadata && typeof metadata === "object"
      ? Object.keys(metadata).find((key) => key.toLowerCase() === normalizedName.toLowerCase())
      : null;
    const value = exact || (matchedKey ? metadata[matchedKey] : null);
    return value && typeof value === "object" ? value : null;
  }

  function modelReasoningEfforts(modelName) {
    const supported = codexPlusModelMetadata(modelName)?.supportedReasoningEfforts;
    if (Array.isArray(supported) && supported.length > 0) {
      // 目录声明存在三种形态：字符串数组（provider 配置）、Codex 原生 {effort} 对象
      // 与前端 {reasoningEffort} 对象。归一化后再消费，避免 {...entry} 把字符串展开
      // 成空对象、或 {effort} 条目因缺少 reasoningEffort 字段被界面过滤掉（#3210）。
      const efforts = supported.flatMap((entry) => {
        if (typeof entry === "string") return entry ? [{ reasoningEffort: entry }] : [];
        if (!entry || typeof entry !== "object") return [];
        const effort = typeof entry.reasoningEffort === "string" && entry.reasoningEffort
          ? entry.reasoningEffort
          : typeof entry.effort === "string" && entry.effort ? entry.effort : "";
        if (!effort) return [];
        const next = { ...entry, reasoningEffort: effort };
        delete next.effort;
        return [next];
      });
      if (!efforts.length) {
        return ["low", "medium", "high", "xhigh", "max", "ultra"].map((reasoningEffort) => ({ reasoningEffort, description: `${reasoningEffort} effort` }));
      }
      const hasMax = efforts.some((e) => e.reasoningEffort === "max");
      const hasUltra = efforts.some((e) => e.reasoningEffort === "ultra");
      if (!hasMax) efforts.push({ reasoningEffort: "max", description: "Maximum reasoning depth for the hardest problems" });
      if (!hasUltra) {
        // 名单里的模型确认支持 ultra。不要再把 deepseek 放进来：它的档位上限是 max，
        // 补出来的第四档会让「思考等级」列里只勾了 low/high/max 的模型在客户端多显示一档。
        const shouldAddUltra = /sol|terra|gpt-5\.6|gpt-5\.5|gpt-5\.4/i.test(String(modelName || ""));
        if (shouldAddUltra || efforts.length >= 4) efforts.push({ reasoningEffort: "ultra", description: "Maximum reasoning with automatic task delegation" });
      }
      return efforts;
    }
    return ["low", "medium", "high", "xhigh", "max", "ultra"].map((reasoningEffort) => ({ reasoningEffort, description: `${reasoningEffort} effort` }));
  }

  function codexPlusModelDescriptor(modelName) {
    const metadata = codexPlusModelMetadata(modelName);
    const modalities = codexPlusModelInputModalities(metadata);
    const original = codexPlusModelImageDetailOriginal(metadata);
    return {
      model: modelName,
      id: modelName,
      slug: modelName,
      name: modelName,
      displayName: metadata?.displayName || modelName,
      description: metadata?.description || codexModelCatalog.provider_name || codexModelCatalog.model_provider || modelName,
      hidden: metadata?.hidden === true,
      isDefault: false,
      defaultReasoningEffort: metadata?.defaultReasoningEffort || "medium",
      supportedReasoningEfforts: modelReasoningEfforts(modelName),
      ...codexPlusModelServiceTiers(metadata),
      // 图片输入能力只带目录/元数据里声明过的；没声明不写，不替未知模型宣称收图，
      // 与此前的原生行为一致。
      ...(modalities ? { inputModalities: modalities } : {}),
      ...(original !== null ? { supportsImageDetailOriginal: original } : {}),
    };
  }


  function codexPlusModelServiceTiers(metadata, descriptor) {
    if (!metadata) return {};
    const denyFast = metadata.prioritySupportOverride === false;
    const fields = {};
    // New-chat model queries use these descriptors before a thread exists.
    for (const [key, id] of [["serviceTiers", "priority"], ["additionalSpeedTiers", "fast"]]) {
      const declared = metadata[key];
      if (Array.isArray(declared) && declared.length) {
        fields[key] = structuredClone(declared);
      }
      if (denyFast) {
        const existing = fields[key] ?? descriptor?.[key];
        if (Array.isArray(existing)) {
          fields[key] = existing.filter((tier) => String(typeof tier === "string" ? tier : tier?.id || "").trim().toLowerCase() !== id);
        }
      }
    }
    return fields;
  }

  // 元数据里声明的输入模态（camelCase / snake_case 都认），没声明返回 null。
  function codexPlusModelInputModalities(metadata) {
    const declared = Array.isArray(metadata?.inputModalities) ? metadata.inputModalities
      : Array.isArray(metadata?.input_modalities) ? metadata.input_modalities : null;
    if (!declared) return null;
    return declared.filter((modality) => typeof modality === "string" && modality.trim())
      .map((modality) => modality.trim());
  }

  // 是否支持原图细节（`detail: "original"`），没声明返回 null。
  function codexPlusModelImageDetailOriginal(metadata) {
    if (typeof metadata?.supportsImageDetailOriginal === "boolean") return metadata.supportsImageDetailOriginal;
    if (typeof metadata?.supports_image_detail_original === "boolean") return metadata.supports_image_detail_original;
    return null;
  }

  if (!window.__codexPlusModelSelectionRefreshInstalled) {
    window.__codexPlusModelSelectionRefreshInstalled = true;
    window.addEventListener("click", (event) => {
      if (event.target?.closest?.('[data-model-picker-view] [role="menuitemradio"]')) {
        void window.__codexPlusModelCatalogRuntime.refresh();
      }
    }, true);
  }

  function appServerModelRequestMethod(method, params) {
    if (method === "send-cli-request-for-host" && params?.method) return appServerModelRequestMethod(String(params.method), params.params);
    if (method === "vscode://codex/list-plugins") return "list-plugins";
    if (method === "vscode://codex/plugin/install") return "install-plugin";
    if (method === "vscode://codex/plugin/uninstall") return "uninstall-plugin";
    if (method === "plugin/list") return "list-plugins";
    if (method === "plugin/install") return "install-plugin";
    if (method === "plugin/read") return "read-plugin";
    if (method === "plugin/installed") return "installed-plugins";
    // 新版 app-server 的服务端插件搜索（#2790）：插件页输入关键词后不再本地过滤 plugin/list。
    if (method === "plugin/search") return "search-plugins";
    if (method === "plugin/uninstall") return "uninstall-plugin";
    return String(method || "");
  }

  function codexThreadModelRequestState(method, params, result) {
    if (method === "send-cli-request-for-host" && params?.method) {
      return codexThreadModelRequestState(String(params.method), params.params, result);
    }
    const requestMethod = String(method || "");
    const threadId = String(
      params?.threadId
      || params?.conversationId
      || result?.thread?.id
      || result?.threadId
      || ""
    ).trim();
    const model = String(params?.collaborationMode?.settings?.model
      || params?.model || result?.model || result?.thread?.model || "").trim();
    return { requestMethod, threadId, model };
  }

  function patchAppServerModelRequestClient(client) {
    if (!client || typeof client.sendRequest !== "function") return false;
    registerNativeHostClient(client);
    try {
      if (!Object.isExtensible(client)) return false;
      for (const key of [
        "__codexPlusModelRequestPatch",
        "__codexPlusModelOriginalSendRequest",
        "__codexPlusThreadModels",
        "sendRequest",
      ]) {
        const descriptor = Object.getOwnPropertyDescriptor(client, key);
        if (descriptor && descriptor.writable === false && typeof descriptor.set !== "function") return false;
      }
    } catch {
      return false;
    }
    if (client.__codexPlusModelRequestPatch === codexAppServerModelRequestPatchVersion) return true;
    const originalSendRequest = (client.__codexPlusModelOriginalSendRequest || client.sendRequest).bind(client);
    client.__codexPlusModelOriginalSendRequest = originalSendRequest;
    client.__codexPlusThreadModels = client.__codexPlusThreadModels || new Map();
    client.sendRequest = async function codexPlusModelPatchedSendRequest(method, params, ...rest) {
      const result = await sendAppServerRequestThroughExchange(client, method, params,
        () => originalSendRequest(method, params, ...rest));
      const threadState = codexThreadModelRequestState(String(method || ""), params, result);
      if (threadState.threadId && threadState.model
          && ["thread/start", "thread/resume", "turn/start"].includes(threadState.requestMethod)) {
        client.__codexPlusThreadModels.set(threadState.threadId, threadState.model);
      }
      return result;
    };
    // #3036：只记录栈溢出，不改行为。
    if (typeof codexPlusTraceStackOverflow === "function") codexPlusTraceStackOverflow(client, "sendRequest", "client.sendRequest");
    client.__codexPlusModelRequestPatch = codexAppServerModelRequestPatchVersion;
    return true;
  }

  /**
   * `codex/exchange` 中间件链：包住一次发往 app-server 的请求。值是 `{ method, params, hostId, send }`，
   * 中间件用 `next({ ...exchange, send: 新的 send })` 在原请求前后做事（内置拓展「侧聊保存」就挂在这里），
   * 链尾调用最终的 send。没有中间件时直接发，不多一层 Promise。
   * 内核分片还没初始化（页面早期、只抽前面分片的测试）时读中间件表会落进暂时性死区，按没有中间件处理。
   */
  async function sendAppServerRequestThroughExchange(client, method, params, send) {
    let wanted = false;
    try {
      wanted = codexPlusExtensionInterceptors.has("codex/exchange");
    } catch {}
    if (!wanted) return send();
    const exchange = await codexPlusRunWaterfall("codex/exchange", { method, params, hostId: client.hostId, send });
    return typeof exchange?.send === "function" ? exchange.send() : send();
  }

  // issue #2177：Codex 26.908 把 AppServerRequestClient 类藏进模块闭包且不再导出，
  // 渲染层扫描在新版上永远 not_found，直接改写 dispatcher 又会撞上不可写的 RPC stub。
  // 改为两段式接管：这里先用纯文本定位算出 sendRequest 的断点坐标（按 UTF-16 计数，
  // 与 V8 断点坐标语义一致），launcher 侧 bridge.rs 再用 CDP Debugger 按坐标下条件断点，
  // 命中时把类构造器挂到 window.__codexPlusAppServerClientClass，随后对原型套用与
  // 实例版完全一致的请求补丁。断点条件 `!window.__codexPlusAppServerClientClass`
  // 保证页面重载后自动重新捕获，且每次页面生命周期内只暂停一次。
    function locateCodexAppServerClientBreakpoint(text) {
    if (typeof text !== "string" || !text) return null;
    const markerIdx = text.indexOf(codexAppServerClientCaptureMarker);
    if (markerIdx < 0) return null;
    const anchorIdx = text.lastIndexOf(codexAppServerClientCaptureAnchor, markerIdx);
    if (anchorIdx < 0 || markerIdx - anchorIdx > 220) return null;
    const braceIdx = text.indexOf("{", anchorIdx);
    if (braceIdx < 0) return null;
    let lineNumber = 0;
    let lastNewline = -1;
    for (let i = 0; i < braceIdx; i++) {
      if (text.charCodeAt(i) === 10) {
        lineNumber += 1;
        lastNewline = i;
      }
    }
    return { lineNumber, columnNumber: braceIdx - lastNewline - 1 };
  }

  // issue #2399：抓取目标不能再按 asset 文件名前缀写死。Codex 26.930 把
  // AppServerRequestClient 从 `app-initial-*.js` 搬到了 `app-shared-*.js`，
  // 按前缀找资产必然 anchor_missing，模型白名单解锁在整条 app-server 路径上失效。
  // 加一项前缀只治当前这一版，下次改名又会失灵，所以改成**按内容找类定义**：
  // 遍历已加载的 app asset，谁包含 marker 文本谁就是目标，两代产物都能覆盖。
  // 排序只做「可能的更靠前」的启发式，不影响正确性；命中全靠文本匹配。
  const codexAppServerClientBundleHints = ["app-shared-", "app-initial-", "app-main-", "chatg"];
  const codexAppServerClientAssetFetchLimit = 24;

  // 已经拉过全文、确认不含类定义的资产。重试时只看新出现的候选，
  // 不会因为多试几轮就把同一批大文件反复 fetch（#1960 / #2330 的教训）。
  const codexAppServerClientCheckedUrls = new Set();

  function codexAppServerClientAssetCandidateUrls() {
    const urls = codexAppAssetCandidateUrls().filter((url) => !codexAppServerClientCheckedUrls.has(url));
    const rank = (url) => {
      const name = (url.split("/").pop() || "").toLowerCase();
      const hint = codexAppServerClientBundleHints.findIndex((part) => name.includes(part));
      return hint < 0 ? codexAppServerClientBundleHints.length : hint;
    };
    // 按「像主 bundle」在前、体积（URL 长度做代理）大的在前排序，再截断。
    // 全量 fetch 所有 app asset 会重蹈 #1960 的覆辙，所以限制尝试数量。
    return urls
      .slice()
      .sort((left, right) => rank(left) - rank(right) || right.length - left.length)
      .slice(0, codexAppServerClientAssetFetchLimit);
  }

  // 返回 { url, location }；找不到返回 null。diagnostics 由调用方按命中/未命中归类。
  async function locateCodexAppServerClientInAssets() {
    const urls = codexAppServerClientAssetCandidateUrls();
    if (urls.length === 0) return { urls, hit: null };
    // 先走廉价的 asset loader（有 30s 失败冷却与重试上限），脚本里已经内联了
    // asset 名时能直接命中，省掉整轮 fetch；不可用就退回到全量文本匹配。
    const hinted = resolveCodexAppServerClientHintedUrl();
    const ordered = hinted && !codexAppServerClientCheckedUrls.has(hinted)
      ? [hinted, ...urls.filter((url) => url !== hinted)]
      : urls;
    for (const url of ordered) {
      try {
        const text = await fetch(url).then((response) => response.ok ? response.text() : "");
        if (!text) continue;
        const location = locateCodexAppServerClientBreakpoint(text);
        if (location) return { urls, hit: { url, location } };
        codexAppServerClientCheckedUrls.add(url);
      } catch {
        // 单个 asset 拉取失败不影响其余候选，继续下一个；没记成已检查，下一轮还会再试。
      }
    }
    return { urls, hit: null };
  }

  // 兼容旧路径：asset 名确实内联在入口脚本里时，用 loader 的缓存直接拿到 URL，
  // 不必为了它把所有 asset 拉一遍。找不到就返回空串，交给内容匹配兜底。
  function resolveCodexAppServerClientHintedUrl() {
    for (const prefix of codexAppServerClientBundleHints) {
      const url = codexAppAssetUrl(prefix);
      if (url) return url;
    }
    return "";
  }

  // 定位常常跑在类所在的资产「可见」之前：Codex 26.10xx 由 app-main 静态 import app-initial，
  // 开了 Fast 时 import map 又把它指向 Blob，资源记录里没有原 URL（缓冲区 250 条也早就满了），
  // 要等 Fast 模块执行完置上 __codexPlusNativeFastCompiled 才能拿到。之前首轮只看到 5 个候选、
  // 报 anchor_missing 后本页再也不试，launcher 等不到坐标就放弃捕获，依赖原型补丁的功能全部失效。
  // 所以未命中时按退避重试；总时长控制在 launcher 90s 的坐标等待窗口之内。
  const codexAppServerClientCaptureRetryDelaysMs = [1000, 2000, 4000, 8000, 15000, 15000, 15000];
  let codexAppServerClientCaptureStarted = false;
  let codexAppServerClientCaptureAttempts = 0;
  async function installCodexAppServerClientCapture() {
    if (codexAppServerClientCaptureStarted || window.__codexPlusAppServerClientCapture) return;
    codexAppServerClientCaptureStarted = true;
    codexAppServerClientCaptureAttempts += 1;
    try {
      if (typeof fetch !== "function") return;
      const { urls, hit } = await locateCodexAppServerClientInAssets();
      if (!hit) {
        const retryDelay = codexAppServerClientCaptureRetryDelaysMs[codexAppServerClientCaptureAttempts - 1];
        if (retryDelay !== undefined) {
          window.setTimeout(() => {
            codexAppServerClientCaptureStarted = false;
            void installCodexAppServerClientCapture().catch(() => {});
          }, retryDelay);
          return;
        }
        // 区分「一个候选资产都没有」和「有资产但没有类定义」：
        // 前者是页面还没加载完，后者才是 Codex 真的改了产物形状。
        sendCodexPlusDiagnostic("app_server_client_capture_locate_failed", {
          reason: urls.length === 0 && codexAppServerClientCheckedUrls.size === 0 ? "asset_url_missing" : "anchor_missing",
          candidateCount: urls.length,
          checkedCount: codexAppServerClientCheckedUrls.size,
          attempts: codexAppServerClientCaptureAttempts,
        });
        return;
      }
      const urlRegex = hit.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      window.__codexPlusAppServerClientCapture = { urlRegex, ...hit.location };
      sendCodexPlusDiagnostic("app_server_client_capture_located", {
        lineNumber: hit.location.lineNumber,
        columnNumber: hit.location.columnNumber,
        asset: (hit.url.split("/").pop() || "").split("?")[0],
        attempts: codexAppServerClientCaptureAttempts,
      });
    } catch (error) {
      codexAppServerClientCaptureStarted = false;
      sendCodexPlusDiagnostic("app_server_client_capture_locate_failed", {
        errorName: error?.name || "",
        errorMessage: error?.message || String(error),
      });
    }
  }

  function codexAppServerClientWanted() {
    return codexPlusNativeUsers.size > 0
      || (typeof codexPlusExtensionInterceptors !== "undefined" && codexPlusExtensionInterceptors.has("codex/exchange"))
      || (typeof codexPlusExtensionWantsRequestMiddleware === "function" && codexPlusExtensionWantsRequestMiddleware());
  }

  let codexReadOnlyClientPrototype = null;
  function installCodexAppServerClientPrototypePatch(klass = window.__codexPlusAppServerClientClass) {
    if (!klass || typeof klass !== "function" || !klass.prototype) return false;
    const proto = klass.prototype;
    if (proto === codexReadOnlyClientPrototype) return false;
    if (proto.__codexPlusModelRequestPatch === codexAppServerModelRequestPatchVersion) return true;
    if (!codexAppServerClientWanted()) return false;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(proto, "sendRequest");
      if (!descriptor?.writable || !Object.isExtensible(proto)
          || (typeof proto.createRequest === "function" && !Object.getOwnPropertyDescriptor(proto, "createRequest")?.writable)) {
        codexReadOnlyClientPrototype = proto;
        sendCodexPlusDiagnostic("app_server_client_prototype_patch_skipped", {});
        return false;
      }
    } catch {
      return false;
    }
    const originalSendRequest = proto.__codexPlusModelOriginalSendRequest || proto.sendRequest;
    proto.__codexPlusModelOriginalSendRequest = originalSendRequest;
    proto.__codexPlusThreadModels = proto.__codexPlusThreadModels || new Map();
    proto.sendRequest = async function codexPlusModelPatchedSendRequest(method, params, ...rest) {
      const client = this;
      registerNativeHostClient(client);
      // 拓展的 codex/request 中间件不在这里跑：新版 Codex 的部分请求（如 turn/start）绕过 sendRequest，
      // 直接 enqueueRequest → createRequest，所以统一挂在下面的 createRequest 上，每个请求只经过一次。
      const result = await sendAppServerRequestThroughExchange(client, method, params,
        () => originalSendRequest.call(client, method, params, ...rest));
      const threadState = codexThreadModelRequestState(String(method || ""), params, result);
      if (threadState.threadId && threadState.model
          && ["thread/start", "thread/resume", "turn/start"].includes(threadState.requestMethod)) {
        client.__codexPlusThreadModels.set(threadState.threadId, threadState.model);
      }
      return result;
    };
    // 所有请求最终都经 createRequest(method, params, options) 组装：拓展的 codex/request 中间件挂在这里。
    // createRequest 是同步的，与 codex/request 的契约一致（中间件同步返回，返回 Promise 视为出错并放行）。
    if (typeof proto.createRequest === "function") {
      const originalCreateRequest = proto.__codexPlusOriginalCreateRequest || proto.createRequest;
      proto.__codexPlusOriginalCreateRequest = originalCreateRequest;
      proto.createRequest = function codexPlusPatchedCreateRequest(method, params, ...rest) {
        let nextParams = params;
        if (typeof codexPlusExtensionWantsRequestMiddleware === "function" && codexPlusExtensionWantsRequestMiddleware()
            && typeof codexPlusApplyExtensionRequestMiddleware === "function") {
          nextParams = codexPlusApplyExtensionRequestMiddleware(String(method || ""), params);
        }
        return originalCreateRequest.call(this, method, nextParams, ...rest);
      };
    }
    // #3036：只记录栈溢出，不改行为。
    if (typeof codexPlusTraceStackOverflow === "function") codexPlusTraceStackOverflow(proto, "sendRequest", "prototype.sendRequest");
    proto.__codexPlusModelRequestPatch = codexAppServerModelRequestPatchVersion;
    window.__codexPlusAppServerClientPrototypePatchInstalled = codexAppServerModelRequestPatchVersion;
    sendCodexPlusDiagnostic("app_server_client_prototype_patch_installed", {});
    return true;
  }

  const appServerModelRequestPatchMaxMisses = 8;
  let appServerModelRequestPatchMissCount = 0;
  let appServerModelRequestPatchDisabled = false;
  let appServerModelRequestPatchPromise = null;

  function noteAppServerModelRequestPatchMiss(event, detail) {
    appServerModelRequestPatchMissCount += 1;
    // installAppServerModelRequestPatch() runs on every model-whitelist
    // refresh tick (~120ms). On Codex builds where the app-server module was
    // renamed/removed (e.g. 26.623+, issue #1324) this layer never succeeds
    // and would otherwise emit the same diagnostic on every tick forever.
    // Report the first miss so telemetry still captures the cause, then stay
    // quiet, and finally disable this layer once it is clearly unavailable.
    // This is a graceful fallback: the remaining whitelist layers (Statsig
    // config / React state / response JSON patch) keep injecting the custom
    // models on their own.
    if (appServerModelRequestPatchMissCount === 1) {
      sendCodexPlusDiagnostic(event, detail);
    }
    // issue #2256：按 maxMisses 熔断，避免每轮全量 rescan 全部 app assets。
    if (appServerModelRequestPatchMissCount >= appServerModelRequestPatchMaxMisses && !appServerModelRequestPatchDisabled) {
      appServerModelRequestPatchDisabled = true;
      sendCodexPlusDiagnostic("model_app_server_request_patch_skipped", {
        misses: appServerModelRequestPatchMissCount,
        lastEvent: event,
      });
    }
  }

  function installAppServerModelRequestPatch() {
    if (window.__codexPlusAppServerModelRequestPatchInstalled === codexAppServerModelRequestPatchVersion) return;
    if (appServerModelRequestPatchDisabled && (typeof codexRequestCacheReadyForProbe !== "function"
        || !codexRequestCacheReadyForProbe("client"))) return;
    if (appServerModelRequestPatchPromise) return;
    const patch = async () => {
      try {
        const { modules, candidates, sources, discovery } = await loadAppServerRequestCandidates(appServerModelRequestPatchDisabled);
        if (typeof codexPlusInjectionStillCurrent === "function" && !codexPlusInjectionStillCurrent()) return;
        if (modules.length === 0) {
          noteAppServerModelRequestPatchMiss("model_app_server_request_patch_skipped", {
            reason: "app_server_request_assets_missing",
          });
          return;
        }
        let patchedCount = 0;
        for (const candidate of candidates) {
          if (discovery === "signal-family") {
            // 新版的类没有单独导出。只包原型，不能再包实例，否则 exchange 会跑两次。
            const klass = Object.getPrototypeOf(candidate).constructor;
            if (installCodexAppServerClientPrototypePatch(klass)) {
              window.__codexPlusAppServerClientClass = klass;
              registerNativeHostClient(candidate);
              patchedCount += 1;
            }
          } else if (patchAppServerModelRequestClient(candidate)) patchedCount += 1;
        }
        if (patchedCount > 0) {
          appServerModelRequestPatchMissCount = 0;
          window.__codexPlusAppServerModelRequestPatchInstalled = codexAppServerModelRequestPatchVersion;
          sendCodexPlusDiagnostic("model_app_server_request_patch_installed", {
            moduleCount: modules.length,
            candidateCount: candidates.length,
            patchedCount,
            sources,
            discovery,
          });
        } else {
          noteAppServerModelRequestPatchMiss("model_app_server_request_patch_not_found", {
            moduleCount: modules.length,
            candidateCount: candidates.length,
            sources,
            discovery,
          });
        }
      } catch (error) {
        noteAppServerModelRequestPatchMiss("model_app_server_request_patch_failed", {
          errorName: error?.name || "",
          errorMessage: error?.message || String(error),
        });
      }
    };
    appServerModelRequestPatchPromise = patch().finally(() => {
      appServerModelRequestPatchPromise = null;
    });
    void appServerModelRequestPatchPromise;
  }

  function ensureCodexAppServerRuntimeInstalls() {
    if (appServerModelRequestPatchPromise || !codexAppServerClientWanted()) return;
    if (window.__codexPlusAppServerClientClass
        && window.__codexPlusAppServerModelRequestPatchInstalled === codexAppServerModelRequestPatchVersion) return;
    installAppServerModelRequestPatch();
    // 先让已加载的模块提供真实客户端，拿不到时才启动原有的按需捕获。
    const captureIfMissing = () => {
      if (!codexPlusInjectionStillCurrent() || window.__codexPlusAppServerClientClass || !codexAppServerClientWanted()) return;
      void installCodexAppServerClientCapture().catch(() => {});
      if (window.__codexPlusExtensionRequestCaptureAsked) return;
      window.__codexPlusExtensionRequestCaptureAsked = true;
      void postJson("/extensions/request-capture", {}).catch(() => {});
    };
    if (appServerModelRequestPatchPromise) void appServerModelRequestPatchPromise.then(captureIfMissing);
    else captureIfMissing();
  }

  function threadIdVariants(sessionId) {
    if (typeof sessionId !== "string" || !sessionId.trim()) return [];
    const id = sessionId.trim();
    const bareId = id.startsWith("local:") ? id.slice("local:".length) : id;
    return uniqueValues([id, bareId, `local:${bareId}`]);
  }

  function sessionKey(sessionId) {
    const variants = threadIdVariants(sessionId);
    const bareId = variants.find((id) => !id.startsWith("local:"));
    return bareId || variants[0] || "";
  }

  function uuidV7TimestampMs(sessionId) {
    const id = sessionKey(sessionId).replaceAll("-", "");
    if (!/^[0-9a-fA-F]{12}/.test(id)) return 0;
    const timestamp = Number.parseInt(id.slice(0, 12), 16);
    return Number.isFinite(timestamp) ? timestamp : 0;
  }
  async function refreshRecentConversationsForHost() {
    try {
      const signals = await loadOptionalCodexAppModule("app-server-manager-signals-");
      const sendRequest = Object.values(signals || {}).find((candidate) => {
        if (typeof candidate !== "function") return false;
        try {
          const source = Function.prototype.toString.call(candidate).replace(/\s+/g, "");
          return /^function[$\w]+\(e,t\)\{return[$\w]+\.sendRequest\(e,t\)\}$/.test(source);
        } catch {
          return false;
        }
      });
      if (typeof sendRequest !== "function") return false;
      await sendRequest("refresh-recent-conversations-for-host", { hostId: "local", sortKey: "updated_at" });
      return true;
    } catch (error) {
      window.__codexRecentConversationRefreshFailures = window.__codexRecentConversationRefreshFailures || [];
      window.__codexRecentConversationRefreshFailures.push(String(error?.stack || error));
      return false;
    }
  }

  /**
   * 同一时间最多显示几条 toast。
   *
   * 原来是「新 toast 顶掉旧 toast」的单例语义。拓展也能弹 toast 之后，单例会让
   * 第三方提示把「删除成功（可撤销）」这类关键反馈挤掉，所以改成有界队列：超出
   * 上限时挤掉最旧的一条，而不是最关键的当前一条。
   */
  const codexPlusToastLimit = 3;
  const codexPlusToastLifetimeMs = 10000;
  // 位置照 Codex 原生提示（sonner，codex-sonner-toaster）：右上角，标题栏下面，距顶 56px，条与条之间空 8px。
  const codexPlusToastTopPx = 56;
  const codexPlusToastGapPx = 8;

  /**
   * 按当前 DOM 顺序重排所有提示的纵向位置：最新的在最上面，旧的往下排（和原生一样），按各自实际高度错开。
   *
   * 必须在每次「新增」和「移除」之后都调用：位置只在插入那一刻算的话，一旦有
   * 人被挤掉或超时消失，剩下几条会停在自己的旧层号上，出现空档和重叠。
   */
  function layoutCodexPlusToasts() {
    let top = codexPlusToastTopPx;
    Array.from(document.querySelectorAll(".codex-delete-toast")).reverse().forEach((node) => {
      node.style.top = `${top}px`;
      top += (node.offsetHeight || 40) + codexPlusToastGapPx;
    });
  }

  /** 提示前面的小图标：成功、警告、失败各一个（Lucide 的 circle-check / triangle-alert / circle-x），info 和不传类型时没有。 */
  const codexPlusToastIcons = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
  };

  /** 移除一条提示并立刻重排剩下的。 */
  function dismissCodexPlusToast(toast) {
    toast.remove();
    layoutCodexPlusToasts();
  }

  /**
   * 显示一条提示。
   *
   * `options.type` 取 info / success / warn / error，对应 styles 里的四条配色；
   * 不传则保持原先的默认外观。`options.undoToken` 会追加「撤销」按钮——这是
   * 内部删除流程用的，拓展一般用不到。`options.durationMs` 改显示时长，给带按钮、
   * 要留时间看完再点的提示用。
   */
  function showToast(message, options = {}) {
    // 兼容旧调用点：老签名是 showToast(message, undoToken)。第二个参数传字符串
    // 时按 undoToken 处理，传对象时按新签名处理。
    const settings = typeof options === "string" ? { undoToken: options } : (options || {});
    const undoToken = settings.undoToken;
    const type = typeof settings.type === "string" ? settings.type : "";
    const live = document.querySelectorAll(".codex-delete-toast");
    // 队列满时挤掉最旧的（DOM 顺序即插入顺序）。用 dismiss 而不是裸 remove，
    // 它会顺带重排剩下几条的位置。
    if (live.length >= codexPlusToastLimit) {
      for (let index = 0; index <= live.length - codexPlusToastLimit; index += 1) {
        dismissCodexPlusToast(live[index]);
      }
    }
    const toast = document.createElement("div");
    toast.className = "codex-delete-toast";
    if (type) toast.dataset.toastType = type;
    const icon = codexPlusToastIcons[type === "warning" ? "warn" : type];
    if (icon) {
      const mark = document.createElement("span");
      mark.className = "codex-delete-toast-icon";
      mark.setAttribute("aria-hidden", "true");
      mark.innerHTML = icon;
      toast.appendChild(mark);
    }
    const text = document.createElement("span");
    text.className = "codex-delete-toast-text";
    text.textContent = message;
    toast.appendChild(text);
    if (undoToken) {
      const undo = document.createElement("button");
      undo.textContent = "撤销";
      undo.addEventListener("click", async () => {
        if (undo.disabled) return;
        undo.disabled = true;
        clearTimeout(dismissTimer);
        const result = await postJson("/undo", { undo_token: undoToken }).catch((error) => ({message: String(error)}));
        text.textContent = result?.message || (result?.status === "undone" ? "撤销完成" : "撤销失败");
        if (result?.status !== "undone") {
          undo.disabled = false;
          undo.textContent = "重试撤销";
          dismissTimer = setTimeout(() => dismissCodexPlusToast(toast), 30000);
          return;
        }
        undo.remove();
        setTimeout(() => dismissCodexPlusToast(toast), 5000);
        settings.onUndone?.();
        const refreshed = await refreshRecentConversationsForHost();
        if (!refreshed) window.location.reload();
      });
      toast.appendChild(undo);
    } else if (settings.actionLabel && typeof settings.onAction === "function") {
      const action = document.createElement("button");
      action.textContent = settings.actionLabel;
      action.addEventListener("click", async () => {
        action.disabled = true;
        try {
          await settings.onAction();
          dismissCodexPlusToast(toast);
        } catch (error) {
          showToast(String(error?.message || error), { type: "warn" });
          action.disabled = false;
        }
      });
      toast.appendChild(action);
    }
    document.body.appendChild(toast);
    // append 之后统一重排：此时这条才进入 DOM，索引才是它真实的层号。
    layoutCodexPlusToasts();
    const lifetime = Number.isFinite(settings.durationMs) && settings.durationMs > 0 ? settings.durationMs : codexPlusToastLifetimeMs;
    let dismissTimer = setTimeout(() => dismissCodexPlusToast(toast), lifetime);
    return () => dismissCodexPlusToast(toast);
  }

  function visibleElement(node) {
    if (!(node instanceof Element)) return false;
    const rect = node.getBoundingClientRect?.();
    return !!rect && rect.width > 0 && rect.height > 0;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function confirmDelete(title, hostId = "local", uncreated = false) {
    document.querySelectorAll(".codex-delete-confirm-overlay").forEach((node) => node.remove());
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.className = "codex-delete-confirm-overlay";
      overlay.innerHTML = `
        <div class="codex-delete-confirm-content" role="dialog" aria-modal="true" aria-label="删除会话">
          <div class="codex-delete-confirm-title">删除会话</div>
          <div class="codex-delete-confirm-message">删除“${escapeHtml(title)}”？${uncreated ? "这将关闭尚未创建成功的会话，无法撤销。" : hostId !== "local" ? "这将永久删除远端任务及其子任务，无法撤销。" : ""}</div>
          <div class="codex-delete-confirm-actions">
            <button type="button" data-codex-delete-cancel="true">取消</button>
            <button type="button" data-codex-delete-confirm="true">删除</button>
          </div>
        </div>
      `;
      const finish = (value, event) => {
        event?.preventDefault();
        event?.stopPropagation();
        event?.target?.blur?.();
        overlay.remove();
        resolve(value);
      };
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay || event.target.closest("[data-codex-delete-cancel]")) {
          finish(false, event);
          return;
        }
        if (event.target.closest("[data-codex-delete-confirm]")) {
          finish(true, event);
        }
      }, true);
      overlay.addEventListener("keydown", (event) => {
        if (event.key === "Escape") finish(false, event);
      }, true);
      document.body.appendChild(overlay);
      overlay.querySelector("[data-codex-delete-cancel]")?.focus();
    });
  }

  function rowHref(row) {
    return row.getAttribute("href") || row.querySelector("a")?.getAttribute("href") || "";
  }

  function isCurrentSessionRow(row, ref) {
    const currentId = locationThreadId();
    const currentIdentity = normalizedCodexThreadUuid(currentId) || currentId;
    const rowIdentity = normalizedCodexThreadUuid(ref.session_id) || ref.session_id;
    if (currentIdentity && currentIdentity !== rowIdentity) return false;
    // 新版原生 sidebarThreadRow 明确提供 active；false 不能被相同 pathname 覆盖。
    const nativeActive = row.getAttribute("data-app-action-sidebar-thread-active");
    if (nativeActive === "true" || nativeActive === "false") return nativeActive === "true";
    if (row.getAttribute("aria-current") === "page" || row.getAttribute("aria-current") === "true") return true;
    const href = rowHref(row);
    if (href) {
      try {
        const url = new URL(href, window.location.href);
        if (currentIdentity && url.href === window.location.href) return true;
      } catch {}
    }
    return !!currentIdentity && currentIdentity === rowIdentity;
  }

  function releaseDeleteFocus(row, button) {
    button.blur();
    if (row.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  /**
   * 已删除会话的侧栏行隐藏表（#2614）。
   *
   * 删除后只移除当前 DOM 行不够：通知 Codex 重读列表依赖内部模块，新版 Codex 里
   * 已找不到，Codex 内存中的列表仍含这条会话，进设置页再返回时 React 重建侧栏，
   * 它又会出现，直到重启。观察器在绘制前核对主机与编号，只给本机对应行打标记。
   * 撤销时移除标记，不影响其他主机上的同号副本。
   */
  const deletedSessionRowStyleId = "codex-plus-deleted-session-rows";
  const deletedSessionRowIds = window.__codexPlusDeletedSessionRowIds instanceof Set
    ? window.__codexPlusDeletedSessionRowIds
    : (window.__codexPlusDeletedSessionRowIds = new Set());
  // 扫描时由 JS 判定为已删会话的行打这个标记，样式表里统一隐藏（见 filterDeletedSessionRows）。
  const deletedSessionRowMarker = "data-codex-plus-deleted-session-row";

  /** 取 id 末尾的 thread uuid（兼容 `local:<uuid>`、`<host>:<uuid>` 等写法）；没有则返回空串。 */
  function deletedSessionUuid(id) {
    const match = String(id || "").trim().match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    return match ? match[1].toLowerCase() : "";
  }

  function renderDeletedSessionRowStyle() {
    let style = document.getElementById(deletedSessionRowStyleId);
    if (!deletedSessionRowIds.size) {
      style?.remove();
      return;
    }
    if (!style) {
      style = document.createElement("style");
      style.id = deletedSessionRowStyleId;
      style.setAttribute("data-codex-plus-ext", "deleted-session-rows");
      document.head.appendChild(style);
    }
    // 克隆的远端可能与本机共用 UUID；仅凭属性后缀的 CSS 无法区分主机。
    style.textContent = `[${deletedSessionRowMarker}="true"]{display:none !important}`;
  }

  function markDeletedSessionRow(row) {
    let hidden = false;
    if (deletedSessionRowIds.size) {
      const ref = sessionRefFromRow(row);
      hidden = ref.host_id === "local" && deletedSessionRowIds.has(deletedSessionUuid(ref.session_id) || ref.session_id);
    }
    if (hidden && row.getAttribute(deletedSessionRowMarker) !== "true") row.setAttribute(deletedSessionRowMarker, "true");
    else if (!hidden && row.getAttribute(deletedSessionRowMarker) !== null) row.removeAttribute(deletedSessionRowMarker);
  }

  /**
   * 侧栏重建时过滤已删会话（#2671）。
   *
   * 根因：本地删除走 codex-max 后端直接删库/删文件，Codex 自己的会话列表缓存并不知道；
   * 以前靠 refresh-recent-conversations-for-host 让 Codex 重读列表，新版 Codex 已没有
   * 这个请求，于是折叠再展开项目分组时，Codex 按缓存把这条会话重新渲染出来。
   * 样式表只能按行属性匹配，这里再用与删除按钮同一套 sessionRefFromRow 解析行身份
   * （属性 / href / React props），只隐藏已删的本机行。
   * 只在标记状态变化时写属性，React 复用节点给别的会话时会把标记摘掉；
   * 标记属性不在扫描 observer 的 attributeFilter 里，不会引发自喂扫描。
   */
  function filterDeletedSessionRows() {
    if (!deletedSessionRowIds.size && !document.querySelector(`[${deletedSessionRowMarker}]`)) return;
    for (const row of sessionRows()) markDeletedSessionRow(row);
  }

  /**
   * 在观察器回调里同步给新出现的已删会话行打隐藏标记（#2791）。
   *
   * filterDeletedSessionRows 挂在扫描里，要等 200ms 定时器再加一帧 rAF 才执行：
   * 折叠再展开项目分组时，Codex 按缓存重建出的已删会话行会先画出来、再被藏起，
   * 用户能看到「闪一下再消失」。MutationObserver 回调是微任务，在浏览器绘制下一帧
   * 之前就会执行，这里只检查本批变更里新增、或身份属性（thread id / href）变了的
   * 侧栏行，判定方式与 filterDeletedSessionRows 相同，行在首帧就不可见。
   * 没有已删记录时立即返回，平时不增加开销；标记属性不在扫描 observer 的
   * attributeFilter 里，写标记不会引发自喂扫描。
   */
  function hideDeletedSessionRowsInMutations(mutations) {
    if (!deletedSessionRowIds.size || !mutations?.length) return;
    const rowSelector = selectors.sidebarThread;
    const rows = new Set();
    const collect = (node) => {
      if (node?.nodeType !== 1) return;
      // 节点本身或其祖先是侧栏行（行内的链接 / 标题被替换）；以及新插入子树里的行。
      const owner = node.closest?.(rowSelector);
      if (owner) rows.add(owner);
      node.querySelectorAll?.(rowSelector)?.forEach?.((row) => rows.add(row));
    };
    for (const mutation of mutations) {
      if (mutation.type === "attributes") collect(mutation.target);
      else mutation.addedNodes?.forEach?.(collect);
    }
    for (const row of rows) markDeletedSessionRow(row);
  }

  /**
   * 记录一条已删除会话并刷新隐藏规则，返回实际新增的 id（供撤销时移除）。
   * rawThreadId 是删除时行上的原始属性值（可能为空：行在请求期间被 React 换掉）；
   * sessionId 是后端确认删除的规范 uuid，行不在了也照样记录。
   */
  function hideDeletedSessionRows(rawThreadId, sessionId = "") {
    const raw = sessionId || rawThreadId;
    if (!raw || isClientNewThreadId(raw)) return [];
    const id = deletedSessionUuid(raw) || raw;
    if (deletedSessionRowIds.has(id)) return [];
    deletedSessionRowIds.add(id);
    renderDeletedSessionRowStyle();
    filterDeletedSessionRows();
    return [id];
  }

  function unhideDeletedSessionRows(rawThreadIds) {
    let changed = false;
    for (const id of rawThreadIds || []) changed = deletedSessionRowIds.delete(id) || changed;
    if (changed) {
      renderDeletedSessionRowStyle();
      filterDeletedSessionRows();
    }
  }

  // 注入脚本重跑（页面未刷新）时按已记录的 id 恢复样式表；首次加载 Set 为空，不做任何事。
  if (deletedSessionRowIds.size) renderDeletedSessionRowStyle();

  function updateDeleteButtonOffsets() {
    const offsets = sessionRows().filter((row) => row.dataset.codexDeleteRow === "true").flatMap((row) => {
      // 行里按钮的标签与文字没变时沿用上次的判定：每次扫描逐个量按钮位置会反复强制重排。
      const signature = Array.from(row.querySelectorAll("button"), (button) =>
        `${button.getAttribute("aria-label") || ""}\u0001${(button.textContent || "").trim()}`).join("\u0002");
      if (row.__codexArchiveConfirmSignature === signature) return [];
      row.__codexArchiveConfirmSignature = signature;
      let right;
      const hasArchiveConfirm = Array.from(row.querySelectorAll("button")).some((button) => {
        if (button.hasAttribute("data-codex-plus-row-action")) return false;
        const label = button.getAttribute("aria-label") || "";
        if (/^(?:归档对话|置顶对话|Archive (?:chat|thread)|Pin (?:chat|thread))$/i.test(label)) return false;
        const text = (button.textContent || "").trim();
        if (!text) return false;
        if (text === "确认") return true;
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.width <= 36 && rect.x > (right ??= row.getBoundingClientRect().right) - 50;
      });
      return [[row, hasArchiveConfirm]];
    });
    for (const [row, hasArchiveConfirm] of offsets) {
      row.classList.toggle("codex-archive-confirm-visible", hasArchiveConfirm);
    }
  }

  /**
   * 快速删除（#48）：设置「删除会话时不再确认」打开后，本机会话跳过确认弹窗。
   * 本机删除有备份并可在提示里撤销；远端 / SSH 会话是永久删除、无法撤销，始终要确认。
   */
  function sessionDeleteSkipsConfirm(hostId) {
    if (hostId !== "local") return false;
    try {
      return codexPlusSettings().sessionDeleteSkipConfirm === true;
    } catch {
      return false;
    }
  }

  function actionGroupFromRow(row) {
    return row.querySelector(`.${actionGroupClass}`);
  }

  function leftmostNativeAction(row, rowRect) {
    let first = null;
    for (const button of row.querySelectorAll('button,[role="button"],a')) {
      if (button.closest(`.${actionGroupClass}`)) continue;
      const rect = button.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12 || (first && rect.left >= first.rect.left)) continue;
      if (rect.left <= rowRect.left + rowRect.width * 0.68) {
        const label = [button.getAttribute("aria-label"), button.getAttribute("title"),
          button.dataset?.state, button.textContent].filter(Boolean).join(" ");
        if (!/(pin|archive|置顶|归档)/i.test(label)) continue;
      }
      first = { button, rect };
    }
    return first;
  }

  function syncActionGroupLayout(row, group) {
    syncActionGroupLayouts([{ row, group }]);
  }

  function syncActionGroupLayouts(entries, force = false) {
    // Batch each measurement phase across rows. A per-row write/read cycle
    // repeatedly lays out the app and delays the first resized background frame.
    const layouts = entries.filter(({ row, group }) =>
      row && group && (force || group.dataset.codexActionLayoutStable !== "true"))
      .map(({ row, group }) => {
        const rowRect = row.getBoundingClientRect();
        const native = leftmostNativeAction(row, rowRect);
        const right = native ? Math.max(28, Math.round(rowRect.right - native.rect.left + 8)) : 28;
        const titleLeft = row.querySelector(selectors.threadTitle)?.getBoundingClientRect().left || rowRect.left + 40;
        const width = row.offsetWidth;
        const renderScale = width > 0 ? rowRect.width / width : 1;
        return { row, group, native, right, effectiveRight: right, titleLeft, renderScale,
          groupWidth: Math.ceil(group.getBoundingClientRect().width || 96) };
      });
    for (const layout of layouts) {
      // 颜色与悬停态不再从原生按钮的计算样式抄：那样拿到的是静止态，悬停时
      // 既不提亮也不变底色。外观改由按钮直接套用原生类名（syncNativeSessionActionStyle）。
      layout.group.style.setProperty("--codex-session-actions-right", `${layout.right}px`);
    }
    for (const layout of layouts) {
      if (!layout.native) continue;
      const groupRight = layout.group.getBoundingClientRect().right;
      const targetRight = layout.native.rect.left - 2;
      if (Number.isFinite(groupRight) && Number.isFinite(targetRight)) {
        layout.effectiveRight = Math.max(0, layout.right +
          (groupRight - targetRight) / Math.max(0.1, layout.renderScale));
      }
    }
    for (const { group, native, effectiveRight } of layouts) {
      if (native) group.style.setProperty("--codex-session-actions-right", `${effectiveRight}px`);
    }
    for (const layout of layouts) {
      const finalGroupLeft = layout.group.getBoundingClientRect().left;
      layout.titleMaxWidth = Math.max(24,
        (finalGroupLeft - layout.titleLeft - 8) / Math.max(0.1, layout.renderScale));
    }
    for (const { row, group, effectiveRight, groupWidth, titleMaxWidth } of layouts) {
      row.style.setProperty("--codex-session-title-mask", `${effectiveRight + groupWidth + 12}px`);
      row.style.setProperty("--codex-session-title-max-width", `${titleMaxWidth}px`);
      group.dataset.codexActionLayoutStable = "true";
    }
  }
  /**
   * Codex 启动壳自救。
   *
   * 现象（本机实测，2026-10-12）：Codex 的原生启动画面有时会一直停住——DOM 里
   * 只剩 splash 容器（`div.flex.items-center.justify-center.relative.size-full`），
   * `#root` 的 innerText 始终为空、`<main>` 始终不出现；而注入层一切正常
   * （`window.codexPlus` 已挂载、设置浮标在位、零异常），启动器侧
   * `latest-status.json` 也一直是 `running` / `progress:100`。
   * 也就是说宿主没有任何信号能发现「页面没渲染出来」，用户只能自己按刷新。
   * 实测手动 reload 一次即恢复。
   *
   * 这里把「手动刷新」这一下自动化，并严格限次：
   *   - 只认空壳：`#root` 存在、innerText 为空、且没有 `<main>`。正常的启动画面
   *     渲染几秒内就会长出 `<main>`，所以宽限期足够长即可区分「慢」与「卡死」。
   *   - 只在主页面做。带 `initialRoute=` 的活动悬浮层与 quick-chat 是独立页面，
   *     它们本来就没有 `<main>`，刷新只会丢上下文。
   *   - 每次加载最多刷一次，且与上次刷新间隔不足冷却时间就不再刷；
   *     写不进 sessionStorage 时宁可不刷，避免退化成刷新循环。
   */
  const bootShellRecoveryStorageKey = "codexPlus.bootShellRecoveryAt";
  const bootShellRecoveryGraceMs = 20000;
  const bootShellRecoveryCooldownMs = 60000;
  const bootShellRecoveryPollMs = 1000;

  // 带 initialRoute 的是活动悬浮层 / quick-chat 等独立页面，它们本来就没有
  // <main>，刷它们只会丢上下文，必须跳过。
  function bootShellRecoveryAppliesHere() {
    return !/[?&]initialRoute=/.test(window.location.search);
  }

  // 页面是否已经「有东西」了：挂上 <main>，或 #root 里渲染出了任何文字。
  function bootShellRecoverySettled() {
    if (document.querySelector("main")) return true;
    const root = document.getElementById("root");
    if (!root) return false;
    return root.innerText.trim() !== "";
  }

  function bootShellRecoveryStuck() {
    const root = document.getElementById("root");
    if (!root) return false;
    if (document.querySelector("main")) return false;
    return root.innerText.trim() === "";
  }

  function bootShellRecoveryMayReload() {
    try {
      const last = Number(window.sessionStorage.getItem(bootShellRecoveryStorageKey)) || 0;
      return Date.now() - last >= bootShellRecoveryCooldownMs;
    } catch {
      // 记不下时间就无法限次，宁可不刷。
      return false;
    }
  }

  /**
   * 起一个不常驻的看门定时器：页面正常渲染就收工，空壳超时才限次刷新一次。
   * 只在模块末尾调一次。
   */
  function installBootShellRecovery() {
    if (!bootShellRecoveryAppliesHere()) return;
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (bootShellRecoverySettled()) {
        window.clearInterval(timer);
        return;
      }
      if (Date.now() - startedAt < bootShellRecoveryGraceMs) return;
      window.clearInterval(timer);
      if (!bootShellRecoveryStuck() || !bootShellRecoveryMayReload()) return;
      try {
        window.sessionStorage.setItem(bootShellRecoveryStorageKey, String(Date.now()));
      } catch {
        return;
      }
      // 记一条诊断，事后能从 codex-plus.log 确认它真的触发过、卡了多久。
      if (typeof sendCodexPlusDiagnostic === "function") {
        sendCodexPlusDiagnostic("boot_shell_recovery_reload", {
          waitedMs: Date.now() - startedAt,
        });
      }
      window.location.reload();
    }, bootShellRecoveryPollMs);
  }

  installBootShellRecovery();
  const codexPlusSshAutoProjectStorageKey = "codex-plus:ssh-auto-project-hosts";

  function normalizeCodexSshGuardMaxFailures(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 3;
    return Math.max(1, Math.min(20, Math.round(num)));
  }

  function isCodexSshRemoteHostId(id) {
    return typeof id === "string" && /^remote-ssh(?:-discovered|-codex-managed)?:[^\s]+$/.test(id);
  }

  function normalizeCodexRemoteProjectPath(value) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed) return "";
    if (/^\/+$/.test(trimmed)) return "/";
    return trimmed.replace(/\/+$/, "");
  }

  function codexSshHostDefaultLabel(hostId, displayName) {
    const clean = typeof displayName === "string" ? displayName.trim() : "";
    if (clean && !clean.startsWith("remote-ssh")) return clean;
    if (typeof hostId !== "string") return "";
    return hostId.replace(/^remote-ssh(?:-discovered|-codex-managed)?:/, "").trim() || hostId;
  }

  function readCodexSshAutoProjectMap(storage) {
    try {
      const raw = storage?.getItem?.(codexPlusSshAutoProjectStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeCodexSshAutoProjectMap(storage, map) {
    try {
      storage?.setItem?.(codexPlusSshAutoProjectStorageKey, JSON.stringify(map));
    } catch {}
  }

  function forgetCodexSshAutoProjectHosts(hostIds, storage = window?.localStorage) {
    const list = [...(hostIds || [])].filter((id) => typeof id === "string" && id);
    if (!list.length || !storage) return;
    const map = readCodexSshAutoProjectMap(storage);
    let changed = false;
    for (const id of list) {
      if (Object.prototype.hasOwnProperty.call(map, id)) {
        delete map[id];
        changed = true;
      }
    }
    if (changed) writeCodexSshAutoProjectMap(storage, map);
  }

  function createCodexSshRemoteProjectId(randomId) {
    if (typeof randomId === "function") return randomId();
    if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
    return `ssh-proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * 当 SSH 主机连通且在 Codex 的 remote-projects 里还没有任何项目时，自动补建一个指向其家目录的原生远程项目，
   * 让侧边栏「项目」无需先发生对话或手动添加就能直接看到该远程服务器。
   */
  function createCodexSshRemoteProjectProvisioner({
    readRemoteProjects,
    writeRemoteProjects,
    readHomeDirectory,
    storage,
    randomId,
    onCreated,
  }) {
    let queue = Promise.resolve();
    const inFlight = new Set();

    const extractList = (res) => {
      const val = res && typeof res === "object" && Object.prototype.hasOwnProperty.call(res, "value")
        ? res.value
        : res;
      if (val == null) return [];
      if (!Array.isArray(val)) return null;
      return val;
    };

    const ensure = (hostId, displayName) => {
      if (!isCodexSshRemoteHostId(hostId)) return Promise.resolve(null);
      if (typeof readRemoteProjects !== "function" || typeof writeRemoteProjects !== "function") {
        return Promise.resolve(null);
      }
      if (inFlight.has(hostId)) return Promise.resolve(null);
      const remembered = readCodexSshAutoProjectMap(storage);
      if (Object.prototype.hasOwnProperty.call(remembered, hostId)) {
        return Promise.resolve(null);
      }

      inFlight.add(hostId);
      const task = queue.then(async () => {
        const latestRemembered = readCodexSshAutoProjectMap(storage);
        if (Object.prototype.hasOwnProperty.call(latestRemembered, hostId)) return null;

        let currentList;
        try {
          currentList = extractList(await readRemoteProjects());
        } catch {
          return null;
        }
        // 读取失败或返回非法结构时绝不盲写，避免覆盖已有远程项目。
        if (!currentList) return null;
        if (currentList.some((p) => p && p.hostId === hostId)) return null;

        let remotePath = "";
        if (typeof readHomeDirectory === "function") {
          try {
            const homeRes = await readHomeDirectory(hostId);
            remotePath = normalizeCodexRemoteProjectPath(
              typeof homeRes === "string" ? homeRes : homeRes?.homeDirectory,
            );
          } catch {}
        }
        if (!remotePath) remotePath = "/root";

        // 写之前再读一次，避免覆盖用户或 Codex 在这期间刚新增的远程项目。
        let freshList;
        try {
          freshList = extractList(await readRemoteProjects());
        } catch {
          return null;
        }
        if (!freshList || freshList.some((p) => p && p.hostId === hostId)) return null;

        const entry = {
          id: createCodexSshRemoteProjectId(randomId),
          hostId,
          remotePath,
          label: codexSshHostDefaultLabel(hostId, displayName),
        };
        const writeRes = await writeRemoteProjects([entry, ...freshList]);
        if (writeRes && writeRes.success === false) return null;

        const updatedMap = readCodexSshAutoProjectMap(storage);
        updatedMap[hostId] = entry.id;
        writeCodexSshAutoProjectMap(storage, updatedMap);
        try { onCreated?.(entry); } catch {}
        return entry;
      }).catch(() => null).finally(() => {
        inFlight.delete(hostId);
      });

      queue = task.then(() => undefined, () => undefined);
      return task;
    };

    return { ensure };
  }

  function codexSshErrorCode(value) {
    const code = value?.error?.code;
    return value?.state === "error" && typeof code === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(code) ? code : null;
  }

  // 一个页面只有一组原生订阅。最后一个消费者退出后，立即失效并归还订阅。
  function createConnectionDirectory(loadServices) {
    const subscribers = new Set();
    const hosts = new Map();
    const saved = new Map();
    const removed = new Set();
    // 同一窗口重注入时保留启动记录。空目录和退订不会开始一次新的启动。
    const bootAttempts = window.__codexMaxSshBootAttempts ||= new Set();
    const retired = window.__codexMaxSshRenamedIds ||= new Set();
    const unavailable = (id) => removed.has(id) || retired.has(id);
    let fetchVersion = 0;
    let session = null;
    let ready = false;
    let version = 0;
    const snapshot = () => ({
      ready, version,
      hosts: Object.fromEntries([...new Map([...saved, ...hosts])]
        .filter(([id]) => !unavailable(id))
        .map(([id, host]) => {
          const probeStatus = saved.get(id)?.probeStatus;
          return [id, probeStatus ? { ...host, probeStatus } : { ...host }];
        })),
    });
    const notify = (event) => {
      version++;
      for (const handle of [...subscribers]) {
        if (!subscribers.has(handle)) continue;
        try { handle.change(snapshot(), event); } catch (error) { handle.error?.(error); }
      }
      if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
        window.dispatchEvent?.(new CustomEvent("codex-plus:connections-changed"));
      }
    };
    const forget = (ids) => {
      let changed = false;
      for (const id of ids || []) {
        if (!isCodexSshRemoteHostId(id) || removed.has(id)) continue;
        removed.add(id);
        hosts.delete(id);
        saved.delete(id);
        changed = true;
      }
      if (changed && ready) notify({ type: "catalog" });
    };
    const setSaved = (items, replace = true) => {
      fetchVersion++;
      if (replace) saved.clear();
      for (const item of items) {
        const id = item?.hostId;
        if (isCodexSshRemoteHostId(id) && !unavailable(id)) {
          saved.set(id, { displayName: item.displayName || id, autoConnect: false, state: null, failures: 0, localOnly: true, probeStatus: item.status || null });
        }
      }
      if (ready) notify({ type: "catalog" });
    };
    const refreshSaved = async () => {
      if (typeof postJson !== "function") return;
      const current = ++fetchVersion;
      try {
        const data = await postJson("/servers", { action: "catalog" });
        if (current !== fetchVersion || data?.status !== "ok" || !Array.isArray(data.hosts)) return;
        forget(data.pendingRemovedServers);
        setSaved(data.hosts);
      } catch { /* 旧宿主不支持时继续使用原生目录。 */ }
    };
    const release = (token) => {
      if (session !== token) return;
      session = null;
      ready = false;
      hosts.clear();
      saved.clear();
      fetchVersion++;
      for (const ticket of token.subs.splice(0)) {
        try { ticket?.[Symbol.dispose]?.(); } catch {}
      }
      if (token.retry) clearTimeout(token.retry);
    };
    async function start() {
      if (session || !subscribers.size) return;
      const token = session = { subs: [], retry: 0, services: null };
      if (typeof codexPlusBackendSettings !== "undefined") forget(codexPlusBackendSettings.pendingRemovedServers);
      void refreshSaved();
      const failed = (error) => {
        if (session !== token || token.failed) return;
        token.failed = true;
        for (const h of [...subscribers]) { try { h.error?.(error); } catch {} }
        if (session === token) {
          token.retry = setTimeout(() => { if (session === token) { release(token); void start(); } }, 5000);
        }
      };
      const alive = () => session === token && !token.failed;
      const track = async (result) => {
        const sub = await result;
        if (!alive()) { sub?.[Symbol.dispose]?.(); return; }
        token.subs.push(sub);
        sub?.onRpcBroken?.(failed);
      };
      // 按连接轮次丢弃过时的补查。目录刷新沿用当前轮次，主机删除后不能恢复旧结果。
      const pendingErrors = new Map();
      const update = (hostId, value, fromRead = false) => {
        if (!alive() || !hosts.has(hostId)) return;
        const host = hosts.get(hostId);
        const state = value?.state || null;
        const errorCode = codexSshErrorCode(value);
        const incomplete = state === "error" && !errorCode;
        if (!incomplete) pendingErrors.delete(hostId);
        if (incomplete && !fromRead && !pendingErrors.has(hostId)
            && typeof token.services?.remoteConnections?.getState === "function") {
          const request = {};
          pendingErrors.set(hostId, request);
          void Promise.resolve().then(() => token.services.remoteConnections.getState(hostId)).then((result) => {
            if (pendingErrors.get(hostId) === request && codexSshErrorCode(result)) update(hostId, result, true);
          }).catch(() => {}).finally(() => {
            if (pendingErrors.get(hostId) === request) pendingErrors.delete(hostId);
          });
        }
        if (host.state === state && (incomplete || (host.errorCode ?? null) === errorCode)) return;
        host.state = state;
        host.errorCode = errorCode;
        if (["connecting", "connected", "error"].includes(state)) bootAttempts.add(hostId);
        // 原生错误消息可能含路径、URL 或其他私有信息，不写入拓展共享的目录和事件。
        notify({ type: "state", hostId, state, errorCode });
      };
      try {
        const services = await loadServices();
        if (!alive()) return;
        token.services = services;
        const remote = services.remoteConnections;
        await track(remote.catalog.subscribe((data) => {
          if (!alive() || !Array.isArray(data?.ssh)) return;
          const next = new Map();
          for (const item of data.ssh) {
            const id = item?.hostId;
            if (!isCodexSshRemoteHostId(id) || unavailable(id) || typeof item.autoConnect !== "boolean") continue;
            const old = hosts.get(id);
            if (old?.autoConnect === false && item.autoConnect) bootAttempts.add(id);
            next.set(id, { displayName: String(item.displayName || id), autoConnect: item.autoConnect,
              state: old?.state ?? null, errorCode: old?.errorCode ?? null,
              failures: item.autoConnect ? old?.failures || 0 : 0 });
          }
          for (const id of pendingErrors.keys()) if (!next.has(id) || !hosts.has(id)) pendingErrors.delete(id);
          const changed = !ready || JSON.stringify([...hosts]) !== JSON.stringify([...next]);
          hosts.clear();
          for (const [id, host] of next) hosts.set(id, host);
          ready = true;
          if (changed) notify({ type: "catalog" });
          for (const [id, host] of hosts) {
            if (!host.state && remote.getState) {
              void Promise.resolve().then(() => remote.getState(id)).then((result) => {
                if (hosts.get(id) === host && !host.state) update(id, result);
              }).catch(() => {});
            }
          }
        }));
        if (!alive()) return;
        if (services.windowAppServerEvents !== "none" && services.appServerLifecycle?.subscribeConnectionState) {
          await track(services.appServerLifecycle.subscribeConnectionState((id, value) => update(id, value)));
        } else failed(new Error("当前窗口没有 SSH 状态事件"));
      } catch (error) { failed(error); }
    }
    function subscribe(change, error) {
      const h = { change, error };
      subscribers.add(h);
      if (ready) { try { change(snapshot(), { type: "catalog" }); } catch (e) { error?.(e); } }
      void start();
      return () => {
        subscribers.delete(h);
        if (session && !subscribers.size) release(session);
      };
    }
    async function first() {
      if (ready) return snapshot();
      let done, off, timer;
      const waiting = new Promise(resolve => { done = resolve; });
      try {
        off = subscribe((data) => done(data), () => done(null));
        timer = setTimeout(() => done(null), 1500);
        return await waiting;
      } finally {
        clearTimeout(timer);
        off?.();
      }
    }
    return {
      subscribe, snapshot, first, forget, setSaved, refreshSaved,
      remember(item) {
        // 只有明确重新添加，才允许同名新主机出现在目录中。
        if (unavailable(item.hostId)) bootAttempts.delete(item.hostId);
        retired.delete(item.hostId);
        removed.delete(item.hostId);
        setSaved([item], false);
      },
      rename(oldId, item) {
        if (isCodexSshRemoteHostId(oldId) && oldId !== item?.hostId) {
          retired.add(oldId);
          saved.delete(oldId);
          hosts.delete(oldId);
        }
        if (item?.hostId) {
          retired.delete(item.hostId);
          removed.delete(item.hostId);
          setSaved([item], false);
        } else if (ready) {
          notify({ type: "catalog" });
        }
      },
      claimBootConnect(id) {
        if (unavailable(id) || bootAttempts.has(id)) return false;
        bootAttempts.add(id);
        return true;
      },
      services(id) {
        if (!session?.services || session.failed || unavailable(id) || !hosts.has(id)) throw Error("SSH 主机已失效");
        return session.services;
      },
      report(counts) {
        let changed = false;
        for (const [id, value] of hosts) {
          const count = Math.min(20, Math.max(0, Math.round(Number(counts?.[id]) || 0)));
          if (count !== value.failures) { value.failures = count; changed = true; }
        }
        if (changed) notify({ type: "progress" });
      },
      dispose() {
        subscribers.clear();
        if (session) release(session);
      },
    };
  }

  window.__codexMaxConnectionDirectory?.dispose?.();
  const codexMaxConnections = window.__codexMaxConnectionDirectory = createConnectionDirectory(() => codexHostServices());

  function connectionAccess(manifest, track, isDisposed) {
    let active = 0;
    let project = null;
    let projectServices = null;
    const access = (capability) => {
      if (isDisposed() || !manifest?.permissions?.routes?.includes("/connections/" + capability)) {
        throw Error("拓展已停用或未声明连接权限");
      }
    };
    const services = (id, capability) => {
      access(capability);
      if (!active || !isCodexSshRemoteHostId(id)) throw Error("SSH 订阅已结束或主机无效");
      return codexMaxConnections.services(id);
    };
    return Object.freeze({
      get ready() { return codexPlusBackendSettingsLoaded; },
      get failureLimit() { return normalizeCodexSshGuardMaxFailures(codexPlusBackendSettings?.sshConnectionGuardMaxFailures); },
      snapshot() { access("catalog"); return codexMaxConnections.snapshot(); },
      subscribe(change, onError) {
        access("catalog");
        if (typeof change !== "function") throw Error("需要连接事件处理函数");
        active++;
        const off = codexMaxConnections.subscribe(change, onError);
        return track(() => {
          active--;
          off();
          if (!active && manifest?.permissions?.routes?.includes("/connections/pause")) codexMaxConnections.report({});
        });
      },
      openSettings() { access("catalog"); openCodexPlusPage(); selectCodexPlusSettingsGroup("connections"); },
      async state(id) {
        const value = await services(id, "catalog").remoteConnections.getState(id);
        return {
          state: value?.state ?? null,
          ...(codexSshErrorCode(value) ? { errorCode: value.error.code } : {}),
        };
      },
      async connect(id) {
        const remote = services(id, "connect").remoteConnections;
        // 仅唤醒原生已开启自动连接且当前处于未连接的主机，绝不替用户开启手动主机。
        const host = codexMaxConnections.snapshot().hosts[id];
        if (!host?.autoConnect || host.localOnly) return false;
        const latest = await remote.getState(id);
        if (latest?.state !== "disconnected" || isDisposed() || !active) return false;
        const current = codexMaxConnections.snapshot().hosts[id];
        if (!current?.autoConnect || current.localOnly || (current.state && current.state !== "disconnected")) return false;
        if (services(id, "connect").remoteConnections !== remote) return false;
        // 原生查询完成后再占用次数，避免并行回执、旧版拓展或目录抖动重复拨号。
        if (!codexMaxConnections.claimBootConnect(id)) return false;
        await remote.setAutoConnect({ hostId: id, autoConnect: true });
        return true;
      },
      async pause(id) {
        const remote = services(id, "pause").remoteConnections;
        // 只支持暂停。调用方已在状态机中二次核对失败状态及当前连接代次。
        const host = codexMaxConnections.snapshot().hosts[id];
        if (!host?.autoConnect || !["disconnected", "error"].includes(host.state)) throw Error("SSH 状态已变化，未暂停");
        const saved = await remote.setAutoConnect({ hostId: id, autoConnect: false });
        return saved?.remoteConnections?.some(h => h.hostId === id && h.autoConnect === false) === true;
      },
      reportFailures(counts) {
        access("pause");
        codexMaxConnections.report(counts);
      },
      ensureProject(id) {
        const api = services(id, "project");
        const connected = (id) => {
          const h = codexMaxConnections.snapshot().hosts[id];
          return !isDisposed() && active > 0 && h?.state === "connected" && h.autoConnect;
        };
        if (!connected(id)) return Promise.resolve(null);
        if (api !== projectServices) { project = null; projectServices = api; }
        project ||= createCodexSshRemoteProjectProvisioner({
          readRemoteProjects: () => api.applicationState?.read
            ? api.applicationState.read("remote-projects") : api.projectCatalog.readRemoteProjects(),
          writeRemoteProjects(list) {
            if (!connected(list[0]?.hostId)) return { success: false };
            return api.applicationState.write("remote-projects", list);
          },
          readHomeDirectory: (hostId) => api.executionPaths?.readHomeDirectory?.(hostId),
          storage: window.localStorage,
        });
        return project.ensure(id, codexMaxConnections.snapshot().hosts[id]?.displayName);
      },
    });
  }
  function syncActionGroupsLayout(force = false) {
    syncActionGroupLayouts(sessionRows().map(row => ({
      row, group: actionGroupFromRow(row),
    })), force);
  }

  function removeActionGroups(row) {
    document.querySelectorAll(`.${moreMenuClass}`).forEach((menu) => {
      if (menu.__codexSessionMoreRow === row) disposeSessionMoreMenu(menu);
    });
    row.querySelectorAll(`.${actionGroupClass}`).forEach((group) => group.remove());
  }

  /**
   * 收起的菜单放在一个不显示的容器里，打开时才挂到 body 下。
   * 每行一个菜单直接挂在 body 下时，Codex 样式里的通用兄弟规则会让页面每次增删节点都把它们全部重算一遍
   * （40 行实测每次重算 10.5ms → 8.0ms）；不显示的容器里的节点不参与样式计算。
   */
  function sessionMoreMenuPool() {
    let pool = window.__codexSessionMoreMenuPool;
    if (!pool?.isConnected) {
      pool = document.createElement("div");
      pool.setAttribute("data-codex-plus-ext", "session-more-menu");
      pool.setAttribute("style", "display:none");
      document.body.appendChild(pool);
      window.__codexSessionMoreMenuPool = pool;
    }
    return pool;
  }

  function closeSessionMoreMenu(menu) {
    menu.hidden = true;
    if (menu.parentElement === document.body) sessionMoreMenuPool().appendChild(menu);
    const row = menu.__codexSessionMoreRow || menu.closest?.("[data-codex-delete-row]");
    row?.classList?.remove("codex-session-more-open");
    menu.__codexSessionMoreGroup?.querySelector?.(`.${moreButtonClass}`)?.setAttribute("aria-expanded", "false");
  }

  function disposeSessionMoreMenu(menu) {
    closeSessionMoreMenu(menu);
    menu.__codexSessionMoreCleanup?.();
    // 拓展用 render 自己画的菜单项（例如 dsh 前端插件的 React 组件）：菜单拆掉时一并卸载。
    menu.querySelectorAll?.("[data-codex-plus-extension-item]").forEach((item) => {
      const cleanup = item.__codexPlusRowActionCleanup;
      item.__codexPlusRowActionCleanup = null;
      if (typeof cleanup === "function") {
        try { cleanup(); } catch {}
      }
    });
    const group = menu.__codexSessionMoreGroup;
    if (group?.__codexSessionMoreMenu === menu) group.__codexSessionMoreMenu = null;
    menu.__codexSessionMoreCleanup = null;
    menu.__codexSessionMoreRow = null;
    menu.__codexSessionMoreGroup = null;
    menu.remove();
  }

  /** 按钮组记下的行内操作有没有缺（React 重建、克隆替换时可能丢）。 */
  function sessionInlineActionsMissing(group) {
    return String(group.dataset?.codexInlineActionKey || "").split("|").filter(Boolean)
      .some((id) => !group.querySelector(`[data-codex-plus-row-action="${id}"]`));
  }

  function pruneSessionMoreMenus(removedMenus = []) {
    let needsScan = false;
    // 菜单挂在 body 下（收起时在 body 下的容器里），不会随 React 会话行一起卸载；复用现有观察器及时释放。
    const menus = new Set([...document.querySelectorAll(`.${moreMenuClass}`), ...removedMenus]);
    menus.forEach((menu) => {
      const row = menu.__codexSessionMoreRow;
      const group = menu.__codexSessionMoreGroup;
      if (!menu.isConnected || !row?.isConnected || !group?.isConnected || !row.contains(group)
          || !group.querySelector(`.${moreButtonClass}`)
          || sessionInlineActionsMissing(group)) {
        if (row?.isConnected) needsScan = true;
        disposeSessionMoreMenu(menu);
      }
    });
    return needsScan;
  }

  function pruneRemovedSessionActions(mutations) {
    let relevantRemoval = false;
    const removedMenus = new Set();
    const menuSelector = `.${moreMenuClass}`;
    const actionSelector = `.${actionGroupClass}, .${moreButtonClass}, [data-codex-plus-row-action], ${menuSelector}`;
    for (const mutation of mutations || []) {
      for (const node of mutation.removedNodes) {
        if (node.nodeType !== 1 || (!node.matches(actionSelector) && !node.querySelector(actionSelector))) continue;
        relevantRemoval = true;
        if (node.matches(menuSelector)) removedMenus.add(node);
        node.querySelectorAll(menuSelector).forEach((menu) => removedMenus.add(menu));
      }
    }
    // 同步移动和按钮克隆替换在观察器回调前已完成，只依据最终连接状态判断。
    return relevantRemoval && pruneSessionMoreMenus(removedMenus);
  }

  function stopActionButtonEvent(row, button, event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    releaseDeleteFocus(row, button);
  }

  function installActionButtonEvents(row, button, onActivate) {
    ["pointerdown", "mousedown", "mouseup", "touchstart"].forEach((eventName) => {
      button.addEventListener(eventName, (event) => stopActionButtonEvent(row, button, event), true);
    });
    button.addEventListener("pointerenter", () => showActionButtonTooltip(button));
    button.addEventListener("pointerleave", hideActionButtonTooltip);
    button.addEventListener("focus", () => showActionButtonTooltip(button));
    button.addEventListener("blur", hideActionButtonTooltip);
    button.addEventListener("click", (event) => {
      hideActionButtonTooltip();
      onActivate(event);
    }, true);
  }

  function installMoreButtonEvents(row, button, onActivate) {
    ["pointerdown", "mousedown", "mouseup", "touchstart"].forEach((eventName) => {
      button.addEventListener(eventName, (event) => stopActionButtonEvent(row, button, event), true);
    });
    button.addEventListener("pointerup", onActivate, true);
    button.addEventListener("click", (event) => {
      hideActionButtonTooltip();
      stopActionButtonEvent(row, button, event);
    }, true);
  }

  function hideActionButtonTooltip() {
    document.querySelectorAll(`.${actionTooltipClass}`).forEach((node) => node.remove());
  }

  function closeSessionMoreMenus(exceptMenu = null) {
    document.querySelectorAll(`.${moreMenuClass}`).forEach((menu) => {
      if (menu !== exceptMenu) {
        closeSessionMoreMenu(menu);
      }
    });
  }

  function toggleSessionMoreMenu(row, button, menu) {
    const nextHidden = !menu.hidden;
    closeSessionMoreMenus(menu);
    menu.hidden = nextHidden;
    (nextHidden ? sessionMoreMenuPool() : document.body).appendChild(menu);
    row.classList.toggle("codex-session-more-open", !menu.hidden);
    button.setAttribute("aria-expanded", String(!menu.hidden));
  }

  function installSessionMoreMenuAutoClose(row, menu) {
    const group = menu.__codexSessionMoreGroup || menu.closest?.(`.${actionGroupClass}`);
    let closeTimer = null;
    const closeIfOutside = () => {
      window.clearTimeout(closeTimer);
      closeTimer = window.setTimeout(() => {
        closeTimer = null;
        if (menu.hidden) return;
        const active = document.activeElement;
        if (group?.matches?.(":hover") || menu.matches?.(":hover") || menu.contains(active)) return;
        closeSessionMoreMenu(menu);
      }, 80);
    };
    group?.addEventListener("pointerleave", closeIfOutside, true);
    menu.addEventListener("pointerleave", closeIfOutside, true);
    menu.addEventListener("focusout", closeIfOutside, true);
    menu.__codexSessionMoreCleanup = () => {
      window.clearTimeout(closeTimer);
      closeTimer = null;
      group?.removeEventListener("pointerleave", closeIfOutside, true);
      menu.removeEventListener("pointerleave", closeIfOutside, true);
      menu.removeEventListener("focusout", closeIfOutside, true);
    };
  }

  function updateSessionMoreMenuDirection(button, menu) {
    menu.classList.remove("codex-session-more-menu-open-up");
    const buttonRect = button.getBoundingClientRect();
    const estimatedMenuHeight = Math.max(80, menu.getBoundingClientRect().height || 76);
    if (buttonRect.bottom + 30 + estimatedMenuHeight > window.innerHeight - 8) {
      menu.classList.add("codex-session-more-menu-open-up");
    }
  }

  function positionSessionMoreMenu(button, menu) {
    const rect = button.getBoundingClientRect();
    const menuWidth = Math.max(104, menu.getBoundingClientRect().width || 104);
    const left = Math.min(window.innerWidth - menuWidth - 8, Math.max(8, rect.right - menuWidth));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(8, rect.bottom + 4)}px`;
  }

  function createSessionMoreMenuItem(label, icon, onActivate) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "codex-session-more-menu-item";
    item.innerHTML = `<span class="codex-session-more-menu-icon">${icon}</span><span>${label}</span>`;
    item.addEventListener("click", onActivate, true);
    return item;
  }

  function showActionButtonTooltip(button) {
    const label = button.dataset.codexActionLabel || button.getAttribute("aria-label") || "";
    if (!label) return;
    hideActionButtonTooltip();
    const tooltip = document.createElement("div");
    tooltip.className = actionTooltipClass;
    tooltip.textContent = label;
    document.body.appendChild(tooltip);
    const buttonRect = button.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    const gap = 8;
    const left = Math.min(
      window.innerWidth - tooltipRect.width - 8,
      Math.max(8, buttonRect.left + buttonRect.width / 2 - tooltipRect.width / 2),
    );
    const top = Math.min(
      window.innerHeight - tooltipRect.height - 8,
      buttonRect.bottom + gap,
    );
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(8, top)}px`;
  }

  // 把同一批克隆放在一次任务里，让菜单清理观察器只检查一次。
  const pendingActionRefreshes = [];
  function queueActionButtonRefresh(button, row, activate) {
    pendingActionRefreshes.push(() => refreshActionButton(button, row, activate));
    if (pendingActionRefreshes.length !== 1) return;
    setTimeout(() => {
      const batch = pendingActionRefreshes.splice(0);
      if (codexPlusInjectionStillCurrent()) batch.forEach(runScanStep);
    }, 0);
  }

  function refreshActionButton(originalButton, row, onActivate) {
    if (!originalButton.isConnected) return;
    const replacement = originalButton.cloneNode(true);
    installActionButtonEvents(row, replacement, onActivate);
    originalButton.replaceWith(replacement);
    return replacement;
  }

  // 会话行图标按钮的线性图标统一画在 16 栅格上，线宽 1.05、圆角端点：与 Codex
  // 原生「置顶 / 归档」所用 light-16 图标的笔画粗细和墨迹范围一致。原生如果换成
  // 描边图标，syncNativeSessionActionStyle 会按它的 stroke-width 换算后覆盖。
  const sessionActionIconStrokeWidth = "1.05";

  function sessionActionStrokeIconSvg(paths) {
    return `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="${sessionActionIconStrokeWidth}" stroke-linecap="round" stroke-linejoin="round" data-codex-session-action-icon="stroke">${paths}</svg>`;
  }

  function trashIconSvg() {
    return sessionActionStrokeIconSvg([
      '<path d="M2.5 4.5h11"></path>',
      '<path d="M6 4.5v-1a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1"></path>',
      '<path d="M3.75 4.5v8a1 1 0 0 0 1 1h6.5a1 1 0 0 0 1-1v-8"></path>',
      '<path d="M6.75 7v3.75"></path>',
      '<path d="M9.25 7v3.75"></path>',
    ].join(""));
  }

  function ellipsisIconSvg() {
    return '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="currentColor" data-codex-session-action-icon="fill"><circle cx="3.5" cy="8" r="1.1"></circle><circle cx="8" cy="8" r="1.1"></circle><circle cx="12.5" cy="8" r="1.1"></circle></svg>';
  }

  function configureSvgActionButton(button, label, svg) {
    button.setAttribute("aria-label", label);
    button.dataset.codexActionLabel = label;
    button.removeAttribute("title");
    // 原生按钮的图标包在一层 inner span 里（负责居中），这里保持同样结构，
    // 套用原生类名时 inner span 也一并换成原生的 inner 类名。
    button.innerHTML = `<span class="codex-session-action-inner">${svg}</span>`;
  }

  // Codex 原生按钮的外观由 CSS module 类名 + data-color / data-variant / data-size
  // 等属性共同决定，只抄 className 不够，这些属性要一起带上。
  const nativeSessionActionStyleAttributes = [
    "data-color", "data-variant", "data-size", "data-uniform", "data-pill",
    "data-squircle", "data-icon-size", "data-gutter-size",
  ];
  // 最近一次从原生按钮读到的样式快照；新建的按钮直接套用，不必等悬停。
  let nativeSessionActionStyle = null;

  function nativeSessionIconButtonFromRow(row) {
    for (const button of row?.querySelectorAll?.("button") || []) {
      if (button.closest(`.${actionGroupClass}, [data-codex-plus-ext]`)) continue;
      const label = `${button.getAttribute("aria-label") || ""} ${button.getAttribute("title") || ""}`;
      if (!/(pin|archive|置顶|归档)/i.test(label)) continue;
      // 只认纯图标按钮：归档二次确认的「确认」是带文字的危险色按钮，不能当样板。
      // 原生图标也可能不是内联 svg，等宽（data-uniform）的图标按钮同样可以当样板。
      if ((button.textContent || "").trim()) continue;
      if (!button.querySelector("svg") && !button.hasAttribute("data-uniform")) continue;
      if (button.getAttribute("data-color") === "danger") continue;
      return button;
    }
    return null;
  }

  function nativeSessionIconStrokeWidth(svg) {
    const stroked = svg?.matches?.("[stroke-width]") ? svg : svg?.querySelector?.("[stroke-width]");
    const width = Number.parseFloat(stroked?.getAttribute("stroke-width") || "");
    const viewBoxWidth = Number.parseFloat((svg?.getAttribute("viewBox") || "").trim().split(/[\s,]+/)[2] || "");
    if (!(width > 0) || !(viewBoxWidth > 0)) return "";
    return String(Math.round((width * 16 / viewBoxWidth) * 100) / 100);
  }

  function readNativeSessionActionStyle(button) {
    const className = typeof button?.className === "string" ? button.className.trim() : "";
    if (!className) return null;
    const attributes = {};
    nativeSessionActionStyleAttributes.forEach((name) => {
      if (button.hasAttribute(name)) attributes[name] = button.getAttribute(name);
    });
    const inner = Array.from(button.children).find((child) => child.tagName === "SPAN" && child.querySelector("svg"));
    const innerClassName = typeof inner?.className === "string" ? inner.className.trim() : "";
    const strokeWidth = nativeSessionIconStrokeWidth(button.querySelector("svg"));
    return {
      className, attributes, innerClassName, strokeWidth,
      key: JSON.stringify([className, attributes, innerClassName, strokeWidth]),
    };
  }

  function applyNativeSessionActionStyle(button, style = nativeSessionActionStyle) {
    if (!(button instanceof HTMLElement)) return;
    // 自己的类名（删除 / 更多的识别类）记在 dataset 上，换原生类名时始终保留。
    if (!button.dataset.codexActionClasses) button.dataset.codexActionClasses = button.className;
    if (!style || button.__codexNativeStyleKey === style.key) return;
    button.className = `${style.className} ${button.dataset.codexActionClasses}`;
    nativeSessionActionStyleAttributes.forEach((name) => button.removeAttribute(name));
    Object.entries(style.attributes).forEach(([name, value]) => button.setAttribute(name, value));
    const inner = button.querySelector(".codex-session-action-inner");
    if (inner) inner.className = `codex-session-action-inner ${style.innerClassName}`.trim();
    button.querySelectorAll('svg[data-codex-session-action-icon="stroke"]').forEach((svg) => {
      svg.setAttribute("stroke-width", style.strokeWidth || sessionActionIconStrokeWidth);
    });
    button.setAttribute("data-codex-native-style", "true");
    button.__codexNativeStyleKey = style.key;
  }

  function syncNativeSessionActionStyle(row) {
    const native = nativeSessionIconButtonFromRow(row);
    const style = native ? readNativeSessionActionStyle(native) : null;
    const changed = !!style && style.key !== nativeSessionActionStyle?.key;
    if (changed) nativeSessionActionStyle = style;
    if (!nativeSessionActionStyle) return;
    // 原生样式变了（Codex 改版或首次读到）就刷新所有行，否则只补当前行。
    const scope = changed ? document : actionGroupFromRow(row);
    scope?.querySelectorAll?.(`.${actionButtonClass}`)
      .forEach((button) => applyNativeSessionActionStyle(button));
  }

  function installNativeSessionActionStyleSync(row) {
    if (row.__codexNativeActionStyleSync) return;
    row.__codexNativeActionStyleSync = true;
    // 原生置顶 / 归档按钮多数只在悬停时挂载，当帧还没渲染出来，等下一帧再读。
    row.addEventListener("pointerenter", () => {
      window.requestAnimationFrame(() => {
        if (row.isConnected) syncNativeSessionActionStyle(row);
      });
    }, { passive: true });
  }

  /**
   * 会话行操作（ctx.registerRowAction / codexPlus.registerRowAction）：placement 为 "inline" 的画成行上常驻的图标按钮，
   * 其余进「…」菜单；surfaces 默认只在侧栏，含 "archived" 的也画在归档页的行上；声明 uncreated: true 的也画在
   * 尚未创建成功的会话行上。删除、导出等拓展都这样注册，这里只是宿主。增强总开关关闭时都不显示。
   */
  function sessionRowActionItems(surface = "sidebar") {
    if (codexPlusBackendSettings.enhancementsEnabled === false) return [];
    return codexPlusExtensionItems(codexPlusRegistry.rowActions)
      .filter((item) => (Array.isArray(item.surfaces) && item.surfaces.length ? item.surfaces : ["sidebar"]).includes(surface));
  }

  /** 行内按钮的图标：SVG 原样用，其余当文字字形。 */
  function sessionRowActionIconMarkup(icon) {
    const text = String(icon ?? "").trim();
    if (/^<svg[\s>]/i.test(text)) return text;
    const glyph = (text || "◇").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
    return `<span class="codex-session-action-glyph">${glyph}</span>`;
  }

  /** 拓展行操作的回调参数。归档页的行未必读得到会话 id，resolve() 必要时问 codex-max 按标题找。 */
  function sessionRowActionContext(row, extra = {}) {
    const archived = extra.archived === true;
    const ref = archived ? archivedRefFromRow(row) : sessionRefFromRow(row);
    return {
      row,
      session_id: ref.session_id,
      title: ref.title || row.getAttribute?.("data-app-action-sidebar-thread-title") || "",
      archived,
      resolve: () => (archived ? resolveArchivedThread(row) : Promise.resolve(sessionRefFromRow(row))),
      close: () => closeSessionMoreMenus(),
      ...extra,
    };
  }

  function attachButton(row, pendingLayouts) {
    const ref = sessionRefFromRow(row);
    const uncreated = !ref.session_id && isClientNewThreadId(row.getAttribute("data-app-action-sidebar-thread-id"));
    const items = sessionRowActionItems().filter((item) => ref.session_id
      || (uncreated && item.uncreated === true));
    const inlineItems = items.filter((item) => item.placement === "inline");
    // 菜单指纹：项变了（拓展注册 / 注销）就整组重建；空串表示没有菜单项，不渲染「…」按钮。
    const moreMenuKey = items.filter((item) => item.placement !== "inline").map((item) => `ext:${item.id}`).join("|");
    const inlineKey = inlineItems.map((item) => item.id).join("|");
    const needsMoreMenu = !!moreMenuKey;
    if (!inlineItems.length && !needsMoreMenu) {
      removeActionGroups(row);
      row.dataset.codexDeleteRow = "false";
      return;
    }
    const existingGroup = actionGroupFromRow(row);
    const existingMoreButton = existingGroup?.querySelector(`.${moreButtonClass}`);
    const groupReady = existingGroup?.dataset.codexActionGroupVersion === codexActionGroupVersion;
    const inlineReady = existingGroup?.dataset.codexInlineActionKey === inlineKey && !sessionInlineActionsMissing(existingGroup);
    const existingMenu = existingGroup?.__codexSessionMoreMenu;
    const menuReady = !needsMoreMenu || (existingMenu?.isConnected
      && existingMenu.__codexSessionMoreRow === row && existingMenu.__codexSessionMoreGroup === existingGroup
      && existingGroup.dataset.codexMoreMenuKey === moreMenuKey);
    if (groupReady && inlineReady && menuReady && needsMoreMenu === !!existingMoreButton) {
      return;
    }
    // 新行还没有菜单，不必逐行查找整个文档里的旧菜单。
    if (existingGroup || row.dataset.codexDeleteRow === "true") removeActionGroups(row);
    row.dataset.codexDeleteRow = "false";
    row.dataset.codexDeleteRow = "true";
    const group = document.createElement("div");
    group.className = actionGroupClass;
    group.setAttribute("data-codex-plus-ext", "session-actions");
    group.dataset.codexActionGroupVersion = codexActionGroupVersion;
    group.dataset.codexMoreMenuKey = moreMenuKey;
    group.dataset.codexInlineActionKey = inlineKey;
    if (needsMoreMenu) {
      const moreButton = document.createElement("button");
      moreButton.type = "button";
      moreButton.className = `${actionButtonClass} ${moreButtonClass}`;
      moreButton.setAttribute("aria-haspopup", "menu");
      moreButton.setAttribute("aria-expanded", "false");
      configureSvgActionButton(moreButton, "更多操作", ellipsisIconSvg());
      applyNativeSessionActionStyle(moreButton);
      const moreMenu = document.createElement("div");
      moreMenu.className = moreMenuClass;
      moreMenu.setAttribute("data-codex-plus-ext", "session-more-menu");
      moreMenu.setAttribute("role", "menu");
      moreMenu.hidden = true;
      // 会话行操作按注册顺序（order）追加。注册 / 注销会改变 moreMenuKey，
      // 触发整组重建并重新走一遍这里，所以拓展项不会因为重建而丢失。
      appendCodexPlusExtensionRowActions(moreMenu, row, moreButton);
      const openMoreMenu = (event) => {
        stopActionButtonEvent(row, moreButton, event);
        hideActionButtonTooltip();
        toggleSessionMoreMenu(row, moreButton, moreMenu);
        if (!moreMenu.hidden) {
          positionSessionMoreMenu(moreButton, moreMenu);
          updateSessionMoreMenuDirection(moreButton, moreMenu);
        }
      };
      installMoreButtonEvents(row, moreButton, openMoreMenu);
      group.appendChild(moreButton);
      moreMenu.__codexSessionMoreRow = row;
      moreMenu.__codexSessionMoreGroup = group;
      group.__codexSessionMoreMenu = moreMenu;
      sessionMoreMenuPool().appendChild(moreMenu);
      installSessionMoreMenuAutoClose(row, moreMenu);
    }
    inlineItems.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      // 拓展自己的类名在套原生样式之前加上，换原生类名时一并保留。
      button.className = [actionButtonClass, ...String(item.className || "").split(/\s+/).filter(Boolean)].join(" ");
      button.setAttribute("data-codex-plus-row-action", item.id);
      const label = String(item.label || item.id);
      configureSvgActionButton(button, label, sessionRowActionIconMarkup(item.icon));
      if (typeof item.onMount === "function") {
        runCodexPlusExtensionCallback(item.scriptKey, "rowAction.onMount", () => item.onMount({ button, row, session_id: ref.session_id }));
      }
      applyNativeSessionActionStyle(button);
      const activate = (event) => {
        stopActionButtonEvent(row, button, event);
        if (typeof item.onActivate !== "function") return;
        runCodexPlusExtensionCallback(item.scriptKey, "rowAction.onActivate", () =>
          item.onActivate(sessionRowActionContext(row, { button, event })));
      };
      installActionButtonEvents(row, button, activate);
      group.appendChild(button);
      queueActionButtonRefresh(button, row, activate);
    });
    row.appendChild(group);
    // 先套上原生按钮外观再量布局，避免尺寸在测量后才变化。
    syncNativeSessionActionStyle(row);
    installNativeSessionActionStyleSync(row);
    if (pendingLayouts) pendingLayouts.push({ row, group });
    else syncActionGroupLayout(row, group);
  }

  function tryAttachButton(row, pendingLayouts) {
    try {
      attachButton(row, pendingLayouts);
    } catch (error) {
      window.__codexSessionDeleteAttachButtonFailures = window.__codexSessionDeleteAttachButtonFailures || [];
      window.__codexSessionDeleteAttachButtonFailures.push(String(error?.stack || error));
    }
  }

  function reactArchivedThreadFromNode(node) {
    const reactKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"));
    let fiber = reactKey ? node[reactKey] : null;
    for (let depth = 0; fiber && depth < 20; depth += 1, fiber = fiber.return) {
      const props = fiber.memoizedProps || fiber.pendingProps || {};
      if (props.archivedThread?.id) return props.archivedThread;
      const childThread = props.children?.props?.archivedThread;
      if (childThread?.id) return childThread;
    }
    return null;
  }

  function archivedThreadFromRow(row) {
    for (const node of [row, ...row.querySelectorAll("*")]) {
      const thread = reactArchivedThreadFromNode(node);
      if (thread?.id || thread?.sessionId) return thread;
    }
    return null;
  }

  function archivedRefFromRow(row) {
    const archivedThread = archivedThreadFromRow(row);
    if (archivedThread?.id || archivedThread?.sessionId) {
      return { session_id: archivedThread.id || archivedThread.sessionId, title: archivedThread.title || row.querySelector(".truncate.text-base")?.textContent?.trim() || "Untitled session" };
    }
    const sidebarRef = sessionRefFromRow(row);
    if (sidebarRef.session_id) return sidebarRef;
    const titleNode = row.querySelector(".truncate.text-base, [data-thread-title], a, div");
    const title = ((titleNode || row).textContent || "Untitled session")
      .replace("取消归档", "")
      .replace("删除", "")
      .replace(/\d{4}年\d{1,2}月\d{1,2}日.*$/, "")
      .replace(/\s+·\s+.*$/, "")
      .trim()
      .slice(0, 160);
    return { session_id: "", title };
  }

  async function resolveArchivedThread(row) {
    const ref = archivedRefFromRow(row);
    if (ref.session_id) return ref;
    const resolved = await postJson("/archived-thread", { title: ref.title });
    return resolved?.session_id ? resolved : ref;
  }

  function stopArchivedButtonEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  /** 归档页的行：surfaces 含 "archived" 的会话行操作画成「取消归档」旁的文字按钮。 */
  function attachArchivedPageDeleteButton(row) {
    const items = sessionRowActionItems("archived");
    row.querySelectorAll("[data-codex-archive-row-action]").forEach((button) => button.remove());
    row.dataset.codexArchiveDeleteRow = "false";
    if (!items.length) return;
    const unarchiveButton = Array.from(row.querySelectorAll("button")).find((button) => (button.textContent || "").trim() === "取消归档");
    if (!unarchiveButton) return;
    row.dataset.codexArchiveDeleteRow = "true";
    row.dataset.codexArchiveRowActionsVersion = codexArchiveRowActionsVersion;
    let insertionPoint = unarchiveButton;
    items.forEach((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = ["codex-archive-delete-all", "codex-archive-row-button", ...String(item.className || "").split(/\s+/).filter(Boolean)].join(" ");
      button.dataset.codexArchiveRowAction = item.id;
      button.textContent = String(item.label || item.id);
      ["pointerdown", "mousedown", "mouseup", "touchstart"].forEach((eventName) => {
        button.addEventListener(eventName, stopArchivedButtonEvent, true);
      });
      button.addEventListener("click", (event) => {
        stopArchivedButtonEvent(event);
        if (typeof item.onActivate !== "function") return;
        runCodexPlusExtensionCallback(item.scriptKey, "rowAction.onActivate", () =>
          item.onActivate(sessionRowActionContext(row, { archived: true, button, event })));
      }, true);
      insertionPoint.insertAdjacentElement("afterend", button);
      insertionPoint = button;
    });
  }

  function conversationRoot() {
    return document.querySelector(".thread-scroll-container") || document.querySelector("main") || document.querySelector('[role="main"]');
  }

  function nodeOrAncestorLooksLikeCodexUserBubble(node) {
    if (node.nodeType !== 1) return false;
    const className = String(node.className || "");
    if (className.includes("bg-token-foreground/5") && node.parentElement?.classList?.contains("items-end")) return true;
    const bubble = node.closest?.("[class*='bg-token-foreground/5']");
    return !!bubble?.parentElement?.classList?.contains("items-end");
  }

  function nodeLooksLikeCodexUserBubble(node) {
    if (nodeOrAncestorLooksLikeCodexUserBubble(node)) return true;
    return !!node.querySelector?.(".group.flex.w-full.flex-col.items-end.justify-end.gap-1 > [class*='bg-token-foreground/5']");
  }

  function scrollerViewportTop(scroller) {
    if (scroller === document.scrollingElement || scroller === document.documentElement || scroller === document.body) return 0;
    return scroller.getBoundingClientRect().top;
  }

  function nearestScrollableAncestor(node) {
    for (let current = node?.parentElement; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) return current;
    }
    return document.querySelector(".thread-scroll-container") || document.scrollingElement || document.documentElement;
  }

  function removeLegacyCodexServiceTierBadges() {
    document.querySelectorAll(`[data-codex-service-tier-badge="true"]`).forEach((badge) => badge.remove());
  }
  /**
   * 对外接口层：window.codexPlus
   *
   * 第三方用户脚本不认识 codex-max 内部的闭包函数，只能通过这个对象调用能力。
   * 设计要点：
   *
   *   1. 只挂一个全局名。之前 42 个 window.__codexPlus* 里绝大多数是补丁哨兵，
   *      对外没有价值；新能力统一收进这里，避免命名空间继续发散。
   *   2. 注册表持久、DOM 瞬态。每个 register* 只把数据写进注册中心，渲染由消费方
   *      负责。第三方不需要关心宿主何时重建（overlay 重开、会话行重建）。
   *   3. 失败隔离。第三方回调一律经 runCodexPlusExtensionCallback 包一层，抛错
   *      记进该脚本的状态通道，不会让 codex-max 自己的 UI 白屏。
   *
   * 这个分片必须在 renderer-inject 内部的所有 UI 消费方之前执行，因为它只做定义、
   * 不读 DOM；实际挂载发生在 99-tail 之前，那时所有依赖函数都已可用。
   */
  const codexPlusExtensionApiVersion = 1;
  const codexPlusExtensionAdapterVersion = "1.2.0";

  /** 类名与属性契约。一旦发布不再更名，新增用新名字。 */
  const codexPlusExtensionConstants = {
    pageClass: codexPlusPageClass,
    pageNavAttribute: "data-codex-plus-page-nav",
    railSelector: codexPlusRailSelector,
    railDestinationSelector: codexPlusRailDestinationSelector,
    actionGroupClass,
    moreMenuClass,
    toastClass: "codex-delete-toast",
    // 拓展自己插入的节点必须带这个属性，值是该脚本的 key。
    // 扫描调度靠它把拓展的写入排除在自喂循环之外（issue #1960）。
    extensionAttribute: "data-codex-plus-ext",
  };

  /**
   * 路由白名单。未在此声明的路由即使后端支持也不允许拓展调用。
   *
   * 刻意做成白名单而不是黑名单：新增路由时默认不可用，需要显式决定是否开放，
   * 避免内部路由（例如 `/settings/set`、`/manager/open-transient`）被顺手暴露出去。
   */
  const codexPlusExtensionRoutes = new Set([
    "/diagnostics/log",
    "/thread-usage-history",
    "/usage/history",
    "/usage/rate-limits",
    "/plugins/installed",
    "/plugins/read",
    "/usage/executions",
    // Daily 固定 schema 的消费者封存；写入只影响其独立数据库。
    "/usage/archive",
    "/archived-thread",
    "/export-markdown",
    "/user-scripts/list",
    // 显式开放：给拓展注入 overlay 等独立 Codex 页面，不暴露任意 CDP 方法。
    "/cdp/targets",
    "/cdp/evaluate",
    // 只读：最近已完成的模型请求（模型、耗时、供应商、token、成败），写「请求提示」这类功能用。
    "/request-log/recent",
    // 只读：当前会话最近的 token 事件（读 rollout 尾部，可秒级轮询），与内置用量状态栏同源。
    "/thread-usage-live",
    // 内存守护：本机进程采样只读；回收只让 Codex 页面做一次 JS 垃圾回收，不结束进程。
    "/memory/stats",
    "/memory/reclaim",
    // 深度回收会重新加载 Codex 页面；结束残留进程只对 ppid 1 的可疑 Codex 子进程发 SIGTERM。
    "/memory/reclaim-deep",
    "/memory/orphans/terminate",
    // 只打开 codex-max 界面并落到指定页（内存守护的 SSH 隧道分组跳到「服务器」）。
    "/manager/open",
    // 只读：codex-max 版本与连接状态。
    "/backend/status",
    // 只读：设置的公开子集（codex-max 与 Codex 版本、增强总开关），不含整份设置。
    "/settings/public",
    // 只读：模型目录（模型列表与每模型元数据，含上下文窗口），去掉了来源地址与本机路径。
    "/model-catalog/public",
  ]);

  /** 单次调用的默认超时，略短于桥接自身的 26s，让拓展先拿到可读的错误。 */
  const codexPlusExtensionCallTimeoutMs = 26000;

  /**
   * 只读轮询路由的合并窗口（毫秒）。
   *
   * 拓展面板普遍用 setInterval 轮询这几个只读接口，每个面板各轮一次就是一次独立的桥
   * 往返，而后端每条请求都要走一遍 JSON 编解码。实测 /request-log/recent 58 次/分钟、
   * /thread-usage-live 37 次/分钟，几乎全是同一 payload 的重复请求。
   * 窗口内同参调用复用同一次桥请求：拓展拿到的仍是真实数据，最多晚一个窗口的延迟，
   * 后端与桥的往返次数按窗口长度下降一个量级。
   * 共用的只是那一次请求：结果每个调用方各拿一份拷贝（一方原地 sort / reverse 改不到别人），
   * 超时各算各的（先到者的 options.timeout 不套给后来的）。
   */
  const codexPlusExtensionCoalesceWindowMs = new Map([
    // 实测这些面板的轮询间隔在 1~1.5 秒，窗口必须比它长才有合并效果；
    // 对「最近请求 / 实时用量」这类只读展示，两秒的滞后看不出来。
    ["/request-log/recent", 2000],
    ["/thread-usage-live", 2000],
    ["/backend/status", 2200],
    ["/thread-usage-history", 3000],
    ["/settings/public", 5000],
    ["/model-catalog/public", 30000],
    ["/cdp/targets", 5000],
  ]);

  /**
   * route + payload 指纹 → { at, windowMs, request }。request 是那一次桥请求（不带超时），只在窗口内复用，过期即重发。
   * 过期的条目到点删掉；payload 带变化值（时间戳、游标）时指纹各不相同，另设一个条数上限，超了先丢最早的。
   */
  const codexPlusExtensionCallCache = new Map();
  const codexPlusExtensionCallCacheLimit = 64;

  function codexPlusExtensionCallCacheKey(route, payload) {
    try {
      return `${route}\u0000${JSON.stringify(payload ?? {})}`;
    } catch {
      return "";
    }
  }

  /** 只在缓存里还是这一条时才删：同一个指纹可能已经换成了新一次请求。 */
  function codexPlusExtensionCallCacheDrop(cacheKey, entry) {
    if (codexPlusExtensionCallCache.get(cacheKey) === entry) codexPlusExtensionCallCache.delete(cacheKey);
  }

  function codexPlusExtensionCallCacheStore(cacheKey, entry) {
    // 后台标签页里定时器会被钳得很慢：放新条目时顺手把已经过期的清掉。
    for (const [key, cached] of codexPlusExtensionCallCache) {
      if (entry.at - cached.at >= cached.windowMs) codexPlusExtensionCallCache.delete(key);
    }
    // 先删再放：Map 按插入顺序排，超上限时丢的才是最早的那条。
    codexPlusExtensionCallCache.delete(cacheKey);
    codexPlusExtensionCallCache.set(cacheKey, entry);
    while (codexPlusExtensionCallCache.size > codexPlusExtensionCallCacheLimit) {
      codexPlusExtensionCallCache.delete(codexPlusExtensionCallCache.keys().next().value);
    }
    // 轮询停了以后不会再有新条目来触发清理，所以每条到点自己删，响应体不会一直留着。
    const timer = setTimeout(() => codexPlusExtensionCallCacheDrop(cacheKey, entry), entry.windowMs);
    // Node 测试环境里不让这个定时器拖住进程；浏览器的定时器 id 是数字，没有 unref。
    if (typeof timer?.unref === "function") timer.unref();
  }

  /** 交给调用方的结果拷贝。桥的结果都是 JSON 形状；万一拷不了，宁可共用也不让调用失败。 */
  function codexPlusExtensionCopyResult(value) {
    if (!value || typeof value !== "object") return value;
    try {
      return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
    } catch {
      return value;
    }
  }

  /**
   * 调用后端。
   *
   * 直接暴露 __codexSessionDeleteBridge 有三个问题：名字语义错位（它早就不只用于
   * 会话删除）、没有超时、错误风格不统一（路由层返回 {status:"failed"}，浮层面板
   * 返回 {error}）。这里统一成 Promise reject，让拓展用 try/catch。
   */
  async function readLocalCodexResource(method, params = {}) {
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
  }

  function codexPlusExtensionCall(route, payload = {}, options = {}, declared = false, scriptKey = "") {
    if (typeof route !== "string" || !codexPlusExtensionRoutes.has(route)) {
      return Promise.reject(new Error(`未开放的路由：${route}`));
    }
    // 原生插件信息只对明确声明了对应路由的包开放。
    if (["/plugins/read", "/plugins/installed"].includes(route) && !declared) {
      return Promise.reject(new Error("需要在拓展清单中声明此路由"));
    }
    if (route === "/plugins/installed") {
      return codexPlusExtensionCallOnce(route, {}, options, () => readLocalCodexResource("plugin/installed"));
    }
    if (route === "/plugins/read") {
      const { pluginName, marketplacePath } = payload ?? {};
      if (typeof pluginName !== "string" || !pluginName || (marketplacePath != null && typeof marketplacePath !== "string")) {
        return Promise.reject(new Error("插件名称或来源无效"));
      }
      return codexPlusExtensionCallOnce(route, {}, options, () =>
        readLocalCodexResource("plugin/read", { pluginName, marketplacePath }));
    }
    // 仅允许读取本机额度，包不能指定原生请求名、账号或参数。
    if (route === "/usage/rate-limits") {
      return codexPlusExtensionCallOnce(route, {}, options, () => readLocalCodexResource("account/rateLimits/read"));
    }
    const bridge = typeof codexMaxHostBridge === "function"
      ? (route, payload) => codexMaxHostBridge(route, payload, scriptKey)
      : window.__codexSessionDeleteBridge;
    if (typeof bridge !== "function") {
      return Promise.reject(new Error("Codex 页面尚未连接，请稍后重试"));
    }
    const windowMs = codexPlusExtensionCoalesceWindowMs.get(route);
    const cacheKey = windowMs ? codexPlusExtensionCallCacheKey(route, [scriptKey, payload]) : "";
    if (!windowMs || !cacheKey) return codexPlusExtensionCallOnce(route, payload, options, bridge);
    const now = Date.now();
    let entry = codexPlusExtensionCallCache.get(cacheKey);
    if (!entry || now - entry.at >= windowMs) {
      const fresh = { at: now, windowMs, request: codexPlusExtensionBridgeRequest(route, payload, bridge) };
      entry = fresh;
      codexPlusExtensionCallCacheStore(cacheKey, fresh);
      // 失败不留在缓存里：否则一次偶发错误会在一个窗口内被放大给所有轮询者。
      fresh.request.catch(() => codexPlusExtensionCallCacheDrop(cacheKey, fresh));
    }
    const shared = entry;
    return codexPlusExtensionAwaitRequest(shared.request, route, options, {
      // 有人等到超时说明这次请求卡住了：不再让后来的调用方接着等它，下一次调用重新发。
      onTimeout: () => codexPlusExtensionCallCacheDrop(cacheKey, shared),
    });
  }

  /** 发一次桥请求，不带超时。路由层的 {status:"failed"}、浮层面板的 {error} 统一成 reject。 */
  function codexPlusExtensionBridgeRequest(route, payload, bridge) {
    return Promise.resolve(bridge(route, payload)).then(
      (result) => {
        if (result?.status === "failed" || result?.error) {
          throw new Error(result.message || result.error || `${route} 调用失败`);
        }
        return result;
      },
      (error) => {
        throw error instanceof Error ? error : new Error(String(error));
      },
    );
  }

  /**
   * 按调用方自己的超时等一次桥请求。给了 shared（这次请求是合并缓存里共用的）时，结果拷一份再交出去，
   * 超时那一刻回调 shared.onTimeout。
   */
  function codexPlusExtensionAwaitRequest(request, route, options, shared = null) {
    const timeout = Number.isFinite(options?.timeout) ? Number(options.timeout) : codexPlusExtensionCallTimeoutMs;
    return new Promise((resolve, reject) => {
      let timedOut = false;
      // 桥接协议没有 cancel 通道，超时只能放弃等待，服务端任务仍会跑完。
      const timer = setTimeout(() => {
        timedOut = true;
        shared?.onTimeout();
        reject(new Error(`调用 ${route} 超时`));
      }, timeout);
      request.then(
        (result) => {
          // 已经超时放弃的调用方不用再为它拷一份。
          if (timedOut) return;
          clearTimeout(timer);
          resolve(shared ? codexPlusExtensionCopyResult(result) : result);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  /** 真正发起一次桥调用（不做合并）。 */
  function codexPlusExtensionCallOnce(route, payload, options, bridge) {
    return codexPlusExtensionAwaitRequest(codexPlusExtensionBridgeRequest(route, payload, bridge), route, options);
  }

  /**
   * 当前脚本的 key。
   *
   * wrap_script 只在脚本初始化期间把 currentKey 设为脚本 key，异步回调里就是 null。
   * 而拓展完全可能在 await 之后才注册 UI，所以不能只看 currentKey——那样这些项会
   * 丢失归属，出问题时无法定位到是哪个脚本，扫描调度也认不出它的节点。
   * 这里保留 options.scriptKey 作为显式覆盖，默认回退到 currentKey。
   */
  function codexPlusCurrentExtensionScriptKey(options) {
    return options?.scriptKey || window.__codexPlusUserScripts?.currentKey || "";
  }

  /** 注册一个带 order 的拓展项，统一处理 id 前缀与失败上报。 */
  function codexPlusRegisterExtensionItem(kind, registry, definition, options = {}) {
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const id = `${scriptKey}:${kind}:${options.id || codexPlusExtensionIdSeed()}`;
    const dispose = registerCodexPlusExtension(kind, registry, id, definition, scriptKey);
    // 注册后立刻让所有入口重画一次，否则用户要等下一次 scan 才看得到新项。
    codexPlusRefreshExtensionHosts();
    return () => {
      dispose();
      codexPlusRefreshExtensionHosts();
    };
  }

  let codexPlusExtensionIdCounter = 0;
  function codexPlusExtensionIdSeed() {
    codexPlusExtensionIdCounter += 1;
    return `item-${codexPlusExtensionIdCounter}`;
  }

  /**
   * 通知各消费方重画。
   *
   * 每个消息都可能有消费方尚未初始化（例如浮层面板按需注入、overlay 未打开），
   * 所以逐项 try/catch，任何一个不存在或抛错都不影响其余。
   */
  function codexPlusRefreshExtensionHosts() {
    codexPlusRefreshExtensionHostsNow();
    scheduleCodexPlusExtensionHostsCatchUp();
  }

  /**
   * 页面刚加载时拓展往往先于 Codex 的界面注册：注册那一刻输入框、侧栏、顶栏还没渲染，立即刷新没有地方挂。
   * 首页静止时扫描也不会再跑，所以注册 / 撤销后再在 0.5、2、5 秒各补刷一次。连续注册共用同一组定时器；
   * 各刷新按指纹幂等，界面没变时不动 DOM。
   */
  let codexPlusExtensionHostsCatchUpTimers = [];
  function scheduleCodexPlusExtensionHostsCatchUp() {
    for (const timer of codexPlusExtensionHostsCatchUpTimers) clearTimeout(timer);
    codexPlusExtensionHostsCatchUpTimers = [500, 2000, 5000].map((delay) => setTimeout(codexPlusRefreshExtensionHostsNow, delay));
  }

  function codexPlusRefreshExtensionHostsNow() {
    for (const refresh of [
      refreshCodexPlusPageNav,
      refreshCodexPlusRailNavigation,
      refreshCodexPlusComposerActions,
      refreshCodexPlusMessageSlots,
      refreshCodexPlusSidePanels,
      refreshCodexPlusUiSlots,
      refreshExtensionSessionRows,
      refreshCodexPlusExtensionMenu,
    ]) {
      try {
        refresh?.();
      } catch {}
    }
  }

  /**
   * 已打开的菜单里补上／摘掉拓展项。
   *
   * 菜单是打开时一次性构建的 innerHTML，注册发生在它打开之后时不会自动出现。
   * 这里只处理「已打开」这一种情况：整块替换掉带 data-codex-plus-ext-menu 的容器。
   * 菜单没打开时什么都不做——下次打开自然会带上。
   */
  function refreshCodexPlusExtensionMenu() {
    const overlay = document.querySelector(".codex-plus-modal-overlay, .codex-plus-page-overlay");
    if (!overlay) return;
    const panel = overlay.querySelector('[data-codex-plus-panel="home"]');
    if (!panel) return;
    panel.querySelector("[data-codex-plus-ext-menu]")?.remove();
    const markup = renderCodexPlusExtensionMenuRows();
    // 设置页按分组分页后，拓展项放在「拓展设置」那一组里；有没有拓展项决定左栏里有没有这一组。
    const host = panel.querySelector("[data-codex-plus-ext-menu-host]") || panel;
    if (markup) host.insertAdjacentHTML("beforeend", markup);
    if (typeof refreshCodexPlusSettingsNav === "function") refreshCodexPlusSettingsNav();
  }

  /** 会话行按钮重画：让扫描在下一轮把这些行重建，从而带上拓展的项。 */
  function refreshExtensionSessionRows() {
    try {
      // 先给所有行装好按钮再统一量一次布局：逐行「写入 → 立即测量」每行都会强制整页重排，
      // 侧栏会话多、页面大时启动阶段实测要卡十几秒。
      const layouts = [];
      sessionRows().forEach((row) => {
        const group = actionGroupFromRow(row);
        if (group) delete group.dataset.codexActionLayoutStable;
        // 「…」按钮只在有菜单项时出现：拓展注册 / 注销会话行操作后立刻按新指纹
        // 重建（或摘掉）这一行的按钮组，不用等下一次扫描。
        tryAttachButton(row, layouts);
      });
      syncActionGroupLayouts(layouts);
      archivedPageRows().forEach(attachArchivedPageDeleteButton);
    } catch {}
  }

  /**
   * 注册一个整页视图，并自动配一个图标栏入口。
   *
   * 内置的两个页面（codex-max / 任务面板）都是「rail 入口 + 整页」的形态，
   * 第三方页面沿用同一种形态，用户才不会在弹窗里找入口。抽成独立函数是因为
   * codexPlus.registerPage 与插件内核的 ctx.registerPage 共用这一套逻辑。
   */
  function codexPlusRegisterExtensionPage(definition, options = {}) {
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const pageId = `${scriptKey}:page:${options.id || codexPlusExtensionIdSeed()}`;
    const disposePage = registerCodexPlusExtension("page", codexPlusRegistry.pages, pageId, definition, scriptKey);
    // 入口与页面成对存在：页面没了，入口也该消失，否则点了没有任何反应。
    const entry = {
      ...definition,
      label: options.navLabel || definition.navLabel || definition.title || pageId,
      icon: options.icon || definition.icon,
      pageId,
      order: Math.max(1000, Number.isFinite(options.order) ? Number(options.order) : 0),
    };
    // 两个已发布的独立页面只登记在 codex-max → 功能。普通拓展和显式隐藏的页面沿用原契约。
    // 使用包和页面的稳定 ID，避免按本地化标题匹配或让同名脚本占用入口。
    if (options.nav !== false && scriptKey === `installed:${options.id}`
        && (options.id === "usage-dashboard" || options.id === "task-board")) {
      const key = options.id;
      entry.scriptKey = scriptKey;
      codexPlusRegistry.featurePages.set(key, entry);
      refreshCodexPlusSettingsNav();
      return () => {
        if (codexPlusRegistry.featurePages.get(key) !== entry) return;
        codexPlusRegistry.featurePages.delete(key);
        disposePage();
        refreshCodexPlusSettingsNav();
      };
    }
    const navId = `${scriptKey}:navEntry:${pageId}`;
    let disposeNav = null;
    try {
      // options.nav === false：只要页面、不要图标栏入口（例如从 Codex 设置页里打开的拓展分区）。
      if (options.nav !== false) disposeNav = registerCodexPlusExtension("navEntry", codexPlusRegistry.navEntries, navId, entry, scriptKey);
    } catch {
      // 入口注册失败（配额满）时页面本身仍可用，不要回滚已成功的页面注册。
    }
    codexPlusRefreshExtensionHosts();
    return () => {
      try {
        disposeNav?.();
      } catch {}
      disposePage();
      codexPlusRefreshExtensionHosts();
    };
  }

  /**
   * 构建对外对象。
   *
   * 拆成函数而不是直接字面量，是为了让 99-tail 之前的挂载点能按顺序装配：
   * 依赖的函数都已在同一闭包里，此处只做引用。
   */
  function buildCodexPlusExtensionApi() {
    return {
      version: codexPlusExtensionAdapterVersion,
      apiVersion: codexPlusExtensionApiVersion,
      /** 当前宿主，固定是 "codex"。老版本没有这个成员，判断时写 `codexPlus.host ?? "codex"`。 */
      host: "codex",
      /**
       * 某个接口 / 挂载点在当前宿主可不可用，例如 supports("registerComposerAction")、supports("registerSlot:composer.above")。
       */
      supports(name) {
        const [member, detail] = String(name || "").split(":");
        if (member === "registerSlot" && detail !== undefined) return codexPlusUiSlotNames.includes(detail);
        // 从挂好的对象上查，不靠 this：拓展可能把 supports 解构出来单独调。
        return typeof window.codexPlus?.[member] === "function";
      },
      constants: codexPlusExtensionConstants,
      // 用 getter 而不是快照：脚本初始化结束后再读也能拿到自己的 key。
      get script() {
        const key = codexPlusCurrentExtensionScriptKey();
        return { key, manifest: codexPlusExtensionManifest(key) };
      },

      /** 创建一个拓展实例：ctx 上的注册都随实例卸载自动撤销，见 91-extension-runtime.js。 */
      extension: codexPlusCreateExtension,
      /** 早期名称。已有拓展（包括对话里生成的）在用，保留为别名。 */
      plugin: codexPlusCreateExtension,

      /** 当前已提供的服务：[{ name, owner }]。取值请在拓展里 inject 或 ctx.get。 */
      services() {
        return [...codexPlusServices.entries()].map(([name, entry]) => ({ name, owner: entry.owner }));
      },

      /** 当前打开的 Codex 会话 id；首页、新对话还没有 id 时为空串。 */
      currentSessionId() {
        return codexPlusCurrentSessionId();
      },
      /**
       * 当前打开的 Codex 会话：{ id, title, hostId, remote }。hostId 是会话所在的主机（本机为 "local"），
       * remote 表示远程 / SSH 会话（本机会话日志里没有它的用量）。没有会话时 id 为空串。
       */
      currentSession() {
        const ref = typeof currentSessionRef === "function" ? currentSessionRef() || {} : {};
        const hostId = String(ref.host_id || "local");
        return Object.freeze({ id: String(ref.session_id || ""), title: String(ref.title || ""), hostId, remote: hostId !== "local" });
      },


      /** 显示提示。type: info | success | warn | error */
      toast(message, options) {
        return runCodexPlusExtensionCallback(
          codexPlusCurrentExtensionScriptKey(),
          "toast",
          () => showToast(String(message ?? ""), options || {}),
        );
      },

      /** 调用后端白名单路由，失败时 reject。 */
      call: (route, payload, options) => codexPlusExtensionCall(route, payload, options),

      /**
       * 注册斜杠命令：在输入框输入「/name 参数」回车时调用 run(args, { editor, insertText, setText, toast })，
       * 输入框随后清空；输入「/」时在输入框上方提示匹配的拓展命令，Tab 补全。
       */
      registerCommand(definition, options = {}) {
        return codexPlusRegisterExtensionCommand(definition, options);
      },

      /**
       * 在输入区（发送按钮所在那一行）加一个图标按钮。
       * onActivate({ editor, insertText, close }) 中 insertText(text) 把文字插入当前输入框。
       */
      registerComposerAction(definition, options = {}) {
        return codexPlusRegisterExtensionItem("composerAction", codexPlusRegistry.composerActions, definition, options);
      },

      /**
       * 在每条对话消息的操作行（复制、编辑按钮旁）加一个图标按钮。
       * roles 限定 "user" / "assistant"；visible(message) 返回 false 时这条消息不显示；
       * onActivate({ message, close }) 里 message = { role, id, turnId, conversationId, text, element }。
       */
      registerMessageAction(definition, options = {}) {
        return codexPlusRegisterExtensionItem("messageAction", codexPlusRegistry.messageActions, definition, options);
      },

      /**
       * 在每条对话消息的正文下方挂一块内容：render({ message, container }) 往 container 里画。
       * 消息文字变化（流式输出）时会清空 container 重新调用；container 留空则不占位。
       */
      registerMessageDecoration(definition, options = {}) {
        return codexPlusRegisterExtensionItem("messageDecoration", codexPlusRegistry.messageDecorations, definition, options);
      },

      /**
       * 注册右侧面板：顶栏右侧出现一个开关按钮，打开时 Codex 主区域往左让出面板宽度。
       * render({ container, close }) 每次打开都调用，可返回清理函数（关闭时调用）。
       * 返回的撤销函数上带 open() / close() / toggle()。
       */
      registerSidePanel(definition, options = {}) {
        return codexPlusRegisterExtensionSidePanel(definition, options);
      },

      /**
       * 往 Codex 界面的固定位置放内容：slot 为 composer.above、thread.top、thread.bottom、sidebar.top、
       * sidebar.bottom、titlebar。render({ container, slot }) 在容器新建时调用（Codex 重建 DOM 后会再调），
       * 可返回清理函数。返回的撤销函数上带 refresh() 强制重画。
       */
      registerInputTrigger(definition, options = {}) {
        return codexPlusRegisterInputTrigger(definition, options);
      },
      registerShortcut(definition, options = {}) {
        return codexPlusRegisterShortcut(definition, options);
      },
      registerTheme(definition, options = {}) {
        return codexPlusRegisterTheme(definition, options);
      },
      ask(question) {
        return codexPlusAsk(question);
      },
      registerSlot(definition, options = {}) {
        return codexPlusRegisterExtensionSlot(definition, options);
      },
      /** 对话里的工具调用 / 命令条目末尾挂内容：tools / kinds 过滤，render({ container, call })。 */
      registerToolView(definition, options = {}) {
        return codexPlusRegisterToolView(definition, options);
      },
      /** codex-max 设置页左栏加一组，选中时 render({ container, close }) 画右边内容，可返回清理函数（切走或关页时调用）。 */
      registerSettingsSection(definition, options = {}) {
        return codexPlusRegisterSettingsSection(definition, options);
      },

      /**
       * 「拓展」页面里本拓展详情下方的设置面板（每个拓展一个）：render({ container, config, saveConfig }) 每次打开详情都调用，
       * 可返回清理函数。saveConfig(values) 只存本拓展清单 config 里声明过的项，回生效配置。
       */
      registerSettingsPanel(definition, options = {}) {
        return codexPlusRegisterSettingsPanel(definition, options);
      },

      /** 在会话行「更多操作」里加一项。 */
      registerRowAction(definition, options = {}) {
        return codexPlusRegisterExtensionItem("rowAction", codexPlusRegistry.rowActions, definition, options);
      },

      /** 加一个图标栏入口（点击后走 registerPage 注册的页面）。 */
      registerNavEntry(definition, options = {}) {
        return codexPlusRegisterExtensionItem("navEntry", codexPlusRegistry.navEntries, definition, options);
      },

      /**
       * 在 codex-max 菜单的「主页」面板里加一行。
       *
       * 两种形态，按 definition 里给的字段决定：
       *   - 开关：给 `onChange(next)`，可选 `toggleValue()` 提供当前值
       *   - 按钮：给 `onActivate({ close })`
       *
       * 这些是 codex-max 自己的设置面板，改动会立刻反映到当前打开的菜单上；
       * 菜单重新打开时会从 `toggleValue()` 重新读一次状态。
       */
      registerMenuItem(definition, options = {}) {
        return codexPlusRegisterExtensionItem("menuItem", codexPlusRegistry.menuItems, definition, options);
      },

      /**
       * 注册一个整页视图。
       *
       * 同时自动配一个图标栏入口——内置的两个页面（codex-max / 任务面板）
       * 都是「rail 入口 + 整页」的形态，第三方页面沿用同一种形态，用户才不会
       * 在弹窗里找入口。`options.navLabel` / `options.icon` 控制入口外观。
       *
       * render 每次打开都被重新调用，不要缓存 DOM（见本文件顶部的生命周期约定）。
       */
      registerPage(definition, options = {}) {
        return codexPlusRegisterExtensionPage(definition, options);
      },

      /** 注册清理函数，热重载时逆序执行。 */
      onCleanup(cleanup) {
        return window.__codexPlusUserScripts?.registerCleanup?.(cleanup);
      },

      /** 主动上报失败，供异步阶段的错误使用（同步阶段由 wrap_script 捕获）。 */
      fail(error) {
        codexPlusMarkExtensionFailure(
          window.__codexPlusUserScripts?.currentKey,
          String(error?.stack || error?.message || error),
        );
      },
    };
  }

  /**
   * ctx.native：宿主内部能力，供从宿主迁出的会话类拓展使用。清单须声明 "permissions": { "native": true }。
   * 这些是 Codex 内部模块与 codex-max 页面运行时的原样函数，随 Codex 版本变化，没有兼容承诺。
   * postJson 只放行清单 permissions.routes 里声明过的后端路由。
   */
  function codexPlusNativeAccess(manifest, isDisposed, track, scriptKey) {
    codexPlusNativeUsers.add(scriptKey);
    track(() => codexPlusNativeUsers.delete(scriptKey));
    const routes = Array.isArray(manifest?.permissions?.routes) ? manifest.permissions.routes : [];
    const live = (fn) => (...args) => {
      if (isDisposed()) throw new Error("拓展已停用");
      return fn(...args);
    };
    return Object.freeze({
      selectors,
      buttonClass,
      services: live(() => codexHostServices()),
      loadModule: live((prefix) => loadCodexAppModule(prefix)),
      loadOptionalModule: live((prefix) => loadOptionalCodexAppModule(prefix)),
      serviceTierDispatcherFromModule: (module) => codexServiceTierDispatcherFromModule(module),
      findQueryClient: () => findCodexQueryClient(),
      sessionRows: (...args) => sessionRows(...args),
      sessionRefFromRow: (row) => sessionRefFromRow(row),
      sessionHostEvidenceFromRow: (row, sessionId) => sessionHostEvidenceFromRow(row, sessionId),
      sessionKey: (sessionId) => sessionKey(sessionId),
      currentSessionRef: () => currentSessionRef(),
      currentSessionId: () => codexPlusCurrentSessionId(),
      isCurrentSessionRow: (row, ref) => isCurrentSessionRow(row, ref),
      locationThreadId: () => locationThreadId(),
      normalizedThreadUuid: (value) => normalizedCodexThreadUuid(value),
      isClientNewThreadId: (value) => isClientNewThreadId(value),
      conversationRoot: () => conversationRoot(),
      nearestScrollableAncestor: (node) => nearestScrollableAncestor(node),
      scrollerViewportTop: (scroller) => scrollerViewportTop(scroller),
      isExtensionUiNode: (node) => isExtensionUiNode(node),
      visibleElement: (node) => visibleElement(node),
      escapeHtml: (value) => escapeHtml(value),
      releaseDeleteFocus: (row, button) => releaseDeleteFocus(row, button),
      confirmDelete: (title, hostId, uncreated) => confirmDelete(title, hostId, uncreated),
      sessionDeleteSkipsConfirm: (hostId) => sessionDeleteSkipsConfirm(hostId),
      hideDeletedSessionRows: (rawThreadId, sessionId) => hideDeletedSessionRows(rawThreadId, sessionId),
      unhideDeletedSessionRows: (ids) => unhideDeletedSessionRows(ids),
      refreshRecentConversations: live((...args) => refreshRecentConversationsForHost(...args)),
      installActionButtonEvents: (row, button, onActivate) => installActionButtonEvents(row, button, onActivate),
      registerSelector: (selector) => registerCodexPlusExtensionSelector(selector),
      scan: () => scan(),
      scheduleDeferredScan: () => scheduleDeferredScan(),
      runScanStep: (step) => runScanStep(step),
      /** 宿主观察器回调里同步调用（首帧绘制前），返回撤销函数；卸载时自动撤销。 */
      onMutations(handler) {
        if (typeof handler !== "function") throw new Error("需要页面变更处理函数");
        const entry = (mutations) => { if (!isDisposed()) handler(mutations); };
        codexPlusMutationListeners.add(entry);
        return track(() => codexPlusMutationListeners.delete(entry));
      },
      diagnostic: (event, detail) => sendCodexPlusDiagnostic(event, detail),
      postJson: live((route, payload) => routes.includes(route)
        ? postJson(route, payload)
        : Promise.reject(new Error(`未在 codexpp.json 声明路由权限：${route}`))),
    });
  }
  // 注入代际（00-prelude 在每个实例启动时写入）。重新注入后旧实例留下的常驻循环
  // 靠它自检并退出，否则每注入一次就多叠一套轮询。测试片段可能只抽这个文件，
  // 所以对「变量不存在」做一次兜底。
  const codexPlusInjectionGeneration = typeof codexPlusRuntimeGeneration === "undefined"
    ? (window.__codexPlusRuntimeGeneration || 0)
    : codexPlusRuntimeGeneration;
  const codexPlusInjectionStillCurrent = () =>
    (window.__codexPlusRuntimeGeneration || 0) === codexPlusInjectionGeneration;

  /**
   * 拓展运行时内核：codexPlus.extension(apply)
   *
   * 在 register* 之上加一层「拓展实例」：ctx 上的每一次注册（UI 项、事件监听、
   * 中间件、DOM 监听、定时器、自定义副作用）都绑定到实例的寿命上，卸载时按注册
   * 逆序自动撤销。拓展作者不必再自己维护 dispose 列表，热重载也不会残留旧实例。
   *
   * 两种拓展间耦合方式：
   *   - 事件：ctx.on / ctx.emit，一对多通知，处理器抛错互不影响
   *   - waterfall：ctx.intercept / ctx.waterfall，中间件链，handler(value, next)
   *     调 next(v) 交给下一个，不调即短路；调了 next 却没 return 时沿用 next 的结果；
   *     没有中间件时原样返回
   *
   * 宿主后续会在协议层、界面层的关键点调用 codexPlusRunWaterfall /
   * codexPlusEmitExtensionEvent，拓展用同一套 ctx 接口挂上去。设计见
   * docs/plans/2026-10-30-codexpp-extension-system-design.md。
   *
   * 和 91-extension-api.js 一样只做定义、不读 DOM，挂载在 99-startup。
   */

  /** 事件名 → 监听者集合。监听者带 scriptKey，出错时记到对应脚本。 */
  const codexPlusExtensionListeners = new Map();
  /** 中间件链名 → 中间件数组，按 order、再按注册先后排序。 */
  const codexPlusExtensionInterceptors = new Map();
  let codexPlusExtensionInterceptorSeq = 0;
  /** 存活的拓展实例，供诊断查看。 */
  const codexPlusExtensionInstances = new Set();

  /**
   * 拓展间服务。名字是一个扁平命名空间：ctx.provide(name, value) 提供，声明了 inject 的拓展
   * 在依赖齐全时才应用；提供者卸载或被替换时，依赖方先卸载、回到挂起，提供者回来后自动
   * 重新应用。内置服务（如 sessionQuery）由 codex-max 提供，归属为 "builtin"。
   */
  const codexPlusServices = new Map();
  let codexPlusServiceSeq = 0;
  /** 等待依赖或依赖服务的拓展（生命周期句柄），服务变化时逐个复查。 */
  const codexPlusServiceFibers = new Set();
  const codexPlusServiceNamePattern = /^[A-Za-z][\w.-]{0,63}$/;

  function codexPlusNormalizeInject(inject) {
    if (!inject) return [];
    const names = Array.isArray(inject) ? inject : typeof inject === "object" ? Object.keys(inject) : [inject];
    return [...new Set(names.map(String).filter((name) => codexPlusServiceNamePattern.test(name)))];
  }

  /** 必需依赖：对象写法里 { name: { required: false } } 是可选依赖，缺了也应用，变了照样重载。 */
  function codexPlusRequiredInject(inject) {
    if (!inject || Array.isArray(inject) || typeof inject !== "object") return codexPlusNormalizeInject(inject);
    return codexPlusNormalizeInject(Object.keys(inject).filter((name) => inject[name]?.required !== false));
  }

  /**
   * 管理器保存拓展配置后先调这里：这个拓展的所有实例都接住新配置时返回 "applied"，否则 "reload"（由管理器整体热重载）。
   * 多实例时每份叠上自己实例的配置。
   */
  function codexPlusUpdateExtensionConfig(scriptKey, nextConfig) {
    const instances = [...codexPlusExtensionInstances].filter((ctx) => ctx.scriptKey === scriptKey && !ctx.disposed);
    if (!instances.length) return "reload";
    for (const ctx of instances) {
      const merged = ctx.instance ? { ...nextConfig, ...(ctx.manifest?.instance?.config ?? ctx.manifest?.instances?.find?.((item) => item.id === ctx.instance.id)?.config ?? {}) } : nextConfig;
      if (!ctx.__tryConfigUpdate(merged)) return "reload";
    }
    const script = window.__codexPlusUserScripts?.scripts?.[scriptKey];
    if (script?.manifest) script.manifest = { ...script.manifest, config: nextConfig };
    return "applied";
  }
  if (typeof window !== "undefined") {
    window.__codexPlusUserScripts ||= { scripts: {} };
    window.__codexPlusUserScripts.updateConfig = codexPlusUpdateExtensionConfig;
  }

  function codexPlusServiceChanged() {
    for (const fiber of [...codexPlusServiceFibers]) {
      try {
        fiber.check();
      } catch {}
    }
  }

  function codexPlusProvideService(name, value, owner) {
    if (!codexPlusServiceNamePattern.test(String(name))) throw new Error(`服务名不合法：${name}`);
    const existing = codexPlusServices.get(name);
    if (existing) throw new Error(`服务 ${name} 已由 ${existing.owner || "其它拓展"} 提供`);
    const entry = { value, owner, token: ++codexPlusServiceSeq };
    codexPlusServices.set(name, entry);
    codexPlusServiceChanged();
    return () => {
      if (codexPlusServices.get(name) !== entry) return;
      codexPlusServices.delete(name);
      codexPlusServiceChanged();
    };
  }

  /** 内置的只读会话查询服务：方法名与参数对齐会话查询接口，经桥接转到 codex-max。 */
  function codexPlusSessionQueryService() {
    const invoke = (method, params) => {
      const bridge = typeof codexMaxHostBridge === "function" ? codexMaxHostBridge : window.__codexSessionDeleteBridge;
      if (typeof bridge !== "function") return Promise.reject(new Error("Codex 页面尚未连接，请稍后重试"));
      return Promise.resolve(bridge("/extensions/history", { method, params: params ?? null })).then((result) => {
        if (result?.status === "failed" || result?.error) throw new Error(result.message || result.error || `${method} 调用失败`);
        return result?.result;
      });
    };
    const withId = (method) => (id, options) => invoke(method, { id, options: options ?? {} });
    const readSession = (id) => invoke("readSession", { id });
    const readEventsSince = (query) => invoke("readEventsSince", query ?? {});
    return Object.freeze({
      listSessions: (options) => invoke("listSessions", options ?? {}),
      filterSessions: (filters) => invoke("filterSessions", filters ?? {}),
      readSession,
      readTitle: (id) => invoke("readTitle", { id }),
      listEvents: withId("listEvents"),
      filterEvents: withId("filterEvents"),
      readEvent: (query) => invoke("readEvent", query ?? {}),
      readEventsSince,
      searchSessions: (query) => invoke("searchSessions", query ?? {}),
      searchEvents: (query) => invoke("searchEvents", query ?? {}),
      /** 把会话事件日志折叠成状态：apply(state, event) 返回新状态（返回 undefined 视为不变）。 */
      async project(id, { init, apply } = {}) {
        if (typeof apply !== "function") throw new Error("project 需要 apply(state, event)");
        const { events } = await readSession(id);
        let state = typeof init === "function" ? init() : init;
        for (const event of events) {
          const next = apply(state, event);
          if (next !== undefined) state = next;
        }
        return state;
      },
      /**
       * 订阅会话的新事件：按 intervalMs（默认 2 秒）增量读取，handler(event) 逐条收到。
       * 默认从当前末尾开始（不回放历史），fromSeq 指定起点。返回撤销函数。
       */
      /** 订阅全部会话的新事件：handler(event, { sessionId })，返回撤销函数。等同 ctx.on("session/event")。 */
      observeAll(handler) {
        if (typeof handler !== "function") throw new Error("observeAll 需要 handler(event, { sessionId })");
        const listener = { handler, scriptKey: "builtin:sessionQuery" };
        if (!codexPlusExtensionListeners.has("session/event")) codexPlusExtensionListeners.set("session/event", new Set());
        codexPlusExtensionListeners.get("session/event").add(listener);
        codexPlusEnsureSessionWatcher();
        return () => {
          const listeners = codexPlusExtensionListeners.get("session/event");
          listeners?.delete(listener);
          if (listeners && !listeners.size) codexPlusExtensionListeners.delete("session/event");
        };
      },
      observeSession(id, handler, options = {}) {
        if (typeof handler !== "function") throw new Error("observeSession 需要 handler(event)");
        let stopped = false;
        let next = Number.isFinite(options.fromSeq) ? Number(options.fromSeq) : null;
        let timer = null;
        const interval = Math.max(500, Number(options.intervalMs) || 2000);
        const tick = async () => {
          // 重新注入后旧实例的订阅循环必须停：它只认自己闭包里的 stopped，
          // 没人会替它置位，不停就是每次注入多一条永久轮询。
          if (!stopped && !codexPlusInjectionStillCurrent()) {
            stopped = true;
            clearTimeout(timer);
          }
          if (stopped) return;
          try {
            if (next === null) {
              const tail = await invoke("listEvents", { id, options: { fromEnd: true, limit: 1 } });
              next = tail.length ? tail[0].seq + 1 : 0;
            } else {
              const events = await readEventsSince({ sessionId: id, seq: next, limit: 200 });
              for (const event of events) {
                if (stopped) return;
                next = event.seq + 1;
                try { handler(event); } catch {}
              }
            }
          } catch {}
          if (!stopped) timer = setTimeout(tick, interval);
        };
        void tick();
        return () => {
          stopped = true;
          clearTimeout(timer);
        };
      },
    });
  }

  /**
   * 会话写入：经 Codex 自己的 AppServerManager 调 app-server。
   *
   * 新版 Codex 在页面里用 `scope.get(管理器原子).forHost(hostId).sendRequest(method, params)` 发请求；原子是入口
   * 模块的一个导出（名字随构建变），这里按「scope.get 出来的值带 forHost」把它找出来并缓存。scope 取自任意
   * 带 React fiber 的界面节点，每次调用现取（界面重建后旧 scope 会失效）。只开放下面几个方法，不开放删除等。
   */
  const codexPlusSessionMethods = {
    list: "thread/list",
    create: "thread/start",
    fork: "thread/fork",
    rename: "thread/name/set",
    append: "thread/inject_items",
    startTurn: "turn/start",
    steer: "turn/steer",
    interrupt: "turn/interrupt",
    compact: "thread/compact/start",
  };
  let codexPlusManagerAtom = null;

  function codexPlusFindAppScope() {
    const scopeFromFiber = (fiber) => {
      let hook = fiber?.memoizedState;
      for (let index = 0; hook && index < 96; index += 1, hook = hook.next) {
        const state = hook.memoizedState;
        const scope = Array.isArray(state) ? state[0] : (state?.current ?? state);
        if (scope && typeof scope === "object" && typeof scope.get === "function" && scope.node) return scope;
      }
      return null;
    };
    const seen = new Set();
    const roots = [];
    const candidates = document.querySelectorAll("[data-app-action-sidebar-thread-id], [data-codex-composer-root], main, aside");
    for (const node of candidates) {
      const key = Object.getOwnPropertyNames(node).find((name) => name.startsWith("__reactFiber$"));
      let fiber = key ? node[key] : null;
      let top = null;
      for (let depth = 0; fiber && depth < 128; depth += 1, fiber = fiber.return) {
        top = fiber;
        if (seen.has(fiber)) continue;
        seen.add(fiber);
        const scope = scopeFromFiber(fiber);
        if (scope) return scope;
      }
      if (top) {
        while (top.return) top = top.return;
        roots.push(top);
      }
    }
    if (typeof window !== "undefined" && window.__codexRoot?._internalRoot?.current) {
      roots.push(window.__codexRoot._internalRoot.current);
    }
    for (const node of [document.getElementById?.("root"), document.body, document.documentElement]) {
      if (!node) continue;
      const key = Object.getOwnPropertyNames(node).find((name) => name.startsWith("__reactContainer$") || name.startsWith("__reactFiber$"));
      const fiber = key ? node[key] : null;
      if (fiber) roots.push(fiber.stateNode?.current || fiber);
    }
    const visited = new Set();
    const stack = roots.filter(Boolean);
    for (let count = 0; stack.length && count < 4096; count += 1) {
      const fiber = stack.pop();
      if (!fiber || typeof fiber !== "object" || visited.has(fiber)) continue;
      visited.add(fiber);
      if (!seen.has(fiber)) {
        const scope = scopeFromFiber(fiber);
        if (scope) return scope;
      }
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
    return null;
  }

  // issue #3044：新版 Codex（rolldown + ESM 分块）把管理器原子从 app-initial-* 搬到
  // app-shared-*，导出名每次构建都变。旧逻辑只按块名和数字分块找，全部落空后报
  // 「版本不兼容」。改为按能力识别：遍历候选 ESM 块的全部导出，认「scope.get 出来的
  // 值带 forHost」的那一个。块名只做排序提示，不影响正确性。
  const codexPlusAppServerModuleHints = ["app-shared-", "app-initial-", "app-main-", "app-primary-", "index.client-", "chatg"];
  const codexPlusAppServerModuleScanLimit = 16;

  function codexPlusAppServerModuleRank(url) {
    const name = (url.split("/").pop() || "").toLowerCase();
    const hint = codexPlusAppServerModuleHints.findIndex((part) => name.includes(part));
    return hint < 0 ? codexPlusAppServerModuleHints.length : hint;
  }

  async function codexPlusFindManagerByCapability(scope, managerFrom) {
    const urls = codexAppAssetCandidateUrls()
      .sort((left, right) => codexPlusAppServerModuleRank(left) - codexPlusAppServerModuleRank(right));
    let scanned = 0;
    for (const url of urls) {
      if (scanned >= codexPlusAppServerModuleScanLimit) break;
      let module;
      try {
        module = await import(url);
      } catch {
        continue; // 块还没落地或已失效，跳过不标记
      }
      scanned += 1;
      for (const value of Object.values(module || {})) {
        if (!value || (typeof value !== "object" && typeof value !== "function")) continue;
        const manager = managerFrom(value);
        if (manager) return { manager, atom: value, url };
      }
    }
    return { manager: null, scanned };
  }

  async function codexPlusAppServerClient(hostId = "local") {
    const scope = codexPlusFindAppScope();
    if (!scope) throw new Error("Codex 界面还没准备好，稍后再试");
    const managerFrom = (atom) => {
      try {
        const manager = scope.get(atom);
        return manager && typeof manager.forHost === "function" ? manager : null;
      } catch {
        return null;
      }
    };
    let manager = codexPlusManagerAtom ? managerFrom(codexPlusManagerAtom) : null;
    if (!manager) {
      // 优先按能力识别：遍历 ESM 块导出，认 scope.get 出来带 forHost 的值。
      const found = await codexPlusFindManagerByCapability(scope, managerFrom);
      if (found.manager) {
        manager = found.manager;
        codexPlusManagerAtom = found.atom;
      } else {
        sendCodexPlusDiagnostic("app_server_client_atom_missing", {
          scannedModules: found.scanned,
          candidateUrls: codexAppAssetCandidateUrls().length,
        });
      }
    }
    if (!manager) {
      // 回退：旧版 webpack 数字分块（兼容 2.6.2 及更早）。
      const entries = Array.from(document.scripts || []).map((script) => script.src)
        .filter((url) => /\/assets\/\d+\.[a-f\d]+\.js$/.test(url));
      for (const url of entries) {
        const runtime = (await import(url)).__webpack_require__;
        if (!runtime?.c || !runtime?.m) continue;
        for (const [key, factory] of Object.entries(runtime.m)) {
          if (typeof factory !== "function" || !runtime.c[key]) continue;
          const source = Function.prototype.toString.call(factory);
          if (!source.includes("AppServerManager RPC is unavailable for hostId:") || !source.includes(".forHost(")) continue;
          for (const value of Object.values(runtime.c[key].exports || {})) {
            if (!value || (typeof value !== "object" && typeof value !== "function")) continue;
            manager = managerFrom(value);
            if (manager) {
              codexPlusManagerAtom = value;
              break;
            }
          }
          if (manager) break;
        }
        if (manager) break;
      }
    }
    if (!manager) {
      // 最后回退：只试 app-initial-（旧版 ESM 布局）。
      const module = await loadOptionalCodexAppModule("app-initial-");
      for (const value of Object.values(module || {})) {
        if (!value || (typeof value !== "object" && typeof value !== "function")) continue;
        manager = managerFrom(value);
        if (manager) {
          codexPlusManagerAtom = value;
          break;
        }
      }
    }
    if (!manager) throw new Error("没有找到 Codex 的 app-server 连接（Codex 版本不兼容）");
    return manager.forHost(hostId);
  }

  /** 把 append 的条目整理成 app-server 的 ResponseItem：字符串当作用户消息，{ role, text } 按角色转成消息。 */
  function codexPlusSessionItem(entry) {
    if (typeof entry === "string") return { type: "message", role: "user", content: [{ type: "input_text", text: entry }] };
    if (entry && typeof entry === "object" && typeof entry.type === "string") return entry;
    const role = entry?.role === "assistant" || entry?.role === "developer" ? entry.role : "user";
    return { type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text: String(entry?.text ?? "") }] };
  }

  /** startTurn / steer 的输入：文字条目补齐 text_elements。Codex 渲染用户消息时直接读 text_elements.length，缺了整个会话一打开就崩。 */
  function codexPlusTurnInput(input) {
    const items = typeof input === "string" ? [{ type: "text", text: input }] : input;
    return Array.isArray(items)
      ? items.map((item) => (item?.type === "text" && !Array.isArray(item.text_elements) ? { ...item, text_elements: [] } : item))
      : items;
  }

  /** 按方法名调用会话写入；params 形状见 codexPlusSessionsService。也给 codex-max 进程经 CDP 调（后台、工具）。 */
  async function codexPlusSessionsCall(name, params = {}) {
    const method = codexPlusSessionMethods[name];
    if (!method) throw new Error(`会话服务没有方法 ${name}`);
    const client = await codexPlusAppServerClient(params.hostId || "local");
    switch (name) {
      case "list":
        return client.sendRequest(method, { limit: params.limit ?? 50, ...(params.cursor ? { cursor: params.cursor } : {}), ...(params.archived ? { archived: true } : {}) });
      case "fork":
        return (await client.sendRequest(method, { threadId: String(params.id), ...(params.options || {}) }))?.thread ?? null;
      case "append": {
        const items = (Array.isArray(params.items) ? params.items : [params.items]).map(codexPlusSessionItem);
        await client.sendRequest(method, { threadId: String(params.id), items });
        return { appended: items.length };
      }
      case "startTurn": {
        const input = codexPlusTurnInput(params.input);
        if (!Array.isArray(input) || !input.length) throw new Error("startTurn 需要输入文字");
        return (await client.sendRequest(method, { ...(params.options || {}), threadId: String(params.id), input }))?.turn ?? null;
      }
      case "interrupt": {
        // 没给 turnId 时取会话里正在跑的那一轮（dsh 的 agent.cancel 只知道会话）。
        let turnId = String(params.turnId || "");
        if (!turnId) {
          const read = await client.sendRequest("thread/read", { threadId: String(params.id), includeTurns: true });
          const turns = Array.isArray(read?.thread?.turns) ? read.thread.turns : [];
          const running = [...turns].reverse().find((turn) => /^in[_-]?progress$/i.test(String(turn?.status?.type ?? turn?.status ?? "")));
          turnId = String(running?.id ?? "");
          if (!turnId) return { interrupted: false, reason: "会话里没有正在进行的一轮" };
        }
        return client.sendRequest(method, { threadId: String(params.id), turnId });
      }
      case "create":
        // 新建会话；给了 input 时紧接着发起第一轮。
        {
          const thread = (await client.sendRequest(method, { ...(params.options || {}) }))?.thread ?? null;
          if (thread?.id && params.input) {
            const turn = await codexPlusSessionsCall("startTurn", { id: thread.id, input: params.input, hostId: params.hostId });
            return { thread, turn };
          }
          return { thread, turn: null };
        }
      case "rename":
        if (!String(params.name || "").trim()) throw new Error("rename 需要新名字");
        return client.sendRequest(method, { threadId: String(params.id), name: String(params.name).trim() });
      case "steer": {
        // 会话正忙时往当前这一轮插话。
        const input = codexPlusTurnInput(params.input);
        if (!Array.isArray(input) || !input.length) throw new Error("steer 需要输入文字");
        return client.sendRequest(method, { threadId: String(params.id), input, ...(params.turnId ? { expectedTurnId: String(params.turnId) } : {}) });
      }
      case "compact":
        return client.sendRequest(method, { threadId: String(params.id) });
      default:
        throw new Error(`会话服务没有方法 ${name}`);
    }
  }

  /** 内置的会话写入服务（inject: ["sessions"]）：新建、分叉、改名、追加条目、发起 / 插话 / 中断一轮、压缩。读请用 sessionQuery。 */
  function codexPlusSessionsService() {
    return Object.freeze({
      list: (options = {}) => codexPlusSessionsCall("list", options),
      create: (input, options) => codexPlusSessionsCall("create", { input, options }),
      fork: (id, options) => codexPlusSessionsCall("fork", { id, options }),
      rename: (id, name) => codexPlusSessionsCall("rename", { id, name }),
      append: (id, items) => codexPlusSessionsCall("append", { id, items }),
      startTurn: (id, input, options) => codexPlusSessionsCall("startTurn", { id, input, options }),
      steer: (id, input, turnId) => codexPlusSessionsCall("steer", { id, input, turnId }),
      interrupt: (id, turnId) => codexPlusSessionsCall("interrupt", { id, turnId }),
      compact: (id) => codexPlusSessionsCall("compact", { id }),
    });
  }

  function installCodexPlusBuiltinServices() {
    window.__codexPlusSessionsCall = codexPlusSessionsCall;
    // 后台、工具、钩子经 CDP 调：window.__codexPlusUiCall("ask", 参数)。
    window.__codexPlusUiCall = (name, params) => {
      if (name === "ask") return codexPlusAsk(params || {});
      if (name === "toast") return showToast(String(params?.message ?? ""), params?.options || {}), true;
      throw new Error(`界面服务没有方法 ${name}`);
    };
    if (!codexPlusServices.has("themes") && typeof codexPlusThemesService === "function") codexPlusProvideService("themes", codexPlusThemesService(), "builtin");
    if (!codexPlusServices.has("sessions")) codexPlusProvideService("sessions", codexPlusSessionsService(), "builtin");
    if (!codexPlusServices.has("sessionQuery")) codexPlusProvideService("sessionQuery", codexPlusSessionQueryService(), "builtin");
    // 全局的多语言服务：写成 inject: ["locale"] 的拓展也能用（ctx.locale 是按实例自动撤销的同一套接口）。
    if (!codexPlusServices.has("locale")) {
      codexPlusProvideService("locale", Object.freeze({
        get current() {
          return codexPlusCurrentLocale();
        },
        register(ns, langOrDicts, dict) {
          if (typeof langOrDicts === "string") return codexPlusRegisterLocale(String(ns), langOrDicts, dict);
          const disposers = Object.entries(langOrDicts || {}).map(([lang, value]) => codexPlusRegisterLocale(String(ns), lang, value));
          return () => disposers.forEach((dispose) => dispose());
        },
        bind: (ns) => (key, params) => codexPlusTranslate(String(ns), key, params),
        resolve: codexPlusResolveText,
      }), "builtin");
    }
    installCodexPlusLocaleWatcher();
    window.__codexPlusSyncBackendServices = syncCodexPlusBackendServices;
    syncCodexPlusBackendServices();
  }

  /**
   * 交给某个拓展实例的内置服务：建立订阅的那几个方法（返回撤销函数的 observeAll / observeSession / register）
   * 包一层，把撤销函数登记进该实例的副作用表（track），实例卸载、热重载时自动撤销；拓展没把订阅包进
   * ctx.effect 也不会留下监听和会话轮询。返回的撤销函数照旧可以提前调，重复调无害。
   * 只认 codex-max 自己提供的 sessionQuery / locale；其它拓展 ctx.provide 的服务原样交出去。
   */
  function codexPlusScopeServiceToInstance(name, entry, track) {
    let methods = null;
    if (entry.owner === "builtin" && name === "sessionQuery") methods = ["observeAll", "observeSession"];
    else if (entry.owner === "builtin" && name === "locale") methods = ["register"];
    if (!methods || !entry.value || typeof entry.value !== "object") return entry.value;
    // 服务对象是冻结的：按属性描述符抄一份（current 这类 getter 原样保留），只换掉订阅方法。
    const descriptors = Object.getOwnPropertyDescriptors(entry.value);
    for (const method of methods) {
      const subscribe = entry.value[method];
      if (typeof subscribe !== "function") continue;
      descriptors[method] = { ...descriptors[method], value: (...args) => track(subscribe.apply(entry.value, args)) };
    }
    return Object.freeze(Object.defineProperties({}, descriptors));
  }

  /**
   * 拓展后台声明的服务（codexpp.json 的 backend.provides）：登记成页面服务，值是一个代理，
   * 调用任意方法都经桥接转给提供方后台（没起就先起）。清单随注入包下发，热重载时增删。
   * 页面里已有同名服务时以页面的为准。
   */
  const codexPlusBackendServiceEntries = new Map();

  function codexPlusBackendServiceProxy(name) {
    return new Proxy({}, {
      get: (_, method) => (typeof method !== "string" || method === "then") ? undefined : (...args) => {
        const bridge = typeof codexMaxHostBridge === "function" ? codexMaxHostBridge : window.__codexSessionDeleteBridge;
        if (typeof bridge !== "function") return Promise.reject(new Error("Codex 页面尚未连接，请稍后重试"));
        return Promise.resolve(bridge("/extensions/services/call", { name, method, args })).then((result) => {
          if (result?.status === "failed" || result?.error) throw new Error(result.message || result.error || `${name}.${method} 调用失败`);
          return result?.result;
        });
      },
    });
  }

  function syncCodexPlusBackendServices() {
    const list = Array.isArray(window.__codexPlusBackendServices) ? window.__codexPlusBackendServices : [];
    const wanted = new Map(
      list
        .filter((item) => item && codexPlusServiceNamePattern.test(String(item.name)))
        .map((item) => [String(item.name), String(item.key || "")]),
    );
    for (const [name, entry] of [...codexPlusBackendServiceEntries]) {
      if (wanted.get(name) === entry.key) continue;
      codexPlusBackendServiceEntries.delete(name);
      entry.dispose();
    }
    for (const [name, key] of wanted) {
      if (codexPlusBackendServiceEntries.has(name) || codexPlusServices.has(name)) continue;
      try {
        const dispose = codexPlusProvideService(name, codexPlusBackendServiceProxy(name), `backend:${key}`);
        codexPlusBackendServiceEntries.set(name, { key, dispose });
      } catch {}
    }
  }

  /**
   * 多语言：词条按命名空间登记（同一命名空间可多次登记，后登记的优先）。查找顺序：当前语言 →
   * 主语言（zh-CN → zh）→ en，先在指定命名空间，再在 common；都没有就返回 key 本身。
   * 占位符写成 {name}。拓展包 locale/<语言>.json 自动登记到「拓展 id」命名空间。
   */
  const codexPlusLocaleEntries = new Map();
  const codexPlusFallbackLocale = "en";

  function codexPlusCurrentLocale() {
    const raw = (typeof document !== "undefined" && document.documentElement?.lang) || globalThis.navigator?.language || codexPlusFallbackLocale;
    return String(raw).trim() || codexPlusFallbackLocale;
  }

  function codexPlusLocaleChain(locale = codexPlusCurrentLocale()) {
    const exact = String(locale);
    const primary = exact.split(/[-_]/)[0].toLowerCase();
    return [...new Set([exact, exact.toLowerCase(), primary, codexPlusFallbackLocale])];
  }

  function codexPlusRegisterLocale(ns, lang, dict) {
    if (!dict || typeof dict !== "object") throw new Error(`词条必须是对象：${ns}/${lang}`);
    const entry = { lang: String(lang), dict };
    if (!codexPlusLocaleEntries.has(ns)) codexPlusLocaleEntries.set(ns, []);
    codexPlusLocaleEntries.get(ns).unshift(entry);
    return () => {
      const list = codexPlusLocaleEntries.get(ns) || [];
      const index = list.indexOf(entry);
      if (index >= 0) list.splice(index, 1);
      if (!list.length) codexPlusLocaleEntries.delete(ns);
    };
  }

  function codexPlusLocaleLookup(dict, key) {
    if (typeof dict[key] === "string") return dict[key];
    let node = dict;
    for (const part of String(key).split(".")) {
      if (!node || typeof node !== "object") return undefined;
      node = node[part];
    }
    return typeof node === "string" ? node : undefined;
  }

  function codexPlusTranslate(ns, key, params) {
    const chain = codexPlusLocaleChain();
    let text;
    for (const space of [ns, "common"]) {
      const list = codexPlusLocaleEntries.get(space);
      if (!list) continue;
      for (const lang of chain) {
        for (const entry of list) {
          if (entry.lang.toLowerCase() !== lang.toLowerCase()) continue;
          text = codexPlusLocaleLookup(entry.dict, key);
          if (text !== undefined) break;
        }
        if (text !== undefined) break;
      }
      if (text !== undefined) break;
    }
    if (text === undefined) text = String(key);
    if (!params || typeof params !== "object") return text;
    return text.replace(/\{(\w+)\}/g, (match, name) => (params[name] === undefined ? match : String(params[name])));
  }

  /** 解析 { en, zh, ... } 形式的多语言文本；本身是字符串就原样返回。 */
  function codexPlusResolveText(value) {
    if (value === null || value === undefined) return "";
    if (typeof value !== "object") return String(value);
    for (const lang of codexPlusLocaleChain()) {
      const hit = Object.keys(value).find((key) => key.toLowerCase() === lang.toLowerCase());
      if (hit && typeof value[hit] === "string") return value[hit];
    }
    const first = Object.values(value).find((item) => typeof item === "string");
    return first ?? "";
  }

  /** 页面语言变化时广播 locale/change（参数 { locale }）。 */
  let codexPlusLocaleWatcherInstalled = false;
  function installCodexPlusLocaleWatcher() {
    if (codexPlusLocaleWatcherInstalled || typeof MutationObserver !== "function" || !document?.documentElement) return;
    codexPlusLocaleWatcherInstalled = true;
    let last = codexPlusCurrentLocale();
    new MutationObserver(() => {
      const next = codexPlusCurrentLocale();
      if (next === last) return;
      last = next;
      codexPlusEmitExtensionEvent("locale/change", [{ locale: next }]);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  }

  /** 拓展包的清单（Rust 侧写进脚本状态记录）；单文件脚本没有清单。 */
  function codexPlusExtensionManifest(scriptKey) {
    const manifest = window.__codexPlusUserScripts?.scripts?.[scriptKey]?.manifest;
    if (!manifest || typeof manifest !== "object") return null;
    // 给拓展一份副本，避免它改到状态记录里的原件。
    try {
      return JSON.parse(JSON.stringify(manifest));
    } catch {
      return null;
    }
  }

  function codexPlusIsThenable(value) {
    return !!value && typeof value.then === "function";
  }

  /**
   * 全部会话的事件流：有拓展监听 `session/event` / `agent/status` 时，按会话更新时间增量读 rollout，
   * 把新事件逐条发出去。新版 Codex 的通知不经过页面，rollout 是页面能拿到的唯一完整来源。
   *   - `session/event`：(event, { sessionId })，event 形状同 sessionQuery 的事件日志
   *   - `agent/status`：({ sessionId, status: "running" | "idle" | "aborted", turn, reason? })
   *   - 更细的通知（agent 只是 { id, session: { id } } 描述，没有 steer / inject）：
   *     `tools/result`：(exec { callId, name, arguments }, result { isError: false, content })，工具结果写进会话时；
   *     `agent/created`：({ agent, source: "startup" })，观察开始后新出现的会话；
   *     `agent/error`：({ agent, turn, error })，一轮被中止（turn/aborted）时
   * 没人监听时自动停；监听开始前已有的事件不重放，之后新建的会话从头发。
   */
  const codexPlusSessionWatchEvents = ["session/event", "agent/status", "tools/result", "agent/created", "agent/error"];
  let codexPlusSessionWatcher = null;

  function codexPlusWantsSessionWatch() {
    return codexPlusSessionWatchEvents.some((event) => codexPlusExtensionListeners.get(event)?.size);
  }

  function codexPlusSessionStatusOf(event) {
    if (event.type === "turn/start") return { status: "running", turn: event.data?.turn };
    if (event.type === "turn/complete") return { status: "idle", turn: event.data?.turn };
    if (event.type === "turn/aborted") return { status: "aborted", turn: event.data?.turn, reason: event.data?.reason ?? null };
    return null;
  }

  function codexPlusEnsureSessionWatcher() {
    if (codexPlusSessionWatcher || !codexPlusWantsSessionWatch()) return;
    // 重新注入会带来一整套新的闭包，而旧的 tick 循环还活着、只认自己闭包里的变量，
    // 于是每注入一次就多叠一套轮询。用注入代际让旧循环发现「已经被接管」后自己收摊。
    const stillCurrent = codexPlusInjectionStillCurrent;
    const query = codexPlusSessionQueryService();
    const cursors = new Map();
    // callId → { name, arguments }：tools/result 要带上调用时的工具名与参数。
    const calls = new Map();
    let primed = false;
    // 会话列表的变化比会话内容慢一个量级：每轮都拉一次 listSessions 等于两秒一次全量，
    // 实测把 /extensions/history 顶到 137 次/分钟。这里缓存列表，每 4 轮刷新一次。
    let cachedSessions = null;
    let round = 0;
    const tick = async () => {
      if (!stillCurrent()) {
        clearTimeout(codexPlusSessionWatcher);
        codexPlusSessionWatcher = null;
        return;
      }
      if (!codexPlusWantsSessionWatch()) {
        codexPlusSessionWatcher = null;
        return;
      }
      try {
        if (!cachedSessions || round % 4 === 0) {
          cachedSessions = await query.listSessions({ limit: 20 });
        }
        round += 1;
        // 只有正在看的会话需要每轮实时读；其余会话按更新时间变化再读（精度到秒）。
        // 原来对前 3 个会话无条件读，等于每轮固定 3 次桥往返，是空转的大头。
        const activeId = codexPlusCurrentSessionId();
        for (const session of cachedSessions || []) {
          let cursor = cursors.get(session.id);
          if (!cursor) {
            if (primed) codexPlusEmitExtensionEvent("agent/created", [{ agent: codexPlusAgentDescriptor(session.id), source: "startup" }]);
            let next = 0;
            if (!primed) {
              const tail = await query.listEvents(session.id, { fromEnd: true, limit: 1 }).catch(() => []);
              next = tail.length ? tail[0].seq + 1 : 0;
            }
            cursor = { updatedAt: primed ? null : session.updatedAt, next };
            cursors.set(session.id, cursor);
            if (!primed) continue;
          }
          const isActive = Boolean(activeId) && session.id === activeId;
          if (!isActive && cursor.updatedAt === session.updatedAt) continue;
          cursor.updatedAt = session.updatedAt;
          const events = await query.readEventsSince({ sessionId: session.id, seq: cursor.next, limit: 200 }).catch(() => []);
          for (const event of events || []) {
            cursor.next = event.seq + 1;
            codexPlusEmitExtensionEvent("session/event", [event, { sessionId: session.id }]);
            const status = codexPlusSessionStatusOf(event);
            if (status) codexPlusEmitExtensionEvent("agent/status", [{ sessionId: session.id, ...status }]);
            codexPlusEmitSessionNotices(session.id, event, calls);
          }
        }
        primed = true;
      } catch {}
      // 后台标签页里没人看，降到一个量级更低的节拍，别在用户切走之后继续占桥。
      codexPlusSessionWatcher = setTimeout(tick, document.hidden ? 30000 : 1500);
    };
    codexPlusSessionWatcher = setTimeout(tick, 0);
  }

  /** 页面通知里的 agent 描述：只有会话 id，不能往会话里插话。 */
  function codexPlusAgentDescriptor(sessionId) {
    return Object.freeze({ id: sessionId, session: Object.freeze({ id: sessionId }) });
  }

  /** 会话事件 → tools/result、agent/error 通知。calls 记着工具调用，工具结果到了再配对。 */
  function codexPlusEmitSessionNotices(sessionId, event, calls) {
    if (event.type === "tool/call") {
      calls.set(event.data?.callId, { name: event.data?.name ?? "", arguments: event.data?.input ?? "" });
      if (calls.size > 500) calls.delete(calls.keys().next().value);
      return;
    }
    if (event.type === "tool/result" && codexPlusExtensionListeners.get("tools/result")?.size) {
      const call = calls.get(event.data?.callId) || {};
      let parsed = call.arguments;
      try { parsed = typeof call.arguments === "string" ? JSON.parse(call.arguments) : call.arguments; } catch {}
      const agent = codexPlusAgentDescriptor(sessionId);
      codexPlusEmitExtensionEvent("tools/result", [
        { callId: event.data?.callId ?? "", name: call.name ?? "", arguments: parsed, agent },
        { isError: false, value: event.data?.output ?? "", content: [{ type: "text", text: String(event.data?.output ?? "") }] },
      ]);
      return;
    }
    if (event.type === "turn/aborted") {
      codexPlusEmitExtensionEvent("agent/error", [{ agent: codexPlusAgentDescriptor(sessionId), turn: event.data?.turn, error: new Error(String(event.data?.reason ?? "aborted")) }]);
    }
  }

  /**
   * codex-max 后台经 CDP 发给拓展的公开事件（只认 codexpp/ 前缀），例如会话索引修复结束的
   * `codexpp/session-index-repaired`。拓展用 ctx.on 订阅。
   */
  window.__codexPlusEmitHostEvent = (event, payload) => {
    if (typeof event !== "string" || !event.startsWith("codexpp/")) return false;
    codexPlusEmitExtensionEvent(event, [payload]);
    return true;
  };
  /** 通知所有监听者。逐个隔离：一个处理器抛错不影响其余。 */
  function codexPlusEmitExtensionEvent(event, args = []) {
    const listeners = codexPlusExtensionListeners.get(event);
    if (!listeners) return;
    for (const listener of [...listeners]) {
      runCodexPlusExtensionCallback(listener.scriptKey, `on:${event}`, () => listener.handler(...args));
    }
  }

  /**
   * 跑一条中间件链。
   *
   * 中间件可以是异步的：返回 Promise 时整条链的结果也是 Promise。中间件抛错（或
   * reject）时跳过它——若它已经调过 next，沿用下游的结果，避免下游被执行两次。
   *
   * 调过 next 却没有 return（`(v, next) => { next(v); }`，同步、异步都算）时沿用 next 的结果：
   * 否则这一层交出去的是 undefined，上游的改写和下游的结果一起丢。没调 next 的仍是短路，
   * 返回什么就是什么（包括 undefined）。
   */
  function codexPlusRunWaterfall(name, value) {
    const chain = [...(codexPlusExtensionInterceptors.get(name) || [])];
    const step = (index, current) => {
      if (index >= chain.length) return current;
      const item = chain[index];
      let called = false;
      let downstream;
      const next = (nextValue = current) => {
        called = true;
        downstream = step(index + 1, nextValue);
        return downstream;
      };
      const recover = () => (called ? downstream : step(index + 1, current));
      // 到这一层给出结果的那一刻再看 called：异步中间件可能 await 之后才调 next。
      const settle = (result) => (result === undefined && called ? downstream : result);
      const outcome = runCodexPlusExtensionCallback(item.scriptKey, `intercept:${name}`, () => item.handler(current, next));
      if (!outcome.ok) return recover();
      if (codexPlusIsThenable(outcome.value)) {
        return Promise.resolve(outcome.value).then(settle, (error) => {
          codexPlusMarkExtensionFailure(item.scriptKey, `intercept:${name}: ${String(error?.stack || error?.message || error)}`);
          return recover();
        });
      }
      return settle(outcome.value);
    };
    return step(0, value);
  }

  /**
   * Codex 会话事件：把 app-server 推给页面的通知转成拓展事件 `codex/<method>`。
   *
   * 复用 30-service-tier 找到的通知分发器（dispatcher.subscribe），只订阅一组固定的通知；
   * 没有拓展监听时 emit 只是一次 Map 查找。分发器换了（Codex 重建客户端）就重新订阅。
   */
  function installCodexExtensionEventBridge(dispatcher) {
    if (!dispatcher || typeof dispatcher.subscribe !== "function") return false;
    // 列表放在函数里：本函数可能在内核分片的常量初始化之前被调用（测试单独执行前面的分片），
    // 顶层 const 会落进暂时性死区。
    const events = [
      "thread/started",
      "turn/started",
      "turn/completed",
      "item/started",
      "item/completed",
      "item/agentMessage/delta",
      "error",
      // 用量与等待用户的通知（Agent 桌宠拓展的大肥鱼用它显示本轮用量、等待审批 / 提问）。
      "thread/tokenUsage/updated",
      "item/tool/requestUserInput",
      "item/commandExecution/requestApproval",
      "item/fileChange/requestApproval",
      "item/permissions/requestApproval",
      "mcpServer/elicitation/request",
      "serverRequest/resolved",
      "item/tool/userInputAnswered",
      "item/approval/responded",
    ];
    try {
      const current = window.__codexPlusExtensionEventBridge;
      if (current?.dispatcher === dispatcher && current.emit === codexPlusEmitExtensionEvent) return true;
      try {
        current?.unsubscribe?.();
      } catch {}
      const unsubscribers = events.map((method) => {
        try {
          return dispatcher.subscribe(method, (params) => {
            // 转发失败（例如内核尚未初始化）不能影响 Codex 自己的通知处理。
            try {
              codexPlusEmitExtensionEvent(`codex/${method}`, [params, { method }]);
            } catch {}
          });
        } catch {
          return null;
        }
      });
      window.__codexPlusExtensionEventBridge = {
        dispatcher,
        emit: codexPlusEmitExtensionEvent,
        unsubscribe: () => unsubscribers.forEach((unsubscribe) => {
          try {
            if (typeof unsubscribe === "function") unsubscribe();
          } catch {}
        }),
      };
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 发往 Codex app-server 的请求中间件：`codex/request` 链，值为 `{ method, params }`。
   *
   * 两个接入点：新版 Codex 的请求走 app-server 客户端 sendRequest（异步，见
   * codexPlusApplyExtensionRequestMiddlewareAsync）；旧的消息分发路径走这里，是同步的，
   * 中间件返回 Promise 时视为出错并原样放行。没有中间件时原样返回同一个对象，
   * 调用方靠对象身份判断「是否改过」。method 不允许改。
   */
  function codexPlusApplyExtensionRequestMiddleware(method, params) {
    try {
      if (!codexPlusExtensionInterceptors.has("codex/request")) return params;
      const result = codexPlusRunWaterfall("codex/request", { method, params });
      if (codexPlusIsThenable(result)) {
        Promise.resolve(result).catch(() => {});
        codexPlusMarkExtensionFailure("", "codex/request 中间件必须同步返回，本次请求已原样发出");
        return params;
      }
      return result && typeof result === "object" && result.params !== undefined ? result.params : params;
    } catch {
      // 页面早期（内核尚未初始化）或中间件整体失败时，绝不能挡住 Codex 自己的请求。
      return params;
    }
  }

  /** 有拓展挂了 codex/request 中间件：需要 app-server 客户端补丁（以及它依赖的类捕获）。 */
  function codexPlusExtensionWantsRequestMiddleware() {
    try {
      return codexPlusExtensionInterceptors.has("codex/request");
    } catch {
      return false;
    }
  }

  /**
   * 异步版：app-server 客户端的 sendRequest 本身是异步的，这里允许中间件返回 Promise。
   * 出错或超时（5 秒）一律原样放行，绝不能让 Codex 自己的请求卡住。
   */
  async function codexPlusApplyExtensionRequestMiddlewareAsync(method, params) {
    if (!codexPlusExtensionWantsRequestMiddleware()) return params;
    try {
      const result = await Promise.race([
        Promise.resolve(codexPlusRunWaterfall("codex/request", { method, params })),
        new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      return result && typeof result === "object" && result.params !== undefined ? result.params : params;
    } catch {
      return params;
    }
  }

  /**
   * 创建一个拓展实例并执行 apply(ctx)。
   *
   * definition 可以是 apply 函数本身，也可以是 { id, apply }。apply 同步抛错时
   * 先回滚它已经做过的注册，再把错误抛给调用方——脚本初始化期间调用的话，
   * wrap_script 会把该脚本标成 failed。异步 apply reject 时同样回滚并上报。
   *
   * 必须在脚本同步初始化期间调用才能接上热重载：此时内核向用户脚本运行时登记
   * 一个清理函数，重载前整体卸载。之后（await 之后）创建的实例只能靠 ctx.dispose()。
   */
  function codexPlusCreateExtension(definition, options = {}) {
    const apply = typeof definition === "function" ? definition : definition?.apply;
    if (typeof apply !== "function") throw new Error("拓展必须提供 apply(ctx) 函数");
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const packageManifest = codexPlusExtensionManifest(scriptKey);
    // 清单声明了 instances：同一个拓展按实例各应用一次（同 dsh 同一插件开多份），配置是包配置叠上实例配置。
    const instances = Array.isArray(packageManifest?.instances) ? packageManifest.instances : [];
    if (instances.length && !options.instance) {
      const handles = instances.map((instance) => codexPlusCreateExtension(definition, { ...options, scriptKey, instance }));
      return handles[0];
    }
    const instance = options.instance ?? null;
    const manifest = instance
      ? { ...packageManifest, instance: { id: String(instance.id), name: instance.name ?? String(instance.id) }, config: { ...(packageManifest?.config ?? {}), ...(instance.config ?? {}) } }
      : packageManifest;
    const baseId = String(
      (typeof definition === "object" && definition?.id) || options.id || packageManifest?.id || scriptKey || "anonymous",
    );
    const extensionId = instance ? `${baseId}#${instance.id}` : baseId;
    const rawInject = (typeof definition === "object" && definition?.inject) || options.inject;
    const inject = codexPlusNormalizeInject(rawInject);
    const required = codexPlusRequiredInject(rawInject);
    const runtime = window.__codexPlusUserScripts;
    const reloadable = !!scriptKey && runtime?.currentKey === scriptKey && typeof runtime.registerCleanup === "function";
    if (!inject.length) {
      const ctx = codexPlusInstantiateExtension({ apply, scriptKey, manifest, extensionId, inject });
      if (reloadable) runtime.registerCleanup(() => ctx.dispose());
      return ctx;
    }
    const fiber = codexPlusCreateExtensionFiber({ apply, scriptKey, manifest, extensionId, inject, required });
    if (reloadable) runtime.registerCleanup(() => fiber.dispose());
    return fiber;
  }

  /**
   * 声明了 inject 的拓展：依赖齐全才创建实例；依赖消失或换了提供者就卸载实例、回到挂起，
   * 提供者回来再重新应用。返回的句柄可以随时 dispose。
   */
  function codexPlusCreateExtensionFiber({ apply, scriptKey, manifest, extensionId, inject, required = inject }) {
    let tokens = "";
    // apply 里提供服务会触发全体复查，又回到这个句柄：正在检查时只记下「需要再查一次」。
    let checking = false;
    let recheck = false;
    // apply 抛错那一次的依赖 token 串。依赖没变就不重试：apply 里先 provide 再抛错时，provide 和回滚时的
    // 撤销各触发一次复查，照旧重试会同步地一直 apply 到栈溢出。提供方重载或消失后回来（token 变了）再试。
    let failedTokens = null;
    const fiber = {
      id: extensionId,
      scriptKey,
      inject: [...inject],
      state: "pending",
      ctx: null,
      check() {
        if (fiber.state === "disposed") return;
        if (checking) {
          recheck = true;
          return;
        }
        checking = true;
        try {
          fiber.update();
        } finally {
          checking = false;
        }
        if (recheck) {
          recheck = false;
          fiber.check();
        }
      },
      update() {
        const ready = required.every((name) => codexPlusServices.has(name));
        const current = inject.map((name) => codexPlusServices.get(name)?.token ?? "").join("|");
        if (fiber.ctx && (!ready || current !== tokens)) {
          const ctx = fiber.ctx;
          fiber.ctx = null;
          fiber.state = "pending";
          ctx.dispose();
        }
        if (!fiber.ctx && ready && fiber.state !== "disposed") {
          if (fiber.state === "failed" && current === failedTokens) return;
          tokens = current;
          failedTokens = null;
          fiber.state = "active";
          try {
            fiber.ctx = codexPlusInstantiateExtension({ apply, scriptKey, manifest, extensionId, inject, fiber });
          } catch (error) {
            fiber.state = "failed";
            failedTokens = tokens;
            codexPlusMarkExtensionFailure(scriptKey, `${extensionId}: ${String(error?.stack || error?.message || error)}`);
          }
        }
      },
      dispose() {
        if (fiber.state === "disposed") return;
        fiber.state = "disposed";
        codexPlusServiceFibers.delete(fiber);
        const ctx = fiber.ctx;
        fiber.ctx = null;
        ctx?.dispose();
      },
    };
    codexPlusServiceFibers.add(fiber);
    fiber.check();
    return fiber;
  }

  /** 创建并应用一个拓展实例。inject 里的服务挂到 ctx 上；fiber 是它所属的生命周期句柄（可无）。 */
  function codexPlusInstantiateExtension({ apply, scriptKey, manifest, extensionId, inject = [], fiber = null }) {
    const disposers = [];
    const provisions = new Set();
    let disposed = false;

    /** 登记一个撤销函数，返回「提前撤销」。实例已卸载时立刻执行。 */
    const track = (dispose) => {
      if (typeof dispose !== "function") return () => {};
      let active = true;
      const entry = () => {
        if (!active) return;
        active = false;
        dispose();
      };
      if (disposed) {
        runCodexPlusExtensionCallback(scriptKey, `${extensionId}.dispose`, entry);
        return () => {};
      }
      disposers.push(entry);
      return () => {
        const index = disposers.indexOf(entry);
        if (index >= 0) disposers.splice(index, 1);
        entry();
      };
    };

    // 本实例拿到的服务（ctx.<服务名>、ctx.get）：内置的 sessionQuery / locale 按实例包一层，经它建立的订阅
    // 随本实例卸载撤销（见 codexPlusScopeServiceToInstance）。同一个提供者只包一次，反复读到的是同一个对象。
    const scopedServices = new Map();
    const serviceFor = (name) => {
      const entry = codexPlusServices.get(name);
      if (!entry) return undefined;
      const cached = scopedServices.get(name);
      if (cached?.token === entry.token) return cached.value;
      const value = codexPlusScopeServiceToInstance(name, entry, track);
      if (value !== entry.value) scopedServices.set(name, { token: entry.token, value });
      return value;
    };

    // 多实例时注册项的 id 带上实例 id，同一个拓展的几份不会互相顶掉。拓展没给 id、由注册函数按名字起默认 id 的
    // 几类（命令 cmd-<名字>、主题 theme-<id>、带 definition.id 的设置分区）靠 instanceId 在那边补同样的后缀；
    // 「每个拓展一个」的设置面板靠它认出多实例。单实例时不带 instanceId，id 与以前完全一样。
    const instanceId = manifest?.instance?.id;
    const registerOptions = (itemOptions) => ({
      ...(itemOptions || {}),
      ...(instanceId && itemOptions?.id ? { id: `${itemOptions.id}@${instanceId}` } : {}),
      ...(instanceId ? { instanceId } : {}),
      scriptKey,
    });
    // 按拓展隔离的本地存储：键名自动带拓展 id 前缀，值按 JSON 存取。
    const storagePrefix = `codexpp:ext:${extensionId}:`;
    const storage = {
      get(key, fallback = null) {
        try {
          const raw = localStorage.getItem(storagePrefix + key);
          return raw === null ? fallback : JSON.parse(raw);
        } catch {
          return fallback;
        }
      },
      set(key, value) {
        localStorage.setItem(storagePrefix + key, JSON.stringify(value));
      },
      remove(key) {
        localStorage.removeItem(storagePrefix + key);
      },
      keys() {
        const out = [];
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index);
          if (key?.startsWith(storagePrefix)) out.push(key.slice(storagePrefix.length));
        }
        return out;
      },
    };
    const info = { id: extensionId, scriptKey };
    const readyHandlers = new Set();
    let applied = false;
    const locale = Object.freeze({
      /** 当前语言 id（取 Codex 页面的 lang，如 zh-CN）。 */
      get current() {
        return codexPlusCurrentLocale();
      },
      /** register(ns, { zh: {...}, en: {...} }) 或 register(ns, "zh", {...})；随实例卸载撤销。 */
      register(ns, langOrDicts, dict) {
        const space = String(ns || extensionId);
        if (typeof langOrDicts === "string") return track(codexPlusRegisterLocale(space, langOrDicts, dict));
        const disposers = Object.entries(langOrDicts || {}).map(([lang, value]) => codexPlusRegisterLocale(space, lang, value));
        return track(() => disposers.forEach((dispose) => dispose()));
      },
      /** 绑定命名空间，返回 t(key, params)。 */
      bind(ns) {
        const space = String(ns || extensionId);
        return (key, params) => codexPlusTranslate(space, key, params);
      },
      /** 在本拓展的命名空间里翻译（包内 locale/*.json 已自动登记在这里）。 */
      t(key, params) {
        return codexPlusTranslate(extensionId, key, params);
      },
      /** 解析 { en, zh, ... } 形式的多语言文本。 */
      resolve: codexPlusResolveText,
    });

    // 生效配置（清单 config 默认值叠加用户在管理器 / 对话里设置的值）。改配置会热重载拓展，这里是只读快照。
    let config = Object.freeze({ ...(manifest?.config && typeof manifest.config === "object" ? manifest.config : {}) });
    const configHandlers = new Set();
    // 常驻后台：call 调方法（首次调用时 codex-max 启动后台进程），on 订阅后台 emit 的事件（长轮询，
    // 随实例卸载停止；on 本身不启动后台）。走内部桥接路由，不经拓展路由白名单，key 固定为本脚本。
    // 用过后台的实例卸载时通知 codex-max 停掉它；带实例标识，热重载时不会误停新实例拉起的后台。
    const backendHandlers = new Map();
    const backendInstance = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    let backendPolling = false;
    let backendStopTracked = false;
    const trackBackendStop = () => {
      if (backendStopTracked) return;
      backendStopTracked = true;
      track(() => {
        const stops = window.__codexPlusPendingBackendStops ||= new Map();
        const pending = backendBridge("/extensions/backend/stop", {});
        stops.set(backendInstance, { key: scriptKey, pending });
        const done = () => stops.delete(backendInstance);
        void pending.then(done, done);
      });
    };
    const backendBridge = (path, payload) => {
      const bridge = typeof codexMaxHostBridge === "function" ? codexMaxHostBridge : window.__codexSessionDeleteBridge;
      if (typeof bridge !== "function") return Promise.reject(new Error("Codex 页面尚未连接，请稍后重试"));
      return Promise.resolve(bridge(path, { key: scriptKey, instance: backendInstance, ...payload })).then((result) => {
        if (result?.status === "failed" || result?.error) throw new Error(result.message || result.error || `${path} 调用失败`);
        return result;
      });
    };
    const pollBackendEvents = async () => {
      if (backendPolling) return;
      backendPolling = true;
      // 首次订阅从队尾开始：后台已在跑时，订阅前的旧事件不重放给这个页面实例。
      let since = "latest";
      try {
        while (!disposed && backendHandlers.size) {
          let result;
          try {
            result = await backendBridge("/extensions/backend/events", { since, waitMs: since === "latest" ? 0 : 20000 });
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            continue;
          }
          for (const item of result.events || []) {
            for (const name of [item.event, "*"]) {
              for (const handler of [...(backendHandlers.get(name) || [])]) {
                runCodexPlusExtensionCallback(scriptKey, `backend.on:${item.event}`, () => handler(item.payload, { event: item.event }));
              }
            }
          }
          since = Number(result.next) || (since === "latest" ? 0 : since);
          // 后台还没起：稍后再看，不空转。
          if (!result.running) await new Promise((resolve) => setTimeout(resolve, 3000));
        }
      } finally {
        backendPolling = false;
      }
    };
    const backend = {
      call(method, params = null, callOptions = {}) {
        const timeoutMs = Number.isFinite(callOptions.timeout) ? Number(callOptions.timeout) : undefined;
        trackBackendStop();
        return backendBridge("/extensions/backend/call", { method: String(method), params, timeoutMs }).then((result) => result.result);
      },
      on(event, handler) {
        if (typeof handler !== "function") throw new Error("后台事件处理器必须是函数");
        const name = String(event);
        if (!backendHandlers.has(name)) backendHandlers.set(name, new Set());
        backendHandlers.get(name).add(handler);
        void pollBackendEvents();
        return track(() => {
          const set = backendHandlers.get(name);
          set?.delete(handler);
          if (set && !set.size) backendHandlers.delete(name);
        });
      },
    };
    let connectionApi;
    let nativeApi;
    const ctx = {
      get connections() {
        return connectionApi ||= connectionAccess(manifest, track, () => disposed);
      },
      get native() {
        if (manifest?.permissions?.native !== true) throw new Error(`拓展 ${extensionId} 未在 codexpp.json 声明 native 权限`);
        return nativeApi ||= codexPlusNativeAccess(manifest, () => disposed, track, scriptKey);
      },
      id: extensionId,
      scriptKey,
      manifest,
      /** 清单 instances 里的哪一份（{ id, name }）；没声明实例时为 null。 */
      instance: manifest?.instance ?? null,
      // 目标编辑器在切换会话后可能失效，禁止在旧节点写入，也不暴露发送操作。
      composer: Object.freeze({
        editorFrom(target) { return disposed ? null : codexPlusComposerEditorFrom(target); },
        hosts() { return disposed ? [] : codexPlusComposerActionHosts(); },
        insertText(editor, text) {
          if (disposed || !editor?.isConnected || !codexPlusComposerActionHosts().some((h) => h.editor === editor)) return false;
          return codexPlusInsertComposerText(editor, text);
        },
      }),
      panelsFor(key) {
        if (disposed || !key) return [];
        return [codexPlusRegistry.pages, codexPlusRegistry.sidePanels].flatMap((items) =>
          [...items.entries()].filter(([, item]) => item.scriptKey === key && typeof item.render === "function")
            .map(([id, item]) => ({
              title: item.title,
              render({ container, close }) {
                if (disposed || items.get(id) !== item) return;
                const result = runCodexPlusExtensionCallback(key, "panel.render", () => item.render({ container, close, script: key }));
                if (!result.ok) return;
                const release = typeof result.value === "function" ? result.value : item.onCleanup;
                if (typeof release === "function") return track(() => runCodexPlusExtensionCallback(key, "panel.cleanup", release));
              },
            })));
      },
      async navigate(path) {
        if (disposed || typeof path !== "string" || !/^\/local\/[a-zA-Z0-9_-]{1,128}$/.test(path)) {
          throw new Error("只能定位到本地会话");
        }
        window.dispatchEvent(new MessageEvent("message", { data: { type: "navigate-to-route", path } }));
        return null;
      },
      get enhancementsEnabled() {
        return typeof codexPlusBackendSettings === "undefined" || codexPlusBackendSettings.enhancementsEnabled !== false;
      },
      get config() {
        return config;
      },
      /**
       * 配置原地更新：handler(新配置, 旧配置) 返回 true 表示接住了（ctx.config 换成新值，不重载）；
       * 这个拓展只要有一个实例没接，就照常整体热重载（同 Cordis 的 internal/update 否决重启）。
       */
      onConfigUpdate(handler) {
        if (typeof handler !== "function") throw new Error("onConfigUpdate 需要一个函数");
        configHandlers.add(handler);
        return track(() => configHandlers.delete(handler));
      },
      /** 内核用：问本实例能否原地接住新配置。 */
      __tryConfigUpdate(next) {
        if (!configHandlers.size) return false;
        const frozen = Object.freeze({ ...(next && typeof next === "object" ? next : {}) });
        for (const handler of [...configHandlers]) {
          const result = runCodexPlusExtensionCallback(scriptKey, `${extensionId}.onConfigUpdate`, () => handler(frozen, config));
          if (!result.ok || result.value !== true) return false;
        }
        config = frozen;
        return true;
      },
      backend,
      get themes() {
        return codexPlusServices.get("themes")?.value;
      },
      get disposed() {
        return disposed;
      },
      storage,

      locale,

      /**
       * 包内资源的地址（data URL），可直接给 img.src / audio.src / CSS url()。资源放在包的 assets/ 下，
       * 例如 ctx.asset("assets/pet.png")；找不到时返回空串（单文件脚本没有资源）。
       */
      asset(path) {
        const key = String(path || "").replace(/^\.?\//, "");
        const assets = manifest?.assets && typeof manifest.assets === "object" ? manifest.assets : {};
        return assets[key] || assets[`assets/${key}`] || "";
      },

      /** 提供一个服务（扁平命名空间，重名抛错）；随实例卸载撤销，依赖它的拓展随之卸载。 */
      provide(name, value) {
        const release = codexPlusProvideService(String(name), value, scriptKey || extensionId);
        const unregister = () => {
          provisions.delete(unregister);
          release();
        };
        if (disposed) unregister();
        else provisions.add(unregister);
        return unregister;
      },
      /** 取一个服务，不存在时返回 undefined（可选依赖用这个；必需依赖请在 inject 里声明）。 */
      get(name) {
        return serviceFor(String(name));
      },
      /** 子作用域：deps 里的服务齐全时以子 ctx 调用 apply，服务消失时卸载、回来时重新应用。 */
      inject(deps, apply) {
        if (typeof apply !== "function") throw new Error("inject 需要 apply(ctx) 函数");
        const child = codexPlusCreateExtensionFiber({
          apply, scriptKey, manifest, extensionId, inject: codexPlusNormalizeInject(deps), required: codexPlusRequiredInject(deps),
        });
        track(() => child.dispose());
        return child;
      },

      /** 立即执行 fn；它返回的函数在卸载时调用。 */
      effect(fn) {
        if (typeof fn !== "function") throw new Error("effect 需要一个函数");
        const result = fn();
        if (!codexPlusIsThenable(result)) return track(result);
        // 异步 effect：等它给出撤销函数；实例先卸载了就在拿到时立刻撤销。
        let cancelled = false;
        let dispose = null;
        Promise.resolve(result).then((value) => {
          if (typeof value !== "function") return;
          if (cancelled) runCodexPlusExtensionCallback(scriptKey, `${extensionId}.dispose`, value);
          else dispose = value;
        }, (error) => ctx.fail(error));
        return track(() => {
          cancelled = true;
          dispose?.();
        });
      },

      registerRowAction(definition, itemOptions) {
        return track(codexPlusRegisterExtensionItem("rowAction", codexPlusRegistry.rowActions, definition, registerOptions(itemOptions)));
      },
      registerNavEntry(definition, itemOptions) {
        return track(codexPlusRegisterExtensionItem("navEntry", codexPlusRegistry.navEntries, definition, registerOptions(itemOptions)));
      },
      registerMenuItem(definition, itemOptions) {
        return track(codexPlusRegisterExtensionItem("menuItem", codexPlusRegistry.menuItems, definition, registerOptions(itemOptions)));
      },
      registerPage(definition, itemOptions) {
        return track(codexPlusRegisterExtensionPage(definition, registerOptions(itemOptions)));
      },
      registerCommand(definition, itemOptions) {
        return track(codexPlusRegisterExtensionCommand(definition, registerOptions(itemOptions)));
      },
      registerComposerAction(definition, itemOptions) {
        return track(codexPlusRegisterExtensionItem("composerAction", codexPlusRegistry.composerActions, definition, registerOptions(itemOptions)));
      },
      registerMessageAction(definition, itemOptions) {
        return track(codexPlusRegisterExtensionItem("messageAction", codexPlusRegistry.messageActions, definition, registerOptions(itemOptions)));
      },
      registerMessageDecoration(definition, itemOptions) {
        return track(codexPlusRegisterExtensionItem("messageDecoration", codexPlusRegistry.messageDecorations, definition, registerOptions(itemOptions)));
      },
      registerSlot(definition, itemOptions) {
        const slot = codexPlusRegisterExtensionSlot(definition, registerOptions(itemOptions));
        const handle = track(slot);
        handle.refresh = slot.refresh;
        return handle;
      },
      registerSettingsPanel(definition, itemOptions) {
        return track(codexPlusRegisterSettingsPanel(definition, registerOptions(itemOptions)));
      },
      registerToolView(definition, itemOptions) {
        const view = codexPlusRegisterToolView(definition, registerOptions(itemOptions));
        const handle = track(view);
        handle.refresh = view.refresh;
        return handle;
      },
      registerSettingsSection(definition, itemOptions) {
        return track(codexPlusRegisterSettingsSection(definition, registerOptions(itemOptions)));
      },
      registerInputTrigger(definition, itemOptions) {
        return track(codexPlusRegisterInputTrigger(definition, registerOptions(itemOptions)));
      },
      registerShortcut(definition, itemOptions) {
        return track(codexPlusRegisterShortcut(definition, registerOptions(itemOptions)));
      },
      registerTheme(definition, itemOptions) {
        return track(codexPlusRegisterTheme(definition, registerOptions(itemOptions)));
      },
      /** 当前打开的 Codex 会话 id；首页、新对话还没有 id 时为空串。 */
      currentSessionId() {
        return codexPlusCurrentSessionId();
      },
      /** 弹对话框问用户，返回 { value, text }；取消为 null。 */
      ask(question) {
        return codexPlusAsk(question);
      },
      registerSidePanel(definition, itemOptions) {
        const panel = codexPlusRegisterExtensionSidePanel(definition, registerOptions(itemOptions));
        const handle = track(panel);
        handle.open = panel.open;
        handle.close = panel.close;
        handle.toggle = panel.toggle;
        return handle;
      },

      on(event, handler) {
        if (typeof event !== "string" || !event) throw new Error("事件名不能为空");
        if (typeof handler !== "function") throw new Error("事件处理器必须是函数");
        // ready / dispose 只属于本实例（同 Cordis）：ready 在 apply（含异步部分）完成后触发，dispose 随卸载。
        if (event === "ready") {
          if (applied) {
            queueMicrotask(() => !disposed && runCodexPlusExtensionCallback(scriptKey, `${extensionId}.ready`, handler));
            return () => {};
          }
          readyHandlers.add(handler);
          return track(() => readyHandlers.delete(handler));
        }
        if (event === "dispose") return track(() => runCodexPlusExtensionCallback(scriptKey, `${extensionId}.dispose`, handler));
        const listener = { handler, scriptKey };
        if (!codexPlusExtensionListeners.has(event)) codexPlusExtensionListeners.set(event, new Set());
        codexPlusExtensionListeners.get(event).add(listener);
        if (codexPlusSessionWatchEvents.includes(event)) codexPlusEnsureSessionWatcher();
        return track(() => {
          const listeners = codexPlusExtensionListeners.get(event);
          listeners?.delete(listener);
          if (listeners && !listeners.size) codexPlusExtensionListeners.delete(event);
        });
      },
      emit(event, ...args) {
        codexPlusEmitExtensionEvent(event, args);
      },

      intercept(name, handler, interceptOptions = {}) {
        if (typeof name !== "string" || !name) throw new Error("中间件链名不能为空");
        if (typeof handler !== "function") throw new Error("中间件必须是函数");
        const item = {
          handler,
          scriptKey,
          order: Number.isFinite(interceptOptions.order) ? Number(interceptOptions.order) : 0,
          seq: ++codexPlusExtensionInterceptorSeq,
        };
        const chain = [...(codexPlusExtensionInterceptors.get(name) || []), item];
        chain.sort((left, right) => left.order - right.order || left.seq - right.seq);
        codexPlusExtensionInterceptors.set(name, chain);
        return track(() => {
          const rest = (codexPlusExtensionInterceptors.get(name) || []).filter((entry) => entry !== item);
          if (rest.length) codexPlusExtensionInterceptors.set(name, rest);
          else codexPlusExtensionInterceptors.delete(name);
        });
      },
      waterfall(name, value) {
        return codexPlusRunWaterfall(name, value);
      },

      listen(target, type, handler, listenOptions) {
        if (!target || typeof target.addEventListener !== "function") throw new Error("listen 的目标必须支持 addEventListener");
        target.addEventListener(type, handler, listenOptions);
        return track(() => target.removeEventListener(type, handler, listenOptions));
      },
      setTimeout(handler, delay, ...args) {
        let timer = null;
        const revoke = track(() => window.clearTimeout(timer));
        timer = window.setTimeout(() => {
          revoke();
          runCodexPlusExtensionCallback(scriptKey, `${extensionId}.setTimeout`, () => handler(...args));
        }, delay);
        return revoke;
      },
      setInterval(handler, delay, ...args) {
        const timer = window.setInterval(() => {
          runCodexPlusExtensionCallback(scriptKey, `${extensionId}.setInterval`, () => handler(...args));
        }, delay);
        return track(() => window.clearInterval(timer));
      },
      /**
       * 跟着 codex-max 的页面扫描跑：Codex 的界面变了（会话切换、侧栏重建、输入框重建……）时调用 handler，
       * 按帧合并、页面隐藏时不跑。phase：deferred（默认，完整扫描）或 light（每次变化都跑的轻量扫描，handler 要便宜）。
       * handler 插进页面的节点必须带 data-codex-plus-ext 属性，否则会触发自喂扫描循环。返回的撤销函数带 run()：立即跑一次。
       */
      onScan(handler, scanOptions = {}) {
        if (typeof handler !== "function") throw new Error("onScan 需要一个函数");
        const step = () => runCodexPlusExtensionCallback(scriptKey, `${extensionId}.onScan`, handler);
        const revoke = track(registerCodexPlusScanStep(scriptKey, step, scanOptions?.phase));
        revoke.run = () => {
          if (!disposed) step();
        };
        return revoke;
      },

      /**
       * 调后端路由。拓展包只能调清单 permissions.routes 声明过的路由；单文件脚本
       * 没有清单，沿用全局白名单。这是声明约束而非安全边界：拓展与页面同权。
       */
      call(route, payload, callOptions) {
        if (manifest) {
          const routes = Array.isArray(manifest.permissions?.routes) ? manifest.permissions.routes : [];
          if (!routes.includes(route)) {
            return Promise.reject(new Error(`拓展 ${extensionId} 未在 codexpp.json 声明路由权限：${route}`));
          }
        }
        return codexPlusExtensionCall(route, payload, callOptions, !!manifest, manifest ? scriptKey : "");
      },
      toast(message, toastOptions) {
        return runCodexPlusExtensionCallback(scriptKey, `${extensionId}.toast`, () => showToast(String(message ?? ""), toastOptions || {}));
      },
      fail(error) {
        codexPlusMarkExtensionFailure(scriptKey, `${extensionId}: ${String(error?.stack || error?.message || error)}`);
      },

      /** 卸载：按注册逆序撤销，单项撤销抛错只记录、不中断其余撤销。 */
      dispose() {
        if (disposed) return;
        disposed = true;
        // 撤回服务会同步通知依赖方先退出。此时提供方的其他资源仍可用于清理。
        for (const release of [...provisions].reverse()) release();
        for (const entry of disposers.splice(0).reverse()) {
          runCodexPlusExtensionCallback(scriptKey, `${extensionId}.dispose`, entry);
        }
        codexPlusExtensionInstances.delete(ctx);
        codexPlusEmitExtensionEvent("extension/dispose", [info]);
        if (typeof scheduleCodexPlusExtensionsChanged === "function") scheduleCodexPlusExtensionsChanged();
      },
    };

    // 拓展包自带的 locale/<语言>.json 登记到本拓展的命名空间。
    if (manifest?.locales && typeof manifest.locales === "object") {
      for (const [lang, dict] of Object.entries(manifest.locales)) {
        if (dict && typeof dict === "object") track(codexPlusRegisterLocale(extensionId, lang, dict));
      }
    }
    // 声明过的服务挂到 ctx 上（读的是当前提供者的值；换了提供者时整个实例会被重建）。
    for (const name of inject) {
      if (Object.prototype.hasOwnProperty.call(ctx, name)) continue;
      Object.defineProperty(ctx, name, { enumerable: true, get: () => serviceFor(name) });
    }
    if (fiber) Object.defineProperty(ctx, "fiber", { value: fiber });
    codexPlusExtensionInstances.add(ctx);

    let result;
    try {
      result = apply(ctx);
    } catch (error) {
      ctx.dispose();
      throw error;
    }
    // apply 完成（异步 apply 等它 resolve）后才算应用好：发 extension/apply，再调本实例的 ready 监听器。
    const settle = () => {
      if (disposed) return;
      applied = true;
      codexPlusEmitExtensionEvent("extension/apply", [info]);
      if (typeof scheduleCodexPlusExtensionsChanged === "function") scheduleCodexPlusExtensionsChanged();
      for (const handler of [...readyHandlers]) runCodexPlusExtensionCallback(scriptKey, `${extensionId}.ready`, handler);
      readyHandlers.clear();
    };
    if (codexPlusIsThenable(result)) {
      Promise.resolve(result).then(settle, (error) => {
        ctx.fail(error);
        ctx.dispose();
      });
    } else {
      settle();
    }
    return ctx;
  }

  /**
   * 同一个文档里重复注入之后，把用户脚本搬到这一代内核上。99-startup 在 window.codexPlus 挂好后调一次。
   *
   * codex-max 重启 / 升级而 Codex 没重启、或看门狗补注入时，注入脚本在同一个页面里再执行一遍：注册表、监听表、
   * 中间件表都是新闭包，用户脚本（含随包发布的官方拓展）却不会重跑——页面已经初始化过，/user-scripts/load
   * 对它什么都不执行。它们的实例还挂在上一代内核上：codex/request、agent/pre-step 这类拦截静默失效，
   * 定时器、监听、扫描步骤却还在跑。这里请求一次显式重载：后端让页面先跑各脚本登记的清理函数
   * （codexPlus.extension 创建的实例自动登记了，会从旧内核上卸掉），再把脚本在这一代内核上重跑一遍。
   *
   * 只在不会整页刷新时才请求：prepareReload（assets/inject/user-scripts-runtime.js）遇到没登记清理函数的脚本
   * 会退回 window.location.reload()，那会打断用户正在进行的对话。所以按它的同一个条件先查一遍——每个脚本
   * 都登记了清理函数、且没有等着执行的整页刷新——不满足就保持现状，只记一条诊断。
   * （清理函数执行时才抛错、或普通函数返回了 Promise，prepareReload 仍会整页刷新，这两种事先看不出来。）
   * 请求放在微任务里发，不占注入脚本的同步执行；失败只记诊断、不抛错。
   * 不会循环：重载执行的是用户脚本包，不会重跑注入脚本，注入代际不再涨，本函数每次注入只跑这一回。
   *
   * 返回是否发起了重载请求。
   */
  /**
   * 重载请求晚这么久再发。重新注入时新旧两条桥接连接会并存一小会儿，立刻发的话两条连接都会收到并各处理一遍，
   * 用户脚本就被连着重载两次（在真实的 Codex 上测到过）。等旧连接让位之后再发，只重载一次。
   */
  const codexPlusRehomeDelayMs = 1000;

  function codexPlusRehomeUserScriptsAfterReinjection(delayMs = codexPlusRehomeDelayMs) {
    const note = (message) => codexPlusMarkExtensionFailure("", message);
    try {
      // 首次注入：用户脚本还没加载，稍后由 /user-scripts/load 直接跑在这一代内核上。
      if (codexPlusInjectionGeneration <= 1) return false;
      const runtime = window.__codexPlusUserScripts;
      const scripts = Object.values(runtime?.scripts || {});
      // 没有用户脚本（总开关关着、这次启动跳过了拓展、还没加载）就没有要搬的东西；整页刷新已经排上的也不用管。
      if (!scripts.length || runtime.refreshPending) return false;
      // 异步的清理函数 prepareReload 也等不了，同样退回整页刷新：async 函数一眼认得出，一并算进去。
      const isAsync = (cleanup) => Object.prototype.toString.call(cleanup) === "[object AsyncFunction]";
      const unsafe = scripts.filter((script) => !script?.cleanups?.length || script.cleanups.some(isAsync));
      if (unsafe.length) {
        note(`重复注入后没有重载用户脚本：${unsafe.map((script) => script?.key || script?.name || "?").join("、")} 没有登记清理函数（或登记的是异步清理函数），重载会刷新整个页面；用户脚本留在上一代内核上，重启 Codex 后恢复`);
        return false;
      }
      new Promise((resolve) => setTimeout(resolve, delayMs)).then(() => {
        // 等的这段时间里又注入了一次：交给更新的那一代去搬。
        if (window.__codexPlusRuntimeGeneration !== codexPlusInjectionGeneration) return null;
        const bridge = typeof codexMaxHostBridge === "function" ? codexMaxHostBridge : window.__codexSessionDeleteBridge;
        if (typeof bridge !== "function") throw new Error("Codex 页面尚未连接");
        return bridge("/user-scripts/reload", {});
      }).then((result) => {
        if (result?.status === "failed" || result?.status === "unknown" || result?.error) {
          note(`重复注入后重载用户脚本失败：${result.message || result.error || result.status}`);
        }
      }, (error) => note(`重复注入后重载用户脚本失败：${String(error?.message || error)}`));
      return true;
    } catch (error) {
      note(`重复注入后重载用户脚本失败：${String(error?.message || error)}`);
      return false;
    }
  }
  /**
   * 拓展的 RPC 层拦截点：`agent/pre-step`、`agent/request` 和 `codex/request`。
   *
   * 新版 Codex 把 app-server manager 搬进了宿主进程，页面经 MessagePort 用 capnweb 协议调它，
   * 页面里已经没有发 turn/start 的请求客户端（见 60-app-server-runtime 的类捕获，只剩旧路径）。
   * 页面能看到的只有 RPC 帧，所以在 MessagePort.prototype.postMessage 上按帧拦截：
   *
   *   - `["push", ["pipeline", id, ["sendRequest"], [method, params, opts]]]`：manager 的通用请求，
   *     走 `codex/request`。
   *   - `["push", ["pipeline", id, ["startConversation"], [params, callbacks]]]`：新会话的首轮，
   *     params 里带 input / collaborationMode，按 turn/start 处理。
   *   - `["resolve", exportId, { start: { request }, steer, resume, … }]`：宿主发起轮次前回调页面要参数，
   *     `start.request` 就是 turn/start 的原样参数，`steer` 是会话忙时改走 turn/steer 的候选。
   *
   * capnweb 的 import id 按 push 顺序隐式分配，所以改写 push 时后面的帧必须按原顺序发出。
   * 本地上下文刷新单独等待 resolve，允许它的预检请求通过；没有拓展或上下文刷新时同步放行。
   *
   * 插件请求（`plugin/*`）也只走这里：插件市场适配层（62）按请求给出「自己作答」或「在原生结果上补条目」，
   * 本层负责把回包对上号、摘下来、改好再投回（见 codexPlusRpcNoteFrame / codexPlusRpcAnswerIncoming）。
   *
   * 语义（`ctx.on(name, async (params, next) => …)`，先 `await next()` 拿下游决定再改）：
   *   - `agent/pre-step`：params `{ agent, turn, step, messages, signal }`，决定是
   *     `{ kind: "enter", messages }` 或 `{ kind: "reject", reason? }`。拒绝时这一轮不发出。
   *   - `agent/request`：params `{ agent, turn, step, signal }`，返回 `{ provider, model, reasoningEffort }`。
   * 同一条用户消息只跑一次这两条链（按 clientUserMessageId 缓存），结果套用到它的所有候选帧上。
   */
  const codexPlusRpcInterceptorVersion = 22;
  const codexPlusRpcMiddlewareTimeoutMs = (typeof codexPlusRpcMiddlewareTimeoutMsOverride === "number"
    && codexPlusRpcMiddlewareTimeoutMsOverride > 0)
    ? codexPlusRpcMiddlewareTimeoutMsOverride : 5000;
  const codexPlusRpcPreparationTimeoutMs = 120000;
  const codexPlusRpcOpaque = Symbol("codexPlusRpcOpaque");
  const codexPlusRpcSourceItem = Symbol("codexPlusRpcSourceItem");
  const codexPlusRpcPushFailure = window.__codexPlusRpcFrameInterceptor?.pushFailure || Symbol("codexPlusRpcPushFailure");
  const codexPlusRpcPortQueues = new WeakMap();
  const codexPlusRpcRejectionPorts = window.__codexPlusRpcRejectionPorts ||= new WeakMap();
  const codexPlusRpcCreationFailures = window.__codexPlusRpcCreationFailures ||= new WeakMap();
  const codexPlusRpcResumeGates = window.__codexPlusRpcResumeGates ||= new WeakMap();
  const codexPlusRpcTurnCache = new Map();
  const codexPlusRpcTurnCacheLimit = 64;
  const codexPlusRpcHostReceivers = window.__codexPlusRpcHostReceivers
    ||= new WeakMap();
  const codexPlusRpcTurnPreparations = window.__codexPlusRpcTurnPreparations ||= new Map();
  // 每个端口的 push 计数与待处理的回包；frames 记下要由本层作答的 push（planFrame 可能对同一帧调用多次）。
  const codexPlusRpcAnswers = window.__codexPlusRpcAnswers ||= { trackers: new WeakMap(), frames: new WeakMap(), seq: 0 };
  const codexPlusRpcAnswerTimeoutMs = 15_000;
  const codexPlusRpcAnswerPendingMs = 90_000;
  // 中间件熔断阈值：连续这么多个改写计划等满超时，就认定有拓展的中间件挂住了。
  const codexPlusRpcBreakerThreshold = 3;
  // 熔断冷却时间：这段时间内当作没有拓展中间件，帧原样放行；到点后再试，头一个计划又超时就立刻重新熔断。
  const codexPlusRpcBreakerCooldownMs = 60_000;

  /**
   * 中间件熔断。超时是逐帧等的（codexPlusRpcRunPlan），一个不 resolve 的中间件会让端口队列里每一帧
   * 各等满一次；连续超时到阈值后，冷却期内下面几个「有没有拓展要拦」的判断一律答没有：
   * 只为拓展拦的帧同步放行，上下文刷新、供应商预检这些原生环节照常走。
   *
   * 状态挂在 window.__codexPlusRpcFrameInterceptor.breaker 上、每次安装都换新的：同版本重新注入时
   * 已打补丁的 postMessage（连同它的发送循环）还是上一代闭包，判断帧的却是新一代，两边得读同一份。
   */
  function codexPlusRpcNewBreaker() {
    return { timeouts: 0, openUntil: 0 };
  }

  function codexPlusRpcBreakerOpen() {
    const breaker = window.__codexPlusRpcFrameInterceptor?.breaker;
    return !!breaker && Date.now() < breaker.openUntil;
  }

  /** 每个计划的中间件阶段结束时记一次：超时累加，没超时（正常完成或出错放行）清零。 */
  function codexPlusRpcNoteMiddlewareOutcome(timedOut) {
    const breaker = window.__codexPlusRpcFrameInterceptor?.breaker;
    if (!breaker) return;
    const now = Date.now();
    // 熔断前就在等的计划（别的端口）此时才回来：冷却期内不计数，也不再记日志。
    if (now < breaker.openUntil) return;
    if (!timedOut) {
      breaker.timeouts = 0;
      return;
    }
    breaker.timeouts += 1;
    if (breaker.timeouts < codexPlusRpcBreakerThreshold) {
      codexPlusMarkExtensionFailure("", "rpc 拓展中间件超时，已跳过它的改写");
      return;
    }
    // 计数停在阈值前一格：冷却结束后头一个计划又超时就直接重新熔断，不必再等满三次。
    breaker.timeouts = codexPlusRpcBreakerThreshold - 1;
    breaker.openUntil = now + codexPlusRpcBreakerCooldownMs;
    codexPlusMarkExtensionFailure("",
      `rpc 拓展中间件持续超时，接下来 ${Math.round(codexPlusRpcBreakerCooldownMs / 1000)} 秒跳过拓展拦截、原样放行`);
  }

  async function codexPlusRpcSerializeTurn(threadId, prepare) {
    if (typeof threadId !== "string" || !threadId) return prepare();
    const previous = codexPlusRpcTurnPreparations.get(threadId);
    let release;
    const tail = new Promise((resolve) => { release = resolve; });
    codexPlusRpcTurnPreparations.set(threadId, tail);
    await previous;
    try {
      return await prepare();
    } finally {
      if (codexPlusRpcTurnPreparations.get(threadId) === tail) codexPlusRpcTurnPreparations.delete(threadId);
      release();
    }
  }

  function codexPlusRpcReceiverHost(port, expr) {
    let receivers = codexPlusRpcHostReceivers.get(port);
    if (expr[2][0] === "subscribe") {
      const hostId = expr[3][0]?.key?.hostId;
      if (typeof hostId === "string" && hostId) {
        if (!receivers) codexPlusRpcHostReceivers.set(port, receivers = new Map());
        const previous = receivers.get(expr[1]);
        receivers.set(expr[1], previous === undefined || previous === hostId ? hostId : "");
      }
    }
    return receivers?.get(expr[1]) || "";
  }

  function codexPlusRpcIsPlainObject(value) {
    if (!value || typeof value !== "object") return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  /** capnweb 值 → 普通 JS 值。数组编码成 `[[…]]`；其它数组是带标签的值（导出的回调、错误等），原样包起来不给改。 */
  function codexPlusRpcDecode(value) {
    if (Array.isArray(value)) {
      if (value.length === 1 && Array.isArray(value[0])) return value[0].map(codexPlusRpcDecode);
      return { [codexPlusRpcOpaque]: value };
    }
    if (codexPlusRpcIsPlainObject(value)) {
      const out = {};
      for (const key of Object.keys(value)) out[key] = codexPlusRpcDecode(value[key]);
      return out;
    }
    return value;
  }

  function codexPlusRpcEncode(value) {
    if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, codexPlusRpcOpaque)) {
      return value[codexPlusRpcOpaque];
    }
    if (Array.isArray(value)) return [value.map(codexPlusRpcEncode)];
    if (codexPlusRpcIsPlainObject(value)) {
      const out = {};
      for (const key of Object.keys(value)) out[key] = codexPlusRpcEncode(value[key]);
      return out;
    }
    return value;
  }

  function codexPlusRpcHasListeners(name) {
    try {
      return !codexPlusRpcBreakerOpen() && !!codexPlusExtensionListeners.get(name)?.size;
    } catch {
      return false;
    }
  }

  function codexPlusRpcWantsRequestChain() {
    try {
      return !codexPlusRpcBreakerOpen() && codexPlusExtensionInterceptors.has("codex/request");
    } catch {
      return false;
    }
  }

  function codexPlusRpcWantsTurnHooks() {
    return codexPlusRpcHasListeners("agent/pre-step")
      || codexPlusRpcHasListeners("agent/request")
      || codexPlusRpcWantsRequestChain();
  }

  /**
   * 可等待下游的 waterfall：监听器按注册顺序 `handler(params, next)`，`next()` 不带参数、返回下游决定，
   * 链尾是 fallback。另外做了出错隔离：监听器抛错或 reject 时记到该拓展名下，按调用 next() 处理，
   * 不能因为一个拓展挡住 Codex 发消息。返回 undefined 也按 next() 处理。
   */
  function codexPlusRunListenerWaterfall(name, params, fallback) {
    const chain = [...(codexPlusExtensionListeners.get(name) || [])];
    const step = (index) => {
      if (index >= chain.length) return Promise.resolve().then(fallback);
      const item = chain[index];
      let downstream = null;
      const next = () => (downstream ||= step(index + 1));
      const outcome = runCodexPlusExtensionCallback(item.scriptKey, `on:${name}`, () => item.handler(params, next));
      if (!outcome.ok) return next();
      return Promise.resolve(outcome.value).then(
        (value) => (value === undefined ? next() : value),
        (error) => {
          codexPlusMarkExtensionFailure(item.scriptKey, `on:${name}: ${String(error?.stack || error?.message || error)}`);
          return next();
        },
      );
    };
    return step(0);
  }

  /** Codex 的 input 条目 → 拓展看到的用户消息。非文本条目（图片、提及等）原样放进 content，改写回去时保留。 */
  function codexPlusRpcInputToMessages(input, id) {
    const content = (Array.isArray(input) ? input : []).map((item) => {
      if (item?.type !== "text") return { ...item };
      const part = { type: "text", text: String(item.text ?? "") };
      Object.defineProperty(part, codexPlusRpcSourceItem, { value: item });
      return part;
    });
    return [{ role: "user", id: String(id || ""), source: { kind: "user" }, content }];
  }

  /** 拓展消息 → Codex 的 input 条目。文本没改的条目沿用原条目（保留 text_elements 等标注）。 */
  function codexPlusRpcMessagesToInput(messages) {
    const items = [];
    for (const message of Array.isArray(messages) ? messages : []) {
      const content = typeof message?.content === "string"
        ? [{ type: "text", text: message.content }]
        : Array.isArray(message?.content) ? message.content : [];
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        if (part.type !== "text") {
          items.push({ ...part });
          continue;
        }
        const text = String(part.text ?? "");
        const source = part[codexPlusRpcSourceItem];
        items.push(source && source.text === text ? source : { type: "text", text, text_elements: [] });
      }
    }
    return items;
  }

  function codexPlusRpcSplitModel(model) {
    const id = typeof model === "string" ? model : "";
    const slash = id.indexOf("/");
    return slash > 0 ? { provider: id.slice(0, slash), base: id.slice(slash + 1) } : { provider: undefined, base: id };
  }

  /**
   * 对一条用户消息跑 `agent/pre-step` 与 `agent/request`。
   * 返回 { reject } 或 { input, model, reasoningEffort }（没变的字段为 undefined）。
   */
  async function codexPlusRpcRunTurnHooks({ messageId, conversationId, input, settings, signal }) {
    const agent = Object.freeze({
      id: String(conversationId || messageId || ""),
      session: Object.freeze({ id: String(conversationId || "") }),
    });
    const result = {};
    if (codexPlusRpcHasListeners("agent/pre-step")) {
      const messages = codexPlusRpcInputToMessages(input, messageId);
      const decision = await codexPlusRunListenerWaterfall(
        "agent/pre-step",
        { agent, turn: undefined, step: 1, messages, signal, conversationId },
        () => ({ kind: "enter", messages }),
      );
      if (decision?.kind === "reject") return { reject: String(decision.reason || "已被拓展拦截") };
      if (decision?.kind === "enter" && Array.isArray(decision.messages) && decision.messages !== messages) {
        result.input = codexPlusRpcMessagesToInput(decision.messages);
      }
    }
    if (codexPlusRpcHasListeners("agent/request")) {
      const { provider, base } = codexPlusRpcSplitModel(settings?.model);
      const seed = Object.freeze({
        provider,
        model: typeof settings?.model === "string" ? settings.model : undefined,
        reasoningEffort: settings?.reasoning_effort ?? undefined,
      });
      const config = await codexPlusRunListenerWaterfall(
        "agent/request",
        { agent, turn: undefined, step: 1, signal, conversationId },
        () => seed,
      );
      if (config && typeof config === "object" && config !== seed) {
        if (typeof config.model === "string" && config.model && config.model !== seed.model) {
          result.model = config.model;
        } else if (typeof config.provider === "string" && config.provider && config.provider !== provider && base) {
          // 只换了供应商：沿用 codex-max 的「供应商/模型」写法拼回去。
          result.model = `${config.provider}/${base}`;
        }
        if (typeof config.reasoningEffort === "string" && config.reasoningEffort !== seed.reasoningEffort) {
          result.reasoningEffort = config.reasoningEffort;
        }
      }
    }
    return result;
  }

  /** 同一条用户消息的多个候选帧共用一次 hooks 结果。 */
  function codexPlusRpcTurnHooksOnce(key, run) {
    if (!key) return run();
    const cached = codexPlusRpcTurnCache.get(key);
    if (cached) return cached;
    const pending = run();
    codexPlusRpcTurnCache.set(key, pending);
    while (codexPlusRpcTurnCache.size > codexPlusRpcTurnCacheLimit) {
      codexPlusRpcTurnCache.delete(codexPlusRpcTurnCache.keys().next().value);
    }
    return pending;
  }

  function codexPlusRpcApplySettings(holder, outcome) {
    const settings = holder?.collaborationMode?.settings;
    if (!codexPlusRpcIsPlainObject(settings)) return;
    if (outcome.model !== undefined) settings.model = outcome.model;
    if (outcome.reasoningEffort !== undefined) settings.reasoning_effort = outcome.reasoningEffort;
  }

  /** 跑 `codex/request` 链；返回新的 params，没改返回原对象。 */
  async function codexPlusRpcRunRequestChain(method, params) {
    if (!codexPlusRpcWantsRequestChain()) return params;
    const result = await codexPlusRunWaterfall("codex/request", { method, params });
    return result && typeof result === "object" && result.params !== undefined ? result.params : params;
  }

  function codexPlusRpcRejectNotice(reason) {
    try {
      if (typeof showToast !== "function") return;
      showToast(reason, { type: "warn" });
    } catch {}
  }

  function codexPlusRpcRejectPush(frame, reason) {
    const rejected = [...frame];
    rejected[codexPlusRpcPushFailure] = ["error", "Error", reason];
    return rejected;
  }

  /**
   * 回包对号。capnweb 的回包只带 import 序号，序号由对端按 push 顺序隐式分配，帧里看不到，
   * 注入又可能晚于会话开始。所以每个端口从接管起数 push（count），再用看得见的序号校准起点（base）：
   * 页面 pull 的、对端 resolve / reject 的序号都不会超过「起点 + 已发 push 数」，取这些下界里最大的。
   * 页面 await 一次调用就会 pull 刚发的那个 push，所以起点很快就是准的，之后一直准。
   */
  function codexPlusRpcCalibrate(tracker, id) {
    if (!Number.isInteger(id) || id <= 0) return;
    const base = id - tracker.count;
    if (tracker.base === null || base > tracker.base) tracker.base = base;
  }

  /** 页面每发一帧调用一次（排队后重放的帧不再经过这里）：数 push、校准序号、登记要处理的插件请求。 */
  function codexPlusRpcNoteFrame(frame, port) {
    if (!Array.isArray(frame) || (frame[0] !== "push" && frame[0] !== "pull")) return;
    let tracker = codexPlusRpcAnswers.trackers.get(port);
    if (!tracker) {
      tracker = { count: 0, base: null, requests: new Map(), markers: new Map() };
      codexPlusRpcAnswers.trackers.set(port, tracker);
    }
    if (frame[0] === "pull") {
      codexPlusRpcCalibrate(tracker, frame[1]);
      return;
    }
    const ordinal = ++tracker.count;
    const expr = frame[1];
    if (typeof codexPlusPluginNativeRpcHandler !== "function" || !Array.isArray(expr) || expr[0] !== "pipeline"
        || !Array.isArray(expr[2]) || expr[2].length !== 1 || expr[2][0] !== "sendRequest" || !Array.isArray(expr[3])
        || typeof expr[3][0] !== "string" || !expr[3][0].startsWith("plugin/")) return;
    const handler = codexPlusPluginNativeRpcHandler(expr[3][0], codexPlusRpcDecode(expr[3][1]),
      codexPlusRpcReceiverHost(port, expr));
    if (!handler) return;
    const now = Date.now();
    // 回包一直没来的登记项顺手清掉，不另起定时器。
    for (const [key, item] of tracker.requests) {
      if (now - item.at < codexPlusRpcAnswerPendingMs) continue;
      tracker.requests.delete(key);
      if (item.marker) tracker.markers.delete(item.marker);
    }
    const entry = { ordinal, handler, at: now };
    if (handler.answer) {
      // 拒绝理由会原样出现在对端的 reject 里，用它认回包，不依赖序号。
      entry.marker = `codex-max answers ${expr[3][0]} itself (#${++codexPlusRpcAnswers.seq})`;
      entry.outcome = Promise.resolve().then(handler.answer).then((result) => ({ result }), (error) => ({ error }));
      tracker.markers.set(entry.marker, entry);
      codexPlusRpcAnswers.frames.set(frame, entry.marker);
    }
    tracker.requests.set(ordinal, entry);
  }

  /**
   * 对端回包先过这里。命中登记的请求时把这一帧摘下来（换成协议空操作），等适配层给出结果后
   * 向同一端口投一帧 resolve / reject。补条目限时，超时或出错把原帧原样投回，不能让页面的请求一直挂着。
   */
  function codexPlusRpcAnswerIncoming(port, frame) {
    if (!Array.isArray(frame) || (frame[0] !== "resolve" && frame[0] !== "reject")
        || !Number.isInteger(frame[1]) || frame[1] <= 0) return null;
    const tracker = codexPlusRpcAnswers.trackers.get(port);
    if (!tracker) return null;
    codexPlusRpcCalibrate(tracker, frame[1]);
    if (!tracker.requests.size) return null;
    const rejected = frame[0] === "reject";
    const message = rejected && Array.isArray(frame[2]) && frame[2][0] === "error" ? String(frame[2][2] ?? "") : "";
    let entry = rejected ? tracker.markers.get(message) : null;
    if (entry) tracker.base = frame[1] - entry.ordinal;
    else entry = tracker.requests.get(frame[1] - tracker.base);
    if (!entry) return null;
    tracker.requests.delete(entry.ordinal);
    if (entry.marker) tracker.markers.delete(entry.marker);
    let pending;
    if (entry.outcome) {
      // 自己作答的请求在对端一定被拒；收到 resolve 说明对错了号，不动它。
      if (!rejected) return null;
      pending = entry.outcome.then(({ result, error }) => (error
        ? ["reject", frame[1], ["error", "Error", String(error?.message || error)]]
        : ["resolve", frame[1], codexPlusRpcEncode(result)]));
    } else {
      let extended = null;
      try {
        extended = rejected ? entry.handler.extend(undefined, message) : entry.handler.extend(codexPlusRpcDecode(frame[2]));
      } catch {}
      if (!extended) return null;
      let timer = null;
      pending = Promise.race([
        Promise.resolve(extended).then((result) => ["resolve", frame[1], codexPlusRpcEncode(result)]),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("回包处理超时")), codexPlusRpcAnswerTimeoutMs);
        }),
      ]).finally(() => clearTimeout(timer));
    }
    void pending.catch((error) => {
      codexPlusMarkExtensionFailure("", `rpc 回包处理失败，已原样转发：${String(error?.message || error)}`);
      return frame;
    }).then((next) => port.dispatchEvent(new MessageEvent("message", { data: next })))
      .catch((error) => codexPlusMarkExtensionFailure("", `rpc 回包投递失败：${String(error?.message || error)}`));
    // 未知 import 的 resolve 是协议空操作；正半整数不属于任何原生或本层编号。
    return ["resolve", 0.5, ["undefined"]];
  }

  /**
   * 处理一轮对话的参数（就地改 decoded 里的对象）。
   * carriers：[{ method, params, conversationId }]，第一个用来取 input；settings 是本轮的模型设置
   * （缺省取第一个 carrier 的）。settingsHolders：需要同步模型设置的对象（resume 等）。返回 { reject } 或 {}。
   */
  async function codexPlusRpcProcessTurn({ messageId, carriers, settings, settingsHolders, signal }) {
    const primary = carriers[0];
    // 熔断期间不碰缓存：同一条消息挂住的那次 hooks 还缓存在里面，等它就又是一次超时。
    const outcome = codexPlusRpcBreakerOpen() ? {} : await codexPlusRpcTurnHooksOnce(messageId, () => codexPlusRpcRunTurnHooks({
      messageId,
      conversationId: primary.conversationId,
      input: primary.params.input,
      settings: settings || primary.params.collaborationMode?.settings,
      signal,
    }));
    if (outcome.reject) return outcome;
    for (const carrier of carriers) {
      if (outcome.input) carrier.params.input = outcome.input.map((item) => (codexPlusRpcIsPlainObject(item) ? { ...item } : item));
      codexPlusRpcApplySettings(carrier.params, outcome);
      if (outcome.model !== undefined && carrier.params.model != null) carrier.params.model = outcome.model;
      if (outcome.reasoningEffort !== undefined && carrier.params.effort != null) carrier.params.effort = outcome.reasoningEffort;
    }
    for (const holder of settingsHolders) codexPlusRpcApplySettings(holder, outcome);
    for (const carrier of carriers) {
      const next = await codexPlusRpcRunRequestChain(carrier.method, carrier.params);
      if (next !== carrier.params && codexPlusRpcIsPlainObject(next)) carrier.replace(next);
    }
    return {};
  }

  function codexPlusRpcPlanSendRequest(frame, hostId) {
    const expr = frame[1];
    const args = expr[3];
    const method = args[0];
    if (typeof method !== "string" || !codexPlusRpcWantsRequestChain()) return null;
    const plan = async () => {
      const params = codexPlusRpcDecode(args[1]);
      const next = await codexPlusRpcRunRequestChain(method, params);
      if (next === params) return null;
      return ["push", [...expr.slice(0, 3), [method, codexPlusRpcEncode(next), ...args.slice(2)], ...expr.slice(4)], ...frame.slice(2)];
    };
    return plan;
  }

  function codexPlusRpcPlanStartConversation(frame, hostId) {
    const expr = frame[1];
    const args = expr[3];
    if (!codexPlusRpcIsPlainObject(args[0]) || !Array.isArray(args[0].input)
        || !codexPlusRpcWantsTurnHooks()) return null;
    const plan = async (signal) => {
      let params = codexPlusRpcDecode(args[0]);
      const outcome = await codexPlusRpcProcessTurn({
        messageId: params.clientUserMessageId,
        carriers: [{ method: "turn/start", params, conversationId: undefined, replace: (next) => { params = next; } }],
        settingsHolders: [],
        signal,
      });
      if (outcome.reject) {
        codexPlusRpcRejectNotice(outcome.reject);
        return codexPlusRpcRejectPush(frame, outcome.reject);
      }
      return ["push", [...expr.slice(0, 3), [codexPlusRpcEncode(params), ...args.slice(1)], ...expr.slice(4)], ...frame.slice(2)];
    };
    return plan;
  }

  function codexPlusRpcDataOnly(value) {
    if (Array.isArray(value)) {
      return value.length === 1 && Array.isArray(value[0]) && value[0].every(codexPlusRpcDataOnly);
    }
    return !codexPlusRpcIsPlainObject(value) || Object.values(value).every(codexPlusRpcDataOnly);
  }

  function codexPlusRpcPlanResolve(frame) {
    const value = frame[2];
    if (!codexPlusRpcIsPlainObject(value)) return null;
    const hasStart = codexPlusRpcIsPlainObject(value.start?.request) && Array.isArray(value.start.request.input);
    const hasSteer = codexPlusRpcIsPlainObject(value.steer) && Array.isArray(value.steer.input);
    if (!hasStart && !hasSteer) return null;
    if (!codexPlusRpcWantsTurnHooks()) return null;
    return async (signal) => {
      const decoded = codexPlusRpcDecode(value);
      const conversationId = decoded.conversationId;
      const carriers = [];
      if (hasStart) {
        carriers.push({
          method: "turn/start",
          params: decoded.start.request,
          conversationId,
          replace: (next) => { decoded.start.request = next; },
        });
      }
      if (hasSteer) {
        carriers.push({
          method: "turn/steer",
          params: decoded.steer,
          conversationId,
          replace: (next) => { decoded.steer = next; },
        });
      }
      const messageId = decoded.start?.request?.clientUserMessageId || decoded.steer?.clientUserMessageId;
      const outcome = await codexPlusRpcProcessTurn({
        messageId,
        carriers,
        // 宿主常先只要 steer 候选（不带模型设置），这时从 resume 取，免得缓存下一份空配置。
        settings: decoded.start?.request?.collaborationMode?.settings || decoded.resume?.collaborationMode?.settings,
        settingsHolders: [decoded.resume].filter(Boolean),
        signal,
      });
      if (outcome.reject) {
        codexPlusRpcRejectNotice(outcome.reject);
        return ["reject", frame[1], ["error", "Error", outcome.reject]];
      }
      return ["resolve", frame[1], codexPlusRpcEncode(decoded), ...frame.slice(3)];
    };
  }

  /** 判断一帧要不要拦。返回 null（同步放行）或 async (signal) => 新帧 | null。 */
  function codexPlusRpcPlanFrame(frame, port) {
    if (!Array.isArray(frame)) return null;
    if (frame[0] === "push") {
      const expr = frame[1];
      if (!Array.isArray(expr) || expr[0] !== "pipeline" || !Array.isArray(expr[2]) || expr[2].length !== 1 || !Array.isArray(expr[3])) {
        return null;
      }
      const hostId = codexPlusRpcReceiverHost(port, expr);
      if (expr[2][0] === "sendRequest") {
        // 由本层作答的请求不交给对端执行：让它带着拒绝理由被拒，回包到了再换成我们的结果。
        const answered = codexPlusRpcAnswers.frames.get(frame);
        if (answered) return async () => codexPlusRpcRejectPush(frame, answered);
        return codexPlusRpcPlanSendRequest(frame, hostId);
      }
      if (expr[2][0] === "startConversation") return codexPlusRpcPlanStartConversation(frame, hostId);
      return null;
    }
    if (frame[0] === "resolve" && typeof frame[1] === "number" && frame.length > 2) return codexPlusRpcPlanResolve(frame);
    return null;
  }

  /** 带超时地跑一个改写计划；超时或出错返回 null（原样发出），同时 abort 交给拓展的 signal。 */
  async function codexPlusRpcRunPlan(plan, frame, deferContext = false) {
    const controller = new AbortController();
    let timer = null;
    let timedOut = false;
    let replaced = null;
    try {
      replaced = await Promise.race([
        Promise.resolve().then(() => plan(controller.signal)),
        new Promise((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            controller.abort(new Error("codex-max 拓展中间件超时"));
            resolve(null);
          }, codexPlusRpcMiddlewareTimeoutMs);
        }),
      ]);
    } catch (error) {
      codexPlusMarkExtensionFailure("", `rpc 拦截失败，已原样发出：${String(error?.message || error)}`);
    } finally {
      clearTimeout(timer);
    }
    try {
      codexPlusRpcNoteMiddlewareOutcome(timedOut);
    } catch {}
    if (!plan.context || deferContext || replaced?.[codexPlusRpcPushFailure]) return replaced;
    // plan.context 里会等 app-server 往返（网关预检、模型刷新）；一旦挂住，
    // 端口队列会卡死后续所有帧，渲染层首批请求就永远停在 fetching（issue #3098）。
    // 所以 context 也必须限时：超时不显式拒绝本轮（那是我们自己的刷新失败，
    // 不该拦用户的消息），而是原样转发当前帧，让本轮按宿主参数照常走。
    let contextTimedOut = false;
    let contextTimer = null;
    try {
      return await Promise.race([
        (async () => {
          try {
            return await plan.context(replaced || frame);
          } catch (error) {
            if (contextTimedOut) return undefined;
            const reason = String(error?.message || error);
            codexPlusRpcRejectNotice(reason);
            try { return plan.contextFailure(reason); } catch { return undefined; }
          }
        })(),
        new Promise((resolve) => {
          contextTimer = setTimeout(() => {
            contextTimedOut = true;
            resolve(undefined);
          }, codexPlusRpcMiddlewareTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(contextTimer);
      if (contextTimedOut) codexPlusMarkExtensionFailure("", "rpc 上下文改写超时，已原样发出本轮消息");
    }
  }

  function codexPlusRpcIncomingFrame(port, incoming) {
    const answered = codexPlusRpcAnswerIncoming(port, incoming);
    if (answered) return answered;
    const creation = codexPlusRpcCreationFailures.get(port);
    const rejections = codexPlusRpcRejectionPorts.get(port);
    const gates = codexPlusRpcResumeGates.get(port);
    if (!creation && !rejections && !gates) return incoming;
    if (incoming === null) {
      creation?.callbacks.clear();
      gates?.pending.clear();
      for (const controller of gates?.controllers?.values() || []) {
        controller.abort(new Error("会话准备已取消"));
      }
      gates?.controllers?.clear();
      return incoming;
    }
    if (incoming?.[0] === "release") {
      creation?.callbacks.delete(incoming[1]);
      const releasedGate = gates?.pending.delete(incoming[1]);
      if (releasedGate) {
        gates.controllers?.get(incoming[1])?.abort(new Error("会话准备已取消"));
        gates.controllers?.delete(incoming[1]);
      }
      if (rejections?.pending.delete(incoming[1]) || releasedGate) {
        // 未知 import 的 resolve 是协议空操作；正半整数不属于任何原生或本层编号。
        return ["resolve", 0.5, ["undefined"]];
      }
    }
    const expr = incoming?.[1];
    if (!creation || incoming?.[0] !== "push" || expr?.[0] !== "pipeline"
        || expr[2]?.length !== 0 || !Array.isArray(expr[3])) return incoming;
    const failures = creation.callbacks.get(expr[1]);
    const messageId = expr[3][0]?.clientUserMessageId;
    const error = failures?.get(messageId);
    if (!error) return incoming;
    failures.delete(messageId);
    if (!failures.size) creation.callbacks.delete(expr[1]);
    const id = creation.nextId--;
    creation.pending.add(id);
    const transformed = ["push", [...expr.slice(0, 3), [...expr[3], ["promise", id]], ...expr.slice(4)], ...incoming.slice(2)];
    queueMicrotask(() => port.dispatchEvent(new MessageEvent("message", {
      data: ["reject", id, error],
    })));
    return transformed;
  }

  /**
   * 发出改写后的帧；发不出去（中间件给的参数里带函数、DOM 节点这类不可克隆的值，postMessage 抛
   * DataCloneError）就退回原帧。import 序号按 push 顺序隐式分配，丢一帧后面的回包全部错位，
   * 所以宁可不要这次改写。没改写过的帧只发一次，原帧也发不出去时照旧抛给调用方。
   * 改写结果是「拒绝本轮」时不退回：改发原帧会把本该拦下的消息发出去。
   */
  function codexPlusRpcSendFrame(original, port, replaced, message, rest) {
    if (!replaced || replaced === message) return original.call(port, message, ...rest);
    try {
      return original.call(port, replaced, ...rest);
    } catch (error) {
      if (replaced[0] === "reject" && message[0] !== "reject") throw error;
      codexPlusMarkExtensionFailure("", `rpc 改写后的帧发送失败，已改发原帧：${String(error?.message || error)}`);
    }
    return original.call(port, message, ...rest);
  }

  /** 某个端口开始等中间件：之后的帧全部排队，按原顺序逐个处理、发出。 */
  async function codexPlusRpcDrainPort(port, original, first) {
    let finish;
    const state = { queue: [], done: new Promise((resolve) => { finish = resolve; }) };
    codexPlusRpcPortQueues.set(port, state);
    try {
      let entry = first;
      while (entry) {
        const [message, rest, plan] = entry;
        const deferContext = message[0] === "resolve" && plan?.before && plan.context;
        const replaced = plan ? await codexPlusRpcRunPlan(plan, message, deferContext) : null;
        try {
          // 带拒绝标记的帧是原帧的副本（内容没改写），下面两支发送失败时不改发原帧：
          // 原帧同样发不出去，发得出去也不行，那是把要拒绝的请求真发给对端。
          const failure = replaced?.[codexPlusRpcPushFailure];
          const readInputs = failure && replaced[1][2][0] === "startConversation"
            && replaced[1][3][1]?.readThreadCreationInputs;
          if (readInputs?.[0] === "export" && typeof readInputs[1] === "number") {
            let creation = codexPlusRpcCreationFailures.get(port);
            if (!creation) {
              creation = { nextId: -0.5, pending: new Set(), callbacks: new Map() };
              codexPlusRpcCreationFailures.set(port, creation);
            }
            let failures = creation.callbacks.get(readInputs[1]);
            if (!failures) creation.callbacks.set(readInputs[1], failures = new Map());
            failures.set(replaced[1][3][0].clientUserMessageId, failure);
            original.call(port, [...replaced], ...rest);
          } else if (failure) {
            let rejections = codexPlusRpcRejectionPorts.get(port);
            if (!rejections) {
              rejections = { nextId: -0.5, pending: new Set() };
              codexPlusRpcRejectionPorts.set(port, rejections);
            }
            // 原生 export id 是整数；附加 promise 使用独立编号，release 由本层消费。
            // 保留原参数中的全部 export；Capnweb 等参数 promise 拒绝后不会调用后端方法。
            const id = rejections.nextId--;
            rejections.pending.add(id);
            const expr = replaced[1];
            original.call(port, ["push", [...expr.slice(0, 3), [...expr[3], ["promise", id]],
              ...expr.slice(4)], ...replaced.slice(2)], ...rest);
            original.call(port, ["reject", id, failure]);
          } else if (plan?.before && replaced?.[0] !== "reject") {
            let gates = codexPlusRpcResumeGates.get(port);
            if (!gates) {
              gates = { nextId: -0.25, pending: new Set() };
              codexPlusRpcResumeGates.set(port, gates);
            }
            const id = gates.nextId--;
            gates.pending.add(id);
            const controller = new AbortController();
            (gates.controllers ||= new Map()).set(id, controller);
            const sendGated = (next) => {
              const resolving = next[0] === "resolve";
              const expr = next[1];
              const args = resolving ? { ...next[2] } : [...expr[3]];
              const params = args[plan.resumeIndex];
              const dataOnly = codexPlusRpcDataOnly(params);
              // 含 export 的参数留在原 push 导入，失败时由 Capnweb 正常释放。
              if (resolving || dataOnly) {
                // 留在闸门后面的参数要等预检完才随 resolve 发出，那时这一帧已经占了序号、退不回原帧，
                // 所以改写过的现在就验一遍能不能克隆。
                if (next !== message && typeof structuredClone === "function") structuredClone(params);
                args[plan.resumeIndex] = ["promise", id];
              } else {
                args.push(["promise", id]);
              }
              original.call(port, resolving
                ? ["resolve", next[1], args, ...next.slice(3)]
                : ["push", [...expr.slice(0, 3), args, ...expr.slice(4)], ...next.slice(2)], ...rest);
              return { next, resolving, args, params, dataOnly };
            };
            let gated;
            try {
              gated = sendGated(replaced || message);
            } catch (error) {
              if (!replaced || replaced === message) throw error;
              // 改写后的帧发不出去：用原帧按同一个闸门重发，理由见 codexPlusRpcSendFrame。
              codexPlusMarkExtensionFailure("", `rpc 改写后的帧发送失败，已改发原帧：${String(error?.message || error)}`);
              gated = sendGated(message);
            }
            const { next, resolving, args, params, dataOnly } = gated;
            // 先释放整个发送队列，再让预检经同一端口发出。
            void state.done.then(async () => {
              let timer;
              try {
                controller.signal.throwIfAborted();
                if (!gates.pending.has(id)) return params;
                const timeout = new Promise((_, reject) => {
                  timer = setTimeout(() => {
                    const error = new Error("会话准备超时，请重试");
                    controller.abort(error);
                    reject(error);
                  }, codexPlusRpcPreparationTimeoutMs);
                });
                const prepare = async () => {
                  controller.signal.throwIfAborted();
                  if (!gates.pending.has(id)) return params;
                  const prepared = await plan.before(params, dataOnly, resolving ? next[2] : args, controller.signal);
                  controller.signal.throwIfAborted();
                  if (deferContext && gates.pending.has(id)) await plan.context(next, controller.signal);
                  controller.signal.throwIfAborted();
                  return prepared;
                };
                const work = resolving ? codexPlusRpcSerializeTurn(next[2].conversationId, prepare) : prepare();
                return await Promise.race([work, timeout]);
              } finally {
                clearTimeout(timer);
                gates.controllers.delete(id);
              }
            }).then(
              (prepared) => {
                if (gates.pending.has(id)) original.call(port, ["resolve", id, dataOnly ? prepared : ["undefined"]]);
              },
              (error) => {
                if (gates.pending.has(id)) {
                  const reason = String(error?.message || error);
                  codexPlusRpcRejectNotice(reason);
                  original.call(port, ["reject", id, ["error", error?.name || "Error", reason]]);
                }
              },
            ).catch((error) => codexPlusMarkExtensionFailure("", `rpc 帧发送失败：${String(error?.message || error)}`));
          } else {
            codexPlusRpcSendFrame(original, port, replaced, message, rest);
          }
        } catch (error) {
          // 已经是异步发送，异常没法还给调用方；记下来，后面的帧照常发。
          codexPlusMarkExtensionFailure("", `rpc 帧发送失败：${String(error?.message || error)}`);
        }
        const queued = state.queue.shift();
        if (!queued) break;
        let nextPlan = null;
        try {
          nextPlan = window.__codexPlusRpcFrameInterceptor.planFrame(queued[0], port);
        } catch {}
        entry = [queued[0], queued[1], nextPlan];
      }
    } finally {
      codexPlusRpcPortQueues.delete(port);
      finish();
    }
  }

  function installCodexPlusRpcFrameInterceptor() {
    const proto = window.MessagePort?.prototype;
    if (!proto || typeof proto.postMessage !== "function") return false;
    const installed = window.__codexPlusRpcFrameInterceptor;
    if (installed?.version > codexPlusRpcInterceptorVersion && proto.postMessage === installed.patched) return true;
    window.__codexPlusRpcIncomingFrame = codexPlusRpcIncomingFrame;
    if (installed?.version === codexPlusRpcInterceptorVersion && proto.postMessage === installed.patched) {
      installed.planFrame = codexPlusRpcPlanFrame;
      installed.noteFrame = codexPlusRpcNoteFrame;
      // 熔断状态跟注入代际走：重新注入后从头计数。
      installed.breaker = codexPlusRpcNewBreaker();
      return true;
    }
    // 重复注入时包原生的那个，不叠层。
    const original = installed?.original || proto.postMessage;
    const eventProto = window.MessageEvent?.prototype;
    if (eventProto && !window.__codexPlusRpcMessageData) {
      const descriptor = Object.getOwnPropertyDescriptor(eventProto, "data");
      if (descriptor?.get) {
        const events = new WeakMap();
        Object.defineProperty(eventProto, "data", {
          ...descriptor,
          get() {
            if (events.has(this)) return events.get(this);
            const data = descriptor.get.call(this);
            const transformed = window.__codexPlusRpcIncomingFrame(this.currentTarget, data);
            if (transformed !== data) events.set(this, transformed);
            return transformed;
          },
        });
        window.__codexPlusRpcMessageData = true;
      }
    }
    const patched = function codexPlusRpcPostMessage(message, ...rest) {
      if (message?.[0] === "release" && codexPlusRpcCreationFailures.get(this)?.pending.delete(message[1])) {
        return undefined;
      }
      const state = codexPlusRpcPortQueues.get(this);
      let plan = null;
      try {
        window.__codexPlusRpcFrameInterceptor.noteFrame(message, this);
      } catch {}
      try {
        plan = window.__codexPlusRpcFrameInterceptor.planFrame(message, this);
      } catch {}
      // resolve 不分配隐式 RPC 序号。单独等待它，预检发出的请求才能通过同一端口。
      if (message?.[0] === "resolve" && plan?.context && !plan.before) {
        const port = this;
        void (async () => {
          if (state) {
            await state.done;
            return proto.postMessage.call(port, message, ...rest);
          }
          const replaced = await codexPlusRpcRunPlan(plan, message);
          codexPlusRpcSendFrame(original, port, replaced, message, rest);
        })().catch((error) => {
          codexPlusMarkExtensionFailure("", `rpc 帧发送失败：${String(error?.message || error)}`);
        });
        return undefined;
      }
      if (state) {
        state.queue.push([message, rest]);
        return undefined;
      }
      if (!plan) return original.call(this, message, ...rest);
      void codexPlusRpcDrainPort(this, original, [message, rest, plan]);
      return undefined;
    };
    proto.postMessage = patched;
    window.__codexPlusRpcFrameInterceptor = { version: codexPlusRpcInterceptorVersion, original, patched,
      planFrame: codexPlusRpcPlanFrame, noteFrame: codexPlusRpcNoteFrame, pushFailure: codexPlusRpcPushFailure,
      breaker: codexPlusRpcNewBreaker() };
    return true;
  }

  try {
    installCodexPlusRpcFrameInterceptor();
  } catch {}
  /**
   * 拓展宿主：把注册中心里的第三方项渲染出来。
   *
   * 与 91-extension-api.js 的分工：那边负责「收」（校验、配额、挂 API），这边负责
   * 「画」（把数据变成 DOM）。分开是因为画的部分要贴着既有 UI 的类名与结构走，
   * 而收的部分只需要一份数据契约。
   *
   * 全部采用「追加」而不是「重写」：内置项仍由原路径渲染，拓展项在其后补上。
   * 这样内置 UI 的行为零变化，出问题时摘掉这个分片即可回滚。
   */

  /**
   * 拓展节点的统一标记，扫描调度靠它识别（见 01-registry.js 的注释）。
   *
   * 选择器按「有归属/无归属」两档登记，而不是按脚本 key 逐个登记：一个脚本可能
   * 注册很多项，按 key 登记会白白吃掉全局选择器配额（上限 64），而扫描调度只需要
   * 知道「这个节点是我们的」——精确到脚本对排除自喂循环没有任何额外价值。
   */
  function markCodexPlusExtensionNode(node, scriptKey) {
    node.setAttribute(codexPlusExtensionConstants.extensionAttribute, scriptKey || "");
    registerCodexPlusExtensionSelector(`[${codexPlusExtensionConstants.extensionAttribute}]`);
    return node;
  }

  /** 取一个拓展项的图标：允许传 SVG 字符串，没给就用默认字形。 */
  function codexPlusExtensionIconMarkup(definition) {
    const icon = definition?.icon;
    if (typeof icon !== "string" || !icon.trim()) return `<span aria-hidden="true">◇</span>`;
    // 只接受 svg 或文本字形：注入任意 HTML 会让拓展有机会破坏内置 UI 结构。
    if (/^\s*<svg[\s>]/i.test(icon)) return `<span class="codex-plus-ext-icon" aria-hidden="true">${icon}</span>`;
    return `<span class="codex-plus-ext-icon" aria-hidden="true">${escapeHtml(icon)}</span>`;
  }

  /**
   * 打开一个拓展注册的整页视图。
   *
   * 复用内置的页面骨架（rail 高亮同步、缩放跟随、原生选中态压制都白拿），只是把
   * 内容区换掉。注意 overlay 每次打开都重建，所以 render 每次都要重新调用。
   */
  function openCodexPlusExtensionPage(id) {
    const definition = codexPlusRegistry.pages.get(id);
    if (!definition) return false;
    openCodexPlusModalForExtension(id, definition);
    return true;
  }

  /**
   * 渲染拓展页面。
   *
   * 不走 openCodexPlusModal 是因为那个函数的内容区来自内置模板字符串；这里要的是
   * 同一套外壳 + 自定义内容，所以单独走一遍，但外壳结构与类名完全对齐。
   */
  function openCodexPlusModalForExtension(id, definition) {
    closeCodexPlusPage();
    document.querySelectorAll(".codex-plus-modal-overlay").forEach((node) => node.remove());
    document.querySelectorAll(`.${codexPlusPageClass}, [data-codex-plus-dialog="true"]`).forEach((node) => node.remove());
    const overlay = document.createElement("div");
    overlay.className = codexPlusPageClass;
    overlay.dataset.codexPlusPage = "true";
    overlay.dataset.codexPlusExtensionPage = id;
    applyCodexPlusTheme(overlay);
    // 必须在写 innerHTML 之前设好缩放，否则内部 calc 会先按 1 算一遍（见内置实现注释）。
    applyCodexPlusZoom(overlay);
    overlay.innerHTML = `
      <div class="codex-plus-modal-content" role="dialog" aria-modal="true" aria-label="${escapeHtml(definition.title || "拓展页面")}">
        <div class="codex-plus-modal-header">
          <div class="codex-plus-modal-title"><span class="codex-plus-backend-indicator" data-codex-backend-indicator="true" data-status="checking"></span><span>${escapeHtml(definition.title || "拓展页面")}</span></div>
        </div>
        <div class="codex-plus-modal-body">
          <div class="codex-plus-panel" data-codex-plus-panel="extension" data-codex-plus-extension-panel="${id}"></div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    observeCodexPlusPageLayout(overlay);
    // 拓展入口不在内置的三个 id 里，setCodexPlusSidebarNavActive 认不出来，
    // 所以自己点亮该入口，再调一次 sync 让原生选中态被压下去。
    setCodexPlusExtensionNavActive(id);
    // 原生导航点击由 installCodexPlusRailNavigation 在每条图标栏上统一监听。

    const panel = overlay.querySelector(`[data-codex-plus-extension-panel="${id}"]`);
    if (!panel) return;
    // 拓展的 render 每次打开都重新调用，禁止缓存 DOM——见 91 顶部的生命周期约定。
    // render 可以同步关页，也可能在异步操作结束后才调用 close。只允许它关闭自己的页面。
    window.__codexPlusExtensionPageCleanup = definition.onCleanup;
    const close = () => {
      if (window.__codexPlusPageLayoutTargets?.overlay === overlay) closeCodexPlusPage();
    };
    const outcome = runCodexPlusExtensionCallback(definition.scriptKey, "page.render", () =>
      definition.render({ container: panel, close, script: definition.scriptKey }));
    if (!outcome.ok) {
      panel.innerHTML = `<div class="codex-plus-row"><div><div class="codex-plus-row-title">拓展页面加载失败</div><div class="codex-plus-row-description">${escapeHtml(definition.scriptKey || "")}：${escapeHtml(outcome.error)}</div></div></div>`;
      panel.dataset.extensionError = "true";
    }
  }

  /**
   * 点亮某个拓展的图标栏入口。
   *
   * 内置的 setCodexPlusSidebarNavActive 只认三个固定 id，拓展入口的 id 是动态的，
   * 所以这里单独处理：先把内置项全部置为未选中，再点亮目标，最后统一压原生选中态。
   */
  function setCodexPlusExtensionNavActive(pageId) {
    setCodexPlusSidebarNavActive(false);
    const entry = codexPlusExtensionItems(codexPlusRegistry.navEntries)
      .find((item) => item.pageId === pageId);
    const elementId = entry ? `codex-plus-ext-rail-${entry.id.replace(/[^\w-]/g, "_")}` : "";
    // 先清掉所有拓展入口的选中态，避免两个页面之间切换时残留。
    document.querySelectorAll('[data-codex-plus-ext-rail-active="true"]').forEach((node) => {
      node.removeAttribute("data-codex-plus-ext-rail-active");
      const button = node.querySelector("button") || node;
      button?.removeAttribute("data-selected");
      button?.removeAttribute("aria-current");
    });
    if (!elementId) return;
    const wrapper = document.getElementById(elementId);
    if (!wrapper) return;
    wrapper.setAttribute("data-codex-plus-ext-rail-active", "true");
    const button = wrapper.querySelector("button") || wrapper;
    button.dataset.active = "true";
    button.setAttribute("aria-current", "page");
    button.setAttribute("data-selected", "");
    // setCodexPlusSidebarNavActive(false) 内部的 sync 是在还没有选中项时跑的，
    // 这里要再跑一次，否则原生选中态压制会基于过期状态。
    syncCodexPlusRailNativeSelection();
  }

  /** 关闭当前拓展页面并执行其 onCleanup。 */
  function closeCodexPlusPage() {
    clearTimeout(window.__codexPlusPageNavigationCloseTimer);
    window.__codexPlusPageNavigationCloseTimer = null;
    const cleanup = window.__codexPlusExtensionPageCleanup;
    window.__codexPlusExtensionPageCleanup = null;
    if (typeof cleanup === "function") {
      try {
        cleanup();
      } catch {}
    }
    window.removeEventListener("resize", window.__codexPlusPageResizeHandler);
    window.__codexPlusPageResizeHandler = null;
    window.__codexPlusPageLayoutObserver?.disconnect();
    window.__codexPlusPageLayoutObserver = null;
    window.__codexPlusHeaderObserver?.disconnect();
    window.__codexPlusHeaderObserver = null;
    const overlay = window.__codexPlusPageLayoutTargets?.overlay;
    window.__codexPlusPageLayoutTargets = null;
    // 异常摘除后 document 已经查不到分区，仍需在原节点上执行清理。
    if (typeof unmountCodexPlusSettingsSections === "function") {
      unmountCodexPlusSettingsSections(overlay || document);
    }
    document.querySelectorAll(`.${codexPlusPageClass}`).forEach((node) => node.remove());
    setCodexPlusSidebarNavActive(false);
    restoreCodexPlusPageBackButton();
  }

  /** 拓展入口的 DOM 标记：用它反查注册表项，dispose 后据此清理。 */
  const codexPlusExtensionRailAttribute = "data-codex-plus-ext-rail";

  /** 拓展入口的稳定 id。用注册表 id 推导，dispose 与重建都能算回同一个值。 */
  function codexPlusExtensionRailElementId(entry) {
    return `codex-plus-ext-rail-${String(entry.id).replace(/[^\w-]/g, "_")}`;
  }

  /**
   * 图标栏上的拓展入口。
   *
   * 与内置的三个入口并列插在 primary 锚点之后。内置项由
   * installCodexPlusRailNavigation 负责，这里只补第三方项，靠 id 幂等。
   *
   * 没有图标栏的外壳（旧版，以及 26.1215 起的新版）里，入口改成侧栏的行，
   * 排在 codex-max 那一行后面；否则拓展页面注册了却没有任何地方能点开。
   */
  function refreshCodexPlusRailNavigation() {
    const rail = document.querySelector(codexPlusRailSelector);
    const sidebarRow = rail ? null : document.getElementById(codexPlusSidebarNavId);
    if (!rail && !sidebarRow) return false;
    const entries = codexPlusExtensionItems(codexPlusRegistry.navEntries);
    // 注意值域：属性里存的是注册表 id，所以这里也必须用注册表 id 比对。
    // 若拿元素 id（codex-plus-ext-rail-xxx）去比，两边永远不等，每次刷新都会把
    // 自己的入口当孤儿删掉，表现为「点了入口高亮立刻消失」。
    const liveIds = new Set(entries.map((entry) => entry.id));
    // 先清掉已不在注册表里的入口。dispose 之后没人来删 DOM，必须在这里收口，
    // 否则用户点一个已经注销的入口会什么都不发生。
    document.querySelectorAll(`[${codexPlusExtensionRailAttribute}]`).forEach((node) => {
      if (!liveIds.has(node.getAttribute(codexPlusExtensionRailAttribute) || "")) node.remove();
    });
    if (!entries.length) return false;
    const anchor = rail ? codexPlusRailPrimaryAnchor(rail) : sidebarRow;
    const host = anchor?.parentElement || rail;
    const template = rail ? codexPlusRailTemplateButton(rail) : sidebarRow.querySelector("button");
    let cursor = anchor;
    // 内置几项先占位，第三方从它们之后开始排（按图标栏上的顺序列）。
    if (rail) [codexPlusRailNavId].forEach((id) => {
      const node = document.getElementById(id);
      if (node) cursor = node;
    });
    entries.forEach((entry) => {
      const elementId = codexPlusExtensionRailElementId(entry);
      let wrapper = document.getElementById(elementId);
      if (!wrapper || wrapper.parentElement !== host || !codexPlusNavEntryReusable(wrapper)) {
        wrapper?.remove();
        wrapper = (rail ? createCodexPlusRailButton : createCodexPlusSidebarNavRow)({
          id: elementId,
          template,
          label: entry.label || entry.id,
          iconMarkup: codexPlusExtensionIconMarkup(entry),
          withStatus: false,
          onActivate: () => {
            // 注册时若带了 pageId 就打开对应页面；否则交给拓展自己的 onActivate。
            const navigate = () => {
              if (entry.pageId && codexPlusRegistry.pages.has(entry.pageId)) {
                entry.navId = elementId;
                openCodexPlusExtensionPage(entry.pageId);
              } else if (typeof entry.onActivate === "function") {
                runCodexPlusExtensionCallback(entry.scriptKey, "navEntry.onActivate", () => entry.onActivate());
              }
            };
            navigate();
          },
        });
        if (!wrapper) return;
        // 这个属性是 dispose 后清理 DOM 的唯一线索，必须写。只靠
        // data-codex-plus-ext 认不出「这是 rail 入口」还是别的什么扩展节点。
        wrapper.setAttribute(codexPlusExtensionRailAttribute, entry.id);
        markCodexPlusExtensionNode(wrapper, entry.scriptKey);
        markCodexPlusExtensionNode(wrapper.firstElementChild || wrapper, entry.scriptKey);
      }
      if (cursor?.nextSibling) {
        if (cursor.nextSibling !== wrapper) host.insertBefore(wrapper, cursor.nextSibling);
      } else if (cursor) {
        host.appendChild(wrapper);
      }
      cursor = wrapper;
    });
    return true;
  }

  /**
   * 输入区按钮插槽：拓展用 registerComposerAction 注册的按钮，插在输入区 footer 里。
   *
   * 同一输入框只挂一份；按注册表指纹决定是否重建，避免每轮扫描都改 DOM。
   */
  function codexPlusComposerActionHosts() {
    const hosts = new Map();
    document.querySelectorAll(".composer-footer, [data-composer-footer-responsive]").forEach((footer) => {
      if (!visibleElement(footer) || isExtensionUiNode(footer)) return;
      const editor = footer.querySelector('[contenteditable="true"], textarea')
        || footer.parentElement?.querySelector('[contenteditable="true"], textarea');
      if (!editor) return;
      hosts.set(editor, { footer, editor });
    });
    return [...hosts.values()];
  }

  /** 把文字插入输入框：先聚焦，再走浏览器的 insertText，让编辑器自己处理撤销栈与状态。 */
  function codexPlusInsertComposerText(editor, text) {
    if (!editor || typeof text !== "string" || !text) return false;
    editor.focus();
    return document.execCommand("insertText", false, text);
  }

  function refreshCodexPlusComposerActions() {
    const items = codexPlusExtensionItems(codexPlusRegistry.composerActions);
    const hosts = items.length ? codexPlusComposerActionHosts() : [];
    const hostFooters = new Set(hosts.map((host) => host.footer));
    document.querySelectorAll("[data-codex-plus-composer-actions]").forEach((node) => {
      if (!hostFooters.has(node.parentElement)) node.remove();
    });
    if (!items.length) return;
    if (!document.getElementById("codex-plus-composer-actions-style")) {
      const style = document.createElement("style");
      style.id = "codex-plus-composer-actions-style";
      markCodexPlusExtensionNode(style, "builtin-composer-actions");
      style.textContent = `[data-codex-plus-composer-actions]{display:inline-flex;align-items:center;gap:2px;margin-inline:2px}
        .codex-plus-composer-action{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--color-token-text-primary,currentColor);opacity:.9;cursor:pointer;font-size:15px;line-height:1}
        .codex-plus-composer-action:hover{background:color-mix(in srgb,currentColor 12%,transparent);opacity:1}
        .codex-plus-composer-action:focus-visible{outline:2px solid currentColor;outline-offset:2px}
        .codex-plus-composer-action svg{width:16px;height:16px}`;
      document.head.append(style);
    }
    const renderKey = items.map((item) => `${item.id}|${item.label || ""}|${item.icon || ""}`).join("\n");
    for (const { footer, editor } of hosts) {
      let root = [...footer.children].find((node) => node.hasAttribute?.("data-codex-plus-composer-actions"));
      if (!root) {
        root = document.createElement("div");
        root.setAttribute("data-codex-plus-composer-actions", "");
        markCodexPlusExtensionNode(root, "builtin-composer-actions");
        footer.appendChild(root);
      }
      root.__codexPlusComposerEditor = editor;
      if (root.dataset.renderKey === renderKey) continue;
      root.dataset.renderKey = renderKey;
      root.textContent = "";
      for (const item of items) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "codex-plus-composer-action";
        button.setAttribute("aria-label", item.label || item.id);
        markCodexPlusExtensionNode(button, item.scriptKey);
        button.innerHTML = codexPlusExtensionIconMarkup(item);
        attachCodexPlusRailTooltip(button, item.label || item.id, "top");
        // 按下时不抢走输入框焦点，否则插入文字会落在别处。
        button.addEventListener("pointerdown", (event) => event.preventDefault());
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const target = root.__codexPlusComposerEditor;
          runCodexPlusExtensionCallback(item.scriptKey, "composerAction.onActivate", () => item.onActivate?.({
            editor: target,
            insertText: (text) => codexPlusInsertComposerText(target, text),
            close: () => hideCodexPlusRailTooltip(),
          }));
        });
        root.appendChild(button);
      }
    }
  }

  /**
   * 斜杠命令：拓展用 registerCommand 注册，在 Codex 输入框里「/name 参数」回车触发。
   *
   * 键盘监听挂在 document 的捕获阶段，先于输入框自己的处理；只拦截「整段输入恰好是一条已注册
   * 拓展命令」的回车，其它输入（包括 Codex 自己的斜杠命令）原样放行。命令名按注册表查，
   * 同名时先注册的生效。提示浮层带拓展标记，不触发扫描自喂。
   */
  const codexPlusCommandPattern = /^\/([A-Za-z0-9][\w-]*)(?:\s+([\s\S]*))?$/;

  function codexPlusRegisterExtensionCommand(definition, options = {}) {
    const name = String(definition?.name || "").trim();
    if (!/^[A-Za-z0-9][\w-]{0,31}$/.test(name)) throw new Error("命令名只能是字母、数字、_、-，最长 32 个字符");
    if (typeof definition?.run !== "function") throw new Error(`命令 /${name} 必须提供 run(args, context)`);
    // 多实例（清单 instances）时默认 id 也带实例后缀，规则同内核的 registerOptions：<id>@<实例 id>；
    // 否则第二个实例撞上「id 已被占用」。同名命令仍是先注册的生效。
    const defaultId = `cmd-${name}${options.instanceId ? `@${options.instanceId}` : ""}`;
    const dispose = codexPlusRegisterExtensionItem("command", codexPlusRegistry.commands, { ...definition, name }, { ...options, id: options.id || defaultId });
    installCodexPlusCommandHandlers();
    return dispose;
  }

  /** 当前打开的 Codex 会话 id（首页、新对话还没有 id 时为空串）。 */
  function codexPlusCurrentSessionId() {
    try {
      const fromRow = normalizedCodexThreadUuid(currentSessionRef()?.session_id);
      if (fromRow) return fromRow;
    } catch {}
    // 侧栏收起或当前会话不在列表里时，取可见输入框上方标着的会话 id（多个标签页只认看得见的那个）。
    const marked = [...document.querySelectorAll("[data-above-composer-conversation-id]")]
      // 这个标记节点本身常是空的（empty:hidden），按它所在输入框是否可见判断。
      .find((node) => node.closest("[data-codex-composer-root]")?.getBoundingClientRect().width > 0);
    return normalizedCodexThreadUuid(marked?.getAttribute("data-above-composer-conversation-id")) || "";
  }

  function codexPlusFindExtensionCommand(name) {
    return codexPlusExtensionItems(codexPlusRegistry.commands).find((item) => item.name === name) || null;
  }

  function codexPlusComposerEditorFrom(target) {
    const editor = target?.closest?.("[data-codex-composer], .ProseMirror, [contenteditable=true]");
    return editor && !isExtensionUiNode(editor) ? editor : null;
  }

  function codexPlusClearComposer(editor) {
    editor.focus();
    document.execCommand("selectAll");
    document.execCommand("delete");
  }

  function hideCodexPlusCommandHints() {
    document.getElementById("codex-plus-command-hints")?.remove();
  }

  /** 输入「/前缀」时在输入框上方列出匹配的拓展命令。 */
  function showCodexPlusCommandHints(editor, prefix) {
    const matches = codexPlusExtensionItems(codexPlusRegistry.commands)
      .filter((item) => item.name.startsWith(prefix))
      .slice(0, 8);
    if (!matches.length) {
      hideCodexPlusCommandHints();
      return;
    }
    let panel = document.getElementById("codex-plus-command-hints");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "codex-plus-command-hints";
      panel.setAttribute("role", "listbox");
      markCodexPlusExtensionNode(panel, "builtin-commands");
      document.body.appendChild(panel);
    }
    panel.textContent = "";
    for (const item of matches) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "codex-plus-command-hint";
      row.setAttribute("role", "option");
      row.innerHTML = `<strong>/${escapeHtml(item.name)}</strong><span>${escapeHtml(item.description || "")}</span>`;
      row.addEventListener("pointerdown", (event) => event.preventDefault());
      row.addEventListener("click", () => {
        codexPlusClearComposer(editor);
        document.execCommand("insertText", false, `/${item.name} `);
        hideCodexPlusCommandHints();
      });
      panel.appendChild(row);
    }
    const rect = editor.getBoundingClientRect();
    panel.style.left = `${Math.round(rect.left)}px`;
    panel.style.bottom = `${Math.round(window.innerHeight - rect.top + 8)}px`;
    panel.style.minWidth = `${Math.round(Math.min(rect.width, 420))}px`;
  }

  // 「已装过」记在本份注入代码里，不记在 window 上：重建后新代码注入到没刷新的页面时，
  // window 上的标记是旧代码留下的，照它跳过就只剩读旧注册表的旧监听器。旧监听器按 window 上存的引用摘掉。
  let codexPlusCommandHandlersInstalled = false;

  function installCodexPlusCommandHandlers() {
    if (codexPlusCommandHandlersInstalled) return;
    codexPlusCommandHandlersInstalled = true;
    if (!document.getElementById("codex-plus-command-hints-style")) {
      const style = document.createElement("style");
      style.id = "codex-plus-command-hints-style";
      markCodexPlusExtensionNode(style, "builtin-commands");
      style.textContent = `#codex-plus-command-hints{position:fixed;z-index:2147483645;display:flex;flex-direction:column;gap:2px;padding:6px;border-radius:12px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);background:var(--color-token-main-surface-primary,var(--codex-plus-bg-elevated,#262626));color:var(--color-token-text-primary,var(--codex-plus-text,#eee));box-shadow:0 8px 24px rgba(0,0,0,.25);font-size:13px}
        .codex-plus-command-hint{display:flex;gap:10px;align-items:baseline;padding:6px 10px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;cursor:pointer}
        .codex-plus-command-hint:hover,.codex-plus-command-hint:focus-visible{background:color-mix(in srgb,currentColor 10%,transparent)}
        .codex-plus-command-hint span{opacity:.65}`;
      document.head.append(style);
    }
    const onKeyDown = (event) => {
      if (event.isComposing) return;
      const editor = codexPlusComposerEditorFrom(event.target);
      if (!editor) return;
      const text = (editor.innerText || "").trim();
      if (event.key === "Escape") {
        hideCodexPlusCommandHints();
        return;
      }
      if (event.key === "Tab" && document.getElementById("codex-plus-command-hints") && /^\/[\w-]*$/.test(text)) {
        const first = codexPlusExtensionItems(codexPlusRegistry.commands).find((item) => item.name.startsWith(text.slice(1)));
        if (!first) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        codexPlusClearComposer(editor);
        document.execCommand("insertText", false, `/${first.name} `);
        hideCodexPlusCommandHints();
        return;
      }
      if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      const match = codexPlusCommandPattern.exec(text);
      const command = match && codexPlusFindExtensionCommand(match[1]);
      if (!command) return;
      // 是拓展命令：不让 Codex 把它当消息发出去。
      event.preventDefault();
      event.stopImmediatePropagation();
      hideCodexPlusCommandHints();
      codexPlusClearComposer(editor);
      const result = runCodexPlusExtensionCallback(command.scriptKey, `command./${command.name}`, () => command.run(match[2] || "", {
        editor,
        insertText: (value) => codexPlusInsertComposerText(editor, value),
        setText: (value) => {
          codexPlusClearComposer(editor);
          return codexPlusInsertComposerText(editor, value);
        },
        toast: (message, toastOptions) => showToast(String(message ?? ""), toastOptions || {}),
        sessionId: codexPlusCurrentSessionId(),
      }));
      if (result.ok && result.value && typeof result.value.then === "function") {
        result.value.catch((error) => codexPlusMarkExtensionFailure(command.scriptKey, `command./${command.name}: ${String(error?.stack || error?.message || error)}`));
      }
    };
    const onInput = (event) => {
      const editor = codexPlusComposerEditorFrom(event.target);
      if (!editor) return;
      const text = (editor.innerText || "").trim();
      const prefix = /^\/([\w-]*)$/.exec(text);
      if (prefix && codexPlusRegistry.commands.size) showCodexPlusCommandHints(editor, prefix[1]);
      else hideCodexPlusCommandHints();
    };
    document.removeEventListener("keydown", window.__codexPlusCommandKeyHandler, true);
    document.removeEventListener("input", window.__codexPlusCommandInputHandler, true);
    window.__codexPlusCommandKeyHandler = onKeyDown;
    window.__codexPlusCommandInputHandler = onInput;
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("input", onInput, true);
  }

  /**
   * 拓展注册的菜单项。
   *
   * 接入方式是「在 home 面板末尾追加一块」而不是把内置的一百多行模板拆成数组——
   * 拆模板动的是内置 UI 主干，出问题会影响所有人；追加只影响新内容，回滚时删掉
   * 这个调用即可。
   *
   * 每次 openCodexPlusModal 都会重新调用，所以不需要在别处维护刷新逻辑。
   */
  function renderCodexPlusExtensionMenuRows() {
    const items = codexPlusExtensionItems(codexPlusRegistry.menuItems);
    if (!items.length) return "";
    const rows = items.map((item) => {
      const title = escapeHtml(item.label || item.id);
      const description = escapeHtml(item.description || "");
      // 有 onChange 的渲染成开关，否则渲染成动作按钮。
      let control;
      if (typeof item.onChange === "function") {
        const enabled = typeof item.toggleValue === "function" ? item.toggleValue() === true : false;
        control = `<button type="button" class="codex-plus-toggle" data-codex-plus-ext-setting="${escapeHtml(item.id)}" data-enabled="${String(enabled)}" aria-pressed="${String(enabled)}"><span></span></button>`;
      } else {
        control = `<button type="button" class="codex-plus-action-button" data-codex-plus-ext-action="${escapeHtml(item.id)}">${escapeHtml(item.buttonLabel || "打开")}</button>`;
      }
      return `<div class="codex-plus-row" data-codex-plus-ext-row="${escapeHtml(item.id)}">`
        + `<div><div class="codex-plus-row-title">${title}</div>`
        + (description ? `<div class="codex-plus-row-description">${description}</div>` : "")
        + `</div>${control}</div>`;
    }).join("");
    // 整块包一层：dispose 后能一次性摘掉，测试也好定位。
    return `<div data-codex-plus-ext-menu="true">${rows}</div>`;
  }

  /**
   * 处理拓展菜单项的点击。
   *
   * 由 openCodexPlusModal 的委托监听调用；返回 true 表示已处理，调用方应 return。
   */
  function handleCodexPlusExtensionMenuClick(target) {
    const action = target?.closest?.("[data-codex-plus-ext-action]");
    if (action) {
      const id = action.getAttribute("data-codex-plus-ext-action") || "";
      const item = codexPlusRegistry.menuItems.get(id);
      if (!item) return true;
      runCodexPlusExtensionCallback(item.scriptKey, "menuItem.onActivate", () =>
        item.onActivate({ close: () => document.querySelector(".codex-plus-modal-close")?.click() }));
      return true;
    }
    const toggle = target?.closest?.("[data-codex-plus-ext-setting]");
    if (toggle) {
      const id = toggle.getAttribute("data-codex-plus-ext-setting") || "";
      const item = codexPlusRegistry.menuItems.get(id);
      if (!item) return true;
      const next = toggle.getAttribute("data-enabled") !== "true";
      toggle.setAttribute("data-enabled", String(next));
      toggle.setAttribute("aria-pressed", String(next));
      runCodexPlusExtensionCallback(item.scriptKey, "menuItem.onChange", () => item.onChange(next));
      return true;
    }
    return false;
  }

  /**
   * 会话行「更多操作」里的拓展项。
   *
   * 由 attachButton 在构建 moreMenu 时调用。返回的节点直接 append 进菜单，
   * 所以样式与内置项一致；点击后关闭菜单再执行回调。
   */
  function appendCodexPlusExtensionRowActions(moreMenu, row, moreButton) {
    const items = sessionRowActionItems().filter((item) => item.placement !== "inline");
    if (!items.length) return;
    items.forEach((definition) => {
      // 自绘项：render({ container, session_id, title, close }) 往菜单里的一个容器画（返回的清理函数在菜单拆掉时调用）。
      if (typeof definition.render === "function") {
        const item = document.createElement("div");
        item.className = "codex-session-more-menu-custom";
        item.dataset.codexPlusExtensionItem = definition.id;
        markCodexPlusExtensionNode(item, definition.scriptKey);
        moreMenu.appendChild(item);
        const ref = sessionRefFromRow(row);
        const result = runCodexPlusExtensionCallback(definition.scriptKey, "rowAction.render", () => definition.render({
          container: item,
          row,
          session_id: ref.session_id,
          title: ref.title || row.getAttribute("data-app-action-sidebar-thread-title") || "",
          close: () => closeSessionMoreMenus(),
        }));
        if (result.ok && typeof result.value === "function") item.__codexPlusRowActionCleanup = result.value;
        return;
      }
      const item = createSessionMoreMenuItem(definition.label || definition.id, definition.icon || "◇", (event) => {
        stopActionButtonEvent(row, moreButton, event);
        closeSessionMoreMenus();
        runCodexPlusExtensionCallback(definition.scriptKey, "rowAction.onActivate", () =>
          definition.onActivate(sessionRowActionContext(row, { event })));
      });
      // 加分隔线：拓展项与内置项在语义上没有关联，挨着排会让人以为是一组。
      item.dataset.codexPlusExtensionItem = definition.id;
      markCodexPlusExtensionNode(item, definition.scriptKey);
      moreMenu.appendChild(item);
    });
  }
  /**
   * 消息插槽与侧边面板。
   *
   * 拓展用 registerMessageAction 往每条对话消息的操作行里加按钮，用 registerMessageDecoration
   * 在消息正文下方挂一块自己的内容，用 registerSidePanel 在顶栏加一个开关、在右侧开一个抽屉。
   *
   * 消息节点由 Codex 虚拟化渲染、随滚动与流式输出反复重建，所以这里不缓存任何消息 DOM：每次
   * 刷新都按选择器重新找消息，缺了就补。普通扫描刻意不理会对话内容的变化（流式输出时会扫爆），
   * 所以只在有消息插槽注册时，单独给对话滚动区挂一个去抖观察器；注册项清空时摘掉。
   */
  const codexPlusMessageSlotAttribute = "data-codex-plus-message-slot";
  const codexPlusMessageSlotRefreshDelayMs = 300;

  /** 当前页面上的对话消息：助手消息是带标注目标的消息组，用户消息是带锚点的消息单元。 */
  function codexPlusMessageNodes() {
    const result = [];
    document.querySelectorAll("[data-response-annotation-target]").forEach((node) => {
      if (isExtensionUiNode(node) || !node.querySelector(':scope > [data-conversation-role="assistant"]')) return;
      result.push({ role: "assistant", node });
    });
    document.querySelectorAll("[data-local-conversation-user-anchor]").forEach((node) => {
      if (!isExtensionUiNode(node)) result.push({ role: "user", node });
    });
    return result;
  }

  /** 只读原生正文，不把其他拓展加在消息里的按钮和提示当成回复。 */
  function codexPlusNativeMessageText(node) {
    if (!node || node.hasAttribute?.("data-codex-plus-ext")) return "";
    if (!node.querySelector?.("[data-codex-plus-ext]")) return node.textContent || "";
    let text = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 1 || child.nodeType === 3) text += codexPlusNativeMessageText(child);
    }
    return text;
  }

  /** 交给拓展的消息信息。每次现取，不要缓存：同一条消息的文字在流式输出时会变。 */
  function codexPlusMessageInfo(role, node) {
    const unitKey = (node.closest("[data-content-search-unit-key]") || node).getAttribute("data-content-search-unit-key") || "";
    const body = role === "assistant"
      ? node.querySelector('[data-markdown-text-style="assistant-message"]') || node.querySelector('[class*="MarkdownRoot"]')
      : node.querySelector("[data-user-message-bubble]");
    const conversationId = node.getAttribute("data-response-annotation-conversation")
      || node.closest(".thread-scroll-container")?.querySelector("[data-response-annotation-conversation]")?.getAttribute("data-response-annotation-conversation")
      || "";
    return {
      role,
      id: (role === "assistant" && node.getAttribute("data-response-annotation-target")) || unitKey,
      turnId: unitKey.split(":")[0] || "",
      conversationId,
      text: codexPlusNativeMessageText(body).trim(),
      element: node,
    };
  }

  /** 一条消息上插槽的挂载位置：操作按钮进原生操作行，装饰放在正文与操作行之间。 */
  function codexPlusMessageSlotHosts(role, node) {
    if (role === "assistant") {
      const actionRow = node.querySelector(":scope > .turn-action-controls");
      return { decorationParent: node, decorationBefore: actionRow, actionParent: actionRow?.firstElementChild || null };
    }
    const group = node.querySelector('[class*="group/user-message"]');
    const bubble = group?.querySelector(":scope > [data-user-message-bubble]");
    const actionRow = group?.querySelector(":scope > .flex-row-reverse");
    return {
      decorationParent: group || null,
      decorationBefore: bubble?.nextElementSibling || null,
      actionParent: actionRow?.querySelector(":scope > .isolate") || actionRow || null,
    };
  }

  function codexPlusMessageItemApplies(item, info) {
    const roles = typeof item.roles === "string" ? [item.roles] : item.roles;
    if (Array.isArray(roles) && roles.length && !roles.includes(info.role)) return false;
    if (typeof item.visible !== "function") return true;
    const result = runCodexPlusExtensionCallback(item.scriptKey, "message.visible", () => item.visible(info));
    return result.ok && result.value !== false;
  }

  function codexPlusMessageSlotChild(parent, slot) {
    return [...parent.children].find((child) => child.getAttribute?.(codexPlusMessageSlotAttribute) === slot) || null;
  }

  function codexPlusRenderMessageActions(parent, role, items, info) {
    let root = codexPlusMessageSlotChild(parent, "actions");
    const visible = items.filter((item) => codexPlusMessageItemApplies(item, info));
    if (!visible.length) {
      root?.remove();
      return;
    }
    const renderKey = visible.map((item) => `${item.id}|${item.label || ""}|${item.icon || ""}`).join("\n");
    if (root?.dataset.renderKey === renderKey) return;
    if (!root) {
      root = document.createElement("span");
      root.setAttribute(codexPlusMessageSlotAttribute, "actions");
      markCodexPlusExtensionNode(root, "builtin-message-slots");
      parent.appendChild(root);
    }
    root.dataset.renderKey = renderKey;
    root.textContent = "";
    // 借原生按钮的类名，悬停、尺寸、显隐都和复制 / 编辑按钮一致。
    const nativeClass = parent.querySelector(`button:not([${codexPlusExtensionConstants.extensionAttribute}])`)?.className || "";
    for (const item of visible) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `${nativeClass} codex-plus-message-action`.trim();
      button.setAttribute("aria-label", item.label || item.id);
      markCodexPlusExtensionNode(button, item.scriptKey);
      button.innerHTML = codexPlusExtensionIconMarkup(item);
      attachCodexPlusRailTooltip(button, item.label || item.id, "bottom");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const node = button.closest(role === "assistant" ? "[data-response-annotation-target]" : "[data-local-conversation-user-anchor]");
        if (!node) return;
        runCodexPlusExtensionCallback(item.scriptKey, "messageAction.onActivate", () => item.onActivate?.({
          message: codexPlusMessageInfo(role, node),
          close: () => hideCodexPlusRailTooltip(),
        }));
      });
      root.appendChild(button);
    }
  }

  function codexPlusRenderMessageDecorations(hosts, role, items, info) {
    const parent = hosts.decorationParent;
    if (!parent) return;
    let root = codexPlusMessageSlotChild(parent, "decorations");
    const applicable = items.filter((item) => codexPlusMessageItemApplies(item, info));
    if (!applicable.length) {
      root?.remove();
      return;
    }
    // 文字变了（流式输出、编辑后重发）才重画；只比长度和结尾，避免每轮都拼整段字符串。
    const renderKey = `${applicable.map((item) => item.id).join("\n")}|${info.id}|${info.text.length}|${info.text.slice(-32)}`;
    if (!root) {
      root = document.createElement("div");
      root.className = "codex-plus-message-decorations";
      root.dataset.role = role;
      root.setAttribute(codexPlusMessageSlotAttribute, "decorations");
      markCodexPlusExtensionNode(root, "builtin-message-slots");
    }
    // React 重排后操作行可能跑到装饰前面：每次都校正位置（位置已对时不动 DOM）。
    const before = hosts.decorationBefore && hosts.decorationBefore !== root && hosts.decorationBefore.parentElement === parent
      ? hosts.decorationBefore
      : null;
    if (root.parentElement !== parent || (before ? root.nextElementSibling !== before : parent.lastElementChild !== root)) {
      parent.insertBefore(root, before);
    }
    if (root.dataset.renderKey === renderKey) return;
    root.dataset.renderKey = renderKey;
    root.textContent = "";
    for (const item of applicable) {
      const container = document.createElement("div");
      container.className = "codex-plus-message-decoration";
      markCodexPlusExtensionNode(container, item.scriptKey);
      root.appendChild(container);
      runCodexPlusExtensionCallback(item.scriptKey, "messageDecoration.render", () => item.render({ message: info, container }));
    }
  }

  function installCodexPlusSlotStyle() {
    if (document.getElementById("codex-plus-slot-style")) return;
    const style = document.createElement("style");
    style.id = "codex-plus-slot-style";
    markCodexPlusExtensionNode(style, "builtin-message-slots");
    style.textContent = `[data-codex-plus-message-slot="actions"]{display:contents}
      .codex-plus-message-action .codex-plus-ext-icon,.codex-plus-message-action svg{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;font-size:14px;line-height:1}
      .codex-plus-message-decorations{display:flex;flex-direction:column;gap:6px;margin-top:8px;min-width:0}
      .codex-plus-message-decorations[data-role="user"]{align-self:flex-end;align-items:flex-end;max-width:var(--user-chat-width,100%)}
      .codex-plus-message-decoration:empty,.codex-plus-message-decorations:has(> .codex-plus-message-decoration:empty:only-child){display:none}
      html[data-codex-plus-side-panel-open] main[data-app-shell-main-surface]{margin-right:var(--codex-plus-side-panel-width,360px)!important}
      .codex-plus-side-panel{position:fixed;right:0;bottom:0;top:var(--codex-plus-side-panel-top,44px);width:var(--codex-plus-side-panel-width,360px);z-index:40;display:flex;flex-direction:column;min-height:0;background:var(--color-token-main-surface-primary,var(--color-token-bg-primary,Canvas));color:var(--color-token-text-primary,CanvasText);border-left:1px solid var(--color-token-border-light,color-mix(in srgb,currentColor 12%,transparent))}
      .codex-plus-side-panel-header{display:flex;align-items:center;gap:8px;height:40px;padding:0 8px 0 14px;flex:none;border-bottom:1px solid var(--color-token-border-light,color-mix(in srgb,currentColor 10%,transparent))}
      .codex-plus-side-panel-title{flex:1;min-width:0;font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .codex-plus-side-panel-close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:var(--color-token-text-secondary,currentColor);cursor:pointer}
      .codex-plus-side-panel-close:hover{background:var(--color-token-list-hover-background,color-mix(in srgb,currentColor 10%,transparent))}
      .codex-plus-side-panel-body{flex:1;min-height:0;overflow:auto;padding:12px 14px}
      .codex-plus-side-panel-toggle .codex-plus-ext-icon,.codex-plus-side-panel-toggle svg{display:inline-flex;width:16px;height:16px;align-items:center;justify-content:center;font-size:14px;line-height:1}
      .codex-plus-side-panel-toggle[aria-pressed="true"]{background:var(--color-token-list-hover-background,color-mix(in srgb,currentColor 12%,transparent))}
      .codex-plus-ui-slot{display:flex;flex-direction:column;gap:6px;min-width:0}
      /* 异步渲染前的空插槽不占间距；:has() 不能嵌套。 */
      .codex-plus-ui-slot:not(:has(> .codex-plus-ui-slot-item:not(:empty))){display:none}
      .codex-plus-ui-slot-item:has(> [data-hidden="true"]:only-child){display:none}
      .codex-plus-ui-slot-item:empty{display:none}
      [data-codex-plus-ui-slot="composer.above"]{margin:0 0 8px}
      [data-codex-plus-ui-slot="thread.top"],[data-codex-plus-ui-slot="thread.bottom"]{width:min(100%,var(--thread-content-max-width,768px));margin:12px auto;padding:0 16px;box-sizing:border-box}
      [data-codex-plus-ui-slot="sidebar.top"],[data-codex-plus-ui-slot="sidebar.bottom"]{padding:6px 8px}
      [data-codex-plus-ui-slot="titlebar"]{display:contents}
      [data-codex-plus-ui-slot="titlebar"] .codex-plus-ui-slot-item{display:contents}
      [data-codex-plus-ui-slot="turn.after"]{margin-top:6px}
      [data-codex-plus-ui-slot="sessionRow.prefix"],[data-codex-plus-ui-slot="sessionRow.suffix"]{flex-direction:row;align-items:center;flex:none;gap:4px}
      [data-codex-plus-ui-slot="sessionRow.prefix"]{margin-right:4px}
      [data-codex-plus-ui-slot="sessionRow.suffix"]{margin-left:4px}
      [data-codex-plus-ui-slot="composer.left"],[data-codex-plus-ui-slot="composer.right"],[data-codex-plus-ui-slot="header.title"],[data-codex-plus-ui-slot="sidebar.section"],[data-codex-plus-ui-slot="projectRow.suffix"]{flex-direction:row;align-items:center;flex:none;gap:4px}
      [data-codex-plus-ui-slot="composer.right"]{margin-right:4px}
      [data-codex-plus-ui-slot="composer.model"]{flex-direction:row;align-items:center;flex:none;gap:4px;margin-left:2px}
      [data-codex-plus-ui-slot="settings.nav"]{gap:2px}
      .codex-plus-settings-nav-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:transparent;border:0;cursor:pointer}
      [data-codex-plus-ui-slot="header.title"]{margin-left:6px}
      [data-codex-plus-ui-slot="composer.below"]{margin:6px 0 0}
      [data-codex-plus-ui-slot="home.above"]{margin:0 0 10px}
      [data-codex-plus-ui-slot="approval"]{padding:0 16px 12px}
      [data-codex-plus-ui-slot="activity.after"]{margin:4px 0 2px}
      [data-codex-plus-ui-slot="overlay"]{position:fixed;inset:0;z-index:2147483600;pointer-events:none}
      [data-codex-plus-ui-slot="overlay"] .codex-plus-ui-slot-item>*{pointer-events:auto}`;
    document.head.append(style);
  }

  let codexPlusMessageSlotsRendered = false;
  let codexPlusMessageObserver = null;
  let codexPlusMessageObserverTargets = [];
  let codexPlusMessageRefreshTimer = 0;

  // The composer has its own observer. Streaming text only invalidates thread anchors.
  const threadUiSlots = new Set(["thread.top", "thread.bottom", "turn.after", "approval", "activity.after"]);
  const composerUiSlots = new Set(["composer.above", "composer.below", "composer.left", "composer.right", "composer.model", "home.above"]);

  function scheduleCodexPlusMessageSlotsRefresh() {
    if (codexPlusMessageRefreshTimer) return;
    codexPlusMessageRefreshTimer = setTimeout(() => {
      codexPlusMessageRefreshTimer = 0;
      if (!codexPlusInjectionStillCurrent()) {
        codexPlusMessageObserver?.disconnect();
        codexPlusMessageObserverTargets = [];
        return;
      }
      refreshCodexPlusMessageSlots();
      // 对话区里的界面插槽（每轮末尾、对话顶部 / 底部）也跟着对话内容走：切会话、新一轮出现时补上。
      if (codexPlusHasThreadUiSlots()) scheduleCodexPlusUiSlotsRefresh(threadUiSlots);
    }, codexPlusMessageSlotRefreshDelayMs);
  }

  /** 只是我们自己的节点在变就不理，否则「写入 → 观察到 → 再写入」会自喂（issue #1960）。 */
  function codexPlusMutationIsOurs(mutation) {
    const own = (node) => isCodexPlusExtensionNode(node?.nodeType === 1 ? node : node?.parentElement);
    if (own(mutation.target)) return true;
    const changed = [...mutation.addedNodes, ...mutation.removedNodes];
    return changed.length > 0 && changed.every((node) => node.nodeType === 1 && isCodexPlusExtensionNode(node));
  }

  /** Codex 的多个标签页各有一个对话滚动区（非当前的隐藏着），全部观察：切标签时不漏。 */
  function syncCodexPlusMessageObserver(active) {
    const targets = active ? [...document.querySelectorAll(".thread-scroll-container")] : [];
    if (targets.length === codexPlusMessageObserverTargets.length && targets.every((node, index) => node === codexPlusMessageObserverTargets[index])) return;
    codexPlusMessageObserver?.disconnect();
    codexPlusMessageObserverTargets = targets;
    if (!targets.length) return;
    codexPlusMessageObserver ||= new MutationObserver((mutations) => {
      if (mutations.some((mutation) => !codexPlusMutationIsOurs(mutation))) scheduleCodexPlusMessageSlotsRefresh();
    });
    for (const target of targets) codexPlusMessageObserver.observe(target, { childList: true, subtree: true, characterData: true });
  }

  /** 有没有挂在对话区里的界面插槽：它们和消息插槽共用对话区的观察器。 */
  function codexPlusHasThreadUiSlots() {
    return codexPlusExtensionItems(codexPlusRegistry.slots).some((item) => threadUiSlots.has(item.slot));
  }

  function refreshCodexPlusMessageSlots() {
    const actions = codexPlusExtensionItems(codexPlusRegistry.messageActions);
    const decorations = codexPlusExtensionItems(codexPlusRegistry.messageDecorations);
    const active = actions.length > 0 || decorations.length > 0;
    syncCodexPlusMessageObserver(active || codexPlusHasThreadUiSlots());
    if (!active) {
      if (codexPlusMessageSlotsRendered) {
        document.querySelectorAll(`[${codexPlusMessageSlotAttribute}]`).forEach((node) => node.remove());
        codexPlusMessageSlotsRendered = false;
      }
      return;
    }
    installCodexPlusSlotStyle();
    codexPlusMessageSlotsRendered = true;
    for (const { role, node } of codexPlusMessageNodes()) {
      const info = codexPlusMessageInfo(role, node);
      const hosts = codexPlusMessageSlotHosts(role, node);
      if (hosts.actionParent) codexPlusRenderMessageActions(hosts.actionParent, role, actions, info);
      codexPlusRenderMessageDecorations(hosts, role, decorations, info);
    }
  }

  /**
   * 侧边面板：同一时间只开一个。面板挂在 body 上（不进 React 管的树），打开时给 html 打标记，
   * 由样式把 Codex 主区域往左让出面板宽度。开关按钮放在标题栏右上角「新建标签页」按钮前面
   * （首页和会话页都有）；找不到时退到会话顶栏右侧按钮组的最前面。
   */
  let codexPlusOpenSidePanelState = null;

  function codexPlusSidePanelToolbar() {
    const layoutToggle = [...document.querySelectorAll("button[data-app-shell-workspace-layout-toggle]")].find((node) => visibleElement(node));
    const wrapper = layoutToggle?.parentElement;
    if (wrapper?.parentElement) return { host: wrapper.parentElement, before: wrapper, sample: layoutToggle };
    const cluster = [...document.querySelectorAll("[data-app-shell-header-toolbar] > .ms-auto")].find((node) => visibleElement(node));
    if (!cluster) return null;
    return { host: cluster, before: cluster.firstChild, sample: cluster.querySelector(`button:not([${codexPlusExtensionConstants.extensionAttribute}])`) };
  }

  function codexPlusSidePanelWidth(definition) {
    const width = Number(definition?.width);
    return Number.isFinite(width) ? Math.min(720, Math.max(240, Math.round(width))) : 360;
  }

  /** 面板从主区域顶边开始，不盖住顶栏（开关按钮就在顶栏里）。隐藏标签页的 main 尺寸为 0，跳过。 */
  function syncCodexPlusSidePanelTop() {
    const main = [...document.querySelectorAll("main[data-app-shell-main-surface]")].find((node) => node.getBoundingClientRect().width > 0);
    const toolbar = document.querySelector("[data-app-shell-header-toolbar]");
    const top = main
      ? Math.max(0, Math.round(main.getBoundingClientRect().top))
      : toolbar ? Math.round(toolbar.getBoundingClientRect().bottom) : 44;
    document.documentElement.style.setProperty("--codex-plus-side-panel-top", `${top}px`);
  }

  function closeCodexPlusSidePanel() {
    const state = codexPlusOpenSidePanelState;
    if (!state) return false;
    codexPlusOpenSidePanelState = null;
    if (typeof state.cleanup === "function") {
      runCodexPlusExtensionCallback(state.scriptKey, "sidePanel.cleanup", state.cleanup);
    }
    state.panel.remove();
    delete document.documentElement.dataset.codexPlusSidePanelOpen;
    document.documentElement.style.removeProperty("--codex-plus-side-panel-width");
    refreshCodexPlusSidePanels();
    return true;
  }

  function openCodexPlusSidePanel(id) {
    const definition = codexPlusRegistry.sidePanels.get(id);
    if (!definition) return false;
    if (codexPlusOpenSidePanelState?.id === id) return true;
    closeCodexPlusSidePanel();
    installCodexPlusSlotStyle();
    const title = String(definition.title || definition.label || id);
    const panel = document.createElement("aside");
    panel.className = "codex-plus-side-panel";
    panel.dataset.codexPlusSidePanel = id;
    panel.setAttribute("role", "complementary");
    panel.setAttribute("aria-label", title);
    markCodexPlusExtensionNode(panel, definition.scriptKey);
    panel.innerHTML = `<div class="codex-plus-side-panel-header"><span class="codex-plus-side-panel-title">${escapeHtml(title)}</span><button type="button" class="codex-plus-side-panel-close" aria-label="关闭"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div><div class="codex-plus-side-panel-body"></div>`;
    panel.querySelector(".codex-plus-side-panel-close").addEventListener("click", () => closeCodexPlusSidePanel());
    document.documentElement.style.setProperty("--codex-plus-side-panel-width", `${codexPlusSidePanelWidth(definition)}px`);
    document.documentElement.dataset.codexPlusSidePanelOpen = "true";
    syncCodexPlusSidePanelTop();
    document.body.appendChild(panel);
    const state = { id, scriptKey: definition.scriptKey, panel, cleanup: null };
    codexPlusOpenSidePanelState = state;
    const container = panel.querySelector(".codex-plus-side-panel-body");
    const result = runCodexPlusExtensionCallback(definition.scriptKey, "sidePanel.render", () => definition.render({
      container,
      close: () => {
        if (codexPlusOpenSidePanelState === state) closeCodexPlusSidePanel();
      },
    }));
    if (result.ok && typeof result.value === "function") state.cleanup = result.value;
    refreshCodexPlusSidePanels();
    return true;
  }

  function toggleCodexPlusSidePanel(id) {
    return codexPlusOpenSidePanelState?.id === id ? closeCodexPlusSidePanel() : openCodexPlusSidePanel(id);
  }

  function refreshCodexPlusSidePanels() {
    const items = codexPlusExtensionItems(codexPlusRegistry.sidePanels);
    const openId = codexPlusOpenSidePanelState?.id || "";
    // 面板的注册被撤销（拓展卸载、热重载）时一并关掉。
    if (openId && !codexPlusRegistry.sidePanels.has(openId)) {
      closeCodexPlusSidePanel();
      return;
    }
    // 面板被别的代码摘掉了（例如 body 被整体重建）：重新挂回去，内容仍是拓展上次画的。
    if (openId && !codexPlusOpenSidePanelState.panel.isConnected) document.body.appendChild(codexPlusOpenSidePanelState.panel);
    if (openId) syncCodexPlusSidePanelTop();
    const toolbar = items.length ? codexPlusSidePanelToolbar() : null;
    document.querySelectorAll("[data-codex-plus-side-panel-toggles]").forEach((node) => {
      if (node.parentElement !== toolbar?.host) node.remove();
    });
    if (!toolbar) return;
    installCodexPlusSlotStyle();
    let root = [...toolbar.host.children].find((node) => node.hasAttribute?.("data-codex-plus-side-panel-toggles"));
    if (!root) {
      root = document.createElement("div");
      root.style.display = "contents";
      root.setAttribute("data-codex-plus-side-panel-toggles", "");
      markCodexPlusExtensionNode(root, "builtin-side-panels");
      toolbar.host.insertBefore(root, toolbar.before && toolbar.before.parentElement === toolbar.host ? toolbar.before : null);
    }
    const renderKey = `${openId}\n${items.map((item) => `${item.id}|${item.title || ""}|${item.icon || ""}`).join("\n")}`;
    if (root.dataset.renderKey === renderKey) return;
    root.dataset.renderKey = renderKey;
    root.textContent = "";
    const nativeClass = toolbar.sample?.className || "";
    for (const item of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `${nativeClass} codex-plus-side-panel-toggle`.trim();
      const label = String(item.title || item.label || item.id);
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", item.id === openId ? "true" : "false");
      markCodexPlusExtensionNode(button, item.scriptKey);
      button.innerHTML = codexPlusExtensionIconMarkup(item);
      attachCodexPlusRailTooltip(button, label, "bottom");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        hideCodexPlusRailTooltip();
        toggleCodexPlusSidePanel(item.id);
      });
      root.appendChild(button);
    }
  }

  /** 注册侧边面板；返回的撤销函数上带 open / close，拓展可以自己控制开合。 */
  function codexPlusRegisterExtensionSidePanel(definition, options = {}) {
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const id = `${scriptKey}:sidePanel:${options.id || codexPlusExtensionIdSeed()}`;
    const dispose = registerCodexPlusExtension("sidePanel", codexPlusRegistry.sidePanels, id, definition, scriptKey);
    codexPlusRefreshExtensionHosts();
    const handle = () => {
      dispose();
      codexPlusRefreshExtensionHosts();
    };
    handle.open = () => openCodexPlusSidePanel(id);
    handle.close = () => (codexPlusOpenSidePanelState?.id === id ? closeCodexPlusSidePanel() : false);
    handle.toggle = () => toggleCodexPlusSidePanel(id);
    return handle;
  }

  /**
   * 通用界面插槽：拓展用 registerSlot({ slot, render }) 往 Codex 界面的固定位置放自己的内容。
   *
   * 位置：composer.above（输入框上方）、thread.top / thread.bottom（对话区顶部 / 底部）、
   * sidebar.top / sidebar.bottom（左侧栏列表顶部 / 底部）、titlebar（标题栏右侧按钮组）、
   * turn.after（每一轮对话的末尾，render 收到 turnKey）、sessionRow.prefix / sessionRow.suffix
   * （侧栏每个会话行标题前 / 后，render 收到 sessionId、title）、overlay（铺满窗口的浮层，默认不挡点击）、
   * activity.after（对话里每个活动条目——命令、工具 / 子 agent 调用、出错、推理——的末尾，render 收到
   * kind、itemIds、text；条目在 Codex 折叠的「用时 Ns」里，展开后才渲染）、
   * composer.left / composer.right（输入框底栏左侧按钮组末尾 / 右侧按钮组开头）、composer.below（输入框下方）、
   * home.above（新对话首页输入框上方）、header.title（顶栏标题后面）、approval（审批卡片底部，render 收到 kind）、
   * projectRow.suffix（侧栏项目行名称后，render 收到 projectId、label）、sidebar.section（侧栏分组标题右侧，
   * render 收到 section）。
   * 每个位置一个带拓展标记的宿主节点，里面每个注册项一个容器；容器新建时调用 render（DOM 会随 Codex 重建，
   * 重建后会再调一次），render 返回的函数在该项被撤下时调用。注册返回的句柄带 refresh() 主动重画。
   */
  const codexPlusUiSlotNames = [
    "composer.above", "composer.below", "composer.left", "composer.right", "composer.model", "home.above", "settings.nav",
    "thread.top", "thread.bottom", "turn.after", "header.title", "titlebar", "approval",
    "sidebar.top", "sidebar.bottom", "sidebar.section", "sessionRow.prefix", "sessionRow.suffix", "projectRow.suffix",
    "overlay",
    "activity.after",
  ];
  const codexPlusUiSlotVersions = new Map();
  // 只为资源撤销保留挂载记录；渲染位置仍现查 DOM，不复用这些节点。
  const codexPlusUiSlotCleanups = new Map();

  function sessionCreatedAtMs(sessionId) {
    const timestampMs = uuidV7TimestampMs(sessionId);
    const minReasonableMs = Date.UTC(2020, 0, 1);
    const maxReasonableMs = Date.now() + 366 * 24 * 60 * 60 * 1000;
    if (!timestampMs || timestampMs < minReasonableMs || timestampMs > maxReasonableMs) return null;
    return timestampMs;
  }

  function sessionProjectLabel(row, sessionId, projectLabels) {
    const listId = row.closest?.("[data-app-action-sidebar-project-list-id]")?.getAttribute("data-app-action-sidebar-project-list-id");
    if (projectLabels.has(listId)) return projectLabels.get(listId);
    // 固定或最近列表没有项目分组。只用属于本行会话的原生项目元数据。
    const key = Object.getOwnPropertyNames(row).find((name) => name.startsWith("__reactFiber$"));
    let fiber = key ? row[key] : null;
    for (let depth = 0; fiber && depth < 16; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (props?.conversationId !== sessionId) continue;
      const source = props.hoverCardSource;
      const label = props.hoverCardProjectLabel || source?.projectLabel ||
        projectLabels.get(props.hoverCardProjectId || source?.projectId || props.threadSummary?.projectId);
      if (typeof label === "string" && label.trim()) return label.trim();
    }
    return "";
  }

  // 仅在有会话行插槽时解析项目目录，一次扫描只遍历一次项目标题。
  function sidebarProjectLabels() {
    const projectLabels = new Map();
    for (const header of document.querySelectorAll("[data-app-action-sidebar-project-id][data-app-action-sidebar-project-label]")) {
      const id = header.getAttribute("data-app-action-sidebar-project-id");
      const label = header.getAttribute("data-app-action-sidebar-project-label");
      if (id && label) projectLabels.set(id, label);
    }
    return projectLabels;
  }

  function codexPlusUiSlotAnchors(slot, measurements = new Map()) {
    const visible = (selector) => {
      if (!measurements.has(selector)) {
        measurements.set(selector, [...document.querySelectorAll(selector)]
          .filter((node) => !isExtensionUiNode(node) && visibleElement(node)));
      }
      return measurements.get(selector);
    };
    switch (slot) {
      // place：start（最前）、end（最后），或一个兄弟节点（放在它前面）。
      case "composer.above":
        return visible("[data-codex-composer-root]").map((node) => ({ parent: node.parentElement, place: node }));
      case "thread.top":
      case "thread.bottom":
        // 对话内容层的末尾是一个给输入框让位的粘底空白层；底部插槽放在它前面，紧跟最后一条消息。
        return visible(".thread-scroll-container").map((scroll) => scroll.firstElementChild).filter(Boolean)
          .map((content) => ({
            parent: content,
            place: slot === "thread.top"
              ? "start"
              : [...content.children].find((child) => child.classList.contains("sticky") && !isExtensionUiNode(child)) || "end",
          }));
      case "sidebar.top":
      case "sidebar.bottom":
        return visible("[data-app-action-sidebar-scroll]")
          .map((list) => ({ parent: list, place: slot === "sidebar.top" ? "start" : "end" }));
      case "turn.after":
        // 每一轮的容器带 data-turn-key（虚拟列表只渲染可见的几轮）。
        return visible(".thread-scroll-container [data-turn-key]")
          .map((turn) => ({ parent: turn, place: "end", info: { turnKey: turn.getAttribute("data-turn-key") || "" } }));
      case "sessionRow.prefix":
      case "sessionRow.suffix": {
        const projectLabels = sidebarProjectLabels();
        return visible("[data-app-action-sidebar-thread-row], [data-app-action-sidebar-thread-id]").flatMap((row) => {
          const title = row.querySelector("[data-thread-title-trigger], [data-thread-title], .truncate.select-none, .truncate.text-base");
          if (!title?.parentElement) return [];
          const ref = sessionRefFromRow(row);
          const sessionId = ref.session_id;
          if (!sessionId) return [];
          const info = {
            sessionId, title: ref.title, createdAtMs: sessionCreatedAtMs(sessionId),
            projectLabel: sessionProjectLabel(row, sessionId, projectLabels),
          };
          const next = title.nextElementSibling;
          return [{ parent: title.parentElement, place: slot === "sessionRow.prefix" ? title : (next && !isExtensionUiNode(next) ? next : "end"), info }];
        });
      }
      case "composer.below":
        return visible("[data-codex-composer-root]").map((node) => ({ parent: node, place: "end" }));
      case "composer.left":
        // 底栏左侧按钮组（添加内容、权限……）：「添加内容」按钮所在的那一行 flex。
        return visible("[data-composer-footer-responsive]")
          .map((footer) => {
            // 只认带「添加内容 / 权限」的那一行；首页顶上的工作区栏（项目、运行位置）也带导航目标，不算。
            const row = footer.querySelector('[data-composer-navigation-target="add-context"], [data-composer-navigation-target="permissions"]')?.closest("div.flex");
            return row && footer.contains(row) ? row : null;
          })
          .filter(Boolean)
          .map((row) => ({ parent: row, place: "end" }));
      case "composer.right":
        // 底栏右侧按钮组（听写、发送）：放在最前面。
        return visible('[data-composer-footer-responsive] > [class*="col-start-3"]')
          .map((group) => group.querySelector(":scope div.shrink-0.items-center"))
          .filter(Boolean)
          .map((row) => ({ parent: row, place: "start" }));
      case "composer.model": {
        // 模型 / 推理强度选择按钮后面。
        // 按钮外面包着一层提示用的 span，挂在包着它的那一行 flex 里、紧跟在这一项后面。
        return visible('[data-composer-navigation-target="reasoning"]').flatMap((button) => {
          const row = button.parentElement?.closest("div.flex");
          if (!row) return [];
          const item = [...row.children].find((child) => child.contains(button));
          const next = item?.nextElementSibling;
          return [{ parent: row, place: next && !isExtensionUiNode(next) ? next : "end" }];
        });
      }
      case "settings.nav": {
        // Codex 设置页左侧导航（各项带 data-settings-panel-slug）的末尾；sampleClass 是原生导航项的类名，可以借来对齐样式。
        const items = visible("[data-settings-panel-slug]");
        if (!items.length) return [];
        let list = items[0].parentElement;
        while (list && !items.every((item) => list.contains(item))) list = list.parentElement;
        if (!list) return [];
        return [{ parent: list, place: "end", info: { sampleClass: items[0].className || "" } }];
      }
      case "home.above":
        return visible('[data-codex-composer-root][data-composer-placement="home"]').map((node) => ({ parent: node.parentElement, place: node }));
      case "header.title":
        return visible("[data-app-shell-titlebar-content]").map((node) => ({ parent: node, place: "end" }));
      case "approval":
        return visible("[data-codex-approval-surface]").map((card) => ({
          parent: card,
          place: "end",
          info: { kind: card.tagName === "FORM" || card.querySelector("form") ? "form" : "card" },
        }));
      case "sidebar.section":
        return visible("[data-app-action-sidebar-section]").flatMap((section) => {
          const actions = section.querySelector(':scope [class*="nav-section-title"] > div.shrink-0');
          return actions ? [{ parent: actions, place: "start", info: { section: section.getAttribute("data-app-action-sidebar-section-heading") || "" } }] : [];
        });
      case "projectRow.suffix":
        return visible("[data-app-action-sidebar-project-row]").flatMap((row) => {
          const label = row.querySelector("[data-marquee-text]")?.parentElement;
          if (!label?.parentElement) return [];
          return [{
            parent: label.parentElement,
            place: label.nextElementSibling && !isExtensionUiNode(label.nextElementSibling) ? label.nextElementSibling : "end",
            info: {
              projectId: row.getAttribute("data-app-action-sidebar-project-id") || "",
              label: row.getAttribute("data-app-action-sidebar-project-label") || "",
            },
          }];
        });
      case "overlay":
        return document.body ? [{ parent: document.body, place: "end" }] : [];
      case "activity.after":
        // 活动条目带 data-local-conversation-item-target-ids（空格分隔的条目 id，前缀即类型）；挂在条目自己里面的末尾。
        return visible(".thread-scroll-container [data-local-conversation-item-target-ids]").map((item) => {
          const itemIds = String(item.getAttribute("data-local-conversation-item-target-ids") || "").split(/\s+/).filter(Boolean);
          return { parent: item, place: "end", info: { kind: codexPlusActivityKind(itemIds[0] || ""), itemIds, text: (item.innerText || "").trim().slice(0, 300) } };
        });
      case "titlebar": {
        const toolbar = codexPlusSidePanelToolbar();
        if (!toolbar) return [];
        return [{ parent: toolbar.host, place: toolbar.before && toolbar.before.parentElement === toolbar.host ? toolbar.before : "end" }];
      }
      default:
        return [];
    }
  }

  /** 活动条目 id 的前缀 → 类型。 */
  function codexPlusActivityKind(id) {
    if (/^exec-/.test(id)) return "command";
    if (/^turn-error-/.test(id)) return "error";
    if (/plan/i.test(id)) return "plan";
    if (/reason/i.test(id)) return "reasoning";
    if (/patch|file-?change/i.test(id)) return "fileChange";
    if (/^call_|^fc_|tool|mcp/i.test(id)) return "toolCall";
    return "other";
  }

  function codexPlusRunSlotCleanup(node) {
    const cleanup = node.__codexPlusSlotCleanup;
    node.__codexPlusSlotCleanup = null;
    codexPlusUiSlotCleanups.delete(node);
    delete node.dataset.slotVersion;
    delete node.__codexPlusSlotInfo;
    if (typeof cleanup === "function") runCodexPlusExtensionCallback(node.dataset.scriptKey || "", "slot.cleanup", cleanup);
  }

  /** 共用主观察器的移除记录；同批移动已重新连接的节点不清理。 */
  function pruneRemovedCodexPlusUiSlots(mutations) {
    if (!codexPlusUiSlotsRendered && !codexPlusUiSlotCleanups.size) return false;
    const removedSlots = new Set();
    for (const mutation of mutations || []) {
      for (const node of mutation.removedNodes || []) {
        if (node.nodeType !== 1 || node.isConnected) continue;
        const containers = node.matches?.("[data-codex-plus-slot-item]") ? [node] : [];
        containers.push(...node.querySelectorAll("[data-codex-plus-slot-item]"));
        containers.forEach(codexPlusRunSlotCleanup);
        const hosts = node.matches?.("[data-codex-plus-ui-slot]") ? [node] : [];
        if (node.querySelectorAll) hosts.push(...node.querySelectorAll("[data-codex-plus-ui-slot]"));
        for (const host of hosts) {
          const slot = host.getAttribute?.("data-codex-plus-ui-slot");
          if (slot) removedSlots.add(slot);
        }
        if (node.matches?.("[data-codex-plus-slot-item]")) {
          const slot = mutation.target?.getAttribute?.("data-codex-plus-ui-slot");
          if (slot) removedSlots.add(slot);
        }
      }
    }
    if (!removedSlots.size) return false;
    const allItems = codexPlusExtensionItems(codexPlusRegistry.slots);
    for (const slot of removedSlots) {
      const slotItems = allItems.filter((item) => item.slot === slot);
      if (!slotItems.length) continue;
      // React 重绘输入区底栏时会用新行替换旧行（新锚点父节点已不是被删的旧节点）：
      // 只要当前页面仍存在缺少该插槽宿主或子项的可见锚点，就说明需要立即补回；整页离开无锚点则不补扫。
      const missingOnLiveAnchor = codexPlusUiSlotAnchors(slot).some((anchor) => {
        const children = [...(anchor.parent?.children || [])];
        const host = children.find((child) => child.getAttribute?.("data-codex-plus-ui-slot") === slot);
        if (!host) return true;
        const hostChildren = [...(host.children || [])];
        return slotItems.some((item) => !hostChildren.some((child) => child.dataset?.slotItemId === item.id));
      });
      if (missingOnLiveAnchor) return true;
    }
    return false;
  }

  let codexPlusUiSlotsFrame = 0;
  // null means a full refresh. A later narrow request must never downgrade it.
  let pendingUiSlots = new Set();

  /**
   * 找锚点要量可见性（读布局）。在观察器微任务或扫描定时器里直接量，流式输出时每次都会强制整页重排；
   * 排到下一帧绘制前统一做，和浏览器本来就要做的排版合并，同一帧内多次请求只跑一次。
   */
  function scheduleCodexPlusUiSlotsRefresh(scope = null) {
    if (!scope) pendingUiSlots = null;
    else if (pendingUiSlots) for (const slot of scope) pendingUiSlots.add(slot);
    if (codexPlusUiSlotsFrame) return;
    codexPlusUiSlotsFrame = requestAnimationFrame(() => {
      codexPlusUiSlotsFrame = 0;
      const requested = pendingUiSlots;
      pendingUiSlots = new Set();
      if (!codexPlusInjectionStillCurrent()) return;
      if (document.hidden) {
        window.__codexSessionDeleteScanPending = true;
        return;
      }
      refreshCodexPlusUiSlots(requested);
    });
  }

  /**
   * 补齐新露出或被重绘冲掉的输入区插槽，排在下一帧绘制前（仍在首帧前到位，消除 200ms 闪烁）：
   * 覆盖切新对话标签页（外层容器摘掉 display:none）与发送/停止切换时 React 替换底栏整行两类场景。
   */
  function syncComposerUiSlotsInMutations(mutations) {
    if (!mutations?.length || document.hidden) return;
    if (!codexPlusExtensionItems(codexPlusRegistry.slots).some((item) => composerUiSlots.has(item.slot))) {
      return;
    }
    const touchesComposer = mutations.some((mutation) => {
      const target = mutation.target;
      if (!target || target.nodeType !== 1 || isExtensionUiNode(target)) return false;
      if (mutation.type === "attributes") {
        return mutation.attributeName === "style"
          && (!!target.matches?.("[data-codex-composer-root]") || !!target.querySelector?.("[data-codex-composer-root]"));
      }
      if (target.closest?.("[data-codex-composer-root], [data-composer-footer-responsive], .composer-footer")) {
        const changed = [...(mutation.addedNodes || []), ...(mutation.removedNodes || [])].filter((n) => n.nodeType === 1);
        return changed.length > 0 && !changed.every(isExtensionUiNode);
      }
      return [...(mutation.addedNodes || [])].some((node) =>
        node.nodeType === 1 && !isExtensionUiNode(node)
        && (!!node.matches?.("[data-codex-composer-root], [data-composer-footer-responsive]")
          || !!node.querySelector?.("[data-codex-composer-root], [data-composer-footer-responsive]")));
    });
    if (touchesComposer) scheduleCodexPlusUiSlotsRefresh(composerUiSlots);
  }

  let codexPlusUiSlotsRendered = false;

  function refreshCodexPlusUiSlots(scope = null) {
    for (const [node, item] of [...codexPlusUiSlotCleanups]) {
      if (!node.isConnected || codexPlusRegistry.slots.get(item.id) !== item) codexPlusRunSlotCleanup(node);
    }
    const items = codexPlusExtensionItems(codexPlusRegistry.slots);
    if (!items.length) {
      if (codexPlusUiSlotsRendered) {
        document.querySelectorAll("[data-codex-plus-ui-slot]").forEach((host) => {
          host.querySelectorAll("[data-codex-plus-slot-item]").forEach(codexPlusRunSlotCleanup);
          host.remove();
        });
        codexPlusUiSlotsRendered = false;
      }
      return;
    }
    codexPlusUiSlotsRendered = true;
    installCodexPlusSlotStyle();
    // Read all anchor geometry before rendering any item. Share measurements
    // only within this pass so tab switches and reused rows stay observable.
    const measurements = new Map();
    const work = [];
    for (const slot of codexPlusUiSlotNames) {
      if (scope && !scope.has(slot)) continue;
      const slotItems = items.filter((item) => item.slot === slot);
      const anchors = slotItems.length ? codexPlusUiSlotAnchors(slot, measurements) : [];
      work.push({ slot, slotItems, anchors });
    }
    for (const { slot, slotItems, anchors } of work) {
      const parents = new Set(anchors.map((anchor) => anchor.parent));
      document.querySelectorAll(`[data-codex-plus-ui-slot="${slot}"]`).forEach((host) => {
        if (parents.has(host.parentElement)) return;
        host.querySelectorAll("[data-codex-plus-slot-item]").forEach(codexPlusRunSlotCleanup);
        host.remove();
      });
      for (const { parent, place, info } of anchors) {
        if (!parent) continue;
        let host = [...parent.children].find((node) => node.getAttribute?.("data-codex-plus-ui-slot") === slot);
        if (!host) {
          host = document.createElement("div");
          host.className = "codex-plus-ui-slot";
          host.setAttribute("data-codex-plus-ui-slot", slot);
          markCodexPlusExtensionNode(host, "builtin-ui-slots");
        }
        // 位置不对（Codex 重排了兄弟节点）时挪回去；位置已对时不动 DOM。
        if (place === "start") {
          if (parent.firstChild !== host) parent.insertBefore(host, parent.firstChild);
        } else if (place === "end" || !place || place.parentElement !== parent) {
          if (parent.lastChild !== host) parent.appendChild(host);
        } else if (host.nextSibling !== place) {
          parent.insertBefore(host, place);
        }
        const wanted = new Set(slotItems.map((item) => item.id));
        for (const child of [...host.children]) {
          if (!wanted.has(child.dataset.slotItemId)) {
            codexPlusRunSlotCleanup(child);
            child.remove();
          }
        }
        // 按注册顺序就位：只在顺序不对时挪动，已就位的节点不碰（挪动会让里面的输入框失焦）。
        let previous = null;
        const placeAfterPrevious = (container) => {
          const expected = previous ? previous.nextElementSibling : host.firstElementChild;
          if (expected !== container) host.insertBefore(container, expected);
          previous = container;
        };
        for (const item of slotItems) {
          const version = String(codexPlusUiSlotVersions.get(item.id) || 0);
          let container = [...host.children].find((child) => child.dataset.slotItemId === item.id);
          // 同一个宿主换了归属（会话行被复用给别的会话）时整项重画。
          const infoKey = info ? JSON.stringify(info) : "";
          if (container && container.dataset.slotVersion === version && (container.__codexPlusSlotInfo ?? "") === infoKey) {
            placeAfterPrevious(container);
            continue;
          }
          if (container) {
            codexPlusRunSlotCleanup(container);
            container.textContent = "";
          } else {
            container = document.createElement("div");
            container.className = "codex-plus-ui-slot-item";
            container.setAttribute("data-codex-plus-slot-item", "");
            container.dataset.slotItemId = item.id;
            container.dataset.scriptKey = item.scriptKey;
            markCodexPlusExtensionNode(container, item.scriptKey);
          }
          container.dataset.slotVersion = version;
          container.__codexPlusSlotInfo = infoKey;
          placeAfterPrevious(container);
          const result = runCodexPlusExtensionCallback(item.scriptKey, "slot.render", () => item.render({ container, slot, ...(info || {}) }));
          if (result.ok && typeof result.value === "function") {
            // 新注入可经旧节点撤销资源；包装器必须摘掉原闭包的记录，且重入只执行一次。
            const release = result.value;
            let cleaned = false;
            const cleanup = () => {
              if (cleaned) return;
              cleaned = true;
              codexPlusUiSlotCleanups.delete(container);
              delete container.dataset.slotVersion;
              delete container.__codexPlusSlotInfo;
              if (container.__codexPlusSlotCleanup === cleanup) container.__codexPlusSlotCleanup = null;
              release();
            };
            container.__codexPlusSlotCleanup = cleanup;
            codexPlusUiSlotCleanups.set(container, item);
            if (!container.isConnected || codexPlusRegistry.slots.get(item.id) !== item) codexPlusRunSlotCleanup(container);
          }
        }
      }
    }
  }

  /** 注册界面插槽；返回的撤销函数上带 refresh()，强制所有位置重画该项。 */
  function codexPlusRegisterExtensionSlot(definition, options = {}) {
    if (!codexPlusUiSlotNames.includes(definition?.slot)) {
      throw new Error(`未知的插槽位置 ${definition?.slot}，可用：${codexPlusUiSlotNames.join("、")}`);
    }
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const id = `${scriptKey}:slot:${options.id || codexPlusExtensionIdSeed()}`;
    const dispose = registerCodexPlusExtension("slot", codexPlusRegistry.slots, id, definition, scriptKey);
    codexPlusRefreshExtensionHosts();
    const handle = () => {
      dispose();
      codexPlusUiSlotVersions.delete(id);
      codexPlusRefreshExtensionHosts();
    };
    handle.refresh = () => {
      codexPlusUiSlotVersions.set(id, (codexPlusUiSlotVersions.get(id) || 0) + 1);
      refreshCodexPlusUiSlots(new Set([definition.slot]));
    };
    return handle;
  }
  /**
   * 拓展的输入触发、快捷键、主题与向用户提问。
   *
   * - 输入触发：registerInputTrigger({ trigger: "#", items(query) => [{ label, description?, insert }] })。
   *   @、$、/ 是 Codex 自己的提及与命令，不让拓展占用。
   *   输入框里光标前是「触发符 + 查询词」时弹出候选，选中后把这一段换成 insert。
   * - 快捷键：registerShortcut({ key: "Mod+Shift+K", run, allowInInput? })。Mod 在 macOS 是 ⌘，其余是 Ctrl。
   * - 主题：registerTheme({ id, name, variables: { "--x": "值" }, css })，同一时间只有一个生效，选择记在本机。
   * - 提问：codexPlusAsk({ title, message, options?, input? }) → 用户的回答，取消时为 null。后台经 CDP 也能调。
   */

  // ---------------------------------------------------------------- 输入触发
  const codexPlusTriggerPattern = /^[#%&~!^:+][\w-]{0,7}$/;
  /** Codex 自己占用的触发符：@ 提及文件 / 应用，$ 提及技能，/ 是斜杠命令。拓展抢这些只会和原生菜单打架。 */
  const codexPlusReservedTriggers = /^[@$/]/;
  let codexPlusTriggerState = null;

  // 「已装过」记在本份注入代码里（见 installCodexPlusCommandHandlers 的说明）。
  let codexPlusInputTriggerHandlersInstalled = false;
  let codexPlusShortcutHandlerInstalled = false;

  function codexPlusRegisterInputTrigger(definition, options = {}) {
    const trigger = String(definition?.trigger || "");
    if (codexPlusReservedTriggers.test(trigger)) throw new Error(`触发符 ${trigger[0]} 是 Codex 自己在用的（@ 提及、$ 技能、/ 命令），换一个，例如 "#"`);
    if (!codexPlusTriggerPattern.test(trigger)) throw new Error("trigger 是一个符号开头的短前缀，例如 \"#\"、\"%\"、\"#issue\"");
    if (typeof definition?.items !== "function") throw new Error(`输入触发 ${trigger} 需要 items(query) 返回候选`);
    const dispose = codexPlusRegisterExtensionItem("inputTrigger", codexPlusRegistry.inputTriggers, { ...definition, trigger }, options);
    installCodexPlusInputTriggerHandlers();
    return dispose;
  }

  /** 光标前的文字（只看光标所在的文本节点，够用且不受富文本结构影响）。 */
  function codexPlusTextBeforeCaret(editor) {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return null;
    const node = selection.anchorNode;
    if (!node || !editor.contains(node) || node.nodeType !== Node.TEXT_NODE) return null;
    return node.textContent.slice(0, selection.anchorOffset);
  }

  function codexPlusMatchInputTrigger(before) {
    let best = null;
    for (const item of codexPlusExtensionItems(codexPlusRegistry.inputTriggers)) {
      const index = before.lastIndexOf(item.trigger);
      if (index < 0 || (index > 0 && !/\s/.test(before[index - 1]))) continue;
      const query = before.slice(index + item.trigger.length);
      if (/\s/.test(query) || query.length > 64) continue;
      if (!best || index > best.index || (index === best.index && item.trigger.length > best.item.trigger.length)) best = { item, index, query };
    }
    return best;
  }

  function hideCodexPlusTriggerHints() {
    codexPlusTriggerState = null;
    document.getElementById("codex-plus-input-trigger-hints")?.remove();
  }

  function codexPlusAcceptTrigger(choice) {
    const state = codexPlusTriggerState;
    if (!state || !choice) return;
    const { editor, match } = state;
    hideCodexPlusTriggerHints();
    editor.focus();
    const selection = window.getSelection();
    const length = match.item.trigger.length + match.query.length;
    for (let index = 0; index < length; index += 1) selection.modify("extend", "backward", "character");
    document.execCommand("insertText", false, String(choice.insert ?? choice.label ?? ""));
    if (typeof choice.onSelect === "function") runCodexPlusExtensionCallback(match.item.scriptKey, "inputTrigger.onSelect", () => choice.onSelect());
  }

  function renderCodexPlusTriggerHints() {
    const state = codexPlusTriggerState;
    if (!state) return;
    if (!state.items.length) {
      document.getElementById("codex-plus-input-trigger-hints")?.remove();
      return;
    }
    let panel = document.getElementById("codex-plus-input-trigger-hints");
    if (!panel) {
      panel = document.createElement("div");
      panel.id = "codex-plus-input-trigger-hints";
      panel.className = "codex-plus-hint-panel";
      panel.setAttribute("role", "listbox");
      markCodexPlusExtensionNode(panel, "builtin-input-triggers");
      document.body.appendChild(panel);
    }
    panel.textContent = "";
    state.items.forEach((choice, index) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "codex-plus-command-hint";
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(index === state.active));
      row.innerHTML = `<strong>${escapeHtml(String(choice.label ?? choice.insert ?? ""))}</strong><span>${escapeHtml(String(choice.description || ""))}</span>`;
      row.addEventListener("pointerdown", (event) => event.preventDefault());
      row.addEventListener("click", () => codexPlusAcceptTrigger(choice));
      panel.appendChild(row);
    });
    const rect = state.editor.getBoundingClientRect();
    panel.style.left = `${Math.round(rect.left)}px`;
    panel.style.bottom = `${Math.round(window.innerHeight - rect.top + 8)}px`;
    panel.style.minWidth = `${Math.round(Math.min(rect.width, 420))}px`;
  }

  async function updateCodexPlusTriggerHints(editor) {
    const before = codexPlusTextBeforeCaret(editor);
    const match = before === null ? null : codexPlusMatchInputTrigger(before);
    if (!match) {
      hideCodexPlusTriggerHints();
      return;
    }
    const token = Symbol("trigger");
    codexPlusTriggerState = { editor, match, items: codexPlusTriggerState?.items || [], active: 0, token };
    const result = runCodexPlusExtensionCallback(match.item.scriptKey, `inputTrigger.items:${match.item.trigger}`, () => match.item.items(match.query, { editor }));
    if (!result.ok) return hideCodexPlusTriggerHints();
    let items;
    try {
      items = await result.value;
    } catch (error) {
      codexPlusMarkExtensionFailure(match.item.scriptKey, `inputTrigger.items: ${String(error?.stack || error?.message || error)}`);
      return hideCodexPlusTriggerHints();
    }
    // 等候选期间用户又输入了：以最新一次为准。
    if (codexPlusTriggerState?.token !== token) return;
    codexPlusTriggerState.items = (Array.isArray(items) ? items : []).filter((choice) => choice && typeof choice === "object").slice(0, 12);
    renderCodexPlusTriggerHints();
  }

  function installCodexPlusInputTriggerHandlers() {
    // 共用命令提示的样式（命令提示的处理器同时装上也无妨：没有命令时它什么都不做）。
    installCodexPlusCommandHandlers();
    if (!document.getElementById("codex-plus-input-trigger-style")) {
      const style = document.createElement("style");
      style.id = "codex-plus-input-trigger-style";
      markCodexPlusExtensionNode(style, "builtin-input-triggers");
      style.textContent = `#codex-plus-input-trigger-hints{position:fixed;z-index:2147483645;display:flex;flex-direction:column;gap:2px;max-height:min(360px,50vh);overflow:auto;padding:6px;border-radius:12px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);background:var(--color-token-main-surface-primary,var(--codex-plus-bg-elevated,#262626));color:var(--color-token-text-primary,var(--codex-plus-text,#eee));box-shadow:0 8px 24px rgba(0,0,0,.25);font-size:13px}
        #codex-plus-input-trigger-hints .codex-plus-command-hint[aria-selected="true"]{background:color-mix(in srgb,currentColor 12%,transparent)}`;
      document.head.append(style);
    }
    if (codexPlusInputTriggerHandlersInstalled) return;
    codexPlusInputTriggerHandlersInstalled = true;
    const onInput = (event) => {
      if (!codexPlusRegistry.inputTriggers.size) return;
      const editor = codexPlusComposerEditorFrom(event.target);
      if (editor) void updateCodexPlusTriggerHints(editor);
    };
    const onKeyDown = (event) => {
      const state = codexPlusTriggerState;
      if (!state || !state.items.length || event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        hideCodexPlusTriggerHints();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopImmediatePropagation();
        const step = event.key === "ArrowDown" ? 1 : -1;
        state.active = (state.active + step + state.items.length) % state.items.length;
        renderCodexPlusTriggerHints();
      } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        codexPlusAcceptTrigger(state.items[state.active]);
      }
    };
    const onFocusOut = (event) => {
      if (codexPlusTriggerState && event.target === codexPlusTriggerState.editor) setTimeout(() => {
        if (codexPlusTriggerState && !codexPlusTriggerState.editor.contains(document.activeElement)) hideCodexPlusTriggerHints();
      }, 150);
    };
    const previous = window.__codexPlusInputTriggerHandlers;
    if (previous) {
      document.removeEventListener("input", previous.onInput, true);
      document.removeEventListener("keydown", previous.onKeyDown, true);
      document.removeEventListener("focusout", previous.onFocusOut, true);
    }
    window.__codexPlusInputTriggerHandlers = { onInput, onKeyDown, onFocusOut };
    document.addEventListener("input", onInput, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusout", onFocusOut, true);
  }

  // ---------------------------------------------------------------- 快捷键
  const codexPlusIsMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");

  /** "Mod+Shift+K" → { mod, ctrl, meta, shift, alt, key }；key 按 event.key 小写比较。 */
  function codexPlusParseShortcut(text) {
    const parts = String(text || "").split("+").map((part) => part.trim()).filter(Boolean);
    const spec = { ctrl: false, meta: false, shift: false, alt: false, key: "" };
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (lower === "mod") spec[codexPlusIsMac ? "meta" : "ctrl"] = true;
      else if (lower === "ctrl" || lower === "control") spec.ctrl = true;
      else if (lower === "cmd" || lower === "meta" || lower === "command") spec.meta = true;
      else if (lower === "shift") spec.shift = true;
      else if (lower === "alt" || lower === "option") spec.alt = true;
      else if (spec.key) throw new Error(`快捷键 ${text} 只能有一个主键`);
      else spec.key = lower === "space" ? " " : lower;
    }
    if (!spec.key) throw new Error(`快捷键 ${text} 缺少主键`);
    if (!spec.ctrl && !spec.meta && !spec.alt && !/^f\d{1,2}$/.test(spec.key)) throw new Error(`快捷键 ${text} 需要带 Mod / Ctrl / Alt（或用 F1~F12），免得吞掉普通输入`);
    return spec;
  }

  function codexPlusShortcutMatches(spec, event) {
    const key = String(event.key || "").toLowerCase();
    const code = String(event.code || "").toLowerCase();
    const sameKey = key === spec.key || code === `key${spec.key}` || code === `digit${spec.key}`;
    return sameKey && event.ctrlKey === spec.ctrl && event.metaKey === spec.meta && event.shiftKey === spec.shift && event.altKey === spec.alt;
  }

  function codexPlusRegisterShortcut(definition, options = {}) {
    if (typeof definition?.run !== "function") throw new Error("快捷键需要 run()");
    const spec = codexPlusParseShortcut(definition.key);
    const dispose = codexPlusRegisterExtensionItem("shortcut", codexPlusRegistry.shortcuts, { ...definition, spec }, options);
    if (!codexPlusShortcutHandlerInstalled) {
      codexPlusShortcutHandlerInstalled = true;
      document.removeEventListener("keydown", window.__codexPlusShortcutHandler, true);
      window.__codexPlusShortcutHandler = (event) => {
        if (event.isComposing || !codexPlusRegistry.shortcuts.size) return;
        const inInput = !!event.target?.closest?.("input, textarea, [contenteditable=true]");
        const item = codexPlusExtensionItems(codexPlusRegistry.shortcuts)
          .find((candidate) => codexPlusShortcutMatches(candidate.spec, event) && (!inInput || candidate.allowInInput !== false));
        if (!item) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const result = runCodexPlusExtensionCallback(item.scriptKey, `shortcut:${item.key}`, () => item.run({ event }));
        if (result.ok && codexPlusIsThenable(result.value)) {
          result.value.catch((error) => codexPlusMarkExtensionFailure(item.scriptKey, `shortcut:${item.key}: ${String(error?.stack || error?.message || error)}`));
        }
      };
      document.addEventListener("keydown", window.__codexPlusShortcutHandler, true);
    }
    return dispose;
  }

  // ---------------------------------------------------------------- 主题
  const codexPlusThemeStorageKey = "codexPlusExtensionTheme";

  function codexPlusCurrentThemeId() {
    try {
      return localStorage.getItem(codexPlusThemeStorageKey) || "";
    } catch {
      return "";
    }
  }

  function codexPlusThemeCss(theme) {
    const variables = Object.entries(theme.variables || {})
      .filter(([name]) => /^--[\w-]+$/.test(name))
      .map(([name, value]) => `${name}:${String(value).replace(/[;{}]/g, "")}`)
      .join(";");
    return `${variables ? `:root{${variables}}\n` : ""}${typeof theme.css === "string" ? theme.css : ""}`;
  }

  /**
   * 把记住的拓展主题画上去；主题没注册（拓展停用）时撤掉样式但保留选择，拓展回来后自动恢复。
   * 不能叫 applyCodexPlusTheme：那是 40 分片给各页面根节点写配色变量的函数，同一作用域里同名声明会把它覆盖掉。
   */
  function applyCodexPlusExtensionTheme() {
    const syncOverlays = () => {
      if (typeof applyCodexPlusTheme === "function") {
        document.body?.querySelectorAll("[data-codex-plus-theme]").forEach((node) => applyCodexPlusTheme(node));
      }
    };
    const id = codexPlusCurrentThemeId();
    const theme = id ? codexPlusExtensionItems(codexPlusRegistry.themes).find((item) => item.themeId === id) : null;
    let style = document.getElementById("codex-plus-extension-theme");
    if (!theme) {
      style?.remove();
      document.documentElement.removeAttribute("data-codex-plus-theme");
      syncOverlays();
      return;
    }
    if (!style) {
      style = document.createElement("style");
      style.id = "codex-plus-extension-theme";
      markCodexPlusExtensionNode(style, theme.scriptKey);
      document.head.append(style);
    }
    const css = codexPlusThemeCss(theme);
    if (style.textContent !== css) style.textContent = css;
    document.documentElement.setAttribute("data-codex-plus-theme", id);
    syncOverlays();
  }

  function codexPlusRegisterTheme(definition, options = {}) {
    const themeId = String(definition?.id || "").trim();
    if (!/^[\w-]{1,48}$/.test(themeId)) throw new Error("主题 id 只能是字母、数字、_、-");
    if (!definition.variables && typeof definition.css !== "string") throw new Error(`主题 ${themeId} 需要 variables 或 css`);
    // 多实例（清单 instances）时默认 id 也带实例后缀，规则同内核的 registerOptions：<id>@<实例 id>。
    // 主题 id（themeId）本身不变：几个实例注册同一个主题 id 时，生效的是排在前面的那一份。
    const defaultId = `theme-${themeId}${options.instanceId ? `@${options.instanceId}` : ""}`;
    const dispose = codexPlusRegisterExtensionItem("theme", codexPlusRegistry.themes, { ...definition, themeId, name: definition.name || themeId }, { ...options, id: options.id || defaultId });
    applyCodexPlusExtensionTheme();
    return () => {
      dispose();
      applyCodexPlusExtensionTheme();
    };
  }

  /** 内置的主题服务（inject: ["themes"]，ctx.themes 同一套）：列出、切换、当前。 */
  function codexPlusThemesService() {
    return Object.freeze({
      list: () => codexPlusExtensionItems(codexPlusRegistry.themes).map((item) => ({ id: item.themeId, name: codexPlusResolveText(item.name), extension: item.scriptKey })),
      get current() {
        return codexPlusCurrentThemeId() || null;
      },
      apply(id) {
        const next = id ? String(id) : "";
        if (next && !codexPlusExtensionItems(codexPlusRegistry.themes).some((item) => item.themeId === next)) throw new Error(`没有主题 ${next}`);
        try {
          if (next) localStorage.setItem(codexPlusThemeStorageKey, next);
          else localStorage.removeItem(codexPlusThemeStorageKey);
        } catch {}
        applyCodexPlusExtensionTheme();
        codexPlusEmitExtensionEvent("theme/change", [{ id: next || null }]);
        return next || null;
      },
    });
  }

  // ---------------------------------------------------------------- 向用户提问
  /**
   * 弹一个对话框问用户：options 给按钮（字符串或 { value, label }），input 给输入框（{ placeholder, default, multiline }）。
   * 返回 { value, text }；用户关掉或超时返回 null。同一时间只显示一个，后来的排队。
   */
  let codexPlusAskQueue = Promise.resolve();

  function codexPlusAsk(question = {}) {
    const run = () => new Promise((resolve) => {
      const options = (Array.isArray(question.options) && question.options.length ? question.options : [{ value: "ok", label: "确定" }])
        .slice(0, 6)
        .map((option) => (typeof option === "object" && option ? { value: option.value ?? option.label, label: String(option.label ?? option.value) } : { value: option, label: String(option) }));
      const overlay = document.createElement("div");
      overlay.className = "codex-plus-ask-overlay";
      markCodexPlusExtensionNode(overlay, "builtin-ask");
      const input = question.input
        ? (question.input.multiline ? `<textarea class="codex-plus-ask-input" rows="4"></textarea>` : `<input class="codex-plus-ask-input" type="text">`)
        : "";
      overlay.innerHTML = `<div class="codex-plus-ask" role="dialog" aria-modal="true">
        <div class="codex-plus-ask-title">${escapeHtml(String(codexPlusResolveText(question.title) || "拓展想问你"))}</div>
        ${question.message ? `<div class="codex-plus-ask-message">${escapeHtml(String(codexPlusResolveText(question.message)))}</div>` : ""}
        ${input}
        <div class="codex-plus-ask-actions">
          <button type="button" class="codex-plus-ask-cancel">取消</button>
          ${options.map((option, index) => `<button type="button" class="codex-plus-ask-option" data-index="${index}">${escapeHtml(option.label)}</button>`).join("")}
        </div></div>`;
      const field = overlay.querySelector(".codex-plus-ask-input");
      if (field) {
        field.value = String(question.input.default ?? "");
        field.placeholder = String(question.input.placeholder ?? "");
      }
      let timer = null;
      const finish = (answer) => {
        clearTimeout(timer);
        overlay.remove();
        document.removeEventListener("keydown", onKey, true);
        resolve(answer);
      };
      const onKey = (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          finish(null);
        } else if (event.key === "Enter" && !event.shiftKey && (!field || field.tagName === "INPUT")) {
          event.preventDefault();
          event.stopImmediatePropagation();
          finish({ value: options[options.length - 1].value, text: field ? field.value : null });
        }
      };
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay || event.target.closest(".codex-plus-ask-cancel")) return finish(null);
        const button = event.target.closest(".codex-plus-ask-option");
        if (button) finish({ value: options[Number(button.dataset.index)].value, text: field ? field.value : null });
      });
      document.addEventListener("keydown", onKey, true);
      installCodexPlusAskStyle();
      document.body.appendChild(overlay);
      (field || overlay.querySelector(".codex-plus-ask-option:last-child"))?.focus();
      const timeoutMs = Number(question.timeoutMs);
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => finish(null), timeoutMs);
    });
    const answer = codexPlusAskQueue.then(run, run);
    codexPlusAskQueue = answer.catch(() => null);
    return answer;
  }

  function installCodexPlusAskStyle() {
    if (document.getElementById("codex-plus-ask-style")) return;
    const style = document.createElement("style");
    style.id = "codex-plus-ask-style";
    markCodexPlusExtensionNode(style, "builtin-ask");
    style.textContent = `.codex-plus-ask-overlay{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.35)}
      .codex-plus-ask{width:min(440px,calc(100vw - 48px));display:flex;flex-direction:column;gap:12px;padding:18px;border-radius:14px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);background:var(--color-token-main-surface-primary,var(--codex-plus-bg-elevated,#262626));color:var(--color-token-text-primary,var(--codex-plus-text,#eee));box-shadow:0 16px 48px rgba(0,0,0,.35);font-size:13px}
      .codex-plus-ask-title{font-size:15px;font-weight:600}
      .codex-plus-ask-message{white-space:pre-wrap;opacity:.8;line-height:1.5}
      .codex-plus-ask-input{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);background:transparent;color:inherit;font:inherit;resize:vertical}
      .codex-plus-ask-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}
      .codex-plus-ask-actions button{padding:6px 14px;border-radius:8px;border:1px solid color-mix(in srgb,currentColor 16%,transparent);background:transparent;color:inherit;cursor:pointer;font:inherit}
      .codex-plus-ask-actions .codex-plus-ask-option:last-child{background:var(--color-token-text-primary,#eee);color:var(--color-token-main-surface-primary,#111);border-color:transparent}`;
    document.head.append(style);
  }

  // ---------------------------------------------------------------- 拓展变更事件
  /** 拓展装上 / 卸下后合并成一次 `extensions/changed`（热重载时一批拓展会连续变动）。 */
  let codexPlusExtensionsChangedTimer = null;

  function scheduleCodexPlusExtensionsChanged() {
    clearTimeout(codexPlusExtensionsChangedTimer);
    codexPlusExtensionsChangedTimer = setTimeout(() => {
      const extensions = [...codexPlusExtensionInstances].map((instance) => ({ id: instance.id, scriptKey: instance.scriptKey, version: instance.manifest?.version ?? null }));
      codexPlusEmitExtensionEvent("extensions/changed", [{ extensions }]);
    }, 300);
  }
  /**
   * 更多视图接口：工具调用视图、Codex 设置页分区。
   *
   * - registerToolView：对话里的工具调用 / 命令条目末尾挂一块自己的内容（在 activity.after 插槽上），
   *   按工具名或条目类型匹配；render 收到的 call 带工具名、参数、结果（从会话日志里按调用 id 找）。
   * - registerSettingsSection：codex-max 设置页左栏加一组（排在内置分组之后、「工具与关于」之前），选中时画拓展自己的内容。
   * - registerSettingsPanel：只登记、不挂载（Codex 里已没有拓展详情页；配置在管理器「万物皆拓展」里改）。
   *   接口保留是为了让调用它的第三方拓展不报错。
   */

  // ---------------------------------------------------------------- 工具调用视图
  /** 会话的工具调用表（调用 id → 工具名、参数、结果），读一次缓存 3 秒。 */
  const codexPlusToolCallCache = new Map();

  function codexPlusToolCalls(sessionId) {
    const cached = codexPlusToolCallCache.get(sessionId);
    if (cached && Date.now() - cached.at < 3000) return cached.promise;
    const promise = (async () => {
      const query = codexPlusServices.get("sessionQuery")?.value;
      if (!query || !sessionId) return new Map();
      const { events } = await query.readSession(sessionId);
      const calls = new Map();
      for (const event of events || []) {
        if (event.type === "tool/call") {
          let input = event.data?.input;
          try { input = typeof input === "string" ? JSON.parse(input) : input; } catch {}
          calls.set(event.data?.callId, { callId: event.data?.callId, name: event.data?.name || "", input, output: null });
        } else if (event.type === "tool/result" && calls.has(event.data?.callId)) {
          calls.get(event.data.callId).output = event.data?.output ?? null;
        }
      }
      return calls;
    })();
    codexPlusToolCallCache.set(sessionId, { at: Date.now(), promise });
    if (codexPlusToolCallCache.size > 8) codexPlusToolCallCache.delete(codexPlusToolCallCache.keys().next().value);
    promise.catch(() => codexPlusToolCallCache.delete(sessionId));
    return promise;
  }

  /** 条目 id 里带着调用 id（命令条目是 exec-<调用 id>）：按包含关系找。 */
  function codexPlusFindToolCall(calls, itemIds) {
    for (const itemId of itemIds || []) {
      if (calls.has(itemId)) return calls.get(itemId);
      for (const [callId, call] of calls) if (callId && itemId.includes(callId)) return call;
    }
    return null;
  }

  function codexPlusToolViewMatches(definition, call) {
    const kinds = definition.kinds ? [].concat(definition.kinds) : null;
    if (kinds && !kinds.includes(call.kind)) return false;
    const tools = definition.tools ? [].concat(definition.tools) : null;
    if (!tools) return true;
    return tools.some((pattern) => pattern instanceof RegExp ? pattern.test(call.name) : String(pattern) === call.name || new RegExp(`^(?:${pattern})$`).test(call.name));
  }

  function codexPlusRegisterToolView(definition, options = {}) {
    if (typeof definition?.render !== "function") throw new Error("工具调用视图需要 render({ container, call })");
    return codexPlusRegisterExtensionSlot({
      slot: "activity.after",
      order: definition.order,
      render: ({ container, kind, itemIds, text }) => {
        let cleanup = null;
        let cancelled = false;
        const sessionId = codexPlusCurrentSessionId();
        const base = { kind, itemIds, text, sessionId, callId: null, name: "", input: null, output: null };
        const draw = (call) => {
          if (cancelled || !codexPlusToolViewMatches(definition, call)) return;
          const result = runCodexPlusExtensionCallback(options.scriptKey || codexPlusCurrentExtensionScriptKey(options), "toolView.render", () => definition.render({ container, call }));
          if (result.ok && typeof result.value === "function") cleanup = result.value;
        };
        if (!definition.tools && !definition.resolve) draw(base);
        else {
          codexPlusToolCalls(sessionId).then((calls) => {
            const found = codexPlusFindToolCall(calls, itemIds);
            draw(found ? { ...base, ...found, kind } : base);
          }).catch(() => draw(base));
        }
        return () => {
          cancelled = true;
          if (typeof cleanup === "function") cleanup();
        };
      },
    }, options);
  }

  // ---------------------------------------------------------------- codex-max 设置页分区
  /**
   * 只登记数据：codex-max 设置页左栏按注册表画出「一个分区一组」，选中时才调 render 画右边
   * （40-backend-settings.js 的「拓展注册的设置分区」一段）。以前挂在 Codex 原生设置页左栏最底下，
   * 在列表外面、不显眼，现在和 codex-max 自己的设置分组并排。
   */
  function codexPlusRegisterSettingsSection(definition, options = {}) {
    if (typeof definition?.render !== "function") throw new Error("设置分区需要 render({ container, close })");
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const sectionKey = String(options.id || definition.id || codexPlusExtensionIdSeed());
    // 多实例（清单 instances）时取自 definition.id 的注册 id 也带实例后缀，规则同内核的 registerOptions：
    // <id>@<实例 id>（options.id 在内核里已经带上了）。sectionKey 只用来挑图标、兜底标题，保持原样。
    const instanceSuffix = !options.id && definition.id && options.instanceId ? `@${options.instanceId}` : "";
    const id = `${scriptKey}:settingsSection:${sectionKey}${instanceSuffix}`;
    const dispose = registerCodexPlusExtension("settingsSection", codexPlusRegistry.settingsSections, id, { ...definition, sectionKey }, scriptKey);
    // 设置页宿主在 40-backend-settings.js；单独切出这一段测试时没有它。
    const changed = () => {
      if (typeof refreshCodexPlusSettingsSections === "function") refreshCodexPlusSettingsSections();
    };
    changed();
    return () => {
      dispose();
      changed();
    };
  }

  // ---------------------------------------------------------------- 拓展详情页的设置面板
  /**
   * 每个拓展一个设置面板，登记在注册表里（持久）；面板 DOM 由「拓展」详情页每次打开时向拓展要（瞬态）。
   * 注册 / 撤销时通知详情页：正显示着这个拓展时重画，热重载后看到的是新代码画的面板。
   *
   * 多实例（清单 instances）时面板仍是整个拓展一个（它画的是包配置，saveConfig 存的也是包配置）：
   * 先注册的那个实例生效，别的实例再注册时忽略并在控制台留一句提示，不抛错——抛错会让后面的实例建不起来。
   * 同一个实例重复注册、以及单实例拓展，照旧报「id 已被占用」。
   */
  function codexPlusRegisterSettingsPanel(definition, options = {}) {
    if (typeof definition?.render !== "function") throw new Error("设置面板需要 render({ container, config, saveConfig })");
    const scriptKey = codexPlusCurrentExtensionScriptKey(options);
    const id = `${scriptKey}:settingsPanel`;
    const instanceId = options.instanceId ? String(options.instanceId) : "";
    const owner = instanceId ? codexPlusRegistry.settingsPanels.get(id)?.instanceId : "";
    if (owner && owner !== instanceId) {
      console.info(`[codex-max] 拓展 ${scriptKey} 的设置面板每个拓展一个：已由实例 ${owner} 注册，实例 ${instanceId} 的 registerSettingsPanel 已忽略`);
      return () => {};
    }
    return registerCodexPlusExtension("settingsPanel", codexPlusRegistry.settingsPanels, id, instanceId ? { ...definition, instanceId } : definition, scriptKey);
  }
  function scanLightweight() {
    // 轻量扫描里的拓展步骤（轮次回退、滚动位置恢复……），同样经 ctx.onScan 登记。
    runCodexPlusScanSteps("light");
    installStyle();
    installCodexServiceTierDispatcherPatch();
    installCodexAppServerClientPrototypePatch();
    // 拓展注册的图标栏入口也在这里补（见 installCodexPlusNavigationEntries）。
    installCodexPlusNavigationEntries();
    // 输入区 footer 会随会话切换、首页与对话页切换而重建，拓展的输入区按钮每轮补一次（按指纹幂等）。
    refreshCodexPlusComposerActions();
    // 消息插槽与侧边面板：消息、顶栏都会重建，按指纹幂等补齐；对话内容变化由插槽自己的观察器跟。
    refreshCodexPlusMessageSlots();
    refreshCodexPlusSidePanels();
    scheduleCodexPlusUiSlotsRefresh();
    installCodexPlusPageNavigationCloseHandler();
    scheduleBackendHeartbeat();
  }

  function isMainRateLimitQueryKey(queryKey) {
    return Array.isArray(queryKey)
      && queryKey[0] === "rate-limit-status"
      && queryKey[1] !== "image-generation";
  }

  function looksLikeQueryClient(value) {
    return !!value
      && typeof value.getQueryCache === "function"
      && typeof value.setQueryData === "function";
  }

  // 供原生连接、会话和拓展共用，按需查找。
  function queryClientFromFiber(fiber) {
    const seen = new Set();
    const stack = [fiber];
    let visited = 0;
    while (stack.length && visited < 8000) {
      const node = stack.pop();
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      visited += 1;
      const props = node.memoizedProps || node.pendingProps;
      if (looksLikeQueryClient(props?.client)) return props.client;
      if (looksLikeQueryClient(props?.value)) return props.value;
      if (looksLikeQueryClient(node.stateNode)) return node.stateNode;
      const state = node.memoizedState;
      if (state && typeof state === "object" && looksLikeQueryClient(state.memoizedState)) return state.memoizedState;
      if (node.child) stack.push(node.child);
      if (node.sibling) stack.push(node.sibling);
    }
    return null;
  }

  let cachedCodexQueryClient = null;

  function findCodexQueryClient() {
    const explicit = window.__REACT_QUERY_CLIENT__ || window.__codexQueryClient;
    if (looksLikeQueryClient(explicit)) return explicit;
    if (looksLikeQueryClient(cachedCodexQueryClient)) return cachedCodexQueryClient;
    const roots = [document.getElementById?.("root"), document.body, document.documentElement].filter(Boolean);
    for (const root of roots) {
      let key = "";
      try {
        key = Object.keys(root).find((name) => name.startsWith("__reactContainer$") || name.startsWith("__reactFiber$")) || "";
      } catch {
        key = "";
      }
      if (!key) continue;
      let fiber = root[key];
      if (fiber?.stateNode?.current) fiber = fiber.stateNode.current;
      const client = queryClientFromFiber(fiber);
      if (client) {
        cachedCodexQueryClient = client;
        return client;
      }
    }
    return null;
  }

  function mainRateLimitQueries(client) {
    const cache = client.getQueryCache?.();
    if (cache && typeof cache.findAll === "function") {
      return cache.findAll({ queryKey: ["rate-limit-status"] }).filter((query) => isMainRateLimitQueryKey(query?.queryKey));
    }
    if (typeof client.getQueriesData === "function") {
      return client.getQueriesData({ queryKey: ["rate-limit-status"] })
        .filter(([queryKey]) => isMainRateLimitQueryKey(queryKey))
        .map(([queryKey, data]) => ({ queryKey, state: { data } }));
    }
    return [];
  }

  // 供应商功能已下线。老页面可能仍持有以前的观察器、缓存包装和用量快照。
  // 新页面不安装任何用量钩子，也不为此扫描 React 树。
  window.__codexPlusOfficialUsageWindowCleanup?.();
  window.__codexPlusOfficialUsageWindowCleanup = null;
  const legacyUsage = window.__codexPlusOfficialUsageRuntime;
  if (legacyUsage) legacyUsage.rewrite = (value) => value;
  window.__codexPlusComposerReadiness?.tick(null, false);

  function syncOfficialUsagePolicy() {
    if (!legacyUsage?.rawPayloads || window.__codexPlusOfficialUsageRuntime !== legacyUsage) return;
    const client = findCodexQueryClient();
    if (!client) return;
    // 只还原旧版本确实改写过、且仍在缓存中的对象，不触碰后续的真实响应。
    for (const query of mainRateLimitQueries(client)) {
      const raw = legacyUsage.rawPayloads.get(query.state?.data);
      if (raw) client.setQueryData(query.queryKey, raw);
    }
    delete window.__codexPlusOfficialUsageRuntime;
  }

  function scanDeferred() {
    // 内置拓展登记的扫描步骤（桌宠与大肥鱼、梦皮、侧聊保存……）：拓展卸下时步骤跟着撤掉，不再由扫描循环直接点名调用。
    // 内置和独立拓展都经 ctx.onScan 登记扫描步骤。
    runCodexPlusScanSteps();
    // 会话行的操作按钮组、归档页的行按钮是删除、导出与第三方拓展 rowAction 共用的宿主，留在内核里扫描。
    const layouts = [];
    for (const row of sessionRows()) tryAttachButton(row, layouts);
    syncActionGroupLayouts(layouts);
    filterDeletedSessionRows();
    updateDeleteButtonOffsets();
    archivedPageRows().forEach(attachArchivedPageDeleteButton);
    removeLegacyCodexServiceTierBadges();
    ensureCodexAppServerRuntimeInstalls();
  }

  /**
   * 扫描步骤登记处：登记号 → { step, phase, owner }。拓展经公开的 ctx.onScan 登记（内置拓展也一样），卸下时撤销；
   * owner 是登记它的拓展（scriptKey，如 installed:session-delete），runCodexPlusScanStep 按 owner 点名跑。
   */
  function codexPlusScanSteps() {
    globalThis.__codexPlusScanSteps ??= new Map();
    return globalThis.__codexPlusScanSteps;
  }

  /** phase：deferred（默认，跟着完整扫描）或 light（跟着轻量扫描）。返回撤销函数。 */
  function registerCodexPlusScanStep(owner, step, phase = "deferred") {
    const steps = codexPlusScanSteps();
    globalThis.__codexPlusScanStepSeq = (globalThis.__codexPlusScanStepSeq || 0) + 1;
    const id = `${owner}#${globalThis.__codexPlusScanStepSeq}`;
    const entry = { step, phase: phase === "light" ? "light" : "deferred", owner: String(owner) };
    steps.set(id, entry);
    return () => {
      if (steps.get(id) === entry) steps.delete(id);
    };
  }

  function runCodexPlusScanSteps(phase = "deferred") {
    for (const entry of [...codexPlusScanSteps().values()]) if (entry.phase === phase) runScanStep(entry.step);
  }

  /** 只跑某个拓展登记的步骤（它没装上时什么也不做）。 */
  function runCodexPlusScanStep(owner) {
    for (const entry of [...codexPlusScanSteps().values()]) if (entry.owner === owner) runScanStep(entry.step);
  }

  function runScanStep(step) {
    try {
      step();
    } catch (error) {
      window.__codexSessionDeleteScanFailures = window.__codexSessionDeleteScanFailures || [];
      window.__codexSessionDeleteScanFailures.push(String(error?.stack || error));
    }
  }

  function scan() {
    pruneSessionMoreMenus();
    if (document.hidden) {
      window.__codexSessionDeleteScanPending = true;
      return;
    }
    runScanStep(scanLightweight);
    scheduleDeferredScan();
  }
  /**
   * 宿主平台能力，不是可停用的拓展：页面启动时挂一个内部实例（host:session-title），只用公开的 ctx 接口。
   * 同页重复注入时先卸下上一份；旧版注入留下的内置拓展实例也一并卸下，免得和独立包重复运行。
   */
  function startCodexPlusSessionTitleService() {
    for (const handle of [window.__codexPlusSessionTitleService, ...(window.__codexPlusBuiltinExtensionHandles?.values?.() || [])]) {
      try { handle?.dispose(); } catch {}
    }
    window.__codexPlusBuiltinExtensionHandles = null;
    window.__codexPlusSessionTitleService = codexPlusCreateExtension(
      { id: "host:session-title", apply: codexPlusSessionTitleExtension },
      { scriptKey: "host:session-title" },
    );
  }

  /**
   * 会话标题中间件：会话第一轮结束后，若有拓展挂了 `session/title` 中间件，
   * 以 { sessionId, title, firstMessage, lastMessage } 跑一遍链，结果的 title 与原标题不同就改名。
   * 每个会话只处理一次（本页面生命周期内）；没有中间件时什么也不做，也不启动会话观察。
   */
  function codexPlusSessionTitleExtension(ctx) {
    const handled = new Set();
    const firstMessages = new Map();
    let watching = null;
    const sync = () => {
      const wanted = codexPlusExtensionInterceptors.has("session/title");
      if (wanted && !watching) {
        watching = ctx.on("session/event", (event, { sessionId }) => {
          if (event?.type === "user/message" && !firstMessages.has(sessionId)) firstMessages.set(sessionId, String(event.data?.text ?? ""));
          if (event?.type !== "turn/complete" || handled.has(sessionId)) return;
          handled.add(sessionId);
          void codexPlusRunSessionTitle(sessionId, firstMessages.get(sessionId) ?? "", String(event.data?.lastMessage ?? ""));
        });
      } else if (!wanted && watching) {
        watching();
        watching = null;
      }
    };
    ctx.on("extensions/changed", sync);
    ctx.setTimeout(sync, 0);
  }

  async function codexPlusRunSessionTitle(sessionId, firstMessage, lastMessage) {
    const query = codexPlusServices.get("sessionQuery")?.value;
    const sessions = codexPlusServices.get("sessions")?.value;
    if (!query || !sessions) return;
    try {
      const title = String((await query.readTitle(sessionId)) ?? "");
      const result = await Promise.race([
        Promise.resolve(codexPlusRunWaterfall("session/title", { sessionId, title, firstMessage, lastMessage })),
        new Promise((resolve) => setTimeout(() => resolve(null), 30000)),
      ]);
      const next = String(result?.title ?? "").trim();
      if (next && next !== title) await sessions.rename(sessionId, next.slice(0, 120));
    } catch (error) {
      codexPlusMarkExtensionFailure("host:session-title", String(error?.stack || error?.message || error));
    }
  }
  window.__codexPlusScanScheduleCleanup?.();
  clearTimeout(window.__codexSessionDeleteScanTimer);
  cancelAnimationFrame(window.__codexSessionDeleteDeferredRaf);
  window.__codexSessionDeleteScanTimer = null;
  window.__codexSessionDeleteDeferredRaf = 0;
  window.__codexSessionDeleteScanPending = false;
  window.__codexSessionDeleteDeferredPending = false;

  /**
   * 这个节点是不是 codex-max 自己（或拓展）的 UI。
   *
   * 内置选择器写在这里；拓展通过注册中心登记的选择器走 isCodexPlusExtensionNode，
   * 那边已把选择器合并成一个串并在 Set 变化时重建缓存，所以这里每次调用只多一次
   * closest()，不会因为拓展数量增长而线性变慢。
   */
  function isExtensionUiNode(node) {
    if (!node?.closest) return false;
    if (node.closest(`[data-codex-plus-ext], .codex-delete-toast, .codex-delete-confirm-overlay, .codex-plus-modal-overlay, .${codexPlusPageClass}, #${codexPlusSidebarNavId}, #${codexPlusRailNavId}, #${codexPlusRailNavId} > button, .${codexServiceTierBadgeClass}, .${sessionShareButtonClass}, #codex-plus-menu`)) {
      return true;
    }
    return isCodexPlusExtensionNode(node);
  }

  function scanRelevantSelector() {
    return [
      selectors.sidebarThread,
      '[data-app-action-sidebar-section-heading="Chats"]',
      '[data-app-action-sidebar-section-heading="Projects"]',
      '[data-codex-archive-page-row="true"]',
      "[data-codex-archive-delete-all]",
      '[data-message-author-role]',
      '[data-testid="conversation-turn"]',
      '[data-tab-id^="sidechat:"]',
      '[class*="user-message"]',
      '[class*="UserMessage"]',
      ".composer-footer",
      "[data-codex-composer-root]",
      "[data-composer-footer-responsive]",
      // 透明标题栏的文本频繁变化，只在标题栏或导航按钮挂载时补扫。
      selectors.legacyAppHeader,
      selectors.archiveNav,
      selectors.pluginNavButton,
      'aside.app-shell-left-panel nav:not([data-app-navigation-rail])',
      'nav[data-app-navigation-rail]',
      // 审批卡片出现时补上拓展的 approval 插槽。
      "[data-codex-approval-surface]",
      // Codex 设置页导航出现时补上 settings.nav 插槽。
      "[data-settings-panel-slug]",
      // 右侧新标签页出现时补上并排的「插件」原生卡片。
      "[data-new-tab-scroll-root]",
    ].join(", ");
  }

  function nodeSelfOrAncestorMatchesScanRelevance(node) {
    if (node.nodeType !== 1) return false;
    if (isExtensionUiNode(node)) return false;
    const relevantSelector = scanRelevantSelector();
    return !!node.closest?.(relevantSelector) ||
      nodeOrAncestorLooksLikeCodexUserBubble(node);
  }

  function isScanRelevantNode(node) {
    if (node.nodeType !== 1) return false;
    if (isExtensionUiNode(node)) return false;
    const titlebar = "[data-app-shell-titlebar], [data-app-shell-titlebar] button";
    return nodeSelfOrAncestorMatchesScanRelevance(node) || !!node.matches?.(titlebar)
      || !!node.querySelector?.(`${scanRelevantSelector()}, ${titlebar}`) || nodeLooksLikeCodexUserBubble(node);
  }

  function isChatContentMutation(mutation) {
    const target = mutation.target;
    if (!target?.closest?.('[data-message-author-role], [data-testid="conversation-turn"], main .prose')) return false;
    return !Array.from(mutation.addedNodes).some((node) => node.nodeType === 1 && isScanRelevantNode(node)) &&
      !Array.from(mutation.removedNodes).some((node) => node.nodeType === 1 && isScanRelevantNode(node));
  }

  function isVirtualizedTurnMutation({ type, target, addedNodes, removedNodes, attributeName }) {
    if (!target.closest?.(".thread-scroll-container")) return false;
    const turn = "[data-measured-turn], [data-virtualized-turn], [data-turn-key]";
    const withinTurn = target.closest(turn);
    if (type !== "childList") return !!withinTurn && attributeName !== "data-above-composer-conversation-id";
    const nodes = [...addedNodes, ...removedNodes].filter((node) => node.nodeType === 1);
    if (!withinTurn && (!nodes.length || !nodes.every((node) => node.matches(turn)))) return false;
    // 审批与嵌入式输入区仍可能需要全局注册的动作。
    const controls = "[data-codex-approval-surface], .composer-footer, [data-codex-composer-root], [data-composer-footer-responsive], [data-above-composer-conversation-id]";
    return !target.closest(controls) && !nodes.some((node) => node.matches(controls) || node.querySelector(controls));
  }

  function shouldScheduleScan(mutations) {
    if (!mutations) return true;
    return mutations.some((mutation) => {
      // 标签页与新对话切换靠改外层容器的 style（display:none）显隐：只放行包裹了输入区的祖先容器，
      // 忽略滚动虚拟化、提示框定位与输入区内层的普通样式动画，避免无关扫描。
      if (mutation.type === "attributes" && mutation.attributeName === "style") {
        const target = mutation.target;
        return !!target && target.nodeType === 1 && !isExtensionUiNode(target)
          && (!!target.matches?.("[data-codex-composer-root]") || !!target.querySelector?.("[data-codex-composer-root]"));
      }
      // 挂卸原生回合和展开其输出不需要再扫侧栏；消息插槽有自己的对话区观察器。
      if (isVirtualizedTurnMutation(mutation)) return false;
      if (isChatContentMutation(mutation)) return false;
      const target = mutation.target;
      if (isExtensionUiNode(target)) return false;
      const changedNodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
      const changedElements = changedNodes.filter((node) => node.nodeType === 1);
      // 我们自己插入的节点挂在 Codex 的容器里，而容器本身是 scan-relevant，
      // 于是「写入 → 观察到自己的写入 → 200ms 后再 scan → 再写入」形成自喂循环，
      // 空闲时也每秒全量扫描五次，macOS 上足以吃满一个核（issue #1960）。
      // 一次变更如果只动了我们自己的 UI，就不该再排一次 scan。
      if (changedElements.length && changedElements.every(isExtensionUiNode)) {
        // 原生侧栏有时只移除拓展行。仅在入口仍注册且确实缺失时补扫，忽略移动、替换和注销。
        if (!target?.isConnected) return false;
        for (const node of mutation.removedNodes) {
          if (node.nodeType !== 1 || node.isConnected) continue;
          const entryId = node.getAttribute?.(codexPlusExtensionRailAttribute);
          if (entryId && codexPlusRegistry.navEntries.has(entryId) && !document.getElementById(node.id)) return true;
        }
        return false;
      }
      if (target?.nodeType === 1 && nodeSelfOrAncestorMatchesScanRelevance(target)) return true;
      return changedElements.some((node) => isScanRelevantNode(node));
    });
  }

  function runScheduledScan() {
    clearTimeout(window.__codexSessionDeleteScanTimer);
    window.__codexSessionDeleteScanTimer = null;
    if (document.hidden) {
      window.__codexSessionDeleteScanPending = true;
      return;
    }
    window.__codexSessionDeleteScanPending = false;
    scan();
  }

  function scheduleDeferredScan() {
    window.__codexSessionDeleteDeferredPending = true;
    if (document.hidden || window.__codexSessionDeleteDeferredRaf) return;
    window.__codexSessionDeleteDeferredRaf = requestAnimationFrame(() => {
      window.__codexSessionDeleteDeferredRaf = 0;
      if (document.hidden) return;
      window.__codexSessionDeleteDeferredPending = false;
      runScanStep(scanDeferred);
    });
  }

  // 新行先分帧补按钮，保留常规扫描处理旧行复用和拓展变更。
  const pendingSessionRows = new Set();
  let sessionRowsFrame = 0;

  function flushAddedSessionRows() {
    sessionRowsFrame = 0;
    if (document.hidden || !codexPlusInjectionStillCurrent()) {
      pendingSessionRows.clear();
      return;
    }
    const layouts = [];
    let remaining = 24; // 约一屏，避免长列表在同一帧内挂载全部按钮。
    for (const row of pendingSessionRows) {
      pendingSessionRows.delete(row);
      if (!row.isConnected || !row.matches(selectors.sidebarThread)) continue;
      tryAttachButton(row, layouts);
      if (--remaining === 0) break;
    }
    if (pendingSessionRows.size) sessionRowsFrame = requestAnimationFrame(flushAddedSessionRows);
    if (layouts.length) runScanStep(() => syncActionGroupLayouts(layouts));
  }

  function scheduleAddedSessionRows(mutations) {
    if (document.hidden || !codexPlusRegistry.rowActions.size || codexPlusBackendSettings.enhancementsEnabled === false) return;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1 || !node.isConnected || node.closest("[data-codex-plus-ext], .thread-scroll-container")) continue;
        if (node.matches(selectors.sidebarThread)) pendingSessionRows.add(node);
        else node.querySelectorAll(selectors.sidebarThread).forEach((row) => pendingSessionRows.add(row));
      }
    }
    if (pendingSessionRows.size && !sessionRowsFrame) sessionRowsFrame = requestAnimationFrame(flushAddedSessionRows);
  }

  function scheduleScan(mutations) {
    // 隐藏页面和已排队的扫描也要回收已脱离的菜单、插槽，不能等下次可见扫描。
    const sessionActionsNeedScan = pruneRemovedSessionActions(mutations);
    const slotsNeedScan = pruneRemovedCodexPlusUiSlots(mutations);
    if (!document.hidden && slotsNeedScan && typeof scheduleCodexPlusUiSlotsRefresh === "function") {
      scheduleCodexPlusUiSlotsRefresh();
    }
    window.__codexSessionDeleteLastMutations = mutations;
    if (window.__codexSessionDeleteScanPending) return;
    // 原生页面可能只移除带归属标记的按钮组或插槽；宿主仍在时需要补回。
    if (!sessionActionsNeedScan && !slotsNeedScan && !shouldScheduleScan(mutations)) return;
    window.__codexSessionDeleteScanPending = true;
    if (document.hidden) return;
    window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, 200);
  }

  const onScanVisibilityChange = () => {
    if (document.hidden) {
      clearTimeout(window.__codexSessionDeleteScanTimer);
      cancelAnimationFrame(sessionRowsFrame);
      sessionRowsFrame = 0;
      pendingSessionRows.clear();
      window.__codexSessionDeleteScanTimer = null;
      cancelAnimationFrame(window.__codexSessionDeleteDeferredRaf);
      window.__codexSessionDeleteDeferredRaf = 0;
      return;
    }
    // Hidden mutations describe one current DOM, not a history to replay.
    if (window.__codexSessionDeleteScanPending) {
      clearTimeout(window.__codexSessionDeleteScanTimer);
      window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, 0);
    } else if (window.__codexSessionDeleteDeferredPending) scheduleDeferredScan();
  };
  document.addEventListener("visibilitychange", onScanVisibilityChange);
  window.__codexPlusScanScheduleCleanup = () => {
    document.removeEventListener("visibilitychange", onScanVisibilityChange);
    cancelAnimationFrame(sessionRowsFrame);
    pendingSessionRows.clear();
    clearTimeout(window.__codexSessionDeleteScanTimer);
    cancelAnimationFrame(window.__codexSessionDeleteDeferredRaf);
    window.__codexSessionDeleteScanPending = false;
    window.__codexSessionDeleteDeferredPending = false;
  };

  /**
   * 侧边栏入口的启动补扫。
   *
   * 注入永远早于 Codex 把左侧面板渲染出来：注入那一刻 readyState 已是 complete，
   * 但 aside.app-shell-left-panel 还不存在（实测 anyNav: 0），所以首次 scan 里的
   * installCodexPlusSidebarNavigation 必然走 `if (!navigation) return`。
   *
   * 之后全靠 MutationObserver 观察到侧边栏挂载再补一次，实测要 2.6~3.1 秒。
   * 但那把入口的出现押在了单次 DOM 变更上——那次变更若被 shouldScheduleScan
   * 过滤掉，就没有下一次触发，入口会一直缺失到用户手动操作产生新的变更为止。
   *
   * 这里加一个不依赖 DOM 事件的有界重试作为兜底：插上就停，超时就放弃，
   * 不留常驻定时器，也不影响 observer 那条正常路径。
   */
  function scheduleSidebarNavStartupRetry() {
    clearInterval(window.__codexPlusSidebarNavRetryTimer);
    let attempts = 0;
    window.__codexPlusSidebarNavRetryTimer = setInterval(() => {
      attempts += 1;
      const installed = document.getElementById(codexPlusSidebarNavId)
        || document.getElementById(codexPlusRailNavId);
      if (installed || attempts > 20) {
        clearInterval(window.__codexPlusSidebarNavRetryTimer);
        window.__codexPlusSidebarNavRetryTimer = null;
        return;
      }
      try {
        installCodexPlusNavigationEntries();
      } catch {}
    }, 300);
  }

  void loadBackendSettingsForStartup();
  scan();
  syncOfficialUsagePolicy();
  scheduleSidebarNavStartupRetry();
  window.removeEventListener("resize", window.__codexPlusResizeHandler);
  let codexPlusResizeRafId = 0;
  window.__codexPlusResizeHandler = () => {
    cancelAnimationFrame(codexPlusResizeRafId);
    codexPlusResizeRafId = requestAnimationFrame(() => {
      syncActionGroupsLayout(true);
    });
  };
  window.addEventListener("resize", window.__codexPlusResizeHandler);
  window.__codexSessionDeleteObserver?.disconnect();
  window.__codexSessionDeleteObserver = new MutationObserver((mutations) => {
    // 先同步藏起已删会话的重建行（首帧前生效，#2791），并同步补齐输入区插槽，再按原规则排扫描。
    runScanStep(() => hideDeletedSessionRowsInMutations(mutations));
    runScanStep(() => scheduleAddedSessionRows(mutations));
    runScanStep(() => syncComposerUiSlotsInMutations(mutations));
    for (const listener of codexPlusMutationListeners) runScanStep(() => listener(mutations));
    // 自己的页面被直接摘掉时不会触发扫描。等同一批搬移、换页完成后再收尾，
    // 避免留下隐藏原生会话的标记，也不能误关刚打开的新页面。
    const page = window.__codexPlusPageLayoutTargets?.overlay;
    if (page && !page.isConnected && !document.querySelector(`.${codexPlusPageClass}`)) {
      runScanStep(closeCodexPlusPage);
    }
    scheduleScan(mutations);
  });
  window.__codexSessionDeleteObserver.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    // Codex may promote a newly-created row from a temporary client ID to its
    // persisted UUID without replacing the DOM node. Re-scan those rows so the
    // action button and its delete reference are rebuilt from the canonical ID.
    attributes: true,
    attributeFilter: ["data-app-action-sidebar-thread-id", "data-app-action-sidebar-thread-host-id", "data-sidebar-archive-thread-id", "href", "data-above-composer-conversation-id", "style"],
  });
  // 会话复制 / 自动命名两项已下线；同页重复注入时摘掉旧脚本留下的触发器监听。
  document.removeEventListener("pointerdown", window.__codexSessionActionTriggerHandler, true);
  document.removeEventListener("click", window.__codexSessionActionTriggerClickHandler, true);
  window.__codexSessionActionTriggerHandler = null;
  window.__codexSessionActionTriggerClickHandler = null;
  // 对外接口层在此刻挂载：此时所有分片都已执行完毕，闭包里的函数全部就绪。
  // 放在 99-tail 收尾之前，确保 IIFE 结束前 window.codexPlus 已经可用——
  // 用户脚本的注入晚于本脚本，不会撞上这个时间点。
  installCodexPlusBuiltinServices();
  window.codexPlus = buildCodexPlusExtensionApi();
  window.dispatchEvent(new Event("codex-plus-extension-api-ready"));
  // 同页重复注入：已经在跑的用户脚本还挂在上一代内核上，请求一次重载把它们搬过来（只在不会整页刷新时才做，
  // 见 91-extension-runtime.js 的 codexPlusRehomeUserScriptsAfterReinjection）。请求是异步发的，这里不等。
  codexPlusRehomeUserScriptsAfterReinjection();
  startCodexPlusSessionTitleService();
})();

// === 粘贴修复 (codex-max 页面增强) ===

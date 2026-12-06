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

  function codexPlusStatsigClients() {
    const root = window.__STATSIG__ || globalThis.__STATSIG__;
    if (!root || typeof root !== "object") return [];
    const clients = [root.firstInstance, typeof root.instance === "function" ? root.instance() : null];
    if (root.instances && typeof root.instances === "object") clients.push(...Object.values(root.instances));
    return clients.filter((client, index, array) => client && typeof client === "object" && array.indexOf(client) === index);
  }

  /**
   * User-triggered Statsig refresh. SDK versions expose different refresh
   * methods, so only invoke methods proven to exist on the live client and
   * report unsupported when none is available.
   */
  window.__codexPlusRefreshStatsigUiConfig = async () => {
    const clients = codexPlusStatsigClients();
    const methods = [];
    const errors = [];
    for (const client of clients) {
      try {
        if (typeof client.updateUserAsync === "function") {
          const user = typeof client.getUser === "function" ? client.getUser() : client.user;
          await client.updateUserAsync(user);
          methods.push("updateUserAsync");
        } else if (typeof client.initializeAsync === "function") {
          await client.initializeAsync();
          methods.push("initializeAsync");
        } else if (typeof client.fetchValues === "function") {
          await client.fetchValues();
          methods.push("fetchValues");
        }
      } catch (error) {
        errors.push(String(error?.message || error));
      }
    }
    const current = clients[0];
    let enableI18n = null;
    try {
      const layer = typeof current?.getLayer === "function" ? current.getLayer("72216192") : null;
      if (layer && typeof layer.get === "function") enableI18n = layer.get("enable_i18n", null);
      if (enableI18n === null && typeof current?.getDynamicConfig === "function") {
        enableI18n = current.getDynamicConfig("72216192", { disableExposureLog: true })?.get?.("enable_i18n", null) ?? null;
      }
    } catch (error) {
      errors.push(String(error?.message || error));
    }
    const result = {
      status: methods.length ? (errors.length ? "partial" : "ok") : "unsupported",
      methods: Array.from(new Set(methods)),
      clientCount: clients.length,
      enable_i18n: typeof enableI18n === "boolean" ? enableI18n : null,
      errors,
    };
    window.dispatchEvent(new CustomEvent("codex-plus-statsig-refreshed", { detail: result }));
    return result;
  };

  const helperBase = window.__CODEX_SESSION_DELETE_HELPER__ || "http://127.0.0.1:57321";
  const buttonClass = "codex-delete-button";
  const exportButtonClass = "codex-export-button";
  const actionButtonClass = "codex-session-action-button";
  const actionGroupClass = "codex-session-actions";
  const moreButtonClass = "codex-session-more-button";
  const moreMenuClass = "codex-session-more-menu";
  const actionTooltipClass = "codex-session-action-tooltip";
  const threadIdBadgeClass = "codex-thread-id-badge";
  const conversationViewMinWidth = 320;
  const conversationViewMaxAllowedWidth = 4000;
  const conversationViewDefaultWidth = 900;
  const conversationViewLegacyWidthKey = "codexPlus.threadCenter.maxWidth";
  // 模型容量错误自动重试的次数上下限。放在 prelude 是因为默认设置
  // （10-style.js 的 defaultCodexPlusSettings）和运行逻辑（81-capacity-auto-retry.js）
  // 都要用，而后者的 const 在 IIFE 里初始化得更晚。
  const capacityAutoRetryDefaultMaxAttempts = 15;
  const capacityAutoRetryMaxAttemptsCeiling = 200;
  // 默认 0 秒 = 上一轮失败后立刻重试（与手动点击的手感一致），
  // 运行逻辑里另有 1 秒地板值防热循环。
  const capacityAutoRetryDefaultIntervalSeconds = 0;
  const capacityAutoRetryIntervalCeilingSeconds = 600;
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
  // 三个入口分别挂进去：Codex++ 主页、「拓展」（原用户脚本）和「推荐内容」。
  // 三者各自是一个独立页面，不再作为弹窗里的二级 tab。
  const codexPlusRailNavId = "codex-plus-rail-nav";
  const codexPlusRailExtensionsId = "codex-plus-rail-extensions";
  const codexPlusRailSponsorId = "codex-plus-rail-sponsor";
  // 「供应商」：在 Codex 里直接增删改切 Codex 的供应商（43-provider-page.js）。
  const codexPlusRailProviderId = "codex-plus-rail-provider";
  // 「远程控制」：在 Codex 里开关远程控制、给手机配对、管理设备（45-remote-control-page.js）。
  const codexPlusRailRemoteId = "codex-plus-rail-remote";
  // 「微信连接」：在 Codex 里扫码登录、启停微信连接、改常用设置（45-weixin-connect-page.js）。
  const codexPlusRailWeixinId = "codex-plus-rail-weixin";
  // 「任务面板」：记下要做什么、看清每件事到了哪一步（47-task-board-page.js）。
  const codexPlusRailTasksId = "codex-plus-rail-tasks";
  const codexPlusRailPluginMarketId = "codex-plus-rail-plugin-market";
  const codexPlusSidebarPluginMarketId = "codex-plus-sidebar-plugin-market";
  const codexPlusRailSelector = "nav[data-app-navigation-rail]";
  const codexPlusRailDestinationSelector = "[data-sidebar-destination]";
  const codexPlusExtensionsTab = "extensions";
  const codexPlusSponsorTab = "sponsor";
  const codexPlusProviderTab = "provider";
  const codexPlusRemoteControlTab = "remote-control";
  const codexPlusWeixinConnectTab = "weixin-connect";
  const codexPlusTaskBoardTab = "task-board";
  // Codex 的界面缩放是给内层布局节点设 CSS zoom，不是改 documentElement。
  // 我们的 overlay 挂在 body 下、落在那棵缩放子树之外，只能自己读这个变量跟随。
  const codexPlusWindowZoomVar = "--codex-window-zoom";
  const codexDeleteVersion = "7";
  const codexExportVersion = "1";
  const codexActionGroupVersion = "8";
  const codexArchiveRowActionsVersion = "1";
  const codexArchiveDeleteAllVersion = "2";
  const codexConversationViewVersion = "1";
  const codexThreadScrollVersion = "1";
  const codexThreadIdBadgeVersion = "1";
  const codexServiceTierBadgeClass = "codex-service-tier-badge";
  const codexServiceTierBadgeVersion = "3";
  let codexPlusVersion = window.__CODEX_PLUS_VERSION__ || "unknown";
  const codexPlusBuild = window.__CODEX_PLUS_BUILD__ || "unknown";
  const codexPlusSettingsKey = "codexPlusSettings";
  const codexThreadScrollKey = "codexThreadScroll";
  const codexServiceTierRequestOverrideVersion = "10";
  const codexAppServerModelRequestPatchVersion = "51";
  const codexAppServerClientCaptureMarker = "AppServerRequestClient is missing a message dispatcher";
  const codexAppServerClientCaptureAnchor = "async sendRequest(";
  const codexRemoteSessionRecoveryVersion = "8";
  const codexPluginMarketplaceUnlockVersion = "17";
  const codexThreadScrollMaxEntries = 120;
  const codexThreadScrollAnchorBlocks = "p, pre, li, h1, h2, h3, h4, h5, h6, table, blockquote";
  const codexThreadScrollSaveThrottleMs = 120;
  const codexThreadScrollRestoreWindowMs = 3200;
  const codexThreadScrollRestoreDelaysMs = [0, 80, 220, 500, 1000, 1800, 2800];
  const codexThreadScrollUserIntentWindowMs = 1200;
  const codexThreadScrollProgrammaticGuardVersion = "dispatcher:3";
  const codexThreadScrollRouteHooksVersion = "dispatcher:3";
  const codexThreadScrollListenerVersion = "6";
  const codexThreadScrollUserIntentVersion = "dispatcher:2";
  clearTimeout(window.__codexThreadScrollSaveTimer);
  window.__codexThreadScrollSaveTimer = null;
  (window.__codexThreadScrollRestoreTimers || []).forEach((timer) => clearTimeout(timer));
  window.__codexThreadScrollRestoreTimers = [];
  (window.__codexThreadScrollSyncTimers || []).forEach((timer) => clearTimeout(timer));
  window.__codexThreadScrollSyncTimers = [];
  window.__codexThreadScrollRestoreRevision = (window.__codexThreadScrollRestoreRevision || 0) + 1;

  window.__codexThreadScrollSyncRevision = (window.__codexThreadScrollSyncRevision || 0) + 1;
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
    appHeader: '[class*="ApplicationMenuTopBar"], .app-header-tint',
    archiveNav: 'button[aria-label="已归档对话"], button[aria-label="Archived conversations"]',
    disabledInstallButton: 'button:disabled, button[aria-disabled="true"], [role="button"][aria-disabled="true"], button[data-disabled], [role="button"][data-disabled], button.cursor-not-allowed, [role="button"].cursor-not-allowed, button.pointer-events-none, [role="button"].pointer-events-none',
    pluginNavButton: 'nav[role="navigation"] button.h-token-nav-row.w-full',
    pluginSvgPath: 'svg path[d^="M7.94562 14.0277"]',
    // 会话视图对齐的目标锚点。全部走 data-* / 结构性写法，不绑 Codex 的哈希类名，
    // 见 90-action-groups.js 的候选链说明（issue #2258）。
    conversationViewScrollContainer: ".thread-scroll-container",
    conversationViewContentAnchor: "[data-thread-user-message-navigation-content]",
    conversationViewFooter: "[data-thread-scroll-footer]",
  };

  // #3036 / #3078：经 Codex++ 启动后新建对话报「Maximum call stack size exceeded」。页面里的异常不进日志，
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

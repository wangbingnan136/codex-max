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
  const codexPlusLogoDataUrl = "data:image/png;base64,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";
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

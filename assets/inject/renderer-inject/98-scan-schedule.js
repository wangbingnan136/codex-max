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

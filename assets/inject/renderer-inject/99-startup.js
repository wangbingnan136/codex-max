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

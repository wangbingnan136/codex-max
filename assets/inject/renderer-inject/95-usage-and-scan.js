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

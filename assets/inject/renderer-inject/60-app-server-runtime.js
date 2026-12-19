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

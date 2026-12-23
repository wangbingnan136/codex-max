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

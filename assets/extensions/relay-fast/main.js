// 闪电加速拓展主入口：在输入框模型按钮旁提供闪电档位切换，在 RPC 层强制注入加速档位，
// 并在非 Pro100 / Pro200 套餐拒绝 Ultrafast 时自动降级为 Fast（priority）无缝重发。

const RELAY_FAST_STYLE_ID = "codex-plus-ext-relay-fast-style";
const RELAY_FAST_STORAGE_TIER = "desiredTier";
const RELAY_FAST_STORAGE_MANUAL = "manualOverride";
const RELAY_FAST_STORAGE_DOWNGRADED = "downgradedScopes";
const RELAY_FAST_STORAGE_VERIFIED = "verifiedScopes";
const RELAY_FAST_STORAGE_RELAY_STATE = "lastRelayState";

const RELAY_FAST_BOLT_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M9.4 1.3a.55.55 0 0 1 .52.68L8.88 6h4.07a.55.55 0 0 1 .43.89l-6.23 7.6a.55.55 0 0 1-.96-.47L7.22 9.8H3.15a.55.55 0 0 1-.43-.89l6.23-7.4a.55.55 0 0 1 .45-.21Z"/></svg>';

codexPlus.extension({
  inject: { sessions: { required: false } },
  apply(ctx) {
    let runtimeConfig = { ...(ctx.config || {}) };
    let catalogSnapshot = null;
    const cachedRelayState = ctx.storage.get(RELAY_FAST_STORAGE_RELAY_STATE, null);
    let backendStatus = cachedRelayState && typeof cachedRelayState === "object"
      ? { isRelay: Boolean(cachedRelayState.isRelay), modelProvider: String(cachedRelayState.modelProvider || ""), model: String(cachedRelayState.model || "") }
      : { isRelay: false, modelProvider: "", model: "" };
    const threadModels = new Map();
    const injectedThreads = new Set();
    let pendingProbe = null;

    let desiredTier = relayFastNormalizeTier(
      ctx.storage.get(RELAY_FAST_STORAGE_MANUAL, false)
        ? ctx.storage.get(RELAY_FAST_STORAGE_TIER, runtimeConfig.defaultTier)
        : runtimeConfig.defaultTier,
      "ultrafast",
    );
    let downgradedScopes = pruneExpiredDowngrades(ctx.storage.get(RELAY_FAST_STORAGE_DOWNGRADED, {}));
    const verifiedScopes = new Set(
      Array.isArray(ctx.storage.get(RELAY_FAST_STORAGE_VERIFIED, []))
        ? ctx.storage.get(RELAY_FAST_STORAGE_VERIFIED, [])
        : [],
    );

    function pruneExpiredDowngrades(raw) {
      const next = {};
      if (!raw || typeof raw !== "object") return next;
      const now = Date.now();
      for (const [key, at] of Object.entries(raw)) {
        if (relayFastIsScopeDowngraded(raw, key, now)) next[key] = Number(at);
      }
      return next;
    }

    function saveDowngradedScopes() {
      downgradedScopes = pruneExpiredDowngrades(downgradedScopes);
      ctx.storage.set(RELAY_FAST_STORAGE_DOWNGRADED, downgradedScopes);
    }

    function markScopeVerified(scopeKey) {
      if (!scopeKey || verifiedScopes.has(scopeKey)) return;
      verifiedScopes.add(scopeKey);
      ctx.storage.set(RELAY_FAST_STORAGE_VERIFIED, [...verifiedScopes].slice(-64));
    }

    function bareSessionId(rawId) {
      return String(rawId || "").trim().replace(/^local:/i, "");
    }

    function currentProviderName() {
      return String(
        backendStatus?.modelProvider ||
          catalogSnapshot?.model_provider ||
          catalogSnapshot?.provider_name ||
          "",
      ).trim();
    }

    function isRelayActive() {
      if (backendStatus?.isRelay) return true;
      return relayFastIsRelayProvider(catalogSnapshot?.model_provider);
    }

    function modelFromTurnParams(params, threadId = "") {
      const direct = String(params?.collaborationMode?.settings?.model || params?.model || "").trim();
      if (direct) return direct;
      if (threadId && threadModels.has(threadId)) return threadModels.get(threadId);
      return String(backendStatus?.model || catalogSnapshot?.model || catalogSnapshot?.default_model || "").trim();
    }

    function rememberThreadModel(threadId, model) {
      const id = bareSessionId(threadId);
      const name = String(model || "").trim();
      if (!id || !name) return;
      threadModels.set(id, name);
      while (threadModels.size > 64) {
        const oldest = threadModels.keys().next().value;
        if (oldest === undefined) break;
        threadModels.delete(oldest);
      }
    }

    ctx.effect(() => {
      let style = document.getElementById(RELAY_FAST_STYLE_ID);
      if (!style) {
        style = document.createElement("style");
        style.id = RELAY_FAST_STYLE_ID;
        style.setAttribute("data-codex-plus-ext", "relay-fast");
        document.head.appendChild(style);
      }
      style.textContent = `
        .codex-plus-relay-fast-btn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          height: 26px;
          padding: 0 8px;
          border-radius: 999px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--color-token-text-secondary, currentColor);
          font-size: 12px;
          font-weight: 550;
          line-height: 1;
          cursor: pointer;
          user-select: none;
          transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease, opacity 120ms ease;
        }
        .codex-plus-relay-fast-btn:hover {
          background: var(--color-token-list-hover-background, color-mix(in srgb, currentColor 10%, transparent));
        }
        .codex-plus-relay-fast-btn[data-tier="off"] {
          opacity: 0.58;
        }
        .codex-plus-relay-fast-btn[data-tier="fast"] {
          color: #d97706;
          background: color-mix(in srgb, #f59e0b 14%, transparent);
          border-color: color-mix(in srgb, #f59e0b 30%, transparent);
        }
        .codex-plus-relay-fast-btn[data-tier="ultrafast"] {
          color: #ea580c;
          background: linear-gradient(135deg, color-mix(in srgb, #f59e0b 20%, transparent), color-mix(in srgb, #ef4444 16%, transparent));
          border-color: color-mix(in srgb, #f97316 36%, transparent);
        }
        .codex-plus-relay-fast-bolts {
          display: inline-flex;
          align-items: center;
        }
        .codex-plus-relay-fast-bolts svg + svg {
          margin-left: -4px;
        }
        .codex-plus-relay-fast-sub {
          font-size: 10px;
          opacity: 0.85;
          font-weight: 500;
        }
      `;
      return () => style?.remove();
    });

    const slotHandle = ctx.registerSlot({
      slot: "composer.model",
      order: 5,
      render({ container }) {
        container.textContent = "";
        if (!isRelayActive()) return;

        const row = container.parentElement?.closest?.("div.flex") || container.parentElement;
        const modelBtn = row?.querySelector?.('[data-composer-navigation-target="reasoning"]');
        const activeThreadId = bareSessionId(ctx.currentSessionId());
        const rawButtonLabel = modelBtn?.textContent || modelBtn?.getAttribute?.("aria-label") || "";
        const uiModel = relayFastResolveUiModel({
          buttonText: rawButtonLabel,
          threadModel: activeThreadId ? threadModels.get(activeThreadId) || "" : "",
          catalog: catalogSnapshot,
        });

        let buttonObserver = null;
        if (modelBtn && typeof MutationObserver === "function") {
          let lastText = rawButtonLabel;
          buttonObserver = new MutationObserver(() => {
            const nextText = modelBtn.textContent || modelBtn.getAttribute?.("aria-label") || "";
            if (nextText === lastText) return;
            lastText = nextText;
            slotHandle.refresh();
          });
          buttonObserver.observe(modelBtn, { characterData: true, childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label"] });
        }
        const cleanupObserver = () => buttonObserver?.disconnect();

        // 非目标模型（如 Claude / DeepSeek / Gemini）自动收起闪电开关，绝不误注入。
        if (uiModel && !relayFastMatchesModel(uiModel, runtimeConfig.modelPattern)) {
          return cleanupObserver;
        }

        const scopeKey = relayFastScopeKey(uiModel, currentProviderName());
        const { effectiveTier, downgraded } = relayFastResolveEffectiveTier({
          desiredTier,
          downgradedMap: downgradedScopes,
          scopeKey,
          autoDowngrade: runtimeConfig.autoDowngradeToFast !== false,
        });

        const button = document.createElement("button");
        button.type = "button";
        button.className = "codex-plus-relay-fast-btn";
        button.setAttribute("data-codex-plus-ext", "relay-fast");
        button.dataset.tier = effectiveTier;
        if (downgraded) button.dataset.downgraded = "true";

        const label =
          effectiveTier === "ultrafast" ? "Ultra" : effectiveTier === "fast" ? "Fast" : "";
        const title =
          effectiveTier === "ultrafast"
            ? `闪电加速：Ultrafast 极速模式（模型：${uiModel || "当前 GPT"}，点击切换为 Fast）`
            : effectiveTier === "fast" && downgraded
              ? `闪电加速：当前套餐不支持 Ultrafast，已自动降级为 Fast 优先加速（点击切换为固定 Fast / 关闭 / 重新探测 Ultrafast）`
              : effectiveTier === "fast"
                ? `闪电加速：Fast 优先模式（模型：${uiModel || "当前 GPT"}，点击关闭加速）`
                : `闪电加速：已关闭（点击开启 Ultrafast 极速模式）`;

        button.title = title;
        button.setAttribute("aria-label", title);
        button.setAttribute("aria-pressed", String(effectiveTier !== "off"));

        const bolts = document.createElement("span");
        bolts.className = "codex-plus-relay-fast-bolts";
        bolts.innerHTML = effectiveTier === "ultrafast" ? `${RELAY_FAST_BOLT_SVG}${RELAY_FAST_BOLT_SVG}` : RELAY_FAST_BOLT_SVG;
        button.appendChild(bolts);

        if (label) {
          const textNode = document.createElement("span");
          textNode.textContent = label;
          button.appendChild(textNode);
        }
        if (downgraded) {
          const badge = document.createElement("span");
          badge.className = "codex-plus-relay-fast-sub";
          badge.textContent = "自动";
          button.appendChild(badge);
        }

        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          // 若当前正处于自动降级态（desired=ultrafast 但实际=fast），下一次点击切到 off，再点回到 ultrafast 并重置降级探测。
          desiredTier = downgraded ? "off" : relayFastNextTier(desiredTier);
          ctx.storage.set(RELAY_FAST_STORAGE_MANUAL, true);
          ctx.storage.set(RELAY_FAST_STORAGE_TIER, desiredTier);
          if (desiredTier === "ultrafast" && scopeKey && downgradedScopes[scopeKey]) {
            delete downgradedScopes[scopeKey];
            saveDowngradedScopes();
          }
          slotHandle.refresh();
          const notice =
            desiredTier === "ultrafast"
              ? "已开启 Ultrafast 极速加速（套餐不支持时将自动降级为 Fast）"
              : desiredTier === "fast"
                ? "已切换为 Fast（priority）优先加速"
                : "已关闭闪电加速（恢复普通模式）";
          ctx.toast(notice, { type: "info" });
        });

        container.appendChild(button);
        return cleanupObserver;
      },
    });

    // 用户在模型下拉菜单点击切换模型（如从非 GPT 切回 GPT，或从 GPT 切到 DeepSeek）时即时重算显隐。
    ctx.listen(
      window,
      "click",
      (event) => {
        const target = event?.target;
        if (!target?.closest) return;
        if (target.closest('[role="menuitemradio"], [role="menuitem"], [role="option"], [data-model-picker-view]')) {
          ctx.setTimeout(() => slotHandle.refresh(), 0);
          ctx.setTimeout(() => slotHandle.refresh(), 80);
        }
      },
      true,
    );

    // 观察模型按钮文字切换（用户在输入框切换模型时即时刷新闪电按钮显隐与降级态）。
    ctx.onScan(() => {
      slotHandle.refresh();
    });

    // 拦截发往 codex app-server 的会话创建与轮次请求，绕过前端官方账号门禁注入 serviceTier。
    ctx.intercept("codex/request", (value, next) => {
      const method = value?.method;
      if (method !== "turn/start" && method !== "thread/start") {
        return next(value);
      }
      if (!isRelayActive()) {
        return next(value);
      }

      const params = value?.params;
      if (!params || typeof params !== "object") return next(value);

      const threadId = bareSessionId(params.threadId || params.conversationId || ctx.currentSessionId());
      const model = modelFromTurnParams(params, threadId);
      if (threadId && model) rememberThreadModel(threadId, model);

      if (!model || !relayFastMatchesModel(model, runtimeConfig.modelPattern)) {
        // 同一会话前半段用 GPT 开过加速时，app-server 会把 serviceTier 粘在会话状态上；
        // 半路改用非 GPT 模型发消息时显式下发一次 default 洗掉残留加速，避免污染非 GPT 请求。
        if (method === "turn/start" && threadId && injectedThreads.has(threadId)) {
          injectedThreads.delete(threadId);
          pendingProbe = null;
          const cleared = relayFastApplyToTurnParams(params, "off", true);
          return cleared.params === params ? next(value) : next({ ...value, params: cleared.params });
        }
        return next(value);
      }

      const scopeKey = relayFastScopeKey(model, currentProviderName());
      const { effectiveTier } = relayFastResolveEffectiveTier({
        desiredTier,
        downgradedMap: downgradedScopes,
        scopeKey,
        autoDowngrade: runtimeConfig.autoDowngradeToFast !== false,
      });

      const applied = relayFastApplyToTurnParams(
        params,
        effectiveTier,
        threadId ? injectedThreads.has(threadId) : false,
      );

      if (threadId) {
        if (applied.injected) injectedThreads.add(threadId);
        else injectedThreads.delete(threadId);
      }

      if (method === "turn/start" && effectiveTier === "ultrafast" && Array.isArray(params.input) && params.input.length > 0) {
        const cleanInput = relayFastCleanInputForRetry(params.input);
        if (cleanInput.length > 0) {
          pendingProbe = {
            threadId,
            model,
            scopeKey,
            input: cleanInput,
            effort: params.effort ?? undefined,
            collaborationMode: params.collaborationMode ? structuredClone(params.collaborationMode) : undefined,
            sentAt: Date.now(),
            retried: false,
          };
        }
      }

      return applied.params === params ? next(value) : next({ ...value, params: applied.params });
    });

    async function handlePotentialUltrafastRejection(errorText, hintThreadId = "") {
      if (runtimeConfig.autoDowngradeToFast === false) return;
      if (!pendingProbe || pendingProbe.retried) return;
      if (Date.now() - pendingProbe.sentAt > 120_000) {
        pendingProbe = null;
        return;
      }
      const isVerified = verifiedScopes.has(pendingProbe.scopeKey);
      if (!relayFastIsUnsupportedError(errorText, isVerified)) return;

      const probe = pendingProbe;
      probe.retried = true;
      pendingProbe = null;

      downgradedScopes[probe.scopeKey] = Date.now();
      saveDowngradedScopes();
      slotHandle.refresh();

      const targetThreadId = bareSessionId(hintThreadId || probe.threadId || ctx.currentSessionId());
      if (!targetThreadId || !ctx.sessions?.startTurn) {
        ctx.toast("当前套餐不支持 Ultrafast，已自动降级为 Fast 加速（请重发上一条消息）", { type: "warn" });
        return;
      }

      ctx.toast("当前套餐不支持 Ultrafast，已自动降级为 Fast 加速并重发", { type: "info" });
      try {
        const options = {
          serviceTier: "priority",
          ...(probe.model ? { model: probe.model } : {}),
          ...(probe.effort != null ? { effort: probe.effort } : {}),
          ...(probe.collaborationMode ? { collaborationMode: probe.collaborationMode } : {}),
        };
        await ctx.sessions.startTurn(targetThreadId, probe.input, options);
      } catch (retryError) {
        ctx.toast(`自动以 Fast 模式重发失败：${String(retryError?.message || retryError)}`, { type: "warn" });
      }
    }

    // 通道 1（新版 Codex 主通道）：对话区出现轮次错误条目时立即检查是否需要降级到 Fast 重试。
    const seenErrorItems = new Set();
    ctx.registerSlot({
      slot: "activity.after",
      render({ kind, itemIds, text }) {
        if (kind !== "error" || !text) return;
        const key = Array.isArray(itemIds) && itemIds.length ? itemIds.join(",") : text;
        if (seenErrorItems.has(key)) return;
        seenErrorItems.add(key);
        while (seenErrorItems.size > 64) {
          const oldest = seenErrorItems.keys().next().value;
          if (oldest === undefined) break;
          seenErrorItems.delete(oldest);
        }
        void handlePotentialUltrafastRejection(text, ctx.currentSessionId());
      },
    });

    // 通道 2（兼容通知分发器路径）：直接接收 error / turn/completed 通知。
    ctx.on("codex/error", (params) => {
      const msg = params?.error?.message || params?.message || "";
      if (msg) void handlePotentialUltrafastRejection(msg, params?.threadId || "");
    });

    ctx.on("codex/turn/completed", (params) => {
      const status = String(params?.turn?.status || "");
      if (status === "failed") {
        const msg = params?.turn?.error?.message || "";
        if (msg) void handlePotentialUltrafastRejection(msg, params?.threadId || "");
        return;
      }
      if (pendingProbe && !pendingProbe.retried) {
        markScopeVerified(pendingProbe.scopeKey);
        pendingProbe = null;
      }
    });

    // 当观测到助手成功生成消息事件时，标记当前渠道实测支持 Ultrafast。
    ctx.on("session/event", (event) => {
      if (!pendingProbe || pendingProbe.retried) return;
      if (event?.type === "assistant/message" || event?.type === "turn/complete") {
        markScopeVerified(pendingProbe.scopeKey);
        pendingProbe = null;
      }
    });

    ctx.onConfigUpdate((next) => {
      runtimeConfig = { ...(next || {}) };
      if (!ctx.storage.get(RELAY_FAST_STORAGE_MANUAL, false)) {
        desiredTier = relayFastNormalizeTier(runtimeConfig.defaultTier, "ultrafast");
      }
      void refreshRuntimeState();
      slotHandle.refresh();
      return true;
    });

    function persistRelayState() {
      ctx.storage.set(RELAY_FAST_STORAGE_RELAY_STATE, {
        isRelay: isRelayActive(),
        modelProvider: currentProviderName(),
        model: String(backendStatus?.model || catalogSnapshot?.model || catalogSnapshot?.default_model || "").trim(),
      });
    }

    ctx.backend.on("catalog/synced", (state) => {
      if (state && typeof state === "object") {
        backendStatus = { ...backendStatus, ...state };
        persistRelayState();
      }
      void refreshCatalogSnapshot();
    });

    async function refreshCatalogSnapshot() {
      try {
        const result = await ctx.call("/model-catalog/public", {});
        if (result && typeof result === "object") {
          catalogSnapshot = result;
          persistRelayState();
          slotHandle.refresh();
        }
      } catch {}
    }

    async function refreshRuntimeState() {
      await Promise.allSettled([
        ctx.backend.call("sync").then((state) => {
          if (state && typeof state === "object") {
            backendStatus = { ...backendStatus, ...state };
          }
        }),
        refreshCatalogSnapshot(),
      ]);
      persistRelayState();
      slotHandle.refresh();
    }

    void refreshRuntimeState();
  },
});

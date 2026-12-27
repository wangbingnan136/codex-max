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

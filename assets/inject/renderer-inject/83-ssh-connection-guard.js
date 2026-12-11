  function normalizeCodexSshGuardMaxFailures(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 3;
    return Math.max(1, Math.min(20, Math.round(num)));
  }

  // 计数归属主机，不能随原生 app-server 的 stop_process 清零。
  function createCodexSshConnectionGuard({ failures, maxFailures, getState, setAutoConnect, onPaused, onError, onChange }) {
    let disposed = false;
    let hosts = new Map();
    const attempts = new Map();
    const liveStates = new Map();
    const sshHost = (id) => typeof id === "string" && /^remote-ssh(?:-discovered|-codex-managed)?:[^\s]+$/.test(id);
    const threshold = () => normalizeCodexSshGuardMaxFailures(typeof maxFailures === "function" ? maxFailures() : maxFailures);
    const notify = () => {
      if (disposed || typeof onChange !== "function") return;
      try { onChange(); } catch {}
    };
    const reset = (id) => {
      failures.delete(id);
      const attempt = attempts.get(id);
      if (attempt) { attempt.armed = false; attempt.state = null; attempt.revision += 1; }
    };
    const pause = async (id, attempt, limit) => {
      if (attempt.stopping) return;
      attempt.stopping = true;
      const revision = attempt.revision;
      const current = () => !disposed && hosts.get(id)?.autoConnect === true
        && attempts.get(id) === attempt && attempt.revision === revision && (failures.get(id) || 0) >= threshold();
      try {
        const snapshot = await getState(id);
        // 核对原生最新状态，避免最后一次失败之后已经连上的主机被断开。
        if (!current()) return;
        if (snapshot?.state === "connected") { reset(id); notify(); return; }
        if (!["error", "disconnected"].includes(snapshot?.state)) return;
        const result = await setAutoConnect({ hostId: id, autoConnect: false });
        const saved = result?.remoteConnections?.find((host) => host.hostId === id);
        if (saved?.autoConnect !== false) throw Error("SSH 自动连接关闭结果未确认");
        if (!disposed && hosts.has(id) && (attempt.revision === revision || hosts.get(id).autoConnect === false)) {
          const host = hosts.get(id);
          hosts.set(id, { ...host, autoConnect: false });
          reset(id);
          notify();
          onPaused(host.displayName || id, limit);
        }
      } catch (error) {
        if (!disposed) onError(error);
      } finally { attempt.stopping = false; }
    };
    return {
      catalog(snapshot) {
        if (disposed || !Array.isArray(snapshot?.ssh)) return;
        const next = new Map(snapshot.ssh
          .filter((host) => sshHost(host?.hostId) && typeof host.autoConnect === "boolean")
          .map((host) => [host.hostId, { autoConnect: host.autoConnect, displayName: host.displayName }]));
        for (const [id, host] of next) {
          if (!host.autoConnect || (hosts.has(id) && hosts.get(id).autoConnect !== host.autoConnect)) reset(id);
        }
        for (const id of hosts.keys()) {
          if (!next.has(id)) { reset(id); attempts.delete(id); liveStates.delete(id); }
        }
        hosts = next;
        notify();
      },
      state(id, snapshot) {
        if (disposed || !sshHost(id)) return;
        if (snapshot?.state) liveStates.set(id, snapshot.state);
        else liveStates.delete(id);
        if (hosts.get(id)?.autoConnect !== true) { notify(); return; }
        let attempt = attempts.get(id);
        if (!attempt) {
          attempt = { state: null, armed: false, revision: 0, stopping: false };
          attempts.set(id, attempt);
        }
        const previous = attempt.state;
        attempt.state = snapshot?.state ?? null;
        if (snapshot?.state === "connected") { reset(id); notify(); return; }
        if (snapshot?.state === "connecting" && previous !== "connecting") {
          attempt.armed = true;
          attempt.revision += 1;
        } else if (snapshot?.state === "error" && attempt.armed) {
          attempt.armed = false;
          const limit = threshold();
          const count = Math.min(limit, (failures.get(id) || 0) + 1);
          failures.set(id, count);
          if (count >= limit) void pause(id, attempt, limit);
        } else if (snapshot == null || snapshot.state === "disconnected") {
          // 原生清理连接既不是成功，也不是新的失败；保留已经累计的次数。
          attempt.armed = false;
        }
        notify();
      },
      snapshot() {
        return {
          maxFailures: threshold(),
          hosts: Object.fromEntries([...hosts.entries()].map(([id, host]) => [id, {
            autoConnect: host.autoConnect,
            displayName: host.displayName,
            state: liveStates.get(id) || null,
            failures: failures.get(id) || 0,
          }])),
        };
      },
      dispose() { disposed = true; attempts.clear(); hosts.clear(); liveStates.clear(); },
    };
  }

  async function subscribeCodexSshConnectionGuard(services, guard, signal, onError) {
    const subscriptions = [];
    const release = () => {
      guard.dispose();
      for (const subscription of subscriptions.splice(0)) subscription[Symbol.dispose]?.();
    };
    const track = async (request) => {
      const subscription = await request;
      if (signal.aborted) { subscription[Symbol.dispose]?.(); return; }
      subscriptions.push(subscription);
      subscription.onRpcBroken?.((error) => {
        if (!signal.aborted) { release(); onError(error); }
      });
    };
    signal.addEventListener("abort", release, { once: true });
    try {
      // 先取得 SSH 目录：不处理本地、WSL、手机远控或目录里不存在的主机。
      await track(services.remoteConnections.catalog.subscribe((snapshot) => guard.catalog(snapshot)));
      if (!signal.aborted) await track(services.appServerLifecycle.subscribeConnectionState((id, snapshot) => guard.state(id, snapshot)));
    } catch (error) {
      release();
      if (!signal.aborted) onError(error);
    }
    return release;
  }

  function codexPlusSshConnectionGuardExtension(ctx) {
    // 重注入保留次数；真正暂停写入原生偏好，重启应用后仍不会自动连接。
    const failures = window.__codexPlusSshConnectionFailures ||= new Map();
    let controller = null;
    let activeGuard = null;
    let disposed = false;
    let reported = false;
    let lastSnapshotJson = "";
    const emitSnapshot = () => {
      if (!activeGuard) return;
      const snapshot = activeGuard.snapshot();
      // 原生连接状态推送很频繁：内容没变就不再广播，免得远程连接控制台和侧栏整块重绘。
      const json = JSON.stringify(snapshot);
      if (json === lastSnapshotJson) return;
      lastSnapshotJson = json;
      window.__codexPlusSshGuardSnapshot = snapshot;
      if (typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        try { window.dispatchEvent(new CustomEvent("codex-plus:ssh-guard-update")); } catch {}
      }
    };
    const report = () => {
      if (reported || disposed) return;
      reported = true;
      ctx.fail("SSH 连接守护暂不可用，请在 Codex 的设置 → 连接 → SSH 中手动关闭异常连接。");
    };
    const sync = () => {
      const enabled = !disposed && codexPlusBackendSettingsLoaded && codexPlusBackendSettings.enhancementsEnabled !== false;
      if (!enabled) { controller?.abort(); controller = null; activeGuard = null; return; }
      if (controller) { emitSnapshot(); return; }
      const active = controller = new AbortController();
      reported = false;
      if (typeof navigator.locks?.request !== "function") { report(); return; }
      // 同一应用的多个窗口只允许一个订阅者执行关闭，避免重复计数和通知。
      void navigator.locks.request("codex-max:ssh-connection-guard", { signal: active.signal }, async () => {
        if (active.signal.aborted) return;
        const services = await codexHostServices();
        if (active.signal.aborted) return;
        if (services.windowAppServerEvents === "none" || !services.remoteConnections || !services.appServerLifecycle) {
          throw Error("当前窗口不支持 SSH 连接状态订阅");
        }
        const guard = createCodexSshConnectionGuard({
          failures,
          maxFailures: () => normalizeCodexSshGuardMaxFailures(codexPlusBackendSettings?.sshConnectionGuardMaxFailures),
          getState: (id) => services.remoteConnections.getState(id),
          setAutoConnect: (request) => services.remoteConnections.setAutoConnect(request),
          onPaused: (name, limit) => ctx.toast(`SSH「${name}」连续 ${limit || 3} 次连接失败，已暂停自动连接。可在远程连接页重新开启。`),
          onError: report,
          onChange: emitSnapshot,
        });
        activeGuard = guard;
        emitSnapshot();
        const release = await subscribeCodexSshConnectionGuard(services, guard, active.signal, report);
        try {
          if (!active.signal.aborted) await new Promise((resolve) => active.signal.addEventListener("abort", resolve, { once: true }));
        } finally {
          if (activeGuard === guard) activeGuard = null;
          release();
        }
      }).catch((error) => { if (!active.signal.aborted) report(error); });
    };
    ctx.on("settings/loaded", sync);
    ctx.on("settings/changed", sync);
    ctx.effect(() => () => { disposed = true; activeGuard = null; controller?.abort(); });
    sync();
  }

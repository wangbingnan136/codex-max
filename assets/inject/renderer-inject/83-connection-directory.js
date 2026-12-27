  const codexPlusSshAutoProjectStorageKey = "codex-plus:ssh-auto-project-hosts";

  function normalizeCodexSshGuardMaxFailures(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 3;
    return Math.max(1, Math.min(20, Math.round(num)));
  }

  function isCodexSshRemoteHostId(id) {
    return typeof id === "string" && /^remote-ssh(?:-discovered|-codex-managed)?:[^\s]+$/.test(id);
  }

  function normalizeCodexRemoteProjectPath(value) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (!trimmed) return "";
    if (/^\/+$/.test(trimmed)) return "/";
    return trimmed.replace(/\/+$/, "");
  }

  function codexSshHostDefaultLabel(hostId, displayName) {
    const clean = typeof displayName === "string" ? displayName.trim() : "";
    if (clean && !clean.startsWith("remote-ssh")) return clean;
    if (typeof hostId !== "string") return "";
    return hostId.replace(/^remote-ssh(?:-discovered|-codex-managed)?:/, "").trim() || hostId;
  }

  function readCodexSshAutoProjectMap(storage) {
    try {
      const raw = storage?.getItem?.(codexPlusSshAutoProjectStorageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeCodexSshAutoProjectMap(storage, map) {
    try {
      storage?.setItem?.(codexPlusSshAutoProjectStorageKey, JSON.stringify(map));
    } catch {}
  }

  function forgetCodexSshAutoProjectHosts(hostIds, storage = window?.localStorage) {
    const list = [...(hostIds || [])].filter((id) => typeof id === "string" && id);
    if (!list.length || !storage) return;
    const map = readCodexSshAutoProjectMap(storage);
    let changed = false;
    for (const id of list) {
      if (Object.prototype.hasOwnProperty.call(map, id)) {
        delete map[id];
        changed = true;
      }
    }
    if (changed) writeCodexSshAutoProjectMap(storage, map);
  }

  function createCodexSshRemoteProjectId(randomId) {
    if (typeof randomId === "function") return randomId();
    if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
    return `ssh-proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  /**
   * 当 SSH 主机连通且在 Codex 的 remote-projects 里还没有任何项目时，自动补建一个指向其家目录的原生远程项目，
   * 让侧边栏「项目」无需先发生对话或手动添加就能直接看到该远程服务器。
   */
  function createCodexSshRemoteProjectProvisioner({
    readRemoteProjects,
    writeRemoteProjects,
    readHomeDirectory,
    storage,
    randomId,
    onCreated,
  }) {
    let queue = Promise.resolve();
    const inFlight = new Set();

    const extractList = (res) => {
      const val = res && typeof res === "object" && Object.prototype.hasOwnProperty.call(res, "value")
        ? res.value
        : res;
      if (val == null) return [];
      if (!Array.isArray(val)) return null;
      return val;
    };

    const ensure = (hostId, displayName) => {
      if (!isCodexSshRemoteHostId(hostId)) return Promise.resolve(null);
      if (typeof readRemoteProjects !== "function" || typeof writeRemoteProjects !== "function") {
        return Promise.resolve(null);
      }
      if (inFlight.has(hostId)) return Promise.resolve(null);
      const remembered = readCodexSshAutoProjectMap(storage);
      if (Object.prototype.hasOwnProperty.call(remembered, hostId)) {
        return Promise.resolve(null);
      }

      inFlight.add(hostId);
      const task = queue.then(async () => {
        const latestRemembered = readCodexSshAutoProjectMap(storage);
        if (Object.prototype.hasOwnProperty.call(latestRemembered, hostId)) return null;

        let currentList;
        try {
          currentList = extractList(await readRemoteProjects());
        } catch {
          return null;
        }
        // 读取失败或返回非法结构时绝不盲写，避免覆盖已有远程项目。
        if (!currentList) return null;
        if (currentList.some((p) => p && p.hostId === hostId)) return null;

        let remotePath = "";
        if (typeof readHomeDirectory === "function") {
          try {
            const homeRes = await readHomeDirectory(hostId);
            remotePath = normalizeCodexRemoteProjectPath(
              typeof homeRes === "string" ? homeRes : homeRes?.homeDirectory,
            );
          } catch {}
        }
        if (!remotePath) remotePath = "/root";

        // 写之前再读一次，避免覆盖用户或 Codex 在这期间刚新增的远程项目。
        let freshList;
        try {
          freshList = extractList(await readRemoteProjects());
        } catch {
          return null;
        }
        if (!freshList || freshList.some((p) => p && p.hostId === hostId)) return null;

        const entry = {
          id: createCodexSshRemoteProjectId(randomId),
          hostId,
          remotePath,
          label: codexSshHostDefaultLabel(hostId, displayName),
        };
        const writeRes = await writeRemoteProjects([entry, ...freshList]);
        if (writeRes && writeRes.success === false) return null;

        const updatedMap = readCodexSshAutoProjectMap(storage);
        updatedMap[hostId] = entry.id;
        writeCodexSshAutoProjectMap(storage, updatedMap);
        try { onCreated?.(entry); } catch {}
        return entry;
      }).catch(() => null).finally(() => {
        inFlight.delete(hostId);
      });

      queue = task.then(() => undefined, () => undefined);
      return task;
    };

    return { ensure };
  }

  function codexSshErrorCode(value) {
    const code = value?.error?.code;
    return value?.state === "error" && typeof code === "string" && /^[a-z][a-z0-9_-]{0,63}$/i.test(code) ? code : null;
  }

  // 一个页面只有一组原生订阅。最后一个消费者退出后，立即失效并归还订阅。
  function createConnectionDirectory(loadServices) {
    const subscribers = new Set();
    const hosts = new Map();
    const saved = new Map();
    const removed = new Set();
    // 同一窗口重注入时保留启动记录。空目录和退订不会开始一次新的启动。
    const bootAttempts = window.__codexMaxSshBootAttempts ||= new Set();
    const retired = window.__codexMaxSshRenamedIds ||= new Set();
    const unavailable = (id) => removed.has(id) || retired.has(id);
    let fetchVersion = 0;
    let session = null;
    let ready = false;
    let version = 0;
    const snapshot = () => ({
      ready, version,
      hosts: Object.fromEntries([...new Map([...saved, ...hosts])]
        .filter(([id]) => !unavailable(id))
        .map(([id, host]) => {
          const probeStatus = saved.get(id)?.probeStatus;
          return [id, probeStatus ? { ...host, probeStatus } : { ...host }];
        })),
    });
    const notify = (event) => {
      version++;
      for (const handle of [...subscribers]) {
        if (!subscribers.has(handle)) continue;
        try { handle.change(snapshot(), event); } catch (error) { handle.error?.(error); }
      }
      if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
        window.dispatchEvent?.(new CustomEvent("codex-plus:connections-changed"));
      }
    };
    const forget = (ids) => {
      let changed = false;
      for (const id of ids || []) {
        if (!isCodexSshRemoteHostId(id) || removed.has(id)) continue;
        removed.add(id);
        hosts.delete(id);
        saved.delete(id);
        changed = true;
      }
      if (changed && ready) notify({ type: "catalog" });
    };
    const setSaved = (items, replace = true) => {
      fetchVersion++;
      if (replace) saved.clear();
      for (const item of items) {
        const id = item?.hostId;
        if (isCodexSshRemoteHostId(id) && !unavailable(id)) {
          saved.set(id, { displayName: item.displayName || id, autoConnect: false, state: null, failures: 0, localOnly: true, probeStatus: item.status || null });
        }
      }
      if (ready) notify({ type: "catalog" });
    };
    const refreshSaved = async () => {
      if (typeof postJson !== "function") return;
      const current = ++fetchVersion;
      try {
        const data = await postJson("/servers", { action: "catalog" });
        if (current !== fetchVersion || data?.status !== "ok" || !Array.isArray(data.hosts)) return;
        forget(data.pendingRemovedServers);
        setSaved(data.hosts);
      } catch { /* 旧宿主不支持时继续使用原生目录。 */ }
    };
    const release = (token) => {
      if (session !== token) return;
      session = null;
      ready = false;
      hosts.clear();
      saved.clear();
      fetchVersion++;
      for (const ticket of token.subs.splice(0)) {
        try { ticket?.[Symbol.dispose]?.(); } catch {}
      }
      if (token.retry) clearTimeout(token.retry);
    };
    async function start() {
      if (session || !subscribers.size) return;
      const token = session = { subs: [], retry: 0, services: null };
      if (typeof codexPlusBackendSettings !== "undefined") forget(codexPlusBackendSettings.pendingRemovedServers);
      void refreshSaved();
      const failed = (error) => {
        if (session !== token || token.failed) return;
        token.failed = true;
        for (const h of [...subscribers]) { try { h.error?.(error); } catch {} }
        if (session === token) {
          token.retry = setTimeout(() => { if (session === token) { release(token); void start(); } }, 5000);
        }
      };
      const alive = () => session === token && !token.failed;
      const track = async (result) => {
        const sub = await result;
        if (!alive()) { sub?.[Symbol.dispose]?.(); return; }
        token.subs.push(sub);
        sub?.onRpcBroken?.(failed);
      };
      // 按连接轮次丢弃过时的补查。目录刷新沿用当前轮次，主机删除后不能恢复旧结果。
      const pendingErrors = new Map();
      const update = (hostId, value, fromRead = false) => {
        if (!alive() || !hosts.has(hostId)) return;
        const host = hosts.get(hostId);
        const state = value?.state || null;
        const errorCode = codexSshErrorCode(value);
        const incomplete = state === "error" && !errorCode;
        if (!incomplete) pendingErrors.delete(hostId);
        if (incomplete && !fromRead && !pendingErrors.has(hostId)
            && typeof token.services?.remoteConnections?.getState === "function") {
          const request = {};
          pendingErrors.set(hostId, request);
          void Promise.resolve().then(() => token.services.remoteConnections.getState(hostId)).then((result) => {
            if (pendingErrors.get(hostId) === request && codexSshErrorCode(result)) update(hostId, result, true);
          }).catch(() => {}).finally(() => {
            if (pendingErrors.get(hostId) === request) pendingErrors.delete(hostId);
          });
        }
        if (host.state === state && (incomplete || (host.errorCode ?? null) === errorCode)) return;
        host.state = state;
        host.errorCode = errorCode;
        if (["connecting", "connected", "error"].includes(state)) bootAttempts.add(hostId);
        // 原生错误消息可能含路径、URL 或其他私有信息，不写入拓展共享的目录和事件。
        notify({ type: "state", hostId, state, errorCode });
      };
      try {
        const services = await loadServices();
        if (!alive()) return;
        token.services = services;
        const remote = services.remoteConnections;
        await track(remote.catalog.subscribe((data) => {
          if (!alive() || !Array.isArray(data?.ssh)) return;
          const next = new Map();
          for (const item of data.ssh) {
            const id = item?.hostId;
            if (!isCodexSshRemoteHostId(id) || unavailable(id) || typeof item.autoConnect !== "boolean") continue;
            const old = hosts.get(id);
            if (old?.autoConnect === false && item.autoConnect) bootAttempts.add(id);
            next.set(id, { displayName: String(item.displayName || id), autoConnect: item.autoConnect,
              state: old?.state ?? null, errorCode: old?.errorCode ?? null,
              failures: item.autoConnect ? old?.failures || 0 : 0 });
          }
          for (const id of pendingErrors.keys()) if (!next.has(id) || !hosts.has(id)) pendingErrors.delete(id);
          const changed = !ready || JSON.stringify([...hosts]) !== JSON.stringify([...next]);
          hosts.clear();
          for (const [id, host] of next) hosts.set(id, host);
          ready = true;
          if (changed) notify({ type: "catalog" });
          for (const [id, host] of hosts) {
            if (!host.state && remote.getState) {
              void Promise.resolve().then(() => remote.getState(id)).then((result) => {
                if (hosts.get(id) === host && !host.state) update(id, result);
              }).catch(() => {});
            }
          }
        }));
        if (!alive()) return;
        if (services.windowAppServerEvents !== "none" && services.appServerLifecycle?.subscribeConnectionState) {
          await track(services.appServerLifecycle.subscribeConnectionState((id, value) => update(id, value)));
        } else failed(new Error("当前窗口没有 SSH 状态事件"));
      } catch (error) { failed(error); }
    }
    function subscribe(change, error) {
      const h = { change, error };
      subscribers.add(h);
      if (ready) { try { change(snapshot(), { type: "catalog" }); } catch (e) { error?.(e); } }
      void start();
      return () => {
        subscribers.delete(h);
        if (session && !subscribers.size) release(session);
      };
    }
    async function first() {
      if (ready) return snapshot();
      let done, off, timer;
      const waiting = new Promise(resolve => { done = resolve; });
      try {
        off = subscribe((data) => done(data), () => done(null));
        timer = setTimeout(() => done(null), 1500);
        return await waiting;
      } finally {
        clearTimeout(timer);
        off?.();
      }
    }
    return {
      subscribe, snapshot, first, forget, setSaved, refreshSaved,
      remember(item) {
        // 只有明确重新添加，才允许同名新主机出现在目录中。
        if (unavailable(item.hostId)) bootAttempts.delete(item.hostId);
        retired.delete(item.hostId);
        removed.delete(item.hostId);
        setSaved([item], false);
      },
      rename(oldId, item) {
        if (isCodexSshRemoteHostId(oldId) && oldId !== item?.hostId) {
          retired.add(oldId);
          saved.delete(oldId);
          hosts.delete(oldId);
        }
        if (item?.hostId) {
          retired.delete(item.hostId);
          removed.delete(item.hostId);
          setSaved([item], false);
        } else if (ready) {
          notify({ type: "catalog" });
        }
      },
      claimBootConnect(id) {
        if (unavailable(id) || bootAttempts.has(id)) return false;
        bootAttempts.add(id);
        return true;
      },
      services(id) {
        if (!session?.services || session.failed || unavailable(id) || !hosts.has(id)) throw Error("SSH 主机已失效");
        return session.services;
      },
      report(counts) {
        let changed = false;
        for (const [id, value] of hosts) {
          const count = Math.min(20, Math.max(0, Math.round(Number(counts?.[id]) || 0)));
          if (count !== value.failures) { value.failures = count; changed = true; }
        }
        if (changed) notify({ type: "progress" });
      },
      dispose() {
        subscribers.clear();
        if (session) release(session);
      },
    };
  }

  window.__codexMaxConnectionDirectory?.dispose?.();
  const codexMaxConnections = window.__codexMaxConnectionDirectory = createConnectionDirectory(() => codexHostServices());

  function connectionAccess(manifest, track, isDisposed) {
    let active = 0;
    let project = null;
    let projectServices = null;
    const access = (capability) => {
      if (isDisposed() || !manifest?.permissions?.routes?.includes("/connections/" + capability)) {
        throw Error("拓展已停用或未声明连接权限");
      }
    };
    const services = (id, capability) => {
      access(capability);
      if (!active || !isCodexSshRemoteHostId(id)) throw Error("SSH 订阅已结束或主机无效");
      return codexMaxConnections.services(id);
    };
    return Object.freeze({
      get ready() { return codexPlusBackendSettingsLoaded; },
      get failureLimit() { return normalizeCodexSshGuardMaxFailures(codexPlusBackendSettings?.sshConnectionGuardMaxFailures); },
      snapshot() { access("catalog"); return codexMaxConnections.snapshot(); },
      subscribe(change, onError) {
        access("catalog");
        if (typeof change !== "function") throw Error("需要连接事件处理函数");
        active++;
        const off = codexMaxConnections.subscribe(change, onError);
        return track(() => {
          active--;
          off();
          if (!active && manifest?.permissions?.routes?.includes("/connections/pause")) codexMaxConnections.report({});
        });
      },
      openSettings() { access("catalog"); openCodexPlusPage(); selectCodexPlusSettingsGroup("connections"); },
      async state(id) {
        const value = await services(id, "catalog").remoteConnections.getState(id);
        return {
          state: value?.state ?? null,
          ...(codexSshErrorCode(value) ? { errorCode: value.error.code } : {}),
        };
      },
      async connect(id) {
        const remote = services(id, "connect").remoteConnections;
        // 仅唤醒原生已开启自动连接且当前处于未连接的主机，绝不替用户开启手动主机。
        const host = codexMaxConnections.snapshot().hosts[id];
        if (!host?.autoConnect || host.localOnly) return false;
        const latest = await remote.getState(id);
        if (latest?.state !== "disconnected" || isDisposed() || !active) return false;
        const current = codexMaxConnections.snapshot().hosts[id];
        if (!current?.autoConnect || current.localOnly || (current.state && current.state !== "disconnected")) return false;
        if (services(id, "connect").remoteConnections !== remote) return false;
        // 原生查询完成后再占用次数，避免并行回执、旧版拓展或目录抖动重复拨号。
        if (!codexMaxConnections.claimBootConnect(id)) return false;
        await remote.setAutoConnect({ hostId: id, autoConnect: true });
        return true;
      },
      async pause(id) {
        const remote = services(id, "pause").remoteConnections;
        // 只支持暂停。调用方已在状态机中二次核对失败状态及当前连接代次。
        const host = codexMaxConnections.snapshot().hosts[id];
        if (!host?.autoConnect || !["disconnected", "error"].includes(host.state)) throw Error("SSH 状态已变化，未暂停");
        const saved = await remote.setAutoConnect({ hostId: id, autoConnect: false });
        return saved?.remoteConnections?.some(h => h.hostId === id && h.autoConnect === false) === true;
      },
      reportFailures(counts) {
        access("pause");
        codexMaxConnections.report(counts);
      },
      ensureProject(id) {
        const api = services(id, "project");
        const connected = (id) => {
          const h = codexMaxConnections.snapshot().hosts[id];
          return !isDisposed() && active > 0 && h?.state === "connected" && h.autoConnect;
        };
        if (!connected(id)) return Promise.resolve(null);
        if (api !== projectServices) { project = null; projectServices = api; }
        project ||= createCodexSshRemoteProjectProvisioner({
          readRemoteProjects: () => api.applicationState?.read
            ? api.applicationState.read("remote-projects") : api.projectCatalog.readRemoteProjects(),
          writeRemoteProjects(list) {
            if (!connected(list[0]?.hostId)) return { success: false };
            return api.applicationState.write("remote-projects", list);
          },
          readHomeDirectory: (hostId) => api.executionPaths?.readHomeDirectory?.(hostId),
          storage: window.localStorage,
        });
        return project.ensure(id, codexMaxConnections.snapshot().hosts[id]?.displayName);
      },
    });
  }

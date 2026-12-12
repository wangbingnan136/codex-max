// 宿主等待成功回执再撤下离线清理标记。受阻的数据库在下次连接时重试。
async function purgeExtensionData(pending) {
  const completed = Object.create(null);
  await Promise.all(Object.entries(pending).map(async ([id, token]) => {
    try {
      const base = "codexpp:ext:" + id;
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(base + ":") || key.startsWith(base + "#")) localStorage.removeItem(key);
      }
      // 只清除此包在旧版本中使用的键。用户任务、SSH 主机和已建项目均不在清理范围内。
      if (id === "usage-dashboard") localStorage.removeItem("codexpp:ext:builtin:usage-dashboard:prices");
      if (id === "task-board") localStorage.removeItem("codex-plus-task-board-filter");
      if (id === "sidebar-env-filter") localStorage.removeItem("codex-plus:sidebar-env-filter");
      if (id === "ssh-connection-guard") localStorage.removeItem("codex-plus:ssh-auto-project-hosts");
      if (id === "conversation-view") localStorage.removeItem("codexPlus.threadCenter.maxWidth");
      if (id === "thread-scroll-restore") localStorage.removeItem("codexThreadScroll");
      if (id === "color-themes") {
        const theme = localStorage.getItem("codexPlusExtensionTheme");
        if (/^color-theme-(?:aurora|vesper|kanagawa|everforest|wallpaper)$/.test(theme || "")) {
          localStorage.removeItem("codexPlusExtensionTheme");
        }
      }
      const oldKeys = {
        "conversation-view": ["conversationView", "conversationViewMaxWidth"],
        "capacity-auto-retry": ["capacityAutoRetry", "capacityAutoRetryMaxAttempts", "capacityAutoRetryIntervalSeconds"],
      }[id];
      if (Array.isArray(oldKeys)) {
        const old = JSON.parse(localStorage.getItem("codexPlusSettings") || "{}");
        if (old && typeof old === "object" && !Array.isArray(old) && oldKeys.some(k => Object.hasOwn(old, k))) {
          for (const key of oldKeys) delete old[key];
          localStorage.setItem("codexPlusSettings", JSON.stringify(old));
        }
      }
      localStorage.removeItem("codexpp:purge:" + id);
      if (typeof indexedDB !== "undefined") {
        await new Promise((resolve, reject) => {
          const req = indexedDB.deleteDatabase("codex-plus-" + id);
          req.onsuccess = resolve;
          req.onerror = req.onblocked = reject;
        });
      }
      completed[id] = token;
    } catch {}
  }));
  return JSON.stringify(completed);
}

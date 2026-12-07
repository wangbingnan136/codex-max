  /**
   * 内存守护：输入框下方的状态胶囊 + 进程排名弹层。
   *
   * 数字只算 Codex 自身：ChatGPT.app 的 Electron 进程（主进程、渲染、GPU、辅助、crashpad）
   * 加上 `codex app-server`；app-server 派生的 MCP 工具和模型命令分开列在弹层里，
   * 不计入胶囊。codex-max 自身、SSH 隧道守护和疑似残留进程也只列在弹层里。
   *
   * 胶囊颜色由「页面 CPU 持续超阈值」或「Codex 本体内存超阈值」决定；点击打开弹层：
   * - 「回收」让页面 JD 垃圾回收并通知 Chromium 丢掉图片 / 字体缓存（走 `/memory/reclaim`）；
   * - 「深度回收」重新加载 Codex 页面（走 `/memory/reclaim-deep`，先问一次）；
   * - 残留进程分组里的「结束这些进程」只对重新分类后仍匹配的进程发 SIGTERM（先问一次）。
   * 不自动回收，不自动结束任何进程。
   *
   * 每 5 秒采样一次，页面不可见时跳过；停用拓展时定时器、节点、弹层和样式全部撤掉。
   */
  const codexPlusMemoryOwner = "memory-guard";
  const codexPlusMemoryStyleId = "codex-plus-memory-guard-style";
  const codexPlusMemoryNodeId = "codex-plus-memory-guard";
  const codexPlusMemoryPopoverId = "codex-plus-memory-popover";
  const codexPlusMemorySampleMs = 5000;
  const codexPlusMemoryGroupLabels = [
    ["codex", "Codex 本体"],
    ["mcp", "MCP / 插件"],
    ["command", "模型运行的命令"],
    ["orphans", "疑似残留进程"],
    ["self", "codex-max 自身"],
    ["tunnel", "SSH 隧道守护"],
  ];
  /** 这几组没有进程时不占位（Codex 本体 / MCP / 命令保留「无」，让用户知道采样成功）。 */
  const codexPlusMemoryOptionalGroups = new Set(["orphans", "self", "tunnel"]);

  /** main.js 在拓展装上时填好：取数、回收、提问、读拓展配置。 */
  const codexPlusMemoryHost = {
    call: (route, payload) => Promise.reject(new Error(`内存守护还没装上：${route}`)),
    ask: () => Promise.resolve(null),
    toast: () => {},
    config: () => ({}),
  };

  const codexPlusMemoryState = {
    running: false,
    timer: 0,
    node: null,
    popover: null,
    outside: null,
    keydown: null,
    slotHosts: new Set(),
    sample: null,
    inFlight: false,
    /** 页面 CPU 连续超过黄色 / 红色阈值的起点；掉下去就清零。 */
    yellowSince: 0,
    redSince: 0,
    level: "ok",
    reclaiming: false,
    deepReclaiming: false,
    terminating: false,
    reclaimResult: "",
    /** 已提示过的深度回收结果时间戳，避免每次采样都弹同一条提示。 */
    lastDeepReclaimAt: 0,
  };

  function codexPlusMemoryConfigNumber(key, fallback) {
    const value = Number(codexPlusMemoryHost.config?.()?.[key]);
    return Number.isFinite(value) ? value : fallback;
  }

  function codexPlusMemoryFormatBytes(bytes) {
    const value = Math.max(0, Number(bytes) || 0);
    const mb = value / (1024 * 1024);
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    if (mb >= 10) return `${Math.round(mb)} MB`;
    return `${mb.toFixed(1)} MB`;
  }

  function codexPlusMemoryFormatPercent(value, digits = 0) {
    const number = Math.max(0, Number(value) || 0);
    return `${number.toFixed(digits)}%`;
  }

  /** 「1.4 GB → 620 MB」；两端都没有数时不显示。 */
  function codexPlusMemoryBytesChange(before, after) {
    const beforeBytes = Math.max(0, Number(before) || 0);
    const afterBytes = Math.max(0, Number(after) || 0);
    if (!beforeBytes && !afterBytes) return "";
    return `${codexPlusMemoryFormatBytes(beforeBytes)} → ${codexPlusMemoryFormatBytes(afterBytes)}`;
  }

  /** 普通回收的结果文案：JS 堆回收量 + 渲染进程 RSS 变化（能测到才写）。 */
  function codexPlusMemoryReclaimSummary(result) {
    const freed = Number(result?.freedBytes) || 0;
    const rss = codexPlusMemoryBytesChange(result?.rssBeforeBytes, result?.rssAfterBytes);
    return `已回收 ${codexPlusMemoryFormatBytes(freed)} JS 堆${rss ? ` · 渲染进程 ${rss}` : ""}`;
  }

  /**
   * 胶囊等级。内存是即时判定；CPU 要连续超阈值 sustainSeconds 才变色，
   * 避免一次峰值就闪黄 / 闪红。阈值和持续时长都来自拓展配置。
   */
  function codexPlusMemoryLevel(sample, now) {
    if (sample?.status !== "ok") return "ok";
    const cpu = Number(sample.pageCpuPercent) || 0;
    const memoryMb = (Number(sample.memoryBytes) || 0) / (1024 * 1024);
    const yellowCpu = codexPlusMemoryConfigNumber("cpuYellowPercent", 50);
    const redCpu = codexPlusMemoryConfigNumber("cpuRedPercent", 80);
    const yellowMemory = codexPlusMemoryConfigNumber("memoryYellowMb", 2048);
    const redMemory = codexPlusMemoryConfigNumber("memoryRedMb", 4096);
    const sustainMs = codexPlusMemoryConfigNumber("sustainSeconds", 30) * 1000;

    if (cpu >= yellowCpu) {
      if (!codexPlusMemoryState.yellowSince) codexPlusMemoryState.yellowSince = now;
    } else {
      codexPlusMemoryState.yellowSince = 0;
    }
    if (cpu >= redCpu) {
      if (!codexPlusMemoryState.redSince) codexPlusMemoryState.redSince = now;
    } else {
      codexPlusMemoryState.redSince = 0;
    }

    const cpuRed = codexPlusMemoryState.redSince && now - codexPlusMemoryState.redSince >= sustainMs;
    const cpuYellow = codexPlusMemoryState.yellowSince && now - codexPlusMemoryState.yellowSince >= sustainMs;
    if (cpuRed || memoryMb >= redMemory) return "danger";
    if (cpuYellow || memoryMb >= yellowMemory) return "warn";
    return "ok";
  }

  function codexPlusMemoryInstallStyle() {
    if (document.getElementById(codexPlusMemoryStyleId)) return;
    const style = document.createElement("style");
    style.id = codexPlusMemoryStyleId;
    style.dataset.codexPlusExt = codexPlusMemoryOwner;
    style.textContent = `
      /* 和用量状态栏同处 composer.below：宿主默认是竖排，这里改成一行并让各项按内容宽度排列。 */
      [data-codex-plus-ui-slot="composer.below"]{flex-direction:row;align-items:center;flex-wrap:wrap;gap:5px 16px}
      [data-codex-plus-ui-slot="composer.below"] > .codex-plus-ui-slot-item{width:auto;min-width:0}
      [data-codex-plus-ui-slot="composer.below"] #codex-plus-usage-statusline{width:auto;justify-content:flex-start;margin-top:0;padding:0}
      #${codexPlusMemoryNodeId}{display:inline-flex;align-items:center;min-width:0}
      .codex-plus-memory-capsule{display:inline-flex;align-items:center;gap:5px;padding:1px 9px 1px 7px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:999px;background:color-mix(in srgb,currentColor 7%,transparent);color:var(--color-token-text-secondary,rgba(205,205,215,.95));color:color-mix(in srgb,var(--color-token-text-primary,#dfdfdf) 78%,transparent);font:inherit;font-size:12px;line-height:17px;cursor:pointer;user-select:none;white-space:nowrap;font-variant-numeric:tabular-nums;transition:color .2s,background .2s}
      .codex-plus-memory-capsule:hover{background:color-mix(in srgb,currentColor 12%,transparent)}
      .codex-plus-memory-capsule:focus-visible{outline:2px solid color-mix(in srgb,currentColor 45%,transparent);outline-offset:2px}
      .codex-plus-memory-dot{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.65;flex:0 0 auto}
      #${codexPlusMemoryNodeId}[data-level="warn"] .codex-plus-memory-capsule{color:#c69026;border-color:color-mix(in srgb,#c69026 45%,transparent);background:color-mix(in srgb,#c69026 12%,transparent)}
      #${codexPlusMemoryNodeId}[data-level="danger"] .codex-plus-memory-capsule{color:#e5534b;border-color:color-mix(in srgb,#e5534b 50%,transparent);background:color-mix(in srgb,#e5534b 14%,transparent)}
      #${codexPlusMemoryPopoverId}{position:fixed;z-index:2147483000;max-height:min(70vh,520px);overflow:auto;box-sizing:border-box;padding:10px 12px 8px;border-radius:12px;border:1px solid var(--color-token-border-light,color-mix(in srgb,currentColor 16%,transparent));background:var(--color-token-main-surface-primary,var(--color-token-bg-primary,Canvas));color:var(--color-token-text-primary,CanvasText);box-shadow:0 12px 32px rgba(0,0,0,.28);font-size:12px;line-height:1.45}
      .codex-plus-memory-popover-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin-bottom:6px}
      .codex-plus-memory-popover-title{font-size:13px;font-weight:600}
      .codex-plus-memory-popover-time{font-size:11px;color:var(--color-token-text-secondary,currentColor);font-variant-numeric:tabular-nums}
      .codex-plus-memory-group{margin-top:8px}
      .codex-plus-memory-group-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;color:var(--color-token-text-secondary,currentColor)}
      .codex-plus-memory-group-action{border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:6px;background:color-mix(in srgb,currentColor 8%,transparent);color:inherit;padding:1px 7px;font:inherit;font-weight:400;cursor:pointer;white-space:nowrap}
      .codex-plus-memory-group-action:hover{background:color-mix(in srgb,currentColor 14%,transparent)}
      .codex-plus-memory-group-action:disabled{opacity:.6;cursor:default}
      .codex-plus-memory-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:baseline;padding:1px 0}
      .codex-plus-memory-row-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .codex-plus-memory-row-pid{color:var(--color-token-text-tertiary,currentColor);font-size:11px;font-variant-numeric:tabular-nums}
      .codex-plus-memory-row-value{font-variant-numeric:tabular-nums;text-align:right}
      .codex-plus-memory-empty{color:var(--color-token-text-tertiary,currentColor);margin-top:8px}
      .codex-plus-memory-foot{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:10px;padding-top:8px;border-top:1px solid var(--color-token-border-light,color-mix(in srgb,currentColor 12%,transparent))}
      .codex-plus-memory-reclaim{border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:8px;background:color-mix(in srgb,currentColor 8%,transparent);color:inherit;padding:4px 10px;font:inherit;cursor:pointer;white-space:nowrap}
      .codex-plus-memory-reclaim:hover{background:color-mix(in srgb,currentColor 14%,transparent)}
      .codex-plus-memory-reclaim:disabled{opacity:.6;cursor:default}
      .codex-plus-memory-result{flex:1;min-width:0;color:var(--color-token-text-secondary,currentColor);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .codex-plus-memory-note{margin-top:6px;color:var(--color-token-text-tertiary,currentColor);font-size:11px}
    `;
    document.head?.appendChild(style);
  }

  function codexPlusMemoryElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function codexPlusMemorySlotHost() {
    for (const host of codexPlusMemoryState.slotHosts) {
      if (host.isConnected) return host;
    }
    return null;
  }

  function codexPlusMemoryEnsureNode() {
    const host = codexPlusMemorySlotHost();
    if (!host) return null;
    let node = codexPlusMemoryState.node;
    if (!node) {
      node = document.createElement("div");
      node.id = codexPlusMemoryNodeId;
      node.dataset.codexPlusExt = codexPlusMemoryOwner;
      node.dataset.level = "ok";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "codex-plus-memory-capsule";
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-expanded", "false");
      button.innerHTML = '<span class="codex-plus-memory-dot" aria-hidden="true"></span><span class="codex-plus-memory-text">内存 --</span>';
      button.addEventListener("click", codexPlusMemoryTogglePopover);
      node.appendChild(button);
      codexPlusMemoryState.node = node;
    }
    if (node.parentElement !== host) host.appendChild(node);
    return node;
  }

  function codexPlusMemoryRender() {
    const node = codexPlusMemoryState.node;
    if (!node) return;
    const sample = codexPlusMemoryState.sample;
    const ok = sample?.status === "ok";
    const level = codexPlusMemoryLevel(sample, Date.now());
    codexPlusMemoryState.level = level;
    node.dataset.level = level;
    const text = node.querySelector(".codex-plus-memory-text");
    if (text) {
      text.textContent = ok
        ? `内存 ${codexPlusMemoryFormatBytes(sample.memoryBytes)} · CPU ${codexPlusMemoryFormatPercent(sample.cpuPercent)}`
        : sample?.status === "unsupported"
          ? "内存守护不可用"
          : "内存 --";
    }
    const processes = ok ? Number(sample.groups?.codex?.processes?.length) || 0 : 0;
    node.title = ok
      ? `Codex 本体 ${processes} 个进程 · 内存 ${codexPlusMemoryFormatBytes(sample.memoryBytes)} · CPU ${codexPlusMemoryFormatPercent(sample.cpuPercent)} · 页面 CPU ${codexPlusMemoryFormatPercent(sample.pageCpuPercent)}（CPU 按相邻采样差值计算）`
      : sample?.message || "内存采样暂不可用";
    if (codexPlusMemoryState.popover) codexPlusMemoryRenderPopover();
  }

  function codexPlusMemoryTogglePopover() {
    if (codexPlusMemoryState.popover) {
      codexPlusMemoryClosePopover();
    } else {
      codexPlusMemoryOpenPopover();
    }
  }

  function codexPlusMemoryOpenPopover() {
    const node = codexPlusMemoryState.node;
    if (!node) return;
    const popover = document.createElement("div");
    popover.id = codexPlusMemoryPopoverId;
    popover.dataset.codexPlusExt = codexPlusMemoryOwner;
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "内存守护");
    document.body?.appendChild(popover);
    codexPlusMemoryState.popover = popover;
    node.querySelector(".codex-plus-memory-capsule")?.setAttribute("aria-expanded", "true");
    codexPlusMemoryState.outside = (event) => {
      if (popover.contains(event.target) || node.contains(event.target)) return;
      codexPlusMemoryClosePopover();
    };
    codexPlusMemoryState.keydown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      codexPlusMemoryClosePopover();
    };
    document.addEventListener("mousedown", codexPlusMemoryState.outside, true);
    document.addEventListener("keydown", codexPlusMemoryState.keydown, true);
    codexPlusMemoryRenderPopover();
  }

  function codexPlusMemoryClosePopover() {
    codexPlusMemoryState.popover?.remove();
    codexPlusMemoryState.popover = null;
    codexPlusMemoryState.node?.querySelector(".codex-plus-memory-capsule")?.setAttribute("aria-expanded", "false");
    if (codexPlusMemoryState.outside) document.removeEventListener("mousedown", codexPlusMemoryState.outside, true);
    if (codexPlusMemoryState.keydown) document.removeEventListener("keydown", codexPlusMemoryState.keydown, true);
    codexPlusMemoryState.outside = null;
    codexPlusMemoryState.keydown = null;
  }

  function codexPlusMemoryPositionPopover() {
    const popover = codexPlusMemoryState.popover;
    const anchor = codexPlusMemoryState.node?.querySelector(".codex-plus-memory-capsule");
    if (!popover || !anchor?.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - 16);
    popover.style.width = `${width}px`;
    popover.style.left = `${Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8))}px`;
    const height = popover.offsetHeight || 260;
    popover.style.top = rect.top - height - 8 >= 8
      ? `${rect.top - height - 8}px`
      : `${rect.bottom + 8}px`;
  }

  /** 分组标题右侧的小按钮（结束残留进程 / 打开服务器页）。 */
  function codexPlusMemoryGroupAction(label, disabled, onClick) {
    const button = codexPlusMemoryElement("button", "codex-plus-memory-group-action", label);
    button.type = "button";
    button.disabled = Boolean(disabled);
    button.addEventListener("click", onClick);
    return button;
  }

  function codexPlusMemoryRenderPopover() {
    const popover = codexPlusMemoryState.popover;
    if (!popover) return;
    popover.textContent = "";
    const sample = codexPlusMemoryState.sample;

    const head = codexPlusMemoryElement("div", "codex-plus-memory-popover-head");
    head.appendChild(codexPlusMemoryElement("div", "codex-plus-memory-popover-title", "内存守护"));
    head.appendChild(codexPlusMemoryElement(
      "div",
      "codex-plus-memory-popover-time",
      sample?.sampledAt ? new Date(sample.sampledAt).toLocaleTimeString() : "",
    ));
    popover.appendChild(head);

    if (sample?.status === "ok") {
      for (const [key, label] of codexPlusMemoryGroupLabels) {
        const group = sample.groups?.[key] || {};
        const processes = Array.isArray(group.processes) ? group.processes : [];
        if (!processes.length && codexPlusMemoryOptionalGroups.has(key)) continue;
        const section = codexPlusMemoryElement("div", "codex-plus-memory-group");
        const title = codexPlusMemoryElement(
          "div",
          "codex-plus-memory-group-title",
          `${label} · ${processes.length} 个 · ${codexPlusMemoryFormatBytes(group.memoryBytes)} · CPU ${codexPlusMemoryFormatPercent(group.cpuPercent)}`,
        );
        if (key === "orphans" && processes.length) {
          title.appendChild(codexPlusMemoryGroupAction(
            codexPlusMemoryState.terminating ? "结束中…" : "结束这些进程",
            codexPlusMemoryState.terminating,
            codexPlusMemoryTerminateOrphans,
          ));
        }
        if (key === "tunnel" && processes.length) {
          title.appendChild(codexPlusMemoryGroupAction("打开服务器页", false, codexPlusMemoryOpenServers));
        }
        section.appendChild(title);
        if (!processes.length) {
          section.appendChild(codexPlusMemoryElement("div", "codex-plus-memory-empty", "无"));
        }
        for (const process of processes) {
          const row = codexPlusMemoryElement("div", "codex-plus-memory-row");
          const name = codexPlusMemoryElement("div", "codex-plus-memory-row-name", `${process.name} `);
          name.title = `${process.name}（pid ${process.pid}）`;
          name.appendChild(codexPlusMemoryElement("span", "codex-plus-memory-row-pid", `#${process.pid}`));
          row.appendChild(name);
          row.appendChild(codexPlusMemoryElement("div", "codex-plus-memory-row-value", codexPlusMemoryFormatBytes(process.memoryBytes)));
          row.appendChild(codexPlusMemoryElement("div", "codex-plus-memory-row-value", codexPlusMemoryFormatPercent(process.cpuPercent, 1)));
          section.appendChild(row);
        }
        popover.appendChild(section);
      }
    } else {
      popover.appendChild(codexPlusMemoryElement(
        "div",
        "codex-plus-memory-empty",
        sample?.message || "还没有采样到数据",
      ));
    }

    const foot = codexPlusMemoryElement("div", "codex-plus-memory-foot");
    const busy = codexPlusMemoryState.reclaiming || codexPlusMemoryState.deepReclaiming;
    const button = codexPlusMemoryElement(
      "button",
      "codex-plus-memory-reclaim",
      codexPlusMemoryState.reclaiming ? "回收中…" : "回收",
    );
    button.type = "button";
    button.disabled = busy;
    button.addEventListener("click", codexPlusMemoryReclaim);
    foot.appendChild(button);
    const deepButton = codexPlusMemoryElement(
      "button",
      "codex-plus-memory-reclaim",
      codexPlusMemoryState.deepReclaiming ? "深度回收中…" : "深度回收",
    );
    deepButton.type = "button";
    deepButton.disabled = busy;
    deepButton.addEventListener("click", codexPlusMemoryDeepReclaim);
    foot.appendChild(deepButton);
    foot.appendChild(codexPlusMemoryElement(
      "div",
      "codex-plus-memory-result",
      codexPlusMemoryState.reclaimResult,
    ));
    popover.appendChild(foot);
    popover.appendChild(codexPlusMemoryElement(
      "div",
      "codex-plus-memory-note",
      "回收只让 Codex 页面做一次 JS 垃圾回收，不结束任何进程；深度回收会重新加载当前页面。",
    ));
    codexPlusMemoryPositionPopover();
  }

  async function codexPlusMemoryReclaim() {
    if (codexPlusMemoryState.reclaiming || codexPlusMemoryState.deepReclaiming) return;
    codexPlusMemoryState.reclaiming = true;
    codexPlusMemoryState.reclaimResult = "";
    codexPlusMemoryRenderPopover();
    try {
      const result = await codexPlusMemoryHost.call("/memory/reclaim", {});
      codexPlusMemoryState.reclaimResult = codexPlusMemoryReclaimSummary(result);
    } catch (error) {
      codexPlusMemoryState.reclaimResult = `回收失败：${error?.message || error}`;
    } finally {
      codexPlusMemoryState.reclaiming = false;
      codexPlusMemoryRenderPopover();
    }
  }

  async function codexPlusMemoryDeepReclaim() {
    if (codexPlusMemoryState.reclaiming || codexPlusMemoryState.deepReclaiming) return;
    const answer = await codexPlusMemoryHost.ask({
      title: "深度回收会重新加载 Codex 页面：窗口会闪一下，后台任务继续运行；输入框里还没发送的草稿可能丢失。继续吗？",
      options: [{ value: "no", label: "取消" }, { value: "yes", label: "继续" }],
    });
    if (answer?.value !== "yes") return;
    codexPlusMemoryState.deepReclaiming = true;
    codexPlusMemoryState.reclaimResult = "";
    codexPlusMemoryRenderPopover();
    try {
      const result = await codexPlusMemoryHost.call("/memory/reclaim-deep", {});
      // 页面通常会在这条结果返回前就刷新掉；刷新后由 /memory/stats 的 lastDeepReclaim 补提示。
      const rss = codexPlusMemoryBytesChange(result?.rssBeforeBytes, result?.rssAfterBytes);
      codexPlusMemoryState.reclaimResult = rss ? `已重新加载 · 渲染进程 ${rss}` : "已重新加载 Codex 页面";
    } catch (error) {
      codexPlusMemoryState.reclaimResult = `深度回收失败：${error?.message || error}`;
    } finally {
      codexPlusMemoryState.deepReclaiming = false;
      codexPlusMemoryRenderPopover();
    }
  }

  async function codexPlusMemoryTerminateOrphans() {
    const count = Number(codexPlusMemoryState.sample?.groups?.orphans?.processes?.length) || 0;
    if (!count || codexPlusMemoryState.terminating) return;
    const answer = await codexPlusMemoryHost.ask({
      title: `结束这 ${count} 个疑似残留进程？只发送 SIGTERM，Codex 正在使用的进程不受影响。`,
      options: [{ value: "no", label: "取消" }, { value: "yes", label: "继续" }],
    });
    if (answer?.value !== "yes") return;
    codexPlusMemoryState.terminating = true;
    codexPlusMemoryState.reclaimResult = "";
    codexPlusMemoryRenderPopover();
    try {
      const result = await codexPlusMemoryHost.call("/memory/orphans/terminate", {});
      codexPlusMemoryState.reclaimResult = `已结束 ${Number(result?.terminated) || 0} 个进程`;
      codexPlusMemorySchedule(0);
    } catch (error) {
      codexPlusMemoryState.reclaimResult = `结束进程失败：${error?.message || error}`;
    } finally {
      codexPlusMemoryState.terminating = false;
      codexPlusMemoryRenderPopover();
    }
  }

  async function codexPlusMemoryOpenServers() {
    try {
      const result = await codexPlusMemoryHost.call("/manager/open", { page: "servers" });
      codexPlusMemoryHost.toast(result?.status === "ok" ? "已打开服务器页" : result?.message || "打开服务器页失败");
    } catch (error) {
      codexPlusMemoryHost.toast(`打开服务器页失败：${error?.message || error}`);
    }
  }

  /** 页面刷新后拓展会重新注入，这里补一次深度回收结果提示；每个结果只提示一次。 */
  function codexPlusMemoryNotifyDeepReclaim(sample) {
    const last = sample?.lastDeepReclaim;
    const at = Number(last?.at) || 0;
    if (!at || at === codexPlusMemoryState.lastDeepReclaimAt) return;
    codexPlusMemoryState.lastDeepReclaimAt = at;
    const rss = codexPlusMemoryBytesChange(last?.rssBeforeBytes, last?.rssAfterBytes);
    if (!rss) return;
    codexPlusMemoryState.reclaimResult = `上次深度回收：渲染进程 ${rss}`;
    codexPlusMemoryHost.toast(`深度回收完成：渲染进程 ${rss}`);
  }

  function codexPlusMemorySchedule(delay) {
    if (!codexPlusMemoryState.running) return;
    clearTimeout(codexPlusMemoryState.timer);
    codexPlusMemoryState.timer = window.setTimeout(codexPlusMemoryTick, delay);
  }

  async function codexPlusMemoryTick() {
    if (!codexPlusMemoryState.running) return;
    // 窗口不可见时不采样，但保留定时器，切回来下一拍继续。
    if (document.hidden) {
      codexPlusMemorySchedule(codexPlusMemorySampleMs);
      return;
    }
    if (codexPlusMemoryState.inFlight) {
      codexPlusMemorySchedule(codexPlusMemorySampleMs);
      return;
    }
    codexPlusMemoryState.inFlight = true;
    try {
      const sample = await codexPlusMemoryHost.call("/memory/stats", {});
      if (!codexPlusMemoryState.running) return;
      codexPlusMemoryState.sample = sample || null;
    } catch (error) {
      if (!codexPlusMemoryState.running) return;
      codexPlusMemoryState.sample = {
        status: "failed",
        message: `内存采样失败：${error?.message || error}`,
      };
    } finally {
      codexPlusMemoryState.inFlight = false;
    }
    codexPlusMemoryEnsureNode();
    codexPlusMemoryNotifyDeepReclaim(codexPlusMemoryState.sample);
    codexPlusMemoryRender();
    codexPlusMemorySchedule(codexPlusMemorySampleMs);
  }

  function startCodexPlusMemoryGuard() {
    if (codexPlusMemoryState.running) return;
    codexPlusMemoryState.running = true;
    codexPlusMemoryInstallStyle();
    codexPlusMemoryEnsureNode();
    codexPlusMemorySchedule(600);
  }

  function syncCodexPlusMemoryGuard() {
    codexPlusMemoryEnsureNode();
    codexPlusMemoryRender();
    codexPlusMemorySchedule(0);
  }

  function stopCodexPlusMemoryGuard() {
    codexPlusMemoryState.running = false;
    clearTimeout(codexPlusMemoryState.timer);
    codexPlusMemoryState.timer = 0;
    codexPlusMemoryClosePopover();
    codexPlusMemoryState.node?.remove();
    codexPlusMemoryState.node = null;
    codexPlusMemoryState.sample = null;
    codexPlusMemoryState.yellowSince = 0;
    codexPlusMemoryState.redSince = 0;
    codexPlusMemoryState.inFlight = false;
    codexPlusMemoryState.reclaiming = false;
    codexPlusMemoryState.deepReclaiming = false;
    codexPlusMemoryState.terminating = false;
    codexPlusMemoryState.reclaimResult = "";
    codexPlusMemoryState.lastDeepReclaimAt = 0;
    document.getElementById(codexPlusMemoryStyleId)?.remove();
  }

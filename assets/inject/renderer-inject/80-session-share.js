  async function refreshRecentConversationsForHost() {
    try {
      const signals = await loadOptionalCodexAppModule("app-server-manager-signals-");
      const sendRequest = Object.values(signals || {}).find((candidate) => {
        if (typeof candidate !== "function") return false;
        try {
          const source = Function.prototype.toString.call(candidate).replace(/\s+/g, "");
          return /^function[$\w]+\(e,t\)\{return[$\w]+\.sendRequest\(e,t\)\}$/.test(source);
        } catch {
          return false;
        }
      });
      if (typeof sendRequest !== "function") return false;
      await sendRequest("refresh-recent-conversations-for-host", { hostId: "local", sortKey: "updated_at" });
      return true;
    } catch (error) {
      window.__codexRecentConversationRefreshFailures = window.__codexRecentConversationRefreshFailures || [];
      window.__codexRecentConversationRefreshFailures.push(String(error?.stack || error));
      return false;
    }
  }

  /**
   * 同一时间最多显示几条 toast。
   *
   * 原来是「新 toast 顶掉旧 toast」的单例语义。拓展也能弹 toast 之后，单例会让
   * 第三方提示把「删除成功（可撤销）」这类关键反馈挤掉，所以改成有界队列：超出
   * 上限时挤掉最旧的一条，而不是最关键的当前一条。
   */
  const codexPlusToastLimit = 3;
  const codexPlusToastLifetimeMs = 10000;
  // 位置照 Codex 原生提示（sonner，codex-sonner-toaster）：右上角，标题栏下面，距顶 56px，条与条之间空 8px。
  const codexPlusToastTopPx = 56;
  const codexPlusToastGapPx = 8;

  /**
   * 按当前 DOM 顺序重排所有提示的纵向位置：最新的在最上面，旧的往下排（和原生一样），按各自实际高度错开。
   *
   * 必须在每次「新增」和「移除」之后都调用：位置只在插入那一刻算的话，一旦有
   * 人被挤掉或超时消失，剩下几条会停在自己的旧层号上，出现空档和重叠。
   */
  function layoutCodexPlusToasts() {
    let top = codexPlusToastTopPx;
    Array.from(document.querySelectorAll(".codex-delete-toast")).reverse().forEach((node) => {
      node.style.top = `${top}px`;
      top += (node.offsetHeight || 40) + codexPlusToastGapPx;
    });
  }

  /** 提示前面的小图标：成功、警告、失败各一个（Lucide 的 circle-check / triangle-alert / circle-x），info 和不传类型时没有。 */
  const codexPlusToastIcons = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
  };

  /** 移除一条提示并立刻重排剩下的。 */
  function dismissCodexPlusToast(toast) {
    toast.remove();
    layoutCodexPlusToasts();
  }

  /**
   * 显示一条提示。
   *
   * `options.type` 取 info / success / warn / error，对应 styles 里的四条配色；
   * 不传则保持原先的默认外观。`options.undoToken` 会追加「撤销」按钮——这是
   * 内部删除流程用的，拓展一般用不到。`options.durationMs` 改显示时长，给带按钮、
   * 要留时间看完再点的提示用。
   */
  function showToast(message, options = {}) {
    // 兼容旧调用点：老签名是 showToast(message, undoToken)。第二个参数传字符串
    // 时按 undoToken 处理，传对象时按新签名处理。
    const settings = typeof options === "string" ? { undoToken: options } : (options || {});
    const undoToken = settings.undoToken;
    const type = typeof settings.type === "string" ? settings.type : "";
    const live = document.querySelectorAll(".codex-delete-toast");
    // 队列满时挤掉最旧的（DOM 顺序即插入顺序）。用 dismiss 而不是裸 remove，
    // 它会顺带重排剩下几条的位置。
    if (live.length >= codexPlusToastLimit) {
      for (let index = 0; index <= live.length - codexPlusToastLimit; index += 1) {
        dismissCodexPlusToast(live[index]);
      }
    }
    const toast = document.createElement("div");
    toast.className = "codex-delete-toast";
    if (type) toast.dataset.toastType = type;
    const icon = codexPlusToastIcons[type === "warning" ? "warn" : type];
    if (icon) {
      const mark = document.createElement("span");
      mark.className = "codex-delete-toast-icon";
      mark.setAttribute("aria-hidden", "true");
      mark.innerHTML = icon;
      toast.appendChild(mark);
    }
    const text = document.createElement("span");
    text.className = "codex-delete-toast-text";
    text.textContent = message;
    toast.appendChild(text);
    if (undoToken) {
      const undo = document.createElement("button");
      undo.textContent = "撤销";
      undo.addEventListener("click", async () => {
        if (undo.disabled) return;
        undo.disabled = true;
        clearTimeout(dismissTimer);
        const result = await postJson("/undo", { undo_token: undoToken }).catch((error) => ({message: String(error)}));
        text.textContent = result?.message || (result?.status === "undone" ? "撤销完成" : "撤销失败");
        if (result?.status !== "undone") {
          undo.disabled = false;
          undo.textContent = "重试撤销";
          dismissTimer = setTimeout(() => dismissCodexPlusToast(toast), 30000);
          return;
        }
        undo.remove();
        setTimeout(() => dismissCodexPlusToast(toast), 5000);
        settings.onUndone?.();
        const refreshed = await refreshRecentConversationsForHost();
        if (!refreshed) window.location.reload();
      });
      toast.appendChild(undo);
    } else if (settings.actionLabel && typeof settings.onAction === "function") {
      const action = document.createElement("button");
      action.textContent = settings.actionLabel;
      action.addEventListener("click", async () => {
        action.disabled = true;
        try {
          await settings.onAction();
          dismissCodexPlusToast(toast);
        } catch (error) {
          showToast(String(error?.message || error), { type: "warn" });
          action.disabled = false;
        }
      });
      toast.appendChild(action);
    }
    document.body.appendChild(toast);
    // append 之后统一重排：此时这条才进入 DOM，索引才是它真实的层号。
    layoutCodexPlusToasts();
    const lifetime = Number.isFinite(settings.durationMs) && settings.durationMs > 0 ? settings.durationMs : codexPlusToastLifetimeMs;
    let dismissTimer = setTimeout(() => dismissCodexPlusToast(toast), lifetime);
    return () => dismissCodexPlusToast(toast);
  }

  function visibleElement(node) {
    if (!(node instanceof Element)) return false;
    const rect = node.getBoundingClientRect?.();
    return !!rect && rect.width > 0 && rect.height > 0;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function confirmDelete(title, hostId = "local", uncreated = false) {
    document.querySelectorAll(".codex-delete-confirm-overlay").forEach((node) => node.remove());
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.className = "codex-delete-confirm-overlay";
      overlay.innerHTML = `
        <div class="codex-delete-confirm-content" role="dialog" aria-modal="true" aria-label="删除会话">
          <div class="codex-delete-confirm-title">删除会话</div>
          <div class="codex-delete-confirm-message">删除“${escapeHtml(title)}”？${uncreated ? "这将关闭尚未创建成功的会话，无法撤销。" : hostId !== "local" ? "这将永久删除远端任务及其子任务，无法撤销。" : ""}</div>
          <div class="codex-delete-confirm-actions">
            <button type="button" data-codex-delete-cancel="true">取消</button>
            <button type="button" data-codex-delete-confirm="true">删除</button>
          </div>
        </div>
      `;
      const finish = (value, event) => {
        event?.preventDefault();
        event?.stopPropagation();
        event?.target?.blur?.();
        overlay.remove();
        resolve(value);
      };
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay || event.target.closest("[data-codex-delete-cancel]")) {
          finish(false, event);
          return;
        }
        if (event.target.closest("[data-codex-delete-confirm]")) {
          finish(true, event);
        }
      }, true);
      overlay.addEventListener("keydown", (event) => {
        if (event.key === "Escape") finish(false, event);
      }, true);
      document.body.appendChild(overlay);
      overlay.querySelector("[data-codex-delete-cancel]")?.focus();
    });
  }

  function rowHref(row) {
    return row.getAttribute("href") || row.querySelector("a")?.getAttribute("href") || "";
  }

  function isCurrentSessionRow(row, ref) {
    const currentId = locationThreadId();
    const currentIdentity = normalizedCodexThreadUuid(currentId) || currentId;
    const rowIdentity = normalizedCodexThreadUuid(ref.session_id) || ref.session_id;
    if (currentIdentity && currentIdentity !== rowIdentity) return false;
    // 新版原生 sidebarThreadRow 明确提供 active；false 不能被相同 pathname 覆盖。
    const nativeActive = row.getAttribute("data-app-action-sidebar-thread-active");
    if (nativeActive === "true" || nativeActive === "false") return nativeActive === "true";
    if (row.getAttribute("aria-current") === "page" || row.getAttribute("aria-current") === "true") return true;
    const href = rowHref(row);
    if (href) {
      try {
        const url = new URL(href, window.location.href);
        if (currentIdentity && url.href === window.location.href) return true;
      } catch {}
    }
    return !!currentIdentity && currentIdentity === rowIdentity;
  }

  function releaseDeleteFocus(row, button) {
    button.blur();
    if (row.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  /**
   * 已删除会话的侧栏行隐藏表（#2614）。
   *
   * 删除后只移除当前 DOM 行不够：通知 Codex 重读列表依赖内部模块，新版 Codex 里
   * 已找不到，Codex 内存中的列表仍含这条会话，进设置页再返回时 React 重建侧栏，
   * 它又会出现，直到重启。这里用一张样式表按原始 thread id 隐藏，React 重建出
   * 的同 id 行也一并隐藏；不走扫描调度，不会产生自喂扫描。撤销时移除对应规则。
   */
  const deletedSessionRowStyleId = "codex-plus-deleted-session-rows";
  const deletedSessionRowIds = window.__codexPlusDeletedSessionRowIds instanceof Set
    ? window.__codexPlusDeletedSessionRowIds
    : (window.__codexPlusDeletedSessionRowIds = new Set());
  // 扫描时由 JS 判定为已删会话的行打这个标记，样式表里统一隐藏（见 filterDeletedSessionRows）。
  const deletedSessionRowMarker = "data-codex-plus-deleted-session-row";

  /** 取 id 末尾的 thread uuid（兼容 `local:<uuid>`、`<host>:<uuid>` 等写法）；没有则返回空串。 */
  function deletedSessionUuid(id) {
    const match = String(id || "").trim().match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    return match ? match[1].toLowerCase() : "";
  }

  function renderDeletedSessionRowStyle() {
    let style = document.getElementById(deletedSessionRowStyleId);
    if (!deletedSessionRowIds.size) {
      style?.remove();
      return;
    }
    if (!style) {
      style = document.createElement("style");
      style.id = deletedSessionRowStyleId;
      style.setAttribute("data-codex-plus-ext", "deleted-session-rows");
      document.head.appendChild(style);
    }
    // Codex 的行属性是带前缀的编码值（`local:<thread>`），React 重建时同一会话
    // 可能换成另一种写法（裸 id / 带前缀 / 带 host 作用域）。只按删除时读到的原值
    // 精确匹配会漏掉这些变体，行就会重新出现（#2671）。thread uuid 全局唯一，
    // 用后缀匹配覆盖全部写法；拿不到 uuid 时才退回精确匹配原值。
    const rules = new Set();
    for (const id of deletedSessionRowIds) {
      const uuid = normalizedCodexThreadUuid(id);
      // uuid 后缀按不区分大小写匹配，属性里大写写法的重建行也能在首帧隐藏（#2791）。
      if (uuid) rules.add(`[data-app-action-sidebar-thread-id$="${CSS.escape(uuid)}" i]{display:none !important}`);
      else rules.add(`[data-app-action-sidebar-thread-id="${CSS.escape(id)}"]{display:none !important}`);
    }
    // 属性里看不出 uuid 的重建行（临时 client-new-thread id、只在 href / React props
    // 里带 uuid 等）由扫描打标记后隐藏（#2671）。
    rules.add(`[${deletedSessionRowMarker}="true"]{display:none !important}`);
    style.textContent = Array.from(rules).join("\n");
  }

  /** 本次页面生命周期内已成功删除的会话 uuid 集合。 */
  function deletedSessionUuids() {
    const uuids = new Set();
    for (const id of deletedSessionRowIds) {
      const uuid = deletedSessionUuid(id);
      if (uuid) uuids.add(uuid);
    }
    return uuids;
  }

  /**
   * 侧栏重建时过滤已删会话（#2671）。
   *
   * 根因：本地删除走 codex-max 后端直接删库/删文件，Codex 自己的会话列表缓存并不知道；
   * 以前靠 refresh-recent-conversations-for-host 让 Codex 重读列表，新版 Codex 已没有
   * 这个请求，于是折叠再展开项目分组时，Codex 按缓存把这条会话重新渲染出来。
   * 样式表只能按行属性匹配，这里再用与删除按钮同一套 sessionRefFromRow 解析行身份
   * （属性 / href / React props），凡是解析到已删 uuid 的行都打标记隐藏。
   * 只在标记状态变化时写属性，React 复用节点给别的会话时会把标记摘掉；
   * 标记属性不在扫描 observer 的 attributeFilter 里，不会引发自喂扫描。
   */
  function filterDeletedSessionRows() {
    const uuids = deletedSessionUuids();
    if (!uuids.size && !document.querySelector(`[${deletedSessionRowMarker}]`)) return;
    for (const row of sessionRows()) {
      const hidden = uuids.size > 0 && uuids.has(deletedSessionUuid(sessionRefFromRow(row).session_id));
      if (hidden && row.getAttribute(deletedSessionRowMarker) !== "true") row.setAttribute(deletedSessionRowMarker, "true");
      else if (!hidden && row.getAttribute(deletedSessionRowMarker) !== null) row.removeAttribute(deletedSessionRowMarker);
    }
  }

  /**
   * 在观察器回调里同步给新出现的已删会话行打隐藏标记（#2791）。
   *
   * filterDeletedSessionRows 挂在扫描里，要等 200ms 定时器再加一帧 rAF 才执行：
   * 折叠再展开项目分组时，Codex 按缓存重建出的已删会话行会先画出来、再被藏起，
   * 用户能看到「闪一下再消失」。MutationObserver 回调是微任务，在浏览器绘制下一帧
   * 之前就会执行，这里只检查本批变更里新增、或身份属性（thread id / href）变了的
   * 侧栏行，判定方式与 filterDeletedSessionRows 相同，行在首帧就不可见。
   * 没有已删记录时立即返回，平时不增加开销；标记属性不在扫描 observer 的
   * attributeFilter 里，写标记不会引发自喂扫描。
   */
  function hideDeletedSessionRowsInMutations(mutations) {
    if (!deletedSessionRowIds.size || !mutations?.length) return;
    const uuids = deletedSessionUuids();
    if (!uuids.size) return;
    const rowSelector = selectors.sidebarThread;
    const rows = new Set();
    const collect = (node) => {
      if (node?.nodeType !== 1) return;
      // 节点本身或其祖先是侧栏行（行内的链接 / 标题被替换）；以及新插入子树里的行。
      const owner = node.closest?.(rowSelector);
      if (owner) rows.add(owner);
      node.querySelectorAll?.(rowSelector)?.forEach?.((row) => rows.add(row));
    };
    for (const mutation of mutations) {
      if (mutation.type === "attributes") collect(mutation.target);
      else mutation.addedNodes?.forEach?.(collect);
    }
    for (const row of rows) {
      const hidden = uuids.has(deletedSessionUuid(sessionRefFromRow(row).session_id));
      if (hidden && row.getAttribute(deletedSessionRowMarker) !== "true") row.setAttribute(deletedSessionRowMarker, "true");
      else if (!hidden && row.getAttribute(deletedSessionRowMarker) !== null) row.removeAttribute(deletedSessionRowMarker);
    }
  }

  /**
   * 记录一条已删除会话并刷新隐藏规则，返回实际新增的 id（供撤销时移除）。
   * rawThreadId 是删除时行上的原始属性值（可能为空：行在请求期间被 React 换掉）；
   * sessionId 是后端确认删除的规范 uuid，行不在了也照样记录。
   */
  function hideDeletedSessionRows(rawThreadId, sessionId = "") {
    const added = [];
    for (const id of [rawThreadId, sessionId]) {
      if (!id || isClientNewThreadId(id) || deletedSessionRowIds.has(id)) continue;
      deletedSessionRowIds.add(id);
      added.push(id);
    }
    if (added.length) {
      renderDeletedSessionRowStyle();
      filterDeletedSessionRows();
    }
    return added;
  }

  function unhideDeletedSessionRows(rawThreadIds) {
    let changed = false;
    for (const id of rawThreadIds || []) changed = deletedSessionRowIds.delete(id) || changed;
    if (changed) {
      renderDeletedSessionRowStyle();
      filterDeletedSessionRows();
    }
  }

  // 注入脚本重跑（页面未刷新）时按已记录的 id 恢复样式表；首次加载 Set 为空，不做任何事。
  if (deletedSessionRowIds.size) renderDeletedSessionRowStyle();

  function updateDeleteButtonOffsets() {
    const offsets = sessionRows().filter((row) => row.dataset.codexDeleteRow === "true").flatMap((row) => {
      // 行里按钮的标签与文字没变时沿用上次的判定：每次扫描逐个量按钮位置会反复强制重排。
      const signature = Array.from(row.querySelectorAll("button"), (button) =>
        `${button.getAttribute("aria-label") || ""}\u0001${(button.textContent || "").trim()}`).join("\u0002");
      if (row.__codexArchiveConfirmSignature === signature) return [];
      row.__codexArchiveConfirmSignature = signature;
      let right;
      const hasArchiveConfirm = Array.from(row.querySelectorAll("button")).some((button) => {
        if (button.hasAttribute("data-codex-plus-row-action")) return false;
        const label = button.getAttribute("aria-label") || "";
        if (/^(?:归档对话|置顶对话|Archive (?:chat|thread)|Pin (?:chat|thread))$/i.test(label)) return false;
        const text = (button.textContent || "").trim();
        if (!text) return false;
        if (text === "确认") return true;
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.width <= 36 && rect.x > (right ??= row.getBoundingClientRect().right) - 50;
      });
      return [[row, hasArchiveConfirm]];
    });
    for (const [row, hasArchiveConfirm] of offsets) {
      row.classList.toggle("codex-archive-confirm-visible", hasArchiveConfirm);
    }
  }

  /**
   * 快速删除（#48）：设置「删除会话时不再确认」打开后，本机会话跳过确认弹窗。
   * 本机删除有备份并可在提示里撤销；远端 / SSH 会话是永久删除、无法撤销，始终要确认。
   */
  function sessionDeleteSkipsConfirm(hostId) {
    if (hostId !== "local") return false;
    try {
      return codexPlusSettings().sessionDeleteSkipConfirm === true;
    } catch {
      return false;
    }
  }

  function actionGroupFromRow(row) {
    return row.querySelector(`.${actionGroupClass}`);
  }

  function nativeActionButtonsFromRow(row) {
    return [...row.querySelectorAll('button,[role="button"],a')]
      .filter((node) => !node.closest(`.${actionGroupClass}`))
      .filter((node) => {
        const rect = node.getBoundingClientRect();
        if (rect.width < 12 || rect.height < 12) return false;
        const label = [
          node.getAttribute("aria-label"),
          node.getAttribute("title"),
          node.dataset?.state,
          node.textContent,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (/(pin|archive|置顶|归档)/i.test(label)) return true;
        const rowRect = row.getBoundingClientRect();
        return rect.left > rowRect.left + rowRect.width * 0.68;
      });
  }

  function syncActionGroupLayout(row, group) {
    syncActionGroupLayouts([{ row, group }]);
  }

  function syncActionGroupLayouts(entries, force = false) {
    // Batch each measurement phase across rows. A per-row write/read cycle
    // repeatedly lays out the app and delays the first resized background frame.
    const layouts = entries.filter(({ row, group }) =>
      row && group && (force || group.dataset.codexActionLayoutStable !== "true"))
      .map(({ row, group }) => {
        const rowRect = row.getBoundingClientRect();
        const nativeButtons = nativeActionButtonsFromRow(row);
        const native = nativeButtons.map(button => ({ button, rect: button.getBoundingClientRect() }))
          .filter(({ rect }) => rect.width > 0 && rect.height > 0)
          .sort((a, b) => a.rect.left - b.rect.left)[0];
        const right = native ? Math.max(28, Math.round(rowRect.right - native.rect.left + 8)) : 28;
        const titleLeft = row.querySelector(selectors.threadTitle)?.getBoundingClientRect().left || rowRect.left + 40;
        const renderScale = row.offsetWidth > 0 ? rowRect.width / row.offsetWidth : 1;
        return { row, group, native, right, effectiveRight: right, titleLeft, renderScale,
          groupWidth: Math.ceil(group.getBoundingClientRect().width || 96) };
      });
    for (const layout of layouts) {
      // 颜色与悬停态不再从原生按钮的计算样式抄：那样拿到的是静止态，悬停时
      // 既不提亮也不变底色。外观改由按钮直接套用原生类名（syncNativeSessionActionStyle）。
      layout.group.style.setProperty("--codex-session-actions-right", `${layout.right}px`);
    }
    for (const layout of layouts) {
      if (!layout.native) continue;
      const groupRight = layout.group.getBoundingClientRect().right;
      const targetRight = layout.native.rect.left - 2;
      if (Number.isFinite(groupRight) && Number.isFinite(targetRight)) {
        layout.effectiveRight = Math.max(0, layout.right +
          (groupRight - targetRight) / Math.max(0.1, layout.renderScale));
      }
    }
    for (const { group, native, effectiveRight } of layouts) {
      if (native) group.style.setProperty("--codex-session-actions-right", `${effectiveRight}px`);
    }
    for (const layout of layouts) {
      const finalGroupLeft = layout.group.getBoundingClientRect().left;
      layout.titleMaxWidth = Math.max(24,
        (finalGroupLeft - layout.titleLeft - 8) / Math.max(0.1, layout.renderScale));
    }
    for (const { row, group, effectiveRight, groupWidth, titleMaxWidth } of layouts) {
      row.style.setProperty("--codex-session-title-mask", `${effectiveRight + groupWidth + 12}px`);
      row.style.setProperty("--codex-session-title-max-width", `${titleMaxWidth}px`);
      group.dataset.codexActionLayoutStable = "true";
    }
  }

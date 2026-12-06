  // Codex++ 设置页的「会话维护」一节：修复会话索引、查看最近报告、跳到管理器会话页。
  // 语音输入、下一步建议与原生浏览器状态的服务配置已随对应功能下线。

  const codexPlusServiceSettingsState = {
    sessionIndexReport: undefined,
    sessionIndexReportLoading: false,
    sessionIndexReportError: "",
    sessionIndexRepairBusy: false,
    sessionIndexRepairMessage: "",
    sessionIndexRepairFailed: false,
    sessionManagerMessage: "",
  };

  function renderCodexPlusServiceRow(title, description, control, attrs = "") {
    return `
                <div class="codex-plus-row"${attrs}>
                  <div><div class="codex-plus-row-title">${escapeHtml(title)}</div>${description ? `<div class="codex-plus-row-description">${escapeHtml(description)}</div>` : ""}</div>
                  <div class="codex-plus-service-controls">${control}</div>
                </div>`;
  }

  function renderCodexPlusServiceStatus(text, failed, attr) {
    return `<span class="codex-plus-service-status"${attr} data-tone="${failed ? "error" : "ok"}">${escapeHtml(text || "")}</span>`;
  }

  function codexPlusFormatSessionReportTime(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return "旧版报告未记录时间";
    return new Date(value).toLocaleString("zh-CN", { hour12: false });
  }

  /** 最近一次修复报告的一行摘要（和管理器报告卡片的数字一致）。 */
  function codexPlusSessionIndexReportText(state) {
    if (state.sessionIndexReportError) return state.sessionIndexReportError;
    const report = state.sessionIndexReport;
    if (report === undefined) return "正在读取…";
    if (!report) return "还没有检查记录。";
    const count = (value) => Number(value) || 0;
    return `最后检查：${codexPlusFormatSessionReportTime(report.checkedAtMs)} · 恢复消息 ${count(report.repairedItems)} · 已存在 ${count(report.alreadyPresent)}`
      + ` · 短暂等待 ${count(report.deferredItems)} · 需核查 ${count(report.skippedItems)}`;
  }

  function renderCodexPlusSessionMaintenanceSection() {
    const state = codexPlusServiceSettingsState;
    const busy = state.sessionIndexRepairBusy;
    const report = state.sessionIndexReport;
    const rows = [
      renderCodexPlusServiceRow(
        "修复会话索引",
        "立即检查一次：只恢复有本地原文且能确认位置的消息，不改写会话归属；已打开的会话可能要重新打开才显示。",
        renderCodexPlusServiceStatus(busy ? "正在检查索引…" : state.sessionIndexRepairMessage, !busy && state.sessionIndexRepairFailed, 'data-codex-plus-session-repair-status="true"')
          + `<button type="button" class="codex-plus-action-button" data-codex-plus-session-repair="true"${busy ? " disabled" : ""}>${busy ? "正在检查…" : "修复会话索引"}</button>`,
      ),
      renderCodexPlusServiceRow("最近一次检查", codexPlusSessionIndexReportText(state), "",
        ` data-codex-plus-session-report="true" role="${state.sessionIndexReportError ? "alert" : "status"}"`),
    ];
    // 中止原因和警告单独成行，和管理器一样按需要处理的问题显示。
    if (report?.abortedReason) {
      rows.push(renderCodexPlusServiceRow("修复已中止", String(report.abortedReason), "", ' role="alert"'));
    }
    for (const warning of Array.isArray(report?.warnings) ? report.warnings : []) {
      rows.push(renderCodexPlusServiceRow("修复警告", String(warning), "", ' role="alert"'));
    }
    rows.push(renderCodexPlusServiceRow(
      "修复历史会话与移动会话目录",
      "按供应商改写会话归属、把会话移到新的项目目录，在管理工具的「会话」页里操作；移动目录前要先完全退出 Codex。",
      renderCodexPlusServiceStatus(state.sessionManagerMessage, true, 'data-codex-plus-session-manager-status="true"')
        + `<button type="button" class="codex-plus-action-button" data-codex-plus-session-open-manager="true">在管理工具中打开</button>`,
    ));
    return `
            <section class="codex-plus-settings-section" aria-label="会话维护" data-codex-plus-settings-catalog="section" data-codex-plus-service-section="session-maintenance">
              <h2 class="codex-plus-settings-section-title">会话维护</h2>
              <div class="codex-plus-settings-card">${rows.join("")}</div>
            </section>`;
  }

  /** 设置页第一次画到「会话维护」时读一次最近的报告；之后靠修复结果更新，不轮询。 */
  function codexPlusEnsureSessionIndexReportLoaded() {
    const state = codexPlusServiceSettingsState;
    if (state.sessionIndexReport !== undefined || state.sessionIndexReportLoading) return;
    state.sessionIndexReportLoading = true;
    void Promise.resolve()
      .then(() => postJson("/session-index/report", {}))
      .then((result) => {
        if (result?.status === "ok") {
          state.sessionIndexReport = result.report && typeof result.report === "object" ? result.report : null;
          state.sessionIndexReportError = "";
        } else {
          state.sessionIndexReportError = result?.message || "读取会话索引修复报告失败";
        }
      }, (error) => {
        state.sessionIndexReportError = error?.message || "读取会话索引修复报告失败";
      })
      .then(() => {
        state.sessionIndexReportLoading = false;
        refreshCodexPlusServiceSection("session-maintenance");
      });
  }

  async function repairCodexPlusSessionIndex() {
    const state = codexPlusServiceSettingsState;
    if (state.sessionIndexRepairBusy) return;
    state.sessionIndexRepairBusy = true;
    state.sessionIndexRepairMessage = "";
    refreshCodexPlusServiceSection("session-maintenance");
    try {
      const result = await postJson("/session-index/repair", {});
      if (result?.status === "ok") {
        if (result.report && typeof result.report === "object") {
          state.sessionIndexReport = result.report;
          state.sessionIndexReportError = "";
        }
        state.sessionIndexRepairMessage = result.message || "检查完成";
        state.sessionIndexRepairFailed = false;
      } else {
        state.sessionIndexRepairMessage = result?.message || "修复会话索引失败";
        state.sessionIndexRepairFailed = true;
      }
    } catch (error) {
      state.sessionIndexRepairMessage = error?.message || "修复会话索引失败";
      state.sessionIndexRepairFailed = true;
    } finally {
      state.sessionIndexRepairBusy = false;
      refreshCodexPlusServiceSection("session-maintenance");
    }
  }

  async function openCodexPlusSessionsInManager() {
    const state = codexPlusServiceSettingsState;
    let result;
    try {
      result = await postJson("/manager/open", { page: "sessions" });
    } catch (error) {
      result = { status: "failed", message: error?.message || String(error) };
    }
    state.sessionManagerMessage = result?.status === "ok" ? "" : (result?.message || "打开管理工具失败");
    refreshCodexPlusServiceSection("session-maintenance");
  }

  /** 清单分组后面接的服务配置节；只有「会话」组有「会话维护」。 */
  function renderCodexPlusServiceSettingsAfterGroup(groupId) {
    if (groupId !== "chat") return "";
    // 渲染完再读报告：读完要按 data-codex-plus-service-section 找到这一节重画。
    setTimeout(codexPlusEnsureSessionIndexReportLoaded, 0);
    return renderCodexPlusSessionMaintenanceSection();
  }

  /** 重建一节；焦点在节内的按钮上时，重建后放回同一个元素。 */
  function refreshCodexPlusServiceSection(section) {
    document.querySelectorAll(`[data-codex-plus-service-section="${section}"]`).forEach((node) => {
      const active = document.activeElement && node.contains(document.activeElement) ? document.activeElement : null;
      const focusAttr = active ? [...active.attributes].find((attr) => attr.name.startsWith("data-codex-plus-")) : null;
      node.insertAdjacentHTML("afterend", renderCodexPlusSessionMaintenanceSection());
      const next = node.nextElementSibling;
      node.remove();
      if (focusAttr && next) next.querySelector(`[${focusAttr.name}="${CSS.escape(focusAttr.value)}"]`)?.focus({ preventScroll: true });
    });
  }

  /** 设置页 change 事件：本节没有输入框，留给清单里的开关处理。 */
  function handleCodexPlusServiceSettingsChange() {
    return false;
  }

  /** 设置页 click 事件里本节的按钮。处理了返回 true。 */
  function handleCodexPlusServiceSettingsClick(target) {
    if (target?.closest?.("[data-codex-plus-session-repair]")) {
      void repairCodexPlusSessionIndex();
      return true;
    }
    if (target?.closest?.("[data-codex-plus-session-open-manager]")) {
      void openCodexPlusSessionsInManager();
      return true;
    }
    return false;
  }

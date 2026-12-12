  /**
   * 宿主平台能力，不是可停用的拓展：页面启动时挂一个内部实例（host:session-title），只用公开的 ctx 接口。
   * 同页重复注入时先卸下上一份；旧版注入留下的内置拓展实例也一并卸下，免得和独立包重复运行。
   */
  function startCodexPlusSessionTitleService() {
    for (const handle of [window.__codexPlusSessionTitleService, ...(window.__codexPlusBuiltinExtensionHandles?.values?.() || [])]) {
      try { handle?.dispose(); } catch {}
    }
    window.__codexPlusBuiltinExtensionHandles = null;
    window.__codexPlusSessionTitleService = codexPlusCreateExtension(
      { id: "host:session-title", apply: codexPlusSessionTitleExtension },
      { scriptKey: "host:session-title" },
    );
  }

  /**
   * 会话标题中间件：会话第一轮结束后，若有拓展挂了 `session/title` 中间件，
   * 以 { sessionId, title, firstMessage, lastMessage } 跑一遍链，结果的 title 与原标题不同就改名。
   * 每个会话只处理一次（本页面生命周期内）；没有中间件时什么也不做，也不启动会话观察。
   */
  function codexPlusSessionTitleExtension(ctx) {
    const handled = new Set();
    const firstMessages = new Map();
    let watching = null;
    const sync = () => {
      const wanted = codexPlusExtensionInterceptors.has("session/title");
      if (wanted && !watching) {
        watching = ctx.on("session/event", (event, { sessionId }) => {
          if (event?.type === "user/message" && !firstMessages.has(sessionId)) firstMessages.set(sessionId, String(event.data?.text ?? ""));
          if (event?.type !== "turn/complete" || handled.has(sessionId)) return;
          handled.add(sessionId);
          void codexPlusRunSessionTitle(sessionId, firstMessages.get(sessionId) ?? "", String(event.data?.lastMessage ?? ""));
        });
      } else if (!wanted && watching) {
        watching();
        watching = null;
      }
    };
    ctx.on("extensions/changed", sync);
    ctx.setTimeout(sync, 0);
  }

  async function codexPlusRunSessionTitle(sessionId, firstMessage, lastMessage) {
    const query = codexPlusServices.get("sessionQuery")?.value;
    const sessions = codexPlusServices.get("sessions")?.value;
    if (!query || !sessions) return;
    try {
      const title = String((await query.readTitle(sessionId)) ?? "");
      const result = await Promise.race([
        Promise.resolve(codexPlusRunWaterfall("session/title", { sessionId, title, firstMessage, lastMessage })),
        new Promise((resolve) => setTimeout(() => resolve(null), 30000)),
      ]);
      const next = String(result?.title ?? "").trim();
      if (next && next !== title) await sessions.rename(sessionId, next.slice(0, 120));
    } catch (error) {
      codexPlusMarkExtensionFailure("host:session-title", String(error?.stack || error?.message || error));
    }
  }

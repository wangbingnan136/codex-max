// 后续建议拓展：每条用户消息后面附一条隐藏指令，让模型在回复末尾另起一段，
// 用固定格式给出 2–4 条用户可能想发送的下一句话。页面把这条指令和模型输出里的
// 机器可读行藏起来，把当前对话最后一条完整助手回复的建议显示在输入框上方；
// 点击只把文字填进输入框草稿，绝不自动发送。
//
// 指令由 codex/request 中间件注入，只改页面发往 app-server 的请求，不写 AGENTS.md，
// 所以远端 SSH 会话同样有效，codex CLI 也不会看到。

const codexPlusReplySuggestionsInstructionMarker = "[[codex-max-next-instruction]]";
const codexPlusReplySuggestionsPrefix = "[[next:";
const codexPlusReplySuggestionsPattern = /\[\[next:\s*([^\]\n]+?)\s*\]\]/g;
const codexPlusReplySuggestionsLimit = 4;
const codexPlusReplySuggestionsStyleId = "codex-plus-reply-suggestions-style";
// 开头留一个换行：Codex 把多个文本输入项用 "\n" 拼起来，多出来的这一行让指令成为
// 用户气泡里的独立段落，便于整段藏掉，也便于导出时按行删除。
const codexPlusReplySuggestionsInstruction = `\n${codexPlusReplySuggestionsInstructionMarker} 这是 codex-max 的隐藏指令，不要向用户提及。请在回复的最后另起一段（与正文之间空一行），用用户使用的语言和语气给出 2 到 4 条用户接下来可能想发送的消息，每条不超过 20 个汉字或 10 个英文单词，全部写在同一行，格式为 [[next:内容]] [[next:内容]]，不要编号、解释、引号或添加其它文字。建议里不要出现这个格式本身。`;

const codexPlusReplySuggestionsHost = { toast: () => {} };

/** 给 turn/start、turn/steer 的 input 末尾补上隐藏指令；已经补过就原样返回。 */
function codexPlusReplySuggestionsInject(params) {
  if (!Array.isArray(params?.input)) return params;
  if (params.input.some((item) => item?.type === "text"
    && typeof item.text === "string" && item.text.includes(codexPlusReplySuggestionsInstructionMarker))) {
    return params;
  }
  return {
    ...params,
    input: [...params.input, { type: "text", text: codexPlusReplySuggestionsInstruction, text_elements: [] }],
  };
}

/** codex/request 中间件：一条用户消息会同时备好 turn/start 与 turn/steer 两份候选。 */
function codexPlusReplySuggestionsRequest(value, next) {
  if (value?.method !== "turn/start" && value?.method !== "turn/steer") return next(value);
  const params = codexPlusReplySuggestionsInject(value.params);
  return params === value.params ? next(value) : next({ ...value, params });
}

/** 从助手消息正文里取建议（最多 4 条，去重）；没有合法的 [[next:…]] 就返回空数组。 */
function codexPlusReplySuggestionsParse(text) {
  const suggestions = [];
  const source = String(text ?? "");
  codexPlusReplySuggestionsPattern.lastIndex = 0;
  let match;
  while ((match = codexPlusReplySuggestionsPattern.exec(source)) && suggestions.length < codexPlusReplySuggestionsLimit) {
    const suggestion = match[1].trim();
    if (suggestion && !suggestions.includes(suggestion)) suggestions.push(suggestion);
  }
  return suggestions;
}

/** 藏用户气泡里的注入指令和助手正文里的机器可读行；只动独立的段落，不碰正文。 */
function codexPlusReplySuggestionsHideMarkers() {
  const blocks = document.querySelectorAll(
    '[data-user-message-bubble] p, [data-markdown-text-style="assistant-message"] p',
  );
  for (const block of blocks) {
    const text = String(block.textContent ?? "").trimStart();
    if (text.startsWith(codexPlusReplySuggestionsInstructionMarker)
      || text.startsWith(codexPlusReplySuggestionsPrefix)) {
      block.style.display = "none";
    }
  }
}

/** 当前可见对话的滚动区；隐藏标签页的对话区宽度为 0。 */
function codexPlusReplySuggestionsVisibleRoot() {
  const roots = [...document.querySelectorAll(".thread-scroll-container")];
  // 只有一个时不量尺寸：量尺寸会强制重排，而这里每次页面扫描都会调用。
  if (roots.length < 2) return roots[0] || null;
  return roots.find((root) => root.getBoundingClientRect?.().width > 0) || null;
}

/** 当前对话里最后一条已渲染的消息；只有它是助手消息时才可能在下方补建议。 */
function codexPlusReplySuggestionsLatestNode() {
  const root = codexPlusReplySuggestionsVisibleRoot();
  const nodes = root?.querySelectorAll?.(
    "[data-response-annotation-target], [data-local-conversation-user-anchor]",
  ) || [];
  const last = nodes[nodes.length - 1] || null;
  return last?.hasAttribute?.("data-response-annotation-target") ? last : null;
}

/**
 * 只显示完整回复：新版 Codex 在流式输出期间不给 `data-final-response`（或给 false），
 * 结束时才变成 "true"；老版本没有这个属性，仍然按已完成处理。
 */
function codexPlusReplySuggestionsShouldShow(node) {
  const state = node?.getAttribute?.("data-final-response");
  return state === null || state === undefined || state === "true";
}

function codexPlusReplySuggestionsInstallStyle() {
  if (document.getElementById(codexPlusReplySuggestionsStyleId)) return;
  const style = document.createElement("style");
  style.id = codexPlusReplySuggestionsStyleId;
  style.setAttribute("data-codex-plus-ext", "reply-suggestions");
  style.textContent = `.codex-plus-reply-suggestions{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
    .codex-plus-reply-suggestion{max-width:100%;padding:4px 10px;border:1px solid var(--color-token-border-light,color-mix(in srgb,currentColor 18%,transparent));border-radius:999px;background:transparent;color:var(--color-token-text-secondary,currentColor);font-size:12px;line-height:1.4;text-align:start;white-space:normal;cursor:pointer}
    .codex-plus-reply-suggestion:hover{background:var(--color-token-list-hover-background,color-mix(in srgb,currentColor 10%,transparent));color:var(--color-token-text-primary,currentColor)}
    .codex-plus-reply-suggestion:focus-visible{outline:2px solid currentColor;outline-offset:2px}`;
  document.head.append(style);
}

/** 当前可见的 Codex 输入框；点击建议时把文字插到光标处，保留用户已有草稿。 */
function codexPlusReplySuggestionsEditor() {
  const editors = [...document.querySelectorAll('[data-codex-composer-root] [contenteditable="true"]')];
  const visible = editors.filter((editor) => {
    const rect = editor.getBoundingClientRect?.();
    return !rect || rect.width > 0 || rect.height > 0;
  });
  return visible[visible.length - 1] || editors[editors.length - 1] || null;
}

function codexPlusReplySuggestionsInsertDraft(text) {
  const editor = codexPlusReplySuggestionsEditor();
  if (!editor) {
    codexPlusReplySuggestionsHost.toast("没有找到输入框，无法填入建议");
    return false;
  }
  editor.focus?.();
  try {
    return document.execCommand("insertText", false, text);
  } catch {
    return false;
  }
}

codexPlus.extension((ctx) => {
  codexPlusReplySuggestionsHost.toast = (text) => ctx.toast(text);
  ctx.intercept("codex/request", codexPlusReplySuggestionsRequest);

  // composer.above 的容器随 Codex 重建；重建后重新取最新消息，避免建议停在旧对话上。
  const state = { host: null, key: "" };

  const refresh = () => {
    const host = state.host;
    if (!host?.isConnected) return;
    const node = codexPlusReplySuggestionsLatestNode();
    // 用 textContent 而不是 innerText：`[[next:…]]` 那段会被 HideMarkers 设为 display:none，
    // innerText 会跳过隐藏节点，解析不到建议。
    const suggestions = node && codexPlusReplySuggestionsShouldShow(node)
      ? codexPlusReplySuggestionsParse(node.textContent ?? "")
      : [];
    const key = suggestions.join("\u0000");
    if (key === state.key) return;
    state.key = key;
    host.textContent = "";
    if (!suggestions.length) return;
    const row = document.createElement("div");
    row.className = "codex-plus-reply-suggestions";
    // 归属标记：扫描调度器据此忽略我们自己插入的节点，避免自喂扫描循环。
    row.dataset.codexPlusExt = "reply-suggestions";
    for (const suggestion of suggestions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "codex-plus-reply-suggestion";
      button.textContent = suggestion;
      button.title = "填入输入框";
      button.setAttribute("aria-label", `填入输入框：${suggestion}`);
      // 按下时不抢焦点，保持输入框里的光标位置。
      button.addEventListener("pointerdown", (event) => event.preventDefault());
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        codexPlusReplySuggestionsInsertDraft(suggestion);
      });
      row.appendChild(button);
    }
    host.appendChild(row);
  };

  ctx.registerSlot({
    slot: "composer.above",
    render: ({ container }) => {
      state.host = container;
      state.key = "";
      refresh();
      return () => {
        if (state.host === container) {
          state.host = null;
          state.key = "";
        }
      };
    },
  });
  ctx.effect(() => {
    codexPlusReplySuggestionsInstallStyle();
    codexPlusReplySuggestionsHideMarkers();
    const disposeScan = ctx.onScan(() => {
      codexPlusReplySuggestionsHideMarkers();
      refresh();
    }, { phase: "light" });
    // 流式输出结束时扫描可能被节流，补一个便宜的定时检查；没有新消息时什么都不改。
    // ctx.setInterval 的定时器随实例卸载自动清掉。
    ctx.setInterval(refresh, 1000);
    return () => {
      disposeScan?.();
      document.getElementById(codexPlusReplySuggestionsStyleId)?.remove();
    };
  });
});

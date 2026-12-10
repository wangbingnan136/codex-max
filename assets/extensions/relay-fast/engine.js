// 闪电加速纯逻辑引擎（与 DOM / codexPlus 运行时解耦，供 main.js 与单元测试共用）。

const RELAY_FAST_DEFAULT_PATTERN =
  "(?:^|[\\s/:_·.-])(?:gpt-|o[134](?:$|[\\s/:_·.-])|codex-auto-review)|(?:sol|astra|terra|luna)(?:$|[\\s/:_·.-])";
const RELAY_FAST_RESERVED_PROVIDERS = new Set(["", "openai", "amazon-bedrock", "amazonbedrock"]);
const RELAY_FAST_DOWNGRADE_TTL_MS = 12 * 60 * 60 * 1000;
const RELAY_FAST_REPLY_SUGGESTION_MARKER = "[[codex-max-next-instruction]]";

function relayFastNormalizeTier(tier, fallback = "ultrafast") {
  const value = String(tier || "").trim().toLowerCase();
  if (value === "ultrafast" || value === "fast" || value === "off") return value;
  return fallback;
}

function relayFastNextTier(currentTier) {
  const tier = relayFastNormalizeTier(currentTier, "ultrafast");
  if (tier === "ultrafast") return "fast";
  if (tier === "fast") return "off";
  return "ultrafast";
}

function relayFastIsRelayProvider(provider) {
  const normalized = String(provider || "").trim().toLowerCase();
  return !RELAY_FAST_RESERVED_PROVIDERS.has(normalized);
}

function relayFastCompilePattern(pattern) {
  const source = typeof pattern === "string" && pattern.trim() ? pattern.trim() : RELAY_FAST_DEFAULT_PATTERN;
  try {
    return new RegExp(source, "i");
  } catch {
    return new RegExp(RELAY_FAST_DEFAULT_PATTERN, "i");
  }
}

function relayFastMatchesModel(modelName, pattern) {
  const value = String(modelName || "").trim();
  if (!value) return false;
  return relayFastCompilePattern(pattern).test(value);
}

/**
 * 计算降级记忆的作用域 key：
 * - Magpie 路由组（auto/*、group/*）内部可能混绑不同套餐账号，按完整模型名隔离；
 * - 固定渠道前缀（<provider>/<model>）同一渠道共享同一套账号套餐，按渠道前缀记忆；
 * - 无前缀模型按 `${provider}:${model}` 记忆。
 */
function relayFastScopeKey(modelName, providerName = "") {
  const raw = String(modelName || "").trim().toLowerCase();
  if (!raw) return String(providerName || "relay").trim().toLowerCase() || "relay";
  const slash = raw.indexOf("/");
  if (slash > 0) {
    const prefix = raw.slice(0, slash);
    if (prefix === "auto" || prefix === "group") return raw;
    return prefix;
  }
  const provider = String(providerName || "").trim().toLowerCase();
  return provider ? `${provider}:${raw}` : raw;
}

function relayFastIsScopeDowngraded(downgradedMap, scopeKey, now = Date.now()) {
  if (!downgradedMap || typeof downgradedMap !== "object" || !scopeKey) return false;
  const at = Number(downgradedMap[scopeKey]);
  if (!Number.isFinite(at) || at <= 0) return false;
  return now - at < RELAY_FAST_DOWNGRADE_TTL_MS;
}

/**
 * 解析当前模型最终实际发送的档位：
 * - 用户选了 ultrafast，但该渠道已记录“套餐不支持 ultrafast” -> 自动降级为 fast（绝不降为 off 普通模式）；
 * - 其余按用户所选档位返回。
 */
function relayFastResolveEffectiveTier({ desiredTier, downgradedMap, scopeKey, autoDowngrade = true, now = Date.now() }) {
  const desired = relayFastNormalizeTier(desiredTier, "ultrafast");
  if (desired === "ultrafast" && autoDowngrade !== false && relayFastIsScopeDowngraded(downgradedMap, scopeKey, now)) {
    return { effectiveTier: "fast", downgraded: true };
  }
  return { effectiveTier: desired, downgraded: false };
}

/**
 * 判断失败轮次的报错是否属于“上游套餐或接口不支持 ultrafast”：
 * - 排除限流(429)、容量满载、余额/额度耗尽、上下文超长、鉴权失效、断网与用户主动中止；
 * - 命中明确的 ultrafast / service_tier / 套餐权限拒绝文案；
 * - 若该渠道尚未成功跑通过 ultrafast，也兼容 codex2api 等反代透传的泛化 400 Bad Request。
 */
function relayFastIsUnsupportedError(errorText, isVerifiedUltrafast = false) {
  const text = String(errorText || "").trim();
  if (!text) return false;

  const nonTierFailure =
    /(?:rate[_ -]?limit|too many requests|\b429\b|at capacity|server[_ -]?overloaded|overloaded|insufficient[_ -]?quota|quota[_ -]?exceeded|billing|context[_ -]?length|maximum context|max[_ -]?tokens|image[_ -]?url|unauthorized|invalid[_ -]?api[_ -]?key|\b401\b|econnrefused|etimedout|enotfound|network error|socket hang up|stream was interrupted|turn[_ -]?aborted|余额不足|额度不足|上下文超长)/i;
  if (nonTierFailure.test(text)) return false;

  if (/(?:ultrafast|service[_ -]?tier|speed[_ -]?tier)/i.test(text)) {
    return true;
  }

  const planRejected =
    /(?:plan|subscription|entitlement|pro\s*(?:100|200)?|coding\s+plan|套餐|订阅|等级)[^.\n]{0,90}(?:not\s+support|unsupported|not\s+available|unavailable|not\s+eligible|ineligible|require|only\s+available|不支持|不可用|未开放|仅对|仅限)/i.test(text) ||
    /(?:not\s+support|unsupported|not\s+available|unavailable|not\s+eligible|requires?)[^.\n]{0,60}(?:plan|pro\b|tier|套餐)/i.test(text);
  if (planRejected) return true;

  if (!isVerifiedUltrafast) {
    if (/(?:\b(?:http|status(?:\s+code)?)\s*[:=]?\s*(?:400|422)\b|"detail"\s*:\s*"bad request"|\binvalid_request_error\b|^bad request$)/i.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * 将生效档位写入发往 codex app-server 的请求参数（turn/start 或 thread/start）：
 * - ultrafast -> serviceTier: "ultrafast"（若原请求带 serviceTierForTurn 则同步设为 "ultrafast"，否则删掉以免冲突）；
 * - fast      -> serviceTier: "priority"（实测 app-server 的 serviceTierForTurn 只认目录 id "priority"，统一传 "priority" 确保 HTTP 稳定发出 service_tier="priority"）；
 * - off       -> 仅当该会话之前由本拓展注入过加速档位时，显式写回 "default" 清除会话粘性加速；否则原样放行。
 */
function relayFastApplyToTurnParams(params, effectiveTier, threadWasInjected = false) {
  if (!params || typeof params !== "object") return { params, injected: false };
  const tier = relayFastNormalizeTier(effectiveTier, "off");

  if (tier === "off") {
    if (!threadWasInjected) return { params, injected: false };
    return {
      params: { ...params, serviceTier: "default", serviceTierForTurn: "default" },
      injected: false,
    };
  }

  const wireTier = tier === "ultrafast" ? "ultrafast" : "priority";
  const next = { ...params, serviceTier: wireTier };
  if (Object.prototype.hasOwnProperty.call(next, "serviceTierForTurn")) {
    if (next.serviceTierForTurn != null) {
      next.serviceTierForTurn = wireTier;
    } else {
      delete next.serviceTierForTurn;
    }
  }
  return { params: next, injected: true };
}

/** 提取重发所需的干净用户输入，剥离 reply-suggestions 拓展注入的尾部隐藏指令以免重复叠加。 */
function relayFastCleanInputForRetry(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item) => {
      if (!item || typeof item !== "object") return false;
      if (item.type === "text" && typeof item.text === "string" && item.text.includes(RELAY_FAST_REPLY_SUGGESTION_MARKER)) {
        return false;
      }
      return true;
    })
    .map((item) => ({ ...item }));
}

/**
 * 从输入框的模型选择器按钮文案与公开模型目录反推当前选中的模型 slug。
 * 注意优先级：按钮当前显示的文字（用户刚在下拉框切的新模型）必须高于会话上一轮缓存的旧 threadModel，
 * 否则 GPT 开加速聊到一半切到 DeepSeek / Gemini 时界面仍会按旧 GPT 显示闪电。
 */
function relayFastResolveUiModel({ buttonText = "", threadModel = "", catalog = null }) {
  const label = String(buttonText || "").trim();
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const metadata = catalog?.modelMetadata && typeof catalog.modelMetadata === "object" ? catalog.modelMetadata : {};

  if (label && models.length) {
    const lowered = label.toLowerCase();
    let bestSlug = "";
    let bestScore = 0;
    for (const slug of models) {
      const displayName = String(metadata[slug]?.displayName || "").trim();
      for (const candidate of [displayName, slug, slug.includes("/") ? slug.slice(slug.indexOf("/") + 1) : ""]) {
        const token = candidate.trim().toLowerCase();
        if (!token) continue;
        const score = lowered.startsWith(token)
          ? token.length + 1000
          : lowered.includes(token)
            ? token.length
            : 0;
        if (score > bestScore) {
          bestSlug = slug;
          bestScore = score;
        }
      }
    }
    if (bestSlug) return bestSlug;
  }

  if (label) return label;
  if (threadModel) return threadModel;
  return String(catalog?.model || catalog?.default_model || "").trim();
}

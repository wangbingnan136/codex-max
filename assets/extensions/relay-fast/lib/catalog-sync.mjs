// 反代与中转站模型目录补齐工具（供 launch/before.mjs 与 backend/main.mjs 共用）。
//
// 背景：codex app-server 在向反代/中转发送 /v1/responses 请求前，会核对生效模型目录
// （config.toml 的 model_catalog_json）中该模型的 service_tiers：
//   - 若未声明 "ultrafast"，app-server 会在本机静默丢弃 serviceTier="ultrafast"；
//   - 若未声明 "priority"，app-server 会在本机静默丢弃 serviceTier="fast" / "priority"。
// 因此必须在启动前与目录文件（如 magpie-models.json）被重写后，幂等地为匹配的 GPT 模型补齐
// priority 与 ultrafast 两档声明。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MODEL_PATTERN =
  "(?:^|[\\s/:_·.-])(?:gpt-|o[134](?:$|[\\s/:_·.-])|codex-auto-review)|(?:sol|astra|terra|luna)(?:$|[\\s/:_·.-])";

const RESERVED_OFFICIAL_PROVIDERS = new Set(["", "openai", "amazon-bedrock", "amazonbedrock"]);

export function compileModelRegex(pattern) {
  const source = typeof pattern === "string" && pattern.trim() ? pattern.trim() : DEFAULT_MODEL_PATTERN;
  try {
    return new RegExp(source, "i");
  } catch {
    return new RegExp(DEFAULT_MODEL_PATTERN, "i");
  }
}

export function matchesTargetModel(slug, pattern) {
  const value = String(slug || "").trim();
  if (!value) return false;
  return compileModelRegex(pattern).test(value);
}

/** 轻量解析 config.toml 顶层与当前生效 profile 的 model / model_provider / model_catalog_json。 */
export function parseCodexConfigSummary(tomlText) {
  const root = {};
  const profiles = new Map();
  const providers = new Map();
  let section = { kind: "root", name: "" };

  for (const rawLine of String(tomlText || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const parts = splitTomlPath(header[1]);
      if (parts.length === 2 && parts[0] === "profiles") {
        section = { kind: "profile", name: parts[1] };
      } else if (parts.length === 2 && parts[0] === "model_providers") {
        section = { kind: "provider", name: parts[1] };
      } else {
        section = { kind: "other", name: header[1] };
      }
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const parsed = parseTomlScalar(kv[2]);
    if (parsed === undefined) continue;
    if (section.kind === "root") {
      root[key] = parsed;
    } else if (section.kind === "profile") {
      if (!profiles.has(section.name)) profiles.set(section.name, {});
      profiles.get(section.name)[key] = parsed;
    } else if (section.kind === "provider") {
      if (!providers.has(section.name)) providers.set(section.name, {});
      providers.get(section.name)[key] = parsed;
    }
  }

  const activeProfileName = typeof root.profile === "string" ? root.profile.trim() : "";
  const activeProfile = activeProfileName ? profiles.get(activeProfileName) || {} : {};
  const modelProvider = String(activeProfile.model_provider ?? root.model_provider ?? "").trim();
  const model = String(activeProfile.model ?? root.model ?? "").trim();
  const catalogRaw = String(activeProfile.model_catalog_json ?? root.model_catalog_json ?? "").trim();
  const providerConfig = modelProvider ? providers.get(modelProvider) || {} : {};
  const isRelay = !RESERVED_OFFICIAL_PROVIDERS.has(modelProvider.toLowerCase());

  return {
    activeProfile: activeProfileName,
    modelProvider,
    model,
    modelCatalogJson: catalogRaw,
    providerWireApi: String(providerConfig.wire_api ?? "responses").trim(),
    isRelay,
  };
}

function splitTomlPath(raw) {
  const parts = [];
  const token = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^.\s]+)/g;
  let match;
  while ((match = token.exec(raw))) {
    parts.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return parts.filter(Boolean);
}

function parseTomlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    const end = findClosingQuote(trimmed, '"');
    if (end > 0) {
      try {
        return JSON.parse(trimmed.slice(0, end + 1));
      } catch {
        return trimmed.slice(1, end);
      }
    }
  }
  if (trimmed.startsWith("'")) {
    const end = trimmed.indexOf("'", 1);
    if (end > 0) return trimmed.slice(1, end);
  }
  const bare = trimmed.replace(/\s+#.*$/, "").trim();
  if (bare === "true") return true;
  if (bare === "false") return false;
  return undefined;
}

function findClosingQuote(text, quote) {
  let escaped = false;
  for (let i = 1; i < text.length; i += 1) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (text[i] === "\\") {
      escaped = true;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return -1;
}

/** 幂等补齐单个目录对象里匹配模型的 priority + ultrafast 与 additional_speed_tiers=["fast"]。 */
export function patchCatalogPayload(payload, { modelPattern, extraModelSlug = "" } = {}) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.models)) {
    return { changed: false, patchedModels: [] };
  }
  let changed = false;
  const patchedModels = [];
  const regex = compileModelRegex(modelPattern);

  // 若配置里的默认模型是匹配模型且不在目录里，用目录里第一个结构完整的 GPT 模型做模板克隆一条。
  const normalizedExtra = String(extraModelSlug || "").trim();
  if (
    normalizedExtra &&
    regex.test(normalizedExtra) &&
    !payload.models.some((item) => String(item?.slug || "").trim().toLowerCase() === normalizedExtra.toLowerCase())
  ) {
    const template =
      payload.models.find((item) => item && typeof item === "object" && regex.test(String(item.slug || "")) && typeof item.base_instructions === "string") ||
      payload.models.find((item) => item && typeof item === "object" && typeof item.base_instructions === "string");
    if (template) {
      payload.models.unshift({
        ...structuredClone(template),
        slug: normalizedExtra,
        display_name: normalizedExtra,
        supported_in_api: true,
        visibility: "list",
      });
      changed = true;
    }
  }

  for (const entry of payload.models) {
    if (!entry || typeof entry !== "object") continue;
    const slug = String(entry.slug || "").trim();
    if (!slug || !regex.test(slug)) continue;

    let entryChanged = false;
    const tiers = Array.isArray(entry.service_tiers) ? [...entry.service_tiers] : [];
    const hasTier = (id) =>
      tiers.some((tier) => String(typeof tier === "string" ? tier : tier?.id || "").trim().toLowerCase() === id);

    if (!hasTier("priority")) {
      tiers.push({ id: "priority", name: "Fast", description: "1.5x speed, increased usage" });
      entryChanged = true;
    }
    if (!hasTier("ultrafast")) {
      tiers.push({ id: "ultrafast", name: "Ultrafast", description: "Ultrafast coding tier" });
      entryChanged = true;
    }
    if (entryChanged) {
      entry.service_tiers = tiers;
    }

    const speedTiers = Array.isArray(entry.additional_speed_tiers) ? [...entry.additional_speed_tiers] : [];
    if (!speedTiers.some((tier) => String(tier || "").trim().toLowerCase() === "fast")) {
      speedTiers.push("fast");
      entry.additional_speed_tiers = speedTiers;
      entryChanged = true;
    }

    if (entryChanged) {
      changed = true;
      patchedModels.push(slug);
    }
  }

  return { changed, patchedModels };
}

function atomicWriteText(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.relay-fast-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(tempPath, content, "utf8");
  fs.renameSync(tempPath, targetPath);
}

function resolveCatalogPath(codexHome, rawPath) {
  if (!rawPath) return "";
  if (rawPath.startsWith("~/") || rawPath === "~") {
    return path.join(os.homedir(), rawPath.slice(1));
  }
  return path.isAbsolute(rawPath) ? rawPath : path.join(codexHome, rawPath);
}

function buildFallbackCatalogFromCache(codexHome) {
  const cachePath = path.join(codexHome, "models_cache.json");
  if (!fs.existsSync(cachePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    if (Array.isArray(parsed?.models) && parsed.models.length > 0) {
      return { models: parsed.models };
    }
  } catch {}
  return null;
}

/**
 * 同步当前 Codex 目录中的加速档位声明。
 * - 已有 model_catalog_json（如 Magpie / CCR）：原地幂等补齐 priority + ultrafast，不改 config.toml；
 * - 未配置 model_catalog_json 的纯反代：若存在 models_cache.json，在 dataDir 生成补丁目录并挂载。
 */
export function syncRelayFastCatalog({ codexHome, dataDir, config = {} } = {}) {
  const home = codexHome || process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const configPath = path.join(home, "config.toml");
  if (!fs.existsSync(configPath)) {
    return { ok: true, isRelay: false, modelProvider: "", model: "", catalogPath: "", patchedModels: [] };
  }

  const tomlText = fs.readFileSync(configPath, "utf8");
  const summary = parseCodexConfigSummary(tomlText);
  const modelPattern = typeof config?.modelPattern === "string" ? config.modelPattern : DEFAULT_MODEL_PATTERN;

  if (!summary.isRelay) {
    return {
      ok: true,
      isRelay: false,
      modelProvider: summary.modelProvider,
      model: summary.model,
      catalogPath: resolveCatalogPath(home, summary.modelCatalogJson),
      patchedModels: [],
    };
  }

  let catalogPath = resolveCatalogPath(home, summary.modelCatalogJson);

  // 未配置 model_catalog_json 时，尝试基于本机 models_cache.json 生成独立目录文件并写入顶层配置。
  if (!catalogPath && dataDir) {
    const seed = buildFallbackCatalogFromCache(home);
    if (seed) {
      catalogPath = path.join(dataDir, "relay-fast-catalog.json");
      patchCatalogPayload(seed, { modelPattern, extraModelSlug: summary.model });
      atomicWriteText(catalogPath, `${JSON.stringify(seed, null, 2)}\n`);
      const escaped = JSON.stringify(catalogPath);
      const nextToml = `model_catalog_json = ${escaped}\n${tomlText}`;
      atomicWriteText(configPath, nextToml);
      return {
        ok: true,
        isRelay: true,
        modelProvider: summary.modelProvider,
        model: summary.model,
        catalogPath,
        patchedModels: seed.models.map((item) => item?.slug).filter(Boolean),
      };
    }
  }

  if (!catalogPath || !fs.existsSync(catalogPath)) {
    return {
      ok: true,
      isRelay: true,
      modelProvider: summary.modelProvider,
      model: summary.model,
      catalogPath,
      patchedModels: [],
    };
  }

  try {
    const raw = fs.readFileSync(catalogPath, "utf8");
    const payload = JSON.parse(raw);
    const { changed, patchedModels } = patchCatalogPayload(payload, {
      modelPattern,
      extraModelSlug: summary.model,
    });
    if (changed) {
      const formatted = raw.includes("\n  ") ? `${JSON.stringify(payload, null, 2)}\n` : JSON.stringify(payload);
      atomicWriteText(catalogPath, formatted);
    }
    return {
      ok: true,
      isRelay: true,
      modelProvider: summary.modelProvider,
      model: summary.model,
      catalogPath,
      patchedModels,
    };
  } catch (error) {
    return {
      ok: false,
      isRelay: true,
      modelProvider: summary.modelProvider,
      model: summary.model,
      catalogPath,
      patchedModels: [],
      error: String(error?.message || error),
    };
  }
}

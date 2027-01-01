

use std::collections::{HashMap, HashSet};


use std::path::{Path, PathBuf};



use serde_json::{Map, Value, json};

const BASE_URL_ENV_KEYS: &[&str] = &[
    "CODEX_PLUS_OPENAI_BASE_URL",
    "CODEX_PLUS_BASE_URL",
    "OPENAI_BASE_URL",
    "OPENAI_API_BASE_URL",
    "OPENAI_API_BASE",
    "OPENAI_API_URL",
];

const API_KEY_ENV_KEYS: &[&str] = &[
    "CODEX_PLUS_OPENAI_API_KEY",
    "CODEX_PLUS_API_KEY",
    "OPENAI_API_KEY",
];

#[derive(Debug, Clone)]
struct ModelSource {
    source_id: String,
    source_type: String,
    name: String,
    base_url: String,
    api_key: String,
}

#[derive(Debug, Default)]
struct CodexConfig {
    root: HashMap<String, String>,
    profiles: HashMap<String, HashMap<String, String>>,
    model_providers: HashMap<String, HashMap<String, String>>,
    effective_model: String,
}

pub async fn read_codex_model_catalog() -> Value {
    let home = codex_home_dir();
    let env = std::env::vars_os()
        .filter_map(|(name, value)| {
            let name = name.into_string().ok()?;
            Some((name, value.to_string_lossy().into_owned()))
        })
        .collect::<HashMap<_, _>>();
    let client = match crate::http_client::proxied_client("codex-max/1.0") {
        Ok(client) => client,
        Err(error) => {
            return json!({
                "status": "failed",
                "path": home.join("config.toml").to_string_lossy(),
                "message": error.to_string(),
                "service_tier": config_service_tier_value(&home),
                "model": "",
                "effective_config_model": "",
                "model_provider": "",
                "provider_name": "",
                "default_model": "",
                "models": [],
                "modelMetadata": {},
                "sources": [],
                "responses_api": responses_api_status("unknown", "", "")
            });
        }
    };
    read_codex_model_catalog_from_home(&home, &env, client).await
}

/// 只报告实际配置中显式声明的模型，并考虑当前启用的 profile。
pub(crate) fn effective_config_model(contents: &str) -> String {
    let Ok(config) = contents.parse::<toml::Value>() else {
        return String::new();
    };
    let Some(root) = config.as_table() else {
        return String::new();
    };
    let profile = match root.get("profile") {
        Some(profile) => {
            let Some(profile) = profile.as_str() else {
                return String::new();
            };
            let Some(profile) = root
                .get("profiles")
                .and_then(toml::Value::as_table)
                .and_then(|profiles| profiles.get(profile))
                .and_then(toml::Value::as_table)
            else {
                return String::new();
            };
            Some(profile)
        }
        None => None,
    };
    profile
        .and_then(|profile| profile.get("model"))
        .or_else(|| root.get("model"))
        .and_then(toml::Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

fn model_ui_metadata_map(models: &[String]) -> Value {
    model_ui_metadata_map_with_overrides(models, "")
}

fn model_ui_metadata_map_with_overrides(_models: &[String], _user_json: &str) -> Value {
    // 内置模型元数据随供应商配置一起移除；只用 config.toml 里 model_catalog_json 自带的元数据。
    Value::Object(Map::new())
}

pub async fn read_codex_model_catalog_from_home(
    home: &Path,
    env: &HashMap<String, String>,
    client: reqwest::Client,
) -> Value {
    let config_path = home.join("config.toml");
    let auth_api_key = read_codex_auth_api_key(&home.join("auth.json"));
    let (config, effective, error) = load_codex_config(&config_path);
    let mut model = string_value(effective.get("model"));
    let mut model_provider = string_value(effective.get("model_provider"));
    let (resolved_provider, provider_config) =
        provider_config_for_model_provider(&config, &model_provider);
    if model_provider.is_empty() && !resolved_provider.is_empty() {
        model_provider = resolved_provider;
    }
    let provider_name = provider_config
        .as_ref()
        .and_then(|provider| provider.get("name"))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| model_provider.clone());

    if let Some(error) = error.as_ref().filter(|error| *error != "missing") {
        return json!({
            "status": "failed",
            "path": config_path.to_string_lossy(),
            "message": error,
            "service_tier": service_tier_value(&effective),
            "model": model,
            "effective_config_model": config.effective_model,
            "model_provider": model_provider,
            "provider_name": provider_name,
            "default_model": "",
            "models": [],
            "modelMetadata": {},
            "sources": [],
            "responses_api": responses_api_status("unknown", "", "")
        });
    }

    let mut sources = model_sources_from_environment(env, &auth_api_key);
    if error.is_none() {
        if let Some(source) = model_source_from_config(&config, &effective, env, &auth_api_key) {
            if sources
                .iter()
                .all(|existing| trim_url(&existing.base_url) != trim_url(&source.base_url))
            {
                sources.push(source);
            }
        }
    }

    let mut source_statuses = Vec::new();
    let mut models = Vec::new();
    for source in sources.iter() {
        let (source_models, mut source_status) = fetch_models_from_source(&client, source).await;
        source_status["responses_api"] = responses_api_status("unknown", "", "");
        models.extend(source_models);
        source_statuses.push(source_status);
    }
    let (catalog_models, catalog_metadata, catalog_status) =
        models_from_config_model_catalog_json(home, &effective);
    models.extend(catalog_models);
    if let Some(status) = catalog_status {
        source_statuses.push(status);
    }

    models = unique_strings(models);
    if model.is_empty() {
        model = string_value(effective.get("default_model"));
    }
    let default_model = if models.iter().any(|item| item == &model) {
        model.clone()
    } else {
        models.first().cloned().unwrap_or_default()
    };
    let status = if !models.is_empty() {
        "ok"
    } else if !source_statuses.is_empty()
        && source_statuses
            .iter()
            .any(|source| source.get("status").and_then(Value::as_str) == Some("failed"))
    {
        "failed"
    } else if error.as_deref() == Some("missing") {
        "missing"
    } else {
        "not_configured"
    };
    let responses_api = preferred_responses_api_status(&source_statuses);
    let mut model_metadata = model_ui_metadata_map(&models);
    for (model, fields) in catalog_metadata {
        model_metadata[model] = fields;
    }

    json!({
        "status": status,
        "path": config_path.to_string_lossy(),
        "service_tier": service_tier_value(&effective),
        "model": model,
        "effective_config_model": config.effective_model,
        "model_provider": model_provider,
        "provider_name": provider_name,
        "default_model": default_model,
        "models": models,
        "modelMetadata": model_metadata,
        "sources": source_statuses,
        "responses_api": responses_api
    })
}

fn codex_home_dir() -> PathBuf {
    crate::codex_home::default_codex_home_dir()
}

// 读取 config.toml（含 profile 覆盖）里生效的 service_tier；未配置时返回 null。
fn service_tier_value(effective: &HashMap<String, String>) -> Value {
    let tier = string_value(effective.get("service_tier"));
    if tier.is_empty() {
        Value::Null
    } else {
        Value::String(tier)
    }
}

fn config_service_tier_value(home: &Path) -> Value {
    let (_, effective, _) = load_codex_config(&home.join("config.toml"));
    service_tier_value(&effective)
}

fn load_codex_config(path: &Path) -> (CodexConfig, HashMap<String, String>, Option<String>) {
    let contents = match std::fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return (
                CodexConfig::default(),
                HashMap::new(),
                Some("missing".to_string()),
            );
        }
        Err(error) => {
            return (
                CodexConfig::default(),
                HashMap::new(),
                Some(error.to_string()),
            );
        }
    };
    let config = parse_codex_config(&contents);
    let mut effective = config.root.clone();
    if let Some(profile) = config.root.get("profile") {
        if let Some(profile_values) = config.profiles.get(profile) {
            effective.extend(profile_values.clone());
        }
    }
    (config, effective, None)
}

fn parse_codex_config(contents: &str) -> CodexConfig {
    let mut config = CodexConfig {
        effective_model: effective_config_model(contents),
        ..CodexConfig::default()
    };
    let mut section = ConfigSection::Root;
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            section = ConfigSection::from_header(trimmed.trim_matches(&['[', ']'][..]));
            continue;
        }
        let Some((key, value)) = trimmed.split_once('=') else {
            continue;
        };
        let key = key.trim().to_string();
        let value = unquote_toml_string(value);
        match &section {
            ConfigSection::Root => {
                config.root.insert(key, value);
            }
            ConfigSection::Profile(name) => {
                config
                    .profiles
                    .entry(name.clone())
                    .or_default()
                    .insert(key, value);
            }
            ConfigSection::ModelProvider(name) => {
                config
                    .model_providers
                    .entry(name.clone())
                    .or_default()
                    .insert(key, value);
            }
            ConfigSection::Other => {}
        }
    }
    config
}

#[derive(Debug, Clone)]
enum ConfigSection {
    Root,
    Profile(String),
    ModelProvider(String),
    Other,
}

impl ConfigSection {
    fn from_header(header: &str) -> Self {
        if let Some(name) = header.strip_prefix("profiles.") {
            return Self::Profile(name.trim_matches('"').to_string());
        }
        if let Some(name) = header.strip_prefix("model_providers.") {
            return Self::ModelProvider(name.trim_matches('"').to_string());
        }
        Self::Other
    }
}

fn read_codex_auth_api_key(path: &Path) -> String {
    let Ok(contents) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let Ok(payload) = serde_json::from_str::<Value>(&contents) else {
        return String::new();
    };
    for key in [
        "OPENAI_API_KEY",
        "api_key",
        "apikey",
        "access_token",
        "token",
    ] {
        let value = payload
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        if !value.is_empty() {
            return value.to_string();
        }
    }
    String::new()
}

fn provider_config_for_model_provider(
    config: &CodexConfig,
    model_provider: &str,
) -> (String, Option<HashMap<String, String>>) {
    if !model_provider.is_empty() {
        return (
            model_provider.to_string(),
            config.model_providers.get(model_provider).cloned(),
        );
    }
    if config.model_providers.len() == 1 {
        if let Some((name, provider)) = config.model_providers.iter().next() {
            return (name.clone(), Some(provider.clone()));
        }
    }
    (model_provider.to_string(), None)
}

fn model_sources_from_environment(
    env: &HashMap<String, String>,
    auth_api_key: &str,
) -> Vec<ModelSource> {
    let base_url = first_env_value(env, BASE_URL_ENV_KEYS);
    if base_url.is_empty() {
        return Vec::new();
    }
    let api_key = first_env_value(env, API_KEY_ENV_KEYS);
    vec![ModelSource {
        source_id: "env:openai-compatible".to_string(),
        source_type: "environment".to_string(),
        name: "Environment".to_string(),
        base_url,
        api_key: if api_key.is_empty() {
            auth_api_key.to_string()
        } else {
            api_key
        },
    }]
}

fn model_source_from_config(
    config: &CodexConfig,
    effective: &HashMap<String, String>,
    env: &HashMap<String, String>,
    auth_api_key: &str,
) -> Option<ModelSource> {
    let model_provider = string_value(effective.get("model_provider"));
    let (resolved_provider, provider_config) =
        provider_config_for_model_provider(config, &model_provider);
    let provider_config = provider_config?;
    let base_url = string_value(provider_config.get("base_url"));
    if base_url.is_empty() {
        return None;
    }
    let name = string_value(provider_config.get("name"));
    let api_key = provider_api_key(&provider_config, env, auth_api_key);
    Some(ModelSource {
        source_id: format!(
            "config:{}",
            if resolved_provider.is_empty() {
                &name
            } else {
                &resolved_provider
            }
        ),
        source_type: "config".to_string(),
        name: if name.is_empty() {
            resolved_provider
        } else {
            name
        },
        base_url,
        api_key,
    })
}

fn provider_api_key(
    provider_config: &HashMap<String, String>,
    env: &HashMap<String, String>,
    auth_api_key: &str,
) -> String {
    for key in [
        "experimental_bearer_token",
        "api_key",
        "apikey",
        "bearer_token",
        "token",
    ] {
        let value = string_value(provider_config.get(key));
        if !value.is_empty() {
            return value;
        }
    }
    for key in [
        "env_key",
        "api_key_env",
        "api_key_env_var",
        "key_env",
        "bearer_token_env",
    ] {
        let env_name = string_value(provider_config.get(key));
        if !env_name.is_empty() {
            let value = first_env_value(env, &[&env_name]);
            if !value.is_empty() {
                return value;
            }
        }
    }
    let env_key = first_env_value(env, API_KEY_ENV_KEYS);
    if env_key.is_empty() {
        auth_api_key.to_string()
    } else {
        env_key
    }
}

/// 单个模型列表请求的整体预算（发请求 + 读响应体）。模型列表是小体量非流式响应，
/// 30 秒足够；此前请求没有任何超时，上游不响应时管理器的「获取模型」会永久挂起。
const MODELS_FETCH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

async fn fetch_models_from_source(
    client: &reqwest::Client,
    source: &ModelSource,
) -> (Vec<String>, Value) {
    fetch_models_from_source_with_timeout(client, source, MODELS_FETCH_TIMEOUT).await
}

async fn fetch_models_from_source_with_timeout(
    client: &reqwest::Client,
    source: &ModelSource,
    timeout: std::time::Duration,
) -> (Vec<String>, Value) {
    let (models, status, _) = fetch_models_payload_from_source(client, source, timeout).await;
    (models, status)
}

/// 拉一次模型列表，除了模型名和状态，还带回解析好的响应体（拿到模型时才有），
/// 供「从上游同步上下文窗口 / 思考等级」读模型元数据（#2807）。请求、超时、错误判定与
/// [`fetch_models_from_source_with_timeout`] 完全相同，不另发请求。
async fn fetch_models_payload_from_source(
    client: &reqwest::Client,
    source: &ModelSource,
    timeout: std::time::Duration,
) -> (Vec<String>, Value, Option<Value>) {
    let endpoint = models_endpoint(&source.base_url);
    let mut safe_source = json!({
        "id": source.source_id,
        "type": source.source_type,
        "name": source.name,
        "base_url": safe_url_for_status(&source.base_url),
        "endpoint": safe_url_for_status(&endpoint),
        "auth": if source.api_key.is_empty() { "missing" } else { "present" },
    });
    if endpoint.is_empty() {
        safe_source["status"] = json!("failed");
        safe_source["message"] = json!("Missing base URL");
        safe_source["models"] = json!(0);
        return (Vec::new(), safe_source, None);
    }

    let mut request = client
        .get(&endpoint)
        .header(reqwest::header::ACCEPT, "application/json");
    if !source.api_key.is_empty() {
        request = request.bearer_auth(&source.api_key);
    }

    match tokio::time::timeout(timeout, async move {
        let response = request.send().await?;
        let status = response.status().as_u16();
        let bytes = crate::http_client::read_response_bytes_limited(response, 4 * 1024 * 1024).await?;
        Ok::<_, anyhow::Error>((status, bytes))
    })
    .await
    {
        Err(_elapsed) => {
            let (models, status) = failed_source(
                safe_source,
                format!(
                    "上游 {} 秒内未返回模型列表（已超时中断）",
                    timeout.as_secs()
                ),
            );
            (models, status, None)
        }
        Ok(Err(error)) => {
            let (models, status) = failed_source(safe_source, error.to_string());
            (models, status, None)
        }
        Ok(Ok((status_code, bytes))) => {
            let body = String::from_utf8_lossy(&bytes);
            let (models, status) = interpret_models_response(
                status_code,
                &body,
                safe_source,
            );
            let payload = if models.is_empty() {
                None
            } else {
                serde_json::from_str::<Value>(body.trim()).ok()
            };
            (models, status, payload)
        }
    }
}

fn interpret_models_response(
    status_code: u16,
    body: &str,
    mut safe_source: Value,
) -> (Vec<String>, Value) {
    let payload = serde_json::from_str::<Value>(body.trim()).ok();
    if !(200..300).contains(&status_code) {
        return failed_source(
            safe_source,
            format!("HTTP {status_code}{}", upstream_error_detail(body)),
        );
    }
    let Some(payload) = payload else {
        return failed_source(
            safe_source,
            format!(
                "HTTP {status_code} 响应不是有效 JSON{}",
                upstream_error_detail(body)
            ),
        );
    };
    // 业务错误信封优先于模型列表判定：网关在错误态下可能回一个占位或部分
    // 列表（issue 复现：{"code":401,"success":false,"data":[{"id":"..."}]}），
    // 先看列表会把它当成「获取成功」，用户看到成功但实际令牌已失效。
    // 反过来不会误伤正常响应——business_error_message 只认 success=false /
    // code∉{0,200} / error 非空，标准 OpenAI 响应三者都没有。
    if let Some(message) = business_error_message(&payload) {
        return failed_source(safe_source, message);
    }
    let models = unique_strings(parse_model_payload(&payload));
    if !models.is_empty() {
        safe_source["status"] = json!("ok");
        safe_source["models"] = json!(models.len());
        return (models, safe_source);
    }
    // HTTP 200 且无业务错误信封：维持既有语义，按“网关可达但 0 个模型”处理
    safe_source["status"] = json!("ok");
    safe_source["models"] = json!(0);
    (Vec::new(), safe_source)
}

fn failed_source(mut source: Value, message: String) -> (Vec<String>, Value) {
    source["status"] = json!("failed");
    source["message"] = json!(message);
    source["models"] = json!(0);
    source["responses_api"] = responses_api_status("unknown", "", "");
    (Vec::new(), source)
}

/// 部分网关用 HTTP 200 + 业务信封承载失败。智谱 Codex 专属端点（/api/v1）在 key
/// 缺失或无效时返回 `{"code":401,"msg":"令牌已过期或验证不正确","success":false}`，
/// HTTP 状态仍是 200，此前只认状态码，这类失败被解析成“0 个模型”，报错完全不
/// 指向真因（#2190）。只在模型列表解析为空时才判信封——能取到数据就优先信数据，
/// 避免误伤非标成功响应。
fn business_error_message(payload: &Value) -> Option<String> {
    let object = payload.as_object()?;
    let envelope_failed = match object.get("success").and_then(Value::as_bool) {
        Some(success) => !success,
        None => {
            numeric_business_code(object.get("code")).is_some_and(|failed| failed)
                || object.get("error").is_some_and(|error| !error.is_null())
        }
    };
    if !envelope_failed {
        return None;
    }
    message_from_payload(object)
}

/// `code` 字段是否落在失败档：数字（含字符串数字）且不等于 0/200 视为失败，
/// 0 是常见的“成功”码，200 是 OpenAI 系成功码。非数字 code 不参与判定。
fn numeric_business_code(code: Option<&Value>) -> Option<bool> {
    let code = code?;
    let code = code.as_i64().or_else(|| {
        code.as_str()
            .and_then(|code| code.trim().parse::<i64>().ok())
    })?;
    Some(code != 0 && code != 200)
}

/// 从错误体对象里提取人话原因，兼容 OpenAI 系 `{"error":{"message":...}}`、
/// 智谱 `{"msg":...}`、xAI `{"error":"..."}` 等形态。
fn message_from_payload(object: &Map<String, Value>) -> Option<String> {
    for key in ["error", "msg", "message"] {
        let Some(value) = object.get(key).filter(|value| !value.is_null()) else {
            continue;
        };
        let text = match value {
            Value::String(text) => Some(text.trim().to_string()),
            Value::Object(nested) => nested
                .get("message")
                .and_then(Value::as_str)
                .map(|text| text.trim().to_string()),
            _ => None,
        };
        if let Some(text) = text.filter(|text| !text.is_empty()) {
            return Some(text);
        }
    }
    None
}

/// 非 2xx（或非 JSON）时把上游错误体里的原因带进报错（如
/// `HTTP 401：Incorrect API key provided`）。此前只报 "HTTP 401"，key 失效、
/// 地址填错、套餐未开通全靠用户猜。
fn upstream_error_detail(body: &str) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let detail = serde_json::from_str::<Value>(trimmed)
        .ok()
        .and_then(|payload| message_from_payload(payload.as_object()?))
        .unwrap_or_else(|| truncate_for_message(trimmed));
    format!("：{detail}")
}

/// 报错信息里附带的响应体上限，避免上游回一整页 HTML 时把 UI 提示撑爆。
fn truncate_for_message(text: &str) -> String {
    const MAX_CHARS: usize = 200;
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() <= MAX_CHARS {
        return text;
    }
    let mut truncated: String = text.chars().take(MAX_CHARS).collect();
    truncated.push('…');
    truncated
}

fn responses_api_status(status: &str, endpoint: &str, message: &str) -> Value {
    json!({
        "status": status,
        "endpoint": endpoint,
        "message": message
    })
}

fn preferred_responses_api_status(sources: &[Value]) -> Value {
    let statuses = sources
        .iter()
        .filter_map(|source| source.get("responses_api"))
        .collect::<Vec<_>>();
    for wanted in ["unsupported", "supported", "failed"] {
        if let Some(status) = statuses
            .iter()
            .find(|status| status.get("status").and_then(Value::as_str) == Some(wanted))
        {
            return (*status).clone();
        }
    }
    responses_api_status("unknown", "", "")
}

fn models_endpoint(base_url: &str) -> String {
    let base_url = base_url.trim();
    let mut base = safe_url_for_status(base_url).trim_end_matches('/').to_string();
    if base.is_empty() {
        return String::new();
    }
    // 已有路径（/v1、/v1beta/openai…）直接拼 /models；只有域名时补 /v1；结尾 # 表示不补版本前缀。
    let skip_version_prefix = base_url.strip_suffix('#').is_some_and(|url| !url.contains(['?', '#']));
    if base.to_ascii_lowercase().ends_with("/chat/completions") {
        base.truncate(base.len() - "/chat/completions".len());
    }
    if base.to_ascii_lowercase().ends_with("/models") {
        return base;
    }
    let origin_only = base.split_once("://").map_or(!base.contains('/'), |(_, rest)| !rest.contains('/'));
    if origin_only && !skip_version_prefix { format!("{base}/v1/models") } else { format!("{base}/models") }
}

#[test]
fn models_endpoint_honors_only_a_trailing_route_marker_without_leaking_credentials() {
    for (base, path) in [
        ("https://example.test#", "/models"),
        ("https://user@example.test/#", "/models"),
        ("https://example.test#fragment", "/v1/models"),
        ("https://example.test?key=hidden#", "/v1/models"),
        ("https://example.test/custom#", "/custom/models"),
    ] {
        assert_eq!(models_endpoint(base), format!("https://example.test{path}"));
    }
}

/// 上游在模型列表里给了端点 / 输出模态时（OpenRouter、ofox 这类聚合站），只留能用的：
/// 能按**这家供应商实际会发的协议**聊天，或能生图（`images/`，生图下拉仍要用这份名单）。
/// 视频、转写、语音合成、嵌入、决策这类模型选进 Agent 只会 400（#3325）。
///
/// 端点必须和协议对得上：只声明 `/v1/responses` 的模型写进 Chat Completions 的供应商，
/// 选中就只会 400（请求体形状取自 `relay.protocol`，不会因为模型支持就改协议）。
/// `protocol` 为 `None` 的来源（环境变量、`config.toml`）不知道协议，保持宽松的旧判据。
fn openai_style_entry_is_usable(
    object: &Map<String, Value>,
) -> bool {
    if let Some(endpoints) = object.get("supported_endpoints").and_then(Value::as_array) {
        let endpoints: Vec<&str> = endpoints.iter().filter_map(Value::as_str).collect();
        if !endpoints.is_empty() {
            let usable = usable_endpoint_marks();
            return endpoints.iter().any(|endpoint| {
                let endpoint = endpoint.to_ascii_lowercase();
                usable.iter().any(|mark| endpoint.contains(mark))
            });
        }
    }
    let modalities = object
        .get("architecture")
        .and_then(|architecture| architecture.get("output_modalities"))
        .or_else(|| object.get("output_modalities"))
        .and_then(Value::as_array);
    if let Some(modalities) = modalities {
        let modalities: Vec<&str> = modalities.iter().filter_map(Value::as_str).collect();
        if !modalities.is_empty() {
            return modalities
                .iter()
                .any(|modality| matches!(modality.to_ascii_lowercase().as_str(), "text" | "image"));
        }
    }
    true
}

/// 这家供应商的协议能用哪些端点。`images/` 一律保留：生图模型的名单也来自同一个 `model_list`，
/// 它们在聊天列表里另有名字规则拦着。
fn usable_endpoint_marks() -> &'static [&'static str] {
    // config.toml / 环境变量来源不知道协议，保持宽松判据。
    &["chat/completions", "responses", "messages", "images/"]
}

fn parse_model_payload(
    payload: &Value,
) -> Vec<String> {
    if let Some(array) = payload.as_array() {
        return array
            .iter()
            .filter_map(|item| {
                item.as_str().map(str::to_string).or_else(|| {
                    item.as_object().and_then(|object| {
                        // Gemini 模型列表会混入仅支持 embedContent / predict 的非聊天模型；
                        // 显式给了 supportedGenerationMethods 时只留支持 generateContent 的。
                        if let Some(methods) = object
                            .get("supportedGenerationMethods")
                            .and_then(Value::as_array)
                        {
                            if !methods.is_empty()
                                && !methods
                                    .iter()
                                    .any(|m| m.as_str() == Some("generateContent"))
                            {
                                return None;
                            }
                        }
                        if !openai_style_entry_is_usable(object) {
                            return None;
                        }
                        ["id", "model", "name"]
                            .iter()
                            .filter_map(|key| {
                                object
                                    .get(*key)
                                    .and_then(Value::as_str)
                                    .map(|value| model_id_from_field(key, value))
                                    .filter(|value| !value.is_empty())
                            })
                            .next()
                            .map(ToString::to_string)
                    })
                })
            })
            .collect();
    }
    let Some(object) = payload.as_object() else {
        return Vec::new();
    };
    for key in ["data", "models", "items"] {
        if let Some(value) = object.get(key) {
            let nested = parse_model_payload(value);
            if !nested.is_empty() {
                return nested;
            }
        }
    }
    ["id", "model", "name"]
        .iter()
        .filter_map(|key| {
            object
                .get(*key)
                .and_then(Value::as_str)
                .map(|value| model_id_from_field(key, value))
                .filter(|value| !value.is_empty())
        })
        .next()
        .map(|value| vec![value.to_string()])
        .unwrap_or_default()
}

/// 模型 ID 字段取值。Gemini 的列表把 ID 放在 `name` 字段且带 `models/` 前缀
/// （如 `models/gemini-2.5-pro`），剥掉前缀让 ID 与请求体里的 `model` 值一致。
fn model_id_from_field<'a>(key: &str, value: &'a str) -> &'a str {
    let value = value.trim();
    if key == "name" {
        value.strip_prefix("models/").unwrap_or(value)
    } else {
        value
    }
}

fn models_from_config_model_catalog_json(
    home: &Path,
    effective: &HashMap<String, String>,
) -> (Vec<String>, Map<String, Value>, Option<Value>) {
    let raw_path = string_value(effective.get("model_catalog_json"));
    if raw_path.is_empty() {
        return (Vec::new(), Map::new(), None);
    }
    let path = resolve_config_path(home, &raw_path);
    let safe_path = path.to_string_lossy().to_string();
    let contents = match std::fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(error) => {
            return (
                Vec::new(),
                Map::new(),
                Some(json!({
                    "id": "config:model_catalog_json",
                    "type": "model_catalog_json",
                    "name": "Codex model catalog",
                    "path": safe_path,
                    "status": "failed",
                    "message": error.to_string(),
                    "models": 0,
                    "responses_api": responses_api_status("unknown", "", "")
                })),
            );
        }
    };
    let payload = match serde_json::from_str::<Value>(&contents) {
        Ok(payload) => payload,
        Err(error) => {
            return (
                Vec::new(),
                Map::new(),
                Some(json!({
                    "id": "config:model_catalog_json",
                    "type": "model_catalog_json",
                    "name": "Codex model catalog",
                    "path": safe_path,
                    "status": "failed",
                    "message": error.to_string(),
                    "models": 0,
                    "responses_api": responses_api_status("unknown", "", "")
                })),
            );
        }
    };
    let models = unique_strings(parse_model_catalog_json_models(&payload));
    let metadata = payload["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|entry| catalog_model_visible_in_api(entry))
        .filter_map(|entry| {
            let slug = entry.get("slug")?.as_str()?.trim();
            if slug.is_empty() {
                return None;
            }
            Some((slug.to_string(), catalog_entry_ui_metadata(entry)))
        })
        .collect();
    let count = models.len();
    (
        models,
        metadata,
        Some(json!({
            "id": "config:model_catalog_json",
            "type": "model_catalog_json",
            "name": "Codex model catalog",
            "path": safe_path,
            "status": "ok",
            "models": count,
            "responses_api": responses_api_status("unknown", "", "")
        })),
    )
}

/// 把 model_catalog_json 的条目（Codex 原生 snake_case）转成管理器 / 注入层读的 UI 元数据。
/// 条目里没写的名称、描述、默认推理档不凭空补，交给原生描述符。
fn catalog_entry_ui_metadata(entry: &Value) -> Value {
    let levels: Vec<Value> = entry
        .get("supported_reasoning_levels")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|level| {
            let effort = level.get("effort")?.as_str()?.trim();
            (!effort.is_empty()).then(|| {
                json!({
                    "reasoningEffort": effort,
                    "description": level.get("description").and_then(Value::as_str).unwrap_or("")
                })
            })
        })
        .collect();
    let mut ui = json!({
        "supportedReasoningEfforts": levels,
        "additionalSpeedTiers": entry.get("additional_speed_tiers").cloned().unwrap_or_else(|| json!([])),
        "serviceTiers": entry.get("service_tiers").cloned().unwrap_or_else(|| json!([])),
    });
    for (camel, snake) in [
        ("displayName", "display_name"),
        ("description", "description"),
        ("defaultReasoningEffort", "default_reasoning_level"),
    ] {
        if let Some(value) = entry.get(snake).filter(|value| value.is_string()) {
            ui[camel] = value.clone();
        }
    }
    // 窗口与图片能力两种写法都输出，与注入侧的原生描述符一致。
    for (camel, snake, valid) in [
        ("contextWindow", "context_window", Value::is_number as fn(&Value) -> bool),
        ("maxContextWindow", "max_context_window", Value::is_number),
        ("inputModalities", "input_modalities", Value::is_array),
        ("supportsImageDetailOriginal", "supports_image_detail_original", Value::is_boolean),
    ] {
        if let Some(value) = [entry.get(snake), entry.get(camel)].into_iter().flatten().find(|value| valid(value)) {
            ui[camel] = value.clone();
            ui[snake] = value.clone();
        }
    }
    // 条目明确给了 service_tiers / additional_speed_tiers 时，按它判断能否用 Fast。
    let has_tier = |field: &str, tier: &str| {
        entry.get(field).and_then(Value::as_array).map(|tiers| {
            tiers.iter().any(|value| {
                value
                    .as_str()
                    .or_else(|| value.get("id").and_then(Value::as_str))
                    .is_some_and(|id| id.trim().eq_ignore_ascii_case(tier))
            })
        })
    };
    if let Some(supported) = has_tier("service_tiers", "priority").or_else(|| has_tier("additional_speed_tiers", "fast")) {
        ui["prioritySupportOverride"] = json!(supported);
    }
    ui
}

fn resolve_config_path(home: &Path, value: &str) -> PathBuf {
    let path = PathBuf::from(value);
    if path.is_absolute() {
        path
    } else {
        home.join(path)
    }
}

fn parse_model_catalog_json_models(payload: &Value) -> Vec<String> {
    let Some(models) = payload.get("models").and_then(Value::as_array) else {
        return Vec::new();
    };
    models
        .iter()
        .filter(|model| catalog_model_visible_in_api(model))
        .filter_map(|model| model.get("slug").and_then(Value::as_str))
        .map(str::trim)
        .filter(|slug| !slug.is_empty())
        .map(str::to_string)
        .collect()
}

fn catalog_model_visible_in_api(model: &Value) -> bool {
    let supported_in_api = model
        .get("supported_in_api")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !supported_in_api {
        return false;
    }
    let visibility = model
        .get("visibility")
        .and_then(Value::as_str)
        .unwrap_or("list")
        .trim();
    visibility.eq_ignore_ascii_case("list")
}

fn unique_strings(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for value in values {
        let value = value.trim();
        if value.is_empty() || !seen.insert(value.to_string()) {
            continue;
        }
        result.push(value.to_string());
    }
    result
}

fn first_env_value(env: &HashMap<String, String>, names: &[&str]) -> String {
    names
        .iter()
        .filter_map(|name| env.get(*name))
        .map(|value| value.trim())
        .find(|value| !value.is_empty())
        .unwrap_or_default()
        .to_string()
}

fn safe_url_for_status(url: &str) -> String {
    let mut cleaned = url
        .split('?')
        .next()
        .unwrap_or_default()
        .split('#')
        .next()
        .unwrap_or_default()
        .to_string();
    if let Ok(parsed) = reqwest::Url::parse(&cleaned) {
        let host = parsed.host_str().unwrap_or_default();
        let authority = parsed
            .port()
            .map(|port| format!("{host}:{port}"))
            .unwrap_or_else(|| host.to_string());
        cleaned = format!("{}://{}{}", parsed.scheme(), authority, parsed.path());
    }
    cleaned
}

fn trim_url(url: &str) -> String {
    url.trim_end_matches('/').to_string()
}

fn string_value(value: Option<&String>) -> String {
    value
        .map(|value| value.trim().to_string())
        .unwrap_or_default()
}

fn unquote_toml_string(value: &str) -> String {
    let value = value.trim();
    if let Ok(parsed) = toml::from_str::<toml::Value>(&format!("value = {value}")) {
        if let Some(value) = parsed.get("value").and_then(toml::Value::as_str) {
            return value.to_string();
        }
    }
    value
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .or_else(|| {
            value
                .strip_prefix('\'')
                .and_then(|value| value.strip_suffix('\''))
        })
        .unwrap_or(value)
        .to_string()
}

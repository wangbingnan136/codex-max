//! 拓展声明的 Codex 原生能力：技能、子 agent 角色、外部 MCP 服务器、全局指令。
//!
//! 清单（codexpp.json）里的写法：
//! - `skills`：包内含 `SKILL.md` 的目录列表；省略时自动收 `skills/*/SKILL.md`。装进 `~/.codex/skills/<拓展>-<目录名>`。
//! - `agents`：`[{ name, description, instructions?, model?, reasoningEffort?, nicknames? }]`，写成 Codex 的
//!   `[agents.<拓展>-<name>]`，角色配置文件放在 codex-max 数据目录。`instructions` 可以是包内 .md 路径或文字。
//! - `mcpServers`：`{ 名字: { command, args?, env?, cwd? } | { url, headers? } }`，写成 `[mcp_servers.<拓展>-<名字>]`。
//!   字符串里的 `${extensionDir}` 换成包目录，`${config.键}` 换成拓展配置值。
//! - `instructions`：包内 .md 路径或文字，合并进 `~/.codex/AGENTS.md` 里 codex-max 托管的一段（官方直连也生效）。
//! - `prompts` / `resources`：经 codex-max 拓展 MCP 提供的提示词模板与只读资源（不写进 Codex home）。
//!
//! 同步只动自己写过的东西：技能目录带标记文件，配置项与 AGENTS.md 段落记在状态文件里；同名的用户自有条目不覆盖。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use toml_edit::{DocumentMut, Item, Table, value};

use crate::user_scripts::UserScriptManager;

/// 技能目录里的归属标记文件，内容是拓展 id。
pub const SKILL_MARKER: &str = ".codexpp-extension";
const INSTRUCTIONS_START: &str = "<!-- codexpp-extensions:start（由 codex-max 拓展管理，请勿手改这一段） -->";
const INSTRUCTIONS_END: &str = "<!-- codexpp-extensions:end -->";
/// 单个技能目录的大小上限。
const SKILL_MAX_BYTES: u64 = 4 * 1024 * 1024;
const INSTRUCTIONS_MAX_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionCodexAssets {
    /// 含 SKILL.md 的包内目录（绝对路径）。
    pub skills: Vec<PathBuf>,
    pub agents: Vec<ExtensionAgent>,
    pub mcp_servers: Vec<ExtensionMcpServer>,
    /// 合并进全局 AGENTS.md 的文字。
    pub instructions: Option<String>,
    /// 经 codex-max 拓展 MCP 提供的提示词模板（prompts/list、prompts/get）。
    pub prompts: Vec<ExtensionPrompt>,
    /// 经 codex-max 拓展 MCP 提供的只读资源（resources/list、resources/read）。
    pub resources: Vec<ExtensionResource>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionPrompt {
    pub name: String,
    pub description: String,
    /// [{ name, description, required }]
    pub arguments: Vec<Value>,
    /// 模板文字，`{{参数名}}` 换成调用时给的值。
    pub template: String,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionResource {
    pub name: String,
    pub description: String,
    pub mime_type: String,
    /// 包内文件（绝对路径）。
    pub file: PathBuf,
}

/// 单个资源文件的大小上限。
pub const RESOURCE_MAX_BYTES: u64 = 1024 * 1024;

impl ExtensionCodexAssets {
    pub fn is_empty(&self) -> bool {
        self.skills.is_empty() && self.agents.is_empty() && self.mcp_servers.is_empty() && self.instructions.is_none() && self.prompts.is_empty() && self.resources.is_empty()
    }

    /// 给清单摘要用的计数与名字。
    pub fn summary(&self) -> Value {
        json!({
            "skills": self.skills.iter().filter_map(|dir| dir.file_name().map(|name| name.to_string_lossy().to_string())).collect::<Vec<_>>(),
            "agents": self.agents.iter().map(|agent| agent.name.as_str()).collect::<Vec<_>>(),
            "mcpServers": self.mcp_servers.iter().map(|server| server.name.as_str()).collect::<Vec<_>>(),
            "instructions": self.instructions.is_some(),
            "prompts": self.prompts.iter().map(|prompt| prompt.name.as_str()).collect::<Vec<_>>(),
            "resources": self.resources.iter().map(|resource| resource.name.as_str()).collect::<Vec<_>>(),
        })
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionAgent {
    pub name: String,
    pub description: String,
    pub instructions: Option<String>,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    pub nicknames: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionMcpServer {
    pub name: String,
    /// 原样的声明（command / args / env / cwd 或 url / headers），同步时再展开占位符。
    pub spec: Map<String, Value>,
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 48 && name.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

/// 包内路径或文字：以 .md / .txt 结尾且文件存在时读文件，否则当文字。
fn text_or_file(root: &Path, text: &str, label: &str) -> anyhow::Result<String> {
    let looks_like_path = !text.contains('\n') && (text.ends_with(".md") || text.ends_with(".txt"));
    if !looks_like_path {
        return Ok(text.to_string());
    }
    let path = crate::user_scripts::resolve_package_path(root, text)?;
    let metadata = std::fs::metadata(&path).with_context(|| format!("{label} 指向的文件不存在：{text}"))?;
    if metadata.len() > INSTRUCTIONS_MAX_BYTES {
        anyhow::bail!("{label} 文件超过 64 KiB：{text}");
    }
    std::fs::read_to_string(&path).with_context(|| format!("无法读取 {label} 文件 {text}"))
}

/// 解析清单里的 skills / agents / mcpServers / instructions。
pub fn parse(root: &Path, raw: &Map<String, Value>) -> anyhow::Result<ExtensionCodexAssets> {
    let mut assets = ExtensionCodexAssets::default();
    assets.skills = match raw.get("skills") {
        None => {
            let mut found = Vec::new();
            if let Ok(entries) = std::fs::read_dir(root.join("skills")) {
                let mut entries = entries.flatten().collect::<Vec<_>>();
                entries.sort_by_key(|entry| entry.file_name());
                for entry in entries {
                    let path = entry.path();
                    let is_dir = std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir());
                    if is_dir && path.join("SKILL.md").is_file() {
                        found.push(path);
                    }
                }
            }
            found
        }
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let relative = item.as_str().context("skills 只能是包内目录的字符串数组")?;
                let path = crate::user_scripts::resolve_package_path(root, relative)?;
                if !path.join("SKILL.md").is_file() {
                    anyhow::bail!("skills 里的 {relative} 没有 SKILL.md");
                }
                Ok(path)
            })
            .collect::<anyhow::Result<Vec<_>>>()?,
        Some(_) => anyhow::bail!("skills 只能是包内目录的字符串数组"),
    };
    for skill in &assets.skills {
        let name = skill.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
        if !valid_name(&name) {
            anyhow::bail!("技能目录名不合法：{name}（只含字母、数字、- 和 _）");
        }
    }
    assets.agents = match raw.get("agents") {
        None => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let item = item.as_object().context("agents 的每一项必须是对象")?;
                let text = |key: &str| item.get(key).and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()).map(str::to_string);
                let name = text("name").context("agents 的每一项需要 name")?;
                if !valid_name(&name) {
                    anyhow::bail!("子 agent 名字不合法：{name}（只含字母、数字、- 和 _）");
                }
                let description = text("description").context(format!("子 agent {name} 需要 description（Codex 据此决定何时派它）"))?;
                let instructions = text("instructions").map(|text| text_or_file(root, &text, "agents.instructions")).transpose()?;
                let nicknames = match item.get("nicknames") {
                    None => Vec::new(),
                    Some(Value::Array(list)) => list.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                    Some(_) => anyhow::bail!("agents.nicknames 只能是字符串数组"),
                };
                Ok(ExtensionAgent { name, description, instructions, model: text("model"), reasoning_effort: text("reasoningEffort"), nicknames })
            })
            .collect::<anyhow::Result<Vec<_>>>()?,
        Some(_) => anyhow::bail!("agents 只能是数组"),
    };
    assets.mcp_servers = match raw.get("mcpServers") {
        None => Vec::new(),
        Some(Value::Object(map)) => map
            .iter()
            .map(|(name, spec)| {
                if !valid_name(name) {
                    anyhow::bail!("MCP 服务器名字不合法：{name}（只含字母、数字、- 和 _）");
                }
                let spec = spec.as_object().with_context(|| format!("mcpServers.{name} 必须是对象"))?;
                let has_command = spec.get("command").and_then(Value::as_str).is_some_and(|command| !command.trim().is_empty());
                let has_url = spec.get("url").and_then(Value::as_str).is_some_and(|url| url.starts_with("http://") || url.starts_with("https://"));
                if has_command == has_url {
                    anyhow::bail!("mcpServers.{name} 需要 command（本地进程）或 url（HTTP），二选一");
                }
                for key in spec.keys() {
                    if !matches!(key.as_str(), "command" | "args" | "env" | "cwd" | "url" | "headers" | "startupTimeoutSec" | "toolTimeoutSec") {
                        anyhow::bail!("mcpServers.{name} 不支持 {key}");
                    }
                }
                Ok(ExtensionMcpServer { name: name.clone(), spec: spec.clone() })
            })
            .collect::<anyhow::Result<Vec<_>>>()?,
        Some(_) => anyhow::bail!("mcpServers 必须是对象：{{ \"名字\": {{ \"command\": \"node\", \"args\": [...] }} }}"),
    };
    assets.prompts = match raw.get("prompts") {
        None => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let item = item.as_object().context("prompts 的每一项必须是对象")?;
                let name = item.get("name").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
                if !valid_name(&name) {
                    anyhow::bail!("提示词名字不合法：{name:?}（只含字母、数字、- 和 _）");
                }
                let template = item.get("template").and_then(Value::as_str).context(format!("提示词 {name} 需要 template（文字或包内 .md 路径）"))?;
                let arguments = match item.get("arguments") {
                    None => Vec::new(),
                    Some(Value::Array(list)) => list
                        .iter()
                        .map(|argument| {
                            let argument_name = argument.get("name").and_then(Value::as_str).filter(|text| valid_name(text)).context(format!("提示词 {name} 的参数需要合法的 name"))?;
                            Ok(json!({
                                "name": argument_name,
                                "description": argument.get("description").and_then(Value::as_str).unwrap_or_default(),
                                "required": argument.get("required").and_then(Value::as_bool).unwrap_or(false),
                            }))
                        })
                        .collect::<anyhow::Result<Vec<_>>>()?,
                    Some(_) => anyhow::bail!("prompts.arguments 只能是数组"),
                };
                Ok(ExtensionPrompt {
                    description: item.get("description").and_then(Value::as_str).unwrap_or_default().to_string(),
                    template: text_or_file(root, template, "prompts.template")?,
                    name,
                    arguments,
                })
            })
            .collect::<anyhow::Result<Vec<_>>>()?,
        Some(_) => anyhow::bail!("prompts 只能是数组"),
    };
    assets.resources = match raw.get("resources") {
        None => Vec::new(),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                let item = item.as_object().context("resources 的每一项必须是对象")?;
                let relative = item.get("file").and_then(Value::as_str).context("resources 的每一项需要 file（包内路径）")?;
                let file = crate::user_scripts::resolve_package_path(root, relative)?;
                if !file.is_file() {
                    anyhow::bail!("resources 的 {relative} 不是文件");
                }
                let name = item.get("name").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| relative.to_string());
                let mime_type = item.get("mimeType").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| {
                    match relative.rsplit('.').next().unwrap_or_default() {
                        "md" => "text/markdown",
                        "json" => "application/json",
                        "png" => "image/png",
                        "jpg" | "jpeg" => "image/jpeg",
                        "csv" => "text/csv",
                        _ => "text/plain",
                    }
                    .to_string()
                });
                Ok(ExtensionResource { name, description: item.get("description").and_then(Value::as_str).unwrap_or_default().to_string(), mime_type, file })
            })
            .collect::<anyhow::Result<Vec<_>>>()?,
        Some(_) => anyhow::bail!("resources 只能是数组"),
    };
    assets.instructions = match raw.get("instructions") {
        None => None,
        Some(Value::String(text)) if text.trim().is_empty() => None,
        Some(Value::String(text)) => Some(text_or_file(root, text, "instructions")?),
        Some(_) => anyhow::bail!("instructions 只能是包内 .md 路径或文字"),
    };
    Ok(assets)
}

/// 一个启用中的拓展要同步的内容。
pub struct EnabledCodexAssets {
    pub id: String,
    pub name: String,
    pub root: PathBuf,
    pub config: Value,
    pub assets: ExtensionCodexAssets,
}

/// 展开 `${extensionDir}`、`${config.键}`。
fn expand(text: &str, root: &Path, config: &Value) -> String {
    // 仅扫描原模板，替换值中的占位符是普通文本，避免递归引用。
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some((prefix, tail)) = rest.split_once("${") {
        out.push_str(prefix);
        let Some((key, next)) = tail.split_once('}') else {
            out.push_str("${");
            rest = tail;
            break;
        };
        if key == "extensionDir" {
            out.push_str(&root.to_string_lossy());
        } else if let Some(name) = key.strip_prefix("config.") {
            match config.get(name) {
                Some(Value::String(value)) => out.push_str(value),
                Some(Value::Null) | None => (),
                Some(other) => out.push_str(&other.to_string()),
            }
        } else {
            out.push_str("${");
            out.push_str(key);
            out.push('}');
        }
        rest = next;
    }
    out.push_str(rest);
    out
}

fn expand_value(value: &Value, root: &Path, config: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(expand(text, root, config)),
        Value::Array(items) => Value::Array(items.iter().map(|item| expand_value(item, root, config)).collect()),
        Value::Object(map) => Value::Object(map.iter().map(|(key, item)| (key.clone(), expand_value(item, root, config))).collect()),
        other => other.clone(),
    }
}

fn json_to_toml(value: &Value) -> Option<toml_edit::Value> {
    Some(match value {
        Value::String(text) => text.as_str().into(),
        Value::Bool(flag) => (*flag).into(),
        Value::Number(number) => match number.as_i64() {
            Some(int) => int.into(),
            None => number.as_f64()?.into(),
        },
        Value::Array(items) => {
            let mut array = toml_edit::Array::new();
            for item in items {
                array.push(json_to_toml(item)?);
            }
            toml_edit::Value::Array(array)
        }
        Value::Object(map) => {
            let mut table = toml_edit::InlineTable::new();
            for (key, item) in map {
                table.insert(key, json_to_toml(item)?);
            }
            toml_edit::Value::InlineTable(table)
        }
        Value::Null => return None,
    })
}

fn snake_case(key: &str) -> String {
    let mut out = String::new();
    for ch in key.chars() {
        if ch.is_ascii_uppercase() {
            out.push('_');
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    out
}

/// 同步状态：记下自己写过的配置项名与内容摘要，下次只增删未被用户改过的条目。
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct SyncState {
    #[serde(default)]
    mcp_servers: Vec<String>,
    #[serde(default)]
    agents: Vec<String>,
    /// 旧版状态没有摘要；读取仍兼容，但摘要缺失时只认“当前内容恰好等于本次期望内容”的条目。
    #[serde(default)]
    mcp_server_summaries: BTreeMap<String, String>,
    #[serde(default)]
    agent_summaries: BTreeMap<String, String>,
    #[serde(default)]
    role_files: BTreeMap<String, String>,
}

fn sync_dir(manager: &UserScriptManager) -> PathBuf {
    manager.tool_exec_dir().with_file_name(".codex-sync")
}

fn item_summary(item: &Item) -> String {
    format!("sha256:{:x}", Sha256::digest(item.to_string().as_bytes()))
}

fn sync_config_section(
    document: &mut DocumentMut,
    section: &str,
    owned: &[String],
    summaries: &BTreeMap<String, String>,
    wanted: &BTreeMap<String, Table>,
    colliding: &std::collections::BTreeSet<String>,
    conflicts: &mut Vec<String>,
) -> anyhow::Result<(Vec<String>, BTreeMap<String, String>)> {
    let mut next_owned = Vec::new();
    let mut next_summaries = BTreeMap::new();
    if document.get(section).is_none() {
        if wanted.is_empty() {
            return Ok((next_owned, next_summaries));
        }
        let mut table = Table::new();
        table.set_implicit(true);
        document.insert(section, Item::Table(table));
    }
    let table = document
        .get_mut(section)
        .and_then(Item::as_table_mut)
        .with_context(|| format!("{section} 必须是 TOML 表，未修改配置"))?;

    // 停用、更新或卸载：只有当前内容仍等于我们上次写入的摘要时才能删除。
    // 正在发生多拓展重名冲突的条目原样保留，等冲突解决后再处理。
    for name in owned {
        if colliding.contains(name) {
            if table.contains_key(name) {
                next_owned.push(name.clone());
                if let Some(summary) = summaries.get(name) {
                    next_summaries.insert(name.clone(), summary.clone());
                }
            }
            continue;
        }
        if wanted.contains_key(name) {
            continue;
        }
        let Some(existing) = table.get(name) else {
            continue;
        };
        if summaries.get(name).is_some_and(|recorded| *recorded == item_summary(existing)) {
            table.remove(name);
        } else {
            conflicts.push(format!("{section}.{name}"));
        }
    }

    for (name, entry) in wanted {
        if colliding.contains(name) {
            continue;
        }
        let desired = Item::Table(entry.clone());
        let desired_summary = item_summary(&desired);
        if let Some(existing) = table.get(name) {
            let was_owned = owned.contains(name);
            let current_summary = item_summary(existing);
            let unchanged_since_write = summaries.get(name).is_some_and(|recorded| *recorded == current_summary);
            // 老状态没有摘要时，只有当前内容与本次期望完全一致才可无损迁移，否则按用户改动保留。
            let safe_legacy_match = !summaries.contains_key(name) && current_summary == desired_summary;
            if !was_owned || (!unchanged_since_write && !safe_legacy_match) {
                conflicts.push(format!("{section}.{name}"));
                continue;
            }
        }
        if table.get(name).map(item_summary).as_deref() != Some(desired_summary.as_str()) {
            table.insert(name, desired);
        }
        next_owned.push(name.clone());
        next_summaries.insert(name.clone(), desired_summary);
    }
    Ok((next_owned, next_summaries))
}

/// 把 config.toml 文本里 codex-max 拥有的 agents / mcp_servers 条目调整成 `wanted`。
/// 返回新文本与新的归属状态；同名或用户改过的条目不动，并记进 `conflicts`。
fn sync_config_text(
    contents: &str,
    state: &SyncState,
    agents: &BTreeMap<String, Table>,
    servers: &BTreeMap<String, Table>,
    colliding_agents: &std::collections::BTreeSet<String>,
    colliding_servers: &std::collections::BTreeSet<String>,
    conflicts: &mut Vec<String>,
) -> anyhow::Result<(DocumentMut, SyncState)> {
    let mut document = contents.parse::<DocumentMut>().map_err(|_| anyhow::anyhow!("Codex 配置不是有效 TOML，未修改"))?;
    let mut next = SyncState::default();
    (next.agents, next.agent_summaries) = sync_config_section(
        &mut document,
        "agents",
        &state.agents,
        &state.agent_summaries,
        agents,
        colliding_agents,
        conflicts,
    )?;
    (next.mcp_servers, next.mcp_server_summaries) = sync_config_section(
        &mut document,
        "mcp_servers",
        &state.mcp_servers,
        &state.mcp_server_summaries,
        servers,
        colliding_servers,
        conflicts,
    )?;
    Ok((document, next))
}

/// AGENTS.md 里替换（或去掉）codex-max 托管的一段；标记不完整、错序或重复时拒绝写入。
pub fn try_sync_instructions_text(contents: &str, block: Option<&str>) -> anyhow::Result<String> {
    let starts: Vec<usize> = contents.match_indices(INSTRUCTIONS_START).map(|(i, _)| i).collect();
    let ends: Vec<usize> = contents.match_indices(INSTRUCTIONS_END).map(|(i, _)| i).collect();
    let valid_markers = match (starts.as_slice(), ends.as_slice()) {
        ([], []) => false,
        ([start], [end]) if *end >= start + INSTRUCTIONS_START.len() => true,
        _ => anyhow::bail!("AGENTS.md 中的 codex-max 托管标记不完整、错序或重复，已停止写入"),
    };
    if let Some(block) = block
        && (block.contains(INSTRUCTIONS_START) || block.contains(INSTRUCTIONS_END))
    {
        anyhow::bail!("拓展全局指令包含保留托管标记，已停止写入");
    }
    let nl = if contents.contains("\r\n") { "\r\n" } else { "\n" };
    let format_managed = |b: &str| {
        let normalized = b.trim().replace("\r\n", "\n").replace('\n', nl);
        format!("{INSTRUCTIONS_START}{nl}{normalized}{nl}{INSTRUCTIONS_END}")
    };
    if valid_markers {
        let start = starts[0];
        let end_after = ends[0] + INSTRUCTIONS_END.len();
        if let Some(block) = block {
            let mut out = String::with_capacity(contents.len() + block.len());
            out.push_str(&contents[..start]);
            out.push_str(&format_managed(block));
            out.push_str(&contents[end_after..]);
            return Ok(out);
        }
        let before = &contents[..start];
        let after = &contents[end_after..];
        let after = after
            .strip_prefix("\r\n")
            .or_else(|| after.strip_prefix('\n'))
            .unwrap_or(after);
        if after.is_empty() {
            if before.trim().is_empty() {
                return Ok(String::new());
            }
            return Ok(format!("{}{nl}", before.trim_end_matches(['\r', '\n'])));
        }
        let before_clean = before
            .strip_suffix("\r\n\r\n")
            .or_else(|| before.strip_suffix("\n\n"))
            .map(|prefix| format!("{prefix}{nl}"))
            .unwrap_or_else(|| before.to_string());
        return Ok(format!("{before_clean}{after}"));
    }
    let Some(block) = block else {
        return Ok(contents.to_string());
    };
    let managed = format!("{}{nl}", format_managed(block));
    if contents.trim().is_empty() {
        return Ok(managed);
    }
    let prefix = contents.trim_end_matches(['\r', '\n']);
    Ok(format!("{prefix}{nl}{nl}{managed}"))
}

/// AGENTS.md 里替换（或去掉）codex-max 托管的一段。标记损坏时原样返回，不删除用户内容。
pub fn sync_instructions_text(contents: &str, block: Option<&str>) -> String {
    try_sync_instructions_text(contents, block).unwrap_or_else(|_| contents.to_string())
}

/// 复制目录（跳过符号链接）。
fn copy_dir(from: &Path, to: &Path) -> anyhow::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let path = entry.path();
        let meta = std::fs::symlink_metadata(&path)?;
        let target = to.join(entry.file_name());
        if meta.is_dir() {
            copy_dir(&path, &target)?;
        } else if meta.is_file() {
            std::fs::copy(&path, &target)?;
        }
    }
    Ok(())
}

fn content_hash(bytes: &[u8]) -> String {
    format!("sha256:{:x}", Sha256::digest(bytes))
}

/// 同时检查内容和相对路径，用户新增的文件、空目录或链接也阻止自动清理。
fn skill_digest(root: &Path) -> anyhow::Result<String> {
    let mut files = BTreeMap::new();
    let mut stack = vec![root.to_owned()];
    let mut left = SKILL_MAX_BYTES;
    while let Some(dir) = stack.pop() {
        anyhow::ensure!(std::fs::symlink_metadata(&dir)?.is_dir(), "技能目录不是普通目录");
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let path = entry.path();
            let name = path.strip_prefix(root)?.to_str().context("技能路径不是 UTF-8")?.to_owned();
            let kind = entry.file_type()?;
            if kind.is_dir() {
                files.insert(name, String::new());
                stack.push(path);
            } else {
                anyhow::ensure!(kind.is_file(), "技能目录包含链接或特殊文件");
                if name == SKILL_MARKER { continue; }
                anyhow::ensure!(entry.metadata()?.len() <= left, "技能目录超过 4 MiB");
                let bytes = std::fs::read(path)?;
                left = left.checked_sub(bytes.len() as u64).context("技能目录超过 4 MiB")?;
                files.insert(name, content_hash(&bytes));
            }
        }
    }
    Ok(content_hash(&serde_json::to_vec(&files)?))
}

fn unchanged_skill(path: &Path) -> bool {
    let Ok(marker) = std::fs::read_to_string(path.join(SKILL_MARKER)) else { return false };
    skill_digest(path).is_ok_and(|digest| marker.lines().nth(1) == Some(digest.as_str()))
}

fn install_skill(source: &Path, target: &Path, fingerprint: &str) -> anyhow::Result<()> {
    use std::fs;
    let parent = target.parent().context("技能目录缺少上级目录")?;
    fs::create_dir_all(parent)?;
    let staging = tempfile::Builder::new().prefix(".codex-max-").tempdir_in(parent)?;
    let next = staging.path().join("next");
    let previous = staging.path().join("previous");
    copy_dir(source, &next)?;
    anyhow::ensure!(skill_digest(&next)? == fingerprint, "复制过程中技能内容已变化");
    crate::settings::atomic_write(
        &next.join(SKILL_MARKER),
        format!("{}\n{fingerprint}\n", source.display()).as_bytes(),
    )?;
    let replacing = target.try_exists()?;
    if replacing {
        anyhow::ensure!(unchanged_skill(target), "技能已被修改，未覆盖");
        fs::rename(target, &previous)?;
    }
    if let Err(error) = fs::rename(&next, target) {
        if replacing && let Err(restore) = fs::rename(&previous, target) {
            let saved = staging.keep().join("previous");
            anyhow::bail!("安装失败：{error}，恢复失败：{restore}，旧技能保留在 {}", saved.display());
        }
        return Err(error.into());
    }
    Ok(())
}

fn sync_skills(
    home: &Path,
    wanted: &[(String, PathBuf)],
    colliding: &BTreeMap<String, Vec<String>>,
    report: &mut Map<String, Value>,
) -> anyhow::Result<()> {
    let skills_dir = home.join("skills");
    let mut installed = Vec::new();
    let mut errors = Vec::new();
    for (name, sources) in colliding {
        errors.push(format!("{name}：多个拓展技能重名冲突（{}），已保留既有内容", sources.join("、")));
    }
    // 去掉不再需要的（只认带标记文件的目录）。发生重名冲突的目录先原样保留。
    for entry in std::fs::read_dir(&skills_dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if !path.join(SKILL_MARKER).is_file()
            || colliding.contains_key(&name)
            || wanted.iter().any(|(wanted, _)| *wanted == name)
        {
            continue;
        }
        if !unchanged_skill(&path) {
            errors.push(format!("{name}：技能被修改或缺少摘要，已保留"));
            continue;
        }
        if let Err(error) = std::fs::remove_dir_all(&path) {
            errors.push(format!("{name}：{error}"));
        }
    }
    for (name, source) in wanted {
        let target = skills_dir.join(name);
        let marker = target.join(SKILL_MARKER);
        if target.exists() && !marker.is_file() {
            errors.push(format!("{name}：~/.codex/skills 里已有同名的技能，没有覆盖"));
            continue;
        }
        let fingerprint = match skill_digest(source) {
            Ok(hash) => hash,
            Err(error) => {
                errors.push(format!("{name}：{error}"));
                continue;
            }
        };
        if target.exists() {
            let current = skill_digest(&target);
            if current.as_ref().ok() == Some(&fingerprint) {
                if !unchanged_skill(&target) {
                    crate::settings::atomic_write(&marker, format!("{}\n{fingerprint}\n", source.display()).as_bytes())?;
                }
                installed.push(name.clone());
                continue;
            }
            if !unchanged_skill(&target) {
                errors.push(format!("{name}：技能被修改或缺少摘要，已保留"));
                continue;
            }
        }
        install_skill(source, &target, &fingerprint).with_context(|| format!("无法安装技能 {name}"))?;
        installed.push(name.clone());
    }
    report.insert("skills".into(), json!(installed));
    if !errors.is_empty() {
        report.insert("skillErrors".into(), json!(errors));
    }
    Ok(())
}

/// 只把文件不存在视为可新建。读取、解码失败时不允许覆盖原文件。
fn read_optional_text(path: &Path) -> anyhow::Result<Option<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && !path.is_symlink() => Ok(None),
        Err(e) => Err(e).with_context(|| format!("无法读取 {}，未覆盖原文件", path.display())),
    }
}

fn write_if_unchanged(path: &Path, before: Option<&str>, updated: &str) -> anyhow::Result<()> {
    if before == Some(updated) {
        return Ok(());
    }
    if read_optional_text(path)?.as_deref() != before {
        anyhow::bail!("{} 在同步期间被修改，未覆盖", path.display());
    }
    crate::settings::atomic_write(path, updated.as_bytes())
}

/// 把启用中拓展的技能、子 agent、MCP 服务器、全局指令同步进 Codex home。
pub fn sync(home: &Path, manager: &UserScriptManager, enabled: &[EnabledCodexAssets]) -> anyhow::Result<Value> {
    let mut report = Map::new();
    let state_dir = sync_dir(manager);
    let state_path = state_dir.join("state.json");
    let state: SyncState = std::fs::read_to_string(&state_path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();

    let agents_md = home.join("AGENTS.md");
    let instructions_before = match read_optional_text(&agents_md) {
        Ok(text) => text,
        // 没有托管指令要写时，其他拓展应仍可独立同步。不可读的文件保持原样。
        Err(error) if enabled.iter().all(|e| e.assets.instructions.is_none()) => {
            report.insert("instructionsError".into(), json!(error.to_string()));
            None
        }
        Err(error) => return Err(error),
    };
    let path = home.join("config.toml");
    let before = read_optional_text(&path)?;

    // 技能：先按最终目录名查重，不同拓展撞名时报告双方来源并保留既有内容。
    let mut skill_sources: BTreeMap<String, Vec<(String, PathBuf)>> = BTreeMap::new();
    for item in enabled {
        for dir in &item.assets.skills {
            let dir_name = dir.file_name().unwrap_or_default().to_string_lossy().to_string();
            let final_name = format!("{}-{dir_name}", item.id);
            skill_sources
                .entry(final_name)
                .or_default()
                .push((format!("{}/{dir_name}", item.id), dir.clone()));
        }
    }
    let mut skills = Vec::new();
    let mut colliding_skills = BTreeMap::new();
    for (name, mut entries) in skill_sources {
        if entries.len() > 1 {
            colliding_skills.insert(name, entries.into_iter().map(|(source, _)| source).collect());
        } else if let Some((_, dir)) = entries.pop() {
            skills.push((name, dir));
        }
    }
    sync_skills(home, &skills, &colliding_skills, &mut report)?;

    let mut conflicts = Vec::new();

    // 子 agent：先按最终名称查重，角色配置文件写在 codex-max 数据目录，config.toml 里只放描述和路径。
    let agents_dir = state_dir.join("agents");
    let mut agent_sources: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for item in enabled {
        for agent in &item.assets.agents {
            let name = format!("{}-{}", item.id, agent.name);
            agent_sources
                .entry(name)
                .or_default()
                .push(format!("{}/{}", item.id, agent.name));
        }
    }
    let mut colliding_agents = std::collections::BTreeSet::new();
    for (name, sources) in &agent_sources {
        if sources.len() > 1 {
            colliding_agents.insert(name.clone());
            conflicts.push(format!("agents.{name}（重名冲突：{}）", sources.join("、")));
        }
    }
    let mut agents = BTreeMap::new();
    let mut roles = BTreeMap::new();
    for item in enabled {
        for agent in &item.assets.agents {
            let name = format!("{}-{}", item.id, agent.name);
            if colliding_agents.contains(&name) {
                continue;
            }
            let mut role = DocumentMut::new();
            if let Some(model) = &agent.model {
                role["model"] = value(model.as_str());
            }
            if let Some(effort) = &agent.reasoning_effort {
                role["model_reasoning_effort"] = value(effort.as_str());
            }
            if let Some(instructions) = &agent.instructions {
                role["developer_instructions"] = value(expand(instructions, &item.root, &item.config));
            }
            let file = agents_dir.join(format!("{name}.toml"));
            roles.insert(name.clone(), role.to_string());
            let mut entry = Table::new();
            entry["description"] = value(agent.description.as_str());
            entry["config_file"] = value(file.to_string_lossy().as_ref());
            if !agent.nicknames.is_empty() {
                let mut list = toml_edit::Array::new();
                for nickname in &agent.nicknames {
                    list.push(nickname.as_str());
                }
                entry["nickname_candidates"] = value(list);
            }
            agents.insert(name, entry);
        }
    }
    // MCP 服务器：同样按最终名称查重。
    let mut server_sources: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for item in enabled {
        for server in &item.assets.mcp_servers {
            let name = format!("{}-{}", item.id, server.name);
            server_sources
                .entry(name)
                .or_default()
                .push(format!("{}/{}", item.id, server.name));
        }
    }
    let mut colliding_servers = std::collections::BTreeSet::new();
    for (name, sources) in &server_sources {
        if sources.len() > 1 {
            colliding_servers.insert(name.clone());
            conflicts.push(format!("mcp_servers.{name}（重名冲突：{}）", sources.join("、")));
        }
    }
    let mut servers = BTreeMap::new();
    for item in enabled {
        for server in &item.assets.mcp_servers {
            let name = format!("{}-{}", item.id, server.name);
            if colliding_servers.contains(&name) {
                continue;
            }
            let spec = expand_value(&Value::Object(server.spec.clone()), &item.root, &item.config);
            let mut entry = Table::new();
            for (key, field) in spec.as_object().into_iter().flatten() {
                if let Some(converted) = json_to_toml(field) {
                    entry[snake_case(key).as_str()] = value(converted);
                }
            }
            servers.insert(name, entry);
        }
    }
    let (document, mut next_state) = sync_config_text(
        before.as_deref().unwrap_or_default(),
        &state,
        &agents,
        &servers,
        &colliding_agents,
        &colliding_servers,
        &mut conflicts,
    )?;
    // 先确认归属。用户改过的条目或处于重名冲突中的既有条目，不再改写它引用的角色文件。
    for name in &next_state.agents {
        if colliding_agents.contains(name) {
            if let Some(saved) = state.role_files.get(name) {
                next_state.role_files.insert(name.clone(), saved.clone());
            }
            continue;
        }
        let Some(desired) = roles.get(name) else {
            continue;
        };
        std::fs::create_dir_all(&agents_dir)?;
        let file = agents_dir.join(format!("{name}.toml"));
        let old = read_optional_text(&file)?;
        if let Some(text) = &old
            && text != desired
            && state.role_files.get(name) != Some(&content_hash(text.as_bytes()))
        {
            conflicts.push(format!("agents.{name}.config_file"));
            continue;
        }
        write_if_unchanged(&file, old.as_deref(), desired)?;
        next_state.role_files.insert(name.clone(), content_hash(desired.as_bytes()));
    }
    let updated = document.to_string();
    if before.is_some() || !updated.is_empty() {
        write_if_unchanged(&path, before.as_deref(), &updated)?;
    }

    // 只清理上一次托管、本次已撤下，且没有其他角色仍引用的文件。
    let remaining = document.get("agents").and_then(Item::as_table);
    for name in &state.agents {
        if !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            || remaining.is_some_and(|table| table.contains_key(name))
        {
            continue;
        }
        let file = agents_dir.join(format!("{name}.toml"));
        let referenced = remaining.into_iter().flat_map(|t| t.iter()).any(|(_, entry)| {
            entry.get("config_file").and_then(Item::as_str).is_some_and(|raw| {
                let target = home.join(raw);
                target == file || matches!((target.canonicalize(), file.canonicalize()), (Ok(a), Ok(b)) if a == b)
            })
        });
        if !referenced && file.is_file() {
            if !file.is_symlink() && state.role_files.get(name).is_some_and(|saved| {
                std::fs::read(&file).is_ok_and(|raw| content_hash(&raw) == *saved)
            }) {
                std::fs::remove_file(&file).context("无法清理已停用的角色文件")?;
            } else {
                conflicts.push(format!("agents.{name}.config_file"));
            }
        }
    }
    std::fs::create_dir_all(&state_dir)?;
    crate::settings::atomic_write(&state_path, serde_json::to_string_pretty(&next_state)?.as_bytes())?;
    report.insert("agents".into(), json!(next_state.agents));
    report.insert("mcpServers".into(), json!(next_state.mcp_servers));
    if !conflicts.is_empty() {
        report.insert("conflicts".into(), json!(conflicts));
    }

    // 全局指令：AGENTS.md 托管段。
    let blocks = enabled
        .iter()
        .filter_map(|item| item.assets.instructions.as_ref().map(|text| format!("## {}\n\n{}", item.name, expand(text, &item.root, &item.config).trim())))
        .collect::<Vec<_>>();
    let original = instructions_before.as_deref().unwrap_or_default();
    let block = (!blocks.is_empty()).then(|| blocks.join("\n\n"));
    if block.is_some()
        || original.contains(INSTRUCTIONS_START)
        || original.contains(INSTRUCTIONS_END)
    {
        let after = try_sync_instructions_text(original, block.as_deref())?;
        write_if_unchanged(&agents_md, instructions_before.as_deref(), &after)?;
    }
    report.insert("instructions".into(), json!(blocks.len()));
    Ok(Value::Object(report))
}

/// 拓展资源的 MCP 地址：`codexpp://<拓展 id>/<包内路径>`。
pub fn resource_uri(extension: &str, root: &Path, file: &Path) -> String {
    let relative = file.strip_prefix(root).unwrap_or(file).to_string_lossy().replace('\\', "/");
    format!("codexpp://{extension}/{relative}")
}

/// 把模板里的 `{{参数名}}` 换成值；没给的换成空串。
pub fn render_prompt(template: &str, arguments: &Value) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        let Some(end) = rest[start + 2..].find("}}").map(|end| start + 2 + end) else {
            break;
        };
        out.push_str(&rest[..start]);
        let key = rest[start + 2..end].trim();
        match arguments.get(key) {
            Some(Value::String(text)) => out.push_str(text),
            Some(Value::Null) | None => {}
            Some(other) => out.push_str(&other.to_string()),
        }
        rest = &rest[end + 2..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod skill_update_tests {
    use super::*;
    use std::fs;

    #[test]
    fn staging_failure_preserves_managed_skill() -> anyhow::Result<()> {
        let tmp = tempfile::tempdir()?;
        let source = tmp.path().join("source");
        let target = tmp.path().join("skills/sample");
        fs::create_dir(&source)?;
        fs::write(source.join("SKILL.md"), "old")?;
        install_skill(&source, &target, &skill_digest(&source)?)?;
        fs::write(source.join("SKILL.md"), "new")?;
        let expected = skill_digest(&source)?;
        fs::write(source.join("SKILL.md"), "changed during copy")?;
        assert!(install_skill(&source, &target, &expected).is_err());
        assert_eq!(fs::read_to_string(target.join("SKILL.md"))?, "old");
        assert!(unchanged_skill(&target));
        fs::write(source.join("SKILL.md"), "new")?;
        install_skill(&source, &target, &expected)?;
        assert_eq!(fs::read_to_string(target.join("SKILL.md"))?, "new");
        assert!(unchanged_skill(&target));
        Ok(())
    }
}

//! Codex 的 config.toml / auth.json 小工具：插件等上下文条目的读改、live 备份、登录状态。


use anyhow::Context;

use serde::Serialize;

use serde_json::Value;

use sha2::Digest as _;

use std::collections::HashSet;

use std::path::Path;

use std::time::{SystemTime, UNIX_EPOCH};

use toml_edit::{DocumentMut, Item, Table, TableLike};


#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatGptAuthStatus {
    pub authenticated: bool,
    pub source: String,
    pub account_label: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexContextEntry {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub toml_body: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexContextEntries {
    pub mcp_servers: Vec<CodexContextEntry>,
    pub skills: Vec<CodexContextEntry>,
    pub plugins: Vec<CodexContextEntry>,
}

pub fn chatgpt_auth_status_from_home(home: &Path) -> ChatGptAuthStatus {
    let auth_path = home.join("auth.json");
    if let Some(account_label) = auth_json_chatgpt_account_label(&auth_path) {
        return ChatGptAuthStatus {
            authenticated: true,
            source: auth_path.to_string_lossy().to_string(),
            account_label,
            message: "已通过 auth.json 和 config.toml 检测到 ChatGPT 登录。".to_string(),
        };
    }

    ChatGptAuthStatus {
        authenticated: false,
        source: String::new(),
        account_label: None,
        message: "未检测到 ChatGPT 登录账号。".to_string(),
    }
}

/// 一条 `[mcp_servers.<id>]` 是否是一份 codex 能接受的传输配置。
///
/// codex 的 `RawMcpServerConfig` 由 `command` / `url` 是否存在推断传输方式：
/// 两者都没有（例如只剩一个 `enabled_tools`，或被合并覆盖成空表）时它会报
/// `invalid transport`，并且**不是跳过这一条，而是拒载整份 config.toml**。
/// 用户表现为「编辑通用配置后 MCP 连接配置丢失」，实际是整份配置都没加载
/// （#2147 / #1997 / #2123 同源）。
fn mcp_server_entry_has_transport(table: &dyn TableLike) -> bool {
    // 和 Codex 的判断一致：只看有没有 command / url 字符串，空串 Codex 也能加载（只是起不来那一个），
    // 不能当成残缺条目删掉。
    ["command", "url"]
        .iter()
        .any(|key| table.get(key).and_then(Item::as_str).is_some())
}

pub fn list_context_entries_from_common_config(
    common_config: &str,
) -> anyhow::Result<CodexContextEntries> {
    let normalized = normalize_duplicate_toml_text(common_config);
    let doc = parse_toml_document(&normalized)?;
    Ok(CodexContextEntries {
        mcp_servers: list_context_entries_for_table(&doc, "mcp_servers"),
        skills: list_context_entries_for_table(&doc, "skills"),
        plugins: list_context_entries_for_table(&doc, "plugins"),
    })
}

pub fn upsert_context_entry_in_common_config(
    common_config: &str,
    kind: &str,
    id: &str,
    toml_body: &str,
) -> anyhow::Result<String> {
    let id = id.trim();
    if id.is_empty() {
        anyhow::bail!("上下文 id 不能为空");
    }
    let table_name = context_table_name(kind)?;
    let body_doc = parse_toml_document(toml_body)?;
    // #2887：残缺 mcp 条目（没有 command/url）写进去会让 Codex 拒载整份 config.toml。
    if table_name == "mcp_servers" && !mcp_server_entry_has_transport(body_doc.as_table()) {
        anyhow::bail!("MCP 条目缺少 command 或 url，已拒绝保存（这会让 Codex 拒载整份 config.toml）");
    }
    let normalized = normalize_duplicate_toml_text(common_config);
    let mut doc = parse_toml_document(&normalized)?;
    if !doc.as_table().contains_key(table_name) {
        doc[table_name] = toml_edit::table();
    }
    if doc[table_name].as_table().is_none() {
        anyhow::bail!("{table_name} 必须是 TOML 表");
    }
    doc[table_name][id] = Item::Table(body_doc.as_table().clone());
    Ok(normalize_optional_toml(doc))
}

pub fn delete_context_entry_from_common_config(
    common_config: &str,
    kind: &str,
    id: &str,
) -> anyhow::Result<String> {
    let table_name = context_table_name(kind)?;
    let normalized = normalize_duplicate_toml_text(common_config);
    let mut doc = parse_toml_document(&normalized)?;
    if let Some(table) = doc[table_name].as_table_mut() {
        table.remove(id.trim());
        if table.is_empty() {
            doc.as_table_mut().remove(table_name);
        }
    }
    Ok(normalize_optional_toml(doc))
}

/// 旧版把官方目录注册成同名自定义市场，会使原生安装状态被保留名策略过滤。
/// 只清理由本工具历史使用的目录，保留插件启用项与用户自己的市场。
fn remove_legacy_official_marketplace_overrides(home: &Path, doc: &mut DocumentMut) -> bool {
    let Some(markets) = doc.get_mut("marketplaces").and_then(Item::as_table_like_mut) else {
        return false;
    };
    let legacy_root = home.join(".tmp").join("plugins");
    let legacy_root = legacy_root.to_string_lossy().replace('\\', "/");
    let legacy_root = legacy_root.trim_start_matches("//?/");
    let mut changed = false;
    for name in ["openai-curated", "openai-api-curated"] {
        let managed = markets
            .get(name)
            .and_then(Item::as_table_like)
            .is_some_and(|market| {
                let source = market.get("source").and_then(Item::as_str).unwrap_or_default();
                let source = source.replace('\\', "/");
                market.get("source_type").and_then(Item::as_str) == Some("local")
                    && source.trim_start_matches("//?/") == legacy_root
            });
        if managed {
            markets.remove(name);
            changed = true;
        }
    }
    changed
}

pub fn cleanup_legacy_official_marketplace_overrides_in_home(home: &Path) -> anyhow::Result<bool> {
    let config_path = home.join("config.toml");
    let text = read_optional_text(&config_path)?;
    let mut doc = parse_toml_document(&text)
        .map_err(|_| anyhow::anyhow!("Codex 配置格式错误，未修复历史插件市场注册"))?;
    if !remove_legacy_official_marketplace_overrides(home, &mut doc) {
        return Ok(false);
    }
    if read_optional_text(&config_path)? != text {
        anyhow::bail!("Codex 配置已被其他窗口更新，请刷新插件列表重试");
    }
    crate::settings::atomic_write(
        &config_path,
        ensure_trailing_newline(doc.to_string()).as_bytes(),
    )?;
    Ok(true)
}

fn parse_toml_document(contents: &str) -> anyhow::Result<DocumentMut> {
    let contents = contents.trim_start_matches('\u{feff}');
    if contents.trim().is_empty() {
        Ok(DocumentMut::new())
    } else {
        // 解析错误不带原文（那一行可能是 Key），只报行列。
        contents.parse::<DocumentMut>().map_err(|error| {
            toml_syntax_error("config.toml", contents, error.span())
        })
    }
}

/// 解析错误不带原文（那一行可能是 Key），只报行列。
fn toml_syntax_error(what: &str, text: &str, span: Option<std::ops::Range<usize>>) -> anyhow::Error {
    let Some(span) = span else {
        return anyhow::anyhow!("{what} 不是合法的 TOML");
    };
    let before = &text.as_bytes()[..span.start.min(text.len())];
    let line = before.iter().filter(|byte| **byte == b'\n').count() + 1;
    let line_start = before.iter().rposition(|byte| *byte == b'\n').map_or(0, |index| index + 1);
    let column = String::from_utf8_lossy(&before[line_start..]).chars().count() + 1;
    anyhow::anyhow!("{what} 第 {line} 行第 {column} 列不是合法的 TOML")
}

fn normalize_text_toml(contents: String) -> String {
    let trimmed = contents.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        ensure_trailing_newline(trimmed.to_string())
    }
}

pub fn normalize_config_text(contents: &str) -> String {
    normalize_duplicate_toml_text(contents)
}

/// 把可能含重复表头/重复根键的文本，折叠成一份合法、去重的 TOML。
///
/// 历史实现是逐行文本去重：按表头整行字符串匹配，撞见第二次出现的 `[header]`
/// 就把该表体整段丢弃。这在语义上是错的——`[mcp_servers.node_repl]`（带正确的
/// `.env` 子表）和其后一个裸的 `[mcp_servers]`（空表头，来自历史脚本/手改残留）
/// 是两个不同的表头字符串，行级去重完全看不到它们其实是同一棵 TOML 树上的父子
/// 关系；反过来，若两次出现的是同一个表头但各自只写了部分字段，行级去重会把后一
/// 份连同它独有的字段整段丢弃，而不是把两份合并。真实故障（Codex `config.toml`
/// 反复复现 `invalid transport`）就是这条路径把裸 env 变量和 `.env` 子表的残留
/// 一起原样保留进了最终文件。
///
/// 改成按顶层表头切块 + 用已有的 `merge_toml_table_like` 做语义合并：每块单独
/// 解析成 `DocumentMut`（块内容本身必须是合法 TOML），后出现的块合并进先出现的
/// 同名表（标量后写覆盖前写，子表递归合并、不清空），根键重复时也是后写覆盖。
/// 任何一块解析失败就说明输入本身已经坏到不是逐块可解析的程度，退回历史的逐行
/// 丢弃策略，不让这次修复反而让原本能跑的输入报错。
fn normalize_duplicate_toml_text(contents: &str) -> String {
    match merge_duplicate_toml_blocks(contents) {
        Some(merged) => normalize_optional_toml(merged),
        None => normalize_duplicate_toml_text_line_fallback(contents),
    }
}

/// 按不带前导空白的 `[table]` / `[[array_table]]` 行、以及根级重复键，切成若干
/// 独立可解析的 TOML 片段，再逐块 parse 后语义合并。
///
/// 只按表头切块不够：`model = "a"\nmodel = "b"\n` 两行根键都落在同一个块里，
/// 直接喂给 `DocumentMut::parse` 会因为 TOML 语法本身不允许根级重复键而整体
/// 解析失败。所以还要在「当前块的根级部分已经出现过这个 key」时，先切出一个
/// 新块，让后一次赋值单独成块参与合并（合并语义是后写覆盖前写）。
fn merge_duplicate_toml_blocks(contents: &str) -> Option<DocumentMut> {
    let mut blocks: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_in_root = true;
    let mut current_root_keys: HashSet<String> = HashSet::new();
    // 当前块的表头路径。父表头与它的真子表必须留在同一块里一起解析：子表
    // 如果单独成块，toml_edit 会把父级数组表隐式降级成普通表，合并阶段整棵
    // 数组表被覆盖，外层表头随之不再打印。
    let mut current_header_path: Option<String> = None;
    // 当前块内已声明过的标准表（非数组表）路径。同一个块里重复声明同一个
    // 标准表会让整块 TOML 解析失败，随后整体退回逐行去重、丢掉后出现的字段。
    let mut current_declared_headers: HashSet<String> = HashSet::new();

    for line in contents.lines() {
        let trimmed = line.trim();
        let is_new_table_header = trimmed.starts_with('[') && trimmed.ends_with(']');

        if is_new_table_header {
            let header_path = toml_header_path_of_line(trimmed);
            let is_strict_child = match (current_header_path.as_deref(), header_path) {
                (Some(parent), Some(child)) => is_strict_toml_child_path(parent, child),
                _ => false,
            };
            let is_array_table = trimmed.starts_with("[[");
            // 同一块里重复声明同一个标准表会让整块解析失败（真实故障：两个
            // [mcp_servers.node_repl] 各写一部分键），随后整体退回逐行去重，
            // 把后出现的那段字段整段丢掉。数组表允许重复声明，不参与判定。
            let is_repeated_standard_table = match header_path {
                Some(path) if !is_array_table => current_declared_headers.contains(path),
                _ => false,
            };

            if !is_strict_child || is_repeated_standard_table {
                if !current.trim().is_empty() {
                    blocks.push(std::mem::take(&mut current));
                }
                current_in_root = false;
                current_root_keys.clear();
                current_declared_headers.clear();
                current_header_path = header_path.map(str::to_string);
            }
            if let Some(path) = header_path {
                if !is_array_table {
                    current_declared_headers.insert(path.to_string());
                }
            }
        } else if current_in_root && !trimmed.is_empty() && !trimmed.starts_with('#') {
            if let Some((key, _)) = trimmed.split_once('=') {
                let key = key.trim().to_string();
                if !key.is_empty() && !current_root_keys.insert(key) {
                    // 同一个根键在当前块里再次出现：先把当前块切出去，
                    // 让这一行作为新块的第一行，参与合并时以「后写」身份覆盖前值。
                    if !current.trim().is_empty() {
                        blocks.push(std::mem::take(&mut current));
                    }
                    current_root_keys.clear();
                }
            }
        }

        current.push_str(line);
        current.push('\n');
    }
    if !current.trim().is_empty() {
        blocks.push(current);
    }

    let mut merged = DocumentMut::new();
    for block in blocks {
        if let Ok(block_doc) = block.parse::<DocumentMut>() {
            merge_toml_table_like(merged.as_table_mut(), block_doc.as_table());
            continue;
        }
        // 单块解析失败时只降级这一块（块内逐行去重后再试），而不是让整体退回
        // 全局逐行去重，避免一处坏块把其它块里已经解析好的字段一起丢掉。
        let repaired = dedupe_duplicate_headers_within_block(&block);
        let block_doc: DocumentMut = repaired.parse().ok()?;
        merge_toml_table_like(merged.as_table_mut(), block_doc.as_table());
    }
    Some(merged)
}

/// 单块级别的降级：在这一个块内部按整行表头字符串去重，保留首次出现的表头
/// 及其表体，丢弃重复表头与它后面的表体。只在整块解析失败时对该块使用，
/// 不改变其它块已经解析好的结果。
fn dedupe_duplicate_headers_within_block(block: &str) -> String {
    let mut seen_headers = HashSet::new();
    let mut kept = Vec::new();
    let mut skipping_duplicate_table = false;
    for line in block.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            skipping_duplicate_table = !seen_headers.insert(trimmed.to_string());
            if skipping_duplicate_table {
                continue;
            }
            kept.push(line);
            continue;
        }
        if skipping_duplicate_table {
            continue;
        }
        kept.push(line);
    }
    kept.join("\n")
}

/// 取出表头行括号里的路径；不是表头行时返回 None。
fn toml_header_path_of_line(trimmed: &str) -> Option<&str> {
    let inner = if let Some(rest) = trimmed.strip_prefix("[[") {
        rest.strip_suffix("]]")?
    } else if let Some(rest) = trimmed.strip_prefix('[') {
        rest.strip_suffix(']')?
    } else {
        return None;
    };
    let path = inner.trim();
    if path.is_empty() { None } else { Some(path) }
}

/// 子表路径判定必须按点分段多出一级，而不是字符串前缀。
fn is_strict_toml_child_path(parent: &str, child: &str) -> bool {
    match child.strip_prefix(parent) {
        Some(rest) => rest.strip_prefix('.').is_some_and(|tail| !tail.is_empty()),
        None => false,
    }
}

/// 逐块合并失败时的保底路径：原历史实现，逐行文本去重（丢弃后出现的重复表头/
/// 根键），保证至少不比修复前更差。
fn normalize_duplicate_toml_text_line_fallback(contents: &str) -> String {
    let mut seen_root_keys = HashSet::new();
    let mut seen_headers = HashSet::new();
    let mut kept = Vec::new();
    let mut skipping_duplicate_table = false;
    let mut in_root = true;

    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_root = false;
            skipping_duplicate_table = !seen_headers.insert(trimmed.to_string());
            if skipping_duplicate_table {
                continue;
            }
            kept.push(line);
            continue;
        }

        if skipping_duplicate_table {
            continue;
        }

        if in_root && !trimmed.is_empty() && !trimmed.starts_with('#') {
            if let Some((key, _)) = trimmed.split_once('=') {
                let key = key.trim();
                if !key.is_empty() && !key.contains('.') && !seen_root_keys.insert(key.to_string())
                {
                    continue;
                }
            }
        }

        kept.push(line);
    }

    normalize_text_toml(kept.join("\n"))
}

fn merge_toml_item(target: &mut Item, source: &Item) {
    if let Some(source_table) = source.as_table_like() {
        if let Some(target_table) = target.as_table_like_mut() {
            merge_toml_table_like(target_table, source_table);
            return;
        }
    }
    // 数组表（[[table]]）重复出现时必须按条目追加，不能整棵替换：
    // 每个独立的 [[skills.config]] 块只含一个条目，逐块合并阶段整棵覆盖会把
    // N 条用户规则塌缩成最后出现的那 1 条（issue #3115：切换供应商后
    // config.toml 里 260 条 [[skills.config]] 只剩最后写的 1 条）。
    if let (Some(target_array), Some(source_array)) =
        (target.as_array_of_tables_mut(), source.as_array_of_tables())
    {
        for entry in source_array.iter() {
            target_array.push(entry.clone());
        }
        return;
    }
    *target = source.clone();
}

fn merge_toml_table_like(target: &mut dyn TableLike, source: &dyn TableLike) {
    for (key, source_item) in source.iter() {
        match target.get_mut(key) {
            Some(target_item) => merge_toml_item(target_item, source_item),
            None => {
                target.insert(key, source_item.clone());
            }
        }
    }
}

fn normalize_optional_toml(doc: DocumentMut) -> String {
    let contents = doc.to_string();
    if contents.trim().is_empty() {
        String::new()
    } else {
        ensure_trailing_newline(contents)
    }
}

fn list_context_entries_for_table(doc: &DocumentMut, table_name: &str) -> Vec<CodexContextEntry> {
    let Some(table) = doc.get(table_name).and_then(Item::as_table) else {
        return Vec::new();
    };
    table
        .iter()
        .filter_map(|(id, item)| {
            let table = item.as_table()?;
            let body = table_body_to_string(table);
            Some(CodexContextEntry {
                id: id.to_string(),
                kind: context_kind_name(table_name).to_string(),
                title: id.to_string(),
                summary: context_entry_summary(&body),
                toml_body: body,
                enabled: context_entry_enabled(table),
            })
        })
        .collect()
}

fn table_body_to_string(table: &Table) -> String {
    let mut doc = DocumentMut::new();
    merge_toml_table_like(doc.as_table_mut(), table);
    normalize_optional_toml(doc)
}

fn context_table_name(kind: &str) -> anyhow::Result<&'static str> {
    match kind {
        "mcp" | "mcpServer" | "mcpServers" => Ok("mcp_servers"),
        "skill" | "skills" => Ok("skills"),
        "plugin" | "plugins" => Ok("plugins"),
        other => anyhow::bail!("未知上下文类型：{other}"),
    }
}

fn context_kind_name(table: &str) -> &'static str {
    match table {
        "mcp_servers" => "mcp",
        "skills" => "skill",
        "plugins" => "plugin",
        _ => "unknown",
    }
}

fn context_entry_summary(body: &str) -> String {
    body.lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with('#'))
        .unwrap_or("")
        .chars()
        .take(96)
        .collect()
}

fn context_entry_enabled(table: &Table) -> bool {
    if table
        .get("enabled")
        .and_then(|value| value.as_bool())
        .is_some_and(|enabled| !enabled)
    {
        return false;
    }
    if table
        .get("disabled")
        .and_then(|value| value.as_bool())
        .is_some_and(|disabled| disabled)
    {
        return false;
    }
    true
}

fn read_optional_text(path: &Path) -> anyhow::Result<String> {
    match std::fs::read_to_string(path) {
        Ok(contents) => Ok(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
            // 上游客户端在中文代码页下可能把 config.toml 写成 GBK/ANSI 字节（#585）。
            // 不能按「没有 live 配置」返回空串：那样切换供应商会把 MCP、项目信任、
            // Windows 沙箱等非供应商设置全部丢掉且毫无提示。这里按 UTF-8 宽松解码——
            // TOML 结构与 ASCII 内容完整保留，只有无法识别的字节变成 U+FFFD；
            // 原始字节先按内容哈希备份一次（同一内容重复读取不再重复备份）。
            let bytes = std::fs::read(path)?;
            let digest = sha2::Sha256::digest(&bytes);
            let tag: String = digest.iter().take(6).map(|byte| format!("{byte:02x}")).collect();
            let backup = path.with_file_name(format!(
                "{}.invalid-utf8-{tag}.bak",
                path.file_name()
                    .map(|name| name.to_string_lossy().to_string())
                    .unwrap_or_else(|| "config.toml".to_string()),
            ));
            let backup_result = if backup.exists() {
                Ok(())
            } else {
                std::fs::write(&backup, &bytes)
            };
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "relay_config.non_utf8_config",
                serde_json::json!({
                    "path": path.to_string_lossy(),
                    "backup": backup.to_string_lossy(),
                    "backup_ok": backup_result.is_ok(),
                    "error": error.to_string(),
                }),
            );
            if backup_result.is_err() {
                return Err(error).context(
                    "config.toml 不是有效 UTF-8，且无法创建备份；原文件未修改",
                );
            }
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        }
        Err(error) => Err(error.into()),
    }
}

pub fn create_live_backup(
    home: &Path,
    config: Option<&[u8]>,
    auth: Option<&[u8]>,
) -> anyhow::Result<Option<String>> {
    if config.is_none() && auth.is_none() {
        return Ok(None);
    }

    let backup_dir = home
        .join("backups")
        .join(format!("codex-plus-live-{}", timestamp_millis()));
    std::fs::create_dir_all(&backup_dir)?;
    if let Some(config) = config {
        std::fs::write(backup_dir.join("config.toml"), config)?;
    }
    if let Some(auth) = auth {
        std::fs::write(backup_dir.join("auth.json"), auth)?;
    }
    Ok(Some(backup_dir.to_string_lossy().to_string()))
}

fn timestamp_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn ensure_trailing_newline(mut contents: String) -> String {
    if !contents.ends_with('\n') {
        contents.push('\n');
    }
    contents
}

fn auth_json_chatgpt_account_label(path: &Path) -> Option<Option<String>> {
    let Ok(contents) = std::fs::read_to_string(path) else {
        return None;
    };
    let Ok(value) = serde_json::from_str::<Value>(&contents) else {
        return None;
    };
    let is_chatgpt = value
        .get("auth_mode")
        .and_then(Value::as_str)
        .map(|mode| mode.eq_ignore_ascii_case("chatgpt"))
        .unwrap_or(false);
    let tokens = value.get("tokens")?;
    if !is_chatgpt || !tokens_have_login_secret(tokens) {
        return None;
    }
    Some(account_label_from_tokens(tokens))
}

fn tokens_have_login_secret(tokens: &Value) -> bool {
    ["access_token", "id_token", "refresh_token"]
        .iter()
        .any(|key| {
            tokens
                .get(*key)
                .and_then(Value::as_str)
                .map(|token| !token.trim().is_empty())
                .unwrap_or(false)
        })
}

fn account_label_from_tokens(tokens: &Value) -> Option<String> {
    ["id_token", "access_token"].iter().find_map(|key| {
        tokens
            .get(*key)
            .and_then(Value::as_str)
            .and_then(account_label_from_jwt)
    })
}

fn account_label_from_jwt(token: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    use base64::Engine;
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.as_bytes())
        .ok()
        .or_else(|| {
            base64::engine::general_purpose::URL_SAFE
                .decode(payload.as_bytes())
                .ok()
        })?;
    let value: Value = serde_json::from_slice(&decoded).ok()?;
    value
        .get("email")
        .and_then(Value::as_str)
        .or_else(|| {
            value
                .get("https://api.openai.com/profile")
                .and_then(|profile| profile.get("email"))
                .and_then(Value::as_str)
        })
        .or_else(|| value.get("name").and_then(Value::as_str))
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(ToString::to_string)
}

pub fn root_key_string(contents: &str, key: &str) -> Option<String> {
    root_key_value(contents, key).map(unquote_toml_string)
}

fn root_key_value<'a>(contents: &'a str, key: &str) -> Option<&'a str> {
    for line in contents.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            return None;
        }
        if trimmed.starts_with('#') || trimmed.is_empty() {
            continue;
        }
        let Some((name, value)) = trimmed.split_once('=') else {
            continue;
        };
        if name.trim() == key {
            return Some(value);
        }
    }
    None
}

fn unquote_toml_string(value: &str) -> String {
    let value = value.trim();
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

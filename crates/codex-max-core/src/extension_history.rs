//! 拓展只读访问 Codex 会话历史：会话列表来自 Codex 的线程表，消息来自会话的 rollout 文件。
//!
//! 全程只读：数据库以只读方式打开（WAL 下用 immutable 兜底），rollout 只读不写。返回的是
//! 整理过的条目（消息、工具调用、工具结果、推理摘要），不含加密推理内容与 Codex 注入的环境上下文。

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::hash::{DefaultHasher, Hasher};
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};

use anyhow::Context;
use rusqlite::{Connection, OpenFlags, params_from_iter};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// 一页最多取多少条，防止拓展一次把超长会话全拉进页面。
pub const MAX_PAGE: usize = 500;
/// 单个条目文本的截断长度（工具输出可能极长）。
const MAX_TEXT: usize = 20_000;

static THREAD_NAMES: OnceLock<Mutex<crate::session_names::ThreadNameCache>> = OnceLock::new();

/// Codex 注入到用户消息里的上下文块，不是用户自己说的话。
const INJECTED_PREFIXES: &[&str] = &[
    "<environment_context>",
    "<user_instructions>",
    "<permissions instructions>",
    "<turn_aborted>",
    "# AGENTS.md instructions",
];

fn open_readonly(path: &Path) -> anyhow::Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if let Ok(connection) = Connection::open_with_flags(path, flags) {
        if connection.query_row("SELECT count(*) FROM threads", [], |_| Ok(())).is_ok() {
            return Ok(connection);
        }
    }
    // WAL 模式下只读连接可能因为写不了 -shm 而打不开：退到 immutable（读到的是已落盘的内容）。
    let uri = format!("file:{}?mode=ro&immutable=1", path.display());
    Connection::open_with_flags(uri, flags).with_context(|| format!("无法只读打开 {}", path.display()))
}

fn table_columns(connection: &Connection) -> anyhow::Result<Vec<String>> {
    let mut statement = connection.prepare("PRAGMA table_info(threads)")?;
    let columns = statement.query_map([], |row| row.get::<_, String>(1))?.collect::<Result<Vec<_>, _>>()?;
    Ok(columns)
}

pub(crate) fn thread_db(home: &Path) -> anyhow::Result<(Connection, Vec<String>)> {
    for path in crate::codex_sqlite::codex_session_db_paths_from_home(home) {
        if !path.exists() {
            continue;
        }
        if let Ok(connection) = open_readonly(&path) {
            let columns = table_columns(&connection)?;
            if columns.iter().any(|column| column == "id") && columns.iter().any(|column| column == "rollout_path") {
                return Ok((connection, columns));
            }
        }
    }
    anyhow::bail!("没有找到 Codex 的会话数据库")
}

/// 线程表里我们会读的列；旧版本缺的列按空值处理。
const THREAD_COLUMNS: &[&str] = &[
    "id", "title", "cwd", "model", "created_at", "updated_at", "archived", "first_user_message", "rollout_path", "git_branch",
];

fn select_list(columns: &[String]) -> String {
    THREAD_COLUMNS
        .iter()
        .map(|column| if columns.iter().any(|existing| existing == column) { (*column).to_string() } else { format!("NULL AS {column}") })
        .collect::<Vec<_>>()
        .join(", ")
}

fn thread_value(row: &rusqlite::Row<'_>) -> rusqlite::Result<(Value, Option<String>)> {
    let text = |index: usize| row.get::<_, Option<String>>(index).ok().flatten();
    let number = |index: usize| row.get::<_, Option<i64>>(index).ok().flatten();
    let rollout = text(8);
    Ok((
        json!({
            "id": text(0).unwrap_or_default(),
            "title": text(1).unwrap_or_default(),
            "cwd": text(2).unwrap_or_default(),
            "model": text(3).unwrap_or_default(),
            "createdAt": number(4),
            "updatedAt": number(5),
            "archived": number(6).unwrap_or(0) != 0,
            "preview": truncate(&text(7).unwrap_or_default(), 200),
            "gitBranch": text(9).unwrap_or_default(),
        }),
        rollout,
    ))
}

/// 会话列表：`{ search?, archived?, limit?, offset? }`，按更新时间倒序。
pub fn list_sessions(home: &Path, query: &Value) -> anyhow::Result<Value> {
    let (connection, columns) = thread_db(home)?;
    let has = |column: &str| columns.iter().any(|existing| existing == column);
    let limit = query.get("limit").and_then(Value::as_u64).unwrap_or(50).clamp(1, MAX_PAGE as u64) as usize;
    let offset = query.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let mut conditions = Vec::new();
    let mut values: Vec<String> = Vec::new();
    if has("archived") {
        match query.get("archived").and_then(Value::as_bool) {
            Some(true) => conditions.push("archived != 0".to_string()),
            Some(false) | None => conditions.push("(archived = 0 OR archived IS NULL)".to_string()),
        }
    }
    if let Some(search) = query.get("search").and_then(Value::as_str).map(str::trim).filter(|text| !text.is_empty()) {
        let fields = ["title", "first_user_message", "cwd"].into_iter().filter(|column| has(column)).collect::<Vec<_>>();
        if !fields.is_empty() {
            let pattern = format!("%{}%", search.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
            conditions.push(format!(
                "({})",
                fields.iter().map(|column| format!("{column} LIKE ? ESCAPE '\\'")).collect::<Vec<_>>().join(" OR ")
            ));
            values.extend(std::iter::repeat_n(pattern, fields.len()));
        }
    }
    let filter = if conditions.is_empty() { String::new() } else { format!(" WHERE {}", conditions.join(" AND ")) };
    let order = if has("updated_at") { " ORDER BY updated_at DESC" } else { "" };
    let total: i64 = connection.query_row(&format!("SELECT count(*) FROM threads{filter}"), params_from_iter(values.iter()), |row| row.get(0))?;
    let sql = format!("SELECT {} FROM threads{filter}{order} LIMIT {limit} OFFSET {offset}", select_list(&columns));
    let mut statement = connection.prepare(&sql)?;
    let sessions = statement
        .query_map(params_from_iter(values.iter()), thread_value)?
        .filter_map(Result::ok)
        .map(|(session, _)| session)
        .collect::<Vec<_>>();
    Ok(json!({ "sessions": sessions, "total": total, "offset": offset, "limit": limit }))
}

/// 按条件筛会话：条件下推到 SQL，不受「最近 500 条」限制。
/// `{ id?, cwd?（前缀）, archived?, createdAfter?, createdBefore?, limit? }`
fn filter_sessions(home: &Path, options: &Value) -> anyhow::Result<Value> {
    let (connection, columns) = thread_db(home)?;
    let has = |column: &str| columns.iter().any(|existing| existing == column);
    let mut conditions = Vec::new();
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(id) = options.get("id").and_then(Value::as_str) {
        conditions.push("id = ?".to_string());
        values.push(id.to_string().into());
    }
    if has("archived") {
        match options.get("archived").and_then(Value::as_bool) {
            Some(true) => conditions.push("archived != 0".to_string()),
            Some(false) => conditions.push("(archived = 0 OR archived IS NULL)".to_string()),
            // 按 id 精确查时不限归档状态；其余默认只看未归档。
            None if options.get("id").is_some() => {}
            None => conditions.push("(archived = 0 OR archived IS NULL)".to_string()),
        }
    }
    if let (Some(cwd), true) = (options.get("cwd").and_then(Value::as_str), has("cwd")) {
        conditions.push("cwd LIKE ? ESCAPE '\\'".to_string());
        values.push(format!("{}%", cwd.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")).into());
    }
    if has("created_at") {
        if let Some(after) = options.get("createdAfter").and_then(Value::as_i64) {
            conditions.push("created_at >= ?".to_string());
            values.push(after.into());
        }
        if let Some(before) = options.get("createdBefore").and_then(Value::as_i64) {
            conditions.push("created_at < ?".to_string());
            values.push(before.into());
        }
    }
    let limit = options.get("limit").and_then(Value::as_u64).unwrap_or(MAX_PAGE as u64).clamp(1, MAX_PAGE as u64);
    let filter = if conditions.is_empty() { String::new() } else { format!(" WHERE {}", conditions.join(" AND ")) };
    let order = if has("updated_at") { " ORDER BY updated_at DESC" } else { "" };
    let sql = format!("SELECT {} FROM threads{filter}{order} LIMIT {limit}", select_list(&columns));
    let mut statement = connection.prepare(&sql)?;
    let sessions = statement
        .query_map(params_from_iter(values.iter()), thread_value)?
        .filter_map(Result::ok)
        .map(|(session, _)| session)
        .collect::<Vec<_>>();
    Ok(Value::Array(sessions))
}

fn find_thread(home: &Path, id: &str) -> anyhow::Result<(Value, Option<PathBuf>)> {
    let (connection, columns) = thread_db(home)?;
    let sql = format!("SELECT {} FROM threads WHERE id = ?1", select_list(&columns));
    let (session, rollout) = connection
        .query_row(&sql, [id], thread_value)
        .map_err(|_| anyhow::anyhow!("没有找到会话 {id}"))?;
    Ok((session, rollout.filter(|path| !path.is_empty()).map(PathBuf::from)))
}

/// 单个会话的元信息。
pub fn get_session(home: &Path, id: &str) -> anyhow::Result<Value> {
    Ok(find_thread(home, id)?.0)
}

fn truncate(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let mut cut = text.chars().take(limit).collect::<String>();
    cut.push('…');
    cut
}

fn content_text(content: &Value) -> String {
    content
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|block| match block.get("type").and_then(Value::as_str)? {
            "input_text" | "output_text" | "text" => block.get("text").and_then(Value::as_str).map(str::to_string),
            "input_image" => Some("[图片]".to_string()),
            _ => None,
        })
        .filter(|text| {
            let trimmed = text.trim_start();
            !trimmed.is_empty() && !INJECTED_PREFIXES.iter().any(|prefix| trimmed.starts_with(prefix))
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn output_text(output: &Value) -> String {
    match output {
        Value::String(text) => text.clone(),
        Value::Array(_) => content_text(output),
        Value::Object(object) => object
            .get("content")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| output.to_string()),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// 把 rollout 整理成事件日志：`{ type, seq, time, data }`，seq 从 0 连续编号。
/// 类型：`turn/start`、`user/message`、`assistant/message`、`assistant/reasoning`、`tool/call`、`tool/result`、
/// `turn/complete`（含耗时）、`turn/aborted`（含原因）、`token/usage`、`session/compacted`。
fn parse_events(content: &str, events: &mut Vec<Value>, mut turn: String) -> String {
    let push = |events: &mut Vec<Value>, kind: &str, time: &str, data: Value| {
        let seq = events.len();
        events.push(json!({ "type": kind, "seq": seq, "time": time, "data": data }));
    };
    for line in content.lines() {
        let Ok(event) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let payload = &event["payload"];
        let time = event.get("timestamp").and_then(Value::as_str).unwrap_or_default();
        match (event["type"].as_str(), payload["type"].as_str()) {
            (Some("turn_context"), _) | (Some("event_msg"), Some("task_started")) => {
                if let Some(id) = payload["turn_id"].as_str().filter(|id| *id != turn) {
                    turn = id.to_string();
                    push(events, "turn/start", time, json!({ "turn": turn }));
                }
            }
            (Some("response_item"), Some("message")) => {
                let role = payload["role"].as_str().unwrap_or_default();
                if role != "user" && role != "assistant" {
                    continue;
                }
                let text = content_text(&payload["content"]);
                if text.trim().is_empty() {
                    continue;
                }
                let mut data = json!({ "turn": turn, "id": payload["id"].as_str().unwrap_or_default(), "text": truncate(&text, MAX_TEXT) });
                if role == "assistant" {
                    data["phase"] = payload.get("phase").cloned().unwrap_or(Value::Null);
                }
                push(events, if role == "user" { "user/message" } else { "assistant/message" }, time, data);
            }
            (Some("response_item"), Some(kind @ ("function_call" | "custom_tool_call"))) => {
                let input = if kind == "function_call" { &payload["arguments"] } else { &payload["input"] };
                let input = input.as_str().map(str::to_string).unwrap_or_else(|| input.to_string());
                push(events, "tool/call", time, json!({
                    "turn": turn, "name": payload["name"].as_str().unwrap_or_default(),
                    "callId": payload["call_id"].as_str().unwrap_or_default(), "input": truncate(&input, MAX_TEXT),
                }));
            }
            (Some("response_item"), Some("function_call_output" | "custom_tool_call_output")) => {
                push(events, "tool/result", time, json!({
                    "turn": turn, "callId": payload["call_id"].as_str().unwrap_or_default(),
                    "output": truncate(&output_text(&payload["output"]), MAX_TEXT),
                }));
            }
            (Some("event_msg"), Some("task_complete")) => {
                push(events, "turn/complete", time, json!({
                    "turn": payload["turn_id"].as_str().unwrap_or(&turn),
                    "durationMs": payload.get("duration_ms").cloned().unwrap_or(Value::Null),
                    "lastMessage": truncate(payload["last_agent_message"].as_str().unwrap_or_default(), MAX_TEXT),
                }));
            }
            (Some("event_msg"), Some("turn_aborted")) => {
                push(events, "turn/aborted", time, json!({
                    "turn": payload["turn_id"].as_str().unwrap_or(&turn),
                    "reason": payload.get("reason").cloned().unwrap_or(Value::Null),
                }));
            }
            (Some("event_msg"), Some("token_count")) => {
                if let Some(info) = payload.get("info").filter(|info| !info.is_null()) {
                    push(events, "token/usage", time, json!({
                        "turn": turn,
                        "total": info.get("total_token_usage").cloned().unwrap_or(Value::Null),
                        "last": info.get("last_token_usage").cloned().unwrap_or(Value::Null),
                        "contextWindow": info.get("model_context_window").cloned().unwrap_or(Value::Null),
                    }));
                }
            }
            (Some("compacted"), _) | (Some("event_msg"), Some("context_compacted")) => {
                push(events, "session/compacted", time, json!({ "turn": turn }));
            }
            (Some("response_item"), Some("reasoning")) => {
                let summary = payload["summary"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|part| part.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("\n\n");
                if !summary.trim().is_empty() {
                    push(events, "assistant/reasoning", time, json!({ "turn": turn, "text": truncate(&summary, MAX_TEXT) }));
                }
            }
            _ => {}
        }
    }
    turn
}

const EVENT_CACHE_LIMIT: usize = 64;
const SEARCH_MISS_LIMIT: usize = 4096;

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    identity: (u64, u64),
    modified: std::time::SystemTime,
    len: u64,
}

fn open_rollout(path: &Path) -> anyhow::Result<(File, FileStamp)> {
    let file = File::open(path).with_context(|| format!("无法读取 rollout {}", path.display()))?;
    let meta = file.metadata()?;
    let identity = crate::codex_sqlite::opened_file_identity(&file)?;
    Ok((file, FileStamp { identity, modified: meta.modified()?, len: meta.len() }))
}

struct CachedEvents {
    stamp: FileStamp,
    complete_checksum: Option<u64>,
    turn: String,
    events: Arc<Vec<Value>>,
}

#[derive(Default)]
struct EventCache {
    entries: HashMap<PathBuf, Arc<Mutex<Option<CachedEvents>>>>,
    order: VecDeque<PathBuf>,
    // 只保留文件状态和查询指纹，不让跨会话搜索无限保留正文。
    misses: HashMap<PathBuf, (FileStamp, [u8; 32])>,
}

static EVENT_CACHE: LazyLock<Mutex<EventCache>> = LazyLock::new(Default::default);

fn cached_rollout_events(path: &Path, mut file: File, stamp: FileStamp, scanning: bool) -> anyhow::Result<Arc<Vec<Value>>> {
    // 只在同一文件内串行更新，读盘和解析时不占全局锁。
    let slot = {
        let mut cache = EVENT_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = cache.entries.get(path) {
            slot.clone()
        } else if scanning && cache.order.len() == EVENT_CACHE_LIMIT {
            // 跨会话搜索只填空位，避免顺序扫描把正在订阅的会话逐个挤出。
            Arc::default()
        } else {
            if cache.order.len() == EVENT_CACHE_LIMIT {
                let oldest = cache.order.pop_front().unwrap();
                cache.entries.remove(&oldest);
            }
            let slot = Arc::default();
            cache.order.push_back(path.to_owned());
            cache.entries.insert(path.to_owned(), Arc::clone(&slot));
            slot
        }
    };
    let mut current = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(old) = current.as_ref().filter(|old| old.stamp == stamp) {
        return Ok(old.events.clone());
    }

    // 文件变长也可能是原地重写。分块核对前缀，避免再次分配整份历史。
    let mut hash = DefaultHasher::new();
    let mut start = 0;
    if let Some(old) = current.as_ref()
        && let Some(checksum) = old.complete_checksum
        && old.stamp.identity == stamp.identity && old.stamp.len < stamp.len
    {
        let mut prefix = file.by_ref().take(old.stamp.len);
        let mut buf = [0; 64 * 1024];
        while prefix.limit() > 0 {
            let n = prefix.read(&mut buf)?;
            anyhow::ensure!(n > 0, "读取期间会话已截断");
            hash.write(&buf[..n]);
        }
        if hash.finish() == checksum {
            start = old.stamp.len;
        } else {
            file.rewind()?;
            hash = DefaultHasher::new();
        }
    }
    let mut changed = String::new();
    file.take(stamp.len - start).read_to_string(&mut changed)?;
    anyhow::ensure!(changed.len() as u64 == stamp.len - start, "读取期间会话已截断");
    // 半行在下一次增长时重读；仅为搜索打开的文件不预付整份校验成本。
    let complete_checksum = (changed.ends_with('\n') && (!scanning || start > 0)).then(|| {
        hash.write(changed.as_bytes());
        hash.finish()
    });
    let (mut events, turn) = match current.take() {
        Some(old) if start > 0 => (old.events, old.turn),
        _ => (Arc::default(), String::new()),
    };
    let turn = parse_events(&changed, Arc::make_mut(&mut events), turn);
    *current = Some(CachedEvents { stamp, complete_checksum, turn, events: events.clone() });
    Ok(events)
}

fn session_events(home: &Path, id: &str) -> anyhow::Result<(Value, Arc<Vec<Value>>)> {
    let (session, rollout) = find_thread(home, id)?;
    let rollout = rollout.with_context(|| format!("会话 {id} 没有 rollout 文件"))?;
    let (file, stamp) = open_rollout(&rollout)?;
    Ok((session, cached_rollout_events(&rollout, file, stamp, false)?))
}

/// 事件里可供文本检索的内容。
fn event_text(event: &Value) -> String {
    let data = &event["data"];
    ["text", "input", "output", "name"]
        .iter()
        .filter_map(|key| data.get(*key).and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("\n")
}

fn type_filter(params: &Value) -> Option<Vec<String>> {
    match params.get("types") {
        Some(Value::String(kind)) => Some(vec![kind.clone()]),
        Some(Value::Array(kinds)) => Some(kinds.iter().filter_map(Value::as_str).map(str::to_string).collect()),
        _ => None,
    }
}

fn matches_types(event: &Value, types: &Option<Vec<String>>) -> bool {
    types.as_ref().is_none_or(|types| types.iter().any(|kind| event["type"].as_str() == Some(kind.as_str())))
}

/// 轻量事件：长文本只留前 200 字，供列表浏览。
fn lightweight(mut event: Value) -> Value {
    if let Some(data) = event.get_mut("data").and_then(Value::as_object_mut) {
        for key in ["text", "input", "output"] {
            if let Some(text) = data.get(key).and_then(Value::as_str) {
                let short = truncate(text, 200);
                data.insert(key.to_string(), json!(short));
            }
        }
    }
    event
}

fn page(params: &Value, default_limit: usize) -> (usize, usize) {
    let limit = params.get("limit").and_then(Value::as_u64).map(|limit| limit as usize).unwrap_or(default_limit).clamp(1, MAX_PAGE);
    let offset = params
        .get("cursor")
        .and_then(|cursor| cursor.as_str().and_then(|text| text.parse().ok()).or_else(|| cursor.as_u64()))
        .or_else(|| params.get("offset").and_then(Value::as_u64))
        .unwrap_or(0) as usize;
    (offset, limit)
}

fn lowercase_contains(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

/// 按方法名分派，方法与参数形状对齐会话查询服务：
/// - `listSessions({ archived?, limit?, offset? })` → 会话数组（新到旧）
/// - `filterSessions({ id?, cwd?, archived?, createdAfter?, createdBefore?, limit? })` → 会话数组
/// - `readSession(id)` → `{ session, events }`
/// - `readTitle(id)` → 标题字符串
/// - `listEvents(id, { types?, offset?, limit?, fromEnd? })` → 轻量事件数组
/// - `filterEvents(id, { types?, text?, limit? })` → 事件数组
/// - `readEvent({ sessionId, seq, before?, after? })` → 以 seq 为中心的事件窗口
/// - `readEventsSince({ sessionId, seq, limit? })` → seq 及之后的完整事件（订阅会话用）
/// - `searchSessions({ query, limit?, cursor? })` → `{ items, nextCursor }`
/// - `searchEvents({ query, sessionId?, types?, limit?, cursor? })` → `{ items: [{ sessionId, event }], nextCursor }`
pub fn call(home: &Path, method: &str, params: &Value) -> anyhow::Result<Value> {
    let id_param = || -> anyhow::Result<String> {
        params
            .as_str()
            .or_else(|| params.get("id").and_then(Value::as_str))
            .or_else(|| params.get("sessionId").and_then(Value::as_str))
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .context("缺少会话 id")
    };
    let options = params.get("options").cloned().unwrap_or_else(|| params.clone());
    Ok(match method {
        "listSessions" => list_sessions(home, &options)?["sessions"].take(),
        "filterSessions" => filter_sessions(home, &options)?,
        "readSession" => {
            let (session, events) = session_events(home, &id_param()?)?;
            json!({ "session": session, "events": events.as_ref() })
        }
        "readTitle" => {
            let id = id_param()?;
            let mut title = get_session(home, &id)?["title"].take();
            let mut names = THREAD_NAMES.get_or_init(Default::default).lock()
                .map_err(|_| anyhow::anyhow!("会话名称缓存不可用"))?;
            if let Some(name) = names.names(&home.join("session_index.jsonl")).get(&id) {
                title = Value::String(name.clone());
            }
            title
        }
        "listEvents" => {
            let (_, events) = session_events(home, &id_param()?)?;
            let types = type_filter(&options);
            let filtered = events.iter().filter(|event| matches_types(event, &types));
            let (offset, limit) = page(&options, 100);
            if options.get("fromEnd").and_then(Value::as_bool).unwrap_or(false) {
                let mut tail: Vec<_> = filtered.rev().skip(offset).take(limit).cloned().map(lightweight).collect();
                tail.reverse();
                Value::Array(tail)
            } else {
                Value::Array(filtered.skip(offset).take(limit).cloned().map(lightweight).collect())
            }
        }
        "filterEvents" => {
            let (_, events) = session_events(home, &id_param()?)?;
            let types = type_filter(&options);
            let text = options.get("text").and_then(Value::as_str).filter(|text| !text.is_empty());
            let limit = options.get("limit").and_then(Value::as_u64).unwrap_or(MAX_PAGE as u64) as usize;
            Value::Array(
                events
                    .iter()
                    .filter(|event| matches_types(event, &types))
                    .filter(|event| text.is_none_or(|text| lowercase_contains(&event_text(event), text)))
                    .take(limit)
                    .cloned()
                    .collect(),
            )
        }
        "readEventsSince" => {
            let (_, events) = session_events(home, &id_param()?)?;
            let seq = options.get("seq").and_then(Value::as_u64).unwrap_or(0) as usize;
            let limit = options.get("limit").and_then(Value::as_u64).unwrap_or(MAX_PAGE as u64).min(MAX_PAGE as u64) as usize;
            Value::Array(events.iter().skip(seq).take(limit).cloned().collect())
        }
        "readEvent" => {
            let (_, events) = session_events(home, &id_param()?)?;
            let seq = options.get("seq").and_then(Value::as_u64).context("缺少 seq")? as usize;
            let before = options.get("before").and_then(Value::as_u64).unwrap_or(0).min(50) as usize;
            let after = options.get("after").and_then(Value::as_u64).unwrap_or(0).min(50) as usize;
            if seq >= events.len() {
                anyhow::bail!("会话里没有 seq {seq}");
            }
            let start = seq.saturating_sub(before);
            let end = (seq + after + 1).min(events.len());
            Value::Array(events[start..end].to_vec())
        }
        "searchSessions" => {
            let query = options.get("query").and_then(Value::as_str).unwrap_or_default();
            let (offset, limit) = page(&options, 20);
            let found = list_sessions(home, &json!({ "search": query, "archived": options.get("archived"), "limit": limit, "offset": offset }))?;
            let total = found["total"].as_u64().unwrap_or(0) as usize;
            let next = (offset + limit < total).then(|| (offset + limit).to_string());
            json!({ "items": found["sessions"], "nextCursor": next })
        }
        "searchEvents" => {
            let query = options.get("query").and_then(Value::as_str).filter(|text| !text.is_empty()).context("缺少 query")?;
            let types = type_filter(&options);
            let (offset, limit) = page(&options, 20);
            // 不给 sessionId 时按新到旧扫全部会话（archived: true 时扫归档的），找够一页就停；解析结果有缓存。
            let session_id = options.get("sessionId").and_then(Value::as_str);
            let sessions = match session_id {
                Some(id) => find_thread(home, id).ok().and_then(|(_, path)| path)
                    .map(|path| (id.to_owned(), path)).into_iter().collect(),
                None => all_session_rollouts(home, options.get("archived").and_then(Value::as_bool).unwrap_or(false))?
            };
            let fingerprint: [u8; 32] = Sha256::digest(serde_json::to_vec(&(query, &types))?).into();
            let mut matches = Vec::new();
            let mut skipped = 0;
            for (id, path) in sessions {
                let Ok((file, stamp)) = open_rollout(&path) else { continue };
                let miss = (stamp, fingerprint);
                if EVENT_CACHE.lock().unwrap_or_else(|e| e.into_inner()).misses.get(&path) == Some(&miss) {
                    continue;
                }
                let Ok(events) = cached_rollout_events(&path, file, stamp, session_id.is_none()) else { continue };
                let mut found = false;
                for event in events.iter() {
                    if !matches_types(event, &types) || !lowercase_contains(&event_text(event), query) {
                        continue;
                    }
                    found = true;
                    if skipped < offset {
                        skipped += 1;
                    } else if matches.len() == limit {
                        return Ok(json!({ "items": matches, "nextCursor": (skipped + limit).to_string() }));
                    } else {
                        matches.push(json!({ "sessionId": id, "event": lightweight(event.clone()) }));
                    }
                }
                if !found {
                    let mut cache = EVENT_CACHE.lock().unwrap_or_else(|e| e.into_inner());
                    if cache.misses.len() < SEARCH_MISS_LIMIT || cache.misses.contains_key(&path) {
                        cache.misses.insert(path, miss);
                    }
                }
            }
            json!({ "items": matches, "nextCursor": null })
        }
        other => anyhow::bail!("会话查询没有方法 {other}"),
    })
}

/// 一次取齐编号和路径，避免每个搜索候选都重新打开线程库。
fn all_session_rollouts(home: &Path, archived: bool) -> anyhow::Result<Vec<(String, PathBuf)>> {
    let (connection, columns) = thread_db(home)?;
    let has = |column: &str| columns.iter().any(|existing| existing == column);
    let filter = if has("archived") {
        if archived { " WHERE archived != 0" } else { " WHERE (archived = 0 OR archived IS NULL)" }
    } else {
        ""
    };
    let order = if has("updated_at") { " ORDER BY updated_at DESC" } else { "" };
    let mut statement = connection.prepare(&format!("SELECT id, rollout_path FROM threads{filter}{order}"))?;
    let rows = statement.query_map([], |row| Ok((row.get(0)?, PathBuf::from(row.get::<_, String>(1)?))))?;
    Ok(rows.filter_map(Result::ok).filter(|(_, path)| !path.as_os_str().is_empty()).collect())
}

/// 桥接路由 `/extensions/history`：`{ method, params }`。
pub fn route(payload: &Value) -> anyhow::Result<Value> {
    route_at(&crate::codex_sqlite::default_codex_home_dir(), payload)
}

pub fn route_at(home: &Path, payload: &Value) -> anyhow::Result<Value> {
    let method = payload.get("method").and_then(Value::as_str).context("缺少方法名")?;
    let result = call(home, method, payload.get("params").unwrap_or(&Value::Null))?;
    Ok(json!({ "status": "ok", "result": result }))
}

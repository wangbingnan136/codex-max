//! 删除服务器时清理本机痕迹：Codex 保存的连接、隧道 LaunchAgent、ssh 配置与密钥文件。
//!
//! 所有删除都先移到 `~/.Trash`，不做永久删除；Codex 正在运行时它会把全局状态从内存
//! 写回，连接条目改为「下次启动前」再删（见 `apply_pending_server_removals`）。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use serde::Serialize;
use serde_json::Value;

use crate::server_panel::{CONNECTIONS_KEY, RemoteConnection, STATE_DB};
use crate::ssh_config::{directive, host_tokens, rewrite_host_line};

const GLOBAL_STATE_FILE: &str = ".codex-global-state.json";
const GLOBAL_STATE_BACKUP_PREFIX: &str = ".codex-global-state.json.backup-";
const ANALYTICS_KEY: &str = "remote-connection-analytics-id-by-host-id";

/// 别名会被用于文件匹配；不允许路径分隔、`..`、空白和开头的 `-`。
pub fn validate_alias(alias: &str) -> Result<()> {
    let alias = alias.trim();
    if alias.is_empty() {
        bail!("服务器别名为空");
    }
    if alias.contains(['/', '\\']) {
        bail!("服务器别名不能包含路径分隔符：{alias}");
    }
    if alias.contains("..") || alias.starts_with('-') {
        bail!("服务器别名不合法：{alias}");
    }
    if alias.chars().any(char::is_whitespace) || alias.chars().any(char::is_control) {
        bail!("服务器别名不能包含空白或控制字符：{alias}");
    }
    Ok(())
}

/// `codex2autodl-<alias>-proxy-<port>.<ext>` → `(alias, port)`；别名按整段精确比较。
pub fn parse_codex2autodl_artifact(name: &str) -> Option<(String, u16)> {
    let rest = name.strip_prefix("codex2autodl-")?;
    let (stem, extension) = rest.rsplit_once('.')?;
    if extension.is_empty() {
        return None;
    }
    let (alias, port) = stem.rsplit_once("-proxy-")?;
    if alias.is_empty() || port.is_empty() || !port.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((alias.to_string(), port.parse().ok()?))
}

fn block_start(line: &str) -> Option<&str> {
    let (keyword, _) = directive(line)?;
    (keyword.eq_ignore_ascii_case("host") || keyword.eq_ignore_ascii_case("match"))
        .then_some(keyword)
}

fn directive_value(line: &str, keyword: &str) -> Option<String> {
    let (line_keyword, rest) = directive(line)?;
    if !line_keyword.eq_ignore_ascii_case(keyword) {
        return None;
    }
    let value = rest.trim().trim_matches(['"', '\'']);
    (!value.is_empty()).then(|| value.to_string())
}

#[derive(Debug, Clone, PartialEq)]
pub struct SshConfigRewrite {
    pub updated: String,
    pub removed_host_blocks: usize,
    pub removed_host_tokens: usize,
    /// 被整段删除的 Host 块里出现的 IdentityFile 值（原样，可能带 `~`）。
    pub removed_identity_files: Vec<String>,
}

/// 删除所有 Host 行精确等于该别名的块；多主机行只摘掉别名本身。
/// HostName / Port 等块内其它行随整块一起消失。
pub fn remove_ssh_config_alias(contents: &str, alias: &str) -> SshConfigRewrite {
    let lines: Vec<&str> = contents.split_inclusive('\n').collect();
    let starts: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(index, line)| block_start(line).map(|_| index))
        .collect();
    let mut removed = vec![false; lines.len()];
    let mut replacements = std::collections::HashMap::new();
    let mut removed_host_blocks = 0;
    let mut removed_host_tokens = 0;
    let mut removed_identity_files = Vec::new();
    for (position, &start) in starts.iter().enumerate() {
        let end = starts.get(position + 1).copied().unwrap_or(lines.len());
        let Some(tokens) = host_tokens(lines[start]) else {
            continue;
        };
        if !tokens.contains(&alias) {
            continue;
        }
        if tokens.iter().all(|token| *token == alias) {
            for line in &lines[start..end] {
                if let Some(identity) = directive_value(line, "identityfile") {
                    removed_identity_files.push(identity);
                }
            }
            for slot in &mut removed[start..end] {
                *slot = true;
            }
            removed_host_blocks += 1;
        } else {
            let remaining: Vec<&str> = tokens
                .iter()
                .copied()
                .filter(|token| *token != alias)
                .collect();
            replacements.insert(start, rewrite_host_line(lines[start], &remaining));
            removed_host_tokens += 1;
        }
    }
    let mut updated = String::with_capacity(contents.len());
    for (index, line) in lines.iter().enumerate() {
        if removed[index] {
            continue;
        }
        match replacements.get(&index) {
            Some(replacement) => updated.push_str(replacement),
            None => updated.push_str(line),
        }
    }
    // Include 即使位于待删除块内，也必须在改写前检查。
    if contents.lines().filter_map(directive).any(|(k, _)| k.eq_ignore_ascii_case("include")) {
        removed_identity_files.clear();
    }
    SshConfigRewrite {
        updated,
        removed_host_blocks,
        removed_host_tokens,
        removed_identity_files,
    }
}

/// 从 ssh config 的 Host 块里读 HostName；没有时返回 None。
pub fn ssh_config_hostname(contents: &str, alias: &str) -> Option<String> {
    let mut active = false;
    for line in contents.lines() {
        if let Some(tokens) = host_tokens(line) {
            active = tokens.len() == 1 && tokens[0] == alias;
            continue;
        }
        if block_start(line).is_some() {
            active = false;
            continue;
        }
        if active && let Some(hostname) = directive_value(line, "hostname") {
            return Some(hostname);
        }
    }
    None
}

fn expand_home(value: &str, home: &Path) -> String {
    if value == "~" {
        return home.to_string_lossy().into_owned();
    }
    if let Some(rest) = value.strip_prefix("~/") {
        return home.join(rest).to_string_lossy().into_owned();
    }
    value.to_string()
}

/// 删除后的配置里，是否还有别的 Host 引用同一个 IdentityFile。
pub fn identity_file_still_referenced(contents: &str, identity: &str, home: &Path) -> bool {
    let target = expand_home(identity, home);
    contents
        .lines()
        .filter_map(|line| directive_value(line, "identityfile"))
        // 按路径组件比较：Windows 上 `~/.ssh/id` 展开后 `\` 与 `/` 混用，比字符串会误判为没人引用而挪走私钥。
        .any(|value| {
            // 带展开标记的引用无法静态排除。路径相异时还需考虑符号链接等别名。
            let path = PathBuf::from(expand_home(&value, home));
            value.contains(['%', '$']) || path == Path::new(&target)
                || (cfg!(windows) && path.to_string_lossy().replace('\\', "/")
                    .eq_ignore_ascii_case(&target.replace('\\', "/")))
                || matches!((path.canonicalize(), Path::new(&target).canonicalize()), (Ok(a), Ok(b)) if a == b)
        })
}

/// 删服务器时会挪进废纸篓的私钥：去重、没有别的 Host 再引用、位于 `~/.ssh` 里（不许 `..` 跳出）。
/// 配置里有 `Include` 时被包含的文件也可能引用同一把私钥，看不全就一律不动。确认框和执行共用这一份。
fn removable_identity_paths(rewrite: &SshConfigRewrite, home: &Path) -> Vec<PathBuf> {
    let ssh_dir = home.join(".ssh");
    let mut seen = HashSet::new();
    rewrite
        .removed_identity_files
        .iter()
        .filter(|identity| seen.insert(identity.as_str()))
        .filter(|identity| !identity_file_still_referenced(&rewrite.updated, identity, home))
        .map(|identity| PathBuf::from(expand_home(identity, home)))
        .filter(|path| {
            path != &ssh_dir && path.starts_with(&ssh_dir)
                && !path.is_dir()
                && !path.ancestors().skip(1).take_while(|p| *p != home).any(Path::is_symlink)
                && !path.components().any(|part| matches!(part, std::path::Component::ParentDir))
        })
        .collect()
}

/// 删除 known_hosts 里该主机的行（`hostname` 与任意 `[hostname]:port`）；哈希条目跳过。
pub fn remove_known_hosts_host(
    contents: &str,
    hostname: &str,
    port: Option<u16>,
) -> (String, usize) {
    let mut updated = String::with_capacity(contents.len());
    let mut removed = 0;
    let bracketed = format!("[{hostname}]:");
    for line in contents.split_inclusive('\n') {
        let body = line.trim_end_matches(['\r', '\n']);
        if body.is_empty() || body.trim_start().starts_with('#') || body.starts_with('|') {
            updated.push_str(line);
            continue;
        }
        let end = body.find(char::is_whitespace).unwrap_or(body.len());
        let token = &body[..end];
        let matches = token.split(',').any(|candidate| {
            candidate == hostname
                || candidate == format!("[{hostname}]:{}", port.unwrap_or(0))
                || (port.is_none() && candidate.starts_with(&bracketed))
                || candidate.starts_with(&bracketed)
        });
        if !matches {
            updated.push_str(line);
            continue;
        }
        let remaining: Vec<&str> = token
            .split(',')
            .filter(|candidate| !candidate.starts_with(&bracketed) && *candidate != hostname)
            .collect();
        if remaining.is_empty() {
            removed += 1;
        } else {
            updated.push_str(&remaining.join(","));
            updated.push_str(&body[end..]);
            if line.ends_with('\n') {
                updated.push('\n');
            }
            removed += 1;
        }
    }
    (updated, removed)
}

/// 仅移除连接及它的连接偏好。项目、会话归属和其他账号设置保持原样。
pub fn remove_host_from_global_state(state: &mut Value, host_id: &str) -> bool {
    let Some(object) = state.as_object_mut() else { return false };
    let mut changed = false;
    for (key, value) in object {
        let pref = key.strip_prefix("electron-account-remote-preference:")
            .and_then(|s| s.split_once(':')).map(|(kind, _)| kind).unwrap_or(key);
        match (pref, value) {
            (CONNECTIONS_KEY, Value::Array(hosts)) => {
                let before = hosts.len();
                hosts.retain(|entry| entry.get("hostId").and_then(Value::as_str) != Some(host_id));
                changed |= hosts.len() != before;
            }
            (ANALYTICS_KEY | "remote-connection-auto-connect-by-host-id", Value::Object(ids)) => {
                changed |= ids.remove(host_id).is_some();
            }
            ("host-id-remote-control-allowed", Value::Array(ids)) => {
                let before = ids.len();
                ids.retain(|id| id.as_str() != Some(host_id));
                changed |= ids.len() != before;
            }
            ("selected-remote-host-id", v) if v.as_str() == Some(host_id) => {
                *v = Value::Null;
                changed = true;
            }
            _ => {}
        }
    }
    changed
}

/// 原地重命名全局状态里的 SSH 主机记录（保留自动连接、分析 ID 等偏好，不产生重复条目）。
pub fn rename_host_in_global_state(
    state: &mut Value,
    old_host_id: &str,
    new_host_id: &str,
    new_alias: &str,
) -> bool {
    let Some(object) = state.as_object_mut() else { return false };
    let mut changed = false;
    let same_id = old_host_id == new_host_id;
    for (key, value) in object {
        let pref = key.strip_prefix("electron-account-remote-preference:")
            .and_then(|s| s.split_once(':')).map(|(kind, _)| kind).unwrap_or(key);
        match (pref, value) {
            (CONNECTIONS_KEY, Value::Array(hosts)) => {
                let has_new = !same_id
                    && hosts.iter().any(|entry| entry.get("hostId").and_then(Value::as_str) == Some(new_host_id));
                if has_new {
                    let before = hosts.len();
                    hosts.retain(|entry| entry.get("hostId").and_then(Value::as_str) != Some(old_host_id));
                    changed |= hosts.len() != before;
                } else {
                    for entry in hosts.iter_mut() {
                        if entry.get("hostId").and_then(Value::as_str) != Some(old_host_id) {
                            continue;
                        }
                        if let Some(obj) = entry.as_object_mut() {
                            if !same_id {
                                obj.insert("hostId".to_string(), Value::String(new_host_id.to_string()));
                            }
                            if !new_alias.is_empty() && obj.get("alias").is_some_and(|v| !v.is_null()) {
                                obj.insert("alias".to_string(), Value::String(new_alias.to_string()));
                            }
                            obj.insert("displayName".to_string(), Value::String(new_alias.to_string()));
                            changed = true;
                        }
                    }
                }
            }
            (ANALYTICS_KEY | "remote-connection-auto-connect-by-host-id", Value::Object(ids)) if !same_id => {
                if let Some(prev) = ids.remove(old_host_id) {
                    ids.entry(new_host_id.to_string()).or_insert(prev);
                    changed = true;
                }
            }
            ("host-id-remote-control-allowed", Value::Array(ids)) if !same_id => {
                let mut has_new = ids.iter().any(|id| id.as_str() == Some(new_host_id));
                let mut next = Vec::with_capacity(ids.len());
                let mut local_changed = false;
                for item in ids.drain(..) {
                    if item.as_str() == Some(old_host_id) {
                        local_changed = true;
                        if !has_new {
                            next.push(Value::String(new_host_id.to_string()));
                            has_new = true;
                        }
                    } else {
                        next.push(item);
                    }
                }
                *ids = next;
                changed |= local_changed;
            }
            ("selected-remote-host-id", v) if !same_id && v.as_str() == Some(old_host_id) => {
                *v = Value::String(new_host_id.to_string());
                changed = true;
            }
            _ => {}
        }
    }
    changed
}

pub fn default_trash_dir() -> PathBuf {
    crate::user_dirs::BaseDirs::new()
        .map(|dirs| dirs.home_dir().join(".Trash"))
        .unwrap_or_else(|| PathBuf::from(".Trash"))
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn unique_trash_path(trash_dir: &Path, name: &str) -> PathBuf {
    let base = format!("{name}-{}", now_ms());
    let mut candidate = trash_dir.join(&base);
    let mut suffix = 1;
    while candidate.exists() {
        candidate = trash_dir.join(format!("{base}-{suffix}"));
        suffix += 1;
    }
    candidate
}

/// 先复制一份到废纸篓（用于配置文件的原件备份），再由调用方原子写入新内容。
pub fn copy_to_trash(path: &Path, trash_dir: &Path) -> Result<PathBuf> {
    fs::create_dir_all(trash_dir)
        .with_context(|| format!("创建废纸篓 {} 失败", trash_dir.display()))?;
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "backup".to_string());
    let target = unique_trash_path(trash_dir, &file_name);
    fs::copy(path, &target).with_context(|| format!("备份 {} 到废纸篓失败", path.display()))?;
    Ok(target)
}

/// 移到废纸篓，永不永久删除。目标与废纸篓在同一卷（家目录内）。
pub fn move_to_trash(path: &Path, trash_dir: &Path) -> Result<PathBuf> {
    fs::create_dir_all(trash_dir)
        .with_context(|| format!("创建废纸篓 {} 失败", trash_dir.display()))?;
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "item".to_string());
    let target = unique_trash_path(trash_dir, &file_name);
    fs::rename(path, &target).with_context(|| format!("移动 {} 到废纸篓失败", path.display()))?;
    Ok(target)
}

/// 同时清理新旧存储。SQLite 只备份改动的设置行，避免复制整库或遗漏 WAL。
pub fn apply_connection_removals(
    codex_home: &Path,
    host_ids: &[String],
    trash_dir: &Path,
) -> Result<usize> {
    let mut removed = HashSet::new();
    mutate_global_connection_state(codex_home, trash_dir, |state| {
        let mut changed = false;
        for id in host_ids {
            if remove_host_from_global_state(state, id) {
                removed.insert(id.clone());
                changed = true;
            }
        }
        Ok(changed)
    })?;
    Ok(removed.len())
}

/// Codex 未运行时，原地更新 SQLite / JSON 全局状态里的主机名与偏好，避免改名后残留旧条目。
pub fn apply_connection_rename(
    codex_home: &Path,
    old_host_id: &str,
    new_host_id: &str,
    new_alias: &str,
    trash_dir: &Path,
) -> Result<bool> {
    mutate_global_connection_state(codex_home, trash_dir, |state| {
        Ok(rename_host_in_global_state(state, old_host_id, new_host_id, new_alias))
    })
}

fn mutate_global_connection_state<F>(
    codex_home: &Path,
    trash_dir: &Path,
    mut mutate: F,
) -> Result<bool>
where
    F: FnMut(&mut Value) -> Result<bool>,
{
    use rusqlite::{Connection, OpenFlags, TransactionBehavior};
    use std::io::Write;
    let mut any_changed = false;
    let mut run_checked = |state: &mut Value| -> Result<bool> {
        if !state.is_object() || state.get(CONNECTIONS_KEY).is_some_and(|v| !v.is_array()) {
            bail!("Codex 连接目录格式异常，已停止更新");
        }
        mutate(state)
    };
    let db_path = codex_home.join(STATE_DB);
    let mut db = if db_path.try_exists()? {
        Some(Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_WRITE)?)
    } else {
        None
    };
    let tx = db.as_mut().map(|db| db.transaction_with_behavior(TransactionBehavior::Immediate)).transpose()?;
    if let Some(tx) = &tx {
        let mut state = Value::Object(Default::default());
        let mut query = tx.prepare(
            "SELECT key,value FROM settings WHERE scope='global' AND (
             key IN (?1,?2,'remote-connection-auto-connect-by-host-id') OR
             key GLOB 'electron-account-remote-preference:remote-connection-auto-connect-by-host-id:*' OR
             key GLOB 'electron-account-remote-preference:host-id-remote-control-allowed:*' OR
             key GLOB 'electron-account-remote-preference:selected-remote-host-id:*')"
        )?;
        let mut rows = query.query([CONNECTIONS_KEY, ANALYTICS_KEY])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let text: String = row.get(1)?;
            state[key] = serde_json::from_str(&text)?;
        }
        drop(rows);
        drop(query);
        let before = state.clone();
        if run_checked(&mut state)? {
            any_changed = true;
            let mut backup = serde_json::Map::new();
            for (key, value) in state.as_object().unwrap() {
                if value == &before[key] { continue; }
                backup.insert(key.clone(), before[key].clone());
                tx.execute("UPDATE settings SET value=?1 WHERE scope='global' AND key=?2",
                    rusqlite::params![value.to_string(),key])?;
            }
            fs::create_dir_all(trash_dir)?;
            let path = unique_trash_path(trash_dir, "codex-ssh-settings.json");
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(path)?;
            file.write_all(&serde_json::to_vec_pretty(&backup)?)?;
            file.sync_all()?;
        }
    }
    let path = codex_home.join(GLOBAL_STATE_FILE);
    if path.try_exists()? {
        let mut state: Value = serde_json::from_slice(&fs::read(&path)?)?;
        if run_checked(&mut state)? {
            any_changed = true;
            copy_to_trash(&path, trash_dir)?;
            crate::settings::atomic_write(&path, &serde_json::to_vec_pretty(&state)?)?;
        }
    }
    if let Some(tx) = tx { tx.commit()?; }
    Ok(any_changed)
}

/// Codex 下次启动前应用延迟删除；由启动链路在拉起 Codex 之前调用。
pub fn apply_pending_server_removals(codex_home: &Path, host_ids: &[String]) -> Result<()> {
    if host_ids.is_empty() {
        return Ok(());
    }
    apply_connection_removals(codex_home, host_ids, &default_trash_dir())?;
    Ok(())
}

/// 从 codex-max 设置里清掉已经应用的延迟删除项。
pub fn clear_pending_removals(applied: &[String]) -> Result<()> {
    let store = crate::settings::SettingsStore::default();
    let mut settings = store.load()?;
    let before = settings.pending_removed_servers.len();
    settings
        .pending_removed_servers
        .retain(|host_id| !applied.contains(host_id));
    if settings.pending_removed_servers.len() != before {
        store.save(&settings)?;
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct RemovalContext {
    pub home: PathBuf,
    pub codex_home: PathBuf,
    pub trash_dir: PathBuf,
    pub launch_agents_dir: PathBuf,
}

impl RemovalContext {
    pub fn for_current_user() -> Result<Self> {
        let home = crate::user_dirs::BaseDirs::new()
            .map(|dirs| dirs.home_dir().to_path_buf())
            .ok_or_else(|| anyhow::anyhow!("找不到用户家目录"))?;
        Ok(Self {
            codex_home: crate::codex_home::default_codex_home_dir(),
            trash_dir: home.join(".Trash"),
            launch_agents_dir: home.join("Library").join("LaunchAgents"),
            home,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct AliasArtifacts {
    pub ssh_config_path: PathBuf,
    pub ssh_config: Option<SshConfigRewrite>,
    pub known_hosts_path: PathBuf,
    pub known_hosts_updated: Option<String>,
    pub known_hosts_removed: usize,
    pub identities: Vec<String>,
    pub launch_agents: Vec<PathBuf>,
    pub ssh_files: Vec<PathBuf>,
    pub backups: Vec<PathBuf>,
}

/// `.codex-global-state.json.backup-<alias>-<timestamp>`；别名可能带 `-`，
/// 因此从末尾的纯数字时间戳切分，`nas` 不会误吃 `nas-final-version` 的备份。
/// shortcut: 只认纯数字时间戳后缀；若来源改用非数字后缀，这里要跟着放宽。
fn is_alias_backup(name: &str, alias: &str) -> bool {
    let Some(rest) = name.strip_prefix(GLOBAL_STATE_BACKUP_PREFIX) else {
        return false;
    };
    let Some((found, timestamp)) = rest.rsplit_once('-') else {
        return false;
    };
    found == alias && !timestamp.is_empty() && timestamp.bytes().all(|byte| byte.is_ascii_digit())
}

fn read_optional(path: &Path) -> Option<String> {
    fs::read_to_string(path).ok()
}

fn list_dir(path: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(path) else {
        return Vec::new();
    };
    entries.flatten().map(|entry| entry.path()).collect()
}

/// 只读扫描某别名的本机痕迹，供确认框和执行共用。
pub fn scan_alias_artifacts(
    context: &RemovalContext,
    alias: &str,
    hostname: Option<&str>,
    ssh_port: Option<u16>,
) -> Result<AliasArtifacts> {
    validate_alias(alias)?;
    let config_path = context.home.join(".ssh").join("config");
    let config = read_optional(&config_path);
    let rewrite = config
        .as_deref()
        .map(|contents| remove_ssh_config_alias(contents, alias));
    let hostname = hostname
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            config
                .as_deref()
                .and_then(|contents| ssh_config_hostname(contents, alias))
        })
        .unwrap_or_else(|| alias.to_string());
    let known_hosts_path = context.home.join(".ssh").join("known_hosts");
    let (known_hosts_updated, known_hosts_removed) = match read_optional(&known_hosts_path) {
        Some(contents) => {
            let (updated, removed) = remove_known_hosts_host(&contents, &hostname, ssh_port);
            (Some(updated), removed)
        }
        None => (None, 0),
    };
    let identities = rewrite
        .as_ref()
        .map(|rewrite| rewrite.removed_identity_files.clone())
        .unwrap_or_default();
    let launch_agents = list_dir(&context.launch_agents_dir)
        .into_iter()
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .and_then(parse_codex2autodl_artifact)
                .is_some_and(|(found, _)| found == alias)
        })
        .collect();
    let ssh_files = list_dir(&context.home.join(".ssh"))
        .into_iter()
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .and_then(parse_codex2autodl_artifact)
                .is_some_and(|(found, _)| found == alias)
        })
        .collect();
    let backups = list_dir(&context.codex_home)
        .into_iter()
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| is_alias_backup(name, alias))
        })
        .collect();
    Ok(AliasArtifacts {
        ssh_config_path: config_path,
        ssh_config: rewrite,
        known_hosts_path,
        known_hosts_updated,
        known_hosts_removed,
        identities,
        launch_agents,
        ssh_files,
        backups,
    })
}

pub(crate) fn bootout_launch_agent(plist: &Path) {
    #[cfg(target_os = "macos")]
    {
        let Ok(uid) = Command::new("id").arg("-u").output() else {
            return;
        };
        let uid = String::from_utf8_lossy(&uid.stdout).trim().to_string();
        if uid.is_empty() {
            return;
        }
        #[cfg(target_os = "macos")]
        let _ = Command::new("launchctl")
            .arg("bootout")
            .arg(format!("gui/{uid}"))
            .arg(plist)
            .status();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = plist;
}

// 预览与执行使用同一份候选规则，公钥也要单独列出并检查是否仍被其他主机引用。
fn identity_files_to_move(rewrite: &SshConfigRewrite, home: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for key in removable_identity_paths(rewrite, home) {
        let public = PathBuf::from(format!("{}.pub", key.display()));
        for path in [key, public] {
            if path.is_file()
                && !files.contains(&path)
                && !identity_file_still_referenced(&rewrite.updated, &path.to_string_lossy(), home)
            {
                files.push(path);
            }
        }
    }
    files
}

/// 以批次开始前的预览为上限。删除前一个别名后才变成独占的密钥也不能追加进来。
fn execute_alias_removal(
    context: &RemovalContext,
    artifacts: &AliasArtifacts,
    plan: &HostRemovalPlan,
    moved: &mut Vec<String>,
) -> Result<()> {
    let listed = |path: &Path| plan.items.iter().any(|item| Path::new(&item.path) == path);
    if let Some(rewrite) = &artifacts.ssh_config {
        if rewrite.removed_host_blocks > 0 || rewrite.removed_host_tokens > 0 {
            if !listed(&artifacts.ssh_config_path) {
                bail!("SSH 配置已变化，请重新预览");
            }
            copy_to_trash(&artifacts.ssh_config_path, &context.trash_dir)?;
            crate::settings::atomic_write(&artifacts.ssh_config_path, rewrite.updated.as_bytes())?;
            moved.push(artifacts.ssh_config_path.to_string_lossy().into_owned());
        }
        for path in identity_files_to_move(rewrite, &context.home) {
            if listed(&path) {
                moved.push(move_to_trash(&path, &context.trash_dir)?.to_string_lossy().into_owned());
            }
        }
    }
    if artifacts.known_hosts_removed > 0
        && listed(&artifacts.known_hosts_path)
        && let Some(updated) = &artifacts.known_hosts_updated
    {
        copy_to_trash(&artifacts.known_hosts_path, &context.trash_dir)?;
        crate::settings::atomic_write(&artifacts.known_hosts_path, updated.as_bytes())?;
        moved.push(artifacts.known_hosts_path.to_string_lossy().into_owned());
    }
    for plist in &artifacts.launch_agents {
        if !listed(plist) { continue; }
        bootout_launch_agent(plist);
        moved.push(
            move_to_trash(plist, &context.trash_dir)?
                .to_string_lossy()
                .into_owned(),
        );
    }
    for path in artifacts.ssh_files.iter().chain(artifacts.backups.iter()) {
        if path.exists() && listed(path) {
            moved.push(
                move_to_trash(path, &context.trash_dir)?
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalItem {
    pub label: String,
    pub path: String,
    /// Codex 正在运行：连接条目要等它关闭/重启后才删除。
    pub pending: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRemovalPlan {
    pub host_id: String,
    pub alias: String,
    pub display_name: String,
    pub items: Vec<RemovalItem>,
}

/// 默认只移除连接与该别名的 SSH 配置。密钥、known_hosts 和隧道需要单独选择。
fn removal_artifacts(context: &RemovalContext, connection: &RemoteConnection, full_cleanup: bool) -> Result<AliasArtifacts> {
    let alias = connection.alias.as_deref().unwrap_or_default().trim();
    validate_alias(alias)?;
    let config = context.home.join(".ssh/config");
    let contents = match fs::read_to_string(&config) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e).context("无法读取 SSH 配置，已停止清理"),
    };
    if full_cleanup {
        return scan_alias_artifacts(context, alias, connection.hostname.as_deref(), connection.ssh_port);
    }
    let mut rewrite = remove_ssh_config_alias(&contents, alias);
    rewrite.removed_identity_files.clear();
    Ok(AliasArtifacts {
        ssh_config_path: config,
        ssh_config: Some(rewrite),
        ..Default::default()
    })
}

fn state_paths(context: &RemovalContext) -> impl Iterator<Item = PathBuf> + '_ {
    [STATE_DB, GLOBAL_STATE_FILE].into_iter()
        .map(|file| context.codex_home.join(file))
        .filter(|path| path.is_file())
}

pub fn plan_host_removal(
    context: &RemovalContext,
    connection: &RemoteConnection,
    codex_running: bool,
    full_cleanup: bool,
) -> Result<HostRemovalPlan> {
    let alias = connection.alias.as_deref().unwrap_or_default().trim();
    let display_name = connection
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(alias)
        .to_string();
    let mut items: Vec<_> = state_paths(context).map(|path| RemovalItem {
        label: if path.ends_with(STATE_DB) {
            "Codex 连接记录和连接偏好（仅匹配此主机的条目）".to_string()
        } else {
            "旧版 Codex 记录（如有此主机）".to_string()
        },
        path: path.to_string_lossy().into_owned(),
        pending: codex_running,
    }).collect();
    if !alias.is_empty() {
        let artifacts = removal_artifacts(context, connection, full_cleanup)?;
        if let Some(rewrite) = &artifacts.ssh_config {
            if rewrite.removed_host_blocks > 0 {
                items.push(RemovalItem {
                    label: format!(
                        "~/.ssh/config 中 Host {alias} 的 {} 段配置",
                        rewrite.removed_host_blocks
                    ),
                    path: artifacts.ssh_config_path.to_string_lossy().into_owned(),
                    pending: false,
                });
            }
            if rewrite.removed_host_tokens > 0 {
                items.push(RemovalItem {
                    label: format!("~/.ssh/config 多主机行里的别名 {alias}"),
                    path: artifacts.ssh_config_path.to_string_lossy().into_owned(),
                    pending: false,
                });
            }
            for path in identity_files_to_move(rewrite, &context.home) {
                items.push(RemovalItem {
                    label: "不再被其他 Host 引用的密钥".to_string(),
                    path: path.to_string_lossy().into_owned(),
                    pending: false,
                });
            }
        }
        if artifacts.known_hosts_removed > 0 {
            items.push(RemovalItem {
                label: format!(
                    "~/.ssh/known_hosts 中 {} 行主机记录",
                    artifacts.known_hosts_removed
                ),
                path: artifacts.known_hosts_path.to_string_lossy().into_owned(),
                pending: false,
            });
        }
        for plist in &artifacts.launch_agents {
            items.push(RemovalItem {
                label: "隧道守护 LaunchAgent（先 bootout 再移入废纸篓）".to_string(),
                path: plist.to_string_lossy().into_owned(),
                pending: false,
            });
        }
        for path in artifacts.ssh_files.iter().chain(artifacts.backups.iter()) {
            items.push(RemovalItem {
                label: "隧道/备份文件".to_string(),
                path: path.to_string_lossy().into_owned(),
                pending: false,
            });
        }
    }
    items.sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.label.cmp(&b.label)));
    Ok(HostRemovalPlan {
        host_id: connection.host_id.clone(),
        alias: alias.to_string(),
        display_name,
        items,
    })
}

/// 执行一台主机的清理；Codex 运行时不碰全局状态（由调用方记入延迟删除）。
pub fn execute_host_removal(
    context: &RemovalContext,
    connection: &RemoteConnection,
    plan: &HostRemovalPlan,
    remove_state_now: bool,
    full_cleanup: bool,
    moved: &mut Vec<String>,
) -> Result<()> {
    let alias = connection.alias.as_deref().unwrap_or_default().trim();
    if plan.host_id != connection.host_id || plan.alias != alias {
        bail!("SSH 主机已变化，请重新预览");
    }
    if !alias.is_empty() {
        let artifacts = removal_artifacts(context, connection, full_cleanup)?;
        execute_alias_removal(context, &artifacts, plan, moved)?;
    }
    // 仅在 SSH config 里的主机没有 Codex 记录，不能读写无关的旧 JSON 或数据库。
    if remove_state_now {
        let removed = apply_connection_removals(
            &context.codex_home,
            std::slice::from_ref(&connection.host_id),
            &context.trash_dir,
        )?;
        if removed > 0 {
            moved.extend(state_paths(context).map(|path| path.to_string_lossy().into_owned()));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_aliases() {
        for alias in ["nas", "nas-final-version", "中文"] {
            validate_alias(alias).unwrap_or_else(|error| panic!("{alias} 应通过：{error}"));
        }
        for alias in ["", "a/b", "a\\b", "..", "a..b", "-flag", "a b", "a\tb"] {
            assert!(validate_alias(alias).is_err(), "{alias:?} 应被拒绝");
        }
    }

    #[test]
    fn matches_codex2autodl_filenames_exactly() {
        assert_eq!(
            parse_codex2autodl_artifact("codex2autodl-nas-proxy-18890.plist"),
            Some(("nas".to_string(), 18890))
        );
        assert_eq!(
            parse_codex2autodl_artifact("codex2autodl-nas-final-version-proxy-3425.log"),
            Some(("nas-final-version".to_string(), 3425))
        );
        assert_eq!(
            parse_codex2autodl_artifact("codex2autodl-nas-proxy-18890.sock"),
            Some(("nas".to_string(), 18890))
        );
        for name in [
            "codex2autodl-nas-prox-18890.plist",
            "codex2autodl--proxy-18890.plist",
            "codex2autodl-nas-proxy-.plist",
            "codex2autodl-nas-proxy-abc.plist",
            "xcodex2autodl-nas-proxy-18890.plist",
            "codex2autodl-nas-proxy-18890",
        ] {
            assert!(
                parse_codex2autodl_artifact(name).is_none(),
                "{name} 不应匹配"
            );
        }
    }

    #[test]
    fn removes_all_exact_host_blocks_and_keeps_lookalikes() {
        let config = "\
Host nas
  HostName 10.0.0.2
  User alice
  IdentityFile ~/.ssh/id_nas

Host nas-final-version
  HostName 10.0.0.3

Host nas
  HostName 10.0.0.4
  IdentityFile ~/.ssh/id_nas_clone

Host alpha nas beta
  HostName 10.0.0.5

Host other
  HostName 10.0.0.6
";
        let rewrite = remove_ssh_config_alias(config, "nas");
        assert_eq!(rewrite.removed_host_blocks, 2);
        assert_eq!(rewrite.removed_host_tokens, 1);
        assert!(!rewrite.updated.contains("Host nas\n"));
        assert!(!rewrite.updated.contains("Host nas "));
        assert!(!rewrite.updated.contains("Host alpha nas beta"));
        assert!(rewrite.updated.contains("Host nas-final-version\n"));
        assert!(rewrite.updated.contains("Host alpha beta\n"));
        assert!(rewrite.updated.contains("Host other\n"));
        assert_eq!(
            rewrite.removed_identity_files,
            vec!["~/.ssh/id_nas", "~/.ssh/id_nas_clone"]
        );
    }

    #[test]
    fn removes_alias_from_multi_pattern_line_only() {
        let config = "Host alpha nas beta\n  HostName 1.2.3.4\n\nHost nas\n  HostName 5.6.7.8\n";
        let rewrite = remove_ssh_config_alias(config, "nas");
        assert_eq!(rewrite.removed_host_blocks, 1);
        assert_eq!(rewrite.removed_host_tokens, 1);
        assert!(rewrite.updated.contains("Host alpha beta\n"));
        assert!(!rewrite.updated.contains("Host nas\n"));
    }

    #[test]
    fn matches_case_insensitive_host_keyword() {
        let config = "host nas\n  HostName 1.2.3.4\n\nHost other\n  HostName 5.6.7.8\n";
        let rewrite = remove_ssh_config_alias(config, "nas");
        assert_eq!(rewrite.removed_host_blocks, 1);
        assert!(!rewrite.updated.contains("HostName 1.2.3.4"));
        assert!(rewrite.updated.contains("Host other"));
    }

    #[test]
    fn reads_hostname_from_block() {
        let config = "Host nas\n  HostName nas.example.com\n  IdentityFile ~/.ssh/id\n\nHost other\n  HostName other.example.com\n";
        assert_eq!(
            ssh_config_hostname(config, "nas").as_deref(),
            Some("nas.example.com")
        );
        assert_eq!(ssh_config_hostname(config, "missing"), None);
    }

    #[test]
    fn only_unshared_keys_inside_dot_ssh_are_removable() {
        let home = Path::new("/Users/demo");
        let removable = |config: &str| removable_identity_paths(&remove_ssh_config_alias(config, "gone"), home);
        let config = "Host gone\n  IdentityFile ~/.ssh/id_gone\n  IdentityFile ~/Documents/work.pem\n  IdentityFile ~/.ssh/../Documents/escape\n  IdentityFile ~/.ssh/id_shared\n\nHost stay\n  IdentityFile ~/.ssh/id_shared\n";
        assert_eq!(removable(config), vec![home.join(".ssh/id_gone")]);
        // 有 Include 时看不全别处的引用：一把都不动。
        assert!(removable(&format!("Include ~/.ssh/config.d/*\n\n{config}")).is_empty());
        assert!(removable(&format!("include=~/.ssh/extra\n{config}")).is_empty());
    }

    #[test]
    fn keeps_identity_file_referenced_by_another_host() {
        let config = "Host shared\n  IdentityFile ~/.ssh/id_shared\n";
        assert!(identity_file_still_referenced(
            config,
            "~/.ssh/id_shared",
            Path::new("/Users/demo")
        ));
        assert!(!identity_file_still_referenced(
            config,
            "~/.ssh/id_other",
            Path::new("/Users/demo")
        ));
        assert!(identity_file_still_referenced(
            config,
            "/Users/demo/.ssh/id_shared",
            Path::new("/Users/demo")
        ));
    }

    #[test]
    fn removes_known_hosts_lines_but_keeps_hashed_and_others() {
        let contents = "\
10.0.0.2 KEY AAAA
[10.0.0.2]:2222 KEY BBBB
10.0.0.20 KEY CCCC
|1|hash|hash KEY DDDD
# comment
";
        let (updated, removed) = remove_known_hosts_host(contents, "10.0.0.2", Some(2222));
        assert_eq!(removed, 2);
        assert!(!updated.contains("10.0.0.2 KEY AAAA"));
        assert!(!updated.contains("[10.0.0.2]:2222"));
        assert!(updated.contains("10.0.0.20"));
        assert!(updated.contains("|1|hash|hash"));
        assert!(updated.contains("# comment"));
    }

    #[test]
    fn removes_connection_and_analytics_only_for_the_host() {
        let mut state = serde_json::json!({
            "codex-managed-remote-connections": [
                {"hostId": "remote-ssh-discovered:nas", "alias": "nas"},
                {"hostId": "remote-ssh-discovered:other", "alias": "other"}
            ],
            "remote-connection-analytics-id-by-host-id": {
                "remote-ssh-discovered:nas": "id-1",
                "remote-ssh-discovered:other": "id-2"
            }
        });
        assert!(remove_host_from_global_state(
            &mut state,
            "remote-ssh-discovered:nas"
        ));
        let connections = state["codex-managed-remote-connections"]
            .as_array()
            .unwrap();
        assert_eq!(connections.len(), 1);
        assert_eq!(connections[0]["hostId"], "remote-ssh-discovered:other");
        let analytics = state["remote-connection-analytics-id-by-host-id"]
            .as_object()
            .unwrap();
        assert!(!analytics.contains_key("remote-ssh-discovered:nas"));
        assert_eq!(analytics["remote-ssh-discovered:other"], "id-2");
        assert!(!remove_host_from_global_state(
            &mut state,
            "remote-ssh-discovered:missing"
        ));
    }

    #[test]
    fn apply_connection_removals_backs_up_to_trash() {
        let temp = tempfile::tempdir().unwrap();
        let codex_home = temp.path().join("codex");
        let trash = temp.path().join("Trash");
        fs::create_dir_all(&codex_home).unwrap();
        let state_path = codex_home.join(GLOBAL_STATE_FILE);
        fs::write(
            &state_path,
            r#"{"codex-managed-remote-connections":[{"hostId":"host-a"}],"remote-connection-analytics-id-by-host-id":{"host-a":"x"},"keep":true}"#,
        )
        .unwrap();
        let removed =
            apply_connection_removals(&codex_home, &["host-a".to_string()], &trash).unwrap();
        assert_eq!(removed, 1);
        let state: Value = serde_json::from_str(&fs::read_to_string(&state_path).unwrap()).unwrap();
        assert!(
            state["codex-managed-remote-connections"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        assert!(state.get("keep").is_some());
        assert!(
            !state["remote-connection-analytics-id-by-host-id"]
                .as_object()
                .unwrap()
                .contains_key("host-a")
        );
        let backups: Vec<_> = fs::read_dir(&trash).unwrap().flatten().collect();
        assert_eq!(backups.len(), 1);
        assert!(
            backups[0]
                .file_name()
                .to_string_lossy()
                .starts_with(GLOBAL_STATE_FILE)
        );
    }

    #[test]
    fn scan_ignores_lookalike_alias_files_and_finds_exact_ones() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        fs::create_dir_all(home.join(".ssh")).unwrap();
        fs::create_dir_all(home.join("Library/LaunchAgents")).unwrap();
        fs::create_dir_all(home.join("codex")).unwrap();
        for name in [
            "codex2autodl-nas-proxy-18890.plist",
            "codex2autodl-nas-proxy-18890.log",
            "codex2autodl-nas-final-version-proxy-18890.plist",
        ] {
            fs::write(home.join("Library/LaunchAgents").join(name), b"x").unwrap();
        }
        for name in [
            "codex2autodl-nas-proxy-18890.sh",
            "codex2autodl-nas-final-version-proxy-18890.sh",
        ] {
            fs::write(home.join(".ssh").join(name), b"x").unwrap();
        }
        fs::write(
            home.join("codex")
                .join(".codex-global-state.json.backup-nas-1700"),
            b"x",
        )
        .unwrap();
        fs::write(
            home.join("codex")
                .join(".codex-global-state.json.backup-nas-final-version-1700"),
            b"x",
        )
        .unwrap();
        let context = RemovalContext {
            home: home.to_path_buf(),
            codex_home: home.join("codex"),
            trash_dir: home.join("Trash"),
            launch_agents_dir: home.join("Library/LaunchAgents"),
        };
        let artifacts = scan_alias_artifacts(&context, "nas", None, None).unwrap();
        // plist 与同前缀的 .log 都属于 nas，但 nas-final-version 的文件必须排除。
        assert_eq!(artifacts.launch_agents.len(), 2);
        assert!(
            artifacts
                .launch_agents
                .iter()
                .all(|path| !path.to_string_lossy().contains("final-version"))
        );
        assert_eq!(artifacts.ssh_files.len(), 1);
        assert!(
            artifacts.ssh_files[0]
                .to_string_lossy()
                .ends_with("codex2autodl-nas-proxy-18890.sh")
        );
        assert_eq!(artifacts.backups.len(), 1);
        assert!(
            artifacts.backups[0]
                .to_string_lossy()
                .ends_with(".backup-nas-1700")
        );
    }

    #[test]
    fn deleting_a_host_keeps_equals_blocks_comments_and_shared_keys() {
        for reference in [
            "IdentityFile=~/.ssh/shared",
            "IdentityFile ~/.ssh/shared # still needed",
            "IdentityFile = \"~/.ssh/shared\" # still needed",
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let home = tmp.path();
            let ctx = RemovalContext {
                home: home.into(), codex_home: home.join(".codex"),
                trash_dir: home.join("trash"), launch_agents_dir: home.join("launch"),
            };
            fs::create_dir(home.join(".ssh")).unwrap();
            let key = home.join(".ssh/shared");
            fs::write(&key, "test placeholder").unwrap();
            let config = home.join(".ssh/config");
            let keep = format!("Host=stay\n  HostName second.example\n  {reference}\n");
            fs::write(&config, format!("Host gone # work server\n  IdentityFile ~/.ssh/shared\n{keep}")).unwrap();
            let plan = scan_alias_artifacts(&ctx, "gone", None, None).unwrap();
            let conn = RemoteConnection { alias: Some("gone".into()), ..Default::default() };
            let preview = plan_host_removal(&ctx, &conn, false, true).unwrap();
            execute_alias_removal(&ctx, &plan, &preview, &mut Vec::new()).unwrap();
            assert_eq!(fs::read_to_string(config).unwrap(), keep);
            assert_eq!(fs::read_to_string(key).unwrap(), "test placeholder");
        }
    }

    #[test]
    fn removing_a_host_preserves_other_aliases_and_match_rules() {
        let text = "Host=gone stay # shared server\r\n  User me\r\nMatch=all\r\n  ServerAliveInterval 60\r\n";
        let out = remove_ssh_config_alias(text, "gone");
        assert_eq!(out.updated, "Host stay # shared server\r\n  User me\r\nMatch=all\r\n  ServerAliveInterval 60\r\n");
        let out = remove_ssh_config_alias("Host gone\n Include ~/.ssh/other\n IdentityFile ~/.ssh/key\n", "gone");
        assert!(removable_identity_paths(&out, Path::new("/home/user")).is_empty());
    }

}

#[cfg(test)]
mod catalog_tests {
    use super::*;
    use crate::server_workbench::{list_merged_connections, parse_ssh_config_entries};
    use rusqlite::{Connection, params};
    use serde_json::json;

    fn database(dir: &Path, hosts: Value) -> Connection {
        let db = Connection::open(dir.join(".codex-global-state.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE settings(scope TEXT, key TEXT, value TEXT, PRIMARY KEY(scope,key))").unwrap();
        db.execute("INSERT INTO settings VALUES ('global', ?1, ?2)", params![CONNECTIONS_KEY, hosts.to_string()]).unwrap();
        db
    }

    #[test]
    fn sqlite_catalog_takes_priority_and_keeps_all_31_aliases() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let entries = parse_ssh_config_entries("Host h0\nHost h0\nHost h1\n");
        let hosts: Vec<_> = (0..31).map(|i| json!({
            "alias":format!("h{i}"), "hostId":format!("remote-ssh-discovered:h{i}"), "source":"discovered"
        })).collect();
        fs::write(dir.join(GLOBAL_STATE_FILE), json!({CONNECTIONS_KEY: [hosts[0].clone()]}).to_string()).unwrap();
        let list = || list_merged_connections(dir, &entries, &HashSet::new()).unwrap();
        assert_eq!(list().len(), 2);
        let db = database(dir, json!(hosts));
        assert_eq!(list().len(), 31);
        assert_eq!(list().iter().filter(|h| h.in_ssh_config).count(), 2);
        assert_eq!(list_merged_connections(dir, &entries, &HashSet::from(["remote-ssh-discovered:h0".into()])).unwrap().len(), 30);
        db.execute("UPDATE settings SET value='[]'", []).unwrap();
        assert!(crate::server_panel::read_remote_connections(dir).unwrap().is_empty());
        db.execute("DELETE FROM settings", []).unwrap();
        assert_eq!(crate::server_panel::read_remote_connections(dir).unwrap().len(), 1);
    }

    #[test]
    fn cleanup_previews_and_removes_only_the_requested_alias_then_commits_on_restart() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let context = RemovalContext {
            codex_home: home.join("codex"),
            home: home.to_owned(),
            trash_dir: home.join("Trash"),
            launch_agents_dir: home.join("LaunchAgents"),
        };
        fs::create_dir_all(&context.codex_home).unwrap();
        fs::create_dir_all(home.join(".ssh")).unwrap();
        let cfg = home.join(".ssh/config");
        let key = home.join(".ssh/personal");
        fs::write(&key, "fixture").unwrap();
        fs::write(&cfg, "Host old\n  HostName old.invalid\n  IdentityFile ~/.ssh/personal\nHost old other\n  Port 2200\nHost old-2\n  User keep\n").unwrap();
        let db = database(&context.codex_home, json!([
            {"hostId":"remote-ssh-discovered:old","alias":"old"},
            {"hostId":"remote-ssh-discovered:other","alias":"other"}
        ]));
        let read = || crate::server_panel::read_remote_connections(&context.codex_home).unwrap();
        let conn = &read()[0];
        let plan = plan_host_removal(&context, conn, true, false).unwrap();
        assert!(plan.items.iter().any(|it| it.pending && it.path.ends_with(STATE_DB)));
        assert!(plan.items.iter().any(|it| it.path == cfg.to_string_lossy()));
        assert!(!plan.items.iter().any(|it| it.path == key.to_string_lossy()));
        assert!(plan_host_removal(&context, conn, true, true).unwrap().items.iter()
            .any(|it| it.path == key.to_string_lossy()));
        assert!(!context.trash_dir.exists());
        execute_host_removal(&context, conn, &plan, false, false, &mut Vec::new()).unwrap();
        let config = fs::read_to_string(&cfg).unwrap();
        assert!(!config.contains("old.invalid"));
        assert!(config.contains("Host other") && config.contains("Port 2200") && config.contains("Host old-2"));
        assert!(key.is_file());
        assert_eq!(read().len(), 2);
        let ids = vec![conn.host_id.clone()];
        let entries = parse_ssh_config_entries(&config);
        let listed = list_merged_connections(&context.codex_home, &entries, &ids.iter().cloned().collect()).unwrap();
        assert!(!listed.iter().any(|h|h.connection.host_id == conn.host_id));
        apply_connection_removals(&context.codex_home, &ids, &context.trash_dir).unwrap();
        drop(db);
        assert_eq!(read().len(), 1);
        assert_eq!(read()[0].alias.as_deref(), Some("other"));
    }

    #[test]
    fn sqlite_update_rolls_back_if_backup_is_unavailable() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let _db = database(dir, json!([{"hostId":"untouched"}]));
        let trash = dir.join("not-a-directory");
        fs::write(&trash, "blocked").unwrap();
        assert!(apply_connection_removals(dir, &["untouched".into()], &trash).is_err());
        assert_eq!(crate::server_panel::read_remote_connections(dir).unwrap()[0].host_id, "untouched");
    }

    #[test]
    fn sqlite_delete_is_scoped_backed_up_and_does_not_resurrect_from_json() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let trash = dir.join("trash");
        let hosts = json!([{"hostId":"a","alias":"one"},{"hostId":"ab","unknown":7}]);
        fs::write(dir.join(GLOBAL_STATE_FILE), json!({CONNECTIONS_KEY:hosts}).to_string()).unwrap();
        let db = database(dir, hosts.clone());
        db.execute("INSERT INTO settings VALUES ('other', ?1, ?2)", params![CONNECTIONS_KEY, hosts.to_string()]).unwrap();
        let auto = "electron-account-remote-preference:remote-connection-auto-connect-by-host-id:signed-out";
        for (key, value) in [(auto, json!({"a":true,"ab":false})), (ANALYTICS_KEY, json!({"a":"x","ab":"y"})), ("remote-projects",hosts.clone())] {
            db.execute("INSERT INTO settings VALUES ('global', ?1, ?2)", params![key, value.to_string()]).unwrap();
        }
        let read = |scope: &str, key: &str| -> Value {
            let text: String = db.query_row("SELECT value FROM settings WHERE scope=?1 AND key=?2", [scope,key], |r| r.get(0)).unwrap();
            serde_json::from_str(&text).unwrap()
        };
        let remove = || apply_connection_removals(dir, &["a".into()], &trash).unwrap();
        assert_eq!(remove(), 1);
        assert_eq!(read("global", CONNECTIONS_KEY), json!([hosts[1]]));
        assert_eq!(read("global", ANALYTICS_KEY), json!({"ab":"y"}));
        assert_eq!(read("global", auto), json!({"ab":false}));
        assert_eq!(read("other", CONNECTIONS_KEY), hosts);
        assert_eq!(read("global","remote-projects"), hosts);
        assert_eq!(remove(), 0);
        assert_eq!(fs::read_dir(&trash).unwrap().count(), 2);
        db.execute("DELETE FROM settings WHERE scope='global'", []).unwrap();
        assert_eq!(crate::server_panel::read_remote_connections(dir).unwrap()[0].host_id,"ab");
    }

    #[test]
    fn sqlite_rename_updates_host_in_place_and_preserves_auto_connect() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let trash = dir.join("trash");
        let hosts = json!([
            {"hostId":"remote-ssh-discovered:old-box","alias":"old-box","displayName":"old-box","source":"discovered"},
            {"hostId":"remote-ssh-discovered:keep","alias":"keep","displayName":"keep","source":"discovered"}
        ]);
        let db = database(dir, hosts);
        let auto = "electron-account-remote-preference:remote-connection-auto-connect-by-host-id:signed-out";
        db.execute(
            "INSERT INTO settings VALUES ('global', ?1, ?2)",
            params![auto, json!({"remote-ssh-discovered:old-box":true,"remote-ssh-discovered:keep":false}).to_string()],
        ).unwrap();
        db.execute(
            "INSERT INTO settings VALUES ('global', ?1, ?2)",
            params![ANALYTICS_KEY, json!({"remote-ssh-discovered:old-box":"aid-1"}).to_string()],
        ).unwrap();

        let changed = apply_connection_rename(
            dir,
            "remote-ssh-discovered:old-box",
            "remote-ssh-discovered:new-box",
            "new-box",
            &trash,
        ).unwrap();
        assert!(changed);
        let read = |key: &str| -> Value {
            let text: String = db.query_row("SELECT value FROM settings WHERE scope='global' AND key=?1", [key], |r| r.get(0)).unwrap();
            serde_json::from_str(&text).unwrap()
        };
        let list = read(CONNECTIONS_KEY);
        assert_eq!(list.as_array().unwrap().len(), 2);
        assert_eq!(list[0]["hostId"], "remote-ssh-discovered:new-box");
        assert_eq!(list[0]["alias"], "new-box");
        assert_eq!(list[0]["displayName"], "new-box");
        assert_eq!(read(auto), json!({"remote-ssh-discovered:new-box":true,"remote-ssh-discovered:keep":false}));
        assert_eq!(read(ANALYTICS_KEY), json!({"remote-ssh-discovered:new-box":"aid-1"}));

        // 若目标 ID 已存在，再次改名应去重而不是保留两条。
        let mut dup = json!({
            CONNECTIONS_KEY: [
                {"hostId":"remote-ssh-discovered:a","alias":"a","displayName":"a"},
                {"hostId":"remote-ssh-discovered:b","alias":"b","displayName":"b"}
            ]
        });
        assert!(rename_host_in_global_state(&mut dup, "remote-ssh-discovered:a", "remote-ssh-discovered:b", "b"));
        assert_eq!(dup[CONNECTIONS_KEY].as_array().unwrap().len(), 1);
        assert_eq!(dup[CONNECTIONS_KEY][0]["hostId"], "remote-ssh-discovered:b");
    }
}

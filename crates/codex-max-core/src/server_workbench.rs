//! Codex 内「远程连接」双栏工作台的共享后端实现。
//!
//! 复用 `server_panel` 的探测 / Skill 同步与 `server_removal` 的废纸篓清理，
//! 补充 `~/.ssh/config` 完整解析与安全增改、SSH 命令解析、四步分层诊断、
//! 一键拉起系统终端，以及 `/servers` 内部桥接路由分发。

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::server_panel::{self, HostProbe, RemoteConnection, RemoteStats};
use crate::server_removal::{self, RemovalContext};
use crate::settings::SettingsStore;

const DIAGNOSE_TIMEOUT: Duration = Duration::from_secs(18);
const SOURCE_SSH_CONFIG: &str = "sshConfig";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfigEntry {
    pub alias: String,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub remote_forwards: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MergedConnection {
    pub connection: RemoteConnection,
    pub user: String,
    pub hostname: String,
    pub port: Option<u16>,
    pub identity: String,
    pub remote_forwards: Vec<String>,
    pub in_ssh_config: bool,
    pub in_codex_state: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerHostView {
    pub host_id: String,
    pub alias: String,
    pub display_name: String,
    pub source: String,
    pub ssh_command: String,
    pub hidden: bool,
    pub status: String,
    pub stats: Option<RemoteStats>,
    pub error: String,
    pub user: String,
    pub hostname: String,
    pub port: Option<u16>,
    pub identity: String,
    pub remote_forwards: Vec<String>,
    pub in_ssh_config: bool,
    pub in_codex_state: bool,
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedSshCommand {
    pub alias: String,
    pub hostname: String,
    pub user: String,
    pub port: u16,
    pub identity: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHostUpsertRequest {
    #[serde(default)]
    pub original_alias: Option<String>,
    pub alias: String,
    pub hostname: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub identity: String,
    #[serde(default)]
    pub test_after_save: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticStep {
    pub id: String,
    pub title: String,
    /// ok / warn / error / skipped
    pub status: String,
    pub summary: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix_command: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDiagnostics {
    pub host_id: String,
    pub alias: String,
    pub latency_ms: Option<u64>,
    pub checked_at_ms: u64,
    pub steps: Vec<DiagnosticStep>,
}

fn directive(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim_end_matches(['\r', '\n']).trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    if let Some((key, rest)) = trimmed.split_once(|c: char| c.is_whitespace() || c == '=') {
        let rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '=');
        return (!key.is_empty() && !rest.is_empty()).then_some((key, rest));
    }
    None
}

fn clean_value(raw: &str) -> String {
    raw.trim().trim_matches(['"', '\'']).trim().to_string()
}

/// 解析 `~/.ssh/config` 里的所有具体 Host（跳过带 `*` / `?` / `!` 通配符与 Match 块）。
/// 遵循 OpenSSH「先匹配优先」语义保留首个标量字段，并汇总所有 RemoteForward。
pub fn parse_ssh_config_entries(contents: &str) -> Vec<SshConfigEntry> {
    let mut order: Vec<String> = Vec::new();
    let mut by_alias: HashMap<String, SshConfigEntry> = HashMap::new();
    let mut active: Vec<String> = Vec::new();

    for line in contents.lines() {
        let Some((keyword, rest)) = directive(line) else {
            continue;
        };
        if keyword.eq_ignore_ascii_case("host") {
            active.clear();
            for token in rest.split_whitespace() {
                if token.starts_with('#') {
                    break;
                }
                if token.contains(['*', '?', '!']) {
                    continue;
                }
                let alias = token.to_string();
                if !by_alias.contains_key(&alias) {
                    order.push(alias.clone());
                    by_alias.insert(
                        alias.clone(),
                        SshConfigEntry {
                            alias: alias.clone(),
                            ..SshConfigEntry::default()
                        },
                    );
                }
                active.push(alias);
            }
            continue;
        }
        if keyword.eq_ignore_ascii_case("match") {
            active.clear();
            continue;
        }
        if active.is_empty() {
            continue;
        }
        let value = clean_value(rest);
        if value.is_empty() {
            continue;
        }
        for alias in &active {
            let Some(entry) = by_alias.get_mut(alias) else {
                continue;
            };
            if keyword.eq_ignore_ascii_case("hostname") && entry.hostname.is_none() {
                entry.hostname = Some(value.clone());
            } else if keyword.eq_ignore_ascii_case("user") && entry.user.is_none() {
                entry.user = Some(value.clone());
            } else if keyword.eq_ignore_ascii_case("port") && entry.port.is_none() {
                if let Ok(port) = value.parse::<u16>()
                    && port > 0
                {
                    entry.port = Some(port);
                }
            } else if keyword.eq_ignore_ascii_case("identityfile") && entry.identity_file.is_none()
            {
                entry.identity_file = Some(value.clone());
            } else if keyword.eq_ignore_ascii_case("remoteforward")
                && !entry.remote_forwards.contains(&value)
            {
                entry.remote_forwards.push(value.clone());
            }
        }
    }

    order
        .into_iter()
        .filter_map(|alias| by_alias.remove(&alias))
        .collect()
}

pub fn default_ssh_config_path() -> Result<PathBuf> {
    let home = crate::user_dirs::BaseDirs::new()
        .map(|dirs| dirs.home_dir().to_path_buf())
        .ok_or_else(|| anyhow::anyhow!("找不到用户家目录"))?;
    Ok(home.join(".ssh").join("config"))
}

pub fn default_ssh_config_entries() -> Vec<SshConfigEntry> {
    let Ok(path) = default_ssh_config_path() else {
        return Vec::new();
    };
    fs::read_to_string(path)
        .map(|contents| parse_ssh_config_entries(&contents))
        .unwrap_or_default()
}

/// 合并 Codex 全局状态里的远程连接与 `~/.ssh/config` 中的具体 Host（按别名去重）。
pub fn list_merged_connections(
    codex_home: &Path,
    ssh_entries: &[SshConfigEntry],
    pending_removed: &HashSet<String>,
) -> Result<Vec<MergedConnection>> {
    let entry_by_alias: HashMap<&str, &SshConfigEntry> = ssh_entries
        .iter()
        .map(|entry| (entry.alias.as_str(), entry))
        .collect();
    let codex_connections = server_panel::read_remote_connections(codex_home)?;
    let mut seen_aliases: HashSet<String> = HashSet::new();
    let mut merged = Vec::new();

    for conn in codex_connections {
        if pending_removed.contains(&conn.host_id) {
            continue;
        }
        let alias = conn.alias.as_deref().map(str::trim).unwrap_or_default();
        let entry = (!alias.is_empty())
            .then(|| entry_by_alias.get(alias).copied())
            .flatten();
        if !alias.is_empty() {
            seen_aliases.insert(alias.to_string());
        }
        let hostname = conn
            .hostname
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .or_else(|| entry.and_then(|e| e.hostname.clone()))
            .unwrap_or_else(|| alias.to_string());
        let user = entry
            .and_then(|e| e.user.clone())
            .unwrap_or_default();
        let port = conn.ssh_port.or_else(|| entry.and_then(|e| e.port));
        let identity = conn
            .identity
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .or_else(|| entry.and_then(|e| e.identity_file.clone()))
            .unwrap_or_default();
        let remote_forwards = entry
            .map(|e| e.remote_forwards.clone())
            .unwrap_or_default();
        merged.push(MergedConnection {
            connection: conn,
            user,
            hostname,
            port,
            identity,
            remote_forwards,
            in_ssh_config: entry.is_some(),
            in_codex_state: true,
        });
    }

    for entry in ssh_entries {
        if seen_aliases.contains(&entry.alias) {
            continue;
        }
        let host_id = format!("remote-ssh-discovered:{}", entry.alias);
        if pending_removed.contains(&host_id) {
            continue;
        }
        let conn = RemoteConnection {
            alias: Some(entry.alias.clone()),
            display_name: Some(entry.alias.clone()),
            host_id,
            hostname: entry.hostname.clone(),
            identity: entry.identity_file.clone(),
            source: Some(SOURCE_SSH_CONFIG.to_string()),
            ssh_port: entry.port,
        };
        merged.push(MergedConnection {
            connection: conn,
            user: entry.user.clone().unwrap_or_default(),
            hostname: entry
                .hostname
                .clone()
                .unwrap_or_else(|| entry.alias.clone()),
            port: entry.port,
            identity: entry.identity_file.clone().unwrap_or_default(),
            remote_forwards: entry.remote_forwards.clone(),
            in_ssh_config: true,
            in_codex_state: false,
        });
    }

    Ok(merged)
}

fn split_shell_words(input: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in input.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if let Some(q) = quote {
            if ch == '\\' && q == '"' {
                escaped = true;
            } else if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
            continue;
        }
        if ch == '\\' {
            escaped = true;
        } else if ch == '\'' || ch == '"' {
            quote = Some(ch);
        } else if ch.is_whitespace() {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

fn sanitize_alias_suggestion(host: &str, port: u16) -> String {
    let head = host.split('.').next().unwrap_or(host);
    let mut clean: String = head
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    while clean.starts_with('-') {
        clean.remove(0);
    }
    if clean.is_empty() {
        clean = "ssh-host".to_string();
    }
    if port != 22 {
        format!("{clean}-{port}")
    } else {
        clean
    }
}

/// 解析用户粘贴的 ssh 命令或 `user@host:port`，提取主机、端口、用户名、密钥与默认别名。
pub fn parse_ssh_command_input(raw: &str) -> Result<ParsedSshCommand> {
    let words = split_shell_words(raw.trim());
    if words.is_empty() {
        bail!("请输入或粘贴 SSH 命令");
    }
    let mut index = 0;
    if words[0].eq_ignore_ascii_case("ssh") {
        index = 1;
    }
    let mut port: Option<u16> = None;
    let mut user = String::new();
    let mut identity = String::new();
    let mut target: Option<String> = None;
    // 需要吃掉后面一个参数的常见 ssh 选项。
    const OPTIONS_WITH_ARG: &[&str] = &[
        "-b", "-c", "-D", "-E", "-e", "-F", "-I", "-J", "-L", "-m", "-O", "-o", "-Q", "-R", "-S",
        "-W", "-w", "-B",
    ];

    while index < words.len() {
        let token = &words[index];
        if token == "-p" {
            let next = words
                .get(index + 1)
                .ok_or_else(|| anyhow::anyhow!("-p 后面缺少端口号"))?;
            let parsed = next
                .parse::<u16>()
                .ok()
                .filter(|p| *p > 0)
                .ok_or_else(|| anyhow::anyhow!("端口无效：{next}"))?;
            port = Some(parsed);
            index += 2;
        } else if let Some(rest) = token.strip_prefix("-p")
            && !rest.is_empty()
            && rest.bytes().all(|b| b.is_ascii_digit())
        {
            let parsed = rest
                .parse::<u16>()
                .ok()
                .filter(|p| *p > 0)
                .ok_or_else(|| anyhow::anyhow!("端口无效：{rest}"))?;
            port = Some(parsed);
            index += 1;
        } else if token == "-l" {
            if let Some(next) = words.get(index + 1) {
                user = next.clone();
            }
            index += 2;
        } else if token == "-i" {
            if let Some(next) = words.get(index + 1) {
                identity = next.clone();
            }
            index += 2;
        } else if let Some(rest) = token.strip_prefix("-i").filter(|rest| !rest.is_empty()) {
            identity = rest.to_string();
            index += 1;
        } else if let Some(rest) = token.strip_prefix("-l").filter(|rest| !rest.is_empty()) {
            user = rest.to_string();
            index += 1;
        } else if token.starts_with("-o") {
            // `-o Port=2222` / `-oUser=root`：认出端口、用户与密钥，其余 -o 选项照旧跳过。
            let (value, step) = if token == "-o" {
                (words.get(index + 1).cloned().unwrap_or_default(), 2)
            } else {
                (token[2..].to_string(), 1)
            };
            if let Some((key, val)) = value.split_once(['=', ' ']) {
                let val = val.trim();
                match key.trim().to_ascii_lowercase().as_str() {
                    "port" => port = val.parse::<u16>().ok().filter(|p| *p > 0).or(port),
                    "user" => user = val.to_string(),
                    "identityfile" => identity = val.to_string(),
                    _ => {}
                }
            }
            index += step;
        } else if OPTIONS_WITH_ARG.contains(&token.as_str()) {
            index += 2;
        } else if token.starts_with('-') {
            index += 1;
        } else {
            if target.is_none() {
                target = Some(token.clone());
            }
            index += 1;
        }
    }

    let Some(target) = target else {
        bail!("未在命令中识别到服务器地址");
    };
    let (parsed_user, host_part) = match target.split_once('@') {
        Some((u, h)) => (Some(u), h),
        None => (None, target.as_str()),
    };
    if let Some(u) = parsed_user
        && !u.is_empty()
        && user.is_empty()
    {
        user = u.to_string();
    }
    let (hostname, inline_port) = match host_part.rsplit_once(':') {
        Some((h, p)) if !h.contains(':') && p.bytes().all(|b| b.is_ascii_digit()) && !p.is_empty() => {
            (h.to_string(), p.parse::<u16>().ok().filter(|v| *v > 0))
        }
        _ => (host_part.trim_matches(['[', ']']).to_string(), None),
    };
    if hostname.is_empty() {
        bail!("服务器地址不能为空");
    }
    let final_port = port.or(inline_port).unwrap_or(22);
    let alias = sanitize_alias_suggestion(&hostname, final_port);
    Ok(ParsedSshCommand {
        alias,
        hostname,
        user,
        port: final_port,
        identity,
    })
}

fn validate_single_token_field(value: &str, label: &str, allow_empty: bool) -> Result<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        if allow_empty {
            return Ok(String::new());
        }
        bail!("{label}不能为空");
    }
    if trimmed.starts_with('-')
        || trimmed.chars().any(char::is_whitespace)
        || trimmed.chars().any(char::is_control)
    {
        bail!("{label}格式不合法：{trimmed}");
    }
    Ok(trimmed.to_string())
}

fn validate_path_field(value: &str, label: &str) -> Result<String> {
    let trimmed = value.trim();
    if trimmed.chars().any(char::is_control) {
        bail!("{label}不能包含换行或控制字符");
    }
    Ok(trimmed.to_string())
}

fn format_ssh_value(value: &str) -> String {
    if value.chars().any(char::is_whitespace) {
        format!("\"{}\"", value.replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

fn format_host_block(
    alias: &str,
    hostname: &str,
    user: &str,
    port: Option<u16>,
    identity: &str,
) -> String {
    let mut lines = vec![
        format!("Host {alias}"),
        format!("  HostName {hostname}"),
    ];
    if !user.is_empty() {
        lines.push(format!("  User {user}"));
    }
    if let Some(port) = port
        && port != 22
    {
        lines.push(format!("  Port {port}"));
    }
    if !identity.is_empty() {
        lines.push(format!("  IdentityFile {}", format_ssh_value(identity)));
    }
    format!("{}\n", lines.join("\n"))
}

/// 在 `~/.ssh/config` 文本中安全新增或原地编辑指定 Host 块。
/// 编辑单个 Host 块时保留该块里已有的 RemoteForward、ProxyJump、ServerAliveInterval 等其它指令。
pub fn upsert_ssh_config_text(contents: &str, req: &SshHostUpsertRequest) -> Result<String> {
    let alias = req.alias.trim();
    server_removal::validate_alias(alias)?;
    // `*`、`?`、`!` 会把块变成匹配所有主机的模式（如 `Host *`），只放行普通别名字符。
    if !alias.chars().all(|c| c.is_alphanumeric() || "._-".contains(c)) {
        bail!("别名只能包含字母、数字和 . _ -：{alias}");
    }
    let hostname = validate_single_token_field(&req.hostname, "服务器地址", false)?;
    let user = validate_single_token_field(&req.user, "用户名", true)?;
    let identity = validate_path_field(&req.identity, "密钥路径")?;
    let port = match req.port {
        Some(0) => bail!("端口号必须大于 0"),
        other => other,
    };
    let lookup_alias = req
        .original_alias
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or(alias);
    server_removal::validate_alias(lookup_alias)?;

    // 若改名到已存在的另一个别名，或新增时别名已被占用，拒绝覆盖以免误伤别的服务器。
    let adding = req.original_alias.as_deref().is_none_or(|v| v.trim().is_empty());
    if lookup_alias != alias || adding {
        let existing = server_panel::parse_ssh_config_aliases(contents);
        if existing.contains(alias) {
            bail!("~/.ssh/config 里已经存在别名「{alias}」，请换一个别名");
        }
    }

    let lines: Vec<&str> = contents.split_inclusive('\n').collect();
    let starts: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, line)| {
            let (kw, _) = directive(line)?;
            (kw.eq_ignore_ascii_case("host") || kw.eq_ignore_ascii_case("match")).then_some(i)
        })
        .collect();

    for (pos, &start) in starts.iter().enumerate() {
        let end = starts.get(pos + 1).copied().unwrap_or(lines.len());
        let Some((kw, rest)) = directive(lines[start]) else {
            continue;
        };
        if !kw.eq_ignore_ascii_case("host") {
            continue;
        }
        let tokens: Vec<&str> = rest
            .split_whitespace()
            .take_while(|t| !t.starts_with('#'))
            .collect();
        if tokens.len() != 1 || tokens[0] != lookup_alias {
            continue;
        }
        // 找到唯一的单主机块：原地替换 managed 字段并保留其余指令与注释。
        let mut block = Vec::new();
        block.push(format!("Host {alias}\n"));
        let mut wrote_hostname = false;
        let mut wrote_user = false;
        let mut wrote_port = false;
        let mut wrote_identity = false;
        let mut seen_identity = false;
        let mut trailing_blanks = Vec::new();

        for &line in &lines[(start + 1)..end] {
            if line.trim().is_empty() {
                trailing_blanks.push(line.to_string());
                continue;
            }
            if !trailing_blanks.is_empty() {
                block.append(&mut trailing_blanks);
            }
            if let Some((dkw, _)) = directive(line) {
                if dkw.eq_ignore_ascii_case("hostname") {
                    if !wrote_hostname {
                        block.push(format!("  HostName {hostname}\n"));
                        wrote_hostname = true;
                    }
                    continue;
                }
                if dkw.eq_ignore_ascii_case("user") {
                    if !user.is_empty() && !wrote_user {
                        block.push(format!("  User {user}\n"));
                        wrote_user = true;
                    }
                    continue;
                }
                if dkw.eq_ignore_ascii_case("port") {
                    if let Some(p) = port
                        && p != 22
                        && !wrote_port
                    {
                        block.push(format!("  Port {p}\n"));
                        wrote_port = true;
                    }
                    continue;
                }
                // 表单只管第一把密钥；同一主机配的其余 IdentityFile 原样保留。
                if dkw.eq_ignore_ascii_case("identityfile") && !seen_identity {
                    seen_identity = true;
                    if !identity.is_empty() {
                        block.push(format!("  IdentityFile {}\n", format_ssh_value(&identity)));
                        wrote_identity = true;
                    }
                    continue;
                }
            }
            let mut preserved = line.to_string();
            if !preserved.ends_with('\n') {
                preserved.push('\n');
            }
            block.push(preserved);
        }
        if !wrote_hostname {
            block.push(format!("  HostName {hostname}\n"));
        }
        if !user.is_empty() && !wrote_user {
            block.push(format!("  User {user}\n"));
        }
        if let Some(p) = port
            && p != 22
            && !wrote_port
        {
            block.push(format!("  Port {p}\n"));
        }
        if !identity.is_empty() && !wrote_identity {
            block.push(format!("  IdentityFile {}\n", format_ssh_value(&identity)));
        }
        block.append(&mut trailing_blanks);

        let mut updated = String::with_capacity(contents.len() + 128);
        for line in &lines[..start] {
            updated.push_str(line);
        }
        for line in block {
            updated.push_str(&line);
        }
        for line in &lines[end..] {
            updated.push_str(line);
        }
        return Ok(keep_line_endings(contents, updated));
    }

    // 若原别名出现在多主机行（如 `Host a b`），先摘掉该别名，再在末尾追加独立块。
    let base = if lookup_alias != alias || server_panel::parse_ssh_config_aliases(contents).contains(lookup_alias) {
        server_removal::remove_ssh_config_alias(contents, lookup_alias).updated
    } else {
        contents.to_string()
    };
    let mut updated = base;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    if !updated.trim().is_empty() && !updated.ends_with("\n\n") {
        updated.push('\n');
    }
    updated.push_str(&format_host_block(alias, &hostname, &user, port, &identity));
    Ok(keep_line_endings(contents, updated))
}

/// 原文件是 CRLF（Windows 记事本改过）时，新写入的行也用 CRLF，不留下混合换行。
fn keep_line_endings(original: &str, updated: String) -> String {
    if original.contains("\r\n") {
        updated.replace("\r\n", "\n").replace('\n', "\r\n")
    } else {
        updated
    }
}

/// 备份原 `~/.ssh/config` 到废纸篓后写入更新后的 Host 块。
pub fn upsert_ssh_config_host(req: &SshHostUpsertRequest) -> Result<PathBuf> {
    let config_path = default_ssh_config_path()?;
    if let Some(ssh_dir) = config_path.parent() {
        fs::create_dir_all(ssh_dir)
            .with_context(|| format!("创建 {} 失败", ssh_dir.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(ssh_dir, fs::Permissions::from_mode(0o700));
        }
    }
    let existing = match fs::read_to_string(&config_path) {
        Ok(contents) => {
            server_removal::copy_to_trash(&config_path, &server_removal::default_trash_dir())?;
            contents
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => {
            return Err(error).with_context(|| format!("读取 {} 失败", config_path.display()));
        }
    };
    let updated = upsert_ssh_config_text(&existing, req)?;
    crate::settings::atomic_write(&config_path, updated.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&config_path, fs::Permissions::from_mode(0o600));
    }
    Ok(config_path)
}

/// 终端启动会经过 shell（macOS `do script`）或 cmd（Windows `start`），主机只放行这些字符，杜绝 `$(…)`、`&` 之类注入。
fn is_safe_ssh_host(host: &str) -> bool {
    !host.is_empty()
        && !host.starts_with('-')
        && host.chars().all(|c| c.is_alphanumeric() || "._-@:[]%".contains(c))
}

/// 一键拉起系统终端并连接指定服务器。
pub fn open_ssh_terminal(conn: &RemoteConnection) -> Result<String> {
    let aliases = server_panel::default_ssh_config_aliases();
    let target = server_panel::resolve_ssh_target(conn, &aliases);
    if !is_safe_ssh_host(&target.host) {
        bail!("服务器地址含有不支持的字符，请复制命令手动运行：{}", target.host);
    }
    // macOS 已用 shell_quote 包好密钥路径；Windows 经 cmd 转交，路径里的 cmd 元字符同样会被执行。
    #[cfg(target_os = "windows")]
    if target.identity.as_deref().is_some_and(|path| path.contains(['&', '|', '<', '>', '^', '%', '"', '!'])) {
        bail!("密钥路径含有 cmd 特殊字符，请复制命令手动运行");
    }
    let preview = server_panel::ssh_preview(conn, &aliases);
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("osascript")
            .arg("-e")
            .arg("on run argv")
            .arg("-e")
            .arg("tell application \"Terminal\"")
            .arg("-e")
            .arg("activate")
            .arg("-e")
            .arg("do script (item 1 of argv)")
            .arg("-e")
            .arg("end tell")
            .arg("-e")
            .arg("end run")
            .arg("--")
            .arg(&preview)
            .status()
            .context("无法启动 Terminal.app")?;
        if !status.success() {
            bail!("启动系统终端失败（退出码 {:?}）", status.code());
        }
        Ok(preview)
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd");
        // 隐藏的只是 cmd 自己；`start` 照常给 ssh 开一个新终端窗口。
        cmd.creation_flags(crate::windows_create_no_window());
        cmd.args(["/C", "start", "", "ssh"]);
        if let Some(port) = target.port {
            cmd.arg("-p").arg(port.to_string());
        }
        if let Some(identity) = &target.identity {
            cmd.arg("-i").arg(identity);
        }
        cmd.arg(&target.host);
        cmd.spawn().context("无法打开终端窗口")?;
        Ok(preview)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut ssh_args = vec!["ssh".to_string()];
        if let Some(port) = target.port {
            ssh_args.push("-p".to_string());
            ssh_args.push(port.to_string());
        }
        if let Some(identity) = &target.identity {
            ssh_args.push("-i".to_string());
            ssh_args.push(identity.clone());
        }
        ssh_args.push(target.host);
        for (bin, flag) in [
            ("x-terminal-emulator", "-e"),
            ("gnome-terminal", "--"),
            ("konsole", "-e"),
            ("xterm", "-e"),
        ] {
            if Command::new(bin).arg(flag).args(&ssh_args).spawn().is_ok() {
                return Ok(preview);
            }
        }
        bail!("未找到可用的系统终端程序，请先复制命令手动运行")
    }
}

/// 单次 SSH 只读全链路诊断脚本：一次往返收集远端主机、Codex 版本/进程、网关标记、配置、监听端口与模型目录。
pub fn diagnose_remote_script() -> &'static str {
    r#"echo __CMX_HOST__
hostname 2>/dev/null || true
uname -srm 2>/dev/null || true
echo __CMX_CODEX__
CODEX_BIN=$(command -v codex 2>/dev/null || true)
if [ -z "$CODEX_BIN" ]; then
  for p in "$HOME/.local/bin/codex" "$HOME/.npm-global/bin/codex" "/usr/local/bin/codex" "$HOME/.nvm"/versions/node/*/bin/codex; do
    if [ -x "$p" ]; then CODEX_BIN="$p"; break; fi
  done
fi
if [ -n "$CODEX_BIN" ]; then
  printf 'BIN=%s\n' "$CODEX_BIN"
  printf 'VER=%s\n' "$("$CODEX_BIN" --version 2>/dev/null | head -n 1)"
else
  echo 'BIN='
fi
echo __CMX_PROC__
ps -eo comm,args 2>/dev/null | grep -E 'codex|app-server' | grep -v grep | head -n 5 || true
echo __CMX_GW__
CH="${CODEX_HOME:-$HOME/.codex}"
printf 'CODEX_HOME=%s\n' "$CH"
if [ -f "$CH/codex2autodl-remote-gateway.json" ]; then echo 'REMOTE_GATEWAY=1'; else echo 'REMOTE_GATEWAY=0'; fi
echo __CMX_CFG__
if [ -f "$CH/config.toml" ]; then
  grep -E '^[[:space:]]*(model|model_provider|base_url|model_catalog_json)[[:space:]]*=' "$CH/config.toml" 2>/dev/null | head -n 40 || true
fi
echo __CMX_PORTS__
if command -v ss >/dev/null 2>&1; then
  ss -tln 2>/dev/null | awk 'NR>1{print $4}' | head -n 80 || true
elif command -v netstat >/dev/null 2>&1; then
  netstat -tln 2>/dev/null | awk 'NR>2{print $4}' | head -n 80 || true
fi
echo __CMX_MODELS__
CAT=$(sed -nE 's/^[[:space:]]*model_catalog_json[[:space:]]*=[[:space:]]*"([^"]+)".*/\1/p' "$CH/config.toml" 2>/dev/null | head -n 1)
if [ -n "$CAT" ]; then
  case "$CAT" in "~/"*) CAT="$HOME/${CAT#\~/}" ;; esac
  if [ -f "$CAT" ] && command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys
try:
  d=json.load(open(sys.argv[1]))
  ms=d.get("models") if isinstance(d,dict) else d
  out=[]
  for m in (ms or []):
    if isinstance(m,str): out.append(m)
    elif isinstance(m,dict):
      s=m.get("slug") or m.get("id") or m.get("name")
      if s: out.append(str(s))
  print("\n".join(sorted(set(out))[:120]))
except Exception as e:
  print("ERR:"+str(e))' "$CAT" 2>/dev/null || true
  fi
fi
"#
}

#[derive(Debug, Default)]
pub struct ParsedRemoteDiagnosis {
    pub host_info: Vec<String>,
    pub codex_bin: String,
    pub codex_version_raw: String,
    pub running_procs: Vec<String>,
    pub codex_home: String,
    pub remote_gateway_marker: bool,
    pub config_model: String,
    pub config_provider: String,
    pub config_base_url: String,
    pub config_catalog_json: String,
    pub listening_ports: HashSet<u16>,
    pub remote_models: BTreeSet<String>,
    pub remote_models_error: Option<String>,
}

fn parse_toml_string_assignment(line: &str) -> Option<(&str, String)> {
    let (key, rhs) = line.split_once('=')?;
    let key = key.trim();
    let rhs = rhs.split('#').next().unwrap_or(rhs).trim();
    let value = rhs.trim_matches(['"', '\'']).trim().to_string();
    Some((key, value))
}

fn extract_port_from_addr(addr: &str) -> Option<u16> {
    let (_, port_str) = addr.rsplit_once(':')?;
    port_str.trim().parse::<u16>().ok().filter(|p| *p > 0)
}

fn extract_localhost_port_from_url(url: &str) -> Option<u16> {
    let lower = url.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"))?;
    let authority = rest.split('/').next()?;
    let (host, port_str) = authority.rsplit_once(':')?;
    if matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1") {
        return port_str.parse::<u16>().ok().filter(|p| *p > 0);
    }
    None
}

fn extract_semver_token(raw: &str) -> Option<String> {
    raw.split_whitespace().find_map(|token| {
        let cleaned = token.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '+');
        let cleaned = cleaned.strip_prefix('v').unwrap_or(cleaned);
        crate::codex_cli_version::CodexVersion::parse(cleaned).map(|_| cleaned.to_string())
    })
}

pub fn parse_remote_diagnosis(output: &str) -> ParsedRemoteDiagnosis {
    let mut parsed = ParsedRemoteDiagnosis::default();
    let mut section = "";
    for raw_line in output.lines() {
        let line = raw_line.trim();
        match line {
            "__CMX_HOST__" => {
                section = "host";
                continue;
            }
            "__CMX_CODEX__" => {
                section = "codex";
                continue;
            }
            "__CMX_PROC__" => {
                section = "proc";
                continue;
            }
            "__CMX_GW__" => {
                section = "gw";
                continue;
            }
            "__CMX_CFG__" => {
                section = "cfg";
                continue;
            }
            "__CMX_PORTS__" => {
                section = "ports";
                continue;
            }
            "__CMX_MODELS__" => {
                section = "models";
                continue;
            }
            _ => {}
        }
        if line.is_empty() {
            continue;
        }
        match section {
            "host" => parsed.host_info.push(line.to_string()),
            "codex" => {
                if let Some(bin) = line.strip_prefix("BIN=") {
                    parsed.codex_bin = bin.trim().to_string();
                } else if let Some(ver) = line.strip_prefix("VER=") {
                    parsed.codex_version_raw = ver.trim().to_string();
                }
            }
            "proc" => parsed.running_procs.push(line.to_string()),
            "gw" => {
                if let Some(ch) = line.strip_prefix("CODEX_HOME=") {
                    parsed.codex_home = ch.trim().to_string();
                } else if line == "REMOTE_GATEWAY=1" {
                    parsed.remote_gateway_marker = true;
                }
            }
            "cfg" => {
                if let Some((key, value)) = parse_toml_string_assignment(line) {
                    match key {
                        "model" if parsed.config_model.is_empty() => parsed.config_model = value,
                        "model_provider" if parsed.config_provider.is_empty() => {
                            parsed.config_provider = value
                        }
                        "base_url" if parsed.config_base_url.is_empty() => {
                            parsed.config_base_url = value
                        }
                        "model_catalog_json" if parsed.config_catalog_json.is_empty() => {
                            parsed.config_catalog_json = value
                        }
                        _ => {}
                    }
                }
            }
            "ports" => {
                if let Some(port) = extract_port_from_addr(line) {
                    parsed.listening_ports.insert(port);
                }
            }
            "models" => {
                if let Some(err) = line.strip_prefix("ERR:") {
                    parsed.remote_models_error = Some(err.trim().to_string());
                } else {
                    parsed.remote_models.insert(line.to_string());
                }
            }
            _ => {}
        }
    }
    parsed
}

#[derive(Debug, Default)]
struct LocalModelSummary {
    model: String,
    provider: String,
    catalog_models: BTreeSet<String>,
}

fn read_local_model_summary(codex_home: &Path) -> LocalModelSummary {
    let mut summary = LocalModelSummary::default();
    let config_path = codex_home.join("config.toml");
    let Ok(contents) = fs::read_to_string(&config_path) else {
        return summary;
    };
    summary.model = crate::model_catalog::effective_config_model(&contents);
    if let Ok(parsed) = contents.parse::<toml::Value>()
        && let Some(root) = parsed.as_table()
    {
        if let Some(provider) = root.get("model_provider").and_then(toml::Value::as_str) {
            summary.provider = provider.trim().to_string();
        }
        if let Some(cat_path) = root.get("model_catalog_json").and_then(toml::Value::as_str) {
            let expanded = if let Some(rest) = cat_path.strip_prefix("~/") {
                crate::user_dirs::BaseDirs::new()
                    .map(|dirs| dirs.home_dir().join(rest))
                    .unwrap_or_else(|| PathBuf::from(cat_path))
            } else {
                PathBuf::from(cat_path)
            };
            if let Ok(raw) = fs::read_to_string(&expanded)
                && let Ok(val) = serde_json::from_str::<Value>(&raw)
            {
                let items = val
                    .get("models")
                    .and_then(Value::as_array)
                    .or_else(|| val.as_array());
                if let Some(items) = items {
                    for item in items {
                        if let Some(slug) = item.as_str() {
                            summary.catalog_models.insert(slug.to_string());
                        } else if let Some(slug) = item
                            .get("slug")
                            .or_else(|| item.get("id"))
                            .or_else(|| item.get("name"))
                            .and_then(Value::as_str)
                        {
                            summary.catalog_models.insert(slug.to_string());
                        }
                    }
                }
            }
        }
    }
    summary
}

struct LocalTunnelInfo {
    remote_forwards: Vec<String>,
    launch_agents: Vec<(String, u16, bool)>, // (label, port, loaded)
}

fn inspect_local_tunnel(alias: &str, ssh_entries: &[SshConfigEntry]) -> LocalTunnelInfo {
    let remote_forwards = ssh_entries
        .iter()
        .find(|entry| entry.alias == alias)
        .map(|entry| entry.remote_forwards.clone())
        .unwrap_or_default();
    let mut launch_agents = Vec::new();
    if !alias.is_empty()
        && let Ok(context) = RemovalContext::for_current_user()
        && let Ok(artifacts) = server_removal::scan_alias_artifacts(&context, alias, None, None)
    {
        for path in artifacts.launch_agents {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !name.ends_with(".plist") {
                continue;
            }
            if let Some((_, port)) = server_removal::parse_codex2autodl_artifact(name) {
                let label = name.trim_end_matches(".plist").to_string();
                let loaded = is_launch_agent_loaded(&label);
                launch_agents.push((label, port, loaded));
            }
        }
    }
    LocalTunnelInfo {
        remote_forwards,
        launch_agents,
    }
}

fn is_launch_agent_loaded(label: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        Command::new("launchctl")
            .arg("list")
            .arg(label)
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = label;
        false
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn ssh_copy_id_hint(merged: &MergedConnection) -> String {
    let user_prefix = if merged.user.is_empty() {
        String::new()
    } else {
        format!("{}@", merged.user)
    };
    let port_part = match merged.port {
        Some(p) if p != 22 => format!(" -p {p}"),
        _ => String::new(),
    };
    let id_part = if !merged.identity.is_empty() {
        format!(" -i {}", server_panel::shell_quote(&merged.identity))
    } else {
        String::new()
    };
    format!("ssh-copy-id{id_part}{port_part} {user_prefix}{}", merged.hostname)
}

fn ssh_keygen_remove_hint(merged: &MergedConnection) -> String {
    match merged.port {
        Some(p) if p != 22 => format!("ssh-keygen -R \"[{}]:{p}\"", merged.hostname),
        _ => format!("ssh-keygen -R {}", merged.hostname),
    }
}

/// 四步分层诊断（严格只读）：SSH 认证 → 远端 Codex 版本与服务 → 代理隧道与网关 → 模型目录一致性。
pub fn diagnose_merged_host(
    merged: &MergedConnection,
    ssh_entries: &[SshConfigEntry],
    local_codex_version: Option<&str>,
    codex_home: &Path,
) -> HostDiagnostics {
    let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
    let alias = merged
        .connection
        .alias
        .clone()
        .unwrap_or_else(|| merged.hostname.clone());
    let local_tunnel = inspect_local_tunnel(&alias, ssh_entries);
    let checked_at_ms = now_epoch_ms();

    let started = Instant::now();
    let command = server_panel::ssh_command(&merged.connection, &aliases, diagnose_remote_script());
    let run = match server_panel::run_with_timeout(command, DIAGNOSE_TIMEOUT) {
        Ok(run) => run,
        Err(error) => {
            return HostDiagnostics {
                host_id: merged.connection.host_id.clone(),
                alias,
                latency_ms: None,
                checked_at_ms,
                steps: vec![
                    DiagnosticStep {
                        id: "ssh".into(),
                        title: "SSH 握手与免密认证".into(),
                        status: "error".into(),
                        summary: "本机无法运行 ssh 命令".into(),
                        detail: error.to_string(),
                        fix_label: None,
                        fix_command: None,
                    },
                    skipped_step("codex", "远端 Codex 服务与版本", "SSH 未连通，跳过远端检查"),
                    local_only_tunnel_step(&local_tunnel),
                    skipped_step("models", "模型目录一致性", "SSH 未连通，跳过模型比对"),
                ],
            };
        }
    };
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let stderr = String::from_utf8_lossy(&run.stderr).trim().to_string();

    if run.timed_out || !run.success {
        let lower = stderr.to_ascii_lowercase();
        let (summary, fix_label, fix_command) = if run.timed_out {
            (
                "连接超时，网络不可达或主机未开机".to_string(),
                Some("测试详细握手日志".to_string()),
                Some(format!("{} -vvv", server_panel::ssh_preview(&merged.connection, &aliases))),
            )
        } else if lower.contains("host key verification failed")
            || lower.contains("remote host identification has changed")
        {
            (
                "主机指纹已变更（常见于重装镜像或换机）".to_string(),
                Some("复制清理旧指纹命令".to_string()),
                Some(ssh_keygen_remove_hint(merged)),
            )
        } else if lower.contains("permission denied")
            || lower.contains("authentication failed")
            || lower.contains("password")
        {
            (
                "免密认证失败，服务器要求密码或公钥未部署".to_string(),
                Some("复制部署公钥命令".to_string()),
                Some(ssh_copy_id_hint(merged)),
            )
        } else if lower.contains("connection refused") {
            (
                "端口被拒绝（实例可能已关机或端口变化）".to_string(),
                Some("检查端口与主机配置".to_string()),
                None,
            )
        } else {
            (
                "SSH 连接失败".to_string(),
                Some("复制详细诊断命令".to_string()),
                Some(format!("{} -v", server_panel::ssh_preview(&merged.connection, &aliases))),
            )
        };
        let first_err = stderr
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .unwrap_or("无额外错误输出")
            .to_string();
        return HostDiagnostics {
            host_id: merged.connection.host_id.clone(),
            alias,
            latency_ms: None,
            checked_at_ms,
            steps: vec![
                DiagnosticStep {
                    id: "ssh".into(),
                    title: "SSH 握手与免密认证".into(),
                    status: "error".into(),
                    summary,
                    detail: first_err,
                    fix_label,
                    fix_command,
                },
                skipped_step("codex", "远端 Codex 服务与版本", "先打通 SSH 后再检查远端 Codex"),
                local_only_tunnel_step(&local_tunnel),
                skipped_step("models", "模型目录一致性", "先打通 SSH 后再比对模型目录"),
            ],
        };
    }

    let stdout = String::from_utf8_lossy(&run.stdout);
    let diag = parse_remote_diagnosis(&stdout);

    // Step 1: SSH OK
    let host_line = if diag.host_info.is_empty() {
        server_panel::ssh_preview(&merged.connection, &aliases)
    } else {
        diag.host_info.join(" / ")
    };
    let step_ssh = DiagnosticStep {
        id: "ssh".into(),
        title: "SSH 握手与免密认证".into(),
        status: "ok".into(),
        summary: format!("免密已连通（{elapsed_ms} ms）"),
        detail: host_line,
        fix_label: None,
        fix_command: None,
    };

    // Step 2: Remote Codex binary & version parity
    let step_codex = build_codex_step(&diag, local_codex_version);

    // Step 3: Tunnel & Gateway
    let step_tunnel = build_tunnel_step(&diag, &local_tunnel);

    // Step 4: Model catalog parity
    let local_models = read_local_model_summary(codex_home);
    let step_models = build_models_step(&diag, &local_models);

    HostDiagnostics {
        host_id: merged.connection.host_id.clone(),
        alias,
        latency_ms: Some(elapsed_ms),
        checked_at_ms,
        steps: vec![step_ssh, step_codex, step_tunnel, step_models],
    }
}

fn skipped_step(id: &str, title: &str, detail: &str) -> DiagnosticStep {
    DiagnosticStep {
        id: id.into(),
        title: title.into(),
        status: "skipped".into(),
        summary: "已跳过".into(),
        detail: detail.into(),
        fix_label: None,
        fix_command: None,
    }
}

fn local_only_tunnel_step(local: &LocalTunnelInfo) -> DiagnosticStep {
    if !local.launch_agents.is_empty() {
        let alive = local.launch_agents.iter().filter(|(_, _, ok)| *ok).count();
        let detail = local
            .launch_agents
            .iter()
            .map(|(label, port, ok)| {
                format!(
                    "{label} (端口 {port}：{})",
                    if *ok { "本机守护已加载" } else { "本机守护未运行" }
                )
            })
            .collect::<Vec<_>>()
            .join("；");
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: if alive > 0 { "warn".into() } else { "error".into() },
            summary: format!("检测到 {} 个本机隧道守护，但远端未连通", local.launch_agents.len()),
            detail,
            fix_label: None,
            fix_command: None,
        };
    }
    if !local.remote_forwards.is_empty() {
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: "skipped".into(),
            summary: format!("本机配置了 {} 条 RemoteForward，待 SSH 连通后验证", local.remote_forwards.len()),
            detail: local.remote_forwards.join("；"),
            fix_label: None,
            fix_command: None,
        };
    }
    skipped_step("tunnel", "反向代理隧道与模型网关", "SSH 未连通，暂无法探测远端代理状态")
}

fn build_codex_step(diag: &ParsedRemoteDiagnosis, local_version: Option<&str>) -> DiagnosticStep {
    if diag.codex_bin.is_empty() {
        return DiagnosticStep {
            id: "codex".into(),
            title: "远端 Codex 服务与版本".into(),
            status: "error".into(),
            summary: "远端未找到 codex 可执行文件".into(),
            detail: "已检查 PATH、~/.local/bin、~/.npm-global/bin 与 nvm 目录，均未发现 codex。".into(),
            fix_label: Some("复制远端安装命令".into()),
            fix_command: Some("npm i -g @openai/codex".into()),
        };
    }
    let remote_semver = extract_semver_token(&diag.codex_version_raw);
    let proc_note = if diag.running_procs.is_empty() {
        "进程待命（连接会话时由 Codex 自动拉起）"
    } else {
        "远端已有活跃 Codex 进程"
    };
    match (remote_semver.as_deref(), local_version) {
        (Some(remote), Some(local)) => match crate::codex_cli_version::compare(remote, local) {
            Some(std::cmp::Ordering::Equal) => DiagnosticStep {
                id: "codex".into(),
                title: "远端 Codex 服务与版本".into(),
                status: "ok".into(),
                summary: format!("版本一致（{remote}）"),
                detail: format!("路径：{}，{proc_note}", diag.codex_bin),
                fix_label: None,
                fix_command: None,
            },
            Some(_) => DiagnosticStep {
                id: "codex".into(),
                title: "远端 Codex 服务与版本".into(),
                status: "warn".into(),
                summary: format!("版本不一致（远端 {remote}，本机 {local}）"),
                detail: format!("路径：{}，版本差异可能导致会话协议或模型能力不同步。", diag.codex_bin),
                fix_label: Some("复制对齐版本命令".into()),
                fix_command: Some(format!("npm i -g @openai/codex@{local}")),
            },
            None => DiagnosticStep {
                id: "codex".into(),
                title: "远端 Codex 服务与版本".into(),
                status: "ok".into(),
                summary: format!("已安装（{}）", diag.codex_version_raw),
                detail: format!("路径：{}，{proc_note}", diag.codex_bin),
                fix_label: None,
                fix_command: None,
            },
        },
        _ => DiagnosticStep {
            id: "codex".into(),
            title: "远端 Codex 服务与版本".into(),
            status: "ok".into(),
            summary: if diag.codex_version_raw.is_empty() {
                "已找到 codex 可执行文件".into()
            } else {
                format!("已安装（{}）", diag.codex_version_raw)
            },
            detail: format!("路径：{}，{proc_note}", diag.codex_bin),
            fix_label: None,
            fix_command: None,
        },
    }
}

fn build_tunnel_step(diag: &ParsedRemoteDiagnosis, local: &LocalTunnelInfo) -> DiagnosticStep {
    if let Some(proxy_port) = extract_localhost_port_from_url(&diag.config_base_url) {
        let listening = diag.listening_ports.contains(&proxy_port);
        if listening {
            let mode = if diag.remote_gateway_marker {
                "远端自带本地网关已就绪"
            } else if !local.launch_agents.is_empty() {
                "本机反向隧道守护已连通"
            } else if !local.remote_forwards.is_empty() {
                "SSH RemoteForward 转发正常"
            } else {
                "远端回环代理端口监听中"
            };
            return DiagnosticStep {
                id: "tunnel".into(),
                title: "反向代理隧道与模型网关".into(),
                status: "ok".into(),
                summary: format!("{mode}（端口 {proxy_port}）"),
                detail: format!("远端 base_url 指向 {}，端口 {proxy_port} 处于 LISTEN 状态。", diag.config_base_url),
                fix_label: None,
                fix_command: None,
            };
        }
        let fix_command = local
            .launch_agents
            .first()
            .map(|(label, _, _)| format!("launchctl kickstart -k \"gui/$(id -u)/{label}\""));
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: "error".into(),
            summary: format!("远端代理端口 {proxy_port} 未监听（聊天会失败）"),
            detail: format!(
                "远端 config.toml 配置了 {}，但未检测到端口 {proxy_port} 监听。{}",
                diag.config_base_url,
                if diag.remote_gateway_marker {
                    "请检查远端自带网关服务是否已退出。"
                } else {
                    "请检查本机反向隧道或代理网关是否已启动。"
                }
            ),
            fix_label: fix_command.as_ref().map(|_| "复制重启隧道守护命令".into()),
            fix_command,
        };
    }

    if diag.remote_gateway_marker {
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: "ok".into(),
            summary: "远端已标记自带本地网关".into(),
            detail: "检测到 codex2autodl-remote-gateway.json，无需本机建立反向隧道。".into(),
            fix_label: None,
            fix_command: None,
        };
    }

    if !diag.config_base_url.is_empty() {
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: "ok".into(),
            summary: "直连远端模型接口".into(),
            detail: format!("远端 base_url：{}", diag.config_base_url),
            fix_label: None,
            fix_command: None,
        };
    }

    if !local.launch_agents.is_empty() {
        let alive = local.launch_agents.iter().filter(|(_, _, ok)| *ok).count();
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: if alive > 0 { "ok".into() } else { "warn".into() },
            summary: format!("本机隧道守护 {alive}/{} 运行中", local.launch_agents.len()),
            detail: "远端 config.toml 未指定自定义 base_url，当前按默认入口或隧道运行。".into(),
            fix_label: None,
            fix_command: None,
        };
    }

    DiagnosticStep {
        id: "tunnel".into(),
        title: "反向代理隧道与模型网关".into(),
        status: "ok".into(),
        summary: "默认直连模式".into(),
        detail: "未配置自定义本地代理端口，将按远端默认网络与登录态请求模型。".into(),
        fix_label: None,
        fix_command: None,
    }
}

fn build_models_step(diag: &ParsedRemoteDiagnosis, local: &LocalModelSummary) -> DiagnosticStep {
    if let Some(err) = &diag.remote_models_error {
        return DiagnosticStep {
            id: "models".into(),
            title: "模型目录一致性".into(),
            status: "warn".into(),
            summary: "远端模型目录文件解析失败".into(),
            detail: format!("{}：{err}", diag.config_catalog_json),
            fix_label: None,
            fix_command: None,
        };
    }
    if !local.catalog_models.is_empty() || !diag.remote_models.is_empty() {
        let missing_on_remote: Vec<&String> = local
            .catalog_models
            .difference(&diag.remote_models)
            .collect();
        let extra_on_remote: Vec<&String> = diag
            .remote_models
            .difference(&local.catalog_models)
            .collect();
        if missing_on_remote.is_empty() && extra_on_remote.is_empty() {
            return DiagnosticStep {
                id: "models".into(),
                title: "模型目录一致性".into(),
                status: "ok".into(),
                summary: format!("本机与远端共 {} 个模型完全一致", local.catalog_models.len()),
                detail: format!(
                    "默认模型：本机 {} / 远端 {}",
                    non_empty_or(&local.model, "默认"),
                    non_empty_or(&diag.config_model, "默认")
                ),
                fix_label: None,
                fix_command: None,
            };
        }
        let mut notes = Vec::new();
        if !missing_on_remote.is_empty() {
            let sample = missing_on_remote
                .iter()
                .take(4)
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            notes.push(format!("远端缺少 {} 个（如 {sample}）", missing_on_remote.len()));
        }
        if !extra_on_remote.is_empty() {
            let sample = extra_on_remote
                .iter()
                .take(4)
                .map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            notes.push(format!("远端多出 {} 个（如 {sample}）", extra_on_remote.len()));
        }
        return DiagnosticStep {
            id: "models".into(),
            title: "模型目录一致性".into(),
            status: "warn".into(),
            summary: format!(
                "模型目录存在差异（本机 {} 个，远端 {} 个）",
                local.catalog_models.len(),
                diag.remote_models.len()
            ),
            detail: notes.join("；"),
            fix_label: None,
            fix_command: None,
        };
    }

    let provider_match = local.provider == diag.config_provider;
    let model_match = local.model == diag.config_model;
    DiagnosticStep {
        id: "models".into(),
        title: "模型目录一致性".into(),
        status: if provider_match && model_match {
            "ok".into()
        } else {
            "warn".into()
        },
        summary: if provider_match && model_match {
            "默认供应商与模型配置一致".into()
        } else {
            "本机与远端默认配置不同".into()
        },
        detail: format!(
            "本机：{} / {}；远端：{} / {}",
            non_empty_or(&local.provider, "官方默认"),
            non_empty_or(&local.model, "默认模型"),
            non_empty_or(&diag.config_provider, "官方默认"),
            non_empty_or(&diag.config_model, "默认模型")
        ),
        fix_label: None,
        fix_command: None,
    }
}

fn non_empty_or<'a>(value: &'a str, fallback: &'a str) -> &'a str {
    let trimmed = value.trim();
    if trimmed.is_empty() { fallback } else { trimmed }
}

fn probe_merged_views(
    merged: &[MergedConnection],
    aliases: &HashSet<String>,
    hidden: &HashSet<String>,
) -> Vec<ServerHostView> {
    let mut views = Vec::with_capacity(merged.len());
    std::thread::scope(|scope| {
        let handles: Vec<_> = merged
            .iter()
            .map(|item| {
                scope.spawn(|| {
                    let started = Instant::now();
                    let probe = server_panel::probe_connection(&item.connection, aliases);
                    let latency = (probe.status == server_panel::STATUS_ONLINE)
                        .then(|| started.elapsed().as_millis() as u64);
                    (probe, latency)
                })
            })
            .collect();
        for (item, handle) in merged.iter().zip(handles) {
            let (probe, latency_ms) = handle.join().unwrap_or_else(|_| {
                (
                    HostProbe {
                        status: server_panel::STATUS_OFFLINE.to_string(),
                        stats: None,
                        error: "探测线程异常退出".to_string(),
                    },
                    None,
                )
            });
            let conn = &item.connection;
            views.push(ServerHostView {
                host_id: conn.host_id.clone(),
                alias: conn.alias.clone().unwrap_or_default(),
                display_name: conn
                    .display_name
                    .clone()
                    .filter(|name| !name.trim().is_empty())
                    .or_else(|| conn.alias.clone())
                    .unwrap_or_else(|| conn.host_id.clone()),
                source: conn.source.clone().unwrap_or_default(),
                ssh_command: server_panel::ssh_preview(conn, aliases),
                hidden: hidden.contains(&conn.host_id),
                status: probe.status,
                stats: probe.stats,
                error: probe.error,
                user: item.user.clone(),
                hostname: item.hostname.clone(),
                port: item.port,
                identity: item.identity.clone(),
                remote_forwards: item.remote_forwards.clone(),
                in_ssh_config: item.in_ssh_config,
                in_codex_state: item.in_codex_state,
                latency_ms,
            });
        }
    });
    views
}

pub fn load_workbench_hosts(filter_host_ids: Option<&[String]>) -> Result<Vec<ServerHostView>> {
    let codex_home = crate::codex_home::default_codex_home_dir();
    let settings = SettingsStore::default().load().unwrap_or_default();
    let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
    let hidden: HashSet<String> = settings.hidden_servers.into_iter().collect();
    let ssh_entries = default_ssh_config_entries();
    let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
    let mut merged = list_merged_connections(&codex_home, &ssh_entries, &pending)?;
    if let Some(ids) = filter_host_ids {
        let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
        merged.retain(|item| wanted.contains(item.connection.host_id.as_str()));
    }
    Ok(probe_merged_views(&merged, &aliases, &hidden))
}

fn find_merged_host(host_id: &str) -> Result<(MergedConnection, Vec<SshConfigEntry>)> {
    let codex_home = crate::codex_home::default_codex_home_dir();
    let settings = SettingsStore::default().load().unwrap_or_default();
    let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
    let ssh_entries = default_ssh_config_entries();
    let found = list_merged_connections(&codex_home, &ssh_entries, &pending)?
        .into_iter()
        .find(|item| item.connection.host_id == host_id)
        .ok_or_else(|| anyhow::anyhow!("主机不存在：{host_id}"))?;
    Ok((found, ssh_entries))
}

fn find_merged_hosts(host_ids: &[String]) -> Result<Vec<MergedConnection>> {
    let codex_home = crate::codex_home::default_codex_home_dir();
    let settings = SettingsStore::default().load().unwrap_or_default();
    let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
    let ssh_entries = default_ssh_config_entries();
    let all = list_merged_connections(&codex_home, &ssh_entries, &pending)?;
    host_ids
        .iter()
        .map(|id| {
            all.iter()
                .find(|item| &item.connection.host_id == id)
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("主机不存在：{id}"))
        })
        .collect()
}

fn string_list(payload: &Value, key: &str) -> Vec<String> {
    payload
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// `/servers` 内部桥接路由分发（仅限内置 codex-max 设置页使用，不在第三方拓展白名单里）。
pub async fn bridge_route(payload: Value) -> Result<Value> {
    let action = payload
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("list")
        .to_string();

    match action.as_str() {
        "list" | "probe" => {
            let ids = string_list(&payload, "hostIds");
            let filter = (action == "probe" && !ids.is_empty()).then_some(ids);
            let hosts = tokio::task::spawn_blocking(move || {
                load_workbench_hosts(filter.as_deref())
            })
            .await??;
            Ok(json!({ "status": "ok", "hosts": hosts }))
        }
        "parseCommand" => {
            let raw = payload
                .get("raw")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let parsed = parse_ssh_command_input(&raw)?;
            Ok(json!({ "status": "ok", "parsed": parsed }))
        }
        "upsert" => {
            let req: SshHostUpsertRequest = serde_json::from_value(payload)
                .context("服务器配置参数无效")?;
            let saved_alias = req.alias.trim().to_string();
            let test_after_save = req.test_after_save;
            let (config_path, host_view) = tokio::task::spawn_blocking(move || -> Result<_> {
                let path = upsert_ssh_config_host(&req)?;
                let codex_home = crate::codex_home::default_codex_home_dir();
                let settings = SettingsStore::default().load().unwrap_or_default();
                let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
                let hidden: HashSet<String> = settings.hidden_servers.into_iter().collect();
                let ssh_entries = default_ssh_config_entries();
                let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
                let merged = list_merged_connections(&codex_home, &ssh_entries, &pending)?
                    .into_iter()
                    .find(|item| {
                        item.connection.alias.as_deref() == Some(saved_alias.as_str())
                            || item.connection.host_id == format!("remote-ssh-discovered:{saved_alias}")
                    });
                let view = merged.map(|item| {
                    if test_after_save {
                        probe_merged_views(std::slice::from_ref(&item), &aliases, &hidden)
                            .into_iter()
                            .next()
                    } else {
                        let conn = &item.connection;
                        Some(ServerHostView {
                            host_id: conn.host_id.clone(),
                            alias: conn.alias.clone().unwrap_or_default(),
                            display_name: conn
                                .display_name
                                .clone()
                                .filter(|name| !name.trim().is_empty())
                                .or_else(|| conn.alias.clone())
                                .unwrap_or_else(|| conn.host_id.clone()),
                            source: conn.source.clone().unwrap_or_default(),
                            ssh_command: server_panel::ssh_preview(conn, &aliases),
                            hidden: hidden.contains(&conn.host_id),
                            status: server_panel::STATUS_OFFLINE.to_string(),
                            stats: None,
                            error: "尚未探测，可点击「刷新此主机」检查连通性".to_string(),
                            user: item.user,
                            hostname: item.hostname,
                            port: item.port,
                            identity: item.identity,
                            remote_forwards: item.remote_forwards,
                            in_ssh_config: item.in_ssh_config,
                            in_codex_state: item.in_codex_state,
                            latency_ms: None,
                        })
                    }
                }).flatten();
                Ok((path, view))
            })
            .await??;
            Ok(json!({
                "status": "ok",
                "message": "已保存到 ~/.ssh/config。",
                "configPath": config_path.to_string_lossy(),
                "host": host_view
            }))
        }
        "diagnose" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let local_version = crate::codex_cli_version::installed_codex_version().await;
            let report = tokio::task::spawn_blocking(move || -> Result<HostDiagnostics> {
                let (merged, ssh_entries) = find_merged_host(&host_id)?;
                let codex_home = crate::codex_home::default_codex_home_dir();
                Ok(diagnose_merged_host(
                    &merged,
                    &ssh_entries,
                    local_version.as_deref(),
                    &codex_home,
                ))
            })
            .await??;
            Ok(json!({ "status": "ok", "diagnostics": report }))
        }
        "setHidden" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let hidden = payload
                .get("hidden")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            tokio::task::spawn_blocking(move || -> Result<()> {
                let store = SettingsStore::default();
                let mut settings = store.load()?;
                settings.hidden_servers.retain(|id| id != &host_id);
                if hidden {
                    settings.hidden_servers.push(host_id);
                }
                store.save(&settings)?;
                crate::settings::notify_external_settings_change();
                Ok(())
            })
            .await??;
            Ok(json!({
                "status": "ok",
                "message": if hidden { "已隐藏。" } else { "已取消隐藏。" }
            }))
        }
        "compareSkills" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let comparison = tokio::task::spawn_blocking(move || -> Result<_> {
                let (merged, _) = find_merged_host(&host_id)?;
                server_panel::compare_skills_with_host(&merged.connection)
            })
            .await??;
            Ok(json!({
                "status": "ok",
                "skills": comparison.skills,
                "remoteOnly": comparison.remote_only
            }))
        }
        "syncSkills" => {
            let names = string_list(&payload, "names");
            let mut host_ids = string_list(&payload, "hostIds");
            if host_ids.is_empty()
                && let Some(id) = payload.get("hostId").and_then(Value::as_str)
                && !id.trim().is_empty()
            {
                host_ids.push(id.trim().to_string());
            }
            if host_ids.is_empty() {
                bail!("缺少目标主机");
            }
            let (all_ok, results) = tokio::task::spawn_blocking(move || -> Result<_> {
                for name in &names {
                    server_panel::validate_skill_name(name)?;
                }
                let hosts = find_merged_hosts(&host_ids)?;
                let mut results = Vec::with_capacity(hosts.len());
                for item in &hosts {
                    let display = item
                        .connection
                        .display_name
                        .clone()
                        .or_else(|| item.connection.alias.clone())
                        .unwrap_or_else(|| item.connection.host_id.clone());
                    match server_panel::push_skills(&item.connection, &names) {
                        Ok(()) => results.push(json!({
                            "hostId": item.connection.host_id,
                            "displayName": display,
                            "ok": true,
                            "message": "已推送"
                        })),
                        Err(error) => results.push(json!({
                            "hostId": item.connection.host_id,
                            "displayName": display,
                            "ok": false,
                            "message": error.to_string()
                        })),
                    }
                }
                let all_ok = results
                    .iter()
                    .all(|r| r["ok"].as_bool().unwrap_or(false));
                Ok((all_ok, results))
            })
            .await??;
            Ok(json!({
                "status": if all_ok { "ok" } else { "failed" },
                "message": if all_ok { "Skill 已推送。" } else { "部分主机推送失败。" },
                "results": results
            }))
        }
        "previewRemoval" => {
            let host_ids = string_list(&payload, "hostIds");
            if host_ids.is_empty() {
                bail!("没有选中要删除的服务器");
            }
            let data = tokio::task::spawn_blocking(move || -> Result<Value> {
                let codex_running = !crate::watcher::find_codex_processes().is_empty();
                let context = RemovalContext::for_current_user()?;
                let merged = find_merged_hosts(&host_ids)?;
                let mut plans = Vec::with_capacity(merged.len());
                for item in &merged {
                    let mut plan = server_removal::plan_host_removal(
                        &context,
                        &item.connection,
                        codex_running,
                    )?;
                    if !item.in_codex_state {
                        plan.items.retain(|it| !it.path.ends_with(".codex-global-state.json"));
                    }
                    plans.push(plan);
                }
                Ok(json!({ "hosts": plans, "codexRunning": codex_running }))
            })
            .await??;
            Ok(json!({
                "status": "ok",
                "hosts": data["hosts"],
                "codexRunning": data["codexRunning"]
            }))
        }
        "delete" => {
            let host_ids = string_list(&payload, "hostIds");
            if host_ids.is_empty() {
                bail!("没有选中要删除的服务器");
            }
            let (all_ok, results) = tokio::task::spawn_blocking(move || -> Result<_> {
                let codex_running = !crate::watcher::find_codex_processes().is_empty();
                let context = RemovalContext::for_current_user()?;
                let merged = find_merged_hosts(&host_ids)?;
                // 多台删除时先并行 bootout 所有主机的隧道 LaunchAgent，避免串行等 launchctl 拖慢整体清理。
                if merged.len() > 1 {
                    let plists: Vec<PathBuf> = merged
                        .iter()
                        .filter_map(|item| item.connection.alias.as_deref().map(str::trim).filter(|v| !v.is_empty()))
                        .flat_map(|alias| {
                            server_removal::scan_alias_artifacts(&context, alias, None, None)
                                .map(|a| a.launch_agents)
                                .unwrap_or_default()
                        })
                        .collect();
                    if !plists.is_empty() {
                        std::thread::scope(|scope| {
                            for plist in &plists {
                                scope.spawn(move || server_removal::bootout_launch_agent(plist));
                            }
                        });
                    }
                }
                let store = SettingsStore::default();
                let mut settings = store.load()?;
                let mut results = Vec::with_capacity(merged.len());
                for item in &merged {
                    let conn = &item.connection;
                    let display_name = conn
                        .display_name
                        .as_deref()
                        .map(str::trim)
                        .filter(|v| !v.is_empty())
                        .or_else(|| conn.alias.as_deref())
                        .unwrap_or(&conn.host_id)
                        .to_string();
                    let defer_global = codex_running && item.in_codex_state;
                    match server_removal::execute_host_removal(&context, conn, defer_global) {
                        Ok(removed) => {
                            if defer_global
                                && !settings.pending_removed_servers.contains(&conn.host_id)
                            {
                                settings.pending_removed_servers.push(conn.host_id.clone());
                            }
                            results.push(json!({
                                "hostId": conn.host_id,
                                "displayName": display_name,
                                "ok": true,
                                "message": if defer_global {
                                    "本机文件已移入废纸篓；Codex 保存的连接将在关闭/重启后移除。"
                                } else {
                                    "已安全移入废纸篓。"
                                },
                                "removed": removed
                            }));
                        }
                        Err(error) => results.push(json!({
                            "hostId": conn.host_id,
                            "displayName": display_name,
                            "ok": false,
                            "message": error.to_string(),
                            "removed": []
                        })),
                    }
                }
                settings
                    .hidden_servers
                    .retain(|id| !host_ids.contains(id));
                store.save(&settings)?;
                crate::settings::notify_external_settings_change();
                let all_ok = results
                    .iter()
                    .all(|r| r["ok"].as_bool().unwrap_or(false));
                Ok((all_ok, results))
            })
            .await??;
            Ok(json!({
                "status": if all_ok { "ok" } else { "failed" },
                "message": if all_ok { "已移入废纸篓。" } else { "部分服务器删除失败。" },
                "results": results
            }))
        }
        "openTerminal" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let command = tokio::task::spawn_blocking(move || -> Result<String> {
                let (merged, _) = find_merged_host(&host_id)?;
                open_ssh_terminal(&merged.connection)
            })
            .await??;
            Ok(json!({
                "status": "ok",
                "command": command,
                "message": "已拉起系统终端。"
            }))
        }
        other => bail!("不支持的服务器操作：{other}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ssh_config_entries_with_fields_and_forwards() {
        let cfg = "\
Host autodl-4090
  HostName connect.bjb1.seetacloud.com
  User root
  Port 31245
  IdentityFile ~/.ssh/id_ed25519_autodl
  RemoteForward 18890 127.0.0.1:18890

Host *.internal !skip
  User ignored

Host dev-hk
  HostName 43.154.92.18
  User deploy
";
        let entries = parse_ssh_config_entries(cfg);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].alias, "autodl-4090");
        assert_eq!(
            entries[0].hostname.as_deref(),
            Some("connect.bjb1.seetacloud.com")
        );
        assert_eq!(entries[0].user.as_deref(), Some("root"));
        assert_eq!(entries[0].port, Some(31245));
        assert_eq!(
            entries[0].identity_file.as_deref(),
            Some("~/.ssh/id_ed25519_autodl")
        );
        assert_eq!(entries[0].remote_forwards, vec!["18890 127.0.0.1:18890"]);
        assert_eq!(entries[1].alias, "dev-hk");
        assert_eq!(entries[1].port, None);
    }

    #[test]
    fn parses_common_ssh_command_formats() {
        let a = parse_ssh_command_input("ssh -p 31245 root@connect.bjb1.seetacloud.com").unwrap();
        assert_eq!(a.user, "root");
        assert_eq!(a.hostname, "connect.bjb1.seetacloud.com");
        assert_eq!(a.port, 31245);
        assert_eq!(a.alias, "connect-31245");

        let b = parse_ssh_command_input("ssh -i \"~/.ssh/my key\" -l ubuntu 10.0.0.9 -p2222").unwrap();
        assert_eq!(b.user, "ubuntu");
        assert_eq!(b.hostname, "10.0.0.9");
        assert_eq!(b.port, 2222);
        assert_eq!(b.identity, "~/.ssh/my key");

        let c = parse_ssh_command_input("deploy@gpu.example.com:2200").unwrap();
        assert_eq!(c.user, "deploy");
        assert_eq!(c.hostname, "gpu.example.com");
        assert_eq!(c.port, 2200);
        assert_eq!(c.alias, "gpu-2200");

        // 参数连写与 -o 形式：-i~/key、-lroot、-o Port=2222、-oIdentityFile=…，其他 -o 照旧跳过。
        let d = parse_ssh_command_input("ssh -i~/.ssh/id_gpu -lroot -o Port=2222 -o StrictHostKeyChecking=no gpu.example.com").unwrap();
        assert_eq!((d.identity.as_str(), d.user.as_str(), d.port, d.hostname.as_str()), ("~/.ssh/id_gpu", "root", 2222, "gpu.example.com"));
        let e = parse_ssh_command_input("ssh -oUser=ubuntu -oPort=2200 -oIdentityFile=~/.ssh/k 10.0.0.9").unwrap();
        assert_eq!((e.identity.as_str(), e.user.as_str(), e.port), ("~/.ssh/k", "ubuntu", 2200));
    }

    #[test]
    fn upsert_edits_in_place_and_preserves_extra_directives() {
        let original = "\
Host autodl-a
  HostName old.example.com
  User root
  Port 2201
  RemoteForward 18890 127.0.0.1:18890
  ServerAliveInterval 30

Host keep-me
  HostName 1.2.3.4
";
        let updated = upsert_ssh_config_text(
            original,
            &SshHostUpsertRequest {
                original_alias: Some("autodl-a".into()),
                alias: "autodl-a".into(),
                hostname: "new.example.com".into(),
                user: "ubuntu".into(),
                port: Some(3302),
                identity: "~/.ssh/id_new".into(),
                test_after_save: false,
            },
        )
        .unwrap();
        assert!(updated.contains("Host autodl-a\n"));
        assert!(updated.contains("  HostName new.example.com\n"));
        assert!(updated.contains("  User ubuntu\n"));
        assert!(updated.contains("  Port 3302\n"));
        assert!(updated.contains("  IdentityFile ~/.ssh/id_new\n"));
        assert!(updated.contains("  RemoteForward 18890 127.0.0.1:18890\n"));
        assert!(updated.contains("  ServerAliveInterval 30\n"));
        assert!(updated.contains("Host keep-me\n"));
    }

    #[test]
    fn upsert_rejects_unsafe_values_and_name_collision() {
        let original = "Host alpha\n  HostName 1.1.1.1\n\nHost beta\n  HostName 2.2.2.2\n";
        assert!(
            upsert_ssh_config_text(
                original,
                &SshHostUpsertRequest {
                    original_alias: Some("alpha".into()),
                    alias: "beta".into(),
                    hostname: "1.1.1.1".into(),
                    ..Default::default()
                },
            )
            .is_err()
        );
        assert!(
            upsert_ssh_config_text(
                original,
                &SshHostUpsertRequest {
                    alias: "gamma".into(),
                    hostname: "1.1.1.1\nProxyCommand bad".into(),
                    ..Default::default()
                },
            )
            .is_err()
        );
    }

    #[test]
    fn upsert_add_never_overwrites_existing_or_wildcard_hosts() {
        let original = "Host *\n  ServerAliveInterval 30\n\nHost alpha\n  HostName 1.1.1.1\n";
        for alias in ["alpha", "*", "a?", "!b", "a,b", "a$(id)"] {
            let added = upsert_ssh_config_text(
                original,
                &SshHostUpsertRequest { alias: alias.into(), hostname: "6.6.6.6".into(), ..Default::default() },
            );
            assert!(added.is_err(), "新增 {alias} 不能改写已有块：{added:?}");
        }
    }

    #[test]
    fn upsert_keeps_crlf_files_consistent() {
        let original = "Host a\r\n  HostName 1.1.1.1\r\n  ServerAliveInterval 30\r\n";
        for req in [
            SshHostUpsertRequest { original_alias: Some("a".into()), alias: "a".into(), hostname: "2.2.2.2".into(), user: "root".into(), ..Default::default() },
            SshHostUpsertRequest { alias: "b".into(), hostname: "3.3.3.3".into(), ..Default::default() },
        ] {
            let updated = upsert_ssh_config_text(original, &req).unwrap();
            assert_eq!(updated.matches('\n').count(), updated.matches("\r\n").count(), "{updated:?}");
            assert!(updated.contains("  ServerAliveInterval 30\r\n"));
        }
    }

    #[test]
    fn upsert_edit_keeps_extra_identity_files() {
        let original = "Host multi\n  HostName 1.1.1.1\n  IdentityFile ~/.ssh/id_a\n  IdentityFile ~/.ssh/id_b\n";
        let updated = upsert_ssh_config_text(
            original,
            &SshHostUpsertRequest {
                original_alias: Some("multi".into()),
                alias: "multi".into(),
                hostname: "2.2.2.2".into(),
                identity: "~/.ssh/id_a".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(updated.contains("  HostName 2.2.2.2\n"));
        assert!(updated.contains("  IdentityFile ~/.ssh/id_a\n"));
        assert!(updated.contains("  IdentityFile ~/.ssh/id_b\n"), "{updated}");
    }

    #[test]
    fn terminal_host_rejects_shell_and_cmd_metacharacters() {
        for host in ["gpu-1", "root@10.0.0.2", "[::1]", "fe80::1%en0", "my_host.local", "服务器"] {
            assert!(is_safe_ssh_host(host), "{host}");
        }
        for host in ["", "a$(id)", "a`id`", "a;id", "a&calc", "a|b", "-oProxyCommand=x", "a'b", "a b"] {
            assert!(!is_safe_ssh_host(host), "{host}");
        }
    }

    #[test]
    fn parses_remote_diagnosis_and_detects_missing_proxy_port() {
        let sample = "\
__CMX_HOST__
gpu-box
Linux 6.8.0 x86_64
__CMX_CODEX__
BIN=/usr/local/bin/codex
VER=codex-cli 0.104.2
__CMX_PROC__
codex /usr/local/bin/codex app-server
__CMX_GW__
CODEX_HOME=/root/.codex
REMOTE_GATEWAY=0
__CMX_CFG__
model = \"gpt-5\"
model_provider = \"magpie\"
base_url = \"http://127.0.0.1:18890/v1\"
model_catalog_json = \"/root/.codex/models.json\"
__CMX_PORTS__
127.0.0.1:22
__CMX_MODELS__
gpt-5
o3
";
        let diag = parse_remote_diagnosis(sample);
        assert_eq!(diag.codex_bin, "/usr/local/bin/codex");
        assert_eq!(diag.config_base_url, "http://127.0.0.1:18890/v1");
        assert!(diag.remote_models.contains("gpt-5"));

        let codex_step = build_codex_step(&diag, Some("0.104.2"));
        assert_eq!(codex_step.status, "ok");

        let tunnel_step = build_tunnel_step(
            &diag,
            &LocalTunnelInfo {
                remote_forwards: vec![],
                launch_agents: vec![("codex2autodl-gpu-proxy-18890".into(), 18890, false)],
            },
        );
        assert_eq!(tunnel_step.status, "error");
        assert!(tunnel_step.fix_command.unwrap().contains("launchctl kickstart"));

        let mut local_summary = LocalModelSummary {
            model: "gpt-5".into(),
            provider: "magpie".into(),
            catalog_models: BTreeSet::new(),
        };
        local_summary.catalog_models.insert("gpt-5".into());
        local_summary.catalog_models.insert("o3".into());
        local_summary.catalog_models.insert("o4-mini".into());
        let models_step = build_models_step(&diag, &local_summary);
        assert_eq!(models_step.status, "warn");
        assert!(models_step.detail.contains("o4-mini"));
    }
}

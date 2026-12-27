//! Codex 内「远程连接」双栏工作台的共享后端实现。
//!
//! 复用 `server_panel` 的探测 / Skill 同步与 `server_removal` 的废纸篓清理，
//! 补充 `~/.ssh/config` 完整解析与安全增改、SSH 命令解析、四步分层诊断、
//! 一键拉起系统终端，以及 `/servers` 内部桥接路由分发。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::server_panel::{self, HostProbe, RemoteConnection, RemoteStats};
use crate::server_removal::{self, RemovalContext};
use crate::settings::{ManagedSshTunnel, SettingsStore};
use crate::ssh_config::{check_alias_change, directive, host_tokens, rewrite_host_line};

mod ssh_password;
pub use ssh_password::askpass_exit_code;
use ssh_password::{Login, SaveRequest};

const DIAGNOSE_TIMEOUT: Duration = Duration::from_secs(18);
const CODEX_REPAIR_TIMEOUT: Duration = Duration::from_secs(300);
const REPAIR_IO_TIMEOUT: Duration = Duration::from_secs(30);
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
    #[serde(default)]
    pub original_host_id: Option<String>,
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
    /// 非空时前端渲染「一键修复」按钮，点击后调用 `/servers` `action: "repairStep"` 在后台执行修复。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fix_action: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveReasoningEffort {
    #[serde(default)]
    pub reasoning_effort: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveModelInfo {
    pub id: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub display_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub default_reasoning_effort: String,
    #[serde(default)]
    pub supported_reasoning_efforts: Vec<LiveReasoningEffort>,
    #[serde(default)]
    pub input_modalities: Vec<String>,
    #[serde(default)]
    pub service_tiers: Vec<String>,
    #[serde(default)]
    pub additional_speed_tiers: Vec<String>,
    #[serde(default)]
    pub default_service_tier: Option<String>,
    #[serde(default)]
    pub availability_nux: Option<Value>,
    #[serde(default)]
    pub upgrade: Option<Value>,
}

#[derive(Debug, Clone, Default)]
pub struct LiveModelContext {
    pub local_models: Option<Vec<LiveModelInfo>>,
    pub remote_models: Option<Vec<LiveModelInfo>>,
    pub remote_idle: Option<bool>,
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
            for token in host_tokens(line).unwrap_or_default() {
                if token.is_empty() || token.contains(['*', '?', '!']) {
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
        // 与 resolve_ssh_target 保持一致。命中本机别名时，不能把原生目录缓存的旧地址、
        // 端口或密钥回填到编辑框，否则密码直连可能发往已被替换的主机。
        let (hostname, port, identity) = match entry {
            Some(e) => (e.hostname.as_deref(), e.port, e.identity_file.as_deref()),
            None => (conn.hostname.as_deref(), conn.ssh_port, conn.identity.as_deref()),
        };
        let hostname = hostname.map(str::trim).filter(|v| !v.is_empty()).unwrap_or(alias).to_string();
        let user = entry.and_then(|e| e.user.clone()).unwrap_or_default();
        let identity = identity.unwrap_or_default().trim().to_string();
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

fn split_shell_words(input: &str) -> Result<Vec<String>> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        // 保留 Windows 路径（包括 UNC）的反斜杠，仅消费实际用于转义的字符。
        if ch == '\\' && quote != Some('\'') && chars.peek().is_some_and(|next| {
            *next == '"' || (quote.is_none() && (next.is_whitespace() || *next == '\''))
        }) {
            current.push(chars.next().unwrap());
        } else if quote == Some(ch) {
            quote = None;
        } else if quote.is_none() && matches!(ch, '\'' | '"') {
            quote = Some(ch);
        } else if quote.is_none() && ch.is_whitespace() {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if quote.is_some() {
        bail!("SSH 命令中的引号未闭合");
    }
    if !current.is_empty() {
        words.push(current);
    }
    Ok(words)
}

fn parse_port(input: &str) -> Result<u16> {
    input.parse::<u16>().ok().filter(|p| *p > 0)
        .with_context(|| format!("端口无效：{input}"))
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
    let words = split_shell_words(raw.trim())?;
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
        let argument = || words.get(index + 1).with_context(|| format!("{token} 后面缺少参数"));
        if token == "-p" {
            port = Some(parse_port(argument()?)?);
            index += 2;
        } else if let Some(rest) = token.strip_prefix("-p") {
            port = Some(parse_port(rest)?);
            index += 1;
        } else if token == "-l" {
            user = argument()?.clone();
            index += 2;
        } else if token == "-i" {
            identity = argument()?.clone();
            index += 2;
        } else if let Some(rest) = token.strip_prefix("-i").filter(|rest| !rest.is_empty()) {
            identity = rest.to_string();
            index += 1;
        } else if let Some(rest) = token.strip_prefix("-l").filter(|rest| !rest.is_empty()) {
            user = rest.to_string();
            index += 1;
        } else if let Some(attached) = token.strip_prefix("-o") {
            // `-o Port=2222` / `-oUser=root`：认出端口、用户与密钥，其余 -o 选项照旧跳过。
            let (value, step) = if attached.is_empty() {
                (argument()?.as_str(), 2)
            } else {
                (attached, 1)
            };
            if let Some((key, val)) = value.split_once(['=', ' ']) {
                let val = val.trim().trim_start_matches('=').trim_start();
                match key.trim().to_ascii_lowercase().as_str() {
                    "port" => port = Some(parse_port(val)?),
                    "user" | "identityfile" if val.is_empty() => bail!("SSH 选项 {key} 不能为空"),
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
            (h.to_string(), Some(parse_port(p)?))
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
    if let Some(port) = port {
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
    check_alias_change(contents, lookup_alias, alias)?;

    // 若改名到已存在的另一个别名，或新增时别名已被占用，拒绝覆盖以免误伤别的服务器。
    let adding = req.original_alias.as_deref().is_none_or(|v| v.trim().is_empty());
    if !lookup_alias.eq_ignore_ascii_case(alias) || adding {
        let existing = server_panel::parse_ssh_config_aliases(contents);
        if existing.iter().any(|name| name.eq_ignore_ascii_case(alias)) {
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

    let mut matching = starts.iter().enumerate().filter_map(|(pos, &start)| {
        let tokens = host_tokens(lines[start])?;
        tokens.iter().any(|t| t.eq_ignore_ascii_case(lookup_alias)).then_some((pos, start, tokens))
    });
    if let Some((pos, start, tokens)) = matching.next() {
        if matching.next().is_some() || tokens.iter().any(|s| s.contains(['*', '?', '!'])) {
            bail!("别名出现在多个主机块或模式规则中，请在 SSH 配置里手动编辑");
        }
        let end = starts.get(pos + 1).copied().unwrap_or(lines.len());
        let remaining: Vec<_> = tokens.into_iter().filter(|t| !t.eq_ignore_ascii_case(lookup_alias)).collect();
        let mut block = Vec::new();
        if remaining.is_empty() {
            let header = rewrite_host_line(lines[start], &[alias]);
            block.push(format!("{}\n", header.trim_end_matches(['\r', '\n'])));
        } else {
            // 两块仍处在原位置，不能把独立块挪到 Host * 后面而改变优先级。
            block.push(rewrite_host_line(lines[start], &remaining));
            block.extend(lines[start + 1..end].iter().map(|line| line.to_string()));
            if !block.last().is_some_and(|line| line.ends_with('\n')) {
                block.push("\n".into());
            }
            block.push(format!("Host {alias}\n"));
        }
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
        // 编辑也可能移除原有的显式设置，让后面的通配规则开始生效。
        check_alias_change(&updated, alias, lookup_alias)?;
        return Ok(keep_line_endings(contents, updated));
    }

    let mut updated = contents.to_string();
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
        Ok(contents) => Some(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error).with_context(|| format!("读取 {} 失败", config_path.display())),
    };
    let updated = upsert_ssh_config_text(existing.as_deref().unwrap_or_default(), req)?;
    if existing.is_some() {
        server_removal::copy_to_trash(&config_path, &server_removal::default_trash_dir())?;
    }
    crate::settings::atomic_write(&config_path, updated.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&config_path, fs::Permissions::from_mode(0o600));
    }
    Ok(config_path)
}

/// 在 `~/.ssh/config` 文本中原地重命名指定 Host 别名，保留块内所有其它指令与注释。
pub fn rename_ssh_config_alias(contents: &str, old_alias: &str, new_alias: &str) -> Result<String> {
    let old_alias = old_alias.trim();
    let new_alias = new_alias.trim();
    server_removal::validate_alias(old_alias)?;
    server_removal::validate_alias(new_alias)?;
    if !new_alias.chars().all(|c| c.is_alphanumeric() || "._-".contains(c)) {
        bail!("别名只能包含字母、数字和 . _ -：{new_alias}");
    }
    if old_alias == new_alias {
        return Ok(contents.to_string());
    }
    check_alias_change(contents, old_alias, new_alias)?;
    if !old_alias.eq_ignore_ascii_case(new_alias) {
        let existing = server_panel::parse_ssh_config_aliases(contents);
        if existing.iter().any(|name| name.eq_ignore_ascii_case(new_alias)) {
            bail!("~/.ssh/config 里已经存在别名「{new_alias}」，请换一个别名");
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

    let mut matching = starts.iter().enumerate().filter_map(|(pos, &start)| {
        let tokens = host_tokens(lines[start])?;
        tokens.iter().any(|t| t.eq_ignore_ascii_case(old_alias)).then_some((pos, start, tokens))
    });
    let Some((pos, start, tokens)) = matching.next() else {
        bail!("~/.ssh/config 里找不到别名「{old_alias}」");
    };
    if matching.next().is_some() || tokens.iter().any(|s| s.contains(['*', '?', '!'])) {
        bail!("别名出现在多个主机块或模式规则中，请在 SSH 配置里手动编辑");
    }
    let end = starts.get(pos + 1).copied().unwrap_or(lines.len());
    let remaining: Vec<_> = tokens.into_iter().filter(|t| !t.eq_ignore_ascii_case(old_alias)).collect();
    let mut updated = String::with_capacity(contents.len() + new_alias.len() + 32);
    for line in &lines[..start] {
        updated.push_str(line);
    }
    let body = &lines[start + 1..end];
    let explicit_host = body.iter().filter_map(|line| directive(line))
        .find(|(key, _)| key.eq_ignore_ascii_case("hostname"));
    if explicit_host.is_some_and(|(_, value)| value.contains("%h")) {
        bail!("HostName 依赖当前别名，请先在 SSH 配置中填写固定的主机地址");
    }
    if remaining.is_empty() {
        let header = rewrite_host_line(lines[start], &[new_alias]);
        updated.push_str(header.trim_end_matches(['\r', '\n']));
        updated.push('\n');
    } else {
        updated.push_str(&rewrite_host_line(lines[start], &remaining));
        updated.extend(body.iter().copied());
        if !updated.ends_with('\n') {
            updated.push('\n');
        }
        updated.push_str(&format!("Host {new_alias}\n"));
    }
    // OpenSSH 未指定 HostName 时默认连接 Host 本身。共享段只为新别名固定原地址。
    if explicit_host.is_none() {
        if !old_alias.chars().all(|c| c.is_alphanumeric() || "._-:".contains(c)) {
            bail!("无法安全保留原地址，请先在 SSH 配置中填写 HostName");
        }
        // 匹配规则或外部文件可能决定实际地址，不能用旧别名覆盖它。
        let mut conditional = true;
        for line in &lines {
            let Some((key, _)) = directive(line) else { continue };
            if key.eq_ignore_ascii_case("host") {
                conditional = host_tokens(line).is_some_and(|tokens| {
                    tokens.iter().any(|t| t.contains(['*', '?', '!']))
                });
            } else if key.eq_ignore_ascii_case("match") {
                conditional = true;
            } else if key.eq_ignore_ascii_case("include")
                || (conditional && key.eq_ignore_ascii_case("hostname"))
            {
                bail!("主机地址可能由其他 SSH 规则决定，请先为该别名填写明确的 HostName");
            }
        }
        updated.push_str(&format!("  HostName {old_alias}\n"));
    }
    updated.extend(body.iter().copied());
    for line in &lines[end..] {
        updated.push_str(line);
    }
    Ok(keep_line_endings(contents, updated))
}

/// 备份 `~/.ssh/config` 后原地重命名一个 Host 别名。
pub fn rename_ssh_config_host(old_alias: &str, new_alias: &str) -> Result<PathBuf> {
    let config_path = default_ssh_config_path()?;
    let existing = fs::read_to_string(&config_path)
        .with_context(|| format!("读取 {} 失败", config_path.display()))?;
    let updated = rename_ssh_config_alias(&existing, old_alias, new_alias)?;
    if updated == existing {
        return Ok(config_path);
    }
    server_removal::copy_to_trash(&config_path, &server_removal::default_trash_dir())?;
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

// 体检和隧道修复后的复检必须使用同一套端口探测。
macro_rules! remote_listening_ports {
    () => { r#"if command -v ss >/dev/null 2>&1; then
  ss -tln 2>/dev/null | awk 'NR>1{print $4}' || true
elif command -v netstat >/dev/null 2>&1; then
  netstat -tln 2>/dev/null | awk 'NR>2{print $4}' || true
else
  # AutoDL 等精简容器没有 ss / netstat：直接读内核的监听表（状态 0A，端口是十六进制）。
  awk '$4=="0A"{sub(/.*:/,"",$2);print $2}' /proc/net/tcp /proc/net/tcp6 2>/dev/null | sort -u | while read -r p; do echo ":$((0x$p))"; done
fi
"# };
}

/// 单次 SSH 只读全链路诊断脚本：一次往返收集远端主机、Codex 版本/进程、网关标记、配置、监听端口与模型目录。
pub fn diagnose_remote_script() -> &'static str {
    concat!(r#"export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:$PATH"
echo __CMX_HOST__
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
CFG="$CH/config.toml"
CAT=""
if [ -f "$CFG" ]; then
  # 只回传诊断白名单，不传用户指令、凭据和无关项目。先应用活动 profile，再选目录。
  if SUMMARY=$(python3 -I - "$CFG" 2>/dev/null <<'PYCFG'
import json, sys, tomllib
with open(sys.argv[1], "rb") as f:
    cfg = tomllib.load(f)
profile = cfg.get("profiles", {}).get(cfg.get("profile"), {})
for key in ("model", "model_provider", "model_catalog_json", "base_url", "model_context_window",
            "model_auto_compact_token_limit", "tool_output_token_limit", "model_reasoning_effort", "personality"):
    value = profile.get(key, cfg.get(key))
    if type(value) in (int, str): print(key, "=", json.dumps(value, ensure_ascii=False))
for key, provider in cfg.get("model_providers", {}).items():
    print("[model_providers." + json.dumps(key, ensure_ascii=False) + "]")
    if isinstance(provider.get("base_url"), str): print("base_url =", json.dumps(provider["base_url"], ensure_ascii=False))
PYCFG
  ); then
    printf '%s\n' "$SUMMARY"
  else
    # 旧版 Python 或未安装 Python：保留只读文本探测，不限制 profile 所在的行数。
    SUMMARY=$(grep -E '^[[:space:]]*(\[[^]]+\]|(model|model_provider|base_url|model_catalog_json|profile|model_context_window|model_auto_compact_token_limit|tool_output_token_limit|model_reasoning_effort|personality)[[:space:]]*=)' "$CFG" 2>/dev/null || true)
    printf '%s\n' "$SUMMARY"
  fi
  # 文本降级时也只看顶层和当前 profile，不读取第一个碰到的非活动目录。
  CAT=$(printf '%s\n' "$SUMMARY" | awk '
    function unquote(s, q) {
      sub(/^[^=]*=[[:space:]]*/, "", s)
      q=substr(s,1,1)
      if (q!="\"" && q!="\047") return ""
      s=substr(s,2)
      return substr(s,1,index(s,q)-1)
    }
    /^[[:space:]]*\[/ {
      section=1; active=0
      if (profile!="" && sub(/^[[:space:]]*\[profiles\.[[:space:]]*/, "")) {
        sub(/\].*$/, ""); gsub(/^["\047]|["\047]$/, ""); active=($0==profile)
      }
      next
    }
    !section && /^[[:space:]]*profile[[:space:]]*=/ {profile=unquote($0)}
    (!section || active) && /^[[:space:]]*model_catalog_json[[:space:]]*=/ {path=unquote($0)}
    END {print path}')
fi
echo __CMX_PORTS__
"#, remote_listening_ports!(), r#"echo __CMX_MODELS__
if [ -n "$CAT" ]; then
  case "$CAT" in "~/"*) CAT="$HOME/${CAT#\~/}" ;; esac
  if [ -f "$CAT" ] && command -v python3 >/dev/null 2>&1; then
    python3 -I -c 'import json,sys
try:
  d=json.load(open(sys.argv[1]))
  ms=d.get("models") if isinstance(d,dict) else d
  out=[]
  for m in (ms or []):
    if isinstance(m,str): out.append(m)
    elif isinstance(m,dict):
      s=m.get("slug") or m.get("id") or m.get("name") or m.get("model")
      if s: out.append(str(s))
  print("\n".join(sorted(set(out))))
except Exception as e:
  print("ERR:"+str(e))' "$CAT" 2>/dev/null || true
  fi
fi
"#)
}

/// 跟随本机的顶层设置。远端缺了会改用模型目录的默认值，例如上下文窗口从 100 万变成 27.2 万。
/// 审批与沙箱策略涉及服务器安全，不在此列。
const SYNCED_SETTINGS: [(&str, &str); 5] = [
    ("model_context_window", "上下文窗口"),
    ("model_auto_compact_token_limit", "自动压缩线"),
    ("tool_output_token_limit", "工具输出上限"),
    ("model_reasoning_effort", "推理强度"),
    ("personality", "说话风格"),
];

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
    /// `SYNCED_SETTINGS` 里远端已设置的项。
    pub config_settings: BTreeMap<String, String>,
    pub defined_providers: BTreeSet<String>,
    pub provider_base_urls: HashMap<String, String>,
    pub listening_ports: HashSet<u16>,
    pub remote_models: BTreeSet<String>,
    pub remote_models_error: Option<String>,
}

fn parse_toml_string_assignment(line: &str) -> Option<(&str, String)> {
    let (key, _) = line.split_once('=')?;
    let key = key.trim();
    let table = toml::from_str::<toml::Table>(line).ok()?;
    let value = table.get(key)?;
    Some((key, setting_text(value)))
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

/// 网关 URL 的查询、片段或自定义路径可能含凭据，自动同步仅接受标准入口。
fn safe_loopback_port(url: &str) -> Option<u16> {
    let url = url.trim();
    let (_, rest) = url.split_once("://")?;
    if let Some((_, path)) = rest.split_once('/')
        && !matches!(path, "" | "v1" | "v1/")
    {
        return None;
    }
    extract_localhost_port_from_url(url)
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
    let mut cfg_section = String::new();
    let mut active_profile = String::new();
    let mut root_base_url = String::new();
    let mut profile_overrides: HashMap<String, HashMap<String, String>> = HashMap::new();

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
                cfg_section.clear();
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
                let uncommented = line.split('#').next().unwrap_or(line).trim();
                if uncommented.starts_with('[') && uncommented.ends_with(']') {
                    cfg_section = uncommented[1..uncommented.len() - 1].trim().to_string();
                    if let Some(provider_name) = cfg_section
                        .strip_prefix("model_providers.")
                        .map(|s| s.trim().trim_matches(['"', '\'']).to_string())
                        .filter(|s| !s.is_empty())
                    {
                        parsed.defined_providers.insert(provider_name);
                    }
                    continue;
                }
                if let Some((key, value)) = parse_toml_string_assignment(line) {
                    if cfg_section.is_empty() {
                        match key {
                            "model" if parsed.config_model.is_empty() => {
                                parsed.config_model = value
                            }
                            "model_provider" if parsed.config_provider.is_empty() => {
                                parsed.config_provider = value
                            }
                            "base_url" => root_base_url = value,
                            "model_catalog_json" if parsed.config_catalog_json.is_empty() => {
                                parsed.config_catalog_json = value
                            }
                            "profile" if active_profile.is_empty() => active_profile = value,
                            _ if SYNCED_SETTINGS.iter().any(|(name, _)| *name == key) => {
                                parsed.config_settings.insert(key.to_string(), value);
                            }
                            _ => {}
                        }
                    } else if let Some(provider_name) = cfg_section
                        .strip_prefix("model_providers.")
                        .map(|s| s.trim().trim_matches(['"', '\'']).to_string())
                        .filter(|s| !s.is_empty())
                    {
                        if key == "base_url" {
                            parsed.provider_base_urls.entry(provider_name).or_insert(value);
                        }
                    } else if let Some(profile_name) = cfg_section
                        .strip_prefix("profiles.")
                        .map(|s| s.trim().trim_matches(['"', '\'']).to_string())
                        .filter(|s| !s.is_empty())
                    {
                        profile_overrides
                            .entry(profile_name)
                            .or_default()
                            .insert(key.to_string(), value);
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

    if !active_profile.is_empty()
        && let Some(profile_map) = profile_overrides.get(&active_profile)
    {
        if let Some(model) = profile_map.get("model") {
            parsed.config_model = model.clone();
        }
        if let Some(provider) = profile_map.get("model_provider") {
            parsed.config_provider = provider.clone();
        }
        if let Some(catalog) = profile_map.get("model_catalog_json") {
            parsed.config_catalog_json = catalog.clone();
        }
        for (key, _) in SYNCED_SETTINGS {
            if let Some(value) = profile_map.get(key) {
                parsed.config_settings.insert(key.to_string(), value.clone());
            }
        }
    }

    // 未选中的供应商可能属于另一套网关，不能按它的端口启动转发。
    parsed.config_base_url = parsed.provider_base_urls.get(&parsed.config_provider).cloned()
        .or_else(|| profile_overrides.get(&active_profile)?.get("base_url").cloned())
        .unwrap_or(root_base_url);

    parsed
}

#[derive(Debug, Clone, Default)]
struct LocalLoopbackProvider {
    name: Option<String>,
    base_url: String,
    wire_api: Option<String>,
    requires_openai_auth: Option<bool>,
    remote_compaction: Option<String>,
}

#[derive(Debug, Default)]
struct LocalModelSummary {
    /// `SYNCED_SETTINGS` 里本机已设置的项；读不到本机配置时为 None，不参与比对。
    settings: Option<BTreeMap<&'static str, toml::Value>>,
    model: String,
    provider: String,
    base_url: String,
    /// 本机活动供应商指向本地回环代理（127.0.0.1 / localhost / ::1）时的非凭据结构定义。
    loopback_provider: Option<LocalLoopbackProvider>,
    catalog_path: Option<PathBuf>,
    catalog_models: BTreeSet<String>,
}

fn read_local_model_summary(codex_home: &Path) -> LocalModelSummary {
    checked_local_model_summary(codex_home).unwrap_or_default()
}

fn checked_model_profile<'a>(root: &'a toml::Table, source: &str) -> Result<Option<&'a toml::Table>> {
    let profile = root.get("profile").and_then(toml::Value::as_str)
        .and_then(|name| root.get("profiles")?.get(name))
        .and_then(toml::Value::as_table);
    if root.contains_key("profile") && profile.is_none() {
        bail!("无法解析{source}活动 profile，未同步远端");
    }
    for key in ["model", "model_provider", "model_catalog_json"].into_iter()
        .chain(SYNCED_SETTINGS.map(|(key, _)| key))
    {
        let Some(value) = profile.and_then(|p| p.get(key)).or_else(|| root.get(key)) else { continue };
        if matches!(key, "model_context_window" | "model_auto_compact_token_limit" | "tool_output_token_limit") {
            if value.as_integer().is_none() {
                bail!("{source} {key} 不是整数，未同步远端");
            }
        } else if value.as_str().is_none() {
            bail!("{source} {key} 不是字符串，未同步远端");
        }
    }
    Ok(profile)
}

fn checked_local_model_summary(codex_home: &Path) -> Result<LocalModelSummary> {
    let config_path = codex_home.join("config.toml");
    let contents = fs::read_to_string(&config_path).context("无法读取本机 config.toml，未同步远端")?;
    let parsed = contents.parse::<toml::Value>().map_err(|_| anyhow::anyhow!("本机配置不是有效 TOML，未同步远端"))?;
    let mut summary = LocalModelSummary::default();
    if let Some(root) = parsed.as_table() {
        let active_profile = checked_model_profile(root, "本机")?;
        let effective = |key: &str| active_profile.and_then(|p| p.get(key)).or_else(|| root.get(key));
        summary.model = effective("model").and_then(toml::Value::as_str).unwrap_or_default().trim().to_string();
        summary.provider = effective("model_provider").and_then(toml::Value::as_str).unwrap_or_default().trim().to_string();
        summary.settings = Some(SYNCED_SETTINGS.into_iter()
            .filter_map(|(key, _)| Some((key, effective(key)?.clone())))
            .collect());

        let provider_table = (!summary.provider.is_empty())
            .then(|| {
                root.get("model_providers")
                    .and_then(toml::Value::as_table)
                    .and_then(|providers| providers.get(&summary.provider))
                    .and_then(toml::Value::as_table)
            })
            .flatten();
        if let Some(url) = provider_table
            .and_then(|provider| provider.get("base_url"))
            .and_then(toml::Value::as_str)
            .or_else(|| effective("base_url").and_then(toml::Value::as_str))
        {
            summary.base_url = url.trim().to_string();
        }
        if let Some(provider) = provider_table
            && let Some(url) = provider.get("base_url").and_then(toml::Value::as_str)
            && safe_loopback_port(url).is_some()
        {
            // 只允许已知的枚举值，不能把扩展字段或任意字符串随配置转发。
            let remote_compaction = provider.get("capabilities")
                .and_then(|caps| caps.get("remote_compaction"))
                .and_then(toml::Value::as_str)
                .filter(|v| matches!(*v, "v1" | "v2"))
                .map(str::to_owned);
            summary.loopback_provider = Some(LocalLoopbackProvider {
                name: provider
                    .get("name")
                    .and_then(toml::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                base_url: url.trim().to_string(),
                wire_api: provider
                    .get("wire_api")
                    .and_then(toml::Value::as_str)
                    .map(str::trim)
                    .filter(|s| matches!(*s, "responses" | "chat"))
                    .map(str::to_string),
                requires_openai_auth: provider
                    .get("requires_openai_auth")
                    .and_then(toml::Value::as_bool),
                remote_compaction,
            });
        }

        if let Some(cat_path) = active_profile
            .and_then(|p| p.get("model_catalog_json"))
            .or_else(|| root.get("model_catalog_json"))
            .and_then(toml::Value::as_str)
        {
            let expanded = if let Some(rest) = cat_path.strip_prefix("~/") {
                crate::user_dirs::BaseDirs::new()
                    .map(|dirs| dirs.home_dir().join(rest))
                    .unwrap_or_else(|| PathBuf::from(cat_path))
            } else {
                PathBuf::from(cat_path)
            };
            let raw = fs::read_to_string(&expanded).context("无法读取本机模型目录，未同步远端")?;
            let val = serde_json::from_str::<Value>(&raw).context("无法解析本机模型目录，未同步远端")?;
            summary.catalog_path = Some(expanded);
            let items = val.get("models").and_then(Value::as_array)
                .or_else(|| val.as_array()).context("本机模型目录缺少模型列表，未同步远端")?;
            for item in items {
                if let Some(slug) = item.as_str().or_else(|| {
                    item.get("slug").or_else(|| item.get("id")).or_else(|| item.get("name"))
                        .or_else(|| item.get("model")).and_then(Value::as_str)
                }) {
                    summary.catalog_models.insert(slug.to_string());
                }
            }
            if summary.catalog_models.is_empty() {
                bail!("本机模型目录没有可用模型，未同步远端");
            }
        }
    }
    Ok(summary)
}

#[derive(Debug, Clone)]
struct LocalLaunchAgent {
    label: String,
    port: u16,
    loaded: bool,
    plist_path: PathBuf,
}

struct LocalTunnelInfo {
    remote_forwards: Vec<String>,
    launch_agents: Vec<LocalLaunchAgent>,
}

/// 从 macOS LaunchAgent `.plist` 的 XML 内容里提取真实的 `<key>Label</key><string>...</string>`。
fn parse_plist_label(contents: &str) -> Option<String> {
    let key_idx = contents.find("<key>Label</key>")?;
    let after_key = &contents[key_idx + "<key>Label</key>".len()..];
    let str_start = after_key.find("<string>")? + "<string>".len();
    let after_start = &after_key[str_start..];
    let str_end = after_start.find("</string>")?;
    let label = after_start[..str_end].trim();
    if !label.is_empty()
        && label
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        Some(label.to_string())
    } else {
        None
    }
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
                let label = fs::read_to_string(&path)
                    .ok()
                    .and_then(|raw| parse_plist_label(&raw))
                    .unwrap_or_else(|| name.trim_end_matches(".plist").to_string());
                let loaded = is_launch_agent_loaded(&label);
                launch_agents.push(LocalLaunchAgent {
                    label,
                    port,
                    loaded,
                    plist_path: path,
                });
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

fn shell_quote_if_needed(value: &str) -> String {
    if !value.is_empty()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'~' | b':' | b'-' | b'@'))
    {
        value.to_string()
    } else {
        server_panel::shell_quote(value)
    }
}

fn abbreviate_home_path(path: &Path) -> String {
    if let Some(home) = crate::user_dirs::BaseDirs::new().map(|d| d.home_dir().to_path_buf())
        && let Ok(rest) = path.strip_prefix(&home)
    {
        return format!("~/{}", rest.to_string_lossy().replace('\\', "/"));
    }
    path.to_string_lossy().into_owned()
}

fn launchctl_fix_hint(agent: &LocalLaunchAgent) -> String {
    if agent.loaded {
        format!("launchctl kickstart -k \"gui/$(id -u)/{}\"", agent.label)
    } else {
        format!(
            "launchctl bootstrap \"gui/$(id -u)\" {} && launchctl kickstart -k \"gui/$(id -u)/{}\"",
            shell_quote_if_needed(&abbreviate_home_path(&agent.plist_path)),
            agent.label
        )
    }
}

fn reverse_tunnel_hint(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    remote_port: u16,
    local_port: u16,
) -> String {
    let target = server_panel::resolve_ssh_target(conn, aliases);
    let mut cmd = format!(
        "ssh -fN -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -R 127.0.0.1:{remote_port}:127.0.0.1:{local_port}"
    );
    if let Some(port) = target.port {
        cmd.push_str(&format!(" -p {port}"));
    }
    if let Some(identity) = &target.identity {
        cmd.push_str(&format!(" -i {}", shell_quote_if_needed(identity)));
    }
    cmd.push(' ');
    cmd.push_str(&shell_quote_if_needed(&target.host));
    cmd
}

fn scp_upload_hint(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    local_path: &Path,
    remote_path: &str,
) -> String {
    let target = server_panel::resolve_ssh_target(conn, aliases);
    let mut cmd = String::from("scp");
    if let Some(port) = target.port {
        cmd.push_str(&format!(" -P {port}"));
    }
    if let Some(identity) = &target.identity {
        cmd.push_str(&format!(" -i {}", shell_quote_if_needed(identity)));
    }
    let local_display = abbreviate_home_path(local_path);
    cmd.push(' ');
    cmd.push_str(&shell_quote_if_needed(&local_display));
    cmd.push(' ');
    cmd.push_str(&format!(
        "{}:{}",
        shell_quote_if_needed(&target.host),
        shell_quote_if_needed(remote_path)
    ));
    cmd
}

/// 四步分层诊断（严格只读）：SSH 认证 → 远端 Codex 版本与服务 → 代理隧道与网关 → 模型目录一致性。
pub fn diagnose_merged_host(
    merged: &MergedConnection,
    ssh_entries: &[SshConfigEntry],
    local_codex_version: Option<&str>,
    codex_home: &Path,
) -> HostDiagnostics {
    diagnose_merged_host_with_live(
        merged,
        ssh_entries,
        local_codex_version,
        codex_home,
        &LiveModelContext::default(),
    )
}

pub fn diagnose_merged_host_with_live(
    merged: &MergedConnection,
    ssh_entries: &[SshConfigEntry],
    local_codex_version: Option<&str>,
    codex_home: &Path,
    live: &LiveModelContext,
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
                        fix_action: None,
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
        let (summary, fix_label, fix_command, fix_action) = if run.timed_out {
            (
                "连接超时，网络不可达或主机未开机".to_string(),
                Some("复制握手排查命令".to_string()),
                Some(format!("{} -vvv", server_panel::ssh_preview(&merged.connection, &aliases))),
                None,
            )
        } else if lower.contains("host key verification failed")
            || lower.contains("remote host identification has changed")
        {
            (
                "主机指纹已变更或尚未信任（常见于重装镜像或首次连接）".to_string(),
                Some("复制清理旧指纹命令".to_string()),
                Some(ssh_keygen_remove_hint(merged)),
                Some("ssh_host_key".to_string()),
            )
        } else if lower.contains("permission denied")
            || lower.contains("authentication failed")
            || lower.contains("password")
        {
            (
                "免密认证失败，服务器要求密码或公钥未部署".to_string(),
                Some("复制部署公钥命令".to_string()),
                Some(ssh_copy_id_hint(merged)),
                None,
            )
        } else if lower.contains("connection refused") {
            (
                "端口被拒绝（实例可能已关机或端口变化）".to_string(),
                Some("复制详细诊断命令".to_string()),
                Some(format!("{} -v", server_panel::ssh_preview(&merged.connection, &aliases))),
                None,
            )
        } else {
            (
                "SSH 连接失败".to_string(),
                Some("复制详细诊断命令".to_string()),
                Some(format!("{} -v", server_panel::ssh_preview(&merged.connection, &aliases))),
                None,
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
                    fix_action,
                },
                skipped_step("codex", "远端 Codex 服务与版本", "先打通 SSH 后再检查远端 Codex"),
                local_only_tunnel_step(&local_tunnel),
                skipped_step("models", "模型目录一致性", "先打通 SSH 后再比对模型目录"),
            ],
        };
    }

    let stdout = String::from_utf8_lossy(&run.stdout);
    let diag = parse_remote_diagnosis(&stdout);
    let local_models = read_local_model_summary(codex_home);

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
        fix_action: None,
    };

    // Step 2: Remote Codex binary & version parity
    let step_codex = build_codex_step(&diag, local_codex_version);

    // Step 3: Tunnel & Gateway
    let step_tunnel = build_tunnel_step(&diag, &local_tunnel, &local_models, &merged.connection, &aliases);

    // Step 4: Model catalog parity (优先比对 Codex 实时 model/list，再校对磁盘目录防止重启漂移)
    let step_models = with_settings_diff(
        build_models_step(&diag, &local_models, live, &merged.connection, &aliases),
        &diag,
        &local_models,
    );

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
        fix_action: None,
    }
}

fn local_only_tunnel_step(local: &LocalTunnelInfo) -> DiagnosticStep {
    if !local.launch_agents.is_empty() {
        let alive = local.launch_agents.iter().filter(|a| a.loaded).count();
        let detail = local
            .launch_agents
            .iter()
            .map(|agent| {
                format!(
                    "{} (端口 {}：{})",
                    agent.label,
                    agent.port,
                    if agent.loaded { "本机守护已加载" } else { "本机守护未运行" }
                )
            })
            .collect::<Vec<_>>()
            .join("；");
        let stopped = local.launch_agents.iter().find(|a| !a.loaded);
        let fix_command = stopped.map(launchctl_fix_hint);
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: if alive > 0 { "warn".into() } else { "error".into() },
            summary: format!("检测到 {} 个本机隧道守护，但远端未连通", local.launch_agents.len()),
            detail,
            fix_label: fix_command.as_ref().map(|_| "复制启动隧道守护命令".into()),
            fix_command,
            fix_action: stopped.map(|_| "tunnel_restart".into()),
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
            fix_action: None,
        };
    }
    skipped_step("tunnel", "反向代理隧道与模型网关", "SSH 未连通，暂无法探测远端代理状态")
}

fn build_codex_step(diag: &ParsedRemoteDiagnosis, local_version: Option<&str>) -> DiagnosticStep {
    if diag.codex_bin.is_empty() {
        let install_cmd = match local_version {
            Some(local) => format!("npm i -g @openai/codex@{local}"),
            None => "npm i -g @openai/codex".to_string(),
        };
        return DiagnosticStep {
            id: "codex".into(),
            title: "远端 Codex 服务与版本".into(),
            status: "error".into(),
            summary: "远端未找到 codex 可执行文件".into(),
            detail: "已检查 PATH、~/.local/bin、~/.npm-global/bin 与 nvm 目录，均未发现 codex。".into(),
            fix_label: Some("复制远端安装命令".into()),
            fix_command: Some(install_cmd),
            fix_action: Some("codex_install".into()),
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
                fix_action: None,
            },
            Some(_) => DiagnosticStep {
                id: "codex".into(),
                title: "远端 Codex 服务与版本".into(),
                status: "warn".into(),
                summary: format!("版本不一致（远端 {remote}，本机 {local}）"),
                detail: format!("路径：{}，版本差异可能导致会话协议或模型能力不同步。", diag.codex_bin),
                fix_label: Some("复制对齐版本命令".into()),
                fix_command: Some(format!("npm i -g @openai/codex@{local}")),
                fix_action: Some("codex_align".into()),
            },
            None => DiagnosticStep {
                id: "codex".into(),
                title: "远端 Codex 服务与版本".into(),
                status: "ok".into(),
                summary: format!("已安装（{}）", diag.codex_version_raw),
                detail: format!("路径：{}，{proc_note}", diag.codex_bin),
                fix_label: None,
                fix_command: None,
                fix_action: None,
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
            fix_action: None,
        },
    }
}

fn gateway_conflicts(diag: &ParsedRemoteDiagnosis, local: &LocalModelSummary) -> bool {
    !diag.config_provider.is_empty() && !local.provider.is_empty() && diag.config_provider != local.provider
}

/// 只为缺少入口的主机推断端口。若远端已有同名定义，保留其自定义端口。
fn pending_gateway_port(diag: &ParsedRemoteDiagnosis, local: &LocalModelSummary) -> Option<u16> {
    if diag.remote_gateway_marker || !diag.config_base_url.is_empty()
        || gateway_conflicts(diag, local)
    {
        return None;
    }
    let gateway = local.loopback_provider.as_ref()?;
    if diag.defined_providers.contains(&local.provider) {
        return extract_localhost_port_from_url(diag.provider_base_urls.get(&local.provider)?);
    }
    safe_loopback_port(&gateway.base_url)
}

fn build_tunnel_step(
    diag: &ParsedRemoteDiagnosis,
    local: &LocalTunnelInfo,
    local_models: &LocalModelSummary,
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
) -> DiagnosticStep {
    if let Some(proxy_port) = extract_localhost_port_from_url(&diag.config_base_url) {
        let listening = diag.listening_ports.contains(&proxy_port);
        if listening {
            let alias = conn.alias.as_deref().unwrap_or_default();
            let mode = if diag.remote_gateway_marker {
                "远端自带本地网关已就绪"
            } else if local.launch_agents.iter().any(|a| a.port == proxy_port && a.loaded) {
                "本机反向隧道守护已连通"
            } else if has_managed_tunnel(alias, proxy_port) {
                "codex-max 反向隧道守护已连通"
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
                detail: format!("远端网关端口 {proxy_port} 处于 LISTEN 状态。"),
                fix_label: None,
                fix_command: None,
                fix_action: None,
            };
        }
        if diag.remote_gateway_marker {
            let inspect_cmd = format!(
                "{} 'ss -tlnp 2>/dev/null | grep :{proxy_port} || netstat -tlnp 2>/dev/null | grep :{proxy_port}'",
                server_panel::ssh_preview(conn, aliases)
            );
            return DiagnosticStep {
                id: "tunnel".into(),
                title: "反向代理隧道与模型网关".into(),
                status: "error".into(),
                summary: format!("远端代理端口 {proxy_port} 未监听（聊天会失败）"),
                detail: "该主机自带网关，请检查远端网关进程是否已退出。".into(),
                fix_label: Some("复制排查远端端口命令".into()),
                fix_command: Some(inspect_cmd),
                fix_action: None,
            };
        }
        if gateway_conflicts(diag, local_models) {
            return skipped_step("tunnel", "反向代理隧道与模型网关", "远端与本机使用不同的供应商，请手动检查远端网关端口");
        }
        let matching_agent = local.launch_agents.iter().find(|a| a.port == proxy_port);
        let (fix_label, fix_command) = if let Some(agent) = matching_agent {
            ("复制重启隧道守护命令".to_string(), launchctl_fix_hint(agent))
        } else {
            let local_port = extract_localhost_port_from_url(&local_models.base_url).unwrap_or(proxy_port);
            (
                "复制启动反向隧道命令".to_string(),
                reverse_tunnel_hint(conn, aliases, proxy_port, local_port),
            )
        };
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: "error".into(),
            summary: format!("远端代理端口 {proxy_port} 未监听（聊天会失败）"),
            detail: format!(
                "未检测到端口 {proxy_port} 监听。请检查本机反向隧道或代理网关是否已启动。"
            ),
            fix_label: Some(fix_label),
            fix_command: Some(fix_command),
            fix_action: Some("tunnel_restart".into()),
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
            fix_action: None,
        };
    }

    if !diag.config_base_url.is_empty() {
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: "ok".into(),
            summary: "直连远端模型接口".into(),
            detail: "远端已配置独立入口，无需本机反向隧道。".into(),
            fix_label: None,
            fix_command: None,
            fix_action: None,
        };
    }

    if let Some(port) = pending_gateway_port(diag, local_models) {
        let listening = diag.listening_ports.contains(&port);
        let local_port = safe_loopback_port(&local_models.base_url).unwrap_or(port);
        let agent = local.launch_agents.iter().find(|a| a.port == port);
        let (label, command) = if let Some(agent) = agent {
            ("复制重启隧道守护命令", launchctl_fix_hint(agent))
        } else {
            ("复制启动反向隧道命令", reverse_tunnel_hint(conn, aliases, port, local_port))
        };
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: if listening { "ok".into() } else { "warn".into() },
            summary: if listening {
                format!("远端回环端口 {port} 已监听")
            } else {
                format!("未建立本机网关反向隧道（端口 {port} 未监听）")
            },
            detail: format!("远端尚未选择网关。请确认远端端口 {port} 转发到本机端口 {local_port}，再同步供应商配置。"),
            fix_label: (!listening).then(|| label.into()),
            fix_command: (!listening).then_some(command),
            fix_action: (!listening).then(|| "tunnel_restart".into()),
        };
    }

    if !local.launch_agents.is_empty() && diag.config_provider.is_empty() {
        let alive = local.launch_agents.iter().filter(|a| a.loaded).count();
        let stopped = (alive == 0).then(|| local.launch_agents.first()).flatten();
        let fix_command = stopped.map(launchctl_fix_hint);
        return DiagnosticStep {
            id: "tunnel".into(),
            title: "反向代理隧道与模型网关".into(),
            status: if alive > 0 { "ok".into() } else { "warn".into() },
            summary: format!("本机隧道守护 {alive}/{} 运行中", local.launch_agents.len()),
            detail: "远端 config.toml 未指定自定义 base_url，当前按默认入口或隧道运行。".into(),
            fix_label: fix_command.as_ref().map(|_| "复制启动隧道守护命令".into()),
            fix_command,
            fix_action: stopped.map(|_| "tunnel_restart".into()),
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
        fix_action: None,
    }
}

fn remote_catalog_target_path(diag: &ParsedRemoteDiagnosis, local_catalog: &Path) -> String {
    if !diag.config_catalog_json.trim().is_empty() {
        return diag.config_catalog_json.trim().to_string();
    }
    let file_name = local_catalog
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty() && !n.contains(['/', '\\', '\n', '\r']))
        .unwrap_or("models.json");
    let remote_home = diag.codex_home.trim();
    if remote_home.is_empty() {
        format!("~/.codex/{file_name}")
    } else {
        format!("{}/{file_name}", remote_home.trim_end_matches('/'))
    }
}

fn format_model_diff_notes(
    expected: &BTreeSet<String>,
    actual: &BTreeSet<String>,
) -> Vec<String> {
    let missing: Vec<&String> = expected.difference(actual).collect();
    let extra: Vec<&String> = actual.difference(expected).collect();
    let mut notes = Vec::new();
    if !missing.is_empty() {
        let sample = missing
            .iter()
            .take(4)
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        notes.push(format!("远端缺少 {} 个（如 {sample}）", missing.len()));
    }
    if !extra.is_empty() {
        let sample = extra
            .iter()
            .take(4)
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        notes.push(format!("远端多出 {} 个（如 {sample}）", extra.len()));
    }
    notes
}

fn live_model_sets(models: &[LiveModelInfo]) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut all = BTreeSet::new();
    let mut visible = BTreeSet::new();
    for m in models {
        let id = if !m.id.trim().is_empty() {
            m.id.trim()
        } else {
            m.model.trim()
        };
        if id.is_empty() {
            continue;
        }
        all.insert(id.to_string());
        if !m.hidden {
            visible.insert(id.to_string());
        }
    }
    (all, visible)
}

fn build_models_step(
    diag: &ParsedRemoteDiagnosis,
    local: &LocalModelSummary,
    live: &LiveModelContext,
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
) -> DiagnosticStep {
    with_provider_diff(build_models_step_inner(diag, local, live, conn, aliases), diag, local)
}

fn build_models_step_inner(
    diag: &ParsedRemoteDiagnosis,
    local: &LocalModelSummary,
    live: &LiveModelContext,
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
) -> DiagnosticStep {
    let ssh_cmd = server_panel::ssh_preview(conn, aliases);
    let reload_cmd = format!(
        "{ssh_cmd} 'export PATH=\"$HOME/.local/bin:/usr/local/bin:$PATH\"; codex app-server daemon restart'"
    );
    let sync_hint = if let Some(local_path) = &local.catalog_path {
        let remote_path = remote_catalog_target_path(diag, local_path);
        (
            "复制同步模型目录命令".to_string(),
            scp_upload_hint(conn, aliases, local_path, &remote_path),
        )
    } else {
        ("复制重载远端服务命令".to_string(), reload_cmd.clone())
    };

    // 1. 若拿到了本机和远端 Codex 正在运行的实时 model/list，直接以实时集合为准（磁盘一致但常驻进程旧也不能算绿）。
    if let (Some(live_local), Some(live_remote)) = (&live.local_models, &live.remote_models)
        && !live_local.is_empty()
    {
        let (local_all, local_vis) = live_model_sets(live_local);
        let (remote_all, remote_vis) = live_model_sets(live_remote);
        let disk_matches = diag.remote_models_error.is_none() && diag.remote_models == local_all;

        if local_all != remote_all || local_vis != remote_vis {
            let mut notes = format_model_diff_notes(&local_all, &remote_all);
            if notes.is_empty() && local_vis != remote_vis {
                notes.push(format!(
                    "可见模型数量不同（本机可见 {} 个，远端可见 {} 个）",
                    local_vis.len(),
                    remote_vis.len()
                ));
            }
            if disk_matches {
                return DiagnosticStep {
                    id: "models".into(),
                    title: "模型目录一致性".into(),
                    status: "warn".into(),
                    summary: format!(
                        "远端运行中模型列表未更新（本机 {} 个，远端常驻服务 {} 个）",
                        local_all.len(),
                        remote_all.len()
                    ),
                    detail: format!(
                        "远端磁盘目录已与本机一致，但运行中的 Codex 服务仍缓存旧列表：{}。点击「一键修复」将重载远端服务并刷新菜单。",
                        notes.join("；")
                    ),
                    fix_label: Some("复制重载远端服务命令".into()),
                    fix_command: Some(reload_cmd),
                    fix_action: Some("models_sync".into()),
                };
            }
            return DiagnosticStep {
                id: "models".into(),
                title: "模型目录一致性".into(),
                status: "warn".into(),
                summary: format!(
                    "模型目录存在差异（本机 {} 个，远端 {} 个）",
                    local_all.len(),
                    remote_all.len()
                ),
                detail: notes.join("；"),
                fix_label: Some(sync_hint.0),
                fix_command: Some(sync_hint.1),
                fix_action: Some("models_sync".into()),
            };
        }

        if !disk_matches {
            let disk_notes = if let Some(err) = &diag.remote_models_error {
                format!("远端磁盘目录解析失败：{err}")
            } else {
                let parts = format_model_diff_notes(&local_all, &diag.remote_models);
                format!("远端磁盘目录尚未同步（{}），重启后会漂移", parts.join("；"))
            };
            return DiagnosticStep {
                id: "models".into(),
                title: "模型目录一致性".into(),
                status: "warn".into(),
                summary: format!(
                    "远端磁盘目录与当前本机列表不一致（本机 {} 个，磁盘 {} 个）",
                    local_all.len(),
                    diag.remote_models.len()
                ),
                detail: disk_notes,
                fix_label: Some(sync_hint.0),
                fix_command: Some(sync_hint.1),
                fix_action: Some("models_sync".into()),
            };
        }

        return DiagnosticStep {
            id: "models".into(),
            title: "模型目录一致性".into(),
            status: "ok".into(),
            summary: format!(
                "本机与远端共 {} 个模型完全一致（已校验运行中列表）",
                local_all.len()
            ),
            detail: format!(
                "默认模型：本机 {} / 远端 {}",
                non_empty_or(&local.model, "默认"),
                non_empty_or(&diag.config_model, "默认")
            ),
            fix_label: None,
            fix_command: None,
            fix_action: None,
        };
    }

    // 2. 未连接远端实时服务时，退回到以本机实时列表（或本机磁盘目录）比对远端磁盘目录。
    let effective_local: BTreeSet<String> = match &live.local_models {
        Some(rows) if !rows.is_empty() => live_model_sets(rows).0,
        _ => local.catalog_models.clone(),
    };

    if let Some(err) = &diag.remote_models_error {
        let (fix_label, fix_command) = if !effective_local.is_empty() {
            (Some(sync_hint.0), Some(sync_hint.1))
        } else {
            (None, None)
        };
        return DiagnosticStep {
            id: "models".into(),
            title: "模型目录一致性".into(),
            status: "warn".into(),
            summary: "远端模型目录文件解析失败".into(),
            detail: format!("{}：{err}", diag.config_catalog_json),
            fix_label,
            fix_command,
            fix_action: Some("models_sync".into()),
        };
    }
    if !effective_local.is_empty() || !diag.remote_models.is_empty() {
        let notes = format_model_diff_notes(&effective_local, &diag.remote_models);
        if notes.is_empty() {
            return DiagnosticStep {
                id: "models".into(),
                title: "模型目录一致性".into(),
                status: "ok".into(),
                summary: format!("本机与远端共 {} 个模型完全一致", effective_local.len()),
                detail: format!(
                    "默认模型：本机 {} / 远端 {}",
                    non_empty_or(&local.model, "默认"),
                    non_empty_or(&diag.config_model, "默认")
                ),
                fix_label: None,
                fix_command: None,
                fix_action: None,
            };
        }
        let (fix_label, fix_command) = if !effective_local.is_empty() {
            (Some(sync_hint.0), Some(sync_hint.1))
        } else {
            (None, None)
        };
        return DiagnosticStep {
            id: "models".into(),
            title: "模型目录一致性".into(),
            status: "warn".into(),
            summary: format!(
                "模型目录存在差异（本机 {} 个，远端 {} 个）",
                effective_local.len(),
                diag.remote_models.len()
            ),
            detail: notes.join("；"),
            fix_label,
            fix_command,
            fix_action: Some("models_sync".into()),
        };
    }

    let provider_match = local.provider.is_empty() || local.provider == diag.config_provider
        || (local.provider == "openai" && diag.config_provider.is_empty());
    let model_match = local.model == diag.config_model;
    if provider_match && model_match {
        return DiagnosticStep {
            id: "models".into(),
            title: "模型目录一致性".into(),
            status: "ok".into(),
            summary: "默认供应商与模型配置一致".into(),
            detail: format!(
                "本机：{} / {}；远端：{} / {}",
                non_empty_or(&local.provider, "官方默认"),
                non_empty_or(&local.model, "默认模型"),
                non_empty_or(&diag.config_provider, "官方默认"),
                non_empty_or(&diag.config_model, "默认模型")
            ),
            fix_label: None,
            fix_command: None,
            fix_action: None,
        };
    }

    DiagnosticStep {
        id: "models".into(),
        title: "模型目录一致性".into(),
        status: "warn".into(),
        summary: "本机与远端默认配置不同".into(),
        detail: format!(
            "本机：{} / {}；远端：{} / {}",
            non_empty_or(&local.provider, "官方默认"),
            non_empty_or(&local.model, "默认模型"),
            non_empty_or(&diag.config_provider, "官方默认"),
            non_empty_or(&diag.config_model, "默认模型")
        ),
        fix_label: None,
        fix_command: None,
        fix_action: Some("models_sync".into()),
    }
}

fn setting_text(value: &toml::Value) -> String {
    value.as_str().map_or_else(|| value.to_string(), str::to_string)
}

/// 模型列表一致不代表设置一致：把本机与远端不同的 `SYNCED_SETTINGS` 并进模型这一步，由同一个修复动作对齐。
fn with_settings_diff(
    mut step: DiagnosticStep,
    diag: &ParsedRemoteDiagnosis,
    local: &LocalModelSummary,
) -> DiagnosticStep {
    let Some(settings) = &local.settings else { return step };
    let diffs: Vec<String> = SYNCED_SETTINGS
        .iter()
        .filter_map(|(key, label)| {
            let local = settings.get(key).map(setting_text);
            let remote = diag.config_settings.get(*key);
            (local.as_ref() != remote).then(|| {
                format!(
                    "{label}：本机 {} / 远端 {}",
                    local.as_deref().unwrap_or("未设置"),
                    remote.map_or("未设置", String::as_str)
                )
            })
        })
        .collect();
    if diffs.is_empty() {
        return step;
    }
    if step.status == "ok" {
        step.status = "warn".into();
        step.summary = format!("模型一致，但有 {} 项设置与本机不同", diffs.len());
        step.detail = diffs.join("；");
        step.fix_action = Some("models_sync".into());
    } else {
        step.detail = format!("{}；{}", step.detail, diffs.join("；"));
    }
    step
}

#[derive(Debug, PartialEq)]
enum ProviderPlan {
    Keep,
    Select,
    Add,
    Manual,
}

/// 诊断与写入用同一套规则。只补缺失项，不切换已经指定的其他网关。
fn provider_plan(
    local: &LocalModelSummary,
    active: &str,
    defined: bool,
    selected_url: &str,
    target_url: Option<&str>,
    remote_gateway: bool,
) -> ProviderPlan {
    if local.provider.is_empty() || (local.provider == "openai" && active.is_empty() && !defined) {
        return ProviderPlan::Keep;
    }
    if active == local.provider && (defined || local.provider == "openai") {
        if local.loopback_provider.is_some() && target_url.is_none_or(|url| url.trim().is_empty()) {
            return ProviderPlan::Manual;
        }
        return ProviderPlan::Keep;
    }
    if remote_gateway || !selected_url.is_empty() || (!active.is_empty() && active != local.provider)
        || local.loopback_provider.is_none()
    {
        return ProviderPlan::Manual;
    }
    if !defined {
        ProviderPlan::Add
    } else if target_url.and_then(extract_localhost_port_from_url).is_some() {
        ProviderPlan::Select
    } else {
        ProviderPlan::Manual
    }
}

fn with_provider_diff(
    mut step: DiagnosticStep,
    diag: &ParsedRemoteDiagnosis,
    local: &LocalModelSummary,
) -> DiagnosticStep {
    let plan = provider_plan(
        local,
        &diag.config_provider,
        diag.defined_providers.contains(&local.provider),
        &diag.config_base_url,
        diag.provider_base_urls.get(&local.provider).map(String::as_str),
        diag.remote_gateway_marker,
    );
    let note = match plan {
        ProviderPlan::Keep => return step,
        ProviderPlan::Add => format!(
            "远端缺少网关供应商 [model_providers.{}]，可能导致 Codex 报 login-required，无法新建项目",
            local.provider
        ),
        ProviderPlan::Select => format!("远端尚未选择已有的供应商「{}」，将保留远端地址和端口", local.provider),
        ProviderPlan::Manual => format!(
            "请手动核对远端供应商「{}」与本机「{}」的入口和凭据，未自动切换或覆盖远端配置",
            non_empty_or(&diag.config_provider, "默认"), local.provider
        ),
    };
    if step.status == "ok" {
        step.status = "warn".into();
        step.summary = format!("请检查远端模型供应商「{}」", local.provider);
        step.detail = note;
    } else {
        step.detail = format!("{}；{note}", step.detail);
    }
    if plan == ProviderPlan::Manual {
        step.fix_label = None;
        step.fix_command = None;
        step.fix_action = None;
    } else {
        step.fix_action = Some("models_sync".into());
    }
    step
}

fn loopback_provider_tables(lp: &LocalLoopbackProvider) -> (toml::Table, toml_edit::Table) {
    let mut expected = toml::Table::new();
    let mut table = toml_edit::Table::new();
    if let Some(name) = &lp.name {
        expected.insert("name".into(), toml::Value::String(name.clone()));
        table["name"] = toml_edit::value(name.as_str());
    }
    expected.insert("base_url".into(), toml::Value::String(lp.base_url.clone()));
    table["base_url"] = toml_edit::value(lp.base_url.as_str());
    if let Some(wire_api) = &lp.wire_api {
        expected.insert("wire_api".into(), toml::Value::String(wire_api.clone()));
        table["wire_api"] = toml_edit::value(wire_api.as_str());
    }
    if let Some(requires_auth) = lp.requires_openai_auth {
        expected.insert("requires_openai_auth".into(), toml::Value::Boolean(requires_auth));
        table["requires_openai_auth"] = toml_edit::value(requires_auth);
    }
    if let Some(value) = &lp.remote_compaction {
        let mut inline = toml_edit::InlineTable::new();
        inline.insert("remote_compaction", toml_edit::Value::from(value.as_str()));
        let mut caps = toml::Table::new();
        caps.insert("remote_compaction".into(), toml::Value::String(value.clone()));
        expected.insert("capabilities".into(), toml::Value::Table(caps));
        table["capabilities"] = toml_edit::Item::Value(toml_edit::Value::InlineTable(inline));
    }
    (expected, table)
}

/// 一次编辑、一次回读校验。只改顶层字段（及缺失时的非凭据本地回环供应商段），不展开或重写其他表。
#[cfg(test)]
fn edit_model_config(
    contents: &str,
    expected: toml::Table,
    changes: BTreeMap<&str, Option<toml::Value>>,
) -> Result<String> {
    edit_model_config_with_provider(contents, expected, changes, None)
}

fn edit_model_config_with_provider(
    contents: &str,
    mut expected: toml::Table,
    changes: BTreeMap<&str, Option<toml::Value>>,
    add_provider: Option<(&str, &LocalLoopbackProvider)>,
) -> Result<String> {
    let needs_provider = add_provider.is_some_and(|(name, _)| {
        expected
            .get("model_providers")
            .and_then(toml::Value::as_table)
            .and_then(|t| t.get(name))
            .is_none()
    });
    if !needs_provider && changes.iter().all(|(key, value)| expected.get(*key) == value.as_ref()) {
        return Ok(contents.to_string());
    }
    let mut document = contents.parse::<toml_edit::DocumentMut>()
        .map_err(|_| anyhow::anyhow!("远端配置不是有效 TOML，未写入"))?;
    for (key, value) in changes {
        if expected.get(key) == value.as_ref() {
            continue;
        }
        if let Some(value) = value {
            let mut replacement = match &value {
                toml::Value::String(text) => toml_edit::Value::from(text.as_str()),
                toml::Value::Integer(number) => toml_edit::Value::from(*number),
                _ => bail!("本机 {key} 不是字符串或整数，未同步远端"),
            };
            if let Some(old) = document.get(key).and_then(toml_edit::Item::as_value) {
                *replacement.decor_mut() = old.decor().clone();
            }
            document[key] = toml_edit::Item::Value(replacement);
            expected.insert(key.to_string(), value);
        } else {
            document.remove(key);
            expected.remove(key);
        }
    }
    if let Some((provider_name, lp)) = add_provider
        && needs_provider
    {
        let (exp_tbl, edit_tbl) = loopback_provider_tables(lp);
        let providers_item = document.entry("model_providers").or_insert_with(|| {
            let mut t = toml_edit::Table::new();
            t.set_implicit(true);
            toml_edit::Item::Table(t)
        });
        let Some(providers_table) = providers_item.as_table_mut() else {
            bail!("远端 model_providers 不是有效表，未写入");
        };
        providers_table.insert(provider_name, toml_edit::Item::Table(edit_tbl));
        let expected_providers = expected
            .entry("model_providers".to_string())
            .or_insert_with(|| toml::Value::Table(toml::Table::new()));
        let Some(expected_map) = expected_providers.as_table_mut() else {
            bail!("远端 model_providers 不是有效表，未写入");
        };
        expected_map.insert(provider_name.to_string(), toml::Value::Table(exp_tbl));
    }
    let mut result = document.to_string();
    if contents.contains("\r\n") {
        result = result.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    // 再按值校验，任何其他字段发生变化都不写回。
    if toml::from_str::<toml::Table>(&result).ok().as_ref() != Some(&expected) {
        bail!("远端配置回读校验失败，未写入");
    }
    Ok(result)
}

fn first_non_empty_line<'a>(text: &'a str, fallback: &'a str) -> &'a str {
    text.lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or(fallback)
}

/// 通过 SSH stdin 安全写入内容并带超时保护，避免大输出或大输入堵死管道。
fn run_ssh_with_stdin(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    remote_script: &str,
    input: &[u8],
    timeout: Duration,
) -> Result<server_panel::RawRun> {
    let mut command = server_panel::ssh_command(conn, aliases, remote_script);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .context("无法运行 ssh")?;

    let payload = input.to_vec();
    if let Some(mut stdin) = child.stdin.take() {
        std::thread::spawn(move || {
            let _ = stdin.write_all(&payload);
        });
    }

    let (out_tx, out_rx) = std::sync::mpsc::channel();
    if let Some(mut pipe) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = std::io::Read::read_to_end(&mut pipe, &mut buf);
            let _ = out_tx.send(buf);
        });
    }
    let (err_tx, err_rx) = std::sync::mpsc::channel();
    if let Some(mut pipe) = child.stderr.take() {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = std::io::Read::read_to_end(&mut pipe, &mut buf);
            let _ = err_tx.send(buf);
        });
    }

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    loop {
        if child.try_wait()?.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            #[cfg(unix)]
            // SAFETY: 只向当前 process_group(0) 创建的子进程组发 SIGKILL。
            unsafe {
                libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
            timed_out = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let success = if timed_out {
        false
    } else {
        child.wait()?.success()
    };
    let grace = Duration::from_secs(2);
    Ok(server_panel::RawRun {
        success,
        stdout: out_rx.recv_timeout(grace).unwrap_or_default(),
        stderr: err_rx.recv_timeout(grace).unwrap_or_default(),
        timed_out,
    })
}

fn build_codex_repair_script(local_version: Option<&str>) -> Result<String> {
    let ver = match local_version {
        Some(v) => {
            let trimmed = v.trim();
            if crate::codex_cli_version::CodexVersion::parse(trimmed).is_none() {
                bail!("本机 Codex 版本格式无效：{trimmed}");
            }
            trimmed.to_string()
        }
        None => String::new(),
    };
    Ok(format!(
        r#"set -eu
VER='{ver}'
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:$PATH"
for d in "$HOME/.nvm"/versions/node/*/bin "$HOME/.volta/bin" "$HOME/.fnm/current/bin" /opt/homebrew/bin; do
  [ -d "$d" ] && PATH="$PATH:$d"
done
export PATH

find_codex() {{
  c=$(command -v codex 2>/dev/null || true)
  if [ -z "$c" ]; then
    for p in "$HOME/.local/bin/codex" "$HOME/.npm-global/bin/codex" "/usr/local/bin/codex" "$HOME/.nvm"/versions/node/*/bin/codex; do
      if [ -x "$p" ]; then c="$p"; break; fi
    done
  fi
  printf '%s' "$c"
}}

matches_ver() {{
  [ -n "$VER" ] || return 0
  bin="$1"
  [ -x "$bin" ] || return 1
  out=$("$bin" --version 2>/dev/null | head -n 1 || true)
  case " $out " in
    *" $VER "*|*" v$VER "*) return 0 ;;
    *) return 1 ;;
  esac
}}

install_standalone() {{
  [ -n "$VER" ] || return 1
  [ "$(uname -s 2>/dev/null || true)" = "Linux" ] || return 1
  arch=$(uname -m 2>/dev/null || true)
  case "$arch" in
    x86_64|amd64) NPM_PLAT="linux-x64"; TARGET="x86_64-unknown-linux-musl" ;;
    aarch64|arm64) NPM_PLAT="linux-arm64"; TARGET="aarch64-unknown-linux-musl" ;;
    *) return 1 ;;
  esac
  command -v tar >/dev/null 2>&1 || return 1
  NPM_URL="https://registry.npmjs.org/@openai/codex/-/codex-${{VER}}-${{NPM_PLAT}}.tgz"
  GH_URL="https://github.com/openai/codex/releases/download/rust-v${{VER}}/codex-npm-${{NPM_PLAT}}-${{VER}}.tgz"
  TMP_DIR="/tmp/codex-fix-${{VER}}-$$"
  ARCHIVE="$TMP_DIR/codex.tgz"
  rm -rf "$TMP_DIR"
  mkdir -p "$TMP_DIR" || return 1
  dl() {{
    url="$1"
    if command -v curl >/dev/null 2>&1; then
      curl -fL --connect-timeout 15 --max-time 240 --retry 2 --retry-delay 2 -o "$ARCHIVE" "$url" >/dev/null 2>&1
    elif command -v wget >/dev/null 2>&1; then
      wget -q --timeout=20 --tries=2 -O "$ARCHIVE" "$url" >/dev/null 2>&1
    else
      return 1
    fi
  }}
  GOT=0
  if [ -r /etc/network_turbo ]; then
    if ( . /etc/network_turbo >/dev/null 2>&1; dl "$GH_URL" ) && tar -tzf "$ARCHIVE" >/dev/null 2>&1; then
      GOT=1
    fi
  fi
  if [ "$GOT" -eq 0 ]; then
    if dl "$NPM_URL" && tar -tzf "$ARCHIVE" >/dev/null 2>&1; then
      GOT=1
    elif dl "$GH_URL" && tar -tzf "$ARCHIVE" >/dev/null 2>&1; then
      GOT=1
    fi
  fi
  if [ "$GOT" -ne 1 ]; then rm -rf "$TMP_DIR"; return 1; fi
  tar -xzf "$ARCHIVE" -C "$TMP_DIR" || {{ rm -rf "$TMP_DIR"; return 1; }}
  VENDOR="$TMP_DIR/package/vendor/$TARGET"
  if [ ! -x "$VENDOR/bin/codex" ]; then rm -rf "$TMP_DIR"; return 1; fi
  REL_DIR="$HOME/.codex/packages/standalone/releases/${{VER}}-${{TARGET}}"
  STAGE="${{REL_DIR}}.staging.$$"
  rm -rf "$STAGE"
  mkdir -p "$STAGE" "$HOME/.local/bin" || {{ rm -rf "$TMP_DIR" "$STAGE"; return 1; }}
  cp -R "$VENDOR/." "$STAGE/" || {{ rm -rf "$TMP_DIR" "$STAGE"; return 1; }}
  chmod 0755 "$STAGE/bin/codex" || {{ rm -rf "$TMP_DIR" "$STAGE"; return 1; }}
  [ ! -f "$STAGE/codex-path/rg" ] || chmod 0755 "$STAGE/codex-path/rg"
  if [ -e "$REL_DIR" ] || [ -L "$REL_DIR" ]; then
    rm -rf "${{REL_DIR}}.prev"
    mv "$REL_DIR" "${{REL_DIR}}.prev" || {{ rm -rf "$TMP_DIR" "$STAGE"; return 1; }}
  fi
  mv "$STAGE" "$REL_DIR" || {{ rm -rf "$TMP_DIR" "$STAGE"; return 1; }}
  ln -sfn "$REL_DIR" "$HOME/.codex/packages/standalone/current" || true
  ln -sfn "bin/codex" "$REL_DIR/codex" || true
  ln -sfn "$REL_DIR/bin/codex" "$HOME/.local/bin/codex" || {{ rm -rf "$TMP_DIR"; return 1; }}
  rm -rf "$TMP_DIR"
  return 0
}}

install_npm() {{
  command -v npm >/dev/null 2>&1 || return 1
  PKG="@openai/codex"
  [ -n "$VER" ] && PKG="@openai/codex@${{VER}}"
  npm i -g "$PKG"
}}

CUR=$(find_codex)
PREFER_STANDALONE=0
case "$CUR" in
  ""|"$HOME/.local/bin/"*|"$HOME/.codex/"*) PREFER_STANDALONE=1 ;;
esac

DONE=0
if [ "$PREFER_STANDALONE" -eq 1 ] && [ -n "$VER" ]; then
  if install_standalone; then DONE=1; fi
fi
if [ "$DONE" -eq 0 ]; then
  if install_npm; then
    NEW_BIN=$(find_codex)
    if [ -n "$NEW_BIN" ] && matches_ver "$NEW_BIN"; then
      DONE=1
    fi
  fi
fi
if [ "$DONE" -eq 0 ] && [ -n "$VER" ]; then
  if install_standalone; then DONE=1; fi
fi

FINAL=$(find_codex)
if [ -z "$FINAL" ]; then
  echo "安装后仍未找到 codex 可执行文件" >&2
  exit 1
fi
if [ -n "$VER" ] && ! matches_ver "$FINAL"; then
  echo "当前版本为 $("$FINAL" --version 2>/dev/null | head -n 1)，未对齐到 $VER（路径：$FINAL）" >&2
  exit 1
fi
printf 'OK:%s:%s\n' "$FINAL" "$("$FINAL" --version 2>/dev/null | head -n 1)"
"#
    ))
}

fn repair_ssh_host_key(merged: &MergedConnection, aliases: &HashSet<String>) -> Result<()> {
    let home = crate::user_dirs::BaseDirs::new()
        .map(|d| d.home_dir().to_path_buf())
        .ok_or_else(|| anyhow::anyhow!("找不到用户家目录"))?;
    let known_hosts = home.join(".ssh").join("known_hosts");
    if known_hosts.is_file() {
        let _ = server_removal::copy_to_trash(&known_hosts, &server_removal::default_trash_dir());
    }

    let mut targets = Vec::new();
    if !merged.hostname.trim().is_empty() {
        if let Some(p) = merged.port.filter(|p| *p != 22) {
            targets.push(format!("[{}]:{p}", merged.hostname.trim()));
        }
        targets.push(merged.hostname.trim().to_string());
    }
    if let Some(alias) = merged.connection.alias.as_deref().map(str::trim)
        && !alias.is_empty()
        && !targets.iter().any(|t| t == alias)
    {
        targets.push(alias.to_string());
    }

    for entry in &targets {
        if entry.starts_with('-') || entry.chars().any(|c| c.is_whitespace() || c.is_control()) {
            continue;
        }
        let mut cmd = Command::new("ssh-keygen");
        cmd.arg("-R").arg(entry);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let _ = server_panel::run_with_timeout(cmd, Duration::from_secs(10));
    }

    // 兜底清理未哈希行（例如缺少 ssh-keygen 时）
    if known_hosts.is_file()
        && !merged.hostname.trim().is_empty()
        && let Ok(contents) = fs::read_to_string(&known_hosts)
    {
        let (updated, removed) =
            server_removal::remove_known_hosts_host(&contents, merged.hostname.trim(), merged.port);
        if removed > 0 {
            let _ = crate::settings::atomic_write(&known_hosts, updated.as_bytes());
        }
    }

    // 重新握手并按 OpenSSH 标准格式写入新指纹
    let target = server_panel::resolve_ssh_target(&merged.connection, aliases);
    let mut ssh = Command::new("ssh");
    ssh.args([
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "StrictHostKeyChecking=accept-new",
    ]);
    if let Some(port) = target.port {
        ssh.arg("-p").arg(port.to_string());
    }
    if let Some(identity) = &target.identity {
        ssh.arg("-i").arg(identity);
    }
    ssh.arg("--").arg(&target.host).arg("true");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        ssh.creation_flags(0x0800_0000);
    }
    let run = server_panel::run_with_timeout(ssh, Duration::from_secs(15)).context("无法运行 ssh")?;
    if run.timed_out {
        bail!("清理旧指纹后重新连接超时");
    }
    if !run.success {
        let stderr = String::from_utf8_lossy(&run.stderr);
        bail!(
            "旧指纹已清理，但重新连接仍失败：{}",
            first_non_empty_line(&stderr, "ssh 返回非零退出码")
        );
    }
    Ok(())
}

fn repair_remote_codex(
    merged: &MergedConnection,
    aliases: &HashSet<String>,
    local_version: Option<&str>,
) -> Result<()> {
    let script = build_codex_repair_script(local_version)?;
    let cmd = server_panel::ssh_command(&merged.connection, aliases, &script);
    let run = server_panel::run_with_timeout(cmd, CODEX_REPAIR_TIMEOUT).context("无法运行 ssh")?;
    if run.timed_out {
        bail!("远端安装/对齐 Codex 超时（超过 5 分钟），请检查远端网络或代理");
    }
    if !run.success {
        let stderr = String::from_utf8_lossy(&run.stderr);
        let stdout = String::from_utf8_lossy(&run.stdout);
        let err = first_non_empty_line(
            if stderr.trim().is_empty() { &stdout } else { &stderr },
            "远端安装脚本退出异常",
        );
        bail!("对齐远端 Codex 失败：{err}");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn restart_macos_launch_agent(agent: &LocalLaunchAgent) -> Result<()> {
    let uid_out = Command::new("id")
        .arg("-u")
        .output()
        .context("获取当前用户 UID 失败")?;
    let uid = String::from_utf8_lossy(&uid_out.stdout).trim().to_string();
    if uid.is_empty() {
        bail!("无法获取当前用户 UID");
    }
    let domain = format!("gui/{uid}");
    let target = format!("{domain}/{}", agent.label);

    if !is_launch_agent_loaded(&agent.label) {
        #[cfg(target_os = "macos")]
        let _ = Command::new("launchctl")
            .args(["bootstrap", &domain])
            .arg(&agent.plist_path)
            .output();
    }

    #[cfg(target_os = "macos")]
    let kick = Command::new("launchctl")
        .args(["kickstart", "-k", &target])
        .output()
        .context("执行 launchctl kickstart 失败")?;
    if kick.status.success() {
        return Ok(());
    }

    // 若原服务处于异常退出状态，尝试 bootout -> bootstrap -> kickstart
    #[cfg(target_os = "macos")]
    let _ = Command::new("launchctl")
        .args(["bootout", &domain])
        .arg(&agent.plist_path)
        .output();
    #[cfg(target_os = "macos")]
    let boot = Command::new("launchctl")
        .args(["bootstrap", &domain])
        .arg(&agent.plist_path)
        .output()
        .context("执行 launchctl bootstrap 失败")?;
    #[cfg(target_os = "macos")]
    let kick2 = Command::new("launchctl")
        .args(["kickstart", "-k", &target])
        .output()
        .context("重试 launchctl kickstart 失败")?;
    if kick2.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&kick2.stderr);
    let boot_err = String::from_utf8_lossy(&boot.stderr);
    let msg = first_non_empty_line(
        if stderr.trim().is_empty() { &boot_err } else { &stderr },
        "launchctl 启动失败",
    );
    bail!("重启隧道守护失败：{msg}")
}

fn check_remote_port_listening(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    port: u16,
) -> bool {
    let cmd = server_panel::ssh_command(conn, aliases, remote_listening_ports!());
    let Ok(run) = server_panel::run_with_timeout(cmd, Duration::from_secs(8)) else {
        return false;
    };
    if !run.success || run.timed_out {
        return false;
    }
    String::from_utf8_lossy(&run.stdout)
        .lines()
        .filter_map(|line| extract_port_from_addr(line.trim()))
        .any(|p| p == port)
}

struct SupervisedTunnel {
    child: Child,
    started_at: Instant,
    local_port: u16,
    // 等待手动修复探测时也必须受退出和删除清理。无别名连接仅在本次运行有效。
    verifying: bool,
    session_only: bool,
}

#[derive(Default)]
struct ManagedTunnelState {
    closing: bool,
    revision: u64,
    children: HashMap<(String, u16), SupervisedTunnel>,
    next_retry: HashMap<(String, u16), (Instant, u64)>,
}

#[derive(Default)]
struct ManagedTunnelSupervisor {
    state: Mutex<ManagedTunnelState>,
    wake: Condvar,
    running: AtomicBool,
}

fn tunnel_supervisor() -> &'static ManagedTunnelSupervisor {
    static SUPERVISOR: OnceLock<ManagedTunnelSupervisor> = OnceLock::new();
    SUPERVISOR.get_or_init(ManagedTunnelSupervisor::default)
}

fn wake_tunnel_supervisor() {
    tunnel_supervisor().wake.notify_all();
}

fn kill_supervised_child(mut entry: SupervisedTunnel) {
    let _ = entry.child.kill();
    let _ = entry.child.wait();
}

impl ManagedTunnelState {
    // 持锁完成启动和登记。退出或主机变更一旦取得这把锁，旧探测就无法再创建隧道。
    fn launch(
        &mut self,
        revision: u64,
        key: (String, u16),
        local_port: u16,
        verifying: bool,
        session_only: bool,
        spawn: impl FnOnce() -> Result<Child>,
    ) -> Result<u32> {
        if self.closing || self.revision != revision {
            bail!("隧道请求已取消，管理器正在退出或主机已变更");
        }
        if let Some(old) = self.children.get(&key) {
            if !verifying || old.verifying {
                bail!("此隧道正在运行或验证中");
            }
            if let Some(old) = self.children.remove(&key) {
                kill_supervised_child(old);
            }
        }
        let child = spawn()?;
        let pid = child.id();
        self.next_retry.remove(&key);
        self.children.insert(key, SupervisedTunnel {
            child, started_at: Instant::now(), local_port, verifying, session_only,
        });
        Ok(pid)
    }

    fn remove_alias(&mut self, alias: &str) {
        self.revision = self.revision.wrapping_add(1);
        let keys: Vec<_> = self.children.keys().filter(|(a, _)| a == alias).cloned().collect();
        for key in keys {
            if let Some(child) = self.children.remove(&key) {
                kill_supervised_child(child);
            }
        }
        self.next_retry.retain(|(a, _), _| a != alias);
    }
}

fn spawn_supervised_tunnel_command(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    remote_port: u16,
    local_port: u16,
    stderr_cfg: Stdio,
) -> Result<Child> {
    let target = server_panel::resolve_ssh_target(conn, aliases);
    let mut cmd = Command::new("ssh");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.args([
        "-N",
        "-o",
        "ForkAfterAuthentication=no",
        "-o",
        "ControlMaster=no",
        "-o",
        "ControlPath=none",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "-o",
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-R",
        &format!("127.0.0.1:{remote_port}:127.0.0.1:{local_port}"),
    ]);
    if let Some(port) = target.port {
        cmd.arg("-p").arg(port.to_string());
    }
    if let Some(identity) = &target.identity {
        cmd.arg("-i").arg(identity);
    }
    cmd.arg("--")
        .arg(&target.host)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(stderr_cfg)
        .spawn()
        .context("无法启动 ssh 反向隧道")
}

fn has_managed_tunnel(alias: &str, remote_port: u16) -> bool {
    if alias.is_empty() {
        return false;
    }
    SettingsStore::default()
        .load()
        .map(|s| {
            s.managed_ssh_tunnels
                .iter()
                .any(|t| t.alias == alias && t.remote_port == remote_port)
        })
        .unwrap_or(false)
}

fn persist_managed_tunnel(alias: &str, remote_port: u16, local_port: u16) -> Result<()> {
    if alias.trim().is_empty() {
        return Ok(());
    }
    let store = SettingsStore::default();
    let mut settings = store.load()?;
    settings
        .managed_ssh_tunnels
        .retain(|t| !(t.alias == alias && t.remote_port == remote_port));
    settings.managed_ssh_tunnels.push(ManagedSshTunnel {
        alias: alias.to_string(),
        remote_port,
        local_port,
    });
    store.save(&settings)?;
    Ok(())
}

fn stop_managed_tunnels_for_alias(alias: &str) {
    if alias.trim().is_empty() {
        return;
    }
    tunnel_supervisor().state.lock().unwrap_or_else(|e| e.into_inner()).remove_alias(alias);
}

fn reconcile_managed_tunnels_once() {
    let sup = tunnel_supervisor();
    let revision = sup.state.lock().unwrap_or_else(|e| e.into_inner()).revision;
    let settings = match SettingsStore::default().load() {
        Ok(s) => s,
        Err(_) => return,
    };
    let desired: HashMap<(String, u16), u16> = settings
        .managed_ssh_tunnels
        .iter()
        .filter(|t| !t.alias.trim().is_empty() && t.remote_port > 0 && t.local_port > 0)
        .map(|t| ((t.alias.clone(), t.remote_port), t.local_port))
        .collect();

    // 1. 回收不再需要的或已退出的受管隧道进程。
    let mut missing = Vec::new();
    {
        let mut state = tunnel_supervisor().state.lock().unwrap_or_else(|e| e.into_inner());
        if state.closing || state.revision != revision { return; }
        let obsolete: Vec<(String, u16)> = state
            .children
            .keys()
            .filter(|k| {
                let child = &state.children[*k];
                !child.verifying && !child.session_only && desired.get(*k) != Some(&child.local_port)
            })
            .cloned()
            .collect();
        for key in obsolete {
            if let Some(child) = state.children.remove(&key) {
                kill_supervised_child(child);
            }
            state.next_retry.remove(&key);
        }
        let now = Instant::now();
        let keys: Vec<(String, u16)> = state.children.keys().cloned().collect();
        for key in keys {
            if state.children[&key].verifying { continue; }
            let exited = state
                .children
                .get_mut(&key)
                .and_then(|entry| entry.child.try_wait().ok().flatten().map(|_| entry.started_at));
            if let Some(started_at) = exited {
                state.children.remove(&key);
                if !desired.contains_key(&key) { continue; }
                let prev = state.next_retry.get(&key).map(|(_, s)| *s).unwrap_or(5);
                let delay = if started_at.elapsed() > Duration::from_secs(30) {
                    5
                } else {
                    (prev * 2).min(60)
                };
                state
                    .next_retry
                    .insert(key, (now + Duration::from_secs(delay), delay));
            }
        }
        for (key, local_port) in &desired {
            if state.children.contains_key(key) {
                continue;
            }
            if state
                .next_retry
                .get(key)
                .is_some_and(|(due, _)| *due > now)
            {
                continue;
            }
            missing.push((key.0.clone(), key.1, *local_port));
        }
    }

    if missing.is_empty() {
        return;
    }

    let ssh_entries = default_ssh_config_entries();
    let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
    let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();

    for (alias, remote_port, local_port) in missing {
        if !tunnel_supervisor().running.load(Ordering::SeqCst) {
            return;
        }
        let host_id = format!("remote-ssh-discovered:{alias}");
        if !aliases.contains(&alias) || pending.contains(&host_id) {
            continue;
        }
        // 如果已存在 LaunchAgent 守护该端口，就不抢占，避免端口冲突。
        let local_tunnel = inspect_local_tunnel(&alias, &ssh_entries);
        if local_tunnel.launch_agents.iter().any(|a| a.port == remote_port) {
            continue;
        }
        let local_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), local_port);
        if TcpStream::connect_timeout(&local_addr, Duration::from_millis(300)).is_err() {
            let mut state = tunnel_supervisor().state.lock().unwrap_or_else(|e| e.into_inner());
            state
                .next_retry
                .insert((alias, remote_port), (Instant::now() + Duration::from_secs(15), 15));
            continue;
        }
        let conn = RemoteConnection {
            alias: Some(alias.clone()),
            display_name: Some(alias.clone()),
            host_id,
            ..Default::default()
        };
        // 若旧版遗留隧道仍在远端占着端口，暂不强抢，稍后再复核。
        if check_remote_port_listening(&conn, &aliases, remote_port) {
            let mut state = tunnel_supervisor().state.lock().unwrap_or_else(|e| e.into_inner());
            state
                .next_retry
                .insert((alias, remote_port), (Instant::now() + Duration::from_secs(60), 15));
            continue;
        }
        let mut state = sup.state.lock().unwrap_or_else(|e| e.into_inner());
        let key = (alias, remote_port);
        if state.closing || state.revision != revision || state.children.contains_key(&key) {
            continue;
        }
        if state.launch(revision, key.clone(), local_port, false, false, || {
            spawn_supervised_tunnel_command(&conn, &aliases, remote_port, local_port, Stdio::null())
        }).is_err() {
            let prev = state.next_retry.get(&key).map(|(_, s)| *s).unwrap_or(5);
            let delay = (prev * 2).min(60);
            state.next_retry.insert(key, (Instant::now() + Duration::from_secs(delay), delay));
        }
    }
}

/// 启动后台 SSH 反向隧道守护线程（幂等），让一键修复建立的反向隧道在断网、休眠或重连后自动恢复。
pub fn start_managed_tunnel_supervisor() {
    let sup = tunnel_supervisor();
    let state = sup.state.lock().unwrap_or_else(|e| e.into_inner());
    if state.closing { return; }
    if sup.running.swap(true, Ordering::SeqCst) {
        wake_tunnel_supervisor();
        return;
    }
    let worker = std::thread::Builder::new()
        .name("codex-max-ssh-tunnels".into())
        .spawn(|| {
            let sup = tunnel_supervisor();
            while sup.running.load(Ordering::SeqCst) {
                reconcile_managed_tunnels_once();
                if !sup.running.load(Ordering::SeqCst) {
                    break;
                }
                let guard = sup.state.lock().unwrap_or_else(|e| e.into_inner());
                if guard.closing { break; }
                let _ = sup.wake.wait_timeout(guard, Duration::from_secs(15));
            }
        });
    if worker.is_err() { sup.running.store(false, Ordering::SeqCst); }
}

/// 管理器退出时关闭所有受管 SSH 反向隧道子进程，避免残留孤儿占着远端端口。
pub fn stop_managed_tunnel_supervisor() {
    shutdown_tunnels(tunnel_supervisor());
}

fn shutdown_tunnels(sup: &ManagedTunnelSupervisor) {
    let drained: Vec<SupervisedTunnel> = {
        let mut state = sup.state.lock().unwrap_or_else(|e| e.into_inner());
        state.closing = true;
        sup.running.store(false, Ordering::SeqCst);
        sup.wake.notify_all();
        state.next_retry.clear();
        state.children.drain().map(|(_, entry)| entry).collect()
    };
    for entry in drained {
        kill_supervised_child(entry);
    }
}

fn start_direct_reverse_tunnel(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    remote_port: u16,
    local_port: u16,
) -> Result<()> {
    let sup = tunnel_supervisor();
    let revision = sup.state.lock().unwrap_or_else(|e| e.into_inner()).revision;
    let local_addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), local_port);
    if TcpStream::connect_timeout(&local_addr, Duration::from_millis(600)).is_err() {
        bail!("本机代理端口 {local_port} 未监听，请先启动本地代理网关后再一键修复");
    }
    let alias = conn.alias.as_deref().map(str::trim).unwrap_or_default();
    let session_only = alias.is_empty() || !aliases.contains(alias);
    let key = (if alias.is_empty() { conn.host_id.clone() } else { alias.to_string() }, remote_port);
    let log = tempfile::NamedTempFile::new().context("创建隧道错误日志文件失败")?;
    let stderr = Stdio::from(log.reopen()?);
    let pid = sup.state.lock().unwrap_or_else(|e| e.into_inner()).launch(
        revision, key.clone(), local_port, true, session_only,
        || spawn_supervised_tunnel_command(conn, aliases, remote_port, local_port, stderr),
    )?;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let listening = check_remote_port_listening(conn, aliases, remote_port);
        let mut state = sup.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = state.children.get_mut(&key)
            .filter(|e| e.verifying && e.child.id() == pid) else {
            bail!("隧道启动已取消");
        };
        let status = entry.child.try_wait();
        if !matches!(status, Ok(None)) || (!listening && Instant::now() >= deadline) {
            if let Some(child) = state.children.remove(&key) { kill_supervised_child(child); }
            let detail = fs::read_to_string(log.path()).unwrap_or_default();
            let reason = if status?.is_some() { "SSH 提前退出" } else { "远端端口监听超时" };
            bail!("启动反向隧道失败：{}", first_non_empty_line(&detail, reason));
        }
        if listening {
            if !session_only && let Err(error) = persist_managed_tunnel(alias, remote_port, local_port) {
                if let Some(child) = state.children.remove(&key) { kill_supervised_child(child); }
                return Err(error.context("无法保存反向隧道，已停止本次转发"));
            }
            entry.verifying = false;
            state.revision = state.revision.wrapping_add(1);
            drop(state);
            if !session_only { crate::settings::notify_external_settings_change(); }
            start_managed_tunnel_supervisor();
            return Ok(());
        }
        drop(state);
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn repair_tunnel(
    merged: &MergedConnection,
    aliases: &HashSet<String>,
    diag: Option<&ParsedRemoteDiagnosis>,
    local_tunnel: &LocalTunnelInfo,
    local_models: &LocalModelSummary,
) -> Result<()> {
    let proxy_port = diag.and_then(|d| {
        extract_localhost_port_from_url(&d.config_base_url)
            .or_else(|| pending_gateway_port(d, local_models))
    });
    if diag.is_some_and(|d| d.remote_gateway_marker) {
        bail!("该主机已标记为远端自带网关，请在远端手动重启对应网关服务");
    }
    if let Some(d) = diag {
        if proxy_port.is_some_and(|port| d.listening_ports.contains(&port)) {
            return Ok(());
        }
        if gateway_conflicts(d, local_models)
            || (proxy_port.is_none() && (!d.config_base_url.is_empty() || !d.config_provider.is_empty()))
        {
            bail!("远端入口已变化，未重启隧道，请重新体检");
        }
    }

    #[cfg(target_os = "macos")]
    {
        let target_agents: Vec<&LocalLaunchAgent> = if let Some(port) = proxy_port {
            local_tunnel
                .launch_agents
                .iter()
                .filter(|a| a.port == port)
                .collect()
        } else {
            let stopped: Vec<&LocalLaunchAgent> = local_tunnel
                .launch_agents
                .iter()
                .filter(|a| !a.loaded)
                .collect();
            if !stopped.is_empty() {
                stopped
            } else {
                local_tunnel.launch_agents.iter().collect()
            }
        };

        if !target_agents.is_empty() {
            for agent in &target_agents {
                restart_macos_launch_agent(agent)?;
            }
            if let Some(port) = proxy_port {
                // 等待 watchdog 拉起 SSH 反向隧道并完成远端端口监听（最多约 7.5 秒）
                for _ in 0..5 {
                    std::thread::sleep(Duration::from_millis(1500));
                    if check_remote_port_listening(&merged.connection, aliases, port) {
                        return Ok(());
                    }
                }
            }
            return Ok(());
        }
    }

    #[cfg(not(target_os = "macos"))]
    let _ = local_tunnel;

    if let Some(remote_port) = proxy_port {
        let local_port = extract_localhost_port_from_url(&local_models.base_url).unwrap_or(remote_port);
        start_direct_reverse_tunnel(&merged.connection, aliases, remote_port, local_port)?;
        std::thread::sleep(Duration::from_millis(300));
        return Ok(());
    }

    bail!("未找到可重启的本机隧道守护或远端代理端口配置")
}

const READ_REMOTE_CONFIG: &str = r#"set -eu
CFG="${CODEX_HOME:-$HOME/.codex}/config.toml"
if [ -L "$CFG" ]; then
  echo 'config.toml is a symlink' >&2; exit 1
elif [ -f "$CFG" ]; then
  printf 'present\n'
  cat "$CFG"
elif [ -e "$CFG" ]; then
  exit 1
else
  printf 'missing\n'
fi
"#;

fn read_remote_config_toml(conn: &RemoteConnection, aliases: &HashSet<String>) -> Result<Option<String>> {
    let cmd = server_panel::ssh_command(conn, aliases, READ_REMOTE_CONFIG);
    let run = server_panel::run_with_timeout(cmd, REPAIR_IO_TIMEOUT).context("读取远端 config.toml 失败")?;
    if run.timed_out || !run.success {
        bail!("读取远端 config.toml 失败，已停止同步");
    }
    let reply = String::from_utf8(run.stdout).context("远端配置不是 UTF-8，未写入")?;
    if reply == "missing\n" {
        return Ok(None);
    }
    let text = reply.strip_prefix("present\n").context("远端配置读取不完整，未写入")?;
    Ok(Some(text.to_owned()))
}

// 仅将内容摘要放入命令行。写回前校验完整性、备份和原始版本。
fn remote_config_write_script(before: Option<&str>, updated: &str) -> String {
    use sha2::{Digest, Sha256};
    let hash = |s: &str| format!("{:x}", Sha256::digest(s.as_bytes()));
    let original = before.map(hash).unwrap_or_else(|| "missing".into());
    let expected = hash(updated);
    format!("ORIGINAL={original}\nEXPECTED={expected}\n{}", r#"set -eu
umask 077
CH="${CODEX_HOME:-$HOME/.codex}"
mkdir -p "$CH"
CFG="$CH/config.toml"
digest() {
  if command -v sha256sum >/dev/null 2>&1; then
    sum=$(sha256sum < "$1") || return 1
  else
    sum=$(shasum -a 256 < "$1") || return 1
  fi
  printf '%s' "${sum%% *}"
}
TMP=$(mktemp "$CH/.config.toml.XXXXXX")
trap 'rm -f "$TMP"' EXIT
cat > "$TMP"
[ "$(digest "$TMP")" = "$EXPECTED" ] || exit 1
if [ "$ORIGINAL" = missing ]; then
  [ ! -e "$CFG" ] && [ ! -L "$CFG" ] || exit 1
  ln "$TMP" "$CFG"
else
  [ -f "$CFG" ] && [ ! -L "$CFG" ] && [ "$(digest "$CFG")" = "$ORIGINAL" ] || exit 1
  BACKUP=$(mktemp "$CH/config.toml.bak.XXXXXX")
  cp "$CFG" "$BACKUP"
  [ "$(digest "$BACKUP")" = "$ORIGINAL" ] || exit 1
  [ ! -L "$CFG" ] && cmp -s "$CFG" "$BACKUP" || exit 1
  mv -f "$TMP" "$CFG"
fi
"#)
}

fn write_remote_config_toml(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    before: Option<&str>,
    contents: &str,
) -> Result<()> {
    if before.unwrap_or_default() == contents {
        return Ok(());
    }
    let script = remote_config_write_script(before, contents);
    let run = run_ssh_with_stdin(conn, aliases, &script, contents.as_bytes(), REPAIR_IO_TIMEOUT)?;
    if run.timed_out || !run.success {
        bail!("写入远端 config.toml 失败，请检查文件是否已变化、备份及写入权限");
    }
    Ok(())
}

fn synthesize_catalog_entry(row: &LiveModelInfo, fallback_map: &HashMap<String, Value>) -> Value {
    let model_id = if !row.id.trim().is_empty() {
        row.id.trim()
    } else {
        row.model.trim()
    };
    if let Some(existing) = fallback_map.get(model_id) {
        let mut cloned = existing.clone();
        if let Some(obj) = cloned.as_object_mut() {
            obj.insert(
                "visibility".to_string(),
                Value::String(if row.hidden { "hide" } else { "list" }.to_string()),
            );
        }
        return cloned;
    }

    let efforts: Vec<(String, String)> = row
        .supported_reasoning_efforts
        .iter()
        .filter(|e| !e.reasoning_effort.trim().is_empty())
        .map(|e| {
            let eff = e.reasoning_effort.trim().to_string();
            let desc = if e.description.trim().is_empty() {
                eff.clone()
            } else {
                e.description.trim().to_string()
            };
            (eff, desc)
        })
        .collect();
    let efforts = if efforts.is_empty() {
        vec![
            ("low".into(), "Low".into()),
            ("medium".into(), "Medium".into()),
            ("high".into(), "High".into()),
            ("xhigh".into(), "Xhigh".into()),
        ]
    } else {
        efforts
    };
    let effort_names: Vec<String> = efforts.iter().map(|(e, _)| e.clone()).collect();
    let default_effort = if !row.default_reasoning_effort.trim().is_empty() {
        row.default_reasoning_effort.trim().to_string()
    } else {
        effort_names
            .first()
            .cloned()
            .unwrap_or_else(|| "medium".to_string())
    };
    let display_name = if !row.display_name.trim().is_empty() {
        row.display_name.trim().to_string()
    } else {
        model_id.to_string()
    };
    let description = if !row.description.trim().is_empty() {
        row.description.trim().to_string()
    } else {
        format!("Codex model {model_id}")
    };
    let modalities = if row.input_modalities.is_empty() {
        vec!["text".to_string(), "image".to_string()]
    } else {
        row.input_modalities.clone()
    };
    let model_name = if !row.model.trim().is_empty() {
        row.model.trim()
    } else {
        model_id
    };

    json!({
        "additional_speed_tiers": row.additional_speed_tiers,
        "apply_patch_tool_type": "freeform",
        "availability_nux": row.availability_nux,
        "base_instructions": "You are Codex, a coding agent working with the user in a shared workspace.",
        "context_window": 999997,
        "defaultReasoningEffort": default_effort,
        "default_reasoning_level": default_effort,
        "default_reasoning_effort": default_effort,
        "default_reasoning_summary": "none",
        "default_service_tier": row.default_service_tier,
        "description": description,
        "displayName": display_name,
        "display_name": display_name,
        "effective_context_window_percent": 100,
        "experimental_supported_tools": [],
        "id": model_id,
        "input_modalities": modalities,
        "max_context_window": 999997,
        "model": model_name,
        "priority": 0,
        "service_tiers": row.service_tiers,
        "shell_type": "shell_command",
        "slug": model_id,
        "support_verbosity": true,
        "supported_in_api": true,
        "supportedReasoningEfforts": efforts.iter().map(|(e, d)| json!({ "reasoningEffort": e, "description": d })).collect::<Vec<_>>(),
        "supported_reasoning_efforts": effort_names,
        "supported_reasoning_levels": efforts.iter().map(|(e, d)| json!({ "effort": e, "description": d })).collect::<Vec<_>>(),
        "supports_image_detail_original": true,
        "supports_parallel_tool_calls": false,
        "supports_reasoning_summaries": true,
        "supports_search_tool": true,
        "truncation_policy": { "mode": "tokens", "limit": 10000 },
        "upgrade": row.upgrade,
        "visibility": if row.hidden { "hide" } else { "list" },
        "web_search_tool_type": "text_and_image"
    })
}

/// 按本机实时 model/list（支持增删模型）构造与 Codex schema 完全兼容的 model_catalog_json 字节；
/// 若本机磁盘 catalog 已包含同 ID 条目则直接沿用其完整元数据，移除的模型自动剔除。
fn build_synced_catalog_bytes(
    local: &LocalModelSummary,
    live_local: Option<&[LiveModelInfo]>,
) -> Result<Option<Vec<u8>>> {
    let mut local_entries_by_id: HashMap<String, Value> = HashMap::new();
    let mut local_raw_bytes: Option<Vec<u8>> = None;
    if let Some(local_path) = &local.catalog_path
        && let Ok(bytes) = fs::read(local_path)
        && let Ok(parsed) = serde_json::from_slice::<Value>(&bytes)
    {
        if let Some(items) = parsed
            .get("models")
            .and_then(Value::as_array)
            .or_else(|| parsed.as_array())
        {
            for item in items {
                if let Some(slug) = item
                    .get("slug")
                    .or_else(|| item.get("id"))
                    .or_else(|| item.get("model"))
                    .and_then(Value::as_str)
                {
                    local_entries_by_id.insert(slug.to_string(), item.clone());
                }
            }
        }
        local_raw_bytes = Some(bytes);
    }

    if let Some(rows) = live_local
        && !rows.is_empty()
    {
        let mut seen = HashSet::new();
        let mut entries = Vec::with_capacity(rows.len());
        let mut live_ids = BTreeSet::new();
        for row in rows {
            let id = if !row.id.trim().is_empty() {
                row.id.trim()
            } else {
                row.model.trim()
            };
            if id.is_empty() || !seen.insert(id.to_string()) {
                continue;
            }
            live_ids.insert(id.to_string());
            entries.push(synthesize_catalog_entry(row, &local_entries_by_id));
        }
        // 当本机磁盘 catalog 的模型集合与实时列表完全一致且可见性也一致时，直接复用原件保留全部扩展字段。
        if let Some(raw) = local_raw_bytes
            && !local.catalog_models.is_empty()
            && local.catalog_models == live_ids
            && rows.iter().all(|row| {
                let id = if !row.id.trim().is_empty() { row.id.trim() } else { row.model.trim() };
                local_entries_by_id.get(id).is_some_and(|v| {
                    let is_hidden = v.get("visibility").and_then(Value::as_str) == Some("hide");
                    is_hidden == row.hidden
                })
            })
        {
            return Ok(Some(raw));
        }
        let mut payload = serde_json::to_vec_pretty(&json!({ "models": entries }))
            .context("序列化同步模型目录失败")?;
        payload.push(b'\n');
        return Ok(Some(payload));
    }

    if local.catalog_path.is_some() && local_raw_bytes.is_none() {
        bail!("读取本机模型目录失败，未修改远端配置");
    }
    if let Some(raw) = local_raw_bytes
        && !local.catalog_models.is_empty()
    {
        return Ok(Some(raw));
    }
    Ok(None)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RemoteReloadResult {
    NotRunning,
    DaemonRestarted,
    NeedsDesktopReconnect,
}

fn reload_remote_app_server(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
    remote_idle: Option<bool>,
) -> Result<RemoteReloadResult> {
    if remote_idle != Some(true) {
        return Ok(RemoteReloadResult::NeedsDesktopReconnect);
    }
    let script = r#"set -u
export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:$PATH"
CH="${CODEX_HOME:-$HOME/.codex}"
SOCK="$CH/app-server-control/app-server-control.sock"
find_app_servers() {
  ps -u "$(id -u)" -ww -o pid=,args= 2>/dev/null | awk '/codex/ && /app-server/ && /--listen[[:space:]]+unix:\/\// && !/proxy/ && !/--stdio/ {print $1}'
}
find_socket_owners() {
  TARGET=$(readlink -f "$SOCK" 2>/dev/null || printf '%s' "$SOCK")
  command -v ss >/dev/null 2>&1 || return 0
  ss -xlp 2>/dev/null | awk -v t="$TARGET" -v s="$SOCK" '
    $5 == t || $5 == s {
      while (match($0, /pid=[0-9]+/)) {
        print substr($0, RSTART + 4, RLENGTH - 4)
        $0 = substr($0, RSTART + RLENGTH)
      }
    }' | sort -u
}
PIDS=$(find_app_servers)
if [ -z "$PIDS" ]; then
  echo 'RELOAD=NONE'
  exit 0
fi
OUT=$(codex app-server daemon restart 2>&1)
RC=$?
if [ "$RC" -eq 0 ]; then
  echo 'RELOAD=DAEMON_RESTARTED'
  exit 0
fi
case "$OUT" in
  *"not managed by codex app-server daemon"*|*"Not managed by codex app-server daemon"*)
    # 桌面端拉起的 app-server 常驻在后台监听 app-server-control.sock，单纯断开重连 proxy 只会挂回旧进程。
    # 此时前端已确认全部对话空闲，仅温和终止当前 CODEX_HOME 控制套接字对应的空闲进程，让重连时重新加载新目录。
    TARGETS=$(find_socket_owners)
    STOPPED=0
    if [ "$(printf '%s\n' "$TARGETS" | wc -l)" -ne 1 ]; then TARGETS=""; fi
    for p in $TARGETS; do
      printf '%s\n' "$PIDS" | grep -Fxq "$p" || continue
      CMD=$(ps -p "$p" -ww -o args= 2>/dev/null || true)
      case "$CMD" in
        *app-server*--listen*unix://*)
          if kill -TERM "$p" 2>/dev/null; then STOPPED=1; fi
          ;;
      esac
    done
    if [ "$STOPPED" -eq 1 ]; then
      i=0
      while [ "$i" -lt 25 ]; do
        ALIVE=0
        for p in $TARGETS; do
          if kill -0 "$p" 2>/dev/null; then ALIVE=1; fi
        done
        [ "$ALIVE" -eq 0 ] && break
        sleep 0.2
        i=$((i + 1))
      done
      if [ "$ALIVE" -eq 0 ]; then echo 'RELOAD=DESKTOP_STOPPED'; else echo 'RELOAD=DESKTOP_OWNED'; fi
    else
      echo 'RELOAD=DESKTOP_OWNED'
    fi
    exit 0
    ;;
  *)
    printf '%s\n' "$OUT" >&2
    exit 1
    ;;
esac
"#;
    let cmd = server_panel::ssh_command(conn, aliases, script);
    let run = server_panel::run_with_timeout(cmd, Duration::from_secs(30))
        .context("重载远端 Codex app-server 失败")?;
    if run.timed_out {
        bail!("重载远端 Codex 服务超时，请稍后重试");
    }
    let stdout = String::from_utf8_lossy(&run.stdout);
    let stderr = String::from_utf8_lossy(&run.stderr);
    if !run.success {
        bail!(
            "模型目录已同步，但重载远端服务失败：{}",
            first_non_empty_line(&stderr, "codex app-server daemon restart 退出异常")
        );
    }
    if stdout.contains("RELOAD=DAEMON_RESTARTED") {
        Ok(RemoteReloadResult::DaemonRestarted)
    } else if stdout.contains("RELOAD=DESKTOP_STOPPED") || stdout.contains("RELOAD=DESKTOP_OWNED") {
        Ok(RemoteReloadResult::NeedsDesktopReconnect)
    } else {
        Ok(RemoteReloadResult::NotRunning)
    }
}

/// 在上传目录之前把配置、活动 profile 和完整回读结果都核对好。
fn plan_model_sync(
    original: &str,
    local: &LocalModelSummary,
    diag: &ParsedRemoteDiagnosis,
    has_catalog: bool,
) -> Result<(String, Option<String>)> {
    let config: toml::Table = toml::from_str(original).map_err(|_| anyhow::anyhow!("远端配置无效"))?;
    let profile = checked_model_profile(&config, "远端")?;
    let effective = |key: &str| profile.and_then(|p| p.get(key)).or_else(|| config.get(key));
    let text = |key: &str| effective(key).and_then(toml::Value::as_str).unwrap_or_default();
    let mut changes = BTreeMap::new();
    if !local.model.is_empty() || !has_catalog {
        changes.insert("model", (!local.model.is_empty()).then(|| toml::Value::from(local.model.as_str())));
    }
    let mut add_provider: Option<(&str, &LocalLoopbackProvider)> = None;
    let target = if has_catalog {
        let current = text("model_catalog_json");
        let path = if current.is_empty() {
            let fallback = local.catalog_path.as_deref().unwrap_or_else(|| Path::new("codex-synced-models.json"));
            let path = remote_catalog_target_path(&ParsedRemoteDiagnosis {
                codex_home: diag.codex_home.clone(), ..Default::default()
            }, fallback);
            changes.insert("model_catalog_json", Some(toml::Value::from(path.as_str())));
            path
        } else {
            current.to_string()
        };
        if path.contains(['\n', '\r', '\0']) || path.starts_with('-') {
            bail!("远端模型目录路径非法");
        }
        Some(path)
    } else {
        changes.insert("model_catalog_json", None);
        None
    };
    // 写入前重新读取实际配置，避免体检后用户切换网关仍被覆盖。
    let providers = config.get("model_providers").and_then(toml::Value::as_table);
    let target_provider = providers.and_then(|p| p.get(&local.provider));
    let target_url = target_provider.and_then(|p| p.get("base_url")).and_then(toml::Value::as_str);
    let active = text("model_provider");
    let plan = provider_plan(
        local, active, target_provider.is_some(), text("base_url"), target_url, diag.remote_gateway_marker,
    );
    match plan {
        ProviderPlan::Manual => bail!("请手动确认远端模型供应商及网关地址，未写入配置"),
        ProviderPlan::Add | ProviderPlan::Select => {
            if plan == ProviderPlan::Add {
                add_provider = local.loopback_provider.as_ref().map(|lp| (local.provider.as_str(), lp));
            }
            if active != local.provider {
                changes.insert("model_provider", Some(toml::Value::from(local.provider.as_str())));
            }
        }
        ProviderPlan::Keep => {}
    }
    if let Some(settings) = &local.settings {
        for (key, _) in SYNCED_SETTINGS {
            changes.insert(key, settings.get(key).cloned());
        }
    }
    // 已生效的值相同就不动，尤其不能覆盖 profile 下方被遮住的默认值。
    changes.retain(|key, value| effective(key) != value.as_ref());
    if profile.is_some_and(|p| changes.keys().any(|key| p.contains_key(*key))) {
        bail!("远端活动 profile 覆盖了待同步的设置，请手动处理，未写入");
    }
    Ok((edit_model_config_with_provider(original, config, changes, add_provider)?, target))
}

fn remote_catalog_write_script(target: &str, byte_count: usize) -> String {
    let quoted_target = server_panel::shell_quote(target);
    format!(r#"set -eu
umask 077
TARGET={quoted_target}
case "$TARGET" in "~/"*) TARGET="$HOME/${{TARGET#\~/}}" ;; esac
mkdir -p "$(dirname "$TARGET")"
CFG="${{CODEX_HOME:-$HOME/.codex}}/config.toml"
[ "$TARGET" != "$CFG" ] && [ ! "$TARGET" -ef "$CFG" ] && [ ! -L "$TARGET" ] || exit 1
BACKUP=""
if [ -e "$TARGET" ]; then
  [ -f "$TARGET" ] || exit 1
  BACKUP=$(mktemp "$TARGET.bak.XXXXXX")
  cp "$TARGET" "$BACKUP"
fi
TMP=$(mktemp "$TARGET.tmp.XXXXXX")
trap 'rm -f "$TMP"' EXIT
cat > "$TMP"
[ "$(wc -c < "$TMP")" -eq {byte_count} ] || exit 1
if [ -n "$BACKUP" ]; then
  [ -f "$TARGET" ] && [ ! -L "$TARGET" ] && cmp -s "$TARGET" "$BACKUP" || exit 1
  mv -f "$TMP" "$TARGET"
else
  [ ! -e "$TARGET" ] && [ ! -L "$TARGET" ] || exit 1
  ln "$TMP" "$TARGET"
fi
"#)
}

fn repair_models(
    merged: &MergedConnection,
    aliases: &HashSet<String>,
    diag: &ParsedRemoteDiagnosis,
    local: &LocalModelSummary,
    live: &LiveModelContext,
) -> Result<bool> {
    if live.remote_idle == Some(false) {
        bail!("远端有正在运行的对话，未同步，请等对话结束后再试");
    }
    if let Some(port) = pending_gateway_port(diag, local)
        && !diag.listening_ports.contains(&port)
    {
        bail!("网关端口 {port} 尚未监听，请先修复隧道，未切换供应商");
    }
    let before = read_remote_config_toml(&merged.connection, aliases)?;
    let catalog = build_synced_catalog_bytes(local, live.local_models.as_deref())?;
    let (updated, target) = plan_model_sync(before.as_deref().unwrap_or_default(), local, diag, catalog.is_some())?;
    if let (Some(raw_bytes), Some(remote_target)) = (catalog, target) {
        let upload_script = remote_catalog_write_script(&remote_target, raw_bytes.len());
        let run = run_ssh_with_stdin(
            &merged.connection,
            aliases,
            &upload_script,
            &raw_bytes,
            REPAIR_IO_TIMEOUT,
        )?;
        if run.timed_out || !run.success {
            let stderr = String::from_utf8_lossy(&run.stderr);
            bail!(
                "上传模型目录失败：{}",
                first_non_empty_line(&stderr, "ssh 写入失败")
            );
        }
    }
    write_remote_config_toml(&merged.connection, aliases, before.as_deref(), &updated)?;
    let reload = reload_remote_app_server(&merged.connection, aliases, live.remote_idle)?;
    Ok(matches!(
        reload,
        RemoteReloadResult::DaemonRestarted | RemoteReloadResult::NeedsDesktopReconnect
    ))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairStepOutcome {
    pub fixed: bool,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagnostics: Option<HostDiagnostics>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub needs_desktop_reconnect: bool,
}

/// 按白名单动作在后台执行单项修复，然后重新做四步体检返回真实最新状态。
pub fn repair_host_step(
    merged: &MergedConnection,
    ssh_entries: &[SshConfigEntry],
    step_id: &str,
    fix_action: &str,
    local_codex_version: Option<&str>,
    codex_home: &Path,
    live: &LiveModelContext,
) -> Result<RepairStepOutcome> {
    let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
    let alias = merged
        .connection
        .alias
        .clone()
        .unwrap_or_else(|| merged.hostname.clone());

    let mut needs_desktop_reconnect = false;
    let repair_result: Result<()> = match fix_action {
        "ssh_host_key" => repair_ssh_host_key(merged, &aliases),
        "codex_install" | "codex_align" => {
            repair_remote_codex(merged, &aliases, local_codex_version)
        }
        "tunnel_restart" => {
            let local_tunnel = inspect_local_tunnel(&alias, ssh_entries);
            let local_models = read_local_model_summary(codex_home);
            let probe_cmd =
                server_panel::ssh_command(&merged.connection, &aliases, diagnose_remote_script());
            let parsed_diag = server_panel::run_with_timeout(probe_cmd, DIAGNOSE_TIMEOUT)
                .ok()
                .filter(|r| r.success && !r.timed_out)
                .map(|r| parse_remote_diagnosis(&String::from_utf8_lossy(&r.stdout)));
            repair_tunnel(
                merged,
                &aliases,
                parsed_diag.as_ref(),
                &local_tunnel,
                &local_models,
            )
        }
        "models_sync" => {
            let local_models = checked_local_model_summary(codex_home)?;
            let probe_cmd =
                server_panel::ssh_command(&merged.connection, &aliases, diagnose_remote_script());
            let run = server_panel::run_with_timeout(probe_cmd, DIAGNOSE_TIMEOUT)
                .context("连接远端读取模型配置失败")?;
            if run.timed_out || !run.success {
                let stderr = String::from_utf8_lossy(&run.stderr);
                bail!(
                    "无法连接远端同步模型目录：{}",
                    first_non_empty_line(&stderr, "SSH 连接失败")
                );
            }
            let parsed_diag = parse_remote_diagnosis(&String::from_utf8_lossy(&run.stdout));
            needs_desktop_reconnect =
                repair_models(merged, &aliases, &parsed_diag, &local_models, live)?;
            Ok(())
        }
        other => bail!("不支持的修复动作：{other}"),
    };

    if let Err(err) = repair_result {
        // 清理指纹后即便密码认证仍失败，也重测一次把最新错误刷新给前端。
        let refreshed = (fix_action == "ssh_host_key").then(|| {
            diagnose_merged_host_with_live(
                merged,
                ssh_entries,
                local_codex_version,
                codex_home,
                live,
            )
        });
        return Ok(RepairStepOutcome {
            fixed: false,
            message: err.to_string(),
            diagnostics: refreshed,
            needs_desktop_reconnect: false,
        });
    }

    // models_sync 后远端实时列表需要等前端刷新桌面连接再复核；先按当前磁盘 + 本机实时列表给出中间体检结果。
    let post_live = LiveModelContext {
        local_models: live.local_models.clone(),
        remote_models: if fix_action == "models_sync" {
            None
        } else {
            live.remote_models.clone()
        },
        remote_idle: live.remote_idle,
    };
    let fresh = diagnose_merged_host_with_live(
        merged,
        ssh_entries,
        local_codex_version,
        codex_home,
        &post_live,
    );
    let target_step = fresh.steps.iter().find(|s| s.id == step_id);
    let fixed = target_step.is_some_and(|s| s.status == "ok");
    let message = match target_step {
        Some(step) if fixed => format!("已修复「{}」", step.title),
        Some(step) => format!("已执行修复，但当前仍显示：{}", step.summary),
        None => "已完成修复并重新体检".to_string(),
    };
    Ok(RepairStepOutcome {
        fixed,
        message,
        diagnostics: Some(fresh),
        needs_desktop_reconnect,
    })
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
                    // 历史发现的别名可能已经从 SSH 配置删除，不能把旧别名当作 DNS 地址去连接。
                    if !item.in_ssh_config && item.connection.hostname.as_deref().is_none_or(|v| v.trim().is_empty()) {
                        return (HostProbe {
                            status: "missingConfig".to_string(),
                            stats: None,
                            error: "仅保留了连接记录。未找到 SSH 配置或主机地址，已跳过探测。".into(),
                        }, None);
                    }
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

pub fn find_merged_host(host_id: &str) -> Result<(MergedConnection, Vec<SshConfigEntry>)> {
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

fn removal_plans(
    context: &RemovalContext,
    hosts: &[MergedConnection],
    codex_running: bool,
    full_cleanup: bool,
) -> Result<Vec<server_removal::HostRemovalPlan>> {
    hosts.iter().map(|item| {
        let mut plan = server_removal::plan_host_removal(
            context, &item.connection, codex_running, full_cleanup,
        )?;
        if !item.in_codex_state {
            plan.items.retain(|it| !it.path.ends_with(".codex-global-state.json")
                && !it.path.ends_with(server_panel::STATE_DB));
        }
        Ok(plan)
    }).collect()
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

fn parse_live_model_context(payload: &Value) -> Result<LiveModelContext> {
    let models = |key: &str| -> Result<Option<Vec<LiveModelInfo>>> {
        let Some(value) = payload.get(key) else { return Ok(None) };
        let items: Vec<LiveModelInfo> = serde_json::from_value(value.clone())
            .map_err(|_| anyhow::anyhow!("模型列表格式错误，已停止同步"))?;
        if items.is_empty() || items.iter().any(|m| m.id.trim().is_empty() && m.model.trim().is_empty()) {
            bail!("模型列表为空或不完整，已停止同步");
        }
        Ok(Some(items))
    };
    Ok(LiveModelContext {
        local_models: models("liveLocalModels")?,
        remote_models: models("liveRemoteModels")?,
        remote_idle: payload.get("remoteIdle").and_then(Value::as_bool),
    })
}

fn check_rename_destination(codex_home: &Path, old_id: &str, new_alias: &str) -> Result<()> {
    let new_id = format!("remote-ssh-discovered:{new_alias}");
    let hosts = server_panel::read_remote_connections(codex_home)?;
    if hosts.iter().any(|h| h.host_id != old_id && (h.host_id == new_id
        || h.alias.as_deref().is_some_and(|a| a.eq_ignore_ascii_case(new_alias))))
    {
        bail!("Codex 已有同名连接「{new_alias}」，请换一个名称");
    }
    Ok(())
}

/// 改名后同步迁移隐藏状态、受管隧道与 Codex 连接记录（未运行 Codex 时原地写盘，运行中交由前端实时迁移）。
fn migrate_renamed_host_state(
    codex_home: &Path,
    old_host_id: &str,
    old_alias: &str,
    new_host_id: &str,
    new_alias: &str,
) -> Result<Option<Value>> {
    let same_id = old_host_id == new_host_id;
    let store = SettingsStore::default();
    let mut settings = store.load()?;
    let mut settings_changed = false;

    if !same_id {
        if let Some(pos) = settings.hidden_servers.iter().position(|id| id == old_host_id) {
            if settings.hidden_servers.iter().any(|id| id == new_host_id) {
                settings.hidden_servers.remove(pos);
            } else {
                settings.hidden_servers[pos] = new_host_id.to_string();
            }
            settings_changed = true;
        }
        let before_pending = settings.pending_removed_servers.len();
        settings.pending_removed_servers.retain(|id| id != new_host_id);
        settings_changed |= settings.pending_removed_servers.len() != before_pending;
    }

    if !old_alias.is_empty() && old_alias != new_alias {
        let mut tunnel_changed = false;
        for tunnel in &mut settings.managed_ssh_tunnels {
            if tunnel.alias == old_alias {
                tunnel.alias = new_alias.to_string();
                tunnel_changed = true;
            }
        }
        if tunnel_changed {
            stop_managed_tunnels_for_alias(old_alias);
            settings_changed = true;
        }
    }

    if settings_changed {
        store.save(&settings)?;
        crate::settings::notify_external_settings_change();
        wake_tunnel_supervisor();
    }

    let in_codex_state = server_panel::read_remote_connections(codex_home)?
        .iter()
        .any(|c| c.host_id == old_host_id);
    if !in_codex_state {
        return Ok(if !same_id {
            Some(json!({
                "hostId": old_host_id,
                "alias": old_alias,
                "inCodexState": false
            }))
        } else {
            None
        });
    }

    let codex_running = !crate::watcher::find_codex_processes().is_empty();
    if !codex_running {
        server_removal::apply_connection_rename(
            codex_home,
            old_host_id,
            new_host_id,
            new_alias,
            &server_removal::default_trash_dir(),
        )?;
        return Ok(if !same_id {
            Some(json!({
                "hostId": old_host_id,
                "alias": old_alias,
                "inCodexState": false
            }))
        } else {
            None
        });
    }

    Ok(Some(json!({
        "hostId": old_host_id,
        "alias": old_alias,
        "inCodexState": true
    })))
}

/// `/servers` 内部桥接路由分发（仅限内置 codex-max 设置页使用，不在第三方拓展白名单里）。
pub async fn bridge_route(payload: Value) -> Result<Value> {
    let action = payload
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("list")
        .to_string();

    match action.as_str() {
        "catalog" => {
            // 给侧栏补齐仅存于 SSH config 的别名。只发送名称和 ID，不探测、不暴露地址或密钥。
            tokio::task::spawn_blocking(|| -> Result<Value> {
                let settings = SettingsStore::default().load()?;
                let pending = settings.pending_removed_servers.into_iter().collect();
                let items = list_merged_connections(&crate::codex_home::default_codex_home_dir(),
                    &default_ssh_config_entries(), &pending)?;
                let hosts: Vec<_> = items.into_iter().map(|item| {
                    let conn = item.connection;
                    json!({"hostId": conn.host_id, "displayName": conn.display_name.or(conn.alias)})
                }).collect();
                Ok(json!({"status":"ok","hosts":hosts,"pendingRemovedServers":pending}))
            }).await?
        }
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
            let mut save: SaveRequest = serde_json::from_value(payload)
                .map_err(|_| anyhow::anyhow!("服务器配置参数无效"))?;
            tokio::task::spawn_blocking(move || -> Result<Value> {
                let login = save.login()?;
                if let Login::Confirm(fingerprint) = login {
                    return Ok(json!({"status":"confirmHost", "fingerprint":fingerprint}));
                }
                let SaveRequest { host: req, install_key, .. } = save;
                let saved_alias = req.alias.trim().to_string();
                let original_alias = req
                    .original_alias
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string);
                let original_host_id = req
                    .original_host_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string);
                if let Some(old_alias) = original_alias.as_deref()
                    && old_alias != saved_alias
                {
                    let fallback = format!("remote-ssh-discovered:{old_alias}");
                    check_rename_destination(&crate::codex_home::default_codex_home_dir(),
                        original_host_id.as_deref().unwrap_or(&fallback), &saved_alias)?;
                }
                let path = upsert_ssh_config_host(&req)?;
                let new_host_id = format!("remote-ssh-discovered:{saved_alias}");
                // 同名主机被明确重新添加时，不能让先前排队的删除覆盖这次新增。
                server_removal::clear_pending_removals(&[new_host_id.clone()])?;
                let codex_home = crate::codex_home::default_codex_home_dir();
                let renamed_from = if let Some(old_alias) = original_alias.as_deref()
                    && old_alias != saved_alias
                {
                    let old_id = original_host_id
                        .as_deref()
                        .unwrap_or_default();
                    let resolved_old_id = if !old_id.is_empty() {
                        old_id.to_string()
                    } else {
                        format!("remote-ssh-discovered:{old_alias}")
                    };
                    migrate_renamed_host_state(
                        &codex_home,
                        &resolved_old_id,
                        old_alias,
                        &new_host_id,
                        &saved_alias,
                    )?
                } else {
                    None
                };
                let settings = SettingsStore::default().load().unwrap_or_default();
                let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
                let hidden: HashSet<String> = settings.hidden_servers.into_iter().collect();
                let ssh_entries = default_ssh_config_entries();
                let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
                let merged = list_merged_connections(&codex_home, &ssh_entries, &pending)?
                    .into_iter()
                    .find(|item| {
                        item.connection.alias.as_deref() == Some(saved_alias.as_str())
                            || item.connection.host_id == new_host_id
                    });
                let view = merged.and_then(|item| {
                    if req.test_after_save && matches!(login, Login::UseConfig) {
                        probe_merged_views(std::slice::from_ref(&item), &aliases, &hidden)
                            .into_iter()
                            .next()
                    } else {
                        let conn = &item.connection;
                        let (status, stats, error) = match login {
                            Login::Password(stats) => (server_panel::STATUS_ONLINE, stats, String::new()),
                            // 没勾硬件探测也要确认免密可用，但不读取资源。
                            Login::UseConfig if install_key => {
                                let cmd = server_panel::ssh_command(conn, &aliases, "true");
                                if server_panel::run_with_timeout(cmd, DIAGNOSE_TIMEOUT).is_ok_and(|run| run.success) {
                                    (server_panel::STATUS_ONLINE, None, String::new())
                                } else {
                                    (server_panel::STATUS_NEED_PASSWORD, None, "公钥已添加，免密登录未通过".to_string())
                                }
                            }
                            _ => (server_panel::STATUS_OFFLINE, None, "尚未探测，可点击「刷新此主机」检查连通性".to_string()),
                        };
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
                            status: status.to_string(),
                            stats,
                            error,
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
                });
                Ok(json!({
                    "status": "ok",
                    "message": "已保存到 ~/.ssh/config。",
                    "configPath": path.to_string_lossy(),
                    "host": view,
                    "renamedFrom": renamed_from
                }))
            }).await?
        }
        "rename" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let new_alias = payload
                .get("newAlias")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("新名称不能为空"))?
                .to_string();
            tokio::task::spawn_blocking(move || -> Result<Value> {
                let (merged, _) = find_merged_host(&host_id)?;
                let old_alias = merged
                    .connection
                    .alias
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .unwrap_or_default()
                    .to_string();
                let new_host_id = if merged.in_ssh_config {
                    check_rename_destination(&crate::codex_home::default_codex_home_dir(), &host_id, &new_alias)?;
                    rename_ssh_config_host(&old_alias, &new_alias)?;
                    format!("remote-ssh-discovered:{new_alias}")
                } else {
                    server_removal::validate_alias(&new_alias)?;
                    if new_alias.chars().any(char::is_control) {
                        bail!("名称不能包含控制字符");
                    }
                    host_id.clone()
                };
                let codex_home = crate::codex_home::default_codex_home_dir();
                let renamed_from = migrate_renamed_host_state(
                    &codex_home,
                    &host_id,
                    &old_alias,
                    &new_host_id,
                    &new_alias,
                )?;
                let settings = SettingsStore::default().load().unwrap_or_default();
                let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
                let hidden: HashSet<String> = settings.hidden_servers.into_iter().collect();
                let ssh_entries = default_ssh_config_entries();
                let aliases: HashSet<String> = ssh_entries.iter().map(|e| e.alias.clone()).collect();
                let updated = list_merged_connections(&codex_home, &ssh_entries, &pending)?
                    .into_iter()
                    .find(|item| {
                        item.connection.host_id == new_host_id
                            || (merged.in_ssh_config
                                && item.connection.alias.as_deref() == Some(new_alias.as_str()))
                    })
                    .unwrap_or(merged);
                let conn = &updated.connection;
                let view = ServerHostView {
                    host_id: new_host_id.clone(),
                    alias: if updated.in_ssh_config {
                        new_alias.clone()
                    } else {
                        conn.alias.clone().unwrap_or_default()
                    },
                    display_name: new_alias.clone(),
                    source: conn.source.clone().unwrap_or_default(),
                    ssh_command: server_panel::ssh_preview(conn, &aliases),
                    hidden: hidden.contains(&new_host_id),
                    status: server_panel::STATUS_OFFLINE.to_string(),
                    stats: None,
                    error: String::new(),
                    user: updated.user,
                    hostname: updated.hostname,
                    port: updated.port,
                    identity: updated.identity,
                    remote_forwards: updated.remote_forwards,
                    in_ssh_config: updated.in_ssh_config,
                    in_codex_state: updated.in_codex_state,
                    latency_ms: None,
                };
                Ok(json!({
                    "status": "ok",
                    "message": format!("已将服务器改名为「{new_alias}」。"),
                    "host": view,
                    "renamedFrom": renamed_from,
                    "displayNameOnly": !updated.in_ssh_config
                }))
            })
            .await?
        }
        "finalizeRename" => {
            let old_host_id = payload
                .get("oldHostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 oldHostId"))?
                .to_string();
            let new_host_id = payload.get("newHostId").and_then(Value::as_str)
                .filter(|id| !id.is_empty() && *id != old_host_id)
                .ok_or_else(|| anyhow::anyhow!("缺少有效的新连接 ID"))?.to_owned();
            tokio::task::spawn_blocking(move || -> Result<()> {
                let hosts = server_panel::read_remote_connections(&crate::codex_home::default_codex_home_dir())?;
                if !hosts.iter().any(|host| host.host_id == new_host_id) {
                    bail!("新连接尚未写入 Codex，保留旧连接");
                }
                let store = SettingsStore::default();
                let mut settings = store.load()?;
                if settings.pending_removed_servers.contains(&new_host_id) {
                    bail!("新连接已排队删除，保留旧连接");
                }
                if !settings.pending_removed_servers.contains(&old_host_id) {
                    settings.pending_removed_servers.push(old_host_id);
                    store.save(&settings)?;
                    crate::settings::notify_external_settings_change();
                }
                Ok(())
            })
            .await??;
            Ok(json!({ "status": "ok" }))
        }
        "diagnose" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let live = parse_live_model_context(&payload)?;
            let local_version = crate::codex_cli_version::installed_codex_version().await;
            let report = tokio::task::spawn_blocking(move || -> Result<HostDiagnostics> {
                let (merged, ssh_entries) = find_merged_host(&host_id)?;
                let codex_home = crate::codex_home::default_codex_home_dir();
                Ok(diagnose_merged_host_with_live(
                    &merged,
                    &ssh_entries,
                    local_version.as_deref(),
                    &codex_home,
                    &live,
                ))
            })
            .await??;
            Ok(json!({ "status": "ok", "diagnostics": report }))
        }
        "repairStep" => {
            let host_id = payload
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 hostId"))?
                .to_string();
            let step_id = payload
                .get("stepId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 stepId"))?
                .to_string();
            let fix_action = payload
                .get("fixAction")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| anyhow::anyhow!("缺少 fixAction"))?
                .to_string();
            let live = parse_live_model_context(&payload)?;
            let local_version = crate::codex_cli_version::installed_codex_version().await;
            let outcome = tokio::task::spawn_blocking(move || -> Result<RepairStepOutcome> {
                let (merged, ssh_entries) = find_merged_host(&host_id)?;
                let codex_home = crate::codex_home::default_codex_home_dir();
                repair_host_step(
                    &merged,
                    &ssh_entries,
                    &step_id,
                    &fix_action,
                    local_version.as_deref(),
                    &codex_home,
                    &live,
                )
            })
            .await??;
            Ok(json!({
                "status": "ok",
                "fixed": outcome.fixed,
                "message": outcome.message,
                "diagnostics": outcome.diagnostics,
                "needsDesktopReconnect": outcome.needs_desktop_reconnect
            }))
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
            let full_cleanup = payload["fullCleanup"].as_bool().unwrap_or(false);
            let host_ids = string_list(&payload, "hostIds");
            if host_ids.is_empty() {
                bail!("没有选中要删除的服务器");
            }
            let data = tokio::task::spawn_blocking(move || -> Result<Value> {
                let codex_running = !crate::watcher::find_codex_processes().is_empty();
                let context = RemovalContext::for_current_user()?;
                let merged = find_merged_hosts(&host_ids)?;
                let plans = removal_plans(&context, &merged, codex_running, full_cleanup)?;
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
            let full_cleanup = payload["fullCleanup"].as_bool().unwrap_or(false);
            let host_ids = string_list(&payload, "hostIds");
            if host_ids.is_empty() {
                bail!("没有选中要删除的服务器");
            }
            let (all_ok, results) = tokio::task::spawn_blocking(move || -> Result<_> {
                let codex_running = !crate::watcher::find_codex_processes().is_empty();
                let context = RemovalContext::for_current_user()?;
                let merged = find_merged_hosts(&host_ids)?;
                // 整批预检完成后再动文件。兼容旧调用方，带预览回执的界面必须逐项匹配。
                let plans = removal_plans(&context, &merged, codex_running, full_cleanup)?;
                if let Some(confirmed) = payload.get("confirmedPlans")
                    && confirmed != &serde_json::to_value(&plans)?
                {
                    bail!("清理范围已变化，请重新预览后确认");
                }
                let store = SettingsStore::default();
                let mut settings = store.load()?;
                let mut results = Vec::with_capacity(merged.len());
                for (item, plan) in merged.iter().zip(&plans) {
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
                    let mut removed = Vec::new();
                    match server_removal::execute_host_removal(
                        &context, conn, plan, item.in_codex_state && !codex_running,
                        full_cleanup, &mut removed,
                    ) {
                        Ok(()) => {
                            settings.hidden_servers.retain(|id| id != &conn.host_id);
                            let alias = conn.alias.as_deref().map(str::trim).filter(|v| !v.is_empty());
                            if let Some(alias) = alias {
                                settings.managed_ssh_tunnels.retain(|t| t.alias != alias);
                            }
                            stop_managed_tunnels_for_alias(alias.unwrap_or(&conn.host_id));
                            if defer_global
                                && !settings.pending_removed_servers.contains(&conn.host_id)
                            {
                                settings.pending_removed_servers.push(conn.host_id.clone());
                            }
                            results.push(json!({
                                "hostId": conn.host_id,
                                "displayName": display_name,
                                "ok": true,
                                "pending": defer_global,
                                "message": if defer_global {
                                    "本机配置已清理，连接记录将在下次通过 codex-max 启动 Codex 前移除。"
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
                            "message": if removed.is_empty() { error.to_string() } else {
                                format!("已部分清理，备份位于 {}。{}", context.trash_dir.display(), error)
                            },
                            "removed": removed
                        })),
                    }
                }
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
                "message": if all_ok { "已清除所选 SSH 记录。" } else { "部分服务器删除失败。" },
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
    fn editing_an_alias_uses_ssh_config_instead_of_stale_codex_fields() {
        let home = tempfile::tempdir().unwrap();
        let native = json!({"codex-managed-remote-connections":[{
            "hostId":"remote-ssh-discovered:gpu", "alias":"gpu",
            "hostname":"old.example", "sshPort":2222, "identity":"old-key"
        }]});
        fs::write(home.path().join(".codex-global-state.json"), native.to_string()).unwrap();
        let entries = parse_ssh_config_entries("Host gpu\n  HostName current.example\n  User deploy\n");
        let items = list_merged_connections(home.path(), &entries, &HashSet::new()).unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0].in_codex_state);
        assert_eq!(items[0].hostname, "current.example");
        assert_eq!(items[0].user, "deploy");
        assert_eq!(items[0].port, None);
        assert_eq!(items[0].identity, "");
        let native_only = list_merged_connections(home.path(), &[], &HashSet::new()).unwrap();
        assert_eq!(native_only[0].hostname, "old.example");
        assert_eq!(native_only[0].port, Some(2222));
        assert_eq!(native_only[0].identity, "old-key");
    }

    #[test]
    fn explicit_default_port_survives_later_wildcard_defaults() {
        let req = SshHostUpsertRequest {
            alias: "gpu".into(), hostname: "example.com".into(),
            original_alias: Some("gpu".into()), port: Some(22), ..Default::default()
        };
        let updated = upsert_ssh_config_text("Host gpu\n  Port 2200\nHost *\n  Port 2222\n", &req).unwrap();
        assert_eq!(parse_ssh_config_entries(&updated)[0].port, Some(22));
        assert!(updated.ends_with("Host *\n  Port 2222\n"));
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
                ..Default::default()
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
    fn settings_missing_on_the_remote_are_reported_and_synced() {
        let home = tempfile::tempdir().unwrap();
        fs::write(
            home.path().join("config.toml"),
            "model_context_window = 1000000\nmodel_auto_compact_token_limit = 900000\npersonality = \"pragmatic\"\n",
        )
        .unwrap();
        let local = checked_local_model_summary(home.path()).unwrap();
        let remote = "# 服务器\npersonality = \"friendly\" # 保留\ntool_output_token_limit = 5\n\n[projects.\"/root\"]\ntrust_level = \"trusted\"\n";
        let probe = |config: &str| parse_remote_diagnosis(&format!("__CMX_CFG__\n{config}"));
        let ok = || DiagnosticStep { status: "ok".into(), ..skipped_step("models", "", "") };

        let step = with_settings_diff(ok(), &probe(remote), &local);
        assert_eq!(step.status, "warn");
        assert_eq!(step.fix_action.as_deref(), Some("models_sync"));
        assert!(step.detail.contains("上下文窗口：本机 1000000 / 远端 未设置"), "{}", step.detail);
        assert!(step.detail.contains("工具输出上限：本机 未设置 / 远端 5"), "{}", step.detail);

        let (synced, _) = plan_model_sync(remote, &local, &Default::default(), false).unwrap();
        let table: toml::Table = toml::from_str(&synced).unwrap();
        assert_eq!(table["model_context_window"].as_integer(), Some(1_000_000));
        assert!(!table.contains_key("tool_output_token_limit"));
        assert!(synced.contains("# 服务器") && synced.contains("# 保留") && synced.contains("trust_level"));
        assert_eq!(with_settings_diff(ok(), &probe(&synced), &local).status, "ok");
        // 下划线写法是同一个值；读不到本机配置时不下结论。
        let underscored = synced.replace("1000000", "1_000_000");
        assert_eq!(with_settings_diff(ok(), &probe(&underscored), &local).status, "ok");
        assert_eq!(with_settings_diff(ok(), &probe(remote), &LocalModelSummary::default()).status, "ok");
    }

    #[test]
    fn model_sync_preflights_profiles_and_types_before_upload() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("config.toml");
        assert!(checked_local_model_summary(home.path()).is_err());
        for bad in ["model_context_window='100'", "personality=1", "tool_output_token_limit=[]", "profile='missing'"] {
            fs::write(&path, bad).unwrap();
            assert!(checked_local_model_summary(home.path()).is_err(), "{bad}");
            assert!(plan_model_sync(bad, &Default::default(), &Default::default(), true).is_err(), "{bad}");
        }
        fs::write(&path, "model='new'\nprofile='work'\nmodel_context_window=10\n[profiles.work]\nmodel_context_window=100\n").unwrap();
        let local = checked_local_model_summary(home.path()).unwrap();
        let plan = |text: &str| plan_model_sync(text, &local, &Default::default(), true);
        let remote = "model='old' # note\nprofile='work'\nmodel_context_window=20\napproval_policy='never'\nsandbox_mode='read-only'\n[profiles.work]\nmodel_context_window=100\n";
        let (updated, target) = plan(remote).unwrap();
        let parsed: toml::Table = toml::from_str(&updated).unwrap();
        assert_eq!(parsed["model_catalog_json"].as_str(), target.as_deref());
        assert_eq!(parsed["model"].as_str(), Some("new"));
        assert_eq!(parsed["model_context_window"].as_integer(), Some(20));
        assert!(updated.contains("# note") && updated.contains("approval_policy='never'") && updated.contains("sandbox_mode='read-only'"));
        assert_eq!(plan(&updated).unwrap().0, updated);
        assert!(plan(&remote.replace("=100", "=200")).is_err());
        assert!(plan(&format!("{remote}personality='friendly'\n")).is_err());
        assert!(parse_live_model_context(&json!({"liveLocalModels": [{"id":"a"}, {}]})).is_err());
        assert!(parse_live_model_context(&json!({"liveLocalModels": []})).is_err());
        assert_eq!(reload_remote_app_server(&Default::default(), &Default::default(), None).unwrap(), RemoteReloadResult::NeedsDesktopReconnect);
    }

    #[cfg(unix)]
    #[test]
    fn remote_probe_reads_long_catalog_without_truncation() {
        let dir = tempfile::tempdir().unwrap();
        let ids: Vec<_> = (0..150).map(|i| format!("model-{i}")).collect();
        fs::write(dir.path().join("list.json"), serde_json::to_vec(&ids).unwrap()).unwrap();
        fs::write(dir.path().join("inactive.json"), r#"["wrong"]"#).unwrap();
        let cfg = format!("profile='work'\nmodel='name#1'\nsecret='private-value'\nmodel_catalog_json='~/inactive.json'\n{}[profiles.\"work\"]\nmodel_catalog_json='~/list.json'\nmodel_context_window=1_000_000\n[profiles.next]\nmodel_catalog_json='~/inactive.json'\n",
            (0..100).map(|i| format!("[projects.p{i}]\n")).collect::<String>());
        fs::write(dir.path().join("config.toml"), cfg).unwrap();
        // 只执行配置与目录探测片段，不查询主机进程、端口或启动 Codex。
        let script = diagnose_remote_script();
        let config = &script[script.find("echo __CMX_CFG__").unwrap()..script.find("echo __CMX_PORTS__").unwrap()];
        let models = &script[script.find("echo __CMX_MODELS__").unwrap()..];
        for config in [config.to_string(), config.replace("python3 -I - ", "false ")] {
            let out = Command::new("sh").arg("-c").arg(format!("{config}\n{models}"))
                .env("CH", dir.path()).env("HOME", dir.path()).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            let text = String::from_utf8(out.stdout).unwrap();
            assert!(!text.contains("private-value"));
            let diag = parse_remote_diagnosis(&text);
            assert_eq!(diag.config_model, "name#1");
            assert_eq!(diag.config_settings["model_context_window"], "1000000");
            assert_eq!(diag.remote_models, ids.iter().cloned().collect(), "{text}");
        }
    }

    /// AutoDL 容器没有 ss / netstat，曾把正常监听的代理端口误报成未监听。
    #[cfg(unix)]
    #[test]
    fn port_probe_falls_back_to_proc_net_tcp() {
        let script = remote_listening_ports!();
        let start = script.find("  awk '$4==\"0A\"").unwrap();
        let line = script[start..].lines().next().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let table = dir.path().join("tcp");
        fs::write(
            &table,
            "  sl  local_address rem_address   st\n   0: 0100007F:0D61 00000000:0000 0A\n   1: 0100007F:1F90 0100007F:0D61 01\n",
        )
        .unwrap();
        let line = line.replace("/proc/net/tcp /proc/net/tcp6", "tcp");
        let out = Command::new("sh").current_dir(dir.path()).arg("-c").arg(&line).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let diag = parse_remote_diagnosis(&format!("__CMX_PORTS__\n{}", String::from_utf8_lossy(&out.stdout)));
        assert_eq!(diag.listening_ports, HashSet::from([3425]));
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
[model_providers.old_unused]
base_url = \"http://127.0.0.1:9999/v1\"
[model_providers.magpie]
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
        // 多供应商 config.toml 必须选中当前生效 model_provider 的 base_url，而不是前面无关段的。
        assert_eq!(diag.config_base_url, "http://127.0.0.1:18890/v1");
        assert!(diag.defined_providers.contains("magpie"));
        assert!(diag.remote_models.contains("gpt-5"));

        let conn = RemoteConnection {
            alias: Some("gpu".into()),
            host_id: "remote-ssh-discovered:gpu".into(),
            ..Default::default()
        };
        let aliases: HashSet<String> = ["gpu".to_string()].into_iter().collect();

        let codex_ok = build_codex_step(&diag, Some("0.104.2"));
        assert_eq!(codex_ok.status, "ok");
        assert_eq!(codex_ok.fix_action, None);

        let codex_mismatch = build_codex_step(&diag, Some("0.176.0-alpha.10"));
        assert_eq!(codex_mismatch.status, "warn");
        assert_eq!(codex_mismatch.fix_action.as_deref(), Some("codex_align"));
        assert!(codex_mismatch.fix_command.unwrap().contains("0.176.0-alpha.10"));

        let mut local_summary = LocalModelSummary {
            model: "gpt-5".into(),
            provider: "magpie".into(),
            base_url: "http://127.0.0.1:3425/v1".into(),
            catalog_path: Some(PathBuf::from("/tmp/local-models.json")),
            ..Default::default()
        };
        local_summary.catalog_models.insert("gpt-5".into());
        local_summary.catalog_models.insert("o3".into());
        local_summary.catalog_models.insert("o4-mini".into());

        let tunnel_step = build_tunnel_step(
            &diag,
            &LocalTunnelInfo {
                remote_forwards: vec![],
                launch_agents: vec![LocalLaunchAgent {
                    label: "com.codex2autodl.tunnel.gpu.proxy.18890".into(),
                    port: 18890,
                    loaded: true,
                    plist_path: PathBuf::from("/tmp/codex2autodl-gpu-proxy-18890.plist"),
                }],
            },
            &local_summary,
            &conn,
            &aliases,
        );
        assert_eq!(tunnel_step.status, "error");
        assert_eq!(tunnel_step.fix_action.as_deref(), Some("tunnel_restart"));
        assert!(
            tunnel_step
                .fix_command
                .unwrap()
                .contains("launchctl kickstart -k \"gui/$(id -u)/com.codex2autodl.tunnel.gpu.proxy.18890\"")
        );

        // 当本机守护端口与远端 base_url 端口不一致时，展示并执行精准的 ssh -fN -R 反向隧道命令。
        let tunnel_fallback = build_tunnel_step(
            &diag,
            &LocalTunnelInfo {
                remote_forwards: vec![],
                launch_agents: vec![LocalLaunchAgent {
                    label: "com.codex2autodl.tunnel.gpu.proxy.3425".into(),
                    port: 3425,
                    loaded: true,
                    plist_path: PathBuf::from("/tmp/codex2autodl-gpu-proxy-3425.plist"),
                }],
            },
            &local_summary,
            &conn,
            &aliases,
        );
        assert_eq!(tunnel_fallback.fix_action.as_deref(), Some("tunnel_restart"));
        assert!(
            tunnel_fallback
                .fix_command
                .unwrap()
                .contains("-R 127.0.0.1:18890:127.0.0.1:3425 gpu")
        );

        let models_step = build_models_step(
            &diag,
            &local_summary,
            &LiveModelContext::default(),
            &conn,
            &aliases,
        );
        assert_eq!(models_step.status, "warn");
        assert!(models_step.detail.contains("o4-mini"));
        assert_eq!(models_step.fix_action.as_deref(), Some("models_sync"));
        assert!(
            models_step
                .fix_command
                .unwrap()
                .starts_with("scp /tmp/local-models.json gpu:")
        );

        // 磁盘已一致，但远端常驻 app-server 仍缓存旧模型时，不能误报绿色，必须标 warn 并提示重载。
        let mut synced_diag = parse_remote_diagnosis(sample);
        synced_diag.remote_models = ["gpt-5", "o3"].into_iter().map(str::to_string).collect();
        let live_stale = LiveModelContext {
            local_models: Some(vec![
                LiveModelInfo { id: "gpt-5".into(), ..Default::default() },
                LiveModelInfo { id: "o3".into(), ..Default::default() },
            ]),
            remote_models: Some(vec![
                LiveModelInfo { id: "gpt-5".into(), ..Default::default() },
                LiveModelInfo { id: "o3".into(), ..Default::default() },
                LiveModelInfo { id: "stale-old-model".into(), ..Default::default() },
            ]),
            remote_idle: Some(true),
        };
        let stale_step = build_models_step(&synced_diag, &local_summary, &live_stale, &conn, &aliases);
        assert_eq!(stale_step.status, "warn");
        assert!(stale_step.summary.contains("未更新"));
        assert!(stale_step.detail.contains("stale-old-model"));
        assert_eq!(stale_step.fix_action.as_deref(), Some("models_sync"));

        // 实时列表动态增删模型时，生成的 catalog 字节严格与本机实时列表 1:1 一致（新增保留、删减剔除）。
        let dynamic_bytes = build_synced_catalog_bytes(
            &local_summary,
            Some(&[
                LiveModelInfo {
                    id: "auto/gpt-6.2-sol".into(),
                    display_name: "GPT 6.2 Sol".into(),
                    ..Default::default()
                },
                LiveModelInfo {
                    id: "auto/hidden-test".into(),
                    hidden: true,
                    ..Default::default()
                },
            ]),
        )
        .unwrap()
        .unwrap();
        let parsed_dyn: Value = serde_json::from_slice(&dynamic_bytes).unwrap();
        let dyn_models = parsed_dyn["models"].as_array().unwrap();
        assert_eq!(dyn_models.len(), 2);
        assert_eq!(dyn_models[0]["slug"], "auto/gpt-6.2-sol");
        assert_eq!(dyn_models[0]["visibility"], "list");
        assert_eq!(dyn_models[1]["slug"], "auto/hidden-test");
        assert_eq!(dyn_models[1]["visibility"], "hide");
    }

    #[test]
    fn parses_launch_agent_label_and_updates_top_level_toml_safely() {
        let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.codex2autodl.tunnel.tencent-vps.proxy.3425</string>
</dict>
</plist>"#;
        assert_eq!(
            parse_plist_label(plist).as_deref(),
            Some("com.codex2autodl.tunnel.tencent-vps.proxy.3425")
        );
        assert_eq!(parse_plist_label("<key>Label</key><string>bad label;rm</string>"), None);

        let cfg = "model = \"old\"\r\nmodel_provider = \"magpie\"\r\n\r\n[model_providers.magpie]\r\nbase_url = \"http://127.0.0.1:3425/v1\"\r\n";
        let added = upsert_top_level_toml_key(cfg, "model_catalog_json", Some("/home/u/.codex/m.json")).unwrap();
        // toml_edit 保留段前空行，按 TOML 层级校验新增键的位置。
        let parsed: toml::Value = toml::from_str(&added).unwrap();
        assert_eq!(parsed["model_catalog_json"].as_str(), Some("/home/u/.codex/m.json"));
        assert_eq!(parsed["model_providers"]["magpie"]["base_url"].as_str(), Some("http://127.0.0.1:3425/v1"));
        assert_eq!(added.matches('\n').count(), added.matches("\r\n").count());
        let replaced = upsert_top_level_toml_key(&added, "model", Some("gpt-5")).unwrap();
        assert!(replaced.contains("model = \"gpt-5\"\r\n"));
        assert!(!replaced.contains("model = \"old\""));
        let removed = upsert_top_level_toml_key(&replaced, "model_catalog_json", None).unwrap();
        assert!(!removed.contains("model_catalog_json"));
        assert!(removed.contains("base_url = \"http://127.0.0.1:3425/v1\""));
        assert_eq!(removed.matches('\n').count(), removed.matches("\r\n").count());

        assert!(build_codex_repair_script(Some("0.176.0-alpha.10")).is_ok());
        assert!(build_codex_repair_script(Some("0.176.0; rm -rf /")).is_err());
    }

    #[test]
    fn adding_alias_rejects_equals_case_and_comments_without_modifying_another_block() {
        let req = SshHostUpsertRequest { alias: "stay".into(), hostname: "new.example".into(), ..Default::default() };
        for line in ["Host=stay", "hOsT = Stay", "HOST STAY # sample notes", "Host \"stay\""] {
            let cfg = format!("{line}\n  HostName old.example\n");
            assert!(upsert_ssh_config_text(&cfg, &req).is_err(), "{cfg}");
        }
        let aliases = server_panel::parse_ssh_config_aliases("Host=stay # comment words\n");
        assert_eq!(aliases, HashSet::from(["stay".into()]));
    }

    #[test]
    fn editing_one_shared_alias_preserves_both_hosts_and_order() {
        let original = "Host=stay other # group\n  HostName old.example\n  ProxyJump bastion\n  RemoteForward 9000 localhost:9000\n  IdentityFile ~/.ssh/a\n  IdentityFile ~/.ssh/b\nHost *\n  User default\n";
        let req = SshHostUpsertRequest {
            original_alias: Some("stay".into()), alias:"stay".into(), hostname:"new.example".into(),
            user:"alice".into(), identity:"~/.ssh/new".into(), ..Default::default()
        };
        let updated = upsert_ssh_config_text(original, &req).unwrap();
        assert_eq!(updated.matches("ProxyJump bastion").count(), 2, "{updated}");
        assert_eq!(updated.matches("RemoteForward 9000").count(), 2);
        assert_eq!(updated.matches("IdentityFile ~/.ssh/b").count(), 2);
        assert_eq!(updated.matches("IdentityFile ~/.ssh/a").count(), 1);
        assert!(updated.contains("Host other # group\n  HostName old.example"));
        assert!(updated.contains("Host stay\n  HostName new.example"));
        assert!(updated.find("Host stay").unwrap() < updated.find("Host *").unwrap());
        assert!(upsert_ssh_config_text("Host stay *.demo\n User me\n", &req).is_err());
    }

    #[test]
    fn pasted_ssh_options_preserve_windows_paths_and_reject_bad_values() {
        let parsed = parse_ssh_command_input(r#"ssh -i "C:\Users\demo\my key" -lubuntu -o Port=2222 host"#).unwrap();
        assert_eq!(parsed.identity, r"C:\Users\demo\my key");
        assert_eq!(parsed.user, "ubuntu");
        assert_eq!(parsed.port, 2222);
        let parsed = parse_ssh_command_input(r"ssh -oIdentityFile=C:\Users\demo\key host").unwrap();
        assert_eq!(parsed.identity, r"C:\Users\demo\key");
        for raw in ["ssh -o Port=70000 host", "ssh -oPort=0 host", "ssh host -i", "ssh -l", "ssh host:99999", "ssh host -i \"abc"] {
            assert!(parse_ssh_command_input(raw).is_err(), "{raw}");
        }
    }


    fn upsert_top_level_toml_key(contents: &str, key: &str, value: Option<&str>) -> Result<String> {
        let table: toml::Table = toml::from_str(contents)?;
        checked_model_profile(&table, "远端")?;
        edit_model_config(contents, table, BTreeMap::from([(key, value.map(toml::Value::from))]))
    }

    #[test]
    fn model_sync_never_edits_instructions_or_nested_keys() {
        let input = r#"developer_instructions = """
keep this snippet:
model = "inside instructions"
"""
model = "old" # user note
[profiles.worker]
model = "nested"
"#;
        let updated = upsert_top_level_toml_key(input, "model", Some("new")).unwrap();
        let before: toml::Value = toml::from_str(input).unwrap();
        let after: toml::Value = toml::from_str(&updated).unwrap();
        assert_eq!(before["developer_instructions"], after["developer_instructions"]);
        assert_eq!(after["profiles"], before["profiles"]);
        assert_eq!(after["model"].as_str(), Some("new"));
        assert!(updated.contains("# user note"));
    }

    #[test]
    fn model_sync_rejects_broken_config_and_preserves_comments() {
        assert!(upsert_top_level_toml_key("model = [", "model", Some("new")).is_err());
        assert!(upsert_top_level_toml_key("[model]\nkey = 1", "model", Some("new")).is_err());
        let contents = "# comment\n[profiles.p]\nmodel = 'keep'\n";
        assert_eq!(upsert_top_level_toml_key(contents, "model", None).unwrap(), contents);
        let home = tempfile::tempdir().unwrap();
        fs::write(home.path().join("config.toml"), "model = [").unwrap();
        assert!(checked_local_model_summary(home.path()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn remote_config_scripts_refuse_failed_reads_backups_and_stale_writes() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("config.toml");
        let old = "model = 'before'\n[projects.test]\nlabel = 'keep'\n";
        let new = upsert_top_level_toml_key(old, "model", Some("after")).unwrap();
        let run = |script: &str, stdin: &str| {
            let mut child = Command::new("/bin/sh")
                .env("CODEX_HOME", home.path()).arg("-c").arg(script)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
            child.wait_with_output().unwrap()
        };
        assert_eq!(run(READ_REMOTE_CONFIG, "").stdout, b"missing\n");
        let catalog = home.path().join("models.json");
        let upload = remote_catalog_write_script(catalog.to_str().unwrap(), 3);
        assert!(run(&upload, "old").status.success());
        assert!(!run(&upload, "x").status.success());
        let concurrent = format!("cat() {{ printf edit > \"$TARGET\"; command cat; }}\n{upload}");
        assert!(!run(&concurrent, "new").status.success());
        assert_eq!(fs::read_to_string(&catalog).unwrap(), "edit");
        assert!(run(&upload, "new").status.success());
        assert_eq!(fs::read_to_string(&catalog).unwrap(), "new");
        assert!(!run(&remote_catalog_write_script(path.to_str().unwrap(), 3), "bad").status.success());
        let create = remote_config_write_script(None, old);
        assert!(run(&create, old).status.success());
        assert!(!run(&create, old).status.success());
        assert_eq!(run(READ_REMOTE_CONFIG, "").stdout, format!("present\n{old}").as_bytes());
        assert!(!run(&format!("cat() {{ return 1; }}\n{READ_REMOTE_CONFIG}"), "").status.success());
        let script = remote_config_write_script(Some(old), &new);
        assert!(!run(&format!("cp() {{ return 1; }}\n{script}"), &new).status.success());
        assert!(!run(&script, "truncated").status.success());
        assert_eq!(fs::read_to_string(&path).unwrap(), old);
        fs::write(&path, "# changed by user").unwrap();
        assert!(!run(&script, &new).status.success());
        assert_eq!(fs::read_to_string(&path).unwrap(), "# changed by user");
        fs::write(&path, old).unwrap();
        let written = run(&script, &new);
        assert!(written.status.success(), "{}", String::from_utf8_lossy(&written.stderr));
        assert_eq!(fs::read_to_string(&path).unwrap(), new);
        assert!(fs::read_dir(home.path()).unwrap().flatten().any(|e| {
            e.file_name().to_string_lossy().starts_with("config.toml.bak.")
                && fs::read_to_string(e.path()).unwrap() == old
        }));
    }

    #[test]
    fn rename_ssh_config_alias_updates_in_place_and_preserves_directives() {
        let before = "# header\nHost connect-34215\n  HostName connect.westd.seetacloud.com\n  User root\n  Port 34215\n  ServerAliveInterval 30\n\nHost other\n  HostName 1.2.3.4\n";
        let after = rename_ssh_config_alias(before, "connect-34215", "diziyuan").unwrap();
        assert!(after.contains("Host diziyuan\n  HostName connect.westd.seetacloud.com\n  User root\n  Port 34215\n  ServerAliveInterval 30\n"));
        assert!(!after.contains("connect-34215"));
        assert!(after.contains("Host other\n  HostName 1.2.3.4\n"));
        // 冲突别名拒绝覆盖
        assert!(rename_ssh_config_alias(before, "connect-34215", "other").is_err());
        // 不存在的别名报错
        assert!(rename_ssh_config_alias(before, "missing", "new-name").is_err());
        // 同名无变化
        assert_eq!(rename_ssh_config_alias(before, "other", "other").unwrap(), before);
        // 共享多别名 Host 行只拆分目标别名，不影响兄弟主机
        let shared = "Host alpha beta\n  HostName example.com\n  Port 2222\n";
        let split = rename_ssh_config_alias(shared, "alpha", "gamma").unwrap();
        assert!(split.contains("Host beta\n  HostName example.com\n  Port 2222\nHost gamma\n  HostName example.com\n  Port 2222\n"));
    }

    #[test]
    fn rename_refuses_a_collision_with_a_codex_only_record() {
        let dir = tempfile::tempdir().unwrap();
        let state = json!({ (server_panel::CONNECTIONS_KEY): [
            {"hostId":"remote-ssh-discovered:old", "alias":"old"},
            {"hostId":"remote-ssh-codex-managed:existing", "alias":"existing"}
        ] });
        fs::write(dir.path().join(".codex-global-state.json"), state.to_string()).unwrap();
        assert!(check_rename_destination(dir.path(), "remote-ssh-discovered:old", "EXISTING").is_err());
        check_rename_destination(dir.path(), "remote-ssh-discovered:old", "unrelated").unwrap();
    }

    #[test]
    fn both_rename_paths_reject_changes_to_effective_ssh_rules() {
        let named = "Host old\n  HostName one.example\n  Port 2222\n  User alice\n";
        let edit = |cfg: &str, alias: &str| upsert_ssh_config_text(cfg, &SshHostUpsertRequest {
            original_alias: Some("old".into()), alias: alias.into(), hostname: "one.example".into(),
            port: Some(2222), user: "alice".into(), ..Default::default()
        });
        for prefix in [
            "Host prod-*\n  HostName two.example\n",
            "Host p?od-* backup\n  Port 2200\n  User other\n",
            "Host o*\n  User service\n",
            "Host * !prod-*\n  ProxyJump bastion\n",
            "Host PROD-*\n  IdentityFile ~/.ssh/other\n",
            "Host pre*st prod-*st\n  RemoteForward 9000 localhost:9000\n",
            "Include hosts/*.conf\n",
            "Match originalhost prod-*\n  HostName two.example\n",
        ] {
            let cfg = format!("{prefix}{named}");
            for result in [rename_ssh_config_alias(&cfg, "old", "prod-test"), edit(&cfg, "prod-test")] {
                assert!(result.is_err(), "unsafe rename accepted: {cfg}");
            }
        }
        let cfg = format!("{named}Host prod-*\n  Port 2200\n");
        let clear_port = SshHostUpsertRequest {
            original_alias: Some("old".into()), alias: "prod-test".into(),
            hostname: "one.example".into(), ..Default::default()
        };
        assert!(upsert_ssh_config_text(&cfg, &clear_port).is_err());
        for cfg in [
            format!("{named}Host prod-*\n  HostName two.example\n  Port 3333\n"),
            format!("Host prod-* !prod-test\n  Port 2200\n{named}"),
            format!("Host dev-*\n  HostName two.example\n{named}"),
            format!("Host *\n  ServerAliveInterval 30\n{named}"),
        ] {
            rename_ssh_config_alias(&cfg, "old", "prod-test").unwrap();
            edit(&cfg, "prod-test").unwrap();
        }
    }

    #[test]
    fn rename_pins_implicit_target_and_preserves_shared_blocks() {
        for cfg in ["Host old.example", "Host old.example\n", "Host old.example # comment\r\n  Port 2022\r\n"] {
            let next = rename_ssh_config_alias(cfg, "old.example", "new").unwrap();
            let hosts = parse_ssh_config_entries(&next);
            assert_eq!(hosts.len(), 1);
            assert_eq!(hosts[0].hostname.as_deref(), Some("old.example"), "{next:?}");
            if cfg.contains('\r') {
                assert!(next.contains("# comment\r\n  HostName old.example\r\n"));
                assert_eq!(hosts[0].port, Some(2022));
            }
        }
        let shared = "Host old sibling\n  User tester\nHost *\n  ServerAliveInterval 20\n";
        let next = rename_ssh_config_alias(shared, "old", "new").unwrap();
        assert_eq!(next, "Host sibling\n  User tester\nHost new\n  HostName old\n  User tester\nHost *\n  ServerAliveInterval 20\n");
        let explicit = "Host old\n  hOStNaME=target.example # keep\n";
        assert_eq!(rename_ssh_config_alias(explicit, "old", "new").unwrap(),
                   "Host new\n  hOStNaME=target.example # keep\n");
        for cfg in ["Host old\n  HostName %h.company.test\n", "Host old\nHost *\n  HostName gateway\n", "Include hosts/*.conf\nHost old\n"] {
            assert!(rename_ssh_config_alias(cfg, "old", "new").is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn rename_keeps_openssh_destination() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join("ssh config");
        let effective = |name: &str, input: &str| {
            fs::write(&config, input).unwrap();
            let output = Command::new("ssh").args(["-G", "-F"]).arg(&config).arg(name).output().unwrap();
            assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
            String::from_utf8(output.stdout).unwrap().lines()
                .filter(|l| ["hostname ", "user ", "port "].iter().any(|p| l.starts_with(p)))
                .map(str::to_owned).collect::<Vec<_>>()
        };
        let original = "Host before.example sibling\n  User tester\n  Port 2233\n";
        let after = rename_ssh_config_alias(original, "before.example", "after").unwrap();
        let expected = effective("before.example", original);
        assert!(expected.contains(&"hostname before.example".to_string()));
        assert_eq!(expected, effective("after", &after));
        assert_eq!(effective("sibling", original), effective("sibling", &after));
    }

    #[cfg(unix)]
    #[test]
    fn shutdown_and_removal_invalidate_probes_and_reap_even_unverified_tunnels() {
        let sup = ManagedTunnelSupervisor::default();
        let key = ("test".to_owned(), 1337);
        let launch = || Ok(Command::new("sleep").arg("60").spawn()?);
        let mut state = sup.state.lock().unwrap();
        let old_revision = state.revision;
        let pid = state.launch(old_revision, key.clone(), 1234, false, false, launch).unwrap();
        state.remove_alias("test");
        assert!(state.children.is_empty());
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, -1);
        assert!(state.launch(old_revision, key.clone(), 1234, false, false,
            || panic!("deleted alias must not be restarted")).is_err());
        let current = state.revision;
        let pid = state.launch(current, key.clone(), 1234, true, true, launch).unwrap();
        assert!(state.launch(current, key.clone(), 1234, false, false,
            || panic!("duplicate launch")).is_err());
        drop(state);
        shutdown_tunnels(&sup);
        assert_eq!(unsafe { libc::kill(pid as i32, 0) }, -1);
        let mut state = sup.state.lock().unwrap();
        assert!(state.children.is_empty() && state.next_retry.is_empty());
        for manual in [true, false] {
            assert!(state.launch(current, key.clone(), 1234, manual, false,
                || panic!("spawned after shutdown")).is_err());
        }
    }

    #[test]
    fn fresh_remote_missing_local_loopback_gateway_is_flagged_and_synced_without_secrets() {
        let home = tempfile::tempdir().unwrap();
        fs::write(
            home.path().join("magpie-models.json"),
            r#"{"models":[{"slug":"group/kimi-k3.2-flash"}]}"#,
        )
        .unwrap();
        fs::write(
            home.path().join("config.toml"),
            format!(
                "model_provider = \"magpie\"\nmodel = \"group/kimi-k3.2-flash\"\nmodel_catalog_json = {:?}\n\n[model_providers.magpie]\nname = \"local-gw\"\nbase_url = \"http://127.0.0.1:3425/v1\"\nwire_api = \"responses\"\nexperimental_bearer_token = \"super-secret-token\"\nhttp_headers = {{ Authorization = \"Bearer secret\" }}\ncapabilities = {{ remote_compaction = \"v2\" }}\n",
                home.path().join("magpie-models.json").to_string_lossy()
            ),
        )
        .unwrap();
        let local = checked_local_model_summary(home.path()).unwrap();
        assert_eq!(local.provider, "magpie");
        assert!(local.loopback_provider.is_some());

        // 模拟新开容器（如 Colab）：目录已同步，但没有 model_provider、[model_providers.magpie] 与 3425 监听端口。
        let fresh_remote_cfg = "model = \"group/kimi-k3.2-flash\"\nmodel_catalog_json = \"/root/.codex/magpie-models.json\"\n";
        let diag_before = parse_remote_diagnosis(&format!(
            "__CMX_GW__\nCODEX_HOME=/root/.codex\nREMOTE_GATEWAY=0\n__CMX_CFG__\n{fresh_remote_cfg}__CMX_PORTS__\n127.0.0.1:22\n__CMX_MODELS__\ngroup/kimi-k3.2-flash\n"
        ));
        let conn = RemoteConnection {
            alias: Some("colabt4".into()),
            host_id: "remote-ssh-discovered:colabt4".into(),
            ..Default::default()
        };
        let aliases: HashSet<String> = ["colabt4".to_string()].into_iter().collect();

        let empty_tunnel = LocalTunnelInfo {
            remote_forwards: vec![],
            launch_agents: vec![],
        };

        // 第 3 步不能误报“默认直连模式”绿灯，应提示未建立本机网关反向隧道并可一键修复。
        let tunnel_before = build_tunnel_step(&diag_before, &empty_tunnel, &local, &conn, &aliases);
        assert_eq!(tunnel_before.status, "warn");
        assert_eq!(tunnel_before.fix_action.as_deref(), Some("tunnel_restart"));
        assert!(tunnel_before.fix_command.unwrap().contains("-R 127.0.0.1:3425:127.0.0.1:3425 colabt4"));

        // 隧道打通后，即使远端还没写入 config.toml，第 3 步也应识别端口已监听并转绿。
        let mut diag_tunneled = parse_remote_diagnosis(&format!(
            "__CMX_GW__\nCODEX_HOME=/root/.codex\nREMOTE_GATEWAY=0\n__CMX_CFG__\n{fresh_remote_cfg}__CMX_PORTS__\n127.0.0.1:3425\n__CMX_MODELS__\ngroup/kimi-k3.2-flash\n"
        ));
        let tunnel_after = build_tunnel_step(&diag_tunneled, &empty_tunnel, &local, &conn, &aliases);
        assert_eq!(tunnel_after.status, "ok");

        // 第 4 步即使模型列表一致，也必须指出远端缺少供应商 magpie，并允许 models_sync。
        let models_before = build_models_step(&diag_before, &local, &LiveModelContext::default(), &conn, &aliases);
        assert_eq!(models_before.status, "warn");
        assert!(models_before.detail.contains("[model_providers.magpie]"), "{}", models_before.detail);
        assert_eq!(models_before.fix_action.as_deref(), Some("models_sync"));

        // 同步后的 config.toml 必须写入 model_provider 与非凭据 [model_providers.magpie]，绝不泄露 token / headers。
        let (synced, _) = plan_model_sync(fresh_remote_cfg, &local, &diag_before, true).unwrap();
        assert!(!synced.contains("super-secret-token"));
        assert!(!synced.contains("Bearer secret"));
        assert!(!synced.contains("http_headers"));
        let parsed: toml::Table = toml::from_str(&synced).unwrap();
        assert_eq!(parsed["model_provider"].as_str(), Some("magpie"));
        let mp = parsed["model_providers"]["magpie"].as_table().unwrap();
        assert_eq!(mp["base_url"].as_str(), Some("http://127.0.0.1:3425/v1"));
        assert_eq!(mp["wire_api"].as_str(), Some("responses"));
        assert_eq!(mp["capabilities"]["remote_compaction"].as_str(), Some("v2"));
        assert!(!mp.contains_key("experimental_bearer_token"));
        assert!(!mp.contains_key("requires_openai_auth"));

        // 写完后再体检，两步全绿。
        diag_tunneled = parse_remote_diagnosis(&format!(
            "__CMX_GW__\nCODEX_HOME=/root/.codex\nREMOTE_GATEWAY=0\n__CMX_CFG__\n{synced}\n__CMX_PORTS__\n127.0.0.1:3425\n__CMX_MODELS__\ngroup/kimi-k3.2-flash\n"
        ));
        assert_eq!(build_tunnel_step(&diag_tunneled, &empty_tunnel, &local, &conn, &aliases).status, "ok");
        assert_eq!(build_models_step(&diag_tunneled, &local, &LiveModelContext::default(), &conn, &aliases).status, "ok");

        // 远端已有自定义端口的 [model_providers.magpie] 时，绝不覆盖。
        let existing_custom = "model_provider = \"magpie\"\n[model_providers.magpie]\nbase_url = \"http://127.0.0.1:18890/v1\"\n";
        let (kept, _) = plan_model_sync(existing_custom, &local, &diag_before, true).unwrap();
        assert!(kept.contains("18890") && !kept.contains("3425"), "{kept}");

        // 非本地回环的外部供应商不自动复制，但仍应提示 warn。
        let mut ext_local = LocalModelSummary {
            model: "group/kimi-k3.2-flash".into(),
            provider: "ext".into(),
            base_url: "https://relay.example.com/v1".into(),
            ..Default::default()
        };
        ext_local.catalog_models.insert("group/kimi-k3.2-flash".into());
        let ext_step = build_models_step(&diag_before, &ext_local, &LiveModelContext::default(), &conn, &aliases);
        assert_eq!(ext_step.status, "warn");
        assert_eq!(ext_step.fix_action, None);
    }

    fn local_gateway_for_test(url: &str) -> LocalModelSummary {
        let home = tempfile::tempdir().unwrap();
        let config = format!(
            "model_provider='gw'\n[model_providers.gw]\nname='Local'\nbase_url='{url}'\ncapabilities={{remote_compaction='v2', api_key='private-key'}}\n"
        );
        fs::write(home.path().join("config.toml"), config).unwrap();
        checked_local_model_summary(home.path()).unwrap()
    }

    #[test]
    fn gateway_sync_does_not_export_url_credentials_or_arbitrary_capabilities() {
        let diag = ParsedRemoteDiagnosis::default();
        let local = local_gateway_for_test("http://127.0.0.1:3425/v1");
        let (config, _) = plan_model_sync("", &local, &diag, true).unwrap();
        assert!(config.contains("remote_compaction"));
        assert!(!config.contains("private-key"));
        for url in ["http://localhost:3425/v1?key=private", "http://127.0.0.1:3425/private/v1", "http://[::1]:3425/v1#private"] {
            let unsafe_local = local_gateway_for_test(url);
            assert!(unsafe_local.loopback_provider.is_none());
            let step = build_tunnel_step(&diag, &LocalTunnelInfo { remote_forwards: vec![], launch_agents: vec![] },
                &unsafe_local, &RemoteConnection::default(), &HashSet::new());
            assert!(!step.detail.contains("private"));
            assert!(step.fix_action.is_none());
        }
    }

    #[test]
    fn gateway_sync_preserves_explicit_remote_routes_and_ignores_inactive_entries() {
        let local = local_gateway_for_test("http://127.0.0.1:3425/v1");
        let tunnel = LocalTunnelInfo { remote_forwards: vec![], launch_agents: vec![] };
        let probe = |cfg: &str| parse_remote_diagnosis(&format!("__CMX_CFG__\n{cfg}"));
        let check = |diag: &ParsedRemoteDiagnosis| build_tunnel_step(diag, &tunnel, &local,
            &RemoteConnection::default(), &HashSet::new());
        for cfg in ["model_provider='other'\n[model_providers.other]\nbase_url='http://127.0.0.1:8888/v1'\n",
                    "model_provider='gw'\n[model_providers.gw]\nname='incomplete'\n",
                    "model_provider='other'\n[model_providers.other]\nbase_url='https://other.example/v1'\n",
                    "base_url='https://custom.example/v1'\n",
                    "profile='work'\n[profiles.work]\nmodel_provider='other'\n",
                    "model_provider='other'\n[model_providers.gw]\nbase_url='http://localhost:3333/v1'\n"] {
            let diag = probe(cfg);
            let step = build_models_step(&diag, &local, &LiveModelContext::default(),
                &RemoteConnection::default(), &HashSet::new());
            assert_eq!(step.fix_action, None, "{cfg}");
            assert!(plan_model_sync(cfg, &local, &diag, true).is_err());
            assert!(check(&diag).fix_action.is_none());
        }
        let marked = ParsedRemoteDiagnosis { remote_gateway_marker: true, ..Default::default() };
        assert!(plan_model_sync("", &local, &marked, true).is_err());
        let unused = "[model_providers.unused]\nbase_url='http://localhost:8888/v1'\n";
        let diag = probe(unused);
        assert_eq!(diag.config_base_url, "");
        assert!(check(&diag).summary.contains("3425"));
        let pending = probe(&format!("{unused}[model_providers.gw]\nbase_url='http://localhost:9191/v1'\n"));
        assert!(check(&pending).summary.contains("9191"));
        let builtin = LocalModelSummary { provider: "openai".into(), ..Default::default() };
        let step = build_models_step(&probe("model_provider='openai'"), &builtin,
            &LiveModelContext::default(), &RemoteConnection::default(), &HashSet::new());
        assert_eq!(step.status, "ok");
    }
}

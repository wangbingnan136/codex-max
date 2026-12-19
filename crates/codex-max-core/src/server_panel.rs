//! 「服务器面板」与「Skill 同步」的只读探测与本地实现。
//!
//! 主机清单来自 Codex 自己保存的 SSH 连接（只读，不写回）；远端状态用一个固定的
//! shell 脚本一次取回，命令只通过 argv 传递，主机名不会拼进本地 shell 字符串。

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const STATUS_ONLINE: &str = "online";
pub const STATUS_OFFLINE: &str = "offline";
pub const STATUS_NEED_PASSWORD: &str = "needPassword";

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const SKILL_TIMEOUT: Duration = Duration::from_secs(120);

const MEM_MARKER: &str = "__CMX_MEM__";
const GPU_MARKER: &str = "__CMX_GPU__";
const DISK_MARKER: &str = "__CMX_DISK__";

/// Codex 全局状态里的连接条目，SQLite 和旧版 JSON 共用相同字段。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConnection {
    #[serde(default)]
    pub alias: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub host_id: String,
    #[serde(default)]
    pub hostname: Option<String>,
    #[serde(default)]
    pub identity: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub ssh_port: Option<u16>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuStat {
    pub util_percent: u32,
    pub memory_used_mib: u64,
    pub memory_total_mib: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStats {
    pub gpus: Vec<GpuStat>,
    pub memory_used_kb: Option<u64>,
    pub memory_total_kb: Option<u64>,
    pub disk_used_kb: Option<u64>,
    pub disk_total_kb: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostProbe {
    pub status: String,
    pub stats: Option<RemoteStats>,
    pub error: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillComparison {
    pub name: String,
    /// missing / same / different
    pub status: String,
    pub local_hash: String,
    pub remote_hash: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCompareResult {
    pub skills: Vec<SkillComparison>,
    pub remote_only: Vec<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct SshTarget {
    pub(crate) host: String,
    pub(crate) port: Option<u16>,
    pub(crate) identity: Option<String>,
}

pub(crate) const STATE_DB: &str = ".codex-global-state.sqlite";
pub(crate) const CONNECTIONS_KEY: &str = "codex-managed-remote-connections";

/// SQLite 中的空数组也代表有效目录。仅在没有迁移该键时才读取旧文件，避免复活已删除的连接。
pub fn read_remote_connections(codex_home: &Path) -> Result<Vec<RemoteConnection>> {
    use rusqlite::{Connection, OpenFlags, OptionalExtension};
    let path = codex_home.join(STATE_DB);
    let raw: Option<String> = if path.try_exists()? {
        let db = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.query_row(
            "SELECT value FROM settings WHERE scope='global' AND key=?1",
            [CONNECTIONS_KEY],
            |r| r.get(0),
        )
        .optional()
        .context("读取 Codex SQLite 连接目录失败")?
    } else {
        None
    };
    let items = if let Some(text) = raw {
        serde_json::from_str::<Vec<serde_json::Value>>(&text)
            .context("Codex SQLite 连接目录格式异常")?
    } else {
        let path = codex_home.join(".codex-global-state.json");
        if !path.try_exists()? {
            return Ok(Vec::new());
        }
        let mut state: serde_json::Value = serde_json::from_slice(&fs::read(&path)?)
            .with_context(|| format!("{} 不是有效 JSON", path.display()))?;
        let Some(items) = state.get_mut(CONNECTIONS_KEY).and_then(serde_json::Value::as_array_mut) else {
            return Ok(Vec::new());
        };
        std::mem::take(items)
    };
    let mut seen = HashSet::new();
    Ok(items.into_iter()
        .filter_map(|item| serde_json::from_value::<RemoteConnection>(item).ok())
        .filter(|conn| !conn.host_id.trim().is_empty() && seen.insert(conn.host_id.clone()))
        .collect())
}

/// 解析 `~/.ssh/config` 里的 Host 别名；带通配符的规则不参与精确匹配。
pub fn parse_ssh_config_aliases(contents: &str) -> HashSet<String> {
    contents.lines()
        .filter_map(crate::ssh_config::host_tokens)
        .flatten()
        .filter(|alias| !alias.is_empty() && !alias.contains(['*', '?', '!']))
        .map(str::to_owned)
        .collect()
}

/// 本机 `~/.ssh/config` 的别名集合；读不到时返回空集合（条目里的 hostname 仍可直连）。
pub fn default_ssh_config_aliases() -> HashSet<String> {
    let Some(home) = crate::user_dirs::BaseDirs::new().map(|dirs| dirs.home_dir().to_path_buf())
    else {
        return HashSet::new();
    };
    fs::read_to_string(home.join(".ssh").join("config"))
        .map(|contents| parse_ssh_config_aliases(&contents))
        .unwrap_or_default()
}

fn non_empty(value: &Option<String>) -> Option<&str> {
    value.as_deref().map(str::trim).filter(|value| !value.is_empty())
}

pub(crate) fn resolve_ssh_target(conn: &RemoteConnection, aliases: &HashSet<String>) -> SshTarget {
    let alias = non_empty(&conn.alias);
    let hostname = non_empty(&conn.hostname);
    // 来自 ~/.ssh/config 的别名直接交给 ssh，端口与密钥由配置决定；
    // 手工连接的条目才用 hostname/port/identity。
    if let Some(alias) = alias
        && (aliases.contains(alias) || hostname.is_none())
    {
        return SshTarget {
            host: alias.to_string(),
            port: None,
            identity: None,
        };
    }
    if let Some(hostname) = hostname {
        return SshTarget {
            host: hostname.to_string(),
            port: conn.ssh_port,
            identity: non_empty(&conn.identity).map(str::to_string),
        };
    }
    SshTarget {
        host: conn
            .host_id
            .trim()
            .rsplit(':')
            .next()
            .unwrap_or_default()
            .to_string(),
        port: conn.ssh_port,
        identity: non_empty(&conn.identity).map(str::to_string),
    }
}

/// 行操作「复制 ssh 命令」展示的内容。
pub fn ssh_preview(conn: &RemoteConnection, aliases: &HashSet<String>) -> String {
    let target = resolve_ssh_target(conn, aliases);
    let mut command = String::from("ssh");
    if let Some(port) = target.port {
        command.push_str(&format!(" -p {port}"));
    }
    if let Some(identity) = &target.identity {
        command.push_str(&format!(" -i {}", shell_quote(identity)));
    }
    command.push(' ');
    command.push_str(&target.host);
    command
}

pub(crate) fn ssh_command(conn: &RemoteConnection, aliases: &HashSet<String>, remote: &str) -> Command {
    let target = resolve_ssh_target(conn, aliases);
    let mut command = Command::new("ssh");
    command
        .arg("-o")
        .arg("BatchMode=yes")
        .arg("-o")
        .arg("ConnectTimeout=5");
    if let Some(port) = target.port {
        command.arg("-p").arg(port.to_string());
    }
    if let Some(identity) = &target.identity {
        command.arg("-i").arg(identity);
    }
    // `--` 之后才是主机：以 `-` 开头的主机名（如 `-oProxyCommand=…`）不能被 ssh 当成选项。
    command.arg("--").arg(&target.host).arg(remote);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    command
}

/// 远端一次取回内存、GPU、家目录磁盘；输出用固定标记分段，便于解析。
pub fn stats_script() -> &'static str {
    r#"echo __CMX_MEM__
free -k 2>/dev/null | awk '$1=="Mem:"{print $2" "$3}'
echo __CMX_GPU__
if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null || echo none; else echo none; fi
echo __CMX_DISK__
df -Pk "$HOME" 2>/dev/null | awk 'NR==2{print $3" "$2}'
"#
}

pub fn parse_remote_stats(output: &str) -> RemoteStats {
    let mut stats = RemoteStats::default();
    let mut section = "";
    for line in output.lines() {
        let line = line.trim();
        match line {
            MEM_MARKER => {
                section = "mem";
                continue;
            }
            GPU_MARKER => {
                section = "gpu";
                continue;
            }
            DISK_MARKER => {
                section = "disk";
                continue;
            }
            _ => {}
        }
        match section {
            "mem" => {
                if let Some((total, used)) = parse_two_u64(line) {
                    stats.memory_total_kb = Some(total);
                    stats.memory_used_kb = Some(used);
                }
            }
            "gpu" => {
                if line.is_empty() || line == "none" {
                    continue;
                }
                let fields: Vec<&str> = line.split(',').map(str::trim).collect();
                if fields.len() != 3 {
                    continue;
                }
                let (Ok(util), Ok(used), Ok(total)) = (
                    fields[0].parse::<f64>(),
                    fields[1].parse::<u64>(),
                    fields[2].parse::<u64>(),
                ) else {
                    continue;
                };
                stats.gpus.push(GpuStat {
                    util_percent: util.round().clamp(0.0, 100.0) as u32,
                    memory_used_mib: used,
                    memory_total_mib: total,
                });
            }
            "disk" => {
                // df 输出的是「已用 总量」。
                if let Some((used, total)) = parse_two_u64(line) {
                    stats.disk_used_kb = Some(used);
                    stats.disk_total_kb = Some(total);
                }
            }
            _ => {}
        }
    }
    stats
}

fn parse_two_u64(line: &str) -> Option<(u64, u64)> {
    let mut parts = line.split_whitespace();
    let first = parts.next()?.parse::<u64>().ok()?;
    let second = parts.next()?.parse::<u64>().ok()?;
    Some((first, second))
}

pub(crate) struct RawRun {
    pub(crate) success: bool,
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
    pub(crate) timed_out: bool,
}

/// 子进程一启动就在线程里读管道：输出超过管道缓冲（约 64KB）时子进程不会卡在写上。
fn spawn_pipe_reader<R: Read + Send + 'static>(pipe: Option<R>) -> std::sync::mpsc::Receiver<Vec<u8>> {
    let (sender, receiver) = std::sync::mpsc::channel();
    if let Some(mut pipe) = pipe {
        std::thread::spawn(move || {
            let mut buffer = Vec::new();
            let _ = pipe.read_to_end(&mut buffer);
            let _ = sender.send(buffer);
        });
    }
    receiver
}

pub(crate) fn run_with_timeout(mut command: Command, timeout: Duration) -> std::io::Result<RawRun> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // 自成进程组：超时时连 ProxyCommand 之类的子进程一起杀掉，不留孤儿占着管道。
        command.process_group(0);
    }
    let mut child = command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = spawn_pipe_reader(child.stdout.take());
    let stderr = spawn_pipe_reader(child.stderr.take());
    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    loop {
        if child.try_wait()?.is_some() {
            break;
        }
        if Instant::now() >= deadline {
            #[cfg(unix)]
            // SAFETY: 只向刚才 process_group(0) 建的、以子进程 pid 为组号的进程组发 SIGKILL。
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
    let status = if timed_out {
        false
    } else {
        child.wait()?.success()
    };
    // 孙进程仍占着管道时读不到 EOF：最多再等一会儿，拿到多少算多少，绝不无限期卡住。
    let grace = Duration::from_secs(2);
    let out = stdout.recv_timeout(grace).unwrap_or_default();
    let err = stderr.recv_timeout(grace).unwrap_or_default();
    Ok(RawRun {
        success: status,
        stdout: out,
        stderr: err,
        timed_out,
    })
}

/// 探测一台主机。BatchMode 下不会弹密码：认证失败统一归为「需要密码」。
pub fn probe_connection(conn: &RemoteConnection, aliases: &HashSet<String>) -> HostProbe {
    let command = ssh_command(conn, aliases, stats_script());
    let run = match run_with_timeout(command, PROBE_TIMEOUT) {
        Ok(run) => run,
        Err(error) => {
            return HostProbe {
                status: STATUS_OFFLINE.to_string(),
                stats: None,
                error: format!("无法运行 ssh：{error}"),
            };
        }
    };
    let stderr = String::from_utf8_lossy(&run.stderr);
    if run.timed_out {
        return HostProbe {
            status: STATUS_OFFLINE.to_string(),
            stats: None,
            error: "连接超时".to_string(),
        };
    }
    if !run.success {
        let lower = stderr.to_lowercase();
        let need_password = [
            "permission denied",
            "authentication failed",
            "too many authentication failures",
            "password",
        ]
        .iter()
        .any(|needle| lower.contains(needle));
        let message = stderr
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
            .unwrap_or("ssh 连接失败")
            .to_string();
        return HostProbe {
            status: if need_password {
                STATUS_NEED_PASSWORD.to_string()
            } else {
                STATUS_OFFLINE.to_string()
            },
            stats: None,
            error: message,
        };
    }
    let stdout = String::from_utf8_lossy(&run.stdout);
    if !stdout.contains(MEM_MARKER) {
        return HostProbe {
            status: STATUS_OFFLINE.to_string(),
            stats: None,
            error: "服务器没有返回可解析的状态".to_string(),
        };
    }
    HostProbe {
        status: STATUS_ONLINE.to_string(),
        stats: Some(parse_remote_stats(&stdout)),
        error: String::new(),
    }
}

pub(crate) fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

/// 只接受单段名字：不能带路径、不能是 `..`、不能以 `-` 开头。
pub fn validate_skill_name(name: &str) -> Result<()> {
    let name = name.trim();
    if name.is_empty() {
        bail!("Skill 名称不能为空");
    }
    if name != name_tail(name) || name.contains(['/', '\\']) {
        bail!("Skill 名称不能包含路径分隔符：{name}");
    }
    if name.contains("..") {
        bail!("Skill 名称不能包含 `..`：{name}");
    }
    if name == ".system" {
        bail!("不能同步 Codex 的内置 Skill 目录 .system");
    }
    if name.starts_with('-') {
        bail!("Skill 名称不能以 `-` 开头：{name}");
    }
    if name.chars().any(char::is_control) {
        bail!("Skill 名称不能包含控制字符：{name}");
    }
    Ok(())
}

fn name_tail(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name)
}

#[derive(Debug, Clone, PartialEq)]
pub struct LocalSkill {
    pub name: String,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RemoteSkill {
    pub name: String,
    pub hash: String,
}

/// `<CODEX_HOME>/skills` 里的本地 Skill；跳过 `.system`，链接目录跟随到真实内容。
pub fn local_skill_hashes(codex_home: &Path) -> Result<Vec<LocalSkill>> {
    let dir = codex_home.join("skills");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut skills = Vec::new();
    for entry in fs::read_dir(&dir).with_context(|| format!("读取 {} 失败", dir.display()))? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".system" {
            continue;
        }
        let path = entry.path();
        // metadata 跟随链接：~/.codex/skills 里大多是通往 magpie 库的软链接。
        if !fs::metadata(&path).map(|meta| meta.is_dir()).unwrap_or(false) {
            continue;
        }
        let hash = hash_skill_dir(&path)
            .with_context(|| format!("计算本机 Skill「{name}」的内容哈希失败"))?;
        skills.push(LocalSkill { name, hash });
    }
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(skills)
}

fn hash_skill_dir(dir: &Path) -> Result<String> {
    let mut files: Vec<(PathBuf, String)> = Vec::new();
    let mut visited = HashSet::new();
    collect_files(dir, dir, &mut files, &mut visited)?;
    files.sort_by(|a, b| a.1.as_bytes().cmp(b.1.as_bytes()));
    let mut hasher = Sha256::new();
    for (path, relative) in files {
        let mut file = fs::File::open(&path)
            .with_context(|| format!("读取 {} 失败", path.display()))?;
        let mut file_hasher = Sha256::new();
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            let read = file.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            file_hasher.update(&buffer[..read]);
        }
        hasher.update(relative.as_bytes());
        hasher.update(b"\n");
        hasher.update(format!("{:x}", file_hasher.finalize()).as_bytes());
        hasher.update(b"\n");
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// macOS 的 bsdtar 会附带 `._<file>` 的 AppleDouble 元数据；这些文件不属于 Skill 内容，
/// 本机与远端都必须忽略，否则推送一次就会被判成「不同」。
fn is_apple_metadata(name: &str) -> bool {
    name.starts_with("._") || name == ".DS_Store"
}

fn collect_files(
    root: &Path,
    dir: &Path,
    files: &mut Vec<(PathBuf, String)>,
    visited: &mut HashSet<PathBuf>,
) -> Result<()> {
    let canonical = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canonical) {
        return Ok(());
    }
    for entry in fs::read_dir(dir).with_context(|| format!("读取 {} 失败", dir.display()))? {
        let entry = entry?;
        if is_apple_metadata(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            collect_files(root, &path, files, visited)?;
        } else if meta.is_file() {
            let relative = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            files.push((path, relative));
        }
    }
    Ok(())
}

/// 远端 Skill 的内容哈希。算法必须与本机 `hash_skill_dir` 一致：
/// 按相对路径排序，逐行写入「相对路径、文件 sha256」，最后再做一次 sha256。
fn remote_hash_script() -> &'static str {
    r#"D="${CODEX_HOME:-$HOME/.codex}/skills"
[ -d "$D" ] || exit 0
cd "$D" || exit 0
if command -v sha256sum >/dev/null 2>&1; then SUM=sha256sum; else SUM="shasum -a 256"; fi
for d in ./*/; do
  [ -d "$d" ] || continue
  n=${d#./}; n=${n%/}
  [ "$n" = ".system" ] && continue
  h=$(find -L "$d" -type f ! -name '._*' ! -name '.DS_Store' | LC_ALL=C sort | while IFS= read -r f; do printf '%s\n' "${f#$d}"; $SUM "$f" | cut -d' ' -f1; done | $SUM | cut -d' ' -f1)
  printf '%s\t%s\n' "$n" "$h"
done
"#
}

pub fn parse_remote_skill_hashes(output: &str) -> Vec<RemoteSkill> {
    let mut skills: Vec<RemoteSkill> = output
        .lines()
        .filter_map(|line| {
            let (name, hash) = line.split_once('\t')?;
            let name = name.trim();
            let hash = hash.trim().to_lowercase();
            if name.is_empty() || hash.is_empty() {
                return None;
            }
            Some(RemoteSkill {
                name: name.to_string(),
                hash,
            })
        })
        .collect();
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    skills
}

fn remote_skill_hashes(
    conn: &RemoteConnection,
    aliases: &HashSet<String>,
) -> Result<Vec<RemoteSkill>> {
    let command = ssh_command(conn, aliases, remote_hash_script());
    let run = run_with_timeout(command, SKILL_TIMEOUT).context("无法运行 ssh")?;
    if run.timed_out {
        bail!("读取远端 Skill 超时");
    }
    if !run.success {
        let message = String::from_utf8_lossy(&run.stderr);
        bail!(
            "读取远端 Skill 失败：{}",
            message
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .unwrap_or("ssh 连接失败")
        );
    }
    Ok(parse_remote_skill_hashes(&String::from_utf8_lossy(
        &run.stdout,
    )))
}

pub fn compare_skills(local: &[LocalSkill], remote: &[RemoteSkill]) -> SkillCompareResult {
    let remote_by_name: std::collections::BTreeMap<&str, &str> = remote
        .iter()
        .map(|skill| (skill.name.as_str(), skill.hash.as_str()))
        .collect();
    let local_names: HashSet<&str> = local.iter().map(|skill| skill.name.as_str()).collect();
    let skills = local
        .iter()
        .map(|skill| {
            let remote_hash = remote_by_name.get(skill.name.as_str()).map(|hash| hash.to_string());
            let status = match remote_hash.as_deref() {
                None => "missing",
                Some(hash) if hash == skill.hash => "same",
                Some(_) => "different",
            };
            SkillComparison {
                name: skill.name.clone(),
                status: status.to_string(),
                local_hash: skill.hash.clone(),
                remote_hash,
            }
        })
        .collect();
    let remote_only = remote
        .iter()
        .filter(|skill| !local_names.contains(skill.name.as_str()))
        .map(|skill| skill.name.clone())
        .collect();
    SkillCompareResult {
        skills,
        remote_only,
    }
}

/// 读取并比对某台主机的 Skill。host 找不到时直接报错，避免把名字拼进命令。
pub fn compare_skills_with_host(host: &RemoteConnection) -> Result<SkillCompareResult> {
    let aliases = default_ssh_config_aliases();
    let codex_home = crate::codex_home::default_codex_home_dir();
    let local = local_skill_hashes(&codex_home)?;
    let remote = remote_skill_hashes(host, &aliases)?;
    Ok(compare_skills(&local, &remote))
}

/// macOS 的 tar 默认把扩展属性写成 `._*` 条目；关掉它并显式排除，
/// 服务器上才不会再留下 `._SKILL.md`。
fn skill_tar_command(skills_dir: &Path, names: &[String]) -> Command {
    let mut tar = Command::new("tar");
    tar.env("COPYFILE_DISABLE", "1")
        .arg("-chf")
        .arg("-")
        .arg("--exclude")
        .arg("._*")
        .arg("--exclude")
        .arg("*/._*")
        .arg("--exclude")
        .arg(".DS_Store")
        .arg("--exclude")
        .arg("*/.DS_Store")
        .arg("-C")
        .arg(skills_dir)
        .arg("--");
    for name in names {
        tar.arg(name);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        tar.creation_flags(0x0800_0000);
    }
    tar
}

fn push_script(names: &[String]) -> String {
    let removed = names
        .iter()
        .map(|name| shell_quote(name))
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "D=\"${{CODEX_HOME:-$HOME/.codex}}/skills\"; mkdir -p \"$D\" && cd \"$D\" || exit 1; rm -rf -- {removed}; tar -xf - -C \"$D\""
    )
}

/// 把选中的本地 Skill 用一条 tar 流推到远端，只替换被选中的目录。
pub fn push_skills(host: &RemoteConnection, names: &[String]) -> Result<()> {
    if names.is_empty() {
        bail!("请选择要推送的 Skill");
    }
    for name in names {
        validate_skill_name(name)?;
    }
    let aliases = default_ssh_config_aliases();
    let skills_dir = crate::codex_home::default_codex_home_dir().join("skills");
    for name in names {
        let path = skills_dir.join(name);
        let is_dir = fs::metadata(&path)
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        if !is_dir {
            bail!("本机没有 Skill「{name}」");
        }
    }
    let mut tar = skill_tar_command(&skills_dir, names);
    tar.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut tar_child = tar.spawn().context("无法运行 tar")?;
    let tar_stdout = tar_child.stdout.take();
    let mut tar_stderr = tar_child.stderr.take();
    let mut ssh = ssh_command(host, &aliases, &push_script(names));
    if let Some(stdout) = tar_stdout {
        ssh.stdin(Stdio::from(stdout));
    }
    ssh.stdout(Stdio::piped()).stderr(Stdio::piped());
    let ssh_output = ssh
        .spawn()
        .context("无法运行 ssh")?
        .wait_with_output()
        .context("等待 ssh 结束失败")?;
    let tar_status = tar_child.wait().context("等待 tar 结束失败")?;
    let mut tar_error = String::new();
    if let Some(mut pipe) = tar_stderr.take() {
        let mut buffer = String::new();
        let _ = pipe.read_to_string(&mut buffer);
        tar_error = buffer;
    }
    if !tar_status.success() {
        bail!(
            "打包本地 Skill 失败：{}",
            tar_error.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("tar 退出异常")
        );
    }
    if !ssh_output.status.success() {
        let message = String::from_utf8_lossy(&ssh_output.stderr);
        bail!(
            "推送到服务器失败：{}",
            message
                .lines()
                .map(str::trim)
                .find(|line| !line.is_empty())
                .unwrap_or("ssh 退出异常")
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn output_larger_than_the_pipe_buffer_is_not_a_timeout() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "head -c 200000 /dev/zero"]);
        let run = run_with_timeout(command, Duration::from_secs(10)).unwrap();
        assert!(!run.timed_out && run.success);
        assert_eq!(run.stdout.len(), 200_000);
    }

    #[cfg(unix)]
    #[test]
    fn timeout_returns_promptly_even_if_a_grandchild_holds_the_pipe() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 30 & sleep 30"]);
        let started = Instant::now();
        let run = run_with_timeout(command, Duration::from_millis(300)).unwrap();
        assert!(run.timed_out);
        assert!(started.elapsed() < Duration::from_secs(5), "卡了 {:?}", started.elapsed());
    }

    #[test]
    fn parses_stats_with_gpus_memory_and_disk() {
        let output = "__CMX_MEM__\n16384000 4096000\n__CMX_GPU__\n37, 1024, 24576\n0, 512, 24576\n__CMX_DISK__\n204800 512000\n";
        let stats = parse_remote_stats(output);
        assert_eq!(stats.memory_total_kb, Some(16_384_000));
        assert_eq!(stats.memory_used_kb, Some(4_096_000));
        assert_eq!(stats.disk_total_kb, Some(512_000));
        assert_eq!(stats.disk_used_kb, Some(204_800));
        assert_eq!(stats.gpus.len(), 2);
        assert_eq!(
            stats.gpus[0],
            GpuStat {
                util_percent: 37,
                memory_used_mib: 1024,
                memory_total_mib: 24576
            }
        );
    }

    #[test]
    fn parses_stats_without_gpu_or_partial_sections() {
        let stats = parse_remote_stats(
            "__CMX_MEM__\n8000000 1000000\n__CMX_GPU__\nnone\n__CMX_DISK__\n",
        );
        assert!(stats.gpus.is_empty());
        assert_eq!(stats.memory_total_kb, Some(8_000_000));
        assert_eq!(stats.disk_total_kb, None);
    }

    #[test]
    fn ignores_malformed_gpu_lines() {
        let stats = parse_remote_stats(
            "__CMX_GPU__\nNo devices were found\n[N/A], 0, 0\n12, 34, 56\n",
        );
        assert_eq!(
            stats.gpus,
            vec![GpuStat {
                util_percent: 12,
                memory_used_mib: 34,
                memory_total_mib: 56
            }]
        );
    }

    #[test]
    fn ssh_config_aliases_skip_wildcards() {
        let aliases = parse_ssh_config_aliases(
            "Host alpha beta\n  HostName 1.2.3.4\nHost *.corp !bad\nHost gamma\n",
        );
        assert!(aliases.contains("alpha"));
        assert!(aliases.contains("beta"));
        assert!(aliases.contains("gamma"));
        assert!(!aliases.contains("*.corp"));
        assert!(!aliases.contains("!bad"));
    }

    #[test]
    fn classifies_missing_same_and_different() {
        let local = vec![
            LocalSkill {
                name: "alpha".into(),
                hash: "aaa".into(),
            },
            LocalSkill {
                name: "beta".into(),
                hash: "bbb".into(),
            },
            LocalSkill {
                name: "gamma".into(),
                hash: "ccc".into(),
            },
        ];
        let remote = vec![
            RemoteSkill {
                name: "alpha".into(),
                hash: "aaa".into(),
            },
            RemoteSkill {
                name: "beta".into(),
                hash: "zzz".into(),
            },
            RemoteSkill {
                name: "delta".into(),
                hash: "ddd".into(),
            },
        ];
        let result = compare_skills(&local, &remote);
        assert_eq!(
            result
                .skills
                .iter()
                .map(|skill| (skill.name.as_str(), skill.status.as_str()))
                .collect::<Vec<_>>(),
            vec![("alpha", "same"), ("beta", "different"), ("gamma", "missing")]
        );
        assert_eq!(result.remote_only, vec!["delta".to_string()]);
    }

    #[test]
    fn validates_skill_names() {
        for name in ["alpha", "alpha-1", "a.b_c", "中文"] {
            validate_skill_name(name).unwrap_or_else(|error| panic!("{name} 应通过：{error}"));
        }
        for name in ["", "a/b", "a\\b", "..", "../x", "a..b", "-flag", "a\nb", ".system"] {
            assert!(validate_skill_name(name).is_err(), "{name:?} 应被拒绝");
        }
    }

    /// 本机哈希和远端 shell 脚本必须给出同一个结果，否则每次比对都会误报「不同」。
    #[cfg(unix)]
    #[test]
    fn local_hash_matches_remote_hash_script() {
        let home = tempfile::tempdir().unwrap();
        let skill = home.path().join("skills").join("demo");
        std::fs::create_dir_all(skill.join("scripts")).unwrap();
        std::fs::write(skill.join("SKILL.md"), b"# demo\n").unwrap();
        std::fs::write(skill.join("scripts").join("run.sh"), b"echo hi\n").unwrap();
        // 已经被 bsdtar 污染的目录：这些 AppleDouble 文件不能让本机哈希偏移，
        // 否则服务器上已有同样内容的 Skill 仍会显示「不同」。
        std::fs::write(skill.join("._SKILL.md"), b"\x00\x05\x16\x07").unwrap();
        std::fs::write(skill.join(".DS_Store"), b"junk").unwrap();
        std::fs::write(skill.join("scripts").join("._run.sh"), b"\x00\x05\x16\x07").unwrap();
        let local = hash_skill_dir(&skill).unwrap();

        let output = Command::new("sh")
            .env("CODEX_HOME", home.path())
            .arg("-c")
            .arg(remote_hash_script())
            .output()
            .unwrap();
        assert!(output.status.success());
        let remote = parse_remote_skill_hashes(&String::from_utf8_lossy(&output.stdout));
        assert_eq!(
            remote,
            vec![RemoteSkill {
                name: "demo".into(),
                hash: local
            }]
        );
    }

    #[test]
    fn tar_command_disables_apple_double_entries() {
        let command = skill_tar_command(Path::new("/tmp/skills"), &["demo".to_string()]);
        let environment: Vec<(String, Option<String>)> = command
            .get_envs()
            .map(|(key, value)| {
                (
                    key.to_string_lossy().into_owned(),
                    value.map(|value| value.to_string_lossy().into_owned()),
                )
            })
            .collect();
        assert!(environment.contains(&("COPYFILE_DISABLE".to_string(), Some("1".to_string()))));
        let args: Vec<String> = command
            .get_args()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect();
        assert!(args.windows(2).any(|pair| pair == ["--exclude", "._*"]));
        assert!(
            args.windows(2)
                .any(|pair| pair == ["--exclude", ".DS_Store"])
        );
    }

    #[test]
    fn parses_remote_skill_hash_lines() {
        let skills = parse_remote_skill_hashes("beta\tbbb\nalpha\taaa\nbad line\n");
        assert_eq!(
            skills,
            vec![
                RemoteSkill {
                    name: "alpha".into(),
                    hash: "aaa".into()
                },
                RemoteSkill {
                    name: "beta".into(),
                    hash: "bbb".into()
                }
            ]
        );
    }
}

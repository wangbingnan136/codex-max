//! 内存守护：读取本机 `ps`，把 Codex 自身的 Electron 进程、它的 `codex app-server`
//! 以及 app-server 派生的 MCP 工具 / 命令分开统计。
//!
//! CPU% 不读 `ps` 的累计百分比（那是进程启动以来的平均值），而是用相邻两次采样的
//! cputime 差值除以实际间隔；第一次采样没有基线，按 0 处理。
//!
//! 只统计、只回收页面 JS 堆，不结束任何进程。

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

use serde_json::{Value, json};

use crate::cdp;

/// 上一次采样的 cputime（秒）与时刻，用来算 CPU%。
static CPU_BASELINE: LazyLock<Mutex<HashMap<u32, (f64, Instant)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone)]
struct Proc {
    pid: u32,
    ppid: u32,
    rss_bytes: u64,
    cpu_seconds: f64,
    cpu_percent: f64,
    args: String,
}

impl Proc {
    fn is_renderer(&self) -> bool {
        self.args.contains("--type=renderer")
    }
}

/// 采样一次进程表（macOS / Linux）。Windows 没有 `ps`，返回 unsupported。
#[cfg(not(windows))]
pub fn stats() -> anyhow::Result<Value> {
    let output = std::process::Command::new("ps")
        .args(["-axo", "pid=,ppid=,rss=,time=,args="])
        .output()
        .map_err(|error| anyhow::anyhow!("无法执行 ps：{error}"))?;
    if !output.status.success() {
        anyhow::bail!("ps 退出码 {:?}", output.status.code());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut procs = parse_ps_output(&text);
    apply_cpu_percent(&mut procs, Instant::now());
    Ok(build_stats(&procs))
}

/// Windows 暂时没有等价实现；需要时改用 Win32 的进程枚举 API。
/// shortcut: Windows 返回 unsupported，升级到需要支持 Windows 时再补。
#[cfg(windows)]
pub fn stats() -> anyhow::Result<Value> {
    Ok(json!({"status": "unsupported", "message": "Windows 暂不支持内存采样"}))
}

fn parse_ps_output(text: &str) -> Vec<Proc> {
    text.lines().filter_map(parse_ps_line).collect()
}

fn parse_ps_line(line: &str) -> Option<Proc> {
    let mut fields = line.split_whitespace();
    let pid = fields.next()?.parse().ok()?;
    let ppid = fields.next()?.parse().ok()?;
    let rss_kb: u64 = fields.next()?.parse().ok()?;
    let cpu_seconds = parse_ps_time(fields.next()?)?;
    let args = fields.collect::<Vec<_>>().join(" ");
    if args.is_empty() {
        return None;
    }
    Some(Proc {
        pid,
        ppid,
        rss_bytes: rss_kb.saturating_mul(1024),
        cpu_seconds,
        cpu_percent: 0.0,
        args,
    })
}

/// `ps` 的 time 列：`mm:ss`、`hh:mm:ss`，跨天时前面带 `dd-`；秒可带小数。
fn parse_ps_time(text: &str) -> Option<f64> {
    let (days, rest) = match text.split_once('-') {
        Some((days, rest)) => (days.parse::<f64>().ok()?, rest),
        None => (0.0, text),
    };
    let parts: Vec<&str> = rest.split(':').collect();
    let seconds = match parts.as_slice() {
        [seconds] => seconds.parse::<f64>().ok()?,
        [minutes, seconds] => minutes.parse::<f64>().ok()? * 60.0 + seconds.parse::<f64>().ok()?,
        [hours, minutes, seconds] => {
            hours.parse::<f64>().ok()? * 3600.0
                + minutes.parse::<f64>().ok()? * 60.0
                + seconds.parse::<f64>().ok()?
        }
        _ => return None,
    };
    Some(days * 86_400.0 + seconds)
}

fn apply_cpu_percent(procs: &mut [Proc], now: Instant) {
    let mut baseline = CPU_BASELINE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut next = HashMap::with_capacity(procs.len());
    for proc in procs.iter_mut() {
        if let Some((previous_seconds, previous_at)) = baseline.get(&proc.pid) {
            let elapsed = now.duration_since(*previous_at).as_secs_f64();
            // 两次采样挨得太近时差值会被抖动放大，宁可先报 0。
            if elapsed >= 0.2 {
                let used = proc.cpu_seconds - previous_seconds;
                proc.cpu_percent = if used > 0.0 { used / elapsed * 100.0 } else { 0.0 };
            }
        }
        next.insert(proc.pid, (proc.cpu_seconds, now));
    }
    *baseline = next;
}

fn first_token(args: &str) -> &str {
    args.split_whitespace().next().unwrap_or("")
}

fn basename(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

fn is_app_server_root(proc: &Proc) -> bool {
    let executable = basename(first_token(&proc.args)).to_ascii_lowercase();
    matches!(executable.as_str(), "codex" | "codex.exe")
        && proc.args.split_whitespace().any(|part| part == "app-server")
}

fn is_codex_electron(proc: &Proc) -> bool {
    let args = proc.args.to_ascii_lowercase();
    args.contains("/chatgpt.app/contents/")
        || args.contains("/codex.app/contents/")
        // Linux 下没有 .app 目录，Electron 可执行文件通常就叫 chatgpt。
        || basename(first_token(&proc.args)).eq_ignore_ascii_case("chatgpt")
}

fn is_shell(proc: &Proc) -> bool {
    let executable = basename(first_token(&proc.args)).to_ascii_lowercase();
    matches!(
        executable.as_str(),
        "sh" | "bash"
            | "zsh"
            | "fish"
            | "dash"
            | "ksh"
            | "csh"
            | "tcsh"
            | "nu"
            | "xonsh"
            | "pwsh"
            | "powershell"
            | "cmd"
    )
}

/// app-server 的直接子进程如果是 shell，它下面就是模型运行的命令；否则按 MCP 工具算。
/// 直接执行的命令（不经 shell）会被归进 MCP，这个近似换取不读进程启动参数的简单实现。
fn app_server_subtree_group(
    procs: &[Proc],
    by_pid: &HashMap<u32, usize>,
    app_servers: &HashSet<u32>,
    pid: u32,
) -> Option<&'static str> {
    let mut direct_child = pid;
    let mut current = pid;
    for _ in 0..256 {
        let parent_pid = procs[*by_pid.get(&current)?].ppid;
        if app_servers.contains(&parent_pid) {
            let direct = &procs[*by_pid.get(&direct_child)?];
            return Some(if is_shell(direct) { "command" } else { "mcp" });
        }
        direct_child = parent_pid;
        current = parent_pid;
        if !by_pid.contains_key(&current) {
            return None;
        }
    }
    None
}

fn process_name(proc: &Proc) -> String {
    if is_app_server_root(proc) {
        return "codex app-server".to_string();
    }
    if proc.is_renderer() {
        return "Codex 渲染进程".to_string();
    }
    if proc.args.contains("--type=gpu-process") {
        return "Codex GPU 进程".to_string();
    }
    if proc.args.contains("--type=utility") {
        if proc.args.contains("NodeService") {
            return "Codex Node 服务".to_string();
        }
        return "Codex 辅助进程".to_string();
    }
    let tokens: Vec<&str> = proc.args.split_whitespace().collect();
    let executable = tokens.first().map(|token| basename(token)).unwrap_or("");
    let lower = executable.to_ascii_lowercase();
    if lower == "chatgpt" || lower == "codex" {
        return "Codex 主进程".to_string();
    }
    if matches!(lower.as_str(), "node" | "bun" | "deno" | "python" | "python3") {
        if let Some(script) = tokens
            .get(1)
            .map(|token| basename(token))
            .filter(|script| !script.starts_with('-'))
        {
            return format!("{executable} {script}");
        }
    }
    if executable.is_empty() {
        proc.args.chars().take(40).collect()
    } else {
        executable.to_string()
    }
}

fn build_stats(procs: &[Proc]) -> Value {
    let by_pid: HashMap<u32, usize> = procs
        .iter()
        .enumerate()
        .map(|(index, proc)| (proc.pid, index))
        .collect();
    let app_servers: HashSet<u32> = procs
        .iter()
        .filter(|proc| is_app_server_root(proc))
        .map(|proc| proc.pid)
        .collect();

    let mut codex = Vec::new();
    let mut mcp = Vec::new();
    let mut command = Vec::new();
    let mut body_renderers = Vec::new();
    for (index, proc) in procs.iter().enumerate() {
        if app_servers.contains(&proc.pid) {
            codex.push(index);
            continue;
        }
        if let Some(group) = app_server_subtree_group(procs, &by_pid, &app_servers, proc.pid) {
            if group == "command" {
                command.push(index);
            } else {
                mcp.push(index);
            }
            continue;
        }
        if is_codex_electron(proc) {
            codex.push(index);
            if proc.is_renderer() {
                body_renderers.push(index);
            }
        }
    }

    let group_value = |indices: &[usize]| {
        let mut rows: Vec<(usize, Value)> = indices
            .iter()
            .map(|index| {
                let proc = &procs[*index];
                (
                    *index,
                    json!({
                        "pid": proc.pid,
                        "name": process_name(proc),
                        "memoryBytes": proc.rss_bytes,
                        "cpuPercent": round2(proc.cpu_percent),
                    }),
                )
            })
            .collect();
        rows.sort_by(|left, right| {
            let left = &procs[left.0];
            let right = &procs[right.0];
            right
                .rss_bytes
                .cmp(&left.rss_bytes)
                .then_with(|| right.cpu_percent.total_cmp(&left.cpu_percent))
        });
        rows.truncate(50);
        let memory_bytes: u64 = indices.iter().map(|index| procs[*index].rss_bytes).sum();
        let cpu_percent: f64 = indices.iter().map(|index| procs[*index].cpu_percent).sum();
        json!({
            "memoryBytes": memory_bytes,
            "cpuPercent": round2(cpu_percent),
            "processes": rows.into_iter().map(|(_, row)| row).collect::<Vec<_>>(),
        })
    };

    let codex_value = group_value(&codex);
    let memory_bytes = codex_value["memoryBytes"].as_u64().unwrap_or_default();
    let cpu_percent = codex_value["cpuPercent"].as_f64().unwrap_or_default();
    let page_cpu_percent = if body_renderers.is_empty() {
        cpu_percent
    } else {
        round2(
            body_renderers
                .iter()
                .map(|index| procs[*index].cpu_percent)
                .sum(),
        )
    };

    json!({
        "status": "ok",
        "sampledAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        "memoryBytes": memory_bytes,
        "cpuPercent": cpu_percent,
        "pageCpuPercent": page_cpu_percent,
        "groups": {
            "codex": codex_value,
            "mcp": group_value(&mcp),
            "command": group_value(&command),
        },
    })
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

/// 让 Codex 的页面目标执行一次 CDP `HeapProfiler.collectGarbage`，并返回前后 JS 堆大小。
pub async fn reclaim(debug_port: u16) -> anyhow::Result<Value> {
    let targets = cdp::list_targets(debug_port).await?;
    let pages: Vec<_> = targets
        .iter()
        .filter(|target| cdp::extension_cdp_kind(target).is_some())
        .collect();
    if pages.is_empty() {
        anyhow::bail!("没有找到可回收的 Codex 页面");
    }

    let mut before = 0_u64;
    let mut after = 0_u64;
    let mut measured = 0_u32;
    let mut failed = 0_u32;
    for target in &pages {
        let Some(websocket) = target.web_socket_debugger_url.as_deref() else {
            failed += 1;
            continue;
        };
        let used_before = js_heap_used(websocket).await;
        let collected = crate::bridge::send_cdp_command(
            websocket,
            "HeapProfiler.collectGarbage",
            json!({}),
        )
        .await;
        let used_after = js_heap_used(websocket).await;
        if collected.is_err() {
            failed += 1;
            continue;
        }
        if let (Some(before_value), Some(after_value)) = (used_before, used_after) {
            before = before.saturating_add(before_value);
            after = after.saturating_add(after_value);
            measured += 1;
        }
    }
    if measured == 0 {
        anyhow::bail!(
            "页面没有返回 JS 堆大小（成功 {} 个，失败 {} 个）",
            pages.len().saturating_sub(failed as usize),
            failed
        );
    }

    Ok(json!({
        "status": "ok",
        "targets": measured,
        "failedTargets": failed,
        "beforeBytes": before,
        "afterBytes": after,
        "freedBytes": before.saturating_sub(after),
    }))
}

async fn js_heap_used(websocket: &str) -> Option<u64> {
    if let Ok(response) =
        crate::bridge::send_cdp_command(websocket, "Runtime.getHeapUsage", json!({})).await
        && let Some(used) = response
            .pointer("/result/usedSize")
            .and_then(Value::as_f64)
    {
        return Some(used.max(0.0) as u64);
    }
    // 旧版 Electron 的 Runtime 域可能没有 getHeapUsage，退回 Chromium 的 performance.memory。
    let response = crate::bridge::evaluate_script_return_by_value(
        websocket,
        "performance.memory ? Math.round(performance.memory.usedJSHeapSize) : 0",
    )
    .await
    .ok()?;
    response
        .pointer("/result/result/value")
        .and_then(Value::as_f64)
        .map(|value| value.max(0.0) as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(pid: u32, ppid: u32, rss_kb: u64, args: &str) -> Proc {
        Proc {
            pid,
            ppid,
            rss_bytes: rss_kb * 1024,
            cpu_seconds: 1.0,
            cpu_percent: 0.0,
            args: args.to_string(),
        }
    }

    #[test]
    fn parses_ps_time_with_optional_days_and_fraction() {
        assert_eq!(parse_ps_time("0:00.01"), Some(0.01));
        assert_eq!(parse_ps_time("16:39.34"), Some(999.34));
        assert_eq!(parse_ps_time("1:02:03"), Some(3723.0));
        assert_eq!(parse_ps_time("2-01:02:03"), Some(176_523.0));
        assert_eq!(parse_ps_time("oops"), None);
    }

    #[test]
    fn parses_ps_lines_and_keeps_args_with_spaces() {
        let text = "  100   1  31056   2:59.30 /Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=9229\n";
        let procs = parse_ps_output(text);
        assert_eq!(procs.len(), 1);
        assert_eq!(procs[0].pid, 100);
        assert_eq!(procs[0].ppid, 1);
        assert_eq!(procs[0].rss_bytes, 31_056 * 1024);
        assert_eq!(procs[0].cpu_seconds, 179.3);
        assert!(procs[0].args.contains("--remote-debugging-port=9229"));
    }

    #[test]
    fn splits_codex_body_mcp_and_commands_by_process_tree() {
        let procs = vec![
            proc(100, 1, 1000, "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"),
            proc(101, 100, 2000, "/Applications/ChatGPT.app/Contents/Frameworks/Helpers/Codex (Aperitif Renderer) --type=renderer --remote-debugging-port=9229"),
            proc(102, 100, 3000, "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex -c features.code_mode_host=true app-server --analytics-default-enabled"),
            proc(103, 102, 4000, "/Applications/ChatGPT.app/Contents/cua_node/bin/node ./server.mjs"),
            proc(104, 102, 5000, "/bin/zsh -lc git status"),
            proc(105, 104, 6000, "/usr/bin/git status"),
            proc(200, 1, 7000, "/usr/bin/ps -axo pid=,ppid=,rss=,time=,args="),
        ];

        let stats = build_stats(&procs);

        assert_eq!(stats["memoryBytes"], (1000 + 2000 + 3000) * 1024);
        let codex_pids: Vec<_> = stats["groups"]["codex"]["processes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["pid"].as_u64().unwrap())
            .collect();
        assert!(codex_pids.contains(&100) && codex_pids.contains(&101) && codex_pids.contains(&102));
        assert!(!codex_pids.contains(&103));
        let mcp = stats["groups"]["mcp"]["processes"].as_array().unwrap();
        assert_eq!(mcp[0]["pid"], 103);
        let command = stats["groups"]["command"]["processes"].as_array().unwrap();
        let command_pids: Vec<_> = command.iter().map(|row| row["pid"].as_u64().unwrap()).collect();
        assert_eq!(command_pids.len(), 2);
        assert!(command_pids.contains(&104) && command_pids.contains(&105));
        assert!(!stats["groups"]["codex"]["processes"].as_array().unwrap().iter().any(|row| row["pid"] == 200));
    }

    #[test]
    fn ssh_command_that_mentions_app_server_is_not_an_app_server_root() {
        let ssh = proc(
            300,
            1,
            1000,
            "/usr/bin/ssh -T host sh -c 'exec codex app-server proxy'",
        );
        assert!(!is_app_server_root(&ssh));
        let root = proc(301, 1, 1000, "/opt/codex app-server");
        assert!(is_app_server_root(&root));
        assert_eq!(build_stats(&[root])["memoryBytes"], 1000 * 1024);
    }
}

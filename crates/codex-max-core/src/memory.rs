//! 内存守护：读取本机 `ps`，把 Codex 自身的 Electron 进程、它的 `codex app-server`
//! 以及 app-server 派生的 MCP 工具 / 命令分开统计；另外单独列出 codex-max 自身、
//! SSH 隧道守护脚本和疑似残留的 Codex 子进程，后三组不计入 Codex 本体的数字。
//!
//! CPU% 不读 `ps` 的累计百分比（那是进程启动以来的平均值），而是用相邻两次采样的
//! cputime 差值除以实际间隔；第一次采样没有基线，按 0 处理。
//!
//! 「回收」只让页面做 JS 垃圾回收并通知 Chromium 丢掉图片 / 字体缓存；「深度回收」
//! 才重新加载 Codex 页面；只有用户点「结束这些进程」时才会对残留进程发 SIGTERM。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use serde_json::{Value, json};

use crate::cdp;

/// 上一次采样的 cputime（秒）与时刻，用来算 CPU%。
static CPU_BASELINE: LazyLock<Mutex<HashMap<u32, (f64, Instant)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// 深度回收结果只保留两分钟：页面刷新后拓展重新注入时靠它补一次提示，过期后不再打扰。
const DEEP_RECLAIM_TTL_MS: u64 = 2 * 60 * 1000;
const DEEP_RECLAIM_FILE: &str = "memory-deep-reclaim.json";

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
    let mut procs = sample_processes()?;
    apply_cpu_percent(&mut procs, Instant::now());
    Ok(build_stats(&procs))
}

/// Windows 暂时没有等价实现；需要时改用 Win32 的进程枚举 API。
/// shortcut: Windows 返回 unsupported，升级到需要支持 Windows 时再补。
#[cfg(windows)]
pub fn stats() -> anyhow::Result<Value> {
    Ok(json!({"status": "unsupported", "message": "Windows 暂不支持内存采样"}))
}

#[cfg(not(windows))]
fn sample_processes() -> anyhow::Result<Vec<Proc>> {
    let output = std::process::Command::new("ps")
        .args(["-axo", "pid=,ppid=,rss=,time=,args="])
        .output()
        .map_err(|error| anyhow::anyhow!("无法执行 ps：{error}"))?;
    if !output.status.success() {
        anyhow::bail!("ps 退出码 {:?}", output.status.code());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    Ok(parse_ps_output(&text))
}

#[cfg(windows)]
fn sample_processes() -> anyhow::Result<Vec<Proc>> {
    anyhow::bail!("Windows 暂不支持内存采样")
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

/// `~/.codex/plugins/cache/.../ChatGPT for Chrome chrome-extension://...` 是 Chrome 的
/// 扩展原生宿主，不是 Codex 主进程；它的 argv[0] 恰好叫 ChatGPT，不能走兜底判定。
fn is_chrome_extension_host(proc: &Proc) -> bool {
    let args = proc.args.to_ascii_lowercase();
    args.contains("chrome-extension://")
        || (args.contains("/.codex/plugins/cache/") && args.contains("extension-host"))
}

/// Codex 的 Electron 进程（主进程、渲染、GPU、辅助、crashpad）。
fn is_codex_electron(proc: &Proc) -> bool {
    let args = proc.args.to_ascii_lowercase();
    if args.contains("/chatgpt.app/contents/") || args.contains("/codex.app/contents/") {
        return true;
    }
    // Linux 下没有 .app 目录，Electron 可执行文件通常就叫 chatgpt。
    !is_chrome_extension_host(proc)
        && basename(first_token(&proc.args)).eq_ignore_ascii_case("chatgpt")
}

fn is_crashpad_handler(proc: &Proc) -> bool {
    proc.args.to_ascii_lowercase().contains("crashpad_handler")
}

fn is_codex_max_root(proc: &Proc) -> bool {
    basename(first_token(&proc.args)).eq_ignore_ascii_case("codex-max")
}

/// `~/.ssh/codex2autodl-*.watchdog.sh` 的守护脚本。
fn is_tunnel_watchdog(proc: &Proc) -> bool {
    let args = proc.args.to_ascii_lowercase();
    args.contains("/.ssh/codex2autodl-") && args.contains(".watchdog.sh")
}

/// 守护脚本用 `ssh -fN -M -S ...codex2autodl-*.sock` 拉起的常驻隧道；-f 后父进程是 launchd。
fn is_tunnel_ssh_master(proc: &Proc) -> bool {
    let args = proc.args.to_ascii_lowercase();
    basename(first_token(&proc.args)).eq_ignore_ascii_case("ssh")
        && args.contains("/.ssh/codex2autodl-")
        && args.contains(".sock")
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

/// 父进程已经不在（ppid 1），且能明确看出是 Codex 派生的辅助进程。
///
/// 只认三类：旧的 `codex app-server`、Codex 自带的 cua / node_repl 工具、
/// 参数里带 `~/.codex` 且名字含 mcp 的 Node / Python 服务。宁可漏报，不错杀。
fn is_likely_orphan(proc: &Proc) -> bool {
    if proc.ppid != 1 || proc.pid <= 1 {
        return false;
    }
    if is_app_server_root(proc) {
        return true;
    }
    let args = proc.args.to_ascii_lowercase();
    if args.contains("/cua_node/") {
        return true;
    }
    let executable = basename(first_token(&proc.args)).to_ascii_lowercase();
    let is_runtime = matches!(
        executable.as_str(),
        "node" | "bun" | "deno" | "python" | "python3"
    );
    is_runtime && args.contains("/.codex/") && args.contains("mcp")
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

/// 根进程及其全部后代（父子链只沿本机进程表，深度有限）。
fn with_descendants(procs: &[Proc], roots: &HashSet<u32>) -> HashSet<u32> {
    let mut result = roots.clone();
    for _ in 0..256 {
        let mut changed = false;
        for proc in procs {
            if result.contains(&proc.ppid) && result.insert(proc.pid) {
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    result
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
    // crashpad 的路径里有带空格的 `Codex Framework.framework`，按空格切出来的
    // argv[0] 正好是 `Codex`，会被误叫成主进程；必须在通用分支之前认出来。
    if is_crashpad_handler(proc) {
        return "Codex 崩溃上报".to_string();
    }
    if proc.args.to_ascii_lowercase().contains("bare-modifier-monitor") {
        return "Codex 修饰键监视".to_string();
    }
    if is_chrome_extension_host(proc) {
        return "Chrome 扩展宿主".to_string();
    }
    if is_tunnel_watchdog(proc) {
        return "SSH 隧道守护脚本".to_string();
    }
    if is_tunnel_ssh_master(proc) {
        return "SSH 隧道".to_string();
    }
    if is_codex_max_root(proc) {
        return "codex-max".to_string();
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
    let codex_max_roots: HashSet<u32> = procs
        .iter()
        .filter(|proc| is_codex_max_root(proc))
        .map(|proc| proc.pid)
        .collect();
    let self_pids = with_descendants(procs, &codex_max_roots);
    let tunnel_roots: HashSet<u32> = procs
        .iter()
        .filter(|proc| is_tunnel_watchdog(proc) || is_tunnel_ssh_master(proc))
        .map(|proc| proc.pid)
        .collect();
    let tunnel_pids = with_descendants(procs, &tunnel_roots);

    let mut codex = Vec::new();
    let mut mcp = Vec::new();
    let mut command = Vec::new();
    let mut orphans = Vec::new();
    let mut own = Vec::new();
    let mut tunnel = Vec::new();
    let mut body_renderers = Vec::new();
    for (index, proc) in procs.iter().enumerate() {
        // codex-max 自身和隧道守护脚本可能由 Codex 或 launchd 启动，先归到各自分组，
        // 不能再算进 Codex 本体。
        if self_pids.contains(&proc.pid) {
            own.push(index);
            continue;
        }
        if tunnel_pids.contains(&proc.pid) {
            tunnel.push(index);
            continue;
        }
        // 旧的 app-server 也是 app_server_root，必须先按 ppid 判残留，否则会混进 Codex 本体。
        if is_likely_orphan(proc) {
            orphans.push(index);
            continue;
        }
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
        if is_chrome_extension_host(proc) {
            mcp.push(index);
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
        "lastDeepReclaim": read_last_deep_result(),
        "groups": {
            "codex": codex_value,
            "mcp": group_value(&mcp),
            "command": group_value(&command),
            "orphans": group_value(&orphans),
            "self": group_value(&own),
            "tunnel": group_value(&tunnel),
        },
    })
}

fn round2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

/// 只统计 Codex 渲染进程的 RSS（多个标签页的渲染进程一起算），用来对比回收前后。
fn renderer_rss_bytes(procs: &[Proc]) -> u64 {
    procs
        .iter()
        .filter(|proc| is_codex_electron(proc) && proc.is_renderer())
        .map(|proc| proc.rss_bytes)
        .sum()
}

async fn sample_renderer_rss() -> Option<u64> {
    tokio::task::spawn_blocking(|| sample_processes().ok().map(|procs| renderer_rss_bytes(&procs)))
        .await
        .ok()
        .flatten()
}

/// 让 Codex 的页面目标做一次 JS 垃圾回收 + Chromium 缓存压力通知，并返回前后 JS 堆、
/// 渲染进程 RSS 的大小。
pub async fn reclaim(debug_port: u16) -> anyhow::Result<Value> {
    let targets = cdp::list_targets(debug_port).await?;
    let pages: Vec<_> = targets
        .iter()
        .filter(|target| cdp::extension_cdp_kind(target).is_some())
        .collect();
    if pages.is_empty() {
        anyhow::bail!("没有找到可回收的 Codex 页面");
    }

    let rss_before = sample_renderer_rss().await;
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
        // critical 会让 Chromium 丢掉图片 / 字体 / V8 代码缓存，回收效果比单纯 GC 明显。
        let _ = crate::bridge::send_cdp_command(
            websocket,
            "Memory.simulatePressureNotification",
            json!({ "level": "critical" }),
        )
        .await;
        let collected = crate::bridge::send_cdp_command(
            websocket,
            "HeapProfiler.collectGarbage",
            json!({}),
        )
        .await;
        // 压力通知触发的清理是异步的，等一拍再量。
        tokio::time::sleep(Duration::from_millis(150)).await;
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

    tokio::time::sleep(Duration::from_millis(300)).await;
    let rss_after = sample_renderer_rss().await;
    let mut result = json!({
        "status": "ok",
        "targets": measured,
        "failedTargets": failed,
        "beforeBytes": before,
        "afterBytes": after,
        "freedBytes": before.saturating_sub(after),
    });
    if let (Some(rss_before), Some(rss_after)) = (rss_before, rss_after) {
        result["rssBeforeBytes"] = json!(rss_before);
        result["rssAfterBytes"] = json!(rss_after);
        result["rssFreedBytes"] = json!(rss_before.saturating_sub(rss_after));
    }
    Ok(result)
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

/// 深度回收：重新加载主 Codex 页面。页面里的 codex-max 注入由看门狗在几秒内补回
/// （BridgeReinjector：每 5 秒探测桥接健康度，失效后重新注入，首次不等待退避）。
pub async fn reclaim_deep(debug_port: u16) -> anyhow::Result<Value> {
    let targets = cdp::list_targets(debug_port).await?;
    let target = cdp::pick_injectable_codex_page_target(&targets)?;
    let websocket = target
        .web_socket_debugger_url
        .as_deref()
        .context("Codex 页面没有 CDP WebSocket 地址")?;
    let rss_before = sample_renderer_rss().await;
    crate::bridge::send_cdp_command(websocket, "Page.reload", json!({})).await?;
    wait_for_page_target(debug_port, &target.id).await;
    // 页面重建完 React 树还要一点时间，等它稳定后再量 RSS。
    tokio::time::sleep(Duration::from_millis(1200)).await;
    let rss_after = sample_renderer_rss().await;
    let at = now_ms();
    let mut result = json!({
        "status": "ok",
        "at": at,
        "targetId": target.id,
        "url": target.url,
    });
    if let (Some(rss_before), Some(rss_after)) = (rss_before, rss_after) {
        result["rssBeforeBytes"] = json!(rss_before);
        result["rssAfterBytes"] = json!(rss_after);
        result["rssFreedBytes"] = json!(rss_before.saturating_sub(rss_after));
    }
    save_last_deep_result(&result);
    Ok(result)
}

async fn wait_for_page_target(debug_port: u16, target_id: &str) {
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if let Ok(targets) = cdp::list_targets(debug_port).await
            && targets
                .iter()
                .any(|target| target.id == target_id && cdp::is_injectable_page_target(target))
        {
            return;
        }
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn deep_result_path() -> PathBuf {
    crate::paths::default_app_state_dir().join(DEEP_RECLAIM_FILE)
}

fn save_last_deep_result(result: &Value) {
    let path = deep_result_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string(result) {
        let _ = crate::settings::atomic_write(&path, text.as_bytes());
    }
}

/// 只有两分钟内的结果才返回：页面刷新后拓展重新注入，靠它补一次「深度回收完成」提示。
fn read_last_deep_result() -> Option<Value> {
    let text = fs::read_to_string(deep_result_path()).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let at = value.get("at")?.as_u64()?;
    (now_ms().saturating_sub(at) <= DEEP_RECLAIM_TTL_MS).then_some(value)
}

fn orphan_pids(procs: &[Proc], self_pid: u32) -> Vec<u32> {
    procs
        .iter()
        .filter(|proc| proc.pid != self_pid && is_likely_orphan(proc))
        .map(|proc| proc.pid)
        .collect()
}

/// 只结束重新分类后仍然是残留的进程；先 SIGTERM，给它们自己退出的机会。
#[cfg(not(windows))]
pub fn terminate_orphans() -> anyhow::Result<Value> {
    let procs = sample_processes()?;
    let mut terminated = Vec::new();
    let mut failed = Vec::new();
    for pid in orphan_pids(&procs, std::process::id()) {
        match std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status()
        {
            Ok(status) if status.success() => terminated.push(pid),
            _ => failed.push(pid),
        }
    }
    Ok(json!({
        "status": "ok",
        "terminated": terminated.len(),
        "pids": terminated,
        "failed": failed,
    }))
}

#[cfg(windows)]
pub fn terminate_orphans() -> anyhow::Result<Value> {
    Ok(json!({"status": "unsupported", "message": "Windows 暂不支持结束残留进程"}))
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

    fn group_pids(stats: &Value, group: &str) -> Vec<u64> {
        stats["groups"][group]["processes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["pid"].as_u64().unwrap())
            .collect()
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
        let codex_pids = group_pids(&stats, "codex");
        assert!(codex_pids.contains(&100) && codex_pids.contains(&101) && codex_pids.contains(&102));
        assert!(!codex_pids.contains(&103));
        let mcp = stats["groups"]["mcp"]["processes"].as_array().unwrap();
        assert_eq!(mcp[0]["pid"], 103);
        let command_pids = group_pids(&stats, "command");
        assert_eq!(command_pids.len(), 2);
        assert!(command_pids.contains(&104) && command_pids.contains(&105));
        assert!(!codex_pids.contains(&200));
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
        // 还在用的 app-server 挂在 Codex 主进程下面；ppid 1 的会被当作残留进程。
        let parent = proc(300, 1, 500, "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT");
        let root = proc(301, 300, 1000, "/opt/codex app-server");
        assert!(is_app_server_root(&root));
        let stats = build_stats(&[parent, root]);
        assert_eq!(stats["memoryBytes"], 1500 * 1024);
        assert!(group_pids(&stats, "codex").contains(&301));
    }

    #[test]
    fn crashpad_handler_is_named_and_kept_out_of_the_main_process_name() {
        // 路径里的 `Codex Framework.framework` 带空格，按空格切出来的 argv[0] 是 `Codex`；
        // 以前会显示成两个 8 MB 的「Codex 主进程」。
        let procs = vec![
            proc(82460, 1, 600_000, "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"),
            proc(82462, 1, 8496, "/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/158/Helpers/browser_crashpad_handler --monitor-self --database=/Users/x/Library/Application Support/Codex/Crashpad"),
        ];

        let stats = build_stats(&procs);
        let rows = stats["groups"]["codex"]["processes"].as_array().unwrap();
        let crashpad = rows.iter().find(|row| row["pid"] == 82462).unwrap();
        assert_eq!(crashpad["name"], "Codex 崩溃上报");
        let main = rows.iter().find(|row| row["pid"] == 82460).unwrap();
        assert_eq!(main["name"], "Codex 主进程");
    }

    #[test]
    fn chrome_extension_native_host_is_not_a_codex_main_process() {
        let host = proc(
            7479,
            7202,
            4912,
            "/Users/u/.codex/plugins/cache/openai-bundled/chrome/latest/extension-host/macos/arm64/ChatGPT for Chrome chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/",
        );
        assert!(!is_codex_electron(&host));
        let stats = build_stats(&[host]);
        assert!(group_pids(&stats, "codex").is_empty());
        let mcp = stats["groups"]["mcp"]["processes"].as_array().unwrap();
        assert_eq!(mcp[0]["name"], "Chrome 扩展宿主");
    }

    #[test]
    fn codex_max_self_and_tunnel_groups_do_not_count_toward_codex() {
        let procs = vec![
            proc(10, 1, 200_000, "/Users/u/codex-max.app/Contents/MacOS/codex-max"),
            proc(11, 10, 3000, "open -W -a /Applications/ChatGPT.app -args"),
            proc(20, 1, 500_000, "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"),
            proc(30, 1, 6000, "/bin/bash /Users/u/.ssh/codex2autodl-foo-proxy-18890.watchdog.sh"),
            proc(31, 30, 1000, "sleep 120"),
            proc(32, 1, 2000, "ssh -fN -M -S /Users/u/.ssh/codex2autodl-foo-proxy-18890.sock -o ExitOnForwardFailure=yes host"),
        ];

        let stats = build_stats(&procs);
        let mut self_pids = group_pids(&stats, "self");
        self_pids.sort();
        assert_eq!(self_pids, vec![10, 11]);
        let mut tunnel_pids = group_pids(&stats, "tunnel");
        tunnel_pids.sort();
        assert_eq!(tunnel_pids, vec![30, 31, 32]);
        assert_eq!(group_pids(&stats, "codex"), vec![20]);
        assert_eq!(stats["memoryBytes"], 500_000 * 1024);
        let tunnel_rows = stats["groups"]["tunnel"]["processes"].as_array().unwrap();
        assert!(tunnel_rows.iter().any(|row| row["name"] == "SSH 隧道守护脚本"));
        assert!(tunnel_rows.iter().any(|row| row["name"] == "SSH 隧道"));
    }

    #[test]
    fn orphan_classifier_is_conservative() {
        let procs = vec![
            proc(20, 1, 500_000, "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"),
            proc(500, 1, 1000, "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex app-server"),
            proc(501, 1, 1000, "/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl"),
            proc(502, 1, 1000, "/usr/local/bin/node /Users/u/.codex/mcp/server.js"),
            proc(503, 1, 1000, "/usr/local/bin/node /opt/unrelated/server.js"),
            proc(504, 20, 2000, "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex app-server"),
            proc(505, 1, 1000, "/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Helpers/browser_crashpad_handler"),
        ];

        let stats = build_stats(&procs);
        let mut orphans = group_pids(&stats, "orphans");
        orphans.sort();
        assert_eq!(orphans, vec![500, 501, 502]);
        // 父进程还活着的 app-server 正常计入 Codex 本体。
        assert!(group_pids(&stats, "codex").contains(&504));
        assert!(!group_pids(&stats, "orphans").contains(&505));
        assert_eq!(orphan_pids(&procs, 20), vec![500, 501, 502]);
        assert!(!orphan_pids(&procs, 20).contains(&std::process::id()));
    }

    #[test]
    fn renderer_rss_only_sums_codex_renderers() {
        let procs = vec![
            proc(1, 1, 1000, "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT"),
            proc(2, 1, 2000, "/Applications/ChatGPT.app/Contents/Frameworks/Helpers/Codex (Aperitif Renderer) --type=renderer"),
            proc(3, 2, 3000, "/Applications/ChatGPT.app/Contents/Frameworks/Helpers/Codex (Aperitif Renderer) --type=renderer"),
            proc(4, 1, 4000, "/Users/u/.codex/plugins/cache/x/ChatGPT for Chrome chrome-extension://abc/"),
            proc(5, 1, 5000, "/Applications/ChatGPT.app/Contents/Frameworks/Helpers/browser_crashpad_handler"),
        ];
        assert_eq!(renderer_rss_bytes(&procs), 5000 * 1024);
    }
}

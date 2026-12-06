use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use codex_plus_core::script_market::{self, MarketScript, ScriptMarketManifest};
use codex_plus_core::settings::{BackendSettings, SettingsStore};
use codex_plus_core::status::{LaunchStatus, StatusStore};
use codex_plus_core::user_scripts::UserScriptManager;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::Emitter;

use crate::install::{self, InstallActionResult};

// 扫描快照仅驻留后端内存，不接受前端指定磁盘路径，不开放给扩展路由。
static AGENT_CACHE_PLAN: OnceLock<Mutex<Option<codex_plus_core::agent_cache::CachePlan>>> =
    OnceLock::new();

#[tauri::command]
pub async fn scan_agent_cache() -> CommandResult<Value> {
    let result = tauri::async_runtime::spawn_blocking(|| -> anyhow::Result<Value> {
        let mut slot = AGENT_CACHE_PLAN
            .get_or_init(|| Mutex::new(None))
            .lock()
            .map_err(|_| anyhow::anyhow!("缓存扫描状态不可用"))?;
        *slot = None;
        let plan = codex_plus_core::agent_cache::scan_default()?;
        let report = serde_json::to_value(&plan.report)?;
        *slot = Some(plan);
        Ok(json!({ "report": report }))
    })
    .await;
    match result {
        Ok(Ok(payload)) => ok("缓存扫描完成。", payload),
        Ok(Err(error)) => failed(&error.to_string(), json!({})),
        Err(error) => failed(&format!("缓存扫描失败：{error}"), json!({})),
    }
}

#[tauri::command]
pub async fn clean_agent_cache(
    scan_id: String,
    group_ids: Vec<String>,
    confirmed: bool,
) -> CommandResult<Value> {
    let result = tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Value> {
        anyhow::ensure!(confirmed, "尚未确认清理。");
        let mut slot = AGENT_CACHE_PLAN
            .get_or_init(|| Mutex::new(None))
            .lock()
            .map_err(|_| anyhow::anyhow!("缓存扫描状态不可用"))?;
        let plan = slot
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("请先扫描缓存。"))?;
        plan.validate_selection(&scan_id, &group_ids, SystemTime::now())?;
        // 持锁消费快照，阻止并行扫描/清理和重复执行。
        let plan = slot.take().unwrap();
        let result = plan.clean(&scan_id, &group_ids, confirmed)?;
        Ok(json!({ "result": result }))
    })
    .await;
    match result {
        Ok(Ok(payload)) => ok("缓存清理完成。", payload),
        Ok(Err(error)) => failed(&error.to_string(), json!({})),
        Err(error) => failed(&format!("缓存清理失败：{error}"), json!({})),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CommandResult<T>
where
    T: Serialize,
{
    pub status: String,
    pub message: String,
    #[serde(flatten)]
    pub payload: T,
}

#[derive(Debug, Clone, Serialize)]
pub struct VersionPayload {
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PathState {
    pub status: String,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct OverviewPayload {
    pub codex_app: PathState,
    pub codex_version: Option<String>,
    pub silent_shortcut: PathState,
    pub management_shortcut: PathState,
    pub latest_launch: Option<LaunchStatus>,
    pub runtime_health: crate::runtime_health::RuntimeHealth,
    pub current_version: String,
    pub update_status: String,
    pub settings_path: String,
    pub logs_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SettingsPayload {
    pub revision: String,
    pub settings: BackendSettings,
    pub settings_path: String,
    pub user_scripts: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeixinQrPayload {
    pub qr_status: String,
    pub qr_content: String,
    pub qr_svg: String,
    pub account_id: String,
    pub linked_user_id: String,
    pub has_token: bool,
}

struct WeixinQrSession {
    base_url: String,
    route_tag: String,
    qr_code: String,
    qr_content: String,
    qr_svg: String,
}

struct WeixinRuntime {
    stop: Arc<AtomicBool>,
    codex_path: codex_plus_core::connect::WeixinCodexPath,
    outbound: codex_plus_core::connect::outbound::OutboundPolicy,
    finished: tokio::sync::watch::Receiver<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSessionsPayload {
    pub db_path: String,
    pub db_paths: Vec<String>,
    pub sessions: Vec<codex_plus_data::LocalSession>,
    pub offset: usize,
    pub limit: usize,
    pub has_more: bool,
    /// 筛选后的会话总数。
    pub total_count: usize,
    /// 筛选结果里每个项目的会话数（不受分页影响），按项目分组时显示整个项目的数量。
    pub projects: Vec<LocalSessionProjectCount>,
    /// 本页对应的搜索词和归档筛选，界面据此判断结果是不是当前条件的。
    pub query: String,
    pub archived: Option<bool>,
}

impl LocalSessionsPayload {
    fn empty(offset: usize, limit: usize) -> Self {
        Self {
            db_path: String::new(),
            db_paths: Vec::new(),
            sessions: Vec::new(),
            offset,
            limit,
            has_more: false,
            total_count: 0,
            projects: Vec::new(),
            query: String::new(),
            archived: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSessionProjectCount {
    pub path: String,
    pub count: usize,
}

const DEFAULT_LOCAL_SESSIONS_PAGE_SIZE: usize = 50;
const MAX_LOCAL_SESSIONS_PAGE_SIZE: usize = 100;

fn default_local_sessions_page_size() -> usize {
    DEFAULT_LOCAL_SESSIONS_PAGE_SIZE
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListLocalSessionsRequest {
    #[serde(default)]
    pub offset: usize,
    #[serde(default = "default_local_sessions_page_size")]
    pub limit: usize,
    /// 搜索词：标题、目录、会话 ID、供应商里每个词都出现才算命中。在全部会话里搜，不只是当前页。
    #[serde(default)]
    pub query: String,
    /// 只看某个项目目录下的会话。
    #[serde(default)]
    pub cwd: Option<String>,
    /// `true` 只看已归档，`false` 只看未归档，不传看全部。
    #[serde(default)]
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteLocalSessionRequest {
    pub session_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub db_path: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteLocalSessionsRequest {
    #[serde(default)]
    pub sessions: Vec<DeleteLocalSessionRequest>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayPayload {
    pub authenticated: bool,
    pub auth_source: String,
    pub account_label: Option<String>,
    pub config_path: String,
    pub configured: bool,
    pub requires_openai_auth: bool,
    pub has_bearer_token: bool,
    pub backup_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayFilesPayload {
    pub config_path: String,
    pub auth_path: String,
    pub config_contents: String,
    pub auth_contents: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelaySwitchPayload {
    pub settings: BackendSettings,
    pub relay: RelayPayload,
    pub settings_path: String,
    pub user_scripts: Value,
    /// 实时配置 endpoint 被外部改过而停下时才有，前端据此弹窗让用户选择（#2666）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_conflict: Option<LiveConflictPayload>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveConflictPayload {
    pub profile_id: String,
    pub profile_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsBackfillPayload {
    pub settings: BackendSettings,
    /// 回填因实时 endpoint 被外部改过而停下（#2666）；随后的切换会弹窗处理，前端不必再提示一次。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub live_conflict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextEntriesPayload {
    pub settings: BackendSettings,
    pub entries: codex_plus_core::codex_config::CodexContextEntries,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveContextEntriesPayload {
    pub entries: codex_plus_core::codex_config::CodexContextEntries,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractRelayCommonConfigPayload {
    pub common_config_contents: String,
    pub profile_config_contents: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayProfileTestPayload {
    pub http_status: u16,
    pub endpoint: String,
    pub response_preview: String,
    pub protocol_valid: bool,
    pub completion_status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayProfileModelsPayload {
    pub models: Vec<String>,
    pub endpoint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDoctorCheck {
    pub id: String,
    pub title: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderDoctorPayload {
    pub profile_name: String,
    pub model: String,
    pub summary: String,
    pub recommendation: String,
    pub checks: Vec<ProviderDoctorCheck>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveEnvConflictsRequest {
    pub names: Vec<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveRelayFileRequest {
    pub kind: String,
    pub contents: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackfillRelayProfileRequest {
    pub settings: BackendSettings,
    pub profile_id: String,
    #[serde(default)]
    pub adopt_provider_identity: bool,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextSettingsRequest {
    pub settings: BackendSettings,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextEntryRequest {
    pub settings: BackendSettings,
    pub kind: String,
    pub id: String,
    pub toml_body: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextDeleteRequest {
    pub settings: BackendSettings,
    pub kind: String,
    pub id: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractRelayCommonConfigRequest {
    pub config_contents: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    #[serde(default)]
    pub app_path: String,
    #[serde(default = "default_debug_port")]
    pub debug_port: u16,
    #[serde(default = "default_helper_port")]
    pub helper_port: u16,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogRequest {
    #[serde(default = "default_log_lines")]
    pub lines: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogsPayload {
    pub path: String,
    pub text: String,
    pub lines: usize,
    pub truncated: bool,
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiagnosticsPayload {
    pub report: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct SettingsExportDocument {
    schema: u8,
    exported_at_ms: u64,
    settings: BackendSettings,
}

#[derive(Debug, Clone, Serialize)]
pub struct WatcherPayload {
    pub enabled: bool,
    pub disabled_flag: String,
    pub start_minimized: bool,
    pub start_codex: bool,
    pub start_codex_on_open: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScriptMarketPayload {
    pub market: Value,
    pub user_scripts: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupPayload {
    pub show_update: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolEntry {
    /// 工具的稳定标识，如 `codex` / `grok`。
    pub id: String,
    pub name: String,
    /// 该工具的配置根目录，UI 上作为副标题展示。
    pub home_dir: String,
    /// 供应商 profile 的写盘能力是否已接好；未接好的工具在 UI 上显示为不可切。
    pub switchable: bool,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsPayload {
    pub tools: Vec<ToolEntry>,
    pub active_tool: String,
}

/// 列出所有已注册的工具及其当前状态，供顶栏切换条渲染。
///
/// 注意：这里只读，不写盘。切换「当前聚焦的工具」由 save_settings 负责，
/// 因为那只是 UI 状态，不该触发任何配置文件写入。
#[tauri::command]
pub fn list_tools() -> CommandResult<ToolsPayload> {
    let settings = SettingsStore::default().load().unwrap_or_default();
    let tools = codex_plus_core::tools::tool_specs()
        .into_iter()
        .map(|spec| ToolEntry {
            id: spec.id.as_str().to_string(),
            name: spec.name,
            home_dir: spec.home_dir,
            switchable: spec.switchable,
            active: settings.active_tool == spec.id,
        })
        .collect();

    let payload = ToolsPayload {
        tools,
        active_tool: settings.active_tool.as_str().to_string(),
    };
    ok("工具列表已加载。", payload)
}

#[tauri::command]
pub fn backend_version() -> CommandResult<VersionPayload> {
    ok(
        "后端版本已读取。",
        VersionPayload {
            version: codex_plus_core::version::VERSION.to_string(),
        },
    )
}

#[tauri::command]
pub fn startup_options() -> CommandResult<StartupPayload> {
    ok(
        "启动参数已读取。",
        StartupPayload {
            show_update: startup_should_show_update(),
        },
    )
}

#[tauri::command]
pub fn consume_pending_manager_navigation()
-> Result<Option<codex_plus_core::manager_navigation::ManagerNavigationIntent>, String> {
    codex_plus_core::manager_navigation::consume_pending_manager_navigation()
        .map_err(|error| error.to_string())
}

pub fn startup_should_show_update() -> bool {
    should_show_update(
        std::env::args(),
        std::env::var("CODEX_PLUS_SHOW_UPDATE").ok().as_deref(),
    )
}

fn should_show_update<I, S>(args: I, env_value: Option<&str>) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|arg| arg.as_ref() == "--show-update") || env_value == Some("1")
}

/// 只查 Codex 桌面端进程还在不在，给前端定期轻量轮询用（#2778：在 Codex 自己的窗口里
/// 退出后，侧栏和顶栏仍显示「运行中 / 停止 Codex」）。不读设置、不探测端口，状态变了
/// 前端再走完整的 `load_overview`。后台任务失败返回 None，前端忽略这一轮。
#[tauri::command]
pub async fn codex_app_running() -> Option<bool> {
    tauri::async_runtime::spawn_blocking(|| {
        !codex_plus_core::watcher::find_codex_processes().is_empty()
    })
    .await
    .ok()
}

#[tauri::command]
pub async fn load_overview() -> CommandResult<OverviewPayload> {
    let payload = tauri::async_runtime::spawn_blocking(load_overview_payload).await;
    let Ok((codex_app_path, entrypoints, latest_launch, runtime_health)) = payload else {
        return failed(
            "概览后台任务失败。",
            OverviewPayload {
                codex_app: path_state(None),
                codex_version: None,
                silent_shortcut: path_state(None),
                management_shortcut: path_state(None),
                latest_launch: None,
                runtime_health: crate::runtime_health::RuntimeHealth::unavailable(),
                current_version: codex_plus_core::version::VERSION.to_string(),
                update_status: "not_checked".to_string(),
                settings_path: codex_plus_core::paths::default_settings_path()
                    .to_string_lossy()
                    .to_string(),
                logs_path: codex_plus_core::paths::default_diagnostic_log_path()
                    .to_string_lossy()
                    .to_string(),
            },
        );
    };
    ok(
        "概览已加载。",
        OverviewPayload {
            codex_version: codex_app_path
                .as_deref()
                .and_then(codex_plus_core::app_paths::codex_app_version),
            codex_app: path_state(codex_app_path),
            silent_shortcut: shortcut_state(entrypoints.silent_shortcut),
            management_shortcut: shortcut_state(entrypoints.management_shortcut),
            latest_launch,
            runtime_health,
            current_version: codex_plus_core::version::VERSION.to_string(),
            update_status: "not_checked".to_string(),
            settings_path: codex_plus_core::paths::default_settings_path()
                .to_string_lossy()
                .to_string(),
            logs_path: codex_plus_core::paths::default_diagnostic_log_path()
                .to_string_lossy()
                .to_string(),
        },
    )
}

#[tauri::command]
pub async fn launch_codex_plus(request: LaunchRequest) -> CommandResult<Value> {
    match tauri::async_runtime::spawn_blocking(move || {
        let _guard = match try_acquire_launch_guard() {
            Ok(guard) => guard,
            Err(message) => return failed(message, json!({})),
        };
        spawn_codex_plus_launch(request, "启动任务已在后台开始，可稍后查看概览状态。")
    })
    .await
    {
        Ok(result) => result,
        Err(error) => failed(&format!("启动后台任务失败：{error}"), json!({})),
    }
}

#[tauri::command]
pub async fn restart_codex_plus(request: LaunchRequest) -> CommandResult<Value> {
    match tauri::async_runtime::spawn_blocking(move || restart_codex_plus_blocking(request)).await {
        Ok(result) => result,
        Err(error) => failed(&format!("重启后台任务失败：{error}"), json!({})),
    }
}

static LAUNCH_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

struct LaunchGuard;

impl Drop for LaunchGuard {
    fn drop(&mut self) {
        LAUNCH_IN_PROGRESS.store(false, Ordering::Release);
    }
}

fn try_acquire_launch_guard() -> Result<LaunchGuard, &'static str> {
    LAUNCH_IN_PROGRESS
        .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
        .map(|_| LaunchGuard)
        .map_err(|_| "启动或重启正在进行，请等待本次操作完成。")
}

/// 供自动接管守护线程复用同一把串行锁：它与用户点「启动/重启」必须互斥，
/// 否则会出现两套 launcher 会话抢同一个官方 App。
pub fn try_acquire_launch_guard_for_takeover() -> Result<impl Drop, &'static str> {
    try_acquire_launch_guard()
}

/// 是否有启动/重启在途（判据用，只读）。
pub fn launch_in_progress() -> bool {
    LAUNCH_IN_PROGRESS.load(Ordering::Acquire)
}

/// 自动接管发起的启动：走与「点启动」完全相同的 launcher 链路。
///
/// 与 `start_embedded_launcher` 的唯一区别是入参由守护线程解析，不接受前端传来的
/// 临时状态。
pub fn run_auto_takeover_launch(request: LaunchRequest) -> Result<(), String> {
    if crate::app_is_exiting() {
        return Err("Codex++ 正在退出，未启动 Codex".to_string());
    }
    let launch_options = codex_plus_launcher::LaunchOptions {
        app_dir: (!request.app_path.trim().is_empty())
            .then(|| PathBuf::from(request.app_path.trim())),
        debug_port: request.debug_port,
        helper_port: request.helper_port,
        status_store: StatusStore::default(),
        ..Default::default()
    };
    codex_plus_launcher::start(launch_options).map_err(|error| error.to_string())
}

// 界面会轮询 / 聚焦时读：不占主线程。
#[tauri::command(async)]
pub fn load_auto_takeover_state() -> CommandResult<crate::auto_takeover::AutoTakeoverPayload> {
    ok("自动接管状态已加载。", crate::auto_takeover::payload())
}

#[tauri::command]
pub fn take_over_codex_now() -> CommandResult<crate::auto_takeover::AutoTakeoverPayload> {
    match crate::auto_takeover::take_over_now() {
        Ok(()) => ok("已发起接管。", crate::auto_takeover::payload()),
        Err(message) => failed(&message, crate::auto_takeover::payload()),
    }
}

#[tauri::command]
pub fn pause_auto_takeover_for_instance() -> CommandResult<crate::auto_takeover::AutoTakeoverPayload>
{
    match crate::auto_takeover::pause_until_next_instance() {
        Ok(()) => ok(
            "本次不再自动接管，重启官方 App 后恢复。",
            crate::auto_takeover::payload(),
        ),
        Err(message) => failed(&message, crate::auto_takeover::payload()),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum RestartDisposition {
    LaunchOnly,
    StopAndRestart,
}

fn restart_disposition(app_running: bool, is_windows: bool) -> RestartDisposition {
    if !is_windows && !app_running {
        RestartDisposition::LaunchOnly
    } else {
        RestartDisposition::StopAndRestart
    }
}

fn restart_codex_plus_blocking(request: LaunchRequest) -> CommandResult<Value> {
    let _launch_guard = match try_acquire_launch_guard() {
        Ok(guard) => guard,
        Err(message) => return failed(message, json!({})),
    };
    let request = normalize_launch_request(request);
    let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
        "manager.restart_requested",
        json!({
            "debug_port": request.debug_port,
            "helper_port": request.helper_port,
            "app_path": request.app_path.trim(),
        }),
    );
    // 按本实例的调试端口判定是否在跑。
    // 早先用 `find_codex_processes_for_debug_port`，但它在非 macOS 上返回全部
    // Codex 进程：Windows 上只要有多开实例在跑，就会把「主 Codex 没开」误判成
    // 「已运行」，进而走进重启分支去停进程。
    let app_running =
        codex_plus_core::cdp::endpoint_available(running_debug_port(request.debug_port));
    if restart_disposition(app_running, cfg!(windows))
        == RestartDisposition::LaunchOnly
    {
        // Windows 始终先执行停止流程；其他平台保留原来的直接启动分支。
        return spawn_codex_plus_launch_with(
            request,
            "Codex 未运行，已按直接启动方式在后台唤起。",
            start_embedded_launcher_for_restart,
        );
    }
    let provider_guard = match ensure_provider_sync_is_idle_before_stop() {
        Ok(guard) => guard,
        Err(message) => return failed(&message, json!({})),
    };
    // 停止 Codex 后清理同进程后台服务，再确认浏览器恢复结果。
    // 先记录停止阶段，让界面在等待期间显示进度（issue #2403）。
    // 该状态带的是当前时间戳，早于后面返回给前端的 launch_started_at_ms，
    // 因此等待完成度判定时会被视作 stale，不会误报成最终结果。
    let _ = StatusStore::default().save_latest(&requested_launch_status_with_phase(
        &request,
        "stopping",
        "正在停止 Codex 并清理后台服务…",
        current_timestamp_ms(),
        "restart_stopping",
        10,
    ));
    match stop_codex_plus_for_restart(
        || stop_main_codex_process(&request).map(|_| ()),
        codex_plus_launcher::stop,
    ) {
        Ok(()) => {}
        Err(error) => {
            let message = restart_stop_failure_message(&error);
            if matches!(error, RestartStopError::Runtime(_)) {
                let _ = save_requested_launch_status(
                    &request,
                    "failed",
                    &message,
                    current_timestamp_ms(),
                );
            }
            let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
                "manager.restart_stop_failed",
                json!({"debug_port": request.debug_port, "message": message}),
            );
            return failed(
                &message,
                json!({"debugPort": request.debug_port, "helperPort": request.helper_port}),
            );
        }
    };
    let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
        "manager.restart_starting",
        json!({
            "debug_port": request.debug_port,
            "helper_port": request.helper_port,
            "app_path": request.app_path.trim(),
        }),
    );
    let launch_started_at_ms = current_timestamp_ms();
    if let Err(error) = save_requested_launch_status(
        &request,
        "starting",
        "Codex++ launcher is starting",
        launch_started_at_ms,
    ) {
        return failed(
            &format!("记录重启状态失败，未执行重启：{error}"),
            json!({
                "debugPort": request.debug_port,
                "helperPort": request.helper_port,
            }),
        );
    }
    #[cfg(windows)]
    let start = start_embedded_launcher;
    #[cfg(not(windows))]
    let start = start_embedded_launcher_for_restart;
    match spawn_after_provider_guard_release(provider_guard, &request, start) {
        Ok(()) => {
            let (debug_port, helper_port, started_at_ms) =
                accepted_launch_identity(&request, launch_started_at_ms);
            CommandResult {
                status: "accepted".to_string(),
                message: "Codex 已请求重启，启动任务正在后台运行。".to_string(),
                payload: json!({
                    "debugPort": debug_port,
                    "helperPort": helper_port,
                    "launchStartedAtMs": started_at_ms,
                    "forcedStoppedLauncherCount": 0
                }),
            }
        }
        Err(error) => {
            let message = format!("重启 Codex 失败：{error}");
            let _ =
                save_requested_launch_status(&request, "failed", &message, launch_started_at_ms);
            failed(
                &message,
                json!({
                    "debugPort": request.debug_port,
                    "helperPort": request.helper_port,
                    "launchStartedAtMs": launch_started_at_ms
                }),
            )
        }
    }
}

/// 结束主 Codex 进程并确认退出。重启和「停止 Codex」共用。
fn stop_main_codex_process(request: &LaunchRequest) -> anyhow::Result<usize> {
    #[cfg(windows)]
    {
        let session = codex_plus_launcher::session_snapshot();
        let needs_settings = (session.launch_extra_args.is_none() && !session.owned)
            || (session.app_dir.is_none() && request.app_path.trim().is_empty());
        let settings = needs_settings
            .then(|| SettingsStore::default().load())
            .transpose()?;
        // 设置可能在启动后被编辑；停止时沿用该会话真正使用过的参数。
        let launch_extra_args = session
            .launch_extra_args
            .as_deref()
            .or_else(|| {
                (!session.owned).then(|| {
                    settings
                        .as_ref()
                        .map(|settings| settings.codex_extra_args.as_slice())
                        .unwrap_or_default()
                })
            });
        let owned_debug_port = session.owned.then_some(session.debug_port).flatten();
        let app_dir = session.app_dir.or_else(|| {
            codex_plus_core::app_paths::resolve_codex_app_dir_with_saved(
                (!request.app_path.trim().is_empty())
                    .then(|| Path::new(request.app_path.trim())),
                settings
                    .as_ref()
                    .map(|settings| settings.codex_app_path.as_str()),
            )
        });
        let app_dir = app_dir.ok_or_else(|| anyhow::anyhow!("无法核实 Codex 应用路径"))?;
        let executable = codex_plus_core::app_paths::build_codex_executable(&app_dir);
        // 多开窗口与主实例同一入口，按用户数据目录跳过它们（#3160）。
        return codex_plus_core::watcher::stop_windows_main_codex_processes_excluding_and_wait(
            &executable,
            owned_debug_port,
            launch_extra_args,
            &multi_instance_user_data_roots(),
        );
    }
    #[cfg(not(windows))]
    let debug_port = running_debug_port(request.debug_port);
    #[cfg(not(windows))]
    let was_running = codex_plus_core::cdp::endpoint_available(debug_port)
        || main_codex_running_without_debug_port();
    #[cfg(target_os = "macos")]
    codex_plus_core::watcher::stop_main_codex_processes_and_wait(debug_port);
    #[cfg(not(any(windows, target_os = "macos")))]
    codex_plus_core::watcher::stop_codex_processes_for_debug_port_and_wait(debug_port);
    #[cfg(not(windows))]
    anyhow::ensure!(
        !codex_plus_core::cdp::endpoint_available(debug_port),
        "Codex 进程尚未退出"
    );
    #[cfg(not(windows))]
    anyhow::ensure!(!main_codex_running_without_debug_port(), "Codex 进程尚未退出");
    #[cfg(not(windows))]
    Ok(usize::from(was_running))
}

/// 主 Codex 实际在用的调试端口。
///
/// 首选端口被别的程序占着时，启动器会给 Codex 换一个空闲端口（见
/// `ports::select_packaged_codex_debug_port`）。这时按表单里的端口探测，会把正在运行的 Codex
/// 当成「没开」：「重启」只启动不停止、复用旧会话，「停止」直接报没有在运行（#3191）。
/// 本进程拉起的会话还活着时，以它的端口为准。
fn running_debug_port(requested: u16) -> u16 {
    let session = codex_plus_launcher::session_snapshot();
    resolve_running_debug_port(
        requested,
        session.owned.then_some(session.debug_port).flatten(),
        codex_plus_core::cdp::endpoint_available,
    )
}

fn resolve_running_debug_port(
    requested: u16,
    owned: Option<u16>,
    endpoint_available: impl Fn(u16) -> bool,
) -> u16 {
    match owned {
        Some(port) if port != requested && endpoint_available(port) => port,
        _ => requested,
    }
}

/// 主 Codex 开着却没带调试端口：从 Dock / Finder 等外部启动，调试端口探测不到它。
/// 只在 macOS 上能精确区分它和多开实例；其它平台维持「只认调试端口」。
fn main_codex_running_without_debug_port() -> bool {
    #[cfg(target_os = "macos")]
    return !codex_plus_core::watcher::find_macos_codex_processes_without_debug_port().is_empty();
    #[cfg(not(target_os = "macos"))]
    false
}

/// 侧栏 Codex 行的「停止」：走和重启相同的停止流程（结束进程 → 清理后台服务 → 等浏览器恢复），
/// 只是不再启动新实例。状态记为 stopped / user_stopped，前端据此不把它当成「意外停止」。
#[tauri::command]
pub async fn stop_codex_plus(request: LaunchRequest) -> CommandResult<Value> {
    match tauri::async_runtime::spawn_blocking(move || stop_codex_plus_blocking(request)).await {
        Ok(result) => result,
        Err(error) => failed(&format!("停止后台任务失败：{error}"), json!({})),
    }
}

fn stop_codex_plus_blocking(request: LaunchRequest) -> CommandResult<Value> {
    let _launch_guard = match try_acquire_launch_guard() {
        Ok(guard) => guard,
        Err(message) => return failed(message, json!({})),
    };
    let request = normalize_launch_request(request);
    let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
        "manager.stop_requested",
        json!({
            "debug_port": request.debug_port,
            "helper_port": request.helper_port,
            "app_path": request.app_path.trim()
        }),
    );
    if !cfg!(windows)
        && !codex_plus_core::cdp::endpoint_available(running_debug_port(request.debug_port))
        && !main_codex_running_without_debug_port()
    {
        return ok("Codex 没有在运行。", json!({}));
    }
    let _provider_guard = match ensure_provider_sync_is_idle_before_stop() {
        Ok(guard) => guard,
        Err(message) => return failed(&message, json!({})),
    };
    // 停止失败时要放回原状态，否则界面一直停在「正在停止」（#3160）。
    let previous_status = StatusStore::default().load_latest().ok().flatten();
    let _ = StatusStore::default().save_latest(&requested_launch_status_with_phase(
        &request,
        "stopping",
        "正在停止 Codex 并清理后台服务…",
        current_timestamp_ms(),
        "user_stopping",
        10,
    ));
    let mut stopped_count = None;
    match stop_codex_plus_for_restart(
        || {
            let count = stop_main_codex_process(&request)?;
            stopped_count = Some(count);
            Ok(())
        },
        codex_plus_launcher::stop,
    ) {
        Ok(_) => {
            let stopped_count = stopped_count.unwrap_or_default();
            let message = if stopped_count == 0 {
                "Codex 没有在运行。"
            } else {
                "Codex 已停止。"
            };
            let _ = StatusStore::default().save_latest(&requested_launch_status_with_phase(
                &request,
                "stopped",
                message,
                current_timestamp_ms(),
                "user_stopped",
                100,
            ));
            ok(message, json!({ "stoppedCount": stopped_count }))
        }
        Err(error) => {
            let message = stop_failure_message(&error);
            let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
                "manager.stop_failed",
                json!({"debug_port": request.debug_port, "message": message}),
            );
            if let Some(previous) = previous_status.filter(|status| status.status != "stopping") {
                let _ = StatusStore::default().save_latest(&previous);
            }
            failed(&message, json!({}))
        }
    }
}

fn stop_failure_message(error: &RestartStopError) -> String {
    match error {
        RestartStopError::Codex(error) => format!("Codex 进程尚未确认退出：{error}"),
        RestartStopError::Runtime(error) => {
            format!("Codex 已停止，但后台服务尚未清理完成：{error}")
        }
    }
}

fn stop_codex_plus_for_restart(
    stop_codex: impl FnOnce() -> anyhow::Result<()>,
    stop_runtime: impl FnOnce() -> anyhow::Result<()>,
) -> Result<(), RestartStopError> {
    stop_codex().map_err(RestartStopError::Codex)?;
    stop_runtime().map_err(RestartStopError::Runtime)?;
    Ok(())
}

#[derive(Debug)]
enum RestartStopError {
    Codex(anyhow::Error),
    Runtime(anyhow::Error),
}

fn restart_stop_failure_message(error: &RestartStopError) -> String {
    match error {
        RestartStopError::Codex(error) => {
            format!("Codex 进程尚未确认退出，未启动新实例：{error}")
        }
        RestartStopError::Runtime(error) => {
            format!("Codex 已请求停止，但后台服务尚未清理完成，未启动新实例：{error}")
        }
    }
}

fn spawn_after_provider_guard_release(
    guard: codex_plus_data::ProviderSyncLifecycleGuard,
    request: &LaunchRequest,
    spawn: impl FnOnce(&LaunchRequest) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    guard
        .release()
        .map_err(|error| anyhow::anyhow!("释放历史同步锁失败，未启动新实例：{error}"))?;
    spawn(request)
}

fn normalize_launch_request(mut request: LaunchRequest) -> LaunchRequest {
    // launcher 收到显式 --app-path 时不会回退自动探测（避免静默启动错误目录），
    // 所以这里先把明显无效的路径摘掉，让它走探测而不是永久失败（#1972）。
    let requested_app_path = request.app_path.trim().to_string();
    if !requested_app_path.is_empty()
        && codex_plus_core::app_paths::normalize_codex_app_path(Path::new(&requested_app_path))
            .is_none()
    {
        let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
            "manager.launch_app_path_rejected",
            json!({ "app_path": requested_app_path }),
        );
        request.app_path = String::new();
    }
    request
}

fn spawn_codex_plus_launch(request: LaunchRequest, accepted_message: &str) -> CommandResult<Value> {
    spawn_codex_plus_launch_with(request, accepted_message, start_embedded_launcher)
}

fn spawn_codex_plus_launch_with(
    request: LaunchRequest,
    accepted_message: &str,
    start: impl FnOnce(&LaunchRequest) -> anyhow::Result<()>,
) -> CommandResult<Value> {
    let request = normalize_launch_request(request);
    let debug_port = request.debug_port;
    let helper_port = request.helper_port;
    let launch_started_at_ms = current_timestamp_ms();
    let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
        "manager.launch_requested",
        json!({
            "debug_port": debug_port,
            "helper_port": helper_port,
            "app_path": request.app_path.trim()
        }),
    );
    if let Err(error) = save_requested_launch_status(
        &request,
        "starting",
        "Codex++ launcher is starting",
        launch_started_at_ms,
    ) {
        return failed(
            &format!("记录启动状态失败，未执行启动：{error}"),
            json!({
                "debugPort": debug_port,
                "helperPort": helper_port
            }),
        );
    }
    match start(&request) {
        Ok(()) => {
            let (debug_port, helper_port, started_at_ms) =
                accepted_launch_identity(&request, launch_started_at_ms);
            CommandResult {
                status: "accepted".to_string(),
                message: accepted_message.to_string(),
                payload: json!({
                    "debugPort": debug_port,
                    "helperPort": helper_port,
                    "launchStartedAtMs": started_at_ms
                }),
            }
        }
        Err(error) => {
            let message = format!("启动 Codex 失败：{error}");
            let _ =
                save_requested_launch_status(&request, "failed", &message, launch_started_at_ms);
            failed(
                &message,
                json!({
                    "debugPort": debug_port,
                    "helperPort": helper_port,
                    "launchStartedAtMs": launch_started_at_ms
                }),
            )
        }
    }
}

fn accepted_launch_identity(request: &LaunchRequest, requested_at: u64) -> (u16, u16, u64) {
    let latest = StatusStore::default().load_latest().ok().flatten();
    launch_identity_from_status(request, requested_at, latest.as_ref())
}

fn launch_identity_from_status(
    request: &LaunchRequest,
    requested_at: u64,
    latest: Option<&LaunchStatus>,
) -> (u16, u16, u64) {
    // 重复启动会激活当前 session，其身份不能被新请求覆盖；端口也可能已自动换位。
    if let Some(latest) =
        latest.filter(|status| matches!(status.status.as_str(), "running" | "running_degraded"))
    {
        (
            latest.debug_port.unwrap_or(request.debug_port),
            latest.helper_port.unwrap_or(request.helper_port),
            latest.started_at_ms,
        )
    } else {
        (request.debug_port, request.helper_port, requested_at)
    }
}

fn save_requested_launch_status(
    request: &LaunchRequest,
    status: &str,
    message: &str,
    started_at_ms: u64,
) -> anyhow::Result<()> {
    StatusStore::default().save_latest(&requested_launch_status(
        request,
        status,
        message,
        started_at_ms,
    ))
}

fn requested_launch_status(
    request: &LaunchRequest,
    status: &str,
    message: &str,
    started_at_ms: u64,
) -> LaunchStatus {
    LaunchStatus {
        status: status.to_string(),
        message: message.to_string(),
        started_at_ms,
        debug_port: Some(request.debug_port),
        helper_port: Some(request.helper_port),
        codex_app: (!request.app_path.trim().is_empty())
            .then(|| request.app_path.trim().to_string()),
        aumid: None,
        phase: None,
        progress: None,
    }
}

/// 停止阶段的状态：带 `phase`/`progress`，让界面在阻塞的十几秒里有明确中间态
/// （issue #2403：此前只有 `starting`，看不出是在处理还是卡死）。
fn requested_launch_status_with_phase(
    request: &LaunchRequest,
    status: &str,
    message: &str,
    started_at_ms: u64,
    phase: &str,
    progress: u8,
) -> LaunchStatus {
    LaunchStatus {
        phase: Some(phase.to_string()),
        progress: Some(progress.min(100)),
        ..requested_launch_status(request, status, message, started_at_ms)
    }
}

fn current_timestamp_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn start_embedded_launcher(request: &LaunchRequest) -> anyhow::Result<()> {
    start_embedded_launcher_with(request, false)
}

/// 「重启 Codex」专用：允许 launcher 结束挡住本次启动的 Windows 商店版主 Codex
/// （已在运行却没带调试端口，issue #2764）。普通启动只提示用户自行退出。
fn start_embedded_launcher_for_restart(request: &LaunchRequest) -> anyhow::Result<()> {
    start_embedded_launcher_with(request, true)
}

fn start_embedded_launcher_with(
    request: &LaunchRequest,
    replace_blocking_main_instance: bool,
) -> anyhow::Result<()> {
    anyhow::ensure!(!crate::app_is_exiting(), "Codex++ 正在退出，未启动 Codex");
    codex_plus_launcher::start(codex_plus_launcher::LaunchOptions {
        app_dir: (!request.app_path.trim().is_empty())
            .then(|| PathBuf::from(request.app_path.trim())),
        debug_port: request.debug_port,
        helper_port: request.helper_port,
        status_store: StatusStore::default(),
        replace_blocking_main_instance,
        ..Default::default()
    })
}

/// 重新打开管理界面时恢复已有 Codex 的 Helper、代理和注入，不启动官方应用。
pub fn resume_existing_codex_background(app: tauri::AppHandle, start_if_missing: bool) {
    tauri::async_runtime::spawn_blocking(move || {
        if crate::app_is_exiting() {
            return;
        }
        let settings = SettingsStore::default().load().unwrap_or_default();
        let latest = StatusStore::default().load_latest().unwrap_or(None);
        let options = codex_plus_launcher::LaunchOptions {
            app_dir: codex_plus_core::app_paths::resolve_codex_app_dir_with_saved(
                latest
                    .as_ref()
                    .and_then(|status| status.codex_app.as_deref())
                    .map(Path::new),
                Some(settings.codex_app_path.as_str()),
            ),
            debug_port: latest
                .as_ref()
                .and_then(|status| status.debug_port)
                .unwrap_or_else(default_debug_port),
            helper_port: latest
                .as_ref()
                .and_then(|status| status.helper_port)
                .unwrap_or_else(default_helper_port),
            status_store: StatusStore::default(),
            ..Default::default()
        };
        match codex_plus_launcher::resume_if_running(options.clone()) {
            Ok(true) => {}
            Ok(false) if start_if_missing => {
                if let Err(error) = codex_plus_launcher::start(options) {
                    let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
                        "manager.autostart_codex_failed",
                        json!({ "message": error.to_string() }),
                    );
                } else {
                    let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
                        "manager.autostart_codex_started",
                        json!({}),
                    );
                }
            }
            Ok(false) => {}
            Err(error) => {
                let _ = codex_plus_core::diagnostic_log::append_diagnostic_log(
                    "manager.resume_existing_failed",
                    json!({ "message": error.to_string() }),
                );
            }
        }
        let _ = tauri::Emitter::emit(&app, "runtime-health-changed", ());
    });
}

pub fn start_weixin_connect_from_saved_settings() {
    let settings = SettingsStore::default().load().unwrap_or_default();
    if settings.weixin_connect_enabled && !settings.weixin_connect_token.trim().is_empty() {
        let _ = spawn_weixin_connect(settings);
    }
}

#[tauri::command]
pub async fn weixin_connect_qr_start(
    base_url: String,
    route_tag: String,
) -> CommandResult<WeixinQrPayload> {
    match codex_plus_core::connect::weixin::WeixinClient::fetch_qr_code(&base_url, &route_tag).await
    {
        Ok(qr) => {
            let qr_svg =
                codex_plus_core::connect::weixin::render_qr_svg(&qr.qr_content).unwrap_or_default();
            let session = WeixinQrSession {
                base_url: if base_url.trim().is_empty() {
                    codex_plus_core::connect::DEFAULT_WEIXIN_BASE_URL.to_string()
                } else {
                    base_url.trim().trim_end_matches('/').to_string()
                },
                route_tag: route_tag.trim().to_string(),
                qr_code: qr.qr_code,
                qr_content: qr.qr_content.clone(),
                qr_svg: qr_svg.clone(),
            };
            if let Ok(mut current) = weixin_qr_session().lock() {
                *current = Some(session);
            }
            ok(
                "微信登录二维码已生成。",
                WeixinQrPayload {
                    qr_status: "wait".to_string(),
                    qr_content: qr.qr_content,
                    qr_svg,
                    account_id: String::new(),
                    linked_user_id: String::new(),
                    has_token: false,
                },
            )
        }
        Err(error) => failed(
            &format!("生成微信登录二维码失败：{error}"),
            empty_weixin_qr_payload("failed"),
        ),
    }
}

#[tauri::command]
pub async fn weixin_connect_qr_status() -> CommandResult<WeixinQrPayload> {
    let session = weixin_qr_session().lock().ok().and_then(|current| {
        current.as_ref().map(|session| WeixinQrSession {
            base_url: session.base_url.clone(),
            route_tag: session.route_tag.clone(),
            qr_code: session.qr_code.clone(),
            qr_content: session.qr_content.clone(),
            qr_svg: session.qr_svg.clone(),
        })
    });
    let Some(session) = session else {
        return failed(
            "当前没有待确认的微信二维码。",
            empty_weixin_qr_payload("missing"),
        );
    };

    let result = codex_plus_core::connect::weixin::WeixinClient::poll_qr_status(
        &session.base_url,
        &session.route_tag,
        &session.qr_code,
    )
    .await;
    let qr_status = match result {
        Ok(status) => status,
        Err(error) => {
            return failed(
                &format!("查询微信扫码状态失败：{error}"),
                WeixinQrPayload {
                    qr_status: "failed".to_string(),
                    qr_content: session.qr_content,
                    qr_svg: session.qr_svg,
                    account_id: String::new(),
                    linked_user_id: String::new(),
                    has_token: false,
                },
            );
        }
    };

    if qr_status.status == "confirmed" {
        let _control = weixin_control().lock().await;
        let still_current = weixin_qr_session()
            .lock()
            .map(|current| {
                current
                    .as_ref()
                    .is_some_and(|current| current.qr_code == session.qr_code)
            })
            .unwrap_or(false);
        if !still_current {
            return failed(
                "微信登录二维码已更新，请使用当前二维码。",
                empty_weixin_qr_payload("missing"),
            );
        }
        if qr_status.bot_token.trim().is_empty() || qr_status.ilink_bot_id.trim().is_empty() {
            return failed(
                "微信已确认登录，但网关未返回完整凭据。",
                WeixinQrPayload {
                    qr_status: "failed".to_string(),
                    qr_content: session.qr_content,
                    qr_svg: session.qr_svg,
                    account_id: String::new(),
                    linked_user_id: String::new(),
                    has_token: false,
                },
            );
        }
        let store = SettingsStore::default();
        let settings = match store.load() {
            Ok(settings) => settings,
            Err(error) => {
                return failed(
                    &format!("微信登录成功，但读取连接设置失败：{error}"),
                    empty_weixin_qr_payload("failed"),
                );
            }
        };
        let base_url = if !qr_status.baseurl.trim().is_empty() {
            qr_status.baseurl.trim().trim_end_matches('/').to_string()
        } else {
            session.base_url.clone()
        };
        let mut patch = json!({
            "revision": settings.settings_revision,
            "weixinConnectEnabled": true,
            "weixinConnectToken": qr_status.bot_token,
            "weixinConnectAccountId": qr_status.ilink_bot_id,
            "weixinConnectBaseUrl": base_url,
            "weixinConnectRouteTag": session.route_tag,
        });
        if settings.weixin_connect_allow_from.trim().is_empty()
            && !qr_status.ilink_user_id.trim().is_empty()
        {
            patch["weixinConnectAllowFrom"] = json!(qr_status.ilink_user_id);
        }
        // 记下扫码的本人：只有本人能在微信里用加加、审批（白名单里可能还有别人）。
        if !qr_status.ilink_user_id.trim().is_empty() {
            patch["weixinConnectLinkedUserId"] = json!(qr_status.ilink_user_id);
        }
        let settings = match store.update(patch) {
            Ok(settings) => settings,
            Err(error) => {
                return failed(
                    &format!("微信登录成功，但保存连接凭据失败：{error}"),
                    WeixinQrPayload {
                        qr_status: "failed".to_string(),
                        qr_content: session.qr_content,
                        qr_svg: session.qr_svg,
                        account_id: qr_status.ilink_bot_id,
                        linked_user_id: qr_status.ilink_user_id,
                        has_token: false,
                    },
                );
            }
        };
        if let Ok(mut current) = weixin_qr_session().lock() {
            if current
                .as_ref()
                .is_some_and(|current| current.qr_code == session.qr_code)
            {
                *current = None;
            }
        }
        let payload = WeixinQrPayload {
            qr_status: "confirmed".to_string(),
            qr_content: String::new(),
            qr_svg: String::new(),
            account_id: qr_status.ilink_bot_id,
            linked_user_id: qr_status.ilink_user_id,
            has_token: true,
        };
        let previous = match weixin_runtime().lock() {
            Ok(runtime) => runtime.as_ref().map(|runtime| {
                runtime.stop.store(true, Ordering::SeqCst);
                runtime.outbound.set(false, "", "");
                runtime.finished.clone()
            }),
            Err(_) => {
                return failed("微信登录成功，但连接运行锁已损坏。", payload);
            },
        };
        if let Some(mut finished) = previous {
            while !*finished.borrow_and_update() {
                if let Err(error) = finished.changed().await {
                    return failed(
                        &format!("微信登录成功，但旧连接退出异常：{error}"),
                        payload,
                    );
                }
            }
        }
        return match spawn_weixin_connect(settings) {
            Ok(_) => ok("微信扫码登录成功，正在启动连接。", payload),
            Err(error) => failed(
                &format!("微信登录成功，但启动连接失败：{error}"),
                payload,
            ),
        };
    }

    ok(
        "微信扫码状态已更新。",
        WeixinQrPayload {
            qr_status: qr_status.status,
            qr_content: session.qr_content,
            qr_svg: session.qr_svg,
            account_id: String::new(),
            linked_user_id: String::new(),
            has_token: false,
        },
    )
}

#[tauri::command]
pub async fn weixin_connect_catalog() -> Value {
    codex_plus_core::model_catalog::read_codex_model_catalog().await
}

#[tauri::command]
pub async fn weixin_connect_projects(
    codex_path: Option<String>,
    work_dir: Option<String>,
) -> Result<Value, String> {
    let settings = SettingsStore::default()
        .load()
        .map_err(|error| format!("读取微信连接设置失败：{error}"))?;
    let executable = codex_path.unwrap_or(settings.weixin_connect_codex_path);
    let work_dir = work_dir.unwrap_or(settings.weixin_connect_work_dir);
    let work_dir = if work_dir.trim().is_empty() {
        std::env::current_dir().map_err(|error| format!("无法读取当前工作目录：{error}"))?
    } else {
        PathBuf::from(work_dir.trim())
    };
    codex_plus_core::connect::projects::list_projects(executable.trim().to_string(), work_dir)
        .await
        .map_err(|error| format!("读取微信连接项目失败：{error:#}"))
}

// 界面会轮询 / 聚焦时读：不占主线程。
#[tauri::command(async)]
pub fn weixin_connect_status() -> CommandResult<codex_plus_core::connect::WeixinConnectStatus> {
    let status = weixin_status()
        .lock()
        .map(|status| status.clone())
        .unwrap_or_default();
    ok("微信连接状态已读取。", status)
}

#[tauri::command]
pub fn weixin_connect_reset_session(peer_id: String, account_id: String) -> Result<(), String> {
    let settings = SettingsStore::default()
        .load()
        .map_err(|error| error.to_string())?;
    if settings.weixin_connect_account_id.trim() != account_id.trim() {
        return Err("账号设置尚未保存，请保存后重试".to_string());
    }
    let peer = peer_id.trim();
    if peer.is_empty() {
        return Err("请填写需要重置的微信联系人 ID".to_string());
    }
    codex_plus_core::connect::controls::SessionOptionsStore::for_peer(
        &settings.weixin_connect_account_id,
        peer,
    )
    .request_reset()
    .map_err(|error| format!("保存重置请求失败：{error}"))
}

#[tauri::command]
pub async fn weixin_connect_start() -> CommandResult<codex_plus_core::connect::WeixinConnectStatus> {
    let _control = weixin_control().lock().await;
    let store = SettingsStore::default();
    let mut settings = store.load().unwrap_or_default();
    if settings.weixin_connect_token.trim().is_empty() {
        return failed("请先扫码登录微信。", current_weixin_status());
    }
    settings.weixin_connect_enabled = true;
    if let Err(error) = store.save(&settings) {
        return failed(
            &format!("保存微信连接设置失败：{error}"),
            current_weixin_status(),
        );
    }
    match spawn_weixin_connect(settings) {
        Ok(status) => ok("微信连接正在启动。", status),
        Err(error) => failed(
            &format!("启动微信连接失败：{error}"),
            current_weixin_status(),
        ),
    }
}

#[tauri::command]
pub async fn weixin_connect_stop() -> CommandResult<codex_plus_core::connect::WeixinConnectStatus> {
    let _control = weixin_control().lock().await;
    let stopping = weixin_runtime()
        .lock()
        .ok()
        .and_then(|runtime| {
            runtime.as_ref().map(|runtime| {
                runtime.stop.store(true, Ordering::SeqCst);
                runtime.outbound.set(false, "", "");
                true
            })
        })
        .unwrap_or(false);
    if let Ok(mut status) = weixin_status().lock() {
        if stopping {
            status.state = "stopping".to_string();
            status.message = "正在停止微信连接。".to_string();
        } else {
            status.state = "stopped".to_string();
            status.message = "微信连接已停止。".to_string();
        }
    }
    if let Err(error) = SettingsStore::default().update(json!({"weixinConnectEnabled": false})) {
        let message = format!("已请求停止微信连接，但保存设置失败，下次启动时可能自动连接：{error}");
        let mut status = current_weixin_status();
        status.message = message.clone();
        return failed(&message, status);
    }
    ok(
        if stopping {
            "正在停止微信连接。"
        } else {
            "微信连接已停止。"
        },
        current_weixin_status(),
    )
}

#[tauri::command]
pub fn find_desktop_codex_cli() -> CommandResult<Value> {
    // Windows 标准路径：桌面版在用户目录维护、可直接运行的 CLI。
    // Store 包目录（WindowsApps）内的资源受系统保护，第三方进程无法执行（#2028），
    // 因此这里不再返回包内路径，避免把必然失败的路径写进设置。
    #[cfg(windows)]
    {
        return match codex_plus_core::app_paths::find_desktop_managed_codex_cli() {
            Some(path) => ok(
                "已填入桌面版内置 Codex CLI。",
                json!({ "path": path.to_string_lossy() }),
            ),
            None => failed(
                "未找到可运行的桌面版内置 Codex CLI。请先通过 Codex++ 启动一次 Codex 桌面版后重试，\
                 或将「Codex CLI 路径」留空自动查找。",
                json!({ "path": null }),
            ),
        };
    }
    #[cfg(not(windows))]
    {
        let settings = match SettingsStore::default().load() {
            Ok(settings) => settings,
            Err(error) => {
                return failed(
                    &format!("读取 Codex 应用设置失败：{error}"),
                    json!({ "path": null }),
                );
            }
        };
        let Some(app_dir) = codex_plus_core::app_paths::resolve_codex_app_dir_with_saved(
            None,
            Some(settings.codex_app_path.as_str()),
        ) else {
            return failed("未找到 Codex Desktop 应用。", json!({ "path": null }));
        };
        // 包内 CLI 可能存在于受系统保护的目录而无法执行（#2028 同类问题），
        // 因此先验证能真正启动，失败时回退到用户目录中的独立 CLI。
        let bundled = codex_plus_core::app_paths::find_bundled_codex_cli(&app_dir);
        let standalone = codex_plus_core::app_paths::find_standalone_codex_cli();
        let Some(path) = [bundled, standalone]
            .into_iter()
            .flatten()
            .find(|candidate| codex_cli_can_start(candidate))
        else {
            return failed(
                "已找到 Codex Desktop，但没有可用的 Codex CLI；请安装或指定用户目录中的 Codex CLI。",
                json!({ "path": null }),
            );
        };
        ok(
            "已填入桌面版内置 Codex CLI。",
            json!({ "path": path.to_string_lossy() }),
        )
    }
}

fn codex_cli_can_start(path: &std::path::Path) -> bool {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    let mut command = Command::new(path);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(codex_plus_core::windows_create_no_window());
    }
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

fn spawn_weixin_connect(
    settings: BackendSettings,
) -> anyhow::Result<codex_plus_core::connect::WeixinConnectStatus> {
    let config = codex_plus_core::connect::WeixinConnectConfig {
        base_url: settings.weixin_connect_base_url,
        token: settings.weixin_connect_token,
        account_id: settings.weixin_connect_account_id,
        allow_from: settings.weixin_connect_allow_from,
        allow_outbound_attachments: settings.weixin_connect_allow_outbound_attachments,
        route_tag: settings.weixin_connect_route_tag,
        work_dir: settings.weixin_connect_work_dir,
        model: settings.weixin_connect_model,
        reasoning_effort: settings.weixin_connect_reasoning_effort,
        project_id: settings.weixin_connect_project_id,
        sandbox: settings.weixin_connect_sandbox,
        codex_path: settings.weixin_connect_codex_path,
        linked_user_id: settings.weixin_connect_linked_user_id,
        default_mode: settings.weixin_connect_default_mode,
        push_to_weixin: settings.weixin_connect_push_to_weixin,
    }
    .normalized();
    if config.token.is_empty() {
        anyhow::bail!("微信连接 token 为空");
    }
    let stop = Arc::new(AtomicBool::new(false));
    let mut runtime = weixin_runtime()
        .lock()
        .map_err(|_| anyhow::anyhow!("微信连接运行锁已损坏"))?;
    if runtime.is_some() {
        anyhow::bail!("微信连接已在运行或正在停止");
    }
    let codex_path = codex_plus_core::connect::WeixinCodexPath::new(&config.codex_path);
    let outbound = SettingsStore::default().weixin_outbound_policy(&config, Arc::clone(&stop))?;
    let (finished_tx, finished_rx) = tokio::sync::watch::channel(false);
    *runtime = Some(WeixinRuntime {
        stop: Arc::clone(&stop),
        codex_path: codex_path.clone(),
        outbound: outbound.clone(),
        finished: finished_rx,
    });
    drop(runtime);
    let status = weixin_status();
    if let Ok(mut current) = status.lock() {
        if !current.account_id.is_empty() && current.account_id != config.account_id {
            current.processed_messages = 0;
            current.failed_messages = 0;
            current.recent_failures.clear();
        }
        current.state = "starting".to_string();
        current.message = "正在启动微信连接...".to_string();
        current.account_id = config.account_id.clone();
        current.has_token = true;
    }
    let task_status = Arc::clone(&status);
    let task_stop = Arc::clone(&stop);
    tauri::async_runtime::spawn(async move {
        if let Err(error) = codex_plus_core::connect::run_weixin_connect_with_outbound(
            config,
            stop,
            Arc::clone(&task_status),
            codex_path,
            outbound,
        )
        .await
            && let Ok(mut current) = task_status.lock()
        {
            current.state = "error".to_string();
            current.message = format!("微信连接已停止：{error}");
        }
        if let Ok(mut runtime) = weixin_runtime().lock()
            && runtime
                .as_ref()
                .map(|runtime| Arc::ptr_eq(&runtime.stop, &task_stop))
                .unwrap_or(false)
        {
            *runtime = None;
        }
        finished_tx.send_replace(true);
    });
    Ok(current_weixin_status())
}

fn weixin_qr_session() -> &'static Mutex<Option<WeixinQrSession>> {
    static SESSION: OnceLock<Mutex<Option<WeixinQrSession>>> = OnceLock::new();
    SESSION.get_or_init(|| Mutex::new(None))
}

fn weixin_runtime() -> &'static Mutex<Option<WeixinRuntime>> {
    static RUNTIME: OnceLock<Mutex<Option<WeixinRuntime>>> = OnceLock::new();
    RUNTIME.get_or_init(|| Mutex::new(None))
}

fn weixin_control() -> &'static tokio::sync::Mutex<()> {
    static CONTROL: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    CONTROL.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn weixin_status() -> codex_plus_core::connect::SharedWeixinConnectStatus {
    static STATUS: OnceLock<codex_plus_core::connect::SharedWeixinConnectStatus> = OnceLock::new();
    Arc::clone(STATUS.get_or_init(|| Arc::new(Mutex::new(Default::default()))))
}

fn current_weixin_status() -> codex_plus_core::connect::WeixinConnectStatus {
    weixin_status()
        .lock()
        .map(|status| status.clone())
        .unwrap_or_default()
}

fn empty_weixin_qr_payload(status: &str) -> WeixinQrPayload {
    WeixinQrPayload {
        qr_status: status.to_string(),
        qr_content: String::new(),
        qr_svg: String::new(),
        account_id: String::new(),
        linked_user_id: String::new(),
        has_token: false,
    }
}

// 界面会轮询 / 聚焦时读：不占主线程。
#[tauri::command(async)]
pub fn load_settings() -> CommandResult<SettingsPayload> {
    match SettingsStore::default().load() {
        Ok(settings) => ok(
            "设置已加载。",
            SettingsPayload {
                revision: settings.settings_revision.clone(),
                settings,
                settings_path: codex_plus_core::paths::default_settings_path()
                    .to_string_lossy()
                    .to_string(),
                user_scripts: user_script_inventory(),
            },
        ),
        Err(error) => failed(
            &format!("读取设置失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub fn save_settings(
    mut settings: BackendSettings,
    expected_revision: Option<String>,
) -> CommandResult<SettingsPayload> {
    if let Some(revision) = expected_revision {
        settings.settings_revision = revision;
    }
    let settings = normalize_settings_before_save(settings);
    let store = SettingsStore::default();
    let previous = store.load().unwrap_or_default();
    if let Err(error) = codex_plus_core::connect::outbound::validate_settings_change(&previous, &settings) {
        return failed(
            &error.to_string(),
            SettingsPayload {
                revision: settings.settings_revision.clone(),
                settings,
                settings_path: codex_plus_core::paths::default_settings_path()
                    .to_string_lossy()
                    .to_string(),
                user_scripts: user_script_inventory(),
            },
        );
    }
    match store.save(&settings) {
        Ok(()) => {
            codex_plus_launcher::sync_usage_history_capture();
            if let Ok(runtime) = weixin_runtime().lock()
                && let Some(runtime) = runtime.as_ref()
            {
                runtime.codex_path.set(&settings.weixin_connect_codex_path);
                runtime.codex_path.set_defaults(codex_plus_core::connect::SessionDefaults {
                    model: settings.weixin_connect_model.clone(),
                    reasoning_effort: settings.weixin_connect_reasoning_effort.clone(),
                    project_id: settings.weixin_connect_project_id.clone(),
                    work_dir: settings.weixin_connect_work_dir.clone(),
                    sandbox: settings.weixin_connect_sandbox.clone(),
                    default_mode: settings.weixin_connect_default_mode.clone(),
                    push_to_weixin: settings.weixin_connect_push_to_weixin,
                });
            }
            // 自动接管是常驻行为，保存后立刻生效，不必重启管理器。
            crate::auto_takeover::apply_enabled(settings.codex_app_auto_takeover);
            settings_payload("设置已保存。", "设置保存后重新读取失败")
        }
        Err(error) => failed(
            &format!("保存设置失败：{error:#}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub async fn list_local_sessions(
    request: Option<ListLocalSessionsRequest>,
) -> CommandResult<LocalSessionsPayload> {
    let offset = request.as_ref().map_or(0, |request| request.offset);
    let limit = request
        .as_ref()
        .map_or(DEFAULT_LOCAL_SESSIONS_PAGE_SIZE, |request| request.limit)
        .clamp(1, MAX_LOCAL_SESSIONS_PAGE_SIZE);
    match tauri::async_runtime::spawn_blocking(move || list_local_sessions_blocking(request)).await
    {
        Ok(result) => result,
        Err(error) => failed(
            &format!("会话查询后台任务失败：{error}"),
            LocalSessionsPayload::empty(offset, limit),
        ),
    }
}

/// 会话列表和「全选项目」共用一个分页器：索引按库文件指纹缓存，两边都不用重建。
fn local_session_page(
    home: &Path,
    db_paths: &[PathBuf],
    filter: &codex_plus_data::LocalSessionFilter,
    offset: usize,
    limit: usize,
) -> codex_plus_data::LocalSessionPage {
    static PAGER: std::sync::OnceLock<std::sync::Mutex<codex_plus_data::LocalSessionPager>> =
        std::sync::OnceLock::new();
    match PAGER.get_or_init(Default::default).lock() {
        Ok(mut pager) => {
            pager.list_filtered_page_with_thread_names(home, db_paths, filter, offset, limit)
        }
        Err(_) => codex_plus_data::LocalSessionPage {
            errors: vec!["会话查询缓存不可用，请重启管理窗口。".to_string()],
            ..Default::default()
        },
    }
}

fn local_sessions_payload(
    db_paths: &[PathBuf],
    page: codex_plus_data::LocalSessionPage,
    filter: &codex_plus_data::LocalSessionFilter,
    offset: usize,
    limit: usize,
) -> LocalSessionsPayload {
    LocalSessionsPayload {
        db_path: db_paths
            .first()
            .map(|path| path.to_string_lossy().to_string())
            .unwrap_or_default(),
        db_paths: db_paths
            .iter()
            .map(|path| path.to_string_lossy().to_string())
            .collect(),
        sessions: page.sessions,
        offset,
        limit,
        has_more: page.has_more,
        total_count: page.total_count,
        projects: page
            .projects
            .into_iter()
            .map(|(path, count)| LocalSessionProjectCount { path, count })
            .collect(),
        query: filter.query.clone(),
        archived: filter.archived,
    }
}

fn list_local_sessions_blocking(
    request: Option<ListLocalSessionsRequest>,
) -> CommandResult<LocalSessionsPayload> {
    let request = request.unwrap_or(ListLocalSessionsRequest {
        offset: 0,
        limit: DEFAULT_LOCAL_SESSIONS_PAGE_SIZE,
        query: String::new(),
        cwd: None,
        archived: None,
    });
    let offset = request.offset;
    let limit = request.limit.clamp(1, MAX_LOCAL_SESSIONS_PAGE_SIZE);
    let filter = codex_plus_data::LocalSessionFilter {
        query: request.query.trim().to_string(),
        cwd: request.cwd.filter(|cwd| !cwd.trim().is_empty()),
        archived: request.archived,
    };
    let home = codex_plus_core::codex_sqlite::default_codex_home_dir();
    let db_paths = codex_plus_core::codex_sqlite::codex_session_db_paths_from_home(&home);
    let page = local_session_page(&home, &db_paths, &filter, offset, limit);
    let errors = page.errors.clone();
    let payload = local_sessions_payload(&db_paths, page, &filter, offset, limit);
    let page_number = (offset / limit).saturating_add(1);
    if errors.is_empty() {
        ok(
            &format!(
                "已读取第 {page_number} 页，共 {} 个本地会话。",
                payload.sessions.len()
            ),
            payload,
        )
    } else {
        failed(
            &format!("读取部分本地会话失败：{}", errors.join("; ")),
            payload,
        )
    }
}

/// 归一化「Codex 应用路径」。**无效路径一律丢弃，不落库。**
///
/// 之前的写法是 normalize 成功才覆盖、失败就原样保留，于是误选的路径会被存进
/// settings.json。而 launcher 拿到显式 --app-path 且无效时不回退自动探测，
/// 结果就是启动永久失败、只能手改配置文件才能恢复（#1972：用户误选了 Codex++
/// 自己的 codex-plus-plus.exe，因为文件选择器只按 exe 扩展名过滤）。
///
/// 清空之后 resolve_codex_app_dir_with_saved 会走自动探测，至少还能起来。
fn normalized_codex_app_path_for_save(raw: &str) -> String {
    if raw.trim().is_empty() {
        return String::new();
    }
    codex_plus_core::app_paths::normalize_codex_app_path(Path::new(raw))
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn normalize_settings_before_save(mut settings: BackendSettings) -> BackendSettings {
    settings.codex_app_path = normalized_codex_app_path_for_save(&settings.codex_app_path);
    settings
}

/// 读拓展市场清单。`force` 省略或为 false 时用内存缓存（进页面、装完拓展后刷新都走这条），
/// 只有用户点「刷新列表」才传 true 重新下载。
#[tauri::command]
pub async fn refresh_script_market(force: Option<bool>) -> CommandResult<ScriptMarketPayload> {
    match script_market::cached_market_manifest(force.unwrap_or(false)).await {
        Ok(manifest) => ok(
            "脚本市场已刷新。",
            script_market_payload_from_manifest(&manifest, "ok", "脚本市场已刷新。"),
        ),
        Err(error) => failed(
            &format!("脚本市场加载失败：{error:#}"),
            failed_script_market_payload(&format!("脚本市场加载失败：{error:#}")),
        ),
    }
}

#[tauri::command]
pub async fn list_native_installed_plugins() -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        codex_plus_core::plugin_market::native_installed_plugins(
            &codex_plus_core::codex_home::default_codex_home_dir(),
        )
        .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn refresh_plugin_market(source: String, refresh: bool) -> Value {
    match codex_plus_core::plugin_market::list_plugins(
        &codex_plus_core::codex_home::default_codex_home_dir(),
        &source,
        refresh,
    )
    .await
    {
        Ok(payload) => payload,
        Err(error) => json!({"status": "failed", "message": error.to_string(), "plugins": []}),
    }
}

#[tauri::command]
pub async fn install_plugin_market_item(source: String, id: String) -> Value {
    match codex_plus_core::plugin_market::install_plugin(
        &codex_plus_core::codex_home::default_codex_home_dir(),
        &source,
        &id,
    )
    .await
    {
        Ok(payload) => payload,
        Err(error) => json!({"status": "failed", "message": error.to_string()}),
    }
}

#[tauri::command]
pub async fn uninstall_plugin_market_item(source: String, id: String) -> Value {
    // 只撤销插件市场安装时写入的目录与配置条目（#2701）；删目录放到阻塞线程，避免卡住界面。
    match tauri::async_runtime::spawn_blocking(move || {
        codex_plus_core::plugin_market::uninstall_plugin(
            &codex_plus_core::codex_home::default_codex_home_dir(),
            &source,
            &id,
        )
    })
    .await
    {
        Ok(Ok(payload)) => payload,
        Ok(Err(error)) => json!({"status": "failed", "message": error.to_string()}),
        Err(error) => json!({"status": "failed", "message": format!("插件卸载失败：{error}")}),
    }
}

#[tauri::command]
pub fn plugin_market_install_status(source: String, id: String) -> Value {
    match codex_plus_core::plugin_market::install_status(
        &codex_plus_core::codex_home::default_codex_home_dir(),
        &source,
        &id,
    ) {
        Ok(payload) => payload,
        Err(error) => json!({"status": "failed", "message": error.to_string(), "busy": false}),
    }
}

#[tauri::command]
pub async fn refresh_user_script_inventory() -> CommandResult<SettingsPayload> {
    let debug_port = StatusStore::default()
        .load_latest()
        .ok()
        .flatten()
        .and_then(|status| status.debug_port)
        .unwrap_or_else(default_debug_port);
    let manager = default_user_script_manager();
    let (user_scripts, message) = match codex_plus_core::user_scripts::live_runtime_status(
        debug_port,
    )
    .await
    {
        Ok(runtime_status) => (
            manager
                .inventory_with_runtime_status(Some(&runtime_status))
                .unwrap_or_else(
                    |error| json!({ "enabled": true, "scripts": [], "error": error.to_string() }),
                ),
            "已同步 Codex 用户脚本运行状态。",
        ),
        Err(_) => (
            manager.inventory().unwrap_or_else(
                |error| json!({ "enabled": true, "scripts": [], "error": error.to_string() }),
            ),
            "Codex 未运行或暂不可连接，已显示本地脚本状态。",
        ),
    };
    ok(
        message,
        SettingsPayload {
            revision: SettingsStore::default().revision().unwrap_or_default(),
            settings: SettingsStore::default().load().unwrap_or_default(),
            settings_path: codex_plus_core::paths::default_settings_path()
                .to_string_lossy()
                .to_string(),
            user_scripts,
        },
    )
}

#[tauri::command]
pub async fn reload_user_scripts() -> CommandResult<SettingsPayload> {
    let debug_port = StatusStore::default()
        .load_latest()
        .ok()
        .flatten()
        .and_then(|status| status.debug_port)
        .unwrap_or_else(default_debug_port);
    let manager = default_user_script_manager();
    // 手动改过拓展文件后热重载：顺带让 Codex 钩子条目与拓展声明一致。
    codex_plus_core::extension_hooks::sync_default(&manager);
    match codex_plus_core::user_scripts::reload_live_scripts(debug_port, &manager).await {
        Ok(user_scripts) => {
            let page_reload = user_scripts["reload_mode"] == "page";
            let script_failed = user_scripts["scripts"]
                .as_array()
                .is_some_and(|scripts| scripts.iter().any(|script| script["status"] == "failed"));
            let payload = SettingsPayload {
                revision: SettingsStore::default().revision().unwrap_or_default(),
                settings: SettingsStore::default().load().unwrap_or_default(),
                settings_path: codex_plus_core::paths::default_settings_path()
                    .to_string_lossy()
                    .to_string(),
                user_scripts,
            };
            if script_failed {
                failed("部分脚本执行失败，请查看本地脚本状态。", payload)
            } else {
                ok(
                    if page_reload {
                        "已请求刷新 Codex 页面以安全重载旧脚本。"
                    } else {
                        "用户脚本已热重载。"
                    },
                    payload,
                )
            }
        }
        Err(error) if error.is::<codex_plus_core::user_scripts::ReloadOutcomeUnknown>() => {
            let mut payload = fallback_settings_payload();
            codex_plus_core::user_scripts::mark_inventory_runtime_unknown(&mut payload.user_scripts);
            CommandResult {
                status: "warning".to_string(),
                message: error.to_string(),
                payload,
            }
        }
        Err(error) => failed(
            &format!("用户脚本热重载失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub async fn install_market_script(id: String) -> CommandResult<ScriptMarketPayload> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return failed(
            "脚本 id 不能为空。",
            failed_script_market_payload("脚本 id 不能为空。"),
        );
    }
    let manifest =
        match script_market::fetch_market_manifest(script_market::DEFAULT_MARKET_INDEX_URL).await {
            Ok(manifest) => manifest,
            Err(error) => {
                return failed(
                    &format!("脚本市场加载失败：{error:#}"),
                    failed_script_market_payload(&format!("脚本市场加载失败：{error:#}")),
                );
            }
        };
    let Some(script) = manifest.scripts.iter().find(|script| script.id == trimmed) else {
        return failed(
            "市场清单中未找到该脚本。",
            script_market_payload_from_manifest(&manifest, "failed", "市场清单中未找到该脚本。"),
        );
    };
    let manager = default_user_script_manager();
    match script_market::install_market_script(&manager, script).await {
        Ok(()) => ok(
            "脚本已安装。",
            script_market_payload_from_manifest(&manifest, "ok", "脚本已安装。"),
        ),
        Err(error) => failed(
            &format!("安装脚本失败：{error:#}"),
            script_market_payload_from_manifest(
                &manifest,
                "failed",
                &format!("安装脚本失败：{error:#}"),
            ),
        ),
    }
}

#[tauri::command]
pub fn set_user_scripts_enabled(enabled: bool) -> CommandResult<SettingsPayload> {
    let manager = default_user_script_manager();
    let result = manager.set_global_enabled(enabled);
    // 拓展声明的 Codex 钩子跟着拓展开关走：同步 Codex 配置里的分发条目（失败只记日志）。
    codex_plus_core::extension_hooks::sync_default(&manager);
    match result {
        Ok(_) => settings_payload(
            if enabled {
                "本地拓展整体已开启。"
            } else {
                "本地拓展整体已关闭。"
            },
            "本地拓展整体开关设置失败",
        ),
        Err(error) => failed(
            &format!("本地拓展整体开关设置失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub fn set_user_scripts_skip_next_start(skip: bool) -> CommandResult<SettingsPayload> {
    let manager = default_user_script_manager();
    match manager.set_skip_next_start(skip) {
        Ok(_) => settings_payload(
            if skip {
                "下次启动将跳过本地拓展。"
            } else {
                "已取消下次启动跳过本地拓展。"
            },
            "设置下次启动安全模式失败",
        ),
        Err(error) => failed(
            &format!("设置下次启动安全模式失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

/// 拓展的管理器面板（codexpp.json 的 `manager.page`）或设置页（`settings.page`，`kind` 为 "settings"）：
/// 标题与 HTML，由前端放进沙箱 iframe。设置页在拓展停用时也能打开。
#[tauri::command]
pub fn extension_manager_page(key: String, kind: Option<String>) -> Result<Value, String> {
    let manager = default_user_script_manager();
    let page = if kind.as_deref() == Some("settings") {
        manager.extension_settings_page(key.trim())
    } else {
        manager.extension_manager_page(key.trim())
    };
    page
        .map(|(title, html)| serde_json::json!({ "title": title, "html": html }))
        .map_err(|error| format!("{error:#}"))
}

/// 管理器面板的 `codexPlusManager.asset(path)`：只读本拓展包 assets/ 里的资源（设置页在拓展停用时也能取）。
#[tauri::command]
pub fn extension_manager_asset(key: String, path: String, kind: Option<String>) -> Result<String, String> {
    default_user_script_manager()
        .extension_asset_for(key.trim(), &path, kind.as_deref() != Some("settings"))
        .map_err(|error| format!("{error:#}"))
}
/// 设置页 / 管理器面板的 `codexPlusManager.call(route, payload)`：只认开放给拓展页面、且本拓展清单声明过的数据路由。
#[tauri::command]
pub async fn extension_page_call(key: String, route: String, payload: Value) -> Result<Value, String> {
    default_user_script_manager()
        .extension_page_route(key.trim(), route.trim(), &payload)
        .await
        .map_err(|error| format!("{error:#}"))
}

/// 新增管理器公共数据出口：后端复核声明、逐字段投影，不转发任意命令或内部配置。
#[tauri::command]
pub async fn extension_manager_data(key: String, name: String, params: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        default_user_script_manager().authorize_manager_data(key.trim(), &name)
            .map_err(|_| "拓展未启用、清单无效或未声明这项管理器数据".to_string())?;
        let params = params.unwrap_or(Value::Null);
        let read = || -> anyhow::Result<Value> {
            match name.as_str() {
                "installedPlugins" => codex_plus_core::plugin_market::installed_summary(&codex_plus_core::codex_home::default_codex_home_dir()),
                "agentCollaboration" => {
                    let limit = params.get("limit").and_then(Value::as_u64).unwrap_or(50).clamp(1, 200) as usize;
                    codex_plus_core::agent_collaboration::Store::default().extension_summary(limit)
                }
                _ => anyhow::bail!("未开放的数据源"),
            }
        };
        // 不把底层错误中的配置路径、上游响应或原始文件内容带进 iframe。
        read().map_err(|_| "无法读取管理器数据".to_string())
    }).await.map_err(|_| "管理器数据读取任务失败".to_string())?
}

/// 管理器面板的 `codexPlusManager.backend.call(method, params)`：只调本拓展自己的常驻后台。
#[tauri::command]
pub async fn extension_manager_backend_call(key: String, method: String, params: Value) -> Result<Value, String> {
    let manager = default_user_script_manager();
    codex_plus_core::extension_backend::call(
        &manager,
        key.trim(),
        method.trim(),
        params,
        std::time::Duration::from_secs(30),
        Some("manager"),
    )
    .await
    .map_err(|error| format!("{error:#}"))
}

/// 保存拓展包的配置（清单 config 里声明的项）。页面侧要热重载后才读到新值，由前端随后触发。
/// `merge`：只覆盖给出的项、其余已存的值保留。拓展自己的面板调 `codexPlusManager.config.set(values)` 时用，
/// 它常常只传改动的那一项；设置表单提交的是整份，照旧整份替换。
#[tauri::command]
pub fn set_extension_config(key: String, values: serde_json::Map<String, Value>, merge: Option<bool>) -> CommandResult<SettingsPayload> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return failed("拓展 key 不能为空。", fallback_settings_payload());
    }
    let manager = default_user_script_manager();
    let saved = if merge.unwrap_or(false) {
        manager.update_extension_config(trimmed, &values)
    } else {
        manager.set_extension_config(trimmed, &values)
    };
    match saved {
        Ok(_) => settings_payload("拓展配置已保存。", "拓展配置保存失败"),
        Err(error) => failed(&format!("拓展配置保存失败：{error:#}"), fallback_settings_payload()),
    }
}

/// 保存配置后先试着在 Codex 页面里原地生效（拓展用 ctx.onConfigUpdate 接住时不必热重载）。返回 "applied" 或 "reload"。
#[tauri::command]
pub async fn update_extension_config_live(key: String) -> Result<String, String> {
    let debug_port = StatusStore::default()
        .load_latest()
        .ok()
        .flatten()
        .and_then(|status| status.debug_port)
        .unwrap_or_else(default_debug_port);
    let manager = default_user_script_manager();
    Ok(codex_plus_core::user_scripts::update_live_config(debug_port, &manager, key.trim())
        .await
        .unwrap_or_else(|_| "reload".to_string()))
}

#[tauri::command]
pub fn set_user_script_enabled(key: String, enabled: bool) -> CommandResult<SettingsPayload> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return failed("脚本 key 不能为空。", fallback_settings_payload());
    }
    let manager = default_user_script_manager();
    let result = manager.set_script_enabled(trimmed, enabled);
    codex_plus_core::extension_hooks::sync_default(&manager);
    match result {
        Ok(_) => settings_payload(
            if enabled {
                "脚本已启用。"
            } else {
                "脚本已禁用。"
            },
            "脚本启停失败",
        ),
        Err(error) => failed(
            &format!("脚本启停失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub fn delete_user_script(key: String) -> CommandResult<SettingsPayload> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return failed("脚本 key 不能为空。", fallback_settings_payload());
    }
    let manager = default_user_script_manager();
    let result = manager.delete_user_script(trimmed);
    codex_plus_core::extension_hooks::sync_default(&manager);
    match result {
        Ok(_) => settings_payload("脚本已删除。", "脚本删除失败"),
        Err(error) => failed(
            &format!("脚本删除失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> CommandResult<Value> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return failed("只允许打开 http 或 https 链接。", json!({}));
    }
    match open_url(trimmed) {
        Ok(()) => ok("已在系统浏览器打开链接。", json!({ "url": trimmed })),
        Err(error) => failed(&format!("打开链接失败：{error}"), json!({ "url": trimmed })),
    }
}

#[tauri::command]
pub async fn repair_shortcuts() -> InstallActionResult {
    tauri::async_runtime::spawn_blocking(install::repair_shortcuts)
        .await
        .unwrap_or_else(|error| install_background_failure("修复快捷方式", error))
}

/// 更新提示里的「跳过此版本」（#1272）：只写 settings.json 的 `updateSkippedVersion` 一个键，
/// 不经前端整份表单保存，避免把其他未保存的草稿一起写进去。返回最新设置供前端合并版本号。
#[tauri::command]
pub fn skip_update_version(version: String) -> CommandResult<SettingsPayload> {
    let version = version.trim().to_string();
    if version.is_empty() {
        return failed("要跳过的版本号为空。", fallback_settings_payload());
    }
    match SettingsStore::default().update(json!({ "updateSkippedVersion": version })) {
        Ok(_) => settings_payload(
            &format!("已跳过 {version}，出现更新的版本时再提示。"),
            "保存跳过版本后重新读取设置失败",
        ),
        Err(error) => failed(
            &format!("保存跳过版本失败：{error}"),
            fallback_settings_payload(),
        ),
    }
}

#[tauri::command]
pub async fn check_update() -> CommandResult<Value> {
    match codex_plus_core::update::check_for_update(codex_plus_core::version::VERSION).await {
        Ok(update) => {
            let status = if update.update_available {
                "ok"
            } else {
                "not_checked"
            };
            CommandResult {
                status: status.to_string(),
                message: if update.update_available {
                    "发现可用更新。".to_string()
                } else {
                    "当前已是最新版本。".to_string()
                },
                payload: json!({
                    "currentVersion": update.current_version,
                    "latestVersion": update.latest_version,
                    "releaseSummary": update.release_summary,
                    "assetName": update.asset_name,
                    "assetUrl": update.asset_url,
                    "updateAvailable": update.update_available,
                    // 安装包是否已经在后台下好：界面据此显示「安装」而不是「下载并安装」。
                    "downloaded": update.update_available && update_already_downloaded(&update),
                    "progress": 0
                }),
            }
        }
        Err(error) => failed(
            &format!("检查更新失败：{error}"),
            json!({
                "currentVersion": codex_plus_core::version::VERSION,
                "latestVersion": Value::Null,
                "releaseSummary": "",
                "assetName": Value::Null,
                "assetUrl": Value::Null,
                "updateAvailable": false,
                "progress": 0
            }),
        ),
    }
}

fn update_download_dir() -> std::path::PathBuf {
    codex_plus_core::paths::default_app_state_dir().join("updates")
}

fn update_already_downloaded(update: &codex_plus_core::update::UpdateCheck) -> bool {
    let release = codex_plus_core::update::Release {
        version: update.latest_version.clone().unwrap_or_default(),
        url: String::new(),
        body: String::new(),
        asset_name: update.asset_name.clone(),
        asset_url: update.asset_url.clone(),
    };
    codex_plus_core::update::downloaded_installer(&release, &update_download_dir()).is_some()
}

/// 只下载安装包、不安装（「有可用更新时自动下载」）。下载进度走 `update-download-progress` 事件，
/// 和安装时的 `update-progress` 分开，后台下载不会弹出安装进度。已经下好的直接返回。
#[tauri::command]
pub async fn download_update(
    app: tauri::AppHandle,
    release: Option<codex_plus_core::update::Release>,
) -> CommandResult<Value> {
    let Some(release) = release else {
        return failed(
            "请先检查更新并选择可下载的 Release asset。",
            json!({ "downloaded": false }),
        );
    };
    let emitter = app.clone();
    match codex_plus_core::update::download_update_with_progress(&release, &update_download_dir(), move |progress| {
        let _ = emitter.emit("update-download-progress", progress);
    })
    .await
    {
        Ok(path) => ok(
            &format!("新版本 {} 已下载，点「安装」即可更新。", release.version),
            json!({
                "downloaded": true,
                "latestVersion": release.version,
                "installerPath": path.to_string_lossy(),
            }),
        ),
        Err(error) => failed(
            &format!("后台下载更新失败：{error}"),
            json!({ "downloaded": false, "latestVersion": release.version }),
        ),
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
#[tauri::command]
pub async fn perform_update(
    app: tauri::AppHandle,
    release: Option<codex_plus_core::update::Release>,
) -> CommandResult<Value> {
    let emitter = app.clone();
    let result = perform_update_inner(release, move |progress| {
        let _ = emitter.emit("update-progress", progress);
    })
    .await;
    if result.status == "ok" {
        // 返回下载结果后正常退出，安装器等待后台服务清理完成再替换程序。
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(750));
            app.exit(0);
        });
    }
    result
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
#[tauri::command]
pub async fn perform_update(
    release: Option<codex_plus_core::update::Release>,
) -> CommandResult<Value> {
    perform_update_inner(release, |_| {}).await
}

// 无需 app runtime 的业务核心；其它平台测试不应引入 Wry 析构依赖。
async fn perform_update_inner<F>(
    release: Option<codex_plus_core::update::Release>,
    mut on_progress: F,
) -> CommandResult<Value>
where
    F: FnMut(codex_plus_core::update::UpdateProgress) + Send,
{
    let Some(release) = release else {
        return failed(
            "请先检查更新并选择可下载的 Release asset。",
            json!({
                "currentVersion": codex_plus_core::version::VERSION,
                "progress": 0
            }),
        );
    };
    let download_dir = update_download_dir();
    match codex_plus_core::update::perform_update_with_progress(
        &release,
        &download_dir,
        &mut on_progress,
    )
    .await
    {
        Ok(result) => ok(
            if cfg!(target_os = "macos") {
                "安装包已验证，Codex++ 将关闭以安装更新，完成后自动重启；失败时保留旧版。"
            } else {
                "安装包已下载并启动，请按安装向导完成更新。"
            },
            json!({
            "currentVersion": codex_plus_core::version::VERSION,
            "latestVersion": result.release.version,
            "releaseSummary": result.release.body,
            "installedPath": result.installer_path.to_string_lossy(),
            "launched": result.launched,
            "progress": 100
            }),
        ),
        Err(error) => failed(
            &format!("安装更新失败：{error}"),
            json!({
                "currentVersion": codex_plus_core::version::VERSION,
                "latestVersion": release.version,
                "releaseSummary": release.body,
                "progress": 0
            }),
        ),
    }
}

#[tauri::command]
pub fn load_watcher_state() -> CommandResult<WatcherPayload> {
    ok("开机启动状态已加载。", watcher_payload())
}

/// 界面上的「开机打开 Codex++」开关：开启 = 注册并启用，关闭 = 注销并禁用。
#[tauri::command]
pub fn set_watcher_enabled(enabled: bool) -> CommandResult<WatcherPayload> {
    let launcher_path =
        codex_plus_core::install::companion_binary_path(codex_plus_core::install::SILENT_BINARY);
    match codex_plus_core::watcher::set_watcher_enabled(
        enabled,
        &launcher_path,
        default_debug_port(),
    ) {
        Ok(()) if enabled => ok("开机启动已开启。", watcher_payload()),
        Ok(()) => ok("开机启动已关闭。", watcher_payload()),
        Err(error) if enabled => failed(&format!("开启开机启动失败：{error}"), watcher_payload()),
        Err(error) => failed(&format!("关闭开机启动失败：{error}"), watcher_payload()),
    }
}

#[tauri::command]
pub fn set_watcher_start_minimized(minimized: bool) -> CommandResult<WatcherPayload> {
    match codex_plus_core::watcher::set_watcher_start_minimized(minimized) {
        Ok(()) if minimized => ok("开机启动时将自动最小化。", watcher_payload()),
        Ok(()) => ok("已取消开机启动自动最小化。", watcher_payload()),
        Err(error) => failed(
            &format!("设置开机启动自动最小化失败：{error}"),
            watcher_payload(),
        ),
    }
}

#[tauri::command]
pub fn set_watcher_start_codex(start_codex: bool) -> CommandResult<WatcherPayload> {
    match codex_plus_core::watcher::set_watcher_start_codex(start_codex) {
        Ok(()) if start_codex => ok("登录时将自动启动 Codex。", watcher_payload()),
        Ok(()) => ok("已取消登录时自动启动 Codex。", watcher_payload()),
        Err(error) => failed(
            &format!("设置登录时自动启动 Codex 失败：{error}"),
            watcher_payload(),
        ),
    }
}

#[tauri::command]
pub fn set_watcher_start_codex_on_open(enabled: bool) -> CommandResult<WatcherPayload> {
    match codex_plus_core::watcher::set_watcher_start_codex_on_open(enabled) {
        Ok(()) if enabled => ok("打开 Codex++ 时将自动启动 Codex。", watcher_payload()),
        Ok(()) => ok("已取消打开 Codex++ 时自动启动 Codex。", watcher_payload()),
        Err(error) => failed(
            &format!("设置打开 Codex++ 时自动启动失败：{error}"),
            watcher_payload(),
        ),
    }
}

// 同步 tauri 命令跑在主线程上，Windows 下主线程就是 WebView2 的界面线程：读日志、
// 生成诊断报告（要枚举进程、探 helper 和调试端口，各带 1 秒超时）期间整个窗口都不响应，
// 进「日志与诊断」时就会卡一下（#2922）。这几个命令都放到阻塞线程池里做。
#[tauri::command]
pub async fn read_latest_logs(request: LogRequest) -> CommandResult<LogsPayload> {
    let path = codex_plus_core::paths::default_diagnostic_log_path();
    let lines = request.lines;
    let task_path = path.clone();
    match tauri::async_runtime::spawn_blocking(move || read_latest_logs_at(&task_path, request))
        .await
    {
        Ok(result) => result,
        Err(error) => failed(
            &format!("读取日志失败：{error}"),
            LogsPayload {
                path: path.to_string_lossy().to_string(),
                text: String::new(),
                lines,
                truncated: false,
                file_size: 0,
            },
        ),
    }
}

fn read_latest_logs_at(path: &Path, request: LogRequest) -> CommandResult<LogsPayload> {
    match read_tail(path, request.lines) {
        Ok(tail) => ok(
            "日志已读取。",
            LogsPayload {
                path: path.to_string_lossy().to_string(),
                text: tail.text,
                lines: request.lines,
                truncated: tail.truncated,
                file_size: tail.file_size,
            },
        ),
        Err(error) => failed(
            &format!("读取日志失败：{error}"),
            LogsPayload {
                path: path.to_string_lossy().to_string(),
                text: String::new(),
                lines: request.lines,
                truncated: false,
                file_size: 0,
            },
        ),
    }
}

#[tauri::command]
pub async fn clear_logs() -> CommandResult<LogsPayload> {
    let path = codex_plus_core::paths::default_diagnostic_log_path();
    // 清理要拿日志全局锁，别在界面线程上等。
    let cleared =
        tauri::async_runtime::spawn_blocking(codex_plus_core::diagnostic_log::clear_diagnostic_log)
            .await
            .unwrap_or_else(|error| Err(std::io::Error::other(error.to_string())));
    match cleared {
        Ok(()) => ok(
            "日志已清理。",
            LogsPayload {
                path: path.to_string_lossy().to_string(),
                text: String::new(),
                lines: 0,
                truncated: false,
                file_size: 0,
            },
        ),
        Err(error) => failed(
            &format!("清理日志失败：{error}"),
            LogsPayload {
                path: path.to_string_lossy().to_string(),
                text: String::new(),
                lines: 0,
                truncated: false,
                file_size: 0,
            },
        ),
    }
}

#[tauri::command]
pub async fn copy_diagnostics() -> CommandResult<DiagnosticsPayload> {
    match tauri::async_runtime::spawn_blocking(diagnostics_report).await {
        Ok(report) => ok("诊断报告已生成。", DiagnosticsPayload { report }),
        Err(error) => failed(
            &format!("生成诊断报告失败：{error}"),
            DiagnosticsPayload {
                report: String::new(),
            },
        ),
    }
}

#[tauri::command]
pub fn export_settings(path: String, settings: BackendSettings) -> CommandResult<Value> {
    let path = PathBuf::from(path.trim());
    if path.as_os_str().is_empty() {
        return failed("导出路径为空。", json!({}));
    }
    let document = SettingsExportDocument {
        schema: 1,
        exported_at_ms: current_timestamp_ms(),
        settings,
    };
    let contents = match serde_json::to_vec_pretty(&document) {
        Ok(contents) => contents,
        Err(error) => return failed(&format!("序列化配置失败：{error}"), json!({})),
    };
    if let Some(parent) = path.parent()
        && let Err(error) = fs::create_dir_all(parent)
    {
        return failed(&format!("创建导出目录失败：{error}"), json!({}));
    }
    match fs::write(&path, contents) {
        Ok(()) => ok(
            "配置已导出。导出文件包含供应商密钥等敏感信息，请妥善保管。",
            json!({ "path": path.to_string_lossy() }),
        ),
        Err(error) => failed(&format!("写入配置导出文件失败：{error}"), json!({})),
    }
}

#[tauri::command]
pub fn preview_import_settings(path: String) -> CommandResult<SettingsPayload> {
    let path = PathBuf::from(path.trim());
    let bytes = match fs::read(&path) {
        Ok(bytes) if bytes.len() <= 8 * 1024 * 1024 => bytes,
        Ok(_) => return failed("配置导入文件超过 8 MiB 上限。", fallback_settings_payload()),
        Err(error) => {
            return failed(
                &format!("读取配置导入文件失败：{error}"),
                fallback_settings_payload(),
            );
        }
    };
    let value: Value = match serde_json::from_slice(&bytes) {
        Ok(value) => value,
        Err(error) => {
            return failed(
                &format!("配置导入文件不是有效 JSON：{error}"),
                fallback_settings_payload(),
            );
        }
    };
    let mut settings: BackendSettings = if value.get("settings").is_some() {
        match serde_json::from_value(value.get("settings").cloned().unwrap_or_default()) {
            Ok(settings) => settings,
            Err(error) => {
                return failed(
                    &format!("配置导入文件中的 settings 无效：{error}"),
                    fallback_settings_payload(),
                );
            }
        }
    } else {
        match serde_json::from_value(value) {
            Ok(settings) => settings,
            Err(error) => {
                return failed(
                    &format!("配置导入文件格式无效：{error}"),
                    fallback_settings_payload(),
                );
            }
        }
    };
    let current = match SettingsStore::default().load() {
        Ok(current) => current,
        Err(error) => {
            return failed(
                &format!("读取当前设置失败：{error}"),
                fallback_settings_payload(),
            );
        }
    };
    settings.settings_revision = current.settings_revision;
    ok(
        "配置已读入草稿，请检查后点击“保存设置”写入本机。",
        SettingsPayload {
            revision: settings.settings_revision.clone(),
            settings,
            settings_path: codex_plus_core::paths::default_settings_path()
                .to_string_lossy()
                .to_string(),
            user_scripts: user_script_inventory(),
        },
    )
}

#[tauri::command]
pub fn set_settings_path(path: String) -> CommandResult<SettingsPayload> {
    if codex_plus_core::paths::state_dir_override().is_some() {
        return failed(
            "多开实例使用独立的状态目录，不支持修改配置文件路径；请在主实例中修改。",
            fallback_settings_payload(),
        );
    }
    let target = PathBuf::from(path.trim());
    if !target.is_absolute() {
        return failed("配置文件路径必须是绝对路径。", fallback_settings_payload());
    }
    let current = codex_plus_core::paths::default_settings_path();
    if current != target && target.exists() {
        return failed(
            "目标配置文件已存在，为避免覆盖文件请先选择新路径。",
            fallback_settings_payload(),
        );
    }
    if current != target {
        let contents = match fs::read(&current) {
            Ok(contents) => contents,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let settings = match SettingsStore::default().load() {
                    Ok(settings) => settings,
                    Err(error) => {
                        return failed(
                            &format!("读取当前设置失败：{error}"),
                            fallback_settings_payload(),
                        );
                    }
                };
                match serde_json::to_vec_pretty(&settings) {
                    Ok(contents) => contents,
                    Err(error) => {
                        return failed(
                            &format!("序列化当前设置失败：{error}"),
                            fallback_settings_payload(),
                        );
                    }
                }
            }
            Err(error) => {
                return failed(
                    &format!("读取当前设置失败：{error}"),
                    fallback_settings_payload(),
                );
            }
        };
        if let Some(parent) = target.parent()
            && let Err(error) = fs::create_dir_all(parent)
        {
            return failed(
                &format!("创建配置目录失败：{error}"),
                fallback_settings_payload(),
            );
        }
        if let Err(error) = fs::write(&target, contents) {
            return failed(
                &format!("复制配置文件失败：{error}"),
                fallback_settings_payload(),
            );
        }
    }
    if let Err(error) = codex_plus_core::paths::set_settings_path_pointer(Some(&target)) {
        if current != target {
            let _ = fs::remove_file(&target);
        }
        return failed(
            &format!("保存配置路径失败：{error}"),
            fallback_settings_payload(),
        );
    }
    codex_plus_launcher::sync_usage_history_capture();
    settings_payload(
        "配置文件路径已更新；重新打开管理器后所有组件都会使用新路径。",
        "路径更新后重新读取失败",
    )
}

#[tauri::command]
pub fn reset_settings_path() -> CommandResult<SettingsPayload> {
    if codex_plus_core::paths::state_dir_override().is_some() {
        return failed(
            "多开实例使用独立的状态目录，不支持修改配置文件路径；请在主实例中修改。",
            fallback_settings_payload(),
        );
    }
    let current = codex_plus_core::paths::default_settings_path();
    let target = codex_plus_core::paths::default_app_state_dir().join("settings.json");
    if current != target {
        let contents = match fs::read(&current) {
            Ok(contents) => contents,
            Err(error) => {
                return failed(
                    &format!("读取当前设置失败：{error}"),
                    fallback_settings_payload(),
                );
            }
        };
        // 迁移路径时默认位置会留下一份旧副本；过去这里直接拒绝，迁移过一次就再也
        // 恢复不了默认路径。现在把旧副本改名备份后再写入当前配置，不丢任何内容。
        if target.exists() {
            let backup = target.with_file_name(format!(
                "settings.json.before-reset-{}.bak",
                current_timestamp_ms()
            ));
            if let Err(error) = fs::rename(&target, &backup) {
                return failed(
                    &format!("备份默认位置的旧配置失败：{error}"),
                    fallback_settings_payload(),
                );
            }
        }
        if let Err(error) = fs::create_dir_all(target.parent().unwrap_or(Path::new(".")))
            .map_err(anyhow::Error::from)
            .and_then(|_| codex_plus_core::settings::atomic_write(&target, &contents))
        {
            return failed(
                &format!("恢复默认配置路径失败：{error}"),
                fallback_settings_payload(),
            );
        }
    }
    if let Err(error) = codex_plus_core::paths::set_settings_path_pointer(None) {
        return failed(
            &format!("清除配置路径失败：{error}"),
            fallback_settings_payload(),
        );
    }
    codex_plus_launcher::sync_usage_history_capture();
    settings_payload("已恢复默认配置文件路径。", "恢复默认路径后重新读取失败")
}

#[tauri::command]
pub fn reset_settings() -> CommandResult<SettingsPayload> {
    let settings = BackendSettings::default();
    match SettingsStore::default().save(&settings) {
        Ok(()) => {
            codex_plus_launcher::sync_usage_history_capture();
            settings_payload("设置已重置为默认值。", "设置重置后重新读取失败")
        }
        Err(error) => failed(
            &format!("重置设置失败：{error}"),
            SettingsPayload {
                revision: settings.settings_revision.clone(),
                settings,
                settings_path: codex_plus_core::paths::default_settings_path()
                    .to_string_lossy()
                    .to_string(),
                user_scripts: user_script_inventory(),
            },
        ),
    }
}

#[tauri::command]
pub fn write_diagnostic_event(event: String, detail: Value) -> CommandResult<Value> {
    let event = sanitize_manager_event(&event);
    match codex_plus_core::diagnostic_log::append_diagnostic_log(&event, detail) {
        Ok(()) => ok("诊断日志已写入。", json!({})),
        Err(error) => failed(&format!("写入诊断日志失败：{error}"), json!({})),
    }
}

#[tauri::command]
pub fn read_live_context_entries() -> CommandResult<LiveContextEntriesPayload> {
    let home = codex_plus_core::codex_home::default_codex_home_dir();
    let config_path = home.join("config.toml");
    let config = read_optional_text_file(&config_path).unwrap_or_default();
    match codex_plus_core::codex_config::list_context_entries_from_common_config(&config) {
        Ok(entries) => ok(
            "live MCP&插件已读取。",
            LiveContextEntriesPayload { entries },
        ),
        Err(error) => failed(
            &format!("读取 live MCP&插件失败：{error}"),
            LiveContextEntriesPayload {
                entries: empty_context_entries(),
            },
        ),
    }
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyContextEntryRequest {
    pub kind: String,
    pub id: String,
    /// 新的表体；为 None 表示删除这一条。
    #[serde(default)]
    pub toml_body: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedContextEntryPayload {
    /// 改完后 live config.toml 里的条目；没写成功时为 None。
    pub live_entries: Option<codex_plus_core::codex_config::CodexContextEntries>,
}

/// 「Codex 插件」页本机配置的编辑 / 删除：直接改 live config.toml（先备份、原子写入）。
#[tauri::command]
pub async fn apply_context_entry(
    request: ApplyContextEntryRequest,
) -> CommandResult<AppliedContextEntryPayload> {
    tauri::async_runtime::spawn_blocking(move || apply_context_entry_blocking(request))
        .await
        .unwrap_or_else(|error| {
            failed(
                &format!("保存插件配置后台任务失败：{error}"),
                AppliedContextEntryPayload { live_entries: None },
            )
        })
}

fn apply_context_entry_blocking(
    request: ApplyContextEntryRequest,
) -> CommandResult<AppliedContextEntryPayload> {
    let fail = |message: String| failed(&message, AppliedContextEntryPayload { live_entries: None });
    let home = codex_plus_core::codex_home::default_codex_home_dir();
    let config_path = home.join("config.toml");
    let current = match read_optional_text_file(&config_path) {
        Ok(config) => config,
        Err(error) => return fail(format!("读取 live config.toml 失败：{error}")),
    };
    let updated = match &request.toml_body {
        Some(body) => codex_plus_core::codex_config::upsert_context_entry_in_common_config(
            &current,
            &request.kind,
            &request.id,
            body,
        ),
        None => codex_plus_core::codex_config::delete_context_entry_from_common_config(
            &current,
            &request.kind,
            &request.id,
        ),
    };
    let updated = match updated {
        Ok(config) => config,
        Err(error) => return fail(format!("修改插件配置失败：{error}")),
    };
    // 写盘前先整体校验：结果不是合法 TOML 时拒绝落盘（#2887）。
    if let Err(error) = updated.parse::<toml_edit::DocumentMut>() {
        return fail(format!("修改结果不是合法 TOML，已拒绝写入 live config.toml：{error}"));
    }
    if let Some(parent) = config_path.parent()
        && let Err(error) = std::fs::create_dir_all(parent)
    {
        return fail(format!("创建 Codex 配置目录失败：{error}"));
    }
    // 覆盖前给现有 live 文件留一份备份，出问题可手工恢复。
    if let Err(error) = codex_plus_core::codex_config::create_live_backup(
        &home,
        Some(current.as_bytes()),
        read_optional_text_file(&home.join("auth.json"))
            .ok()
            .map(|text| text.into_bytes())
            .as_deref(),
    ) {
        return fail(format!("备份 live 配置失败：{error}"));
    }
    // 必须原子替换：Codex 可能在这一瞬间读 config.toml（#2621）。
    if let Err(error) = codex_plus_core::settings::atomic_write(&config_path, updated.as_bytes()) {
        return fail(format!("写入 live config.toml 失败：{error}"));
    }
    match codex_plus_core::codex_config::list_context_entries_from_common_config(&updated) {
        Ok(entries) => ok("插件配置已保存。", AppliedContextEntryPayload { live_entries: Some(entries) }),
        Err(error) => fail(format!("读取保存后的插件配置失败：{error}")),
    }
}

fn sanitize_manager_event(event: &str) -> String {
    let suffix = event
        .trim()
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
                ch
            } else {
                '_'
            }
        })
        .collect::<String>();
    let suffix = suffix.trim_matches(['.', '_', '-']).trim();
    if suffix.is_empty() {
        "manager.ui.event".to_string()
    } else if suffix.starts_with("manager.") {
        suffix.to_string()
    } else {
        format!("manager.ui.{suffix}")
    }
}

fn empty_context_entries() -> codex_plus_core::codex_config::CodexContextEntries {
    codex_plus_core::codex_config::CodexContextEntries {
        mcp_servers: Vec::new(),
        skills: Vec::new(),
        plugins: Vec::new(),
    }
}

fn read_optional_text_file(path: &std::path::Path) -> anyhow::Result<String> {
    match std::fs::read_to_string(path) {
        Ok(contents) => Ok(contents),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(error.into()),
    }
}

fn open_url(url: &str) -> anyhow::Result<()> {
    #[cfg(windows)]
    {
        codex_plus_core::windows_open_url(url)
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| anyhow::anyhow!("启动系统浏览器失败：{error}"))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|error| anyhow::anyhow!("启动系统浏览器失败：{error}"))
    }
}

fn settings_payload(message: &str, failure_context: &str) -> CommandResult<SettingsPayload> {
    match settings_payload_value() {
        Ok(payload) => ok(message, payload),
        Err((error, payload)) => failed(&format!("{failure_context}：{error}"), payload),
    }
}

fn settings_payload_value() -> Result<SettingsPayload, (anyhow::Error, SettingsPayload)> {
    let store = SettingsStore::default();
    let settings_path = codex_plus_core::paths::default_settings_path()
        .to_string_lossy()
        .to_string();
    match store.load() {
        Ok(settings) => Ok(SettingsPayload {
            revision: settings.settings_revision.clone(),
            settings,
            settings_path,
            user_scripts: user_script_inventory(),
        }),
        Err(error) => Err((
            error,
            SettingsPayload {
                revision: String::new(),
                settings: BackendSettings::default(),
                settings_path,
                user_scripts: user_script_inventory(),
            },
        )),
    }
}

fn fallback_settings_payload() -> SettingsPayload {
    SettingsPayload {
        revision: SettingsStore::default().revision().unwrap_or_default(),
        settings: SettingsStore::default().load().unwrap_or_default(),
        settings_path: codex_plus_core::paths::default_settings_path()
            .to_string_lossy()
            .to_string(),
        user_scripts: user_script_inventory(),
    }
}

fn user_script_inventory() -> Value {
    default_user_script_manager()
        .inventory()
        .unwrap_or_else(|error| {
            json!({
                "enabled": true,
                "scripts": [],
                "error": error.to_string()
            })
        })
}

fn failed_script_market_payload(message: &str) -> ScriptMarketPayload {
    ScriptMarketPayload {
        market: json!({
            "status": "failed",
            "message": message,
            "indexUrl": script_market::DEFAULT_MARKET_INDEX_URL,
            "updatedAt": "",
            "scripts": []
        }),
        user_scripts: user_script_inventory(),
    }
}

fn script_market_payload_from_manifest(
    manifest: &ScriptMarketManifest,
    status: &str,
    message: &str,
) -> ScriptMarketPayload {
    let user_scripts = user_script_inventory();
    let installed = installed_market_versions(&user_scripts);
    let scripts = manifest
        .scripts
        .iter()
        .map(|script| market_script_payload(script, &installed))
        .collect::<Vec<_>>();
    // 精选拓展包（含官方）与已装但被下架的拓展。
    let (packages, blocked_installed) =
        script_market::market_packages_payload(&default_user_script_manager(), manifest);
    ScriptMarketPayload {
        market: json!({
            "status": status,
            "message": message,
            "indexUrl": script_market::DEFAULT_MARKET_INDEX_URL,
            "updatedAt": manifest.updated_at.clone().unwrap_or_default(),
            "scripts": scripts,
            "packages": packages,
            "blocked": manifest.blocked,
            "blockedInstalled": blocked_installed
        }),
        user_scripts,
    }
}

fn installed_market_versions(user_scripts: &Value) -> BTreeMap<String, String> {
    user_scripts
        .get("scripts")
        .and_then(Value::as_array)
        .map(|scripts| {
            scripts
                .iter()
                .filter_map(|script| {
                    let id = script.get("market_id").and_then(Value::as_str)?;
                    if id.is_empty() {
                        return None;
                    }
                    let version = script
                        .get("version")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    Some((id.to_string(), version))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn market_script_payload(script: &MarketScript, installed: &BTreeMap<String, String>) -> Value {
    let installed_version = installed.get(&script.id).cloned().unwrap_or_default();
    let is_installed = !installed_version.is_empty();
    json!({
        "id": script.id,
        "name": script.name,
        "description": script.description,
        "version": script.version,
        "author": script.author,
        "tags": script.tags,
        "homepage": script.homepage,
        "script_url": script.script_url,
        "updatedAt": script.updated_at,
        "installed": is_installed,
        "installedVersion": installed_version,
        "updateAvailable": is_installed && installed.get(&script.id).map(|version| version != &script.version).unwrap_or(false)
    })
}

pub(crate) fn default_user_script_manager() -> UserScriptManager {
    // 目录算法统一在 core，启动器、本地代理、钩子分发共用同一份。
    codex_plus_core::user_scripts::default_user_script_manager()
}

fn diagnostics_report() -> String {
    let (codex_app_path, entrypoints, latest_launch, runtime_health) = load_overview_payload();
    let overview = ok(
        "概览已加载。",
        OverviewPayload {
            codex_version: codex_app_path
                .as_deref()
                .and_then(codex_plus_core::app_paths::codex_app_version),
            codex_app: path_state(codex_app_path),
            silent_shortcut: shortcut_state(entrypoints.silent_shortcut),
            management_shortcut: shortcut_state(entrypoints.management_shortcut),
            latest_launch,
            runtime_health,
            current_version: codex_plus_core::version::VERSION.to_string(),
            update_status: "not_checked".to_string(),
            settings_path: codex_plus_core::paths::default_settings_path()
                .to_string_lossy()
                .to_string(),
            logs_path: codex_plus_core::paths::default_diagnostic_log_path()
                .to_string_lossy()
                .to_string(),
        },
    );
    let settings = SettingsStore::default().load().unwrap_or_default();
    let generated_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    serde_json::to_string_pretty(&json!({
        "generatedAtMs": generated_at_ms,
        "version": codex_plus_core::version::VERSION,
        "overview": overview.payload,
        // 报告会被整段贴进 issue：设置里的 Key、登录 token 一律打码（#3129）。
        "settings": codex_plus_core::diagnostic_redaction::redact_report_value(
            serde_json::to_value(&settings).unwrap_or_default()
        ),
        "logs": {
            "diagnosticLogPath": codex_plus_core::paths::default_diagnostic_log_path(),
            "latestStatusPath": codex_plus_core::paths::default_latest_status_path()
        },
        "platform": {
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH
        }
    }))
    .unwrap_or_else(|error| format!("诊断报告序列化失败：{error}"))
}

fn load_overview_payload() -> (
    Option<PathBuf>,
    install::EntryPointState,
    Option<LaunchStatus>,
    crate::runtime_health::RuntimeHealth,
) {
    let settings = SettingsStore::default().load().unwrap_or_default();
    let latest = StatusStore::default().load_latest().unwrap_or(None);
    let runtime_health = crate::runtime_health::inspect(&settings, latest.as_ref());
    (
        codex_plus_core::app_paths::resolve_codex_app_dir_with_saved(
            None,
            Some(settings.codex_app_path.as_str()),
        ),
        install::inspect_entrypoints(),
        latest,
        runtime_health,
    )
}

fn install_background_failure(action: &str, error: impl std::fmt::Display) -> InstallActionResult {
    let state = install::inspect_entrypoints();
    InstallActionResult {
        status: "failed".to_string(),
        message: format!("{action}后台任务失败：{error}"),
        silent_shortcut: state.silent_shortcut,
        management_shortcut: state.management_shortcut,
    }
}

fn watcher_payload() -> WatcherPayload {
    let flag = codex_plus_core::watcher::default_watcher_disabled_flag();
    WatcherPayload {
        enabled: codex_plus_core::watcher::watcher_is_installed() && !flag.exists(),
        disabled_flag: flag.to_string_lossy().to_string(),
        start_minimized: codex_plus_core::watcher::watcher_start_minimized(),
        start_codex: codex_plus_core::watcher::watcher_start_codex(),
        start_codex_on_open: codex_plus_core::watcher::watcher_start_codex_on_open(),
    }
}

const MAX_LOG_TAIL_READ_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug, Clone)]
struct TailRead {
    text: String,
    truncated: bool,
    file_size: u64,
}

fn read_tail(path: &Path, max_lines: usize) -> std::io::Result<TailRead> {
    let mut file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(TailRead {
                text: String::new(),
                truncated: false,
                file_size: 0,
            });
        }
        Err(error) => return Err(error),
    };
    let file_size = file.metadata()?.len();
    if max_lines == 0 || file_size == 0 {
        return Ok(TailRead {
            text: String::new(),
            truncated: false,
            file_size,
        });
    }

    let read_len = MAX_LOG_TAIL_READ_BYTES.min(file_size);
    let start = file_size - read_len;
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::with_capacity(read_len as usize);
    file.read_to_end(&mut bytes)?;
    let truncated = start > 0;
    if truncated {
        if let Some(pos) = bytes.iter().position(|byte| *byte == b'\n') {
            bytes.drain(..=pos);
        }
    }

    let contents = String::from_utf8_lossy(&bytes);
    let mut lines = contents.lines().rev().take(max_lines).collect::<Vec<_>>();
    lines.reverse();
    Ok(TailRead {
        text: lines.join("\n"),
        truncated,
        file_size,
    })
}

fn path_state(path: Option<PathBuf>) -> PathState {
    match path {
        Some(path) => PathState {
            status: "found".to_string(),
            path: Some(path.to_string_lossy().to_string()),
        },
        None => PathState {
            status: "missing".to_string(),
            path: None,
        },
    }
}

fn shortcut_state(shortcut: install::ShortcutState) -> PathState {
    PathState {
        status: if shortcut.installed {
            "installed".to_string()
        } else {
            "missing".to_string()
        },
        path: shortcut.path,
    }
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestVlmRequest {
    pub api_key: String,
    pub model: String,
    pub base_url: String,
    pub image_data_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestVlmResult {
    pub vlm_status: String,
    pub http_code: Option<u16>,
    pub duration_ms: u64,
    pub error: Option<String>,
    pub description: Option<String>,
    pub model: String,
    pub raw_request: Option<String>,
    pub raw_response: Option<String>,
}

pub(crate) fn ok<T: Serialize>(message: &str, payload: T) -> CommandResult<T> {
    CommandResult {
        status: "ok".to_string(),
        message: message.to_string(),
        payload,
    }
}

pub(crate) fn failed<T: Serialize>(message: &str, payload: T) -> CommandResult<T> {
    CommandResult {
        status: "failed".to_string(),
        message: message.to_string(),
        payload,
    }
}

// Hold ownership across stop and config sync, then release before the successor starts.
fn ensure_provider_sync_is_idle_before_stop()
-> Result<codex_plus_data::ProviderSyncLifecycleGuard, String> {
    codex_plus_data::try_acquire_provider_sync_lifecycle_guard(None)
        .map_err(|error| format!("历史会话同步正在进行或锁不可用，未执行重启；请稍后重试：{error}"))
}

fn default_debug_port() -> u16 {
    9229
}

fn default_helper_port() -> u16 {
    57321
}

fn default_log_lines() -> usize {
    200
}

#[cfg(test)]
mod tests {

    use super::*;

    /// 进程级全局状态的测试锁。
    ///
    /// 不止保护 `CODEX_HOME`：`paths::set_settings_path_for_tests`、
    /// `GROK_HOME` 同样是进程级的，两个测试并行跑就会互相把对方的值冲掉
    /// （表现为「单独跑过、全量跑挂」）。凡是动这几样的测试都必须先拿这把锁。
    static GLOBAL_STATE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn lock_codex_home_for_test() -> std::sync::MutexGuard<'static, ()> {
        GLOBAL_STATE_TEST_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[test]
    fn requested_launch_status_identifies_the_current_request() {
        let request = LaunchRequest {
            app_path: "C:/Program Files/Codex".to_string(),
            debug_port: 9333,
            helper_port: 57322,
        };

        let status = requested_launch_status(&request, "starting", "starting", 12345);

        assert_eq!(status.status, "starting");
        assert_eq!(status.message, "starting");
        assert_eq!(status.started_at_ms, 12345);
        assert_eq!(status.debug_port, Some(9333));
        assert_eq!(status.helper_port, Some(57322));
        assert_eq!(status.codex_app.as_deref(), Some("C:/Program Files/Codex"));
    }

    #[test]
    fn repeated_activation_returns_the_current_session_identity_and_actual_ports() {
        let request = launch_request();
        let current = LaunchStatus {
            status: "running".into(),
            started_at_ms: 123,
            debug_port: Some(9333),
            helper_port: Some(57322),
            ..LaunchStatus::default()
        };
        assert_eq!(
            launch_identity_from_status(&request, 456, Some(&current)),
            (9333, 57322, 123)
        );
        let starting = LaunchStatus {
            status: "starting".into(),
            ..current
        };
        assert_eq!(
            launch_identity_from_status(&request, 456, Some(&starting)),
            (request.debug_port, request.helper_port, 456)
        );
    }

    #[test]
    fn requested_launch_status_omits_an_unresolved_app_path() {
        let request = LaunchRequest {
            app_path: "  ".to_string(),
            debug_port: 9229,
            helper_port: 57321,
        };

        let status = requested_launch_status(&request, "starting", "starting", 1);

        assert_eq!(status.codex_app, None);
    }

    /// issue #2403：停止阶段要给出可判断的中间态（phase + progress），
    /// 否则十几秒的阻塞等待在界面上和「卡死」无法区分。
    #[test]
    fn stopping_status_carries_phase_and_progress() {
        let request = launch_request();

        let status = requested_launch_status_with_phase(
            &request,
            "stopping",
            "正在停止旧实例",
            12345,
            "restart_stopping",
            10,
        );

        assert_eq!(status.status, "stopping");
        assert_eq!(status.phase.as_deref(), Some("restart_stopping"));
        assert_eq!(status.progress, Some(10));
        // 中间态仍要带上请求标识，供「最近启动」判断是否属于本次重启。
        assert_eq!(status.started_at_ms, 12345);
        assert_eq!(status.debug_port, Some(request.debug_port));
        assert_eq!(status.helper_port, Some(request.helper_port));
    }

    /// 进度百分比必须收敛到 0~100，越界值不能写进状态文件。
    #[test]
    fn stopping_status_clamps_progress() {
        let request = launch_request();

        let status =
            requested_launch_status_with_phase(&request, "stopping", "msg", 1, "phase", 250);

        assert_eq!(status.progress, Some(100));
    }

    /// 普通启动状态不带阶段信息，保持既有行为（进度字段为 None）。
    #[test]
    fn plain_launch_status_has_no_phase() {
        let status = requested_launch_status(&launch_request(), "starting", "starting", 1);

        assert_eq!(status.phase, None);
        assert_eq!(status.progress, None);
    }

    #[test]
    fn backend_version_returns_structured_payload() {
        let result = backend_version();

        assert_eq!(result.status, "ok");
        assert!(!result.payload.version.is_empty());
    }

    /// #3191：首选端口被别的程序占着、Codex 实际跑在备用端口时，重启和停止要认备用端口。
    #[test]
    fn running_port_follows_the_owned_session_when_it_moved_off_the_requested_port() {
        let alive = |port: u16| port == 51234;
        assert_eq!(resolve_running_debug_port(9229, Some(51234), alive), 51234);
        // 本进程没有会话、会话就在首选端口、或会话端口已经不通：都按首选端口。
        assert_eq!(resolve_running_debug_port(9229, None, alive), 9229);
        assert_eq!(resolve_running_debug_port(9229, Some(9229), alive), 9229);
        assert_eq!(resolve_running_debug_port(9229, Some(40000), alive), 9229);
    }

    #[test]
    fn restart_and_launch_share_a_single_flight_guard() {
        let first = try_acquire_launch_guard().unwrap();
        assert!(try_acquire_launch_guard().is_err());
        drop(first);
        assert!(try_acquire_launch_guard().is_ok());
    }

    #[test]
    fn restart_provider_guard_is_held_until_spawn_and_released_first() {
        let temp = tempfile::tempdir().unwrap();
        let guard =
            codex_plus_data::try_acquire_provider_sync_lifecycle_guard(Some(temp.path())).unwrap();
        assert!(
            codex_plus_data::try_acquire_provider_sync_lifecycle_guard(Some(temp.path())).is_err()
        );
        let spawned = std::cell::Cell::new(false);
        spawn_after_provider_guard_release(guard, &launch_request(), |_| {
            let next =
                codex_plus_data::try_acquire_provider_sync_lifecycle_guard(Some(temp.path()))?;
            next.release()?;
            spawned.set(true);
            Ok(())
        })
        .unwrap();
        assert!(spawned.get());
    }

    #[test]
    fn restart_provider_guard_release_failure_blocks_spawn() {
        let temp = tempfile::tempdir().unwrap();
        let guard =
            codex_plus_data::try_acquire_provider_sync_lifecycle_guard(Some(temp.path())).unwrap();
        fs::write(
            temp.path().join("tmp/provider-sync.lock/owner.json"),
            json!({"pid": std::process::id(), "startedAt":1, "lockId":"replacement"}).to_string(),
        )
        .unwrap();
        let spawned = std::cell::Cell::new(false);
        assert!(
            spawn_after_provider_guard_release(guard, &launch_request(), |_| {
                spawned.set(true);
                Ok(())
            })
            .is_err()
        );
        assert!(!spawned.get());
    }

    #[test]
    fn startup_options_returns_structured_payload() {
        let result = startup_options();

        assert_eq!(result.status, "ok");
    }

    #[test]
    fn startup_options_honors_show_update_environment() {
        unsafe {
            std::env::set_var("CODEX_PLUS_SHOW_UPDATE", "1");
        }

        let result = startup_options();

        unsafe {
            std::env::remove_var("CODEX_PLUS_SHOW_UPDATE");
        }

        assert_eq!(result.status, "ok");
        assert!(result.payload.show_update);
    }

    #[test]
    fn startup_options_honors_show_update_argument() {
        assert!(should_show_update(
            ["codex-plus-plus-manager.exe", "--show-update"],
            None
        ));
    }

    #[test]
    fn overview_contains_expected_operational_fields() {
        let result = tauri::async_runtime::block_on(load_overview());

        assert_eq!(result.status, "ok");
        assert!(!result.payload.current_version.is_empty());
        assert!(
            result.payload.codex_version.is_none()
                || result
                    .payload
                    .codex_version
                    .as_deref()
                    .is_some_and(|version| !version.is_empty())
        );
        assert!(matches!(
            result.payload.codex_app.status.as_str(),
            "found" | "missing"
        ));
        assert!(matches!(
            result.payload.silent_shortcut.status.as_str(),
            "installed" | "missing"
        ));
    }

    #[test]
    fn update_install_requires_release_payload() {
        let result = tauri::async_runtime::block_on(perform_update_inner(None, |_| {}));

        assert_eq!(result.status, "failed");
        assert!(result.message.contains("请先检查更新"));
    }

    #[test]
    fn watcher_state_returns_disabled_flag_path() {
        let result = load_watcher_state();

        assert_eq!(result.status, "ok");
        assert!(result.payload.disabled_flag.contains("watcher.disabled"));
    }

    #[test]
    fn read_latest_logs_after_clear_returns_empty_success() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("codex-plus.log");
        std::fs::write(&path, "old log\n").unwrap();
        std::fs::remove_file(&path).unwrap();

        let result = read_latest_logs_at(&path, LogRequest { lines: 25 });

        assert_eq!(result.status, "ok");
        assert_eq!(result.message, "日志已读取。");
        assert_eq!(result.payload.path, path.to_string_lossy());
        assert!(result.payload.text.is_empty());
        assert_eq!(result.payload.file_size, 0);
    }

    #[test]
    fn tray_menu_only_has_show_and_quit_in_both_languages() {
        let source =
            std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();

        assert!(source.contains("Menu::with_items(app, &[&show_item, &quit_item])"));
        assert!(source.contains("Menu::with_items(&app, &[&show, &quit])"));
        assert!(!source.contains("tray_apply_dream_skin"));
        assert!(!source.contains("apply_dream_skin_from_tray"));
    }

    #[test]
    fn read_tail_returns_requested_lines_from_file_end() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("codex-plus.log");
        std::fs::write(&path, "one\ntwo\nthree\nfour\n").unwrap();

        let result = read_tail(&path, 2).unwrap();

        assert_eq!(result.text, "three\nfour");
        assert_eq!(result.file_size, 19);
        assert!(!result.truncated);
    }

    #[test]
    fn read_tail_does_not_load_prefix_when_log_is_large() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("codex-plus.log");
        let mut contents = String::from("prefix-should-not-appear\n");
        contents.push_str(&"x".repeat((MAX_LOG_TAIL_READ_BYTES as usize) + 128));
        contents.push_str("\nlast-1\nlast-2\n");
        std::fs::write(&path, contents).unwrap();

        let result = read_tail(&path, 2).unwrap();

        assert_eq!(result.text, "last-1\nlast-2");
        assert!(result.truncated);
        assert!(!result.text.contains("prefix-should-not-appear"));
    }

    fn launch_request() -> LaunchRequest {
        LaunchRequest {
            app_path: String::new(),
            debug_port: 9229,
            helper_port: 57321,
        }
    }

    #[test]
    fn restart_stops_codex_then_runtime() {
        let events = std::cell::RefCell::new(Vec::new());
        stop_codex_plus_for_restart(
            || {
                events.borrow_mut().push("codex");
                Ok(())
            },
            || {
                events.borrow_mut().push("runtime");
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(*events.borrow(), ["codex", "runtime"]);
    }

    #[test]
    fn restart_stop_errors_name_the_step_that_failed() {
        let runtime = restart_stop_failure_message(&RestartStopError::Runtime(anyhow::anyhow!(
            "runtime still exiting"
        )));
        assert!(runtime.contains("后台服务尚未清理完成"));
        let codex = restart_stop_failure_message(&RestartStopError::Codex(anyhow::anyhow!(
            "app remains running"
        )));
        assert!(codex.contains("Codex 进程尚未确认退出"));
    }

    #[test]
    fn stop_errors_name_the_step_without_mentioning_a_new_instance() {
        // 侧栏「停止 Codex」不会启动新实例，提示里不能出现「未启动新实例」这类重启用语。
        let codex = stop_failure_message(&RestartStopError::Codex(anyhow::anyhow!(
            "app remains running"
        )));
        let runtime = stop_failure_message(&RestartStopError::Runtime(anyhow::anyhow!(
            "runtime still exiting"
        )));
        assert!(codex.contains("Codex 进程尚未确认退出"));
        assert!(runtime.contains("后台服务尚未清理完成"));
        for message in [codex, runtime] {
            assert!(!message.contains("新实例"), "{message}");
        }
    }

    #[test]
    fn restart_does_not_continue_when_runtime_cleanup_fails() {
        let result = stop_codex_plus_for_restart(
            || Ok(()),
            || anyhow::bail!("runtime still running"),
        );
        assert!(matches!(result, Err(RestartStopError::Runtime(_))));
    }

    #[test]
    fn restart_does_not_cleanup_if_app_stop_fails() {
        let result = stop_codex_plus_for_restart(
            || anyhow::bail!("app remains running"),
            || panic!("must not stop runtime"),
        );
        assert!(matches!(result, Err(RestartStopError::Codex(_))));
    }

    #[test]
    fn list_local_sessions_deduplicates_threads_across_current_and_legacy_dbs() {
        let _codex_home_guard = lock_codex_home_for_test();
        let temp = tempfile::tempdir().unwrap();
        let previous_codex_home = std::env::var_os("CODEX_HOME");
        let codex_home = temp.path().join("codex-home");
        let sqlite_dir = codex_home.join("sqlite");
        std::fs::create_dir_all(&sqlite_dir).unwrap();
        let current_db = sqlite_dir.join("state_5.sqlite");
        let legacy_db = codex_home.join("state_5.sqlite");
        create_minimal_thread_db(&current_db, "t1", "Current Copy", 100);
        create_minimal_thread_db(&legacy_db, "t1", "Legacy Copy", 200);

        unsafe {
            std::env::set_var("CODEX_HOME", &codex_home);
        }
        let result = tauri::async_runtime::block_on(list_local_sessions(None));

        assert_eq!(result.status, "ok");
        assert_eq!(result.payload.sessions.len(), 1);
        assert_eq!(result.payload.total_count, 1);
        assert_eq!(result.payload.sessions[0].id, "t1");
        assert_eq!(result.payload.sessions[0].title, "Legacy Copy");
        assert_eq!(
            result.payload.sessions[0].db_path,
            legacy_db.to_string_lossy()
        );

        rusqlite::Connection::open(&current_db)
            .unwrap()
            .execute("INSERT INTO threads VALUES ('t2', '', 'Newest', 300)", [])
            .unwrap();
        rusqlite::Connection::open(&legacy_db)
            .unwrap()
            .execute("INSERT INTO threads VALUES ('t3', '', 'Oldest', 50)", [])
            .unwrap();

        let first_page = list_local_sessions_blocking(Some(ListLocalSessionsRequest {
            offset: 0,
            limit: 2,
            query: String::new(),
            cwd: None,
            archived: None,
        }));
        assert_eq!(first_page.payload.sessions.len(), 2);
        assert_eq!(first_page.payload.sessions[0].id, "t2");
        assert_eq!(first_page.payload.sessions[1].id, "t1");
        assert!(first_page.payload.has_more);
        assert_eq!(first_page.payload.total_count, 3);

        let second_page = list_local_sessions_blocking(Some(ListLocalSessionsRequest {
            offset: 2,
            limit: 2,
            query: String::new(),
            cwd: None,
            archived: None,
        }));
        restore_codex_home(previous_codex_home);

        assert_eq!(second_page.payload.sessions.len(), 1);
        assert_eq!(second_page.payload.sessions[0].id, "t3");
        assert!(!second_page.payload.has_more);
        assert_eq!(second_page.payload.total_count, 3);
    }

    #[test]
    fn list_local_sessions_returns_partial_payload_and_clamps_extreme_pages() {
        let _codex_home_guard = lock_codex_home_for_test();
        let temp = tempfile::tempdir().unwrap();
        let previous_codex_home = std::env::var_os("CODEX_HOME");
        let home = temp.path().join("codex-home");
        let sqlite = home.join("sqlite");
        std::fs::create_dir_all(&sqlite).unwrap();
        create_minimal_thread_db(&sqlite.join("state_5.sqlite"), "valid", "Valid", 10);
        std::fs::write(home.join("state_5.sqlite"), b"not a database").unwrap();
        unsafe {
            std::env::set_var("CODEX_HOME", &home);
        }
        let first =
            tauri::async_runtime::block_on(list_local_sessions(Some(ListLocalSessionsRequest {
                offset: 0,
                limit: 0,
                query: String::new(),
                cwd: None,
                archived: None,
            })));
        let beyond = list_local_sessions_blocking(Some(ListLocalSessionsRequest {
            offset: usize::MAX,
            limit: usize::MAX,
            query: String::new(),
            cwd: None,
            archived: None,
        }));
        restore_codex_home(previous_codex_home);
        assert_eq!(first.status, "failed");
        assert_eq!(first.payload.limit, 1);
        assert_eq!(first.payload.total_count, 1);
        assert_eq!(first.payload.sessions[0].id, "valid");
        assert_eq!(beyond.status, "failed");
        assert_eq!(beyond.payload.limit, MAX_LOCAL_SESSIONS_PAGE_SIZE);
        assert_eq!(beyond.payload.total_count, 1);
        assert!(beyond.payload.sessions.is_empty());
        assert!(!beyond.payload.has_more);
    }

    #[test]
    fn list_local_sessions_ignores_relation_only_thread_reference_dbs() {
        let _codex_home_guard = lock_codex_home_for_test();
        let temp = tempfile::tempdir().unwrap();
        let previous_codex_home = std::env::var_os("CODEX_HOME");
        let codex_home = temp.path().join("codex-home");
        let sqlite_dir = codex_home.join("sqlite");
        std::fs::create_dir_all(&sqlite_dir).unwrap();
        let session_db = sqlite_dir.join("state_5.sqlite");
        let relation_db = sqlite_dir.join("codex-related.db");
        create_minimal_thread_db(&session_db, "t1", "Current Thread", 100);
        let relation = rusqlite::Connection::open(&relation_db).unwrap();
        relation
            .execute(
                "CREATE TABLE local_thread_catalog (thread_id TEXT PRIMARY KEY)",
                [],
            )
            .unwrap();
        relation
            .execute("INSERT INTO local_thread_catalog VALUES ('t1')", [])
            .unwrap();
        drop(relation);

        unsafe {
            std::env::set_var("CODEX_HOME", &codex_home);
        }
        let result = list_local_sessions_blocking(None);
        restore_codex_home(previous_codex_home);

        assert_eq!(result.status, "ok");
        assert_eq!(result.payload.sessions.len(), 1);
        assert_eq!(result.payload.sessions[0].id, "t1");
        assert_eq!(result.payload.sessions[0].title, "Current Thread");
    }

    #[test]
    fn list_local_sessions_filters_archived_and_searches_beyond_the_first_page() {
        let _codex_home_guard = lock_codex_home_for_test();
        let temp = tempfile::tempdir().unwrap();
        let previous_codex_home = std::env::var_os("CODEX_HOME");
        let home = temp.path().join("codex-home");
        let sqlite = home.join("sqlite");
        std::fs::create_dir_all(&sqlite).unwrap();
        let db = rusqlite::Connection::open(sqlite.join("state_5.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, cwd TEXT, archived INTEGER, updated_at_ms INTEGER);\
             INSERT INTO threads VALUES ('new', '', 'Newest', '/work/a', 0, 30);\
             INSERT INTO threads VALUES ('old', '', 'Archived', '/work/a', 1, 20);\
             INSERT INTO threads VALUES ('far', '', 'Needle', '/work/b', 0, 10);",
        )
        .unwrap();
        drop(db);
        unsafe {
            std::env::set_var("CODEX_HOME", &home);
        }
        let request = |query: &str, archived: Option<bool>| ListLocalSessionsRequest {
            offset: 0,
            limit: 1,
            query: query.to_string(),
            cwd: None,
            archived,
        };
        let active = list_local_sessions_blocking(Some(request("", Some(false))));
        let archived = list_local_sessions_blocking(Some(request("", Some(true))));
        let search = list_local_sessions_blocking(Some(request("  needle ", None)));
        restore_codex_home(previous_codex_home);

        assert_eq!(active.payload.total_count, 2);
        assert!(active.payload.has_more);
        assert_eq!(active.payload.archived, Some(false));
        assert_eq!(active.payload.projects.len(), 2);
        assert_eq!(archived.payload.total_count, 1);
        assert_eq!(archived.payload.sessions[0].id, "old");
        assert_eq!(search.payload.total_count, 1);
        assert_eq!(search.payload.sessions[0].id, "far");
        assert_eq!(search.payload.query, "needle");
    }

    fn create_minimal_thread_db(path: &Path, id: &str, title: &str, updated_at_ms: i64) {
        let db = rusqlite::Connection::open(path).unwrap();
        db.execute(
            "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, updated_at_ms INTEGER)",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO threads VALUES (?1, '', ?2, ?3)",
            (id, title, updated_at_ms),
        )
        .unwrap();
    }

    fn restore_codex_home(previous: Option<std::ffi::OsString>) {
        unsafe {
            if let Some(value) = previous {
                std::env::set_var("CODEX_HOME", value);
            } else {
                std::env::remove_var("CODEX_HOME");
            }
        }
    }

    #[test]
    /// #1972：用户误把 Codex++ 自己的 exe 选成了「Codex 应用路径」——文件选择器
    /// 只按 exe 扩展名过滤，拦不住。以前无效路径会原样存进 settings.json，而
    /// launcher 拿到显式无效 --app-path 又不回退自动探测，于是启动永久失败，
    /// 只能手改配置文件才能恢复。
    fn normalize_settings_before_save_drops_an_invalid_codex_app_path() {
        let codex_plus_own_exe = if cfg!(windows) {
            r"D:\Codex++\codex-plus-plus.exe"
        } else {
            "/Applications/Codex++/codex-plus-plus"
        };
        let settings = BackendSettings {
            codex_app_path: codex_plus_own_exe.to_string(),
            ..BackendSettings::default()
        };

        let normalized = normalize_settings_before_save(settings);

        // 清空而不是留着：留着就会被当成显式 --app-path 传下去，永久失败
        assert!(
            normalized.codex_app_path.is_empty(),
            "指向 Codex++ 自身的路径不该落库，实际是 {}",
            normalized.codex_app_path
        );
    }

    #[test]
    fn normalize_settings_before_save_keeps_an_empty_codex_app_path_empty() {
        let settings = BackendSettings {
            codex_app_path: "   ".to_string(),
            ..BackendSettings::default()
        };

        assert!(
            normalize_settings_before_save(settings)
                .codex_app_path
                .is_empty()
        );
    }

    #[test]
    fn backfill_request_preserves_identity_unless_explicitly_adopted() {
        let settings = serde_json::to_value(BackendSettings::default()).unwrap();
        let request: BackfillRelayProfileRequest = serde_json::from_value(json!({
            "settings": settings, "profileId": "profile-a"
        }))
        .unwrap();
        assert!(!request.adopt_provider_identity);
        let request: BackfillRelayProfileRequest = serde_json::from_value(json!({
            "settings": settings, "profileId": "profile-a", "adoptProviderIdentity": true
        }))
        .unwrap();
        assert!(request.adopt_provider_identity);
    }

    #[test]
    fn open_external_url_rejects_non_http_urls() {
        let result = open_external_url("file:///C:/Windows/win.ini".to_string());

        assert_eq!(result.status, "failed");
        assert!(result.message.contains("只允许打开 http 或 https 链接"));
    }

    #[cfg(windows)]
    #[test]
    fn multi_instance_relaunch_rejects_live_identity_without_cdp() {
        let temp = tempfile::tempdir().unwrap();
        let mut instance = ready_multi_instance_fixture(temp.path());
        let codex_plus_core::watcher::ProcessInstanceState::Running { birth_id, .. } =
            codex_plus_core::watcher::inspect_process_instance(std::process::id())
        else {
            panic!("test process must be alive");
        };
        let birth = birth_id.unwrap().parse().unwrap();
        let identity = instance.identity.as_mut().unwrap();
        identity.process_id = std::process::id();
        identity.process_birth_id = birth;
        instance.pid = None;
        assert!(!multi_instance_relaunch_is_safe_with(
            &instance,
            stale_multi_instance_is_absent
        ));
    }

    #[cfg(windows)]
    #[test]
    fn multi_instance_starting_rejects_stop_without_consuming_ready() {
        let temp = tempfile::tempdir().unwrap();
        let mut instance = ready_multi_instance_fixture(temp.path());
        let ready = instance.launch_result.take().unwrap();
        instance.identity = None;
        instance.running = false;
        instance.pid = Some(std::process::id());
        let codex_plus_core::watcher::ProcessInstanceState::Running { birth_id, .. } =
            codex_plus_core::watcher::inspect_process_instance(std::process::id())
        else {
            panic!("test process must be alive");
        };
        let birth = birth_id.and_then(|birth| birth.parse().ok());
        assert!(birth.is_some());
        let receipt_path = temp.path().join(MULTI_LAUNCH_RESULT_FILE);
        std::fs::write(&receipt_path, "{}").unwrap();
        for worker_birth in [birth, None, Some(0)] {
            instance.worker_birth_id = worker_birth;
            save_multi_instance_manifest(temp.path(), &instance).unwrap();
            assert_eq!(multi_instance_snapshot_status(&instance, false), "starting");
            assert!(stop_multi_instance_lifecycle(temp.path(), &instance).is_err());
            assert_eq!(std::fs::read_to_string(&receipt_path).unwrap(), "{}");
        }
        write_multi_instance_result(temp.path(), &instance, &ready).unwrap();
        let running = load_multi_instance_manifest(temp.path()).unwrap();
        assert_eq!(running.launch_result.unwrap().status, "ready");
        instance.status = "stopped".into();
        assert!(!multi_instance_is_starting(&instance));
    }

    #[cfg(windows)]
    #[test]
    fn multi_instance_missing_receipt_uses_native_birth_scan_and_port_ownership_checks() {
        let temp = tempfile::tempdir().unwrap();
        let mut instance = ready_multi_instance_fixture(temp.path());
        let codex_plus_core::watcher::ProcessInstanceState::Running { birth_id, .. } =
            codex_plus_core::watcher::inspect_process_instance(std::process::id())
        else {
            panic!("test process must be alive");
        };
        let birth: u64 = birth_id.unwrap().parse().unwrap();
        instance.pid = Some(std::process::id());
        instance.worker_birth_id = Some(birth);
        let debug = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let helper = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        instance.debug_port = debug.local_addr().unwrap().port();
        instance.helper_port = helper.local_addr().unwrap().port();
        let identity = instance.identity.as_mut().unwrap();
        identity.process_id = std::process::id();
        identity.process_birth_id = birth + 1;
        identity.debug_port = instance.debug_port;
        identity.helper_port = instance.helper_port;
        instance.launch_result = None;
        let root = temp.path().join("no-receipt");
        std::fs::create_dir(&root).unwrap();
        save_multi_instance_manifest(&root, &instance).unwrap();
        assert!(multi_instance_is_starting(&CodexMultiInstance {
            identity: None,
            ..instance.clone()
        }));
        assert_ne!(
            load_multi_instance_manifest(&root).unwrap().status,
            "stopped"
        );
        instance.worker_birth_id = Some(birth + 1);
        save_multi_instance_manifest(&root, &instance).unwrap();
        let stopped = load_multi_instance_manifest(&root).unwrap();
        assert_eq!(stopped.status, "stopped");
        assert!(
            codex_plus_core::multi_worker::codex_process_generation_exited(
                std::process::id(),
                Some(birth + 1)
            )
            .unwrap()
        );
        assert!(
            !codex_plus_core::multi_worker::codex_process_generation_exited(
                std::process::id(),
                Some(birth)
            )
            .unwrap()
        );
        assert!(debug.local_addr().is_ok() && helper.local_addr().is_ok());
    }


    #[cfg(windows)]
    #[test]
    fn multi_worker_reaper_observes_normal_and_failed_child_exit() {
        use std::os::windows::process::CommandExt;
        for code in [0, 7] {
            let child = std::process::Command::new("cmd.exe")
                .args(["/d", "/c", &format!("exit {code}")])
                .creation_flags(codex_plus_core::windows_create_no_window())
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .unwrap();
            let pid = child.id();
            let birth = codex_plus_core::multi_worker::worker_birth_id(&child);
            let status = reap_multi_worker(child).join().unwrap().unwrap();
            assert_eq!(status.code(), Some(code));
            assert!(birth.is_some());
            assert!(codex_plus_core::multi_worker::codex_process_generation_exited(pid, birth).unwrap());
        }
    }

}

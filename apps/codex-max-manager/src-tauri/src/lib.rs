mod agent_collaboration_commands;
mod extension_creator_commands;
mod auto_takeover;
pub mod commands;
pub mod install;
mod lightweight;
mod runtime_health;
mod server_commands;
mod shutdown_watchdog;

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};

pub(crate) const TRAY_ID: &str = "codex_plus_tray";
/// 主窗口的标签。轻量模式下主窗口会被销毁、按需重建（#2677），统一按这个标签查找。
pub(crate) const MAIN_WINDOW_LABEL: &str = "main";
/// 主窗口按需重建时加载的页面（启动时的 `?showUpdate=1` 只在首次启动用）。
const MAIN_WINDOW_URL: &str = "/index.html";

static APP_EXITING: AtomicBool = AtomicBool::new(false);
static SHUTDOWN_STARTED: AtomicBool = AtomicBool::new(false);
static SHUTDOWN_COMPLETE: AtomicBool = AtomicBool::new(false);
/// 整个退出流程的等待上限，包含清理完成后的最终框架退出。
const SHUTDOWN_WATCHDOG: u64 = 10;
const TRAY_MENU_SHOW: &str = "tray_show_main";
const TRAY_MENU_QUIT: &str = "tray_quit_app";
const MANAGER_NAVIGATION_EVENT: &str = "manager-navigation-requested";
/// 网页链接存下待确认的供应商导入 / 一键换肤后通知界面读取。

pub(crate) fn app_is_exiting() -> bool {
    APP_EXITING.load(Ordering::SeqCst)
}

fn shutdown_entry_snapshot(code: Option<i32>) -> serde_json::Value {
    serde_json::json!({
        "code": code,
        "appExiting": APP_EXITING.load(Ordering::SeqCst),
        "shutdownStarted": SHUTDOWN_STARTED.load(Ordering::SeqCst),
        "cleanupComplete": SHUTDOWN_COMPLETE.load(Ordering::SeqCst),
        "observedAtMs": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    })
}

fn record_shutdown_entry(event: &'static str, detail: serde_json::Value) {
    shutdown_watchdog::record_best_effort(move || {
        let _ = codex_max_core::diagnostic_log::append_diagnostic_log(event, detail);
    });
}

pub fn run_agent_collaboration_mcp(args: &[std::ffi::OsString]) -> anyhow::Result<()> {
    agent_collaboration_commands::run_mcp(args)
}

/// Codex 钩子分发：`--codex-plus-hook <事件>`，由 Codex 在对应时机经 shell 调用。
pub fn run_extension_hook(event: &str) -> i32 {
    let manager = commands::default_user_script_manager();
    // 钩子进程不托管后台：服务调用经 Codex 页面桥接转发（钩子不继承管理器环境，按默认状态目录找端口）。
    codex_max_core::extension_backend::set_remote_bridge_ports(extension_creator_commands::debug_ports(
        &codex_max_core::paths::default_app_state_dir(),
    ));
    tauri::async_runtime::block_on(codex_max_core::extension_hooks::run_cli(&manager, event))
}

/// 宿主调用：`--codex-plus-host-call`，dsh 插件宿主等 Node 进程经它读写会话、调模型、问用户。
pub fn run_extension_host_call() -> i32 {
    let manager = commands::default_user_script_manager();
    codex_max_core::extension_backend::set_remote_bridge_ports(extension_creator_commands::debug_ports(
        &codex_max_core::paths::default_app_state_dir(),
    ));
    tauri::async_runtime::block_on(codex_max_core::extension_backend::run_host_call_cli(&manager))
}

/// 「对话造拓展」MCP：由 Codex 以 `--codex-plus-extension-mcp` 拉起的 stdio 进程。
pub fn run_extension_creator_mcp(args: &[std::ffi::OsString]) -> anyhow::Result<()> {
    extension_creator_commands::run_mcp(args)
}

pub fn run() {
    install_panic_logger();
    let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
        "manager.start",
        serde_json::json!({
            "version": env!("CARGO_PKG_VERSION")
        }),
    );
    let Some(_guard) = acquire_single_instance_guard() else {
        return;
    };
    #[cfg(target_os = "macos")]
    if let Some(root) = codex_max_core::install::default_install_root() {
        match codex_max_core::install::macos::migrate_legacy_manager_bundle(&root) {
            Ok(Some(archive)) => {
                let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                    "manager.legacy_manager_migrated",
                    serde_json::json!({ "archive": archive }),
                );
            }
            Ok(None) => {}
            Err(error) => {
                let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                    "manager.legacy_manager_migration_failed",
                    serde_json::json!({ "message": error.to_string() }),
                );
            }
        }
    }
    // 清理以前自动更新留在 app 同级目录里的 .codex-plus-update-<uuid> 残留（#2774）。
    // 删旧 app 备份要些时间，放后台线程；刚由旧版 helper 完成的更新会在 helper 退出后补跑清掉。
    // 失败只记诊断日志，不影响启动。
    #[cfg(target_os = "macos")]
    std::thread::spawn(codex_max_core::update::macos::cleanup_stale_update_transactions);
    // 已经装上的版本不再需要安装包：删掉 updates/ 里不高于当前版本的安装包（#3094）。
    std::thread::spawn(|| {
        let state_dir = codex_max_core::paths::default_app_state_dir();
        let removed = codex_max_core::update::prune_installed_installers(
            &state_dir.join("updates"),
            codex_max_core::version::VERSION,
        );
        if !removed.is_empty() {
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "update.installers_pruned",
                serde_json::json!({
                    "count": removed.len(),
                    "files": removed
                        .iter()
                        .filter_map(|path| path.file_name())
                        .map(|name| name.to_string_lossy().into_owned())
                        .collect::<Vec<_>>(),
                }),
            );
        }
        let retired = codex_max_core::paths::cleanup_retired_remote_control_state(&state_dir);
        if !retired.is_empty() {
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "remote_control.retired_state_cleaned",
                serde_json::json!({
                    "count": retired.len(),
                    "entries": retired
                        .iter()
                        .filter_map(|path| path.file_name())
                        .map(|name| name.to_string_lossy().into_owned())
                        .collect::<Vec<_>>(),
                }),
            );
        }
    });
    codex_max_launcher::sync_usage_history_capture();
    let show_update = commands::startup_should_show_update();
    let autostart = std::env::args().any(|arg| arg == "--autostart");
    let start_minimized = autostart && codex_max_core::watcher::watcher_start_minimized();
    let start_codex_at_login = autostart && codex_max_core::watcher::watcher_start_codex();
    let start_codex_on_open = !autostart && codex_max_core::watcher::watcher_start_codex_on_open();
    let app_result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let url = if show_update {
                "/index.html?showUpdate=1"
            } else {
                MAIN_WINDOW_URL
            };
            sync_macos_application_icon();
            build_main_window(app.handle(), url, !start_minimized)?;
            install_tray(app)?;
            // Codex 钩子的分发条目里写的是程序绝对路径：程序换了位置（更新、换安装目录）后
            // 旧条目会指向不存在的路径，启动时按当前程序与拓展同步一次。没有拓展钩子时只读不写。
            tauri::async_runtime::spawn_blocking(|| {
                codex_max_core::extension_hooks::sync_default(&commands::default_user_script_manager());
            });
            let settings_app = app.handle().clone();
            codex_max_core::settings::set_external_settings_change_listener(move || {
                let _ = settings_app.emit("codex-plus-settings-changed", ());
                codex_max_launcher::sync_usage_history_capture();
            });
            if start_minimized {
                set_manager_activation_policy(app.handle(), false);
            }
            let navigation_app = app.handle().clone();
            codex_max_launcher::set_navigation_handler(move |_payload| {
                let app = navigation_app.clone();
                navigation_app.run_on_main_thread(move || {
                    show_main_window(&app);
                    let _ = app.emit(MANAGER_NAVIGATION_EVENT, ());
                })?;
                Ok(())
            });
            start_window_activation_listener(app.handle().clone());
            commands::resume_existing_codex_background(
                app.handle().clone(),
                start_codex_at_login || start_codex_on_open,
            );
            // 自动接管官方 App（默认关闭）：设置里开着才起守护线程。
            auto_takeover::start_supervisor();
            codex_max_core::server_workbench::start_managed_tunnel_supervisor();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            agent_collaboration_commands::agent_collaboration_request,
            extension_creator_commands::extension_creator_request,
            commands::startup_options,
            commands::consume_pending_manager_navigation,
            commands::load_overview,
            commands::codex_app_running,
            commands::launch_codex_plus,
            commands::restart_codex_plus,
            commands::stop_codex_plus,
            commands::load_settings,
            commands::save_settings,
            commands::list_tools,
            lightweight::lightweight_mode_enabled,
            lightweight::set_lightweight_mode_enabled,
            lightweight::main_window_release_when_hidden,
            commands::list_local_sessions,
            commands::list_native_installed_plugins,
            commands::refresh_plugin_market,
            commands::install_plugin_market_item,
            commands::uninstall_plugin_market_item,
            commands::refresh_user_script_inventory,
            commands::reload_user_scripts,
            commands::set_user_scripts_enabled,
            commands::set_user_scripts_skip_next_start,
            commands::set_user_script_enabled,
            commands::set_extension_config,
            commands::update_extension_config_live,
            commands::extension_manager_page,
            commands::extension_manager_asset,
            commands::extension_page_call,
            commands::extension_manager_backend_call,
            commands::extension_manager_data,
            commands::extension_catalog,
            commands::preview_extension_install,
            commands::install_extension_package,
            commands::uninstall_extension_package,
            commands::delete_user_script,
            commands::open_external_url,
            commands::repair_shortcuts,
            commands::check_update,
            commands::skip_update_version,
            commands::perform_update,
            commands::download_update,
            commands::load_watcher_state,
            commands::set_watcher_enabled,
            commands::set_watcher_start_minimized,
            commands::set_watcher_start_codex,
            commands::set_watcher_start_codex_on_open,
            // 自动接管官方 App：前端 invoke 找不到命令时是运行期静默失败，
            // 没有编译期兜底，所以这三个必须注册在这里（契约测试会守）。
            commands::load_auto_takeover_state,
            commands::take_over_codex_now,
            commands::pause_auto_takeover_for_instance,
            commands::read_latest_logs,
            commands::clear_logs,
            commands::scan_agent_cache,
            commands::clean_agent_cache,
            server_commands::load_server_panel,
            server_commands::set_server_hidden,
            server_commands::preview_server_removal,
            server_commands::delete_servers,
            server_commands::compare_server_skills,
            server_commands::sync_server_skills,
            commands::copy_diagnostics,
            commands::export_settings,
            commands::preview_import_settings,
            commands::set_settings_path,
            commands::reset_settings_path,
            commands::reset_settings,
            commands::write_diagnostic_event,
            commands::read_live_context_entries,
            commands::apply_context_entry,
            update_tray_labels
        ])
        .build(tauri::generate_context!());
    match app_result {
        Ok(app) => app.run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = &event {
                if code.is_none() && !APP_EXITING.load(Ordering::SeqCst) {
                    // 轻量模式销毁主窗口时，Tauri 可能发出不带退出码的请求；后端、网关和托盘
                    // 必须继续运行。真正退出由托盘、app.exit 或已设置 APP_EXITING 的路径触发。
                    api.prevent_exit();
                    return;
                }
                let detail = shutdown_entry_snapshot(*code);
                let start_shutdown = if !SHUTDOWN_COMPLETE.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    !SHUTDOWN_STARTED.swap(true, Ordering::SeqCst)
                } else {
                    false
                };
                if start_shutdown {
                    APP_EXITING.store(true, Ordering::SeqCst);
                    shutdown_watchdog::arm(
                        std::time::Duration::from_secs(SHUTDOWN_WATCHDOG),
                        || {
                            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                                "app.shutdown_watchdog_forced",
                                serde_json::json!({
                                    "waitedSeconds": SHUTDOWN_WATCHDOG,
                                    "cleanupComplete": SHUTDOWN_COMPLETE.load(Ordering::SeqCst),
                                }),
                            );
                        },
                    );
                }
                // 入口状态已采样；首次退出必须先启用兜底，再交给后台写盘。
                record_shutdown_entry("app.exit_requested", detail);
                if start_shutdown {
                    auto_takeover::stop_supervisor();
                    codex_max_core::server_workbench::stop_managed_tunnel_supervisor();
                    let app = app_handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        // 退出前先等待自有 CLI 任务清理，避免进程退出后遗留执行器。
                        tauri::async_runtime::block_on(
                            codex_max_core::agent_collaboration::executor::shutdown_owned_tasks(),
                        );
                        if let Err(error) = codex_max_launcher::shutdown() {
                            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                                "app.shutdown_failed",
                                serde_json::json!({ "message": error.to_string() }),
                            );
                        }
                        SHUTDOWN_COMPLETE.store(true, Ordering::SeqCst);
                        app.exit(0);
                    });
                }
            }
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Reopen { .. } => {
                    show_main_window(app_handle);
                }
                _ => {}
            }

            #[cfg(not(target_os = "macos"))]
            let _ = (app_handle, event);
        }),
        Err(error) => {
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "manager.run_failed",
                serde_json::json!({
                    "error": error.to_string()
                }),
            );
        }
    }
}

fn install_tray<R: tauri::Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, TRAY_MENU_SHOW, "显示主窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_MENU_QUIT, "退出程序", true, None::<&str>)?;
    let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&tray_menu)
        .tooltip("codex-max")
        .on_menu_event(|app, event| match event.id.as_ref() {
            TRAY_MENU_SHOW => {
                show_main_window(app);
            }
            TRAY_MENU_QUIT => {
                record_shutdown_entry("app.tray_quit", shutdown_entry_snapshot(None));
                APP_EXITING.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if tray_event_shows_main_window(&event) {
                show_main_window(tray.app_handle());
            }
        });

    // 左键单击是否弹出菜单按平台区分（issue #2676）：Windows 的托盘惯例是
    // 左键唤起主窗口、右键弹菜单；macOS 菜单栏图标惯例是任意点击弹出菜单，
    // Linux 同样保持既有行为不变。
    #[cfg(windows)]
    {
        tray_builder = tray_builder.show_menu_on_left_click(false);
    }
    #[cfg(not(windows))]
    {
        tray_builder = tray_builder.show_menu_on_left_click(true);
    }

    #[cfg(target_os = "macos")]
    {
        // 系统按 18pt 显示，不加标题占据菜单栏空间。
        // 模板模式：跟其他菜单栏图标统一着色，深浅色菜单栏自动适配。
        tray_builder = tray_builder.icon(macos_tray_icon()).icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    // Tauri 的资源表持有托盘对象，局部句柄释放不会移除菜单栏入口。
    let _ = tray_builder.build(app)?;
    Ok(())
}

// 托盘图标事件是否唤起主窗口（issue #2676）。Windows 遵循「左键单击唤窗、
// 右键弹菜单」的平台惯例，单击在按钮抬起时触发一次；其余平台左键仍由托盘
// 菜单处理，只保留原有的左键双击唤窗行为，macOS / Linux 行为不变。
fn tray_event_shows_main_window(event: &TrayIconEvent) -> bool {
    let left_click_up = matches!(
        event,
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        }
    );
    let left_double_click = matches!(
        event,
        TrayIconEvent::DoubleClick {
            button: MouseButton::Left,
            ..
        }
    );
    left_double_click || (cfg!(windows) && left_click_up)
}

#[cfg(any(target_os = "macos", test))]
fn macos_tray_icon() -> tauri::image::Image<'static> {
    // 系统模板只读取 alpha。云朵用原轮廓，冰白色的命令符和闪电都要留空。
    let brand = tauri::include_image!("icons/icon.png");
    let rgba = brand
        .rgba()
        .chunks_exact(4)
        .flat_map(|pixel| {
            let [r, g, b] = [pixel[0], pixel[1], pixel[2]];
            let chroma = u32::from(r.max(g).max(b) - r.min(g).min(b));
            let coverage = chroma.saturating_sub(38).min(32) * 255 / 32;
            let alpha = (coverage * pixel[3] as u32 / 255) as u8;
            [0, 0, 0, alpha]
        })
        .collect();
    tauri::image::Image::new_owned(rgba, brand.width(), brand.height())
}

#[cfg(test)]
mod tray_tests {
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent, TrayIconId};
    use tauri::{PhysicalPosition, Rect};

    #[test]
    fn macos_tray_template_keeps_the_cloud_and_cuts_out_white_details() {
        let icon = super::macos_tray_icon();
        assert_eq!(icon.width(), icon.height());
        let size = icon.width() as usize;
        let alpha_at = |x: usize, y: usize| icon.rgba()[(y * size + x) * 4 + 3];
        let at = |fraction: f32| (fraction * size as f32) as usize;
        assert_eq!(alpha_at(at(0.2), at(0.5)), 255, "蓝紫云朵应不透明");
        assert_eq!(alpha_at(at(0.6), at(0.5)), 0, "浅色闪电应抠空");
        assert_eq!(alpha_at(at(0.8), at(0.5)), 255, "闪电右边的云朵应不透明");
        assert_eq!(alpha_at(at(0.4), at(0.5)), 0, "白色笔画应抠空");
        assert_eq!(alpha_at(0, 0), 0, "背景应透明");
        // 模板图标只用 alpha，颜色通道统一为黑。
        assert!(icon.rgba().chunks_exact(4).all(|pixel| pixel[..3] == [0, 0, 0]));
    }

    fn click(button: MouseButton, button_state: MouseButtonState) -> TrayIconEvent {
        TrayIconEvent::Click {
            id: TrayIconId::new(super::TRAY_ID),
            position: PhysicalPosition::default(),
            rect: Rect::default(),
            button,
            button_state,
        }
    }

    fn double_click(button: MouseButton) -> TrayIconEvent {
        TrayIconEvent::DoubleClick {
            id: TrayIconId::new(super::TRAY_ID),
            position: PhysicalPosition::default(),
            rect: Rect::default(),
            button,
        }
    }

    // issue #2676：左键单击唤窗只在 Windows 生效；右键留给托盘菜单，
    // 按下的中间过程不触发；左键双击唤窗是各平台原有行为，保持不变。
    // CI 只在 Windows 跑测试，平台门控的守护见 windows_subsystem.rs 的
    // 文本断言；这里按平台各写死字面量，避免 assert_eq!(…, cfg!(windows))
    // 在单一平台上沦为同义反复。
    #[test]
    fn tray_left_click_restores_the_main_window_only_on_windows() {
        #[cfg(windows)]
        assert!(super::tray_event_shows_main_window(&click(
            MouseButton::Left,
            MouseButtonState::Up
        )));
        #[cfg(not(windows))]
        assert!(!super::tray_event_shows_main_window(&click(
            MouseButton::Left,
            MouseButtonState::Up
        )));
        assert!(!super::tray_event_shows_main_window(&click(
            MouseButton::Right,
            MouseButtonState::Up
        )));
        assert!(!super::tray_event_shows_main_window(&click(
            MouseButton::Middle,
            MouseButtonState::Up
        )));
        assert!(!super::tray_event_shows_main_window(&click(
            MouseButton::Left,
            MouseButtonState::Down
        )));
        assert!(super::tray_event_shows_main_window(&double_click(
            MouseButton::Left
        )));
        assert!(!super::tray_event_shows_main_window(&double_click(
            MouseButton::Right
        )));
        assert!(!super::tray_event_shows_main_window(
            &TrayIconEvent::Enter {
                id: TrayIconId::new(super::TRAY_ID),
                position: PhysicalPosition::default(),
                rect: Rect::default(),
            }
        ));
    }
}

/// 按 tauri.conf.json 里 main 窗口的配置创建主窗口（标题、尺寸、最小尺寸、图标），并挂上窗口事件。
/// 启动时和轻量模式下按需重建（#2677）都走这里，保证重建后的窗口与首次启动一致。
fn build_main_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: &str,
    visible: bool,
) -> tauri::Result<tauri::WebviewWindow<R>> {
    let mut main_window_builder = tauri::WebviewWindowBuilder::new(
        app,
        MAIN_WINDOW_LABEL,
        tauri::WebviewUrl::App(url.into()),
    )
    .title("codex-max")
    .visible(visible)
    .focused(visible)
    .inner_size(1180.0, 820.0)
    .min_inner_size(960.0, 720.0);
    // macOS 去掉系统标题栏：红黄绿按钮浮在侧栏左上角（系统默认位置，中心约在顶部 14px），页面标题占据标题栏那一行。
    // 不用 traffic_light_position：实测首次显示时不生效，缩放后又可能跳回，按钮和标题会对不齐。
    // 前端据此给 <html> 加 mac-titlebar（见 mac-titlebar.ts），留出按钮位置并把标题行做成拖动区域。
    #[cfg(target_os = "macos")]
    {
        main_window_builder = main_window_builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    if let Some(icon) = app.default_window_icon().cloned() {
        main_window_builder = main_window_builder.icon(icon)?;
    }
    let main_window = main_window_builder.build()?;
    register_main_window_events(main_window.clone());
    Ok(main_window)
}

/// Release builds use the bundle icon for the Dock, but macOS can retain the
/// process icon from the previous bundle while a fixed local app identity is
/// reused. Set the same source PNG on NSApplication at startup so the Dock,
/// window and manager branding cannot drift apart.
#[cfg(target_os = "macos")]
fn sync_macos_application_icon() {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::NSData;

    let Some(marker) = MainThreadMarker::new() else {
        return;
    };
    let data = NSData::with_bytes(include_bytes!("../icons/icon-macos.png"));
    let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else {
        return;
    };
    let app = NSApplication::sharedApplication(marker);
    unsafe { app.setApplicationIconImage(Some(&image)) };
}

#[cfg(not(target_os = "macos"))]
fn sync_macos_application_icon() {}

/// 取主窗口；轻量模式下已销毁时按原配置重建（保持隐藏，由调用方决定是否显示）。
/// 返回窗口以及它是不是刚建的。必须在主线程调用。
pub(crate) fn ensure_main_window<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
) -> Option<(tauri::WebviewWindow<R>, bool)> {
    if let Some(window) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) {
        return Some((window, false));
    }
    match build_main_window(app_handle, MAIN_WINDOW_URL, false) {
        Ok(window) => {
            lightweight::restore_geometry(&window);
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "manager.main_window_recreated",
                serde_json::json!({}),
            );
            Some((window, true))
        }
        Err(error) => {
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "manager.main_window_recreate_failed",
                serde_json::json!({ "message": error.to_string() }),
            );
            None
        }
    }
}

fn register_main_window_events<R: tauri::Runtime>(window: tauri::WebviewWindow<R>) {
    let event_window = window.clone();
    let close_event_window = event_window.clone();
    let close_event_app = event_window.app_handle().clone();
    let focus_event_window = event_window.clone();

    event_window.on_window_event(move |event| match event {
        WindowEvent::Focused(true) => {
            // 窗口被唤起（含外部实例直接 ShowWindow）：取消轻量模式尚未执行的销毁。
            lightweight::cancel_pending_release();
            // 外部实例通过 Win32 ShowWindow 唤起时，Tao 的 VISIBLE 标记可能仍为 false。
            // 同步框架状态，否则后续 hide() 会被当作重复操作而跳过。
            #[cfg(windows)]
            let _ = focus_event_window.show();
            let _ = focus_event_window.emit(MANAGER_NAVIGATION_EVENT, ());
        }
        WindowEvent::Destroyed => {
                }
        WindowEvent::CloseRequested { api, .. } => {
            if APP_EXITING.load(Ordering::SeqCst) {
                return;
            }

            api.prevent_close();
            lightweight::remember_geometry(&close_event_window);
            // Windows 上 Tao 的 VISIBLE 标记可能停在 false（窗口曾被 Win32 直接显示
            // 或隐藏），此时 hide() 会被框架当成重复操作跳过，窗口既不关闭也不隐藏
            // （issue #1542）。先强制同步为可见再隐藏，保证 hide() 真正执行。
            #[cfg(windows)]
            let _ = close_event_window.show();
            let _ = close_event_window.hide();
            set_manager_activation_policy(&close_event_app, false);
            // 轻量模式：先隐藏，稍后销毁窗口释放 WebView 内存；关掉开关时只隐藏（#2677）。
            lightweight::schedule_release(&close_event_app);
        }
        _ => {}
    });
}


#[tauri::command]
fn update_tray_labels<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    show_label: String,
    quit_label: String,
    window_title: String,
) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let show_item = MenuItem::with_id(&app, TRAY_MENU_SHOW, &show_label, true, None::<&str>);
        let quit_item = MenuItem::with_id(&app, TRAY_MENU_QUIT, &quit_label, true, None::<&str>);
        if let (Ok(show), Ok(quit)) = (show_item, quit_item) {
            if let Ok(menu) = Menu::with_items(&app, &[&show, &quit]) {
                let _ = tray.set_menu(Some(menu));
            }
        }
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.set_title(&window_title);
    }
}

/// 所有「打开主窗口」的入口（托盘、Dock、二次启动、导航请求）都走这里：
/// 窗口在就显示并聚焦，轻量模式下已销毁就按原配置重建再显示（#2677）。必须在主线程调用。
fn show_main_window<R: tauri::Runtime>(app_handle: &tauri::AppHandle<R>) {
    lightweight::cancel_pending_release();
    let Some((window, created)) = ensure_main_window(app_handle) else {
        return;
    };
    set_manager_activation_policy(app_handle, true);
    let restore_maximized = created && lightweight::was_maximized();
    let _ = window.unminimize();
    // Windows 先恢复最大化再显示，避免从托盘打开时闪过普通窗口。
    #[cfg(windows)]
    if restore_maximized || (!window.is_visible().unwrap_or(true) && window.is_maximized().unwrap_or(false)) {
        let _ = window.maximize();
    }
    let _ = window.show();
    #[cfg(not(windows))]
    if restore_maximized {
        let _ = window.maximize();
    }
    let _ = window.set_focus();
}

#[cfg(target_os = "macos")]
fn set_manager_activation_policy<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    main_window_visible: bool,
) {
    // 关闭窗口收起到菜单栏；重新打开窗口时才恢复 Dock 图标。
    let policy = if main_window_visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    let _ = app_handle.set_activation_policy(policy);
}

#[cfg(not(target_os = "macos"))]
fn set_manager_activation_policy<R: tauri::Runtime>(
    _app_handle: &tauri::AppHandle<R>,
    _main_window_visible: bool,
) {
}

/// Restores and focuses an existing manager window on desktop platforms.
pub fn focus_existing_manager_window() {
    // 锁持有者在主进程内消费请求，Linux 及隐藏窗口也能重新打开。
    let path = window_activation_request_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let request = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string();
    let _ = std::fs::write(path, request);
    // Windows 上本进程刚由用户启动，持有前台权限，借它把已显示的主窗口提到前台。
    // 只碰可见窗口：隐藏窗口若用 Win32 直接翻出来，会绕过 tao 的可见标记（issue #3223）。隐藏/已销毁的主窗口由上面的请求文件
    // 交给主进程 show_main_window 处理。
    #[cfg(windows)]
    {
        let current_process_id = std::process::id();
        for process in codex_max_core::windows_enumerate_processes() {
            if process.process_id == current_process_id {
                continue;
            }
            if ["codex-max.exe", "codex-max-manager.exe"]
                .iter()
                .any(|name| process.exe_file.eq_ignore_ascii_case(name))
                && codex_max_core::windows_activate_visible_process_window(process.process_id)
            {
                break;
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(executable) = std::env::current_exe()
            && let Ok(app) =
                codex_max_core::install::macos::native_application_bundle_from_executable(
                    &executable,
                )
        {
            let _ = std::process::Command::new("/usr/bin/open")
                .arg(app)
                .status();
        }
    }
}

fn window_activation_request_path() -> std::path::PathBuf {
    codex_max_core::paths::default_app_state_dir().join(format!(
        "window-activation-{}.request",
        codex_max_core::ports::manager_guard_port()
    ))
}

fn start_window_activation_listener(app: tauri::AppHandle) {
    let path = window_activation_request_path();
    let mut previous = std::fs::read(&path).unwrap_or_default();
    std::thread::spawn(move || {
        while !SHUTDOWN_STARTED.load(Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_millis(300));
            let current = std::fs::read(&path).unwrap_or_default();
            if !current.is_empty() && current != previous {
                previous = current;
                let app = app.clone();
                let handle = app.clone();
                let _ = handle.run_on_main_thread(move || {
                    show_main_window(&app);
                    let _ = app.emit(MANAGER_NAVIGATION_EVENT, ());
                });
            }
        }
    });
}

fn install_panic_logger() {
    std::panic::set_hook(Box::new(|panic_info| {
        let payload = panic_info
            .payload()
            .downcast_ref::<&str>()
            .map(|message| (*message).to_string())
            .or_else(|| panic_info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "非字符串 panic payload".to_string());
        let location = panic_info.location().map(|location| {
            serde_json::json!({
                "file": location.file(),
                "line": location.line(),
                "column": location.column()
            })
        });
        let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
            "manager.panic",
            serde_json::json!({
                "payload": payload,
                "location": location
            }),
        );
    }));
}

fn acquire_single_instance_guard() -> Option<codex_max_core::ports::LoopbackPortGuard> {
    match codex_max_core::ports::acquire_resilient_loopback_port_guard(
        codex_max_core::ports::manager_guard_port(),
    ) {
        Ok(guard) => {
            if let Some(fallback_lock_path) = guard.fallback_path() {
                let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                    "manager.guard_fallback",
                    serde_json::json!({
                        "requested_guard_port": codex_max_core::ports::manager_guard_port(),
                        "fallback_lock_path": fallback_lock_path
                    }),
                );
            }
            Some(guard)
        }
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::AddrInUse | std::io::ErrorKind::WouldBlock
            ) =>
        {
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "manager.already_running",
                serde_json::json!({
                    "guard_port": codex_max_core::ports::manager_guard_port()
                }),
            );
            focus_existing_manager_window();
            None
        }
        Err(error) => {
            let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                "manager.guard_failed",
                serde_json::json!({
                    "guard_port": codex_max_core::ports::manager_guard_port(),
                    "error": error.to_string()
                }),
            );
            match std::net::TcpListener::bind(("127.0.0.1", 0)) {
                Ok(listener) => Some(codex_max_core::ports::LoopbackPortGuard::listener(
                    listener,
                )),
                Err(fallback_error) => {
                    let _ = codex_max_core::diagnostic_log::append_diagnostic_log(
                        "manager.guard_fallback_failed",
                        serde_json::json!({
                            "error": fallback_error.to_string()
                        }),
                    );
                    None
                }
            }
        }
    }
}

/// 测试不许碰用户的真实目录：main 之前进家目录沙箱（见 `codex_max_core::test_sandbox`）。
#[cfg(test)]
#[ctor::ctor]
fn enter_test_sandbox() {
    codex_max_core::test_sandbox::enter();
}

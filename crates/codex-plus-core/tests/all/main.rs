//! codex-plus-core 集成测试的统一入口。
//!
//! 这些文件原本各是一个独立测试程序，每个都要把整个 core 和依赖完整链接一次，
//! cargo 还会逐个串行执行；合并成一个程序后只链接一次，各文件的用例在同一进程里并行。
//!
//! 合并带来的约束：
//! - 改进程级状态（设置路径覆盖、诊断日志路径、`CODEX_HOME` 等环境变量）的用例，
//!   一律先拿 [`common::global_state_lock`]，不要再在单个文件里另起一把锁。
//! - 会改 `CODEX_PLUS_STATE_DIR`、启动常驻 helper 单例或改代理端口环境变量的用例
//!   需要独占进程，仍作为独立程序留在 `tests/` 下（gateway_e2e、resident_helper、
//!   protocol_proxy_port_env）。
//!
//! 只跑某个文件的用例：`cargo test -p codex-plus-core --test all relay_config::`

mod common;

mod agent_collaboration;
mod agent_collaboration_integration;
mod agent_collaboration_queue;
mod agent_collaboration_refresh;
mod auto_takeover_live;
mod bridge_routes;
mod builtin_extensions;
mod bundled_extensions;
mod bundled_builtins;
mod capacity_auto_retry_settings;
mod cdp_bridge;
mod codex_app_state;
mod codex_sqlite;
mod composer_readiness;
mod diagnostic_log;
mod diagnostic_redaction;
mod extension_codex;
mod extension_curation;
mod extension_discovery;
mod extension_manager_page;
mod extension_manager_sources;
mod extension_launch;
mod history_turn_recovery;
mod installers;
mod issue_renderer_regressions;
mod jiajia;
mod launcher;
mod model_catalog;
mod plugin_install_persistence;
mod plugin_market_live;
mod extension_creator;
mod extension_backend;
mod extension_history;
mod extension_publish;
mod extension_semver;
mod extension_hooks;
mod remote_control;
mod retired_layout;
mod script_market;
mod side_chat;
mod task_board;
mod test_sandbox;
mod ui_issue_regressions;
mod update_reminder_settings;
mod updater;
mod upstream_worktree;
mod usage_history_routes;
mod usage_status_line_settings;
mod user_scripts_reload;
mod watcher;
mod windows_console_spawn;

/// 测试不许碰用户的真实目录：main 之前进家目录沙箱（见 `codex_plus_core::test_sandbox`）。
#[ctor::ctor]
fn enter_test_sandbox() {
    codex_plus_core::test_sandbox::enter();
}

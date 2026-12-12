//! 内置功能已全部迁成独立拓展。这里只剩 `replaces`：拓展包可声明顶替同名的官方拓展包。

use std::fs;

use codex_max_core::settings_catalog::builtin_extension_defs;
use codex_max_core::user_scripts::UserScriptManager;
use serde_json::json;

fn manager(root: &std::path::Path) -> UserScriptManager {
    UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"))
        .with_settings_path(root.join("settings.json"))
}

fn write_package(root: &std::path::Path, id: &str, manifest: serde_json::Value) {
    let dir = root.join("user").join(id);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("renderer.js"), "codexPlus.extension(() => {});").unwrap();
    fs::write(dir.join("codexpp.json"), manifest.to_string()).unwrap();
}

#[test]
fn standalone_connection_features_are_absent_and_do_not_change_ssh_settings() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    for id in ["ssh-connection-guard", "sidebar-env-filter"] {
        assert!(builtin_extension_defs().iter().all(|def| def.id != id));
        let key = format!("installed:{id}");
        manager.set_script_enabled(&key, false).unwrap();
        assert_eq!(manager.load_config().scripts[&key], false);
    }
    assert!(!temp.path().join("settings.json").exists());
}

#[test]
fn enabled_package_with_replaces_takes_over_a_builtin() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    write_package(temp.path(), "my-pet", json!({ "id": "my-pet", "renderer": "renderer.js", "replaces": ["builtin:turn-rewind", "usage-statusline"] }));
    let state = manager.builtin_extension_state().unwrap();
    assert_eq!(state["replacedBy"]["turn-rewind"], "user:my-pet");
    assert_eq!(state["replacedBy"]["usage-statusline"], "user:my-pet");
    let inventory = manager.inventory().unwrap();
    let package = inventory["scripts"].as_array().unwrap().iter().find(|item| item["key"] == "user:my-pet").cloned().unwrap();
    assert_eq!(package["package"]["replaces"], json!(["turn-rewind", "usage-statusline"]));

    // 顶替者停用后内置的回来。
    manager.set_script_enabled("user:my-pet", false).unwrap();
    assert_eq!(manager.builtin_extension_state().unwrap()["replacedBy"], json!({}));
}

/// 「下次启动跳过拓展」：拓展这一场没加载，被它顶替的内置功能要照常生效，不能既没人接管又被按「关」处理。
/// 跳过标记在页面初始化时就消费掉了，所以整场会话靠 `skipped_session` 记着。
#[test]
fn skipping_extensions_gives_replaced_builtins_back_for_the_whole_session() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    write_package(temp.path(), "my-fast", json!({ "id": "my-fast", "renderer": "renderer.js", "replaces": ["history-turn-recovery"] }));
    let replaced = |manager: &UserScriptManager| manager.builtin_extension_state().unwrap()["replacedBy"].clone();
    assert_eq!(replaced(&manager)["history-turn-recovery"], "user:my-fast");

    // 等着跳过：启动期读到的就已经是「没被顶替」。
    manager.set_skip_next_start(true).unwrap();
    assert_eq!(replaced(&manager), json!({}));
    assert!(manager.builtin_extension_active("history-turn-recovery"));

    // 页面初始化：空包执行完，标记消费掉，但这一场会话仍然没有拓展。
    assert!(manager.build_initial_bundle().unwrap().contains("mode: \"skipped\""));
    manager.settle_initial_load(true, true).unwrap();
    let config = manager.load_config();
    assert!(!config.skip_next_start && config.skipped_session);
    assert_eq!(replaced(&manager), json!({}), "标记消费后内置功能也不能被关掉");

    // 这一场里拓展要加载进页面时（刷新页面、热重载），注入包里的顶替状态照实下发。
    assert!(manager.build_enabled_bundle().unwrap().contains(r#""history-turn-recovery":"user:my-fast""#));

    // 热重载成功、或下一次启动开始：拓展在跑了，顶替重新算数。
    manager.end_skipped_session().unwrap();
    assert_eq!(replaced(&manager)["history-turn-recovery"], "user:my-fast");

    // 正常初始化的页面同样清掉标记。
    manager.settle_initial_load(true, true).unwrap();
    manager.settle_initial_load(false, true).unwrap();
    assert!(!manager.load_config().skipped_session);
}

/// 页面早就初始化过（桥接恢复时的重复加载请求）却消费了跳过标记：什么也没跳过，标记要留给真正的下一次启动。
#[test]
fn skip_marker_consumed_without_a_fresh_page_is_put_back() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    manager.set_skip_next_start(true).unwrap();
    manager.build_initial_bundle().unwrap();
    assert!(!manager.load_config().skip_next_start);
    manager.settle_initial_load(true, false).unwrap();
    let config = manager.load_config();
    assert!(config.skip_next_start && !config.skipped_session);
    // 没跳过、也没初始化：什么都不动。
    manager.set_skip_next_start(false).unwrap();
    manager.settle_initial_load(false, false).unwrap();
    let config = manager.load_config();
    assert!(!config.skip_next_start && !config.skipped_session);
}

#[test]
fn replaces_must_name_a_known_builtin() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    write_package(temp.path(), "bad", json!({ "id": "bad", "renderer": "renderer.js", "replaces": ["no-such-thing"] }));
    let inventory = manager.inventory().unwrap();
    let package = inventory["scripts"].as_array().unwrap().iter().find(|item| item["key"] == "user:bad").cloned().unwrap();
    assert!(package["error"].as_str().unwrap().contains("不是内置拓展"), "{package}");
    assert_eq!(manager.builtin_extension_state().unwrap()["replacedBy"], json!({}));
}

#[test]
fn retired_history_recovery_still_accepts_existing_replacements() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    assert!(codex_max_core::settings_catalog::builtin_extension_def("history-turn-recovery").is_none());
    write_package(temp.path(), "compact", json!({ "id": "compact", "renderer": "renderer.js", "replaces": ["history-turn-recovery"] }));
    let inventory = manager.inventory().unwrap();
    let find = |key: &str| inventory["scripts"].as_array().unwrap().iter().find(|item| item["key"] == key).cloned().unwrap();
    assert_eq!(find("user:compact")["error"], "", "{}", find("user:compact"));
    assert_eq!(manager.builtin_extension_state().unwrap()["replacedBy"]["history-turn-recovery"], "user:compact");
}

/// 内置功能都已迁成独立拓展：宿主没有内置拓展，也不下发停用集合；旧 id 仍可写在 replaces 里。
#[test]
fn host_has_no_builtin_extensions_left() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    assert!(builtin_extension_defs().is_empty());
    assert_eq!(manager.builtin_extensions().unwrap(), json!([]));
    assert_eq!(manager.builtin_extension_state().unwrap()["disabled"], json!([]));
    write_package(temp.path(), "my-rewind", json!({ "id": "my-rewind", "renderer": "renderer.js", "replaces": ["turn-rewind"] }));
    assert_eq!(manager.builtin_extension_state().unwrap()["replacedBy"]["turn-rewind"], "user:my-rewind");
}

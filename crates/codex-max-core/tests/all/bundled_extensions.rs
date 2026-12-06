//! 随 codex-max 发布的官方拓展包（来源 `bundled`）。
use codex_max_core::bundled_extensions::{USAGE_STATUSLINE_KEY, materialize};
use codex_max_core::user_scripts::UserScriptManager;
use serde_json::{Value, json};

fn manager(root: &std::path::Path) -> UserScriptManager {
    UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"))
        .with_bundled_dir(root.join("bundled"))
}

fn script(manager: &UserScriptManager, key: &str) -> Value {
    manager.inventory().unwrap()["scripts"].as_array().unwrap().iter().find(|item| item["key"] == key).cloned().unwrap()
}

#[test]
fn usage_statusline_package_is_a_valid_extension() {
    let temp = tempfile::tempdir().unwrap();
    materialize(&temp.path().join("bundled")).unwrap();
    let manager = manager(temp.path());
    let package = script(&manager, USAGE_STATUSLINE_KEY);
    assert_eq!(package["error"], "", "{package}");
    assert_eq!(package["source"], "bundled");
    assert_eq!(package["kind"], "package");
    assert_eq!(package["package"]["id"], "usage-statusline");
}

#[test]
fn materialize_is_idempotent_and_restores_edited_files() {
    let temp = tempfile::tempdir().unwrap();
    let directory = temp.path().join("bundled");
    materialize(&directory).unwrap();
    let main = directory.join("usage-statusline").join("main.js");
    let original = std::fs::read(&main).unwrap();
    let modified = std::fs::metadata(&main).unwrap().modified().unwrap();
    materialize(&directory).unwrap();
    assert_eq!(std::fs::metadata(&main).unwrap().modified().unwrap(), modified, "内容没变不重写");
    std::fs::write(&main, "// 被改坏了").unwrap();
    materialize(&directory).unwrap();
    assert_eq!(std::fs::read(&main).unwrap(), original);
}

#[test]
fn bundled_packages_cannot_be_deleted() {
    let temp = tempfile::tempdir().unwrap();
    materialize(&temp.path().join("bundled")).unwrap();
    let manager = manager(temp.path());
    assert!(manager.delete_user_script(USAGE_STATUSLINE_KEY).is_err());
    assert!(temp.path().join("bundled/usage-statusline/codexpp.json").exists());
}

#[tokio::test]
async fn settings_pages_cannot_call_extension_data_routes() {
    let temp = tempfile::tempdir().unwrap();
    materialize(&temp.path().join("bundled")).unwrap();
    let manager = manager(temp.path());
    for route in ["/thread-usage-live", "/settings/set", "/user-scripts/set-config"] {
        let error = manager
            .extension_page_route(USAGE_STATUSLINE_KEY, route, &json!({}))
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("不能调用路由"), "{route}: {error}");
    }
}

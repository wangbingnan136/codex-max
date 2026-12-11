//! 内置拓展相关测试：文件字段校验、用量状态栏官方拓展包。
use codex_max_core::bundled_extensions::materialize;
use codex_max_core::settings::BackendSettings;
use codex_max_core::user_scripts::UserScriptManager;
use serde_json::{Value, json};

fn manager(root: &std::path::Path) -> UserScriptManager {
    UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"))
        .with_bundled_dir(root.join("bundled"))
}

fn script(manager: &UserScriptManager, key: &str) -> Value {
    manager.inventory().unwrap()["scripts"].as_array().unwrap().iter().find(|item| item["key"] == key).cloned().unwrap()
}

fn ready(root: &std::path::Path) -> UserScriptManager {
    materialize(&root.join("bundled")).unwrap();
    manager(root)
}





#[test]
fn file_format_is_only_accepted_on_string_fields() {
    let temp = tempfile::tempdir().unwrap();
    let manager = ready(temp.path());
    let write = |id: &str, config: Value| {
        let dir = temp.path().join("user").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = json!({ "id": id, "renderer": ["main.js"], "engines": { "codexpp": 1 }, "config": config });
        std::fs::write(dir.join("codexpp.json"), manifest.to_string()).unwrap();
        std::fs::write(dir.join("main.js"), "").unwrap();
    };
    write("ok-file", json!({ "path": { "type": "string", "format": "file", "extensions": ["txt"] } }));
    write("bad-kind", json!({ "count": { "type": "number", "format": "file" } }));
    write("bad-format", json!({ "path": { "type": "string", "format": "folder" } }));
    write("bad-extension", json!({ "path": { "type": "string", "format": "file", "extensions": [".png"] } }));
    write("orphan-extensions", json!({ "path": { "type": "string", "extensions": ["png"] } }));
    assert_eq!(script(&manager, "user:ok-file")["error"], "");
    for id in ["bad-kind", "bad-format", "bad-extension", "orphan-extensions"] {
        let error = script(&manager, &format!("user:{id}"))["error"].as_str().unwrap().to_string();
        assert!(error.contains("format") || error.contains("extensions"), "{id}: {error}");
    }
}











// ---- 用量状态栏：也从内置拓展改成了官方拓展包 ----

use codex_max_core::bundled_extensions::{
    COLOR_THEMES_KEY, MEMORY_GUARD_KEY, RELAY_FAST_KEY, REPLY_SUGGESTIONS_KEY, USAGE_STATUSLINE_KEY,
    relay_fast_files, usage_statusline_files,
};

#[test]
fn status_bar_packages_are_valid_and_only_use_public_interfaces() {
    let temp = tempfile::tempdir().unwrap();
    let manager = ready(temp.path());
    let api = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../assets/inject/renderer-inject/91-extension-api.js")).unwrap();
    let (key, id, route) = (USAGE_STATUSLINE_KEY, "usage-statusline", "/thread-usage-live");
    let item = script(&manager, key);
    assert_eq!(item["error"], "", "{item}");
    assert_eq!(item["source"], "bundled");
    assert_eq!(item["package"]["id"], id);
    let routes = item["package"]["routes"].as_array().unwrap();
    assert!(routes.iter().any(|item| item == route), "{id} 要在清单里声明 {route}");
    // 声明的路由都在拓展路由白名单里。
    for route in routes {
        assert!(api.contains(&format!("\"{}\"", route.as_str().unwrap())), "{route} 不在拓展路由白名单里");
    }
    for (path, content) in usage_statusline_files().into_iter().chain(relay_fast_files()) {
        if !path.ends_with(".js") {
            continue;
        }
        let source = String::from_utf8(content).unwrap();
        for private in [
            "postJson(",
            "codexPlusSettings(",
            "codexPlusBackendSettings",
            "__codexPlusBuiltinInactive",
            "registerCodexPlusExtensionSelector",
            "sendCodexPlusDiagnostic",
            "recordCodexPlusBridgeFailure",
            "currentSessionRef",
            "visibleElement(",
            "runScanStep",
            "__codexSessionDeleteBridge",
            "__CODEX_PLUS_",
        ] {
            assert!(!source.contains(private), "{path} 还在用 {private}");
        }
    }
    // 不再是内置拓展：设置清单与内置拓展目录里都没有它。
    assert!(codex_max_core::settings_catalog::builtin_extension_def("usage-statusline").is_none(), "usage-statusline 还在内置拓展目录里");
}

#[test]
fn old_status_bar_switches_migrate_once() {
    // 默认是开的：老用户升级后照旧显示。
    let temp = tempfile::tempdir().unwrap();
    let manager = ready(temp.path());
    manager.migrate_bundled_builtins(&BackendSettings::default()).unwrap();
    assert_eq!(script(&manager, USAGE_STATUSLINE_KEY)["enabled"], true);

    // 原来关掉的：迁移成停用；迁移过之后改旧字段不再影响。
    let other = tempfile::tempdir().unwrap();
    let manager = ready(other.path());
    let off = BackendSettings {
        codex_app_usage_status_line: false,
        ..BackendSettings::default()
    };
    manager.migrate_bundled_builtins(&off).unwrap();
    assert_eq!(script(&manager, USAGE_STATUSLINE_KEY)["enabled"], false);
    manager.migrate_bundled_builtins(&BackendSettings::default()).unwrap();
    assert_eq!(script(&manager, USAGE_STATUSLINE_KEY)["enabled"], false, "迁移只做一次");
    // 停用时不声明路由，codex-max 不替它干活。
    assert!(!manager.route_declared("/thread-usage-live"));
    manager.set_script_enabled(USAGE_STATUSLINE_KEY, true).unwrap();
    assert!(manager.route_declared("/thread-usage-live"));
}

#[test]
fn replacing_a_retired_builtin_id_makes_the_bundled_package_yield() {
    let temp = tempfile::tempdir().unwrap();
    let manager = ready(temp.path());
    manager.migrate_bundled_builtins(&BackendSettings::default()).unwrap();
    // 之前按文档写的 replaces: ["usage-statusline"] 仍然合法。
    let dir = temp.path().join("user").join("my-bar");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join("codexpp.json"),
        json!({ "id": "my-bar", "renderer": "main.js", "replaces": ["usage-statusline"] }).to_string(),
    )
    .unwrap();
    std::fs::write(dir.join("main.js"), "").unwrap();

    let mine = script(&manager, "user:my-bar");
    assert_eq!(mine["error"], "", "{mine}");
    assert_eq!(mine["package"]["replaces"], json!(["usage-statusline"]));
    let bundled = script(&manager, USAGE_STATUSLINE_KEY);
    assert_eq!(bundled["enabled"], false, "顶替它的拓展启用时官方拓展包让位");
    assert_eq!(bundled["status"], "disabled");
    assert_eq!(bundled["replacedBy"], "user:my-bar");

    // 顶替它的拓展停用后，官方拓展包回来。
    manager.set_script_enabled("user:my-bar", false).unwrap();
    let bundled = script(&manager, USAGE_STATUSLINE_KEY);
    assert_eq!(bundled["enabled"], true);
    assert!(bundled["replacedBy"].is_null());
}

#[test]
fn new_bundled_packages_are_valid_and_enabled_once_by_default() {
    let temp = tempfile::tempdir().unwrap();
    let manager = ready(temp.path());
    for key in [MEMORY_GUARD_KEY, REPLY_SUGGESTIONS_KEY, COLOR_THEMES_KEY, RELAY_FAST_KEY] {
        let item = script(&manager, key);
        assert_eq!(item["error"], "", "{item}");
        assert_eq!(item["source"], "bundled");
    }

    manager.migrate_bundled_builtins(&BackendSettings::default()).unwrap();
    for key in [MEMORY_GUARD_KEY, REPLY_SUGGESTIONS_KEY, COLOR_THEMES_KEY] {
        assert_eq!(script(&manager, key)["enabled"], true, "{key}");
    }
    // 闪电加速改文件、走更贵的档位，默认关；用户打开后迁移不会再把它关掉。
    assert_eq!(script(&manager, RELAY_FAST_KEY)["enabled"], false);
    manager.set_script_enabled(RELAY_FAST_KEY, true).unwrap();
    manager.migrate_bundled_builtins(&BackendSettings::default()).unwrap();
    assert_eq!(script(&manager, RELAY_FAST_KEY)["enabled"], true);

    // 迁移只做一次：用户手动停用后，下一次启动不会被改回来。
    manager.set_script_enabled(COLOR_THEMES_KEY, false).unwrap();
    manager.migrate_bundled_builtins(&BackendSettings::default()).unwrap();
    assert_eq!(script(&manager, COLOR_THEMES_KEY)["enabled"], false);
}

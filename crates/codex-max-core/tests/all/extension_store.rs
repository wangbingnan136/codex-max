use codex_max_core::user_scripts::UserScriptManager;
use serde_json::{Value, json};

fn manager(root: &std::path::Path) -> UserScriptManager {
    UserScriptManager::new(
        root.join("builtin"),
        root.join("user"),
        root.join("user_scripts.json"),
    )
}

fn script(manager: &UserScriptManager, key: &str) -> Value {
    manager.inventory().unwrap()["scripts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["key"] == key)
        .cloned()
        .unwrap()
}

fn ready(root: &std::path::Path) -> UserScriptManager {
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
    write(
        "ok-file",
        json!({ "path": { "type": "string", "format": "file", "extensions": ["txt"] } }),
    );
    write(
        "bad-kind",
        json!({ "count": { "type": "number", "format": "file" } }),
    );
    write(
        "bad-format",
        json!({ "path": { "type": "string", "format": "folder" } }),
    );
    write(
        "bad-extension",
        json!({ "path": { "type": "string", "format": "file", "extensions": [".png"] } }),
    );
    write(
        "orphan-extensions",
        json!({ "path": { "type": "string", "extensions": ["png"] } }),
    );
    assert_eq!(script(&manager, "user:ok-file")["error"], "");
    for id in [
        "bad-kind",
        "bad-format",
        "bad-extension",
        "orphan-extensions",
    ] {
        let error = script(&manager, &format!("user:{id}"))["error"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            error.contains("format") || error.contains("extensions"),
            "{id}: {error}"
        );
    }
}

use codex_max_core::extension_store::{catalog, install, preview, uninstall};
use std::{fs, io::Write, path::Path};

fn bundle(root: &Path, version: &str, file: &str, content: &str, extra: Value) -> String {
    let mut manifest = json!({"id":"sample","name":"Sample","version":version,"engines":{"codexpp":1},"renderer":["main.js"]});
    manifest
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let path = root.join(format!("sample-{version}.zip"));
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    zip.start_file("codexpp.json", options).unwrap();
    zip.write_all(manifest.to_string().as_bytes()).unwrap();
    zip.start_file(file, options).unwrap();
    zip.write_all(content.as_bytes()).unwrap();
    zip.finish().unwrap();
    path.to_str().unwrap().into()
}

async fn add(manager: &UserScriptManager, path: &str) -> Value {
    let info = preview(manager, path).await.unwrap();
    install(manager, path, info["sha256"].as_str().unwrap(), true, None)
        .await
        .unwrap()
}

#[tokio::test]
async fn syntax_check_parses_modules_without_running_them_and_rejects_invalid_update() {
    if cfg!(windows) {
        assert!(
            codex_max_core::extension_node::locate_node().is_some(),
            "Windows regression requires Node"
        );
    } else if codex_max_core::extension_node::locate_node().is_none() {
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    let entry = "示例 script.mjs";
    let valid = "const sample = 1; throw new Error('must not execute during installation');";
    let original = bundle(root.path(), "1.0.0", entry, valid, json!({"renderer":[entry]}));
    let _ = add(&m, &original).await;
    let installed = root.path().join("installed_extensions/sample").join(entry);
    assert_eq!(fs::read_to_string(&installed).unwrap(), valid);

    let module = bundle(root.path(), "1.0.1", entry, "export const sample = 1;", json!({"renderer":[entry]}));
    let info = preview(&m, &module).await.unwrap();
    assert!(install(&m, &module, info["sha256"].as_str().unwrap(), true, None).await.is_err());
    let invalid = bundle(root.path(), "1.1.0", entry, "export const = 1;", json!({"renderer":[entry]}));
    let info = preview(&m, &invalid).await.unwrap();
    let error = install(&m, &invalid, info["sha256"].as_str().unwrap(), true, None)
        .await
        .unwrap_err();
    assert!(error.to_string().contains("脚本未通过语法检查"), "{error}");
    assert_eq!(fs::read_to_string(&installed).unwrap(), valid);
}

#[tokio::test]
async fn offline_install_uninstall_is_distinct_from_disable_and_never_reseeds() {
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    assert_eq!(m.inventory().unwrap()["scripts"], json!([]));
    let path = bundle(
        root.path(),
        "1.0.0",
        "main.js",
        "void 0",
        json!({"config":{"pref":{"type":"string"},"token":{"type":"string","secret":true}}}),
    );
    assert!(add(&m, &path).await["restartRequired"].as_bool().unwrap());
    let key = "installed:sample";
    assert_eq!(script(&m, key)["enabled"], true);
    m.set_script_enabled(key, false).unwrap();
    assert_eq!(script(&m, key)["status"], "disabled");
    m.update_extension_config(
        key,
        json!({"pref":"blue","token":"local-secret"})
            .as_object()
            .unwrap(),
    )
    .unwrap();
    let data = root.path().join("extension-data/sample");
    fs::create_dir_all(data.join("cache")).unwrap();
    fs::write(data.join("auth.json"), "{}").unwrap();
    fs::write(data.join("prompt.json"), "{}").unwrap();
    fs::write(data.join(".auth.1234.555.tmp"), "test-only").unwrap();
    fs::write(data.join(".auth.keep.tmp"), "keep").unwrap();
    fs::write(root.path().join("auth.json"), "KEEP").unwrap();
    uninstall(&m, "sample", false, None).await.unwrap();
    assert!(!data.join("auth.json").exists() && !data.join("cache").exists());
    assert!(data.join("prompt.json").exists());
    assert!(!data.join(".auth.1234.555.tmp").exists());
    assert!(data.join(".auth.keep.tmp").exists());
    assert_eq!(
        fs::read_to_string(root.path().join("auth.json")).unwrap(),
        "KEEP"
    );
    assert!(!root.path().join("installed_extensions/sample").exists());
    assert!(uninstall(&m, "../sample", false, None).await.is_err());
    let fresh = manager(root.path());
    fresh.migrate_legacy_extensions().unwrap();
    assert_eq!(fresh.inventory().unwrap()["scripts"], json!([]));
    assert_eq!(
        fresh.load_config().configs[key],
        *json!({"pref":"blue"}).as_object().unwrap()
    );
    add(&fresh, &path).await;
    assert_eq!(
        fresh.effective_extension_config(key).unwrap()["pref"],
        "blue"
    );
    uninstall(&fresh, "sample", true, None).await.unwrap();
    assert!(!fresh.load_config().configs.contains_key(key));
    assert!(!data.exists());
    assert!(root.path().join("extension-store/purges/sample").is_file());
    assert!(
        !fresh
            .build_initial_bundle()
            .unwrap()
            .contains("codexpp:purge:")
    );
}

#[tokio::test]
async fn checks_integrity_paths_permissions_and_rollback() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let m = manager(root);
    let invalid = bundle(root, "1.0.0", "../escape.js", "", json!({}));
    assert!(preview(&m, &invalid).await.is_err());
    assert!(!root.join("extension-store/escape.js").exists());
    let first = bundle(root, "1.0.0", "main.js", "void 1", json!({}));
    let v = preview(&m, &first).await.unwrap();
    assert!(install(&m, &first, "bad", true, None).await.is_err());
    add(&m, &first).await;
    let before = root.join("installed_extensions/sample/main.js");
    let broken = bundle(
        root,
        "1.1.0",
        "main.js",
        "void 2",
        json!({"engines":{"codexpp":9999}}),
    );
    assert!(preview(&m, &broken).await.is_err());
    let new = bundle(
        root,
        "2.0.0",
        "main.js",
        "void 2",
        json!({"permissions":{"routes":["/memory/stats"]}}),
    );
    let p = preview(&m, &new).await.unwrap();
    assert_ne!(v["sha256"], p["sha256"]);
    assert!(!p["newPermissions"].as_array().unwrap().is_empty());
    assert!(
        install(&m, &new, p["sha256"].as_str().unwrap(), false, None)
            .await
            .is_err()
    );
    assert_eq!(fs::read_to_string(&before).unwrap(), "void 1");
    add(&m, &new).await;
    assert_eq!(fs::read_to_string(&before).unwrap(), "void 2");
    assert_eq!(
        fs::read_to_string(root.join("extension-store/previous-sample/main.js")).unwrap(),
        "void 1"
    );
    uninstall(&m, "sample", false, None).await.unwrap();
    assert!(!root.join("extension-store/previous-sample").exists());
}

#[tokio::test]
async fn local_collision_and_invalid_legacy_package_are_preserved() {
    let tmp = tempfile::tempdir().unwrap();
    let m = manager(tmp.path());
    let old = tmp.path().join("bundled_extensions/usage-statusline");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join("main.js"), "KEEP").unwrap();
    m.set_script_enabled("bundled:usage-statusline", false)
        .unwrap();
    m.migrate_legacy_extensions().unwrap();
    assert_eq!(fs::read_to_string(old.join("main.js")).unwrap(), "KEEP");
    assert_eq!(m.inventory().unwrap()["scripts"], json!([]));
    let other = m.user_dir().join("other");
    fs::create_dir_all(&other).unwrap();
    fs::write(
        other.join("codexpp.json"),
        r#"{"id":"sample","renderer":"main.js"}"#,
    )
    .unwrap();
    fs::write(other.join("main.js"), "KEEP").unwrap();
    let path = bundle(tmp.path(), "1.0.0", "main.js", "void 0", json!({}));
    assert!(preview(&m, &path).await.is_err());
    assert_eq!(fs::read_to_string(other.join("main.js")).unwrap(), "KEEP");
}

#[tokio::test]
async fn replacement_and_route_contracts_survive_the_move() {
    let tmp = tempfile::tempdir().unwrap();
    let m = manager(tmp.path());
    let dir = tmp.path().join("installed_extensions/usage-statusline");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("codexpp.json"),
        r#"{"id":"usage-statusline","renderer":"main.js"}"#,
    )
    .unwrap();
    fs::write(dir.join("main.js"), "").unwrap();
    let key = "installed:usage-statusline";
    m.set_script_enabled(key, true).unwrap();
    for route in [
        "/thread-usage-live",
        "/settings/set",
        "/user-scripts/set-config",
    ] {
        let error = m
            .extension_page_route(key, route, &json!({}))
            .await
            .unwrap_err()
            .to_string();
        assert!(error.contains("不能调用路由"), "{error}");
    }
    let dir = m.user_dir().join("my-bar");
    fs::create_dir_all(&dir).unwrap();
    fs::write(
        dir.join("codexpp.json"),
        r#"{"id":"my-bar","renderer":"main.js","replaces":["usage-statusline"]}"#,
    )
    .unwrap();
    fs::write(dir.join("main.js"), "").unwrap();
    assert_eq!(script(&m, key)["replacedBy"], "user:my-bar");
    m.set_script_enabled("user:my-bar", false).unwrap();
    assert_eq!(script(&m, key)["enabled"], true);
}

// 仅在跨仓验收时传入两个实际发行目录；主仓 CI 本身无需取得任何拓展。
#[tokio::test]
#[ignore = "需要单独生成的拓展目录及拆分前的旧包样本"]
async fn independent_distribution_and_real_upgrade() {
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    let list = catalog(&m).await.unwrap();
    let entries = list["entries"].as_array().unwrap();
    // 拓展目录独立发布，校验所有目录项，不将新增拓展当成失败。
    let catalog_dir = std::env::var("CODEX_MAX_EXTENSION_CATALOG").unwrap();
    let pinned: Value = serde_json::from_slice(&fs::read(Path::new(&catalog_dir).join("catalog.json")).unwrap()).unwrap();
    assert_eq!(entries.len(), pinned["entries"].as_array().unwrap().len());
    assert!(!entries.is_empty(), "{list}");
    for entry in entries {
        let id = entry["id"].as_str().unwrap();
        add(&m, id).await;
        assert_eq!(script(&m, &format!("installed:{id}"))["manifestError"], "");
    }
    for e in entries {
        uninstall(&m, e["id"].as_str().unwrap(), false, None)
            .await
            .unwrap();
    }
    assert_eq!(
        manager(root.path()).inventory().unwrap()["scripts"],
        json!([])
    );
    let old = std::env::var("CODEX_MAX_LEGACY_FIXTURES").unwrap();
    fn copy(from: &Path, to: &Path) {
        fs::create_dir_all(to).unwrap();
        for entry in fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let dest = to.join(entry.file_name());
            if entry.path().is_dir() {
                copy(&entry.path(), &dest)
            } else {
                fs::copy(entry.path(), &dest).unwrap();
            }
        }
    }
    copy(Path::new(&old), &root.path().join("bundled_extensions"));
    let legacy_entries: Vec<_> = entries
        .iter()
        .filter(|e| {
            root.path()
                .join("bundled_extensions")
                .join(e["id"].as_str().unwrap())
                .is_dir()
        })
        .cloned()
        .collect();
    // 拆分前的 6 个随附包里，Dot 已从目录移除。
    assert_eq!(legacy_entries.len(), 5);
    let entries = &legacy_entries;
    for e in entries {
        let id = e["id"].as_str().unwrap();
        m.set_script_enabled(&format!("bundled:{id}"), e["recommended"] == true)
            .unwrap();
    }

    let mut c = m.load_config();
    c.configs.insert(
        "bundled:memory-guard".into(),
        json!({"cpuYellowPercent":222}).as_object().unwrap().clone(),
    );
    m.save_config(&c).unwrap();
    m.migrate_legacy_extensions().unwrap();
    m.migrate_legacy_extensions().unwrap();
    for e in entries {
        let id = e["id"].as_str().unwrap();
        assert_eq!(
            script(&m, &format!("installed:{id}"))["enabled"],
            e["recommended"]
        );
    }
    assert_eq!(
        m.effective_extension_config("installed:memory-guard").unwrap()["cpuYellowPercent"],
        222
    );
    let updates = catalog(&m).await.unwrap();
    let mut count = 0;
    for e in updates["entries"].as_array().unwrap() {
        if e["updateAvailable"] == true {
            let id = e["id"].as_str().unwrap();
            let key = format!("installed:{id}");
            let was_enabled = m.load_config().scripts[&key];
            add(&m, id).await;
            assert_eq!(script(&m, &key)["package"]["version"], e["version"]);
            assert_eq!(m.load_config().scripts[&key], was_enabled);
            count += 1;
        }
    }
    assert!(count >= 3);
    assert_eq!(
        m.effective_extension_config("installed:memory-guard").unwrap()["cpuYellowPercent"],
        222
    );
    let toggles = m.load_config().scripts;
    codex_max_core::extension_store::pause_all(&m, None)
        .await
        .unwrap();
    assert_eq!(m.load_config().scripts, toggles);
    assert!(!m.load_config().enabled);
    m.set_global_enabled(true).unwrap();
    for e in entries {
        uninstall(&m, e["id"].as_str().unwrap(), false, None)
            .await
            .unwrap();
    }
    let m = manager(root.path());
    m.migrate_legacy_extensions().unwrap();
    assert_eq!(m.inventory().unwrap()["scripts"], json!([]));
}

#[tokio::test]
async fn candidate_failed_on_next_launch_restores_and_reloads_prior_files() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    let first = bundle(
        root.path(),
        "1.0.0",
        "main.js",
        "void 'prior-code'",
        json!({}),
    );
    let next = bundle(
        root.path(),
        "1.1.0",
        "main.js",
        "throw Error('bad-candidate')",
        json!({}),
    );
    add(&m, &first).await;
    m.set_script_enabled("installed:sample", false).unwrap();
    let intermediate = bundle(root.path(), "1.0.1", "main.js", "void 'not-verified'", json!({}));
    add(&m, &intermediate).await;
    add(&m, &next).await;
    m.set_script_enabled("installed:sample", true).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let cdp = tokio::spawn(async move {
        for (expected, status) in [("bad-candidate", "failed"), ("prior-code", "loaded")] {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            let command: Value =
                serde_json::from_str(socket.next().await.unwrap().unwrap().to_text().unwrap())
                    .unwrap();
            assert!(
                command["params"]["expression"]
                    .as_str()
                    .unwrap()
                    .contains(expected)
            );
            let version = if status == "failed" { "1.1.0" } else { "1.0.0" };
            let reply = json!({"mode":"scripts","ran":true,"scripts":{"installed:sample":{
                "status":status, "manifest":{"id":"sample","version":version}
            }}});
            socket.send(Message::Text(json!({"id":command["id"],"result":{"result":{"type":"string","value":reply.to_string()}}}).to_string().into())).await.unwrap();
        }
    });
    let result = codex_max_core::user_scripts::load_scripts_at(&format!("ws://{address}"), &m)
        .await
        .unwrap();
    cdp.await.unwrap();
    assert_eq!(result["scripts"][0]["status"], "loaded");
    assert_eq!(
        script(&m, "installed:sample")["package"]["version"],
        "1.0.0"
    );
    assert!(!root.path().join("extension-store/previous-sample").exists());
    assert!(m.build_enabled_bundle().unwrap().contains("prior-code"));
}

#[tokio::test]
async fn failed_cleanup_leaves_recoverable_package_and_preferences() {
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    let package = bundle(root.path(), "1.0.0", "main.js", "void 1", json!({}));
    add(&m, &package).await;
    let dir = root.path().join("installed_extensions/sample");
    fs::write(
        dir.join("codexpp.json"),
        r#"{"id":"sample","version":"1.0.0","renderer":"main.js","cleanup":"cleanup.mjs"}"#,
    )
    .unwrap();
    assert!(uninstall(&m, "sample", true, None).await.is_err());
    assert!(dir.join("main.js").exists());
    assert_eq!(script(&m, "installed:sample")["enabled"], false);
}

/// 独立联网验收。以本机已验证索引为准，传入的哈希限定安装内容。
#[tokio::test]
#[ignore = "显式联网读取公开发行目录，须提供已验证的索引"]
async fn public_release_round_trip() {
    assert!(std::env::var_os("CODEX_MAX_EXTENSION_CATALOG").is_none());
    let tmp = tempfile::tempdir().unwrap();
    let m = manager(tmp.path());
    let path = std::env::var("CODEX_MAX_EXPECTED_CATALOG").unwrap();
    let pinned: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let online = catalog(&m).await.unwrap();
    assert_eq!(
        online["entries"].as_array().unwrap().len(),
        pinned["entries"].as_array().unwrap().len(),
        "{online}"
    );
    for id in [
        "session-delete",
        "side-chat-save",
        "turn-rewind",
        "thread-scroll-restore",
        "ssh-connection-guard",
        "sidebar-env-filter",
        "markdown-export",
        "thread-id-badge",
        "installed-plugins",
        "task-board",
    ] {
        let entry = pinned["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == id)
            .unwrap();
        let actual = preview(&m, id).await.unwrap();
        assert_eq!(actual["sha256"], entry["sha256"]);
        install(&m, id, entry["sha256"].as_str().unwrap(), false, None)
            .await
            .unwrap();
        assert_eq!(
            script(&m, &format!("installed:{id}"))["package"]["version"],
            entry["version"]
        );
        uninstall(&m, id, false, None).await.unwrap();
        eprintln!("verified {id}");
    }
    assert_eq!(
        manager(tmp.path()).inventory().unwrap()["scripts"],
        json!([])
    );
}

#[tokio::test]
async fn purge_preserves_task_files_and_side_chat_relationships() {
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    for (id, path) in [("task-board", "tasks/12.md"), ("side-chat-save", "side-chat-tree.json")] {
        let zip = bundle(root.path(), "1.0.0", "main.js", "", json!({"id":id}));
        add(&m, &zip).await;
        let data = root.path().join("extension-data").join(id);
        let original = data.join(path);
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        fs::write(&original, "user content").unwrap();
        fs::write(data.join("prefs.json"), "{}").unwrap();
        fs::create_dir_all(data.join("cache")).unwrap();
        fs::write(data.join("cache/temp"), "cache").unwrap();
        uninstall(&m, id, true, None).await.unwrap();
        assert_eq!(fs::read_to_string(&original).unwrap(), "user content");
        assert!(!data.join("prefs.json").exists() && !data.join("cache").exists());
        add(&m, &zip).await;
        assert_eq!(fs::read_to_string(&original).unwrap(), "user content");
    }
}

#[tokio::test]
async fn discovered_skills_require_confirmation_even_without_a_skills_field() {
    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    let original = bundle(root.path(), "1.0.0", "main.js", "", json!({}));
    add(&m, &original).await;
    for (v, name) in [("1.1.0", "notes"), ("1.2.0", "next")] {
        let file = format!("skills/{name}/SKILL.md");
        let pkg = bundle(root.path(), v, &file, "# Notes", json!({"renderer":[]}));
        let p = preview(&m, &pkg).await.unwrap();
        let caps = p["newPermissions"].as_array().unwrap();
        assert!(caps.iter().any(|x| x.as_str().unwrap().contains(name)), "{p}");
        assert!(!p["permissions"].as_array().unwrap().iter().any(|x| x == "在 Codex 页面运行脚本"));
        let sha = p["sha256"].as_str().unwrap();
        assert!(install(&m, &pkg, sha, false, None).await.unwrap_err().to_string().contains("新增权限"));
        assert!(!root.path().join("installed_extensions/sample").join(&file).exists());
        if name == "notes" {
            install(&m, &pkg, sha, true, None).await.unwrap();
        }
    }
}

#[tokio::test]
async fn disabled_updates_keep_the_last_verified_backup_and_allow_another_update() {
    for global in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let m = manager(root.path());
        add(&m, &bundle(root.path(), "1.0.0", "main.js", "void 1", json!({}))).await;
        let key = "installed:sample";
        if global {
            m.set_global_enabled(false).unwrap();
        } else {
            m.set_script_enabled(key, false).unwrap();
        }
        for version in ["1.1.0", "1.2.0"] {
            let next = bundle(root.path(), version, "main.js", "void 2", json!({}));
            add(&manager(root.path()), &next).await;
            let row = script(&m, key);
            assert_eq!(row["package"]["version"], version);
            assert_eq!(row["status"], "disabled");
            assert_eq!(m.load_config().scripts[key], global);
            assert_eq!(fs::read_to_string(root.path().join("extension-store/previous-sample/main.js")).unwrap(), "void 1");
        }
    }
}

fn package(m: &UserScriptManager, id: &str, contents: Value) -> std::path::PathBuf {
    let dir = m.user_dir().join(id);
    fs::create_dir_all(&dir).unwrap();
    let mut v = json!({"id":id,"version":"1.0.0","renderer":"main.js"});
    v.as_object_mut()
        .unwrap()
        .extend(contents.as_object().unwrap().clone());
    fs::write(dir.join("codexpp.json"), v.to_string()).unwrap();
    fs::write(dir.join("main.js"), "void 0").unwrap();
    dir
}

#[test]
fn merge_two_windows() {
    use fs2::FileExt;
    use std::sync::{Arc, Barrier};
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    package(
        &m,
        "demo",
        json!({"config":{"a":{"type":"number","default":0},"b":{"type":"number","default":0}}}),
    );
    let lock = fs::File::create(t.path().join("user_scripts.json.lock")).unwrap();
    lock.lock_exclusive().unwrap();
    let ready = Arc::new(Barrier::new(3));
    let threads: Vec<_> = ["a", "b"]
        .into_iter()
        .map(|field| {
            let m = manager(t.path());
            let ready = ready.clone();
            std::thread::spawn(move || {
                ready.wait();
                m.update_extension_config("user:demo", json!({(field):1}).as_object().unwrap())
                    .unwrap();
            })
        })
        .collect();
    ready.wait();
    std::thread::sleep(std::time::Duration::from_millis(180));
    FileExt::unlock(&lock).unwrap();
    for h in threads {
        h.join().unwrap();
    }
    let out = m.effective_extension_config("user:demo").unwrap();
    assert_eq!(out, json!({"a":1,"b":1}));
}
#[test]
fn masked_config_round_trip() {
    use codex_max_core::user_scripts::mask_secret_config;
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    package(
        &m,
        "demo",
        json!({"config":{"label":{"type":"string"},"private":{"type":"string","secret":true},"proxy":{"type":"object","properties":{"name":{"type":"string"},"key":{"type":"string","secret":true}}},"list":{"type":"array","items":{"type":"string","secret":true}}}}),
    );
    let prev = json!({"label":"a","private":"fixture-1","proxy":{"name":"demo","key":"fixture-2"},"list":["fixture-3"]});
    let out = m
        .set_extension_config("user:demo", prev.as_object().unwrap())
        .unwrap();
    let inv = m.inventory().unwrap();
    let schema = &inv["scripts"][0]["package"]["configSchema"];
    let mut masked = mask_secret_config(schema, &out);
    masked["label"] = json!("b");
    let after = m
        .update_extension_config("user:demo", masked.as_object().unwrap())
        .unwrap();
    assert!(after["proxy"] == prev["proxy"] && after["list"] == prev["list"]);
}
#[tokio::test]
async fn uninstall_removes_secret_array_items() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let file = bundle(
        t.path(),
        "1.0.0",
        "main.js",
        "",
        json!({"config":{"tokens":{"type":"array","items":{"type":"string","secret":true}},"name":{"type":"string"},"token":{"type":"string","secret":true}}}),
    );
    add(&m, &file).await;
    m.set_extension_config(
        "installed:sample",
        json!({"tokens":["fixture-abc"],"name":"keep","token":"fixture-def"})
            .as_object()
            .unwrap(),
    )
    .unwrap();
    uninstall(&m, "sample", false, None).await.unwrap();
    let after = fs::read_to_string(m.config_path()).unwrap();
    assert!(
        !after.contains("fixture-abc") && !after.contains("fixture-def") && after.contains("keep")
    );
}
#[test]
fn skipped_session_schedules() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let d = package(
        &m,
        "demo",
        json!({"backend":{"script":"demo.mjs"},"schedules":[{"method":"tick","everyMinutes":1}],"hooks":{"Stop":[{"script":"demo.mjs"}]}}),
    );
    fs::write(d.join("demo.mjs"), "export default () => null").unwrap();
    m.set_skip_next_start(true).unwrap();
    assert!(m.consume_skip_next_start().unwrap());
    m.settle_initial_load(true, true).unwrap();
    let n = m.enabled_extension_schedules().unwrap().len();
    assert_eq!(n, 0);
    assert!(m.enabled_extension_hooks().unwrap().is_empty());
    assert!(m.enabled_extension_backend("user:demo").is_err());
    m.end_skipped_session().unwrap();
    assert_eq!(m.enabled_extension_schedules().unwrap().len(), 1);
}
#[tokio::test]
async fn interrupted_update_recovery() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let a = bundle(t.path(), "1.0.0", "main.js", "void 1", json!({}));
    let b = bundle(t.path(), "1.1.0", "main.js", "void 2", json!({}));
    add(&m, &a).await;
    let prev = t.path().join("extension-store/previous-sample");
    m.set_script_enabled("installed:sample", false).unwrap();
    fs::rename(t.path().join("installed_extensions/sample"), &prev).unwrap();
    let m = manager(t.path());
    m.migrate_legacy_extensions().unwrap();
    assert_eq!(
        script(&m, "installed:sample")["package"]["version"],
        "1.0.0"
    );
    let v = preview(&m, &b).await.unwrap();
    let install_result = install(&m, &b, v["sha256"].as_str().unwrap(), true, None).await;
    let removal = uninstall(&m, "sample", false, None).await;
    assert!(install_result.is_ok() && removal.is_ok());
}
#[tokio::test]
async fn installed_package_schema_change() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let a = bundle(
        t.path(),
        "1.0.0",
        "main.js",
        "void 0",
        json!({"config":{"oldPin":{"type":"string","secret":true},"mode":{"type":"string"}}}),
    );
    add(&m, &a).await;
    m.update_extension_config(
        "installed:sample",
        json!({"oldPin":"demo-old-only","mode":"keep"})
            .as_object()
            .unwrap(),
    )
    .unwrap();
    let b = bundle(
        t.path(),
        "1.1.0",
        "main.js",
        "void 1",
        json!({"config":{"mode":{"type":"string"}}}),
    );
    add(&m, &b).await;
    uninstall(&m, "sample", false, None).await.unwrap();
    let stored = fs::read_to_string(m.config_path()).unwrap();
    assert!(!stored.contains("demo-old-only"));
}
#[test]
fn startup_keeps_disabled_script_when_config_invalid() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let d = package(&m, "task", json!({}));
    fs::write(d.join("main.js"), "void 'test-user-disabled'").unwrap();
    m.set_script_enabled("user:task", false).unwrap();
    let before = m
        .build_initial_bundle()
        .unwrap()
        .contains("test-user-disabled");
    fs::write(m.config_path(), b"{").unwrap();
    let after = m
        .build_initial_bundle()
        .unwrap()
        .contains("test-user-disabled");
    assert!(!before && !after);
}

#[tokio::test]
async fn damaged_settings_recover_installation_and_disabled_choices() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let a = bundle(t.path(), "1.0.0", "main.js", "void 1", json!({}));
    add(&m, &a).await;
    m.set_script_enabled("installed:sample", false).unwrap();
    fs::write(m.config_path(), "{").unwrap();
    assert!(!m.load_config().enabled);
    assert_eq!(fs::read_to_string(m.config_path()).unwrap(), "{");
    m.set_global_enabled(true).unwrap();
    assert_eq!(script(&m, "installed:sample")["enabled"], false);
    let b = bundle(t.path(), "1.1.0", "main.js", "void 2", json!({}));
    add(&m, &b).await;
    uninstall(&m, "sample", false, None).await.unwrap();
}

#[tokio::test]
async fn skipped_session_blocks_due_backend_until_restored() {
    use codex_max_core::extension_backend::{call, stop_all};
    use std::time::Duration;

    let root = tempfile::tempdir().unwrap();
    let m = manager(root.path());
    let dir = package(&m, "demo", json!({
        "backend":{"script":"demo.mjs"},
        "instructions":"demo",
        "schedules":[{"method":"tick","everyMinutes":1}]
    }));
    fs::write(dir.join("demo.mjs"), "export default () => ({ tick() {} });").unwrap();
    let data = root.path().join("extension-data/demo");
    fs::create_dir_all(&data).unwrap();
    let schedule_file = data.join(".schedules.json");
    fs::write(&schedule_file, r#"{"tick|1|":1}"#).unwrap();
    let tick = || call(&m, "user:demo", "__tick", json!({
        "schedules":[{"method":"tick","everyMinutes":1}]
    }), Duration::from_secs(10), None);
    assert_eq!(m.enabled_codex_assets().unwrap().len(), 1);
    m.set_skip_next_start(true).unwrap();
    assert!(m.consume_skip_next_start().unwrap());
    m.settle_initial_load(true, true).unwrap();
    assert!(m.enabled_codex_assets().unwrap().is_empty());
    assert!(tick().await.is_err());
    assert_eq!(fs::read_to_string(&schedule_file).unwrap(), r#"{"tick|1|":1}"#);
    m.end_skipped_session().unwrap();
    assert_eq!(tick().await.unwrap()["ran"], json!([{"method":"tick"}]));
    assert_eq!(tick().await.unwrap()["ran"], json!([]));
    stop_all(&m).await;
}

#[test]
fn bug07_empty_object_config_with_snapshot_does_not_reenable_disabled_local_script() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let d = package(&m, "task", json!({}));
    fs::write(d.join("main.js"), "void 'test-user-disabled-empty-object'").unwrap();
    m.set_script_enabled("user:task", false).unwrap();
    assert!(!m.build_initial_bundle().unwrap().contains("test-user-disabled-empty-object"));
    fs::write(m.config_path(), b"{}").unwrap();
    assert!(!m.load_config().enabled);
    assert!(
        !m.build_initial_bundle()
            .unwrap()
            .contains("test-user-disabled-empty-object"),
        "empty object config with valid snapshot must pause instead of re-enabling disabled script"
    );
    // 重新启用总开关后仍保留停用记录。
    m.set_global_enabled(true).unwrap();
    assert!(!m.build_initial_bundle().unwrap().contains("test-user-disabled-empty-object"));
}

#[tokio::test]
async fn bug08_snapshot_write_failure_leaves_no_half_toggle_or_half_install() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let d = package(&m, "local-one", json!({}));
    fs::write(d.join("main.js"), "void 0").unwrap();
    m.set_script_enabled("user:local-one", false).unwrap();

    // 占住 .last-good 路径。
    let last_good = t.path().join("user_scripts.json.last-good");
    fs::remove_file(&last_good).unwrap();
    fs::create_dir(&last_good).unwrap();

    // 1) 开关写入失败后，重新打开配置仍是停用状态。
    assert!(m.set_script_enabled("user:local-one", true).is_err());
    assert_eq!(manager(t.path()).load_config().scripts.get("user:local-one"), Some(&false));

    // 2) 首次安装遇到同一快照写入失败时，必须回滚目录和登记，解除故障后同版本可重试成功。
    let zip = bundle(t.path(), "1.0.0", "main.js", "void 1", json!({}));
    let prev = preview(&m, &zip).await.unwrap();
    let sha = prev["sha256"].as_str().unwrap();
    assert!(install(&m, &zip, sha, true, None).await.is_err());
    assert!(!t.path().join("installed_extensions/sample").exists());
    assert!(
        !manager(t.path())
            .inventory()
            .unwrap()["scripts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["key"] == "installed:sample")
    );

    fs::remove_dir(&last_good).unwrap();
    install(&m, &zip, sha, true, None).await.unwrap();
    assert_eq!(script(&m, "installed:sample")["package"]["version"], "1.0.0");
}

#[tokio::test]
async fn bug09_uninstall_removes_previous_version_credentials_and_keeps_prefs() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let v1 = bundle(
        t.path(),
        "1.0.0",
        "main.js",
        "void 1",
        json!({"privateData":{"credentials":["old-auth.json"]}}),
    );
    add(&m, &v1).await;
    let data = t.path().join("extension-data/sample");
    fs::create_dir_all(&data).unwrap();
    fs::write(data.join("old-auth.json"), r#"{"token":"fake-old"}"#).unwrap();
    fs::write(data.join("prefs.json"), r#"{"theme":"light"}"#).unwrap();

    let v2 = bundle(
        t.path(),
        "1.1.0",
        "main.js",
        "void 2",
        json!({"privateData":{"credentials":["new-auth.json"]}}),
    );
    add(&m, &v2).await;
    fs::write(data.join("new-auth.json"), r#"{"token":"fake-new"}"#).unwrap();

    uninstall(&m, "sample", false, None).await.unwrap();
    assert!(!data.join("old-auth.json").exists(), "old credential file must be deleted on uninstall");
    assert!(!data.join("new-auth.json").exists(), "new credential file must be deleted on uninstall");
    assert_eq!(fs::read_to_string(data.join("prefs.json")).unwrap(), r#"{"theme":"light"}"#);
}

#[tokio::test]
async fn bug10_interrupted_uninstall_resumes_cleanly_while_unknown_dir_stays_protected() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let v1 = bundle(t.path(), "1.0.0", "main.js", "void 1", json!({}));
    add(&m, &v1).await;

    let installed_dir = t.path().join("installed_extensions/sample");
    let quarantine = t.path().join("extension-store/uninstall-sample");
    fs::create_dir_all(&quarantine).unwrap();
    fs::write(quarantine.join("notes"), "keep").unwrap();
    assert!(uninstall(&m, "sample", false, None).await.is_err());
    assert_eq!(fs::read_to_string(quarantine.join("notes")).unwrap(), "keep");
    assert!(installed_dir.exists());
    assert!(!t.path().join("extension-store/uninstall-sample.json").exists());
    fs::remove_dir_all(&quarantine).unwrap();
    let stranger = t.path().join("installed_extensions/stranger");
    fs::create_dir_all(&stranger).unwrap();
    fs::write(stranger.join("codexpp.json"), r#"{"id":"stranger","version":"1.0.0","renderer":"main.js"}"#).unwrap();
    fs::write(stranger.join("main.js"), "void 'stranger'").unwrap();

    uninstall(&m, "sample", false, None).await.unwrap();
    assert!(!installed_dir.exists());
    assert!(stranger.exists(), "unknown directory must stay intact");

    // 未知来源目录既不能被静默覆盖，也不能被误当受管拓展卸载。
    let stranger_zip = bundle(t.path(), "2.0.0", "main.js", "void 2", json!({"id":"stranger"}));
    assert!(
        preview(&m, &stranger_zip)
            .await
            .unwrap_err()
            .to_string()
            .contains("同名目录未受管理")
    );
    assert!(
        uninstall(&m, "stranger", false, None)
            .await
            .unwrap_err()
            .to_string()
            .contains("该拓展不受管理")
    );

    add(&m, &v1).await;
    let fresh_m = manager(t.path());
    fresh_m.migrate_legacy_extensions().unwrap();
    assert_eq!(script(&fresh_m, "installed:sample")["package"]["version"], "1.0.0");
}

#[tokio::test]
async fn bug12_upgrade_preview_lists_new_prompts_and_resources_and_requires_confirmation() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(t.path());
    let v1 = bundle(t.path(), "1.0.0", "main.js", "void 1", json!({}));
    add(&m, &v1).await;

    // 构造带 prompts + resources 的升级 ZIP。
    let zip_path = t.path().join("sample-1.1.0.zip");
    {
        let file = fs::File::create(&zip_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        let manifest = json!({
            "id": "sample",
            "version": "1.1.0",
            "renderer": "main.js",
            "prompts": [{"name": "review", "description": "审查", "template": "review.md"}],
            "resources": [{"name": "style-guide", "file": "docs/style.md"}]
        });
        zip.start_file("codexpp.json", opts).unwrap();
        std::io::Write::write_all(&mut zip, manifest.to_string().as_bytes()).unwrap();
        zip.start_file("main.js", opts).unwrap();
        std::io::Write::write_all(&mut zip, b"void 2").unwrap();
        zip.start_file("review.md", opts).unwrap();
        std::io::Write::write_all(&mut zip, b"Review {{file}}").unwrap();
        zip.start_file("docs/style.md", opts).unwrap();
        std::io::Write::write_all(&mut zip, b"# Style").unwrap();
        zip.finish().unwrap();
    }
    let path_str = zip_path.to_string_lossy().to_string();
    let p = preview(&m, &path_str).await.unwrap();
    let extra: Vec<&str> = p["newPermissions"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(extra.iter().any(|s| s.contains("提示词") && s.contains("review")), "{extra:?}");
    assert!(extra.iter().any(|s| s.contains("资源") && s.contains("style-guide")), "{extra:?}");
    let sha = p["sha256"].as_str().unwrap();
    assert!(
        install(&m, &path_str, sha, false, None)
            .await
            .unwrap_err()
            .to_string()
            .contains("新增权限")
    );
    install(&m, &path_str, sha, true, None).await.unwrap();
    assert_eq!(script(&m, "installed:sample")["package"]["version"], "1.1.0");
}

async fn load_initial_bundle_on_fixture_page(
    manager: &UserScriptManager,
    previous_page_bundle: Option<String>,
) -> (Value, Value) {
    use codex_max_core::user_scripts::load_scripts_at;
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let page = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(stream).await.unwrap();
        let command: Value = serde_json::from_str(
            socket.next().await.unwrap().unwrap().to_text().unwrap(),
        )
        .unwrap();
        assert_eq!(command["method"], "Runtime.evaluate");
        let previous = serde_json::to_string(&previous_page_bundle).unwrap();
        let bundle = serde_json::to_string(&command["params"]["expression"]).unwrap();
        let program = format!(
            "globalThis.window=globalThis;window.codexPlus={{extension(){{}}}};const previous={previous};if(previous)eval(previous);const reply=JSON.parse(eval({bundle}));console.log(JSON.stringify({{first:globalThis.firstRuns||0,second:globalThis.secondRuns||0,reply}}));"
        );
        // 两个完整注入包可能超出 Windows 的命令行长度限制。
        let mut child = std::process::Command::new("node")
            .arg("-")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(program.as_bytes()).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let observed: Value = serde_json::from_slice(&output.stdout).unwrap();
        socket
            .send(Message::Text(
                json!({"id":command["id"],"result":{"result":{"type":"string","value":observed["reply"].to_string()}}})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        observed
    });
    let inventory = load_scripts_at(&format!("ws://{address}"), manager)
        .await
        .unwrap();
    (inventory, page.await.unwrap())
}

#[tokio::test]
async fn an_old_page_cannot_confirm_or_rollback_a_new_extension_candidate() {
    for previous_status in ["fresh", "loaded", "failed"] {
        let root = tempfile::tempdir().unwrap();
        let m = manager(root.path());
        add(
            &m,
            &bundle(
                root.path(),
                "1.0.0",
                "main.js",
                if previous_status == "failed" {
                    "globalThis.firstRuns=1;throw Error('old error')"
                } else {
                    "globalThis.firstRuns=1"
                },
                json!({}),
            ),
        )
        .await;
        let old_page_bundle = (previous_status != "fresh").then(|| m.build_initial_bundle().unwrap());
        add(
            &m,
            &bundle(
                root.path(),
                "2.0.0",
                "main.js",
                "globalThis.secondRuns=(globalThis.secondRuns||0)+1",
                json!({}),
            ),
        )
        .await;
        let backup = root.path().join("extension-store/previous-sample");
        assert!(backup.is_dir());

        let (stale_inventory, stale_runtime) =
            load_initial_bundle_on_fixture_page(&m, old_page_bundle).await;
        assert_eq!(stale_inventory["scripts"][0]["package"]["version"], "2.0.0");
        if previous_status != "fresh" {
            assert_eq!(stale_runtime["first"], 1);
            assert_eq!(stale_runtime["second"], 0);
            assert_eq!(stale_runtime["reply"]["ran"], false);
            assert_eq!(stale_runtime["reply"]["scripts"]["installed:sample"]["status"], previous_status);
            assert_eq!(stale_inventory["scripts"][0]["status"], "not_loaded");
            assert_eq!(stale_inventory["scripts"][0]["error"], "");
            assert_eq!(stale_inventory["scripts"][0]["runtimeVersion"], "1.0.0");
            assert!(backup.is_dir(), "stale loaded status must keep the rollback package");
        } else {
            assert_eq!(stale_runtime["first"], 0);
            assert_eq!(stale_runtime["second"], 1);
            assert_eq!(stale_inventory["scripts"][0]["runtimeVersion"], "2.0.0");
            assert!(!backup.exists(), "the executed candidate confirms its own version");
            continue;
        }

        let (fresh_inventory, fresh_runtime) = load_initial_bundle_on_fixture_page(&m, None).await;
        assert_eq!(fresh_runtime["second"], 1);
        assert_eq!(fresh_inventory["scripts"][0]["runtimeVersion"], "2.0.0");
        assert_eq!(fresh_inventory["scripts"][0]["status"], "loaded");
        assert!(!backup.exists(), "the candidate is confirmed after its code runs");
    }
}

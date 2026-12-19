//! 预览与确认经同一条工作台路由。每次用独立子进程，避免工作台的全局目录互相影响。
use codex_max_core::{
    server_removal::RemovalContext, server_workbench::bridge_route, test_sandbox,
};
use serde_json::json;
use std::{env, fs};

#[ctor::ctor]
fn enter_test_sandbox() {
    test_sandbox::enter();
}

#[test]
#[ignore = "由各场景在独立的临时家目录中调用"]
fn removal_child() {
    let Ok(mode) = env::var("CM_ROUTE_TEST_CASE") else {
        return;
    };
    let ctx = RemovalContext::for_current_user().unwrap();
    let home = &ctx.home;
    assert!(home.starts_with(test_sandbox::root().unwrap()));
    assert_eq!(ctx.codex_home, home.join(".codex"));
    assert_eq!(ctx.trash_dir, home.join(".Trash"));
    let ssh = home.join(".ssh");
    fs::create_dir(&ssh).unwrap();
    fs::create_dir(&ctx.codex_home).unwrap();
    let key = ssh.join("fixture");
    let public = ssh.join("fixture.pub");
    fs::write(&key, "test stub").unwrap();
    fs::write(&public, "test stub").unwrap();
    let config = ssh.join("config");
    let mut contents = String::from("Host t1\n  IdentityFile ~/.ssh/fixture\n");
    let mut ids = vec!["remote-ssh-discovered:t1"];
    if matches!(mode.as_str(), "shared" | "keep" | "default") {
        contents.push_str("Host t2\n  IdentityFile ~/.ssh/fixture\n");
        ids.push("remote-ssh-discovered:t2");
    }
    if mode == "keep" {
        contents.push_str("Host t3\n  IdentityFile ~/.ssh/fixture\n");
    }
    if mode == "legacy" {
        let db =
            rusqlite::Connection::open(ctx.codex_home.join(".codex-global-state.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE settings(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key));
            INSERT INTO settings VALUES ('global','codex-managed-remote-connections','[]');",
        )
        .unwrap();
        fs::write(
            ctx.codex_home.join(".codex-global-state.json"),
            "malformed fixture",
        )
        .unwrap();
    }
    fs::write(&config, &contents).unwrap();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let full = !matches!(mode.as_str(), "default" | "legacy");
    let preview = rt
        .block_on(bridge_route(json!({
            "action":"previewRemoval", "hostIds":ids, "fullCleanup":full
        })))
        .unwrap();
    let plans = &preview["hosts"];
    assert_eq!(plans.as_array().unwrap().len(), ids.len());
    let exclusive = matches!(mode.as_str(), "single" | "drift");
    for path in [&key, &public] {
        assert_eq!(
            plans
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|h| h["items"].as_array().unwrap())
                // IdentityFile 来自 OpenSSH，Windows 上可能同时包含两种分隔符。
                .any(|i| std::path::Path::new(i["path"].as_str().unwrap()) == path.as_path()),
            exclusive,
            "expected path {path:?} in preview {plans} for {mode}"
        );
    }
    if mode == "drift" {
        fs::write(&config, "Host t1\n  IdentityFile ~/.ssh/replacement\n").unwrap();
        fs::write(ssh.join("replacement"), "new stub").unwrap();
    }
    let result = rt.block_on(bridge_route(json!({
        "action":"delete","hostIds":ids,"fullCleanup":full,"confirmedPlans":plans
    })));
    if mode == "drift" {
        assert!(result.unwrap_err().to_string().contains("重新预览"));
        assert!(key.exists() && public.exists() && ssh.join("replacement").exists());
        assert!(fs::read_to_string(config).unwrap().contains("Host t1"));
        return;
    }
    let receipt = result.unwrap();
    assert_eq!(receipt["status"], "ok", "{receipt}");
    assert_eq!(receipt["results"].as_array().unwrap().len(), ids.len());
    let updated = fs::read_to_string(config).unwrap();
    assert!(!updated.contains("Host t1") && !updated.contains("Host t2"));
    assert_eq!(updated.contains("Host t3"), mode == "keep");
    assert_eq!(key.exists(), !exclusive);
    assert_eq!(public.exists(), !exclusive);
}

fn check(mode: &str) {
    let temp = tempfile::tempdir_in(test_sandbox::root().unwrap()).unwrap();
    let dir = temp.path();
    let status = std::process::Command::new(env::current_exe().unwrap())
        .args(["--exact", "removal_child", "--ignored", "--nocapture"])
        .env("HOME", dir)
        .env("CODEX_HOME", dir.join(".codex"))
        .env("CODEX_PLUS_STATE_DIR", dir.join("state"))
        .env("CM_ROUTE_TEST_CASE", mode)
        .status()
        .unwrap();
    assert!(status.success());
    assert!(dir.join(".ssh/config").is_file());
}

#[test]
fn default_preserves_keys() {
    check("default");
}
#[test]
fn third_host_preserves_keys() {
    check("keep");
}
#[test]
fn extra_cleanup_must_match_preview() {
    check("shared");
}
#[test]
fn config_only_removal_skips_damaged_legacy_state() {
    check("legacy");
}
#[test]
fn exclusive_key_and_public_key_are_both_previewed() {
    check("single");
}
#[test]
fn changed_preview_requires_confirmation_again() {
    check("drift");
}

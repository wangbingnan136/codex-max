//! 走真实 /servers 提交和 ASKPASS 回调，以本地进程模拟 OpenSSH，不访问网络主机。
#![cfg(unix)]
use codex_max_core::{
    server_workbench::{askpass_exit_code, bridge_route},
    test_sandbox,
};
use serde_json::json;
use std::{env, fs, os::unix::fs::PermissionsExt};

#[ctor::ctor]
fn init() {
    let root = test_sandbox::enter();
    if let Some(code) = askpass_exit_code() {
        std::process::exit(code);
    }
    // SAFETY: 这个测试二进制在 main 前单线程运行，只允许执行测试目录里的 ssh。
    unsafe {
        env::set_var("PATH", root);
    }
}

#[tokio::test]
async fn password_is_ephemeral_and_requires_host_confirmation_before_auth() {
    let root = test_sandbox::root().unwrap();
    let home = root.join("home");
    let config = home.join(".ssh/config");
    let ssh = root.join("ssh");
    fs::write(&ssh, r#"#!/bin/sh
set -eu
case "$*" in *fixture-secret*|*authorized_keys*) exit 91;; esac
[ "$SSH_ASKPASS_REQUIRE" = force ]
if "$SSH_ASKPASS" "Enter passphrase for key 'fixture': "; then exit 92; fi
answer=$("$SSH_ASKPASS" "ED25519 key fingerprint is: SHA256:0123456789012345678901234567890123456789012
Are you sure you want to continue connecting (yes/no/[fingerprint])? ")
[ "$answer" = yes ]
pw=$("$SSH_ASKPASS" "user@fixture's password: ")
if "$SSH_ASKPASS" "user@fixture's password: "; then exit 93; fi
if [ "$pw" != " fixture-secret <&> " ]; then
    echo "Permission denied $pw" >&2
    exit 1
fi
printf '__CMX_MEM__\n100 42\n'
"#).unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
    let mut payload = json!({"action":"upsert", "alias":"fixture", "hostname":"fixture.invalid",
        "user":"user", "port":22, "password":"bad-fixture-secret", "testAfterSave":true});
    let confirm = bridge_route(payload.clone()).await.unwrap();
    assert_eq!(confirm["status"], "confirmHost");
    assert!(!confirm.to_string().contains("fixture-secret"));
    assert!(!config.exists());
    payload["trustFingerprint"] = json!("SHA256:wrong");
    assert_eq!(bridge_route(payload.clone()).await.unwrap(), confirm);
    payload["trustFingerprint"] = confirm["fingerprint"].clone();
    let error = bridge_route(payload.clone()).await.unwrap_err().to_string();
    assert!(error.contains("登录失败") && !error.contains("fixture-secret"));
    assert!(!config.exists());
    payload["password"] = json!(" fixture-secret <&> ");
    let saved = bridge_route(payload.clone()).await.unwrap();
    assert_eq!(saved["host"]["status"], "online");
    assert_eq!(saved["host"]["stats"]["memoryUsedKb"], 42);
    assert!(!saved.to_string().contains("fixture-secret"));
    let text = fs::read_to_string(&config).unwrap();
    assert!(text.contains("Host fixture"));
    assert!(!text.contains("fixture-secret"));
    payload["originalAlias"] = json!("fixture");
    payload["password"] = json!("");
    payload["installKey"] = json!(true);
    assert!(bridge_route(payload).await.is_err());
    assert_eq!(fs::read_to_string(&config).unwrap(), text);
    // 两段场景共用此测试程序的 PATH 和临时主目录，必须串行。
    key_setup_checks_the_selected_key_before_replacing_saved_config().await;
}

async fn key_setup_checks_the_selected_key_before_replacing_saved_config() {
    let root = test_sandbox::root().unwrap();
    let home = root.join("home");
    let config = home.join(".ssh/config");
    let initial = "Host kept\n  HostName old.example\n  IdentityFile ~/.ssh/previous\n";
    fs::create_dir_all(config.parent().unwrap()).unwrap();
    fs::write(&config, initial).unwrap();
    let make_executable = |name: &str, script: &str| {
        let path = root.join(name);
        fs::write(&path, script).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    };
    make_executable(
        "ssh-keygen",
        "#!/bin/sh\necho 'ssh-ed25519 fixture-key temporary'\n",
    );
    make_executable(
        "ssh",
        r#"#!/bin/sh
set -eu
case "$*" in
  *PreferredAuthentications=password*)
    [ "$("$SSH_ASKPASS" "user@fixture.invalid's password: ")" = only-once ]
    case "$*" in *authorized_keys*"ssh-ed25519 fixture-key"*) exit 0;; *) exit 1;; esac ;;
  *PreferredAuthentications=publickey*)
    case "$*" in *"-F none"*"StrictHostKeyChecking=yes"*"IdentitiesOnly=yes"*"IdentityAgent=none"*"-i $HOME/.ssh/selected"*"-- fixture.invalid"*) ;; *) exit 3;; esac
    [ ! -e "$HOME/reject" ] ;;
  *) # 模拟已配置的其他密钥始终可以登录
    printf '__CMX_MEM__\n100 42\n' ;;
esac
"#,
    );
    let mut payload = json!({"action":"upsert", "alias":"kept", "originalAlias":"kept",
        "hostname":"fixture.invalid", "user":"user", "port":2222, "identity":"~/.ssh/selected",
        "password":"only-once", "installKey":true});
    fs::write(home.join("reject"), "").unwrap();
    for probe in [false, true] {
        payload["testAfterSave"] = json!(probe);
        let failure = bridge_route(payload.clone()).await.unwrap_err().to_string();
        assert!(failure.contains("免密") && !failure.contains("only-once"));
        assert_eq!(fs::read_to_string(&config).unwrap(), initial);
    }
    fs::remove_file(home.join("reject")).unwrap();
    let saved = bridge_route(payload).await.unwrap();
    assert_eq!(saved["host"]["status"], "online");
    assert_eq!(saved["host"]["stats"]["memoryUsedKb"], 42);
    assert!(
        fs::read_to_string(config)
            .unwrap()
            .contains("IdentityFile ~/.ssh/selected")
    );
}

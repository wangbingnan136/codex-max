use std::process::Command;

#[test]
fn mixed_key_composer_recovers_stalled_native_home_reads() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../assets/inject/composer-readiness.test.cjs");
    let output = Command::new("node")
        .arg(path)
        .output()
        .expect("node is required for renderer tests");
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn reinjection_resets_previous_composer_recovery_without_enabling_it() {
    let script = codex_max_core::assets::injection_script(57321);
    let module = script
        .find("function createRecovery(")
        .expect("recovery module is bundled");
    let tick = script
        .find("window.__codexPlusComposerReadiness?.tick(null, false)")
        .expect("retired policy cancels any queued retries");
    assert!(module < tick);
}

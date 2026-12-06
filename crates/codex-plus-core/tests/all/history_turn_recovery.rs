use codex_plus_core::settings::SettingsStore;
use serde_json::json;

#[test]
fn invalid_recovery_patches_preserve_the_saved_choice() {
    let temp = tempfile::tempdir().unwrap();
    let store = SettingsStore::new(temp.path().join("settings.json"));
    store
        .update(json!({ "codexAppHistoryTurnRecovery": true }))
        .unwrap();
    for invalid in [json!(null), json!("true"), json!(1), json!([]), json!({})] {
        assert!(
            store
                .update(json!({ "codexAppHistoryTurnRecovery": invalid }))
                .unwrap()
                .codex_app_history_turn_recovery
        );
    }
}

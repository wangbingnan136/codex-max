use serde_json::json;

/// 会话索引修复结束后通知页面里的拓展：发公开事件 `codexpp/session-index-repaired`（`{ aborted, checkedAtMs }`）。
/// 页面没连上、或拓展内核还没就绪时什么也不做。
async fn notify_extensions(debug_port: u16, aborted: bool, checked_at_ms: i64) {
    let Ok(targets) = crate::cdp::list_targets(debug_port).await else {
        return;
    };
    let Ok(targets) = crate::cdp::select_extension_cdp_targets(&targets, None, Some("main")) else {
        return;
    };
    let payload = json!({ "aborted": aborted, "checkedAtMs": checked_at_ms });
    let expression = format!(
        "(() => {{ try {{ window.__codexPlusEmitHostEvent?.(\"codexpp/session-index-repaired\", {payload}); }} catch {{}} return true; }})()"
    );
    for target in targets {
        if let Some(websocket) = target.web_socket_debugger_url.as_deref()
            && crate::cdp::validate_cdp_websocket_url(websocket, debug_port).is_ok()
        {
            let _ = crate::bridge::evaluate_script(websocket, &expression).await;
        }
    }
}

pub fn after_index_repair(debug_port: Option<u16>, aborted: bool, checked_at_ms: i64) {
    let Some(port) = debug_port.filter(|port| *port != 0 && !aborted) else {
        return;
    };
    tokio::spawn(async move {
        let enabled = tokio::task::spawn_blocking(|| {
            crate::settings::SettingsStore::default()
                .load()
                .is_ok_and(|s| s.enhancements_enabled)
                && crate::builtin_takeover::replaced("history-turn-recovery")
        })
        .await
        .unwrap_or(false);
        if enabled {
            notify_extensions(port, aborted, checked_at_ms).await;
        }
    });
}

use codex_plus_core::diagnostic_redaction::redact_report_value;
use serde_json::{Value, json};

const API_KEY: &str = "sk-live-abcdefghijklmnopqrstuvwxyz0123";

#[test]
fn key_names_decide_what_is_masked() {
    let report = redact_report_value(json!({
        "apiKey": API_KEY,
        "apiKeyEnv": "OPENAI_API_KEY",
        "activeApiKeyId": "key-1",
        "anthropicAuthHeader": "x-api-key",
        "anthropicMaxTokens": 8192,
        "officialMixApiKey": true,
        "emptyToken": "",
        "model": "gpt-5.5",
        "proxy": "http://user:hunter2-password@127.0.0.1:7890",
        "endpoint": "https://mcp.example.com/sse?key=abcdef123456&mode=fast#top",
        "note": "sk-live-loose-key-in-a-plain-field"
    }));
    assert_ne!(report["apiKey"], API_KEY);
    assert_eq!(report["apiKeyEnv"], "OPENAI_API_KEY");
    assert_eq!(report["activeApiKeyId"], "key-1");
    assert_eq!(report["anthropicAuthHeader"], "x-api-key");
    assert_eq!(report["anthropicMaxTokens"], 8192);
    assert_eq!(report["officialMixApiKey"], true);
    assert_eq!(report["emptyToken"], "");
    assert_eq!(report["model"], "gpt-5.5");
    assert_eq!(report["proxy"], "http://***@127.0.0.1:7890");
    assert_eq!(report["endpoint"], "https://mcp.example.com/sse?key=***&mode=fast#top");
    assert_ne!(report["note"], "sk-live-loose-key-in-a-plain-field");
}

/// 内嵌的文件正文解析不了时整段走兜底脱敏，不原样放行。
#[test]
fn unparseable_embedded_files_fall_back_to_text_redaction() {
    let broken = format!("this is not toml [[\nOPENAI_API_KEY = \"{API_KEY}\"\n");
    let report = redact_report_value(json!({ "configContents": broken }));
    let Value::String(text) = &report["configContents"] else {
        panic!("解析失败时仍应是文本：{report}");
    };
    assert!(!text.contains(API_KEY), "{text}");
    assert!(text.contains("this is not toml"), "{text}");
}

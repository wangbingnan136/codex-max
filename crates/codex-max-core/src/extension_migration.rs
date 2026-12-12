//! 从旧版内置功能迁移。旧开关用于提示补装，只有用户选中包后才接管配置。
//! 只读指定数值和本机单价，绝不把整个 localStorage 送到宿主。

use super::{UserScriptConfig, UserScriptManager};
use serde_json::{Value, json};
use std::fs;

const RETIRED: [(&str, &str, &str); 13] = [
    ("session-delete", "codexAppSessionDelete", "会话删除"),
    ("side-chat-save", "codexAppSideChatSave", "侧边对话保存"),
    ("turn-rewind", "codexAppTurnRewind", "轮次回退"),
    (
        "thread-scroll-restore",
        "codexAppThreadScrollRestore",
        "切换对话保留位置",
    ),
    ("ssh-connection-guard", "", "SSH 连接守护"),
    ("sidebar-env-filter", "", "侧栏环境切换器"),
    ("markdown-export", "codexAppMarkdownExport", "Markdown 导出"),
    (
        "thread-id-badge",
        "codexAppThreadIdBadge",
        "会话创建时间与项目",
    ),
    ("installed-plugins", "", "插件侧栏"),
    ("task-board", "", "任务面板"),
    (
        "conversation-view",
        "codexAppConversationView",
        "对话居中宽度",
    ),
    (
        "capacity-auto-retry",
        "codexAppCapacityAutoRetry",
        "容量错误自动重试",
    ),
    ("usage-dashboard", "usageHistoryEnabled", "用量统计"),
];

pub(super) fn replacement(id: &str) -> Option<String> {
    (id == "usage-statusline" || RETIRED.iter().any(|entry| entry.0 == id))
        .then(|| format!("installed:{id}"))
}

impl UserScriptManager {
    fn migrated_preference(&self, id: &str) -> std::path::PathBuf {
        self.store_dir().join(format!("imported-{id}"))
    }

    pub(super) fn mark_import_done(&self, id: &str) -> anyhow::Result<()> {
        if RETIRED.iter().any(|entry| entry.0 == id) {
            fs::create_dir_all(self.store_dir())?;
            crate::settings::atomic_write(&self.migrated_preference(id), b"1")?;
        }
        Ok(())
    }

    pub(super) fn retirement_notices(&self, config: &UserScriptConfig) -> Vec<String> {
        let Some(path) = self.settings_path.as_ref() else {
            return Vec::new();
        };
        if !path.is_file() {
            return Vec::new();
        }
        // 仅按旧版确实写入的偏好提示，避免默认值让新用户收到补装提示。
        let Ok(bytes) = fs::read(path) else {
            return Vec::new();
        };
        let Ok(settings) = serde_json::from_slice::<Value>(&bytes) else {
            return Vec::new();
        };
        RETIRED
            .iter()
            .filter_map(|(id, flag, name)| {
                let key = format!("installed:{id}");
                if config.scripts.contains_key(&key)
                    || self.migrated_preference(id).exists()
                    || self.store_dir().join("purges").join(id).exists()
                {
                    return None;
                }
                let wanted = config
                    .scripts
                    .get(&format!("builtin:{id}"))
                    .copied()
                    .unwrap_or(settings[*flag] == true);
                wanted.then(|| format!("此前使用的「{name}」已独立，请从目录或本地 ZIP 安装。"))
            })
            .collect()
    }

    pub(in crate::user_scripts) async fn import_page_preferences(&self, socket: &str) {
        let current = self.load_config();
        for (id, _, _) in RETIRED {
            let key = format!("installed:{id}");
            if !current.scripts.contains_key(&key)
                || self.migrated_preference(id).exists()
                || self.store_dir().join("purges").join(id).exists()
            {
                continue;
            }
            let request = match id {
                "conversation-view" => {
                    r#"{maxWidth:settings.conversationViewMaxWidth ?? localStorage.getItem('codexPlus.threadCenter.maxWidth')}"#
                }
                "capacity-auto-retry" => {
                    r#"{maxAttempts:settings.capacityAutoRetryMaxAttempts, intervalSeconds:settings.capacityAutoRetryIntervalSeconds}"#
                }
                "usage-dashboard" | "task-board" | "sidebar-env-filter" => r#"{}"#,
                _ => continue,
            };
            let script = format!(
                r#"(()=>{{
                let settings = {{}};
                try {{ settings = JSON.parse(localStorage.getItem('codexPlusSettings') || '{{}}') || {{}}; }} catch {{}}
                if ({environment}) {{
                    const next = 'codexpp:ext:sidebar-env-filter:filter';
                    const old = localStorage.getItem('codex-plus:sidebar-env-filter');
                    if (old && localStorage.getItem(next) === null) localStorage.setItem(next, JSON.stringify(old));
                }}
                if ({tasks}) {{
                    const next = 'codexpp:ext:task-board:filter';
                    const old = localStorage.getItem('codex-plus-task-board-filter');
                    if (old && localStorage.getItem(next) === null) localStorage.setItem(next, JSON.stringify(old));
                }}
                if ({usage}) {{
                    const next = 'codexpp:ext:usage-dashboard:prices';
                    const old = localStorage.getItem('codexpp:ext:builtin:usage-dashboard:prices');
                    if (old && localStorage.getItem(next) === null) localStorage.setItem(next, old);
                }}
                return JSON.stringify({request});
            }})()"#,
                environment = id == "sidebar-env-filter",
                tasks = id == "task-board",
                usage = id == "usage-dashboard"
            );
            let Ok(value) = crate::bridge::evaluate_script(socket, &script).await else {
                continue;
            };
            let Some(encoded) = value
                .pointer("/result/result/value")
                .and_then(Value::as_str)
            else {
                continue;
            };
            let Ok(raw) = serde_json::from_str::<Value>(encoded) else {
                continue;
            };
            if let Err(error) = self.import_values(id, &raw) {
                let _ = crate::diagnostic_log::append_diagnostic_log(
                    "extensions.migration_incomplete",
                    json!({"id":id,"error":error.to_string()}),
                );
            }
        }
    }

    fn import_values(&self, id: &str, raw: &Value) -> anyhow::Result<()> {
        let marker = self.migrated_preference(id);
        if marker.exists() {
            return Ok(());
        }
        let key = format!("installed:{id}");
        let package = self.extension_package(&key)?;
        self.change_config(|config| {
            if !config.scripts.contains_key(&key) {
                return;
            }
            for field in &package.config_schema {
                let value = &raw[&field.key];
                let Some(n) = value
                    .as_f64()
                    .or_else(|| value.as_str()?.parse::<f64>().ok())
                else {
                    continue;
                };
                if !n.is_finite() || field.kind != "number" {
                    continue;
                }
                let n = n
                    .round()
                    .max(field.min.unwrap_or(f64::MIN))
                    .min(field.max.unwrap_or(f64::MAX));
                config
                    .configs
                    .entry(key.clone())
                    .or_default()
                    .entry(field.key.clone())
                    .or_insert(json!(n as i64));
            }
        })?;
        fs::create_dir_all(self.store_dir())?;
        crate::settings::atomic_write(&marker, b"1")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_explicit_settings_imports_once_and_clamps_legacy_values() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let m = UserScriptManager::new(
            root.join("builtin"),
            root.join("user"),
            root.join("user_scripts.json"),
        )
        .with_settings_path(root.join("settings.json"));
        fs::write(
            root.join("settings.json"),
            r#"{"codexAppCapacityAutoRetry":true}"#,
        )
        .unwrap();
        assert_eq!(m.retirement_notices(&m.load_config()).len(), 1);
        let dir = m.installed_dir().join("capacity-auto-retry");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("codexpp.json"),r#"{"id":"capacity-auto-retry","version":"1.0.0","renderer":"main.js","config":{"maxAttempts":{"type":"number","min":1,"max":200,"default":15},"intervalSeconds":{"type":"number","min":0,"max":600,"default":0}}}"#).unwrap();
        fs::write(dir.join("main.js"), "").unwrap();
        let k = "installed:capacity-auto-retry";
        m.set_script_enabled(k, true).unwrap();
        m.update_extension_config(k, json!({"intervalSeconds":23}).as_object().unwrap())
            .unwrap();
        m.import_values(
            "capacity-auto-retry",
            &json!({"intervalSeconds":4,"maxAttempts":"400"}),
        )
        .unwrap();
        m.import_values(
            "capacity-auto-retry",
            &json!({"intervalSeconds":6,"maxAttempts":6}),
        )
        .unwrap();
        let effective = m.effective_extension_config(k).unwrap();
        assert_eq!(effective["intervalSeconds"], 23);
        assert_eq!(effective["maxAttempts"], 200);
        assert!(m.retirement_notices(&m.load_config()).is_empty());
    }
}

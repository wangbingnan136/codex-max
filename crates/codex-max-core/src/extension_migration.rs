//! 从旧版内置功能迁移。不再提示补装：常用的几项放进推荐组合，只有用户装上包后才接管配置。
//! 只读指定数值和本机单价，绝不把整个 localStorage 送到宿主。

use super::UserScriptManager;
use serde_json::{Value, json};
use std::fs;

// 从宿主迁成独立拓展的功能：旧 id 仍可写进 replaces，首次安装时导入旧版页面里的参数。
const RETIRED: [&str; 13] = [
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
    "conversation-view",
    "capacity-auto-retry",
    "usage-dashboard",
];

pub(super) fn replacement(id: &str) -> Option<String> {
    (id == "usage-statusline" || RETIRED.contains(&id)).then(|| format!("installed:{id}"))
}

// 宿主以前替这些拓展保管、现在归拓展后台自己管的文件：（状态目录里的名字, 拓展 id）。
const HOST_OWNED_DATA: [(&str, &str); 2] = [("tasks", "task-board"), ("side-chat-tree.json", "side-chat-save")];

/// 迁入的用户内容不属于可清除的偏好。也保护迁移后在同一位置新建的内容。
pub(super) fn is_user_content(id: &str, name: &std::ffi::OsStr) -> bool {
    HOST_OWNED_DATA.iter().any(|(file, owner)| {
        id.eq_ignore_ascii_case(owner) && name.eq_ignore_ascii_case(file)
    })
}

impl UserScriptManager {
    /// 把旧文件搬进对应拓展的数据目录，同名保留。目标已存在就不动；搬不动只记日志，旧文件原地保留。
    pub(crate) fn move_host_owned_data(&self, state_dir: &std::path::Path) {
        for (name, id) in HOST_OWNED_DATA {
            let from = state_dir.join(name);
            let to = self.data(id).join(name);
            if !from.exists() || to.exists() {
                continue;
            }
            // shortcut: 只用 rename，状态目录和配置目录不在同一磁盘时会失败并保留旧文件；真遇到再补复制。
            if let Err(error) = fs::create_dir_all(self.data(id)).and_then(|()| fs::rename(&from, &to)) {
                let _ = crate::diagnostic_log::append_diagnostic_log(
                    "extensions.data_move_failed",
                    json!({ "id": id, "error": error.to_string() }),
                );
            }
        }
    }

    fn migrated_preference(&self, id: &str) -> std::path::PathBuf {
        self.store_dir().join(format!("imported-{id}"))
    }

    pub(super) fn mark_import_done(&self, id: &str) -> anyhow::Result<()> {
        if RETIRED.contains(&id) {
            fs::create_dir_all(self.store_dir())?;
            crate::settings::atomic_write(&self.migrated_preference(id), b"1")?;
        }
        Ok(())
    }

    pub(in crate::user_scripts) async fn import_page_preferences(&self, socket: &str) {
        let current = self.load_config();
        for id in RETIRED {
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
    }

    #[test]
    fn moves_host_owned_data_once_without_overwriting() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let m = UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"));
        let state = root.join("state");
        fs::create_dir_all(state.join("tasks")).unwrap();
        fs::write(state.join("tasks").join("1.md"), "old task").unwrap();
        fs::write(state.join("side-chat-tree.json"), "{\"version\":1}").unwrap();

        m.move_host_owned_data(&state);
        let tasks = root.join("extension-data").join("task-board").join("tasks");
        let tree = root.join("extension-data").join("side-chat-save").join("side-chat-tree.json");
        assert_eq!(fs::read_to_string(tasks.join("1.md")).unwrap(), "old task");
        assert_eq!(fs::read_to_string(&tree).unwrap(), "{\"version\":1}");
        assert!(!state.join("tasks").exists() && !state.join("side-chat-tree.json").exists());

        // 旧位置又冒出文件时，已在拓展目录里的数据不被覆盖，旧文件也原地保留。
        fs::create_dir_all(state.join("tasks")).unwrap();
        fs::write(state.join("side-chat-tree.json"), "stale").unwrap();
        m.move_host_owned_data(&state);
        assert_eq!(fs::read_to_string(tasks.join("1.md")).unwrap(), "old task");
        assert_eq!(fs::read_to_string(&tree).unwrap(), "{\"version\":1}");
        assert_eq!(fs::read_to_string(state.join("side-chat-tree.json")).unwrap(), "stale");
    }
}

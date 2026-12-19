//! 「服务器」页与 Skill 同步的 Tauri 命令：只读探测 + 显式推送。

use codex_max_core::server_panel::{self, RemoteConnection};
use codex_max_core::server_workbench;
use codex_max_core::settings::SettingsStore;
use serde_json::{Value, json};

use crate::commands::{CommandResult, failed, ok};

/// 管理器与 Codex 内的远程连接页共用目录、探测和清理逻辑。
#[tauri::command]
pub async fn load_server_panel() -> CommandResult<Value> {
    match tauri::async_runtime::spawn_blocking(|| server_workbench::load_workbench_hosts(None)).await {
        Ok(Ok(hosts)) => ok("服务器状态已读取。", json!({ "hosts": hosts })),
        Ok(Err(error)) => failed(&format!("读取服务器列表失败：{error}"), json!({ "hosts": [] })),
        Err(error) => failed(&format!("读取服务器列表失败：{error}"), json!({ "hosts": [] })),
    }
}

/// 隐藏 / 显示一台主机。只写 codex-max 的设置，不碰 Codex 的全局状态。
#[tauri::command]
pub fn set_server_hidden(host_id: String, hidden: bool) -> CommandResult<Value> {
    let store = SettingsStore::default();
    let mut settings = match store.load() {
        Ok(settings) => settings,
        Err(error) => return failed(&format!("读取设置失败：{error}"), json!({})),
    };
    settings.hidden_servers.retain(|id| id != &host_id);
    if hidden {
        settings.hidden_servers.push(host_id);
    }
    match store.save(&settings) {
        Ok(()) => ok(if hidden { "已隐藏。" } else { "已显示。" }, json!({})),
        Err(error) => failed(&format!("保存失败：{error}"), json!({})),
    }
}

fn find_host(host_id: &str) -> anyhow::Result<RemoteConnection> {
    let (host, _) = server_workbench::find_merged_host(host_id)?;
    Ok(host.connection)
}

#[tauri::command]
pub async fn preview_server_removal(host_ids: Vec<String>) -> CommandResult<Value> {
    match server_workbench::bridge_route(json!({"action":"previewRemoval", "hostIds":host_ids})).await {
        Ok(data) => ok("已生成删除清单。", json!({"hosts": data["hosts"], "codexRunning": data["codexRunning"]})),
        Err(error) => failed(&format!("生成删除清单失败：{error}"), json!({"hosts":[]})),
    }
}

#[tauri::command]
pub async fn delete_servers(host_ids: Vec<String>, confirmed_plans: Value) -> CommandResult<Value> {
    match server_workbench::bridge_route(json!({"action":"delete", "hostIds":host_ids, "confirmedPlans":confirmed_plans})).await {
        Ok(data) => {
            let message = data["message"].as_str().unwrap_or_default();
            let payload = json!({"results":data["results"]});
            if data["status"] == "ok" { ok(message, payload) } else { failed(message, payload) }
        }
        Err(error) => failed(&format!("删除服务器失败：{error}"), json!({"results":[]})),
    }
}

/// 比对本机与远端 Skill 的内容哈希。
#[tauri::command]
pub async fn compare_server_skills(host_id: String) -> CommandResult<Value> {
    let result = tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Value> {
        let host = find_host(&host_id)?;
        let comparison = server_panel::compare_skills_with_host(&host)?;
        Ok(serde_json::to_value(comparison)?)
    })
    .await;
    match result {
        Ok(Ok(payload)) => ok("Skill 比对完成。", payload),
        Ok(Err(error)) => failed(
            &format!("Skill 比对失败：{error}"),
            json!({ "skills": [], "remoteOnly": [] }),
        ),
        Err(error) => failed(
            &format!("Skill 比对失败：{error}"),
            json!({ "skills": [], "remoteOnly": [] }),
        ),
    }
}

/// 把选中的 Skill 推到一台主机。返回每个 Skill 的结果。
#[tauri::command]
pub async fn sync_server_skills(host_id: String, names: Vec<String>) -> CommandResult<Value> {
    let result = tauri::async_runtime::spawn_blocking(
        move || -> anyhow::Result<(bool, String, Vec<Value>)> {
            let host = find_host(&host_id)?;
            for name in &names {
                server_panel::validate_skill_name(name)?;
            }
            let outcome = server_panel::push_skills(&host, &names);
            let ok_push = outcome.is_ok();
            let message = outcome
                .as_ref()
                .err()
                .map(|error| error.to_string())
                .unwrap_or_default();
            let results = names
                .iter()
                .map(|name| {
                    json!({
                        "name": name,
                        "ok": ok_push,
                        "message": if ok_push { "" } else { message.as_str() },
                    })
                })
                .collect();
            Ok((ok_push, message, results))
        },
    )
    .await;
    match result {
        Ok(Ok((true, _, results))) => ok("Skill 已推送。", json!({ "results": results })),
        Ok(Ok((false, message, results))) => failed(
            &format!("Skill 推送失败：{message}"),
            json!({ "results": results }),
        ),
        Ok(Err(error)) => failed(
            &format!("Skill 推送失败：{error}"),
            json!({ "results": [] }),
        ),
        Err(error) => failed(
            &format!("Skill 推送失败：{error}"),
            json!({ "results": [] }),
        ),
    }
}

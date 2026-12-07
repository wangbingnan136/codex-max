//! 「服务器」页与 Skill 同步的 Tauri 命令：只读探测 + 显式推送。

use std::collections::HashSet;

use codex_max_core::server_panel::{self, HostProbe, RemoteConnection, RemoteStats};
use codex_max_core::server_removal::{self, RemovalContext};
use codex_max_core::settings::SettingsStore;
use serde::Serialize;
use serde_json::{Value, json};

use crate::commands::{CommandResult, failed, ok};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerHostView {
    pub host_id: String,
    pub alias: String,
    pub display_name: String,
    pub source: String,
    pub ssh_command: String,
    pub hidden: bool,
    pub status: String,
    pub stats: Option<RemoteStats>,
    pub error: String,
}

/// 读主机清单并为每一台并行探测状态。只在页面打开和点「刷新」时调用。
#[tauri::command]
pub async fn load_server_panel() -> CommandResult<Value> {
    let result = tauri::async_runtime::spawn_blocking(|| -> anyhow::Result<Vec<ServerHostView>> {
        let codex_home = codex_max_core::codex_home::default_codex_home_dir();
        let settings = SettingsStore::default().load().unwrap_or_default();
        let pending: HashSet<String> = settings.pending_removed_servers.into_iter().collect();
        // 已删除但还在等 Codex 重启的连接不再出现在列表里，避免「删了又回来」。
        let connections: Vec<_> = server_panel::read_remote_connections(&codex_home)?
            .into_iter()
            .filter(|connection| !pending.contains(&connection.host_id))
            .collect();
        let aliases = server_panel::default_ssh_config_aliases();
        let hidden: HashSet<String> = settings.hidden_servers.into_iter().collect();
        let mut views = Vec::with_capacity(connections.len());
        std::thread::scope(|scope| {
            let handles: Vec<_> = connections
                .iter()
                .map(|connection| scope.spawn(|| server_panel::probe_connection(connection, &aliases)))
                .collect();
            for (connection, handle) in connections.iter().zip(handles) {
                let probe = handle.join().unwrap_or_else(|_| HostProbe {
                    status: server_panel::STATUS_OFFLINE.to_string(),
                    stats: None,
                    error: "探测线程异常退出".to_string(),
                });
                views.push(ServerHostView {
                    host_id: connection.host_id.clone(),
                    alias: connection.alias.clone().unwrap_or_default(),
                    display_name: connection
                        .display_name
                        .clone()
                        .filter(|name| !name.trim().is_empty())
                        .or_else(|| connection.alias.clone())
                        .unwrap_or_else(|| connection.host_id.clone()),
                    source: connection.source.clone().unwrap_or_default(),
                    ssh_command: server_panel::ssh_preview(connection, &aliases),
                    hidden: hidden.contains(&connection.host_id),
                    status: probe.status,
                    stats: probe.stats,
                    error: probe.error,
                });
            }
        });
        Ok(views)
    })
    .await;
    match result {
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
    let codex_home = codex_max_core::codex_home::default_codex_home_dir();
    server_panel::read_remote_connections(&codex_home)?
        .into_iter()
        .find(|connection| connection.host_id == host_id)
        .ok_or_else(|| anyhow::anyhow!("主机不存在：{host_id}"))
}

fn find_connections(host_ids: &[String]) -> anyhow::Result<Vec<RemoteConnection>> {
    let codex_home = codex_max_core::codex_home::default_codex_home_dir();
    let connections = server_panel::read_remote_connections(&codex_home)?;
    host_ids
        .iter()
        .map(|host_id| {
            connections
                .iter()
                .find(|connection| &connection.host_id == host_id)
                .cloned()
                .ok_or_else(|| anyhow::anyhow!("主机不存在：{host_id}"))
        })
        .collect()
}

/// 删除前给确认框列出每一台主机要清掉的东西；只读，不改任何文件。
#[tauri::command]
pub async fn preview_server_removal(host_ids: Vec<String>) -> CommandResult<Value> {
    let result = tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Value> {
        let codex_running = !codex_max_core::watcher::find_codex_processes().is_empty();
        let context = RemovalContext::for_current_user()?;
        let connections = find_connections(&host_ids)?;
        let hosts = connections
            .iter()
            .map(|connection| {
                server_removal::plan_host_removal(&context, connection, codex_running)
            })
            .collect::<anyhow::Result<Vec<_>>>()?;
        Ok(json!({ "hosts": hosts, "codexRunning": codex_running }))
    })
    .await;
    match result {
        Ok(Ok(payload)) => ok("已生成删除清单。", payload),
        Ok(Err(error)) => failed(
            &format!("生成删除清单失败：{error}"),
            json!({ "hosts": [] }),
        ),
        Err(error) => failed(
            &format!("生成删除清单失败：{error}"),
            json!({ "hosts": [] }),
        ),
    }
}

/// 删除服务器及其本机痕迹；文件全部移入废纸篓。
/// Codex 正在运行时连接条目记入延迟删除，关闭/重启后由启动链路写回。
#[tauri::command]
pub async fn delete_servers(host_ids: Vec<String>) -> CommandResult<Value> {
    let result =
        tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<(bool, String, Value)> {
            if host_ids.is_empty() {
                anyhow::bail!("没有选中要删除的服务器");
            }
            let codex_running = !codex_max_core::watcher::find_codex_processes().is_empty();
            let context = RemovalContext::for_current_user()?;
            let connections = find_connections(&host_ids)?;
            let store = SettingsStore::default();
            let mut settings = store.load()?;
            let mut results = Vec::with_capacity(connections.len());
            for connection in &connections {
                let display_name = connection
                    .display_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .or_else(|| connection.alias.as_deref())
                    .unwrap_or(&connection.host_id)
                    .to_string();
                match server_removal::execute_host_removal(&context, connection, codex_running) {
                    Ok(removed) => {
                        if codex_running
                            && !settings
                                .pending_removed_servers
                                .contains(&connection.host_id)
                        {
                            settings
                                .pending_removed_servers
                                .push(connection.host_id.clone());
                        }
                        results.push(json!({
                            "hostId": connection.host_id.clone(),
                            "displayName": display_name,
                            "ok": true,
                            "message": if codex_running {
                                "已清理本机文件；Codex 保存的连接会在 Codex 关闭/重启后移除。"
                            } else {
                                "已删除。"
                            },
                            "removed": removed,
                        }));
                    }
                    Err(error) => results.push(json!({
                        "hostId": connection.host_id.clone(),
                        "displayName": display_name,
                        "ok": false,
                        "message": error.to_string(),
                        "removed": [],
                    })),
                }
            }
            settings
                .hidden_servers
                .retain(|host_id| !host_ids.contains(host_id));
            let all_ok = results
                .iter()
                .all(|result| result["ok"].as_bool().unwrap_or(false));
            if let Err(error) = store.save(&settings) {
                return Ok((
                    false,
                    format!("本机文件已清理，但保存删除队列失败：{error}"),
                    json!({ "results": results }),
                ));
            }
            Ok((
                all_ok,
                if all_ok {
                    "服务器已删除。".to_string()
                } else {
                    "部分服务器删除失败。".to_string()
                },
                json!({ "results": results }),
            ))
        })
        .await;
    match result {
        Ok(Ok((true, message, payload))) => ok(&message, payload),
        Ok(Ok((false, message, payload))) => failed(&message, payload),
        Ok(Err(error)) => failed(
            &format!("删除服务器失败：{error}"),
            json!({ "results": [] }),
        ),
        Err(error) => failed(
            &format!("删除服务器失败：{error}"),
            json!({ "results": [] }),
        ),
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

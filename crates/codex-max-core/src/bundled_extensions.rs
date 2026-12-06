//! 随 codex-max 一起发布的官方拓展包（来源 `bundled`，脚本 key 为 `bundled:<目录名>`）。
//!
//! 包的文件嵌在程序里，第一次用到用户脚本管理器时写到配置目录的 `bundled_extensions/` 下（内容没变不重写），
//! 之后和别的拓展包一样被扫描、启停、热重载。用户不能删，可以停用。
//!
//! 目前有两个，都是原来的内置功能整体改成的拓展，页面逻辑只用公开拓展接口：
//! - 「用量状态栏」（`usage-statusline`）：缓存/上下文走 `/thread-usage-live`，
//!   解码速度走 `/request-log/recent`，完成消息角标在进入会话时读
//!   `/thread-usage-history`；这些路由都走拓展白名单且只读。
//! - 「请求状态条」（`proxy-request-status`）：取数走拓展白名单里的只读路由 `/proxy-status`。

use std::path::Path;

use anyhow::Context;
use serde_json::{Map, Value};

/// 官方拓展包的来源名，也是脚本 key 的前缀。
pub const BUNDLED_SOURCE: &str = "bundled";
/// 用量状态栏拓展包。
pub const USAGE_STATUSLINE_DIR: &str = "usage-statusline";
pub const USAGE_STATUSLINE_KEY: &str = "bundled:usage-statusline";
/// 请求状态条拓展包。
pub const PROXY_REQUEST_STATUS_DIR: &str = "proxy-request-status";
pub const PROXY_REQUEST_STATUS_KEY: &str = "bundled:proxy-request-status";

/// 改成官方拓展包的内置拓展：(原内置拓展 id, 接替它的官方拓展包 key)。第三方拓展包清单里
/// `replaces` 写原 id 仍然有效，它启用时对应的官方拓展包让位（见 `UserScriptManager` 的扫描）。
pub const RETIRED_BUILTINS: &[(&str, &str)] = &[
    ("usage-statusline", USAGE_STATUSLINE_KEY),
    ("proxy-request-status", PROXY_REQUEST_STATUS_KEY),
];

/// 原内置拓展 id 现在由哪个官方拓展包接替。
pub fn retired_builtin_key(id: &str) -> Option<&'static str> {
    RETIRED_BUILTINS.iter().find(|(retired, _)| *retired == id).map(|(_, key)| *key)
}

const USAGE_STATUSLINE_MANIFEST: &str = include_str!("../../../assets/extensions/usage-statusline/codexpp.json");
const USAGE_STATUSLINE_ENGINE: &str = include_str!("../../../assets/extensions/usage-statusline/statusline.js");
const USAGE_STATUSLINE_MAIN: &str = include_str!("../../../assets/extensions/usage-statusline/main.js");
const PROXY_REQUEST_STATUS_MANIFEST: &str = include_str!("../../../assets/extensions/proxy-request-status/codexpp.json");
const PROXY_REQUEST_STATUS_ENGINE: &str = include_str!("../../../assets/extensions/proxy-request-status/status.js");
const PROXY_REQUEST_STATUS_MAIN: &str = include_str!("../../../assets/extensions/proxy-request-status/main.js");

/// 用量状态栏拓展包的全部文件。
pub fn usage_statusline_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", USAGE_STATUSLINE_MANIFEST.as_bytes().to_vec()),
        ("statusline.js", USAGE_STATUSLINE_ENGINE.as_bytes().to_vec()),
        ("main.js", USAGE_STATUSLINE_MAIN.as_bytes().to_vec()),
    ]
}

/// 请求状态条拓展包的全部文件。
pub fn proxy_request_status_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", PROXY_REQUEST_STATUS_MANIFEST.as_bytes().to_vec()),
        ("status.js", PROXY_REQUEST_STATUS_ENGINE.as_bytes().to_vec()),
        ("main.js", PROXY_REQUEST_STATUS_MAIN.as_bytes().to_vec()),
    ]
}

/// 全部官方拓展包：(目录名, 包内文件)。
pub fn packages() -> Vec<(&'static str, Vec<(&'static str, Vec<u8>)>)> {
    vec![
        (USAGE_STATUSLINE_DIR, usage_statusline_files()),
        (PROXY_REQUEST_STATUS_DIR, proxy_request_status_files()),
    ]
}

/// 把官方拓展包写到 `directory`（`<配置目录>/bundled_extensions`）下；内容没变的文件不重写。
pub fn materialize(directory: &Path) -> anyhow::Result<()> {
    for (package, files) in packages() {
        let root = directory.join(package);
        for (relative, content) in files {
            let path = root.join(relative);
            if std::fs::read(&path).is_ok_and(|existing| existing == content) {
                continue;
            }
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).with_context(|| format!("无法创建 {}", parent.display()))?;
            }
            crate::settings::atomic_write(&path, &content).with_context(|| format!("无法写入 {}", path.display()))?;
        }
    }
    Ok(())
}

/// 原来的用量状态栏开关（`codexAppUsageStatusLine`，默认开）换算成用量状态栏拓展的 (配置, 是否启用)。没有配置项。
pub fn usage_statusline_migration(settings: &crate::settings::BackendSettings) -> (Map<String, Value>, bool) {
    (Map::new(), settings.codex_app_usage_status_line)
}

/// 原来的请求状态条开关（`codexAppProxyRequestStatus`，默认开）换算成请求状态条拓展的 (配置, 是否启用)。没有配置项。
pub fn proxy_request_status_migration(settings: &crate::settings::BackendSettings) -> (Map<String, Value>, bool) {
    (Map::new(), settings.codex_app_proxy_request_status)
}

//! 随 codex-max 一起发布的官方拓展包（来源 `bundled`，脚本 key 为 `bundled:<目录名>`）。
//!
//! 包的文件嵌在程序里，第一次用到用户脚本管理器时写到配置目录的 `bundled_extensions/` 下（内容没变不重写），
//! 之后和别的拓展包一样被扫描、启停、热重载。用户不能删，可以停用。
//!
//! 页面逻辑只用公开拓展接口：
//! - 「用量状态栏」（`usage-statusline`，原内置功能改成的拓展）：缓存/上下文走 `/thread-usage-live`，
//!   解码速度走 `/request-log/recent`，完成消息角标在进入会话时读
//!   `/thread-usage-history`；这些路由都走拓展白名单且只读。另显示缓存热度和「趁热压缩」。
//! - 「内存守护」（`memory-guard`）：进程采样走白名单只读路由 `/memory/stats`，页面 JS 回收走 `/memory/reclaim`，
//!   深度回收（重新加载页面）走 `/memory/reclaim-deep`，结束残留进程走 `/memory/orphans/terminate`，
//!   隧道分组用 `/manager/open` 打开管理器的「服务器」页。
//! - 「后续建议」（`reply-suggestions`）：往用户消息后注入隐藏指令，在输入框上方显示
//!   最后一条完整回复的可点击后续消息（流式输出时隐藏），点击只填入输入框草稿。
//! - 「配色主题」（`color-themes`）：只覆盖 Codex 自己的 CSS 颜色变量，默认选项不改任何颜色；
//!   自定义壁纸把一张本地图片取色后垫成一层固定背景，表面色随显影度调透明度。
//! - 「闪电加速」（`relay-fast`）：为反代与中转站的 GPT 模型补齐输入框闪电开关、目录加速档位与 RPC 注入；
//!   上游套餐不支持 Ultrafast 时自动降级为 Fast（priority）并重发。

use std::path::Path;

use anyhow::Context;
use serde_json::{Map, Value};

/// 官方拓展包的来源名，也是脚本 key 的前缀。
pub const BUNDLED_SOURCE: &str = "bundled";
/// 用量状态栏拓展包。
pub const USAGE_STATUSLINE_DIR: &str = "usage-statusline";
pub const USAGE_STATUSLINE_KEY: &str = "bundled:usage-statusline";
/// 内存守护拓展包。
pub const MEMORY_GUARD_DIR: &str = "memory-guard";
pub const MEMORY_GUARD_KEY: &str = "bundled:memory-guard";
/// 后续建议拓展包。
pub const REPLY_SUGGESTIONS_DIR: &str = "reply-suggestions";
pub const REPLY_SUGGESTIONS_KEY: &str = "bundled:reply-suggestions";
/// 配色主题拓展包。
pub const COLOR_THEMES_DIR: &str = "color-themes";
pub const COLOR_THEMES_KEY: &str = "bundled:color-themes";
/// 闪电加速拓展包。
pub const RELAY_FAST_DIR: &str = "relay-fast";
pub const RELAY_FAST_KEY: &str = "bundled:relay-fast";

/// 改成官方拓展包的内置拓展：(原内置拓展 id, 接替它的官方拓展包 key)。第三方拓展包清单里
/// `replaces` 写原 id 仍然有效，它启用时对应的官方拓展包让位（见 `UserScriptManager` 的扫描）。
pub const RETIRED_BUILTINS: &[(&str, &str)] = &[("usage-statusline", USAGE_STATUSLINE_KEY)];

/// 原内置拓展 id 现在由哪个官方拓展包接替。
pub fn retired_builtin_key(id: &str) -> Option<&'static str> {
    RETIRED_BUILTINS.iter().find(|(retired, _)| *retired == id).map(|(_, key)| *key)
}

const USAGE_STATUSLINE_MANIFEST: &str = include_str!("../../../assets/extensions/usage-statusline/codexpp.json");
const USAGE_STATUSLINE_ENGINE: &str = include_str!("../../../assets/extensions/usage-statusline/statusline.js");
const USAGE_STATUSLINE_MAIN: &str = include_str!("../../../assets/extensions/usage-statusline/main.js");
const MEMORY_GUARD_MANIFEST: &str = include_str!("../../../assets/extensions/memory-guard/codexpp.json");
const MEMORY_GUARD_ENGINE: &str = include_str!("../../../assets/extensions/memory-guard/guard.js");
const MEMORY_GUARD_MAIN: &str = include_str!("../../../assets/extensions/memory-guard/main.js");
const REPLY_SUGGESTIONS_MANIFEST: &str = include_str!("../../../assets/extensions/reply-suggestions/codexpp.json");
const REPLY_SUGGESTIONS_MAIN: &str = include_str!("../../../assets/extensions/reply-suggestions/main.js");
const COLOR_THEMES_MANIFEST: &str = include_str!("../../../assets/extensions/color-themes/codexpp.json");
const COLOR_THEMES_PALETTES: &str = include_str!("../../../assets/extensions/color-themes/themes.js");
const COLOR_THEMES_PALETTE_TOOLS: &str = include_str!("../../../assets/extensions/color-themes/palette.js");
const COLOR_THEMES_MAIN: &str = include_str!("../../../assets/extensions/color-themes/main.js");
const RELAY_FAST_MANIFEST: &str = include_str!("../../../assets/extensions/relay-fast/codexpp.json");
const RELAY_FAST_ENGINE: &str = include_str!("../../../assets/extensions/relay-fast/engine.js");
const RELAY_FAST_MAIN: &str = include_str!("../../../assets/extensions/relay-fast/main.js");
const RELAY_FAST_CATALOG_SYNC: &str = include_str!("../../../assets/extensions/relay-fast/lib/catalog-sync.mjs");
const RELAY_FAST_LAUNCH_BEFORE: &str = include_str!("../../../assets/extensions/relay-fast/launch/before.mjs");
const RELAY_FAST_BACKEND_MAIN: &str = include_str!("../../../assets/extensions/relay-fast/backend/main.mjs");

/// 用量状态栏拓展包的全部文件。
pub fn usage_statusline_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", USAGE_STATUSLINE_MANIFEST.as_bytes().to_vec()),
        ("statusline.js", USAGE_STATUSLINE_ENGINE.as_bytes().to_vec()),
        ("main.js", USAGE_STATUSLINE_MAIN.as_bytes().to_vec()),
    ]
}

/// 内存守护拓展包的全部文件。
pub fn memory_guard_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", MEMORY_GUARD_MANIFEST.as_bytes().to_vec()),
        ("guard.js", MEMORY_GUARD_ENGINE.as_bytes().to_vec()),
        ("main.js", MEMORY_GUARD_MAIN.as_bytes().to_vec()),
    ]
}

/// 后续建议拓展包的全部文件。
pub fn reply_suggestions_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", REPLY_SUGGESTIONS_MANIFEST.as_bytes().to_vec()),
        ("main.js", REPLY_SUGGESTIONS_MAIN.as_bytes().to_vec()),
    ]
}

/// 配色主题拓展包的全部文件。
pub fn color_themes_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", COLOR_THEMES_MANIFEST.as_bytes().to_vec()),
        ("palette.js", COLOR_THEMES_PALETTE_TOOLS.as_bytes().to_vec()),
        ("themes.js", COLOR_THEMES_PALETTES.as_bytes().to_vec()),
        ("main.js", COLOR_THEMES_MAIN.as_bytes().to_vec()),
    ]
}

/// 闪电加速拓展包的全部文件。
pub fn relay_fast_files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("codexpp.json", RELAY_FAST_MANIFEST.as_bytes().to_vec()),
        ("engine.js", RELAY_FAST_ENGINE.as_bytes().to_vec()),
        ("main.js", RELAY_FAST_MAIN.as_bytes().to_vec()),
        ("lib/catalog-sync.mjs", RELAY_FAST_CATALOG_SYNC.as_bytes().to_vec()),
        ("launch/before.mjs", RELAY_FAST_LAUNCH_BEFORE.as_bytes().to_vec()),
        ("backend/main.mjs", RELAY_FAST_BACKEND_MAIN.as_bytes().to_vec()),
    ]
}

/// 全部官方拓展包：(目录名, 包内文件)。
pub fn packages() -> Vec<(&'static str, Vec<(&'static str, Vec<u8>)>)> {
    vec![
        (USAGE_STATUSLINE_DIR, usage_statusline_files()),
        (MEMORY_GUARD_DIR, memory_guard_files()),
        (REPLY_SUGGESTIONS_DIR, reply_suggestions_files()),
        (COLOR_THEMES_DIR, color_themes_files()),
        (RELAY_FAST_DIR, relay_fast_files()),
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

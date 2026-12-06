use serde_json::{Value, json};

use crate::settings::BackendSettings;

const RENDERER_SCRIPT: &str = include_str!("../../../assets/inject/renderer-inject.js");
const API_QUOTA_GATE_SCRIPT: &str = include_str!("../../../assets/inject/api-quota-gate.js");
const NATIVE_FAST_UNLOCK_SCRIPT: &str = concat!(
    include_str!("../../../assets/inject/native-fast-unlock.js"),
    "\n",
    include_str!("../../../assets/inject/native-fast-rspack.js"),
);
pub(crate) const NATIVE_THREAD_GOAL_SCRIPT: &str =
    include_str!("../../../assets/inject/native-thread-goal.js");
pub const DIAGNOSTIC_BUILD_ID: &str = "diag-20260518-1";

pub fn renderer_script() -> &'static str {
    RENDERER_SCRIPT
}

pub fn api_quota_gate_script() -> &'static str {
    API_QUOTA_GATE_SCRIPT
}

pub fn native_fast_unlock_script() -> &'static str {
    NATIVE_FAST_UNLOCK_SCRIPT
}

pub fn injection_script(helper_port: u16) -> String {
    injection_script_with_settings(helper_port, &BackendSettings::default())
}

pub fn hide_official_usage_alert_config(settings: &BackendSettings) -> bool {
    let profile = settings.active_relay_profile();
    profile.relay_mode == crate::settings::RelayMode::Official && profile.official_mix_api_key
}

/// Statsig 已知开关清单（中文说明 + 默认是否覆盖），见 assets/statsig-gates.json。
const STATSIG_GATES_JSON: &str = include_str!("../assets/statsig-gates.json");

/// 已知开关清单：`[{ id, title, description, defaultOverride, risk, note? }]`。
///
/// Feature Lab 的「Statsig 开关」页签按它列出开关；`defaultOverride: true` 的项就是
/// 总开关打开时默认强制打开的闸门。解析失败（只可能是改坏了 JSON）时返回空清单，测试会兜住。
pub fn statsig_gate_catalog() -> Vec<Value> {
    serde_json::from_str::<Value>(STATSIG_GATES_JSON)
        .ok()
        .and_then(|value| value.get("gates").and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

/// Statsig 界面增强的注入配置。
///
/// 只包含「纯客户端」的远程开关：隐藏升级/额度推销、放宽网络与流式超时、补开记忆，
/// 以及原生界面里已经存在但默认灰度不到的功能（消息队列、时间线、侧聊 attach）。
/// 服务端校验的能力（云端任务、真实配额）不在这里，也改不动。
///
/// `gates` 只放默认覆盖项；用户在 Feature Lab 里逐项改的覆盖存在
/// `codexAppStatsigGateOverrides`，页面从后端设置实时读、叠加在 `gates` 上，不用重新注入。
pub fn statsig_overrides_config(settings: &BackendSettings) -> Value {
    let catalog = statsig_gate_catalog();
    let gates = catalog
        .iter()
        .filter(|entry| entry.get("defaultOverride") == Some(&Value::Bool(true)))
        .filter_map(|entry| entry.get("id").and_then(Value::as_str))
        .map(|id| (id.to_string(), Value::Bool(true)))
        .collect::<serde_json::Map<String, Value>>();
    json!({
        "enabled": settings.codex_app_statsig_overrides,
        // 布尔闸门：值为 true 时强制打开（来自清单里 defaultOverride=true 的项）。
        "gates": gates,
        // Feature Lab 用的已知开关清单（中文说明、风险、默认值）。
        "gateCatalog": catalog,
        // 实验按 key 覆盖，未列出的 key 保持远端下发值。
        "experiments": {},
        // Layer 按 key 覆盖（例如 1574672957 的自定义指令层）。
        "layers": {},
        // 动态配置：按 key 覆盖，未列出的 key 保持远端下发值。
        "dynamicConfigs": {
            // 网络重试：更耐心的退避，弱网下少断流
            "3165814200": {
                "MIN_RETRY_INTERVAL": 400,
                "MAX_RETRY_INTERVAL": 8000,
                "RETRY_FACTOR": 1.6,
                "MAX_RETRY_COUNT": 15
            },
            // SSE 首包 / 字节间隔超时
            "3608673692": {
                "sse_initial_open_timeout_ms": 90000,
                "sse_between_bytes_timeout_ms": 90000
            },
            // WebSocket 空闲超时
            "339548201": {
                "websocket_initial_idle_timeout_ms": 15000,
                "websocket_idle_timeout_ms": 45000
            },
            // 记忆：只打开 Statsig 侧开关；Codex 本体的 features.memories 仍需另开
            "2808262316": { "enabled": true }
        }
    })
}

fn renderer_after_document_ready(script: &str) -> String {
    format!(
        "(()=>{{const start=()=>{{{script}\n}};if(document.body)start();else document.addEventListener('DOMContentLoaded',start,{{once:true}});}})();"
    )
}

pub fn injection_script_with_settings(helper_port: u16, settings: &BackendSettings) -> String {
    let helper_url = format!("http://127.0.0.1:{helper_port}");
    let instance_label = std::env::var("CODEX_PLUS_INSTANCE_LABEL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            std::env::var("CODEX_PLUS_INSTANCE_ID")
                .ok()
                .filter(|value| !value.trim().is_empty())
        });
    let instance_identity = instance_label
        .as_deref()
        .and_then(|value| serde_json::to_string(value).ok())
        .map(|value| format!("window.__CODEX_PLUS_INSTANCE_LABEL__ = {value};\n"))
        .unwrap_or_default();
    let statsig_overrides = statsig_overrides_config(settings);
    let hide_official_usage_alert = hide_official_usage_alert_config(settings);
    // 注入脚本同时登记为新文档脚本，桥接连接又总是先发 Page.enable（见 bridge::install_bridge），
    // 所以页面每次刷新它都会在根节点建立之前执行一次：DOM 增强必须等文档就绪，不能访问空的根节点。
    // 实时注入时 body 已在，包这一层等于立即执行。
    let renderer_runtime = renderer_after_document_ready(renderer_script());
    format!(
        "{}window.__CODEX_SESSION_DELETE_HELPER__ = {};\nwindow.__CODEX_PLUS_VERSION__ = {};\nwindow.__CODEX_PLUS_BUILD__ = {};\nwindow.__CODEX_PLUS_STATSIG_OVERRIDES__ = {};\nwindow.__CODEX_PLUS_HIDE_OFFICIAL_USAGE_ALERT__ = {};\n{}",
        instance_identity,
        serde_json::to_string(&helper_url).expect("helper URL should serialize"),
        serde_json::to_string(crate::version::VERSION).expect("version should serialize"),
        serde_json::to_string(DIAGNOSTIC_BUILD_ID).expect("build id should serialize"),
        serde_json::to_string(&statsig_overrides)
            .expect("statsig overrides config should serialize"),
        serde_json::to_string(&hide_official_usage_alert)
            .expect("usage alert config should serialize"),
        format!(
            "{}\n{}\n{}",
            include_str!("../../../assets/inject/composer-readiness.js"),
            format!(
                "{}\nwindow.__codexPlusNativeFastUnlock.runtime.update({});",
                native_fast_unlock_script(),
                json!(crate::native_fast::runtime_settings(settings)),
            ),
            format!("{}\n{}", NATIVE_THREAD_GOAL_SCRIPT, renderer_runtime)
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_fast_renderer_waits_for_dom_and_reinjection_runs_immediately() {
        let wrapped = renderer_after_document_ready("window.started=(window.started||0)+1;");
        let test = format!(r#"
          const vm=require('node:vm'),assert=require('node:assert/strict');
          for(const ready of [false,true]){{
            let listener;
            const window={{}},document={{body:ready?{{}}:null,addEventListener:(name,callback,options)=>{{
              assert.equal(name,'DOMContentLoaded');assert.equal(options.once,true);listener=callback;
            }}}};
            vm.runInNewContext({},{{window,document}});
            assert.equal(window.started,ready?1:undefined);
            if(!ready){{document.body={{}};listener();assert.equal(window.started,1);}}
          }}
        "#, serde_json::to_string(&wrapped).unwrap());
        let output = std::process::Command::new("node").arg("-e").arg(test).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    }

    /// 桥接连接总是先发 Page.enable，注入脚本每次页面刷新都会在根节点建立之前执行：
    /// 不管开没开原生 Fast，页面脚本都得包在「等文档就绪」里，且只出现这一份。
    /// 没包的话它在空的根节点上直接抛错，刷新后 window.codexPlus 就没了，要等看门狗重新注入。
    #[test]
    fn renderer_in_injection_always_waits_for_document_ready() {
        let wrapped = renderer_after_document_ready(renderer_script());
        for native_fast in [false, true] {
            let mut settings = BackendSettings::default();
            settings.codex_app_native_fast_unlock = native_fast;
            let script = injection_script_with_settings(57321, &settings);
            assert!(script.contains(&wrapped), "native_fast={native_fast}");
            assert_eq!(script.matches(renderer_script()).count(), 1, "native_fast={native_fast}");
        }
    }






    #[test]
    fn injection_does_not_project_retired_plugin_cache() {
        let script = injection_script_with_settings(57321, &BackendSettings::default());
        assert!(!script.contains("window.__CODEX_PLUS_PLUGIN_MARKETPLACES__ ="));
    }
}

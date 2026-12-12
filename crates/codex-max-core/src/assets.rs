use crate::settings::BackendSettings;

// 静态文本首次请求时解压一次。构建脚本已逐字节校验 UTF-8 及往返结果。
macro_rules! packed_text {
    ($file:literal) => {{
        static TEXT: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
            let packed = include_bytes!(concat!(env!("OUT_DIR"), "/", $file, ".zst"));
            let bytes = zstd::stream::decode_all(&packed[..]).expect("invalid embedded zstd data");
            String::from_utf8(bytes).expect("invalid embedded UTF-8")
        });
        TEXT.as_str()
    }};
}
pub(crate) use packed_text;

pub const DIAGNOSTIC_BUILD_ID: &str = "diag-20260518-1";

pub fn renderer_script() -> &'static str {
    packed_text!("renderer")
}

pub fn injection_script(helper_port: u16) -> String {
    injection_script_with_settings(helper_port, &BackendSettings::default())
}

fn renderer_after_document_ready(script: &str) -> String {
    format!(
        "(()=>{{const start=()=>{{{script}\n}};if(document.body)start();else document.addEventListener('DOMContentLoaded',start,{{once:true}});}})();"
    )
}

pub fn injection_script_with_settings(helper_port: u16, _settings: &BackendSettings) -> String {
    let helper_url = format!("http://127.0.0.1:{helper_port}");
    // 注入脚本同时登记为新文档脚本，桥接连接又总是先发 Page.enable（见 bridge::install_bridge），
    // 所以页面每次刷新它都会在根节点建立之前执行一次：DOM 增强必须等文档就绪，不能访问空的根节点。
    // 实时注入时 body 已在，包这一层等于立即执行。
    let renderer_runtime = renderer_after_document_ready(renderer_script());
    format!(
        "window.__CODEX_SESSION_DELETE_HELPER__ = {};\nwindow.__CODEX_PLUS_VERSION__ = {};\nwindow.__CODEX_PLUS_BUILD__ = {};\n{}",
        serde_json::to_string(&helper_url).expect("helper URL should serialize"),
        serde_json::to_string(crate::version::VERSION).expect("version should serialize"),
        serde_json::to_string(DIAGNOSTIC_BUILD_ID).expect("build id should serialize"),
        format!(
            "{}\n{}",
            include_str!("../../../assets/inject/composer-readiness.js"),
            renderer_runtime
        ),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_resources_match_source_and_share_storage() {
        assert_eq!(renderer_script(), include_str!("../../../assets/inject/renderer-inject.js"));
        assert_eq!(renderer_script().as_ptr(), renderer_script().as_ptr());
        assert_eq!(packed_text!("remote-control"), include_str!("../assets/remote-control/index.html"));
        assert_eq!(packed_text!("creator-guide"), include_str!("../../../assets/extension-creator/guide.md"));
        assert_eq!(packed_text!("creator-inspect"), include_str!("../../../assets/extension-creator/inspect.js"));
        assert_eq!(packed_text!("extension-api"), include_str!("../../../assets/inject/renderer-inject/91-extension-api.js"));
    }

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
        let script = injection_script_with_settings(57321, &BackendSettings::default());
        assert!(script.contains(&wrapped));
        assert_eq!(script.matches(renderer_script()).count(), 1);
    }

    #[test]
    fn injection_does_not_project_retired_plugin_cache() {
        let script = injection_script_with_settings(57321, &BackendSettings::default());
        assert!(!script.contains("window.__CODEX_PLUS_PLUGIN_MARKETPLACES__ ="));
    }
}

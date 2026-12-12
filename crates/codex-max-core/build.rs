//! 只压缩原本就嵌在宿主里的静态文本，构建无需获取拓展仓。
use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    for (name, source) in [
        ("renderer", "../../assets/inject/renderer-inject.js"),
        ("remote-control", "assets/remote-control/index.html"),
        ("creator-guide", "../../assets/extension-creator/guide.md"),
        (
            "creator-inspect",
            "../../assets/extension-creator/inspect.js",
        ),
        (
            "extension-api",
            "../../assets/inject/renderer-inject/91-extension-api.js",
        ),
    ] {
        println!("cargo:rerun-if-changed={source}");
        let data = fs::read_to_string(source).unwrap_or_else(|e| panic!("{source}: {e}"));
        let packed = zstd::stream::encode_all(data.as_bytes(), 12).expect("compress embedded text");
        assert_eq!(
            zstd::stream::decode_all(&packed[..]).unwrap(),
            data.as_bytes()
        );
        fs::write(out.join(format!("{name}.zst")), packed).expect("write embedded text");
    }
}

//! 管理器侧栏里的 Agent 列表：现在只有 Codex。
//!
//! 设置里的 `activeTool` 仍按字符串存；旧版本写进去的 `claude` / `grok` 读成 `Unknown`，
//! 管理器会退回 Codex。

use std::path::PathBuf;

/// 工具标识。`Unknown` 兜底任何本版本不认识的值，保证旧设置照常解析。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub enum ToolId {
    #[default]
    Codex,
    Unknown(String),
}

impl ToolId {
    pub fn as_str(&self) -> &str {
        match self {
            Self::Codex => "codex",
            Self::Unknown(value) => value.as_str(),
        }
    }

    pub fn parse(value: &str) -> Self {
        match value.trim() {
            "codex" => Self::Codex,
            other => Self::Unknown(other.to_string()),
        }
    }
}

impl serde::Serialize for ToolId {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> serde::Deserialize<'de> for ToolId {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        Ok(Self::parse(&value))
    }
}

/// 工具的静态元信息，供侧栏渲染。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub id: ToolId,
    pub name: String,
    /// 该工具的配置根目录（Codex 是 CODEX_HOME）。
    pub home_dir: String,
    /// 是否可以在管理器中打开该工具的管理页。
    pub switchable: bool,
}

pub const TOOL_CODEX_NAME: &str = "Codex";

pub fn tool_home_dir() -> PathBuf {
    crate::codex_home::default_codex_home_dir()
}

pub fn tool_specs() -> Vec<ToolSpec> {
    vec![ToolSpec {
        id: ToolId::Codex,
        name: TOOL_CODEX_NAME.to_string(),
        home_dir: tool_home_dir().to_string_lossy().to_string(),
        switchable: true,
    }]
}

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use anyhow::Context;
use fs2::FileExt;
use sha2::{Digest, Sha256};
use serde_json::{Map, Value};

use crate::tools::ToolId;

type SettingsChangeListener = Box<dyn Fn() + Send + Sync>;

/// 管理器之外（Codex 设置页经桥接 `/settings/set`）写入设置后的通知钩子。
/// core 不依赖 Tauri：管理器启动时注册监听，再转成界面事件让主窗口重新读取。
/// 管理器自己的保存不走这里，免得刷新冲掉它尚未保存的编辑。
static EXTERNAL_SETTINGS_CHANGE_LISTENER: std::sync::Mutex<Option<SettingsChangeListener>> =
    std::sync::Mutex::new(None);

pub fn set_external_settings_change_listener(listener: impl Fn() + Send + Sync + 'static) {
    if let Ok(mut slot) = EXTERNAL_SETTINGS_CHANGE_LISTENER.lock() {
        *slot = Some(Box::new(listener));
    }
}

pub fn notify_external_settings_change() {
    if let Ok(slot) = EXTERNAL_SETTINGS_CHANGE_LISTENER.lock() {
        if let Some(listener) = slot.as_ref() {
            listener();
        }
    }
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BackendSettings {
    /// 读取快照的版本，只用于条件保存，不写入 settings.json。
    #[serde(rename = "revision", default, skip_serializing_if = "String::is_empty")]
    pub settings_revision: String,
    #[serde(rename = "codexAppPath", default)]
    pub codex_app_path: String,
    /// 自动接管官方 App：开启后用户自己双击启动官方 App 时由 codex-max 接管并注入。
    #[serde(rename = "codexAppAutoTakeover", default)]
    pub codex_app_auto_takeover: bool,
    /// 已在运行的官方 App 没有调试端口时、「疑似有人在用」的策略：
    /// `defer`（默认：先不动，等空闲或用户手动触发）或 `immediate`（立即重启接管）。
    ///
    /// 显式写默认值而不是留空串：留空串虽然 `ActivePolicy::parse` 也按 `defer` 处理，
    /// 但读配置的人（以及前端默认值）会以为「没设置」，两边容易漂移。
    #[serde(
        rename = "codexAppAutoTakeoverWhenActive",
        default = "default_auto_takeover_when_active"
    )]
    pub codex_app_auto_takeover_when_active: String,
    #[serde(rename = "codexExtraArgs", default)]
    pub codex_extra_args: Vec<String>,
    /// 「启动前修复会话索引」：扫描 rollout 补 `thread_items` 投影，纯增量、不改 provider。
    /// 此前由 providerSyncEnabled 顺带门控（#2846）；默认开，历史「修复历史会话」用户不受影响。
    #[serde(
        rename = "sessionIndexRepairEnabled",
        default = "default_session_index_repair_enabled"
    )]
    pub session_index_repair_enabled: bool,
    #[serde(rename = "enhancementsEnabled", default = "default_true")]
    pub enhancements_enabled: bool,
    /// 管理器启动时及运行期间自动检查 codex-max 更新（#1272）。默认开；
    /// 关闭后只在用户手动点「检查更新」时联网检查。
    #[serde(rename = "updateAutoCheck", default = "default_true")]
    pub update_auto_check: bool,
    /// 检查到新版本时在后台把安装包下好，但不安装；用户点「安装」才安装。默认开。
    #[serde(rename = "updateAutoDownload", default = "default_true")]
    pub update_auto_download: bool,
    /// 用户在更新提示里选择「跳过此版本」的版本号（#1272）。只压制该版本及更低版本的自动提示，
    /// 出现更高版本时重新提示；手动检查不受影响。空串表示没有跳过。
    #[serde(rename = "updateSkippedVersion", default)]
    pub update_skipped_version: String,
    /// 启动 Codex 时透传 `CODEX_APP_SERVER_FORCE_CLI=1`，跳过云端 durable 会话连接，
    /// 避免纯 API / 未登录 ChatGPT 模式下打开 Codex 设置触发高频重连卡死（#3435）。
    #[serde(rename = "codexAppSkipCloudSession", default)]
    pub codex_app_skip_cloud_session: bool,
    #[serde(rename = "codexAppSessionDelete", default = "default_true")]
    pub codex_app_session_delete: bool,
    /// 快速删除（#48）：本地会话删除时跳过确认弹窗；远端会话仍强制确认。默认关。
    #[serde(rename = "codexAppSessionDeleteSkipConfirm", default)]
    pub codex_app_session_delete_skip_confirm: bool,
    #[serde(rename = "codexAppSideChatSave", default = "default_true")]
    pub codex_app_side_chat_save: bool,
    #[serde(rename = "codexAppMarkdownExport", default = "default_true")]
    pub codex_app_markdown_export: bool,
    // 默认开启：纯展示层状态栏，不改变 Codex 的请求内容与本地数据，误开没有副作用。
    #[serde(rename = "codexAppUsageStatusLine", default = "default_true")]
    pub codex_app_usage_status_line: bool,
    /// 本机用量历史默认关闭，仅显式开启后允许只读查询。
    #[serde(rename = "usageHistoryEnabled", default)]
    pub usage_history_enabled: bool,
    #[serde(rename = "codexAppThreadIdBadge", default)]
    pub codex_app_thread_id_badge: bool,
    #[serde(rename = "codexAppConversationView", default)]
    pub codex_app_conversation_view: bool,
    #[serde(rename = "codexAppThreadScrollRestore", default = "default_true")]
    pub codex_app_thread_scroll_restore: bool,
    #[serde(rename = "codexAppNativeMenuPlacement", default = "default_true")]
    pub codex_app_native_menu_placement: bool,
    #[serde(rename = "codexAppCapacityAutoRetry", default)]
    pub codex_app_capacity_auto_retry: bool,
    #[serde(rename = "codexAppTurnRewind", default)]
    pub codex_app_turn_rewind: bool,
    #[serde(rename = "weixinConnectEnabled", default)]
    pub weixin_connect_enabled: bool,
    #[serde(
        rename = "weixinConnectBaseUrl",
        default = "default_weixin_connect_base_url"
    )]
    pub weixin_connect_base_url: String,
    #[serde(rename = "weixinConnectToken", default)]
    pub weixin_connect_token: String,
    #[serde(rename = "weixinConnectAccountId", default)]
    pub weixin_connect_account_id: String,
    #[serde(rename = "weixinConnectAllowFrom", default)]
    pub weixin_connect_allow_from: String,
    #[serde(rename = "weixinConnectAllowOutboundAttachments", default)]
    pub weixin_connect_allow_outbound_attachments: bool,
    #[serde(rename = "weixinConnectRouteTag", default)]
    pub weixin_connect_route_tag: String,
    #[serde(rename = "weixinConnectWorkDir", default)]
    pub weixin_connect_work_dir: String,
    #[serde(rename = "weixinConnectModel", default)]
    pub weixin_connect_model: String,
    #[serde(rename = "weixinConnectReasoningEffort", default)]
    pub weixin_connect_reasoning_effort: String,
    #[serde(rename = "weixinConnectProjectId", default)]
    pub weixin_connect_project_id: String,
    #[serde(
        rename = "weixinConnectSandbox",
        default = "default_weixin_connect_sandbox"
    )]
    pub weixin_connect_sandbox: String,
    #[serde(rename = "weixinConnectCodexPath", default)]
    pub weixin_connect_codex_path: String,
    /// 扫码绑定的本人（微信 ilink_user_id）：只有本人能在微信里用加加、审批。
    #[serde(rename = "weixinConnectLinkedUserId", default)]
    pub weixin_connect_linked_user_id: String,
    /// 微信联系人没自己选过模式时用哪种：`jiajia`（加加，默认）或 `direct`（直连 Codex 会话）。
    #[serde(
        rename = "weixinConnectDefaultMode",
        default = "default_weixin_connect_mode"
    )]
    pub weixin_connect_default_mode: String,
    /// 加加的事件（等审批、出错、跑完）在没在对话时也推到微信。默认关。
    #[serde(rename = "weixinConnectPushToWeixin", default)]
    pub weixin_connect_push_to_weixin: bool,
    /// UI 顶栏当前聚焦的工具。只影响管理器的展示，不影响 Codex 的启动配置。
    #[serde(rename = "activeTool", default)]
    pub active_tool: ToolId,
    /// 「服务器」页里被隐藏的 SSH 主机（按 Codex 的 hostId 记录）。只是展示偏好。
    #[serde(rename = "hiddenServers", default)]
    pub hidden_servers: Vec<String>,
    /// 已从面板删除、但 Codex 当时正在运行因而还没写回全局状态的连接（hostId）。
    /// 下次启动 Codex 前由启动链路应用，避免被运行中的 Codex 用内存状态覆盖。
    #[serde(rename = "pendingRemovedServers", default)]
    pub pending_removed_servers: Vec<String>,
    /// SSH 连接守护连续失败多少次后自动暂停（默认 3，允许 1..=20）。
    #[serde(
        rename = "sshConnectionGuardMaxFailures",
        default = "default_ssh_guard_max_failures"
    )]
    pub ssh_connection_guard_max_failures: u8,
}

impl Default for BackendSettings {
    fn default() -> Self {
        Self {
            settings_revision: String::new(),
            codex_app_path: String::new(),
            codex_app_auto_takeover: false,
            codex_app_auto_takeover_when_active: default_auto_takeover_when_active(),
            codex_extra_args: Vec::new(),
            session_index_repair_enabled: default_session_index_repair_enabled(),
            enhancements_enabled: true,
            update_auto_check: true,
            update_auto_download: true,
            update_skipped_version: String::new(),
            codex_app_skip_cloud_session: false,
            codex_app_session_delete: true,
            codex_app_session_delete_skip_confirm: false,
            codex_app_side_chat_save: true,
            codex_app_markdown_export: true,
            codex_app_usage_status_line: true,
            usage_history_enabled: false,
            codex_app_thread_id_badge: false,
            codex_app_conversation_view: false,
            codex_app_thread_scroll_restore: true,
            codex_app_native_menu_placement: true,
            codex_app_capacity_auto_retry: false,
            codex_app_turn_rewind: false,
            weixin_connect_enabled: false,
            weixin_connect_base_url: default_weixin_connect_base_url(),
            weixin_connect_token: String::new(),
            weixin_connect_account_id: String::new(),
            weixin_connect_allow_from: String::new(),
            weixin_connect_allow_outbound_attachments: false,
            weixin_connect_route_tag: String::new(),
            weixin_connect_work_dir: String::new(),
            weixin_connect_model: String::new(),
            weixin_connect_reasoning_effort: String::new(),
            weixin_connect_project_id: String::new(),
            weixin_connect_sandbox: default_weixin_connect_sandbox(),
            weixin_connect_codex_path: String::new(),
            weixin_connect_linked_user_id: String::new(),
            weixin_connect_default_mode: default_weixin_connect_mode(),
            weixin_connect_push_to_weixin: false,
            active_tool: ToolId::Codex,
            hidden_servers: Vec::new(),
            pending_removed_servers: Vec::new(),
            ssh_connection_guard_max_failures: default_ssh_guard_max_failures(),
        }
    }
}

pub fn default_true() -> bool {
    true
}

pub fn default_ssh_guard_max_failures() -> u8 {
    3
}

/// 「启动前修复会话索引」默认开：纯增量补投影，不修配置、不动 provider。
/// 只有用户显式关掉才停（issue #2846 把「修复历史会话」和「供应商同步」拆开后，
/// 关掉 provider sync 不该连索引修复也一起停）。
fn default_session_index_repair_enabled() -> bool {
    true
}

/// 「疑似有人在用」的默认策略：先不动，等空闲或用户手动触发。
pub fn default_auto_takeover_when_active() -> String {
    crate::auto_takeover::ActivePolicy::Defer.as_str().to_string()
}

fn default_weixin_connect_base_url() -> String {
    crate::connect::DEFAULT_WEIXIN_BASE_URL.to_string()
}

fn default_weixin_connect_sandbox() -> String {
    "read-only".to_string()
}

fn default_weixin_connect_mode() -> String {
    "jiajia".to_string()
}

/// 本地协议代理请求体默认上限：128 MiB。
///
/// 依据：1M 上下文窗口的长会话（历史里带 Computer Use 截图）实测请求体约 33 MB
/// 且仍在增长，对应 1M tokens 约 50 MB；旧的 32 MiB 硬上限会在正常长会话里直接
/// 返回 413 并中断对话。128 MiB 给 1M 窗口留出约 2.5 倍余量。
pub const DEFAULT_HELPER_MAX_REQUEST_BODY_MIB: u32 = 128;
/// 请求体上限下限：低于 32 MiB 会误伤正常请求。
pub const MIN_HELPER_MAX_REQUEST_BODY_MIB: u32 = 32;
/// 请求体上限上限：helper 会整段缓冲请求体，再高内存开销不可控。
pub const MAX_HELPER_MAX_REQUEST_BODY_MIB: u32 = 512;

pub fn normalize_codex_extra_args(args: &[String]) -> Vec<String> {
    args.iter()
        .map(|arg| arg.trim())
        .filter(|arg| !arg.is_empty())
        .map(ToString::to_string)
        .collect()
}

#[derive(Debug, Clone)]
pub struct SettingsStore {
    path: PathBuf,
}

struct SettingsFileLock(File);

impl Drop for SettingsFileLock {
    fn drop(&mut self) {
        // 并发启动子进程可能继承句柄；事务结束时主动解锁，不能只等最后一个句柄关闭。
        let _ = FileExt::unlock(&self.0);
    }
}

/// 配置不应承载无界的转义膨胀或文件内容。超限时只报错，不覆盖原文件。
pub const MAX_SETTINGS_FILE_BYTES: usize = 16 * 1024 * 1024;

fn serialize_settings_bounded(value: &impl serde::Serialize) -> anyhow::Result<Vec<u8>> {
    struct BoundedWriter(Vec<u8>);
    impl Write for BoundedWriter {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if bytes.len() > MAX_SETTINGS_FILE_BYTES.saturating_sub(self.0.len()) {
                return Err(std::io::Error::other(
                    "settings 超过 16 MiB 上限，原文件未修改",
                ));
            }
            self.0.extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut writer = BoundedWriter(Vec::new());
    serde_json::to_writer_pretty(&mut writer, value)?;
    Ok(writer.0)
}

impl Default for SettingsStore {
    fn default() -> Self {
        Self::new(crate::paths::default_settings_path())
    }
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// 与设置提交串行绑定，不能让启动时加载的旧授权跨过后续撤销。
    pub fn weixin_outbound_policy(
        &self,
        config: &crate::connect::WeixinConnectConfig,
        stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> anyhow::Result<crate::connect::outbound::OutboundPolicy> {
        let _lock = self.write_lock()?;
        let (settings, outbound_revision) = self.load_outbound_settings()?;
        Ok(crate::connect::outbound::OutboundPolicy::bind_settings(
            self.clone(), config, &settings, &outbound_revision, stop,
        ))
    }

    /// 不读取可能回滚的事务中间值，也不阻塞正在发送附件的异步任务。
    pub(crate) fn try_load_committed(&self) -> anyhow::Result<Option<(BackendSettings, String)>> {
        let file = OpenOptions::new().read(true).write(true).open(self.path.with_extension("json.lock"))?;
        match FileExt::try_lock_shared(&file) {
            Ok(()) => {
                let _lock = SettingsFileLock(file);
                self.load_outbound_settings().map(Some)
            }
            Err(error) if error.kind() == fs2::lock_contended_error().kind() => Ok(None),
            Err(error) => Err(error).context("核验微信附件权限时获取设置读锁失败"),
        }
    }

    // 调用方持有同一个设置锁，授权值与 epoch 必须来自同一次已提交快照。
    fn load_outbound_settings(&self) -> anyhow::Result<(BackendSettings, String)> {
        let settings = self.load()?;
        let raw = self.load_raw_object()?;
        let revision = match raw.get("_weixinOutboundRevision") {
            Some(Value::String(revision)) => revision.clone(),
            None => String::new(),
            _ => anyhow::bail!("微信附件授权版本不是字符串"),
        };
        Ok((settings, revision))
    }

    fn write_lock(&self) -> anyhow::Result<SettingsFileLock> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        // 锁文件保持稳定，不能锁会被 atomic rename 替换的 settings inode。
        let path = self.path.with_extension("json.lock");
        let file = OpenOptions::new().create(true).truncate(false).read(true).write(true).open(path)?;
        file.lock_exclusive().context("获取设置写锁失败")?;
        Ok(SettingsFileLock(file))
    }

    pub fn revision(&self) -> anyhow::Result<String> {
        Ok(settings_revision(self.read_contents()?.as_deref().map(str::as_bytes)))
    }

    fn parse_contents(&self, contents: &str) -> anyhow::Result<BackendSettings> {
        serde_json::from_str(contents).with_context(|| {
            format!(
                "settings {} 解析失败，拒绝退回默认设置以免覆盖用户配置",
                self.path.display()
            )
        })
    }

    pub(crate) fn usage_history_enabled(&self) -> anyhow::Result<bool> {
        match self.read_contents()? {
            Some(contents) => Ok(self.parse_contents(&contents)?.usage_history_enabled),
            None => Ok(BackendSettings::default().usage_history_enabled),
        }
    }

    /// 读取设置。文件不存在时返回默认设置。
    pub fn load(&self) -> anyhow::Result<BackendSettings> {
        let contents = match self.read_contents()? {
            Some(contents) => contents,
            None => {
                let mut settings = BackendSettings::default();
                settings.settings_revision = settings_revision(None);
                return Ok(settings);
            }
        };

        let mut parsed = self.parse_contents(&contents)?;
        parsed.settings_revision = settings_revision(Some(contents.as_bytes()));
        Ok(normalize_settings(parsed))
    }

    pub fn save(&self, settings: &BackendSettings) -> anyhow::Result<()> {
        self.save_versioned(settings).map(|_| ())
    }

    pub fn save_versioned(&self, settings: &BackendSettings) -> anyhow::Result<String> {
        self.save_with_commit(settings, |_| Ok(()))
    }

    /// 持有同一个跨进程锁发布关联产物；失败时仅恢复仍属于本提交的设置。
    pub fn save_with_commit(
        &self,
        settings: &BackendSettings,
        publish: impl FnOnce(&str) -> anyhow::Result<()>,
    ) -> anyhow::Result<String> {
        self.save_with_prepared_commit(settings, |_| Ok(()), publish)
    }

    pub(crate) fn save_with_prepared_commit(
        &self,
        settings: &BackendSettings,
        prepare: impl FnOnce(&str) -> anyhow::Result<()>,
        publish: impl FnOnce(&str) -> anyhow::Result<()>,
    ) -> anyhow::Result<String> {
        let _lock = self.write_lock()?;
        let revision = self.revision()?;
        if settings.settings_revision != revision
            && !(settings.settings_revision.is_empty() && revision == "missing")
        {
            anyhow::bail!("settings_revision_conflict：设置已被其他操作更新，请重载后合并；原文件未修改");
        }
        let before = self.snapshot_raw_bytes()?;
        let bytes = self.prepare_save_bytes(settings)?;
        let committed = settings_revision(Some(&bytes));
        prepare(&committed)?;
        atomic_write(&self.path, &bytes)?;
        if let Err(error) = publish(&committed) {
            if self.revision()? != committed {
                anyhow::bail!("关联产物发布失败：{error}；设置已被外部修改，未覆盖新数据");
            }
            match before {
                Some(bytes) => atomic_write(&self.path, &bytes)?,
                None => { fs::remove_file(&self.path)?; },
            }
            return Err(error).context("关联产物发布失败，设置已恢复");
        }
        Ok(committed)
    }

    fn prepare_save_bytes(&self, settings: &BackendSettings) -> anyhow::Result<Vec<u8>> {
        // 旧文件超限、不可读或 JSON 损坏时拒绝写入，不能把读取失败当成空配置。
        let raw = self.load_raw_object()?;
        // 先限制输入序列化大小，再复制/归一化；转义后的体积也计入预算。
        serialize_settings_bounded(settings)?;
        let mut settings = normalize_settings(settings.clone());
        settings.codex_extra_args = normalize_codex_extra_args(&settings.codex_extra_args);
        let mut next = settings_to_object(&settings);
        next.remove("revision");
        // 完整表单不能擦除新版本或拓展写入的未知字段；profile 以稳定 ID 对齐。
        preserve_unknown_settings_fields(&mut next, &raw)?;
        next.remove("revision");
        update_weixin_outbound_revision(&mut next, &raw);
        serialize_settings_bounded(&Value::Object(next))
    }

    /// 切换事务的原始字节快照，保留未识别字段；不得把读错伪装成缺失文件。
    pub(crate) fn snapshot_raw_bytes(&self) -> anyhow::Result<Option<Vec<u8>>> {
        let Some(contents) = self.read_contents()? else {
            return Ok(None);
        };
        let bytes = contents.into_bytes();
        validate_settings_snapshot(&bytes)?;
        Ok(Some(bytes))
    }

    pub fn update(&self, payload: Value) -> anyhow::Result<BackendSettings> {
        let Value::Object(payload) = payload else {
            return self.load();
        };
        let _lock = self.write_lock()?;
        if let Some(expected) = payload.get("revision") {
            let expected = expected.as_str().ok_or_else(|| anyhow::anyhow!("revision 必须是字符串"))?;
            if expected != self.revision()? {
                anyhow::bail!("settings_revision_conflict：设置已被其他操作更新，补丁未应用");
            }
        }

        serialize_settings_bounded(&payload)?;
        let mut raw = self.load_raw_object()?;
        let original_raw = raw.clone();
        // 已移除的功能不再接受更新；顺便清理旧版本留下的字段。
        for key in RETIRED_SETTINGS_KEYS {
            raw.remove(*key);
        }
        merge_known_setting_fields(&mut raw, &payload);
        serialize_settings_bounded(&raw)?;
        let mut settings = normalize_settings(serde_json::from_value(Value::Object(raw.clone()))?);
        preserve_unknown_settings_fields(&mut raw, &original_raw)?;
        raw.remove("revision");
        update_weixin_outbound_revision(&mut raw, &original_raw);
        let bytes = serialize_settings_bounded(&Value::Object(raw))?;
        atomic_write(&self.path, &bytes)?;
        settings.settings_revision = settings_revision(Some(&bytes));
        Ok(settings)
    }

    fn load_raw_object(&self) -> anyhow::Result<Map<String, Value>> {
        let contents = match self.read_contents()? {
            Some(contents) => contents,
            None => {
                return Ok(settings_to_object(&BackendSettings::default()));
            }
        };

        match serde_json::from_str::<Value>(&contents) {
            Ok(Value::Object(map)) => Ok(map),
            Ok(_) => Err(anyhow::anyhow!(
                "settings {} 顶层不是 JSON 对象，拒绝用默认值覆盖",
                self.path.display()
            )),
            Err(error) => Err(error).with_context(|| {
                format!(
                    "settings {} 解析失败，拒绝用默认值覆盖；请先修复该文件",
                    self.path.display()
                )
            }),
        }
    }

    fn read_contents(&self) -> anyhow::Result<Option<String>> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error).context("failed to open settings"),
        };
        let reject_large_file = || {
            anyhow::anyhow!(
                "settings {} 超过 16 MiB 上限，拒绝读取或覆盖；请保留原文件并先修复",
                self.path.display()
            )
        };
        let length = file.metadata()?.len();
        if length > MAX_SETTINGS_FILE_BYTES as u64 {
            return Err(reject_large_file());
        }
        let mut bytes = Vec::with_capacity(length as usize);
        // metadata 检查后文件仍可能增长，实际读取也必须有上限。
        file.take(MAX_SETTINGS_FILE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > MAX_SETTINGS_FILE_BYTES {
            return Err(reject_large_file());
        }
        Ok(Some(
            String::from_utf8(bytes).context("settings 不是有效 UTF-8，原文件未修改")?,
        ))
    }
}

fn validate_settings_snapshot(bytes: &[u8]) -> anyhow::Result<()> {
    if bytes.len() > MAX_SETTINGS_FILE_BYTES {
        anyhow::bail!("settings 快照超过 16 MiB 上限，原文件未修改");
    }
    if !serde_json::from_slice::<Value>(bytes)
        .context("settings 快照不是有效 JSON，原文件未修改")?
        .is_object()
    {
        anyhow::bail!("settings 快照顶层不是 JSON 对象，原文件未修改");
    }
    Ok(())
}

fn update_weixin_outbound_revision(next: &mut Map<String, Value>, previous: &Map<String, Value>) {
    let changed = [
        "weixinConnectEnabled",
        "weixinConnectAllowOutboundAttachments",
        "weixinConnectAllowFrom",
        "weixinConnectWorkDir",
        "weixinConnectAccountId",
        "weixinConnectToken",
        "weixinConnectBaseUrl",
        "weixinConnectRouteTag",
    ].into_iter().any(|key| {
        let default = match key {
            "weixinConnectEnabled" | "weixinConnectAllowOutboundAttachments" => Value::Bool(false),
            "weixinConnectBaseUrl" => Value::String(crate::connect::DEFAULT_WEIXIN_BASE_URL.to_string()),
            _ => Value::String(String::new()),
        };
        previous.get(key).unwrap_or(&default) != next.get(key).unwrap_or(&default)
    });
    // 只记录授权变更；快速关闭再开启也不能恢复旧 permit，无关保存不影响在途附件。
    next.remove("_settingsCommitId");
    next.remove("_weixinOutboundRevision");
    if changed {
        next.insert("_weixinOutboundRevision".to_string(), Value::String(uuid::Uuid::new_v4().to_string()));
    } else if let Some(revision) = previous.get("_weixinOutboundRevision") {
        next.insert("_weixinOutboundRevision".to_string(), revision.clone());
    }
}

fn merge_known_setting_fields(target: &mut Map<String, Value>, source: &Map<String, Value>) {
    target.remove("codexAppPluginAutoExpand");
    target.remove("computerUseGuardEnabled");
    if let Some(value) = source.get("codexAppPath").and_then(Value::as_str) {
        target.insert("codexAppPath".to_string(), Value::String(value.to_string()));
    }
    // 自动接管的开关与策略也走同一份 settings.json；漏掉这两行会让开关「保存了但没生效」。
    if let Some(value) = source.get("codexAppAutoTakeover").and_then(Value::as_bool) {
        target.insert(
            "codexAppAutoTakeover".to_string(),
            Value::Bool(value),
        );
    }
    if let Some(value) = source
        .get("codexAppAutoTakeoverWhenActive")
        .and_then(Value::as_str)
    {
        target.insert(
            "codexAppAutoTakeoverWhenActive".to_string(),
            Value::String(value.to_string()),
        );
    }
    if let Some(value) = source.get("codexExtraArgs").and_then(Value::as_array) {
        let args = value
            .iter()
            .filter_map(Value::as_str)
            .map(ToString::to_string)
            .collect::<Vec<_>>();
        target.insert(
            "codexExtraArgs".to_string(),
            Value::Array(
                normalize_codex_extra_args(&args)
                    .into_iter()
                    .map(Value::String)
                    .collect(),
            ),
        );
    }
    // issue #2846：新拆出的「启动前修复会话索引」也要进 /settings/set 白名单，
    // 否则从 Codex 设置页改这个开关会被静默丢弃。
    if let Some(value) = source
        .get("sessionIndexRepairEnabled")
        .and_then(Value::as_bool)
    {
        target.insert("sessionIndexRepairEnabled".to_string(), Value::Bool(value));
    }
    // codex-max 更新提醒偏好（#1272）：「跳过此版本」由管理器单独写入，必须在白名单里。
    merge_bool_setting(target, source, "updateAutoCheck");
    merge_bool_setting(target, source, "updateAutoDownload");
    if let Some(value) = source.get("updateSkippedVersion").and_then(Value::as_str) {
        target.insert(
            "updateSkippedVersion".to_string(),
            Value::String(value.trim().to_string()),
        );
    }
    if let Some(value) = source.get("enhancementsEnabled").and_then(Value::as_bool) {
        target.insert("enhancementsEnabled".to_string(), Value::Bool(value));
    }
    merge_bool_setting(target, source, "codexAppSkipCloudSession");
    merge_bool_setting(target, source, "codexAppSessionDelete");
    merge_bool_setting(target, source, "codexAppSessionDeleteSkipConfirm");
    merge_bool_setting(target, source, "codexAppSideChatSave");
    merge_bool_setting(target, source, "codexAppMarkdownExport");
    merge_bool_setting(target, source, "codexAppUsageStatusLine");
    merge_bool_setting(target, source, "usageHistoryEnabled");
    merge_bool_setting(target, source, "codexAppThreadIdBadge");
    merge_bool_setting(target, source, "codexAppConversationView");
    merge_bool_setting(target, source, "codexAppThreadScrollRestore");
    merge_bool_setting(target, source, "codexAppNativeMenuPlacement");
    merge_bool_setting(target, source, "codexAppCapacityAutoRetry");
    merge_bool_setting(target, source, "codexAppTurnRewind");
    merge_bool_setting(target, source, "weixinConnectEnabled");
    merge_bool_setting(target, source, "weixinConnectAllowOutboundAttachments");
    for key in [
        "weixinConnectBaseUrl",
        "weixinConnectToken",
        "weixinConnectAccountId",
        "weixinConnectAllowFrom",
        "weixinConnectRouteTag",
        "weixinConnectWorkDir",
        "weixinConnectModel",
        "weixinConnectReasoningEffort",
        "weixinConnectProjectId",
        "weixinConnectSandbox",
        "weixinConnectCodexPath",
    ] {
        if let Some(value) = source.get(key).and_then(Value::as_str) {
            target.insert(key.to_string(), Value::String(value.trim().to_string()));
        }
    }
    if let Some(value) = source.get("activeTool").and_then(Value::as_str) {
        target.insert(
            "activeTool".to_string(),
            Value::String(ToolId::parse(value).as_str().to_string()),
        );
    }
    if let Some(value) = source
        .get("sshConnectionGuardMaxFailures")
        .and_then(Value::as_u64)
    {
        target.insert(
            "sshConnectionGuardMaxFailures".to_string(),
            Value::from(value.clamp(1, 20)),
        );
    }
}

fn merge_bool_setting(target: &mut Map<String, Value>, source: &Map<String, Value>, key: &str) {
    if let Some(value) = source.get(key).and_then(Value::as_bool) {
        target.insert(key.to_string(), Value::Bool(value));
    }
}

fn settings_to_object(settings: &BackendSettings) -> Map<String, Value> {
    match serde_json::to_value(settings).unwrap_or_else(|_| Value::Object(Map::new())) {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn settings_revision(bytes: Option<&[u8]>) -> String {
    bytes.map(|bytes| format!("sha256:{:x}", Sha256::digest(bytes)))
        .unwrap_or_else(|| "missing".to_string())
}

fn normalize_settings(mut settings: BackendSettings) -> BackendSettings {
    settings.weixin_connect_base_url = settings
        .weixin_connect_base_url
        .trim()
        .trim_end_matches('/')
        .to_string();
    if settings.weixin_connect_base_url.is_empty() {
        settings.weixin_connect_base_url = default_weixin_connect_base_url();
    }
    for value in [
        &mut settings.weixin_connect_token,
        &mut settings.weixin_connect_account_id,
        &mut settings.weixin_connect_allow_from,
        &mut settings.weixin_connect_route_tag,
        &mut settings.weixin_connect_work_dir,
        &mut settings.weixin_connect_model,
        &mut settings.weixin_connect_reasoning_effort,
        &mut settings.weixin_connect_project_id,
        &mut settings.weixin_connect_codex_path,
        &mut settings.weixin_connect_linked_user_id,
    ] {
        *value = value.trim().to_string();
    }
    settings.weixin_connect_sandbox = match settings.weixin_connect_sandbox.trim() {
        "workspace-write" => "workspace-write",
        "danger-full-access" => "danger-full-access",
        _ => "read-only",
    }
    .to_string();
    // #2028 存量迁移：系统保护目录（WindowsApps）里的 CLI 无法被第三方进程执行，
    // 置空后启动时会自动选用桌面版维护的标准 CLI。
    if crate::app_paths::is_windows_store_cli_path(&settings.weixin_connect_codex_path) {
        settings.weixin_connect_codex_path = String::new();
    }
    // 只认两种模式，其它值（含旧版本没有这个字段）都按默认的加加。
    settings.weixin_connect_default_mode =
        crate::connect::jiajia_bridge::PeerMode::parse(&settings.weixin_connect_default_mode)
            .as_str()
            .to_string();
    settings.ssh_connection_guard_max_failures = if settings.ssh_connection_guard_max_failures == 0 {
        default_ssh_guard_max_failures()
    } else {
        settings.ssh_connection_guard_max_failures.clamp(1, 20)
    };
    settings
}

/// 已移除功能留下的旧字段：读得进来，保存（整体保存或 update）时丢掉。
const RETIRED_SETTINGS_KEYS: &[&str] = &[
    "launchMode",
    "codexAppFastStartup",
    "codexAppZedRemoteOpen",
    "zedRemoteOpenStrategy",
    "zedRemoteProjectRegistryEnabled",
    "zedRemoteSyncToZedSettings",
    "codexAppUpstreamWorktreeCreate",
    "codexAppNativeMenuLocalization",
    "codexAppServiceTierControls",
    "codexAppCustomLayoutEnabled",
    "codexAppPluginAutoExpand",
    "codexAppSessionShare",
    "codexAppWhaleWidgetEnabled",
    "agentPet",
    "dictation",
    "codexAppWhaleBalanceProtocol",
    "codexAppWhaleBalancePath",
    "codexAppWhaleBalanceField",
    "codexAppWhaleBalanceCurrency",
    "codexAppWhaleBalanceScale",
    "codexAppTypingEffect",
    "codexAppImageOverlayEnabled",
    "codexAppImageOverlayPath",
    "codexAppImageOverlayOpacity",
    "codexAppImageOverlayFitMode",
    "codexAppDreamSkinEnabled",
    "codexAppDreamSkinPaused",
    "codexAppDreamSkinTheme",
    "codexAppDreamSkinThemeConfig",
    "codexAppDreamSkinImagePath",
    "codexAppDreamSkinUserTransparency",
    "codexAppStepwiseEnabled",
    "codexAppStepwiseGenerationMode",
    "codexAppStepwiseDirectSend",
    "codexAppStepwiseBaseUrl",
    "codexAppStepwiseApiKey",
    "codexAppStepwiseApiKeyEnv",
    "codexAppStepwiseProtocol",
    "codexAppStepwiseModel",
    "codexAppStepwiseMaxItems",
    "codexAppStepwiseMaxInputChars",
    "codexAppStepwiseMaxOutputTokens",
    "codexAppStepwiseTimeoutMs",
    "codexAppAnswerOutlineEnabled",
    "codexAppNativePredictions",
    "codexAppPasteFix",
    "codexAppPromptArgs",
    "codexAppForceChineseLocale",
    "codexAppPetRealMouseLook",
    "codexAppActivityOverlayRight",
    "computerUseGuardEnabled",
    // 供应商 / 本地服务相关的旧字段：读得进来，保存时丢掉（含 API Key，不该留在 codex-max 设置里）。
    "relayBaseUrl",
    "relayApiKey",
    "relayProfiles",
    "relayProfilesEnabled",
    "relayCommonConfigContents",
    "relayContextConfigContents",
    "relayPreserveNonproviderSettings",
    "relayTestModel",
    "activeRelayId",
    "aggregateRelayProfiles",
    "activeAggregateRelayId",
    "localConfigProviderImported",
    "tools",
    "providerSyncEnabled",
    "providerSyncSavedProviders",
    "providerSyncManualProviders",
    "providerSyncLastSelectedProvider",
    "threadModelFollowSwitchEnabled",
    "chatgptCompatEnabled",
    "chatgptCompatName",
    "chatgptCompatUsername",
    "chatgptCompatEmail",
    "nativeAuthSelection",
    "ccsDbPath",
    "ccsImportSources",
    "upstreamStreamHeaderTimeoutSecs",
    "helperMaxRequestBodyMib",
    "protocolProxyAutoRetry",
    "protocolProxyAutoRetryMaxAttempts",
    "protocolProxyAutoRetryIntervalSeconds",
    "protocolProxyAutoRetryStatusCodes",
    "protocolProxyAutoRetryMode",
    "protocolProxyAutoRetryCommitDelayMs",
    "protocolProxyMapUnlistedModels",
    "codexAppThirdPartyReasoningCollapse",
    "codexAppReportedUsageCompaction",
];

fn preserve_unknown_settings_fields(
    next: &mut Map<String, Value>,
    old: &Map<String, Value>,
) -> anyhow::Result<()> {
    fn identity(value: &Value) -> Option<String> {
        if let Some(id) = value.get("id").and_then(Value::as_str) {
            return Some(format!("id:{id}"));
        }
        let relay = value.get("relayId").and_then(Value::as_str)?;
        Some(format!(
            "relay:{relay}:{}",
            value.get("pattern").and_then(Value::as_str).unwrap_or("")
        ))
    }
    fn merge(target: &mut Value, old: &Value, known: &Value) {
        match (target, old, known) {
            (Value::Object(target), Value::Object(old), Value::Object(known)) => {
                for (key, original) in old {
                    if let Some(shape) = known.get(key) {
                        if let Some(value) = target.get_mut(key) {
                            merge(value, original, shape);
                        }
                    } else {
                        target
                            .entry(key.clone())
                            .or_insert_with(|| original.clone());
                    }
                }
            }
            (Value::Array(target), Value::Array(old), Value::Array(known)) => {
                for row in target {
                    let Some(id) = identity(row) else {
                        continue;
                    };
                    let matches: Vec<_> = old
                        .iter()
                        .enumerate()
                        .filter(|(_, old)| identity(old).as_ref() == Some(&id))
                        .collect();
                    if matches.len() != 1 {
                        continue;
                    }
                    let (index, original) = matches[0];
                    if let Some(shape) = known.get(index) {
                        merge(row, original, shape);
                    }
                }
            }
            _ => {}
        }
    }
    let previous: BackendSettings = serde_json::from_value(Value::Object(old.clone()))?;
    let mut known = serde_json::to_value(previous)?;
    known["revision"] = Value::Null;
    for key in RETIRED_SETTINGS_KEYS {
        known[*key] = Value::Null;
    }
    let mut target = Value::Object(std::mem::take(next));
    merge(&mut target, &Value::Object(old.clone()), &known);
    *next = target.as_object_mut().expect("settings object").clone();
    Ok(())
}

/// 逐级解析软链接（最多 16 层，防环），返回最终目标路径；不是软链接时返回 None。
fn resolve_symlink_target(path: &Path) -> Option<PathBuf> {
    let mut current = path.to_path_buf();
    let mut resolved = false;
    for _ in 0..16 {
        let Ok(metadata) = fs::symlink_metadata(&current) else { break };
        if !metadata.file_type().is_symlink() {
            break;
        }
        let Ok(target) = fs::read_link(&current) else { break };
        current = if target.is_absolute() {
            target
        } else {
            current.parent().map(|parent| parent.join(&target)).unwrap_or(target)
        };
        resolved = true;
    }
    resolved.then_some(current)
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    atomic_write_with(path, |file| file.write_all(bytes))
}

/// 流式原子写入：内容由 `write_contents` 直接写进临时文件，调用方不必先把
/// 完整字节拼在内存里。大文件（如历史会话的 rollout JSONL）走这条路径。
pub fn atomic_write_with(
    path: &Path,
    write_contents: impl FnOnce(&mut File) -> std::io::Result<()>,
) -> anyhow::Result<()> {
    // 目标是软链接时（常见于把 ~/.codex/config.toml 链到 dotfiles 仓库），
    // 原子替换要落在链接指向的真实文件上；直接 rename 会把链接本身换成普通文件，
    // 链接被悄悄断开，dotfiles 里的原文件不再更新。
    let resolved = resolve_symlink_target(path);
    let path = resolved.as_deref().unwrap_or(path);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("failed to create directory {}", parent.display()))?;
    }

    // 保留原文件权限：临时文件默认权限不一定和它一致。
    let existing_permissions = match fs::metadata(path) {
        Ok(metadata) => Some(metadata.permissions()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            return Err(error)
                .with_context(|| format!("failed to read permissions for {}", path.display()));
        }
    };
    let temp_path = temp_path_for(path);
    let write_result = (|| -> std::io::Result<()> {
        let mut temp_file = File::create(&temp_path)?;
        write_contents(&mut temp_file)?;
        temp_file.flush()?;
        if let Some(permissions) = existing_permissions {
            temp_file.set_permissions(permissions)?;
        }
        // rename 前必须落盘：只 flush 时内容可能还在页缓存里，断电或蓝屏后会留下
        // 已经替换成功、内容却全是 NUL 的 config.toml（#2450）。
        temp_file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(error)
            .with_context(|| format!("failed to write temp file {}", temp_path.display()));
    }
    if let Err(error) = replace_file(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error).with_context(|| {
            format!(
                "failed to replace {} with {}",
                path.display(),
                temp_path.display()
            )
        });
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(source: &Path, target: &Path) -> anyhow::Result<()> {
    fs::rename(source, target)?;
    Ok(())
}

#[cfg(windows)]
fn replace_file(source: &Path, target: &Path) -> anyhow::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    use windows::core::PCWSTR;

    let source = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let target = target
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    // Codex 客户端 / 杀毒软件可能短暂持有目标文件的读句柄，MoveFileExW 会以
    // ERROR_ACCESS_DENIED / ERROR_SHARING_VIOLATION 失败。一次失败就让整次
    // 供应商切换报错对用户表现为「无法切换和保存供应商」（#2601 / #2500 /
    // #2612）。短退避重试几次，仍失败再把错误上抛。
    let mut last_error = None;
    for attempt in 0..6 {
        match unsafe {
            MoveFileExW(
                PCWSTR(source.as_ptr()),
                PCWSTR(target.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        } {
            Ok(()) => return Ok(()),
            Err(error) => last_error = Some(error),
        }
        std::thread::sleep(std::time::Duration::from_millis(50 * (attempt + 1)));
    }
    Err(last_error
        .map(anyhow::Error::from)
        .unwrap_or_else(|| anyhow::anyhow!("替换文件失败")))
}

fn temp_path_for(path: &Path) -> PathBuf {
    let mut temp_path = path.to_path_buf();
    let extension = path.extension().and_then(|value| value.to_str());
    temp_path.set_extension(match extension {
        Some(extension) => format!("{extension}.tmp"),
        None => "tmp".to_string(),
    });
    temp_path
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn usage_history_enabled_reads_current_settings_and_retains_validation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let store = SettingsStore::new(path.clone());
        assert!(!store.usage_history_enabled().unwrap());
        fs::write(&path, br#"{"usageHistoryEnabled":true}"#).unwrap();
        assert!(store.usage_history_enabled().unwrap());
        fs::write(&path, br#"{"usageHistoryEnabled":false}"#).unwrap();
        assert!(!store.usage_history_enabled().unwrap());
        fs::write(&path, br#"{"usageHistoryEnabled":true,"codexExtraArgs":42}"#).unwrap();
        assert!(store.usage_history_enabled().is_err());
        assert!(store.load().is_err());
    }

    #[test]
    fn settings_weixin_outbound_revision_ignores_defaults_and_unrelated_saves() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, b"{}").unwrap();
        let store = SettingsStore::new(path);
        store.save(&store.load().unwrap()).unwrap();
        assert!(!store.load_raw_object().unwrap().contains_key("_weixinOutboundRevision"));
        store.update(json!({"weixinConnectModel": "next-turn-model", "_weixinOutboundRevision": "untrusted"})).unwrap();
        assert!(!store.load_raw_object().unwrap().contains_key("_weixinOutboundRevision"));
        store.update(json!({"weixinConnectEnabled": true})).unwrap();
        let revision = store.load_raw_object().unwrap()["_weixinOutboundRevision"].clone();
        store.update(json!({"weixinConnectEnabled": true, "_weixinOutboundRevision": "untrusted"})).unwrap();
        let mut settings = store.load().unwrap();
        settings.weixin_connect_model = "another-next-turn-model".into();
        store.save(&settings).unwrap();
        assert_eq!(store.load_raw_object().unwrap()["_weixinOutboundRevision"], revision);
        store.update(json!({"weixinConnectEnabled": false})).unwrap();
        assert_ne!(store.load_raw_object().unwrap()["_weixinOutboundRevision"], revision);
    }

    #[test]
    fn settings_committed_read_does_not_wait_for_a_cloned_write_lock_handle() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        store.save(&store.load().unwrap()).unwrap();
        let lock = store.write_lock().unwrap();
        let inherited = lock.0.try_clone().unwrap();
        assert!(store.try_load_committed().unwrap().is_none());
        drop(lock);
        assert!(
            store.try_load_committed().unwrap().is_some(),
            "a completed transaction kept its lock through a cloned handle"
        );
        drop(inherited);
    }

    #[cfg(unix)]
    #[test]
    fn atomic_write_keeps_symlink_and_updates_its_target() {
        let temp = tempfile::tempdir().unwrap();
        let dotfiles = temp.path().join("dotfiles");
        std::fs::create_dir_all(&dotfiles).unwrap();
        let target = dotfiles.join("config.toml");
        std::fs::write(&target, "model = \"old\"\n").unwrap();
        let home = temp.path().join(".codex");
        std::fs::create_dir_all(&home).unwrap();
        let link = home.join("config.toml");
        std::os::unix::fs::symlink("../dotfiles/config.toml", &link).unwrap();

        atomic_write(&link, b"model = \"new\"\n").unwrap();

        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "软链接不能被替换成普通文件");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "model = \"new\"\n");
        let leftovers: Vec<_> = std::fs::read_dir(&home).unwrap().filter_map(Result::ok)
            .map(|entry| entry.file_name()).collect();
        assert_eq!(leftovers.len(), 1, "链接所在目录不应残留临时文件：{leftovers:?}");
    }
    /// 每次新建一个随机命名的空目录。不能用「进程号 + 计数器」命名：目录不会删除，
    /// 进程号复用后会撞上上次留下的 settings.json，保存时报 settings_revision_conflict。
    fn temp_dir() -> std::path::PathBuf {
        tempfile::Builder::new()
            .prefix("codex-max-core-settings-test-")
            .tempdir()
            .unwrap()
            .keep()
    }

    #[test]
    fn atomic_write_replaces_existing_file_and_removes_temp_file() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        std::fs::write(&path, b"old").unwrap();

        atomic_write(&path, b"new").unwrap();

        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        assert!(!dir.join("settings.json.tmp").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn settings_deserialize_reads_codex_extra_args() {
        let settings: BackendSettings = serde_json::from_str(
            r#"{"codexExtraArgs":["--force_high_performance_gpu"," --ignored-trimmed-by-ui "]}"#,
        )
        .unwrap();

        assert_eq!(
            settings.codex_extra_args,
            vec![
                "--force_high_performance_gpu".to_string(),
                " --ignored-trimmed-by-ui ".to_string(),
            ]
        );
    }

    /// 坏 JSON 不再静默退回默认设置：解析失败必须报错，避免拿默认值把磁盘上的
    /// 供应商列表覆盖掉。原文件内容必须原样保留。
    #[test]
    fn settings_store_load_bad_json_returns_error_and_keeps_file() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        std::fs::write(&path, "{bad json").unwrap();
        let store = SettingsStore::new(path.clone());

        let error = store
            .load()
            .expect_err("坏 JSON 必须报错，而不是退回默认值");
        assert!(
            error.to_string().contains("解析失败"),
            "错误信息应指出解析失败，实际是: {error}"
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{bad json");
        assert!(store.save(&BackendSettings::default()).is_err());
        assert!(store.update(json!({"providerSyncEnabled": false})).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{bad json");
    }

    #[test]
    fn settings_store_serialized_size_limit_counts_json_escaping() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        let original = r#"{"providerSyncEnabled":false,"customField":"keep"}"#;
        fs::write(&path, original).unwrap();
        let store = SettingsStore::new(path.clone());
        let mut settings = store.load().unwrap();
        settings.codex_app_path = "\\".repeat(MAX_SETTINGS_FILE_BYTES / 2);

        assert!(
            store
                .save(&settings)
                .unwrap_err()
                .to_string()
                .contains("16 MiB")
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        let error = store
            .update(json!({
                "codexAppPath": settings.codex_app_path,
            }))
            .unwrap_err();
        assert!(error.to_string().contains("16 MiB"));
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }

    #[test]
    fn settings_store_update_persists_weixin_connect_settings() {
        let dir = temp_dir();
        let store = SettingsStore::new(dir.join("settings.json"));
        assert!(!store.load().unwrap().weixin_connect_allow_outbound_attachments);

        let updated = store
            .update(json!({
                "weixinConnectEnabled": true,
                "weixinConnectBaseUrl": "https://ilink.example.test/",
                "weixinConnectToken": " token ",
                "weixinConnectAccountId": " bot-1 ",
                "weixinConnectAllowFrom": " user@im.wechat ",
                "weixinConnectAllowOutboundAttachments": true,
                "weixinConnectRouteTag": " route ",
                "weixinConnectWorkDir": " /workspace ",
                "weixinConnectModel": " gpt-test ",
                "weixinConnectReasoningEffort": " high ",
                "weixinConnectProjectId": " project-1 ",
                "weixinConnectSandbox": "workspace-write",
                "weixinConnectCodexPath": " /usr/local/bin/codex "
            }))
            .unwrap();

        assert!(updated.weixin_connect_enabled);
        assert!(updated.weixin_connect_allow_outbound_attachments);
        assert_eq!(
            updated.weixin_connect_base_url,
            "https://ilink.example.test"
        );
        assert_eq!(updated.weixin_connect_token, "token");
        assert_eq!(updated.weixin_connect_account_id, "bot-1");
        assert_eq!(updated.weixin_connect_allow_from, "user@im.wechat");
        assert_eq!(updated.weixin_connect_route_tag, "route");
        assert_eq!(updated.weixin_connect_work_dir, "/workspace");
        assert_eq!(updated.weixin_connect_model, "gpt-test");
        assert_eq!(updated.weixin_connect_reasoning_effort, "high");
        assert_eq!(updated.weixin_connect_project_id, "project-1");
        assert_eq!(updated.weixin_connect_sandbox, "workspace-write");
        assert_eq!(updated.weixin_connect_codex_path, "/usr/local/bin/codex");
        assert_eq!(store.load().unwrap(), updated);
        let disabled = store.update(json!({ "weixinConnectAllowOutboundAttachments": false })).unwrap();
        assert!(!disabled.weixin_connect_allow_outbound_attachments);
        assert!(!store.load().unwrap().weixin_connect_allow_outbound_attachments);
    }

    #[test]
    fn settings_store_weixin_connect_options_preserve_values_until_explicitly_cleared() {
        let legacy: BackendSettings = serde_json::from_str("{}").unwrap();
        assert!(legacy.weixin_connect_reasoning_effort.is_empty());
        assert!(legacy.weixin_connect_project_id.is_empty());

        let dir = temp_dir();
        let store = SettingsStore::new(dir.join("settings.json"));
        let mut settings = BackendSettings::default();
        // 目录可随供应商和项目变化；保留失效值交给 UI 提示，不能静默重置。
        settings.weixin_connect_reasoning_effort = " future-effort ".to_string();
        settings.weixin_connect_project_id = " deleted-project ".to_string();
        store.save(&settings).unwrap();
        let saved = store.load().unwrap();
        assert_eq!(saved.weixin_connect_reasoning_effort, "future-effort");
        assert_eq!(saved.weixin_connect_project_id, "deleted-project");

        let updated = store.update(json!({"weixinConnectModel": "new-model"})).unwrap();
        assert_eq!(updated.weixin_connect_reasoning_effort, "future-effort");
        assert_eq!(updated.weixin_connect_project_id, "deleted-project");
        let updated = store
            .update(json!({
                "weixinConnectReasoningEffort": null,
                "weixinConnectProjectId": 42
            }))
            .unwrap();
        assert_eq!(updated.weixin_connect_reasoning_effort, "future-effort");
        assert_eq!(updated.weixin_connect_project_id, "deleted-project");

        let cleared = store
            .update(json!({
                "weixinConnectReasoningEffort": " ",
                "weixinConnectProjectId": ""
            }))
            .unwrap();
        assert!(cleared.weixin_connect_reasoning_effort.is_empty());
        assert!(cleared.weixin_connect_project_id.is_empty());
        assert_eq!(store.load().unwrap(), cleared);
    }

    /// #2028 存量迁移：系统保护目录（WindowsApps）里的 CLI 无法被第三方进程执行，
    /// 旧版点「使用桌面版内置 CLI」写入过这类路径；归一化时置空，
    /// 让连接启动时自动选用桌面版维护的标准 CLI。
    #[test]
    fn windows_store_codex_path_is_cleared_for_auto_resolution() {
        let dir = temp_dir();
        let store = SettingsStore::new(dir.join("settings.json"));

        let updated = store
            .update(json!({
                "weixinConnectCodexPath":
                    r"C:\Program Files\WindowsApps\OpenAI.Codex_26.915.4065.0_x64__2p2nqsd0c76g0\app\resources\codex.exe"
            }))
            .unwrap();

        assert_eq!(updated.weixin_connect_codex_path, "");
        assert_eq!(store.load().unwrap().weixin_connect_codex_path, "");
    }

    #[test]
    fn settings_store_update_removes_obsolete_setting_fields() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        let store = SettingsStore::new(path.clone());
        std::fs::write(
            &path,
            r#"{"providerSyncEnabled":false,"codexAppPluginAutoExpand":true,"computerUseGuardEnabled":true,"customField":1}"#,
        )
        .unwrap();

        store
            .update(json!({
                "providerSyncEnabled": true
            }))
            .unwrap();
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();

        assert!(saved.get("codexAppPluginAutoExpand").is_none());
        assert!(saved.get("computerUseGuardEnabled").is_none());
        assert_eq!(saved["customField"], json!(1));
    }

    #[test]
    fn settings_store_update_persists_codex_extra_args_and_preserves_unknown_fields() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        let store = SettingsStore::new(path.clone());
        std::fs::write(
            &path,
            r#"{"providerSyncEnabled":false,"customField":{"nested":true}}"#,
        )
        .unwrap();

        let updated = store
            .update(json!({
                "codexExtraArgs": ["--force_high_performance_gpu", "--enable-features=UseOzonePlatform"]
            }))
            .unwrap();
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();

        assert_eq!(
            updated.codex_extra_args,
            vec![
                "--force_high_performance_gpu".to_string(),
                "--enable-features=UseOzonePlatform".to_string(),
            ]
        );
        assert_eq!(
            saved["codexExtraArgs"],
            json!([
                "--force_high_performance_gpu",
                "--enable-features=UseOzonePlatform"
            ])
        );
        assert_eq!(saved["customField"], json!({"nested": true}));
    }

    // 自动接管的两个设置字段必须走既有 settings.json 链路持久化：
    // 守护线程在另一个线程里读同一个文件，写不进就等于开关无效。
    #[test]
    fn auto_takeover_settings_round_trip_through_settings_file() {
        let temp = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(temp.path().join("settings.json"));

        let initial = BackendSettings::default();
        assert!(!initial.codex_app_auto_takeover);
        assert_eq!(
            initial.codex_app_auto_takeover_when_active,
            default_auto_takeover_when_active()
        );
        assert_eq!(initial.codex_app_auto_takeover_when_active, "defer");
        store.save(&initial).unwrap();

        let updated = store
            .update(json!({
                "codexAppAutoTakeover": true,
                "codexAppAutoTakeoverWhenActive": "immediate"
            }))
            .unwrap();
        assert!(updated.codex_app_auto_takeover);
        assert_eq!(updated.codex_app_auto_takeover_when_active, "immediate");

        // 重新读盘：字段名必须与前端/守护线程约定的一致（camelCase）。
        let reloaded = store.load().unwrap();
        assert!(reloaded.codex_app_auto_takeover);
        assert_eq!(reloaded.codex_app_auto_takeover_when_active, "immediate");
    }

    #[test]
    fn turn_rewind_is_opt_in_and_round_trips_through_settings_file() {
        let temp = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(temp.path().join("settings.json"));
        assert!(!BackendSettings::default().codex_app_turn_rewind);
        store.save(&BackendSettings::default()).unwrap();
        let updated = store.update(json!({ "codexAppTurnRewind": true })).unwrap();
        assert!(updated.codex_app_turn_rewind);
        assert!(store.load().unwrap().codex_app_turn_rewind);
        store.update(json!({ "codexAppTurnRewind": false })).unwrap();
        assert!(!store.load().unwrap().codex_app_turn_rewind);
    }

    #[test]
    fn session_delete_skip_confirm_is_opt_in_and_round_trips_through_settings_file() {
        // #48：快速删除默认关闭；旧设置文件没有这个字段时也按关闭读取。
        let temp = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(temp.path().join("settings.json"));
        assert!(!BackendSettings::default().codex_app_session_delete_skip_confirm);
        store.save(&BackendSettings::default()).unwrap();
        let updated = store
            .update(json!({ "codexAppSessionDeleteSkipConfirm": true }))
            .unwrap();
        assert!(updated.codex_app_session_delete_skip_confirm);
        assert!(store.load().unwrap().codex_app_session_delete_skip_confirm);
        store
            .update(json!({ "codexAppSessionDeleteSkipConfirm": false }))
            .unwrap();
        assert!(!store.load().unwrap().codex_app_session_delete_skip_confirm);
    }

    #[test]
    fn session_index_repair_enabled_defaults_on_missing_field() {
        let settings: BackendSettings =
            serde_json::from_str(r#"{"codexAppTurnRewind":true}"#).unwrap();
        assert!(settings.codex_app_turn_rewind);
        assert!(settings.session_index_repair_enabled);
        let settings: BackendSettings =
            serde_json::from_str(r#"{"sessionIndexRepairEnabled":false}"#).unwrap();
        assert!(!settings.session_index_repair_enabled);
    }

    #[test]
    fn settings_store_update_only_mutates_present_known_fields() {
        let dir = temp_dir();
        let store = SettingsStore::new(dir.join("settings.json"));
        store.save(&BackendSettings::default()).unwrap();

        let updated = store
            .update(json!({
            "codexAppTurnRewind": true,
            "codexAppPath": "C:\\Portable\\Codex\\Codex.exe",
            "enhancementsEnabled": false,
            "codexAppSessionDelete": false,
            "codexAppSideChatSave": true,
            "codexAppConversationView": true,
            "codexAppThreadIdBadge": true,
            "codexExtraArgs": ["--force_high_performance_gpu", "", "  ", " --enable-gpu "],
            "unknownKey": "ignored"
            }))
            .unwrap();

        assert!(updated.codex_app_turn_rewind);
        assert_eq!(updated.codex_app_path, r"C:\Portable\Codex\Codex.exe");
        assert!(!updated.enhancements_enabled);
        assert!(!updated.codex_app_session_delete);
        assert!(updated.codex_app_side_chat_save);
        assert!(updated.codex_app_conversation_view);
        assert!(updated.codex_app_thread_id_badge);
        assert_eq!(
            updated.codex_extra_args,
            vec![
                "--force_high_performance_gpu".to_string(),
                "--enable-gpu".to_string(),
            ]
        );
        assert_eq!(store.load().unwrap(), updated);
    }

    #[test]
    fn settings_store_update_preserves_unknown_fields_and_drops_retired_provider_keys() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        let store = SettingsStore::new(path.clone());
        std::fs::write(
            &path,
            r#"{"providerSyncEnabled":true,"relayApiKey":"sk-old","customField":{"nested":true}}"#,
        )
        .unwrap();

        let updated = store
            .update(json!({
                "codexAppTurnRewind": true
            }))
            .unwrap();
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();

        assert!(updated.codex_app_turn_rewind);
        assert_eq!(saved["codexAppTurnRewind"], json!(true));
        assert_eq!(saved["codexExtraArgs"], Value::Null);
        assert_eq!(saved["customField"], json!({"nested": true}));
        assert_eq!(saved["providerSyncEnabled"], Value::Null);
        assert_eq!(saved["relayApiKey"], Value::Null);
    }

    #[test]
    fn settings_store_update_with_non_object_payload_does_not_write_file() {
        let dir = temp_dir();
        let path = dir.join("settings.json");
        let store = SettingsStore::new(path.clone());
        let original = r#"{"codexAppTurnRewind":false,"customField":"keep me"}"#;
        std::fs::write(&path, original).unwrap();

        let updated = store.update(json!(null)).unwrap();

        assert!(!updated.codex_app_turn_rewind);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }
}

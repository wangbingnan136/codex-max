//! 独立拓展。目录只携带元数据，用户确认下载内容后才允许切换版本。
use super::{
    EXTENSION_MANIFEST_FILE, UserScriptConfig, UserScriptManager, load_extension_package,
    validate_extension_id,
};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
    time::Duration,
};

const MAX_BYTES: u64 = 16 * 1024 * 1024;
const LIMIT: usize = 256;
const RELEASE: &str =
    "https://github.com/wangbingnan136/codex-max-extensions/releases/latest/download";
const LEGACY: &str = include_str!("../assets/legacy-extension-hashes.json");

#[path = "extension_migration.rs"]
mod migration;
pub(super) fn retired_builtin_key(id: &str) -> Option<String> {
    migration::replacement(id)
}

fn regular_dir(path: &Path) -> Result<()> {
    ensure!(
        fs::symlink_metadata(path)?.is_dir(),
        "拒绝链接或非普通目录 {}",
        path.display()
    );
    Ok(())
}

fn mkdir(path: &Path) -> Result<()> {
    fs::create_dir_all(path)?;
    regular_dir(path)
}

fn read_limit(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let meta =
        fs::symlink_metadata(path).with_context(|| format!("无法打开 {}", path.display()))?;
    ensure!(
        meta.is_file() && meta.len() <= limit,
        "不是普通文件或超出大小限制"
    );
    let mut buf = Vec::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut buf)?;
    ensure!(buf.len() as u64 <= limit, "文件超出大小限制");
    Ok(buf)
}

fn manifest(path: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&read_limit(
        &path.join(EXTENSION_MANIFEST_FILE),
        1024 * 1024,
    )?)?)
}

fn tree_hash(root: &Path) -> Result<String> {
    fn visit(
        root: &Path,
        path: &Path,
        files: &mut BTreeMap<String, PathBuf>,
        depth: u8,
    ) -> Result<()> {
        ensure!(depth <= 12, "包内路径太深");
        regular_dir(path)?;
        for entry in fs::read_dir(path)? {
            let file = entry?.path();
            if file.is_dir() {
                visit(root, &file, files, depth + 1)?;
            } else {
                files.insert(
                    file.strip_prefix(root)?
                        .to_str()
                        .context("无效路径")?
                        .replace('\\', "/"),
                    file,
                );
                ensure!(files.len() <= LIMIT, "文件过多");
            }
        }
        Ok(())
    }
    let mut entries = BTreeMap::new();
    visit(root, root, &mut entries, 0)?;
    let mut digest = Sha256::new();
    let mut left = MAX_BYTES;
    for (name, path) in entries {
        let bytes = read_limit(&path, left)?;
        left -= bytes.len() as u64;
        digest.update(name);
        digest.update([0]);
        digest.update(Sha256::digest(bytes));
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn check_id(id: &str) -> Result<()> {
    validate_extension_id(id)?;
    let upper = id.to_ascii_uppercase();
    ensure!(
        !matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            && !(upper.len() == 4
                && (upper.starts_with("COM") || upper.starts_with("LPT"))
                && upper.as_bytes()[3].is_ascii_digit()),
        "不允许的设备名"
    );
    Ok(())
}

struct StoreLock(fs::File);

impl Drop for StoreLock {
    fn drop(&mut self) {
        // 并发启动的子进程在 exec 前可能仍持有同一文件描述。显式解锁，
        // 让下一次操作无需等待最后一个副本关闭。锁文件保留供所有进程复用。
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

impl UserScriptManager {
    fn root(&self) -> &Path {
        self.user_dir.parent().unwrap_or(&self.user_dir)
    }
    pub(super) fn installed_dir(&self) -> PathBuf {
        self.root().join("installed_extensions")
    }
    fn store_dir(&self) -> PathBuf {
        self.root().join("extension-store")
    }
    fn data(&self, id: &str) -> PathBuf {
        self.root().join("extension-data").join(id)
    }

    fn change_config(&self, change: impl FnOnce(&mut UserScriptConfig)) -> Result<()> {
        let _guard = self.lock_for_update()?;
        let mut config = self.load_config_for_update()?;
        change(&mut config);
        self.save_config_unlocked(&config)
    }

    // 跨进程保护下载后的切换。绝不在等待页面回复时持有用户配置锁。
    fn store_lock(&self) -> Result<StoreLock> {
        let store = self.store_dir();
        mkdir(&store)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(store.join("operation.lock"))?;
        fs2::FileExt::try_lock_exclusive(&lock).context("另一项拓展操作正在进行，请稍后重试")?;
        Ok(StoreLock(lock))
    }

    // 续做中断的卸载：只认带操作记录且目录内容哈希匹配的目录，未知来源目录原样保留。
    fn recover_interrupted_uninstalls_locked(&self, only_id: Option<&str>) -> Result<()> {
        let store = self.store_dir();
        if !store.try_exists()? || self.config_unavailable() {
            return Ok(());
        }
        let mut ids = BTreeSet::new();
        for entry in fs::read_dir(&store)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(file) = name.to_str() else { continue };
            let Some(id) = file.strip_prefix("uninstall-").and_then(|rest| rest.strip_suffix(".json")) else {
                continue;
            };
            if only_id.is_some_and(|target| target != id) || check_id(id).is_err() {
                continue;
            }
            ids.insert(id.to_owned());
        }
        for id in ids {
            let marker = uninstall_marker(self, &id);
            let record: UninstallRecord =
                serde_json::from_slice(&read_limit(&marker, 2 * 1024 * 1024)?)?;
            ensure!(record.id == id, "卸载记录与拓展 ID 不一致");
            let current = self.installed_dir().join(&id);
            let pending = uninstall_quarantine(self, &id);
            if current.try_exists()? {
                regular_dir(&self.installed_dir())?;
                regular_dir(&current)?;
                ensure!(
                    tree_hash(&current)? == record.hash,
                    "{id} 的安装目录已更改，未自动继续卸载"
                );
                ensure!(!pending.try_exists()? && !pending.is_symlink(), "{id} 的隔离卸载目录已存在，未覆盖");
                fs::rename(&current, &pending)?;
            }
            if pending.try_exists()? {
                regular_dir(&pending)?;
                ensure!(
                    tree_hash(&pending)? == record.hash,
                    "{id} 的隔离卸载目录已更改，未自动继续卸载"
                );
            }
            self.mark_import_done(&id)?;
            self.erase_data(&id, &record.raw, record.purge)?;
            if pending.try_exists()? {
                fs::remove_dir_all(&pending)?;
            }
            let backup = previous(self, &id);
            if backup.try_exists()? {
                regular_dir(&backup)?;
                fs::remove_dir_all(&backup)?;
            }
            fs::remove_file(&marker)?;
        }
        Ok(())
    }

    // 旧包已移走、候选包还没有落盘时异常退出。仅恢复仍受管理、ID 和清单都匹配的包。
    fn recover_interrupted_updates(&self) -> Result<()> {
        if !self.store_dir().try_exists()? || self.config_unavailable() {
            return Ok(());
        }
        let _lock = self.store_lock()?;
        self.recover_interrupted_uninstalls_locked(None)?;
        let config = self.load_config();
        for key in config.scripts.keys() {
            let Some(id) = key.strip_prefix("installed:") else { continue };
            if check_id(id).is_err() { continue; }
            let backup = previous(self, id);
            let current = self.installed_dir().join(id);
            let marker = self.store_dir().join(format!("switch-{id}.json"));
            // 兼容旧版本没有切换记录的备份；有记录却读不出时不能绕过校验。
            let recovery = if marker.try_exists()? {
                Some(serde_json::from_slice::<SwitchRecord>(&read_limit(&marker, 2048)?)?)
            } else {
                None
            };
            // 连续升级时，上一候选版与最后验证过的版本必须分别保留。
            let backup = if recovery.as_ref().is_some_and(|r| r.replacing_pending) {
                pending_rollback(self, id)
            } else {
                backup
            };
            if !current.try_exists()? && backup.try_exists()? {
                regular_dir(&backup)?;
                let package = load_extension_package(&backup);
                ensure!(package.id == id && package.error.is_none(), "无法验证 {id} 的恢复包");
                let hash = tree_hash(&backup)?;
                if let Some(record) = &recovery {
                    ensure!(hash == record.hash, "{id} 备份已更改，未自动恢复");
                }
                mkdir(&self.installed_dir())?;
                restore(self, id, &backup)?;
            }
            if let Some(record) = recovery && current.is_dir() {
                if record.enabled && !config.scripts[key] {
                    let hash = tree_hash(&current)?;
                    ensure!(hash == record.hash || hash == record.candidate, "{id} 的安装文件已更改，未自动启用");
                    self.set_script_enabled(key, true)?;
                }
                if record.replacing_pending && backup.try_exists()? {
                    ensure!(tree_hash(&current)? == record.candidate && tree_hash(&backup)? == record.hash,
                        "{id} 的候选包已更改，未清理上次备份");
                    fs::remove_dir_all(&backup)?;
                }
                fs::remove_file(marker)?;
            }
        }
        Ok(())
    }

    pub fn migrate_legacy_extensions(&self) -> Result<()> {
        self.recover_interrupted_updates()?;
        let legacy = self.root().join("bundled_extensions");
        if !legacy.exists()
            || !self
                .load_config()
                .scripts
                .keys()
                .any(|key| key.starts_with("bundled:"))
        {
            return Ok(());
        }
        regular_dir(&legacy)?;
        let _lock = self.store_lock()?;
        let known: BTreeMap<String, Vec<String>> = serde_json::from_str(LEGACY)?;
        let existing = self.inventory()?;
        let _guard = self.lock_for_update()?;
        let mut config = self.load_config_for_update()?;
        for (id, hashes) in known {
            let old = format!("bundled:{id}");
            let key = format!("installed:{id}");
            if config.scripts.contains_key(&key) || !config.scripts.contains_key(&old) {
                continue;
            }
            let src = legacy.join(&id);
            let dest = self.installed_dir().join(&id);
            if self.user_dir.join(&id).exists()
                || existing["scripts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|row| {
                        row["source"] != "installed"
                            && row["package"]["id"]
                                .as_str()
                                .is_some_and(|name| name.eq_ignore_ascii_case(&id))
                    })
            {
                continue;
            }
            // 文件改过或缺失时只保留旧配置，等用户确认补装。中断后允许从已移入的文件继续。
            let candidate = if dest.exists() { &dest } else { &src };
            if !tree_hash(candidate).is_ok_and(|hash| hashes.contains(&hash)) {
                continue;
            }
            let pkg = load_extension_package(candidate);
            if pkg.id != id || pkg.error.is_some() {
                continue;
            }
            mkdir(&self.installed_dir())?;
            if !dest.exists() {
                fs::rename(&src, &dest)?;
            }
            transfer_config(&mut config, &id);
            self.save_config_unlocked(&config)?;
        }
        Ok(())
    }

    pub(super) fn notices(&self, config: &UserScriptConfig) -> Vec<String> {
        config
            .scripts
            .keys()
            .filter_map(|k| k.strip_prefix("bundled:"))
            .map(|id| {
                format!(
                    "{id} 的旧包缺失、与本地包重名或校验未通过。已保留原设置，请确认来源后补装。"
                )
            })
            .collect()
    }
}

fn transfer_config(config: &mut UserScriptConfig, id: &str) {
    let old = format!("bundled:{id}");
    let key = format!("installed:{id}");
    if let Some(settings) = config.configs.remove(&old) {
        config.configs.entry(key.clone()).or_insert(settings);
    }
    let enabled = config
        .scripts
        .remove(&old)
        .or_else(|| config.scripts.remove(&format!("builtin:{id}")))
        .unwrap_or(true);
    config.scripts.entry(key).or_insert(enabled);
}

#[derive(Deserialize)]
struct Catalog {
    schema: u32,
    entries: Vec<Entry>,
}
#[derive(Deserialize)]
struct Entry {
    id: String,
    version: String,
    name: String,
    description: String,
    sha256: String,
    #[serde(default)]
    recommended: bool,
}

fn version(v: &str) -> Result<(u64, u64, u64)> {
    ensure!(
        v.split('.').count() == 3
            && v.split('.')
                .all(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit())),
        "仅支持三段式版本号"
    );
    crate::extension_semver::parse_version(v)
}

fn catalog_dir() -> Option<PathBuf> {
    std::env::var_os("CODEX_MAX_EXTENSION_CATALOG").map(PathBuf::from)
}

async fn fetch(file: &str, limit: u64) -> Result<Vec<u8>> {
    if let Some(dir) = catalog_dir() {
        return read_limit(&dir.join(file), limit);
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(20))
        .build()?;
    let url = format!("{RELEASE}/{file}");
    for attempt in 0..4 {
        let result = read_remote(&client, &url, limit).await;
        // 只重试传输错误和临时服务错误，不重试损坏的包、超限或权限错误。
        let retryable = result
            .as_ref()
            .err()
            .and_then(|e| e.downcast_ref::<reqwest::Error>())
            .is_some_and(|e| {
                e.status()
                    .is_none_or(|s| matches!(s.as_u16(), 408 | 500 | 502 | 503 | 504))
            });
        if !retryable || attempt == 3 {
            return result;
        }
        tokio::time::sleep(Duration::from_millis(250 << attempt)).await;
    }
    unreachable!()
}

async fn read_remote(client: &reqwest::Client, url: &str, limit: u64) -> Result<Vec<u8>> {
    let mut response = client.get(url).send().await?.error_for_status()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            (bytes.len() + chunk.len()) as u64 <= limit,
            "下载超出大小限制"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn entries() -> Result<Vec<Entry>> {
    let catalog: Catalog = serde_json::from_slice(&fetch("catalog.json", 1024 * 1024).await?)?;
    ensure!(catalog.schema == 1, "不支持的目录版本");
    let mut seen = BTreeSet::new();
    for item in &catalog.entries {
        check_id(&item.id)?;
        version(&item.version)?;
        ensure!(
            seen.insert(item.id.to_lowercase())
                && item.sha256.len() == 64
                && item.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
            "重复条目或校验值无效"
        );
    }
    Ok(catalog.entries)
}

pub async fn catalog(manager: &UserScriptManager) -> Result<Value> {
    let mut notices = manager.notices(&manager.load_config());
    let mut rows = Vec::new();
    match entries().await {
        Ok(list) => {
            for e in list {
                let current = manifest(&manager.installed_dir().join(&e.id)).ok();
                let old = current.as_ref().and_then(|v| v["version"].as_str());
                let update = old
                    .and_then(|v| version(v).ok())
                    .is_some_and(|v| Some(v) < version(&e.version).ok());
                rows.push(
                    json!({"id":e.id,"version":e.version,"name":e.name,"description":e.description,
                "recommended":e.recommended,"installedVersion":old,"updateAvailable":update}),
                );
            }
        }
        Err(err) => notices.push(format!("官方目录暂不可用，可继续导入本地 ZIP。{err}")),
    }
    Ok(json!({"entries":rows,"notices":notices}))
}

async fn download(source: &str) -> Result<(Vec<u8>, Option<Entry>)> {
    let path = Path::new(source);
    if path.is_absolute() {
        ensure!(
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("zip")),
            "请选择 ZIP 包"
        );
        return Ok((read_limit(path, MAX_BYTES)?, None));
    }
    check_id(source)?;
    let entry = entries()
        .await?
        .into_iter()
        .find(|e| e.id == source)
        .context("官方目录中没有此拓展")?;
    let data = fetch(&format!("{}-{}.zip", entry.id, entry.version), MAX_BYTES).await?;
    ensure!(
        format!("{:x}", Sha256::digest(&data)) == entry.sha256,
        "官方包校验失败，未安装"
    );
    Ok((data, Some(entry)))
}

fn permissions(raw: &Value, package: &super::ExtensionPackage) -> BTreeSet<String> {
    let mut caps = BTreeSet::new();
    for (key, label) in [
        ("renderer", "在 Codex 页面运行脚本"),
        ("backend", "本机后台进程"),
        ("launch", "启动脚本或参数"),
        ("cleanup", "停用时运行清理脚本"),
        ("preload", "页面预加载"),
        ("mcpServers", "注册 MCP 服务"),
        ("agents", "注册角色"),
        ("instructions", "修改全局指令"),
        ("prompts", "提供提示词"),
        ("resources", "提供资源"),
        ("hooks", "执行本机钩子"),
        ("tools", "本机工具"),
        ("toolPipeline", "工具中间件"),
        ("manager", "管理器页面"),
        ("settings", "自定义设置页"),
    ] {
        let active = match key {
            "renderer" => !package.renderer.is_empty(),
            "prompts" => !package.codex.prompts.is_empty(),
            "resources" => !package.codex.resources.is_empty(),
            _ => true,
        };
        if raw.get(key).is_some() && active {
            caps.insert(label.to_owned());
        }
    }
    // 与实际同步共用解析结果，覆盖省略 skills 时自动发现的包内目录。
    for skill in &package.codex.skills {
        if let Some(name) = skill.file_name() {
            caps.insert(format!("安装技能 · {}", name.to_string_lossy()));
        }
    }
    for agent in &package.codex.agents {
        caps.insert(format!("角色 · {}", agent.name));
    }
    for prompt in &package.codex.prompts {
        caps.insert(format!("提示词 · {}", prompt.name));
    }
    for resource in &package.codex.resources {
        caps.insert(format!("资源 · {}", resource.name));
    }
    for (name, label) in [("mcpServers", "MCP"), ("hooks", "Hook")] {
        if let Some(entries) = raw[name].as_object() {
            for id in entries.keys() {
                caps.insert(format!("{label} · {id}"));
            }
        }
    }
    if let Some(routes) = raw["permissions"]["routes"].as_array() {
        for (route, label) in [
            ("/connections/catalog", "读取 SSH 主机目录和连接状态"),
            (
                "/connections/connect",
                "在启动时为已开启自动连接的 SSH 主机恢复连接",
            ),
            (
                "/connections/pause",
                "暂停已保存 SSH 主机的自动连接，卸载后保持暂停",
            ),
            (
                "/connections/project",
                "添加远程默认项目，卸载后保留已有项目",
            ),
        ] {
            if routes.iter().any(|v| v == route) {
                caps.insert(label.to_owned());
            }
        }
    }
    if raw["permissions"]["native"] == true {
        caps.insert("调用 Codex 内部模块和宿主页面运行时，随 Codex 版本变化".to_owned());
    }
    if let Some(obj) = raw["permissions"].as_object() {
        for (name, values) in obj {
            if name == "native" {
                continue;
            }
            if let Some(list) = values.as_array() {
                for v in list {
                    caps.insert(format!("{name} · {}", v.as_str().unwrap_or_default()));
                }
            } else {
                caps.insert(format!("{name} · {values}"));
            }
        }
    }
    caps
}

// 候选包放在扫描目录之外。即使解压或验证失败，扫描器也看不到半个包。
struct Stage(PathBuf);
impl Drop for Stage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn unpack(manager: &UserScriptManager, bytes: &[u8]) -> Result<Stage> {
    let store = manager.store_dir();
    mkdir(&store)?;
    let stage = store.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&stage)?;
    let stage = Stage(stage);
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    ensure!(zip.len() <= LIMIT, "压缩包文件过多");
    let mut remaining = MAX_BYTES;
    let mut seen = BTreeSet::new();
    for i in 0..zip.len() {
        let mut file = zip.by_index(i)?;
        let name = file.name().trim_end_matches('/').to_owned();
        ensure!(
            !name.contains(['\\', ':', '\0'])
                && name.split('/').count() <= 12
                && name
                    .split('/')
                    .all(|c| !c.is_empty() && !c.starts_with('.') && !c.ends_with(['.', ' ']))
                && file.enclosed_name().is_some()
                && seen.insert(name.to_lowercase()),
            "压缩包路径不安全或重复"
        );
        let kind = file.unix_mode().unwrap_or_default() & 0o170000;
        ensure!(
            matches!(kind, 0 | 0o100000 | 0o040000),
            "不允许链接或特殊文件"
        );
        if file.is_dir() {
            continue;
        }
        ensure!(file.size() <= remaining, "解压后文件超出大小限制");
        let path = stage.0.join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        let mut out = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)?;
        let n = std::io::copy(&mut (&mut file).take(remaining + 1), &mut out)?;
        ensure!(n <= remaining && n == file.size(), "文件长度不符");
        remaining -= n;
    }
    Ok(stage)
}

struct Candidate {
    stage: Stage,
    raw: Value,
    old: Option<Value>,
    preview: Value,
    id: String,
}

fn inspect(
    manager: &UserScriptManager,
    bytes: &[u8],
    expected: Option<&Entry>,
) -> Result<Candidate> {
    let stage = unpack(manager, bytes)?;
    let raw = manifest(&stage.0)?;
    let id = raw["id"].as_str().context("缺少拓展 ID")?.to_owned();
    check_id(&id)?;
    let pkg = load_extension_package(&stage.0);
    if let Some(error) = pkg.error {
        bail!("清单校验失败：{error}")
    }
    ensure!(pkg.id == id, "拓展 ID 不一致");
    let incoming = version(&pkg.version)?;
    ensure!(
        crate::settings_catalog::builtin_extension_def(&id).is_none(),
        "此功能仍内置在当前宿主中，请先升级宿主"
    );
    if let Some(entry) = expected {
        ensure!(
            entry.id == id && entry.version == pkg.version,
            "目录与压缩包不一致"
        );
    }
    if let Some(script) = raw.get("cleanup") {
        let name = script.as_str().context("cleanup 必须是文件名")?;
        ensure!(
            name == "cleanup.mjs" && stage.0.join(name).is_file(),
            "清理入口无效"
        );
    }
    for name in credential_names(&raw) {
        ensure!(
            !name.starts_with('.') && !name.is_empty() && !name.contains(['/', '\\', ':']),
            "凭据文件名无效"
        );
    }
    if let Some(names) = raw["privateData"]["indexedDB"].as_array() {
        ensure!(
            names
                .iter()
                .all(|v| v.as_str() == Some(&format!("codex-plus-{id}"))),
            "只能声明本拓展的数据库"
        );
    }
    let inventory = manager.inventory()?;
    ensure!(
        !inventory["scripts"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|s| s["source"] != "installed"
                && s["package"]["id"]
                    .as_str()
                    .is_some_and(|v| v.eq_ignore_ascii_case(&id))),
        "已有同名本地拓展，不会覆盖"
    );
    let dir = manager.installed_dir().join(&id);
    let old = if dir.try_exists()? {
        regular_dir(&manager.installed_dir())?;
        regular_dir(&dir)?;
        let previous = manifest(&dir)?;
        ensure!(
            previous["id"] == id
                && manager
                    .load_config()
                    .scripts
                    .contains_key(&format!("installed:{id}")),
            "同名目录未受管理，拒绝覆盖"
        );
        ensure!(
            incoming > version(previous["version"].as_str().unwrap_or(""))?,
            "只允许更新到较新版本"
        );
        Some(previous)
    } else {
        None
    };
    let caps = permissions(&raw, &pkg);
    let extra = old
        .as_ref()
        .map(|o| {
            caps.difference(&permissions(o, &load_extension_package(&dir)))
                .cloned()
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let preview = json!({"id":id,"name":pkg.name.unwrap_or_else(||id.clone()),"description":pkg.description,"version":pkg.version,
        "permissions":caps,"newPermissions":extra,"sha256":format!("{:x}",Sha256::digest(bytes)),"installedVersion":old.as_ref().map(|v|&v["version"])});
    Ok(Candidate {
        stage,
        raw,
        old,
        preview,
        id,
    })
}

pub async fn preview(manager: &UserScriptManager, source: &str) -> Result<Value> {
    let (bytes, entry) = download(source).await?;
    Ok(inspect(manager, &bytes, entry.as_ref())?.preview)
}

fn restart(raw: &Value) -> bool {
    [
        "launch",
        "preload",
        "mcpServers",
        "agents",
        "hooks",
        "skills",
        "instructions",
    ]
    .iter()
    .any(|k| raw.get(k).is_some())
}

fn credential_names(raw: &Value) -> impl Iterator<Item = &str> {
    raw["privateData"]["credentials"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

fn secret_paths(fields: &Value, prefix: &mut Vec<String>, out: &mut BTreeSet<Vec<String>>) {
    let Some(fields) = fields.as_object() else { return };
    for (key, field) in fields {
        prefix.push(key.clone());
        if field["secret"] == true || field["items"]["secret"] == true {
            out.insert(prefix.clone());
        } else {
            secret_paths(&field["properties"], prefix, out);
        }
        prefix.pop();
    }
}

fn clear_secret_path(config: &mut serde_json::Map<String, Value>, path: &[String]) {
    let Some((key, rest)) = path.split_first() else { return };
    if rest.is_empty() {
        config.remove(key);
    } else if let Some(child) = config.get_mut(key).and_then(Value::as_object_mut) {
        clear_secret_path(child, rest);
    }
}

impl UserScriptManager {
    fn erase_data(&self, id: &str, raw: &Value, purge: bool) -> Result<()> {
        let data = self.data(id);
        if data.try_exists()? {
            regular_dir(data.parent().unwrap())?;
            regular_dir(&data)?;
            if purge {
                for entry in fs::read_dir(&data)? {
                    let entry = entry?;
                    if migration::is_user_content(id, &entry.file_name()) {
                        continue;
                    }
                    if entry.file_type()?.is_dir() {
                        fs::remove_dir_all(entry.path())?;
                    } else {
                        fs::remove_file(entry.path())?;
                    }
                }
            } else {
                let key = format!("installed:{id}");
                let retired_creds = self
                    .load_config()
                    .retired_credentials
                    .remove(&key)
                    .unwrap_or_default();
                for name in credential_names(raw)
                    .chain(retired_creds.iter().map(String::as_str))
                    .chain(["auth.json"])
                {
                    ensure!(
                        !name.starts_with('.')
                            && !name.is_empty()
                            && !name.contains(['/', '\\', ':']),
                        "凭据路径不合法"
                    );
                    if migration::is_user_content(id, name.as_ref()) {
                        continue;
                    }
                    let file = data.join(name);
                    if file.try_exists()? {
                        fs::remove_file(file)?;
                    }
                }
                // Dot 等旧包以 .auth.<pid>.<timestamp>.tmp 原子写凭据。中断写入也必须清掉。
                for entry in fs::read_dir(&data)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let Some(file) = name.to_str() else { continue };
                    let fields: Vec<_> = file.split('.').collect();
                    if matches!(fields.as_slice(),["", "auth", pid, stamp, "tmp"] if pid.parse::<u32>().is_ok() && stamp.parse::<u64>().is_ok())
                        && entry.file_type()?.is_file()
                    {
                        fs::remove_file(entry.path())?;
                    }
                }
                let cache = data.join("cache");
                if cache.try_exists()? {
                    regular_dir(&cache)?;
                    fs::remove_dir_all(cache)?;
                }
            }
            if fs::read_dir(&data)?.next().is_none() {
                fs::remove_dir(&data)?;
            }
        }
        if purge {
            // 即使 Codex 离线，下次页面启动也先完成对应命名空间的清除。
            let _guard = self.lock_for_update()?;
            let marks = self.store_dir().join("purges");
            mkdir(&marks)?;
            crate::settings::atomic_write(
                &marks.join(id),
                uuid::Uuid::new_v4().to_string().as_bytes(),
            )?;
        }
        self.change_config(|c| {
            let key = format!("installed:{id}");
            c.scripts.remove(&key);
            let mut paths = c.retired_secrets.remove(&key).unwrap_or_default();
            c.retired_credentials.remove(&key);
            if purge {
                c.configs.remove(&key);
            } else if let Some(config) = c.configs.get_mut(&key) {
                secret_paths(&raw["config"], &mut Vec::new(), &mut paths);
                for path in paths {
                    clear_secret_path(config, &path);
                }
            }
        })
    }

    // 只保留待清理的包及本次操作编号。旧页面迟到的回执不能误删后一次清理请求。
    fn pending_purges(&self) -> BTreeMap<String, String> {
        let dir = self.store_dir().join("purges");
        if regular_dir(&dir).is_err() {
            return BTreeMap::new();
        }
        let mut pending = BTreeMap::new();
        if let Ok(files) = fs::read_dir(dir) {
            for file in files.flatten() {
                let id = file.file_name().to_string_lossy().into_owned();
                if check_id(&id).is_err() {
                    continue;
                }
                if let Ok(bytes) = read_limit(&file.path(), 64) {
                    let Ok(token) = String::from_utf8(bytes) else {
                        continue;
                    };
                    if uuid::Uuid::parse_str(&token).is_ok() {
                        pending.insert(id, token);
                    }
                }
            }
        }
        pending
    }

    pub(super) async fn complete_purges(&self, socket: &str) {
        let pending = self.pending_purges();
        if pending.is_empty() {
            return;
        }
        let script = format!(
            "({})({})",
            include_str!("../../../assets/inject/extension-purge.js"),
            json!(pending)
        );
        let outcome = crate::bridge::evaluate_script_with_await_promise_timeout(
            socket,
            &script,
            true,
            Duration::from_secs(6),
        )
        .await;
        let Ok(reply) = outcome else { return };
        let Some(encoded) = reply
            .pointer("/result/result/value")
            .and_then(Value::as_str)
        else {
            return;
        };
        let Ok(acknowledged) = serde_json::from_str::<BTreeMap<String, String>>(encoded) else {
            return;
        };
        let Ok(_guard) = self.lock_for_update() else {
            return;
        };
        for (id, token) in acknowledged {
            if pending.get(&id) != Some(&token) {
                continue;
            }
            let marker = self.store_dir().join("purges").join(&id);
            if read_limit(&marker, 64).is_ok_and(|s| s == token.as_bytes()) {
                let _ = fs::remove_file(marker);
            }
        }
    }
}

async fn cleanup(manager: &UserScriptManager, id: &str, raw: &Value) -> Result<()> {
    if raw.get("cleanup").is_none() {
        return Ok(());
    }
    ensure!(raw["cleanup"] == "cleanup.mjs", "清理入口无效");
    let path = manager.installed_dir().join(id).join("cleanup.mjs");
    ensure!(
        fs::symlink_metadata(&path)?.is_file(),
        "清理入口不是普通文件"
    );
    let mut cmd = tokio::process::Command::new(crate::extension_node::require_node()?);
    #[cfg(windows)]
    cmd.creation_flags(crate::windows_create_no_window());
    cmd.arg(path)
        .kill_on_drop(true)
        .env("CODEX_MAX_EXTENSION_DATA_DIR", manager.data(id))
        .env("CODEX_HOME", crate::codex_home::default_codex_home_dir())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let status = tokio::time::timeout(Duration::from_secs(10), cmd.status())
        .await
        .context("拓展清理超时")??;
    ensure!(status.success(), "拓展清理失败，请重试，原包仍保留");
    Ok(())
}

fn sync(manager: &UserScriptManager) -> Result<()> {
    let report = crate::extension_hooks::sync_default(manager);
    for error in [&report["error"], &report["codex"]["error"]] {
        if let Some(e) = error.as_str() {
            bail!("同步 Codex 配置失败：{e}")
        }
    }
    Ok(())
}

async fn live(manager: &UserScriptManager, port: Option<u16>, key: &str) -> Result<bool> {
    let Some(port) = port else { return Ok(false) };
    sync(manager)?;
    let Ok(targets) = crate::cdp::list_targets(port).await else {
        return Ok(false);
    };
    let Ok(target) = super::live_runtime_target(&targets) else {
        return Ok(false);
    };
    let socket = target
        .web_socket_debugger_url
        .as_deref()
        .context("Codex 页面还未就绪")?;
    let result = super::reload_scripts_at(socket, manager).await?;
    if result["reload_mode"] == "page" {
        return Ok(false);
    }
    if let Some(script) = result["scripts"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["key"] == key)
    {
        ensure!(
            script["status"] != "failed",
            "拓展加载失败：{}",
            script["error"]
        );
        return Ok(script["status"] == "loaded" || script["status"] == "disabled");
    }
    Ok(true)
}

async fn stop(
    manager: &UserScriptManager,
    port: Option<u16>,
    id: &str,
    raw: &Value,
) -> Result<bool> {
    let key = format!("installed:{id}");
    manager.set_script_enabled(&key, false)?;
    let active = live(manager, port, &key).await?;
    retire(manager, port, id, raw, active).await?;
    Ok(active)
}

async fn retire(
    manager: &UserScriptManager,
    port: Option<u16>,
    id: &str,
    raw: &Value,
    active: bool,
) -> Result<()> {
    let key = format!("installed:{id}");
    crate::extension_backend::stop(manager, &key, None).await;
    if let Some(port) = port.filter(|_| active && raw.get("backend").is_some()) {
        let targets = crate::cdp::list_targets(port).await?;
        let target = super::live_runtime_target(&targets)?;
        let socket = target
            .web_socket_debugger_url
            .as_deref()
            .context("无法连接后台")?;
        let expr = format!(
            r#"(async()=>{{
              const key={};
              const stops = window.__codexPlusPendingBackendStops;
              if (stops) await Promise.all([...stops.values()].filter(s=>s.key===key).map(s=>s.pending));
              const result=await window.__codexSessionDeleteBridge("/extensions/backend/stop",{{key}});
              if(result?.status!=="ok") throw Error("后台未停止")
            }})()"#,
            json!(key)
        );
        crate::bridge::evaluate_script_with_await_promise(socket, &expr, true).await?;
    }
    cleanup(manager, id, raw).await
}

/// 整体停用保留每个拓展的启停选择，仅退出正在运行的实例。
pub async fn pause_all(manager: &UserScriptManager, port: Option<u16>) -> Result<()> {
    let _lock = manager.store_lock()?;
    let installed = manager.inventory()?;
    manager.set_global_enabled(false)?;
    let active = live(manager, port, "").await?;
    let mut failures = Vec::new();
    for row in installed["scripts"].as_array().into_iter().flatten() {
        if row["source"] != "installed" || row["enabled"] != true {
            continue;
        }
        let Some(id) = row["package"]["id"].as_str() else {
            continue;
        };
        if check_id(id).is_err() || row["key"] != format!("installed:{id}") {
            continue;
        }
        let result: Result<()> = async {
            let dir = manager.installed_dir().join(id);
            regular_dir(&dir)?;
            retire(manager, port, id, &manifest(&dir)?, active).await
        }
        .await;
        if let Err(e) = result {
            failures.push(format!("{id}：{e:#}"));
        }
    }
    ensure!(
        failures.is_empty(),
        "部分拓展清理未完成：{}",
        failures.join("、")
    );
    Ok(())
}

pub async fn disable_cleanup(manager: &UserScriptManager, key: &str, port: u16) -> Result<bool> {
    let Some(id) = key.strip_prefix("installed:") else {
        return Ok(false);
    };
    check_id(id)?;
    let _lock = manager.store_lock()?;
    let dir = manager.installed_dir().join(id);
    regular_dir(&manager.installed_dir())?;
    regular_dir(&dir)?;
    let raw = manifest(&dir)?;
    ensure!(
        raw["id"] == id && manager.load_config().scripts.contains_key(key),
        "该拓展不受管理"
    );
    let attached = stop(manager, Some(port), id, &raw).await?;
    Ok(restart(&raw) || !attached)
}

fn outcome(text: &str, pending: bool) -> Value {
    let message = if pending {
        format!("{text}，等待重启 Codex 后完全生效。")
    } else {
        format!("{text}。")
    };
    json!({"message":message,"restartRequired":pending})
}

pub async fn uninstall(
    manager: &UserScriptManager,
    id: &str,
    purge: bool,
    port: Option<u16>,
) -> Result<Value> {
    check_id(id)?;
    let _lock = manager.store_lock()?;
    let key = format!("installed:{id}");
    let marker = uninstall_marker(manager, id);
    if marker.try_exists()? {
        let mut record: UninstallRecord =
            serde_json::from_slice(&read_limit(&marker, 2 * 1024 * 1024)?)?;
        ensure!(record.id == id, "卸载记录与拓展 ID 不一致");
        if purge && !record.purge {
            record.purge = true;
            crate::settings::atomic_write(&marker, &serde_json::to_vec(&record)?)?;
        }
        manager.recover_interrupted_uninstalls_locked(Some(id))?;
        let attached = live(manager, port, &key).await.unwrap_or(false);
        let pending = !attached || restart(&record.raw);
        if record.purge && manager.pending_purges().contains_key(id) {
            return Ok(outcome(
                "已移除本机程序包和专属文件，网页偏好待 Codex 连接后清理",
                true,
            ));
        }
        return Ok(outcome("已移除拓展包", pending));
    }
    let path = manager.installed_dir().join(id);
    regular_dir(&manager.installed_dir())?;
    regular_dir(&path)?;
    let raw = manifest(&path)?;
    ensure!(
        raw["id"] == id && manager.load_config().scripts.contains_key(&key),
        "该拓展不受管理"
    );
    let pending_dir = uninstall_quarantine(manager, id);
    ensure!(!pending_dir.try_exists()? && !pending_dir.is_symlink(), "{id} 的隔离卸载目录已存在，未覆盖");
    let attached = stop(manager, port, id, &raw).await?;
    // 先记录并隔离包目录，再删除配置登记；中途退出后可按操作记录续做，不会留下无法管理的目录。
    let record = UninstallRecord {
        id: id.to_owned(),
        hash: tree_hash(&path)?,
        purge,
        raw: raw.clone(),
    };
    crate::settings::atomic_write(&marker, &serde_json::to_vec(&record)?)?;
    if let Err(err) = fs::rename(&path, &pending_dir) {
        let _ = fs::remove_file(&marker);
        bail!("包文件未能移除，请稍后重试：{err}");
    }
    // 离线卸载后也不能重复提示补装或重新导入旧偏好。
    manager.mark_import_done(id)?;
    manager.erase_data(id, &raw, purge)?;
    fs::remove_dir_all(&pending_dir)
        .with_context(|| format!("隔离卸载目录未能清理：{}", pending_dir.display()))?;
    let backup = previous(manager, id);
    if backup.exists() {
        regular_dir(&backup)?;
        fs::remove_dir_all(backup)?;
    }
    let _ = fs::remove_file(&marker);
    let mut pending = !attached || restart(&raw);
    if purge && attached {
        pending |= !live(manager, port, &key).await?;
    }
    if purge && manager.pending_purges().contains_key(id) {
        return Ok(outcome(
            "已移除本机程序包和专属文件，网页偏好待 Codex 连接后清理",
            true,
        ));
    }
    Ok(outcome("已移除拓展包", pending))
}

#[cfg(windows)]
fn conventional_node_path(file: &Path) -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Component, Prefix};

    let Some(Component::Prefix(prefix)) = file.components().next() else {
        return None;
    };
    let (skip, network) = match prefix.kind() {
        Prefix::VerbatimDisk(_) => (4, false),
        Prefix::VerbatimUNC(_, _) => (8, true),
        _ => return None,
    };
    let mut path = Vec::new();
    if network {
        path.extend([b'\\' as u16, b'\\' as u16]);
    }
    path.extend(file.as_os_str().encode_wide().skip(skip));
    Some(PathBuf::from(OsString::from_wide(&path)))
}

#[cfg(windows)]
fn node_check_path(file: &Path) -> Result<std::borrow::Cow<'_, Path>> {
    use std::borrow::Cow;

    let Some(path) = conventional_node_path(file) else {
        return Ok(Cow::Borrowed(file));
    };
    // Keep the canonical package path for containment checks. Give Node its
    // Win32 spelling only after confirming it still identifies the same file.
    let resolved = path.canonicalize().context("无法解析 Node 语法检查路径")?;
    ensure!(resolved == file, "Node 语法检查路径与包内文件不一致");
    Ok(Cow::Owned(path))
}

#[cfg(all(test, windows))]
mod node_check_path_tests {
    use super::*;

    #[test]
    fn converts_only_verbatim_drive_and_unc_prefixes() {
        for (input, expected) in [
            (
                r"\\?\C:\Codex Max\示例扩展\main.mjs",
                r"C:\Codex Max\示例扩展\main.mjs",
            ),
            (
                r"\\?\UNC\server\share\示例扩展\main.cjs",
                r"\\server\share\示例扩展\main.cjs",
            ),
        ] {
            assert_eq!(
                conventional_node_path(Path::new(input)).as_deref(),
                Some(Path::new(expected))
            );
        }
        for input in [
            r"C:\plugins\main.js",
            r"\\server\share\main.js",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\main.js",
            r"\\.\COM1",
        ] {
            assert!(conventional_node_path(Path::new(input)).is_none());
        }
    }

    #[test]
    fn converted_filename_resolves_to_the_same_canonical_file() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("语法检查 sample.mjs");
        std::fs::write(&file, "export {};")?;
        let canonical = file.canonicalize()?;
        let argument = node_check_path(&canonical)?;
        assert_eq!(argument.canonicalize()?, canonical);
        assert!(conventional_node_path(&argument).is_none());
        Ok(())
    }
}

async fn syntax_check(stage: &Path) -> Result<()> {
    let pkg = load_extension_package(stage);
    let Some(node) = crate::extension_node::locate_node() else {
        ensure!(pkg.renderer.is_empty(), "未找到 Node，无法验证页面脚本，请先安装 Node 或 Codex");
        return Ok(());
    };
    // 页面脚本最终拼在同一个 try 块中，不按独立 ESM 文件执行。只编译，不运行。
    if !pkg.renderer.is_empty() {
        let mut source = String::from("(() => { try {\n");
        for file in &pkg.renderer {
            source.push_str(&fs::read_to_string(file).context("无法读取页面脚本")?);
            source.push_str("\n;\n");
        }
        source.push_str("} catch (_) {} })();");
        let mut cmd = tokio::process::Command::new(&node);
        #[cfg(windows)]
        cmd.creation_flags(crate::windows_create_no_window());
        cmd.args(["--check", "--input-type=commonjs", "-"])
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null()).kill_on_drop(true);
        let check = async {
            use tokio::io::AsyncWriteExt;
            let mut child = cmd.spawn()?;
            let mut input = child.stdin.take().context("无法打开语法检查输入")?;
            input.write_all(source.as_bytes()).await?;
            drop(input);
            let status = child.wait().await?;
            ensure!(status.success(), "脚本未通过语法检查：页面入口必须能在同一普通脚本作用域中执行");
            Ok::<_, anyhow::Error>(())
        };
        tokio::time::timeout(Duration::from_secs(8), check).await.context("脚本检查超时")??;
    }
    for file in pkg.backend.iter()
        .chain(pkg.launch.before.iter())
        .chain(pkg.launch.after.iter())
        .chain(
            stage
                .join("cleanup.mjs")
                .is_file()
                .then(|| stage.join("cleanup.mjs"))
                .iter(),
        )
    {
        let mut cmd = tokio::process::Command::new(&node);
        cmd.arg("--check").arg("--");
        #[cfg(windows)]
        {
            cmd.creation_flags(crate::windows_create_no_window());
            cmd.arg(node_check_path(file)?.as_ref());
        }
        #[cfg(not(windows))]
        cmd.arg(file);
        cmd.kill_on_drop(true);
        let out = tokio::time::timeout(Duration::from_secs(8), cmd.output())
            .await
            .context("脚本检查超时")??;
        ensure!(
            out.status.success(),
            "脚本未通过语法检查：{}（{}）",
            file.file_name().unwrap_or_default().to_string_lossy(),
            out.status
        );
    }
    Ok(())
}

#[derive(serde::Serialize, Deserialize)]
struct SwitchRecord {
    hash: String,
    candidate: String,
    #[serde(default)]
    replacing_pending: bool,
    enabled: bool,
}

#[derive(serde::Serialize, Deserialize)]
struct UninstallRecord {
    id: String,
    hash: String,
    purge: bool,
    raw: Value,
}

fn uninstall_marker(manager: &UserScriptManager, id: &str) -> PathBuf {
    manager.store_dir().join(format!("uninstall-{id}.json"))
}

fn uninstall_quarantine(manager: &UserScriptManager, id: &str) -> PathBuf {
    manager.store_dir().join(format!("uninstall-{id}"))
}

fn pending_rollback(manager: &UserScriptManager, id: &str) -> PathBuf {
    manager.store_dir().join(format!("replacing-{id}"))
}

fn previous(manager: &UserScriptManager, id: &str) -> PathBuf {
    manager.store_dir().join(format!("previous-{id}"))
}

fn restore(manager: &UserScriptManager, id: &str, backup: &Path) -> Result<()> {
    let current = manager.installed_dir().join(id);
    regular_dir(backup)?;
    ensure!(manifest(backup)?["id"] == id, "备份与拓展不匹配");
    let failed = manager.store_dir().join(uuid::Uuid::new_v4().to_string());
    if current.exists() {
        fs::rename(&current, &failed)?;
    }
    if let Err(e) = fs::rename(backup, &current) {
        if failed.exists() {
            let _ = fs::rename(&failed, &current);
        }
        return Err(e.into());
    }
    crate::extension_backend::invalidate_scan_cache();
    if failed.exists() {
        fs::remove_dir_all(failed)?;
    }
    Ok(())
}

// 管理器离线更新后，启动器第一次真正加载时才能确认候选版。
pub(super) fn settle_updates(manager: &UserScriptManager, inventory: &Value) -> Result<bool> {
    let mut restored = false;
    for row in inventory["scripts"].as_array().into_iter().flatten() {
        let Some(id) = row["key"]
            .as_str()
            .and_then(|s| s.strip_prefix("installed:"))
        else {
            continue;
        };
        check_id(id)?;
        let backup = previous(manager, id);
        if !backup.exists() {
            continue;
        }
        let Some(version) = row["runtimeVersion"].as_str() else {
            continue;
        };
        if row["package"]["version"] != version || row["package"]["id"] != id {
            continue;
        }
        let Ok(_lock) = manager.store_lock() else {
            continue;
        };
        // 读清单到拿锁之间，另一个窗口可能切换了候选包或已经完成回滚。
        let current = manager.installed_dir().join(id);
        if !backup.is_dir() || !current.is_dir() {
            continue;
        }
        let current_manifest = manifest(&current)?;
        if current_manifest["id"] != id || current_manifest["version"] != version {
            continue;
        }
        match row["status"].as_str() {
            Some("loaded") => {
                fs::remove_dir_all(backup)?;
            }
            Some("failed") => {
                restore(manager, id, &backup)?;
                restored = true;
            }
            _ => (),
        }
    }
    Ok(restored)
}

pub async fn install(
    manager: &UserScriptManager,
    source: &str,
    sha256: &str,
    allow_new_permissions: bool,
    port: Option<u16>,
) -> Result<Value> {
    let (bytes, entry) = download(source).await?;
    ensure!(
        format!("{:x}", Sha256::digest(&bytes)) == sha256,
        "预览后安装包已变化，请重新确认"
    );
    let _lock = manager.store_lock()?;
    manager.recover_interrupted_uninstalls_locked(None)?;
    let item = inspect(manager, &bytes, entry.as_ref())?;
    ensure!(
        allow_new_permissions
            || item.preview["newPermissions"]
                .as_array()
                .is_none_or(Vec::is_empty),
        "请单独确认新增权限"
    );
    syntax_check(&item.stage.0).await?;
    let id = &item.id;
    let key = format!("installed:{id}");
    let target = manager.installed_dir().join(id);
    let backup = previous(manager, id);
    let before = manager.load_config();
    let switched_on = before.scripts.get(&key).copied();
    mkdir(&manager.installed_dir())?;
    let active = before.enabled && switched_on == Some(true);
    // 停用时不会收到 loaded。连续更新只替换尚未验证的候选版，保留最早的备份。
    // 本次操作若失败，恢复刚换下的候选版，不能消耗下次启用时的回滚依据。
    let replacing_pending = backup.try_exists()?;
    let rollback = if replacing_pending {
        ensure!(item.old.is_some() && !active, "上一次更新仍待启动验证，请先启动 Codex");
        regular_dir(&backup)?;
        ensure!(manifest(&backup)?["id"] == *id, "备份与拓展不匹配");
        let path = pending_rollback(manager, id);
        ensure!(!path.try_exists()? && !path.is_symlink(), "上一次更新尚未恢复，未覆盖候选包");
        path
    } else {
        backup
    };
    let marker = manager.store_dir().join(format!("switch-{id}.json"));
    if let Some(old) = &item.old {
        let record = SwitchRecord {
            hash: tree_hash(&target)?,
            replacing_pending,
            candidate: tree_hash(&item.stage.0)?,
            enabled: switched_on.unwrap_or(false),
        };
        crate::settings::atomic_write(&marker, &serde_json::to_vec(&record)?)?;
        if active && let Err(e) = stop(manager, port, id, old).await {
            manager.set_script_enabled(&key, true)?;
            let _ = live(manager, port, &key).await;
            let _ = fs::remove_file(&marker);
            return Err(e);
        }
        if let Err(e) = fs::rename(&target, &rollback) {
            manager.set_script_enabled(&key, switched_on.unwrap_or(false))?;
            let _ = live(manager, port, &key).await;
            let _ = fs::remove_file(&marker);
            return Err(e.into());
        }
    }
    let mut placed = false;
    let activation: Result<bool> = async {
        fs::rename(&item.stage.0, &target)?;
        placed = true;
        manager.change_config(|c| {
            transfer_config(c, id);
            if let Some(old) = &item.old {
                let mut paths = BTreeSet::new();
                secret_paths(&old["config"], &mut Vec::new(), &mut paths);
                if !paths.is_empty() {
                    c.retired_secrets.entry(key.clone()).or_default().extend(paths);
                }
                let old_creds: BTreeSet<String> = credential_names(old).map(str::to_owned).collect();
                if !old_creds.is_empty() {
                    c.retired_credentials
                        .entry(key.clone())
                        .or_default()
                        .extend(old_creds);
                }
            }
            if let Some(enabled) = switched_on {
                c.scripts.insert(key.clone(), enabled);
            }
        })?;
        live(manager, port, &key).await
    }
    .await;
    match activation {
        Ok(attached) => {
            if replacing_pending || (attached && active && item.old.is_some()) {
                fs::remove_dir_all(&rollback)?;
            }
            if item.old.is_some() { fs::remove_file(&marker)?; }
            Ok(outcome(
                if item.old.is_some() {
                    "已切换拓展版本"
                } else {
                    "已安装拓展"
                },
                !attached || restart(&item.raw) || item.old.as_ref().is_some_and(restart),
            ))
        }
        Err(e) => {
            let mut rollback_errors = Vec::new();
            if placed {
                if manager.load_config().scripts.get(&key) == Some(&true) {
                    if let Err(err) = manager.set_script_enabled(&key, false) {
                        rollback_errors.push(format!("停用失败：{err:#}"));
                    }
                    let _ = live(manager, port, &key).await;
                }
                let _ = cleanup(manager, id, &item.raw).await;
            }
            if item.old.is_some() {
                if let Err(err) = restore(manager, id, &rollback) {
                    rollback_errors.push(format!("恢复旧包失败：{err:#}"));
                }
            } else if placed && target.exists() {
                if let Err(err) = fs::rename(&target, &item.stage.0) {
                    rollback_errors.push(format!("撤回半安装目录失败：{err:#}"));
                }
            }
            let current = manager.load_config();
            let config_changed = [key.clone(), format!("bundled:{id}")].iter().any(|k| {
                current.scripts.get(k) != before.scripts.get(k)
                    || current.configs.get(k) != before.configs.get(k)
                    || current.retired_secrets.get(k) != before.retired_secrets.get(k)
                    || current.retired_credentials.get(k) != before.retired_credentials.get(k)
            });
            if config_changed {
                if let Err(err) = manager.change_config(|c| {
                    for k in [key.clone(), format!("bundled:{id}")] {
                        c.scripts.remove(&k);
                        c.configs.remove(&k);
                        c.retired_secrets.remove(&k);
                        c.retired_credentials.remove(&k);
                        if let Some(v) = before.scripts.get(&k) {
                            c.scripts.insert(k.clone(), *v);
                        }
                        if let Some(v) = before.configs.get(&k) {
                            c.configs.insert(k.clone(), v.clone());
                        }
                        if let Some(v) = before.retired_secrets.get(&k) {
                            c.retired_secrets.insert(k.clone(), v.clone());
                        }
                        if let Some(v) = before.retired_credentials.get(&k) {
                            c.retired_credentials.insert(k, v.clone());
                        }
                    }
                }) {
                    rollback_errors.push(format!("恢复配置失败：{err:#}"));
                }
            }
            if item.old.is_some() { let _ = fs::remove_file(&marker); }
            let resumed = live(manager, port, &key).await;
            if let Err(r) = resumed {
                rollback_errors.push(format!("恢复页面失败：{r:#}"));
            }
            if !rollback_errors.is_empty() {
                bail!("安装失败，已撤回文件，请重启 Codex：{e:#}。恢复时：{}", rollback_errors.join("；"))
            }
            bail!("安装失败，已回滚：{e:#}")
        }
    }
}

#[cfg(test)]
mod switch_recovery_tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn store_lock_releases_even_if_a_descriptor_is_still_open() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let manager = UserScriptManager::new(
            root.join("builtin"),
            root.join("user"),
            root.join("user_scripts.json"),
        );
        let operation = manager.store_lock()?;
        // 模拟另一线程启动子进程时，fork 与 exec 之间仍持有同一个文件描述的副本。
        let inherited = operation.0.try_clone()?;
        assert!(manager.store_lock().is_err());
        drop(operation);
        let next = manager.store_lock()?;
        drop(inherited);
        assert!(manager.store_lock().is_err());
        drop(next);
        manager.store_lock()?;
        Ok(())
    }

    #[test]
    fn interrupted_update_verifies_the_backup_before_re_enabling_it() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let manager = UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"));
        let backup = previous(&manager, "sample");
        mkdir(&backup)?;
        fs::write(backup.join(EXTENSION_MANIFEST_FILE), r#"{"id":"sample","version":"1.0.0","renderer":"main.js"}"#)?;
        fs::write(backup.join("main.js"), "void 1")?;
        manager.set_script_enabled("installed:sample", false)?;
        let marker = manager.store_dir().join("switch-sample.json");
        let record = SwitchRecord { hash: tree_hash(&backup)?, candidate: "other".into(), replacing_pending: false, enabled: true };
        fs::write(&marker, serde_json::to_vec(&record)?)?;
        fs::write(backup.join("main.js"), "void 2")?;
        assert!(manager.recover_interrupted_updates().is_err());
        assert!(!manager.load_config().scripts["installed:sample"]);
        assert!(marker.exists() && backup.exists());
        fs::write(backup.join("main.js"), "void 1")?;
        manager.recover_interrupted_updates()?;
        assert!(manager.load_config().scripts["installed:sample"]);
        assert!(manager.installed_dir().join("sample/main.js").is_file());
        assert!(!marker.exists() && !backup.exists());
        Ok(())
    }

    #[test]
    fn interrupted_second_upgrade_keeps_the_last_verified_version() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let manager = UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"));
        let verified = previous(&manager, "sample");
        let candidate = pending_rollback(&manager, "sample");
        for (path, script) in [(&verified, "void 1"), (&candidate, "void 2")] {
            mkdir(path)?;
            fs::write(path.join(EXTENSION_MANIFEST_FILE), r#"{"id":"sample","version":"1.0.0","renderer":"main.js"}"#)?;
            fs::write(path.join("main.js"), script)?;
        }
        manager.set_script_enabled("installed:sample", false)?;
        let marker = manager.store_dir().join("switch-sample.json");
        let record = SwitchRecord {
            hash: tree_hash(&candidate)?, candidate: "v3".into(), enabled: false, replacing_pending: true,
        };
        fs::write(&marker, serde_json::to_vec(&record)?)?;
        manager.recover_interrupted_updates()?;
        assert_eq!(fs::read_to_string(verified.join("main.js"))?, "void 1");
        assert_eq!(fs::read_to_string(manager.installed_dir().join("sample/main.js"))?, "void 2");
        assert!(!manager.load_config().scripts["installed:sample"]);
        assert!(!marker.exists() && !candidate.exists());
        Ok(())
    }

    #[test]
    fn interrupted_uninstall_verifies_hash_and_resumes_cleanly() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let manager = UserScriptManager::new(
            root.join("builtin"),
            root.join("user"),
            root.join("user_scripts.json"),
        );
        let installed = manager.installed_dir().join("sample");
        mkdir(&installed)?;
        let raw = json!({"id":"sample","version":"1.0.0","renderer":"main.js","privateData":{"credentials":["secret.json"]}});
        fs::write(installed.join(EXTENSION_MANIFEST_FILE), raw.to_string())?;
        fs::write(installed.join("main.js"), "void 1")?;
        manager.set_script_enabled("installed:sample", true)?;
        let data = manager.data("sample");
        mkdir(&data)?;
        fs::write(data.join("secret.json"), "{}")?;
        let record = UninstallRecord {
            id: "sample".into(),
            hash: tree_hash(&installed)?,
            purge: false,
            raw,
        };
        let marker = uninstall_marker(&manager, "sample");
        mkdir(&manager.store_dir())?;
        fs::write(&marker, serde_json::to_vec(&record)?)?;
        let conflict = uninstall_quarantine(&manager, "sample");
        mkdir(&conflict)?;
        fs::write(conflict.join("notes"), "keep")?;
        assert!(manager.recover_interrupted_updates().is_err());
        assert_eq!(fs::read_to_string(conflict.join("notes"))?, "keep");
        assert!(installed.exists() && marker.exists());
        fs::remove_dir_all(conflict)?;
        // 目录被外部篡改时，必须拒绝自动删除。
        fs::write(installed.join("main.js"), "void 2")?;
        assert!(manager.recover_interrupted_updates().is_err());
        assert!(installed.exists() && marker.exists());
        // 恢复原内容后，重启恢复应自动完成卸载并清理凭据与隔离目录。
        fs::write(installed.join("main.js"), "void 1")?;
        manager.recover_interrupted_updates()?;
        assert!(!installed.exists());
        assert!(!uninstall_quarantine(&manager, "sample").exists());
        assert!(!marker.exists());
        assert!(!data.join("secret.json").exists());
        assert!(!manager.load_config().scripts.contains_key("installed:sample"));
        Ok(())
    }
}

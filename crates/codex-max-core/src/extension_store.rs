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
    fn store_lock(&self) -> Result<fs::File> {
        let store = self.store_dir();
        mkdir(&store)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(store.join("operation.lock"))?;
        fs2::FileExt::try_lock_exclusive(&lock).context("另一项拓展操作正在进行，请稍后重试")?;
        Ok(lock)
    }

    pub fn migrate_legacy_extensions(&self) -> Result<()> {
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
        ("hooks", "执行本机钩子"),
        ("tools", "本机工具"),
        ("toolPipeline", "工具中间件"),
        ("manager", "管理器页面"),
        ("settings", "自定义设置页"),
    ] {
        if raw.get(key).is_some() && (key != "renderer" || !package.renderer.is_empty()) {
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

fn clear_secrets(value: &mut Value, field: &Value) {
    if let Some(map) = value.as_object_mut() {
        if let Some(fields) = field["properties"].as_object() {
            for (k, f) in fields {
                if f["secret"] == true {
                    map.remove(k);
                } else if let Some(item) = map.get_mut(k) {
                    clear_secrets(item, f);
                }
            }
        }
    } else if let Some(list) = value.as_array_mut() {
        for v in list {
            clear_secrets(v, &field["items"]);
        }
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
                for name in credential_names(raw).chain(["auth.json"]) {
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
            if purge {
                c.configs.remove(&key);
            } else if let Some(config) = c.configs.get_mut(&key) {
                let mut value = Value::Object(std::mem::take(config));
                clear_secrets(&mut value, &json!({"properties": raw["config"]}));
                *config = value
                    .as_object_mut()
                    .map(std::mem::take)
                    .unwrap_or_default();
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
    let path = manager.installed_dir().join(id);
    regular_dir(&manager.installed_dir())?;
    regular_dir(&path)?;
    let raw = manifest(&path)?;
    let key = format!("installed:{id}");
    ensure!(
        raw["id"] == id && manager.load_config().scripts.contains_key(&key),
        "该拓展不受管理"
    );
    let attached = stop(manager, port, id, &raw).await?;
    // 离线卸载后也不能重复提示补装或重新导入旧偏好。
    manager.mark_import_done(id)?;
    manager.erase_data(id, &raw, purge)?;
    if let Err(err) = fs::remove_dir_all(&path) {
        manager.set_script_enabled(&key, false)?;
        bail!("包文件未能移除，请稍后重试：{err}");
    }
    let backup = previous(manager, id);
    if backup.exists() {
        regular_dir(&backup)?;
        fs::remove_dir_all(backup)?;
    }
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
    let Some(node) = crate::extension_node::locate_node() else {
        return Ok(());
    };
    let pkg = load_extension_package(stage);
    // 只解析，不执行用户提供的脚本。
    for file in pkg
        .renderer
        .iter()
        .chain(pkg.backend.iter())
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
        let Ok(_lock) = manager.store_lock() else {
            continue;
        };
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
        manager.store_dir().join(uuid::Uuid::new_v4().to_string())
    } else {
        backup
    };
    if let Some(old) = &item.old {
        if active && let Err(e) = stop(manager, port, id, old).await {
            manager.set_script_enabled(&key, true)?;
            let _ = live(manager, port, &key).await;
            return Err(e);
        }
        if let Err(e) = fs::rename(&target, &rollback) {
            manager.set_script_enabled(&key, switched_on.unwrap_or(false))?;
            let _ = live(manager, port, &key).await;
            return Err(e.into());
        }
    }
    let mut placed = false;
    let activation: Result<bool> = async {
        fs::rename(&item.stage.0, &target)?;
        placed = true;
        manager.change_config(|c| {
            transfer_config(c, id);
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
            if placed {
                manager.set_script_enabled(&key, false)?;
                let _ = live(manager, port, &key).await;
                let _ = cleanup(manager, id, &item.raw).await;
            }
            if item.old.is_some() {
                restore(manager, id, &rollback)?;
            } else if placed {
                fs::rename(&target, &item.stage.0)?;
            }
            manager.change_config(|c| {
                for k in [key.clone(), format!("bundled:{id}")] {
                    c.scripts.remove(&k);
                    c.configs.remove(&k);
                    if let Some(v) = before.scripts.get(&k) {
                        c.scripts.insert(k.clone(), *v);
                    }
                    if let Some(v) = before.configs.get(&k) {
                        c.configs.insert(k, v.clone());
                    }
                }
            })?;
            let resumed = live(manager, port, &key).await;
            if let Err(r) = resumed {
                bail!("安装失败，已撤回文件，请重启 Codex：{e:#}。恢复时：{r:#}")
            }
            bail!("安装失败，已回滚：{e:#}")
        }
    }
}

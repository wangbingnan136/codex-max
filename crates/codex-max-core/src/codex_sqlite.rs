use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

/// 读取已打开 SQLite 文件的稳定身份。
/// 采集期间源文件可能被替换或轮转，路径和创建时间不足以区分，优先使用系统文件身份。
pub fn opened_file_identity(file: &fs::File) -> std::io::Result<(u64, u64)> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };

        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe {
            GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info)
                .map_err(|_| std::io::Error::last_os_error())?;
        }
        Ok((
            u64::from(info.dwVolumeSerialNumber),
            (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
        ))
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata()?;
        Ok((metadata.dev(), metadata.ino()))
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = file;
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "opened file identity is unavailable on this platform",
        ))
    }
}

pub fn default_codex_home_dir() -> PathBuf {
    crate::codex_home::default_codex_home_dir()
}

pub fn codex_session_db_path() -> PathBuf {
    codex_session_db_path_from_home(&default_codex_home_dir())
}

pub fn codex_session_db_path_from_home(home: &Path) -> PathBuf {
    let paths = codex_session_db_paths_from_home(home);
    paths
        .iter()
        .find(|path| sqlite_has_table(path, "threads"))
        .cloned()
        .or_else(|| paths.into_iter().next())
        .unwrap_or_else(|| legacy_state_db_path(home))
}

pub fn codex_session_db_paths_from_home(home: &Path) -> Vec<PathBuf> {
    let sqlite_home = resolve_sqlite_home_home_or_default(home);
    codex_session_db_paths_in_home(&sqlite_home)
}

pub(crate) fn codex_session_db_paths_in_home(home: &Path) -> Vec<PathBuf> {
    let mut paths = codex_sqlite_dir_session_dbs(home);
    let legacy = legacy_state_db_path(home);
    if !paths.iter().any(|path| path == &legacy) {
        paths.push(legacy);
    }
    paths
}

pub fn codex_thread_reference_db_paths_from_home(home: &Path) -> Vec<PathBuf> {
    let sqlite_home = resolve_sqlite_home_home_or_default(home);
    let mut paths = codex_sqlite_dir_thread_reference_dbs(&sqlite_home);
    let legacy = legacy_state_db_path(&sqlite_home);
    if !paths.iter().any(|path| path == &legacy) {
        paths.push(legacy);
    }
    paths
}

/// codex 客户端日志数据库路径（固定文件名）。
pub fn codex_logs_db_path_from_home(home: &Path) -> PathBuf {
    let sqlite_home = resolve_sqlite_home_home_or_default(home);
    sqlite_home.join("logs_2.sqlite")
}

pub fn codex_sqlite_sidecar_paths(db_path: &Path) -> [PathBuf; 3] {
    let sidecar = |suffix: &str| {
        let mut path = db_path.as_os_str().to_owned();
        path.push(suffix);
        PathBuf::from(path)
    };
    [db_path.to_path_buf(), sidecar("-wal"), sidecar("-shm")]
}

pub fn relative_to_codex_home(home: &Path, path: &Path) -> PathBuf {
    path.strip_prefix(home).unwrap_or(path).to_path_buf()
}

fn resolve_sqlite_home_from_env() -> Option<PathBuf> {
    resolve_sqlite_home(std::env::var_os("CODEX_SQLITE_HOME"))
}

pub(crate) fn resolve_sqlite_home_home_or_default(home: &Path) -> PathBuf {
    resolve_sqlite_home_from_env().unwrap_or_else(|| home.to_path_buf())
}

fn resolve_sqlite_home(value: Option<OsString>) -> Option<PathBuf> {
    let path = PathBuf::from(value?);
    (!path.as_os_str().is_empty() && path.is_dir()).then_some(path)
}

fn legacy_state_db_path(home: &Path) -> PathBuf {
    home.join("state_5.sqlite")
}

fn codex_sqlite_dir_session_dbs(home: &Path) -> Vec<PathBuf> {
    codex_sqlite_dir_dbs_with_tables(home, &["threads", "automation_runs", "inbox_items"])
}

fn codex_sqlite_dir_thread_reference_dbs(home: &Path) -> Vec<PathBuf> {
    codex_sqlite_dir_dbs_with_tables(
        home,
        &[
            "threads",
            "local_thread_catalog",
            "automation_runs",
            "inbox_items",
            "sessions",
            "messages",
            "thread_dynamic_tools",
            "thread_goals",
            "thread_spawn_edges",
            "stage1_outputs",
            "agent_job_items",
        ],
    )
}

fn codex_sqlite_dir_dbs_with_tables(home: &Path, tables: &[&str]) -> Vec<PathBuf> {
    let sqlite_dir = home.join("sqlite");
    let Ok(entries) = fs::read_dir(sqlite_dir) else {
        return Vec::new();
    };
    let mut candidates = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_file())
        .filter(|path| is_sqlite_candidate(path))
        .filter(|path| has_any_table(path, tables))
        .collect::<Vec<_>>();
    candidates.sort_by_key(|path| {
        (
            path.file_name()
                .map(|name| name != OsStr::new("codex-dev.db"))
                .unwrap_or(true),
            path.file_name().map(|name| name.to_os_string()),
        )
    });
    candidates
}

fn is_sqlite_candidate(path: &Path) -> bool {
    matches!(
        path.extension().and_then(OsStr::to_str),
        Some("db") | Some("sqlite") | Some("sqlite3")
    )
}

fn has_any_table(path: &Path, tables: &[&str]) -> bool {
    tables.iter().any(|table| sqlite_has_table(path, table))
}

fn sqlite_has_table(path: &Path, table: &str) -> bool {
    let Ok(db) = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
    else {
        return false;
    };
    db.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        [table],
        |_| Ok(()),
    )
    .is_ok()
}

fn connection_has_table(db: &Connection, table: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        [table],
        |_| Ok(()),
    )
    .is_ok()
}

fn connection_has_column(db: &Connection, table: &str, column: &str) -> bool {
    db.query_row(
        &format!("SELECT 1 FROM pragma_table_info('{table}') WHERE name = ?1 LIMIT 1"),
        [column],
        |_| Ok(()),
    )
    .is_ok()
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadResumeModelMetadata {
    pub thread_id: String,
    pub model: String,
    pub reasoning_effort: Option<String>,
}

/// 一次只读查询取得原生恢复所用的模型设置；不读取或改写会话正文。
pub fn thread_resume_model_metadata(
    home: &Path,
    thread_id: &str,
) -> anyhow::Result<Option<ThreadResumeModelMetadata>> {
    use rusqlite::OptionalExtension;
    anyhow::ensure!(
        !thread_id.is_empty() && thread_id.len() <= 128 && thread_id.trim() == thread_id,
        "Invalid thread ID"
    );
    let mut snapshot = None;
    for db_path in codex_session_db_paths_from_home(home) {
        if !db_path.exists() {
            continue;
        }
        let db = Connection::open_with_flags(
            &db_path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        db.busy_timeout(std::time::Duration::from_millis(50))?;
        if !connection_has_table(&db, "threads") {
            continue;
        }
        if !connection_has_column(&db, "threads", "model")
            || !connection_has_column(&db, "threads", "reasoning_effort")
        {
            let contains_thread: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM threads WHERE id = ?1)", [thread_id], |row| row.get(0),
            )?;
            anyhow::ensure!(!contains_thread, "Saved thread model settings are unavailable");
            continue;
        }
        let row = db.query_row(
            "SELECT model, reasoning_effort FROM threads WHERE id = ?1",
            [thread_id],
            |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?)),
        ).optional()?;
        let Some((model, reasoning_effort)) = row else {
            continue;
        };
        let model = model.filter(|value| !value.trim().is_empty())
            .ok_or_else(|| anyhow::anyhow!("Saved thread model is missing"))?;
        anyhow::ensure!(
            reasoning_effort.as_ref().is_none_or(|value| !value.trim().is_empty()),
            "Saved thread reasoning effort is invalid"
        );
        let current = ThreadResumeModelMetadata {
            thread_id: thread_id.to_string(),
            model,
            reasoning_effort,
        };
        anyhow::ensure!(
            snapshot.as_ref().is_none_or(|previous| previous == &current),
            "Conflicting saved thread model settings"
        );
        snapshot = Some(current);
    }
    Ok(snapshot)
}

/// 读出「未归档目标模式任务」对应 thread 的持久化模型（取 updated_at 最新一条）。
/// 用于重启后把 config.toml 的默认 model 对齐到长线目标任务实际使用的模型，
/// 防止恢复任务静默回落到 model_list 第一条（issue #2264）。
/// 任何 schema 不匹配 / 库不可读都返回 None，由调用端回落旧行为。
pub fn latest_unarchived_goal_thread_model(home: &Path) -> Option<String> {
    for db_path in codex_session_db_paths_from_home(home) {
        if !db_path.exists() {
            continue;
        }
        let Ok(db) =
            Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        else {
            continue;
        };
        if !connection_has_table(&db, "automation_runs") || !connection_has_table(&db, "threads") {
            continue;
        }
        if !connection_has_column(&db, "threads", "model") {
            continue;
        }
        let Ok(model) = db.query_row(
            "SELECT t.model FROM automation_runs a \
             JOIN threads t ON t.id = a.thread_id \
             WHERE COALESCE(a.archived_reason, '') = '' AND COALESCE(t.model, '') != '' \
             ORDER BY a.updated_at DESC LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        ) else {
            continue;
        };
        let model = model.trim();
        if !model.is_empty() {
            return Some(model.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::codex_logs_db_path_from_home;
    use super::codex_session_db_paths_from_home;
    use super::codex_session_db_paths_in_home;
    use super::codex_thread_reference_db_paths_from_home;
    use super::resolve_sqlite_home;
    use super::resolve_sqlite_home_from_env;
    use super::resolve_sqlite_home_home_or_default;
    use std::ffi::OsString;
    use std::sync::Mutex;

    static SQLITE_HOME_MUTEX: Mutex<()> = Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn sidecar_paths_preserve_non_utf8_directory_bytes() {
        use std::os::unix::ffi::OsStrExt;
        use std::path::Path;

        let db = Path::new(std::ffi::OsStr::from_bytes(b"home-\xff/state.sqlite"));
        let [main, wal, shm] = super::codex_sqlite_sidecar_paths(db);
        assert_eq!(main, db);
        assert_eq!(wal.as_os_str().as_bytes(), b"home-\xff/state.sqlite-wal");
        assert_eq!(shm.as_os_str().as_bytes(), b"home-\xff/state.sqlite-shm");
    }

    fn with_sqlite_home_env<T, F: FnOnce() -> T>(value: Option<&std::path::Path>, action: F) -> T {
        let _guard = SQLITE_HOME_MUTEX.lock().unwrap();
        let previous = std::env::var_os("CODEX_SQLITE_HOME");
        match value {
            Some(value) => unsafe { std::env::set_var("CODEX_SQLITE_HOME", value) },
            None => unsafe { std::env::remove_var("CODEX_SQLITE_HOME") },
        }
        let result = action();
        match previous {
            Some(value) => unsafe { std::env::set_var("CODEX_SQLITE_HOME", value) },
            None => unsafe { std::env::remove_var("CODEX_SQLITE_HOME") },
        }
        result
    }

    #[test]
    fn resolves_existing_sqlite_home() {
        let temp = tempfile::tempdir().expect("create temp dir");
        assert_eq!(
            resolve_sqlite_home(Some(OsString::from(temp.path()))),
            Some(temp.path().to_path_buf())
        );
    }

    #[test]
    fn ignores_missing_sqlite_home() {
        let temp = tempfile::tempdir().expect("create temp dir");
        assert_eq!(
            resolve_sqlite_home(Some(OsString::from(temp.path().join("missing")))),
            None
        );
    }

    #[test]
    fn finds_session_databases_relative_to_sqlite_home() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let sqlite_dir = temp.path().join("sqlite");
        std::fs::create_dir(&sqlite_dir).expect("create sqlite dir");
        let database = sqlite_dir.join("codex-dev.db");
        let connection = rusqlite::Connection::open(&database).expect("create database");
        connection
            .execute("CREATE TABLE threads (id TEXT PRIMARY KEY)", [])
            .expect("create threads table");
        drop(connection);

        assert_eq!(
            codex_session_db_paths_in_home(temp.path()),
            vec![database, temp.path().join("state_5.sqlite")]
        );
    }

    #[test]
    fn resolves_sqlite_home_override_from_env_before_home() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let home = temp.path().join("home");
        let sqlite_home = temp.path().join("sqlite-override");
        std::fs::create_dir_all(&home).expect("create home");
        std::fs::create_dir_all(&sqlite_home).expect("create sqlite override home");

        with_sqlite_home_env(Some(&sqlite_home), || {
            assert_eq!(resolve_sqlite_home_from_env(), Some(sqlite_home.clone()));
            assert_eq!(resolve_sqlite_home_home_or_default(&home), sqlite_home);
        });
    }

    #[test]
    fn session_thread_reference_and_logs_paths_share_sqlite_home_override() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let home = temp.path().join("home");
        let sqlite_home = temp.path().join("sqlite-override");
        let legacy_logs = home.join("logs_2.sqlite");
        let legacy_session = home.join("state_5.sqlite");
        std::fs::create_dir_all(&home).expect("create home");
        std::fs::create_dir_all(&sqlite_home.join("sqlite")).expect("create override sqlite dir");

        let thread_reference_db = sqlite_home.join("sqlite").join("threads-reference.db");
        let connection =
            rusqlite::Connection::open(&thread_reference_db).expect("create thread reference db");
        connection
            .execute("CREATE TABLE threads (id TEXT PRIMARY KEY)", [])
            .expect("create threads table");
        connection
            .execute("CREATE TABLE messages (id TEXT PRIMARY KEY)", [])
            .expect("create messages table");
        drop(connection);

        let session_db = sqlite_home.join("state_5.sqlite");
        let connection = rusqlite::Connection::open(&session_db).expect("create session db");
        connection
            .execute("CREATE TABLE threads (id TEXT PRIMARY KEY)", [])
            .expect("create threads table");
        drop(connection);

        std::fs::write(&legacy_logs, b"legacy logs").expect("write legacy logs");
        std::fs::write(&legacy_session, b"legacy state").expect("write legacy session");

        with_sqlite_home_env(Some(&sqlite_home), || {
            let session_paths = codex_session_db_paths_from_home(&home);
            let thread_reference_paths = codex_thread_reference_db_paths_from_home(&home);
            let logs_path = codex_logs_db_path_from_home(&home);

            assert!(session_paths.contains(&session_db));
            assert!(!session_paths.iter().any(|path| path == &legacy_session));
            assert_eq!(logs_path, sqlite_home.join("logs_2.sqlite"));
            assert!(thread_reference_paths.contains(&thread_reference_db));
            assert!(
                !thread_reference_paths
                    .iter()
                    .any(|path| path == &legacy_session)
            );
        });
    }

    #[test]
    fn missing_override_falls_back_to_codex_home() {
        let temp = tempfile::tempdir().expect("create temp dir");
        let home = temp.path().join("home");
        let missing_sqlite_home = temp.path().join("missing-sqlite-home");
        let home_sqlite = home.join("sqlite");
        let home_db = home_sqlite.join("codex-dev.db");
        std::fs::create_dir_all(&home_sqlite).expect("create home sqlite dir");
        let connection = rusqlite::Connection::open(&home_db).expect("create home db");
        connection
            .execute("CREATE TABLE threads (id TEXT PRIMARY KEY)", [])
            .expect("create threads table");
        drop(connection);

        with_sqlite_home_env(Some(&missing_sqlite_home), || {
            let session_paths = codex_session_db_paths_from_home(&home);
            assert!(session_paths.contains(&home_db));
            assert_eq!(
                codex_logs_db_path_from_home(&home),
                home.join("logs_2.sqlite")
            );
        });
    }

}

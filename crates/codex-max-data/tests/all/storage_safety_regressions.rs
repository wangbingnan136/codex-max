use codex_max_core::models::{DeleteStatus, SessionRef};
use codex_max_data::{BackupStore, SQLiteStorageAdapter, delete_local_from_paths};
use rusqlite::Connection;
use serde_json::json;
use std::{fs, path::Path};

fn session() -> SessionRef {
    SessionRef::new("t", "fixture").unwrap()
}
fn database(path: &Path, rollout: &Path) {
    Connection::open(path)
        .unwrap()
        .execute_batch("CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,rollout_path TEXT);")
        .unwrap();
    Connection::open(path)
        .unwrap()
        .execute(
            "INSERT INTO threads VALUES('t','fixture',?1)",
            [rollout.to_string_lossy().as_ref()],
        )
        .unwrap();
}
fn sidebar(home: &Path) {
    fs::create_dir_all(home).unwrap();
    fs::write(
        home.join("session_index.jsonl"),
        "{\"id\":\"t\",\"thread_name\":\"fixture\",\"updated_at\":\"2026-10-17T00:00:00Z\"}\n",
    )
    .unwrap();
    fs::write(
        home.join(".codex-global-state.json"),
        json!({"projectless-thread-ids":["t"],"thread-workspace-root-hints":{"t":"C:/fixture"}})
            .to_string(),
    )
    .unwrap();
}
fn count(path: &Path) -> i64 {
    Connection::open(path)
        .unwrap()
        .query_row("SELECT count(*) FROM threads", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn safety_top_level_backup_failure_does_not_remove_session_index_or_sidebar() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let rollout = home.join("rollout.jsonl");
    fs::write(&rollout, b"original data").unwrap();
    let db = home.join("state.db");
    database(&db, &rollout);
    let index = fs::read(home.join("session_index.jsonl")).unwrap();
    let state = fs::read(home.join(".codex-global-state.json")).unwrap();
    let result = delete_local_from_paths(
        [db.clone()],
        BackupStore::new(temp.path().join("backups")).with_file_byte_limit(1),
        &session(),
        Some(&home),
    );
    assert_eq!(result.status, DeleteStatus::Failed, "{}", result.message);
    assert!(result.undo_token.is_none());
    assert_eq!(count(&db), 1);
    assert!(fs::read(home.join("session_index.jsonl")).unwrap() == index);
    assert!(fs::read(home.join(".codex-global-state.json")).unwrap() == state);
    assert_eq!(fs::read(&rollout).unwrap(), b"original data");
}

#[test]
fn safety_multi_database_partial_delete_keeps_failure_and_all_undo_information() {
    for fail_first in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        sidebar(&home);
        let small = home.join("small.jsonl");
        let large = home.join("large.jsonl");
        fs::write(&small, b"ok").unwrap();
        fs::write(&large, b"larger than the byte budget").unwrap();
        let a = home.join("a.db");
        let b = home.join("b.db");
        database(&a, &small);
        database(&b, &large);
        let paths = if fail_first {
            vec![b.clone(), a.clone()]
        } else {
            vec![a.clone(), b.clone()]
        };
        let store = BackupStore::new(temp.path().join("backups")).with_file_byte_limit(8);
        let result = delete_local_from_paths(paths.clone(), store.clone(), &session(), Some(&home));
        assert_eq!(
            result.status,
            DeleteStatus::Failed,
            "partial deletion must not be full success: {}",
            result.message
        );
        assert!(result.message.contains("budget"));
        assert_eq!(count(&a), 0);
        assert_eq!(count(&b), 1);
        assert!(!small.exists());
        assert!(large.exists());
        assert!(result.undo_token.is_some());
        assert!(result.backup_path.is_some());
        let restored = SQLiteStorageAdapter::new(&a, store)
            .with_allowed_db_paths(paths)
            .with_codex_home(&home)
            .undo(result.undo_token.as_deref().unwrap());
        assert_eq!(
            restored.status,
            DeleteStatus::Undone,
            "{}",
            restored.message
        );
        assert_eq!(count(&a), 1);
        assert_eq!(count(&b), 1);
        assert!(small.exists());
    }
}

#[test]
fn safety_undo_recreates_a_missing_session_index() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let rollout = home.join("rollout.jsonl");
    fs::write(&rollout, b"data").unwrap();
    let db = home.join("state.db");
    database(&db, &rollout);
    let adapter = SQLiteStorageAdapter::new(&db, BackupStore::new(temp.path().join("backups")))
        .with_codex_home(&home);
    let deleted = adapter.delete_local(&session());
    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    fs::remove_file(home.join("session_index.jsonl")).unwrap();
    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());
    assert_eq!(
        restored.status,
        DeleteStatus::Undone,
        "{}",
        restored.message
    );
    assert!(
        home.join("session_index.jsonl").is_file(),
        "Undone requires restored index"
    );
    assert!(
        fs::read_to_string(home.join("session_index.jsonl"))
            .unwrap()
            .contains("\"id\":\"t\"")
    );
    assert_eq!(count(&db), 1);
    assert!(rollout.exists());
}

#[test]
fn safety_undo_index_io_failure_is_detected_before_restoring_database() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let rollout = home.join("rollout.jsonl");
    fs::write(&rollout, b"data").unwrap();
    let db = home.join("state.db");
    database(&db, &rollout);
    let adapter = SQLiteStorageAdapter::new(&db, BackupStore::new(temp.path().join("backups")))
        .with_codex_home(&home);
    let deleted = adapter.delete_local(&session());
    assert_eq!(deleted.status, DeleteStatus::LocalDeleted);
    fs::remove_file(home.join("session_index.jsonl")).unwrap();
    fs::create_dir(home.join("session_index.jsonl")).unwrap();
    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());
    assert_eq!(
        restored.status,
        DeleteStatus::Failed,
        "{}",
        restored.message
    );
    assert!(restored.undo_token.is_some());
    assert_eq!(count(&db), 0);
    assert!(!rollout.exists());
}

#[test]
fn safety_corrupt_backup_structure_never_reports_undone_or_restores_rows() {
    for corruption in [
        json!(null),
        json!({}),
        json!({"threads":[]}),
        json!({"threads":[],"__sidebar":{"thread_id":"t","global_state":{},"catalog":[]}}),
        json!({"threads":"not an array"}),
        json!({"threads":["not a row"]}),
        json!({"threads":[{}]}),
        json!({"threads":[{"id":{}}]}),
        json!({"__files":[{}]}),
        json!({"__session_index":[3]}),
        json!({"__sidebar":"bad"}),
    ] {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        sidebar(&home);
        let rollout = home.join("rollout.jsonl");
        fs::write(&rollout, b"data").unwrap();
        let db = home.join("state.db");
        database(&db, &rollout);
        let store = BackupStore::new(temp.path().join("backups"));
        let adapter = SQLiteStorageAdapter::new(&db, store.clone()).with_codex_home(&home);
        let deleted = adapter.delete_local(&session());
        let token = deleted.undo_token.unwrap();
        let mut backup = store.read_backup(&token).unwrap();
        if corruption.is_null() {
            backup = json!({});
        } else {
            backup["tables"] = corruption;
        }
        fs::write(store.path_for(&token), backup.to_string()).unwrap();
        let restored = adapter.undo(&token);
        assert_eq!(
            restored.status,
            DeleteStatus::Failed,
            "{}",
            restored.message
        );
        assert!(restored.undo_token.is_some());
        assert_eq!(count(&db), 0);
        assert!(!rollout.exists());
    }
}

#[test]
fn safety_unsupported_schema_is_a_hard_failure_without_index_cleanup() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let db = home.join("unknown.db");
    Connection::open(&db)
        .unwrap()
        .execute_batch("CREATE TABLE unrelated(id TEXT)")
        .unwrap();
    let index = fs::read(home.join("session_index.jsonl")).unwrap();
    let state = fs::read(home.join(".codex-global-state.json")).unwrap();
    let result = delete_local_from_paths(
        [db],
        BackupStore::new(temp.path().join("backups")),
        &session(),
        Some(&home),
    );
    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.message.contains("Unsupported"));
    assert_eq!(fs::read(home.join("session_index.jsonl")).unwrap(), index);
    assert_eq!(
        fs::read(home.join(".codex-global-state.json")).unwrap(),
        state
    );
}

#[test]
fn safety_failed_database_transaction_keeps_its_backup_alongside_successful_backups() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let small = home.join("small.jsonl");
    let blocked = home.join("blocked.jsonl");
    fs::write(&small, b"ok").unwrap();
    fs::write(&blocked, b"ok").unwrap();
    let a = home.join("a.db");
    let b = home.join("b.db");
    database(&a, &small);
    database(&b, &blocked);
    Connection::open(&b).unwrap().execute_batch("CREATE TRIGGER keep_thread BEFORE DELETE ON threads BEGIN SELECT RAISE(ABORT, 'fixture transaction blocked'); END;").unwrap();
    let store = BackupStore::new(temp.path().join("backups"));
    let result = delete_local_from_paths(
        [a.clone(), b.clone()],
        store.clone(),
        &session(),
        Some(&home),
    );
    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.message.contains("fixture transaction blocked"));
    assert!(result.backup_path.is_none());
    // 事务失败的诊断备份保留，但不能放进需要撤销的操作列表。
    assert_eq!(fs::read_dir(temp.path().join("backups")).unwrap().flatten()
        .filter(|e| e.path().extension().is_some_and(|ext| ext == "json")).count(), 2);
    let token = result.undo_token.unwrap();
    assert!(store.path_for(&token).is_file());
    assert_eq!((count(&a), count(&b)), (0, 1));
    let restored = SQLiteStorageAdapter::new(&a, store).with_allowed_db_paths([b.clone()])
        .with_codex_home(&home).undo(&token);
    assert_eq!(restored.status, DeleteStatus::Undone, "{}", restored.message);
    assert_eq!((count(&a), count(&b)), (1, 1));
    assert!(small.exists() && blocked.exists());
}

#[test]
fn safety_session_index_only_backups_remain_undoable_for_legacy_and_v2() {
    for legacy in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        fs::create_dir(&home).unwrap();
        let db = home.join("state.db");
        Connection::open(&db)
            .unwrap()
            .execute_batch("CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,rollout_path TEXT)")
            .unwrap();
        let store = BackupStore::new(temp.path().join("backups"));
        let token = store
            .write_backup(
                "t",
                &db,
                json!({"__session_index":["{\"id\":\"t\",\"thread_name\":\"fixture\"}"]}),
            )
            .unwrap();
        if legacy {
            let mut backup = store.read_backup(&token).unwrap();
            backup.as_object_mut().unwrap().remove("version");
            fs::write(store.path_for(&token), backup.to_string()).unwrap();
        }
        let result = SQLiteStorageAdapter::new(&db, store)
            .with_codex_home(&home)
            .undo(&token);
        assert_eq!(result.status, DeleteStatus::Undone, "{}", result.message);
        assert!(
            fs::read_to_string(home.join("session_index.jsonl"))
                .unwrap()
                .contains("\"id\":\"t\"")
        );
    }
}

#[test]
fn safety_grouped_undo_validates_every_manifest_before_restoring_any_rows() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let a_file = home.join("a.jsonl");
    let b_file = home.join("b.jsonl");
    fs::write(&a_file, b"ok").unwrap();
    fs::write(&b_file, b"ok").unwrap();
    let a = home.join("a.db");
    let b = home.join("b.db");
    database(&a, &a_file);
    database(&b, &b_file);
    let store = BackupStore::new(temp.path().join("backups"));
    let result = delete_local_from_paths(
        [a.clone(), b.clone()],
        store.clone(),
        &session(),
        Some(&home),
    );
    assert_eq!(result.status, DeleteStatus::LocalDeleted);
    let token = result.undo_token.unwrap();
    let tokens: Vec<String> = serde_json::from_str(&token).unwrap();
    let mut corrupt = store.read_backup(&tokens[1]).unwrap();
    corrupt["tables"] = json!({"threads":"bad"});
    fs::write(store.path_for(&tokens[1]), corrupt.to_string()).unwrap();
    let restored = SQLiteStorageAdapter::new(&a, store)
        .with_allowed_db_paths([b.clone()])
        .with_codex_home(&home)
        .undo(&token);
    assert_eq!(restored.status, DeleteStatus::Failed);
    assert_eq!(restored.undo_token, Some(token));
    assert_eq!(count(&a), 0);
    assert_eq!(count(&b), 0);
    assert!(!a_file.exists());
    assert!(!b_file.exists());
}

#[test]
fn index_only_delete_is_undoable_without_any_sqlite_file() {
    let t = tempfile::tempdir().unwrap();
    let home = t.path().join("home");
    sidebar(&home);
    let store = BackupStore::new(t.path().join("backups"));
    let deleted = delete_local_from_paths([], store.clone(), &session(), Some(&home));
    assert_eq!(deleted.status, DeleteStatus::LocalDeleted, "{}", deleted.message);
    assert!(!fs::read_to_string(home.join("session_index.jsonl")).unwrap().contains("fixture"));
    let restored = SQLiteStorageAdapter::new(home.join("missing.db"), store).with_codex_home(&home)
        .undo(&deleted.undo_token.unwrap());
    assert_eq!(restored.status, DeleteStatus::Undone, "{}", restored.message);
    assert!(fs::read_to_string(home.join("session_index.jsonl")).unwrap().contains("fixture"));
    assert!(fs::read_to_string(home.join(".codex-global-state.json")).unwrap().contains("fixture"));
}

#[test]
fn rollout_restore_can_retry_with_the_same_token() {
    let t = tempfile::tempdir().unwrap();
    let parent = t.path().join("sessions");
    fs::create_dir(&parent).unwrap();
    let file = parent.join("rollout.jsonl");
    fs::write(&file, "message").unwrap();
    let db = t.path().join("state.db");
    database(&db, &file);
    let adapter = SQLiteStorageAdapter::new(&db, BackupStore::new(t.path().join("backups")));
    let token = adapter.delete_local(&session()).undo_token.unwrap();
    fs::remove_dir(&parent).unwrap();
    fs::write(&parent, "blocked").unwrap();
    assert_eq!(adapter.undo(&token).status, DeleteStatus::Failed);
    assert_eq!(count(&db), 0);
    fs::remove_file(&parent).unwrap();
    assert_eq!(adapter.undo(&token).status, DeleteStatus::Undone);
    assert_eq!(fs::read_to_string(file).unwrap(), "message");
    assert_eq!(count(&db), 1);
}

#[test]
fn grouped_restore_rolls_back_published_files_if_a_later_directory_is_blocked() {
    let temp = tempfile::tempdir().unwrap();
    let first = temp.path().join("first.jsonl");
    let parent = temp.path().join("sessions");
    fs::create_dir(&parent).unwrap();
    let second = parent.join("second.jsonl");
    fs::write(&first, "one").unwrap();
    fs::write(&second, "two").unwrap();
    let a = temp.path().join("first.db");
    let b = temp.path().join("second.db");
    database(&a, &first);
    database(&b, &second);
    let store = BackupStore::new(temp.path().join("backups"));
    let deleted = delete_local_from_paths([a.clone(), b.clone()], store.clone(), &session(), None);
    let token = deleted.undo_token.unwrap();
    let adapter = SQLiteStorageAdapter::new(&a, store).with_allowed_db_paths([b.clone()]);
    fs::remove_dir(&parent).unwrap();
    fs::write(&parent, "blocked").unwrap();
    assert_eq!(adapter.undo(&token).status, DeleteStatus::Failed);
    assert_eq!((count(&a), count(&b)), (0, 0));
    assert!(!first.exists());
    assert_eq!(fs::read_to_string(&parent).unwrap(), "blocked");
    fs::remove_file(&parent).unwrap();
    let result = adapter.undo(&token);
    assert_eq!(result.status, DeleteStatus::Undone, "{}", result.message);
    assert_eq!((count(&a), count(&b)), (1, 1));
    assert_eq!(fs::read_to_string(first).unwrap(), "one");
    assert_eq!(fs::read_to_string(second).unwrap(), "two");
}

#[test]
fn bug02_grouped_undo_survives_second_db_commit_lock_and_resumes_on_retry() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let first = home.join("first.jsonl");
    let second = home.join("second.jsonl");
    let second_body = "two\n".repeat(1024 * 1024);
    fs::write(&first, "one").unwrap();
    fs::write(&second, &second_body).unwrap();
    let a = home.join("a.db");
    let b = home.join("b.db");
    database(&a, &first);
    database(&b, &second);
    let store = BackupStore::new(temp.path().join("backups"));
    let deleted = delete_local_from_paths([a.clone(), b.clone()], store.clone(), &session(), Some(&home));
    assert_eq!(deleted.status, DeleteStatus::LocalDeleted, "{}", deleted.message);
    let token = deleted.undo_token.unwrap();
    assert!(!first.exists() && !second.exists());

    // 预检通过后，在第一份原文刚落盘时对第二库加只读事务锁，逼迫第二库在 commit 阶段报错。
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let first_watch = first.clone();
    let b_watch = b.clone();
    let locker = std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !first_watch.exists() && std::time::Instant::now() < deadline {
            std::thread::yield_now();
        }
        let conn = Connection::open(&b_watch).unwrap();
        conn.execute_batch("BEGIN DEFERRED; SELECT count(*) FROM threads;").unwrap();
        let _ = release_rx.recv();
        let _ = conn.execute_batch("ROLLBACK");
    });

    let adapter = SQLiteStorageAdapter::new(&a, store.clone())
        .with_allowed_db_paths([b.clone()])
        .with_codex_home(&home);
    let first_try = adapter.undo(&token);
    let _ = release_tx.send(());
    let _ = locker.join();
    assert_eq!(first_try.status, DeleteStatus::Failed, "{}", first_try.message);
    assert!(first_try.message.to_lowercase().contains("locked"), "{}", first_try.message);
    assert_eq!((count(&a), count(&b)), (1, 0));
    assert!(first.exists(), "committed database must keep its restored rollout");
    assert!(!second.exists(), "uncommitted database must roll back its restored rollout");

    // 解锁后使用同一 undo_token 重试应续做第二库与索引，恢复完整。
    let retry = adapter.undo(&token);
    assert_eq!(retry.status, DeleteStatus::Undone, "{}", retry.message);
    assert_eq!((count(&a), count(&b)), (1, 1));
    assert_eq!(fs::read_to_string(&first).unwrap(), "one");
    assert_eq!(fs::read_to_string(&second).unwrap(), second_body);
    assert!(fs::read_to_string(home.join("session_index.jsonl")).unwrap().contains("\"id\":\"t\""));

    // 完整撤销完成后，重复撤销仍按冲突拦截。
    let again = adapter.undo(&token);
    assert_eq!(again.status, DeleteStatus::Failed);
    assert!(again.message.to_lowercase().contains("restore conflict"));
}

#[test]
fn unreadable_second_database_reports_preserved_rollout_and_keeps_undo() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let rollout = home.join("saved.jsonl");
    fs::write(&rollout, "body").unwrap();
    let db = home.join("ok.db");
    database(&db, &rollout);
    let bad = home.join("bad.db");
    fs::write(&bad, "invalid sqlite").unwrap();
    let store = BackupStore::new(temp.path().join("backups"));
    let result = delete_local_from_paths([db, bad], store, &session(), Some(&home));
    assert_eq!(result.status, DeleteStatus::Failed);
    assert!(result.message.contains("已保留可能共用的会话原文"), "{}", result.message);
    assert!(result.undo_token.is_some());
    assert_eq!(fs::read_to_string(rollout).unwrap(), "body");
}

#[test]
fn bug03_shared_rollout_survives_partial_delete_and_restores_cleanly() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    sidebar(&home);
    let shared = home.join("shared.jsonl");
    fs::write(&shared, "shared rollout body").unwrap();
    let a = home.join("a.db");
    let b = home.join("b.db");
    database(&a, &shared);
    database(&b, &shared);
    Connection::open(&b)
        .unwrap()
        .execute_batch("CREATE TRIGGER keep_b BEFORE DELETE ON threads BEGIN SELECT RAISE(ABORT, 'refuse delete'); END;")
        .unwrap();
    let store = BackupStore::new(temp.path().join("backups"));
    let deleted = delete_local_from_paths([a.clone(), b.clone()], store.clone(), &session(), Some(&home));
    assert_eq!(deleted.status, DeleteStatus::Failed, "{}", deleted.message);
    assert_eq!((count(&a), count(&b)), (0, 1));
    assert!(shared.exists(), "shared rollout must stay while second db still references it");
    let restored = SQLiteStorageAdapter::new(&a, store)
        .with_allowed_db_paths([b.clone()])
        .with_codex_home(&home)
        .undo(deleted.undo_token.as_deref().unwrap());
    assert_eq!(restored.status, DeleteStatus::Undone, "{}", restored.message);
    assert_eq!((count(&a), count(&b)), (1, 1));
    assert_eq!(fs::read_to_string(&shared).unwrap(), "shared rollout body");
}

#[test]
fn bug05_repeated_session_index_titles_preserve_latest_title_on_undo() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    fs::create_dir_all(&home).unwrap();
    let older = r#"{"id":"t","thread_name":"旧标题","updated_at":"2026-10-16T00:00:00Z"}"#;
    let newer = r#"{"id":"t","thread_name":"最新标题","updated_at":"2026-10-17T00:00:00Z"}"#;
    fs::write(home.join("session_index.jsonl"), format!("{older}\n{newer}\n")).unwrap();
    let rollout = home.join("rollout.jsonl");
    fs::write(&rollout, "body").unwrap();
    let db = home.join("state.db");
    database(&db, &rollout);
    let adapter = SQLiteStorageAdapter::new(&db, BackupStore::new(temp.path().join("backups")))
        .with_codex_home(&home);
    let deleted = adapter.delete_local(&session());
    assert_eq!(deleted.status, DeleteStatus::LocalDeleted, "{}", deleted.message);
    let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());
    assert_eq!(restored.status, DeleteStatus::Undone, "{}", restored.message);
    let index = fs::read_to_string(home.join("session_index.jsonl")).unwrap();
    let lines: Vec<&str> = index.lines().collect();
    assert_eq!(lines.len(), 2, "both historical title entries should be restored: {index}");
    assert_eq!(lines[0], older);
    assert_eq!(lines[1], newer);
}

#[test]
fn bug06_generic_sessions_with_local_prefix_backup_and_restore_session_index() {
    for raw_id in ["local:t", "t"] {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("home");
        sidebar(&home);
        let db = home.join("generic.db");
        Connection::open(&db)
            .unwrap()
            .execute_batch(&format!(
                "CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT);
                 INSERT INTO sessions VALUES('{raw_id}', 'fixture');"
            ))
            .unwrap();
        let adapter = SQLiteStorageAdapter::new(&db, BackupStore::new(temp.path().join("backups")))
            .with_codex_home(&home);
        let target = SessionRef::new(raw_id, "fixture").unwrap();
        let deleted = adapter.delete_local(&target);
        assert_eq!(deleted.status, DeleteStatus::LocalDeleted, "{}", deleted.message);
        assert!(
            !fs::read_to_string(home.join("session_index.jsonl"))
                .unwrap()
                .contains("\"id\":\"t\"")
        );
        let restored = adapter.undo(deleted.undo_token.as_deref().unwrap());
        assert_eq!(restored.status, DeleteStatus::Undone, "{}", restored.message);
        assert!(
            fs::read_to_string(home.join("session_index.jsonl"))
                .unwrap()
                .contains("\"id\":\"t\""),
            "session_index entry missing after undo for {raw_id}"
        );
        let row_id: String = Connection::open(&db)
            .unwrap()
            .query_row("SELECT id FROM sessions", [], |r| r.get(0))
            .unwrap();
        assert_eq!(row_id, raw_id);
    }
}

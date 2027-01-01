//! 拓展只读访问会话历史：线程表列表、搜索、rollout 整理与分页。

use codex_max_core::extension_history::{call, route_at};
use serde_json::{Value, json};
use std::fs;

fn home_with_threads() -> tempfile::TempDir {
    let temp = tempfile::tempdir().unwrap();
    let rollout = temp.path().join("rollout-a.jsonl");
    let lines = [
        json!({"type": "session_meta", "payload": {"id": "t-a"}}),
        json!({"type": "turn_context", "payload": {"turn_id": "turn-1"}}),
        json!({"type": "response_item", "timestamp": "2026-10-30T01:00:00Z", "payload": {"type": "message", "role": "developer", "content": [{"type": "input_text", "text": "系统说明"}]}}),
        json!({"type": "response_item", "payload": {"type": "message", "role": "user", "id": "u1", "content": [
            {"type": "input_text", "text": "<environment_context>cwd</environment_context>"},
            {"type": "input_text", "text": "帮我画图"}]}}),
        json!({"type": "response_item", "payload": {"type": "reasoning", "summary": [{"type": "summary_text", "text": "先想想"}], "encrypted_content": "密文"}}),
        json!({"type": "response_item", "payload": {"type": "function_call", "name": "shell", "arguments": "{\"cmd\":\"ls\"}", "call_id": "c1"}}),
        json!({"type": "response_item", "payload": {"type": "function_call_output", "call_id": "c1", "output": "a.txt"}}),
        json!({"type": "response_item", "payload": {"type": "message", "role": "assistant", "id": "m1", "phase": "final_answer", "content": [{"type": "output_text", "text": "画好了"}]}}),
        json!({"type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"total_tokens": 120}, "last_token_usage": {"total_tokens": 20}, "model_context_window": 1000}}}),
        json!({"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn-1", "duration_ms": 1500, "last_agent_message": "画好了"}}),
        json!({"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn-2"}}),
        json!({"type": "response_item", "payload": {"type": "message", "role": "user", "id": "u2", "content": [{"type": "input_text", "text": "再改改"}]}}),
        json!({"type": "event_msg", "payload": {"type": "turn_aborted", "turn_id": "turn-2", "reason": "interrupted"}}),
    ];
    fs::write(&rollout, lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\nnot json\n").unwrap();
    let db = rusqlite::Connection::open(temp.path().join("state_5.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, cwd TEXT, model TEXT, created_at INTEGER, updated_at INTEGER, archived INTEGER, first_user_message TEXT);",
    )
    .unwrap();
    for (id, title, updated, archived, rollout) in [
        ("t-a", "画曲线图", 30, 0, rollout.to_string_lossy().to_string()),
        ("t-b", "修 100% 的 bug", 20, 0, String::new()),
        ("t-c", "旧会话", 10, 1, String::new()),
    ] {
        db.execute(
            "INSERT INTO threads VALUES (?1, ?2, ?3, '/work', 'gpt', 1, ?4, ?5, ?3)",
            rusqlite::params![id, rollout, title, updated, archived],
        )
        .unwrap();
    }
    temp
}

fn ids(value: &Value) -> Vec<String> {
    value.as_array().unwrap().iter().map(|session| session["id"].as_str().unwrap().to_string()).collect()
}

#[test]
fn session_queries_list_filter_and_search_read_only() {
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    assert_eq!(ids(&call(home, "listSessions", &json!({})).unwrap()), ["t-a", "t-b"], "新到旧，默认不含归档");
    assert_eq!(ids(&call(home, "listSessions", &json!({"archived": true})).unwrap()), ["t-c"]);
    assert_eq!(ids(&call(home, "filterSessions", &json!({"cwd": "/wo", "createdAfter": 1})).unwrap()), ["t-a", "t-b"]);
    assert_eq!(ids(&call(home, "filterSessions", &json!({"id": "t-b"})).unwrap()), ["t-b"]);
    assert_eq!(ids(&call(home, "filterSessions", &json!({"id": "t-c"})).unwrap()), ["t-c"], "按 id 查不受归档状态限制");
    assert_eq!(ids(&call(home, "filterSessions", &json!({"cwd": "/work", "archived": true})).unwrap()), ["t-c"]);
    assert_eq!(call(home, "readTitle", &json!("t-a")).unwrap(), "画曲线图");

    // % 按字面量匹配，不当通配符；游标分页。
    let found = call(home, "searchSessions", &json!({"query": "100%"})).unwrap();
    assert_eq!(ids(&found["items"]), ["t-b"]);
    assert!(found["nextCursor"].is_null());
    let first = call(home, "searchSessions", &json!({"query": "", "limit": 1})).unwrap();
    assert_eq!(ids(&first["items"]), ["t-a"]);
    let second = call(home, "searchSessions", &json!({"query": "", "limit": 1, "cursor": first["nextCursor"]})).unwrap();
    assert_eq!(ids(&second["items"]), ["t-b"]);

    // 路由包一层 { status, result }；未知方法、缺 id 报错。
    let routed = route_at(home, &json!({"method": "readTitle", "params": {"id": "t-b"}})).unwrap();
    assert_eq!(routed["result"], "修 100% 的 bug");
    assert!(call(home, "deleteSession", &json!("t-a")).unwrap_err().to_string().contains("没有方法"));
    assert!(call(home, "readSession", &json!({})).unwrap_err().to_string().contains("缺少会话 id"));
    assert!(call(home, "readSession", &json!("t-b")).unwrap_err().to_string().contains("没有 rollout"));
}

#[test]
fn read_title_uses_latest_sidebar_name_and_refreshes_after_changes() {
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let index = home.join("session_index.jsonl");

    assert_eq!(call(home, "readTitle", &json!("t-a")).unwrap(), "画曲线图");
    fs::write(
        &index,
        concat!(
            "{\"id\":\"t-a\",\"thread_name\":\"旧名\"}\n",
            "not json\n",
            "{\"id\":\"t-a\",\"thread_name\":\" 新名 \"}\r\n",
            "{\"id\":\"t-a\",\"thread_name\":\"  \"}\n",
            "{\"id\":\"ghost\",\"thread_name\":\"不存在的会话\"}\n",
        ),
    )
    .unwrap();
    assert_eq!(call(home, "readTitle", &json!("t-a")).unwrap(), "新名");
    assert_eq!(call(home, "readTitle", &json!("t-b")).unwrap(), "修 100% 的 bug");
    assert!(call(home, "readTitle", &json!("ghost")).unwrap_err().to_string().contains("没有找到会话"));

    // 文件指纹不变时复用缓存；超过最大缓存时间后仍会重新读取。
    let modified = fs::metadata(&index).unwrap().modified().unwrap();
    let text = fs::read_to_string(&index).unwrap().replace(" 新名 ", " 缓存 ");
    fs::write(&index, text).unwrap();
    fs::OpenOptions::new().write(true).open(&index).unwrap()
        .set_times(fs::FileTimes::new().set_modified(modified)).unwrap();
    assert_eq!(call(home, "readTitle", &json!("t-a")).unwrap(), "新名");

    use std::io::Write;
    let mut file = fs::OpenOptions::new().append(true).open(&index).unwrap();
    writeln!(file, "{{\"id\":\"t-a\",\"thread_name\":\"再次改名\"}}").unwrap();
    drop(file);
    assert_eq!(call(home, "readTitle", &json!("t-a")).unwrap(), "再次改名");

    fs::remove_file(&index).unwrap();
    assert_eq!(call(home, "readTitle", &json!("t-a")).unwrap(), "画曲线图");
}

#[test]
fn read_title_keeps_names_separate_between_homes() {
    let _guard = crate::common::global_state_lock();
    let first = home_with_threads();
    let second = home_with_threads();
    fs::write(first.path().join("session_index.jsonl"), "{\"id\":\"t-a\",\"thread_name\":\"第一处\"}\n").unwrap();
    fs::write(second.path().join("session_index.jsonl"), "{\"id\":\"t-a\",\"thread_name\":\"第二处\"}\n").unwrap();
    assert_eq!(call(first.path(), "readTitle", &json!("t-a")).unwrap(), "第一处");
    assert_eq!(call(second.path(), "readTitle", &json!("t-a")).unwrap(), "第二处");
    assert_eq!(call(first.path(), "readTitle", &json!("t-a")).unwrap(), "第一处");
    let second_index = second.path().join("session_index.jsonl");
    fs::remove_file(&second_index).unwrap();
    fs::create_dir(&second_index).unwrap();
    assert_eq!(call(second.path(), "readTitle", &json!("t-a")).unwrap(), "画曲线图");
}

#[test]
fn session_events_follow_the_event_log_shape() {
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let read = call(home, "readSession", &json!("t-a")).unwrap();
    assert_eq!(read["session"]["title"], "画曲线图");
    let events = read["events"].as_array().unwrap();
    let kinds = events.iter().map(|event| event["type"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(kinds, [
        "turn/start", "user/message", "assistant/reasoning", "tool/call", "tool/result", "assistant/message",
        "token/usage", "turn/complete",
        "turn/start", "user/message", "turn/aborted",
    ]);
    assert!(events.iter().enumerate().all(|(index, event)| event["seq"] == index), "seq 连续");
    assert_eq!(events[1]["data"]["text"], "帮我画图", "去掉开发者消息与环境上下文");
    assert_eq!(events[1]["data"]["turn"], "turn-1");
    assert_eq!(events[3]["data"]["name"], "shell");
    assert_eq!(events[4]["data"]["output"], "a.txt");
    assert_eq!(events[5]["data"]["phase"], "final_answer");
    assert_eq!(events[6]["data"]["contextWindow"], 1000);
    assert_eq!(events[7]["data"], json!({"turn": "turn-1", "durationMs": 1500, "lastMessage": "画好了"}));
    assert_eq!(events[9]["data"]["turn"], "turn-2");
    assert_eq!(events[10]["data"]["reason"], "interrupted");
    assert!(!read.to_string().contains("密文"), "不返回加密推理");

    let messages = call(home, "listEvents", &json!({"id": "t-a", "types": ["user/message", "assistant/message"], "fromEnd": true, "limit": 2})).unwrap();
    let texts = messages.as_array().unwrap().iter().map(|event| event["data"]["text"].as_str().unwrap()).collect::<Vec<_>>();
    assert_eq!(texts, ["画好了", "再改改"]);
    let filtered = call(home, "filterEvents", &json!({"id": "t-a", "text": "A.TXT"})).unwrap();
    assert_eq!(filtered[0]["type"], "tool/result", "文本检索不分大小写");
    let window = call(home, "readEvent", &json!({"sessionId": "t-a", "seq": 3, "before": 1, "after": 1})).unwrap();
    assert_eq!(window.as_array().unwrap().iter().map(|event| event["seq"].as_u64().unwrap()).collect::<Vec<_>>(), [2, 3, 4]);
    let hits = call(home, "searchEvents", &json!({"query": "再改"})).unwrap();
    assert_eq!(hits["items"][0]["sessionId"], "t-a");
    assert_eq!(hits["items"][0]["event"]["seq"], 9);
}

#[test]
fn cached_pages_are_independent_and_keep_filtered_order() {
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let query = json!({"id": "t-a", "types": ["user/message", "assistant/message"], "fromEnd": true, "offset": 1, "limit": 2});
    let mut page = call(home, "listEvents", &query).unwrap();
    assert_eq!(page[0]["seq"], 1);
    assert_eq!(page[1]["seq"], 5);
    page[1]["data"]["text"] = json!("changed by caller");
    let event = call(home, "readEventsSince", &json!({"sessionId": "t-a", "seq": 5, "limit": 1})).unwrap();
    assert_eq!(event[0]["data"]["text"], "画好了");
    assert_eq!(call(home, "readEventsSince", &json!({"sessionId": "t-a", "seq": 11})).unwrap(), json!([]));
    assert_eq!(call(home, "listEvents", &json!({"id": "t-a", "fromEnd": true, "offset": 99})).unwrap(), json!([]));
}

#[test]
fn event_search_stops_at_page_boundaries_across_sessions() {
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let file = home.join("rollout-b.jsonl");
    fs::write(&file, json!({"type": "response_item", "payload": {"type": "message", "role": "user",
        "content": [{"type": "input_text", "text": "画圆"}]}}).to_string()).unwrap();
    let db = rusqlite::Connection::open(home.join("state_5.sqlite")).unwrap();
    db.execute("UPDATE threads SET rollout_path = ?1 WHERE id = 't-b'", [file.to_str().unwrap()]).unwrap();
    let search = |cursor: &str| call(home, "searchEvents", &json!({"query": "画", "cursor": cursor, "limit": 1})).unwrap();
    let first = search("0");
    assert_eq!(first["items"][0]["event"]["seq"], 1);
    assert_eq!(first["nextCursor"], "1");
    let next = search("1");
    assert_eq!(next["items"][0]["event"]["seq"], 5);
    assert_eq!(next["nextCursor"], "2");
    let last = search("2");
    assert_eq!(last["items"][0]["sessionId"], "t-b");
    assert!(last["nextCursor"].is_null());
    assert_eq!(search(&usize::MAX.to_string()), json!({"items": [], "nextCursor": null}));
}

#[test]
fn cached_events_refresh_when_the_rollout_grows() {
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let before = call(home, "readEventsSince", &json!({"sessionId": "t-a", "seq": 9})).unwrap();
    assert_eq!(before.as_array().unwrap().len(), 2, "seq 9、10");
    // 往 rollout 追加一条助手消息：缓存按修改时间与大小失效，增量读取能拿到新事件。
    let rollout = home.join("rollout-a.jsonl");
    let mut content = std::fs::read_to_string(&rollout).unwrap();
    content.push_str(&json!({"type": "response_item", "payload": {"type": "message", "role": "assistant", "id": "m2", "content": [{"type": "output_text", "text": "改好了"}]}}).to_string());
    content.push('\n');
    std::fs::write(&rollout, content).unwrap();
    let after = call(home, "readEventsSince", &json!({"sessionId": "t-a", "seq": 11})).unwrap();
    assert_eq!(after[0]["type"], "assistant/message");
    assert_eq!(after[0]["data"]["text"], "改好了");
    assert_eq!(after[0]["seq"], 11);
    let all = call(home, "searchEvents", &json!({"query": "改好"})).unwrap();
    assert_eq!(all["items"][0]["event"]["seq"], 11, "全量搜索看到新内容");
}

#[test]
fn append_preserves_turn_and_sequence_and_rechecks_changed_content() {
    use std::io::Write;
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let path = home.join("rollout-a.jsonl");
    let read = |seq| call(home, "readEventsSince", &json!({"sessionId": "t-a", "seq": seq})).unwrap();
    let append = |text: &str| fs::OpenOptions::new().append(true).open(&path).unwrap().write_all(text.as_bytes()).unwrap();
    assert_eq!(read(0).as_array().unwrap().len(), 11);
    append("{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"turn_id\":\"turn-2\"}}\r\n");
    assert_eq!(read(11), json!([]));
    append("{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call_output\",");
    assert_eq!(read(11), json!([]));
    append("\"output\":\"完整\"}}");
    let tail = read(11);
    assert_eq!(tail[0]["data"]["turn"], "turn-2");
    assert_eq!(tail[0]["data"]["output"], "完整");
    append("\n");
    assert_eq!(read(11), tail);
    let rewritten = fs::read_to_string(&path).unwrap().replace("帮我画图", "改了中间的内容");
    fs::write(&path, rewritten).unwrap();
    assert_eq!(read(1)[0]["data"]["text"], "改了中间的内容");
    fs::write(&path, "").unwrap();
    assert_eq!(read(0), json!([]));
}

#[test]
fn search_miss_expires_on_append_replacement_and_filter_change() {
    use std::io::Write;
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let db = rusqlite::Connection::open(home.join("state_5.sqlite")).unwrap();
    let message = |text: &str| format!("{}\n", json!({"type":"response_item", "payload":{"type":"function_call_output","output":text}}));
    for i in 0..70 {
        let path = home.join(format!("r{i}.jsonl"));
        fs::write(&path, message("old")).unwrap();
        db.execute("INSERT INTO threads (id, rollout_path, updated_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![format!("id{i}"), path.to_str(), 100 + i]).unwrap();
    }
    let search = |types: &str| call(home, "searchEvents", &json!({"query":"NEW","types":types})).unwrap()["items"].clone();
    assert_eq!(search("tool/result"), json!([]));
    assert_eq!(search("tool/result"), json!([]));
    let path = home.join("r69.jsonl");
    let latest = || call(home, "readEventsSince", &json!({"sessionId": "id69"})).unwrap();
    assert_eq!(latest()[0]["data"]["output"], "old");
    let modified = path.metadata().unwrap().modified().unwrap();
    let replacement = home.join("replacement");
    fs::write(&replacement, message("new")).unwrap();
    fs::File::options().write(true).open(&replacement).unwrap().set_modified(modified).unwrap();
    fs::rename(&replacement, &path).unwrap();
    assert_eq!(latest()[0]["data"]["output"], "new");
    assert_eq!(search("tool/result")[0]["sessionId"], "id69");
    fs::OpenOptions::new().append(true).open(home.join("r0.jsonl")).unwrap().write_all(message("new").as_bytes()).unwrap();
    assert_eq!(search("tool/result").as_array().unwrap().len(), 2);
    assert_eq!(search("user/message"), json!([]));
    let hits = search("tool/result");
    assert_eq!(hits.as_array().unwrap().len(), 2);
    assert_eq!(hits[1]["sessionId"], "id0");
}

#[test]
fn concurrent_tail_reads_after_a_multi_block_append_match_a_cold_read() {
    use std::io::Write;
    let _guard = crate::common::global_state_lock();
    let home = home_with_threads();
    let home = home.path();
    let path = home.join("rollout-a.jsonl");
    let read = || call(home, "readEventsSince", &json!({"sessionId": "t-a", "seq": 11})).unwrap();
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    writeln!(file, "{}", json!({"type":"ignored","payload":"长".repeat(50000)})).unwrap();
    assert_eq!(read(), json!([]));
    for i in 0..3 {
        writeln!(file, "{}", json!({"type":"response_item","payload":{"type":"function_call_output","output":i}})).unwrap();
        std::thread::scope(|scope| {
            let readers: Vec<_> = (0..4).map(|_| scope.spawn(read)).collect();
            for reader in readers {
                let events = reader.join().unwrap();
                assert_eq!(events.as_array().unwrap().len(), i + 1);
                assert_eq!(events[i]["seq"], 11 + i);
                assert_eq!(events[i]["data"]["turn"], "turn-2");
            }
        });
    }
    let tail = read();
    drop(file);
    let copy = home.join("replaced.jsonl");
    fs::copy(&path, &copy).unwrap();
    fs::rename(copy, path).unwrap();
    assert_eq!(read(), tail);
}

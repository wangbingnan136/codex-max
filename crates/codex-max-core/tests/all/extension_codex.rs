//! 拓展声明的 Codex 原生能力：技能装进 ~/.codex/skills、子 agent 与 MCP 服务器写进 config.toml、
//! 全局指令合并进 AGENTS.md 的托管段；停用后只撤掉自己写过的，不碰用户自己的同名条目。

use codex_max_core::extension_codex::{SKILL_MARKER, sync, sync_instructions_text, try_sync_instructions_text};
use codex_max_core::user_scripts::UserScriptManager;
use serde_json::{Value, json};
use std::fs;

fn manager(temp: &tempfile::TempDir) -> UserScriptManager {
    UserScriptManager::new(temp.path().join("builtin"), temp.path().join("user"), temp.path().join("user_scripts.json"))
}

fn write_package(temp: &tempfile::TempDir, id: &str, manifest: Value, files: &[(&str, &str)]) {
    let dir = temp.path().join("user").join(id);
    fs::create_dir_all(&dir).unwrap();
    for (path, content) in files {
        let path = dir.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }
    let mut manifest = manifest;
    manifest["id"] = json!(id);
    manifest["name"] = json!(format!("拓展 {id}"));
    fs::write(dir.join("codexpp.json"), manifest.to_string()).unwrap();
}

#[test]
fn skills_agents_mcp_servers_and_instructions_sync_into_codex_home() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(&temp);
    let home = temp.path().join("codex-home");
    fs::create_dir_all(home.join("skills/user-own")).unwrap();
    fs::write(home.join("skills/user-own/SKILL.md"), "用户自己的技能").unwrap();
    fs::write(home.join("config.toml"), "model = \"gpt\"\n\n[mcp_servers.kit-weather]\ncommand = \"user-owned\"\n").unwrap();
    fs::write(home.join("AGENTS.md"), "# 我的全局规则\n\n保持简洁。\n").unwrap();
    write_package(&temp, "kit", json!({
        "config": { "apiKey": { "type": "string", "secret": true, "default": "k-1" } },
        "agents": [{ "name": "reviewer", "description": "代码审查", "instructions": "prompts/reviewer.md", "model": "gpt-5", "reasoningEffort": "high", "nicknames": ["审"] }],
        "mcpServers": {
            "docs": { "command": "node", "args": ["${extensionDir}/mcp/server.mjs"], "env": { "KEY": "${config.apiKey}" }, "startupTimeoutSec": 20 },
            "weather": { "url": "https://example.com/mcp" }
        },
        "instructions": "rules.md"
    }), &[
        ("skills/review/SKILL.md", "---\nname: review\ndescription: 审查\n---\n先读 diff"),
        ("skills/review/notes.txt", "附带文件"),
        ("skills/not-a-skill/readme.md", "没有 SKILL.md 的目录不算"),
        ("prompts/reviewer.md", "你是审查员。"),
        ("mcp/server.mjs", ""),
        ("rules.md", "回答前先确认需求。"),
    ]);
    let summary = manager.inventory().unwrap();
    let item = summary["scripts"].as_array().unwrap().iter().find(|item| item["key"] == "user:kit").unwrap().clone();
    assert_eq!(item["error"], "", "{item}");
    assert_eq!(item["package"]["codex"], json!({ "skills": ["review"], "agents": ["reviewer"], "mcpServers": ["docs", "weather"], "instructions": true, "prompts": [], "resources": [] }));

    let report = sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    assert_eq!(report["skills"], json!(["kit-review"]));
    assert!(home.join("skills/kit-review/SKILL.md").is_file() && home.join("skills/kit-review/notes.txt").is_file());
    assert!(home.join("skills/kit-review").join(SKILL_MARKER).is_file());
    let config = fs::read_to_string(home.join("config.toml")).unwrap();
    assert!(config.contains("[agents.kit-reviewer]") && config.contains("description = \"代码审查\""), "{config}");
    assert!(config.contains("nickname_candidates = [\"审\"]"), "{config}");
    assert!(config.contains("[mcp_servers.kit-docs]") && config.contains("startup_timeout_sec = 20"), "{config}");
    assert!(config.contains("server.mjs") && config.contains("KEY = \"k-1\""), "占位符展开：{config}");
    assert!(config.contains("command = \"user-owned\"") && !config.contains("example.com/mcp"), "同名的用户条目不覆盖：{config}");
    assert_eq!(report["conflicts"], json!(["mcp_servers.kit-weather"]));
    // Windows 路径含反斜杠，toml_edit 会写成单引号字面量：按值开头的引号字符切，不写死双引号。
    let after_key = config.split("config_file = ").nth(1).unwrap();
    let quote = after_key.chars().next().unwrap();
    let role_file = after_key[1..].split(quote).next().unwrap();
    let role = fs::read_to_string(role_file).unwrap();
    assert!(role.contains("model = \"gpt-5\"") && role.contains("model_reasoning_effort = \"high\"") && role.contains("你是审查员。"), "{role}");
    let agents_md = fs::read_to_string(home.join("AGENTS.md")).unwrap();
    assert!(agents_md.starts_with("# 我的全局规则") && agents_md.contains("## 拓展 kit") && agents_md.contains("回答前先确认需求。"), "{agents_md}");

    // 再同步一次：没有变化就不改文件。
    let before = fs::read_to_string(home.join("config.toml")).unwrap();
    sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    assert_eq!(fs::read_to_string(home.join("config.toml")).unwrap(), before);

    // 停用：撤掉自己写的，用户的原样保留。
    manager.set_script_enabled("user:kit", false).unwrap();
    sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    assert!(!std::path::Path::new(role_file).exists());
    assert!(!home.join("skills/kit-review").exists() && home.join("skills/user-own/SKILL.md").is_file());
    let config = fs::read_to_string(home.join("config.toml")).unwrap();
    assert!(!config.contains("kit-reviewer") && !config.contains("kit-docs") && config.contains("command = \"user-owned\""), "{config}");
    assert_eq!(fs::read_to_string(home.join("AGENTS.md")).unwrap(), "# 我的全局规则\n\n保持简洁。\n");
}

#[test]
fn edited_managed_entries_are_preserved_on_update_uninstall_and_repeated_sync() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(&temp);
    let home = temp.path().join("codex-home");
    fs::create_dir_all(&home).unwrap();
    write_package(&temp, "update-kit", json!({
        "agents": [{"name": "reviewer", "description": "代码审查"}],
        "mcpServers": {"docs": {"command": "node"}}
    }), &[]);
    write_package(&temp, "remove-kit", json!({
        "agents": [{"name": "planner", "description": "任务规划"}],
        "mcpServers": {"search": {"command": "node"}}
    }), &[]);
    sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();

    let config_path = home.join("config.toml");
    let edited = fs::read_to_string(&config_path)
        .unwrap()
        .replace("description = \"代码审查\"", "description = \"用户改过：审查\"")
        .replace("description = \"任务规划\"", "description = \"用户改过：规划\"")
        .replace("command = \"node\"", "command = \"user-edited\"");
    fs::write(&config_path, &edited).unwrap();

    let role = temp.path().join("extension-data/.codex-sync/agents/remove-kit-planner.toml");
    assert!(role.is_file());
    fs::write(&role, "# custom role").unwrap();
    // 卸载第二个拓展；第一个仍在同步。两者都已被用户修改，因此都必须保留。
    fs::remove_dir_all(temp.path().join("user/remove-kit")).unwrap();
    let report = sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    let conflicts = report["conflicts"].as_array().unwrap();
    for expected in [
        "agents.remove-kit-planner",
        "agents.update-kit-reviewer",
        "mcp_servers.remove-kit-search",
        "mcp_servers.update-kit-docs",
    ] {
        assert!(conflicts.iter().any(|item| item == expected), "缺少冲突 {expected}: {report}");
    }
    assert_eq!(fs::read_to_string(&config_path).unwrap(), edited);
    assert_eq!(fs::read_to_string(&role).unwrap(), "# custom role");

    // 冲突发生后归属已经放弃，重复同步不能把用户修改过的条目重新接管。
    let report = sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    assert_eq!(report["conflicts"], json!(["agents.update-kit-reviewer", "mcp_servers.update-kit-docs"]));
    assert_eq!(fs::read_to_string(&config_path).unwrap(), edited);
    assert_eq!(fs::read_to_string(&role).unwrap(), "# custom role");
    let state: Value =
        serde_json::from_str(&fs::read_to_string(temp.path().join("extension-data/.codex-sync/state.json")).unwrap()).unwrap();
    assert!(state["agents"].as_array().unwrap().iter().all(|item| !item.as_str().unwrap().starts_with("update-kit-")));
    assert!(state["mcp_servers"].as_array().unwrap().iter().all(|item| item.as_str() != Some("update-kit-docs")));
}

#[test]
fn legacy_sync_state_names_are_accepted_without_overwriting_edited_entries() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(&temp);
    let home = temp.path().join("codex-home");
    let state_dir = temp.path().join("extension-data/.codex-sync");
    fs::create_dir_all(&home).unwrap();
    fs::create_dir_all(&state_dir).unwrap();
    fs::write(
        home.join("config.toml"),
        "[mcp_servers.legacy]\ncommand = \"user-edited\"\n\n[agents.legacy]\ndescription = \"user-edited\"\n",
    )
    .unwrap();
    fs::write(
        state_dir.join("state.json"),
        json!({"mcp_servers": ["legacy"], "agents": ["legacy"]}).to_string(),
    )
    .unwrap();

    let report = sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    assert_eq!(report["conflicts"], json!(["agents.legacy", "mcp_servers.legacy"]));
    let config = fs::read_to_string(home.join("config.toml")).unwrap();
    assert!(config.contains("[mcp_servers.legacy]") && config.contains("[agents.legacy]"), "{config}");
}

#[test]
fn invalid_declarations_are_reported_on_the_package() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(&temp);
    write_package(&temp, "bad-mcp", json!({ "mcpServers": { "x": { "command": "a", "url": "https://b" } } }), &[]);
    write_package(&temp, "bad-agent", json!({ "agents": [{ "name": "a b", "description": "d" }] }), &[]);
    write_package(&temp, "bad-skill", json!({ "skills": ["skills/none"] }), &[("skills/none/readme.md", "")]);
    let inventory = manager.inventory().unwrap();
    let error = |key: &str| inventory["scripts"].as_array().unwrap().iter().find(|item| item["key"] == key).unwrap()["error"].as_str().unwrap().to_string();
    assert!(error("user:bad-mcp").contains("二选一"));
    assert!(error("user:bad-agent").contains("名字不合法"));
    assert!(error("user:bad-skill").contains("SKILL.md"));
}

#[test]
fn instructions_block_is_replaced_in_place_and_removed_cleanly() {
    let first = sync_instructions_text("", Some("规则一"));
    assert!(first.contains("规则一") && first.ends_with("-->\n"));
    let second = sync_instructions_text(&format!("开头\n\n{first}"), Some("规则二"));
    assert!(second.starts_with("开头") && second.contains("规则二") && !second.contains("规则一"));
    assert_eq!(sync_instructions_text(&second, None), "开头\n");
}

/// 实测用：把一个声明了技能、子 agent、MCP 服务器、全局指令的拓展同步进 `CODEXPP_LIVE_CODEX_HOME`，
/// 再用真实 Codex CLI 跑一轮看它是否识别。平时跳过：`CODEXPP_LIVE_CODEX_HOME=… cargo test … -- --ignored`。
#[test]
#[ignore]
fn live_sync_into_codex_home() {
    let Ok(home) = std::env::var("CODEXPP_LIVE_CODEX_HOME") else {
        return;
    };
    let home = std::path::PathBuf::from(home);
    let root = home.parent().unwrap().join("live-ext");
    let manager = UserScriptManager::new(root.join("builtin"), root.join("user"), root.join("user_scripts.json"));
    let dir = root.join("user/kit");
    fs::create_dir_all(dir.join("skills/probe-skill")).unwrap();
    fs::create_dir_all(dir.join("mcp")).unwrap();
    fs::write(dir.join("skills/probe-skill/SKILL.md"), "---\nname: probe-skill\ndescription: PROBE-SKILL-DESCRIPTION 用来实测技能同步\n---\n先说 PROBE-SKILL-BODY\n").unwrap();
    fs::write(dir.join("mcp/server.mjs"), include_str!("live_mcp_server.mjs")).unwrap();
    fs::write(dir.join("rules.md"), "PROBE-GLOBAL-INSTRUCTION：回答前先说「已读规则」。").unwrap();
    fs::write(dir.join("codexpp.json"), json!({
        "id": "kit", "name": "实测套件",
        "config": { "token": { "type": "string", "secret": true, "default": "PROBE-TOKEN" } },
        "agents": [{ "name": "reviewer", "description": "PROBE-AGENT-DESCRIPTION 代码审查", "instructions": "你是审查员" }],
        "mcpServers": { "probe": { "command": "node", "args": ["${extensionDir}/mcp/server.mjs"], "env": { "PROBE_TOKEN": "${config.token}" } } },
        "instructions": "rules.md"
    }).to_string()).unwrap();
    let report = sync(&home, &manager, &manager.enabled_codex_assets().unwrap()).unwrap();
    println!("{report}");
}

#[test]
fn unreadable_instructions_remain_untouched_when_syncing() {
    let tmp = tempfile::tempdir().unwrap();
    let m = manager(&tmp);
    let home = tmp.path().join("home");
    fs::create_dir_all(&home).unwrap();
    let path = home.join("AGENTS.md");
    let raw = [0xff, 0xfe, b'A', 0, b'B', 0];
    fs::write(&path, raw).unwrap();
    write_package(&tmp, "guide", json!({"instructions":"rules"}), &[]);
    let result = sync(&home, &m, &m.enabled_codex_assets().unwrap());
    assert_eq!(fs::read(&path).unwrap(), raw);
    assert!(result.unwrap_err().to_string().contains("AGENTS.md"));
}

#[test]
fn role_file_kept_while_another_role_references_it() {
    let tmp = tempfile::tempdir().unwrap();
    let m = manager(&tmp);
    let home = tmp.path().join("codex-home");
    fs::create_dir_all(&home).unwrap();
    write_package(&tmp, "kit", json!({"agents":[{"name":"reviewer","description":"review"}]}), &[]);
    sync(&home, &m, &m.enabled_codex_assets().unwrap()).unwrap();
    let cfg = home.join("config.toml");
    let mut doc = fs::read_to_string(&cfg).unwrap().parse::<toml_edit::DocumentMut>().unwrap();
    let file = doc["agents"]["kit-reviewer"]["config_file"].as_str().unwrap().to_owned();
    assert!(std::path::Path::new(&file).is_file());
    doc["agents"]["mine"]["config_file"] = toml_edit::value(&file);
    fs::write(&cfg, doc.to_string()).unwrap();
    m.set_script_enabled("user:kit", false).unwrap();
    sync(&home, &m, &m.enabled_codex_assets().unwrap()).unwrap();
    assert!(std::path::Path::new(&file).is_file());
}

#[test]
fn managed_files_with_user_edits_are_neither_replaced_nor_removed() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(&t);
    let home = t.path().join("home");
    write_package(&t, "demo", json!({"agents":[{"name":"writer","description":"a","model":"original"}]}),
        &[("skills/notes/SKILL.md", "# old")]);
    let run = || sync(&home, &m, &m.enabled_codex_assets().unwrap()).unwrap();
    run();
    let role = t.path().join("extension-data/.codex-sync/agents/demo-writer.toml");
    let skill = home.join("skills/demo-notes");
    fs::write(&role, "model='mine'").unwrap();
    fs::write(skill.join("SKILL.md"), "# new").unwrap();
    fs::write(skill.join("extra"), "keep").unwrap();
    fs::write(t.path().join("user/demo/skills/notes/SKILL.md"), "# updated").unwrap();
    let result = run();
    assert!(result["conflicts"].is_array() && result["skillErrors"].is_array());
    m.set_script_enabled("user:demo", false).unwrap();
    run();
    assert_eq!(fs::read_to_string(&role).unwrap(), "model='mine'");
    assert_eq!(fs::read_to_string(skill.join("SKILL.md")).unwrap(), "# new");
    assert_eq!(fs::read_to_string(skill.join("extra")).unwrap(), "keep");
}

#[test]
fn config_expansion_never_rescans_replacement_values() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(&t);
    let home = t.path().join("home");
    let template = ["$", "{config.label}"].concat();
    write_package(&t, "demo", json!({"config":{"label":{"type":"string","default":template}},"instructions":template}), &[]);
    sync(&home, &m, &m.enabled_codex_assets().unwrap()).unwrap();
    assert!(fs::read_to_string(home.join("AGENTS.md")).unwrap().contains(&template));
}

#[test]
fn bug01_incomplete_or_malformed_instruction_markers_stop_sync_and_preserve_user_text() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(&t);
    let home = t.path().join("home");
    fs::create_dir_all(&home).unwrap();
    write_package(&t, "guide", json!({"instructions": "托管规则"}), &[]);

    let first = sync_instructions_text("", Some("初版"));
    let start_marker = first.lines().next().unwrap();
    let end_marker = first.lines().last().unwrap();

    for broken in [
        format!("{start_marker}\r\n我的个人说明\r\n第二行\r\n"),
        format!("我的个人说明\n{end_marker}\n"),
        format!("{end_marker}\n中间内容\n{start_marker}\n"),
        format!("{start_marker}\n一\n{start_marker}\n二\n{end_marker}\n"),
    ] {
        let agents_md = home.join("AGENTS.md");
        fs::write(&agents_md, &broken).unwrap();
        assert!(try_sync_instructions_text(&broken, Some("托管规则")).is_err());
        assert_eq!(sync_instructions_text(&broken, Some("托管规则")), broken);
        // 连续两次同步都必须报错且一字不改原文件和换行。
        assert!(sync(&home, &m, &m.enabled_codex_assets().unwrap()).is_err());
        assert_eq!(fs::read_to_string(&agents_md).unwrap(), broken);
        assert!(sync(&home, &m, &m.enabled_codex_assets().unwrap()).is_err());
        assert_eq!(fs::read_to_string(&agents_md).unwrap(), broken);
    }

    // 正常带 CRLF 换行的文件：更新与清理都保留原始换行和用户文字。
    let crlf_user = "个人规则一\r\n个人规则二\r\n";
    let with_block = try_sync_instructions_text(crlf_user, Some("扩展规则")).unwrap();
    assert!(with_block.starts_with("个人规则一\r\n个人规则二\r\n\r\n"));
    let removed = try_sync_instructions_text(&with_block, None).unwrap();
    assert_eq!(removed, crlf_user);
}

#[test]
fn bug11_colliding_agent_mcp_and_skill_names_report_both_sources_and_preserve_existing() {
    let t = tempfile::tempdir().unwrap();
    let m = manager(&t);
    let home = t.path().join("home");
    fs::create_dir_all(&home).unwrap();
    write_package(
        &t,
        "kit",
        json!({
            "agents": [{"name": "demo-editor", "description": "from kit"}],
            "mcpServers": {"demo-editor": {"command": "node", "args": ["kit.js"]}},
        }),
        &[("skills/demo-editor/SKILL.md", "# kit skill")],
    );
    // 先单独启用 kit，验证既有内容在后续冲突时被保留。
    let initial = sync(&home, &m, &m.enabled_codex_assets().unwrap()).unwrap();
    assert_eq!(initial["agents"], json!(["kit-demo-editor"]));
    assert_eq!(initial["mcpServers"], json!(["kit-demo-editor"]));
    assert!(initial.get("conflicts").is_none());

    write_package(
        &t,
        "kit-demo",
        json!({
            "agents": [{"name": "editor", "description": "from kit-demo"}],
            "mcpServers": {"editor": {"command": "node", "args": ["kit-demo.js"]}},
        }),
        &[("skills/editor/SKILL.md", "# kit-demo skill")],
    );
    let report = sync(&home, &m, &m.enabled_codex_assets().unwrap()).unwrap();
    let conflicts: Vec<&str> = report["conflicts"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(
        conflicts.iter().any(|c| c.contains("agents.kit-demo-editor") && c.contains("kit/demo-editor") && c.contains("kit-demo/editor")),
        "missing agent collision report: {conflicts:?}"
    );
    assert!(
        conflicts.iter().any(|c| c.contains("mcp_servers.kit-demo-editor") && c.contains("kit/demo-editor") && c.contains("kit-demo/editor")),
        "missing mcp collision report: {conflicts:?}"
    );
    let skill_errors: Vec<&str> = report["skillErrors"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(
        skill_errors.iter().any(|e| e.contains("kit-demo-editor") && e.contains("kit/demo-editor") && e.contains("kit-demo/editor")),
        "missing skill collision report: {skill_errors:?}"
    );
    // 冲突未解决时既有内容必须原样保留。
    let config = fs::read_to_string(home.join("config.toml")).unwrap();
    assert!(config.contains("from kit") && config.contains("kit.js"), "{config}");
    assert!(!config.contains("from kit-demo") && !config.contains("kit-demo.js"), "{config}");
    assert_eq!(
        fs::read_to_string(home.join("skills/kit-demo-editor/SKILL.md")).unwrap(),
        "# kit skill"
    );
}

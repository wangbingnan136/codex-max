//! 列表、查重、编辑和删除共用 ssh_config 的指令边界。
fn split_comment(line: &str) -> (&str, &str) {
    let mut quote = None;
    let mut escaped = false;
    let mut between = true;
    for (index, ch) in line.char_indices() {
        if escaped {
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
        } else if ch == '"' || ch == '\'' {
            quote = Some(ch);
        } else if ch == '#' && between {
            return line.split_at(index);
        }
        between = ch.is_whitespace();
    }
    (line, "")
}

pub(crate) fn directive(line: &str) -> Option<(&str, &str)> {
    let (text, _) = split_comment(line);
    let (keyword, rest) = text
        .trim()
        .split_once(|c: char| c.is_whitespace() || c == '=')?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim_start();
    (!keyword.is_empty() && !rest.is_empty()).then_some((keyword, rest))
}

pub(crate) fn host_tokens(line: &str) -> Option<Vec<&str>> {
    let (keyword, rest) = directive(line)?;
    keyword.eq_ignore_ascii_case("host").then(|| {
        rest.split_whitespace()
            .map(|token| token.trim_matches(['"', '\'']))
            .collect()
    })
}

pub(crate) fn rewrite_host_line(original: &str, tokens: &[&str]) -> String {
    let body = original.trim_end_matches(['\n', '\r']);
    let ending = &original[body.len()..];
    let indent = &body[..body.len() - body.trim_start().len()];
    let (_, comment) = split_comment(body);
    let space = if comment.is_empty() { "" } else { " " };
    format!("{indent}Host {}{space}{comment}{ending}", tokens.join(" "))
}

// OpenSSH 的 Host 按空白分隔，任一否定项命中就排除整段。按字节匹配，避免递归回溯。
fn matches_host_pattern(pattern: &str, alias: &str) -> bool {
    let (pattern, alias) = (pattern.as_bytes(), alias.as_bytes());
    let (mut i, mut j) = (0, 0);
    let mut star = None;
    while j < alias.len() {
        if pattern.get(i) == Some(&b'*') {
            i += 1;
            star = Some((i, j));
        } else if pattern.get(i).is_some_and(|p| *p == b'?' || p.eq_ignore_ascii_case(&alias[j])) {
            i += 1;
            j += 1;
        } else if let Some((resume, consumed)) = star {
            i = resume;
            j = consumed + 1;
            star = Some((resume, j));
        } else {
            return false;
        }
    }
    pattern[i..].iter().all(|p| *p == b'*')
}

fn host_list_matches(tokens: &[&str], alias: &str) -> bool {
    let mut matched = false;
    for token in tokens {
        let pattern = token.strip_prefix('!').unwrap_or(token);
        if matches_host_pattern(pattern, alias) {
            if token.starts_with('!') {
                return false;
            }
            matched = true;
        }
    }
    matched
}

/// 重命名时核对原块以外的规则。既防止新名字命中另一台机器，也防止原名字丢失路由。
/// 不执行用户配置中的 Match exec，不打开 Include 文件。不能确定时让用户手动核对。
pub(crate) fn check_alias_change(contents: &str, old: &str, new: &str) -> anyhow::Result<()> {
    if old == new {
        return Ok(());
    }
    let mut applies = (true, true);
    let mut fixed = std::collections::HashSet::new();
    for (index, line) in contents.lines().enumerate() {
        let Some((key, value)) = directive(line) else { continue };
        let key = key.to_ascii_lowercase();
        if key == "host" {
            let tokens = host_tokens(line).unwrap_or_default();
            if tokens.iter().any(|t| t.eq_ignore_ascii_case(old)) {
                // 这一段会随旧名称一起迁移，包括从共享 Host 中拆出的段。
                applies = (true, true);
            } else {
                applies = (host_list_matches(&tokens, old), host_list_matches(&tokens, new));
            }
            continue;
        }
        if key == "match" || (key == "include" && (applies.0 || applies.1)) {
            anyhow::bail!("第 {} 行包含动态 SSH 规则，无法确认改名后的连接目标，请手动编辑 SSH 配置", index + 1);
        }
        if applies == (false, false) {
            continue;
        }
        let option = match key.as_str() {
            "proxyjump" | "proxycommand" => "proxy",
            "hostname" | "user" | "port" | "hostkeyalias" | "identityagent"
            | "canonicalizehostname" | "bindaddress" | "bindinterface" | "controlpath" => key.as_str(),
            // 这些选项会叠加，不能因为前文已设置而跳过。
            "identityfile" | "certificatefile" | "localforward" | "remoteforward" | "dynamicforward" => "",
            _ => continue,
        };
        if !option.is_empty() && !fixed.insert(option.to_owned()) {
            continue;
        }
        if applies.0 != applies.1 || value.contains("%n") || (option == "hostname" && value.contains("%h")) {
            anyhow::bail!("改名可能改变 SSH 连接目标或转发规则（第 {} 行 {}），已停止保存，请核对 SSH 配置", index + 1, key);
        }
    }
    Ok(())
}

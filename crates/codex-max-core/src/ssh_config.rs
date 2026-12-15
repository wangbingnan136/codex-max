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

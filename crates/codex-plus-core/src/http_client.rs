use anyhow::Context;

pub(crate) fn apply_configured_ca_certificate(
    mut builder: reqwest::ClientBuilder,
) -> anyhow::Result<reqwest::ClientBuilder> {
    let Some(value) = std::env::var_os("CODEX_CA_CERTIFICATE") else {
        return Ok(builder);
    };
    let value = value.to_string_lossy().trim().to_string();
    if value.is_empty() {
        return Ok(builder);
    }
    let pem = if value.contains("BEGIN CERTIFICATE") {
        value.into_bytes()
    } else {
        std::fs::read(&value).with_context(|| {
            format!("读取 CODEX_CA_CERTIFICATE 指定的证书文件失败：{value}")
        })?
    };
    let certificate = reqwest::Certificate::from_pem(&pem)
        .context("CODEX_CA_CERTIFICATE 不是有效的 PEM 证书")?;
    builder = builder.add_root_certificate(certificate);
    Ok(builder)
}

/// 建 client 时实际用哪种代理。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum ProxyChoice {
    /// 供应商设成直连：系统代理、PAC 和代理环境变量一律不用（#2760）。
    Direct,
    /// 显式代理（供应商设置 / 系统代理 / 代理环境变量）。
    Explicit(String),
    /// 都没有：交给 reqwest 默认的系统代理处理。
    Auto,
}

fn resolve_proxy_choice(proxy_override: Option<&str>, target_url: Option<&str>) -> ProxyChoice {
    resolve_proxy_choice_with(proxy_override, target_url, |target_url| match target_url {
        // 已知目标地址时按 URL 求值，Windows PAC / 自动检测代理才能生效（#1329）
        Some(url) => crate::proxy::detect_system_proxy_for_url(url),
        None => crate::proxy::detect_system_proxy(),
    })
}

/// `system_proxy` 拿到的是调用方给的目标地址：有地址时求的是这个地址该走的系统代理。
fn resolve_proxy_choice_with(
    proxy_override: Option<&str>,
    target_url: Option<&str>,
    system_proxy: impl FnOnce(Option<&str>) -> Option<String>,
) -> ProxyChoice {
    if proxy_override.is_some_and(is_direct_proxy) {
        return ProxyChoice::Direct;
    }
    proxy_override
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| system_proxy(target_url))
        .or_else(|| std::env::var("HTTPS_PROXY").ok())
        .or_else(|| std::env::var("https_proxy").ok())
        .or_else(|| std::env::var("ALL_PROXY").ok())
        .or_else(|| std::env::var("all_proxy").ok())
        .map_or(ProxyChoice::Auto, ProxyChoice::Explicit)
}

/// 除 UA 与代理外的 client 构建参数。
#[derive(Default)]
struct ClientOptions {
    connect_timeout: Option<std::time::Duration>,
    total_timeout: Option<std::time::Duration>,
    redirect: Option<reqwest::redirect::Policy>,
    pool_idle_timeout: Option<std::time::Duration>,
}

fn build_client_with_proxy_choice(
    user_agent: &str,
    proxy: &ProxyChoice,
    options: ClientOptions,
) -> anyhow::Result<reqwest::Client> {
    let ua = if user_agent.trim().is_empty() {
        format!("CodexPlusPlus/{}", env!("CARGO_PKG_VERSION"))
    } else {
        user_agent.trim().to_string()
    };
    let mut builder = reqwest::Client::builder().user_agent(ua);
    if let Some(timeout) = options.connect_timeout {
        builder = builder.connect_timeout(timeout);
    }
    if let Some(timeout) = options.total_timeout {
        builder = builder.timeout(timeout);
    }
    if let Some(policy) = options.redirect {
        builder = builder.redirect(policy);
    }
    if let Some(timeout) = options.pool_idle_timeout {
        builder = builder.pool_idle_timeout(timeout);
    }
    match proxy {
        ProxyChoice::Direct => builder = builder.no_proxy(),
        ProxyChoice::Explicit(proxy) => {
            // 显式代理会关掉 reqwest 自带的 NO_PROXY 处理，这里补回来；回环地址始终直连
            let no_proxy = reqwest::NoProxy::from_env()
                .or_else(|| reqwest::NoProxy::from_string("localhost,127.0.0.1,::1"));
            builder = builder.proxy(reqwest::Proxy::all(proxy.as_str())?.no_proxy(no_proxy));
        }
        ProxyChoice::Auto => {}
    }
    Ok(apply_configured_ca_certificate(builder)?.build()?)
}

fn build_proxied_client_with_timeouts(
    user_agent: &str,
    proxy_override: Option<&str>,
    target_url: Option<&str>,
    connect_timeout: Option<std::time::Duration>,
    total_timeout: Option<std::time::Duration>,
    redirect: Option<reqwest::redirect::Policy>,
) -> anyhow::Result<reqwest::Client> {
    build_client_with_proxy_choice(
        user_agent,
        &resolve_proxy_choice(proxy_override, target_url),
        ClientOptions {
            connect_timeout,
            total_timeout,
            redirect,
            pool_idle_timeout: None,
        },
    )
}

fn build_proxied_client(
    user_agent: &str,
    proxy_override: Option<&str>,
) -> anyhow::Result<reqwest::Client> {
    build_proxied_client_with_timeouts(user_agent, proxy_override, None, None, None, None)
}

/// 走系统代理 / 环境变量代理的 client，并显式指定连接与总超时。
/// 更新下载、插件市场索引这类外部请求都应走这里（#1329）。
pub fn proxied_client_with_timeouts(
    user_agent: &str,
    connect_timeout: std::time::Duration,
    total_timeout: std::time::Duration,
) -> anyhow::Result<reqwest::Client> {
    build_proxied_client_with_timeouts(
        user_agent,
        None,
        None,
        Some(connect_timeout),
        Some(total_timeout),
        None,
    )
}

/// 同 `proxied_client_with_timeouts`，但按目标地址解析系统代理，
/// Windows 上配置了 PAC 脚本或「自动检测设置」时也能拿到实际代理。
/// 脚本市场、主题市场这类固定访问 GitHub raw 的请求走这里（#1329 / #1339）。
pub fn proxied_client_for_url_with_timeouts(
    user_agent: &str,
    target_url: &str,
    connect_timeout: std::time::Duration,
    total_timeout: std::time::Duration,
) -> anyhow::Result<reqwest::Client> {
    build_proxied_client_with_timeouts(
        user_agent,
        None,
        Some(target_url),
        Some(connect_timeout),
        Some(total_timeout),
        None,
    )
}

/// 同 `proxied_client_for_url_with_timeouts`，并指定重定向策略。
/// 用于需要自己限定跳转次数与协议的下载（例如 Agent 桌宠取图只允许 https）。
pub fn proxied_client_for_url_with_redirect(
    user_agent: &str,
    target_url: &str,
    connect_timeout: std::time::Duration,
    total_timeout: std::time::Duration,
    redirect: reqwest::redirect::Policy,
) -> anyhow::Result<reqwest::Client> {
    build_proxied_client_with_timeouts(
        user_agent,
        None,
        Some(target_url),
        Some(connect_timeout),
        Some(total_timeout),
        Some(redirect),
    )
}

pub fn proxied_client(user_agent: &str) -> anyhow::Result<reqwest::Client> {
    build_proxied_client(user_agent, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 供应商自己填了代理或设成直连时，不再去求系统代理。
    #[test]
    fn relay_proxy_override_skips_system_proxy_lookup() {
        let lookup = |_: Option<&str>| -> Option<String> { panic!("不应求系统代理") };
        assert_eq!(
            resolve_proxy_choice_with(
                Some("http://proxy.example:8080"),
                Some("https://a.example"),
                lookup
            ),
            ProxyChoice::Explicit("http://proxy.example:8080".to_string())
        );
        assert_eq!(
            resolve_proxy_choice_with(Some("direct"), Some("https://a.example"), lookup),
            ProxyChoice::Direct
        );
    }
}

/// 代理设置写 `direct` 表示不走任何代理。
fn is_direct_proxy(value: &str) -> bool {
    value.trim().eq_ignore_ascii_case("direct")
}

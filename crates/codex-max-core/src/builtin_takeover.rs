//! 缓存拓展包声明的 replaces，用于向既有历史补载替代拓展发送索引检查通知。
use std::collections::BTreeSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 顶替状态的缓存：启动器、本地代理每次读都扫拓展目录太重，3 秒足够让启停拓展后很快生效。
const CACHE_TTL: Duration = Duration::from_secs(3);
static CACHE: Mutex<Option<(Instant, BTreeSet<String>)>> = Mutex::new(None);

/// 被启用中的拓展包顶替的内置拓展 id。
pub fn replaced_builtins() -> BTreeSet<String> {
    let mut cache = CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((at, set)) = cache.as_ref()
        && at.elapsed() < CACHE_TTL
    {
        return set.clone();
    }
    let set: BTreeSet<String> = crate::user_scripts::default_user_script_manager()
        .builtin_extension_state()
        .ok()
        .and_then(|state| state.get("replacedBy").and_then(|value| value.as_object()).map(|map| map.keys().cloned().collect()))
        .unwrap_or_default();
    *cache = Some((Instant::now(), set.clone()));
    set
}

/// 这个内置拓展是否被顶替（3 秒缓存）。
pub fn replaced(id: &str) -> bool {
    replaced_builtins().contains(id)
}

/// 拓展启停后立刻按新状态判断（管理器保存后调用）。
pub fn invalidate() {
    *CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
}

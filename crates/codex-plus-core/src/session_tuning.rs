//! 保存通用配置时清掉供应商快照里的旧调优值副本。
//!
//! 切走供应商时 live 会被回存进它的快照，于是快照里留着一份通用配置值的副本。通用配置在时
//! 合并会覆盖它，但通用配置里的键改掉 / 删掉后，换回那个供应商时旧副本会复活。
//! 所以在整份通用配置保存前，把各供应商快照里「和旧通用值相同」的副本删掉；值不同的是用户
//! 给单个供应商专门设的，不动。只看套用通用配置的供应商。

use serde_json::Value;
use toml_edit::{DocumentMut, Item};

/// 需要跟随通用配置变化的会话调优键。
const SESSION_TUNING_KEYS: &[&str] = &[
    "compact_prompt",
    "model_post_turn_compact_threshold_percent",
    "tool_output_token_limit",
    "include_environment_context",
    "include_environment_context_time",
    "include_permissions_instructions",
    "include_apps_instructions",
    "include_collaboration_mode_instructions",
];

fn item_to_json(item: &Item) -> Value {
    let Some(value) = item.as_value() else {
        return Value::Null;
    };
    if let Some(text) = value.as_str() {
        return Value::String(text.to_string());
    }
    if let Some(number) = value.as_integer() {
        return Value::from(number);
    }
    if let Some(flag) = value.as_bool() {
        return Value::Bool(flag);
    }
    Value::Null
}

fn forget_snapshot_copies(
    settings: &mut crate::settings::BackendSettings,
    common: &DocumentMut,
    key: &str,
) {
    let Some(old) = common
        .get(key)
        .and_then(Item::as_value)
        .map(|value| item_to_json(&Item::Value(value.clone())))
    else {
        return;
    };
    if old.is_null() {
        return;
    }
    for profile in settings
        .relay_profiles
        .iter_mut()
        .filter(|profile| profile.use_common_config)
    {
        let Ok(mut snapshot) = profile.config_contents.parse::<DocumentMut>() else {
            continue;
        };
        if snapshot.get(key).map(item_to_json).as_ref() != Some(&old) {
            continue;
        }
        snapshot.remove(key);
        profile.config_contents =
            crate::relay_config::normalize_config_text(&snapshot.to_string());
    }
}

/// Prepare a full-template save by removing stored copies of changed or deleted tuning values.
pub fn forget_changed_template_copies(
    settings: &mut crate::settings::BackendSettings,
    draft: &DocumentMut,
) {
    let Ok(common) = settings.relay_common_config_contents.parse::<DocumentMut>() else {
        return;
    };
    for &key in SESSION_TUNING_KEYS {
        if common.get(key).map(item_to_json) != draft.get(key).map(item_to_json) {
            forget_snapshot_copies(settings, &common, key);
        }
    }
}

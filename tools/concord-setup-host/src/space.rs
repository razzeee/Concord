use crate::{
    inspection, refused,
    transaction::{Journal, Phase},
};
use serde_json::{json, Value};
use std::{collections::BTreeMap, io};

pub(crate) fn required_steps(plan: &Value) -> io::Result<BTreeMap<String, &'static str>> {
    let mut required = BTreeMap::<String, &str>::from([
        ("builder-metadata".into(), "build"),
        ("import:command".into(), "build"),
        ("application-data".into(), "application"),
    ]);
    for role in ["node", "nginx", "rust", "playwright"] {
        let image = plan["qualification"]["images"][role]
            .as_str()
            .ok_or_else(|| refused("write_image_unqualified"))?;
        required.insert(format!("base:{image}"), "build");
    }
    for image in [
        "rust:1-alpine@sha256:a10e64dd139b7387337c7fbe8aca31b959b57b2fd4c8ae20a02cf1d6ea424dce",
        "node:24-alpine@sha256:e67514e5d0f6c46656005e1b693b2ec9d52e80b641307de684d4a015ba7a4eaf",
    ] {
        required.insert(format!("base:{image}"), "build");
    }
    for role in ["api", "worker", "runner", "web", "command", "browser"] {
        for operation in ["build", "export", "copy"] {
            required.insert(format!("{operation}:{role}"), "build");
        }
    }
    for role in ["postgres", "minio", "forgejo", "mc"] {
        required.insert(format!("docker-pull:{role}"), "application");
    }
    for role in ["api", "worker", "runner", "web", "browser"] {
        required.insert(format!("docker-load:{role}"), "application");
    }
    Ok(required)
}

pub fn validate(plan: &Value) -> io::Result<()> {
    let rows = plan["qualification"]["writeBudgets"]
        .as_object()
        .ok_or_else(|| refused("write_budgets_unqualified"))?;
    let required = required_steps(plan)?;
    if rows.len() != required.len()
        || required
            .iter()
            .any(|(key, role)| rows.get(key).is_none_or(|row| row["role"] != *role))
    {
        return Err(refused("write_steps_unqualified"));
    }
    let mut totals = BTreeMap::<&str, u64>::new();
    for (key, row) in rows {
        let role = row["role"]
            .as_str()
            .filter(|role| ["build", "application"].contains(role))
            .ok_or_else(|| refused("write_budget_role_invalid"))?;
        let bytes = row["bytes"]
            .as_u64()
            .filter(|bytes| *bytes > 0)
            .ok_or_else(|| refused("write_budget_invalid"))?;
        if key.is_empty()
            || key.len() > 1024
            || row.as_object().is_none_or(|value| value.len() != 2)
        {
            return Err(refused("write_budget_invalid"));
        }
        let total = totals.entry(role).or_default();
        *total = total
            .checked_add(bytes)
            .ok_or_else(|| refused("write_budget_overflow"))?;
    }
    for (role, key) in [("build", "buildBytes"), ("application", "applicationBytes")] {
        if totals.get(role).copied() != plan["qualification"][key].as_u64() {
            return Err(refused("write_budget_total_changed"));
        }
    }
    Ok(())
}

pub fn remaining(
    journal: &Journal<'_>,
    plan: &Value,
    current: &str,
) -> io::Result<BTreeMap<String, u64>> {
    remaining_for(plan, current, |key| {
        journal
            .state
            .effects
            .get(&format!("write-budget:{key}"))
            .is_some_and(|effect| effect.phase == Phase::Verified)
    })
}

fn remaining_for(
    plan: &Value,
    current: &str,
    complete: impl Fn(&str) -> bool,
) -> io::Result<BTreeMap<String, u64>> {
    validate(plan)?;
    let rows = plan["qualification"]["writeBudgets"].as_object().unwrap();
    if !rows.contains_key(current) {
        return Err(refused("write_step_unqualified"));
    }
    let mut remaining = BTreeMap::<String, u64>::new();
    for (key, row) in rows {
        if key != current && key != "application-data" && complete(key) {
            continue;
        }
        let role = row["role"].as_str().unwrap();
        let fs = plan["host"]["filesystems"][role]["filesystem"]
            .as_str()
            .ok_or_else(|| refused("write_filesystem_missing"))?;
        let total = remaining.entry(fs.into()).or_default();
        *total = total
            .checked_add(row["bytes"].as_u64().unwrap())
            .ok_or_else(|| refused("write_budget_overflow"))?;
    }
    let fs = plan["host"]["filesystems"]["source"]["filesystem"]
        .as_str()
        .ok_or_else(|| refused("write_filesystem_missing"))?;
    let total = remaining.entry(fs.into()).or_default();
    *total = total
        .checked_add(2147483648)
        .ok_or_else(|| refused("write_budget_overflow"))?;
    Ok(remaining)
}

pub fn check(
    journal: &mut Journal<'_>,
    plan: &Value,
    key: &str,
    path: Option<&str>,
) -> io::Result<Value> {
    crate::emergency::require_open(&journal.state.installation_id)?;
    let remaining = remaining(journal, plan, key)?;
    let actual = inspection::plan_filesystems(plan)?;
    check_observations(plan, &remaining, &actual)?;
    if let Some(path) = path {
        let role = plan["qualification"]["writeBudgets"][key]["role"]
            .as_str()
            .unwrap();
        if inspection::filesystem(path)?["filesystem"] != actual[role]["filesystem"] {
            return Err(refused("write_target_filesystem_changed"));
        }
    }
    journal.effect_intent(&format!("write-budget:{key}"))?;
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::begin_measurement(plan, key)?;
    Ok(json!({"reserved":true,"key":key}))
}

pub(crate) fn check_observations(
    plan: &Value,
    remaining: &BTreeMap<String, u64>,
    actual: &Value,
) -> io::Result<()> {
    for role in ["build", "application", "source"] {
        if actual[role]["filesystem"] != plan["host"]["filesystems"][role]["filesystem"] {
            return Err(refused("write_filesystem_changed"));
        }
    }
    for (fs, required) in remaining {
        let available = actual
            .as_object()
            .unwrap()
            .values()
            .filter(|row| row["filesystem"] == *fs)
            .filter_map(|row| row["available"].as_u64())
            .min()
            .ok_or_else(|| refused("write_filesystem_missing"))?;
        if available < *required {
            return Err(refused("write_space_insufficient"));
        }
    }
    Ok(())
}

pub fn complete(journal: &mut Journal<'_>, key: &str) -> io::Result<Value> {
    #[cfg(feature = "qualification-guest")]
    if key != "application-data" {
        crate::guest_authority::complete_measurement(key)?;
    }
    let name = format!("write-budget:{key}");
    if !journal.state.effects.contains_key(&name) {
        return Err(refused("write_reservation_missing"));
    }
    journal.effect_verified(&name, json!({"completed":true}))?;
    Ok(json!({"completed":true,"key":key}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_physical_filesystems_retain_future_reservations_and_reserve_repeated_writes_again() {
        let fs = json!({"filesystem":"physical"});
        let mut plan = json!({"host":{"filesystems":{"build":fs,"application":fs,"source":fs}},"qualification":{"images":{"node":"node","nginx":"nginx","rust":"rust","playwright":"playwright"}}});
        let steps = required_steps(&plan).unwrap();
        plan["qualification"]["writeBudgets"] = json!(steps
            .iter()
            .map(|(key, role)| (key, json!({"role":role,"bytes":10})))
            .collect::<BTreeMap<_, _>>());
        plan["qualification"]["buildBytes"] = json!(260);
        plan["qualification"]["applicationBytes"] = json!(100);
        let full = remaining_for(&plan, "builder-metadata", |_| false).unwrap();
        assert_eq!(full["physical"], 2147483648 + 360);
        let pending = remaining_for(&plan, "export:api", |_| true).unwrap();
        assert_eq!(pending["physical"], 2147483648 + 20);
        let available = json!({"filesystem":"physical","available":2147483648_u64+19});
        assert!(check_observations(
            &plan,
            &pending,
            &json!({"build":available,"application":available,"source":available})
        )
        .is_err());
        plan["qualification"]["writeBudgets"]
            .as_object_mut()
            .unwrap()
            .remove("export:api");
        assert!(validate(&plan).is_err());
    }
}

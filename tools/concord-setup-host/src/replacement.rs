use crate::{
    artifacts, emergency, host_files, refused,
    transaction::{self, Journal, Phase},
};
use serde_json::{json, Value};
use std::io;

pub fn begin(journal: &mut Journal<'_>, plan: &Value) -> io::Result<Value> {
    emergency::require_open(&journal.state.installation_id)?;
    if journal
        .state
        .effects
        .iter()
        .any(|(key, effect)| key.starts_with("replacement:") && effect.phase == Phase::Intent)
    {
        return Err(refused("replacement_pending"));
    }
    let observed = artifacts::inspect(journal, plan, "docker-local", false, false)?;
    check_stopped(&observed)?;
    let generation = emergency::read(&journal.state.installation_id)?["generation"].clone();
    let before = observed["control"].clone();
    let key = format!(
        "replacement:{}",
        journal.identity(&format!("replacement-{}", journal.state.sequence))?
    );
    journal.effect_intent_recorded(&key,json!({"before":before,"generation":generation,"installationId":journal.state.installation_id}))?;
    emergency::require_open(&journal.state.installation_id)?;
    Ok(json!({"key":key}))
}

fn check_stopped(observed: &Value) -> io::Result<()> {
    for role in ["worker", "command-transport"] {
        let id = observed["control"]["containers"]
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["service"] == role))
            .map(|row| &row["id"])
            .ok_or_else(|| refused("replacement_actor_missing"))?;
        if !observed["writers"].as_array().is_some_and(|rows| {
            rows.iter()
                .any(|row| &row["id"] == id && row["stopped"] == true)
        }) {
            return Err(refused("replacement_actor_running"));
        }
    }
    Ok(())
}

pub fn finish(
    journal: &mut Journal<'_>,
    plan: &Value,
    key: &str,
    recovery: bool,
) -> io::Result<Value> {
    if !key.starts_with("replacement:") {
        return Err(refused("replacement_key_invalid"));
    }
    let prior = journal
        .state
        .effects
        .get(key)
        .filter(|effect| effect.phase == Phase::Intent)
        .and_then(|effect| effect.receipt.as_ref())
        .cloned()
        .ok_or_else(|| refused("replacement_intent_missing"))?;
    if prior["installationId"] != journal.state.installation_id {
        return Err(refused("replacement_scope_changed"));
    }
    let observed = artifacts::inspect(journal, plan, "docker-local", false, false)?;
    check_stopped(&observed)?;
    let control = &observed["control"];
    let before = prior["before"]["containers"]
        .as_array()
        .ok_or_else(|| refused("replacement_intent_invalid"))?;
    let after = control["containers"]
        .as_array()
        .ok_or_else(|| refused("replacement_observation_invalid"))?;
    let mut changed = 0;
    for original in before {
        let row = after
            .iter()
            .find(|row| row["service"] == original["service"])
            .ok_or_else(|| refused("replacement_actor_missing"))?;
        if ["worker", "command-transport"]
            .iter()
            .any(|role| original["service"] == *role)
        {
            if row["image"] != original["image"] || row["user"] != original["user"] {
                return Err(refused("replacement_actor_changed"));
            }
            if row["id"] != original["id"] {
                changed += 1;
            }
        } else if row != original {
            return Err(refused("replacement_unrelated_actor_changed"));
        }
    }
    if before.len() != after.len() || (!recovery && changed != 2) {
        return Err(refused("replacement_not_complete"));
    }
    let bytes = serde_json::to_vec(control)?;
    let path = "/etc/concord/deployments/concord-pilot/service-control.json";
    host_files::publish_file(
        journal,
        path,
        &bytes,
        0o644,
        plan["account"]["gid"].as_u64().unwrap() as u32,
        true,
        false,
    )?;
    journal.effect_verified(key,json!({"after":control,"generation":prior["generation"],"recovered":recovery,"digest":transaction::plan_digest(control)?}))?;
    Ok(json!({"published":true,"emergency":emergency::read(&journal.state.installation_id)?}))
}

pub fn reconcile(journal: &mut Journal<'_>, plan: &Value) -> io::Result<()> {
    let keys = journal
        .state
        .effects
        .iter()
        .filter(|(key, effect)| key.starts_with("replacement:") && effect.phase == Phase::Intent)
        .map(|(key, _)| key.clone())
        .collect::<Vec<_>>();
    for key in keys {
        finish(journal, plan, &key, true)?;
    }
    Ok(())
}

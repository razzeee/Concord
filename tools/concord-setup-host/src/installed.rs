use crate::transaction::{plan_digest, Journal, Phase};
use crate::{refused, Directory, Identity};
use serde_json::{json, Value};
use std::io::{self, Read};

pub fn read_json(directory: &Directory, name: &str) -> io::Result<Value> {
    let mut bytes = Vec::new();
    directory
        .read_file(name, false)?
        .take(1048577)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 1048576 {
        return Err(refused("installed_file_too_large"));
    }
    serde_json::from_slice(&bytes).map_err(|_| refused("installed_file_invalid"))
}

pub fn status() -> io::Result<Value> {
    let directory = crate::host_files::root_directory("/var/lib/concord/install/concord-pilot")?;
    let plan = read_json(&directory, "plan.json")?;
    crate::driver::check_helper(&plan)?;
    let hash = plan_digest(&plan)?;
    let journal = Journal::resume(&directory, &hash)?;
    let stages = journal
        .state
        .operations
        .iter()
        .map(|(name, operation)| {
            (
                name.clone(),
                serde_json::to_value(&operation.phase).unwrap(),
            )
        })
        .collect::<serde_json::Map<_, _>>();
    Ok(
        json!({"planHash":hash,"plan":plan,"state":{"next":journal.state.next,"installationId":journal.state.installation_id,"stages":stages,"emergency":crate::emergency::status(&journal)?}}),
    )
}

pub fn verify(approved: &str, ready: bool) -> io::Result<Value> {
    verify_mode(approved, ready, true, false)
}

pub(crate) fn prestart(approved: &str) -> io::Result<Value> {
    verify_mode(approved, false, false, true)
}

pub(crate) fn verify_recovery(approved: &str) -> io::Result<Value> {
    verify_mode(approved, false, true, true)
}

fn verify_mode(
    approved: &str,
    ready: bool,
    live_database: bool,
    base_only: bool,
) -> io::Result<Value> {
    let directory = crate::host_files::root_directory("/var/lib/concord/install/concord-pilot")?;
    let mut journal = Journal::resume(&directory, approved)?;
    let plan = read_json(&directory, "plan.json")?;
    crate::driver::check_helper(&plan)?;
    let prerequisites = crate::transaction::STAGES[..15].iter().all(|stage| {
        journal
            .state
            .operations
            .get(*stage)
            .is_some_and(|op| op.phase == Phase::Verified)
    });
    if !prerequisites {
        return Ok(
            json!({"ok":false,"installed":false,"ready":false,"stage":crate::transaction::STAGES.get(journal.state.next),"reason":"installation_incomplete","retainedState":"/var/lib/concord/install/concord-pilot"}),
        );
    }
    for (key, effect) in &journal.state.effects {
        if base_only && !key.starts_with("directory:") && !key.starts_with("file:") {
            continue;
        }
        if effect.phase != Phase::Verified {
            if superseded_read(&journal.state, key) {
                continue;
            }
            return Err(refused("installed_resource_unverified"));
        }
        if let Some(path) = key.strip_prefix("directory:") {
            let expected: Identity = serde_json::from_value(
                effect
                    .receipt
                    .as_ref()
                    .ok_or_else(|| refused("installed_resource_unverified"))?["identity"]
                    .clone(),
            )
            .map_err(|_| refused("installed_identity_invalid"))?;
            expected.verify(&crate::host_files::open_directory(path, expected.uid)?)?;
        } else if let Some(path) = key.strip_prefix("file:") {
            let expected: Identity = serde_json::from_value(
                effect
                    .receipt
                    .as_ref()
                    .ok_or_else(|| refused("installed_resource_unverified"))?["identity"]
                    .clone(),
            )
            .map_err(|_| refused("installed_identity_invalid"))?;
            let (parent, name) = path
                .rsplit_once('/')
                .ok_or_else(|| refused("installed_path_invalid"))?;
            crate::host_files::root_directory(parent)?.read_recorded_file(name, &expected)?;
        }
    }
    let filesystem = journal
        .state
        .identities
        .get("filesystem")
        .ok_or_else(|| refused("installed_filesystem_identity_missing"))?;
    let pool = crate::host_files::open_directory("/srv/concord-workspaces", 0)?;
    for id in 10001..=10004 {
        crate::quota::verify_limit(&pool, filesystem, id)?;
    }
    let deployment = crate::host_files::root_directory("/etc/concord/deployments/concord-pilot")?;
    let runtime = crate::artifacts::prerequisites(&journal, &plan, true)?;
    if runtime["activation"] != read_json(&deployment, "activation.json")? {
        return Err(refused("installed_activation_changed"));
    }
    let control = read_json(&deployment, "service-control.json")?;
    crate::artifacts::artifact(
        &mut journal,
        &plan,
        if live_database {
            "preflight"
        } else {
            "boot-local"
        },
        "service-control.json",
        &control,
    )?;
    if !live_database {
        return Ok(json!({"ok":true,"localVerified":true,"database":"unchecked"}));
    }
    if !ready {
        return Ok(json!({"ok":true,"installed":true,"ready":null}));
    }
    if crate::emergency::read(&journal.state.installation_id)?["active"] == true {
        return Ok(
            json!({"ok":false,"installed":true,"ready":false,"reason":"emergency_stop_active"}),
        );
    }
    let maintenance = read_json(&deployment.open("maintenance")?, "state.json")?;
    if maintenance["phase"] != "normal"
        || maintenance["installationId"] != journal.state.installation_id
    {
        return Ok(
            json!({"ok":false,"installed":true,"ready":false,"reason":"maintenance_active"}),
        );
    }
    let operator: crate::operator::Operator =
        serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("installed_operator_invalid"))?;
    let result = crate::operator::service_task(
        &operator,
        &journal.state.source_hash,
        crate::operator::ServiceAction::VerifyReady,
        control,
    )?;
    Ok(json!({"ok":result["ready"]==true,"installed":true,"ready":result["ready"]==true}))
}

fn superseded_read(state: &crate::transaction::State, key: &str) -> bool {
    let parts = key.split(':').collect::<Vec<_>>();
    let offset = match parts.first().copied() {
        Some("operator") => 1,
        Some("acceptance") => 2,
        _ => return false,
    };
    let Some(stage) = parts.get(offset) else {
        return false;
    };
    let local = &parts[offset + 1..];
    if local.len() != 4 || local[0] != "operator" {
        return false;
    }
    let readonly = match local[1] {
        "runtime" => [
            "assess",
            "verify_stores",
            "verify_bootstrap",
            "verify_pool",
            "verify_activation",
        ]
        .contains(&local[2]),
        "application" => [
            "identity",
            "maintenance-state",
            "assess_pg",
            "forgejo-identity",
            "verify-users",
            "verify-workspace",
        ]
        .contains(&local[2]),
        _ => false,
    };
    if !readonly {
        return false;
    }
    let completion = format!("{}:stage:{stage}", parts[..=offset].join(":"));
    state
        .effects
        .get(&completion)
        .is_some_and(|effect| effect.phase == Phase::Verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_completed_fresh_stage_supersedes_only_its_old_read_requests() {
        let mut state:crate::transaction::State=serde_json::from_value(json!({"version":"concord-install-state-v1","plan_hash":"unused","source_hash":"unused","installation_id":"unused","boot_id":"unused","sequence":1,"next":0,"operations":{},"effects":{},"identities":{},"acceptance":null})).unwrap();
        let read = "operator:quiesce:operator:runtime:assess:old";
        assert!(!superseded_read(&state, read));
        state.effects.insert(
            "operator:quiesce:stage:quiesce".into(),
            crate::transaction::Operation {
                phase: Phase::Verified,
                receipt: Some(json!({"fresh":true})),
                reason: None,
            },
        );
        assert!(superseded_read(&state, read));
        for key in [
            "operator:quiesce:operator:runtime:activate:old",
            "operator:quiesce:operator:application:fixture-cleanup:old",
            "write-budget:build:api",
            "operator:stores:operator:application:identity:old",
        ] {
            assert!(!superseded_read(&state, key));
        }
    }
}

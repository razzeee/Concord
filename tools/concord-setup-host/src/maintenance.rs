use crate::{host_files, refused, transaction::Journal, Directory};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io;
use std::os::fd::AsRawFd;

const ROOT: &str = "/etc/concord/deployments/concord-pilot/maintenance";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Owner {
    pub boot_id: String,
    pub pid: u32,
    pub start_time: String,
    pub pid_namespace: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Projection {
    pub version: String,
    pub installation_id: String,
    pub pool_id: String,
    pub generation: u64,
    pub phase: String,
    pub owner: Option<Owner>,
    pub operations: Vec<String>,
}

fn uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()
            }
        })
}

pub fn validate(
    value: &Projection,
    previous: Option<&Projection>,
    installation: &str,
    pool: &str,
) -> io::Result<()> {
    if value.version != "concord-maintenance-v1"
        || value.installation_id != installation
        || value.pool_id != pool
        || value.generation == 0
        || value.operations.len() > 10000
        || value.operations.iter().any(|id| !uuid(id))
        || value
            .operations
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != value.operations.len()
        || !["normal", "draining", "physical", "restoring", "blocked"]
            .contains(&value.phase.as_str())
        || value.phase == "physical" && value.owner.is_none()
        || value.phase == "normal" && (value.owner.is_some() || !value.operations.is_empty())
    {
        return Err(refused("maintenance_projection_invalid"));
    }
    if let Some(owner) = &value.owner {
        if !uuid(&owner.boot_id)
            || owner.pid == 0
            || owner.start_time.parse::<u64>().is_err()
            || owner
                .pid_namespace
                .parse::<u64>()
                .ok()
                .filter(|value| *value > 0)
                .is_none()
        {
            return Err(refused("maintenance_owner_invalid"));
        }
    }
    if previous.is_some_and(|old| {
        old.phase == "physical" && value.phase == "restoring" && old.owner != value.owner
    }) {
        return Err(refused("maintenance_owner_changed"));
    }
    match previous {
        Some(old) if old == value => Ok(()),
        Some(old)
            if old.phase == "restoring"
                && old.owner.is_none()
                && value.phase == "draining"
                && value.owner.is_none()
                && Some(value.generation) == old.generation.checked_add(1) =>
        {
            Ok(())
        }
        Some(old)
            if Some(value.generation) == old.generation.checked_add(1)
                && matches!(
                    (old.phase.as_str(), value.phase.as_str()),
                    ("normal", "draining")
                        | ("draining", "physical")
                        | ("draining", "restoring")
                        | ("physical", "restoring")
                        | ("restoring", "normal")
                        | ("normal" | "draining" | "physical" | "restoring", "blocked")
                ) =>
        {
            Ok(())
        }
        None if value.phase == "restoring" && value.owner.is_none() => Ok(()),
        _ => Err(refused("maintenance_transition_invalid")),
    }
}

fn exclusive(directory: &Directory, name: &str) -> io::Result<std::fs::File> {
    let file = directory.read_file(name, false)?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        return Err(refused("maintenance_actors_still_running"));
    }
    Ok(file)
}

fn validate_process_status(status: &str, uid: u32, gid: u32, namespace_pid: u32) -> io::Result<()> {
    let field = |name: &str| {
        status
            .lines()
            .find_map(|line| line.strip_prefix(name))
            .map(str::trim)
    };
    for (name, expected) in [("Uid:", uid), ("Gid:", gid)] {
        let values = field(name)
            .ok_or_else(|| refused("maintenance_process_credentials_missing"))?
            .split_whitespace()
            .collect::<Vec<_>>();
        if values.len() != 4
            || values
                .iter()
                .any(|value| value.parse::<u32>().ok() != Some(expected))
        {
            return Err(refused("maintenance_process_credentials_changed"));
        }
    }
    if field("Groups:").is_none_or(|groups| {
        groups
            .split_whitespace()
            .any(|value| value.parse::<u32>().ok() != Some(gid))
    }) || field("NSpid:")
        .and_then(|value| value.split_whitespace().last())
        .and_then(|value| value.parse::<u32>().ok())
        != Some(namespace_pid)
        || field("NoNewPrivs:") != Some("1")
        || field("Seccomp:") != Some("2")
        || ["CapInh:", "CapPrm:", "CapEff:", "CapBnd:", "CapAmb:"]
            .iter()
            .any(|name| {
                field(name).and_then(|value| u64::from_str_radix(value, 16).ok()) != Some(0)
            })
    {
        return Err(refused("maintenance_process_privilege_changed"));
    }
    Ok(())
}

pub fn publish(journal: &mut Journal<'_>, plan: &Value, data: &Value) -> io::Result<Value> {
    let next: Projection = serde_json::from_value(data["state"].clone())
        .map_err(|_| refused("maintenance_projection_invalid"))?;
    if ["normal", "restoring", "physical"].contains(&next.phase.as_str()) {
        crate::emergency::require_open(&journal.state.installation_id)?;
    }
    let previous: Option<Projection> = journal
        .state
        .effects
        .get("maintenance:projection")
        .and_then(|effect| effect.receipt.as_ref())
        .map(|receipt| serde_json::from_value(receipt["state"].clone()))
        .transpose()
        .map_err(|_| refused("maintenance_projection_invalid"))?;
    let pool = journal
        .state
        .identities
        .get("pool")
        .ok_or_else(|| refused("maintenance_pool_missing"))?;
    validate(
        &next,
        previous.as_ref(),
        &journal.state.installation_id,
        pool,
    )?;
    let gid = plan["account"]["gid"]
        .as_u64()
        .ok_or_else(|| refused("maintenance_account_invalid"))? as u32;
    host_files::owned_directory(journal, ROOT, 0o755)?;
    let directory = host_files::root_directory(ROOT)?;
    for name in ["admission.lock", "ownership.lock"] {
        host_files::publish_file(
            journal,
            &format!("{ROOT}/{name}"),
            &[],
            0o640,
            gid,
            false,
            false,
        )?;
    }
    let _admission = exclusive(&directory, "admission.lock")?;
    let _ownership = if ["physical", "restoring"].contains(&next.phase.as_str())
        && previous.as_ref() != Some(&next)
    {
        Some(exclusive(&directory, "ownership.lock")?)
    } else {
        None
    };
    if next.phase == "physical" {
        if data["fixtureId"] != crate::fixtures::fixture_id(journal)? {
            return Err(refused("maintenance_fixture_changed"));
        }
        let fixture = data["fixtureId"]
            .as_str()
            .ok_or_else(|| refused("maintenance_fixture_missing"))?;
        let allocation = journal
            .state
            .effects
            .get(&format!("fixture:{fixture}:allocation"))
            .and_then(|effect| effect.receipt.as_ref())
            .ok_or_else(|| refused("maintenance_fixture_missing"))?;
        if allocation["physicalOperationIds"] != serde_json::to_value(&next.operations)? {
            return Err(refused("maintenance_operation_scope_changed"));
        }
        let owner = next.owner.as_ref().unwrap();
        let storage = journal
            .state
            .effects
            .values()
            .filter_map(|effect| effect.receipt.as_ref())
            .filter(|receipt| {
                receipt["kind"] == "fixture-storage" && receipt["fixtureId"] == fixture
            })
            .collect::<Vec<_>>();
        if !storage.iter().any(|receipt| receipt["phase"] == "issued")
            || storage.iter().any(|receipt| receipt["phase"] == "revoked")
        {
            return Err(refused("maintenance_fixture_credentials_unverified"));
        }
        let owner_value = serde_json::to_value(owner)?;
        let launches = journal
            .state
            .effects
            .values()
            .filter_map(|effect| effect.receipt.as_ref())
            .filter(|receipt| {
                receipt["kind"] == "acceptance-launch"
                    && receipt["level"] == "physical"
                    && receipt["fixtureId"] == fixture
                    && receipt["sourceHash"] == journal.state.source_hash
            })
            .collect::<Vec<_>>();
        if launches.len() != 1
            || launches[0]["state"]["phase"] != "running"
            || launches[0]["state"]["owner"] != owner_value
            || launches[0]["state"]["host"] != data["host"]
            || launches[0]["state"]["identity"]["id"] != data["host"]["id"]
        {
            return Err(refused("maintenance_launch_identity_missing"));
        }
        let pid = data["host"]["pid"]
            .as_u64()
            .filter(|pid| *pid > 0 && *pid <= u32::MAX as u64)
            .ok_or_else(|| refused("maintenance_host_owner_missing"))? as u32;
        let observed = crate::lifecycle::verify_process(
            pid,
            owner.pid_namespace.parse().unwrap(),
            owner.start_time.parse().unwrap(),
        )?;
        let status = std::fs::read_to_string(format!("/proc/{pid}/status"))?;
        validate_process_status(
            &status,
            plan["account"]["uid"].as_u64().unwrap_or(0) as u32,
            gid,
            owner.pid,
        )?;
        let label = std::fs::read_to_string(format!("/proc/{pid}/attr/current"))?;
        if label.split(':').nth(2) != Some("concord_runner.process") {
            return Err(refused("maintenance_process_label_changed"));
        }
        if std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?.trim() != owner.boot_id {
            return Err(refused("maintenance_host_owner_changed"));
        }
        crate::lifecycle::verify_process(
            pid,
            owner.pid_namespace.parse().unwrap(),
            owner.start_time.parse().unwrap(),
        )?;
        journal.effect_verified("maintenance:host-owner", json!({"process":observed,"host":data["host"],"owner":owner,"projection":next,"fixtureId":data["fixtureId"],"sourceHash":journal.state.source_hash}))?;
    } else if next.phase == "restoring" && next.owner.is_some() {
        let old = journal
            .state
            .effects
            .get("maintenance:host-owner")
            .and_then(|effect| effect.receipt.as_ref())
            .ok_or_else(|| refused("maintenance_host_owner_missing"))?;
        let pid = old["host"]["pid"]
            .as_u64()
            .ok_or_else(|| refused("maintenance_host_owner_missing"))?;
        let owner = next.owner.as_ref().unwrap();
        match crate::lifecycle::verify_process(
            pid as u32,
            owner.pid_namespace.parse().unwrap(),
            owner.start_time.parse().unwrap(),
        ) {
            Ok(_) => return Err(refused("maintenance_physical_owner_still_running")),
            Err(error)
                if error.kind() == io::ErrorKind::NotFound
                    || error.to_string() == "maintenance_process_changed" => {}
            Err(error) => return Err(error),
        }
        let fixture = data["fixtureId"]
            .as_str()
            .ok_or_else(|| refused("maintenance_fixture_missing"))?;
        if fixture != crate::fixtures::fixture_id(journal)? || old["fixtureId"] != fixture {
            return Err(refused("maintenance_fixture_changed"));
        }
        if !journal
            .state
            .effects
            .get(&format!("fixture:{fixture}:reclaimed"))
            .and_then(|effect| effect.receipt.as_ref())
            .is_some_and(|receipt| receipt["state"] == "verified")
        {
            return Err(refused("maintenance_fixture_not_reclaimed"));
        }
        if data["cleanup"]["state"] != "verified"
            || data["cleanup"]["sourceCleanup"] != "completed"
            || data["cleanup"]["workspaceCleanup"] != "completed"
        {
            return Err(refused("maintenance_cleanup_unverified"));
        }
    }
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?
        .trim()
        .to_string();
    host_files::publish_file(
        journal,
        &format!("{ROOT}/startup.json"),
        &serde_json::to_vec(
            &json!({"version":"concord-startup-v1","installationId":next.installation_id,"bootId":boot,"phase":next.phase}),
        )?,
        0o640,
        gid,
        true,
        false,
    )?;
    host_files::publish_file(
        journal,
        &format!("{ROOT}/startup-web"),
        format!("{}:{}:{}", next.phase, boot, next.installation_id).as_bytes(),
        0o640,
        gid,
        true,
        false,
    )?;
    let identity = host_files::publish_file(
        journal,
        &format!("{ROOT}/state.json"),
        &serde_json::to_vec(&next)?,
        0o640,
        gid,
        true,
        false,
    )?;
    journal.effect_verified(
        "maintenance:projection",
        json!({"state":next,"identity":identity}),
    )?;
    if ["normal", "restoring", "physical"].contains(&next.phase.as_str()) {
        crate::emergency::require_open(&journal.state.installation_id)?;
    }
    Ok(json!({"state":next,"identity":identity}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_normal_projection_cannot_skip_physical_cleanup_and_restoration() {
        let id = "11111111-1111-4111-8111-111111111111";
        let mut previous = Projection {
            version: "concord-maintenance-v1".into(),
            installation_id: id.into(),
            pool_id: id.into(),
            generation: 4,
            phase: "physical".into(),
            owner: Some(Owner {
                boot_id: id.into(),
                pid: 1,
                start_time: "100".into(),
                pid_namespace: "200".into(),
            }),
            operations: vec![id.into()],
        };
        let mut next = previous.clone();
        next.generation += 1;
        next.phase = "normal".into();
        next.owner = None;
        next.operations.clear();
        assert!(validate(&next, Some(&previous), id, id).is_err());
        previous.phase = "restoring".into();
        validate(&next, Some(&previous), id, id).unwrap();
        next.generation += 1;
        assert!(validate(&next, Some(&previous), id, id).is_err());
    }
    #[test]
    fn physical_owner_cannot_retain_root_credentials_or_extra_groups() {
        let status = "Uid:\t999 999 999 999\nGid:\t999 999 999 999\nGroups:\t999\nNSpid:\t12345 1\nNoNewPrivs:\t1\nSeccomp:\t2\nCapInh:\t0\nCapPrm:\t0\nCapEff:\t0\nCapBnd:\t0\nCapAmb:\t0\n";
        validate_process_status(status, 999, 999, 1).unwrap();
        assert!(
            validate_process_status(&status.replace("Uid:\t999", "Uid:\t0"), 999, 999, 1).is_err()
        );
        assert!(validate_process_status(
            &status.replace("Groups:\t999", "Groups:\t999 1000"),
            999,
            999,
            1
        )
        .is_err());
        assert!(
            validate_process_status(&status.replace("CapBnd:\t0", "CapBnd:\t1"), 999, 999, 1)
                .is_err()
        );
    }
}

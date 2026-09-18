use crate::{
    host_files, installed,
    operator::Operator,
    refused, system,
    transaction::{self, Journal},
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io::{self, Read},
};

pub fn read_revalidated(
    directory: &crate::Directory,
    name: &str,
    identity: &crate::Identity,
    validate: impl FnOnce(&Value) -> io::Result<()>,
) -> io::Result<(Value, Vec<u8>)> {
    let mut bytes = Vec::new();
    directory
        .read_recorded_file(name, identity)?
        .take(1048577)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 1048576 {
        return Err(refused("retained_document_too_large"));
    }
    let value = serde_json::from_slice(&bytes).map_err(|_| refused("retained_document_invalid"))?;
    validate(&value)?;
    Ok((value, bytes))
}

fn receipt<'a>(journal: &'a Journal<'_>, key: &str) -> io::Result<&'a Value> {
    journal
        .state
        .effects
        .get(key)
        .and_then(|value| value.receipt.as_ref())
        .ok_or_else(|| refused("artifact_dependency_missing"))
}
fn identity(journal: &Journal<'_>, key: &str) -> io::Result<String> {
    journal
        .state
        .identities
        .get(key)
        .cloned()
        .ok_or_else(|| refused("artifact_identity_missing"))
}

pub fn inspect(
    journal: &Journal<'_>,
    plan: &Value,
    kind: &str,
    fresh: bool,
    checkpoint: bool,
) -> io::Result<Value> {
    let build = receipt(journal, "images:build")?;
    let snapshot = format!(
        "/usr/local/libexec/concord-setup/{}",
        journal.state.source_hash
    );
    let script = format!("{snapshot}/scripts/concord-setup/trusted-inspection.mjs");
    host_files::root_directory(&format!("{snapshot}/scripts/concord-setup"))?
        .read_file("trusted-inspection.mjs", false)?;
    let uid = plan["account"]["uid"]
        .as_u64()
        .ok_or_else(|| refused("artifact_account_invalid"))? as u32;
    let gid = plan["account"]["gid"]
        .as_u64()
        .ok_or_else(|| refused("artifact_account_invalid"))? as u32;
    let mut images = plan["qualification"]["images"].clone();
    for role in ["api", "worker", "runner", "web", "browser"] {
        images[role] = build["archives"][role]["id"].clone();
    }
    let database = if ["docker", "retire-assessors"].contains(&kind)
        && journal
            .state
            .effects
            .contains_key("file:/etc/concord/deployments/concord-pilot/fresh-installation.json")
    {
        installed::read_json(
            &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
            "fresh-installation.json",
        )?["database"]
            .clone()
    } else {
        Value::Null
    };
    let current = if ["docker", "retire-assessors"].contains(&kind)
        && journal
            .state
            .effects
            .contains_key("file:/etc/concord/deployments/concord-pilot/runtime-request.json")
    {
        installed::read_json(
            &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
            "runtime-request.json",
        )?
    } else {
        Value::Null
    };
    let mut assessors = Vec::new();
    for (key, effect) in &journal.state.effects {
        if !key.starts_with("runtime-request:") {
            continue;
        }
        let Some(receipt) = effect
            .receipt
            .as_ref()
            .filter(|receipt| receipt["sourceHash"] == journal.state.source_hash)
        else {
            continue;
        };
        let request = &receipt["request"];
        let mut names = Vec::new();
        for key in journal.state.effects.keys() {
            let Some((_, local)) = key
                .strip_prefix("operator:")
                .and_then(|value| value.split_once(':'))
            else {
                continue;
            };
            if !local.starts_with(&format!(
                "operator:runtime:{}:",
                request["action"].as_str().unwrap_or("")
            )) {
                continue;
            }
            names.push(format!(
                "concord-task-{}",
                &transaction::plan_digest(&json!([journal.state.source_hash, local]))?[..32]
            ));
        }
        assessors.push(json!({"request":request,"names":names,"current":request==&current}));
    }
    let input = match kind {
        "runtime" | "prerequisites" => {
            json!({"kind":"runtime","uid":uid,"gid":gid,"poolId":identity(journal,"pool")?,"storeId":identity(journal,"store")?,"sourceStoreId":identity(journal,"source_store")?,"image":build["archives"]["command"]["reference"],"fresh":fresh,"checkpoint":checkpoint,"prerequisites":kind=="prerequisites"})
        }
        "docker" | "docker-local" | "retire-assessors" => {
            json!({"kind":if kind=="docker-local" {"docker"}else{kind},"databaseChecks":kind=="docker","installationId":journal.state.installation_id,"planHash":journal.state.plan_hash,"sourceHash":journal.state.source_hash,"database":database,"assessors":assessors,"retiring":kind=="retire-assessors","endpoint":plan["deployment"]["docker"]["endpoint"],"daemonId":plan["deployment"]["docker"]["id"],"context":plan["deployment"]["docker"]["context"],"images":images,"fresh":fresh})
        }
        "render" => {
            json!({"kind":kind,"deployment":{"installationId":journal.state.installation_id,"poolId":identity(journal,"pool")?,"sourceStoreId":identity(journal,"source_store")?,"serviceUid":uid,"serviceGid":gid,"commandImage":build["archives"]["command"]["reference"],"images":images}})
        }
        "policies" => json!({"kind":kind}),
        "transport" => json!({"kind":kind,"fixtureId":crate::fixtures::fixture_id(journal)?}),
        _ => return Err(refused("inspection_kind_invalid")),
    };
    let input = serde_json::to_vec(&input)?;
    let output = if ["runtime", "prerequisites"].contains(&kind) {
        system::run(
            "/usr/bin/node",
            &[script],
            Some((uid, gid)),
            &BTreeMap::from([
                ("HOME".into(), "/var/lib/concord/runner-home".into()),
                ("XDG_RUNTIME_DIR".into(), format!("/run/user/{uid}")),
                (
                    "CONTAINERS_CONF".into(),
                    "/etc/concord/podman-containers.conf".into(),
                ),
            ]),
            &input,
        )?
    } else {
        let operator: Operator = serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("operator_plan_invalid"))?;
        system::run_operator(
            "/usr/bin/node",
            &[script],
            &operator,
            &BTreeMap::from([("HOME".into(), operator.home.clone())]),
            &input,
        )?
    };
    serde_json::from_slice(&output).map_err(|_| refused("trusted_inspection_invalid"))
}

pub fn prerequisites(journal: &Journal<'_>, plan: &Value, activated: bool) -> io::Result<Value> {
    let account: crate::accounts::Account = serde_json::from_value(plan["account"].clone())
        .map_err(|_| refused("account_plan_invalid"))?;
    crate::accounts::with_verified_user(&account, &journal.state.installation_id, || {
        let execute = |program: &str, args: &[String]| -> io::Result<String> {
            let output = system::run(program, args, None, &BTreeMap::new(), &[])?;
            String::from_utf8(output)
                .map(|value| value.trim().to_owned())
                .map_err(|_| refused("prerequisite_output_invalid"))
        };
        if std::fs::read_to_string("/sys/fs/selinux/enforce")?.trim() != "1"
            || execute(
                "/usr/bin/loginctl",
                &[
                    "show-user".into(),
                    account.uid.to_string(),
                    "--property=Linger".into(),
                    "--value".into(),
                ],
            )? != "yes"
        {
            return Err(refused("prerequisite_host_configuration_changed"));
        }
        let unit = format!("user@{}.service", account.uid);
        if execute(
            "/usr/bin/systemctl",
            &[
                "show".into(),
                unit.clone(),
                "--property=Delegate".into(),
                "--value".into(),
            ],
        )? != "yes"
        {
            return Err(refused("prerequisite_delegation_missing"));
        }
        let group = execute(
            "/usr/bin/systemctl",
            &[
                "show".into(),
                unit,
                "--property=ControlGroup".into(),
                "--value".into(),
            ],
        )?;
        if !group.starts_with('/')
            || group == "/"
            || group.split('/').skip(1).any(|part| {
                part.is_empty()
                    || part == "."
                    || part == ".."
                    || !part
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b"._-@".contains(&byte))
            })
        {
            return Err(refused("prerequisite_cgroup_invalid"));
        }
        let controllers =
            std::fs::read_to_string(format!("/sys/fs/cgroup{group}/cgroup.controllers"))?;
        if ["cpu", "memory", "pids"].iter().any(|required| {
            !controllers
                .split_whitespace()
                .any(|value| value == *required)
        }) {
            return Err(refused("prerequisite_controllers_missing"));
        }
        let pool = host_files::open_directory("/srv/concord-workspaces", 0)?;
        let filesystem = identity(journal, "filesystem")?;
        crate::quota::verify_mount(&pool, &filesystem)?;
        for index in 1..=4 {
            let slot = host_files::open_directory_child(&pool, &format!("slot-{index:02}"))?;
            let observed = crate::Identity::read(&slot)?;
            if observed.uid != account.subuid_start + 999
                || observed.gid != account.subgid_start + 999
                || observed.mode & 0o777 != 0o700
            {
                return Err(refused("prerequisite_slot_owner_changed"));
            }
            crate::mounts::verify_project(&slot, 10000 + index)?;
            crate::quota::verify_limit(&pool, &filesystem, 10000 + index)?;
        }
        inspect(journal, plan, "prerequisites", false, activated)
    })
}

pub fn content(
    journal: &mut Journal<'_>,
    plan: &Value,
    stage: &str,
    name: &str,
    proposed: &str,
) -> io::Result<Vec<u8>> {
    let field = match name {
        "pilot.override.yaml" => Some("compose"),
        "pilot.env" => Some("environment"),
        "nginx.conf" => Some("nginx"),
        _ => None,
    };
    let expected = if let Some(field) = field {
        if stage != "images" {
            return Err(refused("artifact_stage_invalid"));
        }
        inspect(journal, plan, "render", false, false)?[field]
            .as_str()
            .ok_or_else(|| refused("artifact_render_invalid"))?
            .to_owned()
    } else if name == "acceptance-transport.yaml" {
        if stage != "browser_acceptance" {
            return Err(refused("artifact_stage_invalid"));
        }
        inspect(journal, plan, "transport", false, false)?
            .as_str()
            .ok_or_else(|| refused("artifact_render_invalid"))?
            .to_owned()
    } else {
        let candidate: Value =
            serde_json::from_str(proposed).map_err(|_| refused("artifact_json_invalid"))?;
        return Ok(serde_json::to_vec(&artifact(
            journal, plan, stage, name, &candidate,
        )?)?);
    };
    if proposed != expected {
        return Err(refused("artifact_binding_changed"));
    }
    Ok(expected.into_bytes())
}

pub fn artifact(
    journal: &mut Journal<'_>,
    plan: &Value,
    stage: &str,
    name: &str,
    candidate: &Value,
) -> io::Result<Value> {
    let expected = match name {
        "runner-pool.json" if stage == "bootstrap" => {
            let runtime = inspect(journal, plan, "runtime", false, false)?;
            let boot = &runtime["bootstrap"];
            let uid = identity(journal, "mappedUid1000")?
                .parse::<u32>()
                .map_err(|_| refused("artifact_mapping_invalid"))?;
            let gid = identity(journal, "mappedGid1000")?
                .parse::<u32>()
                .map_err(|_| refused("artifact_mapping_invalid"))?;
            let slots=plan["storage"]["slots"].as_array().ok_or_else(||refused("artifact_slots_invalid"))?.iter().map(|slot|json!({"id":slot["id"],"path":format!("/srv/concord-workspaces/{}",slot["id"].as_str().unwrap_or("")),"projectId":slot["projectId"],"uid":uid,"gid":gid,"bytes":1073741824})).collect::<Vec<_>>();
            json!({"version":"command-pool-v2","poolId":identity(journal,"pool")?,"engineKind":"rootless-podman","markerId":boot["markerId"],"journalId":boot["journalId"],"serviceUid":plan["account"]["uid"],"serviceGid":plan["account"]["gid"],"subordinateUidStart":plan["account"]["subuidStart"],"subordinateGidStart":plan["account"]["subgidStart"],"socket":format!("/run/user/{}/podman/podman.sock",plan["account"]["uid"]),"workspaceRoot":"/srv/concord-workspaces","filesystemUuid":identity(journal,"filesystem")?,"sourceRoot":"/srv/concord-runner/command-sources","slots":slots})
        }
        "runtime-request.json" => {
            let action = candidate["action"]
                .as_str()
                .ok_or_else(|| refused("artifact_action_invalid"))?;
            let allowed = match stage {
                "stores" => ["initialize_stores", "verify_stores"].as_slice(),
                "bootstrap" => ["bootstrap", "verify_bootstrap"].as_slice(),
                "finalize_pool" => ["finalize_pool", "verify_pool"].as_slice(),
                "quiesce" => ["assess", "verify_activation"].as_slice(),
                "activate" => ["activate", "verify_activation"].as_slice(),
                "preflight" => ["prerequisites", "verify_config"].as_slice(),
                _ => [].as_slice(),
            };
            if !allowed.contains(&action) {
                return Err(refused("artifact_stage_invalid"));
            }
            json!({"version":"concord-runtime-operator-v1","installationId":journal.state.installation_id,"action":action,"epoch":identity(journal,"activation")?,"serviceUid":plan["account"]["uid"],"serviceGid":plan["account"]["gid"],"storeId":identity(journal,"store")?,"sourceStoreId":identity(journal,"source_store")?,"poolId":identity(journal,"pool")?,"image":receipt(journal,"images:build")?["archives"]["command"]["reference"]})
        }
        "service-control.json"
            if [
                "finalize_pool",
                "preflight",
                "boot-local",
                "ready",
                "physical_acceptance",
                "browser_acceptance",
            ]
            .contains(&stage) =>
        {
            inspect(
                journal,
                plan,
                if stage == "boot-local" {
                    "docker-local"
                } else {
                    "docker"
                },
                false,
                false,
            )?["control"]
                .clone()
        }
        "assessment.json" if stage == "activate" => {
            let docker = inspect(journal, plan, "docker", true, false)?;
            let runtime = inspect(journal, plan, "runtime", true, false)?;
            let evidence = installed::read_json(
                &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
                "fresh-quiescence.json",
            )?;
            if evidence["writers"] != docker["inventory"] {
                return Err(refused("artifact_writers_changed"));
            }
            let local = &runtime["local"];
            let quiescence = json!({"verified":true,"fresh":true,"deployment":evidence["deployment"],"writers":docker["writers"],"transports":evidence["transports"],"installation":evidence["installation"],"queueDigest":transaction::plan_digest(&json!([]))?,"queuedAdmissions":[]});
            let records = json!({"postgres":docker["postgres"]["digest"],"signed":local["signed"]["digest"],"sources":local["sources"]["digest"],"sourcePaths":transaction::plan_digest(&local["retained"])?,"runtime":null,"evidence":transaction::plan_digest(&evidence)?,"quiescence":quiescence,"queuedCandidates":[],"history":[],"actionBindings":[],"blockers":[]});
            let mut expected = records.clone();
            expected["version"] = json!("command-cutover-assessment-v1");
            expected["postgresMetadata"] = docker["postgres"]["metadata"].clone();
            expected["digest"] = json!(transaction::plan_digest(&records)?);
            expected
        }
        "activation.json" if stage == "activate" => {
            let runtime = inspect(journal, plan, "runtime", true, false)?;
            let boot = &runtime["bootstrap"];
            if boot["state"] != "inventory_finalized" {
                return Err(refused("artifact_pool_not_finalized"));
            }
            let assessment = installed::read_json(
                &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
                "assessment.json",
            )?;
            json!({"version":"command-engine-activation-v1","activationId":identity(journal,"activation")?,"storeId":identity(journal,"store")?,"journalId":boot["journalId"],"poolId":identity(journal,"pool")?,"markerId":boot["markerId"],"engineKind":"rootless-podman","serviceUid":plan["account"]["uid"],"serviceGid":plan["account"]["gid"],"inventoryDigest":boot["inventoryDigest"],"assessmentDigest":assessment["digest"]})
        }
        _ => return Err(refused("artifact_schema_unknown")),
    };
    compare_artifact(name, candidate, &expected)?;
    let mut retained = expected;
    if name == "assessment.json" {
        retained["postgresMetadata"] = candidate["postgresMetadata"].clone();
    }
    Ok(retained)
}

fn compare_artifact(name: &str, candidate: &Value, expected: &Value) -> io::Result<()> {
    let mut candidate = candidate.clone();
    if name == "assessment.json" {
        validate_metadata(
            &candidate["postgresMetadata"],
            &expected["postgresMetadata"],
        )?;
        candidate["postgresMetadata"] = expected["postgresMetadata"].clone();
    }
    if name == "service-control.json" {
        if let Some(rows) = candidate["containers"].as_array_mut() {
            rows.sort_by_key(|row| row["service"].as_str().unwrap_or("").to_owned());
        }
        let mut sorted = expected.clone();
        if let Some(rows) = sorted["containers"].as_array_mut() {
            rows.sort_by_key(|row| row["service"].as_str().unwrap_or("").to_owned());
        }
        if candidate != sorted {
            return Err(refused("artifact_binding_changed"));
        }
    } else if &candidate != expected {
        return Err(refused("artifact_binding_changed"));
    }
    Ok(())
}

fn validate_metadata(candidate: &Value, actual: &Value) -> io::Result<()> {
    let object = candidate
        .as_object()
        .ok_or_else(|| refused("observation_schema_invalid"))?;
    if object.len() != 5
        || ![
            "database",
            "database_oid",
            "system_identifier",
            "snapshot",
            "wal_position",
        ]
        .iter()
        .all(|key| object.get(*key).is_some_and(Value::is_string))
        || ["database", "database_oid", "system_identifier"]
            .iter()
            .any(|key| candidate[key] != actual[key])
    {
        return Err(refused("observation_database_changed"));
    }
    Ok(())
}

pub fn observation(
    journal: &mut Journal<'_>,
    plan: &Value,
    name: &str,
    candidate: &Value,
) -> io::Result<Value> {
    let docker = inspect(journal, plan, "docker", true, false)?;
    let metadata = &docker["postgres"]["metadata"];
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?
        .trim()
        .to_owned();
    let expected = match name {
        "live-assessment.json" => {
            let nonce = candidate["nonce"]
                .as_str()
                .filter(|value| {
                    value.len() == 36
                        && value
                            .bytes()
                            .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
                })
                .ok_or_else(|| refused("observation_nonce_invalid"))?;
            json!({"version":"concord-live-assessment-v1","nonce":nonce,"postgres":docker["postgres"],"writers":docker["writers"],"projectWriterIds":docker["projectWriterIds"],"inventory":docker["inventory"]})
        }
        "fresh-installation.json" => {
            let runtime = inspect(journal, plan, "runtime", true, false)?;
            let volumes = docker["volumes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|volume| {
                    Ok(json!({"name":volume["name"],"receipt":transaction::plan_digest(volume)?}))
                })
                .collect::<io::Result<Vec<_>>>()?;
            json!({"version":"concord-fresh-installation-v1","id":journal.state.installation_id,"planHash":journal.state.plan_hash,"sourceHash":journal.state.source_hash,"database":{"database":metadata["database"],"databaseOid":metadata["database_oid"],"systemIdentifier":metadata["system_identifier"]},"bootId":boot,"writers":docker["projectWriterIds"],"volumes":volumes,"stores":{"signed":runtime["files"]["signed"],"source":runtime["files"]["source"],"queue":docker["queueDigest"]}})
        }
        "fresh-quiescence.json" => {
            let installation = installed::read_json(
                &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
                "fresh-installation.json",
            )?;
            let epoch = candidate["transports"]["epoch"]
                .as_str()
                .filter(|value| value.len() == 36)
                .ok_or_else(|| refused("observation_transport_invalid"))?;
            let settled = candidate["transports"]["settledAt"]
                .as_str()
                .filter(|value| value.len() <= 40 && value.ends_with('Z'))
                .ok_or_else(|| refused("observation_transport_invalid"))?;
            json!({"version":"command-fresh-quiescence-v1","deployment":{"id":"concord-pilot","root":"/srv/concord-runner","legacyRuntime":null,"database":metadata["database"],"databaseOid":metadata["database_oid"],"systemIdentifier":metadata["system_identifier"],"bootId":boot},"writers":docker["inventory"],"transports":{"epoch":epoch,"settledAt":settled,"pending":[],"ownerIds":docker["projectWriterIds"]},"installation":installation})
        }
        _ => return Err(refused("observation_schema_unknown")),
    };
    let mut proposed = candidate.clone();
    if name == "live-assessment.json" {
        validate_metadata(
            &proposed["postgres"]["metadata"],
            &expected["postgres"]["metadata"],
        )?;
        proposed["postgres"]["metadata"] = expected["postgres"]["metadata"].clone();
        if let Some(writers) = proposed["writers"].as_array_mut() {
            writers.sort_by_key(|row| row["id"].as_str().unwrap_or("").to_owned());
        }
    }
    if proposed != expected {
        return Err(refused("observation_binding_changed"));
    }
    let mut expected = expected;
    if name == "live-assessment.json" {
        expected["projectCensus"] = docker["census"].clone();
    }
    Ok(expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_publication_survives_lost_stage_receipts_with_original_bytes_and_fresh_revalidation() {
        use std::io::Write;
        let nonce = std::fs::read_to_string("/proc/sys/kernel/random/uuid").unwrap();
        let path = std::env::temp_dir().join(format!("concord-retained-evidence-{}", nonce.trim()));
        std::fs::create_dir(&path).unwrap();
        let directory = crate::Directory::from_file(std::fs::File::open(&path).unwrap(), unsafe {
            libc::getuid()
        })
        .unwrap();
        let original = json!({"version":"command-cutover-assessment-v1","quiescence":{"transports":{"epoch":"11111111-1111-4111-8111-111111111111","settledAt":"2026-09-11T00:00:00Z"}},"postgresMetadata":{"database":"concord","database_oid":"1","system_identifier":"2","snapshot":"3:3:","wal_position":"0/1"}});
        let bytes = serde_json::to_vec_pretty(&original).unwrap();
        let mut file = directory.create_file("assessment.json").unwrap();
        file.write_all(&bytes).unwrap();
        file.sync_all().unwrap();
        let identity = crate::Identity::read(&file).unwrap();
        drop(file);
        let mut current = original.clone();
        current["postgresMetadata"]["snapshot"] = json!("9:9:");
        current["postgresMetadata"]["wal_position"] = json!("0/9");
        let mut checks = 0;
        for _ in 0..2 {
            let (value, retained) =
                read_revalidated(&directory, "assessment.json", &identity, |value| {
                    checks += 1;
                    compare_artifact("assessment.json", value, &current)
                })
                .unwrap();
            assert_eq!(value, original);
            assert_eq!(retained, bytes);
        }
        assert_eq!(checks, 2);
        current["postgresMetadata"]["database_oid"] = json!("foreign");
        assert!(
            read_revalidated(&directory, "assessment.json", &identity, |value| {
                compare_artifact("assessment.json", value, &current)
            })
            .is_err()
        );
        assert_eq!(std::fs::read(path.join("assessment.json")).unwrap(), bytes);
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn derived_publications_reject_substitution_and_additional_fields() {
        for name in [
            "runner-pool.json",
            "runtime-request.json",
            "activation.json",
        ] {
            let expected =
                json!({"poolId":"owned", "serviceUid":999, "path":"/srv/concord-runner"});
            compare_artifact(name, &expected, &expected).unwrap();
            for replacement in [
                json!({"poolId":"foreign", "serviceUid":999, "path":"/srv/concord-runner"}),
                json!({"poolId":"owned", "serviceUid":0, "path":"/srv/concord-runner"}),
                json!({"poolId":"owned", "serviceUid":999, "path":"/foreign"}),
                json!({"poolId":"owned", "serviceUid":999, "path":"/srv/concord-runner", "extra":true}),
            ] {
                assert!(compare_artifact(name, &replacement, &expected).is_err());
            }
        }
    }

    #[test]
    fn database_metadata_may_advance_but_cannot_change_database_authority() {
        let metadata = json!({"database":"concord", "database_oid":"1", "system_identifier":"2", "snapshot":"3:3:", "wal_position":"0/1"});
        let mut current = metadata.clone();
        current["snapshot"] = json!("4:4:");
        current["wal_position"] = json!("0/2");
        validate_metadata(&metadata, &current).unwrap();
        for key in ["database", "database_oid", "system_identifier"] {
            let mut forged = metadata.clone();
            forged[key] = json!("foreign");
            assert!(validate_metadata(&forged, &current).is_err());
        }
    }
}

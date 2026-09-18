use crate::{host_files, refused, transaction::Journal, Identity};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::io::{self, Read};

const DEPLOYMENT: &str = "/etc/concord/deployments/concord-pilot";

pub(crate) fn fixture_id(journal: &Journal<'_>) -> io::Result<String> {
    journal
        .state
        .acceptance
        .as_ref()
        .filter(|value| !value.complete)
        .map(|value| value.id.clone())
        .or_else(|| journal.state.identities.get("fixture").cloned())
        .ok_or_else(|| refused("fixture_identity_missing"))
}

fn ids(plan: &Value, field: &str) -> io::Result<(u32, u32)> {
    let value = if field == "operator" {
        &plan["host"]["operator"]
    } else {
        &plan["account"]
    };
    let number = |key| {
        value[key]
            .as_u64()
            .filter(|value| *value > 0 && *value <= u32::MAX as u64)
            .map(|value| value as u32)
            .ok_or_else(|| refused("fixture_consumer_invalid"))
    };
    Ok((number("uid")?, number("gid")?))
}

pub fn prepare(journal: &mut Journal<'_>, plan: &Value) -> io::Result<Value> {
    let id = fixture_id(journal)?;
    let key = format!("fixture:{id}:allocation");
    let mut operations = Vec::new();
    for index in 0..64 {
        operations.push(journal.identity(&format!("fixture:{id}:physical:{index}"))?);
    }
    let mut browser = serde_json::Map::new();
    for role in ["desktop", "narrow"] {
        browser.insert(
            role.into(),
            json!({
                "workspaceId":journal.identity(&format!("fixture:{id}:{role}:workspace"))?,
                "operationId":journal.identity(&format!("fixture:{id}:{role}:operation"))?
            }),
        );
    }
    let root = format!("/var/lib/concord/acceptance/{id}");
    let work = format!("{root}/work");
    let reports = format!("{root}/reports");
    // Record every operation and path before creating the fixture directories.
    let allocation = json!({"fixtureId":id,"physicalOperationIds":operations,"browser":browser,"fixtureRoot":work,"reportRoot":reports});
    if let Some(previous) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        if previous != &allocation {
            return Err(refused("fixture_allocation_changed"));
        }
    } else {
        journal.effect_verified(&key, allocation.clone())?;
    }
    for path in [
        "/var/lib/concord/acceptance".to_string(),
        root,
        format!("{DEPLOYMENT}/fixtures"),
        format!("{DEPLOYMENT}/fixtures/{id}"),
        format!("{DEPLOYMENT}/credentials"),
    ] {
        host_files::owned_directory(journal, &path, 0o755)?;
    }
    for (path, owner) in [
        (&work, ids(plan, "service")?),
        (&reports, ids(plan, "operator")?),
        (
            &format!("/var/lib/concord/acceptance/{id}/transport"),
            (1000, ids(plan, "service")?.1),
        ),
    ] {
        let file = host_files::owned_directory(journal, path, 0o700)?;
        host_files::handoff_directory(journal, path, &file, owner.0, owner.1)?;
    }
    host_files::publish_file_owned(
        journal,
        &format!("{work}/.concord-pilot-fixture.json"),
        &serde_json::to_vec(
            &json!({"fixtureId":id,"installationId":journal.state.installation_id}),
        )?,
        0o600,
        ids(plan, "service")?,
        false,
        false,
    )?;
    Ok(allocation)
}

pub fn publish(journal: &mut Journal<'_>, plan: &Value, data: &Value) -> io::Result<Value> {
    let allocation = prepare(journal, plan)?;
    let id = fixture_id(journal)?;
    let fixture = &data["fixture"];
    let prefixes = allocation["physicalOperationIds"]
        .as_array()
        .unwrap()
        .iter()
        .map(|id| {
            let id = id.as_str().unwrap();
            format!("workspaces/{id}/sessions/{id}/commands/{id}/executions/{id}/")
        })
        .collect::<Vec<_>>();
    let mut all_prefixes = prefixes.clone();
    for role in ["desktop", "narrow"] {
        all_prefixes.push(format!(
            "workspaces/{}/",
            allocation["browser"][role]["workspaceId"].as_str().unwrap()
        ));
    }
    if fixture["bucketPrefixes"] != json!(all_prefixes)
        || fixture["sharedProbeKey"]
            != format!("runtime-probes/{}", journal.state.identities["pool"])
    {
        return Err(refused("fixture_bucket_scope_changed"));
    }
    let mut operations = allocation["physicalOperationIds"]
        .as_array()
        .unwrap()
        .clone();
    operations.push(allocation["browser"]["desktop"]["operationId"].clone());
    operations.push(allocation["browser"]["narrow"]["operationId"].clone());
    if fixture["fixtureId"] != id
        || fixture["installationId"] != journal.state.installation_id
        || fixture["planHash"] != journal.state.plan_hash
        || fixture["poolId"] != journal.state.identities["pool"]
        || fixture["operations"] != Value::Array(operations)
        || fixture["scopes"]["physical"]["operationIds"] != allocation["physicalOperationIds"]
        || fixture["scopes"]["browser"] != allocation["browser"]
        || fixture["workspaces"]
            != json!([
                allocation["browser"]["desktop"]["workspaceId"],
                allocation["browser"]["narrow"]["workspaceId"]
            ])
    {
        return Err(refused("fixture_scope_changed"));
    }
    for role in ["administrator", "reviewer", "transport"] {
        let path = format!("{DEPLOYMENT}/credentials/{role}");
        if fixture["credentials"][role] != path {
            return Err(refused("fixture_credential_path_invalid"));
        }
        let password = crate::host_driver::secret_value(journal, role, plan)?;
        let value = if role == "transport" {
            json!({"token":password})
        } else {
            json!({"email":if role == "administrator" {"admin@concord.invalid"} else {"reviewer@concord.invalid"},"password":password})
        };
        host_files::publish_file_owned(
            journal,
            &path,
            &serde_json::to_vec(&value)?,
            0o600,
            ids(plan, "operator")?,
            false,
            true,
        )?;
    }
    let browser = format!("{DEPLOYMENT}/fixtures/{id}/browser.json");
    use base64::Engine;
    use hmac::Mac;
    let master = crate::host_driver::secret_value(journal, "result_secret", plan)?;
    let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(master.as_bytes())
        .map_err(|_| refused("fixture_credential_derivation_failed"))?;
    mac.update(
        format!(
            "concord-physical-fixture:{}:{id}",
            journal.state.installation_id
        )
        .as_bytes(),
    );
    let secret_key =
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    let secret_key = &secret_key[..40];
    let access_key = format!("cf{}", &id.replace('-', "")[..18]);
    let mut resources = prefixes
        .iter()
        .map(|prefix| format!("arn:aws:s3:::concord-command-results/{prefix}*"))
        .collect::<Vec<_>>();
    resources.push(format!(
        "arn:aws:s3:::concord-command-results/runtime-probes/{}",
        journal.state.identities["pool"]
    ));
    let policy = json!({"Version":"2012-10-17","Statement":[{"Sid":format!("cf{}{}",journal.state.installation_id.replace('-',""),id.replace('-',"")),"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],"Resource":resources}]});
    let policy_digest = crate::transaction::plan_digest(&policy)?;
    let storage_request = json!({"version":"concord-fixture-storage-request-v1","installationId":journal.state.installation_id,"fixtureId":id,"poolId":journal.state.identities["pool"],"endpoint":"http://minio:9000","policyName":format!("concord-fixture-{id}"),"policy":policy,"policyDigest":policy_digest,"credentials":{"accessKey":access_key,"secretKey":secret_key},"admin":{"accessKey":crate::host_driver::secret_value(journal,"minio_admin_user",plan)?,"secretKey":crate::host_driver::secret_value(journal,"minio_admin_password",plan)?}});
    let storage_path = format!("{DEPLOYMENT}/fixtures/{id}/provider.json");
    host_files::publish_file_owned(
        journal,
        &storage_path,
        &serde_json::to_vec(&storage_request)?,
        0o600,
        ids(plan, "operator")?,
        false,
        true,
    )?;
    let credentials = json!({"version":"concord-service-secrets-v1","role":"physical","uid":ids(plan,"service")?.0,"installationId":journal.state.installation_id,"values":{"S3_ENDPOINT":"http://minio:9000","S3_REGION":"us-east-1","S3_COMMAND_BUCKET":"concord-command-results","S3_ACCESS_KEY_ID":access_key,"S3_SECRET_ACCESS_KEY":secret_key}});
    host_files::publish_file_owned(
        journal,
        &format!("{DEPLOYMENT}/fixtures/{id}/physical-service.json"),
        &serde_json::to_vec(&credentials)?,
        0o600,
        ids(plan, "service")?,
        false,
        true,
    )?;
    let physical = format!("{DEPLOYMENT}/fixtures/{id}/physical.json");
    let bytes = serde_json::to_vec(fixture)?;
    host_files::publish_file_owned(
        journal,
        &browser,
        &bytes,
        0o600,
        ids(plan, "operator")?,
        false,
        false,
    )?;
    host_files::publish_file(
        journal,
        &physical,
        &bytes,
        0o640,
        ids(plan, "service")?.1,
        false,
        false,
    )?;
    journal.effect_verified(
        &format!("fixture:{id}:manifest"),
        json!({"fixture":fixture,"sha256":format!("{:x}",Sha256::digest(&bytes))}),
    )?;
    Ok(
        json!({"fixture":fixture,"fixturePath":browser,"physicalFixturePath":physical,"storage":{"requestPath":storage_path,"policyDigest":policy_digest}}),
    )
}

pub fn read_report(journal: &mut Journal<'_>, plan: &Value, data: &Value) -> io::Result<Value> {
    let id = fixture_id(journal)?;
    let name = data["name"]
        .as_str()
        .ok_or_else(|| refused("fixture_report_invalid"))?;
    let (directory, owner) = match name {
        "physical-report.json" | "physical-cleanup.json" => ("work", ids(plan, "service")?),
        "browser-report.json" => ("reports", ids(plan, "operator")?),
        _ => return Err(refused("fixture_report_invalid")),
    };
    let root = format!("/var/lib/concord/acceptance/{id}/{directory}");
    let directory = host_files::operator_directory(&root, owner.0)?;
    let mut file = match host_files::read_owned_file(&directory, name, owner) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound && data["probe"] == true => {
            return Ok(json!({"exists":false}))
        }
        Err(error) => return Err(error),
    };
    if data["probe"] == true {
        return Ok(json!({"exists":true}));
    }
    let identity = Identity::read(&file)?;
    let mut bytes = Vec::new();
    file.by_ref()
        .take(8 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err(refused("fixture_report_too_large"));
    }
    identity.verify_unchanged(&file)?;
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let key = format!("fixture:{id}:report:{name}");
    if let Some(previous) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        let expected: Identity = serde_json::from_value(previous["identity"].clone())
            .map_err(|_| refused("fixture_report_identity_invalid"))?;
        if !expected.same_object(&identity) || previous["sha256"] != hash {
            return Err(refused("fixture_report_changed"));
        }
    }
    let mut value: Value =
        serde_json::from_slice(&bytes).map_err(|_| refused("fixture_report_invalid"))?;
    journal.effect_verified(&key, json!({"identity":identity,"sha256":hash}))?;
    if name == "physical-report.json" {
        value = json!({"success":value["success"],"numTotalTests":value["numTotalTests"],"numPassedTests":value["numPassedTests"],"numFailedTests":value["numFailedTests"],"numPendingTests":value["numPendingTests"],"reportDigest":hash});
    } else if name == "browser-report.json" {
        value = json!({"stats":value["stats"],"reportDigest":hash});
    }
    Ok(json!({"value":value,"sha256":hash,"identity":identity}))
}

pub fn publish_owner(journal: &mut Journal<'_>, plan: &Value, data: &Value) -> io::Result<Value> {
    let id = fixture_id(journal)?;
    let name = format!("physical-{id}.json");
    let content = data["content"]
        .as_str()
        .ok_or_else(|| refused("fixture_owner_invalid"))?;
    let value: Value =
        serde_json::from_str(content).map_err(|_| refused("fixture_owner_invalid"))?;
    let projection = journal
        .state
        .effects
        .get("maintenance:projection")
        .and_then(|effect| effect.receipt.as_ref())
        .ok_or_else(|| refused("fixture_maintenance_missing"))?;
    if data["name"] != name
        || value["version"] != "concord-physical-owner-v1"
        || value["fixtureId"] != id
        || value["installationId"] != journal.state.installation_id
        || projection["state"]["phase"] != "physical"
        || value["owner"].is_null()
        || value["owner"] != projection["state"]["owner"]
    {
        return Err(refused("fixture_owner_changed"));
    }
    let identity = host_files::publish_file(
        journal,
        &format!("{DEPLOYMENT}/maintenance/{name}"),
        &serde_json::to_vec(&value)?,
        0o640,
        ids(plan, "service")?.1,
        false,
        false,
    )?;
    Ok(json!({"name":name,"identity":identity,"published":true}))
}

pub fn reclaim(journal: &mut Journal<'_>, plan: &Value, data: &Value) -> io::Result<Value> {
    let id = fixture_id(journal)?;
    if data["fixtureId"] != id || data["level"] != "physical" {
        return Err(refused("fixture_cleanup_scope_invalid"));
    }
    let owner = journal
        .state
        .effects
        .get("maintenance:host-owner")
        .and_then(|effect| effect.receipt.as_ref())
        .filter(|receipt| receipt["fixtureId"] == id)
        .ok_or_else(|| refused("fixture_owner_receipt_missing"))?;
    let pid = owner["host"]["pid"]
        .as_u64()
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(|| refused("fixture_owner_invalid"))?;
    let namespace = owner["owner"]["pidNamespace"]
        .as_str()
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| refused("fixture_owner_invalid"))?;
    let start = owner["owner"]["startTime"]
        .as_str()
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| refused("fixture_owner_invalid"))?;
    match crate::lifecycle::verify_process(pid, namespace, start) {
        Ok(_) => return Err(refused("fixture_owner_still_running")),
        Err(error)
            if error.kind() == io::ErrorKind::NotFound
                || error.to_string() == "maintenance_process_changed" => {}
        Err(error) => return Err(error),
    }
    let evidence = read_report(journal, plan, &json!({"name":"physical-cleanup.json"}))?;
    let cleanup = &evidence["value"];
    let allocation = journal
        .state
        .effects
        .get(&format!("fixture:{id}:allocation"))
        .and_then(|effect| effect.receipt.as_ref())
        .ok_or_else(|| refused("fixture_allocation_missing"))?;
    if cleanup["fixtureId"] != id
        || cleanup["state"] != "verified"
        || cleanup["sourceCleanup"] != "completed"
        || cleanup["workspaceCleanup"] != "completed"
        || !cleanup["operations"].as_array().is_some_and(|operations| {
            !operations.is_empty()
                && operations.iter().all(|operation| {
                    allocation["physicalOperationIds"]
                        .as_array()
                        .unwrap()
                        .contains(operation)
                })
        })
    {
        return Err(refused("fixture_cleanup_unverified"));
    }
    let owner = ids(plan, "service")?;
    let output = crate::system::run(
        "/usr/bin/node",
        &[format!(
            "/usr/local/libexec/concord-setup/{}/scripts/concord-setup/fixture-cleanup.mjs",
            journal.state.source_hash
        )],
        Some(owner),
        &std::collections::BTreeMap::new(),
        &serde_json::to_vec(
            &json!({"fixtureId":id,"installationId":journal.state.installation_id}),
        )?,
    )?;
    let result: Value =
        serde_json::from_slice(&output).map_err(|_| refused("fixture_cleanup_result_invalid"))?;
    if result["state"] != "verified" || result["fixtureId"] != id {
        return Err(refused("fixture_cleanup_result_invalid"));
    }
    journal.effect_verified(&format!("fixture:{id}:reclaimed"), result.clone())?;
    Ok(result)
}

pub fn publish_result(journal: &mut Journal<'_>, plan: &Value, data: &Value) -> io::Result<Value> {
    let id = fixture_id(journal)?;
    let name = data["name"]
        .as_str()
        .ok_or_else(|| refused("fixture_result_invalid"))?;
    let level = if name == format!("acceptance/{id}/physical.json") {
        "physical"
    } else if name == format!("acceptance/{id}/browser.json") {
        "browser"
    } else {
        return Err(refused("fixture_result_scope_invalid"));
    };
    let content = data["content"]
        .as_str()
        .ok_or_else(|| refused("fixture_result_invalid"))?;
    let result: Value =
        serde_json::from_str(content).map_err(|_| refused("fixture_result_invalid"))?;
    if result["fixtureId"] != id
        || result["installationId"] != journal.state.installation_id
        || result["sourceHash"] != journal.state.source_hash
        || result["level"] != level
        || result["version"] != "concord-retained-acceptance-v2"
    {
        return Err(refused("fixture_result_identity_changed"));
    }
    let evidence = read_report(
        journal,
        plan,
        &json!({"name":format!("{level}-report.json")}),
    )?;
    let report = &evidence["value"];
    let passed = if level == "physical" {
        if report["success"] != true
            || report["numFailedTests"] != 0
            || report["numPassedTests"] != report["numTotalTests"]
        {
            return Err(refused("fixture_report_failed"));
        }
        report["numPassedTests"].as_u64()
    } else {
        if report["stats"]["unexpected"] != 0
            || report["stats"]["flaky"] != 0
            || report["stats"]["skipped"] != 0
        {
            return Err(refused("fixture_report_failed"));
        }
        report["stats"]["expected"].as_u64()
    }
    .filter(|value| *value > 0)
    .ok_or_else(|| refused("fixture_report_failed"))?;
    if result["records"]["tests"]["passed"].as_u64() != Some(passed)
        || result["records"]["tests"]["failed"] != 0
    {
        return Err(refused("fixture_report_receipt_changed"));
    }
    if !journal
        .state
        .effects
        .get("maintenance:projection")
        .and_then(|effect| effect.receipt.as_ref())
        .is_some_and(|receipt| receipt["state"]["phase"] == "normal")
    {
        return Err(refused("fixture_restoration_pending"));
    }
    for path in [
        format!("{DEPLOYMENT}/acceptance"),
        format!("{DEPLOYMENT}/acceptance/{id}"),
    ] {
        host_files::owned_directory(journal, &path, 0o755)?;
    }
    let identity = host_files::publish_file(
        journal,
        &format!("{DEPLOYMENT}/{name}"),
        content.as_bytes(),
        0o640,
        ids(plan, "operator")?.1,
        false,
        false,
    )?;
    Ok(json!({"name":name,"identity":identity,"published":true}))
}

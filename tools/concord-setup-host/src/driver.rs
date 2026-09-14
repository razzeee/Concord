use crate::{
    host_driver, host_files, installed,
    operator::Operator,
    refused, snapshot,
    transaction::{Acceptance, Journal, Phase, STAGES},
    Directory,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read};
use std::os::unix::fs::PermissionsExt;

const JOURNAL: &str = "/var/lib/concord/install/concord-pilot";

fn decode_plan(directory: &Directory) -> io::Result<Value> {
    installed::read_json(directory, "plan.json")
}

pub(crate) fn check_helper(plan: &Value) -> io::Result<()> {
    let mut file = File::open("/proc/self/exe")?;
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    let mut total = 0;
    loop {
        let size = file.read(&mut buffer)?;
        if size == 0 {
            break;
        }
        total += size;
        if total > 33554432 {
            return Err(refused("helper_size_invalid"));
        }
        hash.update(&buffer[..size]);
    }
    if plan["source"]["helperDigest"] != format!("{:x}", hash.finalize()) {
        return Err(refused("helper_lineage_changed"));
    }
    Ok(())
}

fn publication_safe(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            (!matches!(
                key.to_ascii_lowercase().as_str(),
                "password"
                    | "passwordhash"
                    | "password_hash"
                    | "token"
                    | "secret"
                    | "authorization"
                    | "database_url"
                    | "secretaccesskey"
                    | "secret_key"
            ) || key == "secret" && value.is_boolean())
                && publication_safe(value)
        }),
        Value::Array(values) => values.iter().all(publication_safe),
        _ => true,
    }
}

fn callback(
    journal: &mut Journal<'_>,
    plan: &Value,
    stage: &str,
    kind: &str,
    data: &Value,
) -> io::Result<Value> {
    match kind {
        "early-actor" | "early-actor-retire" => {
            crate::early_actors::record(journal, plan, data, kind == "early-actor-retire")
        }
        "daemon-operation" | "daemon-operation-complete" => {
            crate::early_actors::operation(journal, plan, data, kind == "daemon-operation-complete")
        }
        "fixture-prepare"
            if ["physical_acceptance", "onboarding", "browser_acceptance"].contains(&stage) =>
        {
            crate::fixtures::prepare(journal, plan)
        }
        "fixture-publish"
            if ["physical_acceptance", "onboarding", "browser_acceptance"].contains(&stage) =>
        {
            crate::fixtures::publish(journal, plan, data)
        }
        "fixture-read" if ["physical_acceptance", "browser_acceptance"].contains(&stage) => {
            crate::fixtures::read_report(journal, plan, data)
        }
        "physical-owner" if stage == "physical_acceptance" => {
            crate::fixtures::publish_owner(journal, plan, data)
        }
        "fixture-reclaim" if stage == "physical_acceptance" => {
            crate::fixtures::reclaim(journal, plan, data)
        }
        "artifact"
            if ["physical_acceptance", "browser_acceptance"].contains(&stage)
                && data["name"]
                    .as_str()
                    .is_some_and(|name| name.starts_with("acceptance/")) =>
        {
            crate::fixtures::publish_result(journal, plan, data)
        }
        "identity" => {
            let name = data["name"]
                .as_str()
                .ok_or_else(|| refused("identity_request_invalid"))?;
            if name.is_empty()
                || name.len() > 128
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_:".contains(&byte))
            {
                return Err(refused("identity_request_invalid"));
            }
            let name = journal
                .state
                .acceptance
                .as_ref()
                .filter(|value| !value.complete)
                .map(|value| format!("acceptance:{}:{name}", value.id))
                .unwrap_or_else(|| name.into());
            Ok(json!(journal.identity(&name)?))
        }
        "effect" => {
            let key = data["key"]
                .as_str()
                .ok_or_else(|| refused("effect_request_invalid"))?;
            if key.is_empty()
                || key.len() > 256
                || key.bytes().any(|byte| byte < 32)
                || !publication_safe(&data["receipt"])
            {
                return Err(refused("effect_receipt_invalid"));
            }
            let prefix = journal
                .state
                .acceptance
                .as_ref()
                .filter(|value| !value.complete)
                .map(|value| format!("acceptance:{}", value.id))
                .unwrap_or_else(|| "operator".into());
            let key = format!("{prefix}:{stage}:{key}");
            match data["phase"].as_str() {
                Some("intent") => journal.effect_intent_recorded(&key, data["receipt"].clone())?,
                Some("verified") => journal.effect_verified(&key, data["receipt"].clone())?,
                _ => return Err(refused("effect_phase_invalid")),
            };
            Ok(
                json!({"recorded":true,"verified":data["phase"]=="verified","receipt":data["receipt"]}),
            )
        }
        "root-artifact" => host_driver::rpc(journal, plan, stage, "artifact", data),
        "artifact" | "secret" | "read-secret" | "maintenance" | "build-images"
        | "host-observation" | "provider-config" | "space" | "space-complete"
        | "replacement-begin" | "replacement-finish" => {
            host_driver::rpc(journal, plan, stage, kind, data)
        }
        _ => Err(refused("operator_request_not_allowed")),
    }
}

fn context(
    journal: &Journal<'_>,
    plan: &Value,
    mode: &str,
    verify_only: bool,
) -> io::Result<Value> {
    let mut context = host_driver::context(journal, plan)?;
    context["plan"] = plan.clone();
    context["installationId"] = json!(journal.state.installation_id);
    context["sourceHash"] = json!(journal.state.source_hash);
    context["snapshotRoot"] = json!(format!(
        "/usr/local/libexec/concord-setup/{}",
        journal.state.source_hash
    ));
    context["deploymentDir"] = json!("/etc/concord/deployments/concord-pilot");
    context["identities"] = serde_json::to_value(&journal.state.identities)?;
    context["receipts"] = Value::Object(
        journal
            .state
            .operations
            .iter()
            .filter_map(|(key, value)| value.receipt.clone().map(|value| (key.clone(), value)))
            .collect(),
    );
    for (key, operation) in &journal.state.operations {
        if let Some(receipt) = &operation.receipt {
            context["receipts"][format!("stage:{key}")] =
                json!({"phase":operation.phase,"receipt":receipt});
        }
    }
    for (key, effect) in &journal.state.effects {
        if let Some(key) = key.strip_prefix("operator:") {
            if let Some((_, name)) = key.split_once(':') {
                context["receipts"][name] = json!({"phase":effect.phase,"receipt":effect.receipt});
            }
        }
    }
    context["planHash"] = json!(journal.state.plan_hash);
    context["sequence"] = json!(journal.state.sequence);
    for (alias, key) in [
        ("poolId", "pool"),
        ("storeId", "store"),
        ("sourceStoreId", "source_store"),
        ("activationId", "activation"),
        ("fixtureId", "fixture"),
        ("filesystemUuid", "filesystem"),
    ] {
        if let Some(value) = journal.state.identities.get(key) {
            context[alias] = json!(value);
            context["identities"][alias] = json!(value);
        }
    }
    context["serviceUid"] = plan["account"]["uid"].clone();
    context["serviceGid"] = plan["account"]["gid"].clone();
    context["effects"] = serde_json::to_value(&journal.state.effects)?;
    context["mode"] = json!(mode);
    context["verifyOnly"] = json!(verify_only);
    Ok(context)
}

fn operator_stage(
    journal: &mut Journal<'_>,
    plan: &Value,
    stage: &str,
    mode: &str,
    verify_only: bool,
) -> io::Result<Value> {
    let operator: Operator = serde_json::from_value(plan["host"]["operator"].clone())
        .map_err(|_| refused("operator_plan_invalid"))?;
    let mut context = context(journal, plan, mode, verify_only)?;
    if let Some(invocation) = journal
        .state
        .acceptance
        .as_ref()
        .filter(|value| !value.complete)
    {
        context["acceptanceId"] = json!(invocation.id);
        context["fixtureId"] = json!(invocation.id);
        context["identities"]["fixture"] = json!(invocation.id);
        context["acceptanceReceipts"] = serde_json::to_value(&invocation.receipts)?;
    }
    let source_hash = journal.state.source_hash.clone();
    let raw = crate::dialogue::run(&operator, &source_hash, context, stage, |kind, data| {
        callback(journal, plan, stage, kind, data)
    })?;
    let receipt = if raw["version"] == "concord-deployment-receipt-v1" && raw["stage"] == stage {
        raw["receipt"].clone()
    } else {
        raw
    };
    if !publication_safe(&receipt)
        || receipt["ok"] == false
        || receipt["passed"] == false
        || receipt["blocked"] == true
        || ["blocked", "failed", "unavailable"].contains(&receipt["status"].as_str().unwrap_or(""))
    {
        return Err(refused("operator_stage_unverified"));
    }
    if ["physical_acceptance", "browser_acceptance"].contains(&stage)
        && (!acceptance_passed(&receipt)
            || journal
                .state
                .acceptance
                .as_ref()
                .filter(|value| !value.complete)
                .is_some_and(|value| receipt["fixtureId"] != value.id))
    {
        return Err(refused("acceptance_report_unverified"));
    }
    Ok(receipt)
}

fn acceptance_passed(receipt: &Value) -> bool {
    receipt["version"] == "concord-retained-acceptance-result-v2"
        && receipt["status"] == "passed"
        && receipt["tests"]["total"]
            .as_u64()
            .is_some_and(|total| total > 0 && receipt["tests"]["passed"].as_u64() == Some(total))
        && receipt["tests"]["failed"] == 0
        && receipt["tests"]["skipped"] == 0
        && (receipt["level"] == "physical" && receipt["restored"] == true
            || receipt["level"] == "browser"
                && receipt["normalVerified"] == true
                && receipt["reclaimed"] == true)
}

fn run(
    journal: &mut Journal<'_>,
    plan: &Value,
    mode: &str,
    install: &Directory,
    lock: &mut Option<File>,
) -> io::Result<Value> {
    let resuming_acceptance =
        mode == "resume" && journal.state.next >= 16 && journal.state.next < STAGES.len();
    for stage in STAGES {
        #[cfg(feature = "qualification-guest")]
        if crate::guest_authority::measurement_failed() {
            return Err(refused("qualification_measurement_failed"));
        }
        // Acceptance deliberately stops these services. Its restoration path
        // verifies readiness after the physical owner and cleanup are settled.
        if resuming_acceptance && ["preflight", "ready"].contains(&stage) {
            continue;
        }
        let fresh = journal.begin(stage)?;
        if ["quiesce", "activate", "preflight", "ready"].contains(&stage) {
            crate::artifacts::inspect(journal, plan, "retire-assessors", false, false)?;
        }
        if stage == "activate" {
            crate::artifacts::prerequisites(journal, plan, false)?;
        }
        if stage == "preflight" {
            crate::artifacts::prerequisites(journal, plan, true)?;
        }
        if ["infrastructure", "stores"].contains(&stage) {
            crate::space::check(
                journal,
                plan,
                "application-data",
                Some("/var/lib/concord/app-data"),
            )?;
        }
        eprintln!(
            "concord-setup stage={stage} mode={} installation={}",
            if fresh { "apply" } else { "verify" },
            journal.state.installation_id
        );
        let outcome = if [
            "revalidate",
            "packages",
            "account",
            "storage",
            "mounts",
            "configuration",
            "secrets",
        ]
        .contains(&stage)
        {
            host_driver::run(journal, plan, stage)
        } else {
            operator_stage(journal, plan, stage, mode, !fresh)
        };
        let outcome = if stage == "configuration" {
            match outcome {
                Ok(mut receipt) => {
                    let account: crate::accounts::Account =
                        serde_json::from_value(plan["account"].clone())
                            .map_err(|_| refused("account_plan_invalid"))?;
                    let started = journal.handoff(install, lock, |journal| {
                        crate::lifecycle::enable_linger_and_socket(journal, &account)
                    });
                    started.map(|manager| {
                        receipt["manager"] = manager;
                        receipt
                    })
                }
                Err(error) => Err(error),
            }
        } else {
            outcome
        };
        let receipt = match outcome {
            Ok(value) => value,
            Err(error) => {
                #[cfg(feature = "qualification-guest")]
                crate::guest_authority::event(
                    json!({"kind":"stage","id":stage,"mode":mode,"status":"failed"}),
                )?;
                if fresh {
                    if let Some(operation) = journal.state.operations.get_mut(stage) {
                        operation.phase = Phase::Blocked;
                        operation.reason = Some("operation_failed_retained".into());
                    }
                } else {
                    journal.state.effects.insert(
                        format!("verification-failure:{stage}"),
                        crate::transaction::Operation {
                            phase: Phase::Blocked,
                            receipt: None,
                            reason: Some("verification_failed_retained".into()),
                        },
                    );
                }
                journal.persist()?;
                return Err(error);
            }
        };
        #[cfg(feature = "qualification-guest")]
        crate::guest_authority::event(
            json!({"kind":"stage","id":stage,"mode":mode,"status":"passed","receipt":receipt}),
        )?;
        if ["infrastructure", "stores"].contains(&stage) {
            crate::space::complete(journal, "application-data")?;
        }
        if fresh {
            journal.finish(stage, receipt)?;
        } else if journal
            .state
            .effects
            .contains_key(&format!("verification-failure:{stage}"))
        {
            journal.effect_verified(
                &format!("verification-failure:{stage}"),
                json!({"revalidated":true}),
            )?;
        }
    }
    let ready = installed::verify(&journal.state.plan_hash, true)?;
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::complete_measurement("application-data")?;
    Ok(
        json!({"ok":ready["ok"],"installed":ready["installed"],"ready":ready["ready"],"physical_acceptance_passed":journal.state.operations.get("physical_acceptance").is_some_and(|op|op.phase==Phase::Verified),"installationId":journal.state.installation_id,"url":"http://127.0.0.1:14180","credentialFile":"/etc/concord/deployments/concord-pilot/credentials.json","retainedState":JOURNAL}),
    )
}

pub fn apply(plan: Value, approved: &str) -> io::Result<Value> {
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::validate(&plan, approved)?;
    check_helper(&plan)?;
    let source = host_driver::revalidate(&plan, approved, true)?;
    let operator: Operator = serde_json::from_value(plan["host"]["operator"].clone())
        .map_err(|_| refused("operator_plan_invalid"))?;
    let varlib = Directory::root()?.open("var")?.open("lib")?;
    let concord = varlib.create_directory("concord", 0o755)?;
    let install = concord.create_directory("install", 0o700)?;
    let _coordinator = install.lock_named("coordinator.lock", false)?;
    let mut lock = Some(install.lock()?);
    let directory = install.create_directory("concord-pilot", 0o700)?;
    let installation = std::fs::read_to_string("/proc/sys/kernel/random/uuid")?
        .trim()
        .to_string();
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?
        .trim()
        .to_string();
    let mut journal = Journal::create(&directory, &plan, approved, installation, boot)?;
    for (path, dir) in [
        ("/var/lib/concord", &concord),
        ("/var/lib/concord/install", &install),
        (JOURNAL, &directory),
    ] {
        journal.effect_verified(
            &format!("directory:{path}"),
            json!({"identity":dir.identity()?}),
        )?;
    }
    for name in [
        "filesystem",
        "pool",
        "store",
        "source_store",
        "activation",
        "fixture",
    ] {
        journal.identity(name)?;
    }
    let local = Directory::root()?.open("usr")?.open("local")?;
    match local.open("libexec") {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            host_files::owned_directory(&mut journal, "/usr/local/libexec", 0o755)?;
        }
        Err(error) => return Err(error),
    }
    host_files::owned_directory(&mut journal, "/usr/local/libexec/concord-setup", 0o755)?;
    let snapshots = host_files::root_directory("/usr/local/libexec/concord-setup")?;
    let manifest: Vec<snapshot::Entry> = serde_json::from_value(plan["source"]["manifest"].clone())
        .map_err(|_| refused("source_manifest_invalid"))?;
    journal.effect_intent("code-snapshot")?;
    snapshot::install_snapshot(
        &source,
        &snapshots,
        &manifest,
        &journal.state.source_hash,
        operator.uid,
    )?;
    let snapshot = snapshots.open(&journal.state.source_hash)?;
    let mut binary = snapshot.create_file("concord-setup-host")?;
    io::copy(&mut File::open("/proc/self/exe")?, &mut binary)?;
    binary.set_permissions(std::fs::Permissions::from_mode(0o755))?;
    binary.sync_all()?;
    snapshot.sync()?;
    journal.effect_verified("code-snapshot",json!({"sourceHash":journal.state.source_hash,"helperDigest":plan["source"]["helperDigest"],"identity":snapshot.identity()?}))?;
    journal.effect_verified(&format!("snapshot:{}",journal.state.source_hash),json!({"sourceHash":journal.state.source_hash,"snapshotRoot":format!("/usr/local/libexec/concord-setup/{}",journal.state.source_hash),"identity":snapshot.identity()?}))?;
    let locator = json!({"version":"concord-installer-location-v1","planHash":approved,"sourceHash":journal.state.source_hash,"helperDigest":plan["source"]["helperDigest"],"helper":format!("/usr/local/libexec/concord-setup/{}/concord-setup-host",journal.state.source_hash)});
    host_files::publish_file(
        &mut journal,
        "/usr/local/libexec/concord-setup/installation.json",
        &serde_json::to_vec(&locator)?,
        0o644,
        0,
        false,
        false,
    )?;
    let result = run(&mut journal, &plan, "apply", &install, &mut lock);
    drop(lock);
    if result.is_ok() {
        crate::lifecycle::arm_supervision()?;
    }
    result
}

pub fn resume(approved: &str, stop_generation: Option<u64>) -> io::Result<Value> {
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::validate_retained_request(approved)?;
    if unsafe { libc::geteuid() } != 0 {
        return Err(refused("host_privilege_required"));
    }
    let install = host_files::root_directory("/var/lib/concord/install")?;
    let _coordinator = install.lock_named("coordinator.lock", false)?;
    let mut lock = Some(install.lock()?);
    let directory = install.open("concord-pilot")?;
    let plan = decode_plan(&directory)?;
    check_helper(&plan)?;
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::begin_measurement(&plan, "application-data")?;
    let mut journal = Journal::resume(&directory, approved)?;
    let emergency = crate::emergency::status(&journal)?;
    if emergency["active"] == true {
        let generation = stop_generation
            .filter(|generation| emergency["generation"] == *generation)
            .ok_or_else(|| refused("emergency_clear_confirmation_required"))?;
        for stage in ["storage", "mounts", "configuration"] {
            host_driver::run(&mut journal, &plan, stage)?;
        }
        let account: crate::accounts::Account = serde_json::from_value(plan["account"].clone())
            .map_err(|_| refused("account_plan_invalid"))?;
        journal.handoff(&install, &mut lock, |journal| {
            crate::lifecycle::enable_linger_and_socket(journal, &account)
        })?;
        crate::artifacts::inspect(&journal, &plan, "retire-assessors", false, false)?;
        crate::replacement::reconcile(&mut journal, &plan)?;
        if installed::prestart(approved)?["localVerified"] != true {
            return Err(refused("emergency_prerequisites_unverified"));
        }
        let mut control = installed::read_json(
            &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
            "service-control.json",
        )?;
        control["recoveryStopGeneration"] = json!(generation);
        let operator: Operator = serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("operator_plan_invalid"))?;
        crate::early_actors::start_service(
            &mut journal,
            &plan,
            &operator,
            crate::operator::ServiceAction::StartInfrastructure,
            control,
        )?;
        if installed::verify_recovery(approved)?["installed"] != true {
            return Err(refused("emergency_prerequisites_unverified"));
        }
        crate::emergency::clear(&journal.state.installation_id, generation)?;
    } else if stop_generation.is_some() {
        return Err(refused("emergency_generation_changed"));
    }
    resume_physical_owner(&mut journal, &plan, &install, &mut lock)?;
    host_driver::revalidate(&plan, approved, false)?;
    let result = if journal
        .state
        .acceptance
        .as_ref()
        .is_some_and(|value| !value.complete)
    {
        run_acceptance(&mut journal, &plan)
    } else {
        run(&mut journal, &plan, "resume", &install, &mut lock)
    };
    drop(lock);
    if result.is_ok() {
        crate::lifecycle::arm_supervision()?;
    }
    result
}

pub fn acceptance(approved: &str) -> io::Result<Value> {
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::validate_retained_request(approved)?;
    if unsafe { libc::geteuid() } != 0 {
        return Err(refused("host_privilege_required"));
    }
    let install = host_files::root_directory("/var/lib/concord/install")?;
    let _coordinator = install.lock_named("coordinator.lock", false)?;
    let mut lock = Some(install.lock()?);
    let directory = install.open("concord-pilot")?;
    let plan = decode_plan(&directory)?;
    check_helper(&plan)?;
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::begin_measurement(&plan, "application-data")?;
    let mut journal = Journal::resume(&directory, approved)?;
    crate::emergency::require_open(&journal.state.installation_id)?;
    resume_physical_owner(&mut journal, &plan, &install, &mut lock)?;
    if journal.state.next != STAGES.len() {
        return Err(refused("acceptance_installation_incomplete"));
    }
    host_driver::revalidate(&plan, approved, false)?;
    let result = run_acceptance(&mut journal, &plan);
    drop(lock);
    if result.is_ok() {
        crate::lifecycle::arm_supervision()?;
    }
    result
}

fn resume_owner_gate(
    pid: u32,
    namespace: u64,
    start: u64,
    publish: impl FnOnce() -> io::Result<()>,
) -> io::Result<()> {
    crate::lifecycle::verify_process(pid, namespace, start)?;
    publish()
}

fn resume_physical_owner(
    journal: &mut Journal<'_>,
    plan: &Value,
    install: &Directory,
    lock: &mut Option<File>,
) -> io::Result<()> {
    if let Some(receipt) = journal
        .state
        .effects
        .get("maintenance:host-owner")
        .and_then(|effect| effect.receipt.as_ref())
        .cloned()
    {
        if receipt["fixtureId"] == crate::fixtures::fixture_id(journal)? {
            let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
            if receipt["owner"]["bootId"] != boot.trim() {
                return Ok(());
            }
            let pid = receipt["host"]["pid"]
                .as_u64()
                .ok_or_else(|| refused("maintenance_host_owner_missing"))?
                as u32;
            let owner = &receipt["owner"];
            let namespace = owner["pidNamespace"]
                .as_str()
                .and_then(|value| value.parse().ok())
                .ok_or_else(|| refused("maintenance_host_owner_missing"))?;
            let start = owner["startTime"]
                .as_str()
                .and_then(|value| value.parse().ok())
                .ok_or_else(|| refused("maintenance_host_owner_missing"))?;
            match crate::lifecycle::verify_process(pid, namespace, start) {
                Ok(_) => {
                    let command = std::fs::read(format!("/proc/{pid}/cmdline"))?;
                    if command.split(|byte| *byte == 0).nth(1)
                        == Some(b"scripts/concord-setup/physical-entrypoint.mjs".as_slice())
                    {
                        resume_owner_gate(pid, namespace, start, || {
                            crate::maintenance::publish(
                                journal,
                                plan,
                                &json!({"state":receipt["projection"],"fixtureId":receipt["fixtureId"],"host":receipt["host"]}),
                            )?;
                            let content = crate::transaction::canonical_owner_publication(
                                &journal.state.installation_id,
                                receipt["fixtureId"]
                                    .as_str()
                                    .ok_or_else(|| refused("maintenance_fixture_missing"))?,
                                owner,
                            )?;
                            crate::fixtures::publish_owner(
                                journal,
                                plan,
                                &json!({"name":format!("physical-{}.json",receipt["fixtureId"].as_str().unwrap()),"content":content}),
                            )?;
                            Ok(())
                        })?;
                    }
                    journal.handoff(install, lock, |_| {
                        let deadline =
                            std::time::Instant::now() + std::time::Duration::from_secs(900);
                        loop {
                            match crate::lifecycle::verify_process(pid, namespace, start) {
                                Ok(_) if std::time::Instant::now() < deadline => {
                                    std::thread::sleep(std::time::Duration::from_millis(100))
                                }
                                Ok(_) => break Err(refused("retained_physical_owner_running")),
                                Err(error)
                                    if error.kind() == io::ErrorKind::NotFound
                                        || error.to_string() == "maintenance_process_changed" =>
                                {
                                    break Ok(())
                                }
                                Err(error) => break Err(error),
                            }
                        }
                    })?;
                }
                Err(error)
                    if error.kind() == io::ErrorKind::NotFound
                        || error.to_string() == "maintenance_process_changed" => {}
                Err(error) => return Err(error),
            }
        }
    }
    Ok(())
}

fn run_acceptance(journal: &mut Journal<'_>, plan: &Value) -> io::Result<Value> {
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::begin_measurement(plan, "application-data")?;
    if !journal
        .state
        .acceptance
        .as_ref()
        .is_some_and(|value| !value.complete)
    {
        let key = format!("acceptance-invocation:{}", journal.state.sequence);
        let id = journal.identity(&key)?;
        journal.state.acceptance = Some(Acceptance {
            id,
            next: 0,
            complete: false,
            receipts: Default::default(),
        });
        journal.persist()?;
    }
    for (index, stage) in ["physical_acceptance", "onboarding", "browser_acceptance"]
        .iter()
        .enumerate()
    {
        if journal.state.acceptance.as_ref().unwrap().next > index {
            continue;
        }
        let receipt = operator_stage(journal, plan, stage, "acceptance", false)?;
        #[cfg(feature = "qualification-guest")]
        crate::guest_authority::event(
            json!({"kind":"stage","id":stage,"mode":"acceptance","status":"passed","receipt":receipt}),
        )?;
        let invocation = journal.state.acceptance.as_mut().unwrap();
        invocation.receipts.insert((*stage).into(), receipt);
        invocation.next = index + 1;
        journal.persist()?;
    }
    journal.state.acceptance.as_mut().unwrap().complete = true;
    journal.persist()?;
    #[cfg(feature = "qualification-guest")]
    crate::guest_authority::complete_measurement("application-data")?;
    Ok(
        json!({"ok":true,"installed":true,"physical_acceptance_passed":true,"acceptanceId":journal.state.acceptance.as_ref().unwrap().id}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn acceptance_requires_the_executed_report_and_completed_restoration() {
        let mut receipt = json!({"version":"concord-retained-acceptance-result-v2","status":"passed","level":"physical","tests":{"total":15,"passed":15,"failed":0,"skipped":0},"restored":true});
        assert!(acceptance_passed(&receipt));
        receipt["restored"] = json!(false);
        assert!(!acceptance_passed(&receipt));
        assert!(!acceptance_passed(&json!({"passed":true})));
    }

    #[test]
    fn recovery_releases_the_recorded_live_process_and_rejects_a_changed_start_time() {
        use std::os::unix::fs::MetadataExt;
        let path = std::env::temp_dir().join(format!("concord-owner-gate-{}", std::process::id()));
        std::fs::create_dir(&path).unwrap();
        let gate = path.join("gate");
        let mut child = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "while ! test -e \"$1\"; do sleep 0.01; done",
                "concord-test",
            ])
            .arg(&gate)
            .spawn()
            .unwrap();
        let pid = child.id();
        let namespace = std::fs::metadata(format!("/proc/{pid}/ns/pid"))
            .unwrap()
            .ino();
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
        let start: u64 = stat[stat.rfind(')').unwrap() + 2..]
            .split_whitespace()
            .nth(19)
            .unwrap()
            .parse()
            .unwrap();
        let changed = resume_owner_gate(pid, namespace, start + 1, || {
            panic!("foreign process received a gate")
        });
        assert!(changed.is_err());
        assert!(child.try_wait().unwrap().is_none());
        resume_owner_gate(pid, namespace, start, || {
            std::fs::write(&gate, b"published by resumed coordinator")
        })
        .unwrap();
        assert!(child.wait().unwrap().success());
        assert!(resume_owner_gate(pid, namespace, start, || panic!(
            "dead process received a gate"
        ))
        .is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
}

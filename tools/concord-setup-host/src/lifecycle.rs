use crate::{
    accounts, host_files, installed, operator, refused, storage, transaction::Journal, Identity,
};
use serde_json::{json, Value};
use sha2::Digest;
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;

const INSTALLATION_UNIT: &str = "concord-pilot.service";
const SELINUX_RULES: &[&str] = &[
    "/etc/concord",
    "/etc/concord/deployments/concord-pilot",
    "/srv/concord-runner",
    "/srv/concord-runner/command-sources",
    "/srv/concord-workspaces",
    "/var/lib/concord/source-store",
    "/var/lib/concord/app-data",
    "/var/lib/concord/acceptance",
    "/var/lib/concord/provider-tools",
    "/var/lib/concord/install/concord-pilot/canary",
];

fn fixed_unit(action: &str) -> io::Result<(&'static str, &'static str)> {
    match action {
        "guard" => Ok(("concord-pilot-guard.service", "is-active")),
        "loop" => Ok(("concord-pilot-loop.service", "start")),
        "fixtures" => Ok(("concord-pilot-fixtures.service", "start")),
        "socket" => Ok(("concord-pilot-socket.service", "is-active")),
        "monitor" => Ok(("concord-pilot-monitor.service", "is-active")),
        "start" => Ok((INSTALLATION_UNIT, "start")),
        "stop" => Ok((INSTALLATION_UNIT, "stop")),
        "fail-stop" => Ok((INSTALLATION_UNIT, "stop")),
        _ => Err(refused("systemd_action_invalid")),
    }
}

fn retained(action: &str) -> io::Result<Value> {
    // Loss of a mount/socket must stop writers even while an installer owns
    // the transaction lock. This path only reads atomically published state.
    if action == "stop" {
        return stop_recorded(false);
    }
    if action == "fail-stop" {
        let property = |name: &str| {
            crate::system::run(
                "/usr/bin/systemctl",
                &[
                    "show".into(),
                    "shutdown.target".into(),
                    format!("--property={name}"),
                    "--value".into(),
                ],
                None,
                &BTreeMap::new(),
                &[],
            )
        };
        let shutdown = property("ActiveState").is_ok_and(|value| {
            matches!(
                String::from_utf8_lossy(&value).trim(),
                "active" | "activating"
            )
        }) || property("Job").is_ok_and(|value| {
            String::from_utf8_lossy(&value)
                .trim()
                .parse::<u64>()
                .is_ok_and(|job| job > 0)
        });
        return stop_recorded(!shutdown);
    }
    let install = host_files::root_directory("/var/lib/concord/install")?;
    let lock = install.lock_named("transaction.lock", true)?;
    let journal_directory = host_files::root_directory("/var/lib/concord/install/concord-pilot")?;
    let plan = installed::read_json(&journal_directory, "plan.json")?;
    crate::driver::check_helper(&plan)?;
    let hash = crate::transaction::plan_digest(&plan)?;
    let mut journal = crate::transaction::Journal::resume(&journal_directory, &hash)?;
    let account: crate::accounts::Account = serde_json::from_value(plan["account"].clone())
        .map_err(|_| refused("account_plan_invalid"))?;
    account.validate()?;
    if action == "monitor" {
        drop(lock);
        return monitor_mounts(&account);
    }
    if action == "guard" {
        crate::emergency::require_open(&journal.state.installation_id)?;
        let socket = format!("/run/user/{}/podman/podman.sock", account.uid);
        let socket_identity = host_files::socket_identity(&socket, account.uid)?;
        let result = installed::prestart(&hash)?;
        if result["localVerified"] != true {
            return Err(refused("startup_prerequisites_incomplete"));
        }
        return Ok(
            json!({"version":"concord-lifecycle-v1","action":action,"socket":socket_identity,"result":result}),
        );
    }
    if action == "loop" {
        let parent = host_files::root_directory("/var/lib/concord")?;
        let mountpoint = host_files::open_directory("/srv/concord-workspaces", 0)?;
        let mut bytes = Vec::new();
        journal_directory
            .read_file("storage-transaction.json", false)?
            .take(1_048_577)
            .read_to_end(&mut bytes)?;
        let mut state: storage::StorageState =
            serde_json::from_slice(&bytes).map_err(|_| refused("storage_transaction_invalid"))?;
        if state.journal.plan_hash != hash
            || journal.state.identities.get("filesystem") != Some(&state.journal.filesystem_uuid)
        {
            return Err(refused("storage_transaction_changed"));
        }
        state.reattach(&parent, &journal_directory, &mountpoint)?;
        return Ok(json!({"version":"concord-lifecycle-v1","action":action,"storage":state}));
    }
    if action == "fixtures" {
        restore_fixtures(&mut journal, &account)?;
        let canary = host_files::root_directory("/var/lib/concord/install/concord-pilot/canary")?;
        let readiness = canary.open("readiness-probe")?;
        let top = host_files::read_canary_file(&readiness, "top")?;
        let visible = host_files::open_directory_child_path(
            "/srv/concord-runner/command-sources",
            account.uid,
            "readiness-probe",
        )?;
        let visible_top = host_files::read_canary_file_at(&visible, "top")?;
        let nested = canary.open("nested")?;
        let visible_nested = host_files::open_directory_child(&visible, "nested")?;
        let child = host_files::read_canary_file(&nested, "child")?;
        let visible_child = host_files::read_canary_file_at(&visible_nested, "child")?;
        if !Identity::read(&top)?.same_object(&Identity::read(&visible_top)?)
            || !Identity::read(&child)?.same_object(&Identity::read(&visible_child)?)
        {
            return Err(refused("canary_mount_identity_changed"));
        }
        return Ok(
            json!({"version":"concord-lifecycle-v1","action":action,"canary":Identity::read(&visible_top)?,"verified":"local-fixture-bindings"}),
        );
    }
    if action == "socket" {
        let socket = format!("/run/user/{}/podman/podman.sock", account.uid);
        let socket_identity = host_files::label_socket(&socket, account.uid)?;
        return Ok(
            json!({"version":"concord-lifecycle-v1","action":action,"socket":socket_identity}),
        );
    }
    if action != "start" {
        return Err(refused("systemd_action_invalid"));
    }
    crate::emergency::require_open(&journal.state.installation_id)?;
    let control = installed::read_json(
        &host_files::root_directory("/etc/concord/deployments/concord-pilot")?,
        "service-control.json",
    )?;
    let original_operator: operator::Operator =
        serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("operator_plan_invalid"))?;
    boot_sequence(|step| match step {
        #[cfg(feature = "qualification-guest")]
        BootStep::Sampling => {
            crate::boot_measurement::before_start(
                &plan,
                &control["containers"]
                    .as_array()
                    .ok_or_else(|| refused("boot_actor_control_missing"))?
                    .iter()
                    .map(|c| c["id"].as_str().unwrap_or("").to_string())
                    .collect::<Vec<_>>(),
            )?;
            Ok(json!({"samplerReady":true}))
        }
        BootStep::Local => {
            if installed::prestart(&hash)?["localVerified"] != true {
                return Err(refused("startup_prerequisites_incomplete"));
            }
            Ok(json!({"localVerified":true}))
        }
        BootStep::Infrastructure => crate::early_actors::start_service(
            &mut journal,
            &plan,
            &original_operator,
            operator::ServiceAction::StartInfrastructure,
            control.clone(),
        ),
        BootStep::Database => {
            if installed::verify(&hash, false)?["installed"] != true {
                return Err(refused("startup_database_unverified"));
            }
            Ok(json!({"databaseVerified":true}))
        }
        BootStep::Writers => {
            let state = installed::read_json(
                &host_files::root_directory("/etc/concord/deployments/concord-pilot/maintenance")?,
                "state.json",
            )?;
            if state["phase"] != "normal" || !state["owner"].is_null() {
                return Err(refused("startup_maintenance_active"));
            }
            crate::maintenance::publish(&mut journal, &plan, &json!({"state":state}))?;
            let runner = crate::early_actors::start_service(
                &mut journal,
                &plan,
                &original_operator,
                operator::ServiceAction::StartRunner,
                control.clone(),
            )?;
            let application = crate::early_actors::start_service(
                &mut journal,
                &plan,
                &original_operator,
                operator::ServiceAction::StartApplication,
                control.clone(),
            )?;
            Ok(json!({"runner":runner,"application":application}))
        }
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BootStep {
    #[cfg(feature = "qualification-guest")]
    Sampling,
    Local,
    Infrastructure,
    Database,
    Writers,
}
fn boot_sequence(mut run: impl FnMut(BootStep) -> io::Result<Value>) -> io::Result<Value> {
    #[cfg(feature = "qualification-guest")]
    run(BootStep::Sampling)?;
    for step in [
        BootStep::Local,
        BootStep::Infrastructure,
        BootStep::Database,
    ] {
        run(step)?;
    }
    run(BootStep::Writers)
}

pub(crate) fn stop_recorded(emergency: bool) -> io::Result<Value> {
    let directory = host_files::root_directory("/var/lib/concord/install/concord-pilot")?;
    let plan = installed::read_json(&directory, "plan.json")?;
    crate::driver::check_helper(&plan)?;
    let hash = crate::transaction::plan_digest(&plan)?;
    let scope = installed::read_json(
        &host_files::root_directory(crate::emergency::ROOT)?,
        "scope.json",
    )?;
    let installation = scope["installationId"]
        .as_str()
        .ok_or_else(|| refused("emergency_scope_changed"))?;
    with_stop_snapshot(
        &directory,
        &hash,
        || {
            if emergency {
                crate::emergency::raise(installation)?;
            }
            Ok(())
        },
        |journal| {
            if journal.state.installation_id != installation {
                return Err(refused("stop_installation_changed"));
            }
            let mut control = crate::early_actors::stop_control(journal, &plan)?;
            if control["installationId"] != journal.state.installation_id
                || control["sourceHash"] != journal.state.source_hash
                || control["endpoint"] != plan["deployment"]["docker"]["endpoint"]
                || control["daemonId"] != plan["deployment"]["docker"]["id"]
            {
                return Err(refused("stop_manifest_changed"));
            }
            control["actors"] = json!(stop_actors(journal, &plan));
            if control["containers"]
                .as_array()
                .is_some_and(|r| r.is_empty())
                && control["actors"].as_array().is_some_and(|r| !r.is_empty())
            {
                control["containers"] = control["actors"].clone();
                control["actors"] = json!([]);
            }
            let original_operator: operator::Operator =
                serde_json::from_value(plan["host"]["operator"].clone())
                    .map_err(|_| refused("operator_plan_invalid"))?;
            let stopped = if control["containers"]
                .as_array()
                .is_some_and(|rows| rows.is_empty())
            {
                json!({"ok":true,"stopped":[],"missing":[],"changed":[],"failed":[]})
            } else {
                operator::service_task(
                    &original_operator,
                    &journal.state.source_hash,
                    operator::ServiceAction::Stop,
                    control,
                )?
            };
            let acknowledgement = crate::early_actors::stop_acknowledgement(
                stopped,
                crate::early_actors::unsettled(journal),
            );
            #[cfg(feature = "qualification-guest")]
            crate::boot_measurement::stop_receipt(journal, &plan, &acknowledgement)?;
            Ok(acknowledgement)
        },
    )
}

fn stop_actors(journal: &Journal<'_>, plan: &Value) -> Vec<Value> {
    let mut actors = Vec::new();
    for receipt in journal
        .state
        .effects
        .values()
        .filter_map(|effect| effect.receipt.as_ref())
    {
        if !["acceptance-launch", "fixture-storage-launch"]
            .iter()
            .any(|kind| receipt["kind"] == *kind)
            || !matches!(
                receipt["state"]["phase"].as_str(),
                Some("created" | "running")
            )
        {
            continue;
        }
        let state = &receipt["state"];
        let role = if receipt["level"] == "physical" {
            &plan["account"]
        } else {
            &plan["host"]["operator"]
        };
        actors.push(json!({"id":state["identity"]["id"],"image":state["intent"]["image"],"user":format!("{}:{}",role["uid"],role["gid"]),"configurationHash":state["identity"]["configurationHash"],"fixtureId":receipt["fixtureId"]}));
    }
    actors
}

pub(crate) fn with_stop_snapshot<T>(
    directory: &crate::Directory,
    hash: &str,
    gate: impl FnOnce() -> io::Result<()>,
    stop: impl FnOnce(&Journal<'_>) -> io::Result<T>,
) -> io::Result<T> {
    // No actor snapshot may survive across publication of the stop gate.
    gate()?;
    let journal = Journal::resume(directory, hash)?;
    stop(&journal)
}

fn restore_fixtures(journal: &mut Journal<'_>, account: &accounts::Account) -> io::Result<()> {
    let receipt = journal
        .state
        .operations
        .get("mounts")
        .and_then(|operation| operation.receipt.as_ref())
        .ok_or_else(|| refused("mount_receipt_missing"))?;
    let source_store_identity: Identity =
        serde_json::from_value(receipt["sourceStoreIdentity"].clone())
            .map_err(|_| refused("mount_receipt_invalid"))?;
    let source_target_base: Identity = serde_json::from_value(receipt["sourceTargetBase"].clone())
        .map_err(|_| refused("mount_receipt_invalid"))?;
    let source_store = host_files::open_directory("/var/lib/concord/source-store", account.uid)?;
    if !source_store_identity.same_object(&Identity::read(&source_store)?) {
        return Err(refused("source_store_identity_changed"));
    }
    let mut source_target =
        host_files::open_directory("/srv/concord-runner/command-sources", account.uid)?;
    let target_identity = Identity::read(&source_target)?;
    if !target_identity.same_object(&Identity::read(&source_store)?) {
        if !source_target_base.same_object(&target_identity) {
            return Err(refused("source_mount_target_changed"));
        }
        host_files::bind_directory_files(&source_store, &source_target)?;
        source_target =
            host_files::open_directory("/srv/concord-runner/command-sources", account.uid)?;
        if !source_target_identity(&source_store, &source_target)? {
            return Err(refused("source_mount_identity_changed"));
        }
    }

    for (component, target) in [
        ("readiness-probe", "readiness-probe"),
        ("nested", "readiness-probe/nested"),
    ] {
        let canary_child = host_files::open_directory_child_path(
            "/var/lib/concord/install/concord-pilot/canary",
            0,
            component,
        )?;
        let target_child = host_files::open_relative_directory(&source_target, target)?;
        let expected = Identity::read(&canary_child)?;
        let actual = Identity::read(&target_child)?;
        if !actual.same_object(&expected) {
            let source_child = if component == "nested" {
                host_files::open_directory(
                    "/var/lib/concord/install/concord-pilot/canary/readiness-probe/nested",
                    0,
                )?
            } else {
                host_files::open_directory_child(&source_store, component)?
            };
            if !actual.same_object(&Identity::read(&source_child)?) {
                return Err(refused("fixture_mount_target_changed"));
            }
            host_files::bind_directory_files(&canary_child, &target_child)?;
        }
        let visible = host_files::open_relative_directory(&source_target, target)?;
        if !Identity::read(&visible)?.same_object(&expected) {
            return Err(refused("canary_mount_identity_changed"));
        }
    }
    Ok(())
}

fn source_target_identity(source: &File, target: &File) -> io::Result<bool> {
    Ok(Identity::read(source)?.same_object(&Identity::read(target)?))
}

fn monitor_mounts(account: &accounts::Account) -> io::Result<Value> {
    use std::os::linux::net::SocketAddrExt;
    use std::os::unix::net::{SocketAddr, UnixDatagram};
    let paths = [
        "/srv/concord-workspaces",
        "/srv/concord-runner/command-sources",
        "/srv/concord-runner/command-sources/readiness-probe",
        "/srv/concord-runner/command-sources/readiness-probe/nested",
    ];
    let mut observed = Vec::new();
    for path in paths {
        let file = host_files::open_directory(path, account.uid)?;
        observed.push((path, Identity::read(&file)?, file));
    }
    let notify = std::env::var("NOTIFY_SOCKET")
        .map_err(|_| refused("mount_monitor_notification_missing"))?;
    let address = if let Some(name) = notify.strip_prefix('@') {
        SocketAddr::from_abstract_name(name.as_bytes())?
    } else {
        SocketAddr::from_pathname(notify)?
    };
    let names = paths
        .iter()
        .map(|path| escaped_mount_unit(path))
        .collect::<io::Result<Vec<_>>>()?
        .join(" ");
    UnixDatagram::unbound()?.send_to_addr(
        format!("READY=1\nSTATUS=Watching {names}").as_bytes(),
        &address,
    )?;
    let socket_path = format!("/run/user/{}/podman/podman.sock", account.uid);
    let mut socket: Option<Identity> = None;
    loop {
        for (path, identity, _) in &observed {
            let current = host_files::open_directory(path, account.uid)?;
            identity.verify(&current)?;
        }
        match host_files::socket_identity(&socket_path, account.uid) {
            Ok(current) => {
                if socket.as_ref().is_some_and(|previous| {
                    !previous.same_object(&current) || previous.mount_id != current.mount_id
                }) {
                    return Err(refused("monitored_socket_changed"));
                }
                socket = Some(current);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound && socket.is_none() => {}
            Err(error) => return Err(error),
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

/// Execute one of the five native lifecycle gates. No caller-provided unit,
/// verb, environment, or command text reaches systemd.
pub fn unit(action: &str) -> io::Result<Value> {
    fixed_unit(action)?;
    retained(action)
}

pub(crate) fn arm_supervision() -> io::Result<()> {
    crate::system::run(
        "/usr/bin/systemctl",
        &["start".into(), INSTALLATION_UNIT.into()],
        None,
        &BTreeMap::new(),
        &[],
    )?;
    Ok(())
}

fn source_hash(journal: &Journal<'_>) -> io::Result<String> {
    if journal.state.source_hash.len() != 64
        || !journal
            .state
            .source_hash
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(refused("source_hash_invalid"));
    }
    Ok(journal.state.source_hash.clone())
}

fn escaped_mount_unit(path: &str) -> io::Result<String> {
    if !path.starts_with('/') || path.ends_with('/') || path.contains("//") {
        return Err(refused("mount_path_invalid"));
    }
    let mut escaped = String::new();
    for (index, component) in path.split('/').skip(1).enumerate() {
        if component == "." || component == ".." || component.is_empty() {
            return Err(refused("mount_path_invalid"));
        }
        if index != 0 {
            escaped.push('-');
        }
        for byte in component.bytes() {
            if byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'.' {
                escaped.push(byte as char);
            } else {
                escaped.push_str(&format!("\\x{byte:02x}"));
            }
        }
    }
    Ok(format!("{escaped}.mount"))
}

fn native_unit_command(source_hash: &str, action: &str) -> String {
    format!("/usr/local/libexec/concord-setup/{source_hash}/concord-setup-host --unit {action}")
}

fn systemd_units(journal: &Journal<'_>, service_uid: u32) -> io::Result<BTreeMap<String, Vec<u8>>> {
    if service_uid == 0 {
        return Err(refused("service_identity_invalid"));
    }
    let hash = source_hash(journal)?;
    let mounts = "concord-pilot-monitor.service";
    let loop_unit = format!(
        "[Unit]\nDescription=Concord pilot workspace loop\n\n[Service]\nType=oneshot\nExecStart={}\nRemainAfterExit=yes\n",
        native_unit_command(&hash, "loop")
    );
    let guard_unit = format!(
        "[Unit]\nDescription=Concord pilot startup guard\nRequires={mounts} concord-pilot-socket.service\nAfter={mounts} concord-pilot-socket.service\nBindsTo={mounts} concord-pilot-socket.service\n\n[Service]\nType=oneshot\nExecStart={}\nRemainAfterExit=yes\n",
        native_unit_command(&hash, "guard")
    );
    let fixtures_unit = format!(
        "[Unit]\nDescription=Concord pilot fixture mounts\nRequires=concord-pilot-loop.service\nAfter=concord-pilot-loop.service\nBindsTo=concord-pilot-loop.service\n\n[Service]\nType=oneshot\nExecStart={}\nRemainAfterExit=yes\n",
        native_unit_command(&hash, "fixtures")
    );
    let socket_unit = format!(
        "[Unit]\nDescription=Concord pilot rootless Podman socket gate\nRequires=user@{service_uid}.service {mounts}\nAfter=user@{service_uid}.service {mounts}\nBindsTo=user@{service_uid}.service {mounts}\n\n[Service]\nType=oneshot\nExecStart={}\nRemainAfterExit=yes\n",
        native_unit_command(&hash, "socket")
    );
    let start_unit = format!(
        "[Unit]\nDescription=Concord pilot guarded application\nRequires=concord-pilot-guard.service concord-pilot-fixtures.service concord-pilot-socket.service user@{service_uid}.service {mounts}\nAfter=concord-pilot-guard.service concord-pilot-fixtures.service concord-pilot-socket.service user@{service_uid}.service {mounts}\nBindsTo=concord-pilot-loop.service concord-pilot-socket.service user@{service_uid}.service {mounts}\n\n[Service]\nType=oneshot\nExecStart={}\nExecStop={}\nRemainAfterExit=yes\n\n[Install]\nWantedBy=multi-user.target\n",
        native_unit_command(&hash, "start"),
        native_unit_command(&hash, "stop")
    );
    #[cfg(feature = "qualification-guest")]
    let start_unit=start_unit.replace("[Unit]\n","[Unit]\nRequires=concord-qualification-boot-sampler.service\nAfter=docker.service concord-qualification-boot-sampler.service\nBindsTo=concord-qualification-boot-sampler.service\n");
    let units=BTreeMap::from([
        ("concord-pilot-monitor.service".into(), format!("[Unit]\nDescription=Concord native mount and socket identity monitor\nRequires=concord-pilot-loop.service concord-pilot-fixtures.service\nAfter=concord-pilot-loop.service concord-pilot-fixtures.service\nBindsTo=concord-pilot-loop.service concord-pilot-fixtures.service\n\n[Service]\nType=notify\nNotifyAccess=main\nExecStart={}\nExecStopPost={}\n",native_unit_command(&hash,"monitor"),native_unit_command(&hash,"fail-stop")).into_bytes()),
        ("concord-pilot-loop.service".into(), loop_unit.into_bytes()),
        (
            "concord-pilot-guard.service".into(),
            guard_unit.into_bytes(),
        ),
        (
            "concord-pilot-fixtures.service".into(),
            fixtures_unit.into_bytes(),
        ),
        ("concord-pilot-socket.service".into(), socket_unit.into_bytes()),
        ("concord-pilot.service".into(), start_unit.into_bytes()),
        (
            format!("user@{service_uid}.service.d/concord-pilot.conf"),
            format!(
                "[Unit]\nRequires={mounts}\nAfter={mounts}\nBindsTo={mounts}\n\n[Service]\nDelegate=yes\nEnvironment=HOME=/var/lib/concord/runner-home\nEnvironment=XDG_RUNTIME_DIR=/run/user/{service_uid}\nEnvironment=CONTAINERS_CONF=/etc/concord/podman-containers.conf\n"
            )
            .into_bytes(),
        ),
    ]);
    #[cfg(feature = "qualification-guest")]
    let units = {
        let mut units = units;
        units.insert(crate::boot_measurement::UNIT.into(),format!("[Unit]\nDescription=Independent Concord qualification boot sampler\nAfter=local-fs.target\nBefore=docker.service concord-pilot.service\n\n[Service]\nType=notify\nNotifyAccess=main\nExecStart=/usr/local/libexec/concord-setup/{hash}/concord-setup-host --qualification-boot-sampler\nTimeoutStopSec=240\nUMask=0077\n\n[Install]\nWantedBy=multi-user.target\n").into_bytes());
        units
    };
    Ok(units)
}

/// Publish the immutable unit templates. The unit contents are compiled here,
/// not accepted as an artifact from the operator or application checkout.
pub(crate) fn publish_units(journal: &mut Journal<'_>, service_uid: u32) -> io::Result<Value> {
    let units = systemd_units(journal, service_uid)?;
    host_files::owned_directory(
        journal,
        &format!("/etc/systemd/system/user@{service_uid}.service.d"),
        0o755,
    )?;
    let mut published = Vec::new();
    for (name, content) in units {
        let path = format!("/etc/systemd/system/{name}");
        let identity = host_files::publish_file(journal, &path, &content, 0o644, 0, false, false)?;
        published.push(json!({"name":name,"identity":identity}));
    }
    Ok(json!({"version":"concord-systemd-publication-v1","units":published}))
}

pub(crate) fn enable_linger_and_socket(
    journal: &Journal<'_>,
    account: &accounts::Account,
) -> io::Result<Value> {
    account.validate()?;
    let environment = BTreeMap::new();
    accounts::with_verified_user(account, &journal.state.installation_id, || {
        crate::system::run(
            "/usr/bin/systemctl",
            &["daemon-reload".into()],
            None,
            &environment,
            &[],
        )?;
        crate::system::run(
            "/usr/bin/systemctl",
            &["enable".into(), INSTALLATION_UNIT.into()],
            None,
            &environment,
            &[],
        )?;
        crate::system::run(
            "/usr/bin/loginctl",
            &["enable-linger".into(), account.name.clone()],
            None,
            &environment,
            &[],
        )?;
        crate::system::run(
            "/usr/bin/systemctl",
            &["start".into(), format!("user@{}.service", account.uid)],
            None,
            &environment,
            &[],
        )?;
        crate::system::run(
            "/usr/bin/systemctl",
            &[
                "--user".into(),
                format!("--machine={}@.host", account.uid),
                "enable".into(),
                "--now".into(),
                "podman.socket".into(),
            ],
            None,
            &environment,
            &[],
        )
    })?;
    let socket = format!("/run/user/{}/podman/podman.sock", account.uid);
    let identity = host_files::label_socket(&socket, account.uid)?;
    Ok(
        json!({"version":"concord-user-manager-v1","uid":account.uid,"linger":true,"socket":identity}),
    )
}

pub fn selinux_policy_digest() -> io::Result<String> {
    Ok(format!(
        "{:x}",
        sha2::Sha256::digest(serde_json::to_vec(
            &json!({"roots":SELINUX_RULES,"controller":include_str!("../../../scripts/concord-setup/concord-runner.cil")})
        )?)
    ))
}

pub(crate) fn validate_selinux_recipe(plan: &Value) -> io::Result<()> {
    let expected = plan["qualification"]["selinuxPolicyDigest"]
        .as_str()
        .ok_or_else(|| refused("selinux_recipe_missing"))?;
    let actual = selinux_policy_digest()?;
    if expected != actual {
        return Err(refused("selinux_recipe_changed"));
    }
    Ok(())
}

pub(crate) fn publish_selinux(journal: &mut Journal<'_>, plan: &Value) -> io::Result<Value> {
    validate_selinux_recipe(plan)?;
    let policy = include_str!("../../../scripts/concord-setup/concord-runner.cil");
    host_files::publish_file(
        journal,
        "/etc/concord/concord-runner.cil",
        policy.as_bytes(),
        0o644,
        0,
        false,
        false,
    )?;
    let modules = crate::system::run(
        "/usr/sbin/semodule",
        &["-l".into()],
        None,
        &BTreeMap::new(),
        &[],
    )?;
    let exists = String::from_utf8_lossy(&modules).lines().any(|line| {
        line.split_whitespace()
            .any(|field| field == "concord-runner")
    });
    if exists && !journal.state.effects.contains_key("selinux:module") {
        return Err(refused("selinux_module_unowned"));
    }
    journal.effect_intent("selinux:module")?;
    crate::system::run(
        "/usr/sbin/semodule",
        &["-i".into(), "/etc/concord/concord-runner.cil".into()],
        None,
        &BTreeMap::new(),
        &[],
    )?;
    journal.effect_verified(
        "selinux:module",
        json!({"name":"concord-runner","digest":selinux_policy_digest()?}),
    )?;
    for path in SELINUX_RULES {
        let (key, field) = match *path {
            "/srv/concord-workspaces" => ("mount:workspace:visible".into(), "identity"),
            "/srv/concord-runner/command-sources" => ("mount:source-store".into(), "target"),
            _ => (format!("directory:{path}"), "identity"),
        };
        let effect = journal
            .state
            .effects
            .get(&key)
            .and_then(|effect| effect.receipt.as_ref())
            .ok_or_else(|| refused("selinux_path_unowned"))?;
        let identity: Identity = serde_json::from_value(effect[field].clone())
            .map_err(|_| refused("selinux_identity_invalid"))?;
        let actual = host_files::open_directory(path, identity.uid)?;
        if !identity.same_object(&Identity::read(&actual)?) {
            return Err(refused("selinux_path_changed"));
        }
        host_files::verify_owned_label(&actual)?;
    }
    let receipt = json!({"version":"concord-selinux-publication-v1","digest":selinux_policy_digest()?,"paths":SELINUX_RULES});
    journal.effect_verified("selinux:rules", receipt.clone())?;
    Ok(receipt)
}

/// Create the canary tree before any service-owned handoff or mount is made.
pub(crate) fn create_canary(journal: &mut Journal<'_>) -> io::Result<Value> {
    host_files::owned_directory(
        journal,
        "/var/lib/concord/install/concord-pilot/canary",
        0o755,
    )?;
    host_files::owned_directory(
        journal,
        "/var/lib/concord/install/concord-pilot/canary/readiness-probe",
        0o755,
    )?;
    host_files::owned_directory(
        journal,
        "/var/lib/concord/install/concord-pilot/canary/nested",
        0o755,
    )?;
    host_files::owned_directory(
        journal,
        "/var/lib/concord/install/concord-pilot/canary/readiness-probe/nested",
        0o755,
    )?;
    let top = host_files::publish_file_owned(
        journal,
        "/var/lib/concord/install/concord-pilot/canary/readiness-probe/top",
        b"concord-readonly-probe-v1\n",
        0o666,
        (0, 0),
        false,
        false,
    )?;
    let child = host_files::publish_file_owned(
        journal,
        "/var/lib/concord/install/concord-pilot/canary/nested/child",
        b"concord-readonly-probe-v1\n",
        0o666,
        (0, 0),
        false,
        false,
    )?;
    Ok(
        json!({"version":"concord-canary-v1","readiness":"readiness-probe","nested":"nested","bytes":"concord-readonly-probe-v1\n","mode":438,"top":top,"child":child}),
    )
}

/// Verify a PID and its namespace/start-time tuple before publishing a
/// physical-maintenance owner. Kernel procfs observations are read-only.
pub(crate) fn verify_process(pid: u32, namespace: u64, start_time: u64) -> io::Result<Value> {
    if pid < 2 || namespace == 0 || start_time == 0 {
        return Err(refused("maintenance_process_invalid"));
    }
    let process = format!("/proc/{pid}");
    let actual_namespace = std::fs::metadata(format!("{process}/ns/pid"))?;
    let actual_start = process_start_time(pid)?;
    if actual_namespace.ino() != namespace || actual_start != start_time {
        return Err(refused("maintenance_process_changed"));
    }
    Ok(json!({"pid":pid,"pidNamespace":namespace,"startTime":start_time}))
}

fn process_start_time(pid: u32) -> io::Result<u64> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/stat"))?;
    let close = text
        .rfind(')')
        .ok_or_else(|| refused("process_stat_invalid"))?;
    let field = text[close + 2..]
        .split_whitespace()
        .nth(19)
        .ok_or_else(|| refused("process_stat_invalid"))?;
    field.parse().map_err(|_| refused("process_stat_invalid"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stop_snapshot_follows_the_gate_and_captures_both_publication_windows() {
        use std::io::Write;
        use std::sync::mpsc;
        use std::time::Duration;

        let nonce = std::fs::read_to_string("/proc/sys/kernel/random/uuid").unwrap();
        let path = std::env::temp_dir().join(format!("concord-stop-snapshot-{}", nonce.trim()));
        std::fs::create_dir(&path).unwrap();
        let directory =
            crate::Directory::from_file(File::open(&path).unwrap(), unsafe { libc::getuid() })
                .unwrap();
        let gate = directory.create_directory("emergency", 0o755).unwrap();
        let installation = "11111111-1111-4111-8111-111111111111";
        let mut scope = gate.create_file("scope.json").unwrap();
        scope
            .write_all(
                &serde_json::to_vec(
                    &json!({"version":"concord-emergency-v1","installationId":installation}),
                )
                .unwrap(),
            )
            .unwrap();
        scope.sync_all().unwrap();
        drop(scope);
        let plan = crate::transaction::tests::fixture_plan();
        let hash = crate::transaction::plan_digest(&plan).unwrap();
        let mut journal = Journal::create(
            &directory,
            &plan,
            &hash,
            installation.into(),
            "22222222-2222-4222-8222-222222222222".into(),
        )
        .unwrap();
        let _transaction = directory.lock_named("transaction.lock", false).unwrap();
        let receipt = |id: &str, phase: &str| json!({"kind":"acceptance-launch","level":"physical","fixtureId":installation,"state":{"phase":phase,"identity":{"id":id,"configurationHash":"bound"},"intent":{"image":"pinned"}}});
        let mut actor = None;
        std::thread::scope(|threads| {
            let (identity_read, identity_seen) = mpsc::channel();
            let (allow_raise, raise_allowed) = mpsc::channel();
            let (raised, gate_seen) = mpsc::channel();
            let (allow_snapshot, snapshot_allowed) = mpsc::channel();
            let stop_directory = &directory;
            let stop_gate = &gate;
            let stop_hash = &hash;
            let stop_plan = &plan;
            let worker = threads.spawn(move || {
                // The initial read is installation identity only, not actors.
                let identity = installed::read_json(stop_gate, "scope.json").unwrap()
                    ["installationId"]
                    .as_str()
                    .unwrap()
                    .to_owned();
                identity_read.send(()).unwrap();
                with_stop_snapshot(
                    stop_directory,
                    stop_hash,
                    || {
                        raise_allowed.recv_timeout(Duration::from_secs(5)).unwrap();
                        crate::emergency::raise_at(stop_gate, &identity)?;
                        raised.send(()).unwrap();
                        snapshot_allowed
                            .recv_timeout(Duration::from_secs(5))
                            .unwrap();
                        Ok(())
                    },
                    |fresh| {
                        assert_eq!(fresh.state.installation_id, identity);
                        Ok(stop_actors(fresh, stop_plan))
                    },
                )
                .unwrap()
            });
            identity_seen.recv_timeout(Duration::from_secs(5)).unwrap();
            journal
                .effect_verified("pre-gate-actor", receipt("pre-gate", "created"))
                .unwrap();
            crate::emergency::require_open_at(&gate, installation).unwrap();
            actor = Some(
                std::process::Command::new("/bin/sleep")
                    .arg("30")
                    .spawn()
                    .unwrap(),
            );
            journal
                .effect_verified("pre-gate-actor", receipt("pre-gate", "running"))
                .unwrap();
            crate::emergency::require_open_at(&gate, installation).unwrap(); // startup postcheck
            allow_raise.send(()).unwrap();
            gate_seen.recv_timeout(Duration::from_secs(5)).unwrap();
            journal
                .effect_verified("post-gate-actor", receipt("post-gate", "created"))
                .unwrap();
            assert!(crate::emergency::require_open_at(&gate, installation).is_err());
            let before = std::fs::read(path.join("state.json")).unwrap();
            allow_snapshot.send(()).unwrap();
            let actors = worker.join().unwrap();
            let mut ids = actors
                .iter()
                .map(|value| value["id"].as_str().unwrap())
                .collect::<Vec<_>>();
            ids.sort();
            assert_eq!(ids, ["post-gate", "pre-gate"]);
            assert_eq!(
                std::fs::read(path.join("state.json")).unwrap(),
                before,
                "the stop path must not write the transaction journal"
            );
            assert!(directory.lock_named("transaction.lock", false).is_err());
        });
        let mut actor = actor.unwrap();
        actor.kill().unwrap();
        actor.wait().unwrap();
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn boot_checks_the_database_only_after_infrastructure_and_never_starts_writers_on_failure() {
        let mut calls = Vec::new();
        let result = boot_sequence(|step| {
            calls.push(step);
            if step == BootStep::Database {
                return Err(refused("database_identity_changed"));
            }
            Ok(json!({}))
        });
        assert!(result.is_err());
        assert_eq!(
            calls,
            [
                #[cfg(feature = "qualification-guest")]
                BootStep::Sampling,
                BootStep::Local,
                BootStep::Infrastructure,
                BootStep::Database
            ]
        );
        calls.clear();
        boot_sequence(|step| {
            calls.push(step);
            Ok(json!({}))
        })
        .unwrap();
        assert_eq!(
            calls,
            [
                #[cfg(feature = "qualification-guest")]
                BootStep::Sampling,
                BootStep::Local,
                BootStep::Infrastructure,
                BootStep::Database,
                BootStep::Writers
            ]
        );
    }

    #[test]
    fn mount_units_escape_path_hyphens_without_path_fallbacks() {
        assert_eq!(
            escaped_mount_unit("/srv/concord-runner/command-sources").unwrap(),
            r"srv-concord\x2drunner-command\x2dsources.mount"
        );
        assert!(escaped_mount_unit("/srv/../etc").is_err());
        assert!(escaped_mount_unit("relative/path").is_err());
    }
    #[cfg(feature = "qualification-guest")]
    #[test]
    fn boot_sampler_failure_prevents_all_application_start_steps() {
        let mut calls = Vec::new();
        let result = boot_sequence(|step| {
            calls.push(step);
            Err(refused("boot_sampler_not_ready"))
        });
        assert!(result.is_err());
        assert_eq!(calls, [BootStep::Sampling]);
    }

    #[test]
    fn unit_commands_are_bound_to_the_immutable_source_snapshot() {
        let command = native_unit_command(&"a".repeat(64), "start");
        assert_eq!(
            command,
            format!(
                "/usr/local/libexec/concord-setup/{}/concord-setup-host --unit start",
                "a".repeat(64)
            )
        );
        assert!(!command.contains("--source-hash"));
    }
}

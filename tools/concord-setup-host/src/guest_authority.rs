//! Compiled only into the separately prepared guest helper. The production
//! binary contains no qualification exception, environment switch or RPC.
use crate::{refused, transaction::plan_digest};
use serde::Deserialize;
use serde_json::json;
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::io::{self, Read};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::Duration;

const FIRMWARE: &str = "/sys/firmware/qemu_fw_cfg/by_name/opt/concord/launch/raw";
const AUTHORITY: &str = "/var/lib/concord-qualification/authority.json";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Authority {
    version: String,
    launch_hash: String,
    plan_hash: String,
    source_hash: String,
    machine_id: String,
}

fn read(path: &str, protected: bool) -> io::Result<Value> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    let stat = file.metadata()?;
    if !stat.is_file()
        || stat.uid() != 0
        || protected && (stat.nlink() != 1 || stat.mode() & 0o077 != 0)
    {
        return Err(refused("qualification_authority_untrusted"));
    }
    let mut data = Vec::new();
    file.take(1048577).read_to_end(&mut data)?;
    if data.len() > 1048576 {
        return Err(refused("qualification_authority_unbounded"));
    }
    serde_json::from_slice(&data).map_err(|_| refused("qualification_authority_invalid"))
}

pub fn context() -> io::Result<Value> {
    if unsafe { libc::geteuid() } != 0 {
        return Err(refused("qualification_guest_root_required"));
    }
    let dmi = std::fs::read_to_string("/sys/class/dmi/id/product_name")?;
    if !dmi.contains("QEMU") && !dmi.contains("Standard PC") {
        return Err(refused("qualification_guest_required"));
    }
    let firmware = read(FIRMWARE, false)?;
    if firmware["version"] != "concord-qualification-launch-v1"
        || firmware["definition"]["network"] != "none"
        || firmware["definition"]["diskFormat"] != "raw"
    {
        return Err(refused("qualification_firmware_invalid"));
    }
    let serial = std::fs::read_to_string("/sys/class/block/vda/serial")?;
    if firmware["runId"].as_str() != Some(serial.trim()) {
        return Err(refused("qualification_disk_binding_changed"));
    }
    let mounts = std::fs::read_to_string("/proc/self/mountinfo")?;
    let root = mounts
        .lines()
        .find(|line| line.split_whitespace().nth(4) == Some("/"))
        .ok_or_else(|| refused("qualification_root_unknown"))?;
    if !root.split_once(" - ").is_some_and(|(_, tail)| {
        tail.split_whitespace().nth(1).is_some_and(|s| {
            s.starts_with("/dev/vda") && s[8..].bytes().all(|b| b.is_ascii_digit())
        })
    }) {
        return Err(refused("qualification_root_not_owned_disk"));
    }
    Ok(firmware)
}

pub fn validate(plan: &Value, hash: &str) -> io::Result<()> {
    let firmware = context()?;
    let a: Authority = serde_json::from_value(read(AUTHORITY, true)?)
        .map_err(|_| refused("qualification_authority_invalid"))?;
    validate_binding(plan, hash, &firmware, &a)?;
    if std::fs::read_to_string("/etc/machine-id")?.trim() != a.machine_id {
        return Err(refused("qualification_machine_changed"));
    }
    Ok(())
}

fn validate_binding(plan: &Value, hash: &str, firmware: &Value, a: &Authority) -> io::Result<()> {
    let build_manifest = Value::Array(
        plan["source"]["manifest"]
            .as_array()
            .ok_or_else(|| refused("qualification_source_invalid"))?
            .iter()
            .filter(|e| e["path"] != "scripts/concord-setup/qualified-fedora.json")
            .cloned()
            .collect(),
    );
    if a.version != "concord-qualification-authority-v1"
        || a.launch_hash != plan_digest(firmware)?
        || a.plan_hash != hash
        || hash != plan_digest(plan)?
        || a.source_hash != plan_digest(&build_manifest)?
        || firmware["sourceHash"] != a.source_hash
        || firmware["helperDigest"] != plan["source"]["helperDigest"]
        || firmware["inputs"]["images"] != plan["qualification"]["images"]
        || firmware["inputs"]["writeBudgets"] != plan["qualification"]["writeBudgets"]
        || plan["host"]["machineId"] != a.machine_id
        || plan["qualification"]["evidence"] != Value::Null
        || plan["packages"].as_array().is_none_or(|p| !p.is_empty())
        || plan["qualification"]["release"] != "44"
        || plan["qualification"]["architecture"] != "x64"
    {
        return Err(refused("qualification_execution_not_approved"));
    }
    crate::space::validate(plan)?;
    Ok(())
}

pub fn require_retained() -> io::Result<()> {
    context()?;
    let a: Authority = serde_json::from_value(read(AUTHORITY, true)?)
        .map_err(|_| refused("qualification_authority_invalid"))?;
    let plan: Value = serde_json::from_reader(File::open(
        "/var/lib/concord/install/concord-pilot/plan.json",
    )?)?;
    crate::driver::check_helper(&plan)?;
    validate(&plan, &a.plan_hash)
}

pub fn validate_retained_request(hash: &str) -> io::Result<()> {
    let plan: Value = serde_json::from_reader(File::open(
        "/var/lib/concord/install/concord-pilot/plan.json",
    )?)?;
    crate::driver::check_helper(&plan)?;
    validate(&plan, hash)
}

pub fn operator_work(mode: &str) -> io::Result<Value> {
    require_retained()?;
    let plan: Value = serde_json::from_reader(File::open(
        "/var/lib/concord/install/concord-pilot/plan.json",
    )?)?;
    let previous = match mode {
        "create" => Value::Null,
        "verify" => read("/var/lib/concord-qualification/work-before.json", true)?,
        _ => return Err(refused("qualification_work_invalid")),
    };
    let operator: crate::operator::Operator =
        serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("qualification_operator_invalid"))?;
    let source = plan_digest(&plan["source"]["manifest"])?;
    begin_measurement(&plan, "application-data")?;
    let output=crate::system::run_operator("/usr/bin/node",&[format!("/usr/local/libexec/concord-setup/{source}/scripts/concord-setup/qualification-work-entry.mjs")],&operator,&BTreeMap::new(),&serde_json::to_vec(&json!({"runId":context()?["runId"],"previous":previous}))?)?;
    complete_measurement("application-data")?;
    serde_json::from_slice(&output).map_err(|_| refused("qualification_work_result_invalid"))
}

pub fn maybe_interrupt(state: &Value) -> io::Result<()> {
    if state["phase"] != "physical" {
        return Ok(());
    }
    let request = match read("/var/lib/concord-qualification/interrupt-once.json", true) {
        Ok(value) => value,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let invocation = read(
        "/var/lib/concord-qualification/current-invocation.json",
        true,
    )?;
    if request["invocationId"] != invocation["id"] {
        return Err(refused("qualification_interruption_binding"));
    }
    let observed = json!({"invocationId":invocation["id"],"phase":"physical","state":state});
    complete_measurement("application-data")?;
    event(json!({"kind":"interruption","observation":observed}))?;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open("/var/lib/concord-qualification/interruption-observed.json")?;
    file.write_all(&serde_json::to_vec(&observed)?)?;
    file.sync_all()?;
    std::fs::remove_file("/var/lib/concord-qualification/interrupt-once.json")?;
    Err(refused("qualification_interrupted_retained"))
}

pub fn probe(kind: &str) -> io::Result<Value> {
    require_retained()?;
    let plan: Value = serde_json::from_reader(File::open(
        "/var/lib/concord/install/concord-pilot/plan.json",
    )?)?;
    let uid = plan["account"]["uid"]
        .as_u64()
        .ok_or_else(|| refused("qualification_account_missing"))? as u32;
    let gid = plan["account"]["gid"]
        .as_u64()
        .ok_or_else(|| refused("qualification_account_missing"))? as u32;
    let mut environment = BTreeMap::new();
    let before = consumer_containers(&plan)?;
    if kind == "boot" {
        let units = vec![
            "concord-pilot.service".to_string(),
            "concord-pilot-loop.service".to_string(),
            "concord-pilot-fixtures.service".to_string(),
            "concord-pilot-guard.service".to_string(),
            "concord-pilot-socket.service".to_string(),
            "concord-pilot-monitor.service".to_string(),
            format!("user@{uid}.service"),
        ];
        let mut states = Vec::new();
        for unit in &units {
            let value = crate::system::run(
                "/usr/bin/systemctl",
                &[
                    "show".into(),
                    "--property=ActiveState".into(),
                    "--value".into(),
                    unit.clone(),
                ],
                None,
                &environment,
                &[],
            )?;
            states.push(String::from_utf8_lossy(&value).trim().to_string());
        }
        if states.iter().any(|s| s != "active")
            || before.as_array().unwrap().iter().any(|c| {
                c["State"]["Running"] != true || c["State"]["Pid"].as_u64().is_none_or(|p| p == 0)
            })
        {
            return Err(refused("qualification_boot_services_not_ready"));
        }
        let mounts = std::fs::read_to_string("/proc/self/mountinfo")?
            .lines()
            .filter(|line| {
                line.split_whitespace()
                    .nth(4)
                    .is_some_and(|p| p.starts_with("/srv/concord"))
            })
            .map(str::to_string)
            .collect::<Vec<_>>();
        if mounts.is_empty() {
            return Err(refused("qualification_boot_mounts_missing"));
        }
        return Ok(
            json!({"kind":"boot","verified":true,"units":units,"states":states,"containers":before,"mounts":mounts}),
        );
    }
    let units = match kind {
        "mount-loss" => {
            crate::system::run(
                "/usr/bin/systemctl",
                &["stop".into(), r"srv-concord\x2dworkspaces.mount".into()],
                None,
                &environment,
                &[],
            )?;
            vec![
                "concord-pilot.service".to_string(),
                "concord-pilot-socket.service".to_string(),
                format!("user@{uid}.service"),
            ]
        }
        "socket-loss" => {
            environment.insert("XDG_RUNTIME_DIR".into(), format!("/run/user/{uid}"));
            environment.insert(
                "DBUS_SESSION_BUS_ADDRESS".into(),
                format!("unix:path=/run/user/{uid}/bus"),
            );
            crate::system::run(
                "/usr/bin/systemctl",
                &[
                    "--user".into(),
                    "stop".into(),
                    "podman.socket".into(),
                    "podman.service".into(),
                ],
                Some((uid, gid)),
                &environment,
                &[],
            )?;
            environment.clear();
            vec![
                "concord-pilot.service".to_string(),
                "concord-pilot-socket.service".to_string(),
            ]
        }
        _ => return Err(refused("qualification_probe_invalid")),
    };
    for _ in 0..60 {
        let mut states = Vec::new();
        for unit in &units {
            let state = crate::system::run(
                "/usr/bin/systemctl",
                &[
                    "show".into(),
                    "--property=ActiveState".into(),
                    "--value".into(),
                    unit.clone(),
                ],
                None,
                &environment,
                &[],
            )?;
            states.push(String::from_utf8_lossy(&state).trim().to_string());
        }
        if states.iter().any(|s| s == "failed") {
            event(json!({"kind":"loss-failure","probe":kind,"units":units,"states":states}))?;
            return Err(refused("qualification_stop_unit_failed"));
        }
        let after = consumer_containers(&plan)?;
        if validate_stopped_consumers(&states, &before, &after).is_ok() {
            return Ok(
                json!({"kind":kind,"stopped":units,"states":states,"containers":after,"before":before,"verified":true}),
            );
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    Err(refused("qualification_cross_manager_stop_failed"))
}

fn consumer_containers(plan: &Value) -> io::Result<Value> {
    let operator: crate::operator::Operator =
        serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("qualification_operator_invalid"))?;
    let endpoint = plan["host"]["docker"]["endpoint"]
        .as_str()
        .ok_or_else(|| refused("qualification_docker_unknown"))?;
    let output = crate::system::run_operator(
        "/usr/bin/docker",
        &[
            "--host".into(),
            endpoint.into(),
            "ps".into(),
            "-a".into(),
            "--no-trunc".into(),
            "--filter".into(),
            "label=com.docker.compose.project=concord-pilot".into(),
            "--format".into(),
            "{{.ID}}".into(),
        ],
        &operator,
        &BTreeMap::new(),
        &[],
    )?;
    let ids = String::from_utf8_lossy(&output)
        .lines()
        .map(str::to_string)
        .collect::<Vec<_>>();
    if ids.is_empty()
        || ids.len() > 128
        || ids
            .iter()
            .any(|id| id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err(refused("qualification_consumers_unknown"));
    }
    let mut args = vec!["--host".into(), endpoint.into(), "inspect".into()];
    args.extend(ids);
    let rows: Value = serde_json::from_slice(&crate::system::run_operator(
        "/usr/bin/docker",
        &args,
        &operator,
        &BTreeMap::new(),
        &[],
    )?)
    .map_err(|_| refused("qualification_consumers_invalid"))?;
    let rows = rows
        .as_array()
        .ok_or_else(|| refused("qualification_consumers_invalid"))?;
    let roles = ["api", "worker", "runner", "web", "command-transport"];
    let consumers = rows
        .iter()
        .filter(|r| {
            roles
                .iter()
                .any(|role| r["Config"]["Labels"]["com.docker.compose.service"] == *role)
        })
        .cloned()
        .collect::<Vec<_>>();
    if roles.iter().any(|role| {
        !consumers
            .iter()
            .any(|r| r["Config"]["Labels"]["com.docker.compose.service"] == *role)
    }) {
        return Err(refused("qualification_consumers_missing"));
    }
    Ok(json!(consumers.iter().map(|r| json!({"Id":r["Id"],"Image":r["Image"],"service":r["Config"]["Labels"]["com.docker.compose.service"],"configurationHash":plan_digest(&json!({"config":r["Config"],"hostConfig":r["HostConfig"],"mounts":r["Mounts"]})).unwrap(),"State":{"Running":r["State"]["Running"],"Pid":r["State"]["Pid"],"Status":r["State"]["Status"],"ExitCode":r["State"]["ExitCode"],"FinishedAt":r["State"]["FinishedAt"]}})).collect::<Vec<_>>() ))
}

fn validate_stopped_consumers(states: &[String], before: &Value, after: &Value) -> io::Result<()> {
    let (Some(before), Some(after)) = (before.as_array(), after.as_array()) else {
        return Err(refused("qualification_consumers_invalid"));
    };
    if states.is_empty()
        || states.iter().any(|s| s != "inactive")
        || before.is_empty()
        || before.len() != after.len()
        || before.iter().any(|b| {
            after
                .iter()
                .filter(|a| {
                    a["Id"] == b["Id"]
                        && a["Image"] == b["Image"]
                        && a["configurationHash"] == b["configurationHash"]
                })
                .count()
                != 1
        })
        || after
            .iter()
            .any(|a| a["State"]["Running"] != false || a["State"]["Pid"] != 0)
    {
        return Err(refused("qualification_consumers_not_stopped"));
    }
    Ok(())
}

pub fn event(value: Value) -> io::Result<()> {
    let firmware = context()?;
    let authority: Authority = serde_json::from_value(read(AUTHORITY, true)?)
        .map_err(|_| refused("qualification_authority_invalid"))?;
    let invocation = read(
        "/var/lib/concord-qualification/current-invocation.json",
        true,
    )?;
    let row = json!({"version":"concord-qualification-event-v1","launchHash":plan_digest(&firmware)?,"planHash":authority.plan_hash,"sourceHash":authority.source_hash,"bootId":std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?.trim(),"invocationId":invocation["id"],"atNs":monotonic_ns(),"event":value});
    let mut bytes = serde_json::to_vec(&row)?;
    if bytes.len() > 1048576 {
        return Err(refused("qualification_event_unbounded"));
    }
    bytes.push(b'\n');
    let mut file = OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open("/var/lib/concord-qualification/events.jsonl")?;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let s = file.metadata()?;
    if s.uid() != 0
        || s.nlink() != 1
        || s.mode() & 0o077 != 0
        || s.len() + bytes.len() as u64 > 16777216
    {
        return Err(refused("qualification_event_storage_invalid"));
    }
    file.write_all(&bytes)?;
    file.sync_all()?;
    Ok(())
}

struct Measurement {
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<io::Result<Value>>,
}
static MEASUREMENTS: OnceLock<Mutex<BTreeMap<String, Measurement>>> = OnceLock::new();
static MEASUREMENT_FAILED: AtomicBool = AtomicBool::new(false);
pub fn measurement_failed() -> bool {
    MEASUREMENT_FAILED.load(Ordering::Acquire)
}
pub fn monotonic_ns() -> String {
    let mut time = libc::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut time) };
    (time.tv_sec as u128 * 1_000_000_000 + time.tv_nsec as u128).to_string()
}
fn sample_checked(
    mut minimum: u64,
    ceiling: u64,
    margin: u64,
    mut observe: impl FnMut() -> io::Result<u64>,
    mut stopped: impl FnMut() -> bool,
    mut abort: impl FnMut(),
) -> io::Result<(u64, u64)> {
    let original = minimum;
    let mut samples = 0;
    loop {
        let current = match observe() {
            Ok(value) => value,
            Err(error) => {
                abort();
                return Err(error);
            }
        };
        minimum = minimum.min(current);
        samples += 1;
        if (original - minimum)
            .checked_add(margin)
            .is_none_or(|n| n > ceiling)
        {
            abort();
            return Err(refused("qualification_measurement_budget_exceeded"));
        }
        if stopped() {
            return Ok((minimum, samples));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
fn abort_writers() {
    if !MEASUREMENT_FAILED.swap(true, Ordering::AcqRel) {
        let _ = event(
            json!({"kind":"measurement-failed","reason":"measurement_error_or_budget_exceeded"}),
        );
        let _ = (|| -> io::Result<()> {
            let directory = crate::host_files::root_directory(crate::emergency::ROOT)?;
            let scope = crate::installed::read_json(&directory, "scope.json")?;
            let installation = scope["installationId"]
                .as_str()
                .ok_or_else(|| refused("measurement_stop_scope_missing"))?;
            crate::emergency::raise(installation)?;
            Ok(())
        })();
    }
}

pub fn stop_writers() -> io::Result<Value> {
    crate::lifecycle::stop_recorded(true)
}

// Called after execute() has unwound and its owned command groups have been
// killed/reaped. Never turn a requested stop or a cancelled client into proof
// that an opaque daemon write completed.
pub fn finish_abort() -> io::Result<()> {
    let mut child = std::process::Command::new("/proc/self/exe")
        .arg("--qualification-stop-writers")
        .env_clear()
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()?;
    let stdout = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(1048577).read_to_end(&mut bytes).map(|_| bytes)
    });
    let deadline = std::time::Instant::now() + Duration::from_secs(180);
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if std::time::Instant::now() >= deadline {
            child.kill()?;
            let _ = child.wait();
            return Err(refused("qualification_stop_timeout"));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let bytes = reader
        .join()
        .map_err(|_| refused("qualification_stop_reader_failed"))??;
    if !status.success() || bytes.len() > 1048576 {
        return Err(refused("qualification_stop_failed"));
    }
    let result: Value =
        serde_json::from_slice(&bytes).map_err(|_| refused("qualification_stop_result_invalid"))?;
    event(json!({"kind":"failure-stop","result":result}))?;
    if result["ok"] != true || result["boundedFailure"] != true {
        return Err(refused("qualification_writer_stop_unverified"));
    }
    Ok(())
}

pub fn begin_measurement(plan: &Value, key: &str) -> io::Result<()> {
    let result = begin_measurement_inner(plan, key);
    if result.is_err() && context().is_ok() {
        abort_writers();
    }
    result
}

fn begin_measurement_inner(plan: &Value, key: &str) -> io::Result<()> {
    if measurement_failed() {
        return Err(refused("qualification_measurement_failed"));
    }
    if key == "application-data"
        && MEASUREMENTS
            .get_or_init(|| Mutex::new(BTreeMap::new()))
            .lock()
            .map_err(|_| refused("qualification_measurement_lock"))?
            .contains_key(key)
    {
        return Ok(());
    }
    let role = plan["qualification"]["writeBudgets"][key]["role"]
        .as_str()
        .ok_or_else(|| refused("qualification_measurement_role"))?
        .to_string();
    let path = if role == "build" {
        &plan["account"]["home"]
    } else {
        &plan["host"]["docker"]["root"]
    };
    // Use the planner's fixed storage roles; filesystem() ascends to the nearest
    // existing ancestor before the dedicated account/store has been created.
    let path = path
        .as_str()
        .ok_or_else(|| refused("qualification_measurement_path"))?
        .to_string();
    let initial = crate::inspection::filesystem(&path)?;
    if initial["filesystem"] != plan["host"]["filesystems"][&role]["filesystem"] {
        return Err(refused("qualification_measurement_filesystem"));
    }
    let current_available = initial["available"]
        .as_u64()
        .ok_or_else(|| refused("qualification_measurement_unknown"))?;
    let baseline_path = format!(
        "/var/lib/concord-qualification/baseline-{}.json",
        plan_digest(&json!(key))?
    );
    let plan_hash = plan_digest(plan)?;
    let baseline = if key != "application-data" {
        current_available
    } else {
        match read(&baseline_path, true) {
            Ok(saved) => {
                if saved["planHash"] != plan_hash || saved["filesystem"] != initial["filesystem"] {
                    return Err(refused("qualification_measurement_baseline_changed"));
                }
                let previous = saved["available"]
                    .as_u64()
                    .ok_or_else(|| refused("qualification_measurement_baseline_invalid"))?;
                if current_available > previous {
                    let temporary = format!("{baseline_path}.{}", std::process::id());
                    let mut file = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .mode(0o600)
                        .open(&temporary)?;
                    file.write_all(&serde_json::to_vec(&json!({"planHash":plan_hash,"filesystem":initial["filesystem"],"available":current_available}))?)?;
                    file.sync_all()?;
                    std::fs::rename(temporary, &baseline_path)?;
                }
                current_available.max(previous)
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&baseline_path)?;
                file.write_all(&serde_json::to_vec(&json!({"planHash":plan_hash,"filesystem":initial["filesystem"],"available":current_available}))?)?;
                file.sync_all()?;
                current_available
            }
            Err(e) => return Err(e),
        }
    };
    let stop = Arc::new(AtomicBool::new(false));
    let stopped = stop.clone();
    let ceiling = plan["qualification"]["writeBudgets"][key]["bytes"]
        .as_u64()
        .ok_or_else(|| refused("qualification_measurement_budget"))?;
    let margin = context()?["inputs"]["marginBytes"]
        .as_u64()
        .ok_or_else(|| refused("qualification_measurement_margin"))?;
    let invocation = read(
        "/var/lib/concord-qualification/current-invocation.json",
        true,
    )?;
    let started_ns = monotonic_ns();
    let thread = std::thread::spawn(move || {
        let (minimum, samples) = sample_checked(
            baseline,
            ceiling,
            margin,
            || {
                let current = crate::inspection::filesystem(&path)?;
                if current["filesystem"] != initial["filesystem"] {
                    return Err(refused("qualification_measurement_filesystem_changed"));
                }
                current["available"]
                    .as_u64()
                    .ok_or_else(|| refused("qualification_measurement_unknown"))
            },
            || stopped.load(Ordering::Acquire),
            abort_writers,
        )?;
        Ok(
            json!({"role":role,"filesystem":initial["filesystem"],"baselineAvailable":baseline,"minimumAvailable":minimum,"peakBytes":baseline-minimum,"samples":samples,"intervalMs":50,"method":"sampled-filesystem-available","startedNs":started_ns,"endedNs":monotonic_ns(),"invocationId":invocation["id"]}),
        )
    });
    let mut measurements = MEASUREMENTS
        .get_or_init(|| Mutex::new(BTreeMap::new()))
        .lock()
        .map_err(|_| refused("qualification_measurement_lock"))?;
    if measurements.contains_key(key) {
        stop.store(true, Ordering::Release);
        let _ = thread.join();
        return Err(refused("qualification_measurement_overlap"));
    }
    measurements.insert(key.into(), Measurement { stop, thread });
    Ok(())
}

pub fn complete_measurement(key: &str) -> io::Result<()> {
    if measurement_failed() {
        return Err(refused("qualification_measurement_failed"));
    }
    let measurement = MEASUREMENTS
        .get_or_init(|| Mutex::new(BTreeMap::new()))
        .lock()
        .map_err(|_| refused("qualification_measurement_lock"))?
        .remove(key);
    // A resumed, already verified write has no new invocation or measurement.
    if let Some(m) = measurement {
        m.stop.store(true, Ordering::Release);
        let value = m
            .thread
            .join()
            .map_err(|_| refused("qualification_measurement_thread"))??;
        event(json!({"kind":"measurement","step":key,"measurement":value}))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn measurement_aborts_at_margin_crossing_and_on_read_failure() {
        let mut aborted = 0;
        let mut reads = 0;
        let result = sample_checked(
            100,
            12,
            10,
            || {
                reads += 1;
                Ok(95)
            },
            || false,
            || {
                aborted += 1;
            },
        );
        assert!(result.is_err());
        assert_eq!(reads, 1);
        assert_eq!(aborted, 1);
        let result = sample_checked(
            100,
            20,
            10,
            || Err(refused("fixture_read_failure")),
            || false,
            || {
                aborted += 1;
            },
        );
        assert!(result.is_err());
        assert_eq!(aborted, 2);
    }
    #[test]
    fn loss_requires_inactive_units_and_same_stopped_containers() {
        let before = json!([{"Id":"a".repeat(64),"State":{"Running":true,"Pid":12}}]);
        let mut after = before.clone();
        assert!(validate_stopped_consumers(&["inactive".into()], &before, &after).is_err());
        after[0]["State"] = json!({"Running":false,"Pid":0});
        assert!(validate_stopped_consumers(&["failed".into()], &before, &after).is_err());
        validate_stopped_consumers(&["inactive".into()], &before, &after).unwrap();
        after[0]["Id"] = json!("b".repeat(64));
        assert!(validate_stopped_consumers(&["inactive".into()], &before, &after).is_err());
    }
    fn fixture() -> (Value, Value, Authority) {
        let manifest = json!([{"path":"Dockerfile","sha256":"a".repeat(64),"bytes":1,"mode":420}]);
        let mut plan = json!({"source":{"manifest":manifest,"helperDigest":"b".repeat(64)},"host":{"machineId":"fixture-machine"},"qualification":{"release":"44","architecture":"x64","evidence":null,"images":{"node":"node","nginx":"nginx","rust":"rust","playwright":"playwright"}},"packages":[]});
        let steps = crate::space::required_steps(&plan).unwrap();
        plan["qualification"]["writeBudgets"] = json!(steps
            .iter()
            .map(|(k, role)| (k.clone(), json!({"role":role,"bytes":2})))
            .collect::<BTreeMap<_, _>>());
        for role in ["build", "application"] {
            plan["qualification"][format!("{role}Bytes")] =
                json!(steps.values().filter(|r| **r == role).count() * 2);
        }
        let firmware = json!({"sourceHash":plan_digest(&manifest).unwrap(),"helperDigest":"b".repeat(64),"inputs":{"images":plan["qualification"]["images"],"writeBudgets":plan["qualification"]["writeBudgets"]}});
        let authority = Authority {
            version: "concord-qualification-authority-v1".into(),
            launch_hash: plan_digest(&firmware).unwrap(),
            plan_hash: plan_digest(&plan).unwrap(),
            source_hash: plan_digest(&manifest).unwrap(),
            machine_id: "fixture-machine".into(),
        };
        (plan, firmware, authority)
    }
    #[test]
    fn exact_guest_authority_accepts_only_bound_empty_transaction() {
        let (mut plan, firmware, a) = fixture();
        validate_binding(&plan, &a.plan_hash, &firmware, &a).unwrap();
        plan["packages"] = json!([{"name":"other"}]);
        assert!(validate_binding(&plan, &a.plan_hash, &firmware, &a).is_err());
    }
    #[test]
    fn changed_source_plan_machine_and_firmware_refuse() {
        for key in ["sourceHash", "helperDigest"] {
            let (plan, mut fw, a) = fixture();
            fw[key] = json!("c".repeat(64));
            assert!(validate_binding(&plan, &a.plan_hash, &fw, &a).is_err());
        }
        let (plan, fw, mut a) = fixture();
        a.machine_id = "other".into();
        assert!(validate_binding(&plan, &a.plan_hash, &fw, &a).is_err());
        let (plan, fw, a) = fixture();
        assert!(validate_binding(&plan, &"d".repeat(64), &fw, &a).is_err());
    }
    #[test]
    fn ordinary_test_host_is_not_a_qualification_guest() {
        assert!(context().is_err());
    }
}

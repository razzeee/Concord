//! Independent guest sampler. Readiness is a prerequisite to owned writer starts.
use crate::{
    guest_authority, host_files, installed, refused,
    transaction::{plan_digest, Journal},
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    io,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
const ROOT: &str = "/var/lib/concord-qualification";
pub const UNIT: &str = "concord-qualification-boot-sampler.service";
static STOP: AtomicBool = AtomicBool::new(false);
extern "C" fn stopping(_: i32) {
    STOP.store(true, Ordering::Release);
}
fn boot() -> io::Result<String> {
    Ok(std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?
        .trim()
        .into())
}
fn binding(plan: &Value, boot: &str) -> io::Result<Value> {
    let host = json!({"machineId":plan["host"]["machineId"],"bootId":plan["host"]["bootId"],"kernel":plan["host"]["kernel"],"cpus":plan["host"]["cpus"],"memoryBytes":plan["host"]["memoryBytes"]});
    let mut input = plan["qualification"].clone();
    input
        .as_object_mut()
        .ok_or_else(|| refused("boot_sampler_plan_invalid"))?
        .remove("evidence");
    Ok(
        json!({"sourceHash":plan["qualification"]["sourceHash"],"planHash":plan_digest(plan)?,"inputHash":plan_digest(&input)?,"hostHash":plan_digest(&host)?,"machineId":plan["host"]["machineId"],"bootId":boot}),
    )
}
fn process_start(pid: u32) -> io::Result<String> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/stat"))?;
    text[text
        .rfind(')')
        .ok_or_else(|| refused("boot_sampler_process_invalid"))?
        + 2..]
        .split_whitespace()
        .nth(19)
        .map(str::to_string)
        .ok_or_else(|| refused("boot_sampler_process_invalid"))
}
pub fn ensure_ready(plan: &Value) -> io::Result<Value> {
    guest_authority::require_retained()?;
    if plan["host"]["bootId"] == boot()? {
        crate::system::run(
            "/usr/bin/systemctl",
            &["enable".into(), "--now".into(), UNIT.into()],
            None,
            &BTreeMap::new(),
            &[],
        )?;
    }
    let row = installed::read_json(
        &host_files::root_directory(ROOT)?,
        &format!("boot-progress-{}.json", boot()?),
    )?;
    let pid = row["process"]["pid"]
        .as_u64()
        .filter(|v| *v > 0 && *v <= u32::MAX as u64)
        .ok_or_else(|| refused("boot_sampler_process_invalid"))? as u32;
    let now = guest_authority::monotonic_ns()
        .parse::<u128>()
        .map_err(|_| refused("boot_sampler_time_invalid"))?;
    validate_ready(
        &row,
        &binding(plan, &boot()?)?,
        &plan["source"]["helperDigest"],
        &process_start(pid)?,
        now,
    )?;
    Ok(row)
}
fn validate_ready(
    row: &Value,
    expected: &Value,
    helper: &Value,
    start: &str,
    now: u128,
) -> io::Result<()> {
    if row["binding"] != *expected || row["failed"] != false {
        return Err(refused("boot_sampler_not_ready"));
    }
    if row["process"]["startTime"] != start || row["process"]["executableDigest"] != *helper {
        return Err(refused("boot_sampler_process_changed"));
    }
    let observed = row["endedNs"]
        .as_str()
        .and_then(|s| s.parse::<u128>().ok())
        .ok_or_else(|| refused("boot_sampler_time_invalid"))?;
    if now < observed || now - observed > 2_000_000_000 {
        return Err(refused("boot_sampler_stale"));
    }
    Ok(())
}
pub fn before_start(plan: &Value, ids: &[String]) -> io::Result<()> {
    let sample = ensure_ready(plan)?;
    let root = host_files::root_directory(ROOT)?;
    let boot = boot()?;
    let _lock = root.lock_named("boot-writers.lock", true)?;
    let name = format!("boot-writers-{boot}.json");
    let mut record = match installed::read_json(&root, &name) {
        Ok(value) => value,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            json!({"binding":sample["binding"],"samplerStart":sample["startedNs"],"firstWriterStartNs":guest_authority::monotonic_ns(),"writerIds":[]})
        }
        Err(e) => return Err(e),
    };
    if record["binding"] != sample["binding"] || record["samplerStart"] != sample["startedNs"] {
        return Err(refused("boot_writer_binding_changed"));
    }
    let values = record["writerIds"]
        .as_array_mut()
        .ok_or_else(|| refused("boot_writer_record_invalid"))?;
    for id in ids {
        if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(refused("boot_writer_id_invalid"));
        }
        if !values.contains(&json!(id)) {
            values.push(json!(id));
        }
    }
    if values.len() > 1024 {
        return Err(refused("boot_writer_count_exceeded"));
    }
    root.publish(&name, &serde_json::to_vec(&record)?, 0)?;
    Ok(())
}
pub fn stop_receipt(journal: &Journal<'_>, plan: &Value, result: &Value) -> io::Result<()> {
    let retired = journal
        .state
        .effects
        .values()
        .filter_map(|op| op.receipt.as_ref())
        .filter(|r| r["kind"] == "early-container" && r["retired"] == true)
        .map(|r| r["actor"]["id"].clone())
        .collect::<Vec<_>>();
    host_files::root_directory(ROOT)?.publish(&format!("boot-stop-{}.json",boot()?),&serde_json::to_vec(&json!({"binding":binding(plan,&boot()?)?,"result":result,"retired":retired,"atNs":guest_authority::monotonic_ns()}))?,0)
}
fn notify_ready() -> io::Result<()> {
    use std::os::{
        linux::net::SocketAddrExt,
        unix::net::{SocketAddr, UnixDatagram},
    };
    let path =
        std::env::var("NOTIFY_SOCKET").map_err(|_| refused("boot_sampler_notify_missing"))?;
    let address = if let Some(name) = path.strip_prefix('@') {
        SocketAddr::from_abstract_name(name.as_bytes())?
    } else {
        SocketAddr::from_pathname(path)?
    };
    UnixDatagram::unbound()?.send_to_addr(b"READY=1", &address)?;
    Ok(())
}
pub fn run() -> io::Result<()> {
    guest_authority::require_retained()?;
    let plan = installed::read_json(
        &host_files::root_directory("/var/lib/concord/install/concord-pilot")?,
        "plan.json",
    )?;
    let root = host_files::root_directory(ROOT)?;
    let current_boot = boot()?;
    let _lock = root.lock_named("boot-sampler.lock", false)?;
    let path = plan["host"]["docker"]["root"]
        .as_str()
        .ok_or_else(|| refused("boot_sampler_path_invalid"))?;
    let initial = crate::inspection::filesystem(path)?;
    if initial["filesystem"] != plan["host"]["filesystems"]["application"]["filesystem"] {
        return Err(refused("boot_sampler_filesystem_changed"));
    }
    let baseline_name = format!("baseline-{}.json", plan_digest(&json!("application-data"))?);
    let saved = installed::read_json(&root, &baseline_name)?;
    if saved["planHash"] != plan_digest(&plan)? || saved["filesystem"] != initial["filesystem"] {
        return Err(refused("boot_sampler_baseline_changed"));
    }
    let baseline = saved["available"]
        .as_u64()
        .ok_or_else(|| refused("boot_sampler_baseline_invalid"))?;
    let ceiling = plan["qualification"]["writeBudgets"]["application-data"]["bytes"]
        .as_u64()
        .ok_or_else(|| refused("boot_sampler_budget_invalid"))?;
    let margin = guest_authority::context()?["inputs"]["marginBytes"]
        .as_u64()
        .ok_or_else(|| refused("boot_sampler_margin_invalid"))?;
    let mut row = json!({"version":"concord-independent-boot-measurement-v1","source":"systemd-before-application-writers","binding":binding(&plan,&current_boot)?,"process":{"pid":std::process::id(),"startTime":process_start(std::process::id())?,"executableDigest":plan["source"]["helperDigest"]},"startedNs":guest_authority::monotonic_ns(),"endedNs":guest_authority::monotonic_ns(),"firstWriterStartNs":null,"writerIds":[],"measurement":{"role":"application","filesystem":initial["filesystem"],"baselineAvailable":baseline,"minimumAvailable":baseline,"peakBytes":0,"samples":0,"intervalMs":50},"stopReceipt":null});
    unsafe {
        libc::signal(libc::SIGTERM, stopping as *const () as libc::sighandler_t);
        libc::signal(libc::SIGINT, stopping as *const () as libc::sighandler_t);
    }
    let mut minimum = baseline;
    let mut samples = 0_u64;
    let mut notified = false;
    let mut had_writers = false;
    loop {
        let observation = crate::inspection::filesystem(path);
        let mut failed = false;
        match observation {
            Ok(value) if value["filesystem"] == initial["filesystem"] => {
                if let Some(available) = value["available"].as_u64() {
                    minimum = minimum.min(available);
                } else {
                    failed = true;
                }
            }
            _ => failed = true,
        }
        samples += 1;
        failed |= baseline
            .saturating_sub(minimum)
            .checked_add(margin)
            .is_none_or(|n| n > ceiling);
        row["endedNs"] = json!(guest_authority::monotonic_ns());
        row["measurement"]["minimumAvailable"] = json!(minimum);
        row["measurement"]["peakBytes"] = json!(baseline - minimum);
        row["measurement"]["samples"] = json!(samples);
        match installed::read_json(&root, &format!("boot-writers-{current_boot}.json")) {
            Ok(writers) => {
                had_writers = true;
                if writers["binding"] != row["binding"]
                    || writers["samplerStart"] != row["startedNs"]
                {
                    failed = true;
                } else {
                    row["firstWriterStartNs"] = writers["firstWriterStartNs"].clone();
                    row["writerIds"] = writers["writerIds"].clone();
                }
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound && !had_writers => {}
            Err(_) => failed = true,
        }
        let progress = json!({"binding":row["binding"],"process":row["process"],"startedNs":row["startedNs"],"endedNs":row["endedNs"],"failed":failed,"record":row});
        root.publish(
            &format!("boot-progress-{current_boot}.json"),
            &serde_json::to_vec(&progress)?,
            samples,
        )?;
        if failed {
            let stopped = crate::lifecycle::stop_recorded(true);
            root.publish(
                &format!("boot-failed-{current_boot}.json"),
                &serde_json::to_vec(&json!({"record":row,"stop":stopped.as_ref().ok()}))?,
                samples,
            )?;
            return Err(refused("qualification_boot_measurement_failed"));
        }
        if !notified {
            notify_ready()?;
            notified = true;
        }
        if STOP.load(Ordering::Acquire) {
            let stop = installed::read_json(&root, &format!("boot-stop-{current_boot}.json"))?;
            if stop["binding"] != row["binding"] || stop["result"]["ok"] != true {
                return Err(refused("boot_sampler_stop_unverified"));
            }
            let stopped = stop["result"]["actors"]["stopped"]
                .as_array()
                .ok_or_else(|| refused("boot_sampler_stop_invalid"))?;
            let retired = stop["retired"]
                .as_array()
                .ok_or_else(|| refused("boot_sampler_stop_invalid"))?;
            if row["writerIds"].as_array().is_none_or(|ids| {
                ids.is_empty()
                    || ids
                        .iter()
                        .any(|id| !stopped.contains(id) && !retired.contains(id))
            }) {
                return Err(refused("boot_sampler_writers_not_stopped"));
            }
            let final_sample = crate::inspection::filesystem(path)?;
            if final_sample["filesystem"] != initial["filesystem"] {
                return Err(refused("boot_sampler_filesystem_changed"));
            }
            minimum = minimum.min(
                final_sample["available"]
                    .as_u64()
                    .ok_or_else(|| refused("boot_sampler_sample_invalid"))?,
            );
            if baseline - minimum + margin > ceiling {
                return Err(refused("qualification_boot_measurement_failed"));
            }
            row["endedNs"] = json!(guest_authority::monotonic_ns());
            row["measurement"]["minimumAvailable"] = json!(minimum);
            row["measurement"]["peakBytes"] = json!(baseline - minimum);
            row["measurement"]["samples"] = json!(samples + 1);
            row["stopReceipt"] = json!({"ok":true,"stopped":row["writerIds"],"atNs":stop["atNs"]});
            root.publish(
                &format!("boot-closed-{current_boot}.json"),
                &serde_json::to_vec(&row)?,
                samples,
            )?;
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn writer_barrier_rejects_failed_stale_or_replaced_sampler() {
        let binding = json!({"planHash":"approved","bootId":"this-boot"});
        let helper = json!("helper");
        let mut row = json!({"binding":binding,"failed":false,"process":{"pid":123,"startTime":"7","executableDigest":helper},"endedNs":"100"});
        validate_ready(&row, &binding, &helper, "7", 101).unwrap();
        row["failed"] = json!(true);
        assert!(validate_ready(&row, &binding, &helper, "7", 101).is_err());
        row["failed"] = json!(false);
        assert!(validate_ready(&row, &binding, &helper, "8", 101).is_err());
        assert!(validate_ready(&row, &binding, &helper, "7", 3_000_000_000).is_err());
        row["binding"]["bootId"] = json!("previous-boot");
        assert!(validate_ready(&row, &binding, &helper, "7", 101).is_err());
    }
}

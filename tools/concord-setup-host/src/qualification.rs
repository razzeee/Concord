//! Semantics of retained qualification receipts, independent of the Node exporter.
use crate::{refused, transaction::plan_digest};
use base64::Engine;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io,
};

const PHASES: [&str; 12] = [
    "apply",
    "boot-observation",
    "boot",
    "post-boot-resume",
    "mount-loss",
    "mount-loss-resume",
    "socket-loss",
    "socket-loss-resume",
    "operator-work",
    "interrupt",
    "retained",
    "operator-work-verify",
];
const APPLICATION: [&str; 5] = [
    "apply",
    "post-boot-resume",
    "operator-work",
    "interrupt",
    "retained",
];
macro_rules! ensure {
    ($ok:expr) => {
        if !$ok {
            return Err(refused("qualification_evidence_invalid"));
        }
    };
}
fn keys(v: &Value, names: &[&str]) -> bool {
    v.as_object()
        .is_some_and(|o| o.len() == names.len() && names.iter().all(|k| o.contains_key(*k)))
}
fn text(v: &Value) -> bool {
    v.as_str()
        .is_some_and(|s| !s.is_empty() && s.len() <= 4096 && !s.contains('\0'))
}
fn hash(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
fn number(v: &Value) -> Option<u64> {
    v.as_u64().filter(|n| *n <= 9007199254740991)
}
fn rows(v: &Value) -> io::Result<&Vec<Value>> {
    v.as_array()
        .ok_or_else(|| refused("qualification_evidence_invalid"))
}
fn time(v: &Value) -> io::Result<u128> {
    let s = v
        .as_str()
        .ok_or_else(|| refused("qualification_evidence_invalid"))?;
    ensure!(
        !s.is_empty()
            && s.len() <= 25
            && s.bytes().all(|b| b.is_ascii_digit())
            && (s == "0" || !s.starts_with('0'))
    );
    s.parse()
        .map_err(|_| refused("qualification_evidence_invalid"))
}
fn stream(v: &Value) -> io::Result<Vec<u8>> {
    ensure!(keys(
        v,
        &["base64", "bytes", "sha256", "limitBytes", "truncated"]
    ));
    let encoded = v["base64"]
        .as_str()
        .ok_or_else(|| refused("qualification_evidence_invalid"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| refused("qualification_evidence_invalid"))?;
    ensure!(
        base64::engine::general_purpose::STANDARD.encode(&bytes) == encoded
            && number(&v["bytes"]) == Some(bytes.len() as u64)
            && number(&v["limitBytes"])
                .is_some_and(|n| n > 0 && n <= 16777216 && bytes.len() as u64 <= n)
            && v["truncated"] == false
            && v["sha256"] == format!("{:x}", Sha256::digest(&bytes))
    );
    Ok(bytes)
}
fn result(run: &Value) -> io::Result<Value> {
    let bytes = stream(&run["stdout"])?;
    let plain = [
        "boot-observation",
        "mount-loss",
        "socket-loss",
        "operator-work",
        "operator-work-verify",
    ]
    .iter()
    .any(|p| run["operation"] == *p);
    let body = if plain {
        &bytes[..]
    } else {
        ensure!(
            bytes.len() >= 4
                && u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize == bytes.len() - 4
        );
        &bytes[4..]
    };
    serde_json::from_slice(body).map_err(|_| refused("qualification_evidence_invalid"))
}
fn acceptance(r: &Value, level: &str, e: &Value) -> io::Result<()> {
    ensure!(r["fixtureId"].as_str().is_some_and(|id| id.len() == 36
        && id
            .bytes()
            .enumerate()
            .all(|(i, b)| if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            })));
    ensure!(
        r["version"] == "concord-retained-acceptance-result-v2"
            && r["status"] == "passed"
            && r["level"] == level
            && r["sourceHash"] == e["manifestHash"]
    );
    let t = &r["tests"];
    ensure!(
        keys(t, &["total", "passed", "failed", "skipped"])
            && ["total", "passed", "failed", "skipped"]
                .iter()
                .all(|k| number(&t[k]).is_some())
            && number(&t["total"]).is_some_and(|n| n > 0)
            && t["total"] == t["passed"]
            && t["failed"] == 0
            && t["skipped"] == 0
    );
    if level == "physical" {
        ensure!(
            r["restored"] == true
                && r["execution"]["exitCode"] == 0
                && r["execution"].get("signal") == Some(&Value::Null)
        );
    } else {
        let records = rows(&r["records"])?;
        ensure!(
            r["reclaimed"] == true
                && r["normalVerified"] == true
                && records.len() == 2
                && ["desktop", "narrow"].iter().all(|name| records
                    .iter()
                    .filter(|x| x["case"] == *name
                        && x["execution"]["code"] == 0
                        && x["execution"].get("signal") == Some(&Value::Null))
                    .count()
                    == 1)
        );
    }
    Ok(())
}
fn native_observation(v: &Value) -> io::Result<()> {
    ensure!(
        keys(v, &["argv", "exitCode", "signal", "stdout", "stderr"])
            && v["exitCode"] == 0
            && v["signal"].is_null()
    );
    let argv = rows(&v["argv"])?;
    ensure!(
        !argv.is_empty()
            && argv.len() <= 128
            && argv.iter().all(text)
            && argv[0].as_str().unwrap().starts_with('/')
    );
    for s in [&v["stdout"], &v["stderr"]] {
        ensure!(
            keys(s, &["bytes", "sha256", "limitBytes", "truncated"])
                && hash(&s["sha256"])
                && s["truncated"] == false
        );
        let bytes = number(&s["bytes"]).ok_or_else(|| refused("qualification_evidence_invalid"))?;
        let limit =
            number(&s["limitBytes"]).ok_or_else(|| refused("qualification_evidence_invalid"))?;
        ensure!(limit > 0 && limit <= 8388608 && bytes <= limit);
    }
    Ok(())
}
fn validate_boot(e: &Value, q: &Value, phases: &BTreeMap<&str, &Value>) -> io::Result<()> {
    let records = rows(&e["bootMeasurements"])?;
    ensure!(records.len() == 2);
    let application = &e["measurements"]["application-data"];
    let intervals = rows(&application["intervals"])?;
    let mut baseline = intervals
        .iter()
        .filter_map(|s| number(&s["baselineAvailable"]))
        .max()
        .ok_or_else(|| refused("qualification_evidence_invalid"))?;
    let mut minimum = intervals
        .iter()
        .filter_map(|s| number(&s["minimumAvailable"]))
        .min()
        .ok_or_else(|| refused("qualification_evidence_invalid"))?;
    for (i, r) in records.iter().enumerate() {
        ensure!(
            keys(
                r,
                &[
                    "version",
                    "source",
                    "binding",
                    "process",
                    "startedNs",
                    "endedNs",
                    "firstWriterStartNs",
                    "writerIds",
                    "measurement",
                    "stopReceipt"
                ]
            ) && r["version"] == "concord-independent-boot-measurement-v1"
                && r["source"] == "systemd-before-application-writers"
        );
        ensure!(
            r["binding"] == phases[if i == 0 { "apply" } else { "boot-observation" }]["binding"]
        );
        ensure!(
            keys(&r["process"], &["pid", "startTime", "executableDigest"])
                && number(&r["process"]["pid"]).is_some_and(|n| n > 0)
                && hash(&r["process"]["executableDigest"])
        );
        time(&r["process"]["startTime"])?;
        ensure!(
            time(&r["startedNs"])? <= time(&r["firstWriterStartNs"])?
                && time(&r["firstWriterStartNs"])? < time(&r["endedNs"])?
        );
        let ids = rows(&r["writerIds"])?;
        ensure!(
            !ids.is_empty()
                && ids.iter().all(hash)
                && ids
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<BTreeSet<_>>()
                    .len()
                    == ids.len()
        );
        let m = &r["measurement"];
        ensure!(
            keys(
                m,
                &[
                    "role",
                    "filesystem",
                    "baselineAvailable",
                    "minimumAvailable",
                    "peakBytes",
                    "samples",
                    "intervalMs"
                ]
            ) && [
                "baselineAvailable",
                "minimumAvailable",
                "peakBytes",
                "samples",
                "intervalMs"
            ]
            .iter()
            .all(|k| number(&m[k]).is_some())
        );
        let b = number(&m["baselineAvailable"]).unwrap();
        let low = number(&m["minimumAvailable"]).unwrap();
        ensure!(
            m["role"] == "application"
                && m["filesystem"] == application["filesystem"]
                && number(&m["samples"]).unwrap() > 1
                && m["intervalMs"] == 50
                && low <= b
                && number(&m["peakBytes"]) == Some(b - low)
        );
        ensure!(
            b - low + number(&application["marginBytes"]).unwrap()
                <= number(&q["writeBudgets"]["application-data"]["bytes"]).unwrap()
        );
        if i == 0 {
            let stop = &r["stopReceipt"];
            ensure!(
                keys(stop, &["ok", "stopped", "atNs"])
                    && stop["ok"] == true
                    && stop["stopped"] == r["writerIds"]
                    && time(&stop["atNs"])? >= time(&r["firstWriterStartNs"])?
                    && time(&stop["atNs"])? >= time(&phases["apply"]["endedNs"])?
                    && time(&stop["atNs"])? <= time(&r["endedNs"])?
                    && time(&r["endedNs"])? >= time(&phases["apply"]["endedNs"])?
            );
        } else {
            ensure!(
                r["stopReceipt"].is_null()
                    && time(&r["startedNs"])? < time(&phases["boot-observation"]["startedNs"])?
            );
            let next = intervals
                .iter()
                .filter(|s| s["invocationId"] == phases["post-boot-resume"]["id"])
                .collect::<Vec<_>>();
            ensure!(!next.is_empty());
            for s in next {
                ensure!(time(&r["endedNs"])? >= time(&s["startedNs"])?);
            }
        }
        baseline = baseline.max(b);
        minimum = minimum.min(low);
    }
    ensure!(
        baseline - minimum + number(&application["marginBytes"]).unwrap()
            <= number(&q["writeBudgets"]["application-data"]["bytes"]).unwrap()
    );
    Ok(())
}
fn provenance(q: &Value) -> io::Result<()> {
    let p = &q["provenance"];
    ensure!(keys(p, &["rpmdbHash", "repositories"]) && hash(&p["rpmdbHash"]));
    let repos = rows(&p["repositories"])?;
    ensure!(!repos.is_empty() && repos.len() <= 64);
    let mut ids = BTreeSet::new();
    let mut payloads = Vec::new();
    for r in repos {
        ensure!(
            keys(r, &["id", "repomd", "primary", "payloads"])
                && text(&r["id"])
                && ids.insert(r["id"].as_str().unwrap())
        );
        for m in [&r["repomd"], &r["primary"]] {
            ensure!(
                keys(m, &["sha256", "bytes", "stamp"])
                    && hash(&m["sha256"])
                    && number(&m["bytes"]).is_some_and(|n| n > 0)
                    && keys(
                        &m["stamp"],
                        &["dev", "ino", "mode", "uid", "gid", "nlink", "mtimeNs", "ctimeNs"]
                    )
            );
            for v in m["stamp"].as_object().unwrap().values() {
                time(v)?;
            }
        }
        let values = rows(&r["payloads"])?;
        ensure!(!values.is_empty());
        for x in values {
            ensure!(
                keys(
                    x,
                    &[
                        "name",
                        "nevra",
                        "sha256",
                        "repository",
                        "signer",
                        "payloadBytes",
                        "signature"
                    ]
                ) && keys(&x["signature"], &["text", "sha256", "argv", "exitCode"])
                    && x["signature"]["exitCode"] == 0
                    && x["signature"]["argv"]
                        == serde_json::json!([
                            "/usr/bin/rpm",
                            "--checksig",
                            "--verbose",
                            "/proc/self/fd/3"
                        ])
                    && text(&x["signature"]["text"])
                    && hash(&x["signature"]["sha256"])
                    && number(&x["payloadBytes"]).is_some_and(|n| n > 0)
                    && x["repository"] == r["id"]
                    && text(&x["signer"])
            );
            let s = x["signature"]["text"].as_str().unwrap();
            ensure!(
                x["signature"]["sha256"] == format!("{:x}", Sha256::digest(s.as_bytes()))
                    && !["NOT OK", "NOKEY", "NOTTRUSTED"]
                        .iter()
                        .any(|n| s.contains(n))
            );
            ensure!(x["signer"]
                .as_str()
                .unwrap()
                .split(',')
                .all(|key| !key.is_empty()
                    && key
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                    && s.contains(&format!("Signature, key ID {key}: OK"))));
            payloads.push(x);
        }
    }
    for p in rows(&q["packages"])? {
        ensure!(
            payloads
                .iter()
                .filter(|x| ["name", "nevra", "sha256", "repository", "signer"]
                    .iter()
                    .all(|k| x[k] == p[k]))
                .count()
                == 1
        );
    }
    Ok(())
}
pub fn validate(q: &Value) -> io::Result<()> {
    ensure!(
        keys(
            q,
            &[
                "version",
                "release",
                "architecture",
                "podman",
                "crun",
                "sourceHash",
                "buildBytes",
                "applicationBytes",
                "packages",
                "images",
                "selinuxPolicyDigest",
                "writeBudgets",
                "provenance",
                "evidence"
            ]
        ) && q["version"] == "concord-fedora-qualification-v1"
            && q["podman"] == "5.8.4"
            && q["crun"] == "1.28"
            && text(&q["release"])
            && text(&q["architecture"])
            && hash(&q["sourceHash"])
            && hash(&q["selinuxPolicyDigest"])
    );
    let packages = rows(&q["packages"])?;
    ensure!(!packages.is_empty());
    for p in packages {
        ensure!(
            keys(p, &["name", "nevra", "sha256", "repository", "signer"])
                && ["name", "nevra", "repository", "signer"]
                    .iter()
                    .all(|k| text(&p[k]))
                && hash(&p["sha256"])
        );
    }
    ensure!(keys(
        &q["images"],
        &[
            "postgres",
            "minio",
            "forgejo",
            "node",
            "nginx",
            "rust",
            "mc",
            "playwright"
        ]
    ));
    for v in q["images"].as_object().unwrap().values() {
        ensure!(v
            .as_str()
            .is_some_and(|s| !s.chars().any(char::is_whitespace)
                && s.rsplit_once("@sha256:")
                    .is_some_and(|(n, h)| !n.is_empty() && hash(&Value::String(h.into())))));
    }
    let budgets = q["writeBudgets"]
        .as_object()
        .ok_or_else(|| refused("qualification_evidence_invalid"))?;
    for b in budgets.values() {
        ensure!(
            keys(b, &["role", "bytes"])
                && (b["role"] == "build" || b["role"] == "application")
                && number(&b["bytes"]).is_some_and(|n| n > 0)
        );
    }
    provenance(q)?;
    let e = &q["evidence"];
    ensure!(keys(
        e,
        &[
            "version",
            "sourceHash",
            "inputHash",
            "profile",
            "runId",
            "host",
            "planHash",
            "hostHash",
            "manifestHash",
            "runs",
            "events",
            "measurements",
            "sentinel",
            "bootMeasurements"
        ]
    ));
    let mut input = q.clone();
    input.as_object_mut().unwrap().remove("evidence");
    ensure!(
        e["version"] == "concord-qualification-evidence-v4"
            && e["sourceHash"] == q["sourceHash"]
            && e["inputHash"] == plan_digest(&input)?
            && e["profile"]
                == format!(
                    "fedora-{}-{}-preinstalled",
                    q["release"].as_str().unwrap(),
                    q["architecture"].as_str().unwrap()
                )
            && [
                "sourceHash",
                "inputHash",
                "runId",
                "planHash",
                "hostHash",
                "manifestHash"
            ]
            .iter()
            .all(|k| hash(&e[k]))
    );
    let h = &e["host"];
    ensure!(e["hostHash"] == plan_digest(h)?);
    ensure!(
        keys(h, &["machineId", "bootId", "kernel", "cpus", "memoryBytes"])
            && ["machineId", "bootId", "kernel"]
                .iter()
                .all(|k| text(&h[k]))
            && number(&h["cpus"]).is_some_and(|n| n >= 2)
            && number(&h["memoryBytes"]).is_some_and(|n| n > 0)
    );
    let runs = rows(&e["runs"])?;
    ensure!(runs.len() == PHASES.len());
    let mut by_id = BTreeMap::new();
    let mut by_phase = BTreeMap::new();
    for (i, r) in runs.iter().enumerate() {
        ensure!(
            keys(
                r,
                &[
                    "id",
                    "operation",
                    "binding",
                    "startedNs",
                    "endedNs",
                    "argv",
                    "exitCode",
                    "reason",
                    "stdout",
                    "stderr"
                ]
            ) && text(&r["id"])
                && !by_id.contains_key(r["id"].as_str().unwrap())
                && r["operation"] == PHASES[i]
        );
        let b = &r["binding"];
        ensure!(
            keys(
                b,
                &[
                    "sourceHash",
                    "planHash",
                    "inputHash",
                    "hostHash",
                    "machineId",
                    "bootId"
                ]
            ) && b["sourceHash"] == e["sourceHash"]
                && b["planHash"] == e["planHash"]
                && b["inputHash"] == e["inputHash"]
                && b["hostHash"] == e["hostHash"]
                && b["machineId"] == h["machineId"]
                && text(&b["bootId"])
                && time(&r["startedNs"])? < time(&r["endedNs"])?
        );
        if i == 0 {
            ensure!(b["bootId"] == h["bootId"]);
        } else if i == 1 {
            ensure!(b["bootId"] != h["bootId"]);
        } else {
            ensure!(
                b["bootId"] == runs[1]["binding"]["bootId"]
                    && time(&runs[i - 1]["endedNs"])? <= time(&r["startedNs"])?
            );
        }
        let argv = rows(&r["argv"])?;
        ensure!(
            !argv.is_empty()
                && argv.len() <= 128
                && argv.iter().all(text)
                && argv[0].as_str().unwrap().starts_with('/')
        );
        stream(&r["stdout"])?;
        stream(&r["stderr"])?;
        if PHASES[i] == "interrupt" {
            ensure!(
                r["exitCode"] == 3
                    && r["reason"] == "intentional_interruption"
                    && r["stdout"]["bytes"] == 0
            );
        } else {
            ensure!(r["exitCode"] == 0 && r["reason"].is_null());
            let value = result(r)?;
            for (key, expected) in [
                ("sourceHash", &e["sourceHash"]),
                ("planHash", &e["planHash"]),
                ("hostHash", &e["hostHash"]),
            ] {
                if let Some(v) = value.get(key) {
                    ensure!(v == expected);
                }
            }
            if [
                "apply",
                "post-boot-resume",
                "mount-loss-resume",
                "socket-loss-resume",
                "retained",
            ]
            .contains(&PHASES[i])
            {
                ensure!(
                    value["ok"] == true
                        && value["installed"] == true
                        && value["physical_acceptance_passed"] == true
                        && value.get("ready").is_none_or(|r| r == true)
                );
            }
            if PHASES[i] == "boot" {
                ensure!(
                    value["ok"] == true && value["installed"] == true && value["ready"] == true
                );
            }
            if PHASES[i] == "boot-observation" {
                let states = rows(&value["states"])?;
                let containers = rows(&value["containers"])?;
                ensure!(
                    value["kind"] == "boot"
                        && value["verified"] == true
                        && !states.is_empty()
                        && states.iter().all(|s| s == "active")
                        && !rows(&value["mounts"])?.is_empty()
                        && !containers.is_empty()
                        && containers.iter().all(|c| c["State"]["Running"] == true
                            && number(&c["State"]["Pid"]).is_some_and(|p| p > 0))
                );
            }
            if ["mount-loss", "socket-loss"].contains(&PHASES[i]) {
                let states = rows(&value["states"])?;
                let before = rows(&value["before"])?;
                let after = rows(&value["containers"])?;
                ensure!(
                    value["kind"] == PHASES[i]
                        && value["verified"] == true
                        && !states.is_empty()
                        && states.iter().all(|s| s == "inactive")
                        && !before.is_empty()
                        && before.len() == after.len()
                        && before.iter().all(|b| after
                            .iter()
                            .filter(|a| a["Id"] == b["Id"]
                                && a["Image"] == b["Image"]
                                && a["configurationHash"] == b["configurationHash"]
                                && a["State"]["Running"] == false
                                && a["State"]["Pid"] == 0)
                            .count()
                            == 1)
                );
            }
            if PHASES[i] == "operator-work" {
                ensure!(
                    text(&value["workspaceId"])
                        && hash(&value["dataHash"])
                        && value["dataHash"] == plan_digest(&value["identity"])?
                        && value["identity"]["workspace"]["role"] == "owner"
                );
            }
        }
        by_id.insert(r["id"].as_str().unwrap(), r);
        by_phase.insert(PHASES[i], r);
    }
    ensure!(result(by_phase["operator-work"])? == result(by_phase["operator-work-verify"])?);
    let events = rows(&e["events"])?;
    ensure!(!events.is_empty() && events.len() <= 16384);
    for row in events {
        ensure!(keys(
            row,
            &[
                "version",
                "launchHash",
                "planHash",
                "sourceHash",
                "bootId",
                "invocationId",
                "atNs",
                "event"
            ]
        ));
        let r = by_id
            .get(row["invocationId"].as_str().unwrap_or(""))
            .ok_or_else(|| refused("qualification_evidence_invalid"))?;
        ensure!(
            row["version"] == "concord-qualification-event-v1"
                && row["launchHash"] == e["runId"]
                && row["planHash"] == e["planHash"]
                && row["sourceHash"] == e["sourceHash"]
                && row["bootId"] == r["binding"]["bootId"]
                && time(&row["atNs"])? >= time(&r["startedNs"])?
                && time(&row["atNs"])? <= time(&r["endedNs"])?
                && ["stage", "measurement", "invocation", "interruption"]
                    .iter()
                    .any(|k| row["event"]["kind"] == *k)
        );
        if row["event"]["kind"] == "stage" {
            ensure!(row["event"]["status"] == "passed");
        }
        if row["event"]["kind"] == "invocation" {
            ensure!(
                keys(&row["event"], &["kind", "stage", "observation"])
                    && (row["event"]["stage"] == "native" || row["event"]["stage"] == "images")
            );
            native_observation(&row["event"]["observation"])?;
        }
    }
    ensure!(events
        .iter()
        .any(|x| x["event"]["kind"] == "invocation" && x["event"]["stage"] == "images"));
    let mut fixture_ids = Vec::new();
    for phase in ["apply", "retained"] {
        let stages = events
            .iter()
            .filter(|x| x["invocationId"] == by_phase[phase]["id"] && x["event"]["kind"] == "stage")
            .map(|x| &x["event"])
            .collect::<Vec<_>>();
        let expected: &[&str] = if phase == "apply" {
            &crate::transaction::STAGES
        } else {
            &["physical_acceptance", "onboarding", "browser_acceptance"]
        };
        ensure!(
            stages.len() == expected.len()
                && stages.iter().zip(expected).all(|(s, id)| s["id"] == *id
                    && s["mode"]
                        == if phase == "apply" {
                            "apply"
                        } else {
                            "acceptance"
                        })
        );
        ensure!(stages.iter().all(|s| s["receipt"].is_object()
            && s["receipt"]["ok"] != false
            && s["receipt"]["verified"] != false
            && s["receipt"]["status"] != "failed"
            && s["receipt"]["status"] != "blocked"));
        for (id, level) in [
            ("physical_acceptance", "physical"),
            ("browser_acceptance", "browser"),
        ] {
            acceptance(
                &stages.iter().find(|s| s["id"] == id).unwrap()["receipt"],
                level,
                e,
            )?;
        }
        let physical = &stages
            .iter()
            .find(|s| s["id"] == "physical_acceptance")
            .unwrap()["receipt"]["fixtureId"];
        let browser = &stages
            .iter()
            .find(|s| s["id"] == "browser_acceptance")
            .unwrap()["receipt"]["fixtureId"];
        ensure!(physical == browser);
        fixture_ids.push(physical.clone());
        if phase == "apply" {
            let p = &stages.iter().find(|s| s["id"] == "packages").unwrap()["receipt"];
            let mut installed = rows(&p["installed"])?.clone();
            ensure!(installed.iter().all(|v| v.is_string()));
            installed.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
            ensure!(
                p["noop"] == true
                    && q["provenance"]["rpmdbHash"] == plan_digest(&Value::Array(installed))?
            );
        }
    }
    ensure!(fixture_ids[0] != fixture_ids[1]);
    ensure!(
        events
            .iter()
            .filter(|x| x["invocationId"] == by_phase["interrupt"]["id"]
                && x["event"]["kind"] == "interruption"
                && x["event"]["observation"]["phase"] == "physical")
            .count()
            == 1
    );
    ensure!(keys(
        &e["measurements"],
        &budgets.keys().map(String::as_str).collect::<Vec<_>>()
    ));
    for (step, b) in budgets {
        let m = &e["measurements"][step];
        ensure!(
            keys(
                m,
                &[
                    "scope",
                    "role",
                    "filesystem",
                    "peakBytes",
                    "marginBytes",
                    "intervals"
                ]
            ) && m["scope"] == *step
                && m["role"] == b["role"]
                && text(&m["filesystem"])
        );
        let peak =
            number(&m["peakBytes"]).ok_or_else(|| refused("qualification_evidence_invalid"))?;
        let margin =
            number(&m["marginBytes"]).ok_or_else(|| refused("qualification_evidence_invalid"))?;
        ensure!(margin > 0 && peak + margin <= number(&b["bytes"]).unwrap());
        let found = events
            .iter()
            .filter(|x| x["event"]["kind"] == "measurement" && x["event"]["step"] == *step)
            .collect::<Vec<_>>();
        ensure!(
            !found.is_empty()
                && m["intervals"]
                    == Value::Array(
                        found
                            .iter()
                            .map(|x| x["event"]["measurement"].clone())
                            .collect()
                    )
        );
        let mut maximum = 0;
        let mut baseline = 0;
        let mut minimum = u64::MAX;
        for row in &found {
            let s = &row["event"]["measurement"];
            let r = by_id[row["invocationId"].as_str().unwrap()];
            ensure!(
                keys(
                    s,
                    &[
                        "role",
                        "filesystem",
                        "baselineAvailable",
                        "minimumAvailable",
                        "peakBytes",
                        "samples",
                        "intervalMs",
                        "method",
                        "startedNs",
                        "endedNs",
                        "invocationId"
                    ]
                ) && [
                    "baselineAvailable",
                    "minimumAvailable",
                    "peakBytes",
                    "samples",
                    "intervalMs"
                ]
                .iter()
                .all(|k| number(&s[k]).is_some())
            );
            let base = number(&s["baselineAvailable"]).unwrap();
            let min = number(&s["minimumAvailable"]).unwrap();
            ensure!(
                s["invocationId"] == r["id"]
                    && s["role"] == m["role"]
                    && s["filesystem"] == m["filesystem"]
                    && s["method"] == "sampled-filesystem-available"
                    && s["intervalMs"] == 50
                    && number(&s["samples"]).unwrap() > 0
                    && min <= base
                    && number(&s["peakBytes"]) == Some(base - min)
                    && time(&s["startedNs"])? >= time(&r["startedNs"])?
                    && time(&s["endedNs"])? <= time(&r["endedNs"])?
                    && time(&s["startedNs"])? < time(&s["endedNs"])?
            );
            maximum = maximum.max(base - min);
            baseline = baseline.max(base);
            minimum = minimum.min(min);
        }
        if step == "application-data" {
            for phase in APPLICATION {
                ensure!(found
                    .iter()
                    .any(|x| x["invocationId"] == by_phase[phase]["id"]));
            }
            maximum = baseline - minimum;
        }
        ensure!(maximum == peak);
    }
    validate_boot(e, q, &by_phase)?;
    ensure!(
        keys(&e["sentinel"], &["before", "after"])
            && e["sentinel"]["before"] == e["sentinel"]["after"]
            && ["containerId", "configurationHash", "dataHash"]
                .iter()
                .all(|k| hash(&e["sentinel"]["before"][k]))
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn shift_elapsed(value: &mut Value, offset: u128) {
        match value {
            Value::Array(rows) => rows.iter_mut().for_each(|v| shift_elapsed(v, offset)),
            Value::Object(fields) => {
                for (key, value) in fields {
                    if ["startedNs", "endedNs", "firstWriterStartNs", "atNs"]
                        .contains(&key.as_str())
                        && value.is_string()
                    {
                        *value = Value::String(
                            (value.as_str().unwrap().parse::<u128>().unwrap() + offset).to_string(),
                        );
                    } else {
                        shift_elapsed(value, offset);
                    }
                }
            }
            _ => {}
        }
    }
    #[test]
    fn boot_shutdown_chronology_matches_node_cases() {
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../scripts/concord-setup/qualification-chronology-cases.json"
        ))
        .unwrap();
        let base = fixture();
        for case in cases {
            let mut q = base.clone();
            let mut stop = case["stopAtNs"].clone();
            if let Some(offset) = case["offset"].as_str() {
                let offset = offset.parse::<u128>().unwrap();
                shift_elapsed(&mut q["evidence"], offset);
                stop = Value::String(
                    (stop.as_str().unwrap().parse::<u128>().unwrap() + offset).to_string(),
                );
            }
            q["evidence"]["bootMeasurements"][0]["stopReceipt"]["atNs"] = stop;
            assert_eq!(
                validate(&q).is_ok(),
                case["valid"].as_bool().unwrap(),
                "{}",
                case["name"]
            );
        }
    }
    fn fixture() -> Value {
        let script="import {evidenceFixture} from './scripts/concord-setup/qualification-fixture.mjs'; const q={version:'concord-fedora-qualification-v1',release:'44',architecture:'x64',podman:'5.8.4',crun:'1.28',sourceHash:'b'.repeat(64),buildBytes:2,applicationBytes:2,packages:[],images:Object.fromEntries(['postgres','minio','forgejo','node','nginx','rust','mc','playwright'].map(k=>[k,k+'@sha256:'+'c'.repeat(64)])),selinuxPolicyDigest:'c'.repeat(64),writeBudgets:{'build:api':{role:'build',bytes:2},'application-data':{role:'application',bytes:2}},evidence:null};q.evidence=evidenceFixture(q);console.log(JSON.stringify(q));";
        let output = std::process::Command::new("node")
            .args(["--input-type=module", "-e", script])
            .current_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."))
            .output()
            .unwrap();
        assert!(output.status.success());
        serde_json::from_slice(&output.stdout).unwrap()
    }
    #[test]
    fn accepts_bound_fixture() {
        validate(&fixture()).unwrap();
    }
    #[test]
    fn later_samples_do_not_qualify_missing_boot_measurement() {
        let mut q = fixture();
        q["evidence"]
            .as_object_mut()
            .unwrap()
            .remove("bootMeasurements");
        assert!(validate(&q).is_err());
    }
    #[test]
    fn native_observations_require_complete_bounded_streams() {
        for (key, value) in [
            ("signal", serde_json::json!("SIGKILL")),
            ("extra", serde_json::json!(true)),
            (
                "stdout",
                serde_json::json!({"bytes":999999999,"sha256":"bad","limitBytes":8388608,"truncated":false}),
            ),
            (
                "stderr",
                serde_json::json!({"bytes":1,"sha256":"a".repeat(64),"limitBytes":8388608,"truncated":true}),
            ),
        ] {
            let mut q = fixture();
            let row = q["evidence"]["events"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|r| r["event"]["kind"] == "invocation")
                .unwrap();
            row["event"]["observation"][key] = value;
            assert!(validate(&q).is_err(), "{key}");
        }
    }
    #[test]
    fn captured_failure_is_not_overridden_by_passed_test_labels() {
        for body in [
            r#"{"ok":false,"physical_acceptance_passed":true}"#,
            r#"{"ok":true,"installed":true,"physical_acceptance_passed":false}"#,
            r#"{"ok":true,"installed":true,"physical_acceptance_passed":true,"sourceHash":"wrong"}"#,
            r#"{"ok":true,"installed":true,"physical_acceptance_passed":true,"ready":false}"#,
        ] {
            let mut q = fixture();
            let mut bytes = (body.len() as u32).to_be_bytes().to_vec();
            bytes.extend_from_slice(body.as_bytes());
            q["evidence"]["runs"][0]["stdout"] = serde_json::json!({"base64":base64::engine::general_purpose::STANDARD.encode(&bytes),"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes)),"limitBytes":1048576,"truncated":false});
            assert!(validate(&q).is_err());
        }
    }
    #[test]
    fn rejects_receipt_and_interval_replay() {
        let mut q = fixture();
        q["evidence"]["runs"][9]["binding"]["bootId"] = Value::String("other".into());
        assert!(validate(&q).is_err());
        let mut q = fixture();
        let indices = q["evidence"]["events"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .filter(|(_, r)| r["event"]["id"] == "physical_acceptance")
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        q["evidence"]["events"][indices[1]]["event"]["receipt"] =
            q["evidence"]["events"][indices[0]]["event"]["receipt"].clone();
        assert!(validate(&q).is_err());
        for phase in ["post-boot-resume", "operator-work", "interrupt", "retained"] {
            let mut q = fixture();
            let id = q["evidence"]["runs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["operation"] == phase)
                .unwrap()["id"]
                .clone();
            q["evidence"]["events"].as_array_mut().unwrap().retain(|r| {
                !(r["invocationId"] == id
                    && r["event"]["kind"] == "measurement"
                    && r["event"]["step"] == "application-data")
            });
            q["evidence"]["measurements"]["application-data"]["intervals"]
                .as_array_mut()
                .unwrap()
                .retain(|r| r["invocationId"] != id);
            assert!(validate(&q).is_err(), "{phase}");
        }
    }
    #[test]
    fn rejects_missing_provenance() {
        let mut q = fixture();
        q.as_object_mut().unwrap().remove("provenance");
        assert!(validate(&q).is_err());
    }
    #[test]
    fn provenance_is_bound_to_captured_invocation_inputs() {
        let mut q = fixture();
        q["provenance"]["repositories"][0]["primary"]["sha256"] = Value::String("0".repeat(64));
        let mut input = q.clone();
        input.as_object_mut().unwrap().remove("evidence");
        q["evidence"]["inputHash"] = Value::String(plan_digest(&input).unwrap());
        assert!(validate(&q).is_err());
    }
}

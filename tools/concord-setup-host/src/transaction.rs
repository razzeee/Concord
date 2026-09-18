use crate::{refused, Directory};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{self, Read, Write};

pub const STAGES: [&str; 19] = [
    "revalidate",
    "packages",
    "account",
    "storage",
    "mounts",
    "configuration",
    "images",
    "secrets",
    "infrastructure",
    "stores",
    "bootstrap",
    "finalize_pool",
    "quiesce",
    "activate",
    "preflight",
    "ready",
    "physical_acceptance",
    "onboarding",
    "browser_acceptance",
];

pub fn plan_digest(value: &Value) -> io::Result<String> {
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(value)?)))
}

pub fn canonical_owner_publication(
    installation: &str,
    fixture: &str,
    owner: &Value,
) -> io::Result<String> {
    Ok(serde_json::to_string(
        &serde_json::json!({"version":"concord-physical-owner-v1","installationId":installation,"fixtureId":fixture,"owner":owner}),
    )?)
}

pub fn validate_plan(value: &Value, approved: &str) -> io::Result<()> {
    let fields = [
        "version",
        "source",
        "host",
        "hostHash",
        "qualification",
        "deployment",
        "account",
        "paths",
        "storage",
        "packages",
        "operations",
        "secrets",
        "derivation",
        "fixture",
        "blockers",
        "executable",
    ];
    let object = value
        .as_object()
        .ok_or_else(|| refused("install_plan_invalid"))?;
    if object.len() != fields.len()
        || fields.iter().any(|field| !object.contains_key(*field))
        || plan_digest(value)? != approved
        || value["version"] != "concord-install-plan-v1"
        || value["executable"] != true
        || value["blockers"] != serde_json::json!([])
        || value["deployment"]["project"] != "concord-pilot"
        || value["storage"]["bytes"] != 17179869184_u64
        || value["source"]["dirty"] != false
    {
        return Err(refused("install_plan_not_authorized"));
    }
    if value["hostHash"] != plan_digest(&value["host"])? {
        return Err(refused("install_host_binding_invalid"));
    }
    let operations = value["operations"]
        .as_array()
        .ok_or_else(|| refused("install_operations_invalid"))?;
    if operations.len() != STAGES.len()
        || operations
            .iter()
            .zip(STAGES)
            .enumerate()
            .any(|(index, (op, name))| *op != serde_json::json!({"id":name,"sequence":index}))
    {
        return Err(refused("install_operations_invalid"));
    }
    let account: crate::accounts::Account = serde_json::from_value(value["account"].clone())
        .map_err(|_| refused("install_account_invalid"))?;
    account.validate()?;
    let packages: Vec<crate::packages::Package> = serde_json::from_value(value["packages"].clone())
        .map_err(|_| refused("install_packages_invalid"))?;
    crate::packages::replay(&packages)?;
    for (name, path) in [
        ("backing", "/var/lib/concord/workspaces.xfs"),
        ("workspace", "/srv/concord-workspaces"),
        ("runtime", "/srv/concord-runner"),
        ("source", "/srv/concord-runner/command-sources"),
        ("sourceStore", "/var/lib/concord/source-store"),
        ("home", "/var/lib/concord/runner-home"),
        ("config", "/etc/concord"),
        ("deployment", "/etc/concord/deployments/concord-pilot"),
        ("journal", "/var/lib/concord/install/concord-pilot"),
    ] {
        if value["paths"][name] != path {
            return Err(refused("install_path_invalid"));
        }
    }
    if value["qualification"].is_null()
        || value["qualification"]["podman"] != "5.8.4"
        || value["qualification"]["crun"] != "1.28"
    {
        return Err(refused("install_qualification_missing"));
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Intent,
    Applied,
    Verified,
    Blocked,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Operation {
    pub phase: Phase,
    pub receipt: Option<Value>,
    pub reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct State {
    pub version: String,
    pub plan_hash: String,
    pub source_hash: String,
    pub installation_id: String,
    pub boot_id: String,
    pub sequence: u64,
    pub next: usize,
    pub operations: BTreeMap<String, Operation>,
    pub effects: BTreeMap<String, Operation>,
    pub identities: BTreeMap<String, String>,
    pub acceptance: Option<Acceptance>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Acceptance {
    pub id: String,
    pub next: usize,
    pub complete: bool,
    pub receipts: BTreeMap<String, Value>,
}

pub struct Journal<'a> {
    pub state: State,
    directory: &'a Directory,
}

impl<'a> Journal<'a> {
    pub fn create(
        directory: &'a Directory,
        plan: &Value,
        approved: &str,
        installation_id: String,
        boot_id: String,
    ) -> io::Result<Self> {
        validate_plan(plan, approved)?;
        let mut plan_file = directory.create_file("plan.json")?;
        plan_file.write_all(&serde_json::to_vec(plan)?)?;
        plan_file.sync_all()?;
        let state = State {
            version: "concord-install-state-v1".into(),
            plan_hash: approved.into(),
            source_hash: plan_digest(&plan["source"]["manifest"])?,
            installation_id,
            boot_id,
            sequence: 0,
            next: 0,
            operations: BTreeMap::new(),
            effects: BTreeMap::new(),
            identities: BTreeMap::new(),
            acceptance: None,
        };
        let mut file = directory.create_file("state.json")?;
        file.write_all(&serde_json::to_vec(&state)?)?;
        file.sync_all()?;
        directory.sync()?;
        Ok(Self { state, directory })
    }
    pub fn resume(directory: &'a Directory, approved: &str) -> io::Result<Self> {
        let mut bytes = Vec::new();
        directory
            .read_file("state.json", false)?
            .take(1048577)
            .read_to_end(&mut bytes)?;
        if bytes.len() > 1048576 {
            return Err(refused("install_state_too_large"));
        }
        let state: State =
            serde_json::from_slice(&bytes).map_err(|_| refused("install_state_invalid"))?;
        if state.version != "concord-install-state-v1"
            || state.plan_hash != approved
            || state.next > STAGES.len()
        {
            return Err(refused("install_lineage_changed"));
        }
        bytes.clear();
        directory
            .read_file("plan.json", false)?
            .take(1048577)
            .read_to_end(&mut bytes)?;
        let plan: Value =
            serde_json::from_slice(&bytes).map_err(|_| refused("install_plan_invalid"))?;
        validate_plan(&plan, approved)?;
        if plan_digest(&plan["source"]["manifest"])? != state.source_hash {
            return Err(refused("install_source_changed"));
        }
        for stage in &STAGES[..state.next] {
            if !state
                .operations
                .get(*stage)
                .is_some_and(|op| op.phase == Phase::Verified)
            {
                return Err(refused("install_sequence_invalid"));
            }
        }
        Ok(Self { state, directory })
    }
    pub(crate) fn persist(&mut self) -> io::Result<()> {
        self.state.sequence = self
            .state
            .sequence
            .checked_add(1)
            .ok_or_else(|| refused("install_sequence_invalid"))?;
        self.directory.publish(
            "state.json",
            &serde_json::to_vec(&self.state)?,
            self.state.sequence,
        )
    }

    pub fn reload(&mut self) -> io::Result<()> {
        self.state = Self::resume(self.directory, &self.state.plan_hash)?.state;
        Ok(())
    }

    pub fn identity(&mut self, name: &str) -> io::Result<String> {
        if let Some(value) = self.state.identities.get(name) {
            return Ok(value.clone());
        }
        let mut bytes = [0_u8; 16];
        let mut offset = 0;
        while offset < bytes.len() {
            let count = unsafe {
                libc::getrandom(bytes[offset..].as_mut_ptr().cast(), bytes.len() - offset, 0)
            };
            if count <= 0 {
                return Err(io::Error::last_os_error());
            }
            offset += count as usize;
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        let text = bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let value = format!(
            "{}-{}-{}-{}-{}",
            &text[..8],
            &text[8..12],
            &text[12..16],
            &text[16..20],
            &text[20..]
        );
        self.state.identities.insert(name.into(), value.clone());
        self.persist()?;
        Ok(value)
    }
    pub fn begin(&mut self, stage: &str) -> io::Result<bool> {
        let index = STAGES
            .iter()
            .position(|value| *value == stage)
            .ok_or_else(|| refused("install_operation_unknown"))?;
        if index > self.state.next {
            return Err(refused("install_operation_out_of_order"));
        }
        if self
            .state
            .operations
            .get(stage)
            .is_some_and(|op| op.phase == Phase::Verified)
        {
            return Ok(false);
        }
        self.state
            .operations
            .entry(stage.into())
            .or_insert(Operation {
                phase: Phase::Intent,
                receipt: None,
                reason: None,
            });
        self.persist()?;
        Ok(true)
    }
    pub fn finish(&mut self, stage: &str, receipt: Value) -> io::Result<()> {
        if STAGES.get(self.state.next).copied() != Some(stage) {
            return Err(refused("install_operation_out_of_order"));
        }
        self.state.operations.insert(
            stage.into(),
            Operation {
                phase: Phase::Verified,
                receipt: Some(receipt),
                reason: None,
            },
        );
        self.state.next += 1;
        self.persist()
    }
    pub fn effect_intent(&mut self, key: &str) -> io::Result<()> {
        let effect = self.state.effects.entry(key.into()).or_insert(Operation {
            phase: Phase::Intent,
            receipt: None,
            reason: None,
        });
        effect.phase = Phase::Intent;
        effect.reason = None;
        self.persist()
    }
    pub fn handoff<T>(
        &mut self,
        install: &Directory,
        lock: &mut Option<std::fs::File>,
        work: impl FnOnce(&Self) -> io::Result<T>,
    ) -> io::Result<T> {
        if lock.is_none() {
            return Err(refused("transaction_lock_missing"));
        }
        self.persist()?;
        drop(lock.take());
        let result = work(self);
        *lock = Some(install.lock_named("transaction.lock", true)?);
        self.reload()?;
        result
    }

    pub fn effect_verified(&mut self, key: &str, receipt: Value) -> io::Result<()> {
        self.state.effects.insert(
            key.into(),
            Operation {
                phase: Phase::Verified,
                receipt: Some(receipt),
                reason: None,
            },
        );
        self.persist()
    }

    pub fn effect_intent_recorded(&mut self, key: &str, receipt: Value) -> io::Result<()> {
        if let Some(previous) = self.state.effects.get(key) {
            if previous.phase == Phase::Verified
                || previous
                    .receipt
                    .as_ref()
                    .is_some_and(|value| value != &receipt)
            {
                return Err(refused("effect_intent_changed"));
            }
        }
        self.state.effects.insert(
            key.into(),
            Operation {
                phase: Phase::Intent,
                receipt: Some(receipt),
                reason: None,
            },
        );
        self.persist()
    }

    // Reinspection is mandatory even for a completed operation. The caller's
    // concrete inspector determines whether an interrupted intent is adoptable.
    pub fn step(
        &mut self,
        stage: &str,
        inspect: impl FnOnce(Option<&Value>) -> io::Result<Option<Value>>,
        apply: impl FnOnce() -> io::Result<Value>,
        verify: impl FnOnce(&Value) -> io::Result<()>,
    ) -> io::Result<Value> {
        let index = STAGES
            .iter()
            .position(|value| *value == stage)
            .ok_or_else(|| refused("install_operation_unknown"))?;
        if index > self.state.next {
            return Err(refused("install_operation_out_of_order"));
        }
        let previous = self.state.operations.get(stage).cloned();
        if let Some(receipt) = inspect(previous.as_ref().and_then(|op| op.receipt.as_ref()))? {
            if previous.is_none() {
                return Err(refused("install_resource_unowned"));
            }
            verify(&receipt)?;
            if previous
                .as_ref()
                .is_some_and(|op| op.phase == Phase::Verified)
            {
                return Ok(receipt);
            }
            self.state.operations.insert(
                stage.into(),
                Operation {
                    phase: Phase::Verified,
                    receipt: Some(receipt.clone()),
                    reason: None,
                },
            );
            self.state.next = index + 1;
            self.persist()?;
            return Ok(receipt);
        }
        if previous.is_some() {
            return Err(refused("install_outcome_ambiguous"));
        }
        self.state.operations.insert(
            stage.into(),
            Operation {
                phase: Phase::Intent,
                receipt: None,
                reason: None,
            },
        );
        self.persist()?;
        let receipt = match apply() {
            Ok(value) => value,
            Err(error) => {
                self.state.operations.get_mut(stage).unwrap().phase = Phase::Blocked;
                self.state.operations.get_mut(stage).unwrap().reason =
                    Some("operation_failed_retained".into());
                self.persist()?;
                return Err(error);
            }
        };
        self.state.operations.insert(
            stage.into(),
            Operation {
                phase: Phase::Applied,
                receipt: Some(receipt.clone()),
                reason: None,
            },
        );
        self.persist()?;
        verify(&receipt)?;
        self.state.operations.get_mut(stage).unwrap().phase = Phase::Verified;
        self.state.next = index + 1;
        self.persist()?;
        Ok(receipt)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    pub(crate) fn fixture_plan() -> Value {
        let host = serde_json::json!({});
        serde_json::json!({"version":"concord-install-plan-v1","source":{"dirty":false,"manifest":[]},"host":host,"hostHash":plan_digest(&host).unwrap(),"qualification":{"podman":"5.8.4","crun":"1.28"},"deployment":{"project":"concord-pilot"},"account":{"name":"concord-runner","uid":999,"gid":999,"subuidStart":100000,"subgidStart":100000,"count":65536,"home":"/var/lib/concord/runner-home","shell":"/usr/sbin/nologin"},"paths":{"backing":"/var/lib/concord/workspaces.xfs","workspace":"/srv/concord-workspaces","runtime":"/srv/concord-runner","source":"/srv/concord-runner/command-sources","sourceStore":"/var/lib/concord/source-store","home":"/var/lib/concord/runner-home","config":"/etc/concord","deployment":"/etc/concord/deployments/concord-pilot","journal":"/var/lib/concord/install/concord-pilot"},"storage":{"bytes":17179869184_u64},"packages":[],"operations":STAGES.iter().enumerate().map(|(index,name)|serde_json::json!({"id":name,"sequence":index})).collect::<Vec<_>>(),"secrets":[],"derivation":{},"fixture":{},"blockers":[],"executable":true})
    }
    #[test]
    fn handoff_writer_process() {
        let Ok(path) = std::env::var("CONCORD_TEST_HANDOFF_DIRECTORY") else {
            return;
        };
        let directory = Directory::from_file(std::fs::File::open(path).unwrap(), unsafe {
            libc::getuid()
        })
        .unwrap();
        let _lock = directory.lock().unwrap();
        let mut journal = Journal::resume(
            &directory,
            &std::env::var("CONCORD_TEST_HANDOFF_HASH").unwrap(),
        )
        .unwrap();
        journal
            .effect_verified("lifecycle:concurrent", serde_json::json!({"child":true}))
            .unwrap();
    }
    #[test]
    fn a_plan_hash_does_not_authorize_unknown_operations_or_fields() {
        let plan = serde_json::json!({"version":"concord-install-plan-v1","shell":"id"});
        assert!(validate_plan(&plan, &plan_digest(&plan).unwrap()).is_err());
        assert_eq!(STAGES[0], "revalidate");
        assert_eq!(STAGES[18], "browser_acceptance");
    }
    #[test]
    fn durable_applied_receipt_resumes_without_repeating_the_effect() {
        use std::os::unix::fs::PermissionsExt;
        let path = std::env::current_dir()
            .unwrap()
            .join(format!(".concord-transaction-{}", std::process::id()));
        std::fs::create_dir(&path).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let directory = Directory::from_file(std::fs::File::open(&path).unwrap(), unsafe {
            libc::getuid()
        })
        .unwrap();
        let plan = fixture_plan();
        let hash = plan_digest(&plan).unwrap();
        let mut journal = Journal::create(
            &directory,
            &plan,
            &hash,
            "11111111-1111-4111-8111-111111111111".into(),
            "22222222-2222-4222-8222-222222222222".into(),
        )
        .unwrap();
        assert!(journal
            .step(
                "storage",
                |_| Ok(None),
                || panic!("out-of-order effect"),
                |_| Ok(())
            )
            .is_err());
        assert!(journal
            .step(
                "revalidate",
                |_| Ok(None),
                || Ok(serde_json::json!({"id":"owned"})),
                |_| Err(refused("injected_interruption"))
            )
            .is_err());
        drop(journal);
        let mut resumed = Journal::resume(&directory, &hash).unwrap();
        assert_eq!(resumed.state.operations["revalidate"].phase, Phase::Applied);
        resumed
            .step(
                "revalidate",
                |old| Ok(old.cloned()),
                || panic!("effect repeated"),
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(resumed.state.next, 1);
        let mut lock = Some(directory.lock().unwrap());
        let result: io::Result<()> = resumed.handoff(&directory, &mut lock, |_| {
            assert!(std::process::Command::new(std::env::current_exe()?)
                .args(["--exact", "transaction::tests::handoff_writer_process"])
                .env("CONCORD_TEST_HANDOFF_DIRECTORY", &path)
                .env("CONCORD_TEST_HANDOFF_HASH", &hash)
                .status()?
                .success());
            Err(refused("injected_manager_failure"))
        });
        assert_eq!(result.unwrap_err().to_string(), "injected_manager_failure");
        assert!(lock.is_some());
        assert!(directory.lock().is_err());
        let mut actor = std::process::Command::new("/bin/sleep")
            .arg("30")
            .spawn()
            .unwrap();
        let before = std::time::Instant::now();
        crate::lifecycle::with_stop_snapshot(
            &directory,
            &hash,
            || Ok(()),
            |snapshot| {
                assert_eq!(snapshot.state.plan_hash, hash);
                actor.kill()?;
                actor.wait()?;
                Ok(())
            },
        )
        .unwrap();
        assert!(before.elapsed() < std::time::Duration::from_secs(2));
        assert!(directory.lock().is_err());
        assert_eq!(
            resumed.state.effects["lifecycle:concurrent"]
                .receipt
                .as_ref()
                .unwrap()["child"],
            true
        );
        resumed
            .effect_verified(
                "coordinator:after-handoff",
                serde_json::json!({"parent":true}),
            )
            .unwrap();
        assert!(Journal::resume(&directory, &hash)
            .unwrap()
            .state
            .effects
            .contains_key("lifecycle:concurrent"));
        assert!(Journal::resume(&directory, &"f".repeat(64)).is_err());
        resumed
            .effect_verified(
                &format!("directory:{}", path.display()),
                serde_json::json!({"identity":directory.identity().unwrap()}),
            )
            .unwrap();
        for renamed in [false, true] {
            use sha2::Digest;
            use std::io::Write;
            let leaf = format!("quiescence-{renamed}.json");
            let temporary = format!(".pending-{renamed}");
            let target = path.join(&leaf);
            let target = target.to_str().unwrap();
            let bytes=br#"{"version":"command-fresh-quiescence-v1","transports":{"epoch":"original","settledAt":"2026-09-14T00:00:00Z"}}"#;
            let mut file = directory.create_file(&temporary).unwrap();
            file.write_all(bytes).unwrap();
            file.sync_all().unwrap();
            let identity = crate::Identity::read(&file).unwrap();
            drop(file);
            resumed.effect_intent(&format!("file:{target}")).unwrap();
            resumed.effect_verified(&format!("publication-pending:{target}"),serde_json::json!({"identity":identity,"temporary":temporary,"bytes":bytes.len(),"sha256":format!("{:x}",sha2::Sha256::digest(bytes))})).unwrap();
            if renamed {
                std::fs::rename(path.join(&temporary), target).unwrap();
                directory.sync().unwrap();
            }
            assert!(resumed.state.effects[&format!("file:{target}")]
                .receipt
                .is_none());
            if !renamed {
                let held = path.join("held-original");
                std::fs::rename(path.join(&temporary), &held).unwrap();
                std::fs::write(path.join(&temporary), bytes).unwrap();
                assert!(
                    crate::host_files::retained_document(&resumed, target).is_err(),
                    "same bytes on an unrecorded inode must not be adopted"
                );
                std::fs::remove_file(path.join(&temporary)).unwrap();
                std::fs::rename(&held, path.join(&temporary)).unwrap();
            }
            let (original, retained) = crate::host_files::retained_document(&resumed, target)
                .unwrap()
                .unwrap();
            assert_eq!(original["transports"]["epoch"], "original");
            assert_eq!(retained, bytes);
            crate::host_files::publish_file_owned(
                &mut resumed,
                target,
                &retained,
                0o600,
                (unsafe { libc::getuid() }, unsafe { libc::getgid() }),
                false,
                false,
            )
            .unwrap();
            assert_eq!(
                resumed.state.effects[&format!("file:{target}")].phase,
                Phase::Verified
            );
            assert_eq!(std::fs::read(target).unwrap(), bytes);
        }
        std::fs::remove_dir_all(path).unwrap();
    }
}

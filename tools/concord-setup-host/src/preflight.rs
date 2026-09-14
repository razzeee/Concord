use crate::{host_files, inspection, packages, refused, transaction};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;

pub fn source_file(root: &File, path: &str, uid: u32) -> io::Result<File> {
    let mut parent = root.try_clone()?;
    let parts: Vec<_> = path.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        let name = crate::name(part)?;
        let flags = libc::O_RDONLY
            | libc::O_NOFOLLOW
            | libc::O_CLOEXEC
            | if index + 1 == parts.len() {
                libc::O_NONBLOCK
            } else {
                libc::O_DIRECTORY
            };
        let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        parent = unsafe { File::from_raw_fd(fd) };
        let stat = parent.metadata()?;
        if stat.uid() != uid
            || uid == 0 && stat.mode() & 0o022 != 0
            || index + 1 == parts.len() && (!stat.is_file() || stat.nlink() != 1)
        {
            return Err(refused("source_owner_changed"));
        }
    }
    Ok(parent)
}

pub fn validate_live(plan: &Value, hash: &str, fresh: bool) -> io::Result<File> {
    transaction::validate_plan(plan, hash)?;
    crate::lifecycle::validate_selinux_recipe(plan)?;
    let requested = serde_json::from_value::<Vec<packages::Package>>(plan["packages"].clone())
        .map_err(|_| refused("package_plan_invalid"))?;
    packages::require_lock_protocol(&requested)?;
    if unsafe { libc::geteuid() } != 0 {
        return Err(refused("host_privilege_required"));
    }
    let operator: crate::operator::Operator =
        serde_json::from_value(plan["host"]["operator"].clone())
            .map_err(|_| refused("operator_plan_invalid"))?;
    if fresh
        && (std::env::var("CONCORD_OPERATOR_UID")
            .ok()
            .and_then(|value| value.parse().ok())
            != Some(operator.uid)
            || std::env::var("CONCORD_OPERATOR_GID")
                .ok()
                .and_then(|value| value.parse().ok())
                != Some(operator.gid))
    {
        return Err(refused("operator_binding_changed"));
    }
    if std::fs::read_to_string("/etc/machine-id")?.trim()
        != plan["host"]["machineId"]
            .as_str()
            .ok_or_else(|| refused("machine_identity_missing"))?
    {
        return Err(refused("machine_identity_changed"));
    }
    if fresh
        && std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?.trim()
            != plan["host"]["bootId"]
                .as_str()
                .ok_or_else(|| refused("boot_identity_missing"))?
    {
        return Err(refused("boot_identity_changed"));
    }
    let release = std::fs::read_to_string("/etc/os-release")?;
    let version = release
        .lines()
        .find_map(|line| line.strip_prefix("VERSION_ID="))
        .map(|value| value.trim_matches(['\'', '"']));
    let architecture = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        value => value,
    };
    if version != plan["host"]["release"].as_str()
        || plan["qualification"]["release"] != plan["host"]["release"]
        || plan["host"]["architecture"] != architecture
        || plan["qualification"]["architecture"] != architecture
    {
        return Err(refused("host_recipe_changed"));
    }
    if !release
        .lines()
        .any(|line| line == "ID=fedora" || line == "ID=\"fedora\"")
        || std::fs::read_to_string("/sys/fs/selinux/enforce")?.trim() != "1"
        || !std::path::Path::new("/sys/fs/cgroup/cgroup.controllers").exists()
        || std::thread::available_parallelism()?.get() < 2
    {
        return Err(refused("host_prerequisites_changed"));
    }
    let retained_source = format!(
        "/usr/local/libexec/concord-setup/{}",
        transaction::plan_digest(&plan["source"]["manifest"])?
    );
    let source_owner = if fresh { operator.uid } else { 0 };
    let source = host_files::open_directory(
        if fresh {
            plan["source"]["root"]
                .as_str()
                .ok_or_else(|| refused("source_path_missing"))?
        } else {
            &retained_source
        },
        source_owner,
    )?;
    if source.metadata()?.uid() != source_owner {
        return Err(refused("source_owner_changed"));
    }
    let entries: Vec<crate::snapshot::Entry> =
        serde_json::from_value(plan["source"]["manifest"].clone())
            .map_err(|_| refused("source_manifest_invalid"))?;
    for required in [
        "Dockerfile",
        "compose.yaml",
        "compose.runner-rootless.yaml",
        "pnpm-lock.yaml",
        "scripts/concord-setup/deployment-stage.mjs",
        "scripts/concord-setup/compose.mjs",
        "scripts/concord-setup/application-tool.mjs",
        "scripts/concord-setup/runtime-tool.mjs",
        "scripts/concord-setup/trusted-inspection.mjs",
        "scripts/concord-setup/pilot-service.mjs",
        "scripts/concord-setup/plan.mjs",
        "scripts/concord-setup/qualification.mjs",
        "scripts/concord-setup/qualification-files.mjs",
        "scripts/concord-setup/images.mjs",
        "scripts/concord-setup/build-task.mjs",
        "scripts/concord-setup/owned-launch.mjs",
        "scripts/concord-setup/docker-launch.mjs",
        "scripts/concord-setup/fixture-storage.mjs",
        "scripts/concord-setup/emergency-gate.mjs",
        "scripts/concord-setup/emergency-gate.d.mts",
        "tests/fixtures/concord-pilot.mjs",
        "scripts/concord-setup/providers.mjs",
        "scripts/check-command-runtime-config.mjs",
        "scripts/check-runner-host.mjs",
        "scripts/runner-podman-containers.conf",
        "scripts/concord-setup/qualified-fedora.json",
        "scripts/concord-setup/forgejo.ini",
        "scripts/concord-setup/concord-runner.cil",
        "tools/concord-setup-host/Cargo.lock",
    ] {
        if !entries.iter().any(|entry| entry.path == required) {
            return Err(refused("source_bundle_incomplete"));
        }
    }
    let mut recipe_bytes = None;
    for entry in &entries {
        let file = source_file(&source, &entry.path, source_owner)?;
        if file.metadata()?.len() != entry.bytes || entry.bytes > 33554432 {
            return Err(refused("source_size_changed"));
        }
        let mut bytes = Vec::new();
        file.take(33554433).read_to_end(&mut bytes)?;
        if format!("{:x}", Sha256::digest(&bytes)) != entry.sha256 {
            return Err(refused("source_content_changed"));
        }
        if entry.path == "scripts/concord-setup/qualified-fedora.json" {
            recipe_bytes = Some(bytes);
        }
    }
    let recipe_bytes = recipe_bytes.ok_or_else(|| refused("qualification_file_missing"))?;
    let recipes: Value =
        serde_json::from_slice(&recipe_bytes).map_err(|_| refused("qualification_file_invalid"))?;
    #[cfg(not(feature = "qualification-guest"))]
    if !recipes["recipes"]
        .as_array()
        .is_some_and(|rows| rows.contains(&plan["qualification"]))
    {
        return Err(refused("qualification_not_in_snapshot"));
    }
    let q = &plan["qualification"];
    let kernel = std::fs::read_to_string("/proc/sys/kernel/osrelease")?;
    if plan["host"]["kernel"] != kernel.trim() {
        return Err(refused("qualification_kernel_changed"));
    }
    #[cfg(not(feature = "qualification-guest"))]
    if q["evidence"]["host"]["kernel"] != kernel.trim() {
        return Err(refused("qualification_kernel_changed"));
    }
    #[cfg(feature = "qualification-guest")]
    {
        if recipes["recipes"].as_array().is_none_or(|r| !r.is_empty()) {
            return Err(refused("qualification_guest_requires_empty_recipes"));
        }
        crate::guest_authority::validate(plan, hash)?;
    }
    crate::space::validate(plan)?;
    let build_manifest = Value::Array(
        plan["source"]["manifest"]
            .as_array()
            .ok_or_else(|| refused("source_manifest_invalid"))?
            .iter()
            .filter(|entry| entry["path"] != "scripts/concord-setup/qualified-fedora.json")
            .cloned()
            .collect(),
    );
    if q["sourceHash"] != transaction::plan_digest(&build_manifest)? {
        return Err(refused("qualification_source_changed"));
    }
    #[cfg(not(feature = "qualification-guest"))]
    crate::qualification::validate(q)?;
    let actual = inspection::plan_filesystems(plan)?;
    let installed_packages = packages::installed()?;
    packages::verify_required(&plan["qualification"]["packages"], &installed_packages)?;
    validate_storage_reservations(plan)?;
    let state = if fresh {
        None
    } else {
        let directory = host_files::root_directory("/var/lib/concord/install/concord-pilot")?;
        Some(transaction::Journal::resume(&directory, hash)?.state)
    };
    let mut remaining = reservation_budgets(plan, state.as_ref())?;
    if state.as_ref().is_some_and(|state| {
        !state
            .operations
            .get("storage")
            .is_some_and(|operation| operation.phase == transaction::Phase::Verified)
    }) {
        let allocated = recorded_backing_allocation(hash)?;
        let filesystem = plan["host"]["filesystems"]["backing"]["filesystem"]
            .as_str()
            .ok_or_else(|| refused("storage_identity_invalid"))?;
        let budget = remaining
            .get_mut(filesystem)
            .ok_or_else(|| refused("storage_identity_invalid"))?;
        *budget = budget
            .checked_sub(allocated)
            .ok_or_else(|| refused("storage_budget_invalid"))?;
    }
    for role in ["backing", "source", "build", "application"] {
        if actual[role]["filesystem"] != plan["host"]["filesystems"][role]["filesystem"] {
            return Err(refused("storage_identity_changed"));
        }
    }
    for row in plan["storage"]["reservations"]
        .as_array()
        .ok_or_else(|| refused("storage_reservations_missing"))?
    {
        let fs = row["filesystem"]
            .as_str()
            .ok_or_else(|| refused("storage_identity_invalid"))?;
        let available = actual
            .as_object()
            .unwrap()
            .values()
            .filter(|value| value["filesystem"] == fs)
            .filter_map(|value| value["available"].as_u64())
            .min()
            .ok_or_else(|| refused("storage_identity_changed"))?;
        if available < remaining[fs] {
            return Err(refused("storage_space_changed"));
        }
    }
    if fresh {
        let mut expected: Vec<_> = plan["host"]["packages"]
            .as_array()
            .ok_or_else(|| refused("package_observation_missing"))?
            .iter()
            .map(|pkg| {
                format!(
                    "{}\t{}",
                    pkg["name"].as_str().unwrap_or(""),
                    pkg["nevra"].as_str().unwrap_or("")
                )
            })
            .collect();
        expected.sort();
        if installed_packages != expected {
            return Err(refused("package_database_changed"));
        }
        for path in [
            "/var/lib/concord",
            "/etc/concord",
            "/srv/concord-runner",
            "/srv/concord-workspaces",
        ] {
            match std::fs::symlink_metadata(path) {
                Ok(_) => return Err(refused("reserved_resource_exists")),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
        }
    }
    Ok(source)
}

fn recorded_backing_allocation(hash: &str) -> io::Result<u64> {
    let directory = host_files::root_directory("/var/lib/concord/install/concord-pilot")?;
    let state = match directory.read_file("storage-transaction.json", false) {
        Ok(file) => {
            let mut bytes = Vec::new();
            file.take(1048577).read_to_end(&mut bytes)?;
            serde_json::from_slice::<crate::storage::StorageState>(&bytes)
                .map_err(|_| refused("storage_transaction_invalid"))?
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    };
    if state.journal.plan_hash != hash || state.journal.bytes != 17179869184 {
        return Err(refused("storage_transaction_changed"));
    }
    let Some(expected) = state.journal.backing else {
        return Ok(0);
    };
    let parent = host_files::root_directory("/var/lib/concord")?;
    if !state.journal.parent.same_object(&parent.identity()?) {
        return Err(refused("storage_parent_changed"));
    }
    let file = parent.read_matching_file("workspaces.xfs", &expected)?;
    let metadata = file.metadata()?;
    if metadata.len() > 17179869184 {
        return Err(refused("storage_backing_size_changed"));
    }
    Ok(metadata
        .blocks()
        .checked_mul(512)
        .ok_or_else(|| refused("storage_backing_size_invalid"))?
        .min(17179869184))
}

fn validate_storage_reservations(plan: &Value) -> io::Result<()> {
    let totals = reservation_budgets(plan, None)?;
    let rows = plan["storage"]["reservations"]
        .as_array()
        .ok_or_else(|| refused("storage_reservations_missing"))?;
    if rows.len() != totals.len() {
        return Err(refused("storage_reservation_changed"));
    }
    let mut seen = std::collections::BTreeSet::new();
    for row in rows {
        let key = row["filesystem"]
            .as_str()
            .ok_or_else(|| refused("storage_reservation_invalid"))?;
        if !seen.insert(key) || totals.get(key).copied() != row["required"].as_u64() {
            return Err(refused("storage_reservation_changed"));
        }
    }
    Ok(())
}

fn reservation_budgets(
    plan: &Value,
    state: Option<&transaction::State>,
) -> io::Result<std::collections::BTreeMap<String, u64>> {
    let complete = |stage| {
        state
            .and_then(|state| state.operations.get(stage))
            .is_some_and(|operation| operation.phase == transaction::Phase::Verified)
    };
    let mut totals = std::collections::BTreeMap::<String, u64>::new();
    for (key, bytes, completed, retained) in [
        ("backing", Some(17179869184_u64), complete("storage"), 0),
        (
            "source",
            Some(36507222016_u64),
            complete("mounts"),
            2147483648,
        ),
        (
            "build",
            plan["qualification"]["buildBytes"].as_u64(),
            complete("images"),
            0,
        ),
        (
            "application",
            plan["qualification"]["applicationBytes"].as_u64(),
            complete("infrastructure"),
            0,
        ),
    ] {
        let filesystem = plan["host"]["filesystems"][key]["filesystem"]
            .as_str()
            .ok_or_else(|| refused("storage_observation_missing"))?;
        let bytes = bytes
            .filter(|value| *value > 0)
            .ok_or_else(|| refused("storage_budget_unqualified"))?;
        let bytes = if completed { retained } else { bytes };
        let total = totals.entry(filesystem.into()).or_default();
        *total = total
            .checked_add(bytes)
            .ok_or_else(|| refused("storage_budget_overflow"))?;
    }
    Ok(totals)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn privileged_validation_does_not_trust_client_reservation_totals() {
        let filesystems = serde_json::json!({"backing":{"filesystem":"shared"},"source":{"filesystem":"shared"},"build":{"filesystem":"shared"},"application":{"filesystem":"docker"}});
        let mut plan = serde_json::json!({"host":{"filesystems":filesystems},"qualification":{"buildBytes":1073741824,"applicationBytes":2147483648_u64},"storage":{"reservations":[{"filesystem":"shared","required":54760833024_u64},{"filesystem":"docker","required":2147483648_u64}]}});
        validate_storage_reservations(&plan).unwrap();
        plan["storage"]["reservations"][0]["required"] = serde_json::json!(0);
        assert!(validate_storage_reservations(&plan).is_err());
    }
    #[test]
    fn resume_budgets_only_pending_installer_allocations_and_retains_headroom() {
        let filesystem = serde_json::json!({"filesystem":"shared"});
        let plan = serde_json::json!({"host":{"filesystems":{"backing":filesystem,"source":filesystem,"build":filesystem,"application":filesystem}},"qualification":{"buildBytes":1073741824,"applicationBytes":2147483648_u64}});
        let mut state: transaction::State = serde_json::from_value(serde_json::json!({"version":"concord-install-state-v1","plan_hash":"unused","source_hash":"unused","installation_id":"unused","boot_id":"unused","sequence":1,"next":0,"operations":{},"effects":{},"identities":{},"acceptance":null})).unwrap();
        assert_eq!(
            reservation_budgets(&plan, Some(&state)).unwrap()["shared"],
            56908316672
        );
        for stage in ["storage", "mounts", "images", "infrastructure"] {
            state.operations.insert(
                stage.into(),
                transaction::Operation {
                    phase: transaction::Phase::Verified,
                    receipt: Some(serde_json::json!({"verified":true})),
                    reason: None,
                },
            );
        }
        assert_eq!(
            reservation_budgets(&plan, Some(&state)).unwrap()["shared"],
            2147483648
        );
        state.operations.get_mut("images").unwrap().phase = transaction::Phase::Applied;
        assert_eq!(
            reservation_budgets(&plan, Some(&state)).unwrap()["shared"],
            3221225472
        );
    }
}

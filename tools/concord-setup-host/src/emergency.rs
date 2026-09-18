use crate::{host_files, installed, refused, transaction::Journal, Directory};
use serde_json::{json, Value};
use std::{
    io::{self, Write},
    os::{fd::AsRawFd, unix::fs::PermissionsExt},
};

pub const ROOT: &str = "/etc/concord/deployments/concord-pilot/maintenance/emergency";

pub fn initialize(journal: &mut Journal<'_>) -> io::Result<()> {
    host_files::owned_directory(
        journal,
        "/etc/concord/deployments/concord-pilot/maintenance",
        0o755,
    )?;
    host_files::owned_directory(journal, ROOT, 0o755)?;
    host_files::publish_file(
        journal,
        &format!("{ROOT}/scope.json"),
        &serde_json::to_vec(
            &json!({"version":"concord-emergency-v1","installationId":journal.state.installation_id}),
        )?,
        0o644,
        0,
        false,
        false,
    )?;
    Ok(())
}

fn marker(dir: &Directory, name: &str, bytes: &[u8]) -> io::Result<()> {
    let temporary = format!(
        ".emergency-{}",
        std::fs::read_to_string("/proc/sys/kernel/random/uuid")?.trim()
    );
    let mut file = dir.create_file(&temporary)?;
    file.write_all(bytes)?;
    file.set_permissions(std::fs::Permissions::from_mode(0o644))?;
    file.sync_all()?;
    let from = crate::name(&temporary)?;
    let to = crate::name(name)?;
    if unsafe {
        libc::renameat2(
            dir.file.as_raw_fd(),
            from.as_ptr(),
            dir.file.as_raw_fd(),
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    dir.sync()
}

pub(crate) fn read_at(dir: &Directory, installation: &str) -> io::Result<Value> {
    let scope = installed::read_json(dir, "scope.json")?;
    if scope != json!({"version":"concord-emergency-v1","installationId":installation}) {
        return Err(refused("emergency_scope_changed"));
    }
    let mut generation = 0_u64;
    for entry in std::fs::read_dir(format!("/proc/self/fd/{}", dir.file.as_raw_fd()))? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name
            .to_str()
            .ok_or_else(|| refused("emergency_marker_invalid"))?;
        if let Some(number) = name.strip_prefix("stop-") {
            if number.len() != 20 || !number.bytes().all(|byte| byte.is_ascii_digit()) {
                return Err(refused("emergency_marker_invalid"));
            }
            let value = number
                .parse::<u64>()
                .ok()
                .filter(|value| *value > 0 && *value <= 9007199254740991)
                .ok_or_else(|| refused("emergency_marker_invalid"))?;
            dir.read_file(name, false)?; // Includes unfinished, root-owned stop intents.
            generation = generation.max(value);
        }
    }
    let active = if generation == 0 {
        false
    } else {
        match installed::read_json(dir, &format!("clear-{generation:020}")) {
            Ok(value) => value != json!({"installationId":installation,"generation":generation}),
            Err(error) if error.kind() == io::ErrorKind::NotFound => true,
            Err(error) => return Err(error),
        }
    };
    Ok(json!({"installationId":installation,"generation":generation,"active":active}))
}

pub fn read(installation: &str) -> io::Result<Value> {
    read_at(&host_files::root_directory(ROOT)?, installation)
}
pub fn status(journal: &Journal<'_>) -> io::Result<Value> {
    if !journal
        .state
        .effects
        .contains_key(&format!("file:{ROOT}/scope.json"))
    {
        return Ok(
            json!({"installationId":journal.state.installation_id,"generation":0,"active":false,"initialized":false}),
        );
    }
    read(&journal.state.installation_id)
}
pub fn require_open(installation: &str) -> io::Result<()> {
    require_open_at(&host_files::root_directory(ROOT)?, installation)
}
pub(crate) fn require_open_at(dir: &Directory, installation: &str) -> io::Result<()> {
    if read_at(dir, installation)?["active"] == true {
        return Err(refused("emergency_stop_active"));
    }
    Ok(())
}
pub(crate) fn raise_at(dir: &Directory, installation: &str) -> io::Result<Value> {
    let _lock = dir.lock_named("emergency.lock", true)?;
    let old = read_at(dir, installation)?;
    let generation = old["generation"]
        .as_u64()
        .unwrap()
        .checked_add(1)
        .filter(|value| *value <= 9007199254740991)
        .ok_or_else(|| refused("emergency_generation_exhausted"))?;
    // Creating the named intent closes readers immediately, even if interrupted
    // before content publication. Only root can create entries in this scope.
    let file = dir.create_file(&format!("stop-{generation:020}"))?;
    file.sync_all()?;
    dir.sync()?;
    Ok(json!({"installationId":installation,"generation":generation,"active":true}))
}
pub fn raise(installation: &str) -> io::Result<Value> {
    raise_at(&host_files::root_directory(ROOT)?, installation)
}
pub(crate) fn clear_at(dir: &Directory, installation: &str, expected: u64) -> io::Result<()> {
    let _lock = dir.lock_named("emergency.lock", true)?;
    let current = read_at(dir, installation)?;
    if current["generation"] != expected || current["active"] != true {
        return Err(refused("emergency_generation_changed"));
    }
    marker(
        dir,
        &format!("clear-{expected:020}"),
        &serde_json::to_vec(&json!({"installationId":installation,"generation":expected}))?,
    )
}
pub fn clear(installation: &str, expected: u64) -> io::Result<()> {
    clear_at(&host_files::root_directory(ROOT)?, installation, expected)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stop_intents_are_durable_without_the_transaction_lock_and_clear_is_generation_bound() {
        let nonce = std::fs::read_to_string("/proc/sys/kernel/random/uuid").unwrap();
        let path = std::env::temp_dir().join(format!("concord-emergency-{}", nonce.trim()));
        std::fs::create_dir(&path).unwrap();
        let dir = Directory::from_file(std::fs::File::open(&path).unwrap(), unsafe {
            libc::getuid()
        })
        .unwrap();
        let id = "11111111-1111-4111-8111-111111111111";
        let mut scope = dir.create_file("scope.json").unwrap();
        scope
            .write_all(
                &serde_json::to_vec(&json!({"version":"concord-emergency-v1","installationId":id}))
                    .unwrap(),
            )
            .unwrap();
        scope.sync_all().unwrap();
        let _transaction = dir.lock_named("transaction.lock", false).unwrap();
        let first = raise_at(&dir, id).unwrap();
        assert_eq!(first["generation"], 1);
        assert_eq!(read_at(&dir, id).unwrap()["active"], true);
        // A second monitor event during revalidation invalidates the earlier approval.
        assert_eq!(raise_at(&dir, id).unwrap()["generation"], 2);
        assert!(clear_at(&dir, id, 1).is_err());
        assert_eq!(read_at(&dir, id).unwrap()["active"], true);
        clear_at(&dir, id, 2).unwrap();
        assert_eq!(read_at(&dir, id).unwrap()["active"], false);
        assert!(clear_at(&dir, id, 2).is_err());
        // Creation of an empty stop intent is itself closed, not a missing state.
        dir.create_file("stop-00000000000000000003").unwrap();
        dir.sync().unwrap();
        assert_eq!(read_at(&dir, id).unwrap()["active"], true);
        std::fs::remove_dir_all(path).unwrap();
    }
}

use crate::{name, Directory};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{MetadataExt, PermissionsExt};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    pub path: String,
    pub bytes: u64,
    pub mode: u32,
    pub sha256: String,
}

pub fn install_snapshot(
    source: &File,
    destination: &Directory,
    manifest: &[Entry],
    expected: &str,
    operator_uid: u32,
) -> io::Result<()> {
    let source_owner = source.metadata()?.uid();
    if source_owner == 0 || source_owner != operator_uid || !source.metadata()?.is_dir() {
        return Err(io::Error::other("snapshot_source_owner_invalid"));
    }
    let actual = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&serde_json::to_value(manifest)?)?)
    );
    if actual != expected
        || manifest.is_empty()
        || manifest.len() > 10000
        || manifest.windows(2).any(|pair| pair[0].path >= pair[1].path)
    {
        return Err(io::Error::other("snapshot_manifest_invalid"));
    }
    if manifest.iter().any(|entry| {
        entry.bytes > 33554432 || ![0o644, 0o755].contains(&entry.mode) || entry.sha256.len() != 64
    }) || manifest.iter().map(|entry| entry.bytes).sum::<u64>() > 1073741824
    {
        return Err(io::Error::other("snapshot_bounds_invalid"));
    }
    let stage_name = format!("staging-{expected}");
    let stage = destination.create_directory(&stage_name, 0o755)?;
    for entry in manifest {
        let parts: Vec<_> = entry.path.split('/').collect();
        for component in &parts {
            name(component)?;
        }
        let mut source_parent = source.try_clone()?;
        let mut target_parent = stage.open_self()?;
        for component in &parts[..parts.len() - 1] {
            let component_c = name(component)?;
            let fd = unsafe {
                libc::openat(
                    source_parent.as_raw_fd(),
                    component_c.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            source_parent = unsafe { File::from_raw_fd(fd) };
            if source_parent.metadata()?.uid() != source_owner {
                return Err(io::Error::other("snapshot_source_owner_invalid"));
            }
            target_parent = match target_parent.create_directory(component, 0o755) {
                Ok(directory) => directory,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    target_parent.open(component)?
                }
                Err(error) => return Err(error),
            };
        }
        let filename = parts.last().unwrap();
        let component = name(filename)?;
        let fd = unsafe {
            libc::openat(
                source_parent.as_raw_fd(),
                component.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let input = unsafe { File::from_raw_fd(fd) };
        let stat = input.metadata()?;
        if !stat.is_file()
            || stat.uid() != source_owner
            || stat.nlink() != 1
            || stat.len() != entry.bytes
        {
            return Err(io::Error::other("snapshot_input_invalid"));
        }
        let mut bytes = Vec::new();
        input.take(entry.bytes + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != entry.bytes
            || format!("{:x}", Sha256::digest(&bytes)) != entry.sha256
        {
            return Err(io::Error::other("snapshot_content_changed"));
        }
        let mut output = target_parent.create_file(filename)?;
        output.write_all(&bytes)?;
        output.set_permissions(std::fs::Permissions::from_mode(entry.mode))?;
        output.sync_all()?;
    }
    stage.sync()?;
    destination.publish_directory(&stage_name, expected)
}

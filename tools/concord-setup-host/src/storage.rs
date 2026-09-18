use crate::mounts::{mount_xfs, LoopDevice};
use crate::{preallocate_new_file, refused, Directory, Identity, StorageJournal, StorageStage};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::FileExt;
use std::os::unix::fs::MetadataExt;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Geometry {
    pub uuid: String,
    pub bytes: u64,
    pub block_size: u32,
    pub ag_count: u32,
    pub ag_blocks: u32,
    pub log_blocks: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LoopBinding {
    pub number: u32,
    pub device: u64,
    pub inode: u64,
    pub backing: Identity,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StorageState {
    pub journal: StorageJournal,
    pub binding: Option<LoopBinding>,
    pub geometry: Option<Geometry>,
    #[serde(default)]
    pub mount_target: Option<Identity>,
}

fn uuid_bytes(uuid: &str) -> io::Result<[u8; 16]> {
    if uuid.len() != 36 || [8, 13, 18, 23].iter().any(|i| uuid.as_bytes()[*i] != b'-') {
        return Err(refused("filesystem_uuid_invalid"));
    }
    let compact = uuid.replace('-', "");
    if compact.len() != 32
        || !compact
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(refused("filesystem_uuid_invalid"));
    }
    let mut result = [0; 16];
    for (index, value) in result.iter_mut().enumerate() {
        *value = u8::from_str_radix(&compact[index * 2..index * 2 + 2], 16)
            .map_err(|_| refused("filesystem_uuid_invalid"))?;
    }
    Ok(result)
}

fn verify_persistent_unchanged(expected: &Identity, file: &File) -> io::Result<()> {
    let actual = Identity::read(file)?;
    if !expected.same_object(&actual)
        || expected.modified != actual.modified
        || expected.changed != actual.changed
    {
        return Err(refused("resource_contents_changed"));
    }
    Ok(())
}

pub trait ReadAt {
    fn read_at_exact(&self, bytes: &mut [u8], offset: u64) -> io::Result<()>;
}
impl ReadAt for File {
    fn read_at_exact(&self, bytes: &mut [u8], offset: u64) -> io::Result<()> {
        self.read_exact_at(bytes, offset)
    }
}

pub fn inspect_geometry(backing: &impl ReadAt, uuid: &str) -> io::Result<Option<Geometry>> {
    let expected = uuid_bytes(uuid)?;
    let mut header = [0; 512];
    backing.read_at_exact(&mut header, 0)?;
    if header.iter().all(|byte| *byte == 0) {
        return Ok(None);
    }
    let u32_at = |offset| u32::from_be_bytes(header[offset..offset + 4].try_into().unwrap());
    if &header[..4] != b"XFSB" || header[32..48] != expected || header[126] != 0 {
        return Err(refused("filesystem_signature_conflict"));
    }
    let geometry = Geometry {
        uuid: uuid.into(),
        bytes: u64::from_be_bytes(header[8..16].try_into().unwrap())
            .checked_mul(u64::from(u32_at(4)))
            .ok_or_else(|| refused("filesystem_geometry_invalid"))?,
        block_size: u32_at(4),
        ag_count: u32_at(88),
        ag_blocks: u32_at(84),
        log_blocks: u32_at(96),
    };
    if geometry.bytes != 17179869184
        || geometry.block_size != 4096
        || geometry.ag_count != 4
        || geometry.ag_blocks != 1048576
        || geometry.log_blocks != 16384
        || u16::from_be_bytes(header[102..104].try_into().unwrap()) != 512
        || u16::from_be_bytes(header[104..106].try_into().unwrap()) != 512
    {
        return Err(refused("filesystem_geometry_invalid"));
    }
    for group in 1..geometry.ag_count {
        let mut secondary = [0; 512];
        backing.read_at_exact(
            &mut secondary,
            u64::from(group) * u64::from(geometry.ag_blocks) * u64::from(geometry.block_size),
        )?;
        if secondary[..48] != header[..48] || secondary[84..108] != header[84..108] {
            return Err(refused("filesystem_secondary_superblock_invalid"));
        }
    }
    Ok(Some(geometry))
}

fn run_xfs_tool(kind: &str, uuid: &str, target: &LoopDevice) -> io::Result<()> {
    uuid_bytes(uuid)?;
    let directory = Directory::root()?.open("usr")?.open("sbin")?;
    let executable = directory.read_file(
        if kind == "format" {
            "mkfs.xfs"
        } else if kind == "signature" {
            "blkid"
        } else {
            "xfs_repair"
        },
        false,
    )?;
    let mut magic = [0; 4];
    executable.read_exact_at(&mut magic, 0)?;
    if magic != [0x7f, b'E', b'L', b'F'] {
        return Err(refused("xfs_tool_not_native"));
    }
    let descriptor = unsafe { libc::fcntl(executable.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 10) };
    if descriptor < 0 {
        return Err(io::Error::last_os_error());
    }
    let executable = unsafe { File::from_raw_fd(descriptor) };
    let target_descriptor = target.descriptor();
    let mut command = Command::new(format!("/proc/self/fd/{descriptor}"));
    if kind == "format" {
        command.args([
            "-b",
            "size=4096",
            "-s",
            "size=512",
            "-i",
            "size=512",
            "-d",
            "agcount=4",
            "-l",
            "size=64m",
            "-m",
            &format!("uuid={uuid},crc=1,reflink=1"),
            "/proc/self/fd/3",
        ]);
    } else if kind == "signature" {
        command.args(["-p", "/proc/self/fd/3"]);
    } else {
        command.args(["-n", "/proc/self/fd/3"]);
    }
    command
        .env_clear()
        .env("PATH", "/usr/bin:/usr/sbin:/bin:/sbin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        command.pre_exec(move || {
            if libc::setpgid(0, 0) != 0
                || libc::dup2(target_descriptor, 3) < 0
                || libc::fcntl(3, libc::F_SETFD, 0) < 0
                || libc::fcntl(descriptor, libc::F_SETFD, 0) < 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    let deadline = Instant::now() + Duration::from_secs(600);
    loop {
        if let Some(status) = child.try_wait()? {
            drop(executable);
            if if kind == "signature" {
                status.code() != Some(2)
            } else {
                !status.success()
            } {
                return Err(refused("xfs_tool_failed"));
            }
            return Ok(());
        }
        if Instant::now() >= deadline {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.wait();
            return Err(refused("xfs_tool_timeout"));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

impl StorageState {
    fn persist(&mut self, directory: &Directory) -> io::Result<()> {
        self.journal.sequence = self
            .journal
            .sequence
            .checked_add(1)
            .ok_or_else(|| refused("journal_sequence_invalid"))?;
        directory.publish(
            "storage-transaction.json",
            &serde_json::to_vec(self)?,
            self.journal.sequence,
        )
    }

    pub fn provision(
        &mut self,
        parent: &Directory,
        journal: &Directory,
        mountpoint: &File,
    ) -> io::Result<()> {
        if self.journal.stage == StorageStage::Mounted {
            return self.reattach(parent, journal, mountpoint);
        }
        if self.journal.version != "concord-install-storage-v1"
            || self.journal.plan_hash.len() != 64
            || !self
                .journal
                .plan_hash
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(refused("storage_journal_invalid"));
        }
        uuid_bytes(&self.journal.filesystem_uuid)?;
        // A pre-existing unrecorded inode is never an allocation/format target.
        let file = if self.journal.stage == StorageStage::FileIntent {
            if self.journal.backing.is_some()
                || !self.journal.parent.same_object(&parent.identity()?)
                || self.journal.bytes != 17179869184
            {
                return Err(refused("backing_intent_invalid"));
            }
            self.persist(journal)?;
            let file = parent.create_file("workspaces.xfs")?;
            self.journal.backing = Some(Identity::read(&file)?);
            self.journal.stage = StorageStage::FileCreated;
            self.persist(journal)?;
            file
        } else {
            parent.read_file("workspaces.xfs", true)?
        };
        let mut backing = self
            .journal
            .backing
            .as_ref()
            .ok_or_else(|| refused("backing_identity_missing"))?
            .clone();
        if !backing.same_object(&Identity::read(&file)?) {
            return Err(refused("backing_identity_changed"));
        }
        if self.journal.stage == StorageStage::FileCreated {
            preallocate_new_file(&file, &backing, self.journal.bytes)?;
            backing = Identity::read(&file)?;
            self.journal.backing = Some(backing.clone());
            self.journal.stage = StorageStage::Allocated;
            self.persist(journal)?;
        }
        let device = self.bind_device(&file, &backing, journal)?;
        let geometry = inspect_geometry(&file, &self.journal.filesystem_uuid)?;
        match self.journal.stage {
            StorageStage::Allocated => {
                verify_persistent_unchanged(&backing, &file)?;
                if geometry.is_some() {
                    return Err(refused("format_without_intent"));
                }
                run_xfs_tool("signature", &self.journal.filesystem_uuid, &device)?;
                self.journal.stage = StorageStage::FormatIntent;
                self.persist(journal)?;
                device.verify_attached_persistent(&file, &backing, self.journal.bytes)?;
                run_xfs_tool("format", &self.journal.filesystem_uuid, &device)?;
            }
            StorageStage::FormatIntent if geometry.is_some() => {}
            StorageStage::Formatted | StorageStage::Mounted
                if geometry.is_some() && geometry == self.geometry => {}
            _ => return Err(refused("format_outcome_ambiguous")),
        }
        device.verify_attached_persistent(&file, &backing, self.journal.bytes)?;
        let expected_device = libc::makedev(7, device.number);
        let mounted = if self.journal.stage == StorageStage::Mounted {
            if mountpoint.metadata()?.dev() != expected_device {
                let target = self
                    .mount_target
                    .as_ref()
                    .ok_or_else(|| refused("workspace_mount_target_missing"))?;
                if !target.same_object(&Identity::read(mountpoint)?) {
                    return Err(refused("workspace_mount_target_changed"));
                }
                mount_xfs(&device, mountpoint)?
            } else {
                mountpoint.try_clone()?
            }
        } else if self.journal.stage == StorageStage::Formatted
            && mountpoint.metadata()?.dev() == expected_device
            && crate::quota::verify_mount(mountpoint, &self.journal.filesystem_uuid).is_ok()
        {
            if self.mount_target.is_none() {
                return Err(refused("workspace_mount_target_missing"));
            }
            self.journal.stage = StorageStage::Mounted;
            self.persist(journal)?;
            mountpoint.try_clone()?
        } else {
            run_xfs_tool("inspect", &self.journal.filesystem_uuid, &device)?;
            self.geometry = Some(
                inspect_geometry(&file, &self.journal.filesystem_uuid)?
                    .ok_or_else(|| refused("format_unverified"))?,
            );
            self.journal.stage = StorageStage::Formatted;
            self.persist(journal)?;
            if let Some(target) = &self.mount_target {
                if !target.same_object(&Identity::read(mountpoint)?) {
                    return Err(refused("workspace_mount_target_changed"));
                }
            } else {
                self.mount_target = Some(Identity::read(mountpoint)?);
                self.persist(journal)?;
            }
            let mounted = mount_xfs(&device, mountpoint)?;
            if mounted.metadata()?.dev() != expected_device {
                return Err(refused("workspace_mount_device_changed"));
            }
            self.journal.stage = StorageStage::Mounted;
            self.persist(journal)?;
            mounted
        };
        if mounted.metadata()?.dev() != expected_device {
            return Err(refused("workspace_mount_device_changed"));
        }
        crate::quota::verify_mount(&mounted, &self.journal.filesystem_uuid)?;
        Ok(())
    }

    fn bind_device(
        &mut self,
        file: &File,
        backing: &Identity,
        journal: &Directory,
    ) -> io::Result<LoopDevice> {
        if let Some(binding) = &self.binding {
            if !binding.backing.same_object(backing) || binding.bytes != self.journal.bytes {
                return Err(refused("loop_identity_changed"));
            }
        } else if self.journal.stage != StorageStage::Allocated {
            return Err(refused("loop_receipt_missing"));
        }
        let device = match LoopDevice::find_attached(file, backing, self.journal.bytes)? {
            Some(device) => device,
            None => LoopDevice::candidate()?,
        };
        self.binding = Some(LoopBinding {
            number: device.number,
            device: device.identity.device,
            inode: device.identity.inode,
            backing: backing.clone(),
            bytes: self.journal.bytes,
        });
        self.persist(journal)?;
        device.reattach(file, backing, self.journal.bytes)?;
        Ok(device)
    }

    pub fn reattach(
        &mut self,
        parent: &Directory,
        journal: &Directory,
        mountpoint: &File,
    ) -> io::Result<()> {
        if self.journal.version != "concord-install-storage-v1"
            || self.journal.bytes != 17179869184
            || self.journal.stage != StorageStage::Mounted
            || self.journal.backing.is_none()
            || self.binding.is_none()
            || self.geometry.is_none()
        {
            return Err(refused("storage_recovery_not_mounted"));
        }
        if !self.journal.parent.same_object(&parent.identity()?) {
            return Err(refused("storage_parent_changed"));
        }
        let file = parent.read_file("workspaces.xfs", true)?;
        let backing = self
            .journal
            .backing
            .as_ref()
            .ok_or_else(|| refused("backing_identity_missing"))?
            .clone();
        if !backing.same_object(&Identity::read(&file)?) {
            return Err(refused("backing_identity_changed"));
        }
        if file.metadata()?.len() != self.journal.bytes
            || inspect_geometry(&file, &self.journal.filesystem_uuid)? != self.geometry
        {
            return Err(refused("storage_persistent_identity_changed"));
        }
        let device = self.bind_device(&file, &backing, journal)?;
        let expected_device = libc::makedev(7, device.number);
        let mounted = if mountpoint.metadata()?.dev() != expected_device {
            let target = self
                .mount_target
                .as_ref()
                .ok_or_else(|| refused("workspace_mount_target_missing"))?;
            if !target.same_object(&Identity::read(mountpoint)?) {
                return Err(refused("workspace_mount_target_changed"));
            }
            let mounted = mount_xfs(&device, mountpoint)?;
            if mounted.metadata()?.dev() != expected_device {
                return Err(refused("workspace_mount_device_changed"));
            }
            mounted
        } else {
            mountpoint.try_clone()?
        };
        crate::quota::verify_mount(&mounted, &self.journal.filesystem_uuid)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filesystem_uuid_is_fixed_data_not_tool_arguments() {
        assert_eq!(
            uuid_bytes("11111111-1111-4111-8111-111111111111").unwrap(),
            [
                0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x41, 0x11, 0x81, 0x11, 0x11, 0x11, 0x11, 0x11,
                0x11, 0x11
            ]
        );
        assert!(uuid_bytes("-f /dev/sda").is_err());
        assert!(uuid_bytes("11111111-1111-4111-8111-11111111111/").is_err());
    }

    #[test]
    fn format_recovery_checks_every_superblock_without_allocating_a_backing_file() {
        struct Image {
            corrupt: bool,
        }
        impl ReadAt for Image {
            fn read_at_exact(&self, bytes: &mut [u8], offset: u64) -> io::Result<()> {
                bytes.fill(0);
                bytes[..4].copy_from_slice(b"XFSB");
                bytes[4..8].copy_from_slice(&4096_u32.to_be_bytes());
                bytes[8..16].copy_from_slice(&4194304_u64.to_be_bytes());
                bytes[32..48]
                    .copy_from_slice(&uuid_bytes("11111111-1111-4111-8111-111111111111").unwrap());
                bytes[84..88].copy_from_slice(&1048576_u32.to_be_bytes());
                bytes[88..92].copy_from_slice(&4_u32.to_be_bytes());
                bytes[96..100].copy_from_slice(&16384_u32.to_be_bytes());
                bytes[102..104].copy_from_slice(&512_u16.to_be_bytes());
                bytes[104..106].copy_from_slice(&512_u16.to_be_bytes());
                if self.corrupt && offset > 0 {
                    bytes[32] ^= 1;
                }
                Ok(())
            }
        }
        assert!(inspect_geometry(
            &Image { corrupt: false },
            "11111111-1111-4111-8111-111111111111"
        )
        .unwrap()
        .is_some());
        assert!(inspect_geometry(
            &Image { corrupt: true },
            "11111111-1111-4111-8111-111111111111"
        )
        .is_err());
        assert!(inspect_geometry(
            &Image { corrupt: false },
            "22222222-2222-4222-8222-222222222222"
        )
        .is_err());
    }
}

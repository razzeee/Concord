use serde::{Deserialize, Serialize};
use std::ffi::CString;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
pub mod accounts;
pub mod artifacts;
#[cfg(feature = "qualification-guest")]
pub mod boot_measurement;
pub mod dialogue;
pub mod driver;
pub mod early_actors;
pub mod emergency;
pub mod fixtures;
#[cfg(feature = "qualification-guest")]
pub mod guest_authority;
pub mod host_driver;
pub mod host_files;
pub mod inspection;
pub mod installed;
pub mod lifecycle;
pub mod maintenance;
pub mod mounts;
pub mod operator;
pub mod packages;
pub mod preflight;
pub mod qualification;
pub mod quota;
pub mod replacement;
pub mod snapshot;
pub mod space;
pub mod storage;
mod system;
pub mod transaction;

fn refused(reason: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, reason)
}

fn name(value: &str) -> io::Result<CString> {
    if value.is_empty() || value == "." || value == ".." || value.contains('/') {
        return Err(refused("path_component_invalid"));
    }
    CString::new(value).map_err(|_| refused("path_component_invalid"))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Identity {
    pub device: u64,
    pub inode: u64,
    pub mount_id: u64,
    pub uid: u32,
    pub gid: u32,
    pub mode: u32,
    pub links: u64,
    pub filesystem_id: [i32; 2],
    pub born: Option<(i64, u32)>,
    pub modified: (i64, i64),
    pub changed: (i64, i64),
}

impl Identity {
    pub fn read(file: &File) -> io::Result<Self> {
        let m = file.metadata()?;
        let empty = CString::new("").unwrap();
        let mut statx = std::mem::MaybeUninit::<libc::statx>::uninit();
        if unsafe {
            libc::statx(
                file.as_raw_fd(),
                empty.as_ptr(),
                libc::AT_EMPTY_PATH | libc::AT_SYMLINK_NOFOLLOW,
                libc::STATX_BASIC_STATS | libc::STATX_MNT_ID | libc::STATX_BTIME,
                statx.as_mut_ptr(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let statx = unsafe { statx.assume_init() };
        if statx.stx_mask & libc::STATX_MNT_ID == 0 {
            return Err(refused("mount_identity_unavailable"));
        }
        if statx.stx_mask & libc::STATX_BTIME == 0 {
            return Err(refused("birth_identity_unavailable"));
        }
        let mut filesystem = std::mem::MaybeUninit::<libc::statfs>::uninit();
        if unsafe { libc::fstatfs(file.as_raw_fd(), filesystem.as_mut_ptr()) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let filesystem = unsafe { filesystem.assume_init() };
        let filesystem_id = unsafe {
            std::ptr::addr_of!(filesystem.f_fsid)
                .cast::<[i32; 2]>()
                .read_unaligned()
        };
        Ok(Self {
            device: m.dev(),
            inode: m.ino(),
            mount_id: statx.stx_mnt_id,
            uid: m.uid(),
            gid: m.gid(),
            mode: m.mode(),
            links: m.nlink(),
            filesystem_id,
            born: (statx.stx_mask & libc::STATX_BTIME != 0)
                .then_some((statx.stx_btime.tv_sec, statx.stx_btime.tv_nsec)),
            modified: (m.mtime(), m.mtime_nsec()),
            changed: (m.ctime(), m.ctime_nsec()),
        })
    }

    pub fn verify(&self, file: &File) -> io::Result<()> {
        let actual = Self::read(file)?;
        if !self.same_object(&actual)
            || self.device != actual.device
            || self.mount_id != actual.mount_id
        {
            return Err(refused("resource_identity_changed"));
        }
        Ok(())
    }
    pub fn same_object(&self, actual: &Self) -> bool {
        self.born.is_some()
            && actual.born.is_some()
            && self.filesystem_id == actual.filesystem_id
            && self.inode == actual.inode
            && self.uid == actual.uid
            && self.gid == actual.gid
            && self.mode == actual.mode
            && self.born == actual.born
            && (self.mode & libc::S_IFMT == libc::S_IFDIR || self.links == actual.links)
    }
    pub fn verify_unchanged(&self, file: &File) -> io::Result<()> {
        self.verify(file)?;
        let actual = Self::read(file)?;
        if self.modified != actual.modified || self.changed != actual.changed {
            return Err(refused("resource_contents_changed"));
        }
        Ok(())
    }
}

// Every mutation is relative to an already held, protected directory descriptor.
pub struct Directory {
    file: File,
    owner: u32,
}

impl Directory {
    fn open_self(&self) -> io::Result<Self> {
        Self::from_file(self.file.try_clone()?, self.owner)
    }
    fn sync(&self) -> io::Result<()> {
        self.file.sync_all()
    }
    fn publish_directory(&self, from: &str, to: &str) -> io::Result<()> {
        let from = name(from)?;
        let to = name(to)?;
        if unsafe {
            libc::renameat2(
                self.file.as_raw_fd(),
                from.as_ptr(),
                self.file.as_raw_fd(),
                to.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        self.file.sync_all()
    }
    pub fn root() -> io::Result<Self> {
        let file = File::open("/")?;
        Self::from_file(file, 0)
    }

    fn from_file(file: File, owner: u32) -> io::Result<Self> {
        let m = file.metadata()?;
        if !m.is_dir() || m.uid() != owner || m.mode() & 0o022 != 0 {
            return Err(refused("directory_untrusted"));
        }
        Ok(Self { file, owner })
    }

    pub fn identity(&self) -> io::Result<Identity> {
        Identity::read(&self.file)
    }

    pub fn open(&self, component: &str) -> io::Result<Self> {
        let component = name(component)?;
        let fd = unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                component.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Self::from_file(unsafe { File::from_raw_fd(fd) }, self.owner)
    }

    pub fn create_directory(&self, component: &str, mode: u32) -> io::Result<Self> {
        if mode & !0o755 != 0 {
            return Err(refused("directory_mode_invalid"));
        }
        let component_c = name(component)?;
        if unsafe { libc::mkdirat(self.file.as_raw_fd(), component_c.as_ptr(), mode) } != 0 {
            return Err(io::Error::last_os_error());
        }
        self.file.sync_all()?;
        self.open(component)
    }

    pub fn read_file(&self, component: &str, writable: bool) -> io::Result<File> {
        let component = name(component)?;
        let flags = if writable {
            libc::O_RDWR
        } else {
            libc::O_RDONLY
        };
        let fd = unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                component.as_ptr(),
                flags | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_fd(fd) };
        let m = file.metadata()?;
        if !m.is_file() || m.nlink() != 1 || m.uid() != self.owner || m.mode() & 0o022 != 0 {
            return Err(refused("file_untrusted"));
        }
        Ok(file)
    }

    pub fn create_file(&self, component: &str) -> io::Result<File> {
        let component = name(component)?;
        let fd = unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                component.as_ptr(),
                libc::O_CREAT | libc::O_EXCL | libc::O_RDWR | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o600,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_fd(fd) };
        file.sync_all()?;
        self.file.sync_all()?;
        Ok(file)
    }

    pub fn read_recorded_file(&self, component: &str, identity: &Identity) -> io::Result<File> {
        let file = self.read_matching_file(component, identity)?;
        let current = Identity::read(&file)?;
        if identity.modified != current.modified || identity.changed != current.changed {
            return Err(refused("resource_contents_changed"));
        }
        Ok(file)
    }

    pub(crate) fn read_matching_file(
        &self,
        component: &str,
        identity: &Identity,
    ) -> io::Result<File> {
        let component = name(component)?;
        let fd = unsafe {
            libc::openat(
                self.file.as_raw_fd(),
                component.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let file = unsafe { File::from_raw_fd(fd) };
        let stat = file.metadata()?;
        if !stat.is_file() || stat.nlink() != 1 {
            return Err(refused("recorded_file_invalid"));
        }
        if !identity.same_object(&Identity::read(&file)?) {
            return Err(refused("resource_identity_changed"));
        }
        Ok(file)
    }

    pub fn lock(&self) -> io::Result<File> {
        self.lock_named("transaction.lock", false)
    }

    pub fn lock_named(&self, name: &str, wait: bool) -> io::Result<File> {
        let lock = match self.create_file(name) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                self.read_file(name, true)?
            }
            Err(error) => return Err(error),
        };
        if unsafe {
            libc::flock(
                lock.as_raw_fd(),
                libc::LOCK_EX | if wait { 0 } else { libc::LOCK_NB },
            )
        } != 0
        {
            return Err(refused("installation_locked"));
        }
        Ok(lock)
    }

    pub fn publish(&self, component: &str, bytes: &[u8], sequence: u64) -> io::Result<()> {
        let nonce = std::fs::read_to_string("/proc/sys/kernel/random/uuid")?;
        let temporary = format!("publication-{sequence}-{}", nonce.trim());
        let mut file = self.create_file(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        let from = name(&temporary)?;
        let to = name(component)?;
        if unsafe {
            libc::renameat(
                self.file.as_raw_fd(),
                from.as_ptr(),
                self.file.as_raw_fd(),
                to.as_ptr(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        self.file.sync_all()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StorageStage {
    FileIntent,
    FileCreated,
    Allocated,
    FormatIntent,
    Formatted,
    Mounted,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StorageJournal {
    pub version: String,
    pub plan_hash: String,
    pub filesystem_uuid: String,
    pub parent: Identity,
    pub backing: Option<Identity>,
    pub bytes: u64,
    pub stage: StorageStage,
    pub sequence: u64,
}

impl StorageJournal {
    pub fn persist(&mut self, directory: &Directory) -> io::Result<()> {
        self.sequence = self
            .sequence
            .checked_add(1)
            .ok_or_else(|| refused("journal_sequence_invalid"))?;
        directory.publish("storage.json", &serde_json::to_vec(self)?, self.sequence)
    }
}

pub fn create_backing(
    parent: &Directory,
    journal_directory: &Directory,
    journal: &mut StorageJournal,
) -> io::Result<File> {
    if journal.stage != StorageStage::FileIntent
        || journal.backing.is_some()
        || parent.identity()? != journal.parent
        || journal.bytes != 17179869184
    {
        return Err(refused("backing_intent_invalid"));
    }
    journal.persist(journal_directory)?;
    let file = parent.create_file("workspaces.xfs")?;
    journal.backing = Some(Identity::read(&file)?);
    journal.stage = StorageStage::FileCreated;
    journal.persist(journal_directory)?;
    Ok(file)
}

pub fn allocate_backing(
    file: &File,
    journal_directory: &Directory,
    journal: &mut StorageJournal,
) -> io::Result<()> {
    if journal.stage != StorageStage::FileCreated || journal.bytes != 17179869184 {
        return Err(refused("allocation_intent_invalid"));
    }
    preallocate_new_file(
        file,
        journal
            .backing
            .as_ref()
            .ok_or_else(|| refused("backing_identity_missing"))?,
        journal.bytes,
    )?;
    journal.stage = StorageStage::Allocated;
    journal.persist(journal_directory)
}

pub(crate) fn preallocate_new_file(file: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
    if bytes != 17179869184 {
        return Err(refused("allocation_size_invalid"));
    }
    if !expected.same_object(&Identity::read(file)?) {
        return Err(refused("backing_identity_changed"));
    }
    let m = file.metadata()?;
    if m.len() > bytes {
        return Err(refused("allocation_outcome_ambiguous"));
    }
    let mut fs = std::mem::MaybeUninit::<libc::statfs>::uninit();
    if unsafe { libc::fstatfs(file.as_raw_fd(), fs.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let fs = unsafe { fs.assume_init() };
    if fs.f_type == 0x9123683e {
        let mut flags: libc::c_long = 0;
        if unsafe {
            libc::ioctl(
                file.as_raw_fd(),
                0x80086601_u64 as libc::c_ulong,
                &mut flags,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        if m.len() != 0 && flags & 0x00800000 == 0 {
            return Err(refused("allocation_flags_changed"));
        }
        flags |= 0x00800000;
        if unsafe { libc::ioctl(file.as_raw_fd(), 0x40086602_u64 as libc::c_ulong, &flags) } != 0 {
            return Err(io::Error::last_os_error());
        }
        flags = 0;
        if unsafe {
            libc::ioctl(
                file.as_raw_fd(),
                0x80086601_u64 as libc::c_ulong,
                &mut flags,
            )
        } != 0
            || flags & 0x00800000 == 0
        {
            return Err(refused("nocow_unverified"));
        }
    }
    if unsafe { libc::fallocate(file.as_raw_fd(), 0, 0, bytes as i64) } != 0 {
        return Err(io::Error::last_os_error());
    }
    file.sync_all()?;
    let m = file.metadata()?;
    if m.len() != bytes || m.blocks().saturating_mul(512) < bytes {
        return Err(refused("preallocation_unverified"));
    }
    expected.verify(file)
}

pub fn receive<T: for<'de> Deserialize<'de>>(reader: &mut impl Read) -> io::Result<T> {
    let mut size = [0; 4];
    reader.read_exact(&mut size)?;
    let size = u32::from_be_bytes(size) as usize;
    if size == 0 || size > 1024 * 1024 {
        return Err(refused("request_size_invalid"));
    }
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes)?;
    serde_json::from_slice(&bytes).map_err(|_| refused("request_schema_invalid"))
}

pub fn send<T: Serialize>(writer: &mut impl Write, value: &T) -> io::Result<()> {
    let bytes = serde_json::to_vec(value)?;
    if bytes.len() > 1024 * 1024 {
        return Err(refused("response_size_invalid"));
    }
    writer.write_all(&(bytes.len() as u32).to_be_bytes())?;
    writer.write_all(&bytes)?;
    writer.flush()
}

pub fn drop_identity(uid: u32, gid: u32) -> io::Result<()> {
    if uid == 0 || gid == 0 {
        return Err(refused("service_identity_invalid"));
    }
    if unsafe { libc::setgroups(0, std::ptr::null()) } != 0
        || unsafe { libc::setresgid(gid, gid, gid) } != 0
        || unsafe { libc::setresuid(uid, uid, uid) } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if unsafe { libc::geteuid() } != uid
        || unsafe { libc::getegid() } != gid
        || unsafe { libc::setuid(0) } == 0
    {
        return Err(refused("privilege_drop_failed"));
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretKind {
    DatabaseAdmin,
    Database,
    MinioAdminUser,
    MinioAdminPassword,
    SnapshotAccess,
    SnapshotSecret,
    SnapshotCredentials,
    ResultAccess,
    ResultSecret,
    ResultCredentials,
    RunnerBearer,
    RunnerSigning,
    RunnerVerification,
    RepositoryEncryption,
    ForgejoAdmin,
    ForgejoProvider,
    ForgejoSecretKey,
    ForgejoInternal,
    ForgejoJwt,
    Administrator,
    Reviewer,
    Transport,
}

impl SecretKind {
    fn filename(&self) -> &'static str {
        match self {
            Self::DatabaseAdmin => "database-admin",
            Self::Database => "database",
            Self::MinioAdminUser => "minio_admin_user",
            Self::MinioAdminPassword => "minio_admin_password",
            Self::SnapshotAccess => "snapshot_access",
            Self::SnapshotSecret => "snapshot_secret",
            Self::SnapshotCredentials => "snapshot_credentials",
            Self::ResultAccess => "result_access",
            Self::ResultSecret => "result_secret",
            Self::ResultCredentials => "result_credentials",
            Self::RunnerBearer => "runner_bearer",
            Self::RunnerSigning => "runner_signing",
            Self::RunnerVerification => "runner_verification",
            Self::RepositoryEncryption => "repository_encryption",
            Self::ForgejoAdmin => "forgejo_admin",
            Self::ForgejoProvider => "forgejo_provider",
            Self::ForgejoSecretKey => "forgejo_secret_key",
            Self::ForgejoInternal => "forgejo_internal",
            Self::ForgejoJwt => "forgejo_jwt",
            Self::Administrator => "administrator",
            Self::Reviewer => "reviewer",
            Self::Transport => "transport",
        }
    }
}

pub fn create_secret(
    directory: &Directory,
    kind: SecretKind,
    owner: (u32, u32),
) -> io::Result<Identity> {
    if (owner.0 == 0) != (owner.1 == 0) {
        return Err(refused("secret_owner_invalid"));
    }
    let mut random = [0u8; 32];
    let mut offset = 0;
    while offset < random.len() {
        let count = unsafe {
            libc::getrandom(
                random[offset..].as_mut_ptr().cast(),
                random.len() - offset,
                0,
            )
        };
        if count < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if count == 0 {
            return Err(io::Error::other("random_unavailable"));
        }
        offset += count as usize;
    }
    let mut encoded = Vec::new();
    if matches!(kind, SecretKind::ForgejoJwt | SecretKind::ForgejoInternal) {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        use hmac::{Hmac, Mac};
        let key = URL_SAFE_NO_PAD.encode(random);
        if matches!(kind, SecretKind::ForgejoJwt) {
            encoded = key.into_bytes();
        } else {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| refused("secret_clock_invalid"))?
                .as_secs();
            let signing_input = format!(
                "{}.{}",
                URL_SAFE_NO_PAD.encode(br#"{"alg":"HS256","typ":"JWT"}"#),
                URL_SAFE_NO_PAD.encode(serde_json::to_vec(&serde_json::json!({"nbf":now}))?)
            );
            let mut signature = Hmac::<sha2::Sha256>::new_from_slice(key.as_bytes())
                .map_err(|_| refused("secret_key_invalid"))?;
            signature.update(signing_input.as_bytes());
            encoded = format!(
                "{signing_input}.{}",
                URL_SAFE_NO_PAD.encode(signature.finalize().into_bytes())
            )
            .into_bytes();
        }
    } else if matches!(
        kind,
        SecretKind::RunnerSigning | SecretKind::RepositoryEncryption
    ) {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        for chunk in random.chunks(3) {
            let value = (u32::from(chunk[0]) << 16)
                | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
                | u32::from(*chunk.get(2).unwrap_or(&0));
            encoded.push(ALPHABET[((value >> 18) & 63) as usize]);
            encoded.push(ALPHABET[((value >> 12) & 63) as usize]);
            encoded.push(if chunk.len() > 1 {
                ALPHABET[((value >> 6) & 63) as usize]
            } else {
                b'='
            });
            encoded.push(if chunk.len() > 2 {
                ALPHABET[(value & 63) as usize]
            } else {
                b'='
            });
        }
    } else {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        for byte in random {
            encoded.push(HEX[(byte >> 4) as usize]);
            encoded.push(HEX[(byte & 15) as usize]);
        }
    }
    // Exclusive creation is intentional: lost publication evidence cannot rekey.
    let mut file = directory.create_file(kind.filename())?;
    file.write_all(&encoded)?;
    file.sync_all()?;
    if unsafe { libc::fchown(file.as_raw_fd(), owner.0, owner.1) } != 0 {
        return Err(io::Error::last_os_error());
    }
    file.sync_all()?;
    directory.file.sync_all()?;
    Identity::read(&file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    fn fixture() -> (std::path::PathBuf, Directory) {
        let path = std::env::temp_dir().join(format!(
            "concord-helper-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir(&path).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let directory =
            Directory::from_file(File::open(&path).unwrap(), unsafe { libc::geteuid() }).unwrap();
        (path, directory)
    }
    #[test]
    fn retained_identity_requires_an_explicit_birth_discriminator() {
        let (path, directory) = fixture();
        let file = directory.create_file("identity-subject").unwrap();
        let mut identity = Identity::read(&file).unwrap();
        assert!(
            identity.born.is_some(),
            "STATX_BTIME must be requested and returned"
        );
        identity.born = None;
        assert!(
            !identity.same_object(&identity),
            "an inode number alone cannot authorize adoption"
        );
        assert!(identity.verify(&file).is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn retained_files_survive_new_mount_numbers_but_not_content_or_birth_changes() {
        let (path, directory) = fixture();
        let mut file = directory.create_file("retained").unwrap();
        file.write_all(b"original").unwrap();
        let mut identity = Identity::read(&file).unwrap();
        identity.mount_id += 1;
        directory.read_recorded_file("retained", &identity).unwrap();
        file.write_all(b"changed").unwrap();
        assert!(directory.read_recorded_file("retained", &identity).is_err());
        identity = Identity::read(&file).unwrap();
        identity.born = None;
        assert!(directory.read_recorded_file("retained", &identity).is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn a_recorded_publication_recovers_after_rename_but_rejects_a_replacement() {
        let (path, directory) = fixture();
        let mut file = directory.create_file("pending").unwrap();
        file.write_all(b"approved").unwrap();
        file.sync_all().unwrap();
        let identity = Identity::read(&file).unwrap();
        std::fs::rename(path.join("pending"), path.join("published")).unwrap();
        host_files::recover_published(&directory, "published", &identity, b"approved").unwrap();
        std::fs::rename(path.join("published"), path.join("original")).unwrap();
        let mut replacement = directory.create_file("published").unwrap();
        replacement.write_all(b"approved").unwrap();
        assert!(
            host_files::recover_published(&directory, "published", &identity, b"approved").is_err()
        );
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn forgejo_jwt_secrets_use_the_pinned_servers_unpadded_url_encoding() {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let (path, directory) = fixture();
        let owner = (unsafe { libc::getuid() }, unsafe { libc::getgid() });
        create_secret(&directory, SecretKind::ForgejoJwt, owner).unwrap();
        let mut value = String::new();
        directory
            .read_file("forgejo_jwt", false)
            .unwrap()
            .read_to_string(&mut value)
            .unwrap();
        assert_eq!(value.len(), 43);
        assert_eq!(URL_SAFE_NO_PAD.decode(value).unwrap().len(), 32);
        create_secret(&directory, SecretKind::ForgejoInternal, owner).unwrap();
        let mut token = String::new();
        directory
            .read_file("forgejo_internal", false)
            .unwrap()
            .read_to_string(&mut token)
            .unwrap();
        let parts = token.split('.').collect::<Vec<_>>();
        assert_eq!(parts.len(), 3);
        let header: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0]).unwrap()).unwrap();
        assert_eq!(header, serde_json::json!({"alg":"HS256","typ":"JWT"}));
        assert_eq!(URL_SAFE_NO_PAD.decode(parts[2]).unwrap().len(), 32);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn an_interrupted_journal_temporary_does_not_block_or_get_overwritten_on_resume() {
        let (path, directory) = fixture();
        let mut previous = directory.create_file("publication-1").unwrap();
        previous.write_all(b"incomplete prior write").unwrap();
        directory.publish("state.json", b"new state", 1).unwrap();
        assert_eq!(
            std::fs::read(path.join("publication-1")).unwrap(),
            b"incomplete prior write"
        );
        assert_eq!(
            std::fs::read(path.join("state.json")).unwrap(),
            b"new state"
        );
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn refuses_links_and_traversal() {
        let (path, directory) = fixture();
        let file = directory.create_file("original").unwrap();
        symlink("original", path.join("symlink")).unwrap();
        std::fs::hard_link(path.join("original"), path.join("hardlink")).unwrap();
        assert!(directory.read_file("symlink", true).is_err());
        assert!(directory.read_file("hardlink", true).is_err());
        assert!(directory.create_file("../escape").is_err());
        assert!(directory.create_file("original").is_err());
        assert_eq!(file.metadata().unwrap().len(), 0);
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn held_parent_cannot_be_redirected_by_rename() {
        let (path, directory) = fixture();
        let child = directory.create_directory("owned", 0o700).unwrap();
        std::fs::rename(path.join("owned"), path.join("retained")).unwrap();
        symlink("/", path.join("owned")).unwrap();
        child.create_file("new").unwrap();
        assert!(path.join("retained/new").exists());
        assert!(directory.open("owned").is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn frame_rejects_oversized_and_unknown_operations() {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Request {
            _sequence: u64,
        }
        assert!(receive::<Request>(&mut &u32::MAX.to_be_bytes()[..]).is_err());
        let mut frame = Vec::new();
        send(&mut frame, &serde_json::json!({"shell":"id"})).unwrap();
        assert!(receive::<Request>(&mut &frame[..]).is_err());
    }
    #[test]
    fn installation_lock_is_exclusive() {
        let (path, directory) = fixture();
        let first = directory.lock().unwrap();
        assert!(directory.lock().is_err());
        drop(first);
        assert!(directory.lock().is_ok());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn ambiguous_backing_is_never_adopted() {
        let (path, directory) = fixture();
        let journal_dir = directory.create_directory("journal", 0o700).unwrap();
        let mut journal = StorageJournal {
            version: "concord-install-storage-v1".into(),
            plan_hash: "a".repeat(64),
            filesystem_uuid: "11111111-1111-4111-8111-111111111111".into(),
            parent: directory.identity().unwrap(),
            backing: None,
            bytes: 17179869184,
            stage: StorageStage::FileIntent,
            sequence: 0,
        };
        directory.create_file("workspaces.xfs").unwrap();
        assert!(create_backing(&directory, &journal_dir, &mut journal).is_err());
        assert!(journal.backing.is_none());
        assert_eq!(
            directory
                .read_file("workspaces.xfs", false)
                .unwrap()
                .metadata()
                .unwrap()
                .len(),
            0
        );
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn secrets_are_independent_exclusive_and_not_journaled_as_bytes() {
        let (path, directory) = fixture();
        let owner = (unsafe { libc::getuid() }, unsafe { libc::getgid() });
        let first = create_secret(&directory, SecretKind::RunnerSigning, owner).unwrap();
        let second = create_secret(&directory, SecretKind::RunnerVerification, owner).unwrap();
        assert_ne!(first.inode, second.inode);
        assert_eq!(first.mode & 0o777, 0o600);
        assert_eq!(
            std::fs::read(path.join("runner_signing")).unwrap().len(),
            44
        );
        assert_eq!(
            std::fs::read(path.join("runner_verification"))
                .unwrap()
                .len(),
            64
        );
        assert!(create_secret(&directory, SecretKind::RunnerSigning, owner).is_err());
        assert!(!serde_json::to_string(&first).unwrap().contains("secret"));
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn snapshot_copies_verified_bytes_to_new_inodes_and_never_replaces_a_snapshot() {
        use sha2::{Digest, Sha256};
        let (path, directory) = fixture();
        let source = directory.create_directory("source", 0o700).unwrap();
        let snapshots = directory.create_directory("snapshots", 0o700).unwrap();
        let mut input = source.create_file("helper").unwrap();
        input.write_all(b"reviewed bytes").unwrap();
        let manifest = vec![snapshot::Entry {
            path: "helper".into(),
            bytes: 14,
            mode: 0o755,
            sha256: format!("{:x}", Sha256::digest(b"reviewed bytes")),
        }];
        let hash = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&serde_json::to_value(&manifest).unwrap()).unwrap())
        );
        snapshot::install_snapshot(&source.file, &snapshots, &manifest, &hash, unsafe {
            libc::getuid()
        })
        .unwrap();
        let copied = snapshots
            .open(&hash)
            .unwrap()
            .read_file("helper", false)
            .unwrap();
        assert_ne!(
            copied.metadata().unwrap().ino(),
            input.metadata().unwrap().ino()
        );
        assert!(
            snapshot::install_snapshot(&source.file, &snapshots, &manifest, &hash, unsafe {
                libc::getuid()
            })
            .is_err()
        );
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn snapshot_rejects_manifest_content_substitution_before_publication() {
        use sha2::{Digest, Sha256};
        let (path, directory) = fixture();
        let source = directory.create_directory("source", 0o700).unwrap();
        let snapshots = directory.create_directory("snapshots", 0o700).unwrap();
        source
            .create_file("helper")
            .unwrap()
            .write_all(b"changed bytes!")
            .unwrap();
        let manifest = vec![snapshot::Entry {
            path: "helper".into(),
            bytes: 14,
            mode: 0o755,
            sha256: format!("{:x}", Sha256::digest(b"reviewed bytes")),
        }];
        let hash = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&serde_json::to_value(&manifest).unwrap()).unwrap())
        );
        assert!(
            snapshot::install_snapshot(&source.file, &snapshots, &manifest, &hash, unsafe {
                libc::getuid()
            })
            .is_err()
        );
        assert!(snapshots.open(&hash).is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
}

use crate::transaction::{self, Journal};
use crate::{name, refused, Directory, Identity};
use serde_json::{json, Value};
use sha2::Digest;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::{FileExt, MetadataExt, PermissionsExt};

const MAX_COPIED_ARCHIVE: u64 = 8 * 1024 * 1024 * 1024;

fn container_path(path: &str) -> bool {
    [
        "/etc/concord",
        "/srv/concord-runner",
        "/srv/concord-workspaces",
        "/var/lib/concord/source-store",
        "/var/lib/concord/app-data",
        "/var/lib/concord/acceptance",
        "/var/lib/concord/provider-tools",
        "/var/lib/concord/install/concord-pilot/canary",
    ]
    .iter()
    .any(|root| {
        path == *root
            || path
                .strip_prefix(root)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

pub(crate) fn verify_persistent(
    expected: &Identity,
    file: &File,
    contents: bool,
) -> io::Result<()> {
    let actual = Identity::read(file)?;
    if !expected.same_object(&actual)
        || contents && (expected.modified != actual.modified || expected.changed != actual.changed)
    {
        return Err(refused("resource_identity_changed"));
    }
    Ok(())
}

pub struct CopySpec<'a> {
    pub source_owner: u32,
    pub path: &'a str,
    pub bytes: u64,
    pub sha256: &'a str,
    pub mode: u32,
    pub gid: u32,
}

pub fn open_directory(path: &str, allowed_uid: u32) -> io::Result<File> {
    if !path.starts_with('/') {
        return Err(refused("host_path_invalid"));
    }
    let mut file = File::open("/")?;
    for part in path.split('/').skip(1) {
        let component = name(part)?;
        let fd = unsafe {
            libc::openat(
                file.as_raw_fd(),
                component.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        file = unsafe { File::from_raw_fd(fd) };
        let stat = file.metadata()?;
        if ![0, allowed_uid].contains(&stat.uid()) || stat.mode() & 0o022 != 0 {
            return Err(refused("host_parent_untrusted"));
        }
    }
    Ok(file)
}

pub fn root_directory(path: &str) -> io::Result<Directory> {
    Directory::from_file(open_directory(path, 0)?, 0)
}

pub fn operator_directory(path: &str, owner: u32) -> io::Result<Directory> {
    Directory::from_file(open_directory(path, owner)?, owner)
}

pub fn owned_directory(journal: &mut Journal<'_>, path: &str, mode: u32) -> io::Result<File> {
    let key = format!("directory:{path}");
    if let Some(receipt) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        let identity: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("directory_receipt_invalid"))?;
        let file = open_directory(path, identity.uid)?;
        verify_persistent(&identity, &file, false)?;
        return Ok(file);
    }
    if journal.state.effects.contains_key(&key) {
        return Err(refused("directory_creation_ambiguous"));
    }
    let (parent, leaf) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("host_path_invalid"))?;
    let parent = journal_directory(journal, parent)?;
    match parent.open(leaf) {
        Ok(_) => return Err(refused("reserved_directory_exists")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    journal.effect_intent(&key)?;
    let directory = parent.create_directory(leaf, mode)?;
    if container_path(path) {
        label_owned(&directory.file)?;
    }
    let identity = directory.identity()?;
    journal.effect_verified(&key, json!({"identity":identity}))?;
    Ok(directory.file)
}

pub fn owned_mountpoint(journal: &mut Journal<'_>, path: &str, mode: u32) -> io::Result<File> {
    let key = format!("mount-target:{path}");
    if let Some(receipt) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        let identity: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("mount_target_receipt_invalid"))?;
        return open_directory(path, identity.uid);
    }
    if journal.state.effects.contains_key(&key) {
        return Err(refused("mount_target_creation_ambiguous"));
    }
    let (parent, leaf) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("host_path_invalid"))?;
    let parent = journal_directory(journal, parent)?;
    match parent.open(leaf) {
        Ok(_) => return Err(refused("reserved_mount_target_exists")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    journal.effect_intent(&key)?;
    let directory = parent.create_directory(leaf, mode)?;
    let identity = directory.identity()?;
    journal.effect_verified(&key, json!({"identity":identity}))?;
    Ok(directory.file)
}

pub fn handoff_mountpoint(
    journal: &mut Journal<'_>,
    path: &str,
    file: &File,
    uid: u32,
    gid: u32,
) -> io::Result<()> {
    let key = format!("mount-ownership:{path}");
    if journal.state.effects.contains_key(&key) {
        let metadata = file.metadata()?;
        if metadata.uid() != uid || metadata.gid() != gid || metadata.mode() & 0o777 != 0o700 {
            return Err(refused("mount_target_owner_changed"));
        }
        return Ok(());
    }
    journal.effect_intent(&key)?;
    if unsafe { libc::fchown(file.as_raw_fd(), uid, gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    file.sync_all()?;
    let identity = Identity::read(file)?;
    journal.effect_verified(&key, json!({"identity":identity}))
}

fn journal_directory(journal: &Journal<'_>, path: &str) -> io::Result<Directory> {
    let key = format!("directory:{path}");
    if let Some(receipt) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        let identity: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("directory_receipt_invalid"))?;
        let file = open_directory(path, identity.uid)?;
        verify_persistent(&identity, &file, false)?;
        return Directory::from_file(file, identity.uid);
    }
    if journal.state.effects.contains_key(&key) {
        return Err(refused("directory_creation_ambiguous"));
    }
    root_directory(path)
}

pub fn handoff_directory(
    journal: &mut Journal<'_>,
    path: &str,
    file: &File,
    uid: u32,
    gid: u32,
) -> io::Result<()> {
    let key = format!("ownership:{path}");
    if let Some(receipt) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        let identity: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("directory_receipt_invalid"))?;
        verify_persistent(&identity, file, false)?;
        return Ok(());
    }
    journal.effect_intent(&key)?;
    if unsafe { libc::fchown(file.as_raw_fd(), uid, gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    file.sync_all()?;
    let identity = Identity::read(file)?;
    journal.effect_verified(&format!("directory:{path}"), json!({"identity":identity}))?;
    journal.effect_verified(&key, json!({"identity":identity}))
}

pub fn handoff_file(
    journal: &mut Journal<'_>,
    path: &str,
    file: &File,
    uid: u32,
    gid: u32,
) -> io::Result<()> {
    let key = format!("ownership:{path}");
    if let Some(receipt) = journal
        .state
        .effects
        .get(&key)
        .and_then(|effect| effect.receipt.as_ref())
    {
        let identity: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("file_receipt_invalid"))?;
        verify_persistent(&identity, file, true)?;
        return Ok(());
    }
    if journal.state.effects.contains_key(&key) {
        return Err(refused("file_ownership_ambiguous"));
    }
    journal.effect_intent(&key)?;
    if unsafe { libc::fchown(file.as_raw_fd(), uid, gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    file.sync_all()?;
    let identity = Identity::read(file)?;
    journal.effect_verified(&key, serde_json::json!({"identity":identity}))
}

pub fn handoff_directory_path(
    journal: &mut Journal<'_>,
    path: &str,
    uid: u32,
    gid: u32,
) -> io::Result<()> {
    let (parent, leaf) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("host_path_invalid"))?;
    let parent = journal_directory(journal, parent)?;
    let directory = parent.open(leaf)?;
    handoff_directory(journal, path, &directory.file, uid, gid)
}

pub fn publish_file(
    journal: &mut Journal<'_>,
    path: &str,
    bytes: &[u8],
    mode: u32,
    gid: u32,
    replace: bool,
    secret: bool,
) -> io::Result<Identity> {
    publish_file_owned(journal, path, bytes, mode, (0, gid), replace, secret)
}

pub(crate) fn recover_published(
    parent: &Directory,
    leaf: &str,
    pending: &Identity,
    bytes: &[u8],
) -> io::Result<Identity> {
    let mut file = parent.read_matching_file(leaf, pending)?;
    let before = Identity::read(&file)?;
    let mut contents = Vec::new();
    Read::by_ref(&mut file)
        .take(bytes.len() as u64 + 1)
        .read_to_end(&mut contents)?;
    before.verify_unchanged(&file)?;
    if contents != bytes {
        return Err(refused("publication_pending_content_changed"));
    }
    Ok(before)
}

pub(crate) fn read_pending_document(
    parent: &Directory,
    leaf: &str,
    pending: &Value,
) -> io::Result<(Value, Vec<u8>)> {
    let expected: Identity = serde_json::from_value(pending["identity"].clone())
        .map_err(|_| refused("publication_pending_invalid"))?;
    let size = pending["bytes"]
        .as_u64()
        .filter(|size| *size <= 1048576)
        .ok_or_else(|| refused("publication_pending_invalid"))?;
    let temporary = pending["temporary"]
        .as_str()
        .ok_or_else(|| refused("publication_pending_invalid"))?;
    let mut file = match parent.read_matching_file(leaf, &expected) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            parent.read_matching_file(temporary, &expected)?
        }
        Err(error) => return Err(error),
    };
    let before = Identity::read(&file)?;
    let mut bytes = Vec::new();
    Read::by_ref(&mut file)
        .take(size + 1)
        .read_to_end(&mut bytes)?;
    before.verify_unchanged(&file)?;
    if bytes.len() as u64 != size
        || pending["sha256"] != format!("{:x}", sha2::Sha256::digest(&bytes))
    {
        return Err(refused("publication_pending_content_changed"));
    }
    let value =
        serde_json::from_slice(&bytes).map_err(|_| refused("publication_pending_invalid"))?;
    Ok((value, bytes))
}

pub(crate) fn retained_document(
    journal: &transaction::Journal<'_>,
    path: &str,
) -> io::Result<Option<(Value, Vec<u8>)>> {
    let Some(effect) = journal.state.effects.get(&format!("file:{path}")) else {
        return Ok(None);
    };
    let (parent, leaf) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("host_path_invalid"))?;
    let parent = journal_directory(journal, parent)?;
    if effect.phase == transaction::Phase::Intent {
        let pending = journal
            .state
            .effects
            .get(&format!("publication-pending:{path}"))
            .and_then(|effect| effect.receipt.as_ref())
            .filter(|value| value["complete"] != true)
            .ok_or_else(|| refused("publication_outcome_ambiguous"))?;
        return read_pending_document(&parent, leaf, pending).map(Some);
    }
    let receipt = effect
        .receipt
        .as_ref()
        .ok_or_else(|| refused("publication_receipt_invalid"))?;
    let identity = serde_json::from_value(receipt["identity"].clone())
        .map_err(|_| refused("publication_receipt_invalid"))?;
    crate::artifacts::read_revalidated(&parent, leaf, &identity, |_| Ok(())).map(Some)
}

pub fn publish_file_owned(
    journal: &mut Journal<'_>,
    path: &str,
    bytes: &[u8],
    mode: u32,
    owner: (u32, u32),
    replace: bool,
    secret: bool,
) -> io::Result<Identity> {
    let (uid, gid) = owner;
    if bytes.len() > 1048576 || ![0o600, 0o640, 0o644, 0o666, 0o755].contains(&mode) {
        return Err(refused("publication_invalid"));
    }
    let key = format!("file:{path}");
    let (parent, leaf) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("host_path_invalid"))?;
    let parent = journal_directory(journal, parent)?;
    let previous = journal.state.effects.get(&key).cloned();
    let pending_key = format!("publication-pending:{path}");
    if previous
        .as_ref()
        .is_some_and(|effect| effect.phase == crate::transaction::Phase::Intent)
    {
        if let Some(pending) = journal
            .state
            .effects
            .get(&pending_key)
            .and_then(|effect| effect.receipt.as_ref())
            .cloned()
            .filter(|pending| pending["complete"] != true)
        {
            let expected: Identity = serde_json::from_value(pending["identity"].clone())
                .map_err(|_| refused("publication_pending_invalid"))?;
            if expected.uid != uid || expected.gid != gid || expected.mode & 0o777 != mode {
                return Err(refused("publication_pending_changed"));
            }
            let actual = match recover_published(&parent, leaf, &expected, bytes) {
                Ok(identity) => identity,
                Err(_) => {
                    if let Some(old) = previous.as_ref().and_then(|effect| effect.receipt.as_ref())
                    {
                        let old: Identity = serde_json::from_value(old["identity"].clone())
                            .map_err(|_| refused("publication_receipt_invalid"))?;
                        parent.read_recorded_file(leaf, &old)?;
                    } else {
                        match parent.read_file(leaf, false) {
                            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                            _ => return Err(refused("publication_unowned")),
                        }
                    }
                    let temporary = pending["temporary"]
                        .as_str()
                        .ok_or_else(|| refused("publication_pending_invalid"))?;
                    recover_published(&parent, temporary, &expected, bytes)?;
                    let from = name(temporary)?;
                    let to = name(leaf)?;
                    if unsafe {
                        libc::renameat2(
                            parent.file.as_raw_fd(),
                            from.as_ptr(),
                            parent.file.as_raw_fd(),
                            to.as_ptr(),
                            if previous
                                .as_ref()
                                .and_then(|effect| effect.receipt.as_ref())
                                .is_some()
                            {
                                0
                            } else {
                                libc::RENAME_NOREPLACE
                            },
                        )
                    } != 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                    parent.sync()?;
                    recover_published(&parent, leaf, &expected, bytes)?
                }
            };
            let mut receipt = json!({"identity":actual});
            if !secret {
                receipt["sha256"] = json!(format!("{:x}", sha2::Sha256::digest(bytes)));
            }
            journal.effect_verified(&key, receipt)?;
            journal.effect_verified(&pending_key, json!({"complete":true}))?;
            return Ok(actual);
        }
    }
    if let Some(receipt) = previous.as_ref().and_then(|effect| effect.receipt.as_ref()) {
        let expected: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("publication_receipt_invalid"))?;
        let mut file = parent.read_recorded_file(leaf, &expected)?;
        verify_persistent(&expected, &file, true)?;
        let mut content = Vec::new();
        Read::by_ref(&mut file)
            .take(1048577)
            .read_to_end(&mut content)?;
        if content == bytes {
            return Ok(expected);
        }
        if !replace {
            return Err(refused("immutable_publication_changed"));
        }
    } else {
        if previous.is_some() {
            return Err(refused("publication_outcome_ambiguous"));
        }
        match parent.read_file(leaf, false) {
            Ok(_) => return Err(refused("publication_unowned")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    journal.effect_intent(&key)?;
    let temporary = format!(".concord-publication-{}", journal.state.sequence);
    let mut file = parent.create_file(&temporary)?;
    file.write_all(bytes)?;
    file.set_permissions(std::fs::Permissions::from_mode(mode))?;
    if unsafe { libc::fchown(file.as_raw_fd(), uid, gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if container_path(path) {
        label_owned(&file)?;
    }
    file.sync_all()?;
    let mut pending =
        json!({"identity":Identity::read(&file)?,"temporary":temporary,"bytes":bytes.len()});
    if !secret {
        pending["sha256"] = json!(format!("{:x}", sha2::Sha256::digest(bytes)));
    }
    journal.effect_verified(&pending_key, pending)?;
    let from = name(&temporary)?;
    let to = name(leaf)?;
    if unsafe {
        libc::renameat2(
            parent.file.as_raw_fd(),
            from.as_ptr(),
            parent.file.as_raw_fd(),
            to.as_ptr(),
            if previous.is_some() {
                0
            } else {
                libc::RENAME_NOREPLACE
            },
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    parent.sync()?;
    let identity = Identity::read(&file)?;
    let mut receipt = json!({"identity":identity});
    if !secret {
        use sha2::Digest;
        receipt["sha256"] = json!(format!("{:x}", sha2::Sha256::digest(bytes)));
    }
    journal.effect_verified(&key, receipt)?;
    journal.effect_verified(&pending_key, json!({"complete":true}))?;
    Ok(identity)
}

/// Open a protected file whose owner is intentionally different from the
/// owner of its root-controlled parent. This is used only for operator-owned
/// secret files; ordinary configuration continues to use `read_file`.
pub fn read_owned_file(
    directory: &Directory,
    component: &str,
    owner: (u32, u32),
) -> io::Result<File> {
    let component = name(component)?;
    let fd = unsafe {
        libc::openat(
            directory.file.as_raw_fd(),
            component.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let file = unsafe { File::from_raw_fd(fd) };
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.nlink() != 1
        || metadata.uid() != owner.0
        || metadata.gid() != owner.1
        || metadata.mode() & 0o777 != 0o600
    {
        return Err(refused("secret_file_untrusted"));
    }
    Ok(file)
}

pub fn read_canary_file(directory: &Directory, component: &str) -> io::Result<File> {
    read_canary_file_at(&directory.file, component)
}

pub fn open_relative_directory(parent: &File, path: &str) -> io::Result<File> {
    let mut file = parent.try_clone()?;
    for component in path.split('/') {
        file = open_directory_child(&file, component)?;
    }
    Ok(file)
}

pub fn open_directory_child(parent: &File, component: &str) -> io::Result<File> {
    let component = name(component)?;
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            component.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let directory = unsafe { File::from_raw_fd(fd) };
    let metadata = directory.metadata()?;
    if !metadata.is_dir() || metadata.mode() & 0o022 != 0 {
        return Err(refused("directory_untrusted"));
    }
    Ok(directory)
}

pub fn open_directory_child_path(
    parent_path: &str,
    allowed_uid: u32,
    component: &str,
) -> io::Result<File> {
    let parent = open_directory(parent_path, allowed_uid)?;
    open_directory_child(&parent, component)
}

pub fn read_canary_file_at(directory: &File, component: &str) -> io::Result<File> {
    let component = name(component)?;
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            component.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let file = unsafe { File::from_raw_fd(fd) };
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.nlink() != 1
        || metadata.uid() != 0
        || metadata.mode() & 0o777 != 0o666
    {
        return Err(refused("canary_file_untrusted"));
    }
    Ok(file)
}

pub fn socket_identity(path: &str, owner: u32) -> io::Result<Identity> {
    Identity::read(&socket_file(path, owner)?)
}

pub(crate) fn socket_file(path: &str, owner: u32) -> io::Result<File> {
    let (parent_path, component) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("socket_path_invalid"))?;
    let parent = open_directory(parent_path, owner)?;
    let component = name(component)?;
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            component.as_ptr(),
            libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let file = unsafe { File::from_raw_fd(fd) };
    let metadata = file.metadata()?;
    if metadata.mode() & libc::S_IFMT != libc::S_IFSOCK
        || metadata.uid() != owner
        || metadata.mode() & 0o022 != 0
    {
        return Err(refused("socket_untrusted"));
    }
    Ok(file)
}

/// Copy a build archive from a held service-owned FD into an installer-owned
/// path. The source is hashed before publication and the destination is never
/// replaced after an interrupted effect without a matching receipt.
pub fn copy_verified_file(
    journal: &mut Journal<'_>,
    source: &File,
    spec: CopySpec<'_>,
) -> io::Result<Identity> {
    let CopySpec {
        source_owner,
        path,
        bytes,
        sha256,
        mode,
        gid,
    } = spec;
    if bytes == 0
        || bytes > MAX_COPIED_ARCHIVE
        || sha256.len() != 64
        || !sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
        || ![0o600, 0o640, 0o644].contains(&mode)
    {
        return Err(refused("archive_identity_invalid"));
    }
    let source_metadata = source.metadata()?;
    if !source_metadata.is_file()
        || source_metadata.uid() != source_owner
        || source_metadata.nlink() != 1
        || source_metadata.mode() & 0o077 != 0
        || source_metadata.len() != bytes
    {
        return Err(refused("archive_source_untrusted"));
    }
    let (parent_path, leaf) = path
        .rsplit_once('/')
        .ok_or_else(|| refused("archive_path_invalid"))?;
    let parent = root_directory(parent_path)?;
    let key = format!("archive:{path}");
    let pending_key = format!("archive-pending:{path}");
    if journal.state.effects.get(&key).is_some_and(|effect| {
        effect.phase == crate::transaction::Phase::Intent && effect.receipt.is_none()
    }) {
        if let Some(pending) = journal
            .state
            .effects
            .get(&pending_key)
            .and_then(|effect| effect.receipt.as_ref())
            .cloned()
        {
            let expected: Identity = serde_json::from_value(pending["identity"].clone())
                .map_err(|_| refused("archive_pending_invalid"))?;
            if pending["bytes"].as_u64() != Some(bytes)
                || pending["sha256"] != sha256
                || expected.uid != 0
                || expected.gid != gid
                || expected.mode & 0o777 != mode
            {
                return Err(refused("archive_pending_changed"));
            }
            let inspect = |name: &str| -> io::Result<Identity> {
                let mut file = parent.read_matching_file(name, &expected)?;
                let before = Identity::read(&file)?;
                let mut hash = sha2::Sha256::new();
                let mut size = 0u64;
                let mut buffer = [0; 65536];
                loop {
                    let count = file.read(&mut buffer)?;
                    if count == 0 {
                        break;
                    }
                    size += count as u64;
                    if size > bytes {
                        return Err(refused("archive_pending_size_changed"));
                    }
                    hash.update(&buffer[..count]);
                }
                before.verify_unchanged(&file)?;
                if size != bytes || format!("{:x}", hash.finalize()) != sha256 {
                    return Err(refused("archive_pending_content_changed"));
                }
                Ok(before)
            };
            let identity = match inspect(leaf) {
                Ok(identity) => identity,
                Err(_) => {
                    let temporary = pending["temporary"]
                        .as_str()
                        .filter(|value| value.starts_with(".concord-archive-"))
                        .ok_or_else(|| refused("archive_pending_invalid"))?;
                    inspect(temporary)?;
                    let from = name(temporary)?;
                    let to = name(leaf)?;
                    if unsafe {
                        libc::renameat2(
                            parent.file.as_raw_fd(),
                            from.as_ptr(),
                            parent.file.as_raw_fd(),
                            to.as_ptr(),
                            libc::RENAME_NOREPLACE,
                        )
                    } != 0
                    {
                        return Err(io::Error::last_os_error());
                    }
                    parent.sync()?;
                    inspect(leaf)?
                }
            };
            journal.effect_verified(
                &key,
                json!({"identity":identity,"bytes":bytes,"sha256":sha256}),
            )?;
            return Ok(identity);
        }
    }
    if let Some(effect) = journal.state.effects.get(&key) {
        let receipt = effect
            .receipt
            .as_ref()
            .ok_or_else(|| refused("archive_outcome_ambiguous"))?;
        let identity: Identity = serde_json::from_value(receipt["identity"].clone())
            .map_err(|_| refused("archive_receipt_invalid"))?;
        let mut existing = parent.read_file(leaf, false)?;
        verify_persistent(&identity, &existing, true)?;
        let mut digest = sha2::Sha256::new();
        let mut copied = 0_u64;
        let mut buffer = [0_u8; 65536];
        loop {
            let count = existing.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            copied = copied
                .checked_add(count as u64)
                .ok_or_else(|| refused("archive_size_invalid"))?;
            digest.update(&buffer[..count]);
        }
        if copied != bytes || format!("{:x}", digest.finalize()) != sha256 {
            return Err(refused("archive_publication_changed"));
        }
        return Ok(identity);
    }
    if journal.state.effects.contains_key(&key) {
        return Err(refused("archive_outcome_ambiguous"));
    }
    match parent.read_file(leaf, false) {
        Ok(_) => return Err(refused("archive_publication_unowned")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    let source_identity = Identity::read(source)?;
    let mut digest = sha2::Sha256::new();
    let mut buffer = [0_u8; 65536];
    let mut copied = 0_u64;
    while copied < bytes {
        let count = source.read_at(&mut buffer, copied)?;
        if count == 0 {
            return Err(refused("archive_source_short"));
        }
        copied = copied
            .checked_add(count as u64)
            .ok_or_else(|| refused("archive_size_invalid"))?;
        digest.update(&buffer[..count]);
    }
    if copied != bytes || format!("{:x}", digest.finalize()) != sha256 {
        return Err(refused("archive_digest_changed"));
    }

    journal.effect_intent(&key)?;
    let temporary = format!(".concord-archive-{}", journal.state.sequence);
    let mut output = parent.create_file(&temporary)?;
    copied = 0;
    while copied < bytes {
        #[cfg(feature = "qualification-guest")]
        if crate::guest_authority::measurement_failed() {
            return Err(refused("qualification_measurement_failed"));
        }
        let count = source.read_at(&mut buffer, copied)?;
        if count == 0 {
            return Err(refused("archive_source_short"));
        }
        output.write_all(&buffer[..count])?;
        copied += count as u64;
    }
    source_identity.verify_unchanged(source)?;
    output.set_permissions(std::fs::Permissions::from_mode(mode))?;
    if unsafe { libc::fchown(output.as_raw_fd(), 0, gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if container_path(path) {
        label_owned(&output)?;
    }
    output.sync_all()?;
    journal.effect_verified(&pending_key, json!({"identity":Identity::read(&output)?,"temporary":temporary,"bytes":bytes,"sha256":sha256}))?;
    let from = name(&temporary)?;
    let to = name(leaf)?;
    if unsafe {
        libc::renameat2(
            parent.file.as_raw_fd(),
            from.as_ptr(),
            parent.file.as_raw_fd(),
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    parent.sync()?;
    let identity = Identity::read(&output)?;
    journal.effect_verified(
        &key,
        serde_json::json!({"identity": identity, "bytes": bytes, "sha256": sha256}),
    )?;
    Ok(identity)
}

pub fn bind_directories(source: &Directory, target: &Directory) -> io::Result<()> {
    crate::mounts::bind_mount(&source.file, &target.file)
}

pub fn bind_directory_files(source: &File, target: &File) -> io::Result<()> {
    crate::mounts::bind_mount(source, target)
}

pub fn assign_project_path(path: &str, project: u32) -> io::Result<()> {
    let directory = open_directory(path, 0)?;
    crate::mounts::assign_project(&directory, project)
}

pub fn assign_project_directory(directory: &Directory, project: u32) -> io::Result<()> {
    crate::mounts::assign_project(&directory.file, project)
}

pub fn verify_project_directory(directory: &Directory, project: u32) -> io::Result<()> {
    crate::mounts::verify_project(&directory.file, project)
}

pub fn set_quota_path(path: &str, uuid: &str, project: u32) -> io::Result<()> {
    let directory = open_directory(path, 0)?;
    crate::quota::set_limit(&directory, uuid, project)
}

pub fn verify_quota_path(path: &str, uuid: &str, project: u32) -> io::Result<()> {
    let directory = open_directory(path, 0)?;
    crate::quota::verify_limit(&directory, uuid, project)
}

pub fn chown_directory_path(path: &str, uid: u32, gid: u32) -> io::Result<()> {
    let directory = open_directory(path, 0)?;
    chown_directory(&directory, uid, gid)
}

pub fn chown_directory(directory: &File, uid: u32, gid: u32) -> io::Result<()> {
    if unsafe { libc::fchown(directory.as_raw_fd(), uid, gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    directory.sync_all()
}

pub fn chmod_directory_path(path: &str, mode: u32) -> io::Result<()> {
    if mode & !0o777 != 0 {
        return Err(refused("directory_mode_invalid"));
    }
    let directory = open_directory(path, 0)?;
    if unsafe { libc::fchmod(directory.as_raw_fd(), mode) } != 0 {
        return Err(io::Error::last_os_error());
    }
    directory.sync_all()
}

pub fn label_owned(file: &File) -> io::Result<()> {
    label_context(file, b"system_u:object_r:container_file_t:s0\0")
}

pub(crate) fn label_socket(path: &str, owner: u32) -> io::Result<Identity> {
    let file = socket_file(path, owner)?;
    let before = Identity::read(&file)?;
    label_context(&file, b"system_u:object_r:concord_runner.socket:s0\0")?;
    let current = socket_identity(path, owner)?;
    if !before.same_object(&current) {
        return Err(refused("socket_identity_changed"));
    }
    Ok(current)
}

fn label_context(file: &File, context: &[u8]) -> io::Result<()> {
    let path = std::ffi::CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
    let key = std::ffi::CString::new("security.selinux").unwrap();
    if unsafe {
        libc::setxattr(
            path.as_ptr(),
            key.as_ptr(),
            context.as_ptr().cast(),
            context.len(),
            0,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut actual = [0u8; 128];
    let length = unsafe {
        libc::getxattr(
            path.as_ptr(),
            key.as_ptr(),
            actual.as_mut_ptr().cast(),
            actual.len(),
        )
    };
    if length < 0 || length as usize != context.len() || actual[..length as usize] != *context {
        return Err(refused("selinux_label_unverified"));
    }
    Ok(())
}

pub fn verify_owned_label(file: &File) -> io::Result<()> {
    let path = std::ffi::CString::new(format!("/proc/self/fd/{}", file.as_raw_fd())).unwrap();
    let key = std::ffi::CString::new("security.selinux").unwrap();
    let expected = b"system_u:object_r:container_file_t:s0\0";
    let mut actual = [0u8; 128];
    let length = unsafe {
        libc::getxattr(
            path.as_ptr(),
            key.as_ptr(),
            actual.as_mut_ptr().cast(),
            actual.len(),
        )
    };
    if length < 0 || length as usize != expected.len() || actual[..length as usize] != *expected {
        return Err(refused("selinux_label_unverified"));
    }
    Ok(())
}

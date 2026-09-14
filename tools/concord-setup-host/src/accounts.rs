use crate::{name, refused, Directory, Identity};
use serde::{Deserialize, Serialize};
use std::ffi::CStr;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::sync::atomic::{AtomicU64, Ordering};

static TEMPORARY_SEQUENCE: AtomicU64 = AtomicU64::new(0);

unsafe extern "C" {
    fn lckpwdf() -> libc::c_int;
    fn ulckpwdf() -> libc::c_int;
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Account {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
    pub subuid_start: u32,
    pub subgid_start: u32,
    pub count: u32,
    pub home: String,
    pub shell: String,
}

impl Account {
    pub fn validate(&self) -> io::Result<()> {
        if self.name != "concord-runner"
            || self.uid == 0
            || self.gid == 0
            || self.uid >= 100000
            || self.gid >= 100000
            || self.count != 65536
            || self.subuid_start < 100000
            || self.subgid_start < 100000
            || self.subuid_start.checked_add(self.count).is_none()
            || self.subgid_start.checked_add(self.count).is_none()
            || self.home != "/var/lib/concord/runner-home"
            || self.shell != "/usr/sbin/nologin"
        {
            return Err(refused("account_plan_invalid"));
        }
        Ok(())
    }
}

// Shadow uses a PID-bearing temporary file linked atomically to <db>.lock.
// These are the only intentional hard links in the installer. Existing locks
// are never removed, even if their recorded PID appears stale.
struct ShadowLock<'a> {
    directory: &'a Directory,
    filename: String,
    file: File,
}
impl<'a> ShadowLock<'a> {
    fn acquire(directory: &'a Directory, database: &str) -> io::Result<Self> {
        let temporary = format!(
            ".concord-{}-{}-{database}",
            std::process::id(),
            TEMPORARY_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        let mut file = directory.create_file(&temporary)?;
        write!(file, "{}\0", std::process::id())?;
        file.sync_all()?;
        let filename = format!("{database}.lock");
        let from = name(&temporary)?;
        let to = name(&filename)?;
        if unsafe {
            libc::linkat(
                directory.file.as_raw_fd(),
                from.as_ptr(),
                directory.file.as_raw_fd(),
                to.as_ptr(),
                0,
            )
        } != 0
        {
            // Only remove the unpublished temporary inode created by this call.
            let _ = unsafe { libc::unlinkat(directory.file.as_raw_fd(), from.as_ptr(), 0) };
            return Err(refused("account_database_locked"));
        }
        if unsafe { libc::unlinkat(directory.file.as_raw_fd(), from.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        directory.sync()?;
        Ok(Self {
            directory,
            filename,
            file,
        })
    }
}

struct PasswordLock;
impl PasswordLock {
    fn acquire(directory: &Directory) -> io::Result<Self> {
        // Check the fixed libc lock path before lckpwdf opens it. Do not keep a
        // second descriptor open: closing one would release POSIX process locks.
        match directory.read_file(".pwd.lock", true) {
            Ok(file) => drop(file),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                drop(directory.create_file(".pwd.lock")?);
            }
            Err(error) => return Err(error),
        }
        if unsafe { lckpwdf() } != 0 {
            return Err(refused("account_database_locked"));
        }
        Ok(Self)
    }
}
impl Drop for PasswordLock {
    fn drop(&mut self) {
        unsafe {
            ulckpwdf();
        }
    }
}

struct AccountLocks<'a> {
    _files: Vec<ShadowLock<'a>>,
    _password: PasswordLock,
}
impl<'a> AccountLocks<'a> {
    fn acquire(directory: &'a Directory) -> io::Result<Self> {
        require_local_nss(directory)?;
        let password = PasswordLock::acquire(directory)?;
        let mut files = Vec::new();
        for filename in ["passwd", "shadow", "group", "gshadow", "subuid", "subgid"] {
            files.push(ShadowLock::acquire(directory, filename)?);
        }
        Ok(Self {
            _files: files,
            _password: password,
        })
    }
}

fn require_local_nss(directory: &Directory) -> io::Result<()> {
    let nss = read(directory, "nsswitch.conf")?;
    for line in nss.lines().filter(|line| {
        line.starts_with("passwd:") || line.starts_with("group:") || line.starts_with("subid:")
    }) {
        if line
            .split('#')
            .next()
            .unwrap()
            .split_whitespace()
            .skip(1)
            .any(|provider| !["files", "systemd"].contains(&provider))
        {
            return Err(refused("account_nss_provider_unsupported"));
        }
    }
    // Cached passwd/group lookups cannot be revalidated against the locked
    // files without a separately qualified cache invalidation protocol.
    if std::fs::symlink_metadata("/run/nscd/socket").is_ok() {
        return Err(refused("account_nss_cache_unqualified"));
    }
    Ok(())
}

fn owned_range(text: &str, start: u32, count: u32, owner: &str, uid: u32) -> io::Result<bool> {
    for line in text.lines().filter(|line| !line.is_empty()) {
        if line
            .split(':')
            .next()
            .is_some_and(|value| value.trim().parse::<u32>().ok() == Some(uid))
        {
            return Err(refused("numeric_subordinate_owner_conflict"));
        }
    }
    check_range(text, start, count, owner)
}

fn validate_groups(groups: &[u32], primary: u32) -> io::Result<()> {
    if groups.is_empty() || groups.iter().any(|group| *group != primary) {
        return Err(refused("service_supplementary_group_conflict"));
    }
    Ok(())
}

fn effective_groups(account: &Account) -> io::Result<()> {
    let cname = name(&account.name)?;
    let mut groups = [0_u32; 128];
    let mut count = 128;
    if unsafe { libc::getgrouplist(cname.as_ptr(), account.gid, groups.as_mut_ptr(), &mut count) }
        < 0
        || !(1..=128).contains(&count)
    {
        return Err(refused("service_groups_unverified"));
    }
    validate_groups(&groups[..count as usize], account.gid)
}

fn validate_allocations(
    account: &Account,
    passwd: &str,
    group: &str,
    subuid: &str,
    subgid: &str,
) -> io::Result<()> {
    for (records, host_id, start) in [
        (subuid, account.uid, account.subuid_start),
        (subgid, account.gid, account.subgid_start),
    ] {
        owned_range(records, start, account.count, &account.name, account.uid)?;
        for row in records.lines().filter(|row| !row.is_empty()) {
            let fields: Vec<_> = row.split(':').collect();
            if fields.len() != 3 {
                return Err(refused("subordinate_record_invalid"));
            }
            let lower: u64 = fields[1]
                .parse()
                .map_err(|_| refused("subordinate_record_invalid"))?;
            let count: u64 = fields[2]
                .parse()
                .map_err(|_| refused("subordinate_record_invalid"))?;
            let upper = lower
                .checked_add(count)
                .filter(|upper| *upper <= u32::MAX as u64)
                .ok_or_else(|| refused("subordinate_record_invalid"))?;
            if u64::from(host_id) >= lower && u64::from(host_id) < upper {
                return Err(refused("service_identity_in_subordinate_range"));
            }
        }
    }
    for (records, start) in [
        (passwd, account.subuid_start),
        (group, account.subgid_start),
    ] {
        for row in records.lines().filter(|row| !row.is_empty()) {
            let fields: Vec<_> = row.split(':').collect();
            let id: u64 = fields
                .get(2)
                .ok_or_else(|| refused("account_record_invalid"))?
                .parse()
                .map_err(|_| refused("account_record_invalid"))?;
            if id >= u64::from(start) && id < u64::from(start) + u64::from(account.count) {
                return Err(refused("subordinate_host_identity_conflict"));
            }
        }
    }
    for row in passwd.lines().filter(|row| !row.is_empty()) {
        let fields = row.split(':').collect::<Vec<_>>();
        let gid = fields
            .get(3)
            .and_then(|value| value.parse::<u32>().ok())
            .ok_or_else(|| refused("account_record_invalid"))?;
        if fields[0] != account.name && gid == account.gid {
            return Err(refused("primary_group_identity_conflict"));
        }
        if u64::from(gid) >= u64::from(account.subgid_start)
            && u64::from(gid) < u64::from(account.subgid_start) + u64::from(account.count)
        {
            return Err(refused("subordinate_host_identity_conflict"));
        }
    }
    Ok(())
}

fn validate_current_allocations(directory: &Directory, account: &Account) -> io::Result<()> {
    let mut passwd = read(directory, "passwd")?;
    // NSS can expose primary groups without a corresponding getgrent row.
    unsafe {
        libc::setpwent();
    }
    loop {
        let entry = unsafe { libc::getpwent() };
        if entry.is_null() {
            break;
        }
        let entry = unsafe { &*entry };
        let name = unsafe { CStr::from_ptr(entry.pw_name) }
            .to_str()
            .map_err(|_| refused("account_record_invalid"))?;
        passwd.push_str(&format!("\n{name}:x:{}:{}:::", entry.pw_uid, entry.pw_gid));
    }
    unsafe {
        libc::endpwent();
    }
    validate_allocations(
        account,
        &passwd,
        &read(directory, "group")?,
        &read(directory, "subuid")?,
        &read(directory, "subgid")?,
    )
}

fn append_database(directory: &Directory, filename: &str, row: &str) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let mut original = directory.read_file(filename, false)?;
    let original_identity = Identity::read(&original)?;
    let metadata = original.metadata()?;
    let mut contents = String::new();
    Read::by_ref(&mut original)
        .take(8388609)
        .read_to_string(&mut contents)?;
    if contents.len() > 8388608 || !row.ends_with('\n') || row[..row.len() - 1].contains('\n') {
        return Err(refused("account_publication_invalid"));
    }
    let username = row.split(':').next().unwrap();
    if contents
        .lines()
        .any(|line| line.split(':').next() == Some(username))
    {
        return Err(refused("account_record_exists"));
    }
    if !contents.is_empty() && !contents.ends_with('\n') {
        contents.push('\n');
    }
    contents.push_str(row);
    let temporary = format!(
        ".concord-account-{}-{}",
        std::process::id(),
        TEMPORARY_SEQUENCE.fetch_add(1, Ordering::Relaxed)
    );
    let mut output = directory.create_file(&temporary)?;
    output.write_all(contents.as_bytes())?;
    if unsafe { libc::fchown(output.as_raw_fd(), metadata.uid(), metadata.gid()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    output.set_permissions(std::fs::Permissions::from_mode(metadata.mode() & 0o777))?;
    let attribute = std::ffi::CString::new("security.selinux").unwrap();
    let mut label = [0u8; 4096];
    let length = unsafe {
        libc::fgetxattr(
            original.as_raw_fd(),
            attribute.as_ptr(),
            label.as_mut_ptr().cast(),
            label.len(),
        )
    };
    if length >= 0 {
        if unsafe {
            libc::fsetxattr(
                output.as_raw_fd(),
                attribute.as_ptr(),
                label.as_ptr().cast(),
                length as usize,
                0,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
    } else if ![Some(libc::ENODATA), Some(libc::EOPNOTSUPP)]
        .contains(&io::Error::last_os_error().raw_os_error())
    {
        return Err(io::Error::last_os_error());
    }
    output.sync_all()?;
    original_identity.verify_unchanged(&directory.read_file(filename, false)?)?;
    let from = name(&temporary)?;
    let to = name(filename)?;
    if unsafe {
        libc::renameat(
            directory.file.as_raw_fd(),
            from.as_ptr(),
            directory.file.as_raw_fd(),
            to.as_ptr(),
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    directory.sync()
}
impl Drop for ShadowLock<'_> {
    fn drop(&mut self) {
        if let Ok(current) = self.directory.read_file(&self.filename, false) {
            if matches!((Identity::read(&current),Identity::read(&self.file)),(Ok(actual),Ok(expected)) if actual == expected)
            {
                if let Ok(name) = name(&self.filename) {
                    unsafe {
                        libc::unlinkat(self.directory.file.as_raw_fd(), name.as_ptr(), 0);
                    }
                }
            }
        }
    }
}

fn read(directory: &Directory, name: &str) -> io::Result<String> {
    let mut result = String::new();
    directory
        .read_file(name, false)?
        .take(8388609)
        .read_to_string(&mut result)?;
    if result.len() > 8388608 {
        return Err(refused("account_database_too_large"));
    }
    Ok(result)
}

fn check_range(text: &str, start: u32, count: u32, owner: &str) -> io::Result<bool> {
    let mut owned = false;
    for line in text.lines().filter(|line| !line.is_empty()) {
        let parts: Vec<_> = line.split(':').collect();
        if parts.len() != 3 {
            return Err(refused("subordinate_record_invalid"));
        }
        let lower: u64 = parts[1]
            .parse()
            .map_err(|_| refused("subordinate_record_invalid"))?;
        let length: u64 = parts[2]
            .parse()
            .map_err(|_| refused("subordinate_record_invalid"))?;
        if length == 0
            || lower
                .checked_add(length)
                .is_none_or(|upper| upper > u32::MAX as u64)
        {
            return Err(refused("subordinate_record_invalid"));
        }
        if parts[0] == owner {
            if lower != u64::from(start) || length != u64::from(count) || owned {
                return Err(refused("subordinate_owner_conflict"));
            }
            owned = true;
        } else if u64::from(start) < lower + length && lower < u64::from(start) + u64::from(count) {
            return Err(refused("subordinate_range_conflict"));
        }
    }
    Ok(owned)
}

pub fn create_group(account: &Account) -> io::Result<()> {
    account.validate()?;
    let directory = Directory::root()?.open("etc")?;
    let _locks = AccountLocks::acquire(&directory)?;
    validate_current_allocations(&directory, account)?;
    let cname = name(&account.name)?;
    if unsafe {
        !libc::getgrnam(cname.as_ptr()).is_null() || !libc::getgrgid(account.gid).is_null()
    } {
        return Err(refused("group_already_exists"));
    }
    // Publish the locked shadow entry first so the group is never exposed with
    // an unlocked or missing group-password record. All other bytes are kept.
    append_database(&directory, "gshadow", &format!("{}:!::\n", account.name))?;
    append_database(
        &directory,
        "group",
        &format!("{}:x:{}:\n", account.name, account.gid),
    )?;
    Ok(())
}

pub fn verify_group(account: &Account) -> io::Result<()> {
    account.validate()?;
    let directory = Directory::root()?.open("etc")?;
    let _locks = AccountLocks::acquire(&directory)?;
    validate_current_allocations(&directory, account)?;
    let cname = name(&account.name)?;
    let group = unsafe { libc::getgrnam(cname.as_ptr()) };
    if group.is_null() || unsafe { (*group).gr_gid } != account.gid {
        return Err(refused("service_group_changed"));
    }
    effective_groups(account)
}

pub fn create_user(account: &Account, installation: &str) -> io::Result<()> {
    account.validate()?;
    let etc = Directory::root()?.open("etc")?;
    let _locks = AccountLocks::acquire(&etc)?;
    validate_current_allocations(&etc, account)?;
    if read(&etc, "group")?.lines().any(|line| {
        line.split(':')
            .nth(3)
            .is_some_and(|members| members.split(',').any(|member| member == account.name))
    }) {
        return Err(refused("service_supplementary_group_conflict"));
    }
    if installation.len() != 36
        || !installation
            .bytes()
            .all(|c| c.is_ascii_hexdigit() || c == b'-')
    {
        return Err(refused("account_installation_invalid"));
    }
    let cname = name(&account.name)?;
    if unsafe {
        !libc::getpwnam(cname.as_ptr()).is_null() || !libc::getpwuid(account.uid).is_null()
    } {
        return Err(refused("user_already_exists"));
    }
    effective_groups(account)?;
    let day = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| refused("account_clock_invalid"))?
        .as_secs()
        / 86400;
    append_database(&etc, "shadow", &format!("{}:!:{day}::::::\n", account.name))?;
    append_database(
        &etc,
        "passwd",
        &format!(
            "{}:x:{}:{}:concord-installation={installation}:{}:{}\n",
            account.name, account.uid, account.gid, account.home, account.shell
        ),
    )?;
    verify_user_locked(account, installation)
}

pub fn verify_user(account: &Account, installation: &str) -> io::Result<()> {
    let directory = Directory::root()?.open("etc")?;
    let _locks = AccountLocks::acquire(&directory)?;
    validate_current_allocations(&directory, account)?;
    verify_user_locked(account, installation)
}

pub fn with_verified_user<T>(
    account: &Account,
    installation: &str,
    action: impl FnOnce() -> io::Result<T>,
) -> io::Result<T> {
    let directory = Directory::root()?.open("etc")?;
    let _locks = AccountLocks::acquire(&directory)?;
    validate_current_allocations(&directory, account)?;
    verify_user_locked(account, installation)?;
    for (name, start) in [
        ("subuid", account.subuid_start),
        ("subgid", account.subgid_start),
    ] {
        if !owned_range(
            &read(&directory, name)?,
            start,
            account.count,
            &account.name,
            account.uid,
        )? {
            return Err(refused("subordinate_allocation_missing"));
        }
    }
    action()
}

fn verify_user_locked(account: &Account, installation: &str) -> io::Result<()> {
    account.validate()?;
    let cname = name(&account.name)?;
    let passwd = unsafe { libc::getpwnam(cname.as_ptr()) };
    if passwd.is_null() {
        return Err(refused("service_user_missing"));
    }
    let passwd = unsafe { &*passwd };
    if passwd.pw_uid != account.uid
        || passwd.pw_gid != account.gid
        || unsafe { CStr::from_ptr(passwd.pw_dir) }.to_bytes() != account.home.as_bytes()
        || unsafe { CStr::from_ptr(passwd.pw_shell) }.to_bytes() != account.shell.as_bytes()
        || unsafe { CStr::from_ptr(passwd.pw_gecos) }.to_bytes()
            != format!("concord-installation={installation}").as_bytes()
    {
        return Err(refused("service_user_changed"));
    }
    let shadow = unsafe { libc::getspnam(cname.as_ptr()) };
    if shadow.is_null()
        || !unsafe { CStr::from_ptr((*shadow).sp_pwdp) }
            .to_bytes()
            .starts_with(b"!")
    {
        return Err(refused("service_password_not_locked"));
    }
    effective_groups(account)
}

pub fn allocate_subordinates(
    account: &Account,
    installation: &str,
    resume: bool,
) -> io::Result<()> {
    account.validate()?;
    let etc = Directory::root()?.open("etc")?;
    let _locks = AccountLocks::acquire(&etc)?;
    validate_current_allocations(&etc, account)?;
    verify_user_locked(account, installation)?;
    let passwd = read(&etc, "passwd")?;
    let group = read(&etc, "group")?;
    for (file, start) in [
        (&passwd, account.subuid_start),
        (&group, account.subgid_start),
    ] {
        for row in file.lines() {
            let fields: Vec<_> = row.split(':').collect();
            let id: u64 = fields
                .get(2)
                .ok_or_else(|| refused("account_record_invalid"))?
                .parse()
                .map_err(|_| refused("account_record_invalid"))?;
            if id >= u64::from(start) && id < u64::from(start) + 65536 {
                return Err(refused("subordinate_host_identity_conflict"));
            }
        }
    }
    for (index, (filename, start)) in [
        ("subuid", account.subuid_start),
        ("subgid", account.subgid_start),
    ]
    .iter()
    .enumerate()
    {
        let original = read(&etc, filename)?;
        let owned = owned_range(&original, *start, 65536, &account.name, account.uid)?;
        if owned {
            if !resume {
                return Err(refused("subordinate_allocation_unowned"));
            }
            continue;
        }
        if original
            .lines()
            .any(|line| line.starts_with(&format!("{}:", account.uid)))
        {
            return Err(refused("numeric_subordinate_owner_conflict"));
        }
        let content = format!(
            "{}{}{}:{start}:65536\n",
            original,
            if original.is_empty() || original.ends_with('\n') {
                ""
            } else {
                "\n"
            },
            account.name
        );
        let temporary = format!(".concord-subordinate-{}-{index}", std::process::id());
        let mut output = etc.create_file(&temporary)?;
        output.write_all(content.as_bytes())?;
        output.set_permissions(std::fs::Permissions::from_mode(0o644))?;
        output.sync_all()?;
        let from = name(&temporary)?;
        let to = name(filename)?;
        if unsafe {
            libc::renameat(
                etc.file.as_raw_fd(),
                from.as_ptr(),
                etc.file.as_raw_fd(),
                to.as_ptr(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        etc.sync()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn account() -> Account {
        Account {
            name: "concord-runner".into(),
            uid: 999,
            gid: 998,
            subuid_start: 100000,
            subgid_start: 200000,
            count: 65536,
            home: "/var/lib/concord/runner-home".into(),
            shell: "/usr/sbin/nologin".into(),
        }
    }

    #[test]
    fn allocation_exclusion_is_bidirectional_at_the_mutation_boundary() {
        let account = account();
        assert!(validate_allocations(
            &account,
            "root:x:0:0::/:/bin/sh\n",
            "root:x:0:\n",
            "other:990:20\n",
            ""
        )
        .is_err());
        assert!(validate_allocations(
            &account,
            "root:x:0:0::/:/bin/sh\n",
            "root:x:0:\n",
            "",
            "other:990:20\n"
        )
        .is_err());
        assert!(validate_allocations(
            &account,
            "other:x:100005:42::/:/bin/sh\n",
            "root:x:0:\n",
            "",
            ""
        )
        .is_err());
        assert!(validate_allocations(
            &account,
            "root:x:0:0::/:/bin/sh\n",
            "other:x:200005:\n",
            "",
            ""
        )
        .is_err());
        assert!(validate_allocations(
            &account,
            "root:x:0:0::/:/bin/sh\n",
            "root:x:0:\n",
            "other:300000:65536\n",
            ""
        )
        .is_ok());
    }

    #[test]
    fn orphan_primary_groups_reserve_service_and_subordinate_gids() {
        let account = account();
        for gid in [
            account.gid,
            account.subgid_start,
            account.subgid_start + account.count - 1,
        ] {
            let passwd = format!("other:x:123:{gid}::/:/bin/sh\n");
            assert!(validate_allocations(&account, &passwd, "root:x:0:\n", "", "").is_err());
        }
        assert!(validate_allocations(
            &account,
            "other:x:123:456::/:/bin/sh\n",
            "root:x:0:\n",
            "",
            ""
        )
        .is_ok());
    }

    #[test]
    fn resumed_subordinates_reject_all_numeric_aliases_even_after_the_named_row() {
        let account = account();
        for numeric in ["999", "0999", "+999", " 999 "] {
            let records = format!("concord-runner:100000:65536\n{numeric}:300000:65536\n");
            assert!(owned_range(&records, 100000, 65536, &account.name, account.uid).is_err());
        }
        assert!(owned_range(
            "concord-runner:100000:65536\n",
            100000,
            65536,
            &account.name,
            account.uid
        )
        .unwrap());
    }

    #[test]
    fn effective_nss_membership_must_be_only_the_primary_group() {
        assert!(validate_groups(&[998], 998).is_ok());
        assert!(validate_groups(&[998, 998], 998).is_ok());
        assert!(validate_groups(&[998, 10], 998).is_err());
        assert!(validate_groups(&[], 998).is_err());
    }

    #[test]
    fn account_publication_retains_unrelated_rows_and_permissions() {
        use std::os::unix::fs::MetadataExt;
        let path =
            std::env::temp_dir().join(format!("concord-account-publish-{}", std::process::id()));
        std::fs::create_dir(&path).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        let directory =
            Directory::from_file(File::open(&path).unwrap(), unsafe { libc::getuid() }).unwrap();
        let mut file = directory.create_file("passwd").unwrap();
        file.write_all(b"existing:x:123:456:Existing:/existing:/bin/sh\n")
            .unwrap();
        file.sync_all().unwrap();
        append_database(&directory,"passwd","concord-runner:x:999:998:concord-installation=fixture:/var/lib/concord/runner-home:/usr/sbin/nologin\n").unwrap();
        assert_eq!(std::fs::read_to_string(path.join("passwd")).unwrap(),"existing:x:123:456:Existing:/existing:/bin/sh\nconcord-runner:x:999:998:concord-installation=fixture:/var/lib/concord/runner-home:/usr/sbin/nologin\n");
        assert_eq!(
            std::fs::metadata(path.join("passwd")).unwrap().mode() & 0o777,
            0o600
        );
        assert!(append_database(
            &directory,
            "passwd",
            "concord-runner:x:999:998::/:/bin/sh\n"
        )
        .is_err());
        std::fs::remove_dir_all(path).unwrap();
    }
    #[test]
    fn exact_subordinates_reject_other_and_numeric_owners() {
        assert!(check_range("1000:100000:65536\n", 100000, 65536, "concord-runner").is_err());
        assert!(check_range(
            "concord-runner:100000:65536\n",
            100000,
            65536,
            "concord-runner"
        )
        .unwrap());
        assert!(check_range(
            "concord-runner:200000:65536\n",
            100000,
            65536,
            "concord-runner"
        )
        .is_err());
        assert!(!check_range("other:200000:65536\n", 100000, 65536, "concord-runner").unwrap());
    }
}

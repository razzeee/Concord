use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::unix::fs::FileTypeExt;
use std::os::unix::fs::MetadataExt;

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Input {
    pub kind: String,
    pub revision: String,
    pub device: String,
    pub inode: String,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Expected {
    pub descriptor_digest: String,
    pub project_id: u32,
    pub filesystem_uuid: String,
    pub inputs: Vec<Input>,
    pub workspace: FileIdentity,
    pub mounts: Vec<BindIdentity>,
    pub runtime_filesystem: Origin,
    pub container_id: String,
    pub canaries: Vec<Canary>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FileIdentity {
    pub device: String,
    pub inode: String,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Origin {
    pub root: String,
    pub device: String,
    pub filesystem: String,
    pub source: String,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BindIdentity {
    pub destination: String,
    pub root: String,
    pub device: String,
    pub filesystem: String,
    pub source: String,
    pub parent_destination: String,
    pub identity: FileIdentity,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Canary {
    pub destination: String,
    pub identity: FileIdentity,
}
#[derive(Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mount {
    id: u64,
    parent: u64,
    device: String,
    root: String,
    destination: String,
    options: Vec<String>,
    propagation: Vec<String>,
    filesystem: String,
    source: String,
    super_options: Vec<String>,
}
#[derive(Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    version: &'static str,
    operation: String,
    challenge: String,
    configuration_digest: String,
    pub expected: Expected,
    mounts: Vec<Mount>,
    cpu: String,
    memory: String,
    swap: String,
    pids: String,
    uid: u32,
    gid: u32,
    pid: u32,
    security: Vec<String>,
    label: String,
    seccomp_filters: u32,
    core: [u64; 2],
    namespaces: Vec<String>,
}
fn invalid() -> io::Error {
    io::Error::other("attestation invalid")
}
pub fn hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn read(path: &str, bound: usize) -> io::Result<String> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take((bound + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > bound {
        return Err(invalid());
    }
    String::from_utf8(bytes).map_err(|_| invalid())
}
fn unescape(value: &str) -> io::Result<String> {
    if value.len() > 4096 {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    let mut i = 0;
    while i < value.len() {
        if value.as_bytes()[i] == b'\\' {
            let code = value.as_bytes().get(i + 1..i + 4).ok_or_else(invalid)?;
            bytes.push(match code {
                b"040" => b' ',
                b"011" => b'\t',
                b"012" => b'\n',
                b"134" => b'\\',
                _ => return Err(invalid()),
            });
            i += 4;
        } else {
            bytes.push(value.as_bytes()[i]);
            i += 1;
        }
    }
    String::from_utf8(bytes).map_err(|_| invalid())
}
fn options(value: &str) -> io::Result<Vec<String>> {
    let values: Vec<_> = value.split(',').map(String::from).collect();
    if values.len() > 32 || values.iter().any(|v| v.len() > 128) {
        return Err(invalid());
    }
    Ok(values)
}
pub fn mounts(text: &str, expected: &Expected) -> io::Result<Vec<Mount>> {
    if text.len() > 1048576
        || expected.inputs.len() > 2
        || expected.mounts.is_empty()
        || expected.mounts.len() > 128
        || !hex(&expected.container_id)
    {
        return Err(invalid());
    }
    let mut result = Vec::new();
    let mut ids = BTreeSet::new();
    let mut destinations = BTreeSet::new();
    for line in text.lines() {
        if result.len() >= 256 {
            return Err(invalid());
        }
        let (left, right) = line.split_once(" - ").ok_or_else(invalid)?;
        let a: Vec<_> = left.split(' ').collect();
        let b: Vec<_> = right.split(' ').collect();
        if a.len() < 6 || a.len() > 38 || b.len() != 3 {
            return Err(invalid());
        }
        let mount = Mount {
            id: a[0].parse().map_err(|_| invalid())?,
            parent: a[1].parse().map_err(|_| invalid())?,
            device: a[2].to_string(),
            root: unescape(a[3])?,
            destination: unescape(a[4])?,
            options: options(a[5])?,
            propagation: a[6..].iter().map(|v| v.to_string()).collect(),
            filesystem: b[0].to_string(),
            source: unescape(b[1])?,
            super_options: {
                let values: Vec<_> = b[2].split(',').map(String::from).collect();
                if values.len() > 32 || values.iter().any(|value| value.len() > 4096) {
                    return Err(invalid());
                }
                values
            },
        };
        let unique_destination = destinations.insert(mount.destination.clone());
        if !ids.insert(mount.id)
            || (!unique_destination
                && (mount.destination != "/sys/devices/virtual/powercap"
                    || result
                        .iter()
                        .filter(|m: &&Mount| m.destination == mount.destination)
                        .count()
                        != 1))
            || !mount.propagation.is_empty()
        {
            return Err(invalid());
        }
        result.push(mount);
    }
    if !destinations.contains("/") || !destinations.contains("/workspace") {
        return Err(invalid());
    }
    validate_inventory(&result, expected)?;
    Ok(result)
}

fn validate_inventory(mounts: &[Mount], expected: &Expected) -> io::Result<()> {
    let get = |path: &str| {
        mounts
            .iter()
            .find(|m| m.destination == path)
            .ok_or_else(invalid)
    };
    for path in [
        "/",
        "/workspace",
        "/run/.containerenv",
        "/proc",
        "/sys",
        "/sys/fs/cgroup",
        "/dev",
        "/dev/pts",
        "/dev/mqueue",
        "/dev/null",
        "/dev/zero",
        "/dev/full",
        "/dev/random",
        "/dev/urandom",
        "/dev/tty",
        "/proc/bus",
        "/proc/fs",
        "/proc/irq",
        "/proc/sys",
        "/proc/sysrq-trigger",
        "/proc/kcore",
        "/proc/keys",
        "/proc/timer_list",
        "/proc/acpi",
        "/proc/asound",
        "/proc/interrupts",
        "/proc/scsi",
        "/sys/firmware",
        "/sys/devices/virtual/powercap",
        "/sys/fs/selinux",
    ] {
        get(path)?;
    }
    for binding in &expected.mounts {
        get(&binding.destination)?;
    }
    for input in &expected.inputs {
        get(&format!("/inputs/{}", input.kind))?;
    }
    let has = |m: &Mount, flags: &[&str]| {
        flags
            .iter()
            .all(|flag| m.options.iter().any(|value| value == flag))
    };
    for m in mounts {
        if m.destination != "/" {
            let parent = mounts
                .iter()
                .find(|p| p.id == m.parent)
                .ok_or_else(invalid)?;
            let nearest = mounts
                .iter()
                .filter(|p| {
                    p.destination != m.destination
                        && m.destination
                            .starts_with(&format!("{}/", p.destination.trim_end_matches('/')))
                })
                .max_by_key(|p| p.destination.len())
                .ok_or_else(invalid)?;
            if parent.destination != nearest.destination
                && !(m.destination == "/sys/devices/virtual/powercap"
                    && parent.destination == m.destination)
            {
                return Err(invalid());
            }
        }
        if let Some(binding) = expected
            .mounts
            .iter()
            .find(|b| b.destination == m.destination)
        {
            let allowed = m.destination == "/workspace"
                || expected.inputs.iter().any(|input| {
                    m.destination == format!("/inputs/{}", input.kind)
                        || m.destination
                            .starts_with(&format!("/inputs/{}/", input.kind))
                });
            if !allowed
                || m.root != binding.root
                || m.device != binding.device
                || m.filesystem != binding.filesystem
                || m.source != binding.source
                || mounts
                    .iter()
                    .find(|p| p.id == m.parent)
                    .map(|p| p.destination.as_str())
                    != Some(binding.parent_destination.as_str())
                || !has(
                    m,
                    &[if m.destination == "/workspace" {
                        "rw"
                    } else {
                        "ro"
                    }],
                )
            {
                return Err(invalid());
            }
            continue;
        }
        let accepted = match m.destination.as_str() {
            "/" => {
                ["overlay", "fuse-overlayfs"].contains(&m.filesystem.as_str())
                    && m.root == "/"
                    && has(m, &["ro"])
            }
            "/run/.containerenv" => {
                m.root
                    == format!(
                        "{}/containers/overlay-containers/{}/userdata/.containerenv",
                        expected.runtime_filesystem.root.trim_end_matches('/'),
                        expected.container_id
                    )
                    && m.device == expected.runtime_filesystem.device
                    && m.filesystem == expected.runtime_filesystem.filesystem
                    && m.source == expected.runtime_filesystem.source
                    && has(m, &["ro", "nosuid", "nodev", "noexec"])
            }
            "/proc" => {
                m.filesystem == "proc"
                    && m.source == "proc"
                    && m.root == "/"
                    && has(m, &["rw", "nosuid", "nodev", "noexec"])
            }
            "/sys" => {
                m.filesystem == "sysfs"
                    && m.source == "sysfs"
                    && m.root == "/"
                    && has(m, &["ro", "nosuid", "nodev", "noexec"])
            }
            "/sys/fs/cgroup" => {
                m.filesystem == "cgroup2"
                    && ["cgroup", "cgroup2"].contains(&m.source.as_str())
                    && m.root == "/"
                    && has(m, &["ro", "nosuid", "nodev", "noexec"])
            }
            "/dev" => {
                m.filesystem == "tmpfs"
                    && m.source == "tmpfs"
                    && m.root == "/"
                    && has(m, &["ro", "nosuid"])
            }
            "/dev/pts" => {
                m.filesystem == "devpts"
                    && m.source == "devpts"
                    && m.root == "/"
                    && has(m, &["rw", "nosuid", "noexec"])
            }
            "/dev/mqueue" => {
                m.filesystem == "mqueue"
                    && m.source == "mqueue"
                    && m.root == "/"
                    && has(m, &["rw", "nosuid", "nodev", "noexec"])
            }
            "/proc/bus"
            | "/proc/fs"
            | "/proc/irq"
            | "/proc/sys"
            | "/proc/sysrq-trigger"
            | "/proc/asound" => {
                m.filesystem == "proc"
                    && m.source == "proc"
                    && m.device == get("/proc")?.device
                    && m.root == m.destination[5..]
                    && has(m, &["ro", "nosuid", "nodev", "noexec"])
            }
            "/dev/null" | "/dev/zero" | "/dev/full" | "/dev/random" | "/dev/urandom"
            | "/dev/tty" => {
                ["tmpfs", "devtmpfs"].contains(&m.filesystem.as_str())
                    && ["tmpfs", "devtmpfs"].contains(&m.source.as_str())
                    && [m.destination.as_str(), &m.destination[4..]].contains(&m.root.as_str())
                    && has(m, &["nosuid"])
            }
            "/proc/kcore"
            | "/proc/keys"
            | "/proc/latency_stats"
            | "/proc/timer_list"
            | "/proc/timer_stats"
            | "/proc/sched_debug"
            | "/proc/interrupts" => {
                let null = get("/dev/null")?;
                m.root == null.root
                    && m.device == null.device
                    && m.filesystem == null.filesystem
                    && m.source == null.source
            }
            "/proc/acpi"
            | "/proc/scsi"
            | "/sys/firmware"
            | "/sys/devices/virtual/powercap"
            | "/sys/fs/selinux" => {
                m.filesystem == expected.runtime_filesystem.filesystem
                    && m.source == expected.runtime_filesystem.source
                    && m.device == expected.runtime_filesystem.device
                    && m.root
                        == format!(
                            "{}/crun/.empty-directory",
                            expected.runtime_filesystem.root.trim_end_matches('/')
                        )
                    && has(m, &["ro", "nosuid", "nodev"])
            }
            _ => false,
        };
        if !accepted {
            return Err(invalid());
        }
    }
    Ok(())
}
pub fn observe(
    operation: &str,
    challenge: &str,
    configuration_digest: &str,
    expected: &Expected,
) -> io::Result<Report> {
    if operation.len() != 36
        || !hex(challenge)
        || !hex(configuration_digest)
        || !hex(&expected.descriptor_digest)
        || expected.inputs.len() > 2
    {
        return Err(invalid());
    }
    let mut kinds = BTreeSet::new();
    let mut observed = expected.clone();
    for input in &mut observed.inputs {
        if !["code", "context"].contains(&input.kind.as_str())
            || !kinds.insert(input.kind.clone())
            || !revision(&input.revision)
        {
            return Err(invalid());
        }
        let metadata = fs::metadata(format!("/inputs/{}", input.kind))?;
        if !metadata.is_dir() {
            return Err(invalid());
        }
        input.device = metadata.dev().to_string();
        input.inode = metadata.ino().to_string();
    }
    if !fs::symlink_metadata("/workspace")?.is_dir() {
        return Err(invalid());
    }
    observed.workspace = identity("/workspace")?;
    for binding in &expected.mounts {
        verify_identity(&binding.destination, &binding.identity)?;
    }
    if expected.canaries.len() > 4 {
        return Err(invalid());
    }
    for canary in &expected.canaries {
        if !canary.destination.starts_with("/inputs/")
            || identity(&canary.destination)? != canary.identity
        {
            return Err(invalid());
        }
    }
    let marker = fs::symlink_metadata("/run/.containerenv")?;
    if !marker.is_file() || marker.len() != 0 {
        return Err(invalid());
    }
    if &observed != expected
        || crate::workspace_identity()? != expected.project_id
        || std::env::args().nth(3).as_deref() != Some(&expected.filesystem_uuid)
    {
        return Err(invalid());
    }
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions("/workspace", fs::Permissions::from_mode(0o700))?;
    let status = read("/proc/self/status", 65536)?;
    let mut security = Vec::new();
    for (key, value) in [
        ("CapInh", "0000000000000000"),
        ("CapPrm", "0000000000000000"),
        ("CapEff", "0000000000000000"),
        ("CapBnd", "0000000000000000"),
        ("CapAmb", "0000000000000000"),
        ("NoNewPrivs", "1"),
        ("Seccomp", "2"),
    ] {
        let rows: Vec<_> = status
            .lines()
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| *name == key)
            .collect();
        if rows.len() != 1 || rows[0].1.trim() != value {
            return Err(invalid());
        }
        security.push(format!("{key}:{value}"));
    }
    let cgroup = |file: &str| {
        read(&format!("/sys/fs/cgroup/{file}"), 4096).map(|value| value.trim().to_string())
    };
    let filters: Vec<_> = status
        .lines()
        .filter_map(|line| line.strip_prefix("Seccomp_filters:"))
        .collect();
    if filters.len() != 1 {
        return Err(invalid());
    }
    let seccomp_filters: u32 = filters[0].trim().parse().map_err(|_| invalid())?;
    if seccomp_filters == 0 {
        return Err(invalid());
    }
    for (name, major, minor) in [
        ("null", 1, 3),
        ("zero", 1, 5),
        ("full", 1, 7),
        ("random", 1, 8),
        ("urandom", 1, 9),
        ("tty", 5, 0),
    ] {
        let device = fs::metadata(format!("/dev/{name}"))?;
        if !device.file_type().is_char_device()
            || libc::major(device.rdev()) != major
            || libc::minor(device.rdev()) != minor
        {
            return Err(invalid());
        }
    }
    let namespaces = ["mnt", "pid", "net", "ipc", "uts", "cgroup", "user"]
        .iter()
        .map(|name| {
            let target = fs::read_link(format!("/proc/self/ns/{name}"))?;
            let value = target.to_str().ok_or_else(invalid)?;
            if value.len() > 128
                || !value.starts_with(&format!("{name}:["))
                || !value.ends_with(']')
            {
                return Err(invalid());
            }
            Ok(value.to_string())
        })
        .collect::<io::Result<Vec<_>>>()?;
    if fs::read_link("/proc/1/ns/pid")?.to_str() != Some(namespaces[1].as_str()) {
        return Err(invalid());
    }
    let mut core: libc::rlimit = unsafe { std::mem::zeroed() };
    if unsafe { libc::getrlimit(libc::RLIMIT_CORE, &mut core) } != 0
        || core.rlim_cur != 0
        || core.rlim_max != 0
    {
        return Err(invalid());
    }
    let report = Report {
        version: "command-attestation-v2",
        operation: operation.to_string(),
        challenge: challenge.to_string(),
        configuration_digest: configuration_digest.to_string(),
        expected: observed,
        mounts: mounts(&read("/proc/self/mountinfo", 1048576)?, expected)?,
        cpu: cgroup("cpu.max")?,
        memory: cgroup("memory.max")?,
        swap: cgroup("memory.swap.max")?,
        pids: cgroup("pids.max")?,
        uid: unsafe { libc::getuid() },
        gid: unsafe { libc::getgid() },
        pid: std::process::id(),
        security,
        label: read("/proc/self/attr/current", 4096)?.trim().to_string(),
        seccomp_filters,
        core: [0, 0],
        namespaces,
    };
    validate_masked_devices(&report.mounts)?;
    if report.cpu != "100000 100000"
        || report.memory != "536870912"
        || report.swap != "0"
        || report.pids != "128"
        || report.uid != 1000
        || report.gid != 1000
        || report.pid != 1
        || !report.label.split(':').any(|v| v == "container_t")
        || serde_json::to_vec(&report)?.len() > 262144
    {
        return Err(invalid());
    }
    Ok(report)
}

pub fn identity(path: &str) -> io::Result<FileIdentity> {
    let value = fs::symlink_metadata(path)?;
    if value.file_type().is_symlink() {
        return Err(invalid());
    }
    Ok(FileIdentity {
        device: value.dev().to_string(),
        inode: value.ino().to_string(),
    })
}
pub fn verify_identity(path: &str, expected: &FileIdentity) -> io::Result<()> {
    if &identity(path)? != expected {
        return Err(invalid());
    }
    Ok(())
}
pub fn revision(value: &str) -> bool {
    [40, 64].contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn validate_masked_devices(mounts: &[Mount]) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    for mount in mounts.iter().filter(|mount| {
        [
            "/proc/acpi",
            "/proc/scsi",
            "/sys/firmware",
            "/sys/devices/virtual/powercap",
            "/sys/fs/selinux",
        ]
        .contains(&mount.destination.as_str())
    }) {
        let metadata = fs::symlink_metadata(&mount.destination)?;
        let hidden = match fs::read_dir(&mount.destination) {
            Ok(mut entries) => entries.next().is_none(),
            Err(error) => error.kind() == io::ErrorKind::PermissionDenied,
        };
        if !metadata.is_dir()
            || metadata.uid() != 0
            || metadata.permissions().mode() & 0o022 != 0
            || !hidden
        {
            return Err(invalid());
        }
    }
    for mount in mounts.iter().filter(|mount| {
        [
            "/proc/kcore",
            "/proc/keys",
            "/proc/latency_stats",
            "/proc/timer_list",
            "/proc/timer_stats",
            "/proc/sched_debug",
            "/proc/interrupts",
        ]
        .contains(&mount.destination.as_str())
    }) {
        let device = fs::metadata(&mount.destination)?;
        if !device.file_type().is_char_device()
            || libc::major(device.rdev()) != 1
            || libc::minor(device.rdev()) != 3
        {
            return Err(invalid());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directory_and_canary_identity_cannot_be_replaced_by_equal_contents() {
        let root = std::env::temp_dir().join(format!(
            "concord-attestation-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let first = root.join("slot-one");
        let other = root.join("slot-two");
        let canary = root.join("canary");
        let replacement = root.join("replacement");
        fs::create_dir(&first).unwrap();
        fs::create_dir(&other).unwrap();
        let slot = identity(first.to_str().unwrap()).unwrap();
        assert!(verify_identity(first.to_str().unwrap(), &slot).is_ok());
        assert!(verify_identity(other.to_str().unwrap(), &slot).is_err());
        fs::write(&canary, b"same bytes").unwrap();
        fs::write(&replacement, b"same bytes").unwrap();
        let expected = identity(canary.to_str().unwrap()).unwrap();
        fs::rename(&replacement, &canary).unwrap();
        assert!(verify_identity(canary.to_str().unwrap(), &expected).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    fn fixture() -> (Expected, String) {
        let expected:Expected=serde_json::from_value(serde_json::json!({"descriptorDigest":"a".repeat(64),"projectId":10001,"filesystemUuid":"11111111-1111-4111-8111-111111111111","workspace":{"device":"1","inode":"2"},"inputs":[{"kind":"code","revision":"b".repeat(40),"device":"1","inode":"3"}],"mounts":[{"destination":"/workspace","root":"/slot","device":"0:1","filesystem":"xfs","source":"/dev/test","parentDestination":"/","identity":{"device":"1","inode":"2"}},{"destination":"/inputs/code","root":"/base","device":"0:1","filesystem":"xfs","source":"/dev/test","parentDestination":"/","identity":{"device":"1","inode":"3"}}],"runtimeFilesystem":{"root":"/","device":"0:2","filesystem":"tmpfs","source":"tmpfs"},"containerId":"c".repeat(64),"canaries":[]})).unwrap();
        let mut rows = vec![
            (
                "/".to_string(),
                "/".to_string(),
                "overlay",
                "overlay",
                "0:3",
                "ro",
            ),
            (
                "/workspace".into(),
                "/slot".into(),
                "xfs",
                "/dev/test",
                "0:1",
                "rw",
            ),
            (
                "/inputs/code".into(),
                "/base".into(),
                "xfs",
                "/dev/test",
                "0:1",
                "ro",
            ),
        ];
        for (path, fs, flags) in [
            ("/proc", "proc", "rw,nosuid,nodev,noexec"),
            ("/sys", "sysfs", "ro,nosuid,nodev,noexec"),
            ("/sys/fs/cgroup", "cgroup2", "ro,nosuid,nodev,noexec"),
            ("/dev", "tmpfs", "ro,nosuid"),
            ("/dev/pts", "devpts", "rw,nosuid,noexec"),
            ("/dev/mqueue", "mqueue", "rw,nosuid,nodev,noexec"),
        ] {
            rows.push((
                path.into(),
                "/".into(),
                fs,
                fs,
                if fs == "proc" { "0:4" } else { "0:5" },
                flags,
            ));
        }
        for path in ["null", "zero", "full", "random", "urandom", "tty"] {
            rows.push((
                format!("/dev/{path}"),
                format!("/{path}"),
                "tmpfs",
                "tmpfs",
                "0:6",
                "rw,nosuid",
            ));
        }
        for path in ["bus", "fs", "irq", "sys", "sysrq-trigger", "asound"] {
            rows.push((
                format!("/proc/{path}"),
                format!("/{path}"),
                "proc",
                "proc",
                "0:4",
                "ro,nosuid,nodev,noexec",
            ));
        }
        for path in ["kcore", "keys", "timer_list", "interrupts"] {
            rows.push((
                format!("/proc/{path}"),
                "/null".into(),
                "tmpfs",
                "tmpfs",
                "0:6",
                "rw,nosuid",
            ));
        }
        for path in [
            "/proc/acpi",
            "/proc/scsi",
            "/sys/firmware",
            "/sys/devices/virtual/powercap",
            "/sys/fs/selinux",
        ] {
            rows.push((
                path.into(),
                "/crun/.empty-directory".into(),
                "tmpfs",
                "tmpfs",
                "0:2",
                "ro,nosuid,nodev",
            ));
        }
        rows.push((
            "/run/.containerenv".into(),
            format!(
                "/containers/overlay-containers/{}/userdata/.containerenv",
                expected.container_id
            ),
            "tmpfs",
            "tmpfs",
            "0:2",
            "ro,nosuid,nodev,noexec",
        ));
        let text = rows
            .iter()
            .enumerate()
            .map(|(i, (path, root, fs, source, device, flags))| {
                let parent = rows
                    .iter()
                    .enumerate()
                    .filter(|(_, r)| {
                        r.0 != *path && path.starts_with(&format!("{}/", r.0.trim_end_matches('/')))
                    })
                    .max_by_key(|(_, r)| r.0.len())
                    .map(|(j, _)| j + 1)
                    .unwrap_or(0);
                format!(
                    "{} {parent} {device} {root} {path} {flags} - {fs} {source} rw\n",
                    i + 1
                )
            })
            .collect::<String>();
        (expected, text)
    }
    #[test]
    fn rejects_writable_nested_input_and_unexpected_host_mounts() {
        let (expected, base) = fixture();
        assert!(mounts(&base, &expected).is_ok());
        for flags in ["rw", "ro"] {
            assert!(mounts(
                &format!("{base}100 3 0:4 /secret /inputs/code/nested {flags} - tmpfs tmpfs rw\n"),
                &expected
            )
            .is_err());
        }
        assert!(mounts(
            &base.replace("/slot /workspace", "/other /workspace"),
            &expected
        )
        .is_err());
        assert!(mounts(
            &base.replace("/userdata/.containerenv", "/userdata/secret"),
            &expected
        )
        .is_err());
        assert!(mounts(
            &base
                .lines()
                .filter(|line| !line.contains(" /proc/sys "))
                .collect::<Vec<_>>()
                .join("\n"),
            &expected
        )
        .is_err());
        assert!(mounts(
            &base.replace("rw,nosuid,nodev,noexec - proc", "rw - proc"),
            &expected
        )
        .is_err());
    }
    #[test]
    fn source_revisions_support_both_contract_hash_lengths() {
        assert!(revision(&"a".repeat(40)));
        assert!(revision(&"b".repeat(64)));
        assert!(!revision(&"g".repeat(64)));
        assert!(!revision(&"a".repeat(32)));
    }
}

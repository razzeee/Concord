use crate::{drop_identity, refused, Directory};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::FileExt;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};

pub(crate) fn run(
    program: &str,
    args: &[String],
    uid: Option<(u32, u32)>,
    environment: &BTreeMap<String, String>,
    input: &[u8],
) -> io::Result<Vec<u8>> {
    run_as(program, args, uid, None, environment, input)
}

pub(crate) fn run_operator(
    program: &str,
    args: &[String],
    operator: &crate::operator::Operator,
    environment: &BTreeMap<String, String>,
    input: &[u8],
) -> io::Result<Vec<u8>> {
    let (uid, gid, expected_groups) = (operator.uid, operator.gid, &operator.groups);
    if uid == 0 || gid == 0 || expected_groups.len() > 128 {
        return Err(refused("operator_identity_invalid"));
    }
    let passwd = unsafe { libc::getpwuid(uid) };
    if passwd.is_null() || unsafe { (*passwd).pw_gid } != gid {
        return Err(refused("operator_identity_changed"));
    }
    let name = unsafe { std::ffi::CStr::from_ptr((*passwd).pw_name) }.to_owned();
    if name.to_bytes() != operator.name.as_bytes()
        || unsafe { std::ffi::CStr::from_ptr((*passwd).pw_dir) }.to_bytes()
            != operator.home.as_bytes()
    {
        return Err(refused("operator_identity_changed"));
    }
    let mut groups = vec![0_u32; 128];
    let mut count = 128_i32;
    if unsafe { libc::getgrouplist(name.as_ptr(), gid, groups.as_mut_ptr(), &mut count) } < 0
        || !(1..=128).contains(&count)
    {
        return Err(refused("operator_groups_unverified"));
    }
    groups.truncate(count as usize);
    groups.sort();
    groups.dedup();
    let mut expected = expected_groups.to_vec();
    expected.sort();
    expected.dedup();
    if groups != expected {
        return Err(refused("operator_groups_changed"));
    }
    run_as(
        program,
        args,
        Some((uid, gid)),
        Some(groups),
        environment,
        input,
    )
}

fn run_as(
    program: &str,
    args: &[String],
    uid: Option<(u32, u32)>,
    groups: Option<Vec<u32>>,
    environment: &BTreeMap<String, String>,
    input: &[u8],
) -> io::Result<Vec<u8>> {
    #[cfg(feature = "qualification-guest")]
    if crate::guest_authority::measurement_failed() {
        return Err(refused("qualification_measurement_failed"));
    }
    if uid.is_none() && ["/usr/bin/node", "/usr/bin/docker", "/usr/bin/podman"].contains(&program) {
        return Err(refused("host_root_application_execution_forbidden"));
    }
    if input.len() > 1048576
        || ![
            "/usr/sbin/groupadd",
            "/usr/sbin/useradd",
            "/usr/bin/dnf5",
            "/usr/bin/rpm",
            "/usr/bin/systemctl",
            "/usr/bin/loginctl",
            "/usr/sbin/semanage",
            "/usr/sbin/semodule",
            "/usr/sbin/restorecon",
            "/usr/bin/podman",
            "/usr/bin/docker",
            "/usr/bin/node",
        ]
        .contains(&program)
    {
        return Err(refused("host_tool_not_allowed"));
    }
    let parts: Vec<_> = program.trim_start_matches('/').split('/').collect();
    let mut directory = Directory::root()?;
    for part in &parts[..parts.len() - 1] {
        directory = directory.open(part)?;
    }
    let executable = directory.read_file(parts.last().unwrap(), false)?;
    let mut magic = [0; 4];
    executable.read_exact_at(&mut magic, 0)?;
    if magic != [0x7f, b'E', b'L', b'F']
        && !["/usr/sbin/semanage", "/usr/sbin/restorecon"].contains(&program)
    {
        return Err(refused("host_tool_untrusted_type"));
    }
    // OS-provided SELinux scripts remain part of the root-owned system trust
    // base. The cleared environment prevents user Python/site configuration.
    let fd = unsafe { libc::fcntl(executable.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 10) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let executable = unsafe { File::from_raw_fd(fd) };
    let mut command = Command::new(format!("/proc/self/fd/{fd}"));
    command
        .args(args)
        .env_clear()
        .env("PATH", "/usr/bin:/usr/sbin:/bin:/sbin")
        .env("LC_ALL", "C")
        .env("PYTHONNOUSERSITE", "1")
        .envs(environment)
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(feature = "qualification-guest")]
    command.stderr(Stdio::piped());
    unsafe {
        command.pre_exec(move || {
            if libc::setpgid(0, 0) != 0 || libc::fcntl(fd, libc::F_SETFD, 0) != 0 {
                return Err(io::Error::last_os_error());
            }
            if let Some((uid, gid)) = uid {
                if let Some(groups) = &groups {
                    if libc::setgroups(groups.len(), groups.as_ptr()) != 0
                        || libc::setresgid(gid, gid, gid) != 0
                        || libc::setresuid(uid, uid, uid) != 0
                        || libc::geteuid() != uid
                        || libc::setuid(0) == 0
                    {
                        return Err(refused("operator_privilege_drop_failed"));
                    }
                } else {
                    drop_identity(uid, gid)?;
                }
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take();
    let mut descriptors = vec![stdin.as_raw_fd(), stdout.as_raw_fd()];
    if let Some(stderr) = &stderr {
        descriptors.push(stderr.as_raw_fd());
    }
    for descriptor in descriptors {
        let flags = unsafe { libc::fcntl(descriptor, libc::F_GETFL) };
        if flags < 0
            || unsafe { libc::fcntl(descriptor, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
        {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.wait();
            return Err(refused("host_tool_channel_failed"));
        }
    }
    let finished = Arc::new(AtomicBool::new(false));
    let writer_finished = finished.clone();
    let bytes = input.to_vec();
    let writer = std::thread::spawn(move || -> io::Result<()> {
        let mut offset = 0;
        while offset < bytes.len() {
            match stdin.write(&bytes[offset..]) {
                Ok(0) => return Err(refused("host_tool_input_closed")),
                Ok(count) => offset += count,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    if writer_finished.load(Ordering::Acquire) {
                        return Err(refused("host_tool_input_unsettled"));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) => return Err(error),
            }
        }
        Ok(())
    });
    let overflow = Arc::new(AtomicBool::new(false));
    let error_reader = stderr.map(|stderr| {
        let finished = finished.clone();
        let overflow = overflow.clone();
        std::thread::spawn(move || read_bounded_output(stderr, finished, overflow))
    });
    let excessive = overflow.clone();
    let reader_finished = finished.clone();
    let reader = std::thread::spawn(move || -> io::Result<Vec<u8>> {
        let mut result = Vec::new();
        let mut buffer = [0; 65536];
        loop {
            let count = match stdout.read(&mut buffer) {
                Ok(count) => count,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    if reader_finished.load(Ordering::Acquire) {
                        return Err(refused("host_tool_descendants_unsettled"));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                    continue;
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            };
            if count == 0 {
                break;
            }
            if result.len() + count > 8388608 {
                excessive.store(true, Ordering::Release);
            } else {
                result.extend_from_slice(&buffer[..count]);
            }
        }
        Ok(result)
    });
    let deadline = Instant::now() + Duration::from_secs(1800);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                finished.store(true, Ordering::Release);
                break status;
            }
            Ok(None) => {}
            Err(error) => {
                finished.store(true, Ordering::Release);
                return Err(error);
            }
        }
        #[cfg(feature = "qualification-guest")]
        let qualification_failed = crate::guest_authority::measurement_failed();
        #[cfg(not(feature = "qualification-guest"))]
        let qualification_failed = false;
        if overflow.load(Ordering::Acquire) || Instant::now() >= deadline || qualification_failed {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.wait();
            finished.store(true, Ordering::Release);
            return Err(refused("host_tool_bound_exceeded"));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    writer
        .join()
        .map_err(|_| refused("host_tool_input_failed"))??;
    let output = reader
        .join()
        .map_err(|_| refused("host_tool_output_failed"))??;
    let error_output = match error_reader {
        Some(reader) => reader
            .join()
            .map_err(|_| refused("host_tool_error_output_failed"))??,
        None => Vec::new(),
    };
    #[cfg(not(feature = "qualification-guest"))]
    drop(error_output);
    #[cfg(feature = "qualification-guest")]
    if std::path::Path::new("/var/lib/concord-qualification/authority.json").exists() {
        use sha2::Digest;
        use std::os::unix::process::ExitStatusExt;
        crate::guest_authority::event(
            serde_json::json!({"kind":"invocation","stage":"native","observation":{"argv":std::iter::once(program.to_string()).chain(args.iter().cloned()).collect::<Vec<_>>(),"exitCode":status.code(),"signal":status.signal(),"stdout":{"bytes":output.len(),"sha256":format!("{:x}",sha2::Sha256::digest(&output)),"limitBytes":8388608,"truncated":overflow.load(Ordering::Acquire)},"stderr":{"bytes":error_output.len(),"sha256":format!("{:x}",sha2::Sha256::digest(&error_output)),"limitBytes":8388608,"truncated":overflow.load(Ordering::Acquire)}}}),
        )?;
    }
    drop(executable);
    if !status.success() || overflow.load(Ordering::Acquire) {
        return Err(refused("host_tool_failed"));
    }
    Ok(output)
}

fn read_bounded_output(
    mut stream: impl Read,
    finished: Arc<AtomicBool>,
    overflow: Arc<AtomicBool>,
) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut buffer = [0; 65536];
    loop {
        match stream.read(&mut buffer) {
            Ok(0) => return Ok(bytes),
            Ok(n) => {
                if bytes.len() + n > 8388608 {
                    overflow.store(true, Ordering::Release);
                } else {
                    bytes.extend_from_slice(&buffer[..n]);
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                if finished.load(Ordering::Acquire) {
                    return Err(refused("host_tool_descendants_unsettled"));
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => return Err(e),
        }
    }
}

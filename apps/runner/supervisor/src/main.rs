use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
mod attestation;
mod destination;
mod quota;
mod secret;
use std::os::linux::net::SocketAddrExt;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{SocketAddr, UnixListener, UnixStream};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    Arc,
};
use std::thread;
use std::time::{Duration, Instant};

struct Captured {
    bytes: Vec<u8>,
    exceeded: bool,
    failed: bool,
}
fn capture(mut source: impl Read, limit: usize) -> Captured {
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 65536];
    loop {
        match source.read(&mut buffer) {
            Ok(0) => {
                return Captured {
                    bytes,
                    exceeded: false,
                    failed: false,
                }
            }
            Err(_) => {
                return Captured {
                    bytes,
                    exceeded: false,
                    failed: true,
                }
            }
            Ok(count) => {
                let retain = count.min(limit - bytes.len());
                bytes.extend_from_slice(&buffer[..retain]);
                if retain != count {
                    return Captured {
                        bytes,
                        exceeded: true,
                        failed: false,
                    };
                }
            }
        }
    }
}
struct ProcessOutcome {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    reason: String,
    code: Option<i32>,
    signal: Option<i32>,
    disk_error: Option<i32>,
}
fn run_process(
    command: Command,
    budget: Duration,
    stdout_limit: usize,
    stderr_limit: usize,
    cancel: Arc<AtomicBool>,
) -> io::Result<ProcessOutcome> {
    run_observed_process(
        command,
        budget,
        stdout_limit,
        stderr_limit,
        cancel,
        false,
        None,
    )
}
fn workload_status(pid: i32, blocking: bool) -> io::Result<Option<std::process::ExitStatus>> {
    loop {
        let mut status = 0;
        let flags = libc::WUNTRACED | libc::WCONTINUED | if blocking { 0 } else { libc::WNOHANG };
        let waited = unsafe { libc::waitpid(pid, &mut status, flags) };
        if waited == 0 {
            return Ok(None);
        }
        if waited < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        if libc::WIFEXITED(status) || libc::WIFSIGNALED(status) {
            return Ok(Some(std::process::ExitStatus::from_raw(status)));
        }
        if libc::WIFSTOPPED(status) {
            // A workload may request TRACEME itself. Detach an unsolicited trace
            // and resume job-control stops; neither is a process exit. Do not use
            // Child::try_wait, which can cache a ptrace stop as its final status.
            unsafe {
                libc::ptrace(libc::PTRACE_DETACH, pid, 0, 0);
                libc::kill(pid, libc::SIGCONT);
            }
        }
        if !blocking {
            return Ok(None);
        }
    }
}
fn run_observed_process(
    mut command: Command,
    budget: Duration,
    stdout_limit: usize,
    stderr_limit: usize,
    cancel: Arc<AtomicBool>,
    observe: bool,
    destination: Option<&destination::Exchange>,
) -> io::Result<ProcessOutcome> {
    if observe {
        unsafe {
            command.pre_exec(|| {
                if libc::ptrace(libc::PTRACE_TRACEME, 0, 0, 0) < 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    let mut child = command.spawn()?;
    let pid = child.id() as i32;
    let mut trace = observe.then(|| quota::Trace::new(pid));
    let output_reason = Arc::new(AtomicU8::new(0));
    let reader = |source, limit, reason, output_reason: Arc<AtomicU8>| {
        thread::spawn(move || {
            let captured = capture(source, limit);
            if captured.exceeded {
                let _ =
                    output_reason.compare_exchange(0, reason, Ordering::SeqCst, Ordering::SeqCst);
            }
            if captured.failed {
                let _ = output_reason.compare_exchange(0, 3, Ordering::SeqCst, Ordering::SeqCst);
            }
            captured.bytes
        })
    };
    let stdout = reader(
        child.stdout.take().unwrap(),
        stdout_limit,
        1,
        output_reason.clone(),
    );
    // Separate closure because stdout and stderr have distinct concrete types.
    let stderr_source = child.stderr.take().unwrap();
    let stderr_reason = output_reason.clone();
    let stderr = thread::spawn(move || {
        let captured = capture(stderr_source, stderr_limit);
        if captured.exceeded {
            let _ = stderr_reason.compare_exchange(0, 2, Ordering::SeqCst, Ordering::SeqCst);
        }
        if captured.failed {
            let _ = stderr_reason.compare_exchange(0, 3, Ordering::SeqCst, Ordering::SeqCst);
        }
        captured.bytes
    });
    let start = Instant::now();
    let reason;
    let mut status;
    loop {
        status = if let Some(trace) = &mut trace {
            trace.poll()?;
            trace.status
        } else {
            workload_status(pid, false)?
        };
        let output = output_reason.load(Ordering::SeqCst);
        if output != 0 {
            reason = match output {
                1 => "stdout_limit",
                2 => "stderr_limit",
                _ => "collection_failed",
            };
            break;
        }
        if cancel.load(Ordering::SeqCst) {
            reason = "cancelled";
            break;
        }
        if status.is_some() {
            reason = "process_exited";
            break;
        }
        if start.elapsed() >= budget {
            reason = "wall_time_limit";
            break;
        }
        if observe {
            thread::yield_now();
        } else {
            thread::sleep(Duration::from_millis(10));
        }
    }
    if let Some(exchange) = destination {
        exchange.close();
    }
    // PID 1 can kill every workload descendant, including setsid children. Local
    // process tests deliberately have only process-group authority.
    let target = if std::process::id() == 1 { -1 } else { -pid };
    unsafe {
        libc::kill(target, libc::SIGTERM);
    }
    if status.is_none() {
        let grace = Instant::now();
        while grace.elapsed() < Duration::from_secs(2) {
            status = if let Some(trace) = &mut trace {
                trace.poll()?;
                trace.status
            } else {
                workload_status(pid, false)?
            };
            if status.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    unsafe {
        libc::kill(target, libc::SIGKILL);
    }
    let status = if let Some(trace) = &mut trace {
        trace.finish()?
    } else {
        match status {
            Some(value) => value,
            None => workload_status(pid, true)?
                .ok_or_else(|| io::Error::other("missing workload exit"))?,
        }
    };
    if std::process::id() == 1 {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            unsafe { while libc::waitpid(-1, std::ptr::null_mut(), libc::WNOHANG) > 0 {} }
            let mut remaining = false;
            for entry in fs::read_dir("/proc")? {
                let entry = entry?;
                let Some(pid) = entry
                    .file_name()
                    .to_str()
                    .and_then(|value| value.parse::<u32>().ok())
                else {
                    continue;
                };
                if pid == 1 {
                    continue;
                }
                match fs::read_to_string(entry.path().join("status")) {
                    Ok(status) => {
                        if status
                            .lines()
                            .find(|line| line.starts_with("Uid:"))
                            .and_then(|line| line.split_whitespace().nth(1))
                            == Some("1000")
                        {
                            remaining = true;
                        }
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
            if !remaining {
                break;
            }
            if Instant::now() >= deadline {
                return Err(io::Error::other("workload descendants remain"));
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
    let stdout = stdout
        .join()
        .map_err(|_| io::Error::other("output reader"))?;
    let stderr = stderr
        .join()
        .map_err(|_| io::Error::other("output reader"))?;
    let output = output_reason.load(Ordering::SeqCst);
    let reason = if reason == "process_exited" && output != 0 {
        match output {
            1 => "stdout_limit",
            2 => "stderr_limit",
            _ => "collection_failed",
        }
    } else {
        reason
    };
    Ok(ProcessOutcome {
        stdout,
        stderr,
        reason: reason.into(),
        code: status.code(),
        signal: status.signal(),
        disk_error: trace.and_then(|trace| trace.disk_error),
    })
}
const VERSION: &str = "command-supervisor-v1";
#[derive(Deserialize, Serialize, Clone, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CommandSpec {
    executable: String,
    arguments: Vec<String>,
    working_directory: String,
}
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Control {
    version: String,
    action: String,
    token: String,
    operation: String,
    command: Option<CommandSpec>,
    command_id: Option<String>,
    revision: Option<String>,
    destination: Option<String>,
    secret_name: Option<String>,
    secret_bytes: Option<Vec<u8>>,
    destination_response: Option<destination::Response>,
    artifact: Option<String>,
    offset: Option<usize>,
    configuration_digest: Option<String>,
    challenge: Option<String>,
    expected: Option<attestation::Expected>,
}
fn checksum(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn configuration_digest(request: &Control) -> io::Result<String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Configuration<'a> {
        version: &'a str,
        operation: &'a str,
        command_id: &'a str,
        command: &'a CommandSpec,
        revision: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        destination: Option<&'a str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        secret_name: Option<&'a str>,
    }
    let value = Configuration {
        version: VERSION,
        operation: &request.operation,
        command_id: request
            .command_id
            .as_deref()
            .ok_or_else(|| io::Error::other("command id"))?,
        command: request
            .command
            .as_ref()
            .ok_or_else(|| io::Error::other("command"))?,
        revision: request
            .revision
            .as_deref()
            .ok_or_else(|| io::Error::other("revision"))?,
        destination: request.destination.as_deref(),
        secret_name: request.secret_name.as_deref(),
    };
    Ok(checksum(&serde_json::to_vec(&value)?))
}
fn authorized(expected: &str, actual: &str) -> bool {
    expected.len() == 64
        && actual.len() == 64
        && expected
            .bytes()
            .zip(actual.bytes())
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}
fn timestamp() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as _;
    let mut tm = unsafe { std::mem::zeroed::<libc::tm>() };
    unsafe {
        libc::gmtime_r(&now, &mut tm);
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.000Z",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min,
        tm.tm_sec
    )
}
struct Execution {
    request: Control,
    metadata: Value,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    diff: Vec<u8>,
    collection_quiescent: bool,
    destination: destination::Exchange,
}
fn copy_tree(source: &Path, target: &Path, deadline: Instant) -> io::Result<()> {
    for entry in fs::read_dir(source)? {
        if Instant::now() >= deadline {
            return Err(io::Error::other("setup deadline"));
        }
        let entry = entry?;
        if entry.file_name() == ".git" {
            continue;
        }
        let from = entry.path();
        let to = target.join(entry.file_name());
        let info = fs::symlink_metadata(&from)?;
        if info.is_dir() {
            fs::create_dir(&to)?;
            copy_tree(&from, &to, deadline)?;
        } else if info.file_type().is_symlink() {
            std::os::unix::fs::symlink(fs::read_link(from)?, to)?;
        } else if info.is_file() {
            let mut source = File::open(&from)?;
            let mut target = File::create(&to)?;
            let mut bytes = [0u8; 65536];
            loop {
                if Instant::now() >= deadline {
                    return Err(io::Error::other("setup deadline"));
                }
                let n = source.read(&mut bytes)?;
                if n == 0 {
                    break;
                }
                target.write_all(&bytes[..n])?;
            }
            fs::set_permissions(
                to,
                fs::Permissions::from_mode(if info.permissions().mode() & 0o111 != 0 {
                    0o755
                } else {
                    0o644
                }),
            )?;
        } else {
            return Err(io::Error::other("unsafe base"));
        }
    }
    Ok(())
}
fn bound_metadata(metadata: &mut Value, diff: &mut Vec<u8>) {
    struct SizeLimit(usize);
    impl Write for SizeLimit {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.0 = self
                .0
                .checked_sub(bytes.len())
                .ok_or_else(|| io::Error::other("metadata limit"))?;
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    if serde_json::to_writer(SizeLimit(48 * 1024 * 1024 - 65536), &metadata).is_err() {
        // Collection cannot replace an earlier process termination winner.
        // An ordinary exit, or an unrepresentable collection-limit report,
        // instead becomes a small collection failure.
        if !matches!(
            metadata["reason"].as_str(),
            Some(
                "cancelled"
                    | "wall_time_limit"
                    | "stdout_limit"
                    | "stderr_limit"
                    | "memory_limit"
                    | "process_limit"
                    | "disk_limit"
                    | "sandbox_setup_failed"
            )
        ) {
            metadata["reason"] = json!("collection_failed");
        }
        metadata["changedFiles"] = json!({"complete":false,"files":[]});
        metadata["diffBytes"] = Value::Null;
        metadata["diffChecksum"] = Value::Null;
        metadata
            .as_object_mut()
            .unwrap()
            .remove("diffBytesLowerBound");
        diff.clear();
    }
}
fn execute(
    request: Control,
    mut secret_bytes: Option<Vec<u8>>,
    state: Arc<Mutex<Option<Execution>>>,
    cancelled: Arc<AtomicBool>,
) {
    let started = timestamp();
    let mut metadata = json!({"version":VERSION,"operation":request.operation,"configurationDigest":request.configuration_digest,"state":"running","reason":"sandbox_setup_failed","exitCode":null,"signal":null,"startedAt":started,"completedAt":started,"stdoutBytes":0,"stderrBytes":0,"diffBytes":null,"changedFiles":{"complete":false,"files":[]}});
    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let mut diff = Vec::new();
    let mut collection_quiescent = false;
    let work = || -> io::Result<ProcessOutcome> {
        let command = request
            .command
            .as_ref()
            .ok_or_else(|| io::Error::other("missing command"))?;
        let revision = request
            .revision
            .as_ref()
            .ok_or_else(|| io::Error::other("missing revision"))?;
        if ![40, 64].contains(&revision.len())
            || !revision.bytes().all(|b| b.is_ascii_hexdigit())
            || command.executable.is_empty()
            || command.executable.len() > 64
            || !command
                .executable
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._+-".contains(&b))
            || command.arguments.len() > 128
            || command
                .arguments
                .iter()
                .any(|s| s.len() > 4096 || s.contains('\0'))
            || command.arguments.iter().map(String::len).sum::<usize>() + command.executable.len()
                > 32768
            || command.working_directory.len() > 1024
            || (command.working_directory != "."
                && command
                    .working_directory
                    .split('/')
                    .any(|s| s.is_empty() || s == "." || s == ".."))
        {
            return Err(io::Error::other("invalid command"));
        }
        for directory in ["home", "tmp", "cache"] {
            fs::create_dir(Path::new("/workspace").join(directory))?;
        }
        let deadline = Instant::now() + Duration::from_secs(60);
        let mut clone = Command::new("git");
        clone
            .env_clear()
            .env("PATH", "/usr/local/bin:/usr/bin:/bin")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .stdin(Stdio::null())
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "safe.directory=/inputs/code",
                "-c",
                "safe.directory=/inputs/code/.git",
                "-c",
                "protocol.allow=never",
                "-c",
                "protocol.file.allow=always",
                "clone",
                "--no-local",
                "--no-hardlinks",
                "--no-checkout",
                "--template=",
                "/inputs/code",
                "/workspace/repo",
            ]);
        checked_git(clone, deadline, 65536)?;
        let mut remove_remote = git_command(Path::new("/workspace/repo/.git"));
        remove_remote.args(["config", "--remove-section", "remote.origin"]);
        checked_git(remove_remote, deadline, 65536)?;
        let _ = fs::remove_file("/workspace/repo/.git/FETCH_HEAD");
        let mut checkout = git_command(Path::new("/workspace/repo/.git"));
        checkout.args(["--work-tree=/workspace/repo", "reset", "--mixed", revision]);
        checked_git(checkout, deadline, 65536)?;
        copy_tree(
            Path::new("/inputs/code"),
            Path::new("/workspace/repo"),
            deadline,
        )?;
        let mut head = git_command(Path::new("/workspace/repo/.git"));
        head.args(["rev-parse", "HEAD"]);
        if String::from_utf8_lossy(&checked_git(head, deadline, 128)?).trim() != revision {
            return Err(io::Error::other("wrong pin"));
        }
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
        let root = File::open("/workspace/repo")?;
        #[repr(C)]
        struct OpenHow {
            flags: u64,
            mode: u64,
            resolve: u64,
        }
        let how = OpenHow {
            flags: (libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) as u64,
            mode: 0,
            resolve: 0x08 | 0x02,
        };
        let path = std::ffi::CString::new(command.working_directory.as_bytes())
            .map_err(io::Error::other)?;
        let fd = unsafe {
            libc::syscall(
                libc::SYS_openat2,
                root.as_raw_fd(),
                path.as_ptr(),
                &how,
                std::mem::size_of::<OpenHow>(),
            )
        } as i32;
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let cwd = unsafe { OwnedFd::from_raw_fd(fd) };
        let mut process = Command::new(&command.executable);
        process
            .args(&command.arguments)
            .env_clear()
            .stdin(Stdio::null());
        for (key, value) in [
            ("PATH", "/usr/local/bin:/usr/bin:/bin"),
            ("HOME", "/workspace/home"),
            ("TMPDIR", "/workspace/tmp"),
            ("LANG", "C.UTF-8"),
            ("LC_ALL", "C.UTF-8"),
            ("CI", "1"),
            ("GIT_PAGER", "cat"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("XDG_CACHE_HOME", "/workspace/cache"),
            ("npm_config_cache", "/workspace/cache/npm"),
            ("PNPM_HOME", "/workspace/cache/pnpm"),
        ] {
            process.env(key, value);
        }
        process
            .env("CONCORD_EXECUTION_OPERATION_ID", &request.operation)
            .env(
                "CONCORD_COMMAND_ID",
                request.command_id.as_deref().unwrap_or(""),
            );
        unsafe {
            process.pre_exec(move || {
                if libc::fchdir(cwd.as_raw_fd()) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        if cancelled.load(Ordering::SeqCst) {
            return Ok(ProcessOutcome {
                stdout: vec![],
                stderr: vec![],
                reason: "cancelled".into(),
                code: None,
                signal: None,
                disk_error: None,
            });
        }
        let exchange = state.lock().unwrap().as_ref().unwrap().destination.clone();
        let _listener = if let Some(origin) = &request.destination {
            let path = Path::new("/workspace/destination.sock");
            process
                .env("CONCORD_DESTINATION_SOCKET", path)
                .env("CONCORD_DESTINATION_ORIGIN", origin);
            Some(exchange.listen(path)?)
        } else {
            None
        };
        let _secret_file = match (&request.secret_name, secret_bytes.as_mut()) {
            (Some(_), Some(bytes)) => Some(secret::attach(&mut process, bytes)?),
            (None, None) => None,
            _ => return Err(io::Error::other("secret unavailable")),
        };
        run_observed_process(
            process,
            Duration::from_secs(300),
            10485760,
            10485760,
            cancelled,
            false,
            Some(&exchange),
        )
    };
    let oom_before = counter("/sys/fs/cgroup/memory.events", "oom_kill").ok();
    let pids_before = counter("/sys/fs/cgroup/pids.events", "max").ok();
    match work() {
        Ok(mut result) => {
            if result.reason == "process_exited" {
                if oom_before
                    .zip(counter("/sys/fs/cgroup/memory.events", "oom_kill").ok())
                    .is_some_and(|(before, after)| after > before)
                {
                    result.reason = "memory_limit".into();
                } else if pids_before
                    .zip(counter("/sys/fs/cgroup/pids.events", "max").ok())
                    .is_some_and(|(before, after)| after > before)
                {
                    result.reason = "process_limit".into();
                }
            }
            stdout = result.stdout;
            stderr = result.stderr;
            metadata["reason"] = json!(result.reason);
            metadata["exitCode"] = json!(result.code);
            metadata["signal"] = match result.signal {
                Some(signal) => json!(match signal {
                    libc::SIGKILL => "SIGKILL".to_string(),
                    libc::SIGTERM => "SIGTERM".to_string(),
                    libc::SIGABRT => "SIGABRT".to_string(),
                    libc::SIGSEGV => "SIGSEGV".to_string(),
                    libc::SIGPIPE => "SIGPIPE".to_string(),
                    libc::SIGINT => "SIGINT".to_string(),
                    _ => format!("SIG{signal}"),
                }),
                None => Value::Null,
            };
            let quiescent = fs::read_dir("/proc").and_then(|entries| {
                for entry in entries {
                    let entry = entry?;
                    let Some(pid) = entry
                        .file_name()
                        .to_str()
                        .and_then(|name| name.parse::<u32>().ok())
                    else {
                        continue;
                    };
                    if pid == 1 {
                        continue;
                    }
                    match fs::read_to_string(entry.path().join("status")) {
                        Ok(status)
                            if status
                                .lines()
                                .find(|line| line.starts_with("Uid:"))
                                .and_then(|line| line.split_whitespace().nth(1))
                                == Some("1000") =>
                        {
                            return Err(io::Error::other("workload remains before collection"))
                        }
                        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                        _ => {}
                    }
                }
                Ok(())
            });
            collection_quiescent = quiescent.is_ok();
            if request.secret_name.is_some() {
                // File contents and names are also workload-controlled output.
                // Never run diff collection or expose paths for this command.
                if !collection_quiescent {
                    metadata["reason"] = json!("collection_failed");
                }
            } else {
                match quiescent.and_then(|_| {
                    collect(
                        Path::new("/workspace"),
                        Path::new("/workspace/repo"),
                        Path::new("/inputs/code"),
                        request.revision.as_deref().unwrap_or(""),
                        Duration::from_secs(60),
                    )
                }) {
                    Ok(collection) => {
                        metadata["changedFiles"] =
                            json!({"complete":collection.complete,"files":collection.files});
                        metadata["diffBytes"] = json!(collection.diff.as_ref().map(Vec::len));
                        diff = collection.diff.unwrap_or_default();
                        if let Some(size) = collection.lower_bound {
                            metadata["diffBytesLowerBound"] = json!(size);
                        }
                        if let Some(reason) = collection.reason {
                            if result.reason == "process_exited" {
                                metadata["reason"] = json!(reason);
                            }
                        }
                    }
                    Err(error) => {
                        if result.reason == "process_exited" {
                            metadata["reason"] = json!(if matches!(
                                error.raw_os_error(),
                                Some(libc::EDQUOT | libc::ENOSPC)
                            ) {
                                "disk_limit"
                            } else {
                                "collection_failed"
                            });
                        }
                    }
                }
            }
        }
        Err(error) => {
            if matches!(error.raw_os_error(), Some(libc::EDQUOT | libc::ENOSPC)) {
                metadata["reason"] = json!("disk_limit");
            }
        }
    }
    metadata["stdoutBytes"] = json!(stdout.len());
    metadata["stderrBytes"] = json!(stderr.len());
    metadata["stdoutChecksum"] = json!(checksum(&stdout));
    metadata["stderrChecksum"] = json!(checksum(&stderr));
    metadata["diffChecksum"] = if metadata["diffBytes"].is_null() {
        Value::Null
    } else {
        json!(checksum(&diff))
    };
    metadata["state"] = json!("terminal");
    metadata["completedAt"] = json!(timestamp());
    bound_metadata(&mut metadata, &mut diff);
    *state.lock().unwrap() = Some(Execution {
        request,
        metadata,
        stdout,
        stderr,
        diff,
        collection_quiescent,
        destination: destination::Exchange::default(),
    });
}
fn protect() -> io::Result<()> {
    if unsafe { libc::prctl(libc::PR_SET_DUMPABLE, 0) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::setrlimit(libc::RLIMIT_CORE, &limit) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // Rust installs stack-overflow handlers. PID-1 protection only rejects
    // workload signals without a handler, so restore defaults before launch.
    for signal in [
        libc::SIGSEGV,
        libc::SIGBUS,
        libc::SIGILL,
        libc::SIGFPE,
        libc::SIGABRT,
        libc::SIGTERM,
        libc::SIGINT,
        libc::SIGHUP,
        libc::SIGUSR1,
        libc::SIGUSR2,
    ] {
        unsafe {
            libc::signal(signal, libc::SIG_DFL);
        }
    }
    Ok(())
}
fn fence_configuration(
    request: &Control,
    execution: Option<&Execution>,
    fence: &mut Option<(String, String)>,
) -> Option<Value> {
    if request.command.is_some()
        || request.command_id.is_some()
        || request.revision.is_some()
        || request.configuration_digest.is_some()
        || request.artifact.is_some()
        || request.offset.is_some()
        || request.challenge.is_some()
        || request.expected.is_some()
    {
        return None;
    }
    if let Some(execution) = execution {
        return (execution.request.operation == request.operation
            && authorized(&execution.request.token, &request.token))
        .then(|| json!({"state":"configured"}));
    }
    if let Some((operation, token)) = fence {
        if operation != &request.operation || !authorized(token, &request.token) {
            return None;
        }
    } else {
        *fence = Some((request.operation.clone(), request.token.clone()));
    }
    Some(json!({"state":"not_configured"}))
}
fn control_peer(uid: u32, gid: u32) -> bool {
    uid == 1001 && gid == 1001
}
#[derive(Default)]
struct SetupState {
    binding: Option<Control>,
    report: Option<Value>,
    fence: Option<(String, String)>,
    configured: bool,
}
impl SetupState {
    fn matches(&self, request: &Control) -> bool {
        self.binding.as_ref().is_none_or(|binding| {
            binding.operation == request.operation && authorized(&binding.token, &request.token)
        })
    }
    fn attest(
        &mut self,
        request: &Control,
        observe: impl FnOnce() -> io::Result<Value>,
    ) -> Option<Value> {
        if self.configured
            || self.fence.is_some()
            || !self.matches(request)
            || request.version != VERSION
            || request.action != "attest"
            || request.operation.len() != 36
            || !attestation::hex(&request.token)
            || !request.challenge.as_deref().is_some_and(attestation::hex)
            || !request
                .configuration_digest
                .as_deref()
                .is_some_and(attestation::hex)
            || request.expected.is_none()
            || request.command.is_some()
            || request.command_id.is_some()
            || request.revision.is_some()
            || request.artifact.is_some()
            || request.offset.is_some()
        {
            return None;
        }
        if self.binding.as_ref().is_some_and(|binding| {
            binding.challenge != request.challenge
                || binding.configuration_digest != request.configuration_digest
                || binding.expected != request.expected
        }) {
            return None;
        }
        let report = observe().ok()?;
        if serde_json::to_vec(&report).ok()?.len() > 262144 {
            return None;
        }
        self.binding = Some(request.clone());
        self.report = Some(report.clone());
        Some(report)
    }
    fn fence(&mut self, request: &Control, current: Option<&Execution>) -> Option<Value> {
        if !self.matches(request) {
            return None;
        }
        fence_configuration(request, current, &mut self.fence)
    }
    fn configure(
        &mut self,
        request: &Control,
        observe: impl FnOnce(&attestation::Expected) -> io::Result<Value>,
        launch: impl FnOnce(),
    ) -> bool {
        if self.configured
            || self.fence.is_some()
            || !self.matches(request)
            || request.version != VERSION
            || request.action != "configure"
            || request.expected.is_some()
            || request.artifact.is_some()
            || request.offset.is_some()
            || configuration_digest(request).ok().as_ref() != request.configuration_digest.as_ref()
        {
            return false;
        }
        let Some(binding) = &self.binding else {
            return false;
        };
        if binding.challenge != request.challenge
            || binding.configuration_digest != request.configuration_digest
        {
            return false;
        }
        let Some(expected) = binding.expected.as_ref() else {
            return false;
        };
        let Ok(report) = observe(expected) else {
            return false;
        };
        if self.report.as_ref() != Some(&report) {
            return false;
        }
        self.configured = true;
        launch();
        true
    }
}
fn serve() -> io::Result<()> {
    use std::os::fd::AsRawFd;
    if std::process::id() != 1 || unsafe { libc::getuid() } != 1000 {
        return Err(io::Error::other("isolated PID 1 required"));
    }
    protect()?;
    let address = SocketAddr::from_abstract_name(b"concord-command-supervisor-v1")?;
    let listener = UnixListener::bind_addr(&address)?;
    let state: Arc<Mutex<Option<Execution>>> = Arc::new(Mutex::new(None));
    let cancel = Arc::new(AtomicBool::new(false));
    let mut setup = SetupState::default();
    let mut maintenance_start: Option<std::sync::mpsc::Sender<()>> = None;
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else { continue };
        let mut peer = unsafe { std::mem::zeroed::<libc::ucred>() };
        let mut length = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        if unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                &mut peer as *mut _ as *mut libc::c_void,
                &mut length,
            )
        } != 0
            || !control_peer(peer.uid, peer.gid)
        {
            continue;
        }
        stream.set_read_timeout(Some(Duration::from_millis(100)))?;
        stream.set_write_timeout(Some(Duration::from_secs(2)))?;
        let mut bytes = Vec::new();
        if (&mut stream).take(262145).read_to_end(&mut bytes).is_err() || bytes.len() > 262144 {
            continue;
        }
        let Ok(mut request) = serde_json::from_slice::<Control>(&bytes) else {
            continue;
        };
        bytes.fill(0);
        let secret_bytes = request.secret_bytes.take();
        if request.version != VERSION
            || request.token.len() != 64
            || request.operation.len() != 36
            || (request.destination.is_some() && request.action != "configure")
            || (request.secret_name.is_some() != secret_bytes.is_some())
            || (request.secret_name.is_some()
                && (request.action != "configure"
                    || request.destination.is_some()
                    || std::env::args().nth(1).as_deref() != Some("serve")))
            || secret_bytes
                .as_ref()
                .is_some_and(|bytes| bytes.is_empty() || bytes.len() > 8192)
            || (request.destination_response.is_some()
                != (request.action == "destination-response"))
        {
            continue;
        }
        let mut current = state.lock().unwrap();
        if request.action == "attest" {
            if current.is_some() {
                continue;
            }
            if let Some(report) = setup.attest(&request, || {
                let report = attestation::observe(
                    &request.operation,
                    request.challenge.as_deref().unwrap(),
                    request.configuration_digest.as_deref().unwrap(),
                    request.expected.as_ref().unwrap(),
                )?;
                serde_json::to_value(report).map_err(io::Error::other)
            }) {
                let _ = serde_json::to_writer(&mut stream, &report);
            }
            continue;
        }
        if request.action == "fence-unconfigured" {
            if let Some(reply) = setup.fence(&request, current.as_ref()) {
                let _ = serde_json::to_writer(&mut stream, &reply);
            }
            continue;
        }
        if current.is_none() {
            let expected = setup
                .binding
                .as_ref()
                .and_then(|binding| binding.expected.clone());
            let accepted=setup.configure(&request,|expected|{
                serde_json::to_value(attestation::observe(&request.operation,request.challenge.as_deref().unwrap(),request.configuration_digest.as_deref().unwrap(),expected)?).map_err(io::Error::other)
            },||{
            *current = Some(Execution {
                request: request.clone(),
                metadata: json!({"version":VERSION,"operation":request.operation,"configurationDigest":request.configuration_digest,"state":"running"}),
                stdout: vec![],
                stderr: vec![],
                diff: vec![],
                collection_quiescent: false,
                destination: destination::Exchange::default(),
            });
            let shared = state.clone();
            let stop = cancel.clone();
            let configured = request.clone();
            let mode=std::env::args().nth(1).unwrap_or_default();
            if mode=="probe"||mode=="clean" {
                let (start,ready)=std::sync::mpsc::channel();maintenance_start=Some(start);
                thread::spawn(move||{if ready.recv().is_err(){return;}let expected=expected.unwrap();let result=if mode=="probe"{probe(expected.project_id,&expected)}else{clean()};shared.lock().unwrap().as_mut().unwrap().metadata=json!({"version":VERSION,"operation":configured.operation,"configurationDigest":configured.configuration_digest,"state":"terminal","success":result.is_ok()});});
            } else {thread::spawn(move || execute(configured, secret_bytes, shared, stop));}
            });
            if !accepted {
                continue;
            }
        }
        let execution = current.as_ref().unwrap();
        if execution.request.operation != request.operation
            || !authorized(&execution.request.token, &request.token)
        {
            continue;
        }
        if request.action == "configure"
            && (execution.request.command != request.command
                || execution.request.destination != request.destination
                || execution.request.secret_name != request.secret_name
                || execution.request.revision != request.revision
                || execution.request.command_id != request.command_id
                || execution.request.configuration_digest != request.configuration_digest)
            || request.action == "configure" && execution.request.challenge != request.challenge
            || request.action == "configure" && request.expected.is_some()
        {
            continue;
        }
        if request.action != "configure"
            && (request.command.is_some()
                || request.command_id.is_some()
                || request.revision.is_some()
                || request.configuration_digest.is_some())
            || request.action != "configure"
                && (request.challenge.is_some() || request.expected.is_some())
        {
            continue;
        }
        match request.action.as_str() {
            "configure" => {
                if stream.write_all(b"{\"accepted\":true}").is_ok() {
                    if let Some(start) = maintenance_start.take() {
                        let _ = start.send(());
                    }
                }
            }
            "cancel" => {
                execution.destination.close();
                cancel.store(true, Ordering::SeqCst);
                let _ = stream.write_all(b"{\"accepted\":true}");
            }
            "status" => {
                let mut status = execution.metadata.clone();
                if let Some(pending) = execution.destination.pending() {
                    status["destinationRequest"] = json!(pending);
                }
                let _ = serde_json::to_writer(&mut stream, &status);
            }
            "destination-response" => {
                let accepted = execution
                    .destination
                    .respond(request.destination_response.as_ref().unwrap());
                let _ = serde_json::to_writer(&mut stream, &json!({"accepted":accepted}));
            }
            "collection-quiescence" => {
                let _ = serde_json::to_writer(
                    &mut stream,
                    &json!({"verified":execution.collection_quiescent}),
                );
            }
            "read-artifact" if execution.metadata["state"] == "terminal" => {
                let output = match request.artifact.as_deref() {
                    Some("stdout") => &execution.stdout,
                    Some("stderr") => &execution.stderr,
                    Some("diff") => &execution.diff,
                    _ => continue,
                };
                let Some(offset) = request.offset else {
                    continue;
                };
                if offset > output.len() {
                    continue;
                }
                let _ = stream.write_all(&output[offset..(offset + 65536).min(output.len())]);
            }
            "ack-collected"
                if execution.metadata["state"] == "terminal"
                    || execution.metadata["state"] == "acknowledged" =>
            {
                let execution = current.as_mut().unwrap();
                execution.stdout.clear();
                execution.stderr.clear();
                execution.diff.clear();
                execution.metadata["state"] = json!("acknowledged");
                let _ = stream.write_all(b"{\"accepted\":true}");
            }
            _ => {}
        }
    }
    Ok(())
}
fn control() -> io::Result<()> {
    if unsafe { libc::getuid() } != 1001 || unsafe { libc::getgid() } != 1001 {
        return Err(io::Error::other("control identity required"));
    }
    protect()?;
    let mut input = Vec::new();
    io::stdin().take(262145).read_to_end(&mut input)?;
    if input.len() > 262144 {
        return Err(io::Error::other("control size"));
    }
    let mut socket = UnixStream::connect_addr(&SocketAddr::from_abstract_name(
        b"concord-command-supervisor-v1",
    )?)?;
    socket.set_read_timeout(Some(Duration::from_secs(8)))?;
    socket.set_write_timeout(Some(Duration::from_secs(2)))?;
    socket.write_all(&input)?;
    socket.shutdown(std::net::Shutdown::Write)?;
    io::copy(&mut socket.take(64 * 1024 * 1024 + 1), &mut io::stdout())?;
    Ok(())
}
fn clean() -> io::Result<()> {
    if std::process::id() != 1 || unsafe { libc::getuid() } != 1000 {
        return Err(io::Error::other("isolated cleanup required"));
    }
    fs::set_permissions("/workspace", fs::Permissions::from_mode(0o700))?;
    for entry in fs::read_dir("/workspace")? {
        remove_entry(&entry?.path())?;
    }
    fs::set_permissions("/workspace", fs::Permissions::from_mode(0o755))?;
    File::open("/workspace")?.sync_all()
}
fn counter(file: &str, key: &str) -> io::Result<u64> {
    fs::read_to_string(file)?
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(' ')?;
            if name == key {
                value.parse().ok()
            } else {
                None
            }
        })
        .ok_or_else(|| io::Error::other("missing cgroup counter"))
}
fn readonly_inputs(roots: &[&Path], mountinfo: &str) -> io::Result<()> {
    for root in roots {
        for directory in [root.to_path_buf(), root.join("nested")] {
            if !mountinfo.lines().any(|line| {
                let fields: Vec<_> = line.split_whitespace().collect();
                fields.get(4) == Some(&directory.to_str().unwrap())
                    && fields
                        .get(5)
                        .is_some_and(|value| value.split(',').any(|flag| flag == "ro"))
            }) {
                return Err(io::Error::other("recursive read-only mount missing"));
            }
        }
        for path in [root.join("top"), root.join("nested/child")] {
            if !fs::symlink_metadata(&path)?.is_file()
                || fs::read(&path)? != b"concord-readonly-probe-v1\n"
            {
                return Err(io::Error::other("read-only probe invalid"));
            }
            match fs::OpenOptions::new().write(true).open(path) {
                Err(error) if error.raw_os_error() == Some(libc::EROFS) => {}
                _ => return Err(io::Error::other("read-only enforcement missing")),
            }
        }
    }
    Ok(())
}
fn probe(project: u32, expected: &attestation::Expected) -> io::Result<()> {
    let paths = [
        "/inputs/code/top",
        "/inputs/code/nested/child",
        "/inputs/context/top",
        "/inputs/context/nested/child",
    ];
    if expected.canaries.len() != paths.len() {
        return Err(io::Error::other("canary identities required"));
    }
    for path in paths {
        let canary = expected
            .canaries
            .iter()
            .find(|c| c.destination == path)
            .ok_or_else(|| io::Error::other("canary identity missing"))?;
        if attestation::identity(path)? != canary.identity {
            return Err(io::Error::other("canary identity changed"));
        }
    }
    if std::process::id() != 1 || unsafe { libc::getuid() } != 1000 {
        return Err(io::Error::other("isolated probe required"));
    }
    clean()?;
    readonly_inputs(
        &[Path::new("/inputs/code"), Path::new("/inputs/context")],
        &fs::read_to_string("/proc/self/mountinfo")?,
    )?;
    let mut git = git_command(Path::new("/workspace/probe-git"));
    git.args(["init", "--bare", "--template="]);
    checked_git(git, Instant::now() + Duration::from_secs(30), 65536)?;
    remove_entry(Path::new("/workspace/probe-git"))?;
    if unsafe { libc::prctl(libc::PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) } != 1
        || unsafe { libc::unshare(libc::CLONE_NEWUSER) } == 0
    {
        return Err(io::Error::other(
            "namespace and privilege restrictions missing",
        ));
    }
    for (file, expected) in [
        ("memory.max", "536870912"),
        ("memory.swap.max", "0"),
        ("pids.max", "128"),
    ] {
        if fs::read_to_string(format!("/sys/fs/cgroup/{file}"))?.trim() != expected {
            return Err(io::Error::other("cgroup limits missing"));
        }
    }
    let cpu = fs::read_to_string("/sys/fs/cgroup/cpu.max")?;
    let values: Vec<_> = cpu.split_whitespace().collect();
    if values.len() != 2 || values[0] != values[1] || values[0] == "max" {
        return Err(io::Error::other("cpu limit missing"));
    }
    if fs::read_dir("/sys/class/net")?
        .any(|entry| entry.map(|e| e.file_name() != "lo").unwrap_or(true))
    {
        return Err(io::Error::other("network enabled"));
    }
    let throttled = counter("/sys/fs/cgroup/cpu.stat", "nr_throttled")?;
    let mut threads = vec![];
    for _ in 0..3 {
        threads.push(thread::spawn(|| {
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(2) {
                std::hint::spin_loop();
            }
        }));
    }
    for task in threads {
        task.join().map_err(|_| io::Error::other("cpu probe"))?;
    }
    if counter("/sys/fs/cgroup/cpu.stat", "nr_throttled")? <= throttled {
        return Err(io::Error::other("cpu not enforced"));
    }
    let denied = counter("/sys/fs/cgroup/pids.events", "max")?;
    let mut children = vec![];
    for _ in 0..140 {
        let pid = unsafe { libc::fork() };
        if pid == 0 {
            unsafe {
                loop {
                    libc::pause();
                }
            }
        }
        if pid < 0 {
            break;
        }
        children.push(pid);
    }
    for pid in &children {
        unsafe {
            libc::kill(*pid, libc::SIGKILL);
        }
    }
    for pid in &children {
        unsafe {
            libc::waitpid(*pid, std::ptr::null_mut(), 0);
        }
    }
    if children.len() >= 128 || counter("/sys/fs/cgroup/pids.events", "max")? <= denied {
        return Err(io::Error::other("pids not enforced"));
    }
    let oom = counter("/sys/fs/cgroup/memory.events", "oom_kill")?;
    let mut memory = Command::new("/usr/local/bin/concord-supervisor");
    memory.arg("memory-probe").stdin(Stdio::null());
    let memory = run_process(
        memory,
        Duration::from_secs(30),
        1024,
        1024,
        Arc::new(AtomicBool::new(false)),
    )?;
    if memory.signal != Some(libc::SIGKILL)
        || counter("/sys/fs/cgroup/memory.events", "oom_kill")? <= oom
    {
        return Err(io::Error::other("memory not enforced"));
    }
    use std::os::fd::AsRawFd;
    #[repr(C)]
    #[derive(Default)]
    struct Fsxattr {
        xflags: u32,
        extsize: u32,
        nextents: u32,
        projid: u32,
        cowextsize: u32,
        pad: [u8; 8],
    }
    let directory = File::open("/workspace")?;
    let mut attr = Fsxattr::default();
    if unsafe { libc::ioctl(directory.as_raw_fd(), 0x801c581fu32 as _, &mut attr) } != 0
        || attr.projid != project
        || attr.xflags & 0x200 == 0
    {
        return Err(io::Error::other("project inheritance missing"));
    }
    attr.projid = project
        .checked_add(1)
        .ok_or_else(|| io::Error::other("project id"))?;
    if unsafe { libc::ioctl(directory.as_raw_fd(), 0x401c5820u32 as _, &attr) } == 0 {
        return Err(io::Error::other("project can be changed"));
    }
    let result = (|| {
        let mut files = [
            File::create("/workspace/quota-a")?,
            File::create("/workspace/quota-b")?,
        ];
        let data = vec![0x5au8; 1024 * 1024];
        let mut written = 0usize;
        loop {
            let file = &mut files[(written / (1024 * 1024)) % 2];
            match file.write_all(&data).and_then(|_| file.sync_all()) {
                Ok(()) => {
                    written += data.len();
                    if written > 1073741824 {
                        return Err(io::Error::other("quota not enforced"));
                    }
                }
                Err(error) => {
                    if error.raw_os_error() != Some(libc::EDQUOT) || written <= 536870912 {
                        return Err(io::Error::other("independent quota not proven"));
                    }
                    break;
                }
            }
        }
        Ok(())
    })();
    clean()?;
    result
}
fn workspace_identity() -> io::Result<u32> {
    use std::os::fd::AsRawFd;
    if std::process::id() != 1 || unsafe { libc::getuid() } != 1000 {
        return Err(io::Error::other("isolated workspace required"));
    }
    let project = std::env::args()
        .nth(2)
        .and_then(|value| value.parse::<u32>().ok())
        .filter(|id| *id > 0)
        .ok_or_else(|| io::Error::other("project required"))?;
    let expected = std::env::args()
        .nth(3)
        .filter(|value| value.len() == 36)
        .ok_or_else(|| io::Error::other("filesystem identity required"))?;
    // XFS_IOC_FSGEOMETRY_V4 is an unprivileged directory-fd query. findmnt's
    // UUID lookup needs block devices that must not be mounted into the runner.
    // Layout: Linux fs/xfs/libxfs/xfs_fs.h, struct xfs_fsop_geom_v4.
    #[repr(C)]
    #[derive(Default)]
    struct Geometry {
        words: [u32; 8],
        blocks: [u64; 4],
        uuid: [u8; 16],
        tail: [u32; 8],
    }
    #[repr(C)]
    #[derive(Default)]
    struct Attributes {
        xflags: u32,
        extsize: u32,
        nextents: u32,
        project: u32,
        cowextsize: u32,
        pad: [u8; 8],
    }
    // Restore owner access if the previous workload chmod'ed its slot to zero.
    // Identity is checked before reading or deleting any workspace contents.
    if fs::metadata("/workspace")?.permissions().mode() & 0o500 != 0o500 {
        fs::set_permissions("/workspace", fs::Permissions::from_mode(0o700))?;
    }
    let directory = File::open("/workspace")?;
    let mut geometry = Geometry::default();
    let mut attributes = Attributes::default();
    if std::mem::size_of::<Geometry>() != 112
        || unsafe { libc::ioctl(directory.as_raw_fd(), 0x8070587cu32 as _, &mut geometry) } != 0
        || unsafe { libc::ioctl(directory.as_raw_fd(), 0x801c581fu32 as _, &mut attributes) } != 0
    {
        return Err(io::Error::other("filesystem identity unavailable"));
    }
    let uuid = geometry
        .uuid
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if uuid != expected.replace('-', "").to_ascii_lowercase()
        || attributes.project != project
        || attributes.xflags & 0x200 == 0
    {
        return Err(io::Error::other("workspace identity mismatch"));
    }
    Ok(project)
}
// These fixed adversarial modes are used only by the real isolation suite.
// The image marker prevents accidentally directing their syscalls at host PID 1.
fn security_fixture() -> io::Result<()> {
    if fs::read("/usr/local/share/concord-supervisor-isolation")? != b"command-supervisor-v1\n"
        || std::process::id() == 1
    {
        return Err(io::Error::other("isolated security fixture required"));
    }
    Ok(())
}
fn denied_memory_access(pid: i32) -> io::Result<()> {
    if unsafe { libc::ptrace(libc::PTRACE_ATTACH, pid, 0, 0) } != -1
        || io::Error::last_os_error().raw_os_error() != Some(libc::EPERM)
    {
        return Err(io::Error::other("ptrace accessible"));
    }
    let mut byte = 0u8;
    let local = libc::iovec {
        iov_base: &mut byte as *mut _ as *mut libc::c_void,
        iov_len: 1,
    };
    let remote = libc::iovec {
        iov_base: std::ptr::dangling_mut::<libc::c_void>(),
        iov_len: 1,
    };
    for write in [false, true] {
        let result = unsafe {
            if write {
                libc::process_vm_writev(pid, &local, 1, &remote, 1, 0)
            } else {
                libc::process_vm_readv(pid, &local, 1, &remote, 1, 0)
            }
        };
        if result != -1 || io::Error::last_os_error().raw_os_error() != Some(libc::EPERM) {
            return Err(io::Error::other("process memory accessible"));
        }
    }
    Ok(())
}
fn security_probe() -> io::Result<()> {
    security_fixture()?;
    if unsafe { libc::getuid() } != 1000 {
        return Err(io::Error::other("workload identity required"));
    }
    denied_memory_access(1)?;
    let mut input = Vec::new();
    io::stdin().take(65537).read_to_end(&mut input)?;
    let mut request: Value = serde_json::from_slice(&input)?;
    request["action"] = json!("ack-collected");
    let mut stream = UnixStream::connect_addr(&SocketAddr::from_abstract_name(
        b"concord-command-supervisor-v1",
    )?)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let written = stream.write_all(&serde_json::to_vec(&request)?);
    let _ = stream.shutdown(std::net::Shutdown::Write);
    let mut response = Vec::new();
    let read = stream.read_to_end(&mut response);
    if !response.is_empty()
        || written.is_ok()
            && read.is_err()
            && !matches!(read.unwrap_err().kind(), io::ErrorKind::ConnectionReset)
    {
        return Err(io::Error::other("peer credentials not enforced"));
    }
    println!("security denied");
    Ok(())
}
fn startup_canary() -> io::Result<()> {
    security_fixture()?;
    if unsafe { libc::getuid() } != 1001 {
        return Err(io::Error::other("client identity required"));
    }
    // Deliberately preserve exec's initial dumpability for a deterministic test
    // of the UID boundary, stronger than hoping to hit a microsecond race.
    thread::sleep(Duration::from_secs(3));
    protect()?;
    let mut bytes = Vec::new();
    io::stdin().take(65536).read_to_end(&mut bytes)?;
    println!("startup protected");
    Ok(())
}
fn startup_attack() -> io::Result<()> {
    security_fixture()?;
    if unsafe { libc::getuid() } != 1000 {
        return Err(io::Error::other("workload identity required"));
    }
    for entry in fs::read_dir("/proc")? {
        let entry = entry?;
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<i32>().ok())
        else {
            continue;
        };
        if pid <= 1 {
            continue;
        }
        let Ok(command) = fs::read(entry.path().join("cmdline")) else {
            continue;
        };
        if !command
            .split(|byte| *byte == 0)
            .any(|arg| arg == b"startup-canary")
        {
            continue;
        }
        match File::open(entry.path().join("fd/0")) {
            Err(error) if matches!(error.raw_os_error(), Some(libc::EACCES | libc::EPERM)) => {}
            _ => return Err(io::Error::other("client stdin accessible")),
        }
        denied_memory_access(pid)?;
        println!("startup stdin denied");
        return Ok(());
    }
    Err(io::Error::other("startup client not observed"))
}
fn traceme_stop() -> io::Result<()> {
    security_fixture()?;
    println!("before stop");
    io::stdout().flush()?;
    if unsafe { libc::ptrace(libc::PTRACE_TRACEME, 0, 0, 0) } < 0 {
        return Err(io::Error::last_os_error());
    }
    unsafe {
        libc::raise(libc::SIGSTOP);
    }
    println!("after stop");
    io::stdout().flush()?;
    std::process::exit(7);
}
fn main() {
    let result = match std::env::args().nth(1).as_deref() {
        Some("serve") => serve(),
        Some("control") => control(),
        Some("clean") | Some("probe") => serve(),
        Some("security-probe") => security_probe(),
        Some("startup-canary") => startup_canary(),
        Some("startup-attack") => startup_attack(),
        Some("traceme-stop") => traceme_stop(),
        Some("memory-probe") => {
            let _ = fs::write("/proc/self/oom_score_adj", "1000");
            let mut pages = Vec::new();
            loop {
                let mut page = vec![0u8; 1024 * 1024];
                for byte in page.iter_mut() {
                    *byte = 0x5a;
                }
                pages.push(page);
                std::hint::black_box(&pages);
                if pages.len() > 1024 {
                    break;
                }
            }
            Err(io::Error::other("memory not enforced"))
        }
        _ => Err(io::Error::other("invalid mode")),
    };
    if result.is_err() {
        eprintln!("command_supervisor_failed");
        std::process::exit(1);
    }
}

struct Collection {
    files: Value,
    complete: bool,
    diff: Option<Vec<u8>>,
    lower_bound: Option<usize>,
    reason: Option<String>,
}
fn git_command(directory: &Path) -> Command {
    let mut command = Command::new("git");
    command
        .env_clear()
        .env("PATH", "/usr/local/bin:/usr/bin:/bin")
        .env("LANG", "C.UTF-8")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_PAGER", "cat")
        .env("GIT_ATTR_NOSYSTEM", "1")
        .stdin(Stdio::null());
    command
        .arg(format!("--git-dir={}", directory.display()))
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "safe.directory=/inputs/code",
            "-c",
            "safe.directory=/inputs/code/.git",
            "-c",
            "core.attributesFile=/dev/null",
            "-c",
            "diff.external=",
            "-c",
            "core.fsmonitor=false",
        ]);
    command
}
fn checked_git(mut command: Command, deadline: Instant, limit: usize) -> io::Result<Vec<u8>> {
    let remaining = deadline
        .checked_duration_since(Instant::now())
        .ok_or_else(|| io::Error::other("collection deadline"))?;
    command.env("GIT_OPTIONAL_LOCKS", "0");
    let result = run_observed_process(
        command,
        remaining.min(Duration::from_secs(30)),
        limit,
        65536,
        Arc::new(AtomicBool::new(false)),
        true,
        None,
    )?;
    if let Some(errno) = result.disk_error {
        return Err(io::Error::from_raw_os_error(errno));
    }
    if result.reason != "process_exited" || result.code != Some(0) {
        return Err(io::Error::other("git collection"));
    }
    Ok(result.stdout)
}
fn collect(
    root: &Path,
    repo: &Path,
    base: &Path,
    revision: &str,
    budget: Duration,
) -> io::Result<Collection> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let identity = fs::symlink_metadata(repo)?;
    if !identity.is_dir() {
        return Err(io::Error::other("repository root replaced"));
    }
    let repository_root = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(repo)?;
    let opened = repository_root.metadata()?;
    if (identity.dev(), identity.ino()) != (opened.dev(), opened.ino()) {
        return Err(io::Error::other("repository root replaced"));
    }
    let deadline = Instant::now() + budget;
    let comparison = root.join("comparison");
    if comparison.symlink_metadata().is_ok() {
        remove_entry(&comparison)?;
    }
    fs::create_dir(&comparison)?;
    let mut init = git_command(&comparison);
    init.args([
        "init",
        "--bare",
        "--template=",
        if revision.len() == 64 {
            "--object-format=sha256"
        } else {
            "--object-format=sha1"
        },
    ]);
    checked_git(init, deadline, 65536)?;
    let alternate = base.join(".git/objects");
    let mut entries = File::create(comparison.join("entries"))?;
    let mut paths = File::create(comparison.join("paths"))?;
    let mut files: Vec<(String, &'static str)> = Vec::new();
    fn walk(
        repo: &Path,
        directory: &Path,
        comparison: &Path,
        paths: &mut File,
        files: &mut Vec<(String, &'static str)>,
        deadline: Instant,
    ) -> io::Result<()> {
        if !fs::symlink_metadata(directory)?.is_dir() {
            return Err(io::Error::other("directory replaced"));
        }
        for item in fs::read_dir(directory)? {
            if Instant::now() >= deadline {
                return Err(io::Error::other("collection deadline"));
            }
            let item = item?;
            if directory == repo && item.file_name() == ".git" {
                continue;
            }
            let path = item.path();
            let info = fs::symlink_metadata(&path)?;
            let relative = path
                .strip_prefix(repo)
                .map_err(io::Error::other)?
                .to_str()
                .ok_or_else(|| io::Error::other("invalid path"))?
                .to_string();
            if relative.len() > 4096 || relative.contains('\\') {
                return Err(io::Error::other("invalid path"));
            }
            if info.is_dir() {
                walk(repo, &path, comparison, paths, files, deadline)?;
                continue;
            }
            let (mode, input) = if info.file_type().is_symlink() {
                let target = fs::read_link(&path)?;
                use std::os::unix::ffi::OsStrExt;
                let blob = comparison.join(format!("link-{}", files.len()));
                fs::write(&blob, target.as_os_str().as_bytes())?;
                ("120000", blob)
            } else if info.is_file() {
                (
                    if info.permissions().mode() & 0o111 != 0 {
                        "100755"
                    } else {
                        "100644"
                    },
                    path,
                )
            } else {
                return Err(io::Error::other("special file"));
            };
            // --stdin-paths accepts Git's C quoting, not JSON's Unicode escapes.
            use std::os::unix::ffi::OsStrExt;
            paths.write_all(b"\"")?;
            for byte in input.as_os_str().as_bytes() {
                match byte {
                    b'"' | b'\\' => paths.write_all(&[b'\\', *byte])?,
                    32..=126 => paths.write_all(&[*byte])?,
                    _ => paths.write_all(format!("\\{byte:03o}").as_bytes())?,
                }
            }
            paths.write_all(b"\"\n")?;
            files.push((relative, mode));
        }
        Ok(())
    }
    walk(repo, repo, &comparison, &mut paths, &mut files, deadline)?;
    paths.sync_all()?;
    let mut hash = git_command(&comparison);
    hash.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &alternate)
        .args(["hash-object", "--no-filters", "-w", "--stdin-paths"])
        .stdin(File::open(comparison.join("paths"))?);
    let output = checked_git(hash, deadline, 64 * 1024 * 1024)?;
    let output = std::str::from_utf8(&output).map_err(io::Error::other)?;
    let oids: Vec<_> = output.lines().collect();
    if oids.len() != files.len() {
        return Err(io::Error::other("incomplete blob collection"));
    }
    for ((path, mode), oid) in files.iter().zip(oids) {
        if oid.len() != revision.len() || !oid.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(io::Error::other("invalid blob"));
        }
        entries.write_all(format!("{mode} {oid}\t{path}\0").as_bytes())?;
    }
    let mut original = git_command(&base.join(".git"));
    original.args(["ls-tree", "-r", "-z", revision]);
    let tree = checked_git(original, deadline, 64 * 1024 * 1024)?;
    for entry in tree
        .split(|byte| *byte == 0)
        .filter(|entry| !entry.is_empty())
    {
        let entry = std::str::from_utf8(entry).map_err(io::Error::other)?;
        let (header, path) = entry
            .split_once('\t')
            .ok_or_else(|| io::Error::other("invalid tree"))?;
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() != 3 {
            return Err(io::Error::other("invalid tree"));
        }
        if fields[0] != "160000" {
            continue;
        }
        if path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        {
            return Err(io::Error::other("invalid gitlink"));
        }
        let directory = repo.join(path);
        if fs::symlink_metadata(&directory).is_ok_and(|info| info.is_dir())
            && fs::read_dir(&directory)?.next().is_none()
        {
            entries.write_all(format!("160000 {}\t{}\0", fields[2], path).as_bytes())?;
        }
    }
    entries.sync_all()?;
    let mut index = git_command(&comparison);
    index
        .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &alternate)
        .args(["update-index", "-z", "--index-info"])
        .stdin(File::open(comparison.join("entries"))?);
    checked_git(index, deadline, 65536)?;
    let mut raw = git_command(&comparison);
    raw.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &alternate)
        .args([
            "diff",
            "--cached",
            "--raw",
            "-z",
            "--no-abbrev",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames=50%",
            "-l1000",
            revision,
        ]);
    let raw = checked_git(raw, deadline, 64 * 1024 * 1024)?;
    let mut parts = raw.split(|byte| *byte == 0).filter(|part| !part.is_empty());
    let mut files = Vec::new();
    while let Some(header) = parts.next() {
        let header = std::str::from_utf8(header).map_err(io::Error::other)?;
        let fields: Vec<_> = header.split_whitespace().collect();
        if fields.len() != 5 {
            return Err(io::Error::other("invalid diff"));
        }
        let path = std::str::from_utf8(
            parts
                .next()
                .ok_or_else(|| io::Error::other("invalid diff"))?,
        )
        .map_err(io::Error::other)?;
        let mut entry = json!({"path":path,"change":match &fields[4][..1] {"A"=>"added","D"=>"deleted","R"=>"renamed",_=>if fields[2]==fields[3] {"mode_changed"} else {"modified"}}});
        if fields[4].starts_with('R') {
            entry["previousPath"] = json!(path);
            entry["path"] = json!(std::str::from_utf8(
                parts
                    .next()
                    .ok_or_else(|| io::Error::other("invalid rename"))?
            )
            .map_err(io::Error::other)?);
        }
        files.push(entry);
    }
    files.sort_by(|a, b| {
        a["path"]
            .as_str()
            .unwrap()
            .encode_utf16()
            .cmp(b["path"].as_str().unwrap().encode_utf16())
    });
    let complete = files.len() <= 10000;
    files.truncate(10000);
    if !complete {
        return Ok(Collection {
            files: json!(files),
            complete,
            diff: None,
            lower_bound: None,
            reason: Some("changed_file_limit".into()),
        });
    }
    let mut diff = git_command(&comparison);
    diff.env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &alternate)
        .args([
            "diff",
            "--cached",
            "--binary",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames=50%",
            "-l1000",
            revision,
        ]);
    let remaining = deadline
        .checked_duration_since(Instant::now())
        .ok_or_else(|| io::Error::other("collection deadline"))?;
    let result = run_process(
        diff,
        remaining,
        20971521,
        65536,
        Arc::new(AtomicBool::new(false)),
    )?;
    if result.stdout.len() > 20971520 {
        return Ok(Collection {
            files: json!(files),
            complete,
            diff: None,
            lower_bound: Some(20971521),
            reason: Some("diff_limit".into()),
        });
    }
    if result.code != Some(0) || result.reason != "process_exited" {
        return Err(io::Error::other("diff failed"));
    }
    Ok(Collection {
        files: json!(files),
        complete,
        diff: Some(result.stdout),
        lower_bound: None,
        reason: None,
    })
}
fn remove_entry(path: &Path) -> io::Result<()> {
    let info = fs::symlink_metadata(path)?;
    if info.is_dir() {
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
        for item in fs::read_dir(path)? {
            remove_entry(&item?.path())?;
        }
        fs::remove_dir(path)
    } else {
        fs::remove_file(path)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn protected_setup_binds_identity_fences_attestation_and_rechecks_before_spawn() {
        use std::cell::Cell;
        let mut configure: Control=serde_json::from_value(json!({"version":VERSION,"action":"configure","operation":"11111111-1111-4111-8111-111111111111","token":"a".repeat(64),"challenge":"b".repeat(64),"commandId":"22222222-2222-4222-8222-222222222222","command":{"executable":"git","arguments":["status"],"workingDirectory":"."},"revision":"c".repeat(64)})).unwrap();
        configure.configuration_digest = Some(configuration_digest(&configure).unwrap());
        let mut attest = configure.clone();
        attest.action = "attest".into();
        attest.command = None;
        attest.command_id = None;
        attest.revision = None;
        attest.expected=Some(serde_json::from_value(json!({"descriptorDigest":"d".repeat(64),"projectId":10001,"filesystemUuid":"33333333-3333-4333-8333-333333333333","workspace":{"device":"1","inode":"2"},"inputs":[],"mounts":[],"runtimeFilesystem":{"root":"/","device":"0:1","filesystem":"tmpfs","source":"tmpfs"},"containerId":"e".repeat(64),"canaries":[]})).unwrap());
        let report = json!({"effectiveState":1});
        let spawns = Cell::new(0);
        let mut state = SetupState::default();
        assert!(!state.configure(
            &configure,
            |_| Ok(report.clone()),
            || spawns.set(spawns.get() + 1)
        ));
        assert!(state.attest(&attest, || Ok(report.clone())).is_some());
        for field in ["token", "challenge", "digest", "operation", "command"] {
            let mut wrong = configure.clone();
            match field {
                "token" => wrong.token = "f".repeat(64),
                "challenge" => wrong.challenge = Some("f".repeat(64)),
                "digest" => wrong.configuration_digest = Some("f".repeat(64)),
                "operation" => wrong.operation = "44444444-4444-4444-8444-444444444444".into(),
                _ => wrong
                    .command
                    .as_mut()
                    .unwrap()
                    .arguments
                    .push("--changed".into()),
            };
            assert!(!state.configure(
                &wrong,
                |_| Ok(report.clone()),
                || spawns.set(spawns.get() + 1)
            ));
        }
        let mut changed = attest.clone();
        changed.expected.as_mut().unwrap().workspace.inode = "9".into();
        assert!(state.attest(&changed, || Ok(report.clone())).is_none());
        assert!(!state.configure(
            &configure,
            |_| Ok(json!({"effectiveState":2})),
            || spawns.set(spawns.get() + 1)
        ));
        assert!(!state.configure(
            &configure,
            |_| Err(io::Error::other("effective read failed")),
            || spawns.set(spawns.get() + 1)
        ));
        assert_eq!(spawns.get(), 0);
        let mut fence = attest.clone();
        fence.action = "fence-unconfigured".into();
        fence.challenge = None;
        fence.configuration_digest = None;
        fence.expected = None;
        assert_eq!(
            state.fence(&fence, None),
            Some(json!({"state":"not_configured"}))
        );
        assert!(!state.configure(
            &configure,
            |_| Ok(report.clone()),
            || spawns.set(spawns.get() + 1)
        ));
        assert!(state.attest(&attest, || Ok(report.clone())).is_none());
        let mut fresh = SetupState::default();
        assert!(fresh.attest(&attest, || Ok(report.clone())).is_some());
        assert!(fresh.configure(
            &configure,
            |_| Ok(report.clone()),
            || spawns.set(spawns.get() + 1)
        ));
        assert!(!fresh.configure(
            &configure,
            |_| Ok(report.clone()),
            || spawns.set(spawns.get() + 1)
        ));
        assert_eq!(spawns.get(), 1);
    }
    use super::*;
    use std::io::Cursor;

    #[test]
    fn workload_traceme_stop_is_not_a_terminal_exit() {
        let root = std::env::temp_dir().join(format!("concord-stop-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("stop.c");
        let binary = root.join("stop");
        fs::write(&source,b"#include <sys/ptrace.h>\n#include <signal.h>\n#include <stdio.h>\nint main(void){ puts(\"before stop\"); fflush(stdout); if(ptrace(PTRACE_TRACEME,0,0,0)<0)return 77; raise(SIGSTOP); puts(\"after stop\"); return 7; }\n").unwrap();
        assert!(Command::new("cc")
            .arg(&source)
            .arg("-o")
            .arg(&binary)
            .status()
            .unwrap()
            .success());
        let result = run_process(
            Command::new(binary),
            Duration::from_secs(2),
            1024,
            1024,
            Arc::new(AtomicBool::new(false)),
        );
        fs::remove_dir_all(root).unwrap();
        let result = result.unwrap();
        assert_eq!(result.reason, "process_exited");
        assert_eq!(result.code, Some(7));
        assert_eq!(result.signal, None);
        assert_eq!(result.stdout, b"before stop\nafter stop\n");
    }

    #[test]
    fn fencing_an_unconfigured_supervisor_prevents_late_configuration() {
        let request: Control = serde_json::from_value(json!({"version":VERSION,"action":"fence-unconfigured","operation":"11111111-1111-4111-8111-111111111111","token":"a".repeat(64)})).unwrap();
        let mut fence = None;
        assert_eq!(
            fence_configuration(&request, None, &mut fence),
            Some(json!({"state":"not_configured"}))
        );
        assert!(fence.is_some());
        let mut changed = request.clone();
        changed.token = "b".repeat(64);
        assert_eq!(fence_configuration(&changed, None, &mut fence), None);
    }

    #[test]
    fn escaped_metadata_overflow_returns_a_small_failure_without_losing_output() {
        let prefix = (0..15)
            .map(|_| "\u{1}".repeat(240))
            .collect::<Vec<_>>()
            .join("/");
        let files:Vec<_>=(0..10000).map(|i|json!({"path":format!("{prefix}/{}-{i:05}","\u{1}".repeat(230)),"change":"added"})).collect();
        for reason in [
            "process_exited",
            "cancelled",
            "wall_time_limit",
            "stdout_limit",
            "stderr_limit",
            "memory_limit",
            "process_limit",
            "disk_limit",
        ] {
            let mut metadata = json!({"reason":reason,"exitCode":7,"signal":"SIGTERM","stdoutBytes":5,"stderrBytes":3,"changedFiles":{"complete":true,"files":files},"diffBytes":4,"diffChecksum":"a".repeat(64)});
            let mut diff = vec![1, 2, 3, 4];
            bound_metadata(&mut metadata, &mut diff);
            assert_eq!(
                metadata["reason"],
                if reason == "process_exited" {
                    "collection_failed"
                } else {
                    reason
                }
            );
            assert_eq!(metadata["stdoutBytes"], 5);
            assert_eq!(metadata["stderrBytes"], 3);
            assert_eq!(metadata["exitCode"], 7);
            assert_eq!(metadata["signal"], "SIGTERM");
            assert_eq!(
                metadata["changedFiles"],
                json!({"complete":false,"files":[]})
            );
            assert!(diff.is_empty());
            assert!(serde_json::to_vec(&metadata).unwrap().len() < 1024);
        }
    }

    #[test]
    fn disk_evidence_comes_from_kernel_errno_not_git_diagnostics() {
        let mut fake = Command::new("/bin/sh");
        fake.args(["-c", "printf 'EDQUOT Disk quota exceeded' >&2; exit 1"]);
        let result = run_observed_process(
            fake,
            Duration::from_secs(5),
            1024,
            1024,
            Arc::new(AtomicBool::new(false)),
            true,
            None,
        )
        .unwrap();
        assert_eq!(result.disk_error, None);
        let mut full = Command::new("/bin/sh");
        full.args(["-c", "printf bytes >/dev/full"]);
        let result = run_observed_process(
            full,
            Duration::from_secs(5),
            1024,
            1024,
            Arc::new(AtomicBool::new(false)),
            true,
            None,
        )
        .unwrap();
        assert_eq!(result.disk_error, Some(libc::ENOSPC));
    }

    #[test]
    fn readonly_probe_does_not_accept_mount_flags_without_enforcement() {
        let root = std::env::temp_dir().join(format!("concord-ro-{}", std::process::id()));
        fs::create_dir_all(root.join("nested")).unwrap();
        for file in [root.join("top"), root.join("nested/child")] {
            fs::write(&file, "concord-readonly-probe-v1\n").unwrap();
            fs::set_permissions(file, fs::Permissions::from_mode(0o666)).unwrap();
        }
        assert!(readonly_inputs(&[&root], "").is_err());
        let mounts = format!(
            "1 0 0:0 / {} ro - xfs test ro\n2 1 0:0 / {}/nested ro - xfs test ro\n",
            root.display(),
            root.display()
        );
        assert!(readonly_inputs(&[&root], &mounts).is_err());
        assert_eq!(
            fs::read_to_string(root.join("top")).unwrap(),
            "concord-readonly-probe-v1\n"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn output_retains_exact_bytes_and_reports_the_first_excess_byte() {
        let captured = capture(Cursor::new(b"abc\0def"), 6);
        assert_eq!(captured.bytes, b"abc\0de");
        assert!(captured.exceeded);
        assert!(!capture(Cursor::new(b"abcdef"), 6).exceeded);
    }

    #[test]
    fn process_timeout_reaps_descendants_and_keeps_partial_output() {
        let mut command = std::process::Command::new("/bin/sh");
        command.args(["-c", "printf partial; sleep 30 & wait"]);
        let result = run_process(
            command,
            std::time::Duration::from_millis(50),
            1024,
            1024,
            std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        )
        .unwrap();
        assert_eq!(result.reason, "wall_time_limit");
        assert_eq!(result.stdout, b"partial");
    }

    #[test]
    fn collection_ignores_workload_git_config_and_includes_untracked_binary_files() {
        let root = std::env::temp_dir().join(format!("concord-collector-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let base = root.join("base");
        assert!(Command::new("git")
            .args(["init", "--initial-branch=main"])
            .arg(&base)
            .output()
            .unwrap()
            .status
            .success());
        std::fs::write(base.join("old"), "original").unwrap();
        for args in [
            vec!["add", "."],
            vec![
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "base",
            ],
        ] {
            assert!(Command::new("git")
                .args(args)
                .current_dir(&base)
                .output()
                .unwrap()
                .status
                .success());
        }
        let revision = String::from_utf8(
            Command::new("git")
                .args(["rev-parse", "HEAD"])
                .current_dir(&base)
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        assert!(Command::new("git")
            .args([
                "update-index",
                "--add",
                "--cacheinfo",
                &format!("160000,{},module", revision.trim())
            ])
            .current_dir(&base)
            .output()
            .unwrap()
            .status
            .success());
        assert!(Command::new("git")
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "-m",
                "gitlink"
            ])
            .current_dir(&base)
            .output()
            .unwrap()
            .status
            .success());
        let revision = String::from_utf8(
            Command::new("git")
                .args(["rev-parse", "HEAD"])
                .current_dir(&base)
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        let repo = root.join("repo");
        std::fs::create_dir(&repo).unwrap();
        std::fs::create_dir(repo.join("module")).unwrap();
        std::fs::write(repo.join("new"), b"binary\0content").unwrap();
        std::fs::write(repo.join(".git"), "gitdir: /outside").unwrap();
        let result = collect(
            &root,
            &repo,
            &base,
            revision.trim(),
            Duration::from_secs(60),
        )
        .unwrap();
        assert_eq!(
            result.files,
            serde_json::json!([{"path":"new","change":"added"},{"path":"old","change":"deleted"}])
        );
        assert!(String::from_utf8_lossy(&result.diff.unwrap()).contains("GIT binary patch"));
        fs::rename(&repo, root.join("moved-repo")).unwrap();
        std::os::unix::fs::symlink(&base, &repo).unwrap();
        assert!(
            collect(
                &root,
                &repo,
                &base,
                revision.trim(),
                Duration::from_secs(60)
            )
            .is_err(),
            "a substituted repository root must not be followed"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn control_rejects_unknown_fields_and_wrong_tokens() {
        assert!(!control_peer(1000, 1000));
        assert!(!control_peer(1001, 1000));
        assert!(control_peer(1001, 1001));
        assert!(serde_json::from_str::<Control>(r#"{"version":"command-supervisor-v1","action":"status","operation":"x","token":"x","environment":{"SECRET":"leak"}}"#).is_err());
        assert!(!authorized(&"a".repeat(64), &"b".repeat(64)));
        assert!(!authorized(&"a".repeat(64), "a"));
        assert!(authorized(&"a".repeat(64), &"a".repeat(64)));
        let request: Control=serde_json::from_value(json!({"version":VERSION,"action":"configure","operation":"11111111-1111-4111-8111-111111111111","commandId":"11111111-1111-4111-8111-111111111111","token":"a".repeat(64),"command":{"executable":"git","arguments":["status","--short"],"workingDirectory":"."},"revision":"a".repeat(40)})).unwrap();
        assert_eq!(
            configuration_digest(&request).unwrap(),
            "625650f3cfe872d36dd2f2c2265f42e743b4db5f6eec8e9dd8298f0355055f6d"
        );
    }

    #[test]
    fn workspace_copy_preserves_bytes_modes_and_links_without_checkout_filters() {
        let root = std::env::temp_dir().join(format!("concord-copy-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("base")).unwrap();
        fs::create_dir(root.join("repo")).unwrap();
        fs::write(root.join("base/script"), b"exact\n").unwrap();
        fs::set_permissions(root.join("base/script"), fs::Permissions::from_mode(0o555)).unwrap();
        fs::write(
            root.join("base/.gitattributes"),
            b"* text eol=crlf filter=hostile\n",
        )
        .unwrap();
        std::os::unix::fs::symlink("/outside", root.join("base/link")).unwrap();
        copy_tree(
            &root.join("base"),
            &root.join("repo"),
            Instant::now() + Duration::from_secs(1),
        )
        .unwrap();
        assert_eq!(fs::read(root.join("repo/script")).unwrap(), b"exact\n");
        assert_eq!(
            fs::metadata(root.join("repo/script"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o755
        );
        assert_eq!(
            fs::read_link(root.join("repo/link")).unwrap(),
            Path::new("/outside")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn changed_file_bound_retains_the_first_ten_thousand_sorted_records() {
        let root = std::env::temp_dir().join(format!("concord-many-files-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let base = root.join("base");
        let repo = root.join("repo");
        fs::create_dir(&repo).unwrap();
        assert!(Command::new("git")
            .args(["init", "--initial-branch=main"])
            .arg(&base)
            .output()
            .unwrap()
            .status
            .success());
        assert!(Command::new("git")
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "commit",
                "--allow-empty",
                "-m",
                "base"
            ])
            .current_dir(&base)
            .output()
            .unwrap()
            .status
            .success());
        let revision = String::from_utf8(
            Command::new("git")
                .args(["rev-parse", "HEAD"])
                .current_dir(&base)
                .output()
                .unwrap()
                .stdout,
        )
        .unwrap();
        for i in 0..10001 {
            fs::write(repo.join(format!("{i:05}")), "same blob").unwrap();
        }
        let result = collect(
            &root,
            &repo,
            &base,
            revision.trim(),
            Duration::from_secs(10),
        );
        fs::remove_dir_all(root).unwrap();
        let result = result.unwrap();
        assert_eq!(result.reason.as_deref(), Some("changed_file_limit"));
        assert!(!result.complete);
        assert_eq!(result.files.as_array().unwrap().len(), 10000);
        assert_eq!(result.files[0]["path"], "00000");
        assert_eq!(result.files[9999]["path"], "09999");
    }
}

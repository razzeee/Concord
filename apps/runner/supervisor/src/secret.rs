use std::fs::File;
use std::io::{self, Seek, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::process::CommandExt;
use std::process::Command;

// procfs projects this sealed anonymous file only for processes that hold
// the descriptor. There is no named plaintext file to recover after a crash.
pub fn attach(process: &mut Command, bytes: &mut [u8]) -> io::Result<File> {
    if bytes.is_empty() || bytes.len() > 8192 {
        return Err(io::Error::other("invalid secret"));
    }
    let fd = unsafe {
        libc::memfd_create(
            c"concord-command-secret".as_ptr(),
            libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let mut file = unsafe { File::from_raw_fd(fd) };
    file.write_all(bytes)?;
    bytes.fill(0);
    file.rewind()?;
    let seals = libc::F_SEAL_WRITE | libc::F_SEAL_GROW | libc::F_SEAL_SHRINK | libc::F_SEAL_SEAL;
    if unsafe { libc::fcntl(fd, libc::F_ADD_SEALS, seals) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let sink = File::options().write(true).open("/dev/null")?;
    process.env("CONCORD_SECRET_FILE", format!("/proc/self/fd/{fd}"));
    unsafe {
        process.pre_exec(move || {
            if libc::fcntl(fd, libc::F_SETFD, 0) < 0
                || libc::dup2(sink.as_raw_fd(), libc::STDOUT_FILENO) < 0
                || libc::dup2(sink.as_raw_fd(), libc::STDERR_FILENO) < 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(file)
}

#[cfg(test)]
#[test]
#[ignore = "receives an approved configuration over the container's stdin"]
fn secret_execution_peer() {
    use crate::{configuration_digest, run_process, Control};
    use std::{
        sync::{atomic::AtomicBool, Arc},
        time::Duration,
    };
    let mut input: Control = serde_json::from_reader(io::stdin().lock()).unwrap();
    assert_eq!(
        configuration_digest(&input).unwrap(),
        input.configuration_digest.unwrap()
    );
    let spec = input.command.unwrap();
    let mut command = Command::new(spec.executable);
    command.args(spec.arguments);
    let secret = attach(&mut command, input.secret_bytes.as_mut().unwrap()).unwrap();
    let path = format!("/proc/self/fd/{}", secret.as_raw_fd());
    let result = run_process(
        command,
        Duration::from_secs(15),
        1024,
        1024,
        Arc::new(AtomicBool::new(false)),
    )
    .unwrap();
    drop(secret);
    assert!(!std::path::Path::new(&path).exists());
    assert!(result.stdout.is_empty() && result.stderr.is_empty());
    println!("secret-fd-closed exit={}", result.code.unwrap());
}

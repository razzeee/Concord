//! Observe errno from trusted Git children, never from repository-controlled text.
use std::{collections::BTreeSet, io, os::unix::process::ExitStatusExt, process::ExitStatus};

pub struct Trace {
    main: i32,
    tasks: BTreeSet<i32>,
    pub status: Option<ExitStatus>,
    pub disk_error: Option<i32>,
}
impl Trace {
    pub fn new(pid: i32) -> Self {
        Self {
            main: pid,
            tasks: BTreeSet::from([pid]),
            status: None,
            disk_error: None,
        }
    }
    pub fn poll(&mut self) -> io::Result<()> {
        for pid in self.tasks.clone() {
            let mut status = 0;
            let waited = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG | libc::__WALL) };
            if waited == 0 {
                continue;
            }
            if waited < 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::WIFEXITED(status) || libc::WIFSIGNALED(status) {
                self.tasks.remove(&pid);
                if pid == self.main {
                    self.status = Some(ExitStatus::from_raw(status));
                }
                continue;
            }
            if !libc::WIFSTOPPED(status) {
                continue;
            }
            let event = status >> 16;
            let signal = libc::WSTOPSIG(status);
            if [
                libc::PTRACE_EVENT_FORK,
                libc::PTRACE_EVENT_VFORK,
                libc::PTRACE_EVENT_CLONE,
            ]
            .contains(&event)
            {
                let mut child: libc::c_ulong = 0;
                if unsafe { libc::ptrace(libc::PTRACE_GETEVENTMSG, pid, 0, &mut child) } < 0 {
                    return Err(io::Error::last_os_error());
                }
                self.tasks.insert(child as i32);
            }
            if signal == (libc::SIGTRAP | 0x80) {
                // Linux PTRACE_GET_SYSCALL_INFO is architecture independent. Its
                // exit payload starts at byte 24: signed result and error flag.
                #[repr(C, align(8))]
                struct Info([u8; 88]);
                let mut info = Info([0; 88]);
                // Linux UAPI PTRACE_GET_SYSCALL_INFO; libc does not export the
                // constant on its musl target yet.
                let size = unsafe { libc::ptrace(0x420eu32 as _, pid, 88usize, &mut info) };
                if size < 0 {
                    return Err(io::Error::last_os_error());
                }
                if size >= 33 && info.0[0] == 2 && info.0[32] != 0 {
                    let result = i64::from_ne_bytes(info.0[24..32].try_into().unwrap());
                    if result == -(libc::EDQUOT as i64) || result == -(libc::ENOSPC as i64) {
                        self.disk_error = Some((-result) as i32);
                    }
                }
            } else if signal == libc::SIGTRAP || signal == libc::SIGSTOP {
                let options = libc::PTRACE_O_TRACESYSGOOD
                    | libc::PTRACE_O_TRACEFORK
                    | libc::PTRACE_O_TRACEVFORK
                    | libc::PTRACE_O_TRACECLONE
                    | libc::PTRACE_O_EXITKILL;
                if unsafe { libc::ptrace(libc::PTRACE_SETOPTIONS, pid, 0, options) } < 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            let deliver = if signal == libc::SIGTRAP
                || signal == libc::SIGSTOP
                || signal == (libc::SIGTRAP | 0x80)
            {
                0
            } else {
                signal
            };
            if unsafe { libc::ptrace(libc::PTRACE_SYSCALL, pid, 0, deliver) } < 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    }
    pub fn finish(&mut self) -> io::Result<ExitStatus> {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !self.tasks.is_empty() {
            for pid in &self.tasks {
                unsafe {
                    libc::kill(*pid, libc::SIGKILL);
                    libc::ptrace(libc::PTRACE_CONT, *pid, 0, libc::SIGKILL);
                }
            }
            self.poll()?;
            if std::time::Instant::now() >= deadline {
                return Err(io::Error::other("Git trace did not stop"));
            }
            std::thread::yield_now();
        }
        self.status
            .ok_or_else(|| io::Error::other("missing Git exit"))
    }
}

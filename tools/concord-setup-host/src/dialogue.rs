use crate::{operator::Operator, refused, Directory};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::FileExt;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn write_message(output: &mut impl Write, message: &Value, deadline: Instant) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(message)?;
    if bytes.len() > 1048576 {
        return Err(refused("operator_message_too_large"));
    }
    bytes.push(b'\n');
    let mut offset = 0;
    while offset < bytes.len() {
        match output.write(&bytes[offset..]) {
            Ok(0) => return Err(refused("operator_channel_closed")),
            Ok(size) => offset += size,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if Instant::now() >= deadline {
                    return Err(refused("operator_channel_timeout"));
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub fn run(
    operator: &Operator,
    source_hash: &str,
    context: Value,
    stage: &str,
    handler: impl FnMut(&str, &Value) -> io::Result<Value>,
) -> io::Result<Value> {
    run_script(
        operator,
        source_hash,
        "deployment-stage.mjs",
        context,
        stage,
        handler,
    )
}

pub fn run_builder(
    operator: &Operator,
    source_hash: &str,
    context: Value,
    handler: impl FnMut(&str, &Value) -> io::Result<Value>,
) -> io::Result<Value> {
    run_script(
        operator,
        source_hash,
        "build-task.mjs",
        context,
        "images",
        handler,
    )
}

fn run_script(
    operator: &Operator,
    source_hash: &str,
    script_name: &str,
    context: Value,
    stage: &str,
    handler: impl FnMut(&str, &Value) -> io::Result<Value>,
) -> io::Result<Value> {
    if operator.uid == 0
        || operator.gid == 0
        || source_hash.len() != 64
        || !source_hash.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(refused("operator_dialogue_identity_invalid"));
    }
    let passwd = unsafe { libc::getpwuid(operator.uid) };
    if passwd.is_null() || unsafe { (*passwd).pw_gid } != operator.gid {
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
    let mut count = 128;
    if unsafe { libc::getgrouplist(name.as_ptr(), operator.gid, groups.as_mut_ptr(), &mut count) }
        < 0
        || !(1..=128).contains(&count)
    {
        return Err(refused("operator_groups_unverified"));
    }
    groups.truncate(count as usize);
    groups.sort();
    groups.dedup();
    let mut expected = operator.groups.clone();
    expected.sort();
    expected.dedup();
    if groups != expected {
        return Err(refused("operator_groups_changed"));
    }
    let node = Directory::root()?
        .open("usr")?
        .open("bin")?
        .read_file("node", false)?;
    let mut magic = [0; 4];
    node.read_exact_at(&mut magic, 0)?;
    if magic != [0x7f, b'E', b'L', b'F'] {
        return Err(refused("operator_interpreter_untrusted"));
    }
    let fd = unsafe { libc::fcntl(node.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 10) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let executable = unsafe { File::from_raw_fd(fd) };
    let script = format!(
        "/usr/local/libexec/concord-setup/{source_hash}/scripts/concord-setup/{script_name}"
    );
    let snapshot = crate::host_files::root_directory(&format!(
        "/usr/local/libexec/concord-setup/{source_hash}/scripts/concord-setup"
    ))?;
    snapshot.read_file(script_name, false)?;
    let mut command = Command::new(format!("/proc/self/fd/{fd}"));
    command
        .arg(script)
        .env_clear()
        .env("PATH", "/usr/bin:/usr/sbin:/bin:/sbin")
        .env("LANG", "C")
        .env("HOME", &operator.home)
        .env(
            "DOCKER_CONFIG",
            "/etc/concord/deployments/concord-pilot/docker-client",
        )
        .current_dir("/")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let (uid, gid) = (operator.uid, operator.gid);
    if script_name == "build-task.mjs" {
        command
            .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
            .env("CONTAINERS_CONF", "/etc/concord/podman-containers.conf");
    }
    unsafe {
        command.pre_exec(move || {
            if libc::setpgid(0, 0) != 0
                || libc::fcntl(fd, libc::F_SETFD, 0) != 0
                || libc::setgroups(groups.len(), groups.as_ptr()) != 0
                || libc::setresgid(gid, gid, gid) != 0
                || libc::setresuid(uid, uid, uid) != 0
                || libc::geteuid() != uid
                || libc::setuid(0) == 0
            {
                return Err(io::Error::from_raw_os_error(libc::EPERM));
            }
            Ok(())
        });
    }
    let outcome = exchange(command.spawn()?, context, stage, handler);
    drop(executable);
    outcome
}

fn exchange(
    mut child: std::process::Child,
    context: Value,
    stage: &str,
    mut handler: impl FnMut(&str, &Value) -> io::Result<Value>,
) -> io::Result<Value> {
    let mut input = child.stdin.take().unwrap();
    let mut output = child.stdout.take().unwrap();
    for descriptor in [input.as_raw_fd(), output.as_raw_fd()] {
        let flags = unsafe { libc::fcntl(descriptor, libc::F_GETFL) };
        if flags < 0
            || unsafe { libc::fcntl(descriptor, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0
        {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.wait();
            return Err(refused("operator_channel_failed"));
        }
    }
    let deadline = Instant::now() + Duration::from_secs(7200);
    let outcome = (|| -> io::Result<Value> {
        write_message(
            &mut input,
            &json!({"context":context,"stage":stage}),
            deadline,
        )?;
        let mut pending = Vec::new();
        let mut result = None;
        let mut ended = false;
        let mut buffer = [0; 65536];
        loop {
            #[cfg(feature = "qualification-guest")]
            if crate::guest_authority::measurement_failed() {
                return Err(refused("qualification_measurement_failed"));
            }
            match output.read(&mut buffer) {
                Ok(0) => ended = true,
                Ok(size) => {
                    pending.extend_from_slice(&buffer[..size]);
                    if pending.len() > 1048576 {
                        return Err(refused("operator_message_too_large"));
                    }
                }
                Err(error)
                    if [io::ErrorKind::WouldBlock, io::ErrorKind::Interrupted]
                        .contains(&error.kind()) => {}
                Err(error) => return Err(error),
            }
            while let Some(index) = pending.iter().position(|byte| *byte == b'\n') {
                let line = pending.drain(..=index).collect::<Vec<_>>();
                let message: Value = serde_json::from_slice(&line)
                    .map_err(|_| refused("operator_message_invalid"))?;
                if result.is_some() {
                    return Err(refused("operator_result_not_terminal"));
                }
                match message["event"].as_str() {
                    Some("request") => {
                        let kind = message["kind"]
                            .as_str()
                            .ok_or_else(|| refused("operator_request_invalid"))?;
                        let answer = handler(kind, &message["data"])?;
                        write_message(&mut input, &json!({"ok":true,"result":answer}), deadline)?;
                    }
                    Some("result") => result = Some(message["result"].clone()),
                    _ => return Err(refused("operator_message_invalid")),
                }
            }
            if ended {
                let status = child.wait()?;
                if !status.success() || !pending.is_empty() {
                    return Err(refused("operator_stage_failed"));
                }
                return result.ok_or_else(|| refused("operator_result_missing"));
            }
            if Instant::now() >= deadline {
                return Err(refused("operator_stage_timeout"));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    })();
    if outcome.is_err() && matches!(child.try_wait(), Ok(None)) {
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        let _ = child.wait();
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_positive_but_insufficient_space_observation_stops_the_builder_before_its_write() {
        let nonce = std::fs::read_to_string("/proc/sys/kernel/random/uuid").unwrap();
        let path = std::env::temp_dir().join(format!("concord-denied-write-{}", nonce.trim()));
        let child = Command::new("/usr/bin/python3")
            .args([
                "-I",
                "-S",
                "-c",
                r#"
import json,sys
json.loads(sys.stdin.readline())
print(json.dumps({'event':'request','kind':'space','data':{'key':'export:api'}}),flush=True)
assert json.loads(sys.stdin.readline())['ok']
open(sys.argv[1],'x').write('unexpected write')
"#,
            ])
            .arg(&path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .process_group(0)
            .spawn()
            .unwrap();
        let observed = json!({"filesystem":"shared","available":1});
        let actual = json!({"build":observed,"application":observed,"source":observed});
        let result = exchange(child, json!({}), "images", |kind, _| {
            assert_eq!(kind, "space");
            crate::space::check_observations(
                &json!({"host":{"filesystems":actual}}),
                &std::collections::BTreeMap::from([("shared".into(), 2)]),
                &actual,
            )?;
            Ok(json!({"reserved":true}))
        });
        assert_eq!(result.unwrap_err().to_string(), "write_space_insufficient");
        assert!(!path.exists());
    }
    #[test]
    fn absent_provider_secret_does_not_close_the_operator_channel() {
        let child = Command::new("/usr/bin/python3").args(["-I", "-S", "-c", r#"
import json,sys
json.loads(sys.stdin.readline())
print(json.dumps({'event':'request','kind':'read-secret','data':{'name':'forgejo_admin'}}),flush=True)
assert json.loads(sys.stdin.readline()) == {'ok':True,'result':{'name':'forgejo_admin','present':False}}
print(json.dumps({'event':'request','kind':'secret','data':{'name':'forgejo_admin'}}),flush=True)
assert json.loads(sys.stdin.readline())['ok']
print(json.dumps({'event':'result','result':{'providerCreated':True}}),flush=True)
"#]).stdin(Stdio::piped()).stdout(Stdio::piped()).process_group(0).spawn().unwrap();
        let mut requests = Vec::new();
        let result = exchange(child, json!({}), "infrastructure", |kind, data| {
            requests.push(kind.to_owned());
            if kind == "read-secret" {
                crate::host_driver::secret_reply(
                    data["name"].as_str().unwrap(),
                    Err(refused("secret_missing")),
                )
            } else {
                Ok(json!({"name":"forgejo_admin"}))
            }
        })
        .unwrap();
        assert_eq!(requests, ["read-secret", "secret"]);
        assert_eq!(result["providerCreated"], true);
    }
}

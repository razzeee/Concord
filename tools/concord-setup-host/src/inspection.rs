use crate::{name, refused, Identity};
use serde_json::{json, Value};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};

#[repr(C)]
struct SearchKey {
    tree: u64,
    min_object: u64,
    max_object: u64,
    min_offset: u64,
    max_offset: u64,
    min_trans: u64,
    max_trans: u64,
    min_type: u32,
    max_type: u32,
    count: u32,
    unused: u32,
    reserved: [u64; 4],
}
#[repr(C)]
struct Search {
    key: SearchKey,
    buffer: [u8; 3992],
}

pub fn filesystem(path: &str) -> io::Result<Value> {
    if !path.starts_with('/')
        || path
            .split('/')
            .skip(1)
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(refused("inspection_path_invalid"));
    }
    let mut file = File::open("/")?;
    for part in path.split('/').skip(1) {
        let part = name(part)?;
        let fd = unsafe {
            libc::openat(
                file.as_raw_fd(),
                part.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::NotFound {
                break;
            }
            return Err(error);
        }
        file = unsafe { File::from_raw_fd(fd) };
    }
    let mut fs = std::mem::MaybeUninit::<libc::statfs>::uninit();
    if unsafe { libc::fstatfs(file.as_raw_fd(), fs.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let fs = unsafe { fs.assume_init() };
    if ![0xef53, 0x58465342, 0x9123683e].contains(&fs.f_type) {
        return Err(refused("installation_filesystem_unsupported"));
    }
    let identity = Identity::read(&file)?;
    let mut filesystem = format!(
        "fs:{}:{}",
        identity.filesystem_id[0], identity.filesystem_id[1]
    );
    let mut metadata = Value::Null;
    if fs.f_type == 0x9123683e {
        let mut info = [0_u64; 128];
        if unsafe {
            libc::ioctl(
                file.as_raw_fd(),
                0x8400941f_u64 as libc::c_ulong,
                info.as_mut_ptr(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let bytes = unsafe { std::slice::from_raw_parts(info.as_ptr().cast::<u8>(), 1024) };
        filesystem = format!(
            "btrfs:{}",
            bytes[16..32]
                .iter()
                .map(|value| format!("{value:02x}"))
                .collect::<String>()
        );
        let mut search: Search = unsafe { std::mem::zeroed() };
        search.key.tree = 8;
        search.key.max_trans = u64::MAX;
        search.key.min_type = 240;
        search.key.max_type = 240;
        search.key.count = 1;
        let result = unsafe {
            libc::ioctl(
                file.as_raw_fd(),
                0xd0009411_u64 as libc::c_ulong,
                &mut search,
            )
        };
        if result == 0 && search.key.count > 0 {
            let length = u32::from_ne_bytes(search.buffer[28..32].try_into().unwrap());
            if length < 24 {
                return Err(refused("btrfs_quota_status_invalid"));
            }
            let flags = u64::from_le_bytes(search.buffer[48..56].try_into().unwrap());
            if flags & 1 != 0 {
                return Err(refused("btrfs_qgroup_constraints_unqualified"));
            }
        } else if result != 0 && io::Error::last_os_error().raw_os_error() != Some(libc::ENOENT) {
            return Err(io::Error::last_os_error());
        }
        let mut size = [0_u64; 2];
        if unsafe {
            libc::ioctl(
                file.as_raw_fd(),
                0xc0109414_u64 as libc::c_ulong,
                size.as_mut_ptr(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        if size[1] > 128 {
            return Err(refused("btrfs_space_info_unbounded"));
        }
        let mut spaces = vec![0_u64; 2 + size[1] as usize * 3];
        spaces[0] = size[1];
        if unsafe {
            libc::ioctl(
                file.as_raw_fd(),
                0xc0109414_u64 as libc::c_ulong,
                spaces.as_mut_ptr(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let free = spaces[2..]
            .chunks_exact(3)
            .filter(|row| row[0] & 4 != 0)
            .map(|row| row[1].saturating_sub(row[2]))
            .sum::<u64>();
        metadata = json!(free);
    }
    let available = fs
        .f_bavail
        .checked_mul(fs.f_bsize as u64)
        .ok_or_else(|| refused("filesystem_size_unbounded"))?;
    Ok(
        json!({"filesystem":filesystem,"available":available,"parent":identity,"type":fs.f_type,"metadataAvailable":metadata}),
    )
}

pub fn plan_filesystems(plan: &Value) -> io::Result<Value> {
    let root = plan["host"]["docker"]["root"]
        .as_str()
        .ok_or_else(|| refused("docker_root_unverified"))?;
    Ok(
        json!({"backing":filesystem("/var/lib/concord")?,"source":filesystem("/var/lib/concord/source-store")?,"build":filesystem("/var/lib/concord/runner-home")?,"application":filesystem(root)?}),
    )
}

pub fn inspect_plan(plan: &Value, approved: &str) -> io::Result<Value> {
    if unsafe { libc::geteuid() } != 0
        || plan["version"] != "concord-install-plan-v1"
        || crate::transaction::plan_digest(plan)? != approved
    {
        return Err(refused("inspection_binding_invalid"));
    }
    crate::driver::check_helper(plan)?;
    let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?
        .trim()
        .to_string();
    let machine = std::fs::read_to_string("/etc/machine-id")?
        .trim()
        .to_string();
    if plan["host"]["bootId"] != boot || plan["host"]["machineId"] != machine {
        return Err(refused("inspection_host_changed"));
    }
    let filesystems = plan_filesystems(plan)?;
    let packages = crate::packages::installed()?
        .into_iter()
        .map(|row| {
            let (name, nevra) = row
                .split_once('\t')
                .ok_or_else(|| refused("package_observation_invalid"))?;
            Ok(json!({"name":name,"nevra":nevra}))
        })
        .collect::<io::Result<Vec<_>>>()?;
    if std::fs::read_to_string("/proc/sys/kernel/random/boot_id")?.trim() != boot {
        return Err(refused("inspection_boot_changed"));
    }
    Ok(
        json!({"version":"concord-host-inspection-v1","plan_hash":approved,"boot_id":boot,"machine_id":machine,"sourceHash":crate::transaction::plan_digest(&plan["source"]["manifest"])? ,"helperDigest":plan["source"]["helperDigest"],"selinuxPolicyDigest":crate::lifecycle::selinux_policy_digest()?,"filesystems":filesystems,"packages":packages}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn btrfs_search_abi_is_bounded() {
        assert_eq!(std::mem::size_of::<SearchKey>(), 104);
        assert_eq!(std::mem::size_of::<Search>(), 4096);
        assert!(filesystem("/tmp/../outside").is_err());
    }
}

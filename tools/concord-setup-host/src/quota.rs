use crate::refused;
use std::fs::File;
use std::io;
use std::os::fd::AsRawFd;

#[repr(C)]
#[derive(Default)]
struct DiskQuota {
    version: i8,
    flags: i8,
    field_mask: u16,
    id: u32,
    block_hard: u64,
    block_soft: u64,
    inode_hard: u64,
    inode_soft: u64,
    blocks: u64,
    inodes: u64,
    inode_timer: i32,
    block_timer: i32,
    inode_warnings: u16,
    block_warnings: u16,
    inode_timer_hi: i8,
    block_timer_hi: i8,
    realtime_timer_hi: i8,
    pad: i8,
    realtime_hard: u64,
    realtime_soft: u64,
    realtime_blocks: u64,
    realtime_timer: i32,
    realtime_warnings: u16,
    pad2: i16,
    pad3: [u8; 8],
}

#[repr(C)]
#[derive(Default)]
struct QuotaFile {
    inode: u64,
    blocks: u64,
    extents: u32,
    pad: u32,
}
#[repr(C)]
#[derive(Default)]
struct QuotaStatus {
    version: i8,
    pad: u8,
    flags: u16,
    incore: u32,
    user: QuotaFile,
    group: QuotaFile,
    project: QuotaFile,
    timers: [i32; 3],
    warnings: [u16; 3],
    pad2: u16,
    pad3: u32,
    future: [u64; 7],
}

pub fn verify_mount(mount: &File, expected_uuid: &str) -> io::Result<()> {
    #[repr(C)]
    #[derive(Default)]
    struct Geometry {
        words: [u32; 8],
        blocks: [u64; 4],
        uuid: [u8; 16],
        tail: [u32; 8],
    }
    if !mount.metadata()?.is_dir() {
        return Err(refused("quota_mount_invalid"));
    }
    let mut geometry = Geometry::default();
    if unsafe {
        libc::ioctl(
            mount.as_raw_fd(),
            0x8070587c_u64 as libc::c_ulong,
            &mut geometry,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if geometry
        .uuid
        .iter()
        .map(|v| format!("{v:02x}"))
        .collect::<String>()
        != expected_uuid.replace('-', "")
    {
        return Err(refused("quota_filesystem_changed"));
    }
    let mut status = QuotaStatus {
        version: 1,
        ..QuotaStatus::default()
    };
    if unsafe {
        libc::syscall(
            libc::SYS_quotactl_fd,
            mount.as_raw_fd(),
            (0x5808 << 8) | 2,
            0,
            &mut status,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if status.flags & 0x30 != 0x30 {
        return Err(refused("project_accounting_or_enforcement_disabled"));
    }
    Ok(())
}

pub fn set_limit(mount: &File, uuid: &str, project: u32) -> io::Result<()> {
    if !(10001..=10004).contains(&project) {
        return Err(refused("quota_project_invalid"));
    }
    verify_mount(mount, uuid)?;
    let quota = DiskQuota {
        version: 1,
        flags: 2,
        field_mask: 1 << 3,
        id: project,
        block_hard: 2097152,
        ..DiskQuota::default()
    };
    if unsafe {
        libc::syscall(
            libc::SYS_quotactl_fd,
            mount.as_raw_fd(),
            (0x5804 << 8) | 2,
            project,
            &quota,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    verify_limit(mount, uuid, project)
}

pub fn verify_limit(mount: &File, uuid: &str, project: u32) -> io::Result<()> {
    if !(10001..=10004).contains(&project) {
        return Err(refused("quota_project_invalid"));
    }
    verify_mount(mount, uuid)?;
    let mut quota = DiskQuota::default();
    if unsafe {
        libc::syscall(
            libc::SYS_quotactl_fd,
            mount.as_raw_fd(),
            (0x5803 << 8) | 2,
            project,
            &mut quota,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if quota.version != 1
        || quota.id != project
        || quota.flags & 2 == 0
        || quota.block_hard != 2097152
    {
        return Err(refused("quota_hard_limit_changed"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quota_kernel_abi_and_fixed_units() {
        assert_eq!(std::mem::size_of::<DiskQuota>(), 112);
        assert_eq!(std::mem::size_of::<QuotaStatus>(), 160);
        assert_eq!(2097152_u64 * 512, 1073741824);
        assert!(set_limit(&File::open("/dev/null").unwrap(), "untrusted", 1).is_err());
    }
}

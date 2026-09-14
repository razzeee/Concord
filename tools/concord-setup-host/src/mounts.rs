use crate::Identity;
use std::ffi::CString;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};

#[repr(C)]
struct LoopInfo {
    device: u64,
    inode: u64,
    rdevice: u64,
    offset: u64,
    size_limit: u64,
    number: u32,
    encryption_type: u32,
    encryption_key_size: u32,
    flags: u32,
    filename: [u8; 64],
    crypt_name: [u8; 64],
    encryption_key: [u8; 32],
    init: [u64; 2],
}
impl Default for LoopInfo {
    fn default() -> Self {
        // The kernel ABI contains only integer fields and byte arrays.
        unsafe { std::mem::zeroed() }
    }
}

#[repr(C)]
struct LoopConfig {
    fd: u32,
    block_size: u32,
    info: LoopInfo,
    reserved: [u64; 8],
}

pub struct LoopDevice {
    file: File,
    pub number: u32,
    pub identity: Identity,
}

impl LoopDevice {
    // Caller durably records this candidate and backing identity before attach.
    pub fn candidate() -> io::Result<Self> {
        let control = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open("/dev/loop-control")?;
        let number = unsafe { libc::ioctl(control.as_raw_fd(), 0x4C82) };
        if number < 0 {
            return Err(io::Error::last_os_error());
        }
        Self::open(number as u32)
    }

    pub fn open(number: u32) -> io::Result<Self> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(format!("/dev/loop{number}"))?;
        let metadata = file.metadata()?;
        if metadata.mode() & libc::S_IFMT != libc::S_IFBLK
            || metadata.uid() != 0
            || metadata.rdev() != libc::makedev(7, number)
        {
            return Err(io::Error::other("loop_device_untrusted"));
        }
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io::Error::other("loop_device_locked"));
        }
        let identity = Identity::read(&file)?;
        Ok(Self {
            file,
            number,
            identity,
        })
    }

    pub fn find_attached(
        backing: &File,
        expected: &Identity,
        bytes: u64,
    ) -> io::Result<Option<Self>> {
        let mut found = None;
        for entry in std::fs::read_dir("/sys/block")? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(number) = name
                .to_str()
                .and_then(|name| name.strip_prefix("loop"))
                .and_then(|value| value.parse::<u32>().ok())
            else {
                continue;
            };
            let path = entry.path().join("loop/backing_file");
            let path = match std::fs::read_to_string(path) {
                Ok(path) => path,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            if path.trim() != "/var/lib/concord/workspaces.xfs" {
                continue;
            }
            let device = Self::open(number)?;
            device.verify_attached_persistent(backing, expected, bytes)?;
            if found.is_some() {
                return Err(io::Error::other("loop_backing_multiple_bindings"));
            }
            found = Some(device);
        }
        Ok(found)
    }

    pub fn attach(&self, backing: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
        expected.verify(backing)?;
        if !self.identity.same_object(&Identity::read(&self.file)?) {
            return Err(io::Error::other("loop_device_changed"));
        }
        if bytes != 17179869184 || backing.metadata()?.len() != bytes {
            return Err(io::Error::other("loop_backing_invalid"));
        }
        let config = LoopConfig {
            fd: backing.as_raw_fd() as u32,
            block_size: 0,
            info: LoopInfo {
                size_limit: bytes,
                ..LoopInfo::default()
            },
            reserved: [0; 8],
        };
        // LOOP_CONFIGURE atomically refuses an already attached loop device.
        if unsafe { libc::ioctl(self.file.as_raw_fd(), 0x4C0A, &config) } != 0 {
            return Err(io::Error::last_os_error());
        }
        self.verify(backing, expected, bytes)
    }

    pub fn reattach(&self, backing: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
        self.verify_persistent(backing, expected, bytes)?;
        match self.verify_binding(backing, expected, bytes) {
            Ok(()) => Ok(()),
            Err(error) if error.raw_os_error() == Some(libc::ENXIO) => {
                self.attach_persistent(backing, expected, bytes)
            }
            Err(error) => Err(error),
        }
    }

    fn attach_persistent(&self, backing: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
        self.verify_persistent(backing, expected, bytes)?;
        let config = LoopConfig {
            fd: backing.as_raw_fd() as u32,
            block_size: 0,
            info: LoopInfo {
                size_limit: bytes,
                ..LoopInfo::default()
            },
            reserved: [0; 8],
        };
        if unsafe { libc::ioctl(self.file.as_raw_fd(), 0x4C0A, &config) } != 0 {
            return Err(io::Error::last_os_error());
        }
        self.verify_attached_persistent(backing, expected, bytes)
    }

    fn verify_persistent(&self, backing: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
        let actual_backing = Identity::read(backing)?;
        let actual_device = Identity::read(&self.file)?;
        if !expected.same_object(&actual_backing)
            || !self.identity.same_object(&actual_device)
            || bytes != 17179869184
            || backing.metadata()?.len() != bytes
        {
            return Err(io::Error::other("loop_identity_changed"));
        }
        Ok(())
    }

    fn verify_binding(&self, backing: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
        let actual_backing = Identity::read(backing)?;
        if !expected.same_object(&actual_backing) {
            return Err(io::Error::other("loop_backing_changed"));
        }
        if !self.identity.same_object(&Identity::read(&self.file)?) {
            return Err(io::Error::other("loop_device_changed"));
        }
        let mut info = LoopInfo::default();
        if unsafe { libc::ioctl(self.file.as_raw_fd(), 0x4C05, &mut info) } != 0 {
            return Err(io::Error::last_os_error());
        }
        if info.device != actual_backing.device
            || info.inode != actual_backing.inode
            || info.offset != 0
            || info.size_limit != bytes
            || info.encryption_type != 0
            || info.number != self.number
        {
            return Err(io::Error::other("loop_binding_changed"));
        }
        Ok(())
    }

    pub fn verify_attached_persistent(
        &self,
        backing: &File,
        expected: &Identity,
        bytes: u64,
    ) -> io::Result<()> {
        self.verify_persistent(backing, expected, bytes)?;
        self.verify_binding(backing, expected, bytes)
    }

    pub fn verify(&self, backing: &File, expected: &Identity, bytes: u64) -> io::Result<()> {
        expected.verify(backing)?;
        self.identity.verify(&self.file)?;
        let mut info = LoopInfo::default();
        if unsafe { libc::ioctl(self.file.as_raw_fd(), 0x4C05, &mut info) } != 0 {
            return Err(io::Error::last_os_error());
        }
        if info.device != expected.device
            || info.inode != expected.inode
            || info.offset != 0
            || info.size_limit != bytes
            || info.encryption_type != 0
            || info.number != self.number
        {
            return Err(io::Error::other("loop_binding_changed"));
        }
        Ok(())
    }

    pub fn descriptor(&self) -> RawFd {
        self.file.as_raw_fd()
    }
}

// Clone and attach by descriptors. Neither path is reopened through a mutable
// source parent, and source/target identity checks belong to the held FDs.
pub fn bind_mount(source: &File, target: &File) -> io::Result<()> {
    let empty = CString::new("").unwrap();
    const OPEN_TREE_CLONE: u32 = 1;
    const AT_EMPTY_PATH: u32 = 0x1000;
    let fd = unsafe {
        libc::syscall(
            libc::SYS_open_tree,
            source.as_raw_fd(),
            empty.as_ptr(),
            OPEN_TREE_CLONE | libc::O_CLOEXEC as u32 | AT_EMPTY_PATH,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let tree = unsafe { File::from_raw_fd(fd as i32) };
    const MOVE_MOUNT_F_EMPTY_PATH: u32 = 0x4;
    const MOVE_MOUNT_T_EMPTY_PATH: u32 = 0x40;
    let result = unsafe {
        libc::syscall(
            libc::SYS_move_mount,
            tree.as_raw_fd(),
            empty.as_ptr(),
            target.as_raw_fd(),
            empty.as_ptr(),
            MOVE_MOUNT_F_EMPTY_PATH | MOVE_MOUNT_T_EMPTY_PATH,
        )
    };
    if result != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub fn mount_xfs(source: &LoopDevice, target: &File) -> io::Result<File> {
    let filesystem = CString::new("xfs").unwrap();
    let fd = unsafe { libc::syscall(libc::SYS_fsopen, filesystem.as_ptr(), 1) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let context = unsafe { File::from_raw_fd(fd as i32) };
    let key = CString::new("source").unwrap();
    let source_path = CString::new(format!("/proc/self/fd/{}", source.descriptor())).unwrap();
    if unsafe {
        libc::syscall(
            libc::SYS_fsconfig,
            context.as_raw_fd(),
            1,
            key.as_ptr(),
            source_path.as_ptr(),
            0,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let quota = CString::new("prjquota").unwrap();
    if unsafe {
        libc::syscall(
            libc::SYS_fsconfig,
            context.as_raw_fd(),
            0,
            quota.as_ptr(),
            std::ptr::null::<u8>(),
            0,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if unsafe {
        libc::syscall(
            libc::SYS_fsconfig,
            context.as_raw_fd(),
            6,
            std::ptr::null::<u8>(),
            std::ptr::null::<u8>(),
            0,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let fd = unsafe { libc::syscall(libc::SYS_fsmount, context.as_raw_fd(), 1, 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let mount = unsafe { File::from_raw_fd(fd as i32) };
    let empty = CString::new("").unwrap();
    if unsafe {
        libc::syscall(
            libc::SYS_move_mount,
            mount.as_raw_fd(),
            empty.as_ptr(),
            target.as_raw_fd(),
            empty.as_ptr(),
            0x4 | 0x40,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let dot = CString::new(".").unwrap();
    let fd = unsafe {
        libc::openat(
            mount.as_raw_fd(),
            dot.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}

pub fn assign_project(directory: &File, project: u32) -> io::Result<()> {
    #[repr(C)]
    #[derive(Default)]
    struct Attributes {
        flags: u32,
        extent_size: u32,
        nextents: u32,
        project: u32,
        cow_extent_size: u32,
        padding: [u8; 8],
    }
    if !(10001..=10004).contains(&project) || !directory.metadata()?.is_dir() {
        return Err(io::Error::other("project_target_invalid"));
    }
    let mut attributes = Attributes::default();
    if unsafe {
        libc::ioctl(
            directory.as_raw_fd(),
            0x801c581f_u64 as libc::c_ulong,
            &mut attributes,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    if attributes.project != 0 {
        return Err(io::Error::other("project_already_assigned"));
    }
    attributes.project = project;
    attributes.flags |= 0x200;
    if unsafe {
        libc::ioctl(
            directory.as_raw_fd(),
            0x401c5820_u64 as libc::c_ulong,
            &attributes,
        )
    } != 0
    {
        return Err(io::Error::last_os_error());
    }
    let mut verified = Attributes::default();
    if unsafe {
        libc::ioctl(
            directory.as_raw_fd(),
            0x801c581f_u64 as libc::c_ulong,
            &mut verified,
        )
    } != 0
        || verified.project != project
        || verified.flags & 0x200 == 0
    {
        return Err(io::Error::other("project_assignment_unverified"));
    }
    directory.sync_all()
}

pub fn verify_project(directory: &File, project: u32) -> io::Result<()> {
    #[repr(C)]
    #[derive(Default)]
    struct Attributes {
        flags: u32,
        extent_size: u32,
        nextents: u32,
        project: u32,
        cow_extent_size: u32,
        padding: [u8; 8],
    }
    if !(10001..=10004).contains(&project) || !directory.metadata()?.is_dir() {
        return Err(io::Error::other("project_target_invalid"));
    }
    let mut attributes = Attributes::default();
    if unsafe {
        libc::ioctl(
            directory.as_raw_fd(),
            0x801c581f_u64 as libc::c_ulong,
            &mut attributes,
        )
    } != 0
        || attributes.project != project
        || attributes.flags & 0x200 == 0
    {
        return Err(io::Error::other("project_assignment_unverified"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loop_kernel_abi_has_expected_sizes() {
        assert_eq!(std::mem::size_of::<LoopInfo>(), 232);
        assert_eq!(std::mem::size_of::<LoopConfig>(), 304);
    }

    #[test]
    fn quota_assignment_rejects_files_and_foreign_projects_before_ioctl() {
        let file = File::open("/dev/null").unwrap();
        assert!(assign_project(&file, 10001).is_err());
        let directory = File::open("/").unwrap();
        assert!(assign_project(&directory, 999).is_err());
    }
}

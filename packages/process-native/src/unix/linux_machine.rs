//! The load and the volumes of a Linux machine, from `/proc` and `statvfs`.

use crate::model::{
  NativeCpuTicks, NativeMachineLoad, NativeMemory, NativeMemoryPressure, NativeVolume, byte_count, count,
};
use crate::parse::machine_files::{parse_cpu_ticks, parse_full_avg10, parse_meminfo};
use crate::parse::mounts::{Mount, parse_mountinfo, windows_drive};
use crate::parse::unknown_format;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::mem::zeroed;
use std::os::fd::AsRawFd;
use std::os::unix::fs::OpenOptionsExt;

/// The folder where WSL links each virtiofs tag to its Windows path.
const VIRTIOFS_TAGS: &str = "/run/wsl/virtiofs";

fn read_cpu_ticks() -> io::Result<NativeCpuTicks> {
  let (busy, total) =
    parse_cpu_ticks(&fs::read_to_string("/proc/stat")?).ok_or_else(|| unknown_format("/proc/stat"))?;
  Ok(NativeCpuTicks {
    busy: count(busy),
    total: count(total),
  })
}

fn read_memory() -> io::Result<NativeMemory> {
  let content = fs::read_to_string("/proc/meminfo")?;
  let field = |name| parse_meminfo(&content, name).ok_or_else(|| unknown_format("/proc/meminfo"));
  Ok(NativeMemory {
    total_bytes: byte_count(field("MemTotal")?),
    available_bytes: byte_count(field("MemAvailable")?),
  })
}

fn read_pressure() -> io::Result<NativeMemoryPressure> {
  let content = fs::read_to_string("/proc/pressure/memory").map_err(|error| match error.raw_os_error() {
    Some(libc::ENOENT | libc::EOPNOTSUPP) => io::Error::new(
      io::ErrorKind::Unsupported,
      "This kernel does not report pressure stall information.",
    ),
    _ => error,
  })?;
  let full_avg10 = parse_full_avg10(&content).ok_or_else(|| unknown_format("/proc/pressure/memory"))?;
  Ok(NativeMemoryPressure::LinuxPsi { full_avg10 })
}

pub(crate) fn read_machine_load() -> NativeMachineLoad {
  NativeMachineLoad::new(read_cpu_ticks(), read_memory(), read_pressure())
}

/// True in WSL 1 and WSL 2. Microsoft names its kernels, such as `6.6.87.2-microsoft-standard-WSL2`.
fn is_wsl() -> io::Result<bool> {
  let release = fs::read_to_string("/proc/sys/kernel/osrelease")?;
  Ok(release.to_ascii_lowercase().contains("microsoft"))
}

fn read_mounts() -> io::Result<Vec<Mount>> {
  Ok(parse_mountinfo(&fs::read_to_string("/proc/self/mountinfo")?))
}

fn drive_of(mount: &Mount) -> Option<String> {
  windows_drive(mount, |tag| {
    let path = fs::read_link(format!("{VIRTIOFS_TAGS}/{tag}")).ok()?;
    Some(path.to_string_lossy().into_owned())
  })
}

pub(crate) fn list_wsl_drives() -> io::Result<Option<Vec<String>>> {
  if !is_wsl()? {
    return Ok(None);
  }
  // One drive can have several mounts. They show the same disk, so the first one is enough.
  let mut drives = BTreeMap::new();
  for mount in read_mounts()? {
    if let Some(drive) = drive_of(&mount) {
      drives.entry(drive).or_insert(mount.target);
    }
  }
  Ok(Some(drives.into_values().collect()))
}

/// The ID of the mount that holds an open folder, from the `mnt_id` line of `proc_pid_fdinfo(5)`.
fn mount_id(folder: &fs::File) -> io::Result<u64> {
  fs::read_to_string(format!("/proc/self/fdinfo/{}", folder.as_raw_fd()))?
    .lines()
    .find_map(|line| line.strip_prefix("mnt_id:")?.trim().parse().ok())
    .ok_or_else(|| unknown_format("The mount of a folder"))
}

pub(crate) fn read_volume(path: &str) -> io::Result<Option<NativeVolume>> {
  // `O_PATH` needs no read permission on the folder, and `O_DIRECTORY` mounts an automount folder.
  let folder = match fs::OpenOptions::new()
    .read(true)
    .custom_flags(libc::O_PATH | libc::O_DIRECTORY)
    .open(path)
  {
    Ok(folder) => folder,
    Err(error) if matches!(error.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR)) => return Ok(None),
    Err(error) => return Err(error),
  };
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut space: libc::statvfs = unsafe { zeroed() };
  // SAFETY: The descriptor is open, and the pointer points to `space`, which the call fills.
  if unsafe { libc::fstatvfs(folder.as_raw_fd(), &raw mut space) } != 0 {
    return Err(io::Error::last_os_error());
  }
  let id = mount_id(&folder)?;
  let mount = read_mounts()?
    .into_iter()
    .find(|mount| mount.id == id)
    .ok_or_else(|| unknown_format("The mount list"))?;
  let (id, name) = if let Some(drive) = drive_of(&mount) {
    (drive.clone(), drive)
  } else {
    let id = format!("{} {}", mount.device, mount.source);
    let is_wsl_disk = mount.target == "/" && is_wsl()?;
    (id, if is_wsl_disk { "WSL".to_string() } else { mount.target })
  };
  Ok(Some(NativeVolume {
    id,
    name,
    free_bytes: byte_count(space.f_bavail.saturating_mul(space.f_frsize)),
    total_bytes: byte_count(space.f_blocks.saturating_mul(space.f_frsize)),
  }))
}

#[cfg(test)]
mod tests {
  use super::read_volume;

  #[test]
  fn reads_the_volume_of_a_folder_and_none_for_a_missing_one() {
    let root = read_volume("/").unwrap().unwrap();
    assert!(root.total_bytes > 0 && root.free_bytes <= root.total_bytes);
    assert_eq!(read_volume("/missing-openducktor-folder").unwrap(), None);
    assert_eq!(read_volume("/proc/version/below-a-file").unwrap(), None);
  }

  #[test]
  fn folders_of_one_volume_share_its_identity() {
    let bin = read_volume("/usr/bin").unwrap().unwrap();
    let lib = read_volume("/usr/lib").unwrap().unwrap();
    assert_eq!(bin.id, lib.id);
    assert_ne!(read_volume("/proc").unwrap().unwrap().id, bin.id);
  }
}

//! The load and the volumes of a Windows machine.

use crate::model::{
  NativeCpuTicks, NativeMachineLoad, NativeMemory, NativeMemoryPressure, NativeVolume, byte_count, count,
};
use crate::parse::processor_groups::{GroupTimes, group_mask, sum_group_times};
use crate::parse::windows_path::{volume_root, without_verbatim_prefix};
use crate::parse::{drive_letter, unknown_format};
use crate::windows::{file_time, final_path, is_error, open_directory, read_wide, size_u32, wide};
use std::io;
use std::mem::zeroed;
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_PATH_NOT_FOUND, FILETIME};
use windows_sys::Win32::Storage::FileSystem::{
  GetDiskFreeSpaceExW, GetVolumePathNamesForVolumeNameW, VOLUME_NAME_DOS, VOLUME_NAME_GUID,
};
use windows_sys::Win32::System::ProcessStatus::{K32GetPerformanceInfo, PERFORMANCE_INFORMATION};
use windows_sys::Win32::System::SystemInformation::{GROUP_AFFINITY, GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows_sys::Win32::System::Threading::{
  GetActiveProcessorCount, GetActiveProcessorGroupCount, GetCurrentThread, GetSystemTimes, SetThreadGroupAffinity,
};

/// The processor times of the primary group of this thread.
fn read_group_times() -> io::Result<GroupTimes> {
  let empty = FILETIME {
    dwLowDateTime: 0,
    dwHighDateTime: 0,
  };
  let mut times = [empty; 3];
  let [idle, kernel, user] = &mut times;
  // SAFETY: The three pointers point to `times`.
  if unsafe { GetSystemTimes(idle, kernel, user) } == 0 {
    return Err(io::Error::last_os_error());
  }
  let [idle, kernel, user] = times.map(file_time);
  Ok(GroupTimes { idle, kernel, user })
}

/// Moves this thread to a processor group.
fn enter_group(group: u16) -> io::Result<()> {
  // SAFETY: The call reads no memory.
  let processors = unsafe { GetActiveProcessorCount(group) };
  if processors == 0 {
    return Err(io::Error::last_os_error());
  }
  let affinity = GROUP_AFFINITY {
    Mask: group_mask(processors),
    Group: group,
    Reserved: [0; 3],
  };
  // SAFETY: The call returns a pseudo handle and reads no memory.
  let thread = unsafe { GetCurrentThread() };
  // SAFETY: The pseudo handle names this thread, and the pointer points to `affinity`.
  if unsafe { SetThreadGroupAffinity(thread, &raw const affinity, std::ptr::null_mut()) } == 0 {
    return Err(io::Error::last_os_error());
  }
  Ok(())
}

/// Reads the time of every processor. `GetSystemTimes` covers only the group of the calling thread
/// on a machine with several groups, so a short-lived thread visits each group.
fn read_cpu_ticks() -> io::Result<NativeCpuTicks> {
  // SAFETY: The call reads no memory.
  let groups = unsafe { GetActiveProcessorGroupCount() };
  let times = if groups <= 1 {
    vec![read_group_times()?]
  } else {
    std::thread::Builder::new()
      .name("odt-cpu-groups".to_string())
      .spawn(move || {
        (0..groups)
          .map(|group| enter_group(group).and_then(|()| read_group_times()))
          .collect::<io::Result<Vec<_>>>()
      })?
      .join()
      .map_err(|_| io::Error::other("The read of the processor groups stopped."))??
  };
  let (busy, total) = sum_group_times(&times);
  Ok(NativeCpuTicks {
    busy: count(busy),
    total: count(total),
  })
}

fn read_memory() -> io::Result<NativeMemory> {
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut status: MEMORYSTATUSEX = unsafe { zeroed() };
  status.dwLength = size_u32::<MEMORYSTATUSEX>();
  // SAFETY: The pointer points to `status`, and `dwLength` holds its size.
  if unsafe { GlobalMemoryStatusEx(&raw mut status) } == 0 {
    return Err(io::Error::last_os_error());
  }
  Ok(NativeMemory {
    total_bytes: byte_count(status.ullTotalPhys),
    available_bytes: byte_count(status.ullAvailPhys),
  })
}

/// The commit limit of the whole system. `ullAvailPageFile` can hold the limit of this process.
fn read_pressure() -> io::Result<NativeMemoryPressure> {
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut info: PERFORMANCE_INFORMATION = unsafe { zeroed() };
  // SAFETY: The pointer and the size describe `info`.
  if unsafe { K32GetPerformanceInfo(&raw mut info, size_u32::<PERFORMANCE_INFORMATION>()) } == 0 {
    return Err(io::Error::last_os_error());
  }
  let available = info
    .CommitLimit
    .saturating_sub(info.CommitTotal)
    .saturating_mul(info.PageSize);
  Ok(NativeMemoryPressure::WindowsCommit {
    available_commit_bytes: byte_count(u64::try_from(available).unwrap_or(u64::MAX)),
  })
}

pub(crate) fn read_machine_load() -> NativeMachineLoad {
  NativeMachineLoad::new(read_cpu_ticks(), read_memory(), read_pressure())
}

/// The name of a local volume: its drive letter, or the folder where Windows mounts it.
fn volume_name(root: &str) -> io::Result<String> {
  let wide_root = wide(root);
  let list = read_wide(|buffer| {
    let capacity = u32::try_from(buffer.len()).unwrap_or(u32::MAX);
    let mut length = 0u32;
    // SAFETY: The root is NUL-terminated, the pointer and the capacity describe `buffer`, and the
    // call writes `length`.
    let read =
      unsafe { GetVolumePathNamesForVolumeNameW(wide_root.as_ptr(), buffer.as_mut_ptr(), capacity, &raw mut length) };
    if read == 0 {
      let error = io::Error::last_os_error();
      // The list needs `length` units then.
      if !is_error(&error, ERROR_MORE_DATA) {
        return Err(error);
      }
    }
    Ok(usize::try_from(length).unwrap_or(usize::MAX))
  })?;
  // A NUL ends each path, and an empty path ends the list.
  let paths: Vec<&str> = list.split('\0').take_while(|path| !path.is_empty()).collect();
  let letter = paths
    .iter()
    .filter(|path| path.len() == 3)
    .find_map(|path| drive_letter(path));
  let name = letter.or_else(|| Some(paths.first()?.trim_end_matches('\\').to_string()));
  Ok(name.unwrap_or_else(|| root.to_string()))
}

pub(crate) fn read_volume(path: &str) -> io::Result<Option<NativeVolume>> {
  let folder = match open_directory(path) {
    Ok(folder) => folder,
    Err(error) if is_error(&error, ERROR_FILE_NOT_FOUND) || is_error(&error, ERROR_PATH_NOT_FOUND) => return Ok(None),
    Err(error) => return Err(error),
  };
  // Windows gives no volume GUID for a network share, so its root is the share.
  let (root, name) = if let Ok(resolved) = final_path(&folder, VOLUME_NAME_GUID) {
    let root = volume_root(&resolved).ok_or_else(|| unknown_format("The volume path"))?;
    let name = volume_name(&root)?;
    (root, name)
  } else {
    let resolved = without_verbatim_prefix(final_path(&folder, VOLUME_NAME_DOS)?);
    let root = volume_root(&resolved).ok_or_else(|| unknown_format("The volume path"))?;
    let name = drive_letter(path).unwrap_or_else(|| root.trim_end_matches('\\').to_string());
    (root, name)
  };
  let wide_root = wide(&root);
  let (mut free, mut total) = (0u64, 0u64);
  // SAFETY: The root is NUL-terminated, and the pointers point to live locals or are null.
  let read = unsafe { GetDiskFreeSpaceExW(wide_root.as_ptr(), &raw mut free, &raw mut total, std::ptr::null_mut()) };
  if read == 0 {
    return Err(io::Error::last_os_error());
  }
  Ok(Some(NativeVolume {
    id: root,
    name,
    free_bytes: byte_count(free),
    total_bytes: byte_count(total),
  }))
}

#[cfg(test)]
mod tests {
  use super::{NativeMemoryPressure, enter_group, read_group_times, read_machine_load, read_volume};

  #[test]
  fn reads_the_commit_reserve() {
    let pressure = read_machine_load().memory_pressure.value.unwrap();
    assert!(matches!(
      pressure,
      NativeMemoryPressure::WindowsCommit {
        available_commit_bytes: 1..
      }
    ));
  }

  #[test]
  fn reads_the_times_of_a_group_from_its_own_thread() {
    let times = std::thread::spawn(|| enter_group(0).and_then(|()| read_group_times())).join();
    let times = times.unwrap().unwrap();
    assert!(times.kernel + times.user > 0);
  }

  #[test]
  fn names_a_local_volume_by_its_letter() {
    let root = std::env::var("SystemDrive").unwrap();
    let volume = read_volume(&format!("{root}\\")).unwrap().unwrap();
    assert_eq!(volume.name, root.to_ascii_uppercase());
    assert_eq!(
      read_volume(&format!("{root}\\missing-openducktor-folder")).unwrap(),
      None
    );
  }
}

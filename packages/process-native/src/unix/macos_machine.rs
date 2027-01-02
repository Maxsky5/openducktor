//! The load and the volumes of a Mac, from the Mach host statistics, `sysctl`, and `statfs`.

use super::macos::c_text;
use crate::model::{NativeCpuTicks, NativeMachineLoad, NativeMemory, NativeMemoryPressure, NativeVolume, byte_count};
use crate::parse::unknown_format;
use libc::{c_char, c_int, c_void, mach_msg_type_number_t, mach_port_t};
use std::ffi::{CStr, CString};
use std::io;
use std::mem::{size_of, zeroed};
use std::sync::OnceLock;

/// The mount point of the APFS volume that holds the user data of the startup disk.
const DATA_VOLUME: &str = "/System/Volumes/Data";

// SAFETY: `mach/mach_init.h` declares the function with this signature. `libc` deprecates its own
// declaration.
unsafe extern "C" {
  fn mach_host_self() -> mach_port_t;
}

/// The host port. Each `mach_host_self` call adds a port reference, so the module calls it once.
fn host_port() -> mach_port_t {
  static PORT: OnceLock<mach_port_t> = OnceLock::new();
  // SAFETY: The call takes nothing and returns a port name.
  *PORT.get_or_init(|| unsafe { mach_host_self() })
}

/// Fills `info` with one `host_statistics64` flavor.
fn host_statistics<T>(flavor: c_int, info: &mut T) -> io::Result<()> {
  let mut length = mach_msg_type_number_t::try_from(size_of::<T>() / size_of::<c_int>())
    .map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
  // SAFETY: The pointer and the length describe `info`, a plain C struct that the call fills.
  let result = unsafe { libc::host_statistics64(host_port(), flavor, (&raw mut *info).cast(), &raw mut length) };
  if result == libc::KERN_SUCCESS {
    Ok(())
  } else {
    Err(io::Error::other(format!("Mach error {result}")))
  }
}

/// Reads one `sysctl` value of a fixed size.
fn sysctl_value<T: Default>(name: &CStr) -> io::Result<T> {
  let mut value = T::default();
  let mut length = size_of::<T>();
  // SAFETY: The name is NUL-terminated, and the pointer and the length describe `value`, an integer.
  let result = unsafe {
    libc::sysctlbyname(
      name.as_ptr(),
      (&raw mut value).cast::<c_void>(),
      &raw mut length,
      std::ptr::null_mut(),
      0,
    )
  };
  if result != 0 {
    return Err(io::Error::last_os_error());
  }
  if length == size_of::<T>() {
    Ok(value)
  } else {
    Err(unknown_format("A system value"))
  }
}

fn read_cpu_ticks() -> io::Result<NativeCpuTicks> {
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut info: libc::host_cpu_load_info = unsafe { zeroed() };
  host_statistics(libc::HOST_CPU_LOAD_INFO, &mut info)?;
  // The order of `mach/machine.h`: user, system, idle, nice.
  let [user, system, idle, nice] = info.cpu_ticks.map(i64::from);
  let busy = user + system + nice;
  Ok(NativeCpuTicks {
    busy,
    total: busy + idle,
  })
}

fn read_memory() -> io::Result<NativeMemory> {
  let total: u64 = sysctl_value(c"hw.memsize")?;
  let page_size: u64 = sysctl_value(c"hw.pagesize")?;
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut pages: libc::vm_statistics64 = unsafe { zeroed() };
  host_statistics(libc::HOST_VM_INFO64, &mut pages)?;
  // The used memory of Activity Monitor: app, wired, and compressed memory. The system can reclaim
  // the file cache and the purgeable pages at once.
  let app = pages.internal_page_count.saturating_sub(pages.purgeable_count);
  let used = u64::from(app) + u64::from(pages.wire_count) + u64::from(pages.compressor_page_count);
  Ok(NativeMemory {
    total_bytes: byte_count(total),
    available_bytes: byte_count(total.saturating_sub(used.saturating_mul(page_size))),
  })
}

fn read_pressure() -> io::Result<NativeMemoryPressure> {
  // XNU maps its internal level to the `NOTE_MEMORYSTATUS_PRESSURE_*` values 1, 2, and 4.
  let level: u32 = sysctl_value(c"kern.memorystatus_vm_pressure_level")?;
  Ok(NativeMemoryPressure::MacosLevel { level })
}

pub(crate) fn read_machine_load() -> NativeMachineLoad {
  NativeMachineLoad::new(read_cpu_ticks(), read_memory(), read_pressure())
}

/// The result of `getattrlist` for `ATTR_VOL_NAME`. The name follows the reference.
#[repr(C, packed(4))]
struct VolumeNameAttribute {
  length: u32,
  name: libc::attrreference_t,
  text: [c_char; 1024],
}

/// The name of the volume at a mount point, such as `Macintosh HD`.
fn volume_name(mount_point: &str) -> io::Result<String> {
  let path = CString::new(mount_point)?;
  let mut request = libc::attrlist {
    bitmapcount: libc::ATTR_BIT_MAP_COUNT,
    reserved: 0,
    commonattr: 0,
    volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_NAME,
    dirattr: 0,
    fileattr: 0,
    forkattr: 0,
  };
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut result: VolumeNameAttribute = unsafe { zeroed() };
  // SAFETY: The path is NUL-terminated, and both pointers describe live locals with their sizes.
  let status = unsafe {
    libc::getattrlist(
      path.as_ptr(),
      (&raw mut request).cast(),
      (&raw mut result).cast(),
      size_of::<VolumeNameAttribute>(),
      0,
    )
  };
  if status != 0 {
    return Err(io::Error::last_os_error());
  }
  let text = result.text;
  Ok(c_text(&text))
}

pub(crate) fn read_volume(path: &str) -> io::Result<Option<NativeVolume>> {
  let path = CString::new(path)?;
  // SAFETY: All-zero bytes are a valid value of this plain C struct.
  let mut volume: libc::statfs = unsafe { zeroed() };
  // SAFETY: The path is NUL-terminated, and the pointer points to `volume`, which the call fills.
  if unsafe { libc::statfs(path.as_ptr(), &raw mut volume) } != 0 {
    let error = io::Error::last_os_error();
    return match error.raw_os_error() {
      Some(libc::ENOENT | libc::ENOTDIR) => Ok(None),
      _ => Err(error),
    };
  }
  let mount_point = c_text(&volume.f_mntonname);
  // The data volume shows under the name of the startup disk, as in Finder.
  let named = if mount_point == DATA_VOLUME { "/" } else { &mount_point };
  let name = volume_name(named)?;
  let block = u64::from(volume.f_bsize);
  Ok(Some(NativeVolume {
    id: format!("{} {mount_point}", c_text(&volume.f_mntfromname)),
    name: if name.is_empty() { mount_point } else { name },
    free_bytes: byte_count(volume.f_bavail.saturating_mul(block)),
    total_bytes: byte_count(volume.f_blocks.saturating_mul(block)),
  }))
}

#[cfg(test)]
mod tests {
  use super::{NativeMemoryPressure, read_machine_load, read_volume, volume_name};

  #[test]
  fn reads_a_known_pressure_level() {
    let pressure = read_machine_load().memory_pressure.value.unwrap();
    assert!(matches!(
      pressure,
      NativeMemoryPressure::MacosLevel { level: 1 | 2 | 4 }
    ));
  }

  #[test]
  fn names_the_data_volume_after_the_startup_disk() {
    let users = read_volume("/Users").unwrap().unwrap();
    assert_eq!(users.name, volume_name("/").unwrap());
    assert_ne!(users.name, "");
    assert_eq!(read_volume("/missing-openducktor-folder").unwrap(), None);
  }
}

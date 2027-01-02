//! The Linux file `/proc/self/mountinfo`, as `proc_pid_mountinfo(5)` describes it, and the Windows
//! drives among its mounts in WSL.

use super::drive_letter;

/// One mount of `/proc/self/mountinfo`.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Mount {
  pub(crate) id: u64,
  /// The device number of the file system. Every mount of one file system has the same number.
  pub(crate) device: String,
  /// The folder of the file system that the mount shows.
  pub(crate) root: String,
  pub(crate) target: String,
  pub(crate) file_system: String,
  pub(crate) source: String,
  pub(crate) super_options: String,
}

/// Decodes the octal escapes of spaces, tabs, line feeds, and backslashes, such as `\040`.
fn unescape(field: &str) -> String {
  let mut text = String::with_capacity(field.len());
  let mut rest = field;
  while let Some((before, after)) = rest.split_once('\\') {
    text.push_str(before);
    let code = after.get(..3).and_then(|digits| u8::from_str_radix(digits, 8).ok());
    if let Some(code) = code.filter(u8::is_ascii) {
      text.push(char::from(code));
      rest = after.get(3..).unwrap_or_default();
    } else {
      text.push('\\');
      rest = after;
    }
  }
  text.push_str(rest);
  text
}

fn parse_mount(line: &str) -> Option<Mount> {
  // A lone hyphen ends the optional fields.
  let (mount, file_system) = line.split_once(" - ")?;
  let mut fields = mount.split(' ');
  let id = fields.next()?.parse().ok()?;
  let device = fields.nth(1)?.to_string();
  let root = unescape(fields.next()?);
  let target = unescape(fields.next()?);
  let mut fields = file_system.splitn(3, ' ');
  Some(Mount {
    id,
    device,
    root,
    target,
    file_system: fields.next()?.to_string(),
    source: unescape(fields.next()?),
    super_options: unescape(fields.next()?),
  })
}

pub(crate) fn parse_mountinfo(content: &str) -> Vec<Mount> {
  content.lines().filter_map(parse_mount).collect()
}

/// The Windows drive that a WSL mount shows, or `None` for another mount. WSL mounts a drive in
/// one of these ways (`src/linux/init/drvfs.cpp` in microsoft/WSL):
///
/// - WSL 1 uses the `drvfs` file system, and the source is the Windows path.
/// - Plan 9 has `aname=drvfs;path=<Windows path>;` in its options. WSL has other Plan 9 mounts.
/// - Virtiofs has a tag as its source, or one shared source with the tag as the first folder of
///   its root. `resolve_tag` gives the Windows path of a tag.
pub(crate) fn windows_drive(mount: &Mount, resolve_tag: impl Fn(&str) -> Option<String>) -> Option<String> {
  match mount.file_system.as_str() {
    "drvfs" => drive_letter(&mount.source),
    "9p" => {
      let mut options = mount.super_options.split([',', ';']);
      options.find(|option| *option == "aname=drvfs")?;
      drive_letter(options.next()?.strip_prefix("path=")?)
    }
    "virtiofs" => {
      let tag = match mount.source.as_str() {
        "drvfs" | "drvfsa" => mount.root.split('/').nth(1).filter(|tag| !tag.is_empty())?,
        source => source,
      };
      drive_letter(&resolve_tag(tag)?)
    }
    _ => None,
  }
}

#[cfg(test)]
mod tests {
  use super::{parse_mountinfo, windows_drive};

  /// Lines of a WSL 2 machine, and one Btrfs subvolume.
  const MOUNTS: &str = r"82 85 0:36 / /usr/lib/wsl/drivers ro,nosuid - 9p drivers ro,aname=drivers;fmask=222;dmask=222,cache=0x5,access=client
85 69 8:48 / / rw,relatime - ext4 /dev/sdd rw,discard,errors=remount-ro,data=ordered
87 86 8:48 / /mnt/wslg/distro ro,relatime shared:3 - ext4 /dev/sdd rw,discard
135 85 0:70 / /mnt/c rw,noatime - 9p C:\134 rw,aname=drvfs;path=C:\;uid=1000;gid=1000;symlinkroot=/mnt/,cache=0x5
200 85 0:44 /@home /my\040disk rw,relatime shared:9 master:2 - btrfs /dev/nvme0n1p2 rw,subvol=/@home
";

  #[test]
  fn reads_mounts_with_optional_fields_and_escapes() {
    let mounts = parse_mountinfo(MOUNTS);
    assert_eq!(mounts.len(), 5);
    let root = mounts.iter().find(|mount| mount.id == 85);
    assert_eq!(root.map(|mount| mount.device.as_str()), Some("8:48"));
    assert_eq!(root.map(|mount| mount.target.as_str()), Some("/"));
    let home = mounts.iter().find(|mount| mount.id == 200);
    assert_eq!(home.map(|mount| mount.target.as_str()), Some("/my disk"));
    assert_eq!(home.map(|mount| mount.source.as_str()), Some("/dev/nvme0n1p2"));
  }

  #[test]
  fn finds_only_windows_drives() {
    let drives: Vec<_> = parse_mountinfo(MOUNTS)
      .iter()
      .filter_map(|mount| windows_drive(mount, |_| None).map(|drive| (mount.id, drive)))
      .collect();
    assert_eq!(drives, [(135, "C:".to_string())]);
  }

  #[test]
  fn finds_wsl_1_and_virtiofs_drives() {
    let mounts = parse_mountinfo(
      r"10 1 0:20 / /mnt/c rw - drvfs C: rw
11 1 0:21 / /mnt/d rw - virtiofs 7f0c2a5e rw
12 1 0:22 /9a1b /mnt/e rw - virtiofs drvfsa rw
13 1 0:22 / /run/wsl/virtiofs-mounts/drvfsa rw - virtiofs drvfsa rw
14 1 0:23 / /mnt/share rw - drvfs \134\134server\134share rw
",
    );
    let resolve = |tag: &str| match tag {
      "7f0c2a5e" => Some(r"D:\".to_string()),
      "9a1b" => Some(r"e:\".to_string()),
      _ => None,
    };
    let drives: Vec<_> = mounts
      .iter()
      .filter_map(|mount| windows_drive(mount, resolve))
      .collect();
    assert_eq!(drives, ["C:", "D:", "E:"]);
  }
}

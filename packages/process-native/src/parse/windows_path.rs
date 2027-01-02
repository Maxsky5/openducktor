//! Windows path forms that the native reads return.

/// Removes the trailing separator that Windows keeps on a current directory, except on a root
/// such as `C:\`.
pub(crate) fn directory_path(mut path: String) -> String {
  if path.len() > 3 && path.ends_with('\\') {
    path.pop();
  }
  path
}

/// Removes the `\\?\` prefix of `GetFinalPathNameByHandleW`, so a path matches the form that other
/// programs use: `\\?\C:\work` becomes `C:\work`, and `\\?\UNC\server\share` becomes
/// `\\server\share`.
pub(crate) fn without_verbatim_prefix(path: String) -> String {
  if let Some(share) = path.strip_prefix("\\\\?\\UNC\\") {
    return format!("\\\\{share}");
  }
  match path.strip_prefix("\\\\?\\") {
    Some(local) => local.to_string(),
    None => path,
  }
}

/// The root of the volume that holds a resolved path, with its trailing separator:
/// `\\?\Volume{<guid>}\`, `C:\`, or `\\server\share\`.
pub(crate) fn volume_root(path: &str) -> Option<String> {
  let (prefix, names, count) = if let Some(rest) = path.strip_prefix(r"\\?\Volume{") {
    (r"\\?\Volume{", rest, 1)
  } else if let Some(share) = path.strip_prefix(r"\\") {
    (r"\\", share, 2)
  } else {
    ("", path, 1)
  };
  let parts: Vec<&str> = names.split('\\').take(count).collect();
  let complete = parts.len() == count && parts.iter().all(|part| !part.is_empty());
  complete.then(|| format!("{prefix}{}\\", parts.join(r"\")))
}

#[cfg(test)]
mod tests {
  use super::{directory_path, volume_root, without_verbatim_prefix};
  use crate::parse::drive_letter;

  #[test]
  fn finds_the_root_of_each_volume_form() {
    let root = |path: &str| volume_root(path).unwrap_or_default();
    assert_eq!(root(r"\\?\Volume{1a-2b}\work\repo"), r"\\?\Volume{1a-2b}\");
    assert_eq!(root(r"C:\work"), r"C:\");
    assert_eq!(root(r"\\server\share\work"), r"\\server\share\");
    assert_eq!(volume_root(r"\\server"), None);
    assert_eq!(drive_letter(r"z:\work").as_deref(), Some("Z:"));
    assert_eq!(drive_letter(r"\\server\share"), None);
  }

  #[test]
  fn removes_the_trailing_separator_except_on_a_root() {
    assert_eq!(directory_path("C:\\work\\".into()), "C:\\work");
    assert_eq!(directory_path("C:\\".into()), "C:\\");
    assert_eq!(directory_path("C:\\work".into()), "C:\\work");
  }

  #[test]
  fn removes_the_verbatim_prefix() {
    assert_eq!(without_verbatim_prefix("\\\\?\\C:\\work".into()), "C:\\work");
    assert_eq!(
      without_verbatim_prefix("\\\\?\\UNC\\server\\share".into()),
      "\\\\server\\share"
    );
    assert_eq!(without_verbatim_prefix("C:\\work".into()), "C:\\work");
  }
}

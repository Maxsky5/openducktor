//! Limits the pointer area of browser page views on macOS. See `src/unix/macos_page_hits.m`.

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

/// A box in device-independent pixels from the top-left corner of a window content view.
#[napi(object)]
#[derive(Clone, Copy, Debug)]
pub struct PageHitRect {
  pub x: f64,
  pub y: f64,
  pub width: f64,
  pub height: f64,
}

/// A page view and the part of it that the user sees.
#[napi(object)]
#[derive(Clone, Copy, Debug)]
pub struct PageHitClip {
  pub page: PageHitRect,
  pub visible: PageHitRect,
}

#[cfg(target_os = "macos")]
mod macos {
  use super::PageHitClip;
  use std::ffi::{c_int, c_void};

  // SAFETY: `src/unix/macos_page_hits.m` defines the function with this signature.
  unsafe extern "C" {
    /// Sets the page clips of a window content view. Returns 0, or a code of `macos_page_hits.h`.
    fn odt_set_page_hit_clips(content_view: *const c_void, rects: *const f64, clip_count: usize) -> c_int;
  }

  pub(super) fn set(window_handle: &[u8], clips: &[PageHitClip]) -> Result<(), String> {
    let bytes: [u8; size_of::<usize>()] = window_handle
      .try_into()
      .map_err(|_| "The window handle must hold one pointer. Pass `getNativeWindowHandle()`.".to_owned())?;
    let content_view = usize::from_ne_bytes(bytes) as *const c_void;
    let rects: Vec<f64> = clips
      .iter()
      .flat_map(|clip| [clip.page, clip.visible])
      .flat_map(|rect| [rect.x, rect.y, rect.width, rect.height])
      .collect();
    // SAFETY: `content_view` is the `NSView*` of a live window that Electron gave to the caller on
    // the main thread, and `rects` holds the 8 values of each clip that the function reads.
    let code = unsafe { odt_set_page_hit_clips(content_view, rects.as_ptr(), clips.len()) };
    match code {
      0 => Ok(()),
      1 => Err("Set the page clips on the main thread of Electron.".to_owned()),
      2 => Err("The window handle is not an NSView. Pass `getNativeWindowHandle()` of a live window.".to_owned()),
      _ => Err(format!(
        "The page clips failed with the unknown code {code}. Report this error to OpenDucktor."
      )),
    }
  }
}

/// Sends a pointer event at a hidden part of a page view to the views below it. `window_handle`
/// is the `getNativeWindowHandle()` buffer of an Electron window. It runs on macOS only, because
/// Chromium clips page views itself on Windows and Linux.
///
/// # Errors
///
/// Fails when the handle holds no pointer, when the system is not macOS, or when macOS refuses the
/// call. The message tells the caller what to change.
#[allow(
  clippy::needless_pass_by_value,
  reason = "Node-API passes each argument as an owned value."
)]
#[napi]
pub fn set_page_hit_clips(window_handle: Buffer, clips: Vec<PageHitClip>) -> napi::Result<()> {
  #[cfg(target_os = "macos")]
  return macos::set(window_handle.as_ref(), &clips).map_err(napi::Error::from_reason);
  #[cfg(not(target_os = "macos"))]
  {
    let _ = (window_handle, clips);
    Err(napi::Error::from_reason(
      "Page hit clips run on macOS only. Chromium clips page views on this system.",
    ))
  }
}

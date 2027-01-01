//! Reads live processes and their TCP listeners, and stops one process instance.
//!
//! The host owns every policy decision. This module only reports operating system facts and
//! performs the checked signal or termination that the host requests.
//!
//! Each platform module gives the same functions: `list_processes`, `inspect_processes`,
//! `read_standard_inputs`, `stop_process`, and `stop_mode`. Windows also gives `open_url`.
//! `parse` holds the pure parsers of the system data formats, which every target tests.
//!
//! Each machine module gives `read_machine_load` and `read_volume`. Linux also gives
//! `list_wsl_drives`.
//!
//! `page_hits` limits the pointer area of browser page views on macOS, for the Electron shell.

mod issues;
mod model;
mod page_hits;
mod parse;

#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
mod windows_machine;

#[cfg(target_os = "linux")]
use unix::{linux as platform, linux_machine as machine};
#[cfg(target_os = "macos")]
use unix::{macos as platform, macos_machine as machine};
#[cfg(windows)]
use {windows as platform, windows_machine as machine};

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
compile_error!("The process module supports Linux, macOS, and Windows only.");

use napi::bindgen_prelude::{AsyncTask, Object, ToNapiValue, TypeName};
use napi::{Env, Task};
use napi_derive::napi;
use std::panic::{AssertUnwindSafe, catch_unwind};

pub use model::{
  CpuTicksFact, EvidenceKind, InputKind, MemoryFact, MemoryPressureFact, NativeCpuTicks, NativeInspection,
  NativeListener, NativeMachineLoad, NativeMemory, NativeMemoryPressure, NativeProcess, NativeProcessTarget,
  NativeStandardInput, NativeStopOutcome, NativeStopRequest, NativeVolume, StopMode, StopOutcomeKind,
};
pub use page_hits::{PageHitClip, PageHitRect, set_page_hit_clips};

/// The text of a panic payload.
fn panic_message(payload: &(dyn std::any::Any + Send)) -> &str {
  payload
    .downcast_ref::<&str>()
    .copied()
    .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
    .unwrap_or("no message")
}

/// Runs `run` and turns a panic into an error. Node-API calls each task from a C callback, where an
/// unwinding panic stops the host process.
fn without_panic<T>(operation: &str, run: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
  catch_unwind(AssertUnwindSafe(run)).unwrap_or_else(|payload| {
    Err(format!(
      "The native {operation} failed unexpectedly: {}. Report this error to OpenDucktor.",
      panic_message(payload.as_ref())
    ))
  })
}

/// Runs one blocking read on the libuv thread pool and resolves its value.
pub struct BlockingTask<T> {
  operation: &'static str,
  run: Option<Box<dyn FnOnce() -> Result<T, String> + Send>>,
}

impl<T: ToNapiValue + TypeName + Send + 'static> Task for BlockingTask<T> {
  type Output = T;
  type JsValue = T;

  fn compute(&mut self) -> napi::Result<Self::Output> {
    let run = self
      .run
      .take()
      .ok_or_else(|| napi::Error::from_reason("The read already ran."))?;
    without_panic(self.operation, run).map_err(napi::Error::from_reason)
  }

  fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
    Ok(output)
  }
}

fn blocking<T>(
  operation: &'static str,
  run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> AsyncTask<BlockingTask<T>>
where
  T: ToNapiValue + TypeName + Send + 'static,
{
  AsyncTask::new(BlockingTask {
    operation,
    run: Some(Box::new(run)),
  })
}

/// Runs one blocking call on its own thread, so a call that never ends holds no thread of the
/// libuv pool.
fn on_own_thread<'env, T>(
  env: &'env Env,
  operation: &'static str,
  run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> napi::Result<Object<'env>>
where
  T: ToNapiValue + Send + 'static,
{
  let (deferred, promise) = env.create_deferred()?;
  std::thread::Builder::new()
    .name(format!("odt-{}", operation.replace(' ', "-")))
    .spawn(move || match without_panic(operation, run) {
      Ok(value) => deferred.resolve(move |_| Ok(value)),
      Err(message) => deferred.reject(napi::Error::from_reason(message)),
    })
    .map_err(|error| napi::Error::from_reason(format!("The {operation} could not start: {error}")))?;
  Ok(promise)
}

/// Lists the live processes that the host account can see.
#[napi(ts_return_type = "Promise<NativeProcess[]>")]
pub fn list_processes() -> AsyncTask<BlockingTask<Vec<NativeProcess>>> {
  blocking("process list", || {
    platform::list_processes().map_err(|error| format!("The system did not list processes: {error}"))
  })
}

/// Reads the TCP listeners and signal permission of each process instance.
#[napi(ts_return_type = "Promise<NativeInspection[]>")]
pub fn inspect_processes(targets: Vec<NativeProcessTarget>) -> AsyncTask<BlockingTask<Vec<NativeInspection>>> {
  blocking("process inspection", move || Ok(platform::inspect_processes(&targets)))
}

/// Reads what the standard input of each instance reads from. On Windows, it also reads which
/// process serves an input pipe.
#[napi(ts_return_type = "Promise<NativeStandardInput[]>")]
pub fn read_standard_inputs(targets: Vec<NativeProcessTarget>) -> AsyncTask<BlockingTask<Vec<NativeStandardInput>>> {
  blocking("input read", move || Ok(platform::read_standard_inputs(&targets)))
}

/// Stops one process instance after it checks the instance identity and directory evidence.
/// The exit wait runs on its own thread, so it never holds a thread of the libuv pool.
///
/// # Errors
///
/// Fails when Node-API cannot create the promise or the system cannot start the thread.
#[napi(ts_return_type = "Promise<NativeStopOutcome>")]
pub fn stop_process(env: &Env, request: NativeStopRequest) -> napi::Result<Object<'_>> {
  on_own_thread(env, "stop", move || Ok(platform::stop_process(&request)))
}

/// Reads the processor time, the memory, and the memory pressure. Each fact fails alone.
#[napi(ts_return_type = "Promise<NativeMachineLoad>")]
pub fn read_machine_load() -> AsyncTask<BlockingTask<NativeMachineLoad>> {
  blocking("machine load read", || Ok(machine::read_machine_load()))
}

/// Reads the volume that holds a folder, or null when the folder does not exist. The identity and
/// the space come from one opened folder. The read has its own thread, because a disconnected
/// network drive can hold it for a long time.
///
/// # Errors
///
/// Fails when Node-API cannot create the promise or the system cannot start the thread.
#[napi(ts_return_type = "Promise<NativeVolume | null>")]
pub fn read_volume(env: &Env, path: String) -> napi::Result<Object<'_>> {
  on_own_thread(env, "volume read", move || {
    machine::read_volume(&path).map_err(|error| format!("The system did not report the disk of {path}: {error}"))
  })
}

/// The mounted Windows drives of a WSL machine, or null on any other machine.
#[napi(ts_return_type = "Promise<string[] | null>")]
pub fn list_wsl_drives() -> AsyncTask<BlockingTask<Option<Vec<String>>>> {
  blocking("Windows drive list", || {
    #[cfg(target_os = "linux")]
    return machine::list_wsl_drives().map_err(|error| format!("The system did not list its mounts: {error}"));
    #[cfg(not(target_os = "linux"))]
    return Ok(None);
  })
}

/// Tells whether a stop signals the exact instance or a PID after a final check.
#[napi]
pub fn stop_mode() -> StopMode {
  platform::stop_mode()
}

/// Opens a URL with the default Windows handler and reports a failure.
#[napi(ts_return_type = "Promise<void>")]
pub fn open_url(url: String) -> AsyncTask<BlockingTask<()>> {
  blocking("URL open", move || {
    #[cfg(windows)]
    return platform::open_url(&url).map_err(|error| format!("Windows could not open the URL: {error}"));
    #[cfg(not(windows))]
    return Err(format!(
      "The native URL opener only runs on Windows. Use the system command for {url}."
    ));
  })
}

/// Shows a file selected in its folder in File Explorer and reports a failure.
#[napi(ts_return_type = "Promise<void>")]
pub fn reveal_path(path: String) -> AsyncTask<BlockingTask<()>> {
  blocking("file reveal", move || {
    #[cfg(windows)]
    return platform::reveal_path(&path).map_err(|error| format!("Windows could not show the file: {error}"));
    #[cfg(not(windows))]
    return Err(format!(
      "The native file reveal only runs on Windows. Use the system command for {path}."
    ));
  })
}

#[cfg(test)]
mod tests {
  use super::without_panic;

  #[test]
  fn turns_a_panic_into_an_error() {
    let result = without_panic::<()>("test read", || panic!("a broken table"));
    assert_eq!(
      result.err().as_deref(),
      Some("The native test read failed unexpectedly: a broken table. Report this error to OpenDucktor.")
    );
  }
}

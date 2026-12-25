//! The standard streams without the buffers of the standard library. A runtime can give this
//! process a stream in non-blocking mode, so each read and each write also handles that mode.
use std::fs::File;
use std::io::{self, Read, Write};

#[cfg(unix)]
pub(crate) fn standard_input() -> io::Result<File> {
  use std::os::fd::AsFd;
  io::stdin().as_fd().try_clone_to_owned().map(File::from)
}

#[cfg(windows)]
pub(crate) fn standard_input() -> io::Result<File> {
  use std::os::windows::io::AsHandle;
  io::stdin().as_handle().try_clone_to_owned().map(File::from)
}

#[cfg(unix)]
pub(crate) fn standard_output() -> io::Result<File> {
  use std::os::fd::AsFd;
  io::stdout().as_fd().try_clone_to_owned().map(File::from)
}

#[cfg(windows)]
pub(crate) fn standard_output() -> io::Result<File> {
  use std::os::windows::io::AsHandle;
  io::stdout().as_handle().try_clone_to_owned().map(File::from)
}

#[derive(Clone, Copy)]
enum Direction {
  Read,
  Write,
}

/// Waits until a stream in non-blocking mode can continue. The standard library has no such wait.
#[cfg(unix)]
fn wait_until_ready(stream: &File, direction: Direction) -> io::Result<()> {
  use std::os::fd::AsRawFd;
  let events = match direction {
    Direction::Read => libc::POLLIN,
    Direction::Write => libc::POLLOUT,
  };
  let mut entry = libc::pollfd {
    fd: stream.as_raw_fd(),
    events,
    revents: 0,
  };
  // SAFETY: `entry` is one valid `pollfd`, and `stream` keeps its descriptor open during the call.
  #[expect(unsafe_code, reason = "the standard library cannot wait for a descriptor")]
  let result = unsafe { libc::poll(&raw mut entry, 1, -1) };
  if result < 0 {
    let error = io::Error::last_os_error();
    return if error.kind() == io::ErrorKind::Interrupted {
      Ok(())
    } else {
      Err(error)
    };
  }
  if entry.revents & libc::POLLNVAL != 0 {
    return Err(io::Error::other("the system cannot wait for this stream"));
  }
  Ok(())
}

/// Windows gives this process streams that block.
#[cfg(windows)]
fn wait_until_ready(_stream: &File, _direction: Direction) -> io::Result<()> {
  Err(io::ErrorKind::WouldBlock.into())
}

/// Repeats an operation until it does more than wait.
fn when_ready(
  stream: &mut File,
  direction: Direction,
  mut operation: impl FnMut(&mut File) -> io::Result<usize>,
) -> io::Result<usize> {
  loop {
    match operation(stream) {
      Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
      Err(error) if error.kind() == io::ErrorKind::WouldBlock => wait_until_ready(stream, direction)?,
      result => return result,
    }
  }
}

/// Reads the next bytes. No byte means the end of the input.
pub(crate) fn read_input(input: &mut File, buffer: &mut [u8]) -> io::Result<usize> {
  when_ready(input, Direction::Read, |stream| stream.read(buffer))
}

pub(crate) fn write_output(output: &mut File, mut bytes: &[u8]) -> io::Result<()> {
  while !bytes.is_empty() {
    let count = when_ready(output, Direction::Write, |stream| stream.write(bytes))?;
    if count == 0 {
      return Err(io::ErrorKind::WriteZero.into());
    }
    bytes = bytes.get(count..).unwrap_or_default();
  }
  Ok(())
}

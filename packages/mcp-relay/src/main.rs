//! The program that an agent runtime starts for an `OpenDucktor` MCP server. The host runs the
//! server. This program sends the variables of the connection once, and then it copies bytes between its
//! standard streams and the bridge of the host. It reads no message.
mod streams;

use std::ffi::OsString;
use std::fmt::Write as _;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use std::{env, fs, process, thread};
use streams::{read_input, standard_input, standard_output, write_output};

/// The variables that fix the server, the workspace, the tools, and the caller of a connection.
/// `packages/host/src/adapters/mcp/mcp-connection-endpoint.ts` reads the same names.
const SENT_VARIABLES: [&str; 7] = [
  "ODT_WORKSPACE_ID",
  "ODT_FORBID_WORKSPACE_ID_INPUT",
  "ODT_ALLOWED_TOOLS",
  "ODT_RUNTIME_KIND",
  "ODT_RUNTIME_SESSION_ID",
  "ODT_RUNTIME_CALLER_BINDING_ID",
  "ODT_MCP_SERVER_MODE",
];

/// ASCII EOT after the last byte of the input. JSON text cannot contain it. The connection stays
/// open for the answers, because a closed connection means that this process is gone. The host
/// sends the byte when it works and can be silent for some time.
const END_OF_INPUT: u8 = 0x04;

/// The time limit for the complete handshake.
const HANDSHAKE_TIME_LIMIT: Duration = Duration::from_secs(10);
/// After the end of the input, a host that works closes the connection or returns the byte at once.
const SILENCE_AFTER_INPUT: Duration = Duration::from_secs(1);
/// The host ends each call within 35 seconds.
const SILENCE_WITH_OPEN_CALLS: Duration = Duration::from_secs(40);
const HANDSHAKE_PART_BYTES: usize = 4096;
const MAX_ANSWER_HEAD_BYTES: usize = 16 * 1024;
const COPY_BUFFER_BYTES: usize = 64 * 1024;

type Environment<'a> = &'a dyn Fn(&str) -> Option<OsString>;

fn read_variable(environment: Environment, name: &str) -> Option<String> {
  environment(name).map(|value| value.to_string_lossy().trim().to_owned())
}

/// The bridge listens only on the loopback interface. The connection is direct, so no proxy
/// setting and no name lookup can send the token to another machine.
fn host_address(environment: Environment) -> io::Result<SocketAddr> {
  let url = read_variable(environment, "ODT_HOST_URL").ok_or_else(|| io::Error::other("ODT_HOST_URL is not set."))?;
  url
    .strip_prefix("http://")
    .and_then(|address| address.trim_end_matches('/').parse::<SocketAddr>().ok())
    .filter(|address| address.ip().is_loopback())
    .ok_or_else(|| io::Error::other(format!("Invalid ODT_HOST_URL for OpenDucktor MCP: {url}")))
}

fn host_token(environment: Environment) -> io::Result<String> {
  if let Some(token) = read_variable(environment, "ODT_HOST_TOKEN") {
    return Ok(token);
  }
  let Some(file) = environment("ODT_HOST_TOKEN_FILE") else {
    return Err(io::Error::other("ODT_HOST_TOKEN is not set."));
  };
  fs::read_to_string(file)
    .map(|token| token.trim().to_owned())
    .map_err(|error| {
      io::Error::other(format!(
        "Failed reading ODT_HOST_TOKEN_FILE for OpenDucktor MCP: {error}"
      ))
    })
}

/// Percent-encodes the value, so that it cannot add a header.
fn push_header(request: &mut String, name: &str, value: &str) {
  request.push_str(name);
  request.push_str(": ");
  for byte in value.bytes() {
    if byte.is_ascii_alphanumeric() || b"-_.,".contains(&byte) {
      request.push(char::from(byte));
    } else {
      // A write to a string does not fail.
      let _ = write!(request, "%{byte:02X}");
    }
  }
  request.push_str("\r\n");
}

fn connection_request(environment: Environment, address: SocketAddr) -> io::Result<String> {
  let mut request =
    format!("GET /mcp HTTP/1.1\r\nHost: {address}\r\nConnection: Upgrade\r\nUpgrade: openducktor-mcp\r\n");
  push_header(&mut request, "x-openducktor-app-token", &host_token(environment)?);
  for name in SENT_VARIABLES {
    if let Some(value) = read_variable(environment, name) {
      push_header(
        &mut request,
        &format!("x-{}", name.to_ascii_lowercase().replace('_', "-")),
        &value,
      );
    }
  }
  request.push_str("\r\n");
  Ok(request)
}

/// One time limit for all steps of the handshake. macOS refuses each socket option after the host
/// closed the connection. The next read or write then returns at once, so it needs no limit.
struct Deadline(Instant);

impl Deadline {
  fn remaining(&self) -> io::Result<Duration> {
    let remaining = self.0.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
      return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(remaining)
  }

  /// Writes small parts, because the system starts its time limit again when a write goes on.
  fn write_all(&self, host: &mut TcpStream, mut bytes: &[u8]) -> io::Result<()> {
    while !bytes.is_empty() {
      let time_limit = self.remaining()?;
      let _ = host.set_write_timeout(Some(time_limit));
      let part = bytes.get(..HANDSHAKE_PART_BYTES).unwrap_or(bytes);
      match host.write(part) {
        Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
        result => bytes = bytes.get(result?..).unwrap_or_default(),
      }
    }
    Ok(())
  }

  /// Reads the next part. No byte means that the host closed the connection.
  fn read(&self, host: &mut TcpStream, received: &mut Vec<u8>) -> io::Result<usize> {
    let mut buffer = [0; HANDSHAKE_PART_BYTES];
    loop {
      let time_limit = self.remaining()?;
      let _ = host.set_read_timeout(Some(time_limit));
      match host.read(&mut buffer) {
        Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
        result => {
          let count = result?;
          received.extend_from_slice(buffer.get(..count).unwrap_or_default());
          return Ok(count);
        }
      }
    }
  }
}

enum HandshakeError {
  /// The host answered, and it gave a reason why it runs no server for this process.
  Refused(String),
  NoAnswer(io::Error),
}

impl From<io::Error> for HandshakeError {
  fn from(error: io::Error) -> Self {
    Self::NoAnswer(error)
  }
}

/// Connects to the server of this process. The bytes are the first ones for the runtime.
fn shake_hands(
  address: SocketAddr,
  request: &str,
  time_limit: Duration,
) -> Result<(TcpStream, Vec<u8>), HandshakeError> {
  let deadline = Deadline(Instant::now() + time_limit);
  let mut host = TcpStream::connect_timeout(&address, deadline.remaining()?)?;
  let _ = host.set_nodelay(true);
  deadline.write_all(&mut host, request.as_bytes())?;

  let mut head = Vec::new();
  let head_end = loop {
    if let Some(start) = head.windows(4).position(|bytes| bytes == b"\r\n\r\n") {
      break start + 4;
    }
    if head.len() > MAX_ANSWER_HEAD_BYTES || deadline.read(&mut host, &mut head)? == 0 {
      return Err(io::Error::other("the answer is not complete").into());
    }
  };
  let mut rest = head.split_off(head_end);
  if head.starts_with(b"HTTP/1.1 101 ") {
    let _ = host.set_read_timeout(None);
    let _ = host.set_write_timeout(None);
    return Ok((host, rest));
  }
  while deadline.read(&mut host, &mut rest)? > 0 {}
  if rest.is_empty() {
    let head = String::from_utf8_lossy(&head);
    let status = head.lines().next().unwrap_or_default();
    return Err(HandshakeError::Refused(format!(
      "The OpenDucktor host refused the connection: {status}"
    )));
  }
  Err(HandshakeError::Refused(String::from_utf8_lossy(&rest).into_owned()))
}

fn connect(environment: Environment, time_limit: Duration) -> io::Result<(TcpStream, Vec<u8>)> {
  let address = host_address(environment)?;
  let request = connection_request(environment, address)?;
  shake_hands(address, &request, time_limit).map_err(|error| {
    let reason = match error {
      HandshakeError::Refused(reason) => return io::Error::other(reason),
      // A socket reports its time limit as `WouldBlock` on Unix.
      HandshakeError::NoAnswer(error)
        if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) =>
      {
        format!("no answer in {} seconds", time_limit.as_secs())
      }
      HandshakeError::NoAnswer(error) => error.to_string(),
    };
    io::Error::other(format!("The OpenDucktor host at {address} did not answer: {reason}"))
  })
}

/// Shows if the host still answers, after the runtime closed the input.
#[derive(Default)]
struct Activity {
  heard_host: AtomicBool,
  writes_output: AtomicBool,
  /// The host sent the byte that explains a silence.
  host_works: AtomicBool,
}

impl Activity {
  /// True when nothing happened since the last look.
  fn is_silent(&self) -> bool {
    !self.heard_host.swap(false, Ordering::Relaxed) && !self.writes_output.load(Ordering::Relaxed)
  }
}

/// Copies the answers to the runtime until the host closes the connection.
fn copy_answers(mut host: TcpStream, first: &[u8], activity: &Activity) -> io::Result<()> {
  let mut output = standard_output()?;
  write_output(&mut output, first)?;
  let mut buffer = vec![0; COPY_BUFFER_BYTES];
  loop {
    let count = match host.read(&mut buffer) {
      Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
      result => result?,
    };
    if count == 0 {
      return Ok(());
    }
    activity.heard_host.store(true, Ordering::Relaxed);
    activity.writes_output.store(true, Ordering::Relaxed);
    if buffer.get(..count).unwrap_or_default().contains(&END_OF_INPUT) {
      activity.host_works.store(true, Ordering::Relaxed);
    }
    for text in buffer
      .get(..count)
      .unwrap_or_default()
      .split(|byte| *byte == END_OF_INPUT)
    {
      write_output(&mut output, text)?;
    }
    activity.writes_output.store(false, Ordering::Relaxed);
  }
}

/// Copies the messages of the runtime to the host. It returns only when the host is gone. The copy
/// of the answers then ends the process.
fn copy_messages(mut host: TcpStream, activity: &Activity) -> io::Result<()> {
  let mut input = standard_input()?;
  let mut buffer = vec![0; COPY_BUFFER_BYTES];
  loop {
    let count = read_input(&mut input, &mut buffer)
      .map_err(|error| io::Error::other(format!("Failed reading the standard input: {error}")))?;
    if count == 0 {
      break;
    }
    if host.write_all(buffer.get(..count).unwrap_or_default()).is_err() {
      return Ok(());
    }
  }
  activity.heard_host.store(false, Ordering::Relaxed);
  if host.write_all(&[END_OF_INPUT]).is_err() {
    return Ok(());
  }
  thread::sleep(SILENCE_AFTER_INPUT);
  let mut stands_still = activity.is_silent() && !activity.host_works.load(Ordering::Relaxed);
  while !stands_still {
    thread::sleep(SILENCE_WITH_OPEN_CALLS);
    stands_still = activity.is_silent();
  }
  Err(io::Error::other(
    "The OpenDucktor host does not answer after the end of the input.",
  ))
}

fn run() -> io::Result<()> {
  static ACTIVITY: Activity = Activity {
    heard_host: AtomicBool::new(false),
    writes_output: AtomicBool::new(false),
    host_works: AtomicBool::new(false),
  };
  let (host, first) = connect(&|name| env::var_os(name), HANDSHAKE_TIME_LIMIT)?;
  let to_host = host.try_clone()?;
  thread::spawn(move || {
    if let Err(error) = copy_messages(to_host, &ACTIVITY) {
      fail(&error);
    }
  });
  copy_answers(host, &first, &ACTIVITY)
}

fn fail(error: &io::Error) -> ! {
  // `eprintln!` panics when the runtime is gone, and a release build then aborts.
  let _ = writeln!(io::stderr(), "[openducktor-mcp] {error}");
  process::exit(1);
}

fn main() {
  if let Err(error) = run() {
    fail(&error);
  }
  // The input thread can still wait for its next byte.
  process::exit(0);
}

#[cfg(test)]
mod tests {
  use super::*;

  fn request_with(variables: &[(&str, &str)]) -> String {
    let environment = |name: &str| {
      variables
        .iter()
        .find(|(key, _)| *key == name)
        .map(|(_, value)| OsString::from(value))
    };
    connection_request(&environment, "127.0.0.1:4100".parse().unwrap()).unwrap()
  }

  fn address_of(url: &'static str) -> Option<String> {
    host_address(&|name| (name == "ODT_HOST_URL").then(|| url.into()))
      .ok()
      .map(|address| address.to_string())
  }

  #[test]
  fn sends_only_the_variables_of_the_connection() {
    let request = request_with(&[
      ("ODT_HOST_TOKEN", "token-1"),
      ("ODT_WORKSPACE_ID", "repo"),
      ("ODT_RUNTIME_KIND", "claude"),
      ("HOME", "/home/user"),
    ]);
    assert_eq!(
      request,
      "GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:4100\r\nConnection: Upgrade\r\nUpgrade: openducktor-mcp\r\n\
       x-openducktor-app-token: token-1\r\nx-odt-workspace-id: repo\r\nx-odt-runtime-kind: claude\r\n\r\n"
    );
  }

  #[test]
  fn a_value_cannot_add_a_header() {
    let request = request_with(&[
      ("ODT_HOST_TOKEN", "a\r\nx-b: c"),
      ("ODT_WORKSPACE_ID", "dépôt 1\r\nx-odt-runtime-session-id: other\r\n\r\n"),
    ]);
    assert!(request.contains("x-openducktor-app-token: a%0D%0Ax-b%3A%20c\r\n"));
    assert!(
      request.contains("x-odt-workspace-id: d%C3%A9p%C3%B4t%201%0D%0Ax-odt-runtime-session-id%3A%20other\r\n\r\n")
    );
    assert_eq!(request.matches("\r\n").count(), 7);
  }

  #[test]
  fn accepts_only_an_address_of_this_machine() {
    assert_eq!(address_of("http://127.0.0.1:4100").as_deref(), Some("127.0.0.1:4100"));
    assert_eq!(
      address_of(" http://127.0.0.1:4100/ ").as_deref(),
      Some("127.0.0.1:4100")
    );
    for url in [
      "",
      "127.0.0.1:4100",
      "https://127.0.0.1:4100",
      "http://192.0.2.1:4100",
      "http://host.example:80",
    ] {
      assert_eq!(address_of(url), None, "{url}");
    }
  }

  /// Connects to a host that sends each part after a pause.
  fn connect_to(parts: &'static [&'static [u8]], pause: Duration) -> io::Result<(TcpStream, Vec<u8>)> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let host = thread::spawn(move || {
      let (mut stream, _) = listener.accept().unwrap();
      let mut request = Vec::new();
      while !request.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).unwrap();
        request.extend(byte);
      }
      for part in parts {
        thread::sleep(pause);
        if stream.write_all(part).is_err() {
          break;
        }
      }
    });
    let environment = |name: &str| match name {
      "ODT_HOST_URL" => Some(OsString::from(&url)),
      "ODT_HOST_TOKEN" => Some("token-1".into()),
      _ => None,
    };
    let result = connect(&environment, Duration::from_secs(1));
    host.join().unwrap();
    result
  }

  #[test]
  fn keeps_the_bytes_after_the_answer_head() {
    let parts: &[&[u8]] = &[b"HTTP/1.1 101 Switching", b" Protocols\r\n\r", b"\n{\"id\":1}\n"];
    let (_, first) = connect_to(parts, Duration::from_millis(20)).unwrap();
    assert_eq!(first, b"{\"id\":1}\n");
  }

  #[test]
  fn gives_the_reason_of_a_refusal() {
    let refused: &[&[u8]] = &[b"HTTP/1.1 503 Service Unavailable\r\n\r\nNo ", b"workspace."];
    let error = connect_to(refused, Duration::ZERO).unwrap_err();
    assert_eq!(error.to_string(), "No workspace.");
    let without_text: &[&[u8]] = &[b"HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n"];
    let error = connect_to(without_text, Duration::ZERO).unwrap_err();
    assert!(
      error
        .to_string()
        .ends_with("refused the connection: HTTP/1.1 431 Request Header Fields Too Large")
    );
  }

  #[test]
  fn has_one_time_limit_for_the_complete_handshake() {
    let start = Instant::now();
    let error = connect_to(&[b"H", b"T", b"T", b"P", b"/", b"1"], Duration::from_millis(300)).unwrap_err();
    assert!(
      error.to_string().ends_with("did not answer: no answer in 1 seconds"),
      "{error}"
    );
    assert!(start.elapsed() < Duration::from_millis(2_500));
  }

  /// Each write goes on, but the host reads the request too slowly.
  #[test]
  fn has_the_same_time_limit_for_a_request_that_the_host_reads_slowly() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let host = thread::spawn(move || {
      let (mut stream, _) = listener.accept().unwrap();
      let mut buffer = vec![0; 256 * 1024];
      while stream.read(&mut buffer).is_ok_and(|count| count > 0) {
        thread::sleep(Duration::from_millis(100));
      }
    });
    let start = Instant::now();
    let result = shake_hands(address, &"a".repeat(64 * 1024 * 1024), Duration::from_secs(1));
    assert!(matches!(result, Err(HandshakeError::NoAnswer(_))));
    assert!(start.elapsed() < Duration::from_millis(2_500), "{:?}", start.elapsed());
    host.join().unwrap();
  }

  #[test]
  fn refuses_an_answer_that_is_not_complete() {
    let error = connect_to(&[b"HTTP/1.1 101"], Duration::ZERO).unwrap_err();
    assert!(error.to_string().ends_with("the answer is not complete"), "{error}");
  }
}

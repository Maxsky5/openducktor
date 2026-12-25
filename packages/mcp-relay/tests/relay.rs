//! Runs the program against a host that the test plays.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Output, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

const ACCEPTED: &[u8] = b"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: openducktor-mcp\r\n\r\n";

/// The tests run one at a time. On macOS, a process that another test starts can inherit a new pipe
/// or socket, so the end of that pipe or socket would never come.
fn run_alone() -> MutexGuard<'static, ()> {
  static RUNNING: Mutex<()> = Mutex::new(());
  RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

fn relay(url: &str) -> Command {
  let mut command = Command::new(env!("CARGO_BIN_EXE_openducktor-mcp"));
  command
    .env_clear()
    .env("ODT_HOST_URL", url)
    .env("ODT_HOST_TOKEN", "token-1")
    .env("ODT_RUNTIME_SESSION_ID", "session-1")
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
  // Winsock needs the system directory.
  if let Some(root) = std::env::var_os("SystemRoot") {
    command.env("SystemRoot", root);
  }
  command
}

fn listen() -> (TcpListener, String) {
  let listener = TcpListener::bind("127.0.0.1:0").unwrap();
  let url = format!("http://{}", listener.local_addr().unwrap());
  (listener, url)
}

/// Accepts the connection and gives its request head.
fn accept(listener: &TcpListener) -> (TcpStream, String) {
  let (mut stream, _) = listener.accept().unwrap();
  let mut head = Vec::new();
  let mut byte = [0];
  while !head.ends_with(b"\r\n\r\n") {
    stream.read_exact(&mut byte).unwrap();
    head.push(byte[0]);
  }
  (stream, String::from_utf8(head).unwrap())
}

fn start(listener: &TcpListener, command: &mut Command) -> (Child, TcpStream, String) {
  let child = command.spawn().unwrap();
  let (mut stream, head) = accept(listener);
  stream.write_all(ACCEPTED).unwrap();
  (child, stream, head)
}

/// The input of the relay stays open, so only the end of the connection ends it.
fn assert_ends_with_host(mut child: Child, host: TcpStream) {
  let _input = child.stdin.take();
  drop(host);
  assert_eq!(child.wait().unwrap().code(), Some(0));
}

fn assert_failure(output: &Output, reason: &str) {
  let stderr = String::from_utf8_lossy(&output.stderr);
  assert_eq!(output.status.code(), Some(1), "{stderr}");
  assert!(stderr.starts_with("[openducktor-mcp] "), "{stderr}");
  assert!(stderr.contains(reason), "{stderr}");
  assert_eq!(output.stdout, b"");
}

#[test]
fn copies_bytes_in_both_directions() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, head) = start(&listener, &mut relay(&url));
  assert!(head.contains("x-openducktor-app-token: token-1\r\n"));
  assert!(head.contains("x-odt-runtime-session-id: session-1\r\n"));

  child
    .stdin
    .as_mut()
    .unwrap()
    .write_all("{\"text\":\"é\"}\n".as_bytes())
    .unwrap();
  let mut line = String::new();
  BufReader::new(host.try_clone().unwrap()).read_line(&mut line).unwrap();
  assert_eq!(line, "{\"text\":\"é\"}\n");

  // A part without an end of line reaches the runtime at once.
  host.write_all(b"{\"part\":").unwrap();
  let mut part = [0; 8];
  let mut stdout = child.stdout.take().unwrap();
  stdout.read_exact(&mut part).unwrap();
  assert_eq!(&part, b"{\"part\":");
  assert_ends_with_host(child, host);
}

#[test]
fn copies_large_messages_with_slow_readers() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, _) = start(&listener, &mut relay(&url));
  let sent: Vec<u8> = (0..32 * 1024 * 1024_usize)
    .map(|index| b'a' + u8::try_from(index % 23).unwrap())
    .collect();
  let mut stdin = child.stdin.take().unwrap();
  let mut stdout = child.stdout.take().unwrap();
  let mut to_runtime = host.try_clone().unwrap();
  // Both writers block until the other side reads, and no side waits for the other.
  let writers = [
    thread::spawn({
      let sent = sent.clone();
      move || stdin.write_all(&sent).map(|()| drop(stdin)).unwrap()
    }),
    thread::spawn({
      let sent = sent.clone();
      move || to_runtime.write_all(&sent).unwrap()
    }),
  ];
  thread::sleep(Duration::from_millis(100));
  let mut at_runtime = vec![0; sent.len()];
  stdout.read_exact(&mut at_runtime).unwrap();
  let mut at_host = vec![0; sent.len() + 1];
  host.read_exact(&mut at_host).unwrap();
  // `assert_eq!` would print both messages.
  let is_equal = at_runtime == sent && at_host.split_last() == Some((&4, sent.as_slice()));
  assert!(is_equal);
  for writer in writers {
    writer.join().unwrap();
  }
  assert_ends_with_host(child, host);
}

#[test]
fn gives_the_answers_after_the_end_of_the_input() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, _) = start(&listener, &mut relay(&url));
  child.stdin.take().unwrap().write_all(b"{\"id\":1}\n").unwrap();
  let mut input = [0; 10];
  host.read_exact(&mut input).unwrap();
  assert_eq!(&input, b"{\"id\":1}\n\x04");
  host.write_all(b"{\"id\":1,\"result\":{}}\n").unwrap();
  drop(host);
  let output = child.wait_with_output().unwrap();
  assert_eq!(output.status.code(), Some(0));
  assert_eq!(output.stdout, b"{\"id\":1,\"result\":{}}\n");
}

#[test]
fn waits_for_the_answers_while_the_host_has_open_calls() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, _) = start(&listener, &mut relay(&url));
  drop(child.stdin.take());
  host.read_exact(&mut [0]).unwrap();
  // The host returns the byte between two messages. It is no part of the output.
  host.write_all(b"{\"id\":1}\n\x04{\"id\":2}\n").unwrap();
  thread::sleep(Duration::from_millis(1_500));
  host.write_all(b"{\"id\":3}\n").unwrap();
  drop(host);
  let output = child.wait_with_output().unwrap();
  assert_eq!(output.status.code(), Some(0));
  assert_eq!(output.stdout, b"{\"id\":1}\n{\"id\":2}\n{\"id\":3}\n");
}

#[test]
fn ends_after_the_input_when_the_host_is_silent() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, host, _) = start(&listener, &mut relay(&url));
  let closed = Instant::now();
  drop(child.stdin.take());
  let output = child.wait_with_output().unwrap();
  assert!(closed.elapsed() < Duration::from_secs(3));
  assert_failure(
    &output,
    "The OpenDucktor host does not answer after the end of the input.",
  );
  drop(host);
}

/// The output is larger than the buffers, so the relay waits for the runtime and not for the host.
#[test]
fn keeps_the_output_for_a_runtime_that_reads_late() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, _) = start(&listener, &mut relay(&url));
  drop(child.stdin.take());
  host.read_exact(&mut [0]).unwrap();
  let answer = vec![b'a'; 8 * 1024 * 1024];
  let sent = answer.clone();
  let writer = thread::spawn(move || host.write_all(&sent).unwrap());
  thread::sleep(Duration::from_millis(1_500));
  let output = child.wait_with_output().unwrap();
  writer.join().unwrap();
  assert_eq!(output.status.code(), Some(0));
  let is_equal = output.stdout == answer;
  assert!(is_equal);
}

#[cfg(unix)]
#[test]
fn accepts_streams_in_non_blocking_mode() {
  use std::os::fd::OwnedFd;
  use std::os::unix::net::UnixStream;
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut runtime, stream) = UnixStream::pair().unwrap();
  // The mode belongs to the stream, so the relay gets it for its input and its output.
  stream.set_nonblocking(true).unwrap();
  let output = OwnedFd::from(stream.try_clone().unwrap());
  let mut command = relay(&url);
  command.stdin(OwnedFd::from(stream)).stdout(output);
  let (mut child, mut host, _) = start(&listener, &mut command);
  drop(command);

  thread::sleep(Duration::from_millis(300));
  runtime.write_all(b"{\"id\":1}\n").unwrap();
  let mut request = [0; 9];
  host.read_exact(&mut request).unwrap();
  assert_eq!(&request, b"{\"id\":1}\n");

  let answer = vec![b'a'; 4 * 1024 * 1024];
  let sent = answer.clone();
  let writer = thread::spawn(move || {
    host.write_all(&sent).unwrap();
    host
  });
  thread::sleep(Duration::from_millis(300));
  let mut received = vec![0; answer.len()];
  runtime.read_exact(&mut received).unwrap();
  let is_equal = received == answer;
  assert!(is_equal);
  drop(writer.join().unwrap());
  assert_eq!(child.wait().unwrap().code(), Some(0));
}

#[cfg(unix)]
#[test]
fn reports_an_input_that_it_cannot_read() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let mut command = relay(&url);
  command.stdin(std::fs::File::open(".").unwrap());
  let (child, host, _) = start(&listener, &mut command);
  assert_failure(
    &child.wait_with_output().unwrap(),
    "Failed reading the standard input: ",
  );
  drop(host);
}

#[test]
fn a_killed_process_closes_the_connection_without_the_end_of_the_input() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, _) = start(&listener, &mut relay(&url));
  child.kill().unwrap();
  child.wait().unwrap();
  let mut rest = Vec::new();
  // Windows resets the connection of a process that it ends.
  let _ = host.read_to_end(&mut rest);
  assert_eq!(rest, b"");
}

#[test]
fn ends_when_the_runtime_is_gone() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (mut child, mut host, _) = start(&listener, &mut relay(&url));
  drop(child.stdout.take());
  drop(child.stderr.take());
  let _ = host.write_all(b"{\"id\":1}\n");
  assert_eq!(child.wait().unwrap().code(), Some(1));
}

#[test]
fn reports_the_reason_of_a_refused_connection() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let child = relay(&url).spawn().unwrap();
  let (mut host, _) = accept(&listener);
  host
    .write_all(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\nWorkspace 'gone' was not found.")
    .unwrap();
  drop(host);
  assert_failure(
    &child.wait_with_output().unwrap(),
    "[openducktor-mcp] Workspace 'gone' was not found.",
  );
}

#[test]
fn reports_a_host_that_does_not_answer() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let child = relay(&url).spawn().unwrap();
  drop(accept(&listener));
  assert_failure(&child.wait_with_output().unwrap(), "did not answer");
  drop(listener);
  assert_failure(
    &relay(&url).output().unwrap(),
    &format!("The OpenDucktor host at {} did not answer", &url[7..]),
  );
}

#[test]
fn reports_an_incomplete_environment() {
  let _alone = run_alone();
  let (_listener, url) = listen();
  assert_failure(
    &relay(&url).env_remove("ODT_HOST_URL").output().unwrap(),
    "ODT_HOST_URL is not set.",
  );
  assert_failure(
    &relay(&url).env_remove("ODT_HOST_TOKEN").output().unwrap(),
    "ODT_HOST_TOKEN is not set.",
  );
  assert_failure(
    &relay("http://192.0.2.1:80").output().unwrap(),
    "Invalid ODT_HOST_URL for OpenDucktor MCP",
  );
  let missing_file = relay(&url)
    .env_remove("ODT_HOST_TOKEN")
    .env("ODT_HOST_TOKEN_FILE", "missing-token")
    .output();
  assert_failure(&missing_file.unwrap(), "Failed reading ODT_HOST_TOKEN_FILE");
}

#[test]
fn never_uses_a_proxy() {
  let _alone = run_alone();
  let (listener, url) = listen();
  let (proxy, proxy_url) = listen();
  let mut command = relay(&url);
  for name in ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "ALL_PROXY", "all_proxy"] {
    command.env(name, &proxy_url);
  }
  command.env("NO_PROXY", "").env("NODE_USE_ENV_PROXY", "1");
  let (child, host, _) = start(&listener, &mut command);
  assert_ends_with_host(child, host);
  proxy.set_nonblocking(true).unwrap();
  assert!(proxy.accept().is_err());
}

#[cfg(unix)]
#[test]
fn accepts_an_environment_that_is_not_utf_8() {
  use std::ffi::OsStr;
  use std::os::unix::ffi::OsStrExt;
  let _alone = run_alone();
  let (listener, url) = listen();
  let odd = OsStr::from_bytes(b"a\xFFb");
  let (child, host, head) = start(&listener, relay(&url).env("ODD", odd).env("ODT_WORKSPACE_ID", odd));
  assert!(head.contains("x-odt-workspace-id: a%EF%BF%BDb\r\n"));
  assert_ends_with_host(child, host);
}

import Foundation

/// Owns the WebSocket tasks of the network session. All state lives on the client queue.
final class NetworkSockets: @unchecked Sendable {
  typealias Emit = ([String: Any]) -> Void

  private struct Socket {
    let id: String
    let task: URLSessionWebSocketTask
    let emit: Emit
  }

  private let session: URLSession
  private let queue: DispatchQueue
  private var sockets: [Int: Socket] = [:]
  private var taskIds: [String: Int] = [:]

  init(session: URLSession, queue: DispatchQueue) {
    self.session = session
    self.queue = queue
  }

  func open(id: String, url: String, protocols: [String], headers: [String: String], emit: @escaping Emit) {
    guard let target = URL(string: url) else {
      emit(["id": id, "kind": "closed", "failed": true])
      return
    }
    var request = URLRequest(url: target)
    for (name, value) in headers {
      request.setValue(value, forHTTPHeaderField: name)
    }
    request.setValue(protocols.joined(separator: ", "), forHTTPHeaderField: "Sec-WebSocket-Protocol")
    let task = session.webSocketTask(with: request)
    // The host can send up to 32 MiB of reply content plus its channel envelope.
    task.maximumMessageSize = 64 * 1024 * 1024
    sockets[task.taskIdentifier] = Socket(id: id, task: task, emit: emit)
    taskIds[id] = task.taskIdentifier
    task.resume()
  }

  func send(id: String, bytes: Data) {
    guard let taskId = taskIds[id], let socket = sockets[taskId] else { return }
    socket.task.send(.data(bytes)) { [weak self] error in
      if error != nil {
        self?.queue.async { [weak self] in self?.complete(task: socket.task, failed: true) }
      }
    }
  }

  func close(id: String) {
    guard let taskId = taskIds[id], let socket = sockets[taskId] else { return }
    complete(task: socket.task, failed: false)
  }

  func opened(task: URLSessionWebSocketTask, protocolName: String?) {
    guard let socket = sockets[task.taskIdentifier] else { return }
    socket.emit(["id": socket.id, "kind": "open", "protocol": protocolName ?? ""])
    receive(task: task)
  }

  func complete(task: URLSessionWebSocketTask, failed: Bool) {
    guard let socket = sockets.removeValue(forKey: task.taskIdentifier) else { return }
    taskIds.removeValue(forKey: socket.id)
    task.cancel(with: .normalClosure, reason: nil)
    socket.emit(["id": socket.id, "kind": "closed", "failed": failed])
  }

  func invalidate() {
    sockets.removeAll()
    taskIds.removeAll()
  }

  private func receive(task: URLSessionWebSocketTask) {
    task.receive { [weak self] result in
      self?.queue.async { [weak self] in
        guard let self, let socket = sockets[task.taskIdentifier] else { return }
        switch result {
        case .success(let message):
          if case .data(let bytes) = message {
            socket.emit(["id": socket.id, "kind": "frame", "bytes": bytes])
          }
          receive(task: task)
        case .failure:
          complete(task: task, failed: true)
        }
      }
    }
  }
}

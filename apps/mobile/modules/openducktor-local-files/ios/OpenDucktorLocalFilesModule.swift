import ExpoModulesCore
import Foundation

public final class OpenDucktorLocalFilesModule: Module {
  private let photos = ODTPhotoPicker()
  private let files = FileManager.default
  private let queue = DispatchQueue(label: "OpenDucktor.LocalFiles", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("OpenDucktorLocalFiles")

    AsyncFunction("pickLibraryImages") { (multiple: Bool, promise: Promise) in
      guard let presenter = self.appContext?.utilities?.currentViewController() else {
        promise.reject("ERR_PHOTOS_PRESENTATION", "Photos could not open. Return to OpenDucktor and try again.")
        return
      }
      self.photos.present(from: presenter, multiple: multiple) { files, error in
        if let error {
          promise.reject(error)
        } else {
          promise.resolve(files ?? [])
        }
      }
    }.runOnQueue(.main)

    Function("draftUri") { (digest: String) in
      try self.draftFile(digest).absoluteString
    }

    AsyncFunction("saveDraft") { (digest: String, fromUri: String?, base64: String?) in
      let destination = try self.draftFile(digest)
      try self.files.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
      if let fromUri {
        try self.files.copyItem(at: self.readableFile(fromUri), to: destination)
      } else if let base64, let bytes = Data(base64Encoded: base64) {
        try bytes.write(to: destination, options: .withoutOverwriting)
      } else {
        throw LocalFileError.invalidBase64
      }
    }.runOnQueue(queue)

    AsyncFunction("removeDraft") { (digest: String) in
      let file = try self.draftFile(digest)
      if self.files.fileExists(atPath: file.path) { try self.files.removeItem(at: file) }
    }.runOnQueue(queue)

    Function("cacheUri") { (parts: [String]) in
      var url = try self.cacheDirectory()
      for part in parts {
        guard !part.isEmpty, part != ".", part != "..", !part.contains("/"), !part.contains("\0") else {
          throw LocalFileError.invalidName
        }
        url.appendPathComponent(part, isDirectory: false)
      }
      return url.absoluteString
    }

    Function("createDirectory") { (uri: String) in
      try self.files.createDirectory(at: self.cacheFile(uri), withIntermediateDirectories: true)
    }

    Function("createFile") { (uri: String) in
      try Data().write(to: self.cacheFile(uri), options: .withoutOverwriting)
    }

    Function("removeFile") { (uri: String) in try self.remove(uri, directory: false) }
    Function("removeDirectory") { (uri: String) in try self.remove(uri, directory: true) }

    Function("size") { (uri: String) -> Int in
      let url = try self.readableFile(uri)
      guard self.files.fileExists(atPath: url.path) else { return 0 }
      return try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    }

    AsyncFunction("readBytes") { (uri: String) in
      try Data(contentsOf: self.readableFile(uri))
    }.runOnQueue(queue)

    AsyncFunction("readText") { (uri: String) in
      try String(contentsOf: self.readableFile(uri), encoding: .utf8)
    }.runOnQueue(queue)

    AsyncFunction("readBase64") { (uri: String) in
      try Data(contentsOf: self.readableFile(uri)).base64EncodedString()
    }.runOnQueue(queue)

    AsyncFunction("writeBytes") { (uri: String, bytes: Data) in
      try bytes.write(to: self.cacheFile(uri))
    }.runOnQueue(queue)

    AsyncFunction("writeBase64") { (uri: String, base64: String, append: Bool) in
      guard let bytes = Data(base64Encoded: base64) else { throw LocalFileError.invalidBase64 }
      let url = try self.cacheFile(uri)
      if append && self.files.fileExists(atPath: url.path) {
        try self.append(bytes, to: url)
      } else {
        try bytes.write(to: url)
      }
    }.runOnQueue(queue)

    AsyncFunction("appendBytes") { (uri: String, bytes: Data) in
      try self.append(bytes, to: self.cacheFile(uri))
    }.runOnQueue(queue)
  }

  private func append(_ bytes: Data, to url: URL) throws {
    let handle = try FileHandle(forWritingTo: url)
    defer { handle.closeFile() }
    try handle.seekToEnd()
    try handle.write(contentsOf: bytes)
  }

  private func draftFile(_ digest: String) throws -> URL {
    guard digest.count == 64, digest.allSatisfy({ $0.isHexDigit }) else {
      throw LocalFileError.invalidName
    }
    let documents = try files.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
    let file = documents.appendingPathComponent("draft-attachments", isDirectory: true)
      .appendingPathComponent(digest)
    guard isInside(file, directory: documents) else { throw LocalFileError.outsideApp }
    return file
  }

  private func cacheDirectory() throws -> URL {
    try files.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
  }

  private func remove(_ uri: String, directory: Bool) throws {
    let url = try cacheFile(uri)
    var isDirectory: ObjCBool = false
    if files.fileExists(atPath: url.path, isDirectory: &isDirectory), isDirectory.boolValue == directory {
      try files.removeItem(at: url)
    }
  }

  private func cacheFile(_ uri: String) throws -> URL {
    let url = try localURL(uri)
    guard isInside(url, directory: try cacheDirectory()) else { throw LocalFileError.outsideApp }
    return url
  }

  private func readableFile(_ uri: String) throws -> URL {
    let url = try localURL(uri)
    let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    guard isInside(url, directory: home) || isInside(url, directory: Bundle.main.bundleURL) else {
      throw LocalFileError.outsideApp
    }
    return url
  }

  private func localURL(_ uri: String) throws -> URL {
    guard let url = URL(string: uri), url.isFileURL else { throw LocalFileError.invalidURL }
    let host = url.host ?? ""
    guard host.isEmpty || host == "localhost" else { throw LocalFileError.invalidURL }
    return url.standardizedFileURL.resolvingSymlinksInPath()
  }

  private func isInside(_ url: URL, directory: URL) -> Bool {
    let root = directory.standardizedFileURL.resolvingSymlinksInPath().path
    return url.path.hasPrefix(root + "/")
  }
}

private enum LocalFileError: LocalizedError {
  case invalidName
  case invalidURL
  case outsideApp
  case invalidBase64

  var errorDescription: String? {
    switch self {
    case .invalidName: "The file has an invalid name."
    case .invalidURL: "The device file has an invalid URL."
    case .outsideApp: "The file is outside the app's allowed folders. Pick the file again."
    case .invalidBase64: "The file data is not valid base64."
    }
  }
}

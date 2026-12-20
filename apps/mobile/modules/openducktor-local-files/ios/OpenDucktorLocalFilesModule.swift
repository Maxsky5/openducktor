import ExpoModulesCore
import Foundation

public final class OpenDucktorLocalFilesModule: Module {
  private let photos = ODTPhotoPicker()
  private let files = FileManager.default
  private let queue = DispatchQueue(label: "OpenDucktor.LocalFiles", qos: .userInitiated)
  // As the network module: no cookies, no cache, and no stored credentials.
  private let downloads: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.timeoutIntervalForRequest = 30
    // A large file can take a long time on a slow link.
    configuration.timeoutIntervalForResource = 365 * 24 * 60 * 60
    return URLSession(configuration: configuration)
  }()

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
        let handle = try FileHandle(forWritingTo: url)
        defer { handle.closeFile() }
        try handle.seekToEnd()
        try handle.write(contentsOf: bytes)
      } else {
        try bytes.write(to: url)
      }
    }.runOnQueue(queue)

    // Resolves with the HTTP status. Only a 2xx status writes the file.
    AsyncFunction("download") { (url: String, uri: String, promise: Promise) in
      let destination: URL
      do {
        destination = try self.cacheFile(uri)
      } catch {
        promise.reject(error)
        return
      }
      guard let source = URL(string: url), source.scheme == "http" || source.scheme == "https" else {
        promise.reject(LocalFileError.invalidDownloadURL)
        return
      }
      let files = self.files
      self.downloads.downloadTask(with: source) { location, response, error in
        if let error {
          promise.reject(error)
          return
        }
        guard let response = response as? HTTPURLResponse else {
          promise.reject(LocalFileError.noHTTPResponse)
          return
        }
        guard (200...299).contains(response.statusCode), let location else {
          promise.resolve(response.statusCode)
          return
        }
        // The system removes the temporary file when this handler returns.
        do {
          if files.fileExists(atPath: destination.path) {
            try files.removeItem(at: destination)
          }
          try files.moveItem(at: location, to: destination)
          promise.resolve(response.statusCode)
        } catch {
          promise.reject(error)
        }
      }.resume()
    }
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
  case invalidDownloadURL
  case noHTTPResponse

  var errorDescription: String? {
    switch self {
    case .invalidName: "The file has an invalid name."
    case .invalidURL: "The device file has an invalid URL."
    case .outsideApp: "The file is outside the app's allowed folders. Pick the file again."
    case .invalidBase64: "The file data is not valid base64."
    case .invalidDownloadURL: "The download URL is not an HTTP or HTTPS URL."
    case .noHTTPResponse: "The host sent no HTTP answer to the download."
    }
  }
}

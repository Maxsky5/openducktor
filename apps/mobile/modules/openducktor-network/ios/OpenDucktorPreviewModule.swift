import ExpoModulesCore
import Network
import WebKit

private var connections: [String: NWConnection] = [:]

public final class OpenDucktorPreviewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenDucktorPreview")
    View(PreviewView.self) {
      Events("onLocation", "onConnection", "onFailure")
      Prop("active") { (view: PreviewView, active: Bool) in view.setActive(active) }
      Prop("source") { (view: PreviewView, source: [String: String]) in
        if let address = source["url"] { view.load(address, loopback: source["loopback"]) }
      }
      Prop("command") { (view: PreviewView, command: [String: Any]) in
        view.navigate(command)
      }
    }

    AsyncFunction("read") { (id: String, count: Int, exact: Bool, promise: Promise) in
      guard let socket = connections[id] else { promise.resolve(); return }
      socket.receive(minimumIncompleteLength: exact ? count : 1, maximumLength: count) {
        data, _, _, error in
        if let data, error == nil, !data.isEmpty, !exact || data.count == count {
          promise.resolve(data)
        } else {
          promise.resolve()
        }
      }
    }.runOnQueue(.main)
    AsyncFunction("write") { (id: String, bytes: Data, promise: Promise) in
      guard let socket = connections[id] else { promise.reject(networkException(.canceled, "Preview closed.")); return }
      socket.send(content: bytes, completion: .contentProcessed { error in
        if let error { promise.reject(networkException(.network, error.localizedDescription)) }
        else { promise.resolve() }
      })
    }.runOnQueue(.main)
    Function("close") { (id: String) in
      DispatchQueue.main.async { connections.removeValue(forKey: id)?.cancel() }
    }
  }
}

final class PreviewView: ExpoView, WKNavigationDelegate {
  private let onConnection = EventDispatcher()
  private let onLocation = EventDispatcher()
  private let onFailure = EventDispatcher()
  private var page: WKWebView?
  private var listener: NWListener?
  private var active = Set<String>()
  private var lastCommand = 0
  private var visibleTab = true

  func setActive(_ active: Bool) {
    visibleTab = active
    page?.isHidden = !active
  }

  private var url: URL?
  private var usesAlias = false
  private let alias = "odtp.test"

  override func layoutSubviews() {
    super.layoutSubviews()
    page?.frame = bounds
  }

  func load(_ address: String, loopback: String?) {
    guard url == nil, let initial = URL(string: address) else { return }
    usesAlias = loopback?.isEmpty == false
    url = initial
    if window != nil { start() }
  }

  func navigate(_ command: [String: Any]) {
    guard let id = command["id"] as? Int, id > lastCommand else { return }
    lastCommand = id
    switch command["action"] as? String {
    case "back": page?.goBack()
    case "forward": page?.goForward()
    case "reload": page?.reload()
    case "stop":
      page?.stopLoading()
      if let page { location(page, loading: false) }
    case "address":
      guard let address = command["url"] as? String, var components = URLComponents(string: address) else { return fail() }
      if usesAlias { components.host = alias }
      guard let target = components.url else { return fail() }
      page?.load(URLRequest(url: target))
    default: break
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil {
      if url != nil && listener == nil { start() }
      return
    }
    page?.stopLoading()
    page?.removeFromSuperview()
    page = nil
    listener?.cancel()
    listener = nil
    for id in active { connections.removeValue(forKey: id)?.cancel() }
    active.removeAll()
  }

  private func fail() {
    onFailure(["message":"Cannot load the preview. Check the dev server and reload."])
  }

  private func start() {
    guard #available(iOS 17, *) else {
      onFailure(["message":"A local preview requires iOS 17. Open the page on the runner."])
      return
    }
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
    guard let server = try? NWListener(using: params) else { return fail() }
    listener = server
    server.stateUpdateHandler = { [weak self, weak server] state in
      guard let self, let server, listener === server else { return }
      switch state {
      case .ready: if let port = server.port { open(port) }
      case .failed: fail()
      default: break
      }
    }
    server.newConnectionHandler = { [weak self, weak server] socket in
      guard let self, let server, listener === server else { socket.cancel(); return }
      active = active.filter { connections[$0] != nil }
      guard active.count < 64 else { socket.cancel(); return }
      let id = UUID().uuidString
      active.insert(id)
      connections[id] = socket
      socket.start(queue: .main)
      onConnection(["id":id])
    }
    server.start(queue: .main)
  }

  // Physical iPhones bypass proxies for loopback. Use a reserved name and
  // block direct loopback subresources before the page starts.
  @available(iOS 17, *)
  private func open(_ port: NWEndpoint.Port) {
    guard let url, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return fail() }
    if usesAlias { components.host = alias }
    guard let target = components.url else { return fail() }
    let store = WKWebsiteDataStore.nonPersistent()
    var proxy = ProxyConfiguration(socksv5Proxy: .hostPort(host: "127.0.0.1", port: port))
    proxy.matchDomains = [alias]
    proxy.allowFailover = false
    store.proxyConfigurations = [proxy]
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = store
    let blocked = ["localhost[.]?", ".*[.]localhost[.]?", "127[.][0-9.]+", "0[.]0[.]0[.]0", #"\[::1?\]"#]
    let rule = blocked.map { host in
      ["trigger":["url-filter":"^[a-z]+://([^/]*@)?"+host+"[:/]"], "action":["type":"block"]]
    }
    guard let encoded = try? JSONSerialization.data(withJSONObject:rule) else { return fail() }
    let rules = WKContentRuleListStore(url: FileManager.default.temporaryDirectory)!
    let id = UUID().uuidString
    rules.compileContentRuleList(forIdentifier:id, encodedContentRuleList:String(decoding:encoded,as:UTF8.self)) {
      [weak self, weak server = listener] list, _ in
      defer { rules.removeContentRuleList(forIdentifier:id) { _ in } }
      guard let self, let server, listener === server else { return }
      guard let list else { return fail() }
      configuration.userContentController.add(list)
      let view = WKWebView(frame:bounds,configuration:configuration)
      page = view
      view.isHidden = !visibleTab
      view.navigationDelegate = self
      view.allowsBackForwardNavigationGestures = true
      addSubview(view)
      view.load(URLRequest(url:target))
    }
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url, ["http","https"].contains(url.scheme) else {
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    location(webView, loading: true)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    location(webView, loading: false)
  }

  private func location(_ webView: WKWebView, loading: Bool) {
    guard let current = webView.url, var components = URLComponents(url:current, resolvingAgainstBaseURL:false) else { return }
    if usesAlias && components.host == alias { components.host = url?.host }
    let shown = components.string
    onLocation(["url":shown ?? "", "title":webView.title ?? "", "back":webView.canGoBack, "forward":webView.canGoForward, "loading":loading] as [String:Any])
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { fail() }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if (error as NSError).code != NSURLErrorCancelled { fail() }
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail() }
}

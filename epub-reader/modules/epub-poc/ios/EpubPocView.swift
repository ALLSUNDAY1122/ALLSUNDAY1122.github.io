import ExpoModulesCore
import UIKit
import WebKit

// EpubPocView — PoC only, NOT production reader code.
// UNCOMPILED: written conservatively against the documented Expo Modules
// API (ExpoView / EventDispatcher) and WebKit APIs for Expo SDK 52.
// First compile happens in the simulator CI workflow draft; see
// poc/NATIVE-DESIGN.md for the route design and unverified points.
//
// Route under test (base64-free):
//   epubpoc://app/poc/<file>  -> <App>.app/poc/<file>  (bundled assets)
//   epubpoc://book/<name>     -> Documents/poc-books/<name>
// Everything else is rejected (404), and main/sub-frame navigation to
// any scheme other than epubpoc/blob/about is cancelled. CSP lives in
// the harness HTML, not here; no user scripts are injected.

// MARK: - Paths

enum EpubPocPaths {
  static var documentsDirectory: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
  }

  /// Only files under here may be served as epubpoc://book/<name>.
  static var pocBooksDirectory: URL {
    documentsDirectory.appendingPathComponent("poc-books", isDirectory: true)
  }

  /// Only files under here may be served as epubpoc://app/poc/<file>.
  /// In the PoC the workflow copies poc/ into the built .app; a
  /// production build would include it as a bundle resource instead.
  static var bundlePocDirectory: URL {
    let base = Bundle.main.resourceURL ?? Bundle.main.bundleURL
    return base.appendingPathComponent("poc", isDirectory: true)
  }

  /// Resolve `components` inside `base`, rejecting traversal and
  /// symlink escapes. Returns nil for anything outside `base`.
  static func resolveWithin(base: URL, components: [String]) -> URL? {
    var candidate = base
    for component in components {
      candidate.appendPathComponent(component)
    }
    let resolvedBase = base.standardizedFileURL.resolvingSymlinksInPath()
    let resolved = candidate.standardizedFileURL.resolvingSymlinksInPath()
    guard resolved.path.hasPrefix(resolvedBase.path + "/") else { return nil }
    return resolved
  }

  static func isWithin(_ url: URL, base: URL) -> Bool {
    let resolvedBase = base.standardizedFileURL.resolvingSymlinksInPath()
    let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
    return resolved.path.hasPrefix(resolvedBase.path + "/")
  }
}

// MARK: - Script message proxy (avoids WKUserContentController retain cycle)

final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
  var onMessage: ((Any) -> Void)?

  func userContentController(
    _ userContentController: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    onMessage?(message.body)
  }
}

// MARK: - Scheme handler

final class EpubPocSchemeHandler: NSObject, WKURLSchemeHandler {
  var onEvent: (([String: Any]) -> Void)?

  private var stoppedTasks = Set<ObjectIdentifier>()
  private let chunkSize = 256 * 1024

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    serve(urlSchemeTask)
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    stoppedTasks.insert(ObjectIdentifier(urlSchemeTask as AnyObject))
  }

  private func isStopped(_ task: WKURLSchemeTask) -> Bool {
    stoppedTasks.contains(ObjectIdentifier(task as AnyObject))
  }

  // NOTE (PoC limitation): serving is synchronous and chunked on the
  // thread WebKit calls start() on. WKURLSchemeTask callbacks are not
  // documented as thread-safe, so this avoids guessing; a large book
  // will occupy that thread while streaming. Moving reads to a
  // background queue is a production decision to verify separately.
  private func serve(_ task: WKURLSchemeTask) {
    defer { stoppedTasks.remove(ObjectIdentifier(task as AnyObject)) }

    guard let url = task.request.url,
      url.scheme?.lowercased() == "epubpoc"
    else {
      reject(task, status: 404, reason: "bad-scheme", includeBody: true)
      return
    }

    let method = (task.request.httpMethod ?? "GET").uppercased()
    if method == "OPTIONS" {
      respondPreflight(task, url: url)
      return
    }
    guard method == "GET" || method == "HEAD" else {
      reject(task, status: 405, reason: "method-not-allowed", includeBody: true)
      return
    }
    let includeBody = method == "GET"

    // Percent-decode each component separately so an encoded slash
    // (%2F) shows up inside a component and can be rejected, instead
    // of silently becoming a path separator.
    let rawComponents = url.pathComponents.filter { $0 != "/" }
    var components: [String] = []
    for raw in rawComponents {
      guard let decoded = raw.removingPercentEncoding,
        !decoded.isEmpty, decoded != ".", decoded != "..",
        !decoded.contains("/"), !decoded.contains("\\"),
        !decoded.contains("\0")
      else {
        reject(task, status: 404, reason: "bad-path-component", includeBody: includeBody)
        return
      }
      components.append(decoded)
    }

    let fileURL: URL?
    switch url.host?.lowercased() {
    case "app":
      // Only the bundled poc/ assets; nothing else in the .app.
      guard components.first == "poc", components.count >= 2 else {
        reject(task, status: 404, reason: "app-path-not-allowed", includeBody: includeBody)
        return
      }
      fileURL = EpubPocPaths.resolveWithin(
        base: EpubPocPaths.bundlePocDirectory,
        components: Array(components.dropFirst()))
    case "book":
      guard !components.isEmpty else {
        reject(task, status: 404, reason: "book-path-empty", includeBody: includeBody)
        return
      }
      fileURL = EpubPocPaths.resolveWithin(
        base: EpubPocPaths.pocBooksDirectory, components: components)
    default:
      reject(task, status: 404, reason: "host-not-allowed", includeBody: includeBody)
      return
    }

    guard let fileURL else {
      reject(task, status: 404, reason: "path-traversal", includeBody: includeBody)
      return
    }

    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDirectory),
      !isDirectory.boolValue,
      let attributes = try? FileManager.default.attributesOfItem(atPath: fileURL.path),
      let fileSize = (attributes[.size] as? NSNumber)?.int64Value
    else {
      reject(task, status: 404, reason: "not-found", includeBody: includeBody)
      return
    }

    // Single-range support (zip readers may probe with Range). A
    // multi-range or unparseable Range header falls back to a full
    // 200 response, which HTTP permits.
    var status = 200
    var offset: Int64 = 0
    var length = fileSize
    if let rangeHeader = task.request.value(forHTTPHeaderField: "Range"),
      let range = parseSingleRange(rangeHeader, fileSize: fileSize)
    {
      status = 206
      offset = range.offset
      length = range.length
    }

    var headers: [String: String] = [
      "Content-Type": mimeType(forPathExtension: fileURL.pathExtension),
      "Content-Length": String(length),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      // epubpoc://app -> epubpoc://book is cross-origin (different
      // host). Whether WebKit enforces CORS for custom schemes, and
      // what Origin it sends, is a PoC verification item; "*" gives
      // the route its best chance. Tighten before any production use.
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
    ]
    if status == 206 {
      headers["Content-Range"] = "bytes \(offset)-\(offset + length - 1)/\(fileSize)"
    }

    guard
      let response = HTTPURLResponse(
        url: url, statusCode: status, httpVersion: "HTTP/1.1",
        headerFields: headers)
    else {
      if !isStopped(task) {
        task.didFailWithError(
          NSError(domain: "EpubPoc", code: 1,
            userInfo: [NSLocalizedDescriptionKey: "could not build response"]))
      }
      return
    }
    task.didReceive(response)

    guard includeBody, length > 0 else {
      if !isStopped(task) { task.didFinish() }
      return
    }

    do {
      let handle = try FileHandle(forReadingFrom: fileURL)
      defer { try? handle.close() }
      if offset > 0 {
        try handle.seek(toOffset: UInt64(offset))
      }
      var remaining = length
      while remaining > 0 {
        if isStopped(task) { return }
        let toRead = Int(min(Int64(chunkSize), remaining))
        let data = try autoreleasepool { try handle.read(upToCount: toRead) } ?? Data()
        if data.isEmpty { break }
        if isStopped(task) { return }
        task.didReceive(data)
        remaining -= Int64(data.count)
      }
      if !isStopped(task) { task.didFinish() }
    } catch {
      if !isStopped(task) { task.didFailWithError(error) }
    }
  }

  private func parseSingleRange(
    _ header: String, fileSize: Int64
  ) -> (offset: Int64, length: Int64)? {
    let trimmed = header.trimmingCharacters(in: .whitespaces)
    guard trimmed.hasPrefix("bytes=") else { return nil }
    let spec = String(trimmed.dropFirst("bytes=".count))
    guard !spec.contains(",") else { return nil }  // multi-range: serve full body
    let parts = spec.split(separator: "-", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return nil }
    let startText = String(parts[0]).trimmingCharacters(in: .whitespaces)
    let endText = String(parts[1]).trimmingCharacters(in: .whitespaces)
    if startText.isEmpty {
      // Suffix range: last N bytes.
      guard let suffix = Int64(endText), suffix > 0, fileSize > 0 else { return nil }
      let length = min(suffix, fileSize)
      return (offset: fileSize - length, length: length)
    }
    guard let start = Int64(startText), start >= 0, start < fileSize else { return nil }
    var end = fileSize - 1
    if !endText.isEmpty {
      guard let parsedEnd = Int64(endText), parsedEnd >= start else { return nil }
      end = min(parsedEnd, fileSize - 1)
    }
    return (offset: start, length: end - start + 1)
  }

  private func respondPreflight(_ task: WKURLSchemeTask, url: URL) {
    let requestedHeaders =
      task.request.value(forHTTPHeaderField: "Access-Control-Request-Headers")
      ?? "Range, Content-Type"
    let headers: [String: String] = [
      "Content-Length": "0",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": requestedHeaders,
      "Access-Control-Max-Age": "86400",
    ]
    if let response = HTTPURLResponse(
      url: url, statusCode: 204, httpVersion: "HTTP/1.1", headerFields: headers),
      !isStopped(task)
    {
      task.didReceive(response)
      task.didFinish()
    }
  }

  private func reject(
    _ task: WKURLSchemeTask, status: Int, reason: String, includeBody: Bool
  ) {
    onEvent?([
      "type": "scheme-rejected",
      "url": task.request.url?.absoluteString ?? "",
      "status": status,
      "reason": reason,
    ])
    guard let url = task.request.url, !isStopped(task) else { return }
    let body = Data("not found\n".utf8)
    let headers: [String: String] = [
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(includeBody ? body.count : 0),
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    ]
    guard
      let response = HTTPURLResponse(
        url: url, statusCode: status, httpVersion: "HTTP/1.1",
        headerFields: headers)
    else { return }
    task.didReceive(response)
    if includeBody, !isStopped(task) { task.didReceive(body) }
    if !isStopped(task) { task.didFinish() }
  }

  private func mimeType(forPathExtension ext: String) -> String {
    switch ext.lowercased() {
    case "html", "htm": return "text/html; charset=utf-8"
    case "xhtml": return "application/xhtml+xml; charset=utf-8"
    case "js", "mjs": return "text/javascript; charset=utf-8"
    case "css": return "text/css; charset=utf-8"
    case "json", "map": return "application/json; charset=utf-8"
    case "epub": return "application/epub+zip"
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "gif": return "image/gif"
    case "svg": return "image/svg+xml"
    case "webp": return "image/webp"
    case "woff": return "font/woff"
    case "woff2": return "font/woff2"
    case "ttf": return "font/ttf"
    case "otf": return "font/otf"
    case "wasm": return "application/wasm"
    case "txt": return "text/plain; charset=utf-8"
    case "xml", "opf", "ncx": return "application/xml; charset=utf-8"
    default: return "application/octet-stream"
    }
  }
}

// MARK: - View

public class EpubPocView: ExpoView, WKNavigationDelegate {
  let onPocEvent = EventDispatcher()

  var bookPath: String? {
    didSet { if bookPath != oldValue { scheduleLoad() } }
  }
  var harnessPath: String? {
    didSet { if harnessPath != oldValue { scheduleLoad() } }
  }

  private let webView: WKWebView
  private let schemeHandler: EpubPocSchemeHandler
  private let scriptProxy: WeakScriptMessageHandler
  private var loadScheduled = false
  private var lastLoadedURLString: String?

  required init(appContext: AppContext? = nil) {
    let handler = EpubPocSchemeHandler()
    let proxy = WeakScriptMessageHandler()
    let configuration = WKWebViewConfiguration()
    // The scheme handler must be registered on the configuration
    // before the WKWebView is created; it cannot be added afterwards.
    configuration.setURLSchemeHandler(handler, forURLScheme: "epubpoc")
    configuration.defaultWebpagePreferences.allowsContentJavaScript = true
    // Harness posts its summary to window.webkit.messageHandlers.poc.
    // "epubPoc" is registered as an alias for the same handler.
    configuration.userContentController.add(proxy, name: "poc")
    configuration.userContentController.add(proxy, name: "epubPoc")
    let webView = WKWebView(frame: .zero, configuration: configuration)

    self.schemeHandler = handler
    self.scriptProxy = proxy
    self.webView = webView
    super.init(appContext: appContext)

    handler.onEvent = { [weak self] payload in self?.emit(payload) }
    proxy.onMessage = { [weak self] body in self?.handleScriptMessage(body) }
    webView.navigationDelegate = self
    webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(webView)
    scheduleLoad()
  }

  deinit {
    webView.stopLoading()
    webView.configuration.userContentController
      .removeScriptMessageHandler(forName: "poc")
    webView.configuration.userContentController
      .removeScriptMessageHandler(forName: "epubPoc")
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    webView.frame = bounds
  }

  // MARK: Loading

  private func scheduleLoad() {
    if loadScheduled { return }
    loadScheduled = true
    // Coalesce prop updates arriving in the same runloop turn.
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.loadScheduled = false
      self.loadIfNeeded()
    }
  }

  private func loadIfNeeded() {
    guard let url = harnessURL() else { return }
    if url.absoluteString == lastLoadedURLString { return }
    lastLoadedURLString = url.absoluteString
    emit(["type": "load-started", "url": url.absoluteString])
    webView.load(URLRequest(url: url))
  }

  /// Build epubpoc://app/poc/harness.html[?book=<name>&bookUrl=...].
  /// Returns nil (after emitting an error event) for anything that is
  /// not an app-host path or a book inside Documents/poc-books/.
  private func harnessURL() -> URL? {
    var path = (harnessPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if path.isEmpty { path = "poc/harness.html" }
    if path.hasPrefix("epubpoc://app/") {
      path = String(path.dropFirst("epubpoc://app/".count))
    } else if path.contains("://") {
      emit(["type": "error", "reason": "harness-scheme-not-allowed", "value": path])
      return nil
    }
    while path.hasPrefix("/") { path = String(path.dropFirst()) }
    if !path.hasPrefix("poc/") { path = "poc/" + path }
    let components = path.split(separator: "/").map(String.init)
    guard components.count >= 2,
      components.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("\\") })
    else {
      emit(["type": "error", "reason": "harness-path-not-allowed", "value": path])
      return nil
    }

    var queryItems: [URLQueryItem] = []
    switch validatedBookName() {
    case .none:
      break
    case .invalid:
      return nil  // error event already emitted; fail closed
    case .name(let name):
      queryItems.append(URLQueryItem(name: "book", value: name))
      var bookComponents = URLComponents()
      bookComponents.scheme = "epubpoc"
      bookComponents.host = "book"
      bookComponents.path = "/" + name
      if let bookURL = bookComponents.url {
        queryItems.append(URLQueryItem(name: "bookUrl", value: bookURL.absoluteString))
      }
    }

    var components2 = URLComponents()
    components2.scheme = "epubpoc"
    components2.host = "app"
    components2.path = "/" + components.joined(separator: "/")
    if !queryItems.isEmpty { components2.queryItems = queryItems }
    guard let url = components2.url else {
      emit(["type": "error", "reason": "harness-url-build-failed", "value": path])
      return nil
    }
    return url
  }

  private enum BookNameResult {
    case none
    case invalid
    case name(String)
  }

  private func validatedBookName() -> BookNameResult {
    let raw = (bookPath ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.isEmpty { return .none }
    if raw.contains("/") {
      // Absolute (or relative) path: only inside Documents/poc-books/.
      let url = URL(fileURLWithPath: raw)
      guard EpubPocPaths.isWithin(url, base: EpubPocPaths.pocBooksDirectory) else {
        emit(["type": "error", "reason": "book-path-outside-poc-books", "value": raw])
        return .invalid
      }
      return .name(url.lastPathComponent)
    }
    guard raw != ".", raw != "..", !raw.contains("\\"), !raw.contains("\0") else {
      emit(["type": "error", "reason": "book-name-not-allowed", "value": raw])
      return .invalid
    }
    return .name(raw)
  }

  // MARK: Events / result file

  private func emit(_ payload: [String: Any]) {
    onPocEvent(payload)
    // Mirror native-originated events to a JSONL file so CI can assert
    // on them without a JS bridge round-trip.
    let loggedTypes: Set<String> = [
      "load-started", "load-finished", "load-failed",
      "navigation-blocked", "scheme-rejected", "error",
      "web-content-terminated",
    ]
    if let type = payload["type"] as? String, loggedTypes.contains(type) {
      appendNativeEventLog(payload)
    }
  }

  private func appendNativeEventLog(_ payload: [String: Any]) {
    var entry = payload
    entry["ts"] = ISO8601DateFormatter().string(from: Date())
    guard JSONSerialization.isValidJSONObject(entry),
      let data = try? JSONSerialization.data(withJSONObject: entry),
      var line = String(data: data, encoding: .utf8)
    else { return }
    line += "\n"
    let fileURL = EpubPocPaths.documentsDirectory
      .appendingPathComponent("poc-native-events.jsonl")
    if let handle = try? FileHandle(forWritingTo: fileURL) {
      defer { try? handle.close() }
      _ = try? handle.seekToEnd()
      try? handle.write(contentsOf: Data(line.utf8))
    } else {
      try? Data(line.utf8).write(to: fileURL, options: [.atomic])
    }
  }

  private func handleScriptMessage(_ body: Any) {
    var dict: [String: Any]?
    if let text = body as? String,
      let data = text.data(using: .utf8),
      let parsed = try? JSONSerialization.jsonObject(with: data),
      let parsedDict = parsed as? [String: Any]
    {
      dict = parsedDict
    } else if let bodyDict = body as? [String: Any] {
      dict = bodyDict
    }

    guard let dict else {
      emit(["type": "poc-message", "body": String(describing: body)])
      return
    }

    // Harness summary: { pass, elapsedMs, results: [{name, pass, detail}] }
    if dict["results"] is [Any] || (dict["type"] as? String) == "result" {
      let written = writeResultFile(dict)
      var payload = dict
      payload["type"] = "poc-result"
      payload["resultFileWritten"] = written
      emit(payload)
    } else {
      emit(["type": "poc-message", "payload": dict])
    }
  }

  private func writeResultFile(_ dict: [String: Any]) -> Bool {
    guard JSONSerialization.isValidJSONObject(dict),
      let data = try? JSONSerialization.data(
        withJSONObject: dict, options: [.prettyPrinted, .sortedKeys])
    else { return false }
    let fileURL = EpubPocPaths.documentsDirectory
      .appendingPathComponent("poc-result.json")
    do {
      try data.write(to: fileURL, options: [.atomic])
      return true
    } catch {
      return false
    }
  }

  // MARK: WKNavigationDelegate — external navigation blockade

  private func isAllowedNavigationScheme(_ url: URL?) -> Bool {
    switch url?.scheme?.lowercased() {
    case "epubpoc", "blob", "about":
      return true
    default:
      return false
    }
  }

  public func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let url = navigationAction.request.url
    if isAllowedNavigationScheme(url) {
      decisionHandler(.allow)
    } else {
      emit([
        "type": "navigation-blocked",
        "url": url?.absoluteString ?? "",
        "isMainFrame": navigationAction.targetFrame?.isMainFrame ?? false,
      ])
      decisionHandler(.cancel)
    }
  }

  public func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    let url = navigationResponse.response.url
    if url == nil || isAllowedNavigationScheme(url) {
      decisionHandler(.allow)
    } else {
      emit([
        "type": "navigation-blocked",
        "url": url?.absoluteString ?? "",
        "isMainFrame": navigationResponse.isForMainFrame,
      ])
      decisionHandler(.cancel)
    }
  }

  public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    emit(["type": "load-finished", "url": webView.url?.absoluteString ?? ""])
  }

  public func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error
  ) {
    emit([
      "type": "load-failed",
      "url": webView.url?.absoluteString ?? "",
      "error": error.localizedDescription,
    ])
  }

  public func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    emit([
      "type": "load-failed",
      "url": webView.url?.absoluteString ?? "",
      "error": error.localizedDescription,
    ])
  }

  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    emit(["type": "web-content-terminated", "url": webView.url?.absoluteString ?? ""])
  }
}

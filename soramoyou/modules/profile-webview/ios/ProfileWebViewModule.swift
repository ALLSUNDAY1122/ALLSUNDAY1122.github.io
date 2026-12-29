import ExpoModulesCore
import WebKit

// Profile-separated web view for the privacy browser.
// Each profileId maps to its own WKWebsiteDataStore (iOS 17+),
// so cookies / local storage / login state never mix between
// services, and never touch Safari's data store.
class ProfileWebView: ExpoView {
  private var webView: WKWebView?
  private var currentProfileId: String?
  private var pendingUrl: String?

  func setProfileId(_ profileId: String) {
    if profileId == currentProfileId { return }
    currentProfileId = profileId
    webView?.removeFromSuperview()
    let config = WKWebViewConfiguration()
    if #available(iOS 17.0, *), let uuid = UUID(uuidString: profileId) {
      config.websiteDataStore = WKWebsiteDataStore(forIdentifier: uuid)
    } else {
      // Fallback: non-persistent store (login will not persist).
      config.websiteDataStore = .nonPersistent()
    }
    config.allowsInlineMediaPlayback = true
    let wv = WKWebView(frame: bounds, configuration: config)
    wv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    wv.allowsBackForwardNavigationGestures = true
    addSubview(wv)
    webView = wv
    if let url = pendingUrl { load(url) }
  }

  func setUrl(_ url: String) {
    pendingUrl = url
    if webView != nil { load(url) }
  }

  private func load(_ urlString: String) {
    guard let url = URL(string: urlString) else { return }
    webView?.load(URLRequest(url: url))
  }
}

public class ProfileWebViewModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ProfileWebView")
    View(ProfileWebView.self) {
      Prop("profileId") { (view: ProfileWebView, profileId: String) in
        view.setProfileId(profileId)
      }
      Prop("url") { (view: ProfileWebView, url: String) in
        view.setUrl(url)
      }
    }
  }
}

import ExpoModulesCore

// EpubPoc — PoC only, NOT production reader code.
// UNCOMPILED: written conservatively against the documented Expo Modules
// API (Module / Name / View / Prop / Events) for Expo SDK 52
// (expo-modules-core ~2.0). First compile happens in the simulator CI
// workflow draft (poc/workflow-epub-poc-simulator.yml.draft); treat any
// signature drift there as a PoC finding, not a surprise.
//
// The view wraps a WKWebView with a WKURLSchemeHandler for "epubpoc"
// because react-native-webview cannot register custom scheme handlers.
// See poc/NATIVE-DESIGN.md for the route design and unverified points.
public class EpubPocModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EpubPoc")

    View(EpubPocView.self) {
      Events("onPocEvent")

      // Bare file name ("vertical.epub") or absolute path inside
      // Documents/poc-books/. Only the file name reaches the harness
      // (as query parameters); book bytes never cross the JS bridge.
      Prop("bookPath") { (view: EpubPocView, value: String?) in
        view.bookPath = value
      }

      // Path under epubpoc://app/, default "poc/harness.html".
      Prop("harnessPath") { (view: EpubPocView, value: String?) in
        view.harnessPath = value
      }
    }
  }
}

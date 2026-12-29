// EpubPoc — PoC native view (Expo local module, iOS only).
//
// Wraps a WKWebView whose WKWebViewConfiguration registers a
// WKURLSchemeHandler for the custom scheme "epubpoc":
//   epubpoc://app/poc/<file>   -> <App>.app/poc/<file>   (bundled PoC assets)
//   epubpoc://book/<name>      -> Documents/poc-books/<name>
// This is the base64-free route for handing an EPUB file to foliate-js
// inside the WebView. react-native-webview cannot register a custom
// scheme handler, hence this native view. See poc/NATIVE-DESIGN.md.
//
// Props:
//   bookPath    string?  Bare file name ("vertical.epub") or an absolute
//                        path inside Documents/poc-books/. Only the file
//                        name is passed to the harness, as the "book" and
//                        "bookUrl" query parameters. The book bytes never
//                        cross the JS bridge and are never base64-encoded.
//   harnessPath string?  Path under epubpoc://app/, default
//                        "poc/harness.html". A full epubpoc://app/... URL
//                        is also accepted. Other schemes are rejected.
// Events:
//   onPocEvent  { nativeEvent: { type: string, ... } }
//     type: "load-started" | "load-finished" | "load-failed" |
//           "navigation-blocked" | "scheme-rejected" | "poc-result" |
//           "poc-message" | "error" | "web-content-terminated"
//     "poc-result" carries the harness summary { pass, elapsedMs,
//     results: [{ name, pass, detail }] }; the native side also writes
//     it to Documents/poc-result.json for CI collection.
//
// Placement: copy this folder to epub-reader/modules/epub-poc/ so Expo
// autolinking discovers it next to modules/epub-dict/.
const { requireNativeViewManager } = require('expo-modules-core');

if (typeof requireNativeViewManager !== 'function') {
  throw new Error(
    'EpubPoc: expo-modules-core requireNativeViewManager is unavailable ' +
      '(Expo SDK 52 / expo-modules-core ~2.0 expected).'
  );
}

const EpubPocView = requireNativeViewManager('EpubPoc');

module.exports = EpubPocView;
module.exports.default = EpubPocView;
module.exports.POC_SCHEME = 'epubpoc';
module.exports.POC_DEFAULT_HARNESS_PATH = 'poc/harness.html';

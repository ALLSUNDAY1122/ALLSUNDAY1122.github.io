# EpubPoc (Expo local module, iOS, PoC only)

WKWebView wrapped as an Expo native view, with a `WKURLSchemeHandler`
for `epubpoc://` so an EPUB file reaches foliate-js without base64:

- `epubpoc://app/poc/<file>` → `<App>.app/poc/<file>` (bundled assets)
- `epubpoc://book/<name>` → `Documents/poc-books/<name>`
- everything else: 404; navigation outside `epubpoc`/`blob`/`about`
  is cancelled and reported via `onPocEvent`.

Place at `epub-reader/modules/epub-poc/` (next to `modules/epub-dict/`).
Props: `bookPath`, `harnessPath`. Event: `onPocEvent`.
Harness result is posted to `window.webkit.messageHandlers.poc` and
written by the native side to `Documents/poc-result.json`.

Swift is **uncompiled**; first build is the simulator CI draft.
Design, stop conditions and unverified points: `poc/NATIVE-DESIGN.md`.

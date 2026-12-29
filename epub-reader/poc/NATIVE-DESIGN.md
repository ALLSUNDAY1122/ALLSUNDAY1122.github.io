# EPUB PoC ネイティブ経路設計（NATIVE-DESIGN）

- 対象: readest/foliate-js（MIT、固定SHA `6170e9c19a7ae3d7bc76473d71e1df575eaf74a2`）を
  既存Expo/RNアプリ（epub-reader、Expo SDK 52）のWebViewで使うPoC。
- 本書の担当範囲: 本をbase64なしでWebViewへ渡すネイティブ経路の実証設計。
  本実装ではない。旧経路（App.js等）とkindle-autopageには触れない。pushしない。
  Readest本体（AGPL）コードはコピーしない。
- 状態: **Swift未コンパイル**。既知のExpo Modules API（Module / Name / View /
  Prop / Events / EventDispatcher）とWebKit APIに沿って保守的に書いた。
  最初のコンパイルはシミュレーターCI（workflow draft）で行う。

## 1. 経路設計

`react-native-webview` は `WKURLSchemeHandler` を登録できないため、
Expo Modules APIのネイティブViewで `WKWebView` を包む。

```
RN (App統合, EXPO_PUBLIC_EPUB_POC=1 のときだけPoC画面)
  └─ <EpubPocView bookPath="vertical.epub" harnessPath="poc/harness.html"
                  onPocEvent={...} />
       └─ EpubPocView (ExpoView)
            ├─ WKWebViewConfiguration
            │    ├─ setURLSchemeHandler(EpubPocSchemeHandler, "epubpoc")
            │    │    ※ WKWebView生成前に登録必須（後付け不可）
            │    └─ userContentController: messageHandlers.poc
            │         （別名 epubPoc も同じハンドラに登録）
            └─ WKNavigationDelegate（外部ナビゲーション遮断）

WebView内
  epubpoc://app/poc/harness.html?book=vertical.epub&bookUrl=epubpoc%3A%2F%2Fbook%2Fvertical.epub
    ├─ <script src="epubpoc://app/poc/sanitize.js">
    ├─ import "epubpoc://app/poc/foliate-bundle.js"  (CIでesbuild単一バンドル化)
    └─ foliate-view.open("epubpoc://book/vertical.epub")
         └─ foliate-js/zip.js が fetch（必要ならRange）で取得
              └─ EpubPocSchemeHandler が Documents/poc-books/vertical.epub を
                 256KBチャンクで didReceive 配信
```

### URL空間の許可範囲（これ以外は全て404）

| URL | 実ファイル | 条件 |
|---|---|---|
| `epubpoc://app/poc/<file>` | `<App>.app/poc/<file>` | `poc/` 配下のみ。.app内の他ファイルは配信しない |
| `epubpoc://book/<name>` | `Documents/poc-books/<name>` | `poc-books/` 配下のみ（サブディレクトリ可） |
| その他のhost / パス | — | 404（`scheme-rejected` イベント＋native eventsログ） |

- パストラバーサル拒否: パス成分ごとにpercent-decodeし、空・`.`・`..`・
  `/`・`\`・NULを含む成分を拒否（`%2F`・`%2e%2e` 等の符号化回避を含む）。
  さらに `standardizedFileURL.resolvingSymlinksInPath()` 後の実パスが
  許可ベース配下であることを確認し、シンボリックリンク経由の脱出も拒否。
- メソッド: `GET` / `HEAD` / `OPTIONS`（CORSプリフライト応答）のみ。他は405。
- レスポンス: MIME判定（html/js/css/json/epub/png/woff2/wasm等）、
  `Content-Length`、`Accept-Ranges: bytes`、単一Rangeに `206`＋`Content-Range`、
  `Cache-Control: no-store`、`Access-Control-Allow-Origin: *`（理由は§5）。
  複数Range・不正Rangeは全体200にフォールバック（HTTP上許容）。
- チャンク配信: `FileHandle` から256KBずつ `didReceive(data)`。
  `stop` されたタスクへは送らない（停止集合で確認）。
  ※PoC制約: `start` を呼ばれたスレッドで同期配信する。`WKURLSchemeTask`
  コールバックのスレッド安全性が明記されていないため推測で並行化しない。
  大容量本ではそのスレッドを占有する。本実装では要再検証（§6）。

### ナビゲーション遮断（防御層）

- `WKNavigationDelegate.decidePolicyFor`（action/response両方）で
  `epubpoc` / `blob` / `about` 以外のスキームへの遷移を `cancel` し、
  `navigation-blocked` イベントを通知（foliate-jsの章iframeは `blob:`、
  srcdoc等は `about:` を使う想定）。
- CSPはハーネスHTML側（`poc/harness.html` のmeta:
  `default-src 'none'; script-src epubpoc:; connect-src epubpoc: blob:;
  frame-src blob:; ...`）。ネイティブ側はユーザースクリプトを注入しない。
- 章XHTMLのサニタイズ（`poc/sanitize.js`、transformTarget経由）はハーネス側の
  防御層2。ネイティブ層は「外部へ出さない・許可外を読ませない」担当。

### Props / Events / ファイル契約

| 契約 | 内容 |
|---|---|
| Prop `bookPath` | 裸のファイル名（`vertical.epub`）または `Documents/poc-books/` 配下の絶対パス。範囲外パスはエラーイベントを出して読み込まない（fail closed）。ハーネスへはファイル名だけを `?book=` と `?bookUrl=epubpoc://book/<name>` で渡す |
| Prop `harnessPath` | `epubpoc://app/` 配下のパス。既定 `poc/harness.html`。フルURL形式 `epubpoc://app/...` も可。他スキームは拒否 |
| Event `onPocEvent` | `{type, ...}`。type: `load-started` / `load-finished` / `load-failed` / `navigation-blocked` / `scheme-rejected` / `poc-result` / `poc-message` / `error` / `web-content-terminated` |
| `messageHandlers.poc` | ハーネスが結果JSON文字列 `{pass, elapsedMs, results:[{name,pass,detail}]}` をpost。ネイティブが `Documents/poc-result.json` に原子的書き込み＋ `poc-result` イベント転送 |
| `Documents/poc-native-events.jsonl` | ネイティブ発生イベント（load系・遮断・拒否・エラー）の追記ログ。CIがJSブリッジ経由なしに検証できる |
| `Documents/poc-books/` | テストEPUB置き場。CIは `simctl get_app_container` で取得したコンテナへ5冊（vertical / horizontal / fixed-rtl / malicious / broken）を投入してから起動 |

Props変更時は同一runloop内の更新を束ねて再読み込みし、同一URLは再読み込みしない。

## 2. base64不使用の根拠

- 旧経路の失敗要因の一つが「抽出＋base64保持＋同期変換によるフリーズ／メモリ圧迫」
  （解決計画書）。base64は容量+約33%に加え、JS文字列として本全体が
  ヒープに残り、変換・保持・受け渡しの各段でコピーが増える。
- 本経路では本のバイト列はJSブリッジもRN側JSヒープも通らない。
  ディスク → scheme handler（チャンク）→ WebKit → foliate-js/zip.js が
  zipエントリ単位で読む。ハーネスは `view.open(url)` にURL文字列だけを渡す。
- 注意: `fetch(...).arrayBuffer()` で受ければWebView内メモリに全体が載る。
  foliate-jsのURL経路（zip.jsのRange読み等）がどう読むかは実測項目であり、
  「base64文字列を持たない」ことと「メモリに一切載らない」ことは同義ではない。
  大容量本でのメモリ／応答性は対象本マトリクスで別途測る。

## 3. 配置手順（pushは担当外・rakumail経由）

1. `modules/epub-poc/` → `epub-reader/modules/epub-poc/`
   （既存 `modules/epub-dict/` と同形式。autolinking発見はCIで
   `ios/Podfile.lock` に `EpubPoc` があることで確認する）
2. `poc/` のハーネス一式 → `epub-reader/poc/`
   （`foliate-bundle.js` はCI生成物。リポジトリへコミットしない想定。
   foliate-jsのLICENSE類はCIが `poc/foliate-licenses/` へ同梱する）
3. `poc/workflow-epub-poc-simulator.yml.draft` → rakumailがWebエディタで
   `.github/workflows/epub-poc-simulator.yml` として作成
   （`.github/workflows/` へ直接置かない。workflow pushの切り分け手順に従う）
4. App統合（担当外）: `EXPO_PUBLIC_EPUB_POC=1` のときだけ
   `<EpubPocView bookPath="vertical.epub" harnessPath="poc/harness.html" />`
   を全画面表示する。旧経路の通常起動には影響させない。

CIワークフローの要点: `workflow_dispatch` / `macos-26` / Xcode選択 /
foliate-jsを固定SHAでcloneしSHA一致assert＋esbuild（版固定）で
`poc/foliate-bundle.js` 化 / `generate-test-books.py` でテストEPUB生成 /
`expo prebuild ios` / `pod install` / Release・署名なしでシミュレーター向け
`xcodebuild` / ビルド後 `.app/poc/` へアセットコピー＋ad-hoc再署名 /
`simctl` で起動・インストール・本投入・起動 / 結果JSON・native events・
スクリーンショット・xcodebuildログをartifact保存 / 結果JSONの必須17チェック
全件合格＋`load-finished` をassertし、欠け・失敗・例外があればjob失敗。
TestFlight提出・署名資格情報・課金は含まない。

※ `.app` への後付けコピーはPoC専用の近道。本実装ではconfig plugin等で
`poc/`（または後継アセット）をバンドルリソースとして正式に含めること。

## 4. 失敗時の計画停止条件（G1ゲート）

以下のいずれかが実証できなければ、**本実装へ進まず計画を停止して
rakumailへ報告し、方式を再評価する**。base64経路への後退はしない。

1. `epubpoc://book/` へのfetch（foliate-jsのopen経路）が成立しない
   （カスタムスキームfetch不可・CORSで恒常的に弾かれる・Range必須なのに
   206が効かない等）で、代替の受け渡し（Blob化等）でも解消しない。
2. blob iframeでの章描画が成立しない、またはCSPと両立しない
   （CSPを緩めないと描画できない／緩めると悪性EPUBのスクリプトが実行される）。
3. 縦書き（vertical-rl・ページ送り・スライダージャンプ・CFI復元）または
   固定レイアウト（画像ページ）の必須チェックが合格しない。
4. 外部ナビゲーション遮断・パストラバーサル拒否が、描画を壊さずに
   両立しない（現ハーネスはこの2件を未実施。§6参照。実施して初めて判定）。
5. ネイティブモジュールがコンパイル／autolinkingできず、原因が
   Expo Modules APIの前提違いで、保守的な修正で解消しない。
6. シミュレーター合格後、実機で再現性のある致命的問題
   （WebContentプロセス終了、メモリ、タッチページ送り）が出る。
   シミュレーター合格だけでは本実装開始の根拠にしない。

停止時は、失敗したチェック名・native events・スクリーンショット・
xcodebuildログ（artifact）を添えて、どの条件に当たるかを明示する。

## 5. CORS方針の注意

`epubpoc://app` → `epubpoc://book` はhost違いでcross-originになる。
WebKitがカスタムスキームにCORSを適用するか、どんな `Origin` を送るかは
未検証のため、PoCでは `Access-Control-Allow-Origin: *` とプリフライト応答で
経路成立の可能性を最大化している。本実装では、実測したOrigin
（例: `epubpoc://app`）だけを許可する形へ締めること。現状でも外部サイトは
ナビゲーション遮断とCSPでWebView内に入れないが、悪性EPUBの章スクリプトが
（実行できてしまった場合に）他書籍をfetchできる余地は残るため、
maliciousチェック合格とセットで評価する。

## 6. 未検証点

### ネイティブ／ビルド

- [ ] Swift未コンパイル。Expo SDK 52での `View` / `Prop` / `Events` /
      `EventDispatcher` / `ExpoView.init(appContext:)` のシグネチャ一致、
      `requireNativeViewManager('EpubPoc')` の解決。
- [ ] Expo autolinkingが `modules/epub-poc` を発見し、pod `EpubPoc` が
      `Podfile.lock` に入るか（CIでassert。入らなければ停止して診断）。
- [ ] `macos-26` ランナーの利用可否、搭載Xcode版・シミュレーターランタイム、
      自動選択したiPhoneシミュレーターの妥当性。
- [ ] Releaseビルドで `EXPO_PUBLIC_EPUB_POC=1` がJSバンドルへ焼き込まれ、
      App統合側の分岐が効くか（MetroなしでPoC画面が出るか）。
- [ ] ビルド後 `.app/poc/` へコピー＋ad-hoc再署名したアプリが
      シミュレーターへインストール・起動できるか。
- [ ] `simctl get_app_container` のコンテナへ書いた `poc-books/` を
      アプリが読めるか、結果JSONをCIが回収できるか。
- [ ] 同期チャンク配信が大容量本でUI／WebContentを止めないか（実機含む）。

### WebView／foliate-js

- [ ] **fetch to custom scheme**: `fetch('epubpoc://book/...')` および
      foliate-js/zip.js内部の読み取りが `WKURLSchemeHandler` を経由するか。
      iOS版による差異（「Load failed」系の既知問題）含め最優先の実証項目。
- [ ] **CORS**: cross-origin扱い・Origin値・プリフライト（Rangeヘッダ付き
      リクエスト）の発生有無と、本ハンドラの応答で通るか。
- [ ] **Range**: zip.jsがRange要求するか、206応答で部分読みが成立するか。
- [ ] **blob iframe CSP継承**: ハーネスのCSPがfoliate-jsのblob章iframeへ
      継承されるか。悪性EPUB（malicious.epub）のスクリプトが実行されないかは
      ハーネスの `malicious:no-script-exec` で判定するが、継承の有無自体は
      結果とnative eventsから切り分けて記録すること。
- [ ] esbuild単一バンドル化: foliate-js `view.js` の動的import・
      zip.jsのWorker利用（blob workerがCSP `worker-src` 未指定＝
      `script-src epubpoc:` フォールバックで弾かれないか）・
      top-level await等が単一ESMバンドルで動くか。
      バンドルに `foliate-view` 登録が含まれることはCIでgrep確認するが、
      実行時成立は別問題。
- [ ] 縦書き・固定レイアウト・スライダー・CFI等の必須17チェック全件
      （workflowのassert対象）。
- [ ] **未実施チェック**: 外部ナビゲーション遮断（https iframe遷移が
      `navigation-blocked` になるか）とパストラバーサル拒否
      （符号化した `epubpoc://book/%2e%2e%2f...` が404になるか）は
      現ハーネスマトリクスに無い。G1判定前にハーネスへ追加すること。
      それまでworkflowはnative eventsの件数を表示するのみでassertしない。
- [ ] 実機検証（タッチページ送り、メモリ、WebContent終了、対象本4冊）。
      シミュレーター合格は必要条件であって十分条件ではない。

## 7. ライセンス

- foliate-js（readestフォーク）: MIT。固定SHAで取得し、LICENSEを
  バンドル同梱物（`poc/foliate-licenses/`）として保持する。
  同梱物のライセンス（zip.js: BSD-3-Clause、fflate: MIT等）も
  CIが `*license*` / `*copying*` を収集するが、収集漏れがないか初回CIで確認。
- Readest本体（AGPL）: 使用しない。cloneもコピーもしない。
- 本モジュールのSwift/JS: 自前実装。podspecのlicense表記は既存
  `epub-dict` に合わせMIT。

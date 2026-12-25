# Kindle自動ページ送り 独立iPhoneアプリ（Expo版、TestFlight直前）

## 方式
- Kindle Cloud Reader（read.amazon.co.jp）を react-native-webview で開く
- Amazon認証情報はアプリで保持せず、WebView内ログインに任せる（Cookie保持）
- 書籍データの取得・保存はしない。次ページ操作イベントの送信のみ
- Browser Hub内には作らない独立アプリ（浩平決定）

## Bundle ID（確定）
- `jp.morita.kindleautopage`（app.jsonに反映済み、2026-12-25確定）
- 内部PoCであることが分かるアプリ名推奨: 「KindleAutoPage PoC」

## 自動ページ送り仕様
- 間隔: 5〜120秒、スライダー調整、初期値20秒
- 開始/停止ボタン、残り時間表示
- 画面ロック・バックグラウンド: 一時停止し、復帰時に自動再開（暴走防止。画面を消したまま送り続けない）
- 間隔変更時、残り時間は新しい間隔を超えない

## 次ページ操作（フォールバック順序）
- 方向切替UIあり。初期値は左送り（日本語縦書きの次ページ方向）。右送り（横書き）にも切替可
1. ページ送りエリア要素へ pointer/touch/mouse イベント一式（左: `#kindleReader_pageTurnAreaLeft` 等 / 右: `#kindleReader_pageTurnAreaRight` 等）
2. キーイベント: 左送り ArrowLeft / 右送り ArrowRight、共通 PageDown / Space（keydown+keyup）
3. 画面端座標: 左送りは画面幅8%、右送りは92%位置へ pointer/touch/mouse 一式
- 2026-12-25実機でタイマーは動くが右送り固定のため縦書き書籍でめくれないことを確認し、左送り初期値に修正（v3）
- Cloud Readerの画面仕様依存のため、実機で効く方式の確認が必要

## 制約
- Cloud Readerで読める購入済み本に限る（漫画等一部対象外）
- ログイン保持はWKWebViewのCookieに依存、実機確認が必要

## テスト
- `npm test`（node --test）: 6件合格（2026-12-25実行）

## GitHub Actions＋EAS Local Build経路（EAS/Codemagic枠を使わない）
- `.github/workflows/ios-testflight.yml`: 手動実行（workflow_dispatch）のみ、push自動ビルドなし
- GitHub ActionsのmacOSランナー上で `eas build --local` を実行し、EASクラウド枠を消費せずIPAを生成。IPAはartifactに3日保存
- TestFlightアップロードは実行時入力 `upload=true` の場合のみ。初回は `upload=false` でIPA生成まで確認する
- 前提: EASプロジェクト作成とApple署名（証明書・プロビジョニングプロファイル）のEAS登録が済んでいること。未登録だと非対話実行で失敗する

### 必要なGitHub Secrets（値は書かない。リポジトリ Settings → Secrets and variables → Actions に登録）
| Secret名 | 内容 | 取得元 |
|---|---|---|
| EXPO_TOKEN | Expoアクセストークン | expo.dev のアカウント設定で発行 |
| ASC_KEY_ID | App Store Connect APIキーID | App Store Connect → ユーザーとアクセス → 統合 |
| ASC_ISSUER_ID | Issuer ID | 同上 |
| ASC_PRIVATE_KEY | API秘密鍵（.p8の中身） | キー作成時に1回だけダウンロード可 |
| EXPO_APPLE_ID | Apple ID（メールアドレス） | 本人のApple ID。ASC APIキー利用時は省略可の場合あり |

既存リポジトリにASC APIキーのSecrets利用記録はあるが、この新規リポジトリでは未登録・有効性未確認。流用する場合は同じキーで対象アプリにアクセスできるか確認すること。

### 失敗しやすい点と対策
- 署名資格情報の未登録・秘密鍵不足: EASに登録済み証明書に対応する秘密鍵があるか事前確認。証明書を不用意に失効させると他経路にも影響する
- ビルド番号重複: EASのリモート自動採番（autoIncrement）とApp Store Connect上の最新番号がずれる場合がある。アップロード前にASCの最新ビルド番号を確認
- Xcodeバージョン不一致: macos-15ランナーのXcodeとExpo SDK 52の要求を確認。App Store提出要件（Xcode 26以降の可能性）も提出前に確認し、必要ならランナーイメージを変更
- Bundle ID: `jp.morita.kindleautopage` 確定済み。App Store Connect・EAS側の登録もこのIDで揃えること
- ascAppId未置換: eas.jsonの `REPLACE_WITH_APP_STORE_CONNECT_APP_ID` を実IDに置換
- 無料枠浪費: 手動実行のみ。失敗時はログを確認してから再実行し、連続実行しない
- 本番公開との混同: TestFlightアップロードは本番審査提出ではない。提出は別途本人承認

## 診断機能（v4）
- 実機事実: 表紙でない本文ページ（右方向にもページがある位置）でも右方向注入が無反応だったため、方向逆だけでは説明できず、イベント未達／合成イベント不受理／iframe問題の切り分け用に診断を追加
- 全フレーム初期注入（`injectedJavaScriptForMainFrameOnly={false}`）で、#kindleReader_pageTurnAreaLeft/Right、pageTurnを含むid/class、aria-label候補、iframe数、activeElement、origin、isMainFrameを走査しpostMessageでアプリへ送る（install時・load時・3秒後・手動再走査）
- touch/pointer/mouse/click/keyイベントをcaptureで記録（eventType・isTrusted・key・target tag/id/class・座標・composedPath）。手動タップで実イベントが記録される
- アプリ画面下部に診断ログ表示（最新12件、テキスト選択可、保持50件）
- 単独検証ボタン: 左要素のみ（#kindleReader_pageTurnAreaLeft.click()）／ArrowLeftのみ（フォーカス解除後）／左端のみ（幅8%座標）。結果はログに `[single] 方式 -> 結果` で出る
- 注意: 単独検証と再走査のinjectJavaScriptはメインフレームのみに届く。読書画面がiframe内なら初期注入の走査・イベント記録（main=false）で判明するが、単独検証は届かない
- 書籍本文・書籍データの取得や保存はしない。DOM構造とイベント種別のみ、URLはoriginのみ

## 診断追加（v5）
- JS疎通ボタン: injectJavaScriptでJS_PING（timestamp・origin・readyState・isMainFrame・innerWidth/Height）を返し、RN側で注入要求時刻（INJECT_REQUEST reqTs）と受信時刻（recvTs）を記録。PINGが返らなければ注入／通信経路の問題
- 走査の候補要素にrect（getBoundingClientRect）と表示状態（display・visibility・pointer-events・z-index）を追加。要素があっても非表示・pointer-events:noneなら有効対象でないと分かる
- ヒットテストボタン: elementsFromPointで左端10px・左10%・右90%・右端-10px（y=中央）の上位8要素を取得。透明オーバーレイやiframeが上にあるか確認できる
- 成功判定の分離: INJECT_REQUEST（RN側）／JS_EXECUTED（注入先で実行開始）／EVENT_DISPATCHED（単独検証のイベント送信後）を別ログに記録。どこで止まるかで切り分ける
- 診断ログは保持100件を全件表示し、テキスト選択で一括コピー可能
- 実機手順: JS疎通→診断再走査→ヒットテスト→手動タップ記録→単独検証を1つずつ。各段階ログの有無を確認する

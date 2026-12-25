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
1. 要素探索: aria-label/classの「Next/次」系要素をクリック
2. キーイベント: ArrowRight / PageDown / Space
3. 右端クリック座標: 画面幅92%位置へポインタイベント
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

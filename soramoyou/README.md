# そらもよう (SUP-20261229-02 PoC)

天気アプリ「そらもよう」。長押し＋Face ID／パスコードでプライバシーブラウザが開く。
サービスごとに WKWebsiteDataStore(forIdentifier:) でプロファイル分離（iOS 17+）。
Safari の履歴・Cookie とは混ざらない。データは端末内のみ。

## 実装済み（PoC）
- 天気: 現在地（許可時）／東京、現在・時間別24h・週間7日・降水確率（Open-Meteo）
- 入口: タイトル長押し → Face ID、失敗時アプリ専用パスコード（初回設定、5回失敗で60秒ロック）
- 隠し画面: サービス一覧（Tinder / cocoa / Pairs / X 初期値）、追加・削除、URLバーなし
- プロファイル分離: サービスごとに UUID を割り当て SecureStore 保存、ログイン状態保持
- 即時復帰: シェイク／「天気へ」ボタン
- プライバシー: inactive/background でカバー表示＋自動ロック、復帰時再認証

## 未実装・要確認
- アイコン: assets/icon.png（1024px）に共有アイコンを配置すること
- EAS projectId / ASC app record / ascAppId の発行
- デコイパスコード、自動ロック時間設定、入口操作変更（設定画面は次段階）
- iOS 16 以下は非永続ストアにフォールバック（ログイン保持不可）
- パスキー必須・内蔵ブラウザを弾く認証は対象外になり得る（要件どおり）

## 流用調査
既存リポジトリ内に WKWebsiteDataStore / プロファイル分離のネイティブ基盤は見つからなかった
（search_code 0件）。そのため新規ブラウザ基盤ではなく、Expo ローカルモジュール
modules/profile-webview として最小実装した。

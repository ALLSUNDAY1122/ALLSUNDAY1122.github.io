# 画面録画 PoC（Broadcast Upload Extension）

ユーザーが明示的に開始したら、他アプリ使用中も全画面を録画できるiOSアプリのPoC。
勝手に裏で録る形ではない。開始・停止はiOS標準のブロードキャストUIで行う。

- Bundle ID: `jp.allsunday1122.screenrec`
- 拡張 Bundle ID: `jp.allsunday1122.screenrec.broadcast`
- App Group: `group.jp.allsunday1122.screenrec`
- 音声: アプリ音声＋マイク音声（開始ボタン長押しでマイク切替）
- 保存先: App Group共有コンテナ `Recordings/rec-YYYYMMDD-HHmmss.mp4`
- アプリ内: 開始ボタン（RPSystemBroadcastPickerView）、録画一覧、再生、写真へ保存、削除

## ビルド経路（無料枠のみ）

GitHub Actions（パブリックリポジトリ、macos-15）＋ EAS Local Build。
EASクラウド枠・Codemagic枠は消費しない。ワークフローは
`.github/workflows/screen-recorder-ios-testflight.yml`（手動実行のみ）。

## 配信前に必要な登録（Appleログイン/2FAが要る作業）

1. EASプロジェクト作成（owner allsunday1122、slug screen-recorder）→ `app.json` の
   `extra.eas.projectId` を差し替え
2. App Store Connectにアプリ登録（名前「画面録画 PoC」、Bundle ID上記、
   SKU `screenrec-ios-2026`）→ `eas.json` の `ascAppId` を差し替え
3. EAS署名資格情報の作成: 本体と拡張の2ターゲット分
   （App ID 2件＋App Group capability、プロビジョニングプロファイル2件。
   証明書は既存の再利用可）。`eas credentials` またはEASダッシュボードで実施
4. GitHub Secrets: `EXPO_TOKEN`（既存を共用）
5. Actions手動実行 upload=false でIPA生成確認 → upload=true でTestFlightへ
6. ASCで内部グループへビルド割当、輸出コンプライアンス回答（暗号化なし）

## 実機確認項目

- [ ] 開始ボタンからブロードキャスト開始できる（マイク切替含む）
- [ ] 他アプリ表示中も録画が継続し、赤い表示が出る
- [ ] 停止後、一覧にMP4が現れ、再生できる（映像・アプリ音声・マイク）
- [ ] 写真へ保存できる
- [ ] 10分録画で拡張が落ちない（メモリ上限約50MB）

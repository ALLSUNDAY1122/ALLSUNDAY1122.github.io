# TestFlight直前チェックリスト（Kindle自動ページ送り）

## 浩平判断
- [x] Bundle ID決定: `jp.morita.kindleautopage`（app.json反映済み、2026-12-25）
- [ ] アプリ名決定（内部PoC表記推奨）
- [ ] EASビルド枠の消費承認（12月分残り約2回、リセット2027-01-01。失敗予備を残す）

## 登録・設定（ビルド前）
- [ ] GitHubプライベートリポジトリ作成、コードpush
- [ ] App Store Connectにアプリ登録、ascAppIdをeas.jsonに記入
- [ ] EASプロジェクト作成、Apple署名（証明書・プロビジョニング）登録
- [ ] `npm install` 後、依存バージョン整合確認（Expo SDK 52系）
- [ ] 単体テスト再実行（npm test、6件合格確認）

## ビルド・配布（枠消費、1回にまとめる）
- [ ] `eas build --platform ios --profile production`
- [ ] Apple 2FAコード入力（浩平）
- [ ] `eas submit --platform ios` でApp Store Connectへ
- [ ] TestFlight内部グループに浩平を追加

## 実機確認項目
- [ ] Amazonログインでき、再起動後も保持される
- [ ] 購入済み本が開ける（Cloud Reader対象本）
- [ ] 自動ページ送りが効く（どの方式で効いたか記録）
- [ ] 間隔変更（5〜120秒）と停止が効く、暴走しない
- [ ] 画面ロック・バックグラウンドで一時停止し、復帰で再開する
- [ ] 残り時間表示が正しい

## GitHub Actions経路（枠を使わない代替）
- [ ] GitHubプライベートリポジトリにpush（.github/workflows/ios-testflight.yml含む）
- [ ] Secrets登録: EXPO_TOKEN / ASC_KEY_ID / ASC_ISSUER_ID / ASC_PRIVATE_KEY（必要ならEXPO_APPLE_ID）
- [ ] EASプロジェクト作成とApple署名のEAS登録（秘密鍵ありを確認）
- [x] Bundle ID `jp.morita.kindleautopage` をapp.jsonへ反映済み
- [ ] ascAppIdをeas.jsonへ反映（App Store Connect登録後）
- [ ] Actions手動実行（upload=false）でIPA生成まで確認
- [ ] artifactのIPAを確認後、upload=trueで再実行してTestFlightへ
- [ ] ビルド番号がASC最新と重複していないか確認

## 2026-12-25 追記（rakumail確認で挙がった不足のうち、こちらで埋めたもの）
- [x] package-lock.json を生成（lockfileVersion 3）。ワークフローの `npm ci` と setup-node の npm キャッシュが使えるようになった
- [x] アイコン素材 assets/icon.png（1024×1024）と assets/splash.png を用意し、app.json に登録
- [ ] ascAppId（App Store Connect登録後に置換）
- [ ] EASプロジェクトID（EASプロジェクト作成後に app.json へ）

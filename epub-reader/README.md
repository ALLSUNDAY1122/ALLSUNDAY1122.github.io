# EPUB Reader (APP-20261227-05-EPUB)

EPUBを端末内だけで読めるiOSアプリ。オンライン機能（ストア・同期・クラウド）なし、ネットワーク通信なし。
読書機能はKindleアプリを基準とする: 書体・文字サイズ・行間・余白、背景色（白・セピア・黒）、
ページ送りアニメーション、目次ジャンプ、しおり、ハイライト、メモ、本文検索、辞書引き（端末内蔵辞書）、
進捗表示（％・残りページ）、自動ページ送り、画面回転、縦書き・横書き、ルビ、画像拡大。

- bundle ID: jp.morita.epubreader
- TestFlight内部配信まで。公開・審査提出・課金なし
- ビルド: GitHub Actions macOSランナーで EAS local build（.github/workflows/epub-reader-ios-testflight.yml）
- テスト: `npm test`（EPUB解析コアの単体テスト）
- 確認用EPUB: test-books/vertical-test.epub、test-books/horizontal-test.epub

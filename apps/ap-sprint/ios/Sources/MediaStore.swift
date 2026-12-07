import UIKit

/// 図表画像。figures-*.json（アセット名（拡張子なし）→ PNG の Base64）を遅延読み込みしてキャッシュする。
/// AP版は1問に最大6点（本文図＋選択肢図ア〜エ）あるため、キーは問題IDではなくアセット単位。
enum FigureStore {
    private static var base64ByAsset: [String: String]?
    private static var cache: [String: UIImage] = [:]

    /// mediaAssets のファイル名（例: ap-2025a-q022-figA.png）から図版キーへ。
    static func key(forAsset asset: String) -> String {
        asset.hasSuffix(".png") ? String(asset.dropLast(4)) : asset
    }

    static func hasFigure(asset: String) -> Bool {
        loadIfNeeded()
        return base64ByAsset?[key(forAsset: asset)] != nil
    }

    static func image(forAsset asset: String) -> UIImage? {
        let key = key(forAsset: asset)
        if let cached = cache[key] { return cached }
        loadIfNeeded()
        guard let encoded = base64ByAsset?[key],
              let data = Data(base64Encoded: encoded),
              let image = UIImage(data: data) else { return nil }
        cache[key] = image
        return image
    }

    /// 選択肢図（figA〜figD）にはア〜エのラベルを返す。本文図は nil。
    static func choiceLabel(forAsset asset: String) -> String? {
        let key = key(forAsset: asset)
        for (suffix, label) in [("-figA", "ア"), ("-figB", "イ"), ("-figC", "ウ"), ("-figD", "エ")] {
            if key.hasSuffix(suffix) { return label }
        }
        return nil
    }

    private static func loadIfNeeded() {
        guard base64ByAsset == nil else { return }
        var merged: [String: String] = [:]
        for name in ["figures-1", "figures-2", "figures-3", "figures-4"] {
            if let url = Bundle.main.url(forResource: name, withExtension: "json"),
               let data = try? Data(contentsOf: url),
               let decoded = try? JSONDecoder().decode([String: String].self, from: data) {
                merged.merge(decoded) { _, new in new }
            }
        }
        base64ByAsset = merged
    }
}

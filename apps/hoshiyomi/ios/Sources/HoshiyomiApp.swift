import SwiftUI
import WebKit
import UserNotifications
import StoreKit

@main
struct HoshiyomiApp: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
                .preferredColorScheme(.dark)
                .background(Color(red: 11 / 255, green: 16 / 255, blue: 51 / 255))
                .task {
                    DailyNotification.scheduleIfNeeded()
                }
        }
    }
}

struct ContentView: View {
    var body: some View {
        WebView()
            .ignoresSafeArea()
    }
}

/// 同梱HTML（星詠み本体）を表示する WebView。
/// 入力データは端末内でのみ処理され、サーバーへは送信されない。
/// 購入権利の正本は StoreKit（Transaction.currentEntitlements）とし、
/// 起動時と権利変化のたびに WebView へ渡す。WebView 側の保存値は権利の根拠にしない。
struct WebView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // アプリ版であることをページへ知らせる（Web版ではプレミアムUIを出さない）
        config.userContentController.addUserScript(
            WKUserScript(source: "window.__HY_APP_BUILD__ = true;",
                         injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(context.coordinator, name: "shareCard")
        config.userContentController.add(context.coordinator.store, name: "store")
        let webView = WKWebView(frame: .zero, configuration: config)
        context.coordinator.store.attach(webView: webView)
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 11 / 255, green: 16 / 255, blue: 51 / 255, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        if let url = Bundle.main.url(forResource: "hoshiyomi", withExtension: "html") {
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    /// HTML側のシェアカード（PNG の dataURL）を受け取り、iOS共有シートを開く。
    final class Coordinator: NSObject, WKScriptMessageHandler {
        let store = StoreBridge()

        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage) {
            guard message.name == "shareCard",
                  let dataURL = message.body as? String,
                  let comma = dataURL.firstIndex(of: ","),
                  let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])),
                  let image = UIImage(data: data) else { return }
            DispatchQueue.main.async {
                let activity = UIActivityViewController(activityItems: [image], applicationActivities: nil)
                Self.topViewController()?.present(activity, animated: true)
            }
        }

        static func topViewController() -> UIViewController? {
            let scene = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }.first
            var vc = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
            while let presented = vc?.presentedViewController { vc = presented }
            return vc
        }
    }
}

/// StoreKit 2 と WebView の橋渡し。
/// JS → Swift: {action:"ready"} / {action:"purchase", productId} / {action:"restore"} / {action:"manage"}
/// Swift → JS: window.__hyStoreReceive(state) / window.__hyStoreResult(action, productId, ok, message)
final class StoreBridge: NSObject, WKScriptMessageHandler {
    static let monthlyID = "jp.allsunday1122.hoshiyomi.premium.monthly"
    static let selfID = "jp.allsunday1122.hoshiyomi.reading.self"
    static let pairID = "jp.allsunday1122.hoshiyomi.reading.pair"
    static let allIDs = [monthlyID, selfID, pairID]

    private weak var webView: WKWebView?
    private var updatesTask: Task<Void, Never>?
    private var products: [String: Product] = [:]

    func attach(webView: WKWebView) {
        self.webView = webView
        if updatesTask == nil {
            updatesTask = Task { [weak self] in
                for await update in Transaction.updates {
                    guard let self else { return }
                    if case .verified(let transaction) = update {
                        await transaction.finish()
                    }
                    await self.pushState()
                }
            }
        }
        Task { await loadProducts(); await pushState() }
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        guard message.name == "store",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        let productId = body["productId"] as? String
        Task { [weak self] in
            guard let self else { return }
            switch action {
            case "ready":
                await self.loadProducts()
                await self.pushState()
            case "purchase":
                if let productId { await self.purchase(productId) }
            case "restore":
                await self.restore()
            case "manage":
                await self.openManageSubscriptions()
            default:
                break
            }
        }
    }

    private func loadProducts() async {
        if let loaded = try? await Product.products(for: Self.allIDs) {
            for p in loaded { products[p.id] = p }
        }
    }

    /// 現在の権利状態を組み立てて WebView へ渡す。返金・取消済みは権利なしとして扱う。
    private func currentState() async -> [String: Any] {
        var premium = false
        var premiumExpiry: String? = nil
        var owned: [String] = []
        for await entitlement in Transaction.currentEntitlements {
            guard case .verified(let transaction) = entitlement else { continue }
            if transaction.revocationDate != nil { continue }
            if transaction.productID == Self.monthlyID {
                premium = true
                if let exp = transaction.expirationDate {
                    premiumExpiry = ISO8601DateFormatter().string(from: exp)
                }
            } else if Self.allIDs.contains(transaction.productID) {
                owned.append(transaction.productID)
            }
        }
        var prices: [String: String] = [:]
        for (id, product) in products { prices[id] = product.displayPrice }
        return [
            "premium": premium,
            "premiumExpiry": premiumExpiry as Any,
            "owned": owned,
            "prices": prices,
            "source": "storekit"
        ]
    }

    @MainActor
    private func pushState() async {
        let state = await currentState()
        guard let data = try? JSONSerialization.data(withJSONObject: state),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__hyStoreReceive && window.__hyStoreReceive(\(json))", completionHandler: nil)
    }

    @MainActor
    private func sendResult(action: String, productId: String?, ok: Bool, message: String) {
        let payload: [String: Any] = [
            "action": action,
            "productId": productId as Any,
            "ok": ok,
            "message": message
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__hyStoreResult && window.__hyStoreResult(\(json))", completionHandler: nil)
    }

    private func purchase(_ productId: String) async {
        if products[productId] == nil { await loadProducts() }
        guard let product = products[productId] else {
            await sendResult(action: "purchase", productId: productId, ok: false,
                             message: "商品情報を取得できませんでした。通信環境を確認してもう一度お試しください。")
            return
        }
        do {
            let result = try await product.purchase()
            switch result {
            case .success(let verification):
                if case .verified(let transaction) = verification {
                    await transaction.finish()
                    await pushState()
                    await sendResult(action: "purchase", productId: productId, ok: true, message: "")
                } else {
                    await sendResult(action: "purchase", productId: productId, ok: false,
                                     message: "購入を確認できませんでした。")
                }
            case .userCancelled:
                await sendResult(action: "purchase", productId: productId, ok: false, message: "cancelled")
            case .pending:
                await sendResult(action: "purchase", productId: productId, ok: false,
                                 message: "購入は保留中です。承認されると自動で反映されます。")
            @unknown default:
                await sendResult(action: "purchase", productId: productId, ok: false,
                                 message: "購入を完了できませんでした。")
            }
        } catch {
            await sendResult(action: "purchase", productId: productId, ok: false,
                             message: "購入を完了できませんでした。通信環境を確認してもう一度お試しください。")
        }
    }

    private func restore() async {
        do {
            try await AppStore.sync()
            await pushState()
            await sendResult(action: "restore", productId: nil, ok: true, message: "")
        } catch {
            await sendResult(action: "restore", productId: nil, ok: false,
                             message: "復元を確認できませんでした。通信環境を確認してもう一度お試しください。")
        }
    }

    @MainActor
    private func openManageSubscriptions() {
        if let url = URL(string: "https://apps.apple.com/account/subscriptions") {
            UIApplication.shared.open(url)
        }
    }
}

/// 毎晩20時に「今日の星」を知らせるローカル通知。
enum DailyNotification {
    static func scheduleIfNeeded() {
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
                    if granted { schedule(center) }
                }
            case .authorized, .provisional:
                schedule(center)
            default:
                break
            }
        }
    }

    private static func schedule(_ center: UNUserNotificationCenter) {
        center.getPendingNotificationRequests { requests in
            guard !requests.contains(where: { $0.identifier == "daily-star" }) else { return }
            let content = UNMutableNotificationContent()
            content.title = "星詠み"
            content.body = "今日の星のメッセージが届いています。今夜の運勢をのぞいてみましょう。"
            content.sound = .default
            var components = DateComponents()
            components.hour = 20
            components.minute = 0
            let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: true)
            center.add(UNNotificationRequest(identifier: "daily-star", content: content, trigger: trigger))
        }
    }
}

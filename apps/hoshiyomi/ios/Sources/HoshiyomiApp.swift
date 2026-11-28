import SwiftUI
import WebKit
import UserNotifications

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
struct WebView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.userContentController.add(context.coordinator, name: "shareCard")
        let webView = WKWebView(frame: .zero, configuration: config)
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

        private static func topViewController() -> UIViewController? {
            let scene = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }.first
            var vc = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
            while let presented = vc?.presentedViewController { vc = presented }
            return vc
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

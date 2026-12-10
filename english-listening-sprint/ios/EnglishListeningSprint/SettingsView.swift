import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var store: LearningStore

    var body: some View {
        NavigationStack {
            List {
                Section("プレミアム") {
                    Button("プレミアムプランを見る") {
                        store.showPaywall = true
                    }
                    Text(store.isPremium ? "プレミアム有効" : "無料プラン")
                        .foregroundStyle(SprintTheme.muted)
                }

                Section("再生") {
                    Text("バックグラウンド再生：有効")
                    Text("再生速度はレッスン画面で変更できます")
                }

                Section("データ") {
                    Text("学習履歴はこの端末内に保存されます")
                }

                Section("サポート") {
                    Link(
                        "プライバシーポリシー",
                        destination: URL(string: "https://allsunday1122.github.io/english-listening-sprint/privacy.html")!
                    )
                    Link(
                        "サポート",
                        destination: URL(string: "https://allsunday1122.github.io/english-listening-sprint/support.html")!
                    )
                    Link(
                        "利用規約",
                        destination: URL(string: "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/")!
                    )
                    Link(
                        "特定商取引法に基づく表記",
                        destination: URL(string: "https://allsunday1122.github.io/legal/tokusho.html")!
                    )
                    Link(
                        "問い合わせ",
                        destination: URL(string: "mailto:morita.apps.support@gmail.com")!
                    )
                }
            }
            .scrollContentBackground(.hidden)
            .background(SprintTheme.background)
            .navigationTitle("Settings")
        }
    }
}

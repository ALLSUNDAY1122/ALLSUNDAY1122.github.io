import SwiftUI

/// 出題元の表示（IPAの出典表記をそのまま表示）。
struct QuestionSourceBadge: View {
    let question: NativeQuestion
    var body: some View {
        Text(question.mediaAttribution.isEmpty
             ? "\(question.session) \(question.category) 第\(question.questionNo)問"
             : question.mediaAttribution)
            .font(.caption2.bold()).foregroundStyle(KSTheme.secondary)
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(KSTheme.aiSoft).clipShape(Capsule())
    }
}

/// 解説下の「出典・参考資料」導線。
struct ExplanationReferencesSection: View {
    let question: NativeQuestion
    let onTap: () -> Void
    var body: some View {
        Button(action: onTap) {
            HStack {
                Label("出典・参考資料", systemImage: "books.vertical").font(.caption.bold())
                Spacer()
                Image(systemName: "chevron.right").font(.caption2)
            }
            .foregroundStyle(KSTheme.ai)
            .padding(10)
            .background(KSTheme.aiSoft)
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("explanation-references-link")
    }
}

private var referenceBody: some View {
    VStack(alignment: .leading, spacing: 12) {
        Text("問題の原典は、IPA（独立行政法人情報処理推進機構）が公表した基本情報技術者試験の過去問題・公開問題・サンプル問題です。IPAの案内に基づき、出典を明記したうえで使用しています（著作権はIPAに帰属します）。解説は学習用に作成した要約です。")
            .font(.caption).foregroundStyle(KSTheme.secondary)
        VStack(alignment: .leading, spacing: 8) {
            Link(destination: URL(string: "https://www.ipa.go.jp/shiken/mondai-kaiotu/index.html")!) {
                HStack { Label("IPA 過去問題（問題冊子・解答例）", systemImage: "building.columns").font(.subheadline.bold()); Spacer(); Image(systemName: "arrow.up.forward.square") }
                    .foregroundStyle(KSTheme.ai).frame(minHeight: 44).contentShape(Rectangle())
            }
            Link(destination: URL(string: "https://www.ipa.go.jp/shiken/faq.html")!) {
                HStack { Label("IPA 試験に関するよくある質問（過去問題の使用方法）", systemImage: "doc.text.magnifyingglass").font(.subheadline.bold()); Spacer(); Image(systemName: "arrow.up.forward.square") }
                    .foregroundStyle(KSTheme.ai).frame(minHeight: 44).contentShape(Rectangle())
            }
        }
        Text("収録範囲").font(.subheadline.bold()).foregroundStyle(KSTheme.ink)
        Text("午前（平成29年春期〜令和元年秋期・6回480問）、公開問題（令和5〜8年度・科目A／科目B 104問）、サンプル問題（科目A60問・科目B20問）の計664問。非公開の試験問題や再現問題は収録していません。")
            .font(.caption).foregroundStyle(KSTheme.secondary)
    }
}

struct ReferencesSheet: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                referenceBody.padding(18).frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(KSTheme.paper.ignoresSafeArea())
            .navigationTitle("出典・参考資料")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("閉じる") { dismiss() } } }
        }
    }
}

struct ReferencesView: View {
    var body: some View {
        ScrollView {
            referenceBody.padding(18).frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(KSTheme.paper.ignoresSafeArea())
        .navigationTitle("出典・参考資料")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct DisclaimerView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("このアプリは基本情報技術者試験の学習を補助するための教材です。収録問題はIPAの公表資料に基づきますが、出題範囲・シラバスの改定により、現在の試験内容と異なる場合があります。")
                    .font(.caption).foregroundStyle(KSTheme.secondary)
                Text("試験の実施要項・出題範囲・合格基準などの公式情報は、必ずIPAの発表でご確認ください。本アプリの利用によって生じた結果について、開発者は責任を負いません。")
                    .font(.caption).foregroundStyle(KSTheme.secondary)
                Text("本アプリはIPAおよび経済産業省とは関係のない、独立した学習教材です。")
                    .font(.caption).foregroundStyle(KSTheme.secondary)
            }
            .padding(18).frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(KSTheme.paper.ignoresSafeArea())
        .navigationTitle("ご利用上の注意")
        .navigationBarTitleDisplayMode(.inline)
    }
}

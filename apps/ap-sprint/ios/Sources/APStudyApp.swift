import SwiftUI
import LearningSprintCore

@main
struct APStudyApp: App {
    @StateObject private var model = APAppModel()
    @StateObject private var purchase = PurchaseController(productIDs: [
        "jp.allsunday1122.apmanabisprint.premium.monthly",
        "jp.allsunday1122.apmanabisprint.premium.lifetime"
    ])

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .environmentObject(purchase)
                .preferredColorScheme(.light)
        }
    }
}

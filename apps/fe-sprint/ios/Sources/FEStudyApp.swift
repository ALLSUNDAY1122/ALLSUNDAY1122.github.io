import SwiftUI
import LearningSprintCore

@main
struct FEStudyApp: App {
    @StateObject private var model = FEAppModel()
    @StateObject private var purchase = PurchaseController(productIDs: [
        "jp.allsunday1122.fesprint.premium.monthly",
        "jp.allsunday1122.fesprint.premium.lifetime"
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

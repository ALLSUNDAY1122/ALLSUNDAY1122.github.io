import ExpoModulesCore
import UIKit

public class EpubDictModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EpubDict")
    Function("showDictionary") { (term: String) in
      DispatchQueue.main.async {
        guard let root = UIApplication.shared.connectedScenes
          .compactMap({ $0 as? UIWindowScene })
          .flatMap({ $0.windows })
          .first(where: { $0.isKeyWindow })?.rootViewController else { return }
        var top = root
        while let presented = top.presentedViewController { top = presented }
        let vc = UIReferenceLibraryViewController(term: term)
        top.present(vc, animated: true)
      }
    }
  }
}

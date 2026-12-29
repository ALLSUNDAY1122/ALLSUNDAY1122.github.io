import ExpoModulesCore
import StoreKit

// StoreKit 2 wrapper for a single non-consumable product.
public class ProIapModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ProIap")

    AsyncFunction("getProduct") { (productId: String, promise: Promise) in
      Task {
        do {
          let products = try await Product.products(for: [productId])
          if let p = products.first {
            promise.resolve(["id": p.id, "displayPrice": p.displayPrice])
          } else {
            promise.resolve(nil)
          }
        } catch {
          promise.reject("E_PRODUCT", error.localizedDescription)
        }
      }
    }

    AsyncFunction("purchase") { (productId: String, promise: Promise) in
      Task {
        do {
          let products = try await Product.products(for: [productId])
          guard let product = products.first else {
            promise.resolve(["status": "unavailable"])
            return
          }
          let result = try await product.purchase()
          switch result {
          case .success(let verification):
            switch verification {
            case .verified(let transaction):
              await transaction.finish()
              promise.resolve(["status": "purchased", "productId": transaction.productID])
            case .unverified:
              promise.resolve(["status": "unverified"])
            }
          case .userCancelled:
            promise.resolve(["status": "cancelled"])
          case .pending:
            promise.resolve(["status": "pending"])
          @unknown default:
            promise.resolve(["status": "unknown"])
          }
        } catch {
          promise.reject("E_PURCHASE", error.localizedDescription)
        }
      }
    }

    AsyncFunction("checkEntitlement") { (productId: String, promise: Promise) in
      Task {
        var owned = false
        for await result in Transaction.currentEntitlements {
          if case .verified(let transaction) = result,
             transaction.productID == productId,
             transaction.revocationDate == nil {
            owned = true
          }
        }
        promise.resolve(owned)
      }
    }

    AsyncFunction("restore") { (productId: String, promise: Promise) in
      Task {
        do {
          try await AppStore.sync()
        } catch {
          // sync may throw on cancel; still check entitlements below.
        }
        var owned = false
        for await result in Transaction.currentEntitlements {
          if case .verified(let transaction) = result,
             transaction.productID == productId,
             transaction.revocationDate == nil {
            owned = true
          }
        }
        promise.resolve(owned)
      }
    }
  }
}

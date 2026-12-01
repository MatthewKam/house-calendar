import Capacitor
import StoreKit

// Premium, bought through Apple (StoreKit 2). The page shows Apple's own prices and asks to buy
// (web/src/lib/usePurchases.ts); Apple's sheet takes the payment. The server decides what a purchase gives: the page
// sends it what Apple signed, and only once that's kept is the purchase finished here, so one interrupted partway
// comes back the next time the app opens.

@objc(PurchasesPlugin)
public class PurchasesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PurchasesPlugin"
    public let jsName = "Purchases"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "buy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unfinished", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manage", returnType: CAPPluginReturnPromise),
    ]

    private var updates: Task<Void, Never>?

    // Renewals, and purchases approved or made elsewhere, while the app is open: the page is told to look.
    override public func load() {
        updates = Task { [weak self] in
            for await _ in Transaction.updates {
                self?.notifyListeners("changed", data: [:])
            }
        }
    }

    deinit { updates?.cancel() }

    /// What's for sale, with Apple's price in the person's own money.
    @objc func products(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        Task {
            do {
                let found = try await Product.products(for: ids)
                call.resolve(["products": found.map { ["id": $0.id, "price": $0.displayPrice] }])
            } catch {
                call.reject("The App Store couldn't be reached", nil, error)
            }
        }
    }

    /// Apple's sheet. `household` is who it's for, signed into the purchase.
    @objc func buy(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let household = call.getString("household").flatMap(UUID.init(uuidString:)) else {
            return call.reject("Nothing to buy")
        }
        Task { @MainActor in
            do {
                guard let product = try await Product.products(for: [id]).first else {
                    return call.reject("The App Store doesn't have it")
                }
                switch try await product.purchase(options: [.appAccountToken(household)]) {
                case .success(let result):
                    call.resolve(Self.signed(result).merging(["status": "bought"]) { a, _ in a })
                // Waiting for someone to approve it (Ask to Buy): it comes in `updates` if they do.
                case .pending: call.resolve(["status": "pending"])
                case .userCancelled: call.resolve(["status": "canceled"])
                @unknown default: call.resolve(["status": "canceled"])
                }
            } catch {
                call.reject("The purchase didn't go through", nil, error)
            }
        }
    }

    /// The server has it: Apple needn't give it again.
    @objc func finish(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("No purchase") }
        Task {
            for await result in Transaction.unfinished where String(result.unsafePayloadValue.id) == id {
                await result.unsafePayloadValue.finish()
            }
            call.resolve()
        }
    }

    /// Purchases the server hasn't been sent, or hasn't kept.
    @objc func unfinished(_ call: CAPPluginCall) {
        Task {
            var all: [[String: String]] = []
            for await result in Transaction.unfinished { all.append(Self.signed(result)) }
            call.resolve(["purchases": all])
        }
    }

    /// Asks Apple again (it may ask for the password), then what this Apple account has now.
    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
            } catch StoreKitError.userCancelled {
                return call.reject("Canceled", "canceled")
            } catch {
                return call.reject("The App Store couldn't be reached", nil, error)
            }
            var all: [[String: String]] = []
            for await result in Transaction.currentEntitlements { all.append(Self.signed(result)) }
            call.resolve(["purchases": all])
        }
    }

    /// Apple's own page for changing or canceling it.
    @objc func manage(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.view.window?.windowScene else {
                return call.reject("Not on screen")
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject("Subscriptions couldn't be opened", nil, error)
            }
        }
    }

    /// As Apple signed it. Not judged here: the server checks the signature itself.
    private static func signed(_ result: VerificationResult<Transaction>) -> [String: String] {
        ["id": String(result.unsafePayloadValue.id), "signed": result.jwsRepresentation]
    }
}

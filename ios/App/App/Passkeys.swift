import AuthenticationServices
import Capacitor

// Passkeys through the iPhone's own sheet (Face ID, Touch ID or the passcode), for signing back in: the
// same ones the website saves, kept in iCloud Keychain or the person's password app. The browser's way
// (navigator.credentials) doesn't work on the app's pages, as they aren't on the site's address. Takes
// and gives the same JSON as it, so the server can't tell the difference (web/src/lib/native.ts). Needs the
// site in App.entitlements (Associated Domains), and the app in the site's apple-app-site-association
// (server/hosted/passkeys.ts).

@objc(PasskeysPlugin)
public class PasskeysPlugin: CAPPlugin, CAPBridgedPlugin, ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding {
    public let identifier = "PasskeysPlugin"
    public let jsName = "Passkeys"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
    ]

    // The sheet that's up (one at a time), and the call waiting for it. Only touched on the main thread.
    private var call: CAPPluginCall?
    private var controller: ASAuthorizationController?

    /// Saves a new passkey. `options` are the server's, from /register/options.
    @objc func save(_ call: CAPPluginCall) {
        guard let options = call.getObject("options"),
              let rpID = (options["rp"] as? JSObject)?["id"] as? String,
              let challenge = data(options["challenge"]),
              let user = options["user"] as? JSObject,
              let userID = data(user["id"]), let name = user["name"] as? String
        else { return call.reject("The passkey's details are missing") }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
            .createCredentialRegistrationRequest(challenge: challenge, name: name, userID: userID)
        request.userVerificationPreference = .required
        // One already saved on this device: the sheet says so instead of making a second.
        if #available(iOS 17.4, *) {
            let known = (options["excludeCredentials"] as? JSArray ?? []).compactMap { data(($0 as? JSObject)?["id"]) }
            request.excludedCredentials = known.map { .init(credentialID: $0) }
        }
        show(request, for: call)
    }

    /// Signs the server's challenge with a passkey the person picks. `options` are from /signin/options.
    @objc func signIn(_ call: CAPPluginCall) {
        guard let options = call.getObject("options"),
              let rpID = options["rpId"] as? String,
              let challenge = data(options["challenge"])
        else { return call.reject("The passkey's details are missing") }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpID)
            .createCredentialAssertionRequest(challenge: challenge)
        request.userVerificationPreference = .required
        show(request, for: call)
    }

    private func show(_ request: ASAuthorizationRequest, for call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.controller?.cancel()
            self.call?.reject("canceled", "canceled")
            self.call = call
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.controller = controller
            controller.performRequests()
        }
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        bridge?.webView?.window ?? UIWindow()
    }

    public func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        guard controller === self.controller else { return }
        if let made = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
           let attestation = made.rawAttestationObject {
            return finish {
                $0.resolve(self.answer(made.credentialID, [
                    "clientDataJSON": self.text(made.rawClientDataJSON),
                    "attestationObject": self.text(attestation),
                    "transports": ["internal", "hybrid"],
                ]))
            }
        }
        if let used = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
           let authenticator = used.rawAuthenticatorData, let signature = used.signature {
            var response: JSObject = [
                "clientDataJSON": text(used.rawClientDataJSON),
                "authenticatorData": text(authenticator),
                "signature": text(signature),
            ]
            if let user = used.userID { response["userHandle"] = text(user) }
            return finish { $0.resolve(self.answer(used.credentialID, response)) }
        }
        finish { $0.reject("The iPhone didn't give a passkey") }
    }

    public func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        // One replaced by a newer sheet was already answered.
        guard controller === self.controller else { return }
        // matchedExcludedCredential (iOS 18): this device has one saved for this person already.
        let code = (error as? ASAuthorizationError)?.code
        if code == .canceled { return finish { $0.reject("canceled", "canceled") } }
        if code?.rawValue == 1006 { return finish { $0.reject("This device already has a passkey for you", "exists") } }
        CAPLog.print("Passkey:", error)
        finish { $0.reject("That passkey didn't work. Try again, or sign in another way.", "failed", error) }
    }

    private func finish(_ answer: (CAPPluginCall) -> Void) {
        if let call { answer(call) }
        call = nil
        controller = nil
    }

    /// What the browser's own passkeys answer with.
    private func answer(_ id: Data, _ response: JSObject) -> JSObject {
        [
            "id": text(id), "rawId": text(id), "type": "public-key", "response": response,
            "authenticatorAttachment": "platform", "clientExtensionResults": JSObject(),
        ]
    }

    /// base64url without padding, as passkeys are sent.
    private func text(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func data(_ value: JSValue?) -> Data? {
        guard let text = value as? String else { return nil }
        let plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: plain + String(repeating: "=", count: (4 - plain.count % 4) % 4))
    }
}

import AVFoundation
import Capacitor
import UIKit

// Ways straight into one thing Sprig does: pressing and holding its icon (the list is in Info.plist), and
// its Control Center buttons (ios/App/Controls). What was picked waits (HotActionIntents.swift) until the page is ready for it, as a tap may be what starts Sprig, and the page
// takes it once (web/src/lib/useHotAction.ts). Snap's camera is the app's own: a page may only open one
// from a tap on the page.

@objc(HotActionsPlugin)
public class HotActionsPlugin: CAPPlugin, CAPBridgedPlugin, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    public let identifier = "HotActionsPlugin"
    public let jsName = "HotActions"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "camera", returnType: CAPPluginReturnPromise),
    ]

    // The picture being taken (one at a time).
    private var call: CAPPluginCall?

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(picked), name: HotActions.picked, object: nil)
    }

    @objc private func picked() {
        notifyListeners("picked", data: [:])
    }

    /// The action waiting, if any; it's only given once.
    @objc func take(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let action = HotActions.take() { call.resolve(["action": action]) } else { call.resolve([:]) }
        }
    }

    /// Takes a picture: a JPEG, or nothing when it's closed. Rejects with "denied" (Camera is off for Sprig)
    /// or "unavailable" (no camera here, or something else is in the way).
    @objc func camera(_ call: CAPPluginCall) {
        AVCaptureDevice.requestAccess(for: .video) { allowed in
            DispatchQueue.main.async {
                guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                    return call.reject("There's no camera here.", "unavailable")
                }
                guard allowed else { return call.reject("Sprig may not use the camera.", "denied") }
                guard self.call == nil, let page = self.bridge?.viewController, page.presentedViewController == nil else {
                    return call.reject("The camera can't open now.", "unavailable")
                }
                let picker = UIImagePickerController()
                picker.sourceType = .camera
                picker.delegate = self
                picker.modalPresentationStyle = .fullScreen
                self.call = call
                page.present(picker, animated: true)
            }
        }
    }

    public func imagePickerController(_ picker: UIImagePickerController,
                                      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        let call = self.call
        self.call = nil
        guard let jpeg = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.85) else {
            call?.reject("That picture couldn't be read.", "unavailable")
            return
        }
        call?.resolve(["jpeg": jpeg.base64EncodedString()])
    }

    public func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        call?.resolve([:])
        call = nil
    }
}

import Capacitor
import UIKit
import UserNotifications

// The number on Sprig's app icon (web/src/lib/badges.ts): a grown-up's reminders waiting for them. The server
// sends it with each alert, and on its own when it changes; the app sets it too when it's open, so ticking
// the last one clears it straight away. Shows when alerts are allowed (they ask for badges as well).

@objc(BadgePlugin)
public class BadgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BadgePlugin"
    public let jsName = "Badge"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)]

    @objc func set(_ call: CAPPluginCall) {
        let count = max(0, call.getInt("count") ?? 0)
        DispatchQueue.main.async {
            if #available(iOS 16.0, *) {
                UNUserNotificationCenter.current().setBadgeCount(count) { error in
                    if let error { call.reject(error.localizedDescription) } else { call.resolve() }
                }
            } else {
                UIApplication.shared.applicationIconBadgeNumber = count
                call.resolve()
            }
        }
    }
}

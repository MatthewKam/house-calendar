import Capacitor
import UIKit

// Keeps the screen on while the page wants it (the wall, kid mode, the screen saver, a recipe:
// web/src/lib/useWakeLock.ts). Not in Low Power Mode, even plugged in, and not at 20% battery or less
// unless it's plugged in: then the device sleeps as usual. The page is told as that changes.

@objc(KeepAwakePlugin)
public class KeepAwakePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KeepAwakePlugin"
    public let jsName = "KeepAwake"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)]

    private static let lowBattery: Float = 0.2
    private var wanted = false
    private var told = ""

    override public func load() {
        let changes: [Notification.Name] = [
            UIDevice.batteryLevelDidChangeNotification,
            UIDevice.batteryStateDidChangeNotification,
            .NSProcessInfoPowerStateDidChange,
            UIApplication.didBecomeActiveNotification,
        ]
        for name in changes {
            NotificationCenter.default.addObserver(self, selector: #selector(changed), name: name, object: nil)
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        DispatchQueue.main.async {
            self.wanted = on
            // Only watched while it matters.
            UIDevice.current.isBatteryMonitoringEnabled = on
            call.resolve(["status": self.update()])
        }
    }

    // Low Power Mode's notice can come on any thread.
    @objc private func changed() {
        DispatchQueue.main.async { if self.wanted { self.update() } }
    }

    @discardableResult
    private func update() -> String {
        let status = self.status()
        UIApplication.shared.isIdleTimerDisabled = status == "on"
        if status != told {
            told = status
            notifyListeners("status", data: ["status": status])
        }
        return status
    }

    private func status() -> String {
        guard wanted else { return "off" }
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return "low-power" }
        let device = UIDevice.current
        // Below zero when it isn't known (the simulator): kept on.
        let level = device.batteryLevel
        if device.batteryState == .unplugged, level >= 0, level <= Self.lowBattery { return "low-battery" }
        return "on"
    }
}

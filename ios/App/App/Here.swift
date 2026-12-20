import Capacitor
import CoreLocation

// Where the phone is, roughly, for the weather (web/src/lib/useWeatherHere.ts). The page's own location
// request works inside the app too, but the web view then asks for "localhost", on top of the iPhone's own
// question; this asks once, as Sprig, with the reason in Info.plist (NSLocationWhenInUseUsageDescription).

@objc(HerePlugin)
public class HerePlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    public let identifier = "HerePlugin"
    public let jsName = "Here"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "find", returnType: CAPPluginReturnPromise)]

    private let manager = CLLocationManager()
    /// Waiting for where the phone is (or for the person's answer, the first time).
    private var waiting: [CAPPluginCall] = []

    override public func load() {
        manager.delegate = self
        // A few kilometers is plenty for the weather, and quicker (and kinder) than a precise fix.
        manager.desiredAccuracy = kCLLocationAccuracyThreeKilometers
    }

    @objc func find(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            switch self.manager.authorizationStatus {
            case .denied, .restricted:
                call.reject("Location isn't allowed for Sprig", "denied")
            case .notDetermined:
                self.waiting.append(call)
                self.manager.requestWhenInUseAuthorization()
            default:
                self.waiting.append(call)
                self.manager.requestLocation()
            }
        }
    }

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard !waiting.isEmpty else { return }
        switch manager.authorizationStatus {
        case .notDetermined: return
        case .denied, .restricted: finish { $0.reject("Location isn't allowed for Sprig", "denied") }
        default: manager.requestLocation()
        }
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let at = locations.last?.coordinate else { return }
        finish { $0.resolve(["lat": at.latitude, "lon": at.longitude]) }
    }

    public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        finish { $0.reject("Couldn't find where this phone is", "unavailable") }
    }

    private func finish(_ answer: (CAPPluginCall) -> Void) {
        let calls = waiting
        waiting = []
        calls.forEach(answer)
    }
}

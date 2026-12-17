import Capacitor
import WidgetKit

// The Home Screen's Today widget (ios/App/Controls/TodayWidget.swift) can't load anything itself: the page
// hands it today's and tomorrow's events (web/src/lib/widgetToday.ts), kept in the App Group they share,
// and the widget is told to draw them again.

@objc(WidgetDataPlugin)
public class WidgetDataPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetDataPlugin"
    public let jsName = "WidgetData"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)]

    static let group = "group.com.sprigfamily.app"
    static let key = "today"

    @objc func save(_ call: CAPPluginCall) {
        guard let json = call.getString("json"), let shared = UserDefaults(suiteName: Self.group) else {
            return call.reject("The widget's place isn't there.")
        }
        shared.set(json, forKey: Self.key)
        WidgetCenter.shared.reloadTimelines(ofKind: "com.sprigfamily.app.today")
        call.resolve()
    }
}

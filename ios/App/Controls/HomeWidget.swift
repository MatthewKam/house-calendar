import SwiftUI
import WidgetKit

// Sprig's Home Screen widget: the hot actions as buttons (medium), or only Say it (small). Nothing of the
// family's is on it, so there's nothing to fetch. A button is a link into the app (HotActions.link).

struct Action {
    let name: String
    let words: String
    let icon: String
}

let actions = [
    Action(name: "say", words: "Say it", icon: "sprig.say"),
    Action(name: "snap", words: "Snap it", icon: "sprig.snap"),
    Action(name: "task", words: "Add a task", icon: "sprig.task"),
    Action(name: "list", words: "Add to a list", icon: "sprig.list"),
]

/// Sprig's own colors (web/src/styles/app.css: --bg, --text, --accent), light and dark.
extension Color {
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
                           blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        })
    }
    static let page = Color(light: 0xf6f5f2, dark: 0x141518)
    static let words = Color(light: 0x1d1f23, dark: 0xebe9e4)
    /// Lighter in the dark, to be seen on the tinted circle.
    static let icon = Color(light: 0x146c43, dark: 0x6fd3a0)
    static let sprig = Color(light: 0x146c43, dark: 0x258f5c)
}

struct HomeWidgetEntry: TimelineEntry {
    let date: Date
}

/// It never changes.
struct HomeWidgetProvider: TimelineProvider {
    func placeholder(in context: Context) -> HomeWidgetEntry { HomeWidgetEntry(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping (HomeWidgetEntry) -> Void) {
        completion(HomeWidgetEntry(date: .now))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<HomeWidgetEntry>) -> Void) {
        completion(Timeline(entries: [HomeWidgetEntry(date: .now)], policy: .never))
    }
}

/// An action's icon: Sprig's own (Controls/Icons.xcassets: the brand tile with the action in it) on its own,
/// or one of Apple's in a circle. Say it is filled in, as on the +.
struct Circled: View {
    let action: Action
    let size: CGFloat
    /// Say it filled in (the Quick add widget); the iPad's Today widget has them all alike.
    var sayFilled = true
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        if action.icon.hasPrefix("sprig.") {
            Image(action.icon)
                .resizable()
                .scaledToFit()
                .foregroundStyle(Color.icon)
                .frame(width: size, height: size)
                .widgetAccentable()
        } else {
            circled
        }
    }

    private var circled: some View {
        // Tinted or clear Home Screens draw everything in one color: the icon stays apart from its circle.
        let filled = sayFilled && action.name == "say" && mode == .fullColor
        return Image(systemName: action.icon)
            .font(.system(size: size * 0.4, weight: .semibold))
            .foregroundStyle(filled ? Color.white : Color.icon)
            .frame(width: size, height: size)
            .background(Circle().fill(filled ? Color.sprig : Color.icon.opacity(0.15)))
            .widgetAccentable()
    }
}

struct HomeWidgetView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if family == .systemMedium {
                HStack(spacing: 4) {
                    ForEach(actions, id: \.name) { action in
                        Link(destination: HotActions.link(action.name)) {
                            VStack(spacing: 8) {
                                Circled(action: action, size: 56)
                                Text(action.words)
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(Color.words)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.7)
                            }
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .contentShape(Rectangle())
                        }
                    }
                }
            } else {
                VStack(spacing: 10) {
                    Circled(action: actions[0], size: 76)
                    Text(actions[0].words)
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Color.words)
                }
                .widgetURL(HotActions.link(actions[0].name))
            }
        }
        .containerBackground(Color.page, for: .widget)
    }
}

struct HomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.sprigfamily.app.widget", provider: HomeWidgetProvider()) { _ in
            HomeWidgetView()
        }
        .configurationDisplayName("Quick add")
        .description("Say it, snap it, or add a task or to a list.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

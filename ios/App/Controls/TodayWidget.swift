import SwiftUI
import WidgetKit

// Sprig's Today widget: today's events, the ones still to come (an all-day one all day), as the app last
// handed them over (App/WidgetData.swift, web/src/lib/widgetToday.ts). Tomorrow's come too, so at midnight it
// moves on by itself. A tap opens Sprig.

private let group = "group.com.sprigfamily.app"

struct WidgetEvent: Decodable {
    let title: String
    let allDay: Bool
    /// Milliseconds, as the page has them.
    let start: Double
    let end: Double
    let color: String

    var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
    var endDate: Date { Date(timeIntervalSince1970: end / 1000) }
}

private struct Saved: Decodable {
    struct Day: Decodable {
        let day: String
        let events: [WidgetEvent]
    }
    let days: [Day]
}

/// The day's key as the page writes it (YYYY-MM-DD, this phone's clock).
private func dayKey(_ date: Date) -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
}

private func load() -> Saved? {
    guard let json = UserDefaults(suiteName: group)?.string(forKey: "today"),
          let data = json.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(Saved.self, from: data)
}

struct TodayEntry: TimelineEntry {
    let date: Date
    /// nil: Sprig hasn't said (not opened since the widget came, or signed out).
    let today: [WidgetEvent]?
    let tomorrow: [WidgetEvent]
    /// Some of today's have ended (so it's "Nothing else today", not "Nothing today").
    var someEnded = false
}

struct TodayProvider: TimelineProvider {
    func placeholder(in context: Context) -> TodayEntry {
        let now = Date()
        let at = { (h: Int) in Calendar.current.date(bySettingHour: h, minute: 0, second: 0, of: now)!.timeIntervalSince1970 * 1000 }
        return TodayEntry(date: now, today: [
            WidgetEvent(title: "Swim lesson", allDay: false, start: at(16), end: at(17), color: "#3e63dd"),
            WidgetEvent(title: "Dinner at Grandma's", allDay: false, start: at(18), end: at(20), color: "#e5484d"),
        ], tomorrow: [])
    }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : entry(at: Date(), load()))
    }

    /// What it shows at `date`: that day's events still to come, and the next day's.
    private func entry(at date: Date, _ saved: Saved?) -> TodayEntry {
        let next = Calendar.current.date(byAdding: .day, value: 1, to: date)!
        let all = saved?.days.first { $0.day == dayKey(date) }?.events
        let today = all?.filter { $0.allDay || $0.endDate > date }
        let tomorrow = saved?.days.first { $0.day == dayKey(next) }?.events ?? []
        return TodayEntry(date: date, today: saved?.days.isEmpty == false ? today : nil, tomorrow: tomorrow,
                          someEnded: (all?.count ?? 0) > (today?.count ?? 0))
    }

    // A new entry as each event ends (it leaves the list) and at midnight (tomorrow becomes today).
    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        let now = Date()
        let saved = load()
        let midnight = Calendar.current.startOfDay(for: Calendar.current.date(byAdding: .day, value: 1, to: now)!)
        let ends = (saved?.days.flatMap { $0.events } ?? []).filter { !$0.allDay }.map { $0.endDate }
        let times = ([now, midnight] + ends.filter { $0 > now && $0 < midnight }).sorted()
        let entries = Array(Set(times)).sorted().map { entry(at: $0, saved) }
        // After midnight's, ask again (the app may not have been opened since).
        completion(Timeline(entries: entries, policy: .after(midnight.addingTimeInterval(60))))
    }
}

private extension Color {
    /// "#3e63dd" from the page; Sprig's grey if it can't be read.
    init(hex: String) {
        let value = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x8a8f98
        self.init(red: Double(value >> 16 & 0xff) / 255, green: Double(value >> 8 & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }
    static let muted = Color(light: 0x6b6f76, dark: 0x9a9da3)
}

private let timeFormat: DateFormatter = {
    let f = DateFormatter()
    f.timeStyle = .short
    f.dateStyle = .none
    return f
}()

private func when(_ e: WidgetEvent) -> String { e.allDay ? "All day" : timeFormat.string(from: e.startDate) }

/// One event: its person's color, when, and what.
private struct Row: View {
    let event: WidgetEvent
    let stacked: Bool

    var body: some View {
        HStack(spacing: 8) {
            Capsule()
                .fill(Color(hex: event.color))
                .frame(width: 4)
                .widgetAccentable()
            if stacked {
                VStack(alignment: .leading, spacing: 0) {
                    Text(when(event)).font(.system(size: 11, weight: .medium)).foregroundStyle(Color.muted)
                    Text(event.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.words)
                }
                .lineLimit(1)
            } else {
                Text(when(event))
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Color.muted)
                    .frame(width: 64, alignment: .leading)
                Text(event.title)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Color.words)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct TodayWidgetView: View {
    let entry: TodayEntry
    @Environment(\.widgetFamily) private var family

    private var most: Int {
        switch family {
        case .systemSmall: 3
        case .systemMedium: 4
        default: 10
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: family == .systemSmall ? 6 : 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("Today").font(.system(size: family == .systemSmall ? 15 : 17, weight: .bold)).foregroundStyle(Color.sprig)
                Text(entry.date, format: family == .systemSmall ? .dateTime.weekday(.abbreviated).day() : .dateTime.weekday(.wide).month(.abbreviated).day())
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Color.muted)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            if let today = entry.today {
                if today.isEmpty {
                    Spacer(minLength: 0)
                    Text(entry.someEnded ? "Nothing else today" : "Nothing today").font(.system(size: 14, weight: .semibold)).foregroundStyle(Color.words)
                    if let first = entry.tomorrow.first {
                        Text("Tomorrow: \(first.title), \(when(first).lowercased())")
                            .font(.system(size: 12))
                            .foregroundStyle(Color.muted)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 0)
                } else {
                    ForEach(Array(today.prefix(most).enumerated()), id: \.offset) { _, e in
                        Row(event: e, stacked: family == .systemSmall)
                    }
                    if today.count > most {
                        Text("+\(today.count - most) more").font(.system(size: 12, weight: .medium)).foregroundStyle(Color.muted)
                    }
                    Spacer(minLength: 0)
                }
            } else {
                Spacer(minLength: 0)
                Text("Open Sprig to see today's events.").font(.system(size: 13)).foregroundStyle(Color.muted)
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(Color.page, for: .widget)
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "com.sprigfamily.app.today", provider: TodayProvider()) { entry in
            TodayWidgetView(entry: entry)
        }
        .configurationDisplayName("Today")
        .description("Today's events at a glance.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

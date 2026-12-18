import AppIntents
import SwiftUI
import WidgetKit

// Sprig's Today widget, as the app last handed things over (App/WidgetData.swift, web/src/lib/widgetToday.ts):
// - small: a calendar tile and today's next events;
// - medium: today's events, tonight's recipe and the next list reminder;
// - large: a family overview, today or the rest of the week (its toggle), the recipe and reminder, and each
//   kid's tasks today.
// The week's days come along, so it moves on at midnight by itself. A tap opens Sprig.

private let group = "group.com.sprigfamily.app"
private let weekKey = "todayWidgetWeek"
private let pageKey = "todayWidgetPage"
private let pageDayKey = "todayWidgetPageDay"
private let moreKey = "todayWidgetMoreAt"
/// How long the iPad widget's More row stays before its buttons come back.
private let moreFor: TimeInterval = 5 * 60

struct WidgetEvent: Decodable {
    let title: String
    let allDay: Bool
    /// Milliseconds, as the page has them.
    let start: Double
    let end: Double
    let color: String
    /// Who it's for: "Mia", "Mia, Leo", "Family".
    var who: String? = nil

    var startDate: Date { Date(timeIntervalSince1970: start / 1000) }
    var endDate: Date { Date(timeIntervalSince1970: end / 1000) }
}

struct WidgetRecipe: Decodable {
    let title: String
    let at: Double
    var atDate: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct WidgetReminder: Decodable {
    let list: String
    let title: String
    /// nil: any time today.
    let at: Double?
    let items: Int
    let more: Int
    var atDate: Date? { at.map { Date(timeIntervalSince1970: $0 / 1000) } }
}

struct WidgetKid: Decodable {
    let name: String
    let color: String
    let done: Int
    let due: Int
}

struct WidgetWeather: Decodable {
    struct Hour: Decodable {
        let time: Double
        let temp: Int
        let icon: String
        var date: Date { Date(timeIntervalSince1970: time / 1000) }
    }
    let temp: Int
    let high: Int
    let low: Int
    let icon: String
    let label: String
    let rain: Int
    /// Apple's (WeatherKit), which it asks to be credited.
    let apple: Bool
    let hours: [Hour]
}

struct WidgetSaved: Decodable {
    struct Day: Decodable {
        let day: String
        let events: [WidgetEvent]
    }
    let days: [Day]
    var recipe: WidgetRecipe? = nil
    var reminder: WidgetReminder? = nil
    var kids: [WidgetKid]? = nil
    var weather: WidgetWeather? = nil
}

/// The day's key as the page writes it (YYYY-MM-DD, this phone's clock).
private func dayKey(_ date: Date) -> String {
    let c = Calendar.current.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
}

private func load() -> WidgetSaved? {
    guard let json = UserDefaults(suiteName: group)?.string(forKey: "today"),
          let data = json.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(WidgetSaved.self, from: data)
}

/// What the large widget shows under the cards (Edit Widget).
enum LargeBottom: String, AppEnum {
    case kids, weather
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Under the cards"
    static var caseDisplayRepresentations: [LargeBottom: DisplayRepresentation] = [
        .kids: "Kids' tasks",
        .weather: "Weather",
    ]
}

/// The Today widget's options: press and hold it, Edit Widget.
struct TodayOptions: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Today"
    static var description = IntentDescription("Choose what the large widget shows under tonight's recipe and list reminders.")

    @Parameter(title: "Large widget shows", default: .weather) var bottom: LargeBottom
}

/// The large widget's toggle: today, or the rest of the week.
struct ShowWeekIntent: AppIntent {
    static var title: LocalizedStringResource = "Show today or the week"
    static var isDiscoverable = false

    @Parameter(title: "Week") var week: Bool

    init() {}
    init(week: Bool) { self.week = week }

    func perform() async throws -> some IntentResult {
        let saved = UserDefaults(suiteName: group)
        saved?.set(week, forKey: weekKey)
        // The other view starts at its first set.
        saved?.set(0, forKey: pageKey)
        return .result()
    }
}

/// The arrows under today's events: which set of them shows (a carousel, as a widget can't be swiped). Kept for
/// the day it was picked on, so each morning starts at the first.
struct EventPageIntent: AppIntent {
    static var title: LocalizedStringResource = "Show more of today's events"
    static var isDiscoverable = false

    @Parameter(title: "Page") var page: Int

    init() {}
    init(page: Int) { self.page = page }

    func perform() async throws -> some IntentResult {
        let saved = UserDefaults(suiteName: group)
        saved?.set(page, forKey: pageKey)
        saved?.set(dayKey(Date()), forKey: pageDayKey)
        return .result()
    }
}

/// The iPad widget's More: its row of buttons shows Add a task and Add to a list for a while (or until Back).
struct ShowMoreIntent: AppIntent {
    static var title: LocalizedStringResource = "Show more ways to add"
    static var isDiscoverable = false

    @Parameter(title: "More") var more: Bool

    init() {}
    init(more: Bool) { self.more = more }

    func perform() async throws -> some IntentResult {
        UserDefaults(suiteName: group)?.set(more ? Date().timeIntervalSince1970 : 0, forKey: moreKey)
        return .result()
    }
}

struct TodayEntry: TimelineEntry {
    struct Day {
        let date: Date
        let events: [WidgetEvent]
    }
    let date: Date
    /// nil: Sprig hasn't said (not opened since the widget came, or signed out).
    let today: [WidgetEvent]?
    /// The days after today (the week view, and "Tomorrow: …").
    var later: [Day] = []
    var recipe: WidgetRecipe? = nil
    var reminder: WidgetReminder? = nil
    var kids: [WidgetKid] = []
    /// Some of today's have ended (so it's "Nothing else today", not "Nothing today").
    var someEnded = false
    /// The large one shows the rest of the week.
    var week = false
    /// Which set of today's events shows (the arrows), from 0.
    var page = 0
    /// The iPad one's buttons are on More.
    var more = false
    var weather: WidgetWeather? = nil
    /// The large one shows the weather in place of the kids' tasks (Edit Widget).
    var showWeather = false
}

struct TodayProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TodayEntry { sampleEntry() }

    func snapshot(for options: TodayOptions, in context: Context) async -> TodayEntry {
        var entry = context.isPreview ? sampleEntry() : todayEntry(at: Date(), load())
        entry.showWeather = options.bottom == .weather
        return entry
    }

    // A new entry as each event ends (it leaves the list), as the reminder passes, each hour (the weather's
    // hours move on) and at midnight (tomorrow becomes today).
    func timeline(for options: TodayOptions, in context: Context) async -> Timeline<TodayEntry> {
        let cal = Calendar.current
        let now = Date()
        let saved = load()
        let midnight = cal.startOfDay(for: cal.date(byAdding: .day, value: 1, to: now)!)
        let ends = (saved?.days.flatMap { $0.events } ?? []).filter { !$0.allDay }.map { $0.endDate }
        let reminder = saved?.reminder?.atDate.map { [$0.addingTimeInterval(60)] } ?? []
        let hours = options.bottom == .weather ? (saved?.weather?.hours.map { $0.date.addingTimeInterval(3600) } ?? []) : []
        let moreAt = UserDefaults(suiteName: group)?.double(forKey: moreKey) ?? 0
        let moreEnds = moreAt > 0 ? [Date(timeIntervalSince1970: moreAt + moreFor)] : []
        let times = Set([now, midnight] + (ends + reminder + hours + moreEnds).filter { $0 > now && $0 < midnight })
        let entries = times.sorted().map { at -> TodayEntry in
            var entry = todayEntry(at: at, saved)
            entry.showWeather = options.bottom == .weather
            return entry
        }
        // After midnight's, ask again (the app may not have been opened since).
        return Timeline(entries: entries, policy: .after(midnight.addingTimeInterval(60)))
    }
}

/// What it shows at `date`: that day's events still to come, the days after, and the rest.
func todayEntry(at date: Date, _ saved: WidgetSaved?, week: Bool? = nil) -> TodayEntry {
    let cal = Calendar.current
    let all = saved?.days.first { $0.day == dayKey(date) }?.events
    let today = all?.filter { $0.allDay || $0.endDate > date }
    let later = (1...6).compactMap { n -> TodayEntry.Day? in
        let d = cal.date(byAdding: .day, value: n, to: cal.startOfDay(for: date))!
        guard let day = saved?.days.first(where: { $0.day == dayKey(d) }) else { return nil }
        return TodayEntry.Day(date: d, events: day.events)
    }
    let reminder = saved?.reminder.flatMap { r in (r.atDate.map { $0 >= date } ?? true) ? r : nil }
    let recipe = saved?.recipe.flatMap { cal.isDate($0.atDate, inSameDayAs: date) ? $0 : nil }
    return TodayEntry(
        date: date,
        today: saved?.days.isEmpty == false ? today : nil,
        later: later,
        recipe: recipe,
        reminder: reminder,
        kids: saved?.kids ?? [],
        someEnded: (all?.count ?? 0) > (today?.count ?? 0),
        week: week ?? UserDefaults(suiteName: group)?.bool(forKey: weekKey) ?? false,
        page: UserDefaults(suiteName: group).map { $0.string(forKey: pageDayKey) == dayKey(date) ? $0.integer(forKey: pageKey) : 0 } ?? 0,
        more: UserDefaults(suiteName: group).map { d in
            let at = d.double(forKey: moreKey)
            return at > 0 && date.timeIntervalSince1970 < at + moreFor
        } ?? false,
        // The hours gone by drop off (the app sends this one and the next seven).
        weather: saved?.weather.map { w in
            WidgetWeather(temp: w.temp, high: w.high, low: w.low, icon: w.icon, label: w.label, rain: w.rain, apple: w.apple,
                          hours: w.hours.filter { $0.date.addingTimeInterval(3600) > date })
        }
    )
}

/// What the widget gallery shows.
func sampleEntry(week: Bool = false) -> TodayEntry {
    let cal = Calendar.current
    let now = Date()
    let at = { (d: Int, h: Int, m: Int) -> Double in
        let day = cal.date(byAdding: .day, value: d, to: now)!
        return cal.date(bySettingHour: h, minute: m, second: 0, of: day)!.timeIntervalSince1970 * 1000
    }
    let allDay = { (d: Int) in cal.startOfDay(for: cal.date(byAdding: .day, value: d, to: now)!).timeIntervalSince1970 * 1000 }
    func day(_ n: Int, _ events: [WidgetEvent]) -> TodayEntry.Day {
        TodayEntry.Day(date: cal.startOfDay(for: cal.date(byAdding: .day, value: n, to: now)!), events: events)
    }
    return TodayEntry(
        date: now,
        today: [
            WidgetEvent(title: "Library day", allDay: true, start: allDay(0), end: allDay(1), color: "#e5484d", who: "Mia"),
            WidgetEvent(title: "Swim lesson", allDay: false, start: at(0, 16, 30), end: at(0, 17, 15), color: "#3e63dd", who: "Leo"),
            WidgetEvent(title: "Dinner together", allDay: false, start: at(0, 18, 0), end: at(0, 19, 0), color: "#30a46c", who: "Family"),
        ],
        later: [
            day(1, [WidgetEvent(title: "School concert", allDay: false, start: at(1, 9, 0), end: at(1, 10, 0), color: "#e5484d", who: "Mia")]),
            day(2, [
                WidgetEvent(title: "Soccer", allDay: false, start: at(2, 10, 0), end: at(2, 11, 0), color: "#3e63dd", who: "Leo"),
                WidgetEvent(title: "Grandma visits", allDay: false, start: at(2, 15, 0), end: at(2, 18, 0), color: "#30a46c", who: "Family"),
            ]),
        ],
        recipe: WidgetRecipe(title: "Sheet pan fish tacos", at: at(0, 18, 0)),
        reminder: WidgetReminder(list: "Groceries", title: "Milk", at: at(0, 16, 30), items: 6, more: 1),
        kids: [
            WidgetKid(name: "Mia", color: "#e5484d", done: 2, due: 5),
            WidgetKid(name: "Leo", color: "#3e63dd", done: 1, due: 3),
        ],
        week: week,
        weather: WidgetWeather(temp: 61, high: 64, low: 48, icon: "⛅", label: "Partly cloudy", rain: 10, apple: true, hours: (0..<5).map { n in
            let t = cal.date(byAdding: .hour, value: n, to: now)!
            return WidgetWeather.Hour(time: t.timeIntervalSince1970 * 1000, temp: 61 - n, icon: n < 3 ? "⛅" : "🌙")
        })
    )
}

// MARK: - Look

extension Color {
    /// "#3e63dd" from the page; Sprig's grey if it can't be read.
    init(hex: String) {
        let value = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x8a8f98
        self.init(red: Double(value >> 16 & 0xff) / 255, green: Double(value >> 8 & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }
}

/// The widget's own colours: cream and deep green, with butter and sage cards.
private enum Look {
    static let cream = Color(light: 0xfaf6ec, dark: 0x16190f)
    static let card = Color(light: 0xffffff, dark: 0x22261c)
    static let ink = Color(light: 0x1f3a2a, dark: 0xe8eadf)
    static let soft = Color(light: 0x5d6f62, dark: 0xa3ad9f)
    static let green = Color(light: 0x146c43, dark: 0x6fd3a0)
    static let butter = Color(light: 0xfbe9a8, dark: 0x4a3f12)
    static let butterInk = Color(light: 0x7a5a00, dark: 0xf2d77a)
    static let sage = Color(light: 0xe1eedb, dark: 0x233a2a)
    static let sageInk = Color(light: 0x2f6b45, dark: 0x9fd8b0)
    static let track = Color(light: 0xece6d6, dark: 0x30352a)

    static func serif(_ size: CGFloat) -> Font { .system(size: size, weight: .semibold, design: .serif) }
    static func label(_ size: CGFloat = 10) -> Font { .system(size: size, weight: .bold) }
}

private let timeFormat: DateFormatter = {
    let f = DateFormatter()
    f.timeStyle = .short
    f.dateStyle = .none
    return f
}()

private func clock(_ d: Date) -> String { timeFormat.string(from: d) }
private func when(_ e: WidgetEvent) -> String { e.allDay ? "All day" : clock(e.startDate) }
private func whenWho(_ e: WidgetEvent) -> String { [when(e), e.who].compactMap { $0 }.joined(separator: " · ") }

/// "Groceries · 4:30 PM", or the list alone for any time today.
private func reminderLine(_ r: WidgetReminder) -> String {
    [r.list, r.atDate.map(clock)].compactMap { $0 }.joined(separator: " · ")
}

/// A thin bar in the colour of who it's for.
private struct Bar: View {
    let color: String
    var body: some View {
        RoundedRectangle(cornerRadius: 2).fill(Color(hex: color)).frame(width: 4).widgetAccentable()
    }
}

/// One event, two lines: what, then when and who.
private struct TwoLineRow: View {
    let event: WidgetEvent
    var titleSize: CGFloat = 14
    var body: some View {
        HStack(spacing: 8) {
            Bar(color: event.color)
            VStack(alignment: .leading, spacing: 1) {
                Text(event.title).font(.system(size: titleSize, weight: .semibold)).foregroundStyle(Look.ink)
                Text(whenWho(event)).font(.system(size: titleSize - 3, weight: .medium)).foregroundStyle(Look.soft)
            }
            .lineLimit(1)
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// One event, one line: what, with when on the right.
private struct OneLineRow: View {
    let event: WidgetEvent
    var body: some View {
        HStack(spacing: 8) {
            Bar(color: event.color).frame(height: 16)
            Text(event.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Look.ink).lineLimit(1)
            Spacer(minLength: 4)
            Text(when(event)).font(.system(size: 12, weight: .medium)).foregroundStyle(Look.soft).lineLimit(1)
        }
    }
}

/// A small coloured card: a label, a bold line, a quiet line.
private struct InfoCard: View {
    let label: String
    let title: String
    let detail: String?
    let fill: Color
    let accent: Color
    var compact = false
    /// Nothing to show: a paler card with a dashed edge, holding the place.
    var empty = false
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(Look.label(9)).kerning(0.6).foregroundStyle(accent).lineLimit(1)
            Text(title).font(.system(size: compact ? 12 : 13, weight: .semibold)).foregroundStyle(empty ? Look.soft : Look.ink).lineLimit(2)
            if let detail {
                Text(detail).font(.system(size: 11, weight: .medium)).foregroundStyle(Look.soft).lineLimit(1)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(fill.opacity(empty ? 0.45 : 1)))
        .overlay {
            if empty {
                RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(accent.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
            }
        }
    }
}

private func recipeCard(_ r: WidgetRecipe?, compact: Bool = false) -> InfoCard {
    guard let r else {
        return InfoCard(label: "TONIGHT'S RECIPE", title: "Nothing planned", detail: "Pick one in Sprig", fill: Look.butter, accent: Look.butterInk, compact: compact, empty: true)
    }
    return InfoCard(label: "TONIGHT'S RECIPE", title: r.title, detail: clock(r.atDate), fill: Look.butter, accent: Look.butterInk, compact: compact)
}

private func reminderCard(_ r: WidgetReminder?, compact: Bool = false) -> InfoCard {
    guard let r else {
        return InfoCard(label: "LIST REMINDERS", title: "All clear", detail: "None today", fill: Look.sage, accent: Look.sageInk, compact: compact, empty: true)
    }
    let items = r.items == 1 ? "1 item" : "\(r.items) items"
    let more = r.more == 0 ? nil : r.more == 1 ? "1 more reminder" : "\(r.more) more reminders"
    // Narrow (medium): the list alone, its time beneath.
    let title = compact ? r.list : reminderLine(r)
    let detail = compact
        ? [r.atDate.map(clock) ?? items, more.map { _ in "+\(r.more) more" }].compactMap { $0 }.joined(separator: " · ")
        : [items, more].compactMap { $0 }.joined(separator: " · ")
    return InfoCard(label: "LIST REMINDERS", title: title, detail: detail, fill: Look.sage, accent: Look.sageInk, compact: compact)
}

/// A calendar page: the weekday on butter, the date beneath.
private struct CalendarTile: View {
    let date: Date
    var body: some View {
        VStack(spacing: 0) {
            Text(date, format: .dateTime.weekday(.abbreviated))
                .font(Look.label(10)).textCase(.uppercase).kerning(0.5)
                .foregroundStyle(Look.butterInk)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 3)
                .background(Look.butter)
            Text(date, format: .dateTime.day())
                .font(Look.serif(20)).foregroundStyle(Look.ink)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Look.card)
        }
        .frame(width: 44, height: 46)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Look.track, lineWidth: 1))
    }
}

/// When Sprig hasn't said, or there's nothing.
private struct Quiet: View {
    let entry: TodayEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if entry.today == nil {
                Text("Open Sprig to see today's events.").font(.system(size: 13, weight: .medium)).foregroundStyle(Look.soft)
            } else {
                Text(entry.someEnded ? "Nothing else today" : "Nothing today").font(.system(size: 14, weight: .semibold)).foregroundStyle(Look.ink)
                if let next = entry.later.first(where: { !$0.events.isEmpty }), let first = next.events.first {
                    let day = Calendar.current.isDateInTomorrow(next.date) ? "Tomorrow" : next.date.formatted(.dateTime.weekday(.wide))
                    Text("\(day): \(first.title), \(when(first).lowercased())")
                        .font(.system(size: 12, weight: .medium)).foregroundStyle(Look.soft).lineLimit(2)
                }
            }
        }
    }
}

/// ‹ 1 of 3 ›: the next or last set of today's events, round and round.
private struct Pager: View {
    let page: Int
    let pages: Int

    private func arrow(_ name: String, to: Int) -> some View {
        Button(intent: EventPageIntent(page: (to + pages) % pages)) {
            Image(systemName: name)
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(Look.green)
                .frame(width: 26, height: 18)
                .background(Capsule().fill(Look.track))
        }
        .buttonStyle(.plain)
    }

    var body: some View {
        HStack(spacing: 6) {
            arrow("chevron.left", to: page - 1)
            Text("\(page + 1) of \(pages)").font(.system(size: 11, weight: .semibold)).foregroundStyle(Look.soft).monospacedDigit()
            arrow("chevron.right", to: page + 1)
        }
    }
}

/// Today's events `per` at a time, the arrows under them when there are more.
private struct PagedEvents<Row: View>: View {
    let events: [WidgetEvent]
    let per: Int
    let page: Int
    var spacing: CGFloat = 4
    @ViewBuilder let row: (WidgetEvent) -> Row

    var body: some View {
        let pages = max(1, (events.count + per - 1) / per)
        let at = min(page, pages - 1)
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(events.dropFirst(at * per).prefix(per).enumerated()), id: \.offset) { _, e in row(e) }
            // The arrows stay at the bottom, however many are in the set.
            if pages > 1 {
                Spacer(minLength: 0)
                Pager(page: at, pages: pages)
            }
        }
        .frame(maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Sizes

private struct SmallView: View {
    let entry: TodayEntry
    var body: some View {
        let today = entry.today ?? []
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                CalendarTile(date: entry.date)
                Text("Today").font(Look.serif(22)).foregroundStyle(Look.ink)
                Spacer(minLength: 0)
            }
            if today.isEmpty {
                Spacer(minLength: 0)
                Quiet(entry: entry)
                Spacer(minLength: 0)
            } else {
                PagedEvents(events: today, per: 2, page: entry.page) { TwoLineRow(event: $0, titleSize: 13) }
            }
        }
    }
}

private struct MediumView: View {
    let entry: TodayEntry
    var body: some View {
        let today = entry.today ?? []
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                VStack(alignment: .leading, spacing: -1) {
                    Text(entry.date, format: .dateTime.weekday(.wide).month(.abbreviated).day())
                        .font(Look.label(10)).textCase(.uppercase).kerning(0.6).foregroundStyle(Look.green).lineLimit(1)
                    Text("Today").font(Look.serif(22)).foregroundStyle(Look.ink)
                }
                if today.isEmpty {
                    Spacer(minLength: 0)
                    Quiet(entry: entry)
                    Spacer(minLength: 0)
                } else {
                    PagedEvents(events: today, per: 2, page: entry.page) { TwoLineRow(event: $0, titleSize: 12) }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            VStack(spacing: 6) {
                recipeCard(entry.recipe, compact: true)
                reminderCard(entry.reminder, compact: true)
            }
            .frame(width: 128)
        }
    }
}

/// "DEC 17–20", "DEC 30–JAN 2", or one day.
private func weekRange(from: Date, to last: Date?) -> String {
    let from_ = from.formatted(.dateTime.month(.abbreviated).day())
    guard let last, !Calendar.current.isDate(last, inSameDayAs: from) else { return from_.uppercased() }
    let sameMonth = Calendar.current.isDate(last, equalTo: from, toGranularity: .month)
    let to = sameMonth ? last.formatted(.dateTime.day()) : last.formatted(.dateTime.month(.abbreviated).day())
    return "\(from_)–\(to)".uppercased()
}

/// Today or Week, a tap on the large widget.
private struct WeekToggle: View {
    let week: Bool
    var small = false
    var body: some View {
        HStack(spacing: 2) {
            toggle("Today", on: !week, week: false)
            toggle("Week", on: week, week: true)
        }
        .padding(2)
        .background(Capsule().fill(Look.track))
    }

    private func toggle(_ title: String, on: Bool, week: Bool) -> some View {
        Button(intent: ShowWeekIntent(week: week)) {
            Text(title)
                .font(.system(size: small ? 11 : 12, weight: .semibold))
                .foregroundStyle(on ? Color.white : Look.soft)
                .padding(.horizontal, small ? 7 : 10)
                .padding(.vertical, small ? 4 : 5)
                .background(Capsule().fill(on ? Look.green : Color.clear))
        }
        .buttonStyle(.plain)
    }
}

/// The large one's header: what it shows, and the Today/Week toggle.
private struct OverviewHeader: View {
    let entry: TodayEntry
    let last: Date?

    var body: some View {
        HStack(alignment: .center) {
            VStack(alignment: .leading, spacing: 0) {
                Text(entry.week ? weekRange(from: entry.date, to: last) : entry.date.formatted(.dateTime.weekday(.wide).month(.abbreviated).day()).uppercased())
                    .font(Look.label(10)).kerning(0.6).foregroundStyle(Look.green).lineLimit(1)
                Text(entry.week ? "Rest of the week" : "Today").font(Look.serif(20)).foregroundStyle(Look.ink).lineLimit(1).minimumScaleFactor(0.8)
            }
            Spacer(minLength: 8)
            WeekToggle(week: entry.week)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Look.card))
    }
}

/// A day's name over its events: today's on butter.
private struct DayPill: View {
    let date: Date
    let today: Bool
    var body: some View {
        Text(date, format: .dateTime.weekday(.abbreviated).day())
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(today ? Look.butterInk : Look.soft)
            .padding(.horizontal, today ? 8 : 0)
            .padding(.vertical, 2)
            .background(Capsule().fill(today ? Look.butter : Color.clear))
    }
}

/// The weather now and the next few hours, in place of the kids' tasks.
private struct WeatherRow: View {
    let weather: WidgetWeather?
    /// How many hours across (this one first).
    var hours = 4
    private static let legal = URL(string: "https://developer.apple.com/weatherkit/data-source-attribution/")!

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text("WEATHER").font(Look.label(9)).kerning(0.6).foregroundStyle(Look.green)
                if let w = weather {
                    Text(w.rain >= 30 ? "\(w.label) · \(w.rain)% rain" : w.label)
                        .font(.system(size: 10, weight: .medium)).foregroundStyle(Look.soft).lineLimit(1)
                }
                Spacer()
                // Apple asks for its name, linked to its data sources, wherever its weather shows.
                if weather?.apple == true {
                    Link(destination: Self.legal) {
                        Text("\u{F8FF} Weather").font(.system(size: 9, weight: .semibold)).foregroundStyle(Look.soft)
                    }
                }
            }
            if let w = weather {
                HStack(spacing: 10) {
                    Text(w.icon).font(.system(size: 24)).fixedSize()
                    VStack(alignment: .leading, spacing: 0) {
                        Text("\(w.temp)°").font(Look.serif(22)).foregroundStyle(Look.ink)
                        Text("H \(w.high)°  L \(w.low)°").font(.system(size: 10, weight: .medium)).foregroundStyle(Look.soft).lineLimit(1)
                    }
                    .fixedSize()
                    Spacer(minLength: 4)
                    ForEach(Array(w.hours.prefix(hours).enumerated()), id: \.offset) { i, h in
                        VStack(spacing: 1) {
                            Text(i == 0 ? "Now" : h.date.formatted(.dateTime.hour()))
                                .font(.system(size: 9, weight: .semibold)).foregroundStyle(Look.soft).lineLimit(1)
                            Text(h.icon).font(.system(size: 13))
                            Text("\(h.temp)°").font(.system(size: 11, weight: .semibold)).foregroundStyle(Look.ink)
                        }
                        .frame(width: 32)
                    }
                }
            } else {
                Text("Open Sprig to see the weather.").font(.system(size: 12, weight: .medium)).foregroundStyle(Look.soft)
            }
        }
    }
}

private struct KidRow: View {
    let kid: WidgetKid
    var body: some View {
        HStack(spacing: 8) {
            Text(kid.name).font(.system(size: 12, weight: .semibold)).foregroundStyle(Look.ink).frame(width: 60, alignment: .leading).lineLimit(1)
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Look.track)
                    Capsule().fill(Color(hex: kid.color)).widgetAccentable()
                        .frame(width: kid.due == 0 ? 0 : g.size.width * CGFloat(min(kid.done, kid.due)) / CGFloat(kid.due))
                }
            }
            .frame(height: 6)
            Text("\(kid.done) of \(kid.due) done").font(.system(size: 11, weight: .medium)).foregroundStyle(Look.soft)
                .frame(width: 70, alignment: .trailing)
        }
    }
}

/// The header and the events, today's or the week's, in sets of `rows` lines with arrows between them.
private struct OverviewEvents: View {
    let entry: TodayEntry
    let rows: Int

    private struct Shown {
        let date: Date
        let today: Bool
        let events: [WidgetEvent]
    }

    /// The week in sets of up to `rows` lines (a day's name is one too; it comes again atop a set that goes
    /// on with that day). Today is always there, saying so when it has nothing left.
    private func weekPages(rows: Int) -> [[Shown]] {
        let days = [Shown(date: entry.date, today: true, events: entry.today ?? [])]
            + entry.later.filter { !$0.events.isEmpty }.map { Shown(date: $0.date, today: false, events: $0.events) }
        func split(_ per: Int) -> [[Shown]] {
            var pages: [[Shown]] = [[]]
            var left = per
            for day in days {
                var events = day.events[...]
                repeat {
                    if left < 2 { pages.append([]); left = per }
                    let n = min(events.count, left - 1)
                    pages[pages.count - 1].append(Shown(date: day.date, today: day.today, events: Array(events.prefix(n))))
                    events = events.dropFirst(n)
                    left -= max(n, 1) + 1
                } while !events.isEmpty
            }
            return pages
        }
        let one = split(rows)
        // More than one: a line for the arrows.
        return one.count == 1 ? one : split(rows - 1)
    }

    var body: some View {
        let rows = max(self.rows, 3)
        let pages = entry.week ? weekPages(rows: rows) : []
        let page = min(entry.page, max(pages.count - 1, 0))
        let shown = pages.isEmpty ? [] : pages[page]
        let today = entry.today ?? []
        VStack(alignment: .leading, spacing: 8) {
            OverviewHeader(entry: entry, last: pages.last?.last?.date)
            VStack(alignment: .leading, spacing: 5) {
                if !entry.week && !today.isEmpty {
                    // A row for the arrows, if they're needed.
                    let per = today.count > rows ? rows - 1 : today.count
                    PagedEvents(events: today, per: per, page: entry.page, spacing: 5) { OneLineRow(event: $0) }
                } else if pages.joined().allSatisfy({ $0.events.isEmpty }) {
                    Quiet(entry: entry)
                } else {
                    ForEach(Array(shown.enumerated()), id: \.offset) { _, day in
                        if entry.week { DayPill(date: day.date, today: day.today) }
                        if day.events.isEmpty {
                            Text(entry.someEnded ? "Nothing else today" : "Nothing today")
                                .font(.system(size: 12, weight: .medium)).foregroundStyle(Look.soft)
                        }
                        ForEach(Array(day.events.enumerated()), id: \.offset) { _, e in OneLineRow(event: e) }
                    }
                    // The arrows stay at the bottom, however many lines are in the set.
                    if pages.count > 1 {
                        Spacer(minLength: 0)
                        Pager(page: page, pages: pages.count)
                    }
                }
            }
            .padding(.horizontal, 4)
            .frame(maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

/// Each kid's tasks today.
private struct KidsBlock: View {
    let kids: [WidgetKid]
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("KIDS' TASKS TODAY").font(Look.label(9)).kerning(0.6).foregroundStyle(Look.green)
            ForEach(Array(kids.enumerated()), id: \.offset) { _, k in KidRow(kid: k) }
        }
    }
}

private struct LargeView: View {
    let entry: TodayEntry

    var body: some View {
        let kids = Array(entry.kids.prefix(3))
        VStack(alignment: .leading, spacing: 8) {
            OverviewEvents(entry: entry, rows: 12 - 3 - (entry.showWeather ? 3 : kids.isEmpty ? 0 : kids.count + 1))
            HStack(spacing: 8) {
                recipeCard(entry.recipe)
                reminderCard(entry.reminder)
            }
            .frame(height: 64)
            if entry.showWeather {
                WeatherRow(weather: entry.weather).padding(.horizontal, 4)
            } else if !kids.isEmpty {
                KidsBlock(kids: kids).padding(.horizontal, 4)
            }
        }
    }
}

/// Ways to add, in a row: Say it, Snap it, Add event, Add recipe and More, which swaps in Add a task and Add to
/// a list (a widget can't open a menu). Each a link into the app (HotActions.link, web/src/lib/useHotAction.ts).
private struct QuickButtons: View {
    let more: Bool

    private static let main = [
        Action(name: "say", words: "Say it", icon: "mic.fill"),
        Action(name: "snap", words: "Snap it", icon: "camera.fill"),
        Action(name: "event", words: "Add event", icon: "calendar.badge.plus"),
        Action(name: "recipe", words: "Add recipe", icon: "fork.knife"),
    ]
    private static let others = [
        Action(name: "task", words: "Add a task", icon: "checklist"),
        Action(name: "list", words: "Add to a list", icon: "list.bullet"),
    ]

    private func label(_ action: Action) -> some View {
        VStack(spacing: 4) {
            Circled(action: action, size: 34, sayFilled: false)
            Text(action.words)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(Look.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle())
    }

    var body: some View {
        HStack(spacing: 4) {
            ForEach(more ? Self.others : Self.main, id: \.name) { action in
                Link(destination: HotActions.link(action.name)) { label(action) }
            }
            Button(intent: ShowMoreIntent(more: !more)) {
                label(more ? Action(name: "back", words: "Back", icon: "chevron.left") : Action(name: "more", words: "More", icon: "ellipsis"))
            }
            .buttonStyle(.plain)
        }
    }
}

/// The iPad's extra-large one: the events on the left; the cards, the weather, the kids' tasks and the Quick
/// add buttons on the right.
private struct ExtraLargeView: View {
    let entry: TodayEntry

    var body: some View {
        let kids = Array(entry.kids.prefix(4))
        HStack(alignment: .top, spacing: 16) {
            // As many lines as this iPad's widget has room for (the header takes about three).
            GeometryReader { g in
                OverviewEvents(entry: entry, rows: Int(g.size.height / 21) - 3)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    recipeCard(entry.recipe)
                    reminderCard(entry.reminder)
                }
                .frame(height: 64)
                WeatherRow(weather: entry.weather, hours: 6).padding(.horizontal, 4)
                if !kids.isEmpty { KidsBlock(kids: Array(kids.prefix(3))).padding(.horizontal, 4) }
                Spacer(minLength: 0)
                QuickButtons(more: entry.more)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

struct TodayWidgetView: View {
    let entry: TodayEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            switch family {
            case .systemSmall: SmallView(entry: entry)
            case .systemMedium: MediumView(entry: entry)
            case .systemExtraLarge: ExtraLargeView(entry: entry)
            default: LargeView(entry: entry)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(Look.cream, for: .widget)
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "com.sprigfamily.app.today", intent: TodayOptions.self, provider: TodayProvider()) { entry in
            TodayWidgetView(entry: entry)
        }
        .configurationDisplayName("Today")
        .description("Today's events, tonight's recipe, list reminders, and the kids' tasks or the weather.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .systemExtraLarge])
    }
}

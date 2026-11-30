import Capacitor
import EventKit
import Security

// Sprig lists kept the same as a list in this phone's Reminders, both ways (server/reminderLinks.ts). Only
// the lists that were linked are ever sent. As with the calendars (PhoneCalendars.swift), the sending is all
// here, so it works in the background: when Sprig opens, when Reminders changes while it's open, when iOS
// lets it refresh, and when Sprig wakes it. Each time, Sprig answers with its own changes, which are saved
// with EventKit and reported back. A list that can't be read is sent as lost, never as an empty one.

/** What to send and where: set by the page, kept for background refreshes. */
private struct ReminderSetup: Codable {
    var server: String
    var phone: String
    /// The Reminders list each Sprig list is linked to.
    var links: [String: String]
}

/// One sync at a time: asked for during one, one more runs after it (and answers everyone who asked).
private actor ReminderTurns {
    private var current: Task<Void, Error>?
    private var next: Task<Void, Error>?

    func run(_ work: @escaping @Sendable () async throws -> Void) async throws {
        if let next { return try await next.value }
        guard let running = current else {
            let task = Task { try await work() }
            current = task
            defer { if current == task { current = nil } }
            return try await task.value
        }
        let task = Task {
            _ = await running.result
            self.begin()
            try await work()
        }
        next = task
        try await task.value
        if current == task { current = nil }
    }

    private func begin() {
        current = next
        next = nil
    }
}

enum PhoneReminderSync {
    private static let setupKey = "phoneReminders.setup"
    private static let tokenAccount = "phoneReminders.token"
    /// Ticked reminders are sent this long (shared/reminderLinks.ts).
    private static let tickedDays = 60
    private static let turns = ReminderTurns()
    /// How a sync is going, for the page: "syncing", then "synced" or "failed", and which lists.
    static let progress = Notification.Name("sprigRemindersProgress")

    private static func tell(_ event: String, _ lists: [String], why: String? = nil) {
        var data: [String: Any] = ["event": event, "lists": lists]
        if let why { data["why"] = why }
        DispatchQueue.main.async { NotificationCenter.default.post(name: progress, object: nil, userInfo: data) }
    }

    fileprivate static var setup: ReminderSetup? {
        get { UserDefaults.standard.data(forKey: setupKey).flatMap { try? JSONDecoder().decode(ReminderSetup.self, from: $0) } }
        set { UserDefaults.standard.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: setupKey) }
    }

    /// Whether any list is linked on this phone.
    static var active: Bool { setup.map { !$0.links.isEmpty } ?? false }

    /// The sign-in token, the calendars' own way but kept apart: either can be stopped without the other.
    fileprivate static var token: String? {
        get {
            var out: AnyObject?
            let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: tokenAccount,
                                        kSecReturnData as String: true]
            guard SecItemCopyMatching(query as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
            return String(data: data, encoding: .utf8)
        }
        set {
            let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: tokenAccount]
            SecItemDelete(query as CFDictionary)
            guard let value = newValue?.data(using: .utf8) else { return }
            var add = query
            add[kSecValueData as String] = value
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }

    static var allowed: Bool {
        if #available(iOS 17.0, *) { return EKEventStore.authorizationStatus(for: .reminder) == .fullAccess }
        return EKEventStore.authorizationStatus(for: .reminder) == .authorized
    }

    /// Sends the linked lists, and saves what was changed in Sprig to them. Throws when it couldn't.
    static func send() async throws {
        try await turns.run { try await sendNow() }
    }

    private static func sendNow() async throws {
        guard active, token != nil, let setup else { throw SyncError.notSetUp }
        let all = Array(setup.links.keys)
        tell("syncing", all)
        do {
            let lost = try await syncAll()
            tell("synced", all.filter { !lost.contains($0) })
            if !lost.isEmpty { tell("failed", lost, why: "The list couldn't be read in Reminders.") }
        } catch {
            tell("failed", all, why: error.localizedDescription)
            throw error
        }
    }

    /// Returns the lists that couldn't be read.
    private static func syncAll() async throws -> [String] {
        // What was saved last time but never reached Sprig goes first, or Sprig would hand it out again.
        try await report()
        // A store of its own, so it reads Reminders as it is now.
        let store = EKEventStore()
        let (edits, lost) = try await sendLists(store)
        if !edits.isEmpty {
            for edit in edits { saveEdit(edit, in: store) }
            try await report()
        }
        return lost
    }

    private static func sendLists(_ store: EKEventStore) async throws -> (edits: [[String: Any]], lost: [String]) {
        guard let setup else { throw SyncError.notSetUp }
        var lists: [[String: Any]] = [], lost: [[String: Any]] = []
        for (listId, calendarId) in setup.links {
            guard allowed else {
                lost.append(["listId": listId, "why": "access"])
                continue
            }
            guard let calendar = store.calendars(for: .reminder).first(where: { $0.calendarIdentifier == calendarId }) else {
                lost.append(["listId": listId, "why": "list"])
                continue
            }
            let since = Date(timeIntervalSinceNow: -Double(tickedDays) * 86_400)
            let open = try await fetch(store, store.predicateForIncompleteReminders(
                withDueDateStarting: nil, ending: nil, calendars: [calendar]))
            let ticked = try await fetch(store, store.predicateForCompletedReminders(
                withCompletionDateStarting: since, ending: nil, calendars: [calendar]))
            // Ticked between the two reads, it's in both: the later one counts.
            var items: [String: [String: Any]] = [:]
            for r in open + ticked { items[r.calendarItemIdentifier] = json(r) }
            lists.append(["listId": listId, "items": Array(items.values)])
        }
        // Taken away while they were read: what was read may not be all of it.
        if !lists.isEmpty, !allowed { throw SyncError.unread }

        var body: [String: Any] = ["lists": lists, "lost": lost]
        // A build run from Xcode gets its address from Apple's sandbox (as in Alerts.swift).
        #if DEBUG
            let sandbox = true
        #else
            let sandbox = false
        #endif
        if let wake = PhoneCalendarSync.wakeToken { body["wake"] = ["token": wake, "sandbox": sandbox] }
        let (data, status) = try await request("PUT", "/api/phone-reminders/\(setup.phone)", body)
        guard status < 300, let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let links = answer["links"] as? [[String: Any]]
        else { throw SyncError.refused }
        // Unlinked elsewhere (or the list was deleted): not sent again. Only those just sent, as one may have
        // been linked meanwhile.
        let kept = Set(links.compactMap { $0["listId"] as? String })
        if let now = self.setup {
            var next = now
            next.links = now.links.filter { kept.contains($0.key) || setup.links[$0.key] != $0.value }
            if next.links != now.links { self.setup = next }
        }
        return (answer["edits"] as? [[String: Any]] ?? [], lost.compactMap { $0["listId"] as? String })
    }

    /// nil from EventKit is a failure, not an empty list.
    private static func fetch(_ store: EKEventStore, _ predicate: NSPredicate) async throws -> [EKReminder] {
        let found: [EKReminder]? = await withCheckedContinuation { done in
            store.fetchReminders(matching: predicate) { done.resume(returning: $0) }
        }
        guard let found else { throw SyncError.unread }
        return found
    }

    /// Sends to Sprig; answers with what came back and its status. Throws only when it didn't get there.
    private static func request(_ method: String, _ path: String, _ body: [String: Any]) async throws -> (Data, Int) {
        guard let setup, let token, let url = URL(string: "\(setup.server)\(path)") else { throw SyncError.notSetUp }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    // MARK: A reminder, as the server takes it

    private static func json(_ r: EKReminder) -> [String: Any] {
        [
            "id": r.calendarItemIdentifier,
            "title": String((r.title ?? "").prefix(1000)),
            "done": r.isCompleted,
            "due": due(r) ?? NSNull(),
            "alarm": (r.alarms ?? []).contains(where: timed),
            "changedAt": r.lastModifiedDate.map { fraction.string(from: $0) } ?? NSNull(),
        ]
    }

    /// YYYY-MM-DD, or an instant when it has a time. One with no time zone is on this phone's clock.
    private static func due(_ r: EKReminder) -> Any? {
        guard let c = r.dueDateComponents, let y = c.year, let m = c.month, let d = c.day else { return nil }
        guard c.hour != nil else { return String(format: "%04d-%02d-%02d", y, m, d) }
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = c.timeZone ?? .current
        return gregorian.date(from: c).map { ISO8601DateFormatter().string(from: $0) }
    }

    private static func components(_ due: String) -> DateComponents? {
        let parts = due.split(separator: "-").compactMap { Int($0) }
        if due.count == 10, parts.count == 3 { return DateComponents(year: parts[0], month: parts[1], day: parts[2]) }
        guard let at = fraction.date(from: due) ?? ISO8601DateFormatter().date(from: due) else { return nil }
        var gregorian = Calendar(identifier: .gregorian)
        gregorian.timeZone = .current
        var c = gregorian.dateComponents([.year, .month, .day, .hour, .minute], from: at)
        c.timeZone = .current
        return c
    }

    private static var fraction: ISO8601DateFormatter {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }

    /// An alarm at a time; not one for arriving or leaving somewhere, which Sprig leaves alone.
    private static func timed(_ a: EKAlarm) -> Bool { a.structuredLocation == nil && a.proximity == .none }

    // MARK: Saving changes made in Sprig

    /// What was done with each change, kept until Sprig has it (as PhoneCalendars.swift does).
    private static let doneKey = "phoneReminders.done"
    private static var done: [[String: Any]] {
        get { UserDefaults.standard.array(forKey: doneKey) as? [[String: Any]] ?? [] }
        set { UserDefaults.standard.set(newValue, forKey: doneKey) }
    }

    /// Tells Sprig what was done; forgotten once it has them, or turns them away (4xx: they'd go round forever).
    private static func report() async throws {
        let results = done
        guard !results.isEmpty, let setup else { return }
        let (_, status) = try await request("POST", "/api/phone-reminders/\(setup.phone)/edits", ["results": results.map {
            // Always there for the server (UserDefaults, where they're kept, can't hold a null).
            $0.merging(["reminderId": NSNull()]) { kept, _ in kept }
        }])
        guard status >= 200, status < 500 else { throw SyncError.refused }
        done = []
    }

    private static func saveEdit(_ edit: [String: Any], in store: EKEventStore) {
        guard let id = edit["id"] as? String, let version = edit["version"] as? String else { return }
        var result: [String: Any] = ["id": id, "version": version, "ok": false]
        if let saved = try? apply(edit, in: store) {
            result["ok"] = true
            result["reminderId"] = saved
        } else {
            result["reminderId"] = edit["reminderId"] as? String
        }
        done.append(result)
    }

    /// The change itself. Returns the reminder's id.
    private static func apply(_ edit: [String: Any], in store: EKEventStore) throws -> String {
        let changes = edit["changes"] as? [String: Any] ?? [:]
        let op = edit["op"] as? String
        guard let calendarId = edit["calendarId"] as? String,
              let calendar = store.calendars(for: .reminder).first(where: { $0.calendarIdentifier == calendarId })
        else { throw EditError.noList }
        guard calendar.allowsContentModifications else { throw EditError.readOnly }

        if op == "add" {
            let reminder = EKReminder(eventStore: store)
            reminder.calendar = calendar
            try set(reminder, changes)
            try store.save(reminder, commit: true)
            return reminder.calendarItemIdentifier
        }
        guard let id = edit["reminderId"] as? String else { throw EditError.notFound }
        guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else {
            // Already gone.
            if op == "delete" { return id }
            throw EditError.notFound
        }
        // Moved to another list since: not this one's to change.
        guard reminder.calendar?.calendarIdentifier == calendarId else {
            if op == "delete" { return id }
            throw EditError.notFound
        }
        if op == "delete" {
            try store.remove(reminder, commit: true)
        } else {
            try set(reminder, changes)
            try store.save(reminder, commit: true)
        }
        return id
    }

    /// Only what's sent. A new when takes its timed alarms away: Sprig alerts for it then.
    private static func set(_ reminder: EKReminder, _ changes: [String: Any]) throws {
        if let title = changes["title"] as? String { reminder.title = title }
        if changes.keys.contains("due") {
            let due = try (changes["due"] as? String).map { s -> DateComponents in
                guard let c = components(s) else { throw EditError.badTime }
                return c
            }
            for alarm in reminder.alarms ?? [] where timed(alarm) { reminder.removeAlarm(alarm) }
            // With no when it can't repeat (Reminders' own app drops the repeat too, and EventKit refuses it).
            if due == nil { reminder.recurrenceRules = nil }
            // It can't start after it's due.
            if reminder.startDateComponents != nil { reminder.startDateComponents = due }
            reminder.dueDateComponents = due
        }
        if let done = changes["done"] as? Bool, done != reminder.isCompleted { reminder.isCompleted = done }
    }

    // MARK: While Sprig is open

    private static var watching: NSObjectProtocol?
    private static var watched: EKEventStore?
    private static var soon: DispatchWorkItem?

    /// Sends a moment after Reminders changes (once per run of changes). The sync's own saves come through
    /// too; that sync finds nothing to do and it ends there.
    static func watch() {
        guard watching == nil, allowed else { return }
        let store = EKEventStore()
        watched = store
        watching = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { _ in
            soon?.cancel()
            let work = DispatchWorkItem { Task { try? await send() } }
            soon = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: work)
        }
    }

    static func stop() {
        if let watching { NotificationCenter.default.removeObserver(watching) }
        watching = nil
        watched = nil
        soon?.cancel()
        setup = nil
        token = nil
        done = []
    }

    enum SyncError: LocalizedError {
        case notSetUp, refused, unread
        var errorDescription: String? {
            switch self {
            case .notSetUp: return "No list syncs with this phone's Reminders"
            case .refused: return "Sprig didn't take the reminders. Try again in a minute."
            case .unread: return "Reminders couldn't be read. Try again in a minute."
            }
        }
    }

    enum EditError: Error { case noList, readOnly, notFound, badTime }
}

@objc(PhoneRemindersPlugin)
public class PhoneRemindersPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PhoneRemindersPlugin"
    public let jsName = "PhoneReminders"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "access", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAccess", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "lists", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "makeList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "linked", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "link", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unlink", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncNow", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]
    private var listening: NSObjectProtocol?

    /// The page is told as each sync goes, so it can say so and show what came.
    override public func load() {
        listening = NotificationCenter.default.addObserver(forName: PhoneReminderSync.progress, object: nil, queue: .main) {
            [weak self] note in
            guard let info = note.userInfo, let event = info["event"] as? String else { return }
            self?.notifyListeners(event, data: ["lists": info["lists"] ?? [], "why": info["why"] ?? ""])
        }
    }

    deinit { if let listening { NotificationCenter.default.removeObserver(listening) } }

    /// granted, denied (said no, or not allowed on this phone), or prompt (not asked yet).
    @objc func access(_ call: CAPPluginCall) {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        call.resolve(["access": PhoneReminderSync.allowed ? "granted" : status == .notDetermined ? "prompt" : "denied"])
    }

    @objc func requestAccess(_ call: CAPPluginCall) {
        let store = EKEventStore()
        // Holds on to the store until the person has answered.
        let done: (Bool, Error?) -> Void = { granted, _ in
            withExtendedLifetime(store) { call.resolve(["granted": granted]) }
        }
        if #available(iOS 17.0, *) {
            store.requestFullAccessToReminders(completion: done)
        } else {
            store.requestAccess(to: .reminder, completion: done)
        }
    }

    /// The phone's Reminders lists that can be changed, by account.
    @objc func lists(_ call: CAPPluginCall) {
        guard PhoneReminderSync.allowed else { return call.reject("No access to Reminders") }
        let store = EKEventStore()
        let list = store.calendars(for: .reminder).filter(\.allowsContentModifications).map { c in
            ["id": c.calendarIdentifier, "name": c.title, "account": c.source?.title ?? ""]
        }
        call.resolve(["lists": list])
    }

    /// Makes a list, beside the phone's default one.
    @objc func makeList(_ call: CAPPluginCall) {
        guard PhoneReminderSync.allowed else { return call.reject("No access to Reminders") }
        guard let name = call.getString("name"), !name.isEmpty else { return call.reject("A name is needed") }
        let store = EKEventStore()
        guard let source = store.defaultCalendarForNewReminders()?.source
            ?? store.calendars(for: .reminder).first(where: \.allowsContentModifications)?.source
            ?? store.sources.first(where: { $0.sourceType == .local })
        else { return call.reject("Reminders has no account to make a list in") }
        let list = EKCalendar(for: .reminder, eventStore: store)
        list.title = name
        list.source = source
        do {
            try store.saveCalendar(list, commit: true)
            call.resolve(["id": list.calendarIdentifier, "name": name])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    /// This phone's id with Sprig and what's linked on it, or nothing.
    @objc func linked(_ call: CAPPluginCall) {
        guard let setup = PhoneReminderSync.setup else { return call.resolve([:]) }
        call.resolve(["phone": setup.phone, "links": setup.links])
    }

    /// Links a list (the page has told the server), and sends it straight away.
    @objc func link(_ call: CAPPluginCall) {
        guard let server = call.getString("server"), let phone = call.getString("phone"), let token = call.getString("token"),
              let listId = call.getString("listId"), let calendarId = call.getString("calendarId")
        else { return call.reject("Missing what to link") }
        var setup = PhoneReminderSync.setup ?? ReminderSetup(server: server, phone: phone, links: [:])
        setup.server = server
        setup.phone = phone
        setup.links[listId] = calendarId
        PhoneReminderSync.setup = setup
        PhoneReminderSync.token = token
        sync(call)
    }

    @objc func unlink(_ call: CAPPluginCall) {
        guard let listId = call.getString("listId") else { return call.reject("Missing which list") }
        PhoneReminderSync.setup?.links[listId] = nil
        call.resolve()
    }

    /// Sends now (the page calls it when Sprig opens).
    @objc func syncNow(_ call: CAPPluginCall) {
        if let token = call.getString("token") { PhoneReminderSync.token = token }
        sync(call)
    }

    /// Stops for every list on this phone (signing out).
    @objc func stop(_ call: CAPPluginCall) {
        PhoneReminderSync.stop()
        call.resolve()
    }

    private func sync(_ call: CAPPluginCall) {
        if PhoneReminderSync.active {
            PhoneCalendarSync.askToBeWoken()
            PhoneCalendarSync.scheduleBackground()
            PhoneReminderSync.watch()
        }
        Task {
            do {
                try await PhoneReminderSync.send()
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}

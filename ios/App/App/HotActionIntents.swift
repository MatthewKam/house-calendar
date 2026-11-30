import AppIntents
import Foundation

// In both the app and its Control Center buttons (ios/App/Controls): a button there runs one of these, which
// opens Sprig and, in the app, leaves what was picked for the page.

/// What was picked, waiting for the page.
enum HotActions {
    static let picked = Notification.Name("SprigHotActionPicked")
    /// One nobody took (signed out, say) isn't sprung on them much later.
    private static let keptFor: TimeInterval = 120
    private static var waiting: (action: String, at: Date)?

    /// `type`: an action ("say"), or a shortcut's name for it, from Info.plist ("com.sprigfamily.app.say"). Main thread.
    @discardableResult
    static func pick(_ type: String) -> Bool {
        guard let action = type.split(separator: ".").last else { return false }
        waiting = (String(action), Date())
        NotificationCenter.default.post(name: picked, object: nil)
        return true
    }

    static func take() -> String? {
        defer { waiting = nil }
        guard let waiting, Date().timeIntervalSince(waiting.at) < keptFor else { return nil }
        return waiting.action
    }
}

// From the Lock Screen, iOS unlocks the phone first. Sprig's own rules (the PIN, a kid's screen) come after.

@available(iOS 18, *)
struct SayItIntent: AppIntent {
    static let title: LocalizedStringResource = "Say it"
    static let description = IntentDescription("Opens Sprig, listening.")
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @MainActor func perform() async throws -> some IntentResult {
        HotActions.pick("say")
        return .result()
    }
}

@available(iOS 18, *)
struct SnapIntent: AppIntent {
    static let title: LocalizedStringResource = "Snap a flyer"
    static let description = IntentDescription("Opens Sprig's camera.")
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @MainActor func perform() async throws -> some IntentResult {
        HotActions.pick("snap")
        return .result()
    }
}

@available(iOS 18, *)
struct AddTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Add a task"
    static let description = IntentDescription("Opens Sprig to add a task.")
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @MainActor func perform() async throws -> some IntentResult {
        HotActions.pick("task")
        return .result()
    }
}

@available(iOS 18, *)
struct AddToGroceriesIntent: AppIntent {
    static let title: LocalizedStringResource = "Add to Groceries"
    static let description = IntentDescription("Opens Sprig to add to Groceries.")
    static let openAppWhenRun = true
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @MainActor func perform() async throws -> some IntentResult {
        HotActions.pick("groceries")
        return .result()
    }
}

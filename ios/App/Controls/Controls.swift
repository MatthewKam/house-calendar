import AppIntents
import SwiftUI
import WidgetKit

// Sprig's buttons for Control Center, the Lock Screen and the Action button (iOS 18): the same four as
// pressing and holding the icon (Info.plist). What they do is in App/HotActionIntents.swift.

@main
struct SprigControls: WidgetBundle {
    var body: some Widget {
        SayItControl()
        SnapControl()
        AddTaskControl()
        AddToGroceriesControl()
    }
}

struct SayItControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.say") {
            ControlWidgetButton(action: SayItIntent()) { Label("Say it", systemImage: "mic.fill") }
        }
        .displayName("Say it")
        .description("Tell Sprig what to add.")
    }
}

struct SnapControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.snap") {
            ControlWidgetButton(action: SnapIntent()) { Label("Snap a flyer", systemImage: "camera.fill") }
        }
        .displayName("Snap a flyer")
        .description("Photograph a flyer to add what's on it.")
    }
}

struct AddTaskControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.task") {
            ControlWidgetButton(action: AddTaskIntent()) { Label("Add a task", systemImage: "checklist") }
        }
        .displayName("Add a task")
        .description("Add a task in Sprig.")
    }
}

struct AddToGroceriesControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.groceries") {
            ControlWidgetButton(action: AddToGroceriesIntent()) { Label("Add to Groceries", systemImage: "cart.fill") }
        }
        .displayName("Add to Groceries")
        .description("Add to your Groceries list in Sprig.")
    }
}

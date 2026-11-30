import AppIntents
import SwiftUI
import WidgetKit

// Sprig's buttons for Control Center, the Lock Screen and the Action button (iOS 18): the same four as
// pressing and holding the icon (Info.plist). What they do is in App/HotActionIntents.swift. The Home Screen
// widget, for iOS 17 too, is in HomeWidget.swift.

@main
struct SprigControls: WidgetBundle {
    var body: some Widget {
        HomeWidget()
        if #available(iOS 18, *) {
            SayItControl()
            SnapControl()
            AddTaskControl()
            AddToListControl()
        }
    }
}

@available(iOS 18, *)
struct SayItControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.say") {
            ControlWidgetButton(action: SayItIntent()) { Label("Say it", systemImage: "mic.fill") }
        }
        .displayName("Say it")
        .description("Tell Sprig what to add.")
    }
}

@available(iOS 18, *)
struct SnapControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.snap") {
            ControlWidgetButton(action: SnapIntent()) { Label("Snap it", systemImage: "camera.fill") }
        }
        .displayName("Snap it")
        .description("Photograph a flyer or a recipe to add what's on it.")
    }
}

@available(iOS 18, *)
struct AddTaskControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.task") {
            ControlWidgetButton(action: AddTaskIntent()) { Label("Add a task", systemImage: "checklist") }
        }
        .displayName("Add a task")
        .description("Add a task in Sprig.")
    }
}

@available(iOS 18, *)
struct AddToListControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.sprigfamily.app.control.list") {
            ControlWidgetButton(action: AddToListIntent()) { Label("Add to a list", systemImage: "list.bullet") }
        }
        .displayName("Add to a list")
        .description("Add to one of your lists in Sprig.")
    }
}

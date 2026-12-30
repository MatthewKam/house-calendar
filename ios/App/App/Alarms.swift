import AVFoundation
import AlarmKit
import Capacitor
import SwiftUI
import UIKit

// Cooking timers that ring like the Clock app's alarms (web/src/lib/useTimerAlerts.ts): each running
// timer is a real alarm (AlarmKit, iOS 26 and later), so it's heard with Sprig closed, the phone locked,
// on silent and in a Focus, with Stop on the Lock Screen. A timer paused, moved (+1 min, Restart) or
// stopped moves or takes back its alarm. Older iOS: nothing here, and the server's alert rings instead.
//
// And the in-app chime (ring), played here rather than by the page: the page's own sound follows the
// ring switch, so on silent it's never heard. Played as media mixed with what's on (music keeps going,
// a little quieter), then the phone's sound goes back as it was.

/** What each alarm carries: nothing more than its title (AlarmKit wants a type). */
@available(iOS 26.0, *)
struct SprigAlarm: AlarmMetadata {}

@objc(AlarmsPlugin)
public class AlarmsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AlarmsPlugin"
    public let jsName = "Alarms"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "quiet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ring", returnType: CAPPluginReturnPromise),
    ]

    /** The alarms Sprig set, by "group\nkey": their id and when they ring (ms), kept over restarts. */
    private static let keptKey = "sprig.alarms"
    private struct Kept: Codable {
        var id: UUID
        var at: Double
    }

    private func kept() -> [String: Kept] {
        guard let data = UserDefaults.standard.data(forKey: Self.keptKey),
              let all = try? JSONDecoder().decode([String: Kept].self, from: data) else { return [:] }
        return all
    }

    private func keep(_ all: [String: Kept]) {
        UserDefaults.standard.set(try? JSONEncoder().encode(all), forKey: Self.keptKey)
    }

    /**
     * A group's alarms (a recipe's timers) made to be these: { group, alarms: [{ key, at (ms), title }] }.
     * Ones gone or moved are taken back; new ones set (asking the first time). Answers { status }:
     * on, denied (turned off in Settings), or unavailable (before iOS 26).
     */
    @objc func sync(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return call.resolve(["status": "unavailable"]) }
        let group = call.getString("group") ?? ""
        let wanted = (call.getArray("alarms") as? [[String: Any]] ?? []).compactMap { a -> (String, Double, String)? in
            guard let key = a["key"] as? String, let at = a["at"] as? Double else { return nil }
            return (key, at, (a["title"] as? String) ?? "Timer")
        }
        Task {
            let manager = AlarmManager.shared
            var state = manager.authorizationState
            if state == .notDetermined && !wanted.isEmpty {
                state = (try? await manager.requestAuthorization()) ?? .denied
            }
            var all = self.kept()
            let now = Date().timeIntervalSince1970 * 1000
            let prefix = "\(group)\n"
            let wantedAt = Dictionary(wanted.map { ("\(prefix)\($0.0)", $0.1) }, uniquingKeysWith: { a, _ in a })
            // Gone, moved, or no longer allowed: taken back.
            for (key, k) in all where key.hasPrefix(prefix) && (wantedAt[key] != k.at || state != .authorized) {
                try? manager.cancel(id: k.id)
                all.removeValue(forKey: key)
            }
            guard state == .authorized else {
                self.keep(all)
                return call.resolve(["status": state == .denied ? "denied" : "off"])
            }
            for (key, at, title) in wanted where at > now {
                let full = "\(prefix)\(key)"
                if all[full] != nil { continue }
                let id = UUID()
                do {
                    _ = try await manager.schedule(id: id, configuration: Self.configuration(title: title, at: at))
                    all[full] = Kept(id: id, at: at)
                } catch {
                    // One that can't be set (too many) leaves the server's alert to ring for it.
                }
            }
            self.keep(all)
            call.resolve(["status": "on"])
        }
    }

    /** A group's ringing alarms hushed (Stop pressed in Sprig): the timers stay as they are. */
    @objc func quiet(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else { return call.resolve() }
        let prefix = "\(call.getString("group") ?? "")\n"
        let manager = AlarmManager.shared
        var all = kept()
        let ringing = Set(((try? manager.alarms) ?? []).filter { $0.state == .alerting }.map(\.id))
        for (key, k) in all where key.hasPrefix(prefix) && ringing.contains(k.id) {
            try? manager.stop(id: k.id)
            all.removeValue(forKey: key)
        }
        keep(all)
        call.resolve()
    }

    @available(iOS 26.0, *)
    private static func configuration(title: String, at: Double) -> AlarmManager.AlarmConfiguration<SprigAlarm> {
        let words = LocalizedStringResource(stringLiteral: "⏰ \(title) is done")
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = AlarmPresentation.Alert(title: words)
        } else {
            alert = AlarmPresentation.Alert(
                title: words,
                stopButton: AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.circle")
            )
        }
        let attributes = AlarmAttributes<SprigAlarm>(
            presentation: AlarmPresentation(alert: alert),
            tintColor: Color(red: 0.12, green: 0.42, blue: 0.27)
        )
        return .alarm(schedule: .fixed(Date(timeIntervalSince1970: at / 1000)), attributes: attributes)
    }

    // ---- The in-app chime -------------------------------------------------------------------------

    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var done: DispatchWorkItem?

    /** Three soft beeps, heard on silent too (the music on ducks under them), and a buzz. */
    @objc func ring(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            do {
                try self.beep()
                call.resolve()
            } catch {
                call.reject("No sound: \(error.localizedDescription)")
            }
        }
    }

    private func beep() throws {
        let session = AVAudioSession.sharedInstance()
        // Recording (Say it) has the sound: left alone.
        if session.category == .record || session.category == .playAndRecord { return }
        try session.setCategory(.playback, options: [.mixWithOthers, .duckOthers])
        try session.setActive(true)
        let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!
        let length = 1.1
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(44_100 * length))!
        buffer.frameLength = buffer.frameCapacity
        let samples = buffer.floatChannelData![0]
        for i in 0 ..< Int(buffer.frameLength) {
            let t = Double(i) / 44_100
            // A beep at 0, 0.35 and 0.7 s, each a quarter second, fading in and out (the page's chime).
            let into = t.truncatingRemainder(dividingBy: 0.35)
            let on = t < 1.0 && into < 0.25
            let fade = on ? min(1, into / 0.02) * min(1, (0.25 - into) / 0.05) : 0
            samples[i] = Float(sin(2 * .pi * 880 * t) * 0.35 * fade)
        }
        let engine = self.engine ?? AVAudioEngine()
        let player = self.player ?? AVAudioPlayerNode()
        if self.engine == nil {
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: format)
            self.engine = engine
            self.player = player
        }
        if !engine.isRunning { try engine.start() }
        player.scheduleBuffer(buffer, at: nil, options: .interrupts)
        player.play()
        // Then the sound as it was: following the ring switch again, and the music back up.
        done?.cancel()
        let after = DispatchWorkItem { [weak self] in
            self?.player?.stop()
            self?.engine?.stop()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(.soloAmbient, mode: .default)
        }
        done = after
        DispatchQueue.main.asyncAfter(deadline: .now() + length + 0.2, execute: after)
    }
}

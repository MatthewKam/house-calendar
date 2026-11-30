import AVFoundation
import Capacitor
import Speech

// Say it's listening in the app, with Apple's speech recognition (web/src/lib/speech.ts). On the device
// whenever it can do the language itself; otherwise Apple does it. Sprig only ever gets the words: the
// sound isn't kept or sent to Sprig. One listen at a time, named by the page, so what comes late from one
// that's over is dropped.

@objc(SpeechPlugin)
public class SpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SpeechPlugin"
    public let jsName = "Speech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    /// What's going on now; everything here happens on the main thread.
    private var id: Int?
    private var engine: AVAudioEngine?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var stopping = false

    override public func load() {
        let center = NotificationCenter.default
        // A call or Siri, the microphone changing (headphones), or leaving Sprig: the microphone is let go.
        for name in [AVAudioSession.interruptionNotification, .AVAudioEngineConfigurationChange,
                     UIApplication.didEnterBackgroundNotification] {
            center.addObserver(self, selector: #selector(interrupted(_:)), name: name, object: nil)
        }
    }

    /// `id`: this listen's name. Events: "heard" {id, text, pause}, then one "ended" {id, why}.
    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getInt("id") else { return call.reject("id is missing") }
        let language = call.getString("language") ?? Locale.current.identifier
        DispatchQueue.main.async {
            self.end("stopped")
            self.id = id
            call.resolve()
            SFSpeechRecognizer.requestAuthorization { status in
                AVAudioSession.sharedInstance().requestRecordPermission { microphone in
                    DispatchQueue.main.async {
                        // Closed while it was asking.
                        guard self.id == id else { return }
                        guard status == .authorized, microphone else { return self.end("denied") }
                        self.listen(id, language)
                    }
                }
            }
        }
    }

    /// Done talking: the last words still come, then it ends.
    @objc func stop(_ call: CAPPluginCall) {
        let id = call.getInt("id")
        DispatchQueue.main.async {
            call.resolve()
            guard let id, self.id == id, !self.stopping else { return }
            guard self.task != nil else { return self.end("stopped") }
            self.stopping = true
            self.quiet()
            self.request?.endAudio()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { if self.id == id { self.end("stopped") } }
        }
    }

    /// The sheet closed: nothing more is wanted.
    @objc func cancel(_ call: CAPPluginCall) {
        let id = call.getInt("id")
        DispatchQueue.main.async {
            if let id, self.id == id { self.end("stopped") }
            call.resolve()
        }
    }

    private func listen(_ id: Int, _ language: String, onDevice: Bool = true) {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)) ?? SFSpeechRecognizer() else {
            return end("unavailable")
        }
        guard recognizer.isAvailable || recognizer.supportsOnDeviceRecognition else { return end("unavailable") }
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        let here = onDevice && recognizer.supportsOnDeviceRecognition
        request.requiresOnDeviceRecognition = here
        if #available(iOS 16, *) { request.addsPunctuation = true }

        let engine = AVAudioEngine()
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: .duckOthers)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let format = engine.inputNode.outputFormat(forBus: 0)
            // No microphone to hear with (installing the tap would crash).
            guard format.sampleRate > 0, format.channelCount > 0 else {
                self.engine = engine
                return end("unavailable")
            }
            self.engine = engine
            engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            engine.prepare()
            try engine.start()
        } catch {
            self.engine = engine
            return end("unavailable")
        }
        self.recognizer = recognizer
        self.request = request
        var heard = false
        task = recognizer.recognitionTask(with: request) { result, error in
            DispatchQueue.main.async {
                guard self.id == id else { return }
                if let result {
                    heard = true
                    // After a pause, on-device recognition starts its text again from nothing; the page joins them.
                    self.notifyListeners("heard", data: [
                        "id": id,
                        "text": result.bestTranscription.formattedString,
                        "pause": result.speechRecognitionMetadata != nil,
                    ])
                    if result.isFinal { return self.end("stopped") }
                }
                guard let error = error as NSError? else { return }
                if self.stopping { return self.end("stopped") }
                let why = Self.why(error)
                NSLog("Sprig's listening ended: %@ %ld", error.domain, error.code)
                // The device can do the language but doesn't have it yet (not downloaded, say): Apple's own, once.
                if why == "unavailable", here, !heard {
                    self.quiet()
                    self.task = nil
                    return self.listen(id, language, onDevice: false)
                }
                self.end(why)
            }
        }
        notifyListeners("listening", data: ["id": id])
    }

    private static func why(_ error: NSError) -> String {
        if error.domain == NSURLErrorDomain { return "offline" }
        // 1110: no speech. 203: nothing to make out (with Apple's own recognition).
        if error.domain == "kAFAssistantErrorDomain", error.code == 1110 || error.code == 203 { return "nothing" }
        return "unavailable"
    }

    @objc private func interrupted(_ note: Notification) {
        DispatchQueue.main.async {
            guard self.engine != nil, !self.stopping else { return }
            if note.name == .AVAudioEngineConfigurationChange, note.object as? AVAudioEngine !== self.engine { return }
            if note.name == AVAudioSession.interruptionNotification,
               note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt != AVAudioSession.InterruptionType.began.rawValue { return }
            self.end("interrupted")
        }
    }

    /// The microphone let go, and whatever was playing before may carry on.
    private func quiet() {
        guard let engine else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        self.engine = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        // Back to how the app plays sound, or the page's own would stay silent.
        try? AVAudioSession.sharedInstance().setCategory(.soloAmbient, mode: .default)
    }

    private func end(_ why: String) {
        guard let id else { return }
        self.id = nil
        quiet()
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
        stopping = false
        notifyListeners("ended", data: ["id": id, "why": why])
    }
}

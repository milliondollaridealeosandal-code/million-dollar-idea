import AppKit
import AVFoundation
import Speech

/// Voice mode: listens through the microphone, turns speech into text (on-device when the Mac supports it),
/// and reads replies aloud with the system voice. It listens only between voiceStart and voiceStop.
/// Events go to the page as { type: "voice", event: level|partial|final|state|error, … }.
@MainActor
final class VoiceEngine: NSObject, AVSpeechSynthesizerDelegate {
    private let emit: ([String: Any]) -> Void
    private let audio = AVAudioEngine()
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private let speaker = AVSpeechSynthesizer()
    private var lastText = ""
    private var silenceTimer: Timer?
    private var lastLevelEmit = Date.distantPast
    private(set) var listening = false
    static let silenceSeconds = 1.2

    init(emit: @escaping ([String: Any]) -> Void) {
        self.emit = emit
        super.init()
        speaker.delegate = self
    }

    // MARK: Status and permission

    static func permission(_ status: AVAuthorizationStatus) -> String {
        switch status { case .authorized: return "granted"; case .notDetermined: return "notDetermined"; default: return "denied" }
    }
    static func permission(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
        switch status { case .authorized: return "granted"; case .notDetermined: return "notDetermined"; default: return "denied" }
    }

    func status(locale: String? = nil) -> [String: Any] {
        let r = SFSpeechRecognizer(locale: locale.map(Locale.init(identifier:)) ?? Locale.current) ?? SFSpeechRecognizer()
        var out: [String: Any] = [
            "micPermission": VoiceEngine.permission(AVCaptureDevice.authorizationStatus(for: .audio)),
            "speechPermission": VoiceEngine.permission(SFSpeechRecognizer.authorizationStatus()),
            "available": r?.isAvailable ?? false,
            "onDevice": r?.supportsOnDeviceRecognition ?? false,
            "listening": listening, "speaking": isSpeaking,
            "locale": (r?.locale ?? Locale.current).identifier,
        ]
        if r == nil { out["reason"] = "Speech recognition doesn't support this Mac's language." }
        else if r?.isAvailable == false { out["reason"] = "Speech recognition isn't available right now (it may need a network connection for this language)." }
        return out
    }

    private func requestPermissions() async throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .audio) else { throw BridgeError("Relay isn't allowed to use the microphone. Turn it on in System Settings → Privacy & Security → Microphone.") }
        default: throw BridgeError("Relay isn't allowed to use the microphone. Turn it on in System Settings → Privacy & Security → Microphone.")
        }
        var speech = SFSpeechRecognizer.authorizationStatus()
        if speech == .notDetermined {
            speech = await withCheckedContinuation { c in SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) } }
        }
        guard speech == .authorized else { throw BridgeError("Relay isn't allowed to use speech recognition. Turn it on in System Settings → Privacy & Security → Speech Recognition.") }
    }

    // MARK: Listening

    /// requireOnDevice: refuse to listen rather than send audio to Apple's servers (Cooper's offline mode).
    func start(locale: String?, requireOnDevice: Bool = false) async throws {
        if listening { return }
        if isSpeaking || speaker.isSpeaking { stopSpeaking() }   // the user started talking: stop the reply
        try await requestPermissions()
        guard let r = SFSpeechRecognizer(locale: locale.map(Locale.init(identifier:)) ?? Locale.current) ?? SFSpeechRecognizer(), r.isAvailable else {
            throw BridgeError("Speech recognition isn't available for this language right now.")
        }
        if requireOnDevice && !r.supportsOnDeviceRecognition {
            throw BridgeError("On-device speech recognition isn't available for \(r.locale.identifier) on this Mac, so offline Cooper won't listen. (It never falls back to network speech.)")
        }
        recognizer = r
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if r.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }   // stays on this Mac
        if #available(macOS 13.0, *) { req.addsPunctuation = true }
        request = req
        lastText = ""

        let input = audio.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { throw BridgeError("No microphone is available.") }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            req.append(buffer)
            let level = VoiceEngine.level(buffer)
            let pitch = level > 0.25 ? VoiceEngine.pitch(buffer) : 0
            Task { @MainActor in self?.emitLevel(level, pitch: pitch) }
        }
        audio.prepare()
        do { try audio.start() } catch {
            input.removeTap(onBus: 0)
            throw BridgeError("The microphone couldn't start: \(error.localizedDescription)")
        }
        listening = true
        emit(["type": "voice", "event": "state", "state": "listening", "onDevice": req.requiresOnDeviceRecognition])

        task = r.recognitionTask(with: req) { [weak self] result, error in
            Task { @MainActor in
                guard let self else { return }
                if let result {
                    let text = result.bestTranscription.formattedString
                    if !text.isEmpty, text != self.lastText {
                        self.lastText = text
                        self.emit(["type": "voice", "event": "partial", "text": text])
                        self.armSilence()
                    }
                    if result.isFinal { self.finish(emitFinal: true) }
                } else if let error, self.listening {
                    // "No speech detected" is ordinary: just end quietly.
                    let nsError = error as NSError
                    if !(nsError.domain == "kAFAssistantErrorDomain" && [203, 1110].contains(nsError.code)) {
                        self.emit(["type": "voice", "event": "error", "message": "Speech recognition stopped: \(error.localizedDescription)"])
                    }
                    self.finish(emitFinal: !self.lastText.isEmpty)
                }
            }
        }
    }

    /// After a pause of about 1.2 s, the user is done: send what they said.
    private func armSilence() {
        silenceTimer?.invalidate()
        silenceTimer = Timer.scheduledTimer(withTimeInterval: VoiceEngine.silenceSeconds, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.finish(emitFinal: true) }
        }
    }

    func stop() { finish(emitFinal: !lastText.isEmpty) }

    private func finish(emitFinal: Bool) {
        guard listening else { return }
        listening = false
        silenceTimer?.invalidate(); silenceTimer = nil
        audio.stop()
        audio.inputNode.removeTap(onBus: 0)
        request?.endAudio()
        task?.cancel()
        task = nil; request = nil
        let text = lastText.trimmingCharacters(in: .whitespacesAndNewlines)
        if emitFinal, !text.isEmpty { emit(["type": "voice", "event": "final", "text": text]) }
        emit(["type": "voice", "event": "level", "level": 0])
        emit(["type": "voice", "event": "state", "state": isSpeaking ? "speaking" : "idle"])
    }

    private func emitLevel(_ level: Float, pitch: Float) {
        guard listening, Date().timeIntervalSince(lastLevelEmit) > 0.05 else { return }   // about 20 a second
        lastLevelEmit = Date()
        emit(VoiceEngine.levelEvent(level: level, pitch: pitch, source: "user"))
    }

    /// level 0–1; pitch in Hz (0 when there's no voiced sound) and as 0–1 on a log scale from 80 to 400 Hz.
    static func levelEvent(level: Float, pitch: Float, source: String) -> [String: Any] {
        let norm = pitch > 0 ? max(0, min(1, (log(pitch) - log(80)) / (log(400) - log(80)))) : 0
        return ["type": "voice", "event": "level", "level": Double(level), "pitch": Double(pitch), "pitchLevel": Double(norm), "source": source]
    }

    /// Fundamental frequency by autocorrelation over 70–450 Hz. 0 when the sound isn't clearly voiced.
    nonisolated static func pitch(_ buffer: AVAudioPCMBuffer) -> Float {
        let samples = VoiceEngine.samples(buffer)
        let rate = Float(buffer.format.sampleRate)
        let n = samples.count
        guard rate > 0, n > 256 else { return 0 }
        let minLag = Int(rate / 450), maxLag = min(Int(rate / 70), n / 2)
        guard minLag < maxLag else { return 0 }
        var energy: Float = 0
        for i in 0..<(n - maxLag) { energy += samples[i] * samples[i] }
        guard energy > 0 else { return 0 }
        var corr = [Float](repeating: 0, count: maxLag + 2)
        var best: Float = 0
        for lag in minLag...maxLag {
            var sum: Float = 0
            var i = 0
            while i < n - maxLag { sum += samples[i] * samples[i + lag]; i += 2 }   // every other sample is plenty for speech
            corr[lag] = sum * 2 / energy
            best = max(best, corr[lag])
        }
        guard best > 0.45 else { return 0 }
        // A periodic sound also matches at 2×, 3×… its period. Take the shortest lag that's a peak nearly as strong.
        for lag in minLag...maxLag where corr[lag] >= best * 0.9 && corr[lag] >= corr[lag - 1] && corr[lag] >= corr[lag + 1] {
            return rate / Float(lag)
        }
        return 0
    }

    /// Mono float samples from a float or 16-bit buffer.
    nonisolated static func samples(_ buffer: AVAudioPCMBuffer) -> [Float] {
        let n = Int(buffer.frameLength)
        if let f = buffer.floatChannelData?[0] { return Array(UnsafeBufferPointer(start: f, count: n)) }
        if let i = buffer.int16ChannelData?[0] { return (0..<n).map { Float(i[$0]) / 32768 } }
        if let i = buffer.int32ChannelData?[0] { return (0..<n).map { Float(i[$0]) / 2147483648 } }
        return []
    }

    /// Loudness of a buffer as 0–1 (RMS on a dB scale from -50 dB to 0).
    nonisolated static func level(_ buffer: AVAudioPCMBuffer) -> Float {
        let data = VoiceEngine.samples(buffer)
        guard !data.isEmpty else { return 0 }
        var sum: Float = 0
        for x in data { sum += x * x }
        let rms = sqrt(sum / Float(data.count))
        let db = 20 * log10(max(rms, 0.000_01))
        return max(0, min(1, (db + 50) / 50))
    }

    // MARK: Speaking

    func speak(_ raw: String, locale: String?) throws {
        let text = VoiceEngine.speakable(raw)
        guard !text.isEmpty else { throw BridgeError("Nothing to say.") }
        if listening { finish(emitFinal: false) }   // don't transcribe our own voice
        stopPlayback()
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: locale ?? Locale.current.identifier) ?? AVSpeechSynthesisVoice(language: "en-US")
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate
        // The system voice is rendered into buffers and played here, so each buffer's loudness and pitch can be sent
        // to the orb at the moment it's heard: the orb moves with Relay's own voice.
        generation += 1
        let gen = generation
        var started: Date?
        var playedFrames: Double = 0
        speaker.write(utterance) { [weak self] buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer else { return }
            Task { @MainActor in
                guard let self, gen == self.generation else { return }
                if pcm.frameLength == 0 {   // end of speech
                    let rest = max(0, playedFrames / pcm.format.sampleRate - Date().timeIntervalSince(started ?? Date()))
                    DispatchQueue.main.asyncAfter(deadline: .now() + rest + 0.1) { [weak self] in
                        guard let self, gen == self.generation else { return }
                        self.stopPlayback()
                        self.emit(["type": "voice", "event": "level", "level": 0, "pitch": 0, "pitchLevel": 0, "source": "assistant"])
                        self.emit(["type": "voice", "event": "state", "state": self.listening ? "listening" : "idle", "spoke": true])
                    }
                    return
                }
                if started == nil {
                    guard self.startPlayback(format: pcm.format) else { return }
                    started = Date()
                    self.emit(["type": "voice", "event": "state", "state": "speaking"])
                }
                self.player?.scheduleBuffer(pcm, completionHandler: nil)
                // Split the buffer into ~50 ms slices and send each slice's level and pitch when it plays.
                let rate = pcm.format.sampleRate
                let all = VoiceEngine.samples(pcm)
                let slice = max(256, Int(rate * 0.05))
                var offset = 0
                while offset < all.count {
                    let part = Array(all[offset..<min(all.count, offset + slice)])
                    let lvl = VoiceEngine.level(samples: part)
                    let hz = lvl > 0.2 ? VoiceEngine.pitch(samples: part, rate: Float(rate)) : 0
                    let at = (playedFrames + Double(offset)) / rate - Date().timeIntervalSince(started!)
                    DispatchQueue.main.asyncAfter(deadline: .now() + max(0, at)) { [weak self] in
                        guard let self, gen == self.generation else { return }
                        self.emit(VoiceEngine.levelEvent(level: lvl, pitch: hz, source: "assistant"))
                    }
                    offset += slice
                }
                playedFrames += Double(pcm.frameLength)
            }
        }
    }

    private let speakEngine = AVAudioEngine()
    private var player: AVAudioPlayerNode?
    private var generation = 0

    private func startPlayback(format: AVAudioFormat) -> Bool {
        let node = AVAudioPlayerNode()
        speakEngine.attach(node)
        speakEngine.connect(node, to: speakEngine.mainMixerNode, format: format)
        do { try speakEngine.start() } catch {
            emit(["type": "voice", "event": "error", "message": "Relay couldn't play the reply: \(error.localizedDescription)"])
            return false
        }
        node.play()
        player = node
        return true
    }

    private func stopPlayback() {
        if let player { player.stop(); speakEngine.detach(player) }
        player = nil
        if speakEngine.isRunning { speakEngine.stop() }
    }

    var isSpeaking: Bool { player != nil }

    func stopSpeaking() {
        generation += 1
        speaker.stopSpeaking(at: .immediate)
        stopPlayback()
        emit(["type": "voice", "event": "level", "level": 0, "pitch": 0, "pitchLevel": 0, "source": "assistant"])
        emit(["type": "voice", "event": "state", "state": listening ? "listening" : "idle"])
    }

    nonisolated static func level(samples: [Float]) -> Float {
        guard !samples.isEmpty else { return 0 }
        var sum: Float = 0
        for x in samples { sum += x * x }
        let db = 20 * log10(max(sqrt(sum / Float(samples.count)), 0.000_01))
        return max(0, min(1, (db + 50) / 50))
    }

    nonisolated static func pitch(samples: [Float], rate: Float) -> Float {
        let format = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1)!
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count)) else { return 0 }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { src in buffer.floatChannelData![0].update(from: src.baseAddress!, count: samples.count) }
        return pitch(buffer)
    }

    /// Markdown and links stripped, at most about 600 characters, so replies sound like speech.
    static func speakable(_ text: String) -> String {
        var s = text
        s = s.replacingOccurrences(of: "```[\\s\\S]*?```", with: " (code omitted) ", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\[([^\\]]+)\\]\\([^)]+\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "https?://\\S+", with: "a link", options: .regularExpression)
        s = s.replacingOccurrences(of: "[#*_`>|~]", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        if s.count > 600 {
            let cut = s.prefix(600)
            s = cut.range(of: ".", options: .backwards).map { String(cut[..<$0.upperBound]) } ?? String(cut) + "…"
        }
        return s
    }

    // Speech is rendered to buffers and played by Relay's own player, so its playback (not the synthesizer, which
    // finishes rendering early) decides when speaking ends.

    func shutdown() {
        if listening { finish(emitFinal: false) }
        stopSpeaking()
    }

    static func openSettings(_ pane: String) {
        let anchor = pane == "speech" ? "Privacy_SpeechRecognition" : "Privacy_Microphone"
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)") { NSWorkspace.shared.open(url) }
    }
}

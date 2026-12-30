import Foundation
import UIKit

/// Empfänger für die WebView (Capacitor-Plugin). Aufrufe auf der Recorder-Queue.
protocol StageRecorderObserver: AnyObject {
    func recorderStatusChanged(_ status: [String: Any])
    func recorderSamples(hex: String)
    func recorderStageEvent(json: String)
}

/// Herzstück der Hintergrund-Aufnahme: verbindet Bluetooth, Rohdaten-Ablage, WP-Engine
/// und Benachrichtigungen. Unabhängig von WebView und Oberfläche, damit iOS die App bei
/// gesperrtem Handy ohne Fenster neu starten kann.
final class StageRecorder {
    static let shared = StageRecorder()

    private enum Keys {
        static let armed = "stageRecorder.armed"
        static let autoStopAt = "stageRecorder.autoStopAt"
        static let startedAt = "stageRecorder.startedAt"
        static let ledger = "stageRecorder.ledger"
        static let activeLaunch = "stageRecorder.activeLaunchMs"
        static let recentEvents = "stageRecorder.recentEvents"
    }

    private let queue = DispatchQueue(label: "de.dragyanalyse.stage-recorder", qos: .userInitiated)
    private let defaults = UserDefaults.standard
    private let log = RecordingLog(directory: RecordingLog.defaultDirectory())
    private let engine = StageEngineHost()
    private let notifier = StageNotifier()
    private let awake = BackgroundTime()
    private lazy var link: DragyLink = {
        let link = DragyLink(queue: self.queue)
        link.delegate = self
        return link
    }()

    private weak var observer: StageRecorderObserver?
    private var config: RecorderConfig?
    private var ledger = FinishLedger()
    private var recentEvents: [String] = []
    private var running = false
    private var appActive = false
    private var ticker: DispatchSourceTimer?
    private var batch: [UInt8] = []
    private var lastBatchAt = Date.distantPast
    private var lastWarningSetAt = Date.distantPast
    private var lastStatusAt = Date.distantPast
    private var batteryWarned = false
    private var engineError: String?

    private init() {
        if let data = defaults.data(forKey: Keys.ledger),
           let stored = try? JSONDecoder().decode(FinishLedger.self, from: data) {
            ledger = stored
        }
        recentEvents = defaults.stringArray(forKey: Keys.recentEvents) ?? []
        if let json = try? String(contentsOf: StageRecorder.configUrl, encoding: .utf8) {
            config = RecorderConfig(json: json)
        }

        engine.onOutput = { [weak self] output in
            guard let self = self else { return }
            self.queue.async { self.handle(output) }
        }
        engine.onError = { [weak self] text in
            guard let self = self else { return }
            self.queue.async {
                self.engineError = text
                self.emitStatus()
            }
        }

        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.setAppActive(true)
        }
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { [weak self] _ in
            self?.setAppActive(false)
        }
    }

    // MARK: Schnittstelle (von jedem Thread)

    func setObserver(_ observer: StageRecorderObserver?) {
        queue.async { self.observer = observer }
    }

    /// Aus didFinishLaunching: setzt eine scharfe Aufnahme fort, auch nach einem
    /// Neustart durch iOS im Hintergrund. Synchron, weil iOS die Bluetooth-Zentrale
    /// zur Wiederherstellung sofort beim Start erwartet.
    func resumeIfArmed() {
        queue.sync {
            guard self.defaults.bool(forKey: Keys.armed) else { return }
            if self.stopIfOver(now: Date()) { return }
            self.begin()
        }
    }

    func configure(json: String, completion: @escaping (String?) -> Void) {
        queue.async {
            guard let next = RecorderConfig(json: json) else {
                completion("Konfiguration ist kein gültiges JSON mit rally und courses")
                return
            }
            do {
                try FileManager.default.createDirectory(
                    at: StageRecorder.configUrl.deletingLastPathComponent(),
                    withIntermediateDirectories: true, attributes: RecordingLog.protection)
                try Data(json.utf8).write(
                    to: StageRecorder.configUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            } catch {
                completion("Konfiguration konnte nicht gespeichert werden: \(error.localizedDescription)")
                return
            }

            let changed = self.config?.engineSignature != next.engineSignature
            self.config = next
            let resetSession = next.options.resetSession || self.ledger.rallyId != next.rallyId
            if resetSession {
                self.ledger = FinishLedger(rallyId: next.rallyId, entries: [])
                self.saveLedger()
                self.setActiveLaunch(nil)
                self.recentEvents = []
                self.defaults.removeObject(forKey: Keys.recentEvents)
            }
            let before = self.ledger.completedStageIds
            if let runs = next.knownRuns { self.adopt(runs: runs, untilMs: next.knownUntilMs) }
            let reassigned = before != self.ledger.completedStageIds
            self.link.requiredName = next.options.deviceName
            if next.options.forgetDevice { self.link.forgetDevice() }
            if self.running {
                self.updateAutoStop()
                self.lastWarningSetAt = .distantPast
                if changed || resetSession || reassigned { self.loadEngine() }
            }
            completion(nil)
        }
    }

    func start(completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            if self.running { _ = self.stopIfOver(now: Date()) }
            if !self.running {
                self.defaults.set(true, forKey: Keys.armed)
                self.defaults.set(Date(), forKey: Keys.startedAt)
                self.updateAutoStop()
                self.notifier.requestPermission()
                self.begin()
            }
            completion(self.statusPayload())
        }
    }

    func stop(completion: @escaping () -> Void) {
        queue.async {
            self.end()
            completion()
        }
    }

    func status(completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            var payload = self.statusPayload()
            payload["recentEventsJson"] = "[" + self.recentEvents.joined(separator: ",") + "]"
            let base = payload
            self.notifier.isAllowed { allowed in
                self.engine.snapshot { json in
                    var full = base
                    full["notificationsAllowed"] = allowed
                    full["snapshotJson"] = self.orNull(json)
                    completion(full)
                }
            }
        }
    }

    func recordings(completion: @escaping ([RecordingLog.Item]) -> Void) {
        queue.async { completion(self.log.list()) }
    }

    func read(name: String, offset: Int, length: Int, completion: @escaping (Result<(data: Data, eof: Bool), Error>) -> Void) {
        queue.async { completion(Result { try self.log.read(name: name, offset: offset, length: length) }) }
    }

    func delete(name: String, completion: @escaping (Error?) -> Void) {
        queue.async {
            do {
                try self.log.delete(name: name, recording: self.running)
                completion(nil)
            } catch {
                completion(error)
            }
        }
    }

    // MARK: Ablauf (ab hier nur Recorder-Queue)

    private static var configUrl: URL {
        return RecordingLog.defaultDirectory().deletingLastPathComponent()
            .appendingPathComponent("StageRecorder", isDirectory: true)
            .appendingPathComponent("config.json")
    }

    private func begin() {
        guard !running else { return }
        running = true
        batteryWarned = false
        lastWarningSetAt = .distantPast
        loadEngine()
        link.requiredName = config?.options.deviceName
        link.start()
        refreshLostWarning(now: Date())

        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 1, repeating: 1, leeway: .milliseconds(200))
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        ticker = timer
        emitStatus()
    }

    private func end() {
        defaults.set(false, forKey: Keys.armed)
        notifier.cancelLostWarning()
        guard running else { return }
        flushBatch(now: Date())
        running = false
        ticker?.cancel()
        ticker = nil
        link.stop()
        log.close()
        awake.hold(seconds: 5)
        engine.finish {}
        emitStatus()
    }

    /// Läufe der Oberfläche übernehmen und Ereignisse dort gelöschter Läufe vergessen,
    /// damit sie beim nächsten Nachholen (getStatus) nicht wieder auftauchen.
    private func adopt(runs: [FinishLedger.Entry], untilMs: Double) {
        ledger.adopt(runs: runs, untilMs: untilMs)
        saveLedger()
        let known = ledger.entries
        let bound = (ledger.knownUntilMs ?? 0) + FinishLedger.toleranceMs
        recentEvents = recentEvents.filter { json in
            guard let event = StageEngineHost.parseEvents(json).first,
                  let finish = StageRecorder.finishEntry(of: event), finish.finishMs <= bound else { return true }
            return known.contains { $0.isSameRun(as: finish) }
        }
        defaults.set(recentEvents, forKey: Keys.recentEvents)
    }

    /// Zieldurchfahrt aus einem "finish"- oder "run"-Ereignis; nil bei allen anderen.
    private static func finishEntry(of event: [String: Any]) -> FinishLedger.Entry? {
        func number(_ value: Any?) -> Double? { return (value as? NSNumber)?.doubleValue }
        let isRun = event["type"] as? String == "run"
        guard isRun || event["type"] as? String == "finish" else { return nil }
        let source = isRun ? (event["run"] as? [String: Any] ?? [:]) : event
        guard let courseId = source["courseId"] as? String,
              let finishMs = number(isRun ? source["finishMs"] : source["tMs"]) else { return nil }
        let driveMs = number(source["driveTimeMs"])
        return FinishLedger.Entry(
            stageId: source["stageId"] as? String,
            courseId: courseId,
            launchMs: number(source["launchMs"]) ?? finishMs - (driveMs ?? 0),
            finishMs: finishMs,
            timeMs: number(source["stageTimeMs"]) ?? driveMs,
            provisional: source["provisional"] as? Bool ?? false)
    }

    private func updateAutoStop() {
        let started = defaults.object(forKey: Keys.startedAt) as? Date ?? Date()
        let calendar = Calendar(identifier: .gregorian)
        let end = RecordingWindow.autoStop(
            startedAt: started, dateStart: config?.dateStart, dateEnd: config?.dateEnd, calendar: calendar)
        defaults.set(end, forKey: Keys.autoStopAt)
    }

    /// true, wenn der Rallye-Zeitraum vorbei ist und die Aufnahme beendet wurde.
    private func stopIfOver(now: Date) -> Bool {
        guard let end = defaults.object(forKey: Keys.autoStopAt) as? Date, now >= end else { return false }
        self.end()
        notifier.stoppedAutomatically()
        return true
    }

    private func tick() {
        let now = Date()
        if stopIfOver(now: now) { return }
        if now.timeIntervalSince(lastBatchAt) >= 0.2 { flushBatch(now: now) }
        log.flush(now: now)
        if link.tick(now: now) { awake.hold(seconds: 20) }
        if appActive, now.timeIntervalSince(lastStatusAt) >= 1 { emitStatus() }
    }

    /// Engine frisch aufsetzen und die letzten Rohdaten nachspielen, damit eine
    /// laufende WP einen Neustart der App übersteht.
    private func loadEngine() {
        engineError = nil
        guard let config = config else { return }
        flushBatch(now: Date())
        let nowMs = Date().timeIntervalSince1970 * 1000
        let active = defaults.object(forKey: Keys.activeLaunch) as? Double
        let since = ReplayPlan.startMs(
            nowMs: nowMs, activeLaunchMs: active, knownUntilMs: ledger.knownUntilMs)
        let done = ReplayPlan.completedStages(
            configured: config.completedStageIds, ledger: ledger, replayStartMs: since)
        let tail = log.tail(maxBytes: 24 * 1024 * 1024, modifiedSince: Date(timeIntervalSince1970: since / 1000))
        if !tail.isEmpty { awake.hold(seconds: 25) }
        engine.load(configJson: config.engineJson(completed: done), replay: tail, sinceMs: since)
    }

    private func flushBatch(now: Date) {
        lastBatchAt = now
        guard !batch.isEmpty else { return }
        let bytes = batch
        batch.removeAll(keepingCapacity: true)
        engine.push(bytes)
        if appActive { observer?.recorderSamples(hex: DragyProtocol.hex(bytes)) }
    }

    private func setAppActive(_ active: Bool) {
        queue.async {
            self.appActive = active
            self.link.setAppActive(active)
            if active {
                self.emitStatus()
            } else {
                self.log.flush()
            }
        }
    }

    // MARK: Engine-Ereignisse

    private func handle(_ output: StageEngineHost.Output) {
        for event in output.events {
            switch event["type"] as? String {
            case "launch":
                setActiveLaunch((event["tMs"] as? NSNumber)?.doubleValue)
                if !output.isReplay { forward(event) }
            case "left-start":
                setActiveLaunch(nil)
                if !output.isReplay { forward(event) }
            case "finish":
                handleFinish(event, isReplay: output.isReplay)
            case "run":
                handleRun(event, isReplay: output.isReplay)
            default:
                if !output.isReplay { forward(event) }
            }
        }
    }

    private func handleFinish(_ event: [String: Any], isReplay: Bool) {
        let provisional = event["provisional"] as? Bool ?? false
        if !provisional { setActiveLaunch(nil) }
        // Ohne WP-Zuordnung kann es eine Besichtigungsfahrt sein, ohne Fahrzeit fehlte der
        // Start: Beides klärt erst das "run"-Ereignis wenige Sekunden später.
        guard let entry = StageRecorder.finishEntry(of: event), let driveMs = drive(event),
              entry.stageId != nil || config?.stageNumbers.isEmpty != false else {
            if !isReplay { forward(event) }
            return
        }
        let outcome = notify(entry, driveMs: driveMs, hasOfficialStart: event["stageTimeMs"] is NSNumber)
        if !isReplay || outcome != .duplicate { forward(event) }
    }

    private func handleRun(_ event: [String: Any], isReplay: Bool) {
        setActiveLaunch(nil)
        guard let run = event["run"] as? [String: Any] else { return }
        if run["kind"] as? String != "recce", var entry = StageRecorder.finishEntry(of: event) {
            let startMissing = (run["flags"] as? [String] ?? []).contains("start-missing")
            if startMissing {
                entry.timeMs = nil
                notify(entry, driveMs: nil, hasOfficialStart: false)
            } else if run["status"] as? String == "complete", let driveMs = drive(run) {
                // Meldet nur, wenn der Zieldurchgang neu ist oder korrigiert wurde.
                notify(entry, driveMs: driveMs, hasOfficialStart: run["stageTimeMs"] is NSNumber)
            }
        }
        if !isReplay { forward(event) }
    }

    private func drive(_ source: [String: Any]) -> Double? {
        return (source["driveTimeMs"] as? NSNumber)?.doubleValue
    }

    @discardableResult
    private func notify(_ entry: FinishLedger.Entry, driveMs: Double?, hasOfficialStart: Bool) -> FinishLedger.Outcome {
        let previous = ledger.previousTime(courseId: entry.courseId, beforeLaunchMs: entry.launchMs)
        let outcome = ledger.register(entry)
        if outcome == .duplicate { return outcome }
        saveLedger()

        // Nachträglich erkannte ältere Durchgänge nicht mehr melden.
        let ageMs = Date().timeIntervalSince1970 * 1000 - entry.finishMs
        guard let config = config, config.options.notifyFinish, ageMs < 10 * 60 * 1000 else { return outcome }

        let label = config.label(stageId: entry.stageId, courseId: entry.courseId)
        let id = "\(entry.courseId).\(Int(entry.launchMs / 60_000))"
        guard let time = entry.timeMs, let driveTime = driveMs else {
            notifier.finish(
                id: id, title: RaceText.noTimeTitle(label: label), body: RaceText.noTimeBody,
                sound: config.options.sound)
            return outcome
        }

        // Im Rundkurs kann jede Durchfahrt das Ziel sein: Ton erst beim endgültigen Ergebnis.
        let circuit = config.circuitCourseIds.contains(entry.courseId)
        let audible = circuit ? !entry.provisional : outcome != .confirmed
        var note: String?
        if entry.provisional {
            note = "vorläufig"
        } else if outcome == .updated {
            note = "korrigiert"
        } else if outcome == .confirmed {
            note = "endgültig"
        }
        let previousLabel = previous.map { config.label(stageId: $0.stageId, courseId: $0.courseId) }
        notifier.finish(
            id: id,
            title: RaceText.finishTitle(label: label, timeMs: time),
            body: RaceText.finishBody(
                timeMs: time,
                previousMs: previous?.timeMs ?? config.previousBest[entry.courseId],
                previousLabel: previousLabel,
                driveTimeMs: driveTime,
                hasOfficialStart: hasOfficialStart,
                note: note),
            sound: config.options.sound && audible)
        if appActive, audible {
            if config.options.haptics { notifier.vibrate() }
            if config.options.speech { notifier.speak(RaceText.spoken(label: label, timeMs: time)) }
        }
        return outcome
    }

    private func forward(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        // Die WebView schläft im Hintergrund: Ereignisse zum Nachholen aufheben (getStatus).
        recentEvents.append(json)
        if recentEvents.count > 60 { recentEvents.removeFirst(recentEvents.count - 60) }
        defaults.set(recentEvents, forKey: Keys.recentEvents)
        observer?.recorderStageEvent(json: json)
    }

    private func setActiveLaunch(_ ms: Double?) {
        if let ms = ms {
            defaults.set(ms, forKey: Keys.activeLaunch)
        } else {
            defaults.removeObject(forKey: Keys.activeLaunch)
        }
    }

    private func saveLedger() {
        if let data = try? JSONEncoder().encode(ledger) { defaults.set(data, forKey: Keys.ledger) }
    }

    // MARK: Status und Warnungen

    private func orNull(_ value: Any?) -> Any {
        if let value = value { return value }
        return NSNull()
    }

    private func statusPayload() -> [String: Any] {
        let rate: Double? = link.rateHz.map { ($0 * 10).rounded() / 10 }
        var payload: [String: Any] = [
            "state": running ? link.state.rawValue : LinkState.off.rawValue,
            "deviceName": orNull(link.deviceName),
            "batteryPct": orNull(link.batteryPercent),
            "rateHz": orNull(rate),
            "numSv": orNull(link.lastInfo?.numSv),
            "hAccM": orNull(link.lastInfo?.hAccM),
            "armed": running,
            "recordingName": orNull(log.currentName),
        ]
        if let end = defaults.object(forKey: Keys.autoStopAt) as? Date, running {
            payload["autoStopAtMs"] = (end.timeIntervalSince1970 * 1000).rounded()
        }
        if let text = log.lastError ?? link.message ?? engineError { payload["message"] = text }
        return payload
    }

    private func emitStatus() {
        lastStatusAt = Date()
        observer?.recorderStatusChanged(statusPayload())
    }

    private func refreshLostWarning(now: Date) {
        guard now.timeIntervalSince(lastWarningSetAt) >= 60 else { return }
        lastWarningSetAt = now
        let minutes = config?.options.lostWarnMinutes ?? 10
        let end = defaults.object(forKey: Keys.autoStopAt) as? Date ?? .distantFuture
        if minutes > 0, hasOpenStages(), now.addingTimeInterval(minutes * 60) < end {
            notifier.scheduleLostWarning(minutes: minutes)
        } else {
            notifier.cancelLostWarning()
        }
    }

    /// Nach der letzten WP darf die Dragy ohne Warnung ausgeschaltet werden.
    private func hasOpenStages() -> Bool {
        guard let config = config, !config.stageNumbers.isEmpty else { return true }
        var done = Set(config.completedStageIds)
        for entry in ledger.entries where !entry.provisional {
            if let id = entry.stageId { done.insert(id) }
        }
        return config.stageNumbers.keys.contains { !done.contains($0) }
    }
}

// MARK: - DragyLinkDelegate

extension StageRecorder: DragyLinkDelegate {
    func dragyLinkDidChange(_ link: DragyLink) {
        if link.state != .live { log.flush() }
        if let percent = link.batteryPercent {
            let limit = config?.options.batteryWarnPercent ?? 20
            if percent < limit, !batteryWarned {
                batteryWarned = true
                notifier.batteryLow(percent: percent)
            } else if percent >= limit + 10 {
                batteryWarned = false
            }
        }
        emitStatus()
    }

    func dragyLink(_ link: DragyLink, didReceive bytes: [UInt8]) {
        guard running else { return }
        let now = Date()
        log.append(bytes, now: now)
        batch.append(contentsOf: bytes)
        if now.timeIntervalSince(lastBatchAt) >= 0.2 { flushBatch(now: now) }
        refreshLostWarning(now: now)
    }
}

/// Bittet iOS um ein paar Sekunden Laufzeit, wenn gerade keine Bluetooth-Pakete kommen.
private final class BackgroundTime {
    private var task: UIBackgroundTaskIdentifier = .invalid
    private var generation = 0

    func hold(seconds: Double) {
        DispatchQueue.main.async {
            self.generation += 1
            let current = self.generation
            if self.task == .invalid {
                self.task = UIApplication.shared.beginBackgroundTask(withName: "stage-recorder") { [weak self] in
                    self?.finish()
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
                if self.generation == current { self.finish() }
            }
        }
    }

    private func finish() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

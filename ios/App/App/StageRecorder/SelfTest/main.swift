// Selbsttest der reinen Logik, NICHT Teil des App-Targets. Die CI baut ihn auf macOS:
//   cd ios/App/App/StageRecorder
//   swiftc DragyProtocol.swift NavPvt.swift RecorderPolicy.swift RecorderConfig.swift \
//     RecordingLog.swift StageEngineHost.swift SelfTest/main.swift -o /tmp/st/selftest
//   cp stage-engine.js /tmp/st/ && /tmp/st/selftest [config.json tag.ubx anzahlZiele]
import Foundation

var failures = 0

func check(_ ok: Bool, _ name: String) {
    print(ok ? "ok    \(name)" : "FEHLER \(name)")
    if !ok { failures += 1 }
}

/// NAV-PVT-Frame mit Prüfsumme.
func frame(utcMs: Int, iTow: Int, hAccMm: Int = 900) -> [UInt8] {
    func le(_ value: Int, _ count: Int) -> [UInt8] {
        return (0..<count).map { UInt8((value >> (8 * $0)) & 0xFF) }
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let date = Date(timeIntervalSince1970: Double(utcMs / 1000))
    let c = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
    var p = [UInt8](repeating: 0, count: 92)
    p.replaceSubrange(0..<4, with: le(iTow, 4))
    p.replaceSubrange(4..<6, with: le(c.year!, 2))
    p[6] = UInt8(c.month!)
    p[7] = UInt8(c.day!)
    p[8] = UInt8(c.hour!)
    p[9] = UInt8(c.minute!)
    p[10] = UInt8(c.second!)
    p[11] = 0x07
    p.replaceSubrange(16..<20, with: le((utcMs % 1000) * 1_000_000, 4))
    p[20] = 3
    p[23] = 17
    p.replaceSubrange(40..<44, with: le(hAccMm, 4))
    var body: [UInt8] = [0x01, 0x07, 0x5C, 0x00]
    body.append(contentsOf: p)
    var a: UInt8 = 0
    var b: UInt8 = 0
    for byte in body {
        a = a &+ byte
        b = b &+ a
    }
    var result: [UInt8] = [0xB5, 0x62]
    result.append(contentsOf: body)
    result.append(a)
    result.append(b)
    return result
}

// Protokoll
check(DragyProtocol.handshakeResponse(to: [0x12, 0x34, 9]) ?? [] == [0x12, 0x34, 0x26, 0x10], "Handshake")
check(DragyProtocol.handshakeResponse(to: [0x12]) == nil, "Handshake zu kurz")
check(!DragyProtocol.needsHandshake(name: "DRGLT-1") && DragyProtocol.needsHandshake(name: "DRG70-1"), "Lite ohne Handshake")
check(DragyProtocol.batteryPercent(from: [0, 87]) == 87 && DragyProtocol.batteryPercent(from: [0, 200]) == nil, "Akku")
check(DragyProtocol.hex([0, 0xB5, 0x0F]) == "00b50f", "Hex")

// NAV-PVT
let t0 = 1_798_617_600_000 // 2026-12-30 08:00:00 UTC
var stream: [UInt8] = []
for i in 0..<100 { stream += frame(utcMs: t0 + i * 40, iTow: 1_000_000 + i * 40) }
var scanner = NavPvtScanner()
var infos: [NavPvtInfo] = []
var meter = RateMeter()
for start in stride(from: 0, to: stream.count, by: 37) {
    infos += scanner.push(Array(stream[start..<min(start + 37, stream.count)]))
}
for info in infos { meter.add(iTowMs: info.iTowMs) }
check(infos.count == 100, "Fragmente zusammengesetzt")
check(infos.first?.utcMs == Double(t0) && infos.last?.utcMs == Double(t0 + 3960), "UTC-Zeit")
check(infos.first?.numSv == 17 && infos.first?.hAccM == 0.9, "Satelliten und Genauigkeit")
check(abs((meter.rateHz ?? 0) - 25) < 0.01 && !meter.shouldRequest25Hz(attempts: 0), "25 Hz erkannt")
check(NavPvt.firstOffset(in: [1, 0xB5, 2] + stream, sinceMs: Double(t0 + 400)) == 3 + 1000, "Zuschnitt nach Zeit")
var slow = RateMeter()
for i in 0..<60 { slow.add(iTowMs: Double(i * 100)) }
check(slow.shouldRequest25Hz(attempts: 0) && !slow.shouldRequest25Hz(attempts: 2), "10 Hz erkannt")

// Watchdog
check(LinkWatchdog.decide(secondsSinceConnect: 6, secondsSinceData: nil, handshakeRetries: 0) == .redoHandshake, "Handshake wiederholen")
check(LinkWatchdog.decide(secondsSinceConnect: 6, secondsSinceData: nil, handshakeRetries: 1) == .wait, "nur einmal")
check(LinkWatchdog.decide(secondsSinceConnect: 16, secondsSinceData: nil, handshakeRetries: 1) == .reconnect, "nie Daten")
check(LinkWatchdog.decide(secondsSinceConnect: 900, secondsSinceData: 9, handshakeRetries: 0) == .reconnect, "Strom hängt")

// Zeitraum
var berlin = Calendar(identifier: .gregorian)
berlin.timeZone = TimeZone(identifier: "Europe/Berlin")!
func at(_ day: Int, _ hour: Int) -> Date {
    return berlin.date(from: DateComponents(year: 2027, month: 5, day: day, hour: hour))!
}
func stopAt(_ start: Date) -> Date {
    return RecordingWindow.autoStop(startedAt: start, dateStart: "2027-05-14", dateEnd: "2027-05-15", calendar: berlin)
}
check(stopAt(at(14, 7)) == at(16, 3), "Stopp nach dem letzten Tag")
check(stopAt(at(1, 7)) == at(1, 19), "Test vor der Rallye: 12 h")
check(stopAt(at(20, 7)) == at(20, 19), "Start nach der Rallye: 12 h")

// Dateinamen
let evening = Date(timeIntervalSince1970: 1_798_675_000) // 2026-12-30 23:56:40 UTC
check(LogNaming.fileName(for: evening) == "dragy-2026-12-30.ubx", "Dateiname")
check(!LogNaming.isValid("../dragy-2026-12-30.ubx") && LogNaming.isValid("dragy-2026-12-30.ubx"), "Namensprüfung")
let later = evening.addingTimeInterval(600)
check(!LogNaming.shouldRotate(current: "dragy-2026-12-30.ubx", now: later, secondsSinceLastData: 1), "WP über Mitternacht")
check(LogNaming.shouldRotate(current: "dragy-2026-12-30.ubx", now: later, secondsSinceLastData: 700), "neuer Tag")

// Meldungen und Wiederholung
var ledger = FinishLedger()
func entry(_ stage: String, _ launch: Double, _ time: Double, _ provisional: Bool = false) -> FinishLedger.Entry {
    return FinishLedger.Entry(
        stageId: stage, courseId: "c1", launchMs: launch, finishMs: launch + time, timeMs: time, provisional: provisional)
}
check(ledger.register(entry("wp1", 1_000_000, 312_300, true)) == .new, "Ziel neu")
check(ledger.register(entry("wp1", 1_000_100, 312_300)) == .confirmed, "wird endgültig")
check(ledger.register(entry("wp1", 1_000_000, 312_310)) == .duplicate, "keine Doppelmeldung")
check(ledger.register(entry("wp1", 1_000_000, 312_900)) == .updated, "Zeit korrigiert")
check(ledger.previousTime(courseId: "c1", beforeLaunchMs: 9_000_000)?.stageId == "wp1", "früherer Durchgang")
check(ledger.previousTime(courseId: "c1", beforeLaunchMs: 1_000_000) == nil, "nicht mit sich selbst vergleichen")
check(ReplayPlan.completedStages(configured: ["wp0", "wp1"], ledger: ledger, replayStartMs: 0) == ["wp0"], "WP in der Wiederholung bleibt offen")
check(ReplayPlan.completedStages(configured: [], ledger: ledger, replayStartMs: 2_000_000) == ["wp1"], "ältere WP bleibt erledigt")
let hour: Double = 3_600_000
check(ReplayPlan.startMs(nowMs: 10 * hour, activeLaunchMs: 9 * hour, knownUntilMs: nil) == 9 * hour - 120_000, "laufende WP ganz nachspielen")
check(ReplayPlan.startMs(nowMs: 10 * hour, activeLaunchMs: nil, knownUntilMs: 2 * hour) == 9.25 * hour, "45 min")
check(ReplayPlan.startMs(nowMs: 10 * hour, activeLaunchMs: nil, knownUntilMs: 9.5 * hour) == 9.5 * hour + 2000, "gelöschter Lauf kommt nicht wieder")

// Vorgaben der Oberfläche: WP 1 gelöscht, WP 2 umgehängt, WP 3 kennt sie noch nicht
var adopted = FinishLedger()
for (n, stage) in ["wp1", "wp2", "wp3"].enumerated() { _ = adopted.register(entry(stage, Double(n + 1) * hour, 300_000)) }
var moved = entry("wp1", 2 * hour + 20, 300_000)
moved.finishMs += 15
adopted.adopt(runs: [moved], untilMs: 2 * hour + 300_000)
check(adopted.entries.map { $0.stageId ?? "" } == ["wp1", "wp3"], "Oberfläche hat das letzte Wort")
adopted.adopt(runs: [moved], untilMs: 0)
check(adopted.entries.count == 2 && adopted.knownUntilMs == 2 * hour + 300_000, "bekannter Stand geht nicht zurück")
var missing = entry("wp4", 5 * hour, 0)
missing.timeMs = nil
check(adopted.register(missing) == .new && adopted.register(missing) == .duplicate, "Ziel ohne Zeit nur einmal melden")
check(adopted.previousTime(courseId: "c1", beforeLaunchMs: 9 * hour)?.stageId == "wp3", "Ziel ohne Zeit nicht vergleichen")

// Anlernen
check(DragyProtocol.isKnownModel("DRG70-123ABC") && DragyProtocol.isKnownModel("DRG71-123ABC") && !DragyProtocol.isKnownModel("DRG69-1") && !DragyProtocol.isKnownModel(nil), "Modelle")
check(ScanPolicy.searchesByName(appActive: true, boxKnown: false, secondsSearching: 9), "Ersatzsuche nach Name")
check(!ScanPolicy.searchesByName(appActive: false, boxKnown: false, secondsSearching: 99), "im Hintergrund nur nach Dienst")

// Texte
check(RaceText.time(312_300) == "5:12,3" && RaceText.time(3_723_400) == "1:02:03,4" && RaceText.time(59_960) == "1:00,0", "Zeitformat")
check(RaceText.delta(-3_400) == "−3,4 s" && RaceText.delta(0) == "±0,0 s", "Differenz")
check(RaceText.finishTitle(label: "WP 4", timeMs: 312_300) == "WP 4 – 5:12,3", "Titel")

// Rohdaten-Ablage
let directory = FileManager.default.temporaryDirectory.appendingPathComponent("selftest-\(UUID().uuidString)")
do {
    let log = RecordingLog(directory: directory)
    log.append(Array(stream.prefix(5000)))
    log.close()
    let resumed = RecordingLog(directory: directory)
    resumed.append(Array(stream.dropFirst(5000)))
    let items = resumed.list()
    check(items.count == 1 && items[0].bytes == stream.count, "weiterschreiben nach Neustart")
    let part = try resumed.read(name: items[0].name, offset: 9000, length: 5000)
    check(part.eof && [UInt8](part.data) == Array(stream.suffix(1000)), "stückweise lesen")
    check([UInt8](resumed.tail(maxBytes: 250, modifiedSince: .distantPast)) == Array(stream.suffix(250)), "Endstück")
    check((try? resumed.read(name: "../x", offset: 0, length: 1)) == nil, "kein Pfad nach außen")
    check((try? resumed.delete(name: items[0].name, recording: true)) == nil, "laufende Datei geschützt")
    try resumed.delete(name: items[0].name, recording: false)
    check(resumed.list().isEmpty, "löschen")
} catch {
    check(false, "Ablage: \(error)")
}
try? FileManager.default.removeItem(at: directory)

// Optional: simulierter Rallyetag durch die echte Engine in JavaScriptCore
let arguments = CommandLine.arguments
if arguments.count >= 4, let expected = Int(arguments[3]) {
    let json = (try? String(contentsOfFile: arguments[1], encoding: .utf8)) ?? ""
    let day = (try? Data(contentsOf: URL(fileURLWithPath: arguments[2]))) ?? Data()
    let config = RecorderConfig(json: json)
    check(config != nil, "Konfiguration lesbar")
    let host = StageEngineHost()
    var finishes = 0
    host.onError = { check(false, $0) }
    host.onOutput = { output in
        for event in output.events {
            guard event["type"] as? String == "run", let run = event["run"] as? [String: Any] else { continue }
            if run["status"] as? String == "complete", run["kind"] as? String == "race" { finishes += 1 }
        }
    }
    host.load(configJson: config?.engineJson(completed: []) ?? "{}", replay: day, sinceMs: 0)
    let done = DispatchSemaphore(value: 0)
    host.finish { done.signal() }
    done.wait()
    check(finishes == expected, "Engine: \(finishes) von \(expected) Zieldurchfahrten")
}

print(failures == 0 ? "Alle Selbsttests bestanden." : "\(failures) Selbsttests fehlgeschlagen.")
exit(failures == 0 ? 0 : 1)

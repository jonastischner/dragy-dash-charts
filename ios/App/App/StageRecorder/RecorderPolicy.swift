import Foundation

// Reine Entscheidungslogik der Aufnahme (nur Foundation). Wird in der CI durch
// SelfTest/main.swift auf macOS ausgeführt.

/// Zeitraum, in dem aufgezeichnet wird; danach stoppt die App von selbst.
enum RecordingWindow {
    /// Mindestens 12 h ab Start, sonst bis 3 Uhr nach dem letzten Rallye-Tag.
    /// Liegt die Rallye noch weit in der Zukunft, ist der Start ein Test: nur 12 h.
    static func autoStop(startedAt: Date, dateStart: String?, dateEnd: String?, calendar: Calendar) -> Date {
        let minimum = startedAt.addingTimeInterval(12 * 3600)
        guard let firstDay = day(dateStart, calendar), let lastDay = day(dateEnd ?? dateStart, calendar) else {
            return minimum
        }
        if startedAt < firstDay.addingTimeInterval(-36 * 3600) { return minimum }
        guard let nextDay = calendar.date(byAdding: .day, value: 1, to: lastDay) else { return minimum }
        return max(minimum, nextDay.addingTimeInterval(3 * 3600))
    }

    static func day(_ iso: String?, _ calendar: Calendar) -> Date? {
        let parts = (iso ?? "").prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var components = DateComponents()
        components.year = parts[0]
        components.month = parts[1]
        components.day = parts[2]
        return calendar.date(from: components)
    }
}

/// Dateinamen der Rohdaten: eine Datei je UTC-Tag, `dragy-2026-12-30.ubx`.
enum LogNaming {
    static func fileName(for date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? calendar.timeZone
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "dragy-%04d-%02d-%02d.ubx", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    /// Schützt vor Pfaden wie "../" aus der WebView.
    static func isValid(_ name: String) -> Bool {
        return name.range(of: "^dragy-[0-9]{4}-[0-9]{2}-[0-9]{2}\\.ubx$", options: .regularExpression) != nil
    }

    /// Neue Tagesdatei erst nach einer Pause von 10 min, damit eine WP über
    /// Mitternacht UTC nicht auf zwei Dateien verteilt wird.
    static func shouldRotate(current: String, now: Date, secondsSinceLastData: Double) -> Bool {
        return current != fileName(for: now) && secondsSinceLastData > 600
    }
}

/// Bereits erkannte Zieldurchfahrten. Verhindert doppelte Meldungen nach einem Neustart
/// und liefert die frühere Zeit auf derselben Strecke.
struct FinishLedger: Codable, Equatable {
    struct Entry: Codable, Equatable {
        var stageId: String?
        var courseId: String
        var launchMs: Double
        var finishMs: Double
        /// nil: Ziel erkannt, aber ohne Zeit, weil am Start GPS-Daten fehlten.
        var timeMs: Double?
        var provisional: Bool

        func isSameRun(as other: Entry) -> Bool {
            guard courseId == other.courseId else { return false }
            return abs(launchMs - other.launchMs) < 5000 || abs(finishMs - other.finishMs) < FinishLedger.toleranceMs
        }
    }

    enum Outcome: Equatable {
        case new
        /// Gleiche Zeit, aus vorläufig wurde endgültig.
        case confirmed
        /// Zeit korrigiert.
        case updated
        case duplicate
    }

    /// Native Engine und Oberfläche rechnen getrennt; dieselbe Durchfahrt darf leicht abweichen.
    static let toleranceMs: Double = 2000

    var rallyId: String?
    var entries: [Entry] = []
    /// Bis zu dieser Zieldurchfahrt hat die Oberfläche das letzte Wort (gelöscht, umgehängt).
    var knownUntilMs: Double?

    var completedStageIds: Set<String> {
        return Set(entries.filter { !$0.provisional }.compactMap { $0.stageId })
    }

    /// Übernimmt die Läufe der Oberfläche als maßgeblich. Nur Zieldurchfahrten nach
    /// `untilMs` bleiben stehen, denn von denen weiß die Oberfläche noch nichts.
    mutating func adopt(runs: [Entry], untilMs: Double) {
        let bound = max(untilMs, knownUntilMs ?? 0)
        let newer = entries.filter { entry in
            entry.finishMs > bound + FinishLedger.toleranceMs && !runs.contains { $0.isSameRun(as: entry) }
        }
        entries = (runs + newer).sorted { $0.launchMs < $1.launchMs }
        knownUntilMs = bound
    }

    mutating func register(_ entry: Entry) -> Outcome {
        guard let index = entries.firstIndex(where: { $0.isSameRun(as: entry) }) else {
            entries.append(entry)
            if entries.count > 80 { entries.removeFirst(entries.count - 80) }
            return .new
        }
        let old = entries[index]
        let sameTime: Bool
        if let before = old.timeMs, let after = entry.timeMs {
            sameTime = abs(before - after) < 50
        } else {
            sameTime = old.timeMs == nil && entry.timeMs == nil
        }
        if sameTime && (old.provisional == entry.provisional || !old.provisional) { return .duplicate }
        entries[index] = entry
        return sameTime ? .confirmed : .updated
    }

    /// Letzte endgültige Zeit auf derselben Strecke vor diesem Lauf.
    func previousTime(courseId: String, beforeLaunchMs: Double) -> Entry? {
        return entries
            .filter { $0.courseId == courseId && !$0.provisional && $0.timeMs != nil && $0.launchMs < beforeLaunchMs - 5000 }
            .max { $0.launchMs < $1.launchMs }
    }
}

/// Wiederholung der Rohdaten in eine frische Engine (Neustart durch iOS, neue Strecken).
enum ReplayPlan {
    static let tailMs: Double = 45 * 60 * 1000

    /// 45 min zurück, aber nicht hinter das, was die Oberfläche schon entschieden hat – sonst
    /// käme ein gelöschter Lauf wieder. Läuft gerade eine WP, bis 2 min vor deren Start.
    static func startMs(nowMs: Double, activeLaunchMs: Double?, knownUntilMs: Double?) -> Double {
        let known = knownUntilMs.map { $0 + FinishLedger.toleranceMs } ?? 0
        let usual = max(nowMs - tailMs, known)
        guard let launch = activeLaunchMs, launch > nowMs - 3 * 3600 * 1000, launch > known else { return usual }
        return min(usual, launch - 2 * 60 * 1000)
    }

    /// Erledigte WPs für den Engine-Start. WPs, deren Start in der Wiederholung liegt,
    /// erkennt die Engine erneut – stünden sie schon als erledigt drin, würde der
    /// Durchgang fälschlich der nächsten WP auf derselben Strecke zugeordnet.
    static func completedStages(configured: [String], ledger: FinishLedger, replayStartMs: Double) -> [String] {
        var replayed = Set<String>()
        var done: [String] = []
        for entry in ledger.entries {
            guard let id = entry.stageId else { continue }
            if entry.launchMs >= replayStartMs + 60_000 {
                replayed.insert(id)
            } else if !entry.provisional {
                done.append(id)
            }
        }
        var result: [String] = []
        for id in configured + done where !replayed.contains(id) && !result.contains(id) {
            result.append(id)
        }
        return result
    }
}

/// Texte der Benachrichtigungen.
enum RaceText {
    /// 312_300 → "5:12,3"; ab einer Stunde "1:02:03,4".
    static func time(_ ms: Double) -> String {
        let tenths = Int((max(0, ms) / 100).rounded())
        let seconds = tenths / 10
        let rest = tenths % 10
        let h = seconds / 3600
        let m = seconds / 60 % 60
        let s = seconds % 60
        if h > 0 { return String(format: "%d:%02d:%02d,%d", h, m, s, rest) }
        return String(format: "%d:%02d,%d", m, s, rest)
    }

    /// -3_400 → "−3,4 s", 3_400 → "+3,4 s".
    static func delta(_ ms: Double) -> String {
        let tenths = Int((abs(ms) / 100).rounded())
        let sign = tenths == 0 ? "±" : (ms < 0 ? "−" : "+")
        return "\(sign)\(tenths / 10),\(tenths % 10) s"
    }

    static func finishTitle(label: String, timeMs: Double) -> String {
        return "\(label) – \(time(timeMs))"
    }

    static func noTimeTitle(label: String) -> String {
        return "\(label) – keine Zeit"
    }

    static let noTimeBody = "Am Start fehlten GPS-Daten, deshalb gibt es für diese WP keine Zeit. Das Ziel wurde erkannt."

    static func finishBody(
        timeMs: Double,
        previousMs: Double?,
        previousLabel: String?,
        driveTimeMs: Double,
        hasOfficialStart: Bool,
        note: String?
    ) -> String {
        var parts: [String] = []
        if let note = note { parts.append(note) }
        if let previous = previousMs {
            parts.append("\(delta(timeMs - previous)) zu \(previousLabel ?? "früher") (\(time(previous)))")
        }
        if hasOfficialStart {
            parts.append("ab Losrollen \(time(driveTimeMs))")
        } else {
            parts.append("Zeit ab Losrollen, kein Startraster")
        }
        return parts.joined(separator: " · ")
    }

    static func spoken(label: String, timeMs: Double) -> String {
        let tenths = Int((max(0, timeMs) / 100).rounded())
        return "\(label): \(tenths / 600) Minuten, \(tenths / 10 % 60) Komma \(tenths % 10) Sekunden"
    }
}

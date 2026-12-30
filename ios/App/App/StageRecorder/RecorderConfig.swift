import Foundation

/// Die Teile der Konfiguration, die der native Code selbst braucht. Das vollständige
/// JSON (EngineConfig aus types.ts) geht unverändert an die Engine.
struct RecorderConfig {
    var rallyId: String?
    var dateStart: String?
    var dateEnd: String?
    var stageNumbers: [String: String] = [:]
    var courseNames: [String: String] = [:]
    var circuitCourseIds = Set<String>()
    /// Nur ein Hinweis; maßgeblich sind `knownRuns`, wenn vorhanden.
    var completedStageIds: [String] = []
    /// Alle gewerteten Läufe dieser Rallye laut Oberfläche; nil = nicht mitgeschickt.
    var knownRuns: [FinishLedger.Entry]?
    /// Späteste Zieldurchfahrt, die die Oberfläche kennt (auch wenn der Lauf gelöscht wurde).
    var knownUntilMs: Double = 0
    /// Frühere Bestzeit je Strecke in ms (Vorjahr oder früherer Durchgang).
    var previousBest: [String: Double] = [:]
    var options = Options()

    /// Optionaler Block `options` im configJson.
    struct Options {
        var notifyFinish = true
        var sound = true
        var haptics = true
        var speech = false
        /// 0 = keine Warnung.
        var lostWarnMinutes: Double = 10
        var batteryWarnPercent = 20
        var deviceName: String?
        /// Einmalig beim Aufruf von configure().
        var forgetDevice = false
        var resetSession = false
    }

    private var root: [String: Any]

    init?(json: String) {
        guard let data = json.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let rally = object["rally"] as? [String: Any] else { return nil }
        root = object
        rallyId = rally["id"] as? String
        dateStart = rally["dateStart"] as? String
        dateEnd = rally["dateEnd"] as? String
        for stage in rally["stages"] as? [[String: Any]] ?? [] {
            if let id = stage["id"] as? String { stageNumbers[id] = stage["number"] as? String ?? "WP" }
        }
        for course in object["courses"] as? [[String: Any]] ?? [] {
            guard let id = course["id"] as? String else { continue }
            courseNames[id] = course["name"] as? String ?? "WP"
            if course["kind"] as? String == "circuit" { circuitCourseIds.insert(id) }
        }
        completedStageIds = object["completedStageIds"] as? [String] ?? []
        if let runs = object["completedRuns"] as? [[String: Any]],
           let until = (object["completedUntilMs"] as? NSNumber)?.doubleValue {
            knownRuns = runs.compactMap { RecorderConfig.entry($0) }
            knownUntilMs = until
            completedStageIds = []
        }
        for (id, value) in object["previousBest"] as? [String: Any] ?? [:] {
            if let ms = (value as? NSNumber)?.doubleValue { previousBest[id] = ms }
        }

        let raw = object["options"] as? [String: Any] ?? [:]
        options.notifyFinish = raw["notifyFinish"] as? Bool ?? options.notifyFinish
        options.sound = raw["sound"] as? Bool ?? options.sound
        options.haptics = raw["haptics"] as? Bool ?? options.haptics
        options.speech = raw["speech"] as? Bool ?? options.speech
        options.lostWarnMinutes = (raw["lostWarnMinutes"] as? NSNumber)?.doubleValue ?? options.lostWarnMinutes
        options.batteryWarnPercent = (raw["batteryWarnPercent"] as? NSNumber)?.intValue ?? options.batteryWarnPercent
        options.deviceName = raw["deviceName"] as? String
        options.forgetDevice = raw["forgetDevice"] as? Bool ?? false
        options.resetSession = raw["resetSession"] as? Bool ?? false
    }

    private static func entry(_ run: [String: Any]) -> FinishLedger.Entry? {
        guard let courseId = run["courseId"] as? String,
              let finishMs = (run["finishMs"] as? NSNumber)?.doubleValue else { return nil }
        return FinishLedger.Entry(
            stageId: run["stageId"] as? String,
            courseId: courseId,
            launchMs: (run["launchMs"] as? NSNumber)?.doubleValue ?? finishMs,
            finishMs: finishMs,
            timeMs: (run["timeMs"] as? NSNumber)?.doubleValue,
            provisional: false)
    }

    /// JSON für die Engine mit angepasster Liste erledigter WPs.
    func engineJson(completed: [String]) -> String {
        var object = root
        object["completedStageIds"] = completed
        object["source"] = "dragy"
        object.removeValue(forKey: "options")
        object.removeValue(forKey: "previousBest")
        object.removeValue(forKey: "completedRuns")
        object.removeValue(forKey: "completedUntilMs")
        guard let data = try? JSONSerialization.data(withJSONObject: object),
              let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    /// Ändert sich nur, wenn die Engine neu aufgesetzt werden muss. Die Oberfläche ruft
    /// configure() bei jedem Öffnen auf – das darf eine laufende WP nicht unterbrechen.
    var engineSignature: String {
        var rally = root["rally"] as? [String: Any] ?? [:]
        rally.removeValue(forKey: "updatedAt")
        let courses = (root["courses"] as? [[String: Any]] ?? []).map { course -> [String: Any] in
            var copy = course
            copy.removeValue(forKey: "updatedAt")
            return copy
        }
        let object: [String: Any] = ["rally": rally, "courses": courses]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    func label(stageId: String?, courseId: String) -> String {
        if let id = stageId, let number = stageNumbers[id] { return number }
        return courseNames[courseId] ?? "WP"
    }
}

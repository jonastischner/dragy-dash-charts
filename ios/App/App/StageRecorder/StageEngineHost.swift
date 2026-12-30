import Foundation
import JavaScriptCore

/// Führt die gemeinsame TypeScript-Engine (stage-engine.js) in JavaScriptCore aus.
/// Anders als die WebView läuft das auch bei gesperrtem Handy weiter.
/// Eigene serielle Queue: Eine langsame oder fehlerhafte Engine bremst die Aufzeichnung nie.
final class StageEngineHost {
    struct Output {
        var events: [[String: Any]]
        /// true: stammt aus der Wiederholung alter Rohdaten nach einem Neustart.
        var isReplay: Bool
    }

    /// Wird auf der Engine-Queue aufgerufen.
    var onOutput: ((Output) -> Void)?
    var onError: ((String) -> Void)?

    private let queue = DispatchQueue(label: "de.dragyanalyse.stage-engine", qos: .utility)
    private var context: JSContext?
    private var bridge: JSValue?
    private var configJson: String?
    private var lastException: String?
    private var restarts = 0

    /// Neue Engine mit Konfiguration; spielt danach die Rohdaten ab `sinceMs` nach.
    /// Später eingereihte `push`-Aufrufe laufen garantiert erst nach der Wiederholung.
    func load(configJson: String, replay: Data, sinceMs: Double) {
        queue.async {
            self.restarts = 0
            self.configJson = configJson
            guard self.createContext() else { return }
            autoreleasepool {
                let bytes = [UInt8](replay)
                guard let first = NavPvt.firstOffset(in: bytes, sinceMs: sinceMs) else { return }
                var offset = first
                while offset < bytes.count {
                    let end = min(offset + 32 * 1024, bytes.count)
                    let chunk = Array(bytes[offset..<end])
                    autoreleasepool { self.run("pushHex", [DragyProtocol.hex(chunk)], isReplay: true) }
                    offset = end
                }
            }
        }
    }

    func push(_ bytes: [UInt8]) {
        queue.async {
            autoreleasepool { self.run("pushHex", [DragyProtocol.hex(bytes)], isReplay: false) }
        }
    }

    /// Beendet einen offenen Lauf (vorläufige Zielzeit wird endgültig).
    func finish(completion: @escaping () -> Void) {
        queue.async {
            autoreleasepool { self.run("flush", [], isReplay: false) }
            completion()
        }
    }

    func snapshot(completion: @escaping (String?) -> Void) {
        queue.async {
            let json = autoreleasepool { self.call("snapshot", []) }
            completion(json)
        }
    }

    // MARK: Intern (nur Engine-Queue)

    private func createContext() -> Bool {
        context = nil
        bridge = nil
        lastException = nil
        guard let url = Bundle.main.url(forResource: "stage-engine", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8),
              let js = JSContext() else {
            onError?("WP-Erkennung fehlt im App-Paket (stage-engine.js)")
            return false
        }
        js.exceptionHandler = { [weak self] _, exception in
            self?.lastException = exception?.toString() ?? "unbekannter Fehler"
        }
        // JavaScriptCore kennt kein console; die Engine soll daran nicht scheitern.
        js.evaluateScript("""
            var noop = function () {};
            if (typeof console === 'undefined') {
              var console = { log: noop, info: noop, warn: noop, error: noop, debug: noop };
            }
            """)
        js.evaluateScript(source, withSourceURL: url)
        guard let stageBridge = js.objectForKeyedSubscript("StageBridge"), stageBridge.isObject else {
            onError?("WP-Erkennung konnte nicht geladen werden: \(lastException ?? "StageBridge fehlt")")
            return false
        }
        context = js
        bridge = stageBridge
        guard let config = configJson, call("configure", [config]) != nil else {
            context = nil
            bridge = nil
            return false
        }
        return true
    }

    /// Ruft eine Brücken-Funktion auf; nil bei Fehler.
    private func call(_ method: String, _ arguments: [Any]) -> String? {
        guard let target = bridge else { return nil }
        lastException = nil
        let result = target.invokeMethod(method, withArguments: arguments)
        if let message = lastException {
            onError?("WP-Erkennung (\(method)): \(message)")
            return nil
        }
        guard let text = result, text.isString else { return "" }
        let json = text.toString() ?? ""
        if let message = StageEngineHost.errorMessage(in: json) {
            onError?("WP-Erkennung (\(method)): \(message)")
            return nil
        }
        return json
    }

    private func run(_ method: String, _ arguments: [Any], isReplay: Bool) {
        guard bridge != nil else { return }
        guard let json = call(method, arguments) else {
            // Engine gestolpert: frisch aufsetzen, höchstens 5-mal. Die Rohdaten sind sicher.
            restarts += 1
            if restarts <= 5 {
                _ = createContext()
            } else {
                context = nil
                bridge = nil
            }
            return
        }
        let events = StageEngineHost.parseEvents(json)
        if !events.isEmpty { onOutput?(Output(events: events, isReplay: isReplay)) }
    }

    /// Akzeptiert `[…]`, `{"events":[…]}` und ein einzelnes Ereignis.
    static func parseEvents(_ json: String) -> [[String: Any]] {
        guard let data = json.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data) else { return [] }
        if let list = value as? [[String: Any]] { return list }
        if let object = value as? [String: Any] {
            if let list = object["events"] as? [[String: Any]] { return list }
            if object["type"] is String { return [object] }
        }
        return []
    }

    static func errorMessage(in json: String) -> String? {
        guard json.contains("\"error\""), let data = json.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let message = object["error"], !(message is NSNull) else { return nil }
        return message as? String ?? "\(message)"
    }
}

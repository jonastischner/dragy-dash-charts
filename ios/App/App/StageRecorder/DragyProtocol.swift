import Foundation

/// Dragy-BLE-Protokoll als reine Funktionen (nur Foundation, ohne CoreBluetooth).
///
/// Hier stehen ALLE Bytes, die die App je an das Gerät sendet: die Handshake-Antwort
/// und genau ein UBX-Befehl (25 Hz). Weitere Befehle gehören bewusst nicht hierher,
/// weil manche das Gerät dauerhaft verändern können (siehe docs/wp-modul/SPEC.md).
enum DragyProtocol {
    static let serviceUUID = "FD00"
    static let commandUUID = "FD01"
    static let streamUUID = "FD02"
    static let handshakeUUID = "FD03"
    static let statusUUID = "FD04"

    /// UBX-CFG-VALSET: CFG-RATE-MEAS = 40 ms (RAM + BBR, umkehrbar).
    static let rate25HzCommand: [UInt8] = [
        0xB5, 0x62, 0x06, 0x8A, 0x0A, 0x00,
        0x00, 0x03, 0x00, 0x00, 0x01, 0x00, 0x21, 0x30, 0x28, 0x00,
        0x17, 0x53,
    ]

    static func isDragyName(_ name: String?) -> Bool {
        return (name ?? "").uppercased().hasPrefix("DRG")
    }

    /// Strenger als `isDragyName`: Modelle mit UBX-Datenstrom. Gilt bei der Suche ohne
    /// Dienst-Filter, bei der jedes Bluetooth-Gerät in der Nähe auftaucht.
    static func isKnownModel(_ name: String?) -> Bool {
        let upper = (name ?? "").uppercased()
        // "DRG7": DRG70 und DRG71 (aus echten Aufzeichnungen bekannt).
        return ["DRG7", "DRGPR", "DRGLT"].contains { upper.hasPrefix($0) }
    }

    /// Dragy Lite streamt ohne Handshake.
    static func needsHandshake(name: String?) -> Bool {
        return !(name ?? "").uppercased().hasPrefix("DRGLT")
    }

    /// Antwort auf die Zufallsbytes aus FD03; nil, wenn die Antwort zu kurz war.
    static func handshakeResponse(to challenge: [UInt8]) -> [UInt8]? {
        guard challenge.count >= 2 else { return nil }
        let a = challenge[0]
        let b = challenge[1]
        return [a, b, a ^ b, a & b]
    }

    /// FD04: Byte 1 = Akku in Prozent.
    static func batteryPercent(from status: [UInt8]) -> Int? {
        guard status.count >= 2, status[1] <= 100 else { return nil }
        return Int(status[1])
    }

    static func hex(_ bytes: [UInt8]) -> String {
        let digits: [UInt8] = Array("0123456789abcdef".utf8)
        var out: [UInt8] = []
        out.reserveCapacity(bytes.count * 2)
        for byte in bytes {
            out.append(digits[Int(byte >> 4)])
            out.append(digits[Int(byte & 0x0F)])
        }
        return String(decoding: out, as: UTF8.self)
    }
}

/// Entscheidet, was bei ausbleibenden Daten passiert.
enum LinkWatchdog {
    enum Action: Equatable {
        case wait
        case redoHandshake
        case reconnect
    }

    /// Nie Daten gesehen: nach 5 s Handshake einmal wiederholen, nach 15 s neu verbinden.
    /// Datenstrom war schon da: nach 8 s Stille neu verbinden.
    static func decide(secondsSinceConnect: Double, secondsSinceData: Double?, handshakeRetries: Int) -> Action {
        if let silence = secondsSinceData {
            return silence >= 8 ? .reconnect : .wait
        }
        if secondsSinceConnect >= 15 { return .reconnect }
        if secondsSinceConnect >= 5 && handshakeRetries == 0 { return .redoHandshake }
        return .wait
    }
}

/// Erstes Anlernen: Normal sucht die App nach dem Dienst FD00. Kündigt eine Box ihn nicht an,
/// hilft die Suche nach dem Namen. iOS erlaubt sie nur bei geöffneter App.
enum ScanPolicy {
    static func searchesByName(appActive: Bool, boxKnown: Bool, secondsSearching: Double) -> Bool {
        return appActive && !boxKnown && secondsSearching >= 8
    }
}

/// Misst die Rate aus der GPS-Zeit (iTOW), damit Funkstau das Ergebnis nicht verfälscht.
struct RateMeter {
    private var times: [Double] = []
    private let window = 50

    mutating func reset() {
        times.removeAll()
    }

    mutating func add(iTowMs: Double) {
        if let last = times.last, iTowMs <= last || iTowMs - last > 5000 {
            times.removeAll() // Wochenwechsel, Dublette oder große Lücke
        }
        times.append(iTowMs)
        if times.count > window { times.removeFirst(times.count - window) }
    }

    /// Mittlere Rate im Fenster, inkl. verlorener Frames.
    var rateHz: Double? {
        guard times.count >= 5, let first = times.first, let last = times.last, last > first else { return nil }
        return Double(times.count - 1) * 1000 / (last - first)
    }

    /// Eingestellte Rate des Empfängers (Median der Abstände, unempfindlich gegen Verluste).
    var nominalHz: Double? {
        guard times.count >= window else { return nil }
        var gaps: [Double] = []
        for i in 1..<times.count { gaps.append(times[i] - times[i - 1]) }
        gaps.sort()
        let median = gaps[gaps.count / 2]
        return median > 0 ? 1000 / median : nil
    }

    /// 25-Hz-Befehl nur, wenn der Empfänger nachweislich langsamer eingestellt ist.
    func shouldRequest25Hz(attempts: Int) -> Bool {
        guard attempts < 2, let hz = nominalHz else { return false }
        return hz < 20
    }
}

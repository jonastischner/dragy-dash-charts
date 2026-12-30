import Foundation

/// Kompakte Sicht auf UBX NAV-PVT – nur für Status, Ratenmessung und das Zuschneiden
/// der Wiederholung. Die eigentliche Auswertung macht die Engine (stage-engine.js).
struct NavPvtInfo {
    var iTowMs: Double
    /// UTC-Epoch in ms; nil, solange der Empfänger Datum/Uhrzeit nicht kennt.
    var utcMs: Double?
    var fixType: Int
    var numSv: Int
    var hAccM: Double
}

enum NavPvt {
    static let frameLength = 100

    enum ParseResult {
        case frame(NavPvtInfo)
        case incomplete
        case noMatch
    }

    static func parse(_ b: [UInt8], at i: Int) -> ParseResult {
        let header: [UInt8] = [0xB5, 0x62, 0x01, 0x07, 0x5C, 0x00]
        for k in 0..<header.count {
            if i + k >= b.count { return .incomplete }
            if b[i + k] != header[k] { return .noMatch }
        }
        guard i + frameLength <= b.count else { return .incomplete }

        var ckA: UInt8 = 0
        var ckB: UInt8 = 0
        for k in (i + 2)..<(i + 98) {
            ckA = ckA &+ b[k]
            ckB = ckB &+ ckA
        }
        guard ckA == b[i + 98], ckB == b[i + 99] else { return .noMatch }

        let p = i + 6
        var utcMs: Double?
        if b[p + 11] & 0x03 == 0x03 { // validDate + validTime
            let year = Int(b[p + 4]) | Int(b[p + 5]) << 8
            let nano = Double(Int32(bitPattern: u32(b, p + 16)))
            let days = daysFromCivil(year: year, month: Int(b[p + 6]), day: Int(b[p + 7]))
            // Einzeln, damit der Compiler nicht an einem langen Ausdruck hängen bleibt.
            var seconds: Int = days * 86400
            seconds += Int(b[p + 8]) * 3600
            seconds += Int(b[p + 9]) * 60
            seconds += Int(b[p + 10])
            utcMs = Double(seconds) * 1000 + (nano / 1_000_000).rounded()
        }
        return .frame(NavPvtInfo(
            iTowMs: Double(u32(b, p)),
            utcMs: utcMs,
            fixType: Int(b[p + 20]),
            numSv: Int(b[p + 23]),
            hAccM: Double(u32(b, p + 40)) / 1000
        ))
    }

    /// Byte-Position des ersten Frames mit UTC >= sinceMs; nil, wenn es keinen gibt.
    static func firstOffset(in b: [UInt8], sinceMs: Double) -> Int? {
        var i = 0
        while i + frameLength <= b.count {
            if b[i] == 0xB5, case .frame(let info) = parse(b, at: i) {
                if let utc = info.utcMs, utc >= sinceMs { return i }
                i += frameLength
            } else {
                i += 1
            }
        }
        return nil
    }

    private static func u32(_ b: [UInt8], _ i: Int) -> UInt32 {
        let low = UInt32(b[i]) | UInt32(b[i + 1]) << 8
        let high = UInt32(b[i + 2]) << 16 | UInt32(b[i + 3]) << 24
        return low | high
    }

    /// Tage seit 1970-01-01 (gregorianisch), ohne Calendar – läuft 25-mal je Sekunde.
    static func daysFromCivil(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let shifted = month > 2 ? month - 3 : month + 9
        let doy = (153 * shifted + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097 + doe - 719468
    }
}

/// Fragmentfester Scanner für den laufenden Datenstrom.
struct NavPvtScanner {
    private var buffer: [UInt8] = []

    mutating func reset() {
        buffer.removeAll()
    }

    mutating func push(_ bytes: [UInt8]) -> [NavPvtInfo] {
        buffer.append(contentsOf: bytes)
        var found: [NavPvtInfo] = []
        var i = 0
        scan: while i < buffer.count {
            switch NavPvt.parse(buffer, at: i) {
            case .frame(let info):
                found.append(info)
                i += NavPvt.frameLength
            case .noMatch:
                i += 1
            case .incomplete:
                break scan
            }
        }
        buffer.removeFirst(i)
        return found
    }
}

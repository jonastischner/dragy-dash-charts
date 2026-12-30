import Foundation

/// Rohdaten-Ablage: hängt jedes FD02-Paket unverändert an die Tagesdatei an.
/// Nur aus der Recorder-Queue benutzen (nicht threadsicher).
final class RecordingLog {
    struct Item {
        var name: String
        var startedMs: Double
        var bytes: Int
    }

    enum LogError: LocalizedError {
        case invalidName
        case notFound
        case inUse

        var errorDescription: String? {
            switch self {
            case .invalidName: return "Ungültiger Dateiname"
            case .notFound: return "Aufzeichnung nicht gefunden"
            case .inUse: return "Diese Aufzeichnung läuft gerade"
            }
        }
    }

    static let maxReadBytes = 1024 * 1024

    private(set) var currentName: String?
    private(set) var lastError: String?

    private let directory: URL
    private var handle: FileHandle?
    private var pending = Data()
    private var lastDataAt: Date?
    private var lastFlushAt = Date.distantPast
    private var lastSyncAt = Date.distantPast

    init(directory: URL) {
        self.directory = directory
        prepareDirectory()
    }

    static func defaultDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("StageRecordings", isDirectory: true)
    }

    /// Beschreibbar auch bei gesperrtem Handy, sobald es seit dem Einschalten einmal entsperrt war.
    static var protection: [FileAttributeKey: Any] {
        #if os(iOS)
        return [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        #else
        return [:]
        #endif
    }

    private func prepareDirectory() {
        do {
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true, attributes: RecordingLog.protection)
            var url = directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch {
            lastError = error.localizedDescription
        }
    }

    // MARK: Schreiben

    func append(_ bytes: [UInt8], now: Date = Date()) {
        rotateIfNeeded(now: now)
        pending.append(contentsOf: bytes)
        lastDataAt = now
        if now.timeIntervalSince(lastFlushAt) >= 1.5 { flush(now: now) }
    }

    func flush(now: Date = Date()) {
        lastFlushAt = now
        guard !pending.isEmpty else { return }
        do {
            let file = try openHandle(now: now)
            try file.write(contentsOf: pending)
            pending.removeAll(keepingCapacity: true)
            lastError = nil
            // write() übersteht einen App-Absturz, fsync auch ein leeres Handy.
            if now.timeIntervalSince(lastSyncAt) >= 15 {
                lastSyncAt = now
                try file.synchronize()
            }
        } catch {
            // Daten bleiben im Puffer, nächster Versuch beim nächsten flush.
            lastError = "Speichern fehlgeschlagen: \(error.localizedDescription)"
            closeHandle()
            let limit = 8 * 1024 * 1024
            if pending.count > limit { pending = Data(pending.suffix(limit)) }
        }
    }

    func close() {
        flush()
        try? handle?.synchronize()
        closeHandle()
        currentName = nil
        lastDataAt = nil
    }

    private func closeHandle() {
        try? handle?.close()
        handle = nil
    }

    private func rotateIfNeeded(now: Date) {
        guard let name = currentName, let last = lastDataAt else { return }
        if LogNaming.shouldRotate(current: name, now: now, secondsSinceLastData: now.timeIntervalSince(last)) {
            close()
        }
    }

    private func openHandle(now: Date) throws -> FileHandle {
        if let open = handle { return open }
        let name = currentName ?? resumableName(now: now) ?? LogNaming.fileName(for: now)
        let url = directory.appendingPathComponent(name)
        if !FileManager.default.fileExists(atPath: url.path) {
            prepareDirectory()
            guard FileManager.default.createFile(atPath: url.path, contents: nil, attributes: RecordingLog.protection)
            else { throw CocoaError(.fileWriteUnknown) }
        }
        let file = try FileHandle(forWritingTo: url)
        _ = try file.seekToEnd()
        handle = file
        currentName = name
        return file
    }

    /// Nach einem Neustart kurz nach Mitternacht UTC in der Datei von gestern weiterschreiben.
    private func resumableName(now: Date) -> String? {
        guard let newest = names().last, let modified = modificationDate(newest) else { return nil }
        let pause = now.timeIntervalSince(modified)
        return LogNaming.shouldRotate(current: newest, now: now, secondsSinceLastData: pause) ? nil : newest
    }

    // MARK: Lesen

    private func names() -> [String] {
        let all = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        return all.filter { LogNaming.isValid($0) }.sorted()
    }

    private func attributes(_ name: String) -> [FileAttributeKey: Any]? {
        return try? FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent(name).path)
    }

    private func modificationDate(_ name: String) -> Date? {
        return attributes(name)?[.modificationDate] as? Date
    }

    private func size(_ name: String) -> Int {
        return (attributes(name)?[.size] as? NSNumber)?.intValue ?? 0
    }

    func list() -> [Item] {
        flush()
        return names().map { name in
            let created = attributes(name)?[.creationDate] as? Date
            return Item(name: name, startedMs: ((created?.timeIntervalSince1970 ?? 0) * 1000).rounded(), bytes: size(name))
        }
    }

    func read(name: String, offset: Int, length: Int) throws -> (data: Data, eof: Bool) {
        guard LogNaming.isValid(name) else { throw LogError.invalidName }
        if name == currentName { flush() }
        let url = directory.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: url.path) else { throw LogError.notFound }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let total = size(name)
        let start = max(0, offset)
        guard start < total else { return (Data(), true) }
        try file.seek(toOffset: UInt64(start))
        let wanted = min(max(1, length), RecordingLog.maxReadBytes)
        let data = try file.read(upToCount: wanted) ?? Data()
        return (data, data.isEmpty || start + data.count >= total)
    }

    func delete(name: String, recording: Bool) throws {
        guard LogNaming.isValid(name) else { throw LogError.invalidName }
        if name == currentName {
            if recording { throw LogError.inUse }
            close()
        }
        let url = directory.appendingPathComponent(name)
        guard FileManager.default.fileExists(atPath: url.path) else { throw LogError.notFound }
        try FileManager.default.removeItem(at: url)
    }

    /// Die letzten Bytes über Dateigrenzen hinweg, in zeitlicher Reihenfolge.
    func tail(maxBytes: Int, modifiedSince: Date) -> Data {
        flush()
        var parts: [Data] = []
        var remaining = maxBytes
        for name in names().reversed() {
            guard remaining > 0, let modified = modificationDate(name), modified >= modifiedSince else { break }
            guard let file = try? FileHandle(forReadingFrom: directory.appendingPathComponent(name)) else { continue }
            defer { try? file.close() }
            let total = size(name)
            let start = max(0, total - remaining)
            guard (try? file.seek(toOffset: UInt64(start))) != nil,
                  let data = try? file.read(upToCount: total - start) else { continue }
            parts.append(data)
            remaining -= data.count
        }
        var joined = Data()
        for part in parts.reversed() { joined.append(part) }
        return joined
    }
}

import CoreBluetooth
import Foundation

/// Werte wie `LinkState` in src/lib/stages/types.ts.
enum LinkState: String {
    case off, searching, connecting, live, lost, unsupported, error
}

/// Alle Aufrufe kommen auf der Recorder-Queue.
protocol DragyLinkDelegate: AnyObject {
    func dragyLinkDidChange(_ link: DragyLink)
    func dragyLink(_ link: DragyLink, didReceive bytes: [UInt8])
}

/// Hält die Verbindung zur Dragy-Box – den ganzen Tag, auch bei gesperrtem Handy.
///
/// - Bekannte Box: offene Verbindungsanfrage (`connect` läuft bei iOS nie ab) plus Suche,
///   iOS weckt die App, sobald die Box eingeschaltet wird.
/// - Fremde Dragys (andere Teams!) werden nie angesprochen, sobald eine Box bekannt ist.
final class DragyLink: NSObject {
    static let restoreIdentifier = "de.dragyanalyse.stage-recorder.central"

    weak var delegate: DragyLinkDelegate?

    private(set) var state: LinkState = .off
    private(set) var message: String?
    private(set) var batteryPercent: Int?
    private(set) var lastInfo: NavPvtInfo?
    private(set) var lastDataAt: Date?
    var rateHz: Double? { return state == .live ? meter.rateHz : nil }
    var deviceName: String? { return box?.name ?? knownName }

    /// Optional: nur diese Box verwenden, z. B. "DRG70-123ABC".
    var requiredName: String?

    private enum Phase {
        case idle, discovering, challenge, response, streaming
    }

    private enum Keys {
        static let id = "stageRecorder.peripheralId"
        static let name = "stageRecorder.peripheralName"
    }

    private let queue: DispatchQueue
    private let defaults = UserDefaults.standard
    private let service = CBUUID(string: DragyProtocol.serviceUUID)
    private let command = CBUUID(string: DragyProtocol.commandUUID)
    private let stream = CBUUID(string: DragyProtocol.streamUUID)
    private let handshake = CBUUID(string: DragyProtocol.handshakeUUID)
    private let status = CBUUID(string: DragyProtocol.statusUUID)

    private var central: CBCentralManager?
    private var wanted = false
    private var hadData = false
    private var appActive = false
    private var searchingSince: Date?
    private var searchesByName = false
    private var box: CBPeripheral?
    private var candidates: [UUID: (peripheral: CBPeripheral, rssi: Int)] = [:]
    private var pickScheduled = false

    private var phase: Phase = .idle
    private var characteristics: [CBUUID: CBCharacteristic] = [:]
    private var connectedAt: Date?
    private var handshakeRetries = 0
    private var shortChallenges = 0
    private var rateAttempts = 0
    private var lastBatteryPoll = Date.distantPast
    private var scanner = NavPvtScanner()
    private var meter = RateMeter()

    private var knownId: UUID? { return defaults.string(forKey: Keys.id).flatMap { UUID(uuidString: $0) } }
    private var knownName: String? { return defaults.string(forKey: Keys.name) }

    init(queue: DispatchQueue) {
        self.queue = queue
        super.init()
    }

    // MARK: Steuerung

    func start() {
        wanted = true
        hadData = false
        if let manager = central {
            if manager.state == .poweredOn { seek() } else { reportRadioState(manager.state) }
            return
        }
        setState(.searching)
        // Löst beim allerersten Mal die Bluetooth-Abfrage von iOS aus.
        central = CBCentralManager(delegate: self, queue: queue, options: [
            CBCentralManagerOptionRestoreIdentifierKey: DragyLink.restoreIdentifier,
            CBCentralManagerOptionShowPowerAlertKey: true,
        ])
    }

    func stop() {
        wanted = false
        if let manager = central, manager.state == .poweredOn {
            stopSearch()
            if let device = box { manager.cancelPeripheralConnection(device) }
        }
        box = nil
        resetConnection()
        batteryPercent = nil
        setState(.off)
    }

    /// Die Suche ohne Dienst-Filter gibt es nur bei geöffneter App.
    func setAppActive(_ active: Bool) {
        appActive = active
        updateScan(now: Date())
    }

    /// Andere Box anlernen.
    func forgetDevice() {
        defaults.removeObject(forKey: Keys.id)
        defaults.removeObject(forKey: Keys.name)
        guard wanted, let manager = central, manager.state == .poweredOn else {
            box = nil
            return
        }
        if let device = box { manager.cancelPeripheralConnection(device) }
        box = nil
        resetConnection()
        seek()
    }

    /// Jede Sekunde, solange die App wach ist. Rückgabe true: bitte kurz wach bleiben,
    /// weil gerade geprüft wird, ob der Datenstrom hängt.
    func tick(now: Date) -> Bool {
        updateScan(now: now)
        guard wanted, let device = box, device.state == .connected, let since = connectedAt else { return false }

        let silence = lastDataAt.map { now.timeIntervalSince($0) }
        switch LinkWatchdog.decide(
            secondsSinceConnect: now.timeIntervalSince(since),
            secondsSinceData: silence,
            handshakeRetries: handshakeRetries
        ) {
        case .wait:
            break
        case .redoHandshake:
            handshakeRetries += 1
            beginHandshake(device)
        case .reconnect:
            reconnect(device)
            return true
        }

        if now.timeIntervalSince(lastBatteryPoll) >= 60, phase == .streaming { pollBattery(device, now: now) }
        return (silence ?? now.timeIntervalSince(since)) > 2
    }

    // MARK: Suchen und Verbinden

    private func seek() {
        guard wanted, let manager = central, manager.state == .poweredOn else { return }

        let knownIsWanted = requiredName?.isEmpty != false || requiredName?.caseInsensitiveCompare(knownName ?? "") == .orderedSame
        if box == nil, knownIsWanted, let id = knownId {
            box = manager.retrievePeripherals(withIdentifiers: [id]).first
        }
        if box == nil {
            box = manager.retrieveConnectedPeripherals(withServices: [service]).first { accepts($0, name: $0.name) }
        }
        if let device = box {
            device.delegate = self
            if device.state == .connected {
                didConnect(device)
                return
            }
            manager.connect(device, options: nil)
        }
        // Zusätzlich suchen: Fängt den Fall ab, dass iOS die Box unter neuer Kennung sieht.
        if searchingSince == nil { searchingSince = Date() }
        scan(byName: searchesByName)
        setState(hadData ? .lost : .searching)
    }

    private func scan(byName: Bool) {
        searchesByName = byName
        central?.scanForPeripherals(withServices: byName ? nil : [service], options: nil)
    }

    /// Wechselt zwischen der Suche nach Dienst (Normalfall) und nach Name (Ersatz).
    private func updateScan(now: Date) {
        guard wanted, central?.state == .poweredOn, let since = searchingSince else { return }
        let byName = ScanPolicy.searchesByName(
            appActive: appActive,
            boxKnown: box != nil || knownId != nil || !candidates.isEmpty,
            secondsSearching: now.timeIntervalSince(since))
        if byName != searchesByName { scan(byName: byName) }
    }

    private func stopSearch() {
        central?.stopScan()
        searchingSince = nil
        searchesByName = false
    }

    private func accepts(_ device: CBPeripheral, name: String?) -> Bool {
        if let required = requiredName, !required.isEmpty {
            return name?.caseInsensitiveCompare(required) == .orderedSame
        }
        if let id = knownId {
            return device.identifier == id || (name != nil && name == knownName)
        }
        return DragyProtocol.isDragyName(name)
    }

    private func connect(_ device: CBPeripheral) {
        guard let manager = central else { return }
        if let old = box, old !== device { manager.cancelPeripheralConnection(old) }
        box = device
        device.delegate = self
        manager.connect(device, options: nil)
        setState(.connecting)
    }

    /// Erstes Anlernen: 3 s sammeln und die Box mit dem stärksten Signal nehmen.
    private func schedulePick() {
        guard !pickScheduled else { return }
        pickScheduled = true
        queue.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self = self else { return }
            self.pickScheduled = false
            let best = self.candidates.values.max { $0.rssi < $1.rssi }
            self.candidates.removeAll()
            guard self.wanted, self.box == nil, let device = best?.peripheral else { return }
            self.connect(device)
        }
    }

    private func didConnect(_ device: CBPeripheral) {
        stopSearch()
        candidates.removeAll()
        resetConnection()
        connectedAt = Date()
        phase = .discovering
        setState(.connecting)
        device.delegate = self
        device.discoverServices([service])
    }

    private func reconnect(_ device: CBPeripheral) {
        // didDisconnectPeripheral stellt danach sofort die nächste Verbindungsanfrage.
        connectedAt = nil
        setState(.lost, "Kein Datenstrom, verbinde neu")
        central?.cancelPeripheralConnection(device)
    }

    private func resetConnection() {
        phase = .idle
        characteristics.removeAll()
        connectedAt = nil
        lastDataAt = nil
        lastInfo = nil
        handshakeRetries = 0
        shortChallenges = 0
        rateAttempts = 0
        lastBatteryPoll = .distantPast
        scanner.reset()
        meter.reset()
    }

    private func setState(_ newState: LinkState, _ text: String? = nil) {
        guard newState != state || text != message else { return }
        state = newState
        message = text
        delegate?.dragyLinkDidChange(self)
    }

    private func reportRadioState(_ radio: CBManagerState) {
        switch radio {
        case .poweredOff: setState(.error, "Bluetooth ist ausgeschaltet")
        case .unauthorized: setState(.error, "Bluetooth-Berechtigung fehlt (Einstellungen öffnen)")
        case .unsupported: setState(.unsupported, "Dieses Gerät hat kein Bluetooth LE")
        default: setState(.searching)
        }
    }

    // MARK: Handshake und Datenstrom

    private func beginSession(_ device: CBPeripheral) {
        guard let data = characteristics[stream] else {
            setState(.connecting, "Datenkanal FD02 fehlt")
            return
        }
        if data.isNotifying {
            // Von iOS wiederhergestellte Verbindung: Der Handshake gilt noch.
            subscribe(device)
        } else if DragyProtocol.needsHandshake(name: device.name ?? knownName), characteristics[handshake] != nil {
            beginHandshake(device)
        } else {
            subscribe(device)
        }
    }

    private func beginHandshake(_ device: CBPeripheral) {
        guard let shake = characteristics[handshake] else { return }
        phase = .challenge
        shortChallenges = 0
        device.readValue(for: shake)
    }

    private func answerChallenge(_ bytes: [UInt8], _ device: CBPeripheral, _ shake: CBCharacteristic) {
        guard phase == .challenge else { return }
        guard let answer = DragyProtocol.handshakeResponse(to: bytes) else {
            shortChallenges += 1
            if shortChallenges < 3 { device.readValue(for: shake) }
            return
        }
        phase = .response
        if shake.properties.contains(.write) {
            device.writeValue(Data(answer), for: shake, type: .withResponse)
        } else {
            device.writeValue(Data(answer), for: shake, type: .withoutResponse)
            subscribe(device)
        }
    }

    private func subscribe(_ device: CBPeripheral) {
        phase = .streaming
        if let data = characteristics[stream] { device.setNotifyValue(true, for: data) }
        if let info = characteristics[status], info.properties.contains(.notify) || info.properties.contains(.indicate) {
            device.setNotifyValue(true, for: info)
        }
        pollBattery(device, now: Date())
    }

    private func pollBattery(_ device: CBPeripheral, now: Date) {
        lastBatteryPoll = now
        if let info = characteristics[status], info.properties.contains(.read) { device.readValue(for: info) }
    }

    private func receive(_ bytes: [UInt8], from device: CBPeripheral) {
        guard !bytes.isEmpty else { return }
        lastDataAt = Date()
        for info in scanner.push(bytes) {
            lastInfo = info
            meter.add(iTowMs: info.iTowMs)
        }
        if state != .live, lastInfo != nil {
            hadData = true
            // Erst merken, wenn wirklich GPS-Daten kommen.
            defaults.set(device.identifier.uuidString, forKey: Keys.id)
            if let name = device.name { defaults.set(name, forKey: Keys.name) }
            setState(.live)
        }
        delegate?.dragyLink(self, didReceive: bytes)
        requestFullRateIfNeeded(device)
    }

    private func requestFullRateIfNeeded(_ device: CBPeripheral) {
        guard phase == .streaming, meter.shouldRequest25Hz(attempts: rateAttempts),
              let target = characteristics[command] else { return }
        rateAttempts += 1
        meter.reset()
        let type: CBCharacteristicWriteType = target.properties.contains(.write) ? .withResponse : .withoutResponse
        device.writeValue(Data(DragyProtocol.rate25HzCommand), for: target, type: type)
    }
}

// MARK: - CBCentralManagerDelegate

extension DragyLink: CBCentralManagerDelegate {
    /// iOS hat die App im Hintergrund neu gestartet und gibt die Verbindung zurück.
    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        let restored = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral] ?? []
        guard let device = restored.first(where: { $0.identifier == knownId }) ?? restored.first else { return }
        box = device
        device.delegate = self
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard wanted else {
            // Übrig gebliebene Verbindung nach dem Stoppen sauber freigeben.
            if central.state == .poweredOn, let device = box {
                central.cancelPeripheralConnection(device)
                box = nil
            }
            return
        }
        if central.state == .poweredOn {
            seek()
            return
        }
        if central.state != .unknown {
            // Bluetooth aus: alle bisherigen Geräteobjekte sind ungültig.
            box = nil
            searchingSince = nil
            searchesByName = false
            resetConnection()
        }
        reportRadioState(central.state)
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover device: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard wanted, connectedAt == nil else { return }
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? device.name
        guard accepts(device, name: name) else { return }
        if searchesByName, !DragyProtocol.isKnownModel(name) { return }

        if knownId != nil || requiredName?.isEmpty == false {
            // Ist das schon die laufende Verbindungsanfrage, erledigt iOS den Rest.
            if device !== box || device.state == .disconnected { connect(device) }
            return
        }
        let signal = RSSI.intValue == 127 ? -127 : RSSI.intValue // 127 = nicht messbar
        candidates[device.identifier] = (device, signal)
        schedulePick()
    }

    func centralManager(_ central: CBCentralManager, didConnect device: CBPeripheral) {
        guard wanted, device === box else {
            central.cancelPeripheralConnection(device)
            return
        }
        didConnect(device)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect device: CBPeripheral, error: Error?) {
        guard device === box else { return }
        resetConnection()
        setState(.lost, error?.localizedDescription)
        queue.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self = self, self.connectedAt == nil else { return }
            self.seek()
        }
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral device: CBPeripheral, error: Error?) {
        guard device === box else { return }
        resetConnection()
        if knownId == nil { box = nil } // nie Daten geliefert: neu auswählen
        seek()
    }
}

// MARK: - CBPeripheralDelegate

extension DragyLink: CBPeripheralDelegate {
    func peripheral(_ device: CBPeripheral, didDiscoverServices error: Error?) {
        guard device === box else { return }
        guard let found = device.services?.first(where: { $0.uuid == service }) else {
            setState(.connecting, error?.localizedDescription ?? "Dienst FD00 nicht gefunden")
            return // Der Watchdog verbindet nach 15 s neu.
        }
        device.discoverCharacteristics([command, stream, handshake, status], for: found)
    }

    func peripheral(_ device: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {
        guard device === box, invalidatedServices.contains(where: { $0.uuid == service }) else { return }
        didConnect(device)
    }

    func peripheral(_ device: CBPeripheral, didDiscoverCharacteristicsFor found: CBService, error: Error?) {
        guard device === box, found.uuid == service else { return }
        for item in found.characteristics ?? [] { characteristics[item.uuid] = item }
        beginSession(device)
    }

    func peripheral(_ device: CBPeripheral, didUpdateValueFor item: CBCharacteristic, error: Error?) {
        guard device === box, error == nil, let value = item.value else { return }
        let bytes = [UInt8](value)
        switch item.uuid {
        case stream:
            receive(bytes, from: device)
        case handshake:
            answerChallenge(bytes, device, item)
        case status:
            if let percent = DragyProtocol.batteryPercent(from: bytes), percent != batteryPercent {
                batteryPercent = percent
                delegate?.dragyLinkDidChange(self)
            }
        default:
            break
        }
    }

    func peripheral(_ device: CBPeripheral, didWriteValueFor item: CBCharacteristic, error: Error?) {
        guard device === box, item.uuid == handshake, phase == .response else { return }
        // Auch bei Schreibfehler abonnieren: Kommen keine Daten, greift der Watchdog.
        subscribe(device)
    }
}

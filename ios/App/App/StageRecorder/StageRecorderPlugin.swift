import Capacitor
import Foundation
import UIKit

/// Brücke zur WebView: `registerPlugin("StageRecorder")`.
@objc(StageRecorderPlugin)
public class StageRecorderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "StageRecorderPlugin"
    public let jsName = "StageRecorder"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listRecordings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteRecording", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise),
    ]

    private let recorder = StageRecorder.shared
    // Capacitor hält den Handler nur schwach.
    private let presenter = StageNotificationPresenter()

    override public func load() {
        bridge?.notificationRouter.localNotificationHandler = presenter
        recorder.setObserver(self)
    }

    @objc func configure(_ call: CAPPluginCall) {
        guard let json = call.getString("configJson") else {
            call.reject("configJson fehlt")
            return
        }
        recorder.configure(json: json) { problem in
            if let text = problem { call.reject(text) } else { call.resolve() }
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        recorder.start { status in call.resolve(status) }
    }

    @objc func stop(_ call: CAPPluginCall) {
        recorder.stop { call.resolve() }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        recorder.status { status in call.resolve(status) }
    }

    @objc func listRecordings(_ call: CAPPluginCall) {
        recorder.recordings { items in
            let list: [[String: Any]] = items.map { item in
                return ["name": item.name, "startedMs": item.startedMs, "bytes": item.bytes]
            }
            call.resolve(["recordings": list])
        }
    }

    @objc func readRecording(_ call: CAPPluginCall) {
        guard let name = call.getString("name") else {
            call.reject("name fehlt")
            return
        }
        let offset = call.getInt("offset") ?? 0
        let length = call.getInt("length") ?? RecordingLog.maxReadBytes
        recorder.read(name: name, offset: offset, length: length) { result in
            switch result {
            case .success(let part):
                call.resolve(["base64": part.data.base64EncodedString(), "eof": part.eof])
            case .failure(let error):
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func deleteRecording(_ call: CAPPluginCall) {
        guard let name = call.getString("name") else {
            call.reject("name fehlt")
            return
        }
        recorder.delete(name: name) { error in
            if let error = error { call.reject(error.localizedDescription) } else { call.resolve() }
        }
    }

    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("Einstellungen nicht verfügbar")
                return
            }
            UIApplication.shared.open(url, options: [:]) { _ in call.resolve() }
        }
    }
}

extension StageRecorderPlugin: StageRecorderObserver {
    func recorderStatusChanged(_ status: [String: Any]) {
        DispatchQueue.main.async { self.notifyListeners("status", data: status) }
    }

    func recorderSamples(hex: String) {
        DispatchQueue.main.async { self.notifyListeners("samples", data: ["hex": hex]) }
    }

    func recorderStageEvent(json: String) {
        DispatchQueue.main.async {
            self.notifyListeners("stageEvent", data: ["json": json], retainUntilConsumed: true)
        }
    }
}

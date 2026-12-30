import AVFoundation
import Capacitor
import UIKit
import UserNotifications

/// Benachrichtigungen, Vibration und (optional) Ansage.
final class StageNotifier: NSObject {
    private enum Identifier {
        static let lost = "stage-recorder.lost"
        static let battery = "stage-recorder.battery"
        static let stopped = "stage-recorder.stopped"
    }

    private let center = UNUserNotificationCenter.current()
    private var speaker: StageSpeaker?

    func requestPermission() {
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    func isAllowed(completion: @escaping (Bool) -> Void) {
        center.getNotificationSettings { settings in
            completion(settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional)
        }
    }

    /// Gleiche `id` ersetzt eine frühere Meldung (vorläufig → endgültig).
    func finish(id: String, title: String, body: String, sound: Bool) {
        post(id: "stage-finish." + id, title: title, body: body, sound: sound, urgent: true, after: nil)
    }

    func batteryLow(percent: Int) {
        post(
            id: Identifier.battery, title: "Dragy-Akku bei \(percent) %",
            body: "Bitte vor der nächsten WP laden.", sound: true, urgent: true, after: nil)
    }

    func stoppedAutomatically() {
        post(
            id: Identifier.stopped, title: "WP-Aufzeichnung beendet",
            body: "Der Rallye-Zeitraum ist vorbei. Alle Daten sind gespeichert.", sound: false, urgent: false, after: nil)
    }

    /// Totmann-Schaltung: Die Warnung liegt immer schon bei iOS und wird bei laufenden Daten
    /// weiter nach hinten geschoben. So kommt sie auch, wenn die App schläft oder beendet wurde.
    func scheduleLostWarning(minutes: Double) {
        center.removeDeliveredNotifications(withIdentifiers: [Identifier.lost])
        post(
            id: Identifier.lost, title: "Keine Daten von der Dragy",
            body: "Seit \(Int(minutes.rounded())) min keine Verbindung. Dragy an? Bluetooth an? App einmal öffnen.",
            sound: true, urgent: true, after: minutes * 60)
    }

    func cancelLostWarning() {
        center.removePendingNotificationRequests(withIdentifiers: [Identifier.lost])
        center.removeDeliveredNotifications(withIdentifiers: [Identifier.lost])
    }

    func vibrate() {
        DispatchQueue.main.async { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    }

    /// Nur bei geöffneter App: Im Hintergrund bräuchte iOS dafür den Audio-Modus.
    func speak(_ text: String) {
        DispatchQueue.main.async {
            let speaker = self.speaker ?? StageSpeaker()
            self.speaker = speaker
            speaker.say(text)
        }
    }

    private func post(id: String, title: String, body: String, sound: Bool, urgent: Bool, after seconds: Double?) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = sound ? UNNotificationSound.default : nil
        // Ohne die Freigabe "Time Sensitive Notifications" stellt iOS normal zu.
        content.interruptionLevel = urgent ? .timeSensitive : .active
        let trigger = seconds.map { UNTimeIntervalNotificationTrigger(timeInterval: max(1, $0), repeats: false) }
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger)) { error in
            if let error = error { NSLog("StageRecorder: Benachrichtigung fehlgeschlagen: %@", error.localizedDescription) }
        }
    }
}

/// Capacitor ist selbst Delegate der Mitteilungszentrale und fragt hier nach;
/// ohne diese Klasse blieben Meldungen bei geöffneter App unsichtbar.
final class StageNotificationPresenter: NSObject, NotificationHandlerProtocol {
    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        return [.banner, .list, .sound]
    }

    func didReceive(response: UNNotificationResponse) {}
}

/// Sprachausgabe, die Musik kurz leiser stellt. Nur auf dem Main-Thread benutzen.
private final class StageSpeaker: NSObject, AVSpeechSynthesizerDelegate {
    private let synthesizer = AVSpeechSynthesizer()

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func say(_ text: String) {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers])
        try? session.setActive(true)
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: "de-DE")
        synthesizer.speak(utterance)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

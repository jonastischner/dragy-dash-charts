import Capacitor
import UIKit

/// Capacitor-Ansicht der App. Meldet das App-eigene Plugin an, das nicht aus einem
/// npm-Paket kommt und deshalb von `cap sync` nicht automatisch gefunden wird.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(StageRecorderPlugin())
    }
}

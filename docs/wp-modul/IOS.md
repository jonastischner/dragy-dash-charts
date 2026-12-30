# WP-Aufnahme auf dem iPhone

Du startest morgens die App, tippst einmal auf Aufnahme und steckst das Handy weg. Die App
verbindet sich den ganzen Tag von selbst mit der Dragy, speichert alles, erkennt die WPs und
zeigt die Zeit direkt nach dem Ziel als Mitteilung.

> **Stand:** Der native Teil ist geschrieben und statisch geprüft, aber noch nicht auf einem
> Mac kompiliert und noch nie mit einer echten Dragy gelaufen. Reihenfolge: erst die
> [Kompilierprüfung](#bauen), dann der [Testplan](#testplan). Bis Stufe 5 bestanden ist, fahre
> auf Rallyes zweigleisig.

## Verhalten im Hintergrund

| Situation                               | Was passiert                                                                                                                                        |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bildschirm gesperrt, andere App offen   | Läuft weiter. Solange Daten kommen, hält iOS die App wach.                                                                                          |
| Dragy aus, leer oder außer Reichweite   | Verbindungsanfrage bleibt offen, die App schläft. Sobald die Dragy wieder da ist, weckt iOS die App.                                                |
| iOS beendet die App (Speicher, Absturz) | iOS startet sie neu, sobald die Dragy sich meldet. Die letzten 45 min (oder die ganze laufende WP) werden nachgespielt, die WP geht nicht verloren. |
| Zieldurchfahrt                          | Mitteilung „WP 4 – 5:12,3“, darunter die Differenz zum früheren Lauf auf derselben Strecke.                                                         |
| Rundkurs ohne bekannte Länge            | Erst lautlos „vorläufig“, endgültig mit Ton nach dem Anhalten, spätestens nach 10 min.                                                              |
| 10 min keine Daten                      | Warnung. Sie kommt auch, wenn die App beendet wurde. Nach der letzten WP keine Warnung mehr.                                                        |
| GPS-Daten fehlen am Start               | „WP 4 – keine Zeit“ mit Begründung.                                                                                                                 |
| Dragy-Akku unter 20 %                   | Eine Warnung.                                                                                                                                       |
| 3 Uhr nach dem letzten Rallyetag        | Aufnahme stoppt von selbst (spätestens beim nächsten Kontakt mit der Dragy), bei Tests 12 h nach dem Start.                                         |

Die Rohdaten liegen je UTC-Tag in einer Datei `dragy-JJJJ-MM-TT.ubx`, etwa 9 MB pro Stunde,
ohne iCloud-Backup. Auch wenn eine WP live nicht erkannt wird, lässt sie sich daraus nachträglich schneiden.

## Grenzen

- **App nicht wegwischen.** Wer sie im App-Umschalter nach oben schiebt, beendet die Aufnahme bis
  zum nächsten Öffnen. Das ist eine feste Regel von iOS
  ([Apple TN3115](https://developer.apple.com/documentation/technotes/tn3115-bluetooth-state-restoration-app-relaunch-rules)).
- **Bluetooth nicht ausschalten.** Danach die App einmal öffnen, denn iOS weckt sie dann nicht zuverlässig wieder auf.
- **Nach einem Handy-Neustart** einmal entsperren und die App öffnen.
- **Nur eine App an der Dragy.** dragy·Lap und die Dragy-App vorher schließen, auch auf dem Handy des Beifahrers.
- **Fokus „Fahren“ oder „Nicht stören“** kann die Mitteilung zurückhalten. Fokus ausschalten oder
  die App dort erlauben. Mit der Freigabe „Time Sensitive Notifications“ (siehe [Bauen](#bauen)) kommt sie trotzdem durch.
- **Stromsparmodus:** sollte die Verbindung nicht trennen, ist aber ungetestet. Prüfe es in Stufe 3.
- **Vibration bei gesperrtem Handy** gibt es nur zusammen mit dem Mitteilungston und deinen iPhone-Einstellungen dafür.
- **Zeitansage** ist standardmäßig aus und geht nur bei geöffneter App.
- **Die Zeit ist eine GPS-Zeit**, keine offizielle Zeitnahme.

## Einrichten (einmalig)

1. dragy·Lap und die Dragy-App schließen. Dragy einschalten, am besten ohne andere Dragys in der Nähe.
2. Rallye mit Start- und Zielpunkten anlegen und die Aufnahme starten.
3. „Bluetooth erlauben“ und „Mitteilungen erlauben“ mit Ja beantworten. Versehentlich abgelehnt?
   iPhone-Einstellungen → Dragy Leistungsanalyse.
4. App geöffnet lassen, bis „live“ angezeigt wird. Findet sie die Box nach 8 s nicht über den Bluetooth-Dienst, sucht sie nach dem Namen; das geht nur bei geöffneter App. Ab jetzt nimmt die App nur noch diese Dragy, nie die eines anderen Teams.
5. Wenn der Empfänger langsamer als 20 Hz sendet, stellt die App ihn auf 25 Hz. Das ist umkehrbar;
   andere Einstellungen am Gerät ändert sie nicht.

## Am Rallyetag

1. Dragy laden und so montieren wie immer. Der Abstand zur Fahrzeugfront steht in der Rallye.
2. App öffnen, prüfen: „live“, Satelliten, Akku. Handy sperren.
3. Handy ans Ladekabel, wenn möglich.

## Testplan

Jede Stufe erst bestehen, dann die nächste.

**1 – Wohnzimmer (15 min).** Aufnahme starten, bis „live“ erscheint. Handy sperren, 5 min warten,
Dragy ausschalten, 2 min warten, wieder einschalten. _Bestanden:_ Nach dem Entsperren steht wieder
„live“, und die Aufzeichnung ist größer geworden. Zusatz: Dragy 11 min auslassen, dann muss die Warnung kommen.

**2 – Einmal um den Block (20 min).** Eine Test-WP mit Start und Ziel in deiner Straße anlegen,
1–2 km, Startregel „ab Losrollen“. Am Start anhalten, losfahren, am Ziel normal vorbeifahren und erst später
sicher anhalten. Handy bleibt gesperrt. _Bestanden:_ Die Zeit erscheint kurz nach dem Ziel und passt
auf wenige Zehntel zur Stoppuhr des Beifahrers.

**3 – Zwei Durchgänge und Störungen (1–2 h).** Dieselbe Strecke als WP 1 und WP 2. Dazwischen Dragy aus und an,
telefonieren, Navigation und Musik nutzen. Zweiten Durchgang im Stromsparmodus fahren.
_Bestanden:_ Beide Zeiten sind der richtigen WP zugeordnet, die zweite Mitteilung zeigt die Differenz.

**4 – Ganzer Tag (8 h und mehr).** Morgens starten, Alltag fahren, App nicht öffnen.
_Bestanden:_ Abends fehlen in den Rohdaten nur Zeiten, in denen die Dragy aus war. Akkuverbrauch von
Handy und Dragy notieren.

**5 – Rallye im Schattenbetrieb.** Mitlaufen lassen und jede WP mit der offiziellen Zeit vergleichen.
_Bestanden:_ Alle WPs erkannt, Abweichung überall ähnlich. Eine gleichbleibende Abweichung deutet auf
den Zielpunkt oder den Antennenabstand hin und lässt sich korrigieren.

Tests nur ohne Bedienung während der Fahrt und auf öffentlichen Straßen nach StVO.

## Ohne Mac aufs iPhone

GitHub baut die App auf einem gemieteten Mac und schickt sie an TestFlight. Schritte 1 bis 7 sind einmalig.
Verträge, Zahlung und Schlüssel erledigst du selbst.

1. Beim [Apple Developer Program](https://developer.apple.com/programs/) anmelden (99 € im Jahr) und auf die Freischaltung warten.
2. Unter [developer.apple.com/account](https://developer.apple.com/account) die **Team-ID** notieren (10 Zeichen, „Membership details“).
3. Dort unter _Identifiers_ → **+** → _App IDs_ → _App_ die Bundle-ID `de.dragyanalyse.app` anlegen. Ist sie vergeben, brauchen wir
   eine andere; dann muss sie auch im Projekt geändert werden.
4. In [App Store Connect](https://appstoreconnect.apple.com) unter _Apps_ → **+** → _Neue App_ anlegen: iOS, Name frei wählbar, diese Bundle-ID.
5. Unter _Benutzer und Zugriff_ → _Integrationen_ API-Zugriff beantragen, dann _Team-Schlüssel_ → **+**, Zugriff **Admin**.
   Datei `.p8` laden (geht nur einmal), Schlüssel-ID und Issuer-ID notieren.
6. Im GitHub-Projekt unter _Settings_ → _Secrets and variables_ → _Actions_ vier Secrets anlegen: `ASC_KEY_ID`, `ASC_ISSUER_ID`,
   `ASC_KEY_P8` (ganzer Text der `.p8`-Datei) und `TEAM_ID`.
7. In App Store Connect bei der App unter _TestFlight_ eine interne Testgruppe mit deiner Apple-ID anlegen.
8. Auf GitHub _Actions_ → _TestFlight_ → _Run workflow_. Der Knopf erscheint erst, wenn die Datei auf dem Hauptzweig liegt.
9. Auf dem iPhone die App **TestFlight** öffnen und „Dragy Leistungsanalyse“ installieren.
10. Für jede neue Version nur Schritt 8 wiederholen. Ein TestFlight-Build läuft nach 90 Tagen ab: vor der Rallye prüfen.

**Warum Admin?** Apple signiert dabei mit einem Zertifikat in der Cloud. Mit einem Schlüssel der Rolle „Developer“ oder „App Manager“
bricht das ab, mit „Admin“ läuft derselbe Befehl
([Entwicklerforum](https://developer.apple.com/forums/thread/698117), Erfahrungsbericht, keine Zusage von Apple). Den API-Zugriff kann nur der
Kontoinhaber beantragen ([Apple](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api)). Der Schlüssel öffnet dein
ganzes Entwicklerkonto: nur als GitHub-Secret speichern, nie verschicken, bei Verdacht in App Store Connect widerrufen.

**Stand:** Der Ablauf ist geschrieben, aber noch nie gelaufen. Das Archiv entsteht ohne Signatur und wird erst beim Hochladen signiert, weil
eine Entwickler-Signatur ein registriertes iPhone verlangt. Ein
[anderes Projekt](https://github.com/aligreenfield-commits/SIDLNE/pull/18) macht es genauso.

**Offline:** Oberfläche und Programm liegen vollständig in der App. Geprüft im Browser mit gesperrtem Internet: Start in etwa 1 s, auch wenn das
Netz nur hängt. Anmelden und Abgleich mit dem Konto brauchen Empfang.

## Bauen

**Kompilierprüfung ohne Mac:** GitHub → _Actions_ → _iOS-Prüfung_ → _Run workflow_. Sie testet die
Swift-Logik, fährt einen simulierten Rallyetag durch die Engine und baut die App für den Simulator. Bei privaten
Repos zählt das gegen dein GitHub-Kontingent. Der Startknopf erscheint erst, wenn die Datei auf dem Hauptzweig liegt;
vorher läuft die Prüfung im Pull Request.

**Mit eigenem Mac** (Mac mit Xcode 26 oder neuer; für TestFlight das bezahlte Apple Developer Program):

1. `bun install`
2. `node scripts/build-stage-engine.mjs` – nach jeder Änderung an `src/lib/stages` wiederholen, sonst erkennt das iPhone mit altem Stand.
3. `bun run build:mobile`, danach `npx cap open ios`
4. Target _App_ → _Signing & Capabilities_ → dein Team wählen.
5. Empfohlen: _+ Capability_ → _Time Sensitive Notifications_. _Background Modes_ → _Uses Bluetooth LE accessories_ muss angehakt sein.
6. iPhone anschließen und _Run_. Bluetooth geht im Simulator nicht.
7. TestFlight: Buildnummer erhöhen → _Product → Archive_ → _Distribute App_ → App Store Connect.

**Prüfung durch Apple:** Die App nutzt nur den Hintergrundmodus `bluetooth-central`. Begründung für die Notizen:
„Zeichnet während einer Rallye dauerhaft GPS-Daten eines externen Bluetooth-Empfängers auf.“ Weggelassen sind
bewusst:

- `location`: Die Position kommt aus der Dragy. Der Modus würde Akku kosten, eine Standortfreigabe verlangen und
  wäre schwer zu begründen. Falls Stufe 4 Lücken zeigt, die iOS verursacht, wäre er der nächste Schritt.
- `audio`: nur für eine Ansage bei gesperrtem Handy nötig.

## Technik in Kürze

`ios/App/App/StageRecorder/`

| Datei                                       | Aufgabe                                 |
| ------------------------------------------- | --------------------------------------- |
| `StageRecorder`                             | Ablaufsteuerung, läuft ohne Oberfläche  |
| `DragyLink`, `DragyProtocol`                | Bluetooth, Handshake, Wächter           |
| `RecordingLog`, `NavPvt`                    | Rohdaten, Zeitstempel                   |
| `StageEngineHost`, `stage-engine.js`        | WP-Engine in JavaScriptCore             |
| `StageNotifier`                             | Mitteilungen, Vibration, Ansage         |
| `RecorderConfig`, `RecorderPolicy`          | Konfiguration, reine Entscheidungslogik |
| `StageRecorderPlugin`, `MainViewController` | Brücke zur Oberfläche                   |
| `SelfTest/`                                 | Test für die CI, nicht in der App       |

**Plugin `StageRecorder`:** `configure({configJson})`, `start()`, `stop()`, `getStatus()`, `listRecordings()`,
`readRecording({name, offset, length})` (höchstens 1 MB je Aufruf), `deleteRecording({name})`, `openSettings()`.
Ereignisse: `status`, `samples {hex}`, `stageEvent {json}` (ein `EngineEvent`).

- `getStatus()` liefert `TransportStatus` und zusätzlich `armed`, `autoStopAtMs`, `recordingName`,
  `notificationsAllowed`, `snapshotJson` und `recentEventsJson`. Letzteres sind die jüngsten bis zu 60 Ereignisse, damit
  die Oberfläche nach dem Aufwachen nachholt, was im Hintergrund passiert ist.
- `configJson` ist die `EngineConfig`, dazu optional `previousBest: {courseId: ms}` und
  `options: {notifyFinish, sound, haptics, speech, lostWarnMinutes, batteryWarnPercent, deviceName, forgetDevice, resetSession}`.
  `forgetDevice` lernt eine andere Dragy an, `resetSession` vergisst die Läufe des Tages.
- Maßgebliche Läufe der Oberfläche: `completedRuns: [{stageId, courseId, launchMs, finishMs, timeMs}]` zusammen mit
  `completedUntilMs` (späteste Zieldurchfahrt, die die Oberfläche kennt, auch die eines gelöschten Laufs). Bis dahin gilt nur diese
  Liste, spätere Durchfahrten behält die native Seite. Ohne beide Felder ist `completedStageIds` nur ein Hinweis.
- `configure()` mit unveränderten WPs und Strecken unterbricht eine laufende WP nicht. Ändern sie sich, werden die letzten
  45 min neu ausgewertet.

**Später möglich:** Live-Aktivität auf dem Sperrbildschirm und in der Dynamic Island (eigenes Widget-Target) sowie
Kopplung über Apples AccessorySetupKit. Damit kann iOS ab Version 26 die App auch nach dem Wegwischen wieder starten.

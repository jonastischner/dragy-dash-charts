# Offline fahren, am Rechner auswerten

Gespeichert wird immer zuerst auf dem Gerät. Internet braucht nur der Abgleich mit deinem
Konto, und der holt alles nach, sobald du wieder Empfang hast und die App offen ist.

## Was geht wo ohne Internet?

| | iPhone-App (Xcode/TestFlight) | Web-App auf dem Home-Bildschirm | Browser am Rechner |
|---|---|---|---|
| App öffnen | ja, alles liegt in der App | ja, nach einem Start mit Internet | ja, nach einem Start mit Internet |
| Von der Dragy aufnehmen | ja | **nein** (iPhone) | ja, in Chrome oder Edge |
| Zeiten, Vergleich, Video | ja | ja | ja, sobald die Läufe geladen sind |
| Ins Konto speichern | später, automatisch | später, automatisch | später, automatisch |

**Für die Rallye brauchst du die iPhone-App.** Safari auf dem iPhone kann keine Bluetooth-Geräte
wie die Dragy ansprechen ([caniuse.com](https://caniuse.com/web-bluetooth)). Die Web-App eignet
sich zum Ansehen und Auswerten.

Web-App: auf dem iPhone über „Teilen → Zum Home-Bildschirm“ ablegen, von dort einmal mit Internet
öffnen, **dort anmelden** und kurz offen lassen. Unter „Heute“ steht dann „Diese App startet auf
diesem Gerät auch ohne Internet“. Nur im Safari-Tab geöffnet, darf Safari die Daten nach 7 Tagen
ohne Benutzung löschen; für den Home-Bildschirm gilt das nicht
([webkit.org](https://webkit.org/tracking-prevention/)).

## So kommen die Daten an den Rechner

1. In der iPhone-App und am Rechner mit demselben Konto anmelden (Mehr → Konto).
2. Vor der Rallye die iPhone-App einmal mit Internet öffnen. Sie lädt die früheren Läufe der
   anstehenden Strecken, damit der Vergleich auch im Wald geht.
3. Fahren. Während einer WP ruht der Abgleich.
4. Abends die App mit Internet öffnen und offen lassen, bis unter „Heute“ **„Im Konto gespeichert“**
   steht. Im Hintergrund lädt das iPhone nichts hoch.
5. Am Rechner erscheinen zuerst die Zeiten; die Messpunkte lädt die App beim Öffnen eines Laufs.

Übertragen werden Rallyes, Strecken, Läufe, die Zuordnung der Videos und auf Wunsch die ganze
Tagesaufzeichnung. **Videodateien bleiben auf dem Gerät.** Simulierte Testrallyes auch.

**Auf beiden Geräten geändert?** Verschiedene Eingaben werden zusammengeführt. Hast du dieselbe
Angabe zweimal verschieden geändert, gilt die neuere, und die App zeigt dir beide Werte.
**Gelöscht heißt überall gelöscht**, auch die Tagesaufzeichnung auf dem iPhone.
**Anderes Konto auf demselben Gerät:** Es wird nichts vermischt, die App fragt dich.

## Platz im Konto

| | Größe (gemessen an simulierten Fahrten) |
|---|---|
| Ein Lauf | rund 50 KB |
| Tagesaufzeichnung, 10 Stunden bei 25 Hz | rund 6,4 MB (roh wären es 90 MB) |

Echte Dragy-Daten können davon abweichen. Falls dein Supabase-Projekt im kostenlosen Tarif läuft
(das konnte ich nicht nachsehen), gelten laut [supabase.com/pricing](https://supabase.com/pricing),
Stand 30.12.2026: 1 GB Dateien, 500 MB Datenbank, 5 GB Datenverkehr. Bei 6,4 MB je Tag sind das
rechnerisch über 100 Rallyetage.

Wichtig für die Winterpause: Kostenlose Projekte werden nach etwa einer Woche ohne Nutzung
angehalten. [Die Daten bleiben erhalten](https://supabase.com/kb/faqs/platform/free-project-pausing),
du musst das Projekt aber im Supabase-Dashboard wieder starten. Bis dahin meldet die App, dass der
Abgleich nicht geklappt hat; auf dem Gerät ist alles sicher.

## Einmal zu tun

Das Konto braucht eine neue Tabelle und eine Dateiablage. Beides steht in
`supabase/migrations/20261230160000_stage_module.sql`. Zwei Wege, **einer genügt**:

- **Lovable:** Nach dem Übernehmen dieser Änderungen im Projekt-Chat schreiben: „Bitte führe die
  Migration `20261230160000_stage_module.sql` unverändert aus“ und die Ausführung bestätigen.
- **Supabase:** Dashboard → SQL Editor → Inhalt der Datei einfügen → Run.

Danach unter „Heute“ auf „Erneut prüfen“ tippen. Bis dahin steht dort „Kontospeicher noch nicht
eingerichtet“. Aufnehmen und auswerten geht trotzdem.

Falls die Web-App nach einem Update klemmt: einmal mit `?sw=off` am Ende der Adresse öffnen. Das
entfernt nur den Offline-Speicher der App, nicht deine Läufe.

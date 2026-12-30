# WP-Modul: Recherche (Stand 30.12.2026)

Nur Web-Recherche, keine App und keine Hardware selbst getestet. Seiten wurden über ein Abruf-Werkzeug gelesen, das zusammenfasst. Vor allem Artikelnummern und Verbote bitte im Original gegenprüfen. Einige Seiten stammen aus zwischengespeicherten Kopien (z. B. US-App-Store: Stand 03.11.2026). Alles ohne Quelle ist als Einschätzung oder "nicht verifiziert" markiert.

## 0. Kurzfazit

- **Import fremder GPS-Daten in dragy·Lap:** kein Hinweis gefunden. Dokumentiert sind nur Video-Import und Daten-Export. Planen wir also ohne diesen Weg.
- **Offizielle Zeit:** läuft ab dem Startsignal (tatsächliche Startzeit), nicht ab dem Losrollen. Auflösung mindestens 1/10 s.
- **Koordinaten:** Das FIA-Regional-Reglement 2027 verlangt GPS-Koordinaten von WP-Start und -Ziel im Roadbook. Für nationale Rallyes nicht verifiziert.
- **Besichtigung:** In Frankreich (FFSA) ist die erlaubte Ausrüstung abschließend aufgezählt. Vor GPS-Aufzeichnung in der Besichtigung unbedingt klären.

## 1. dragy·Lap

Quellen: [App Store US](https://apps.apple.com/us/app/dragy-lap/id1617703369), [Google Play](https://play.google.com/store/apps/details?id=com.dragylap&hl=en_US), [App Store DE](https://apps.apple.com/de/app/dragy-lap/id1617703369?l=en-GB), [FLATOUT-Anleitung (Drittanbieter)](https://flatout.id/dragy-lap-timer).

| Thema | Befund |
|---|---|
| Preis | Kostenlos, braucht Dragy-Hardware (Pro, DRG70, DRG70-C, DRG69). In-App-Käufe nicht erwähnt. |
| Aufnahme | Dragy mit freier Himmelssicht montieren, Lap-Timer in der App laufen lassen; Video optional mit dem Handy. |
| GPS-Rate | 25 Hz bei Pro/DRG70/DRG70-C, 10 Hz bei DRG69. Ein eigener "Performance-Modus" ist nicht verifiziert. |
| Predictive Timing | Ja, Echtzeit-Prognose. |
| Vergleich | Rundenvergleich, 3D-Replay, Zwei-Auto-Vergleich (ab 1.110), Bestenlisten. |
| Video | Zwei Handykameras mit Overlay; Import von GoPro und DJI; Beta "Magic Auto Video Sync" auch für Insta360 (1.140); Frame-genauer Sync-Editor (1.100); 4K-Export (1.130). |
| Export | .vbo (laut Store für Circuit Tools u. a.); Video mit Overlay. Laut FLATOUT außerdem .dlap (Daten plus Video). CSV-Export aus dragy·Lap nicht verifiziert. |
| Eigene Strecken | 2022 kündigte der Hersteller sie in einer Store-Antwort an. Du nutzt sie laut eigener Angabe. Die aktuellen Store-Texte beschreiben sie nicht. |
| Sprint / Punkt-zu-Punkt | In Store-Texten und Versionshistorie nicht erwähnt. Nicht verifiziert, ob und wie es geht. |
| Auto-Start, Sektoren | Nicht verifiziert. |
| Hintergrundbetrieb | Nicht dokumentiert. Der Datenschutzhinweis nennt Standortnutzung auch bei nicht geöffneter App; das belegt keine zuverlässige Hintergrundaufnahme. |
| Gemeldete Probleme | Siehe unten. |

**Beschwerden aus den sichtbaren Store-Bewertungen** (nur eine kleine Auswahl war abrufbar):
- Navigation schwer verständlich; zwei Sessions verloren, weil ein Nutzer mit Dragy Light eine eigenständige Aufzeichnung annahm; DJI-Telemetrie nach Export asynchron (Play, 06.12.2026).
- Häufige Abstürze beim Vergleich mit fremden Runden; Sessions nach Neuinstallation weg (Play, 20.07.2026).
- Wünsche: IMU-Daten im VBO, mehr als zwei Runden vergleichen, sessionübergreifender Vergleich je Strecke (Play, 02.07.2026).
- Videos ließen sich zeitweise nicht herunterladen (App Store DE, 2023).
- Deine Punkte (manuelle Streckenwahl, unzuverlässige Linienerkennung, Rundkurs) habe ich in öffentlichen Quellen nicht belegt gefunden.

### Kernfrage: Kann man externe Daten (.vbo/.gpx/.dlap) in dragy·Lap importieren?

**Kein Beleg dafür gefunden. Arbeitsannahme: nein.**
- Store-Beschreibung und Versionshistorie nennen als Import ausschließlich Videos (GoPro, DJI, Insta360), als Datenweg nur den VBO-**Export** ([App Store](https://apps.apple.com/us/app/dragy-lap/id1617703369), [Play](https://play.google.com/store/apps/details?id=com.dragylap&hl=en_US)).
- Gezielte Suchen nach Import-Anleitungen (auch auf godragy.com) lieferten nichts.
- Einschränkung: Fehlen eines Belegs ist kein Beweis. Facebook-Gruppen und In-App-Hilfe waren nicht einsehbar, Reddit-/Foren-Treffer gab es keine. Ob eine fremd weitergegebene .dlap-Datei geöffnet werden kann, ist offen.
- Selbst prüfen: in der App nach "Import" suchen, eine .vbo per "Teilen/Öffnen mit" an die App schicken, sonst support@godragy.com fragen (Adresse aus der Store-Antwort).
- Folge für uns: Auswertung und Video-Overlay in der eigenen App bauen; Export als .vbo, .gpx, .csv.

**Weitere Folge (aus SPEC.md des Projekts, hier nicht neu geprüft):** Die Dragy bedient nur eine BLE-Verbindung gleichzeitig. Unsere App und dragy·Lap können also nicht parallel dieselbe Box nutzen.

## 2. Wettbewerber

| Produkt | Punkt-zu-Punkt | Auto-Strecke | Vergleich / Video | Import / Export | iPhone, Preis | Abschauen |
|---|---|---|---|---|---|---|
| [RaceChrono Pro](https://apps.apple.com/us/app/racechrono-pro/id1129429340) | Ja, getrennte Start- und Ziel-"Traps" ([Tutorial](https://racechrono.com/article/1923)) | über 2600 Strecken; automatische Wahl nicht verifiziert | Vergleich; Video fast aller Actioncams, Bild-in-Bild, Overlay-Export | Export ODS, NMEA, VBO, CSV, GPX; Import u. a. AiM-CSV; VBO-Import nicht verifiziert; nennt Dragy Pro als GPS | Ja, 19,99 USD | Linien verschiebbar, drehbar, Breite einstellbar (Standard 50 m), Richtungspfeil; Strecke nachträglich aus Aufnahme anlegen |
| [Harry's LapTimer](https://apps.apple.com/us/app/harrys-laptimer-petrolhead/id338257907) | nicht verifiziert | über 1300 Strecken; Automatik nicht klar belegt | Video mit Overlay | Import VBO, GPX, NMEA | Ja, 19,99 USD (+9,99 Upgrade) | Breiter Datenimport |
| [TrackAddict](https://racerender.com/TrackAddict/Features.html) / RaceRender | "Rally" genannt, Punkt-zu-Punkt nicht beschrieben | über 1000 Strecken; Automatik nicht belegt | Vergleich, Linienanalyse, Overlay; Export an RaceRender | Formate nicht genannt | Ja, Gratisversion auf iOS auf 3 Aufnahmen begrenzt | Externes GPS, getrennte Video-Nachbearbeitung |
| [RaceBox App](https://www.racebox.pro/llms.txt) | nicht verifiziert | über 2297 Rundkurse hinterlegt; Automatik in der App nicht belegt | HD-Video-Overlay | Export CSV, VBO, GPX, KML | Ja, App kostenlos, eigene Hardware | Viele Exportformate |
| [Racelogic Circuit Tools](https://www.vboxmotorsport.co.uk/us/circuit-tools) | nicht verifiziert | nicht verifiziert | Analyse-Referenz des Teams; Details nicht abrufbar ([Doku](https://racelogic.support/motorsport/software/ct3/ug/software-overview/)) | VBO ist das Racelogic-Format; dragy·Lap exportiert dafür | Preis nicht verifiziert | Unser VBO muss dort sauber laden (mit eurer VBOX testen) |
| [Telemetry Overlay](https://goprotelemetryextractor.com/compatibility) | entfällt (nur Overlay) | entfällt | Overlay auf Video | GPX, VBOX, RaceBox, Custom CSV; Dragy nicht genannt; Insta360 genannt, GO 3S nicht | Preis nicht verifiziert | Fallback für Video, wenn unser Export GPX/CSV/VBO liefert |
| [AiM Solo 2](https://www.aimshop.com/products/aim-solo-2-gps-track-day-racing-lap-timer-and-data-logger) / RaceStudio | nicht verifiziert | nicht verifiziert | nicht verifiziert | nicht verifiziert | Hardwaregerät | Display direkt im Blickfeld |
| [Garmin Catalyst](https://www.hagerty.com/media/motorsports/review-garmin-catalyst/) | nicht verifiziert (vermutlich rundkursorientiert, Einschätzung) | nicht verifiziert | nicht verifiziert | nicht verifiziert | eigenes Gerät | Ergebnis sofort nach dem Lauf, ohne Menü |

**Rallye-spezifisch**
- [Rally Co-Pilot](https://www.rallycopilot.com/en/features) und [Regularity Mate](https://regularitymate.com/): Apps für Gleichmäßigkeits-/TSD-Rallyes, nicht für Bestzeit-WP. Funktionsdetails nicht geprüft.
- [RallySafe](https://rallysafe.com.au/rallysafe/): Sicherheits- und Tracking-System des Veranstalters mit Zuschauer-App, kein Werkzeug zur eigenen Auswertung.
- BeTraced: bei der Rallye Sanremo (ERT) für Tracking und Tempokontrolle in der Besichtigung vorgeschrieben ([Ausschreibung](https://www.rallyesanremo.it/wp-content/uploads/2026/09/Rallye-Sanremo-FIA-ERT_Supplementary-Regulations.pdf)).
- Blunik, Monit, Rabbit, Anube, "Rally Tripmeter": nicht recherchiert.
- In den Suchen fand sich keine App, die WPs ohne Bedienung automatisch erkennt und jahresübergreifend vergleicht (begrenzte Suche, kein Beweis).

## 3. Rallyetag und Zeitnahme

### Ablauf
1. **ZK (Zeitkontrolle):** Bordkarte stempeln, Startzeit der WP erhalten.
2. **Startlinie:** stehender Start. Ausnahmen bei Rundkursen laut DMSB Art. 48.1.1.
3. **Countdown:** Uhr und/oder Ampel; Handstart mit Ansage.
4. **WP**, dann **fliegendes Ziel**.
5. **Stopkontrolle:** Zielzeit wird in die Bordkarte eingetragen.

(Die Reihenfolge ist allgemeines Rallyewissen; die Artikel unten belegen Start, Ziel und Stop. Die Artikel zur ZK selbst wurden nicht abgerufen.)

### Regeln

**FIA Regional Rally Sporting Regulations 2027** ([PDF](https://www.fia.com/system/files/documents/261210c_2027_fia_regional_rally_sporting_regulations.pdf)):
- Art. 47.1: WP-Zeit auf 1/10 s.
- Art. 48.1: stehender Start an der Startlinie.
- Art. 48.2: elektronisches Startsignal (Uhr und/oder Ampel); Frühstart-Lichtschranke etwa 50 cm hinter der Linie. Art. 48.2.4: ab 1 Minute vor Start darf sich das Auto nicht mehr bewegen.
- Art. 48.3: Handstart: 30, 15, 10 s, dann die letzten fünf Sekunden einzeln.
- Art. 48.4: Wer 20 s nach dem Signal nicht fährt, gilt als ausgefallen.
- Art. 48.6: Frühstart 10 s / 1 min / 3 min; gewertet wird ab der tatsächlichen Startzeit.
- Art. 49.1: fliegendes Ziel, mindestens 200 m vor dem Stop; Lichtschranke, Stoppuhr als Reserve. Art. 49.2: Eintrag der Zeit am Stop.

**DMSB Rallye-Reglement 2026** ([PDF, Kopie beim Schotter-Cup](https://schotter-cup.de/PDF2026/DMSB-RyR_2026.pdf)):
- Art. 47.1: mindestens 1/10 s. Art. 48.1.3: GPS-Zeitnahme darf primär sein, dann mit Lichtschranke als Backup.
- Art. 48.2 bis 48.6: wie FIA (Ampel/Countdown, Handstart 30-15-10-5, 20 s, Frühstartstrafen).
- Art. 49.1: Ziel mindestens 200 m vor der Stopkontrolle. Art. 49.2: Zeit auf 1/10 s am Stop.
- Für 2027 bitte die neue Ausgabe prüfen.

**FFSA Règlement standard des rallyes 2026** ([Kopie ASAC Savoie, Stand Mai 2026](https://asac-savoie.fr/wp-content/uploads/2026/08/01.1-Reglement-Standard-des-Rallyes-2026-maj-suite-CD-du-5-mai-2026.pdf)):
- Art. 7.5.1: Zeitnahme auf Sekunde oder Zehntel (je nach Veranstaltung).
- Art. 7.5.5: Ansagen 30, 15, 10, 5 s; Automatikstart mit Lichtschranke etwa 1 m hinter der Linie.
- Art. 7.5.8: Frühstart wird ohne Toleranz bestraft.
- Art. 7.5.10: Stop 200 bis 500 m nach dem Ziel.

**Zu "Start auf die volle Minute":** Üblich, weil die Startzeiten in Minuten auf der Bordkarte stehen. Einen ausdrücklichen FIA-/DMSB-Satz dazu habe ich nicht gesehen (nicht verifiziert). Der Abstand zwischen den Autos und damit 30-s-Starts stehen in der jeweiligen Ausschreibung.

**Zielentfernung:** Deine Angabe "100 bis 300 m bis zum Stop" ist laut FIA/DMSB mindestens 200 m, laut FFSA 200 bis 500 m.

**Für die App:** offizielle Zeit = Ziel minus Startsignal; zusätzlich Fahrzeit ab Losrollen als eigene Zahl. Die GPS-Zeit ist inoffiziell: Linienposition und Lichtschranke weichen voneinander ab (Einschätzung).

### Wo stehen die Koordinaten?
- **Roadbook / Rally Guide:** FIA RRSR 2027, Appendix II 5.3: GPS-Position von Start und Ziel jeder WP (auch Regroup und Service) ist anzugeben, Format Grad und Dezimalminuten, WGS84.
- **KML/KMZ:** laut Appendix IX 19.2 desselben Dokuments Gesamtstrecke als Download mit Veröffentlichung der Nennliste. Geltungsbereich dieses Anhangs prüfen.
- **DMSB:** Art. 19.2: Roadbook beschreibt die Strecke mit Richtungsdiagrammen; elektronisches Roadbook nur, wenn ausgeschrieben. Eine Koordinatenpflicht habe ich nicht gefunden.
- **Sportity:** digitales Schwarzes Brett, z. B. bei Sanremo. Die abgerufene Ausschreibung nennt dort keine Koordinaten oder KML.
- **ewrc, rally-maps.com:** nicht geprüft.
- Praktisch: Koordinaten tippen/einfügen; sonst aus der ersten Fahrt bzw. Karte setzen und Linien nachträglich korrigieren.

### Geräte, GPS, Aufzeichnung (selbst prüfen)

| Regelwerk | Befund |
|---|---|
| FIA RRSR 2027 | Art. 18.1.2/18.1.3: eigene Kameras nur mit Genehmigung, Anmeldung mind. 1 Woche vor Besichtigung. Art. 18.2: Veranstalter-Tracking Pflicht in FIA-Meisterschaftsläufen. Art. 35.1.1: Navigationsausrüstung im Besichtigungsfahrzeug erlaubt. Art. 35.3: Fahren auf WP nur mit Genehmigung. Art. 35.4.4: Tracking-System in der Besichtigung. In den gelesenen Teilen kein allgemeines Verbot von GPS-Loggern. |
| DMSB 2026 | Art. 18.1: eigene Kameras melden. Art. 35.3/35.4: Besichtigung nur nach Zeitplan bzw. mit Erlaubnis, max. 2 Durchfahrten, Speed Tracker empfohlen. Kein GPS-Verbot gesehen; Dokument nur teilweise gelesen. |
| FFSA 2026 | **Art. 6.2.3:** für die Besichtigung sind u. a. Tripmaster und Kartenlesegerät erlaubt, Video durch das Team ebenfalls; sonstige Ausrüstung ist untersagt (so die Zusammenfassung). Verstoß: Startverweigerung und Geldstrafe (Art. 6.2.7.1). Art. 4.6: Bordkamera braucht Zustimmung des Technikkommissars. Art. 4.9: Geolokalisierung möglich. Kein Artikel zu Datenerfassung im Wettbewerb gefunden. |
| Sanremo ERT 2026 | BeTraced-Geräte vorgeschrieben, max. 3 Durchfahrten, 50 km/h; nichts zu eigener Datenerfassung erwähnt. |

**Selbst prüfen, je Veranstaltung:**
1. Ausschreibung und Bulletins: Verbote von Datenerfassung, GPS, Telefon, Live-Anzeige der Zeit.
2. FFSA Art. 6.2.3 im Original: Darf GPS in der Besichtigung mitlaufen? Im Zweifel nein, bis der Veranstalter es schriftlich bestätigt.
3. Historischer Sport: eigene Regelwerke (FIA Historic/EHRC, Anhang K, DMSB/FFSA VHC) wurden **nicht** geprüft. Die oben zitierte FIA-RRSR gilt nicht automatisch für Historic.
4. Kamera Insta360 GO 3S vorab anmelden.

## 4. Feature-Tabelle

"ja/nein/?" = belegt / laut Quelle nicht vorhanden / nicht verifiziert. Nutzen und Empfehlung sind meine Einschätzung. "V1" ist ein Vorschlag, kein Umsetzungsstand.

| Feature | dragy·Lap | RaceChrono | andere | Nutzen Rallye | Empfehlung | Begründung |
|---|---|---|---|---|---|---|
| Automatische WP-Erkennung am Start | ? | ? | ? | hoch | V1 | Kein Handgriff am Start |
| Punkt-zu-Punkt (Start und Ziel getrennt) | ? | ja | ? | hoch | V1 | Grundform jeder WP |
| Rundkurs mit Start/Ziel-Mehrfachpassage | ? | Runden ja | ? | hoch | V1 | Nur Durchfahrt mit plausibler Länge zählt |
| Koordinaten aus Unterlagen einfügen | ? | Karte/Position | ? | hoch | V1 | Roadbook liefert Koordinaten |
| Strecke nachträglich aus Aufnahme anlegen | ? | ja | ? | hoch | V1 | Rettet Läufe ohne Vorbereitung |
| KML/GPX der Route importieren | ? | ? | Harry's GPX | mittel | später | Hilfreich, wenn Veranstalter liefert |
| Ganztages-Rohaufzeichnung, neu schneiden | ? | ? | ? | hoch | V1 | Falsche Linie bleibt korrigierbar |
| Hintergrundaufnahme, Auto-Reconnect | ? | ? | ? | hoch | V1 | Telefon bleibt in der Tasche; größtes Technikrisiko |
| 25 Hz mit externem GPS | ja | ja (Dragy) | RaceBox | hoch | V1 | Genauigkeit an den Linien |
| Stehender Start mit offiziellem Zeitraster | ? | ? | ? | hoch | V1 | Offizielle Zeit ab Startsignal |
| Frühstart-Hinweis | ? | ? | ? | niedrig | später | GPS ist dafür zu ungenau |
| Zielzeit sofort nach dem Ziel | Rundenzeit ja | Rundenzeit ja | ja (Lap-Timer) | hoch | V1 | Dein Wunsch; vorher Regelprüfung |
| Zwischen-/Sektorzeiten | ? | ? | ? | hoch | V1 | Zeigt, wo Zeit liegt |
| Predictive Delta live | ja | ? | ? | niedrig | weglassen | Ablenkung, in Rallye kaum nutzbar |
| Vergleich WP1/WP4 (Delta über Strecke) | Vergleich ja | ja | TrackAddict ja | hoch | V1 | Hauptzweck |
| Vergleich über Jahre je Strecke | Wunsch von Nutzern | ? | ? | hoch | V1 | Dauerhafte Strecken-ID |
| Tempo-/Linienkarte, G-Werte aus GPS | ja | ja | ja | mittel | V1 | Erklärt das Delta |
| Video importieren und synchronisieren | ja | ja | RaceRender, Telemetry Overlay | hoch | V1 | Deine Kernanforderung; GO 3S testen |
| Overlay-Video exportieren | ja | ja | ja | mittel | V1 wenn stabil, sonst später | Zum Teilen; technisch aufwendig |
| Handy als Kamera (zwei Kameras) | ja | ja | TrackAddict | niedrig | weglassen | Du hast die Insta360 |
| Export VBO (Circuit Tools) | ja | ja | RaceBox ja | hoch | V1 | Team hat VBOX |
| Export GPX und CSV | ? | ja | RaceBox ja | mittel | V1 | Offene Weiterverarbeitung |
| Import VBO/GPX (VBOX, Altdaten) | nein belegt | ? | Harry's ja | mittel | später | Alte Jahre und VBOX vergleichen |
| OBD/CAN-Daten | ja | ? | Harry's ja | niedrig | weglassen | Historischer BMW ohne OBD-II (Einschätzung) |
| Bestenlisten, Social | ja | ? | dragy | niedrig | weglassen | Kein Beitrag zum Ziel |
| Vollständig offline | ? | ? | ? | hoch | V1 | Kein Netz im Wald |

## 5. Offene Punkte (nicht verifiziert)
- dragy·Lap: Streckenanlage, Sprint-Modus, Auto-Start, Sektoren, Hintergrundbetrieb, Import. Am besten 15 Minuten selbst in der App durchklicken.
- VBOX: Gerätemodell im Team unbekannt; Laden unseres VBO in Circuit Tools testen.
- Insta360 GO 3S: nutzbare Zeit-/Metadaten für die Synchronisation nicht recherchiert.
- Regeln für historische Fahrzeuge und die konkreten Veranstaltungen 2027.

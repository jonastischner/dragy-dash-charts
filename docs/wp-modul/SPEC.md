# WP-Modul – technische Spezifikation (Arbeitsgrundlage)

Ziel: Der Fahrer startet morgens die App und fasst sie nicht mehr an. Jede WP wird
automatisch erkannt, gestoppt und gespeichert, die Zielzeit erscheint sofort.
WP-Durchgänge (WP 1/WP 4) und Jahre sind über die Strecke deckungsgleich vergleichbar.

## Leitentscheidungen
1. **Immer alles aufzeichnen, automatisch schneiden.** Roh-UBX des ganzen Tages wird
   gespeichert (25 Hz × 100 B ≈ 9 MB/h). WPs werden live erkannt UND lassen sich nachträglich
   aus den Rohdaten neu schneiden (falsche Koordinate korrigiert → neu auswerten).
2. **GPS-Uhr statt Handyuhr.** NAV-PVT liefert UTC. Gestartet wird stehend
   → zwei Zeiten: `driveTimeMs` (Losrollen→Ziel) und `stageTimeMs` (Startraster→Ziel).
3. **Ein Engine-Code.** `src/lib/stages/*.ts` ist DOM-frei, läuft in WebView, Tests und in iOS
   per JavaScriptCore im Hintergrund (die WebView ist dort eingefroren).
4. **Tore brauchen keine Richtung.** Ist `headingDeg` null, steht die Linie senkrecht zur
   gefahrenen Richtung am nächsten Punkt. Nach dem ersten Lauf kommen Richtung und Referenz dazu.
5. Keine Netzzugriffe zur Laufzeit in Aufnahme, Engine und Auswertung (offline im Wald).

## Dateien und Zuständigkeit
| Bereich | Pfade |
|---|---|
| Vertrag (nicht ändern ohne Rückmeldung) | `src/lib/stages/types.ts` |
| Engine | `src/lib/stages/{geo,ubx,engine,align,coords,suggest,bridge}.ts` |
| Simulator | `src/lib/stages/sim/*` |
| Ein-/Ausgabe, Speicher | `src/lib/stages/io/*`, `src/lib/stages/store.ts` |
| Video | `src/lib/stages/video/*` |
| Verbindung | `src/lib/stages/transport/*` |
| Native iOS | `ios/App/App/StageRecorder/*`, Info.plist, project.pbxproj |
| Oberfläche | `src/components/dragy/stages/*`, `standalone/*` |
| Tests | `tests/stages/*.test.ts` mit `bun test tests/stages` |

## Öffentliche Signaturen
```ts
// geo.ts
haversineM(a,b): number; toLocal(originLat, originLon) -> {x(lon,lat), y(...)} // ebene Näherung in m
// ubx.ts – fragmentfester Parser, Prüfsummen, UTC inkl. negativem nano, Dubletten verwerfen
createUbxDecoder(): { push(chunk: Uint8Array): GpsSample[]; reset(): void; stats(): {frames,badChecksums,dropped} }
encodeNavPvt(s: GpsSample): Uint8Array            // 100-Byte-Frame, für Simulator und Tests
// engine.ts
class StageEngine { constructor(cfg: EngineConfig); push(s: GpsSample[]): EngineEvent[]; flush(): EngineEvent[]; snapshot(): EngineSnapshot }
analyzeRecording(samples: GpsSample[], cfg: EngineConfig): StageRun[]      // identischer Code wie live
// align.ts
buildReference(run: StageRun, course: Course): RefPath                     // Start→Ziel, ~5 m
adoptRun(course: Course, run: StageRun): Course                            // Referenz + Tor-Richtungen übernehmen
compareRuns(course: Course, runs: StageRun[], opts?: {baseRunId?: string; stepM?: number; zero?: "official"|"launch"; sectionM?: number}): CompareResult
calibrateFinish(course: Course, runs: StageRun[]): {course: Course; shiftM: number; usedRuns: number} | null
// coords.ts – Koordinaten aus Unterlagen
parseCoordinate(text: string): {lat:number; lon:number} | null             // dezimal, DMS, DDM, N/S/E/O/W, Komma-Dezimal, Google-Maps-Link
parseCoordinates(text: string): Array<{label:string|null; lat:number; lon:number}>
// suggest.ts – WPs ohne jede Vorgabe aus einer Tagesaufzeichnung vorschlagen
suggestStages(samples: GpsSample[]): Array<{startMs:number; finishMs:number; course: Course}>
// bridge.ts – IIFE-Bundle für iOS: globalThis.StageBridge = { configure(json), pushHex(hex), flush(), snapshot() } → JSON-Strings
// sim
simulateRallyDay(opts:{seed:number; scenario: ScenarioId; year?: number}): SimDay
interface SimDay { rally: Rally; courses: Course[]; samples: GpsSample[]; truth: SimTruth[]; events: SimEvent[] }
interface SimTruth { stageId: string; courseId: string; launchMs: number; officialStartMs: number; finishMs: number; expect: "complete"|"aborted" }
interface SimEvent { tMs: number; label: string }    // Fahrplan für die Demo ("Service", "ZK 1", "Start WP 1")
createMockDragy(samples, {speedup, chunkSizes, dropouts}): Transport und navigator.bluetooth-Mock
// transport
interface Transport { start(): Promise<void>; stop(): void; onSamples(cb: (s: GpsSample[]) => void): () => void; onStatus(cb: (s: TransportStatus) => void): () => void }
```

## Dragy-BLE (belegt durch jremick/dragy-dash an echter Dragy Pro, ezl0l/dragy-ble, mylordkaz/trakio)
- Name `DRG70…` (Dragy/Pro), `DRGPR…`, `DRGLT…`; Service `FD00`. UUID-Schema `0000xxxx-0000-1000-8000-00805f9b34fb`.
- Verbinden → `FD03` lesen: `a,b` → `[a, b, a^b, a&b]` mit Antwort auf `FD03` schreiben → `FD02` abonnieren.
  DRGLT ohne Handshake. Bei jeder neuen Verbindung wiederholen.
- `FD02`: UBX NAV-PVT, fragmentiert. `FD04`: Byte 1 = Akku %.
- 25 Hz: `B562068A0A00000300000100213028001753` nach `FD01` (RAM+BBR, umkehrbar), nur wenn gemessene Rate < 25 Hz.
- **Verboten:** `Transfer192Mode` (06 41, einmalig brennbares OTP), DFU, MCU-Update, Werkstest. Nie senden.
- Nur ein Gerät gleichzeitig: Solange unsere App verbunden ist, bekommt die Dragy-App keine Daten.

## Engine-Regeln
- **Start:** Stillstand (v < 0,7 m/s, ≥ 1,5 s) im Umkreis von 40 m um das Starttor, dann Losfahren.
  Vorrücken in der Startschlange (bewegt sich und steht wieder im Umkreis) ist kein Start; es zählt der
  letzte Stillstand vor dem Verlassen. Abwürgen kurz hinter der Linie: Startraster des ersten Losfahrens bleibt.
  `launchMs` wird auf v = 0 zurückgerechnet (Regression über die ersten ~1,5 s), Ziel < 60 ms Fehler.
- **Startraster:** `fullMinute`/`halfMinute`: Raster M mit Losrollen in [M − 1,5 s, M + 8 s]; vor M → `jump-start`.
  Sonst `officialStartMs = null`, `no-official-start`.
- **Rollender Start:** Durchfahren des Starttors ohne Stillstand startet nur einen Besichtigungslauf (`recce`),
  der von einem echten Start verdrängt wird. Gegenrichtung zählt nie.
- **Welche WP:** alle Strecken mit passendem Starttor sind Kandidaten (gemeinsamer Start, verschiedene Ziele!).
  Gleiche Strecke mehrfach (WP 1/WP 4): nächste noch offene WP, bei Planzeiten die zeitlich nächste.
- **Ziel:** Tor-Durchfahrt mit Interpolation zwischen zwei Punkten (Position + Tempo), abzüglich
  `antennaToNoseM / v`. Gültig erst ab 85 % der bekannten Länge bzw. Referenz. Ohne Länge: `provisional`,
  endgültig nach Halt oder 60 s ohne erneute Durchfahrt; spätere Durchfahrt im Rundkurs ersetzt die frühere.
- **Rundkurs:** Start- oder Zieltor wird mehrfach passiert; nur die Durchfahrt mit plausibler Strecke zählt.
- **Lücken:** Tor in Datenlücke → über Zeit/Tempo interpolieren, `finish-in-gap`, Unsicherheit erhöhen.
- **Abbruch:** > 4 min Stillstand auf der WP, > 1,5 km abseits ohne Ziel, oder neuer Stillstand am Start einer WP → `aborted`.
- Zielmeldung spätestens 0,5 s nach der Durchfahrt.
- Genauigkeitsziel Simulator (Rauschen wie u-blox M10): |Fehler driveTime| Median < 60 ms, max < 200 ms bei guter Sicht.

## Bedienung
Deutsch, Handy zuerst, vorhandene Bausteine aus `src/components/dragy/ui.tsx`, Farb-Token aus `src/styles.css`
(keine festen Farben in Komponenten; Vorbild TripMasterWorkspace/EventsWorkspace).

## Erkenntnisse aus echten Aufzeichnungen (19.09.2026, DRG71, 10 Hz, dragy·Lap-VBO)
- Beide Starts lagen NICHT auf der vollen Minute der GPS-Uhr (:09,5 und :04,7). Standard für `startRule` ist deshalb
  `launch`; `officialStartMs`/`stageTimeMs` bleiben dann null. `fullMinute` ist eine bewusste Einstellung.
- `suggestStages` verlangt kein Startraster mehr und findet beide Durchgänge ohne Vorgabe.
- Die Startlinie wird während der WP ein zweites Mal überfahren (`tests/stages/double-start.test.ts`).
- Modellkennung `DRG71` wird wie `DRG70` behandelt.
- Die Aufzeichnungen selbst liegen bewusst nicht im Repository.

// ---------------------------------------------------------------------------
// WP-Modul: gemeinsamer Vertrag aller Teile (Engine, Simulator, Speicher, UI,
// native iOS-Aufnahme). Reines TypeScript ohne DOM – dieselbe Datei läuft in
// der WebView, in Tests und (gebündelt) im JavaScriptCore-Kontext der App.
// ---------------------------------------------------------------------------

/** Ein GPS-Messpunkt. tMs ist UTC-Epoch in ms aus der GPS-Uhr, nie Handyzeit. */
export interface GpsSample {
  tMs: number;
  lat: number;
  lon: number;
  speedMs: number;
  /** Kurs über Grund, 0–360°, nur bei Bewegung aussagekräftig. */
  headingDeg: number;
  heightM: number;
  hAccM: number;
  sAccMs: number;
  numSv: number;
  /** u-blox fixType: 0 kein Fix, 2 = 2D, 3 = 3D, 4 = GNSS+DR. */
  fixType: number;
  /** true, wenn der Empfänger Datum und Uhrzeit als vollständig aufgelöst meldet. */
  timeValid: boolean;
}

export type GateSource = "document" | "recce" | "track" | "manual";

/** Mess-Linie quer zur Straße, definiert über einen Punkt. */
export interface Gate {
  lat: number;
  lon: number;
  /** Fahrtrichtung durch das Tor. null = unbekannt, dann gilt die gefahrene Richtung. */
  headingDeg: number | null;
  /** Halbe Breite der Linie in m (Standard 25). */
  halfWidthM: number;
  source: GateSource;
}

/** Referenzlinie einer Strecke, Punkte in Fahrtrichtung, Abstand ca. 5 m. */
export interface RefPath {
  lat: number[];
  lon: number[];
  heightM: number[];
  /** Bogenlänge ab Startlinie in m, streng monoton. */
  distM: number[];
  sourceRunId?: string;
}

export type CourseKind = "sprint" | "circuit";

/** Strecke. Wird von mehreren WPs und über Jahre hinweg geteilt. */
export interface Course {
  id: string;
  name: string;
  kind: CourseKind;
  start: Gate;
  finish: Gate;
  splits: Gate[];
  /** Offizielle Länge in m, falls bekannt. Bei Rundkursen inkl. aller Runden. */
  lengthM: number | null;
  /** Nur informativ (Rundkurs). */
  laps: number | null;
  reference: RefPath | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Wie die offizielle Startzeit bestimmt wird. Standard ist "launch" (ab Losrollen):
 * In echten Aufzeichnungen lagen die Starts nicht auf der vollen Minute der GPS-Uhr.
 */
export type StartRule = "fullMinute" | "halfMinute" | "launch";

export interface RallyStage {
  id: string;
  /** Anzeige, z. B. "WP 4". */
  number: string;
  courseId: string;
  /** UTC-Epoch ms oder null. */
  plannedStartMs: number | null;
  startRule: StartRule;
}

export interface Rally {
  id: string;
  name: string;
  /** ISO-Datum YYYY-MM-DD. */
  dateStart: string;
  dateEnd: string;
  vehicleName: string;
  /** Verknüpfung mit der bestehenden Veranstaltung (Supabase), falls vorhanden. */
  eventId?: string | null;
  /** Abstand GPS-Antenne → Fahrzeugfront in m (Lichtschranke löst an der Front aus). */
  antennaToNoseM: number;
  stages: RallyStage[];
  createdAt: number;
  updatedAt: number;
}

export type RunStatus = "complete" | "aborted";
export type RunKind = "race" | "recce";
export type RunFlag =
  | "gps-gap" // Lücke > 0,5 s während der WP
  | "finish-in-gap" // Ziellinie lag in einer Lücke, Zeit interpoliert
  | "low-accuracy" // hAcc an Start oder Ziel schlecht
  | "no-official-start" // Start passt nicht zum Startraster
  | "jump-start" // losgefahren vor der vollen Minute
  | "rolling-start"
  | "stopped-on-stage"
  | "length-mismatch"
  | "start-missing" // Start lag in einer Datenlücke: status "aborted", finishMs gesetzt, Zeiten null
  | "length-unknown" // Rundkurs ohne Länge, Runden und Referenz: Rundenzahl ungeprüft
  | "start-offset" // Startplatz > 40 m neben der Startkoordinate
  | "finish-offset" // Ziel seitlich außerhalb von halfWidthM, aber eindeutig durchfahren
  | "extra-run"; // zusätzlicher Durchgang, passt zu keiner offenen WP (stageId null)

export interface SplitTime {
  index: number;
  tMs: number;
  elapsedMs: number;
}

export interface StageRun {
  id: string;
  rallyId: string;
  stageId: string | null;
  courseId: string;
  status: RunStatus;
  kind: RunKind;
  /** Moment, in dem das Auto losrollt (auf v = 0 zurückgerechnet). */
  launchMs: number;
  /** Startraster-Zeit (z. B. volle Minute), sonst null. */
  officialStartMs: number | null;
  finishMs: number | null;
  /** Ziel − Losrollen. */
  driveTimeMs: number | null;
  /** Ziel − offizielle Startzeit: vergleichbar mit der Zeitnahme. */
  stageTimeMs: number | null;
  /**
   * 1-Sigma-Unsicherheit der Zielzeit aus hAcc und Zieltempo. Lag das Losrollen in einer
   * Lücke, mindestens 300 und inkl. dessen Unsicherheit (betrifft dann nur driveTimeMs).
   */
  uncertaintyMs: number;
  splits: SplitTime[];
  distanceM: number;
  topSpeedKmh: number;
  avgSpeedKmh: number;
  finishSpeedKmh: number | null;
  flags: RunFlag[];
  /** Abstand Startplatz → Startkoordinate in m, nur bei "start-offset". */
  startOffsetM?: number;
  /** Seitlicher Abstand zur Zielkoordinate in m, nur bei "finish-offset". */
  finishOffsetM?: number;
  /** Vom Fahrer nachgetragene offizielle Zeit. */
  officialResultMs?: number | null;
  source: "dragy" | "vbo" | "gpx" | "sim";
  label?: string;
  /** 10 s vor Losrollen bis 10 s nach Ziel. */
  samples: GpsSample[];
}

/** Kompakter Stand für Anzeige/Benachrichtigung, ohne Rohdaten. */
export type EngineEvent =
  | { type: "at-start"; tMs: number; stageId: string | null; courseId: string }
  | { type: "left-start"; tMs: number }
  | {
      type: "launch";
      tMs: number;
      stageId: string | null;
      courseId: string;
      officialStartMs: number | null;
    }
  | {
      type: "split";
      tMs: number;
      index: number;
      elapsedMs: number;
      stageId: string | null;
      courseId: string;
    }
  /** Sofort nach der Ziellinie. provisional = kann noch korrigiert werden. */
  | {
      type: "finish";
      tMs: number;
      stageId: string | null;
      courseId: string;
      stageTimeMs: number | null;
      driveTimeMs: number;
      uncertaintyMs: number;
      provisional: boolean;
    }
  /** Endgültiger Lauf inkl. Rohdaten. */
  | { type: "run"; run: StageRun };

export type EnginePhase = "roaming" | "at-start" | "on-stage" | "finishing";

export interface EngineSnapshot {
  phase: EnginePhase;
  stageId: string | null;
  courseId: string | null;
  launchMs: number | null;
  officialStartMs: number | null;
  distanceM: number;
  lastSample: GpsSample | null;
  /** Bereits erledigte WPs dieses Tages. */
  completedStageIds: string[];
}

export interface EngineConfig {
  rally: Rally;
  courses: Course[];
  completedStageIds?: string[];
  source?: StageRun["source"];
  newId?: () => string;
  /**
   * Korrektur des Losrollens in ms (Kraftaufbau + Filterverzug des Empfängers).
   * Standard 50; größer = früheres Losrollen. Wirkt nur auf launch-/driveTime.
   */
  launchLagMs?: number;
}

/** Vergleich über Strecke statt über Zeit. Alle Arrays haben gleiche Länge. */
export interface AlignedRun {
  runId: string;
  /** Strecke auf der Referenzlinie in m. */
  distM: number[];
  /** Zeit ab gewählter Nullzeit in ms; NaN außerhalb des gemessenen Bereichs. */
  elapsedMs: number[];
  speedKmh: number[];
  longG: number[];
  latG: number[];
  lat: number[];
  lon: number[];
}

export interface CompareResult {
  baseRunId: string;
  runs: AlignedRun[];
  /** Je Lauf Zeitdifferenz zur Basis in ms (+ = langsamer). */
  deltaMs: Record<string, number[]>;
  sections: CompareSection[];
  /** Summe der besten Sektionen. */
  theoreticalBestMs: number | null;
}

export interface CompareSection {
  index: number;
  fromM: number;
  toM: number;
  label: string;
  /** Zeit je Lauf im Abschnitt. */
  timeMs: Record<string, number>;
  minSpeedKmh: Record<string, number>;
  bestRunId: string;
}

/** Verbindungsschicht: Dragy per Web Bluetooth, nativ oder simuliert. */
export type LinkState =
  "off" | "searching" | "connecting" | "live" | "lost" | "unsupported" | "error";

export interface TransportStatus {
  state: LinkState;
  deviceName: string | null;
  batteryPct: number | null;
  rateHz: number | null;
  numSv: number | null;
  hAccM: number | null;
  message?: string;
}

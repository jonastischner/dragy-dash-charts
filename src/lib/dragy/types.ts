import type { CorrectionStandard } from "./correction";

export interface DragPoint { rpm: number; ps: number }

export interface GearPreset {
  id: string;
  name: string;           // z.B. "3. Gang" oder "Serienübersetzung"
  gearRatio: number;      // Getriebeübersetzung des Gangs (z.B. 1.32)
  finalDrive: number;     // Hinterachs-/Endübersetzung (z.B. 3.46)
  tireSpec: string;       // z.B. "225/45R17"
  rpmFactor: number;      // berechnet: U/min pro km/h
}

export interface GearRatio {
  id: string;
  name: string;   // z.B. "1. Gang"
  ratio: number;  // Getriebeübersetzung dieses Gangs
}

export interface Gearbox {
  id?: string;          // optionale ID (für Multi-Gearbox-Setups)
  name?: string;        // optionaler Anzeigename, z.B. "Serie" / "Kurz"
  finalDrive: number;   // Endübersetzung (Legacy: kombiniert)
  tireSpec: string;     // z.B. "225/45R17"
  gears: GearRatio[];   // Liste der Gänge mit Übersetzung
}

// Entkoppelte Bausteine: Getriebe (nur Gänge + Reifen), Endübersetzung separat,
// Setup als Kombination beider.
export interface GearboxDef {
  id: string;
  name: string;
  tireSpec?: string; // Legacy: früher am Getriebe gepflegt, jetzt am Setup via tireId
  gears: GearRatio[];
}
export interface FinalDriveDef {
  id: string;
  name: string;
  ratio: number;
}
export interface TireDef {
  id: string;
  name: string;
  spec: string; // z.B. "225/45R17"
}
export interface DriveSetup {
  id: string;
  name: string;
  gearboxId: string;
  finalDriveId: string;
  tireId?: string; // Verweis auf Vehicle.tires[]
}

// ---- Auspuff-Simulator (Rechnung: src/lib/dragy/exhaust/)

/** Motor des Auspuff-Simulators. Maße in mm, Steuerzeiten in Grad bei 1 mm Hub. */
export interface EngineSpec {
  bore: number;
  stroke: number;
  rodLength: number;
  compression: number;
  frictionPct: number; // Reibung im Vergleich zum Modell
  intakeValve: number;
  exhaustValve: number;
  intakePort: number; // Durchmesser je Ventil
  headFlowPct: number; // Durchfluss im Vergleich zum Kopf des Abgleichsmotors
  exhaustPort: number; // Durchmesser je Ventil
  exhaustFlangePort: number;
  exhaustPortLength: number; // Ventil bis Flansch am Kopf
  intakeLift: number;
  exhaustLift: number;
  intakeDuration: number;
  exhaustDuration: number;
  intakeLobe: number; // Spreizung
  exhaustLobe: number;
  runnerLength: number; // Trichter bis Ventil
  throttleBore: number;
  throttleShaft: number;
  trumpetDia: number;
  airbox: boolean;
  airboxVolume: number; // Liter
  inletDia: number;
  inletLength: number;
  inletLoss: number; // Widerstandsbeiwert der Zuleitung mit Filter
  airTemp: number; // °C
  airPressure: number; // hPa
}

/** Abgasanlage. Durchmesser innen, alles in mm; Positionen ab Flansch am Stutzenende. */
export interface ExhaustSystem {
  bends: "tight" | "smooth"; // Bögen des Krümmers: eng wie Serie oder weit geschwungen
  primaryDia: number;
  primary1: number; // Länge Zylinder 1 (vorn) ab Flansch am Kopf
  primary2: number;
  primary3: number;
  primary4: number;
  stub14: number; // Stutzen der Paare bis zum Flansch
  stub23: number;
  stubDia: number; // 0 = wie Sekundärrohr
  secondaryDia: number;
  junction: "windowX" | "openX" | "collector";
  junctionPos: number;
  atXDia: number; // 0 = wie Sekundärrohr
  afterXDia: number; // 0 = wie Sekundärrohr
  tailDia: number; // 0 = wie das Rohr davor
  collectorDia: number;
  collectorLength: number;
  mufflerPos: number;
  totalLength: number;
}

/** Motor eines Fahrzeugs, z.B. „2,3 l Rallye" – mehrere je Fahrzeug möglich. */
export interface EngineDef {
  id: string;
  name: string;
  spec: EngineSpec;
}

/** Gerechnete Volllastkurve einer Variante (Motordrehmoment an der Kurbelwelle). */
export interface ExhaustResult {
  model: number; // Stand des Rechenmodells – ältere Ergebnisse werden neu gerechnet
  key: string; // Motor und Anlage, zu denen das Ergebnis gehört
  rpm: number[];
  nm: number[];
}

/** Variante: eine Abgasanlage an einem Motor des Fahrzeugs. */
export interface ExhaustVariant {
  id: string;
  name: string;
  engineId: string; // Verweis auf Vehicle.engines[]
  system: ExhaustSystem;
  result?: ExhaustResult;
}

export interface Vehicle {
  id: string;
  name: string;
  mass: number;         // kg incl. driver/tank
  cd: number;
  area: number;         // m²
  crr: number;
  calibrated: boolean;
  smoothingWindow: number;
  rpmFactorDefault: number; // rpm per km/h
  rpmMatch: { maxRpm: number; maxKmh: number };
  dragCurve: DragPoint[]; // schleppleistung rpm->ps
  gearPresets?: GearPreset[]; // optionale Getriebe-/Gang-Presets (Legacy)
  gearbox?: Gearbox; // Legacy: einzelne Getriebedefinition (wird beim Öffnen in gearboxes migriert)
  gearboxes?: Gearbox[]; // Legacy: mehrere Getriebe mit Endübersetzung inline
  defaultGearboxId?: string; // Legacy: welches Getriebe war Standard
  // Neue, entkoppelte Antriebs-Bausteine:
  gearboxDefs?: GearboxDef[];
  finalDrives?: FinalDriveDef[];
  tires?: TireDef[];
  setups?: DriveSetup[];
  defaultSetupId?: string;
  shiftRpm?: number;   // empfohlene Schaltdrehzahl
  maxRpm?: number;     // Maximaldrehzahl (Begrenzer)
  engines?: EngineDef[]; // Motoren (Auspuff-Simulator)
  currentEngineId?: string; // davon verbaut
  exhaustVariants?: ExhaustVariant[]; // Abgasanlagen an diesen Motoren
  currentExhaustId?: string; // davon verbaut
  imageDataUrl?: string; // optional Fahrzeugbild als data:URL (lokal + Cloud-Sync via JSONB)
  updatedAt?: number;
}

/**
 * Ein Punkt einer auf dem Prüfstand gemessenen Kurve. Anders als bei den
 * GPS-Läufen ist die Leistung hier ein Messwert und wird nicht aus der
 * Beschleunigung abgeleitet.
 */
export interface DynoPoint {
  rpm: number;
  pWheelPs: number | null;   // P-Rad
  pDragPs: number | null;    // P-Schlepp
  pEnginePs: number;         // P-Mot = P-Rad + P-Schlepp
}

/**
 * Eine gemessene Prüfstandskurve (z.B. aus einem MAHA-LPS-Protokoll), die als
 * Lauf importiert wurde.
 */
export interface DynoRun {
  /** Stützpunkte, nach Drehzahl aufsteigend. */
  points: DynoPoint[];
  /**
   * Norm, nach der das Protokoll bereits korrigiert hat ("none" = Rohwerte).
   * Verhindert, dass die App ein zweites Mal korrigiert.
   */
  correctedBy: CorrectionStandard;
  bench?: string;      // z.B. "MAHA LPS3000 4x4"
  operator?: string;   // Prüfer
  measuredAt?: number; // Meßdatum als Epoch-ms
  /**
   * Umgebungsdaten des Protokolls. Bewusst hier und nicht in Session.tempC &
   * Co.: dort gesetzte Werte lösen die eigene Normkorrektur der App aus, das
   * Protokoll ist aber schon korrigiert. Reine Dokumentation.
   */
  env?: { tempC?: number; pressureHpa?: number; rh?: number };
  /** Gedruckte Eckdaten des Protokolls – Ankerwerte und Anzeige. */
  peaks?: {
    psNorm?: number; psRpm?: number;
    nmNorm?: number; nmRpm?: number;
    psWheel?: number; psDrag?: number;
    maxRpm?: number;
  };
  source: "vision" | "manual";
}

export interface Record { t: number; speedKmh: number; heightM: number }

export interface ManualRow { speedKmh: number; t: number | null }

/** Kategorie eines Laufs – Altdaten-Feld, wird für Migration nach ModuleId genutzt. */
export type RunCategory = "power" | "accel" | "coastdown" | "stage" | "lap";

/** Alter Session-Typ – Altdaten-Feld. */
export type SessionKind = "performance" | "rally" | "circuit";

/** Modul: primäre Struktur der App. Eine Session gehört genau zu einem Modul. */
export type ModuleId = "power" | "accel" | "rally" | "circuit";


export interface Session {
  id: string;
  vehicleId: string;
  name: string;
  records: Record[];
  // Optional: nicht gesetzt = vom Nutzer nie eingetragen. Für die Luftdichte
  // wird dann mit Standardwerten gerechnet (STD_ENV in physics.ts), eine
  // Normkorrektur unterbleibt aber bewusst – siehe correction.ts.
  tempC?: number;
  pressureHpa?: number;
  rh?: number;
  manual: boolean;
  manualRows?: ManualRow[];
  createdAt: number;
  /**
   * Zeitpunkt der Aufnahme als Epoch-ms – aus der GPS-Zeit der Rohdaten bzw.
   * dem Dragy-Dateinamen. Nicht zu verwechseln mit createdAt: das ist der
   * Import-Zeitpunkt. Fehlt bei Altdaten und bei Quellen ohne absolute Zeit
   * (Tabellen-Exporte); Anzeige und Sortierung fallen dann auf createdAt zurück.
   */
  recordedAt?: number;
  notes?: string;
  massOverride?: number; // kg, optional per-session Abweichung vom Fahrzeug-Standardgewicht
  module?: ModuleId;     // Modul der Session (Altdaten werden migriert)
  kind?: SessionKind;    // veraltet, nur noch für Migration
  updatedAt?: number;
}

export interface Segment {
  id: string;
  sessionId: string;
  name: string;
  startT: number;
  endT: number;
  rpmFactor: number;
  gearPresetId?: string; // optionaler Verweis auf ein Fahrzeug-Preset (rpmFactor bleibt der resolvierte Wert)
  color: string;
  visible: boolean;
  category?: RunCategory; // Standard: "power"
  calibration?: { crr: number; cdA: number };
  notes?: string;
  /**
   * Aufnahmezeit dieses Laufs als Epoch-ms. Gesetzt, wenn der Lauf aus einer
   * eigenen Datei an eine bestehende Session angehängt wurde: beim Anhängen
   * wird die Zeitachse auf die der Session umgerechnet, die absolute Zeit der
   * Quelldatei wäre sonst unwiederbringlich weg.
   */
  recordedAt?: number;
  /**
   * Gemessene Prüfstandskurve statt aus GPS-Daten gerechneter Werte. Ist sie
   * gesetzt, liefert segmentSamples() diese Kurve unverändert aus – die
   * Session braucht dafür keine Records.
   */
  dyno?: DynoRun;

  updatedAt?: number;
}


export interface AppState {
  vehicles: Vehicle[];
  sessions: Session[];
  segments: Segment[];
  activeVehicleId: string | null;
}

// Modell des Auspuff-Simulators: Vorgaben, Grenzen, Umrechnung der Maße in
// Eingaben des Rechenkerns und Auswertung der Ergebnisse. Reine Funktionen,
// kein DOM – dieselben Dateien nutzt scripts/exhaust-kernel/anchors.ts.

import type {
  EngineDef,
  EngineSpec,
  ExhaustResult,
  ExhaustSystem,
  ExhaustVariant,
  Vehicle,
} from "../types";
import type { KernelGrid, KernelInput, KernelJob } from "./kernel";

/** Erhöhen, sobald sich Kern oder Modellannahmen ändern – verwirft gespeicherte Ergebnisse. */
export const MODEL_VERSION = 1;

// ---------------------------------------------------------------------------
// Vorgaben

const S14_BASE: EngineSpec = {
  bore: 93.4,
  stroke: 84,
  rodLength: 144,
  compression: 10.5,
  frictionPct: 110,
  intakeValve: 37.5,
  exhaustValve: 32,
  intakePort: 28.3,
  headFlowPct: 74,
  exhaustPort: 29.3,
  exhaustFlangePort: 49.2,
  exhaustPortLength: 95,
  intakeLift: 10.7,
  exhaustLift: 10.7,
  intakeDuration: 232,
  exhaustDuration: 232,
  intakeLobe: 112,
  exhaustLobe: 112,
  runnerLength: 340,
  throttleBore: 46,
  throttleShaft: 6,
  trumpetDia: 55,
  airbox: true,
  airboxVolume: 6,
  inletDia: 75,
  inletLength: 500,
  inletLoss: 8,
  airTemp: 30,
  airPressure: 1013,
};

export const ENGINE_PRESETS: Array<{ id: string; name: string; engine: EngineSpec }> = [
  { id: "s14b23", name: "BMW S14B23 Serie, 200 PS", engine: S14_BASE },
  {
    id: "s14b20",
    name: "BMW S14B20 (320is), 192 PS",
    engine: { ...S14_BASE, stroke: 72.6, compression: 10.8, headFlowPct: 69, frictionPct: 108 },
  },
  {
    id: "s14b25",
    name: "BMW S14B25 Evo III, 238 PS",
    engine: {
      ...S14_BASE,
      bore: 95,
      stroke: 87,
      compression: 10.2,
      intakeValve: 38.5,
      headFlowPct: 99,
      frictionPct: 112,
      intakeLift: 11.3,
      exhaustLift: 11.3,
      intakeDuration: 248,
      exhaustDuration: 240,
      intakeLobe: 108,
      exhaustLobe: 108,
      throttleBore: 48,
      trumpetDia: 57,
    },
  },
];

const SYSTEM_BASE: ExhaustSystem = {
  bends: "tight",
  primaryDia: 46,
  primary1: 320,
  primary2: 215,
  primary3: 115,
  primary4: 200,
  stub14: 150,
  stub23: 210,
  stubDia: 46,
  secondaryDia: 57,
  junction: "windowX",
  junctionPos: 500,
  atXDia: 0,
  afterXDia: 0,
  tailDia: 0,
  collectorDia: 77,
  collectorLength: 600,
  mufflerPos: 1950,
  totalLength: 3400,
};

export const SYSTEM_PRESETS: Array<{ id: string; name: string; system: ExhaustSystem }> = [
  {
    id: "serie",
    name: "S14-Serienanlage ohne Kats",
    system: { ...SYSTEM_BASE, secondaryDia: 47, atXDia: 45, afterXDia: 43, junctionPos: 400 },
  },
  { id: "x60", name: "Serienkrümmer, 60×1,5 mit Fenster-X", system: SYSTEM_BASE },
  {
    id: "x60-stub",
    name: "Serienkrümmer, 60×1,5 ab Zusammenführung",
    system: { ...SYSTEM_BASE, stubDia: 0 },
  },
  {
    id: "open60",
    name: "Serienkrümmer, 60×1,5 mit offenem X",
    system: { ...SYSTEM_BASE, junction: "openX" },
  },
  {
    id: "x54",
    name: "Serienkrümmer, 54×2 mit Fenster-X",
    system: { ...SYSTEM_BASE, secondaryDia: 50 },
  },
  {
    id: "collector80",
    name: "Serienkrümmer, 80er Sammlerrohr",
    system: { ...SYSTEM_BASE, junction: "collector", junctionPos: 300, mufflerPos: 1400 },
  },
];

export const DEFAULT_ENGINE = ENGINE_PRESETS[0].engine;
export const DEFAULT_SYSTEM = SYSTEM_PRESETS[0].system;

// ---------------------------------------------------------------------------
// Einstellbare Größen

type NumericKeys<T> = { [K in keyof T]-?: T[K] extends number ? K : never }[keyof T];
export type EngineParam = NumericKeys<EngineSpec>;
export type SystemParam = NumericKeys<ExhaustSystem>;

export interface ParamDef<K extends string> {
  key: K;
  label: string;
  min: number;
  max: number;
  step: number;
  /** Schritt der Plus-/Minus-Knöpfe. */
  nudge: number;
  /** Schritt beim Durchfahren („Maß testen"). */
  sweep: number;
  /** "pipe" = Innendurchmesser, wird mit der passenden Rohrgröße angezeigt. */
  unit: "mm" | "pipe" | "°" | ":1" | "%" | "l" | "°C" | "hPa" | "";
  /** Fester Satz fürs Durchfahren statt gleichmäßiger Schritte. */
  sweepValues?: number[];
}

export interface ParamGroup<K extends string> {
  title: string;
  open?: boolean;
  params: ParamDef<K>[];
}

const def = <K extends string>(
  key: K,
  label: string,
  min: number,
  max: number,
  step: number,
  unit: ParamDef<K>["unit"],
  nudge: number,
  sweep = 30,
  sweepValues?: number[],
): ParamDef<K> => ({ key, label, min, max, step, unit, nudge, sweep, sweepValues });

const PRIMARY = "ab Flansch am Kopf";

export const SYSTEM_GROUPS: ParamGroup<SystemParam>[] = [
  {
    title: "Krümmer",
    open: true,
    params: [
      def("primaryDia", "Primärrohr innen", 38, 56, 0.5, "pipe", 0.5, 2, [42, 44, 46, 48, 50]),
      def("primary1", `Zylinder 1 ${PRIMARY}`, 80, 650, 5, "mm", 5),
      def("primary2", `Zylinder 2 ${PRIMARY}`, 80, 650, 5, "mm", 5),
      def("primary3", `Zylinder 3 ${PRIMARY}`, 80, 650, 5, "mm", 5),
      def("primary4", `Zylinder 4 ${PRIMARY}`, 80, 650, 5, "mm", 5),
      def("stub14", "Stutzen 1–4 bis Flansch", 40, 350, 5, "mm", 5),
      def("stub23", "Stutzen 2–3 bis Flansch", 40, 350, 5, "mm", 5),
      def("stubDia", "Stutzen innen", 38, 72, 0.5, "pipe", 0.5, 4, [46, 50, 54, 57]),
    ],
  },
  {
    title: "Rohre und Zusammenführung",
    open: true,
    params: [
      def(
        "secondaryDia",
        "Sekundärrohr innen",
        40,
        72,
        0.5,
        "pipe",
        0.5,
        4,
        [50, 54, 57, 60.5, 64],
      ),
      def("junctionPos", "Flansch bis Zusammenführung", 150, 1300, 10, "mm", 50, 100),
      def("atXDia", "Rohr direkt am X innen", 40, 72, 0.5, "pipe", 0.5, 4, [43, 46, 50, 54, 57]),
      def(
        "afterXDia",
        "Rohr hinter dem X innen",
        40,
        72,
        0.5,
        "pipe",
        0.5,
        4,
        [43, 46, 50, 54, 57],
      ),
      def("collectorDia", "Sammlerrohr innen", 60, 90, 0.5, "pipe", 0.5, 4, [67, 70, 73, 77, 81]),
      def("collectorLength", "Länge Sammlerrohr", 50, 1500, 10, "mm", 50, 100),
    ],
  },
  {
    title: "Töpfe und Gesamtlänge",
    params: [
      def("mufflerPos", "Flansch bis Vortöpfe", 500, 2800, 10, "mm", 50, 200),
      def("totalLength", "Flansch bis Ende", 2300, 4600, 10, "mm", 50, 200),
      def(
        "tailDia",
        "Rohr ab den Vortöpfen innen",
        40,
        72,
        0.5,
        "pipe",
        0.5,
        4,
        [50, 54, 57, 60.5, 64],
      ),
    ],
  },
];

export const ENGINE_GROUPS: ParamGroup<EngineParam>[] = [
  {
    title: "Hubraum und Verdichtung",
    open: true,
    params: [
      def("bore", "Bohrung", 80, 102, 0.1, "mm", 0.5, 1),
      def("stroke", "Hub", 65, 96, 0.1, "mm", 0.5, 3),
      def("rodLength", "Pleuellänge", 120, 165, 0.5, "mm", 1, 6),
      def("compression", "Verdichtung", 8, 16, 0.1, ":1", 0.5, 1),
      def("frictionPct", "Reibung im Vergleich zum Modell", 60, 140, 1, "%", 5, 10),
    ],
  },
  {
    title: "Nockenwellen",
    params: [
      def("intakeLift", "Ventilhub Einlass", 8, 15, 0.05, "mm", 0.25, 1),
      def("intakeDuration", "Steuerzeit Einlass bei 1 mm Hub", 200, 290, 1, "°", 2, 8),
      def("intakeLobe", "Spreizung Einlass", 90, 125, 1, "°", 1, 4),
      def("exhaustLift", "Ventilhub Auslass", 8, 15, 0.05, "mm", 0.25, 1),
      def("exhaustDuration", "Steuerzeit Auslass bei 1 mm Hub", 200, 290, 1, "°", 2, 8),
      def("exhaustLobe", "Spreizung Auslass", 90, 125, 1, "°", 1, 4),
    ],
  },
  {
    title: "Ventile und Kanäle",
    params: [
      def("intakeValve", "Einlassventil-Durchmesser", 32, 42, 0.1, "mm", 0.5, 1),
      def("exhaustValve", "Auslassventil-Durchmesser", 27, 37, 0.1, "mm", 0.5, 1),
      def("intakePort", "Einlasskanal je Ventil", 23, 34, 0.1, "mm", 0.5, 1.5),
      def(
        "headFlowPct",
        "Durchfluss des Kopfs (100 % = bearbeiteter Rennkopf)",
        50,
        130,
        1,
        "%",
        5,
        10,
      ),
      def("exhaustPort", "Auslasskanal je Ventil", 24, 35, 0.1, "mm", 0.5, 1.5),
      def("exhaustFlangePort", "Auslasskanal am Flansch", 40, 56, 0.1, "mm", 0.5, 2),
      def("exhaustPortLength", "Auslasskanal: Ventil bis Flansch", 60, 130, 1, "mm", 5, 15),
    ],
  },
  {
    title: "Ansaugung und Luft",
    params: [
      def("runnerLength", "Trichter bis Ventil", 200, 460, 1, "mm", 5, 40),
      def("throttleBore", "Drosselklappe", 38, 58, 0.5, "mm", 0.5, 2),
      def("throttleShaft", "Welle der Drosselklappe", 0, 12, 0.5, "mm", 0.5, 2),
      def("trumpetDia", "Trichteröffnung", 40, 85, 0.5, "mm", 1, 5),
      def("airboxVolume", "Volumen der Airbox", 2, 25, 0.5, "l", 0.5, 4),
      def("inletDia", "Zuleitung zur Airbox innen", 45, 130, 1, "mm", 5, 15),
      def("inletLength", "Länge der Zuleitung", 50, 1500, 10, "mm", 50, 200),
      def("inletLoss", "Widerstand der Zuleitung mit Filter", 0, 20, 0.5, "", 0.5, 2),
      def("airTemp", "Temperatur der Ansaugluft", -10, 60, 1, "°C", 5, 10),
      def("airPressure", "Luftdruck", 850, 1050, 1, "hPa", 10, 40),
    ],
  },
];

const AIRBOX_PARAMS: EngineParam[] = ["airboxVolume", "inletDia", "inletLength", "inletLoss"];

/** Spielt diese Größe bei der gewählten Bauart eine Rolle? */
export function systemParamActive(s: ExhaustSystem, key: SystemParam): boolean {
  if (key === "collectorDia" || key === "collectorLength") return s.junction === "collector";
  if (key === "atXDia" || key === "afterXDia") return s.junction !== "collector";
  return true;
}
export function engineParamActive(e: EngineSpec, key: EngineParam): boolean {
  return e.airbox || !AIRBOX_PARAMS.includes(key);
}

// ---------------------------------------------------------------------------
// Rohrgrößen und Anzeige

const PIPES: Record<string, string> = {
  40: "44×2",
  42: "46×2",
  43: "46×1,5",
  44: "48×2",
  45: "48×1,5",
  46: "50×2",
  47: "50×1,5",
  48: "52×2",
  50: "54×2",
  52: "55×1,5",
  54: "57×1,5",
  57: "60×1,5",
  60.5: "63,5×1,5",
  67: "70×1,5",
  73: "76×1,5",
  77: "80×1,5",
};

export function num(v: number, digits = 0): string {
  // Ohne Tausenderpunkt wie in der übrigen App – dort steht der Punkt für Dezimalstellen.
  return v.toLocaleString("de-DE", { maximumFractionDigits: digits, useGrouping: false });
}
export function pipeName(dia: number): string {
  const p = PIPES[String(dia)];
  return p ? `${num(dia, 1)} (${p})` : num(dia, 1);
}
export function formatParam(p: ParamDef<string>, v: number): string {
  if (p.unit === "pipe") return pipeName(v);
  const n = num(v, 2);
  if (p.unit === "") return n;
  return p.unit === "°" || p.unit === ":1" ? n + p.unit : `${n} ${p.unit}`;
}

export function displacementCc(e: EngineSpec): number {
  return ((Math.PI / 4) * e.bore * e.bore * e.stroke * 4) / 1000;
}
/** Ventilüberschneidung in Grad, gemessen bei 1 mm Hub. */
export function overlapDeg(e: EngineSpec): number {
  return e.intakeDuration / 2 - e.intakeLobe + e.exhaustDuration / 2 - e.exhaustLobe;
}
export function engineLabel(e: EngineSpec): string {
  return `${num(displacementCc(e))} cm³, ${num(e.compression, 1)}:1, Nocken ${num(e.intakeDuration)}/${num(e.exhaustDuration)}°`;
}
export function systemLabel(s0: ExhaustSystem): string {
  const s = resolveSystem(s0);
  const short = (d: number) => PIPES[String(d)] ?? `${num(d, 1)} innen`;
  const j =
    s.junction === "collector"
      ? `${short(s.collectorDia)} ab ${num(s.junctionPos)} mm, ${num(s.collectorLength)} mm lang`
      : `${s.junction === "windowX" ? "Fenster-X" : "offenes X"} bei ${num(s.junctionPos)} mm`;
  return `Primär ${short(s.primaryDia)}, Sekundär ${short(s.secondaryDia)}, ${j}`;
}

// ---------------------------------------------------------------------------
// Ändern und Prüfen

/** Löst „wie das Rohr davor" (0) auf und hält die Reihenfolge der Bauteile ein. */
export function resolveSystem(input: ExhaustSystem): ExhaustSystem {
  const s = { ...input };
  if (s.junction === "collector") s.atXDia = s.afterXDia = 0;
  if (!s.stubDia) s.stubDia = s.secondaryDia;
  if (!s.atXDia) s.atXDia = s.secondaryDia;
  if (!s.afterXDia) s.afterXDia = s.secondaryDia;
  if (!s.tailDia) s.tailDia = s.afterXDia;
  if (s.junction === "collector") {
    const end = s.junctionPos + s.collectorLength;
    s.totalLength = Math.max(s.totalLength, end + 1300);
    s.mufflerPos = Math.min(Math.max(s.mufflerPos, end + 50), s.totalLength - 1000);
  } else {
    s.mufflerPos = Math.max(s.mufflerPos, s.junctionPos + 300);
    s.totalLength = Math.max(s.totalLength, s.mufflerPos + 1000);
  }
  return s;
}

/** Setzt ein Maß und zieht abhängige Maße mit, damit die Anlage baubar bleibt. */
export function setSystemParam(
  input: ExhaustSystem,
  key: SystemParam,
  value: number,
): ExhaustSystem {
  const s = { ...input };
  if (key === "secondaryDia") {
    // Rohre, die bisher dem Sekundärrohr entsprachen, folgen ihm weiter.
    for (const k of ["stubDia", "atXDia", "afterXDia", "tailDia"] as const) {
      if (s[k] === s.secondaryDia) s[k] = 0;
    }
  }
  if (key === "afterXDia" && (!s.tailDia || s.tailDia === (s.afterXDia || s.secondaryDia))) {
    s.tailDia = 0;
  }
  s[key] = value;
  if (s.junction === "collector") {
    const end = s.junctionPos + s.collectorLength;
    if (key === "mufflerPos") s.mufflerPos = Math.max(value, end + 50);
    if (key === "junctionPos" || key === "collectorLength") {
      s.mufflerPos = Math.max(s.mufflerPos, end + 50);
    }
    if (key === "totalLength") s.mufflerPos = Math.min(s.mufflerPos, s.totalLength - 1000);
  } else {
    if (key === "junctionPos") s.mufflerPos = Math.max(s.mufflerPos, s.junctionPos + 300);
    if (key === "mufflerPos") s.junctionPos = Math.min(s.junctionPos, s.mufflerPos - 300);
    if (key === "totalLength") {
      s.mufflerPos = Math.min(s.mufflerPos, s.totalLength - 1000);
      s.junctionPos = Math.min(s.junctionPos, s.mufflerPos - 300);
    }
  }
  if (key !== "totalLength") s.totalLength = resolveSystem(s).totalLength;
  return s;
}

function heal<T extends object>(raw: unknown, base: T, groups: ParamGroup<string>[]): T {
  const out = { ...base } as Record<string, unknown>;
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const k of Object.keys(base)) if (typeof src[k] === typeof out[k]) out[k] = src[k];
  for (const p of groups.flatMap((g) => g.params)) {
    const v = out[p.key] as number;
    const inherits = v === 0 && ["stubDia", "atXDia", "afterXDia", "tailDia"].includes(p.key);
    if (!Number.isFinite(v)) out[p.key] = (base as Record<string, unknown>)[p.key];
    else if (!inherits) out[p.key] = Math.min(p.max, Math.max(p.min, v));
  }
  return out as T;
}

/** Fremde oder ältere Daten auf vollständige, zulässige Werte bringen. */
export function healSystem(raw: unknown): ExhaustSystem {
  const s = heal(raw, SYSTEM_BASE, SYSTEM_GROUPS);
  if (!["windowX", "openX", "collector"].includes(s.junction)) s.junction = "windowX";
  if (s.bends !== "tight" && s.bends !== "smooth") s.bends = "tight";
  return s;
}
export function healEngine(raw: unknown): EngineSpec {
  return heal(raw, S14_BASE, ENGINE_GROUPS);
}

// ---------------------------------------------------------------------------
// Schlüssel: gleiche Rechnung = gleicher Schlüssel

const ENGINE_KEYS = Object.keys(S14_BASE) as Array<keyof EngineSpec>;

export function systemKey(input: ExhaustSystem): string {
  const s = resolveSystem(input);
  return [
    s.bends,
    s.primaryDia,
    s.primary1,
    s.primary2,
    s.primary3,
    s.primary4,
    s.stub14,
    s.stub23,
    s.stubDia,
    s.secondaryDia,
    s.junction,
    s.junctionPos,
    s.totalLength,
    s.atXDia,
    s.afterXDia,
    s.tailDia,
    s.mufflerPos,
    ...(s.junction === "collector" ? [s.collectorDia, s.collectorLength] : []),
  ].join("|");
}
export function engineKey(e: EngineSpec): string {
  return ENGINE_KEYS.filter((k) => e.airbox || !(AIRBOX_PARAMS as string[]).includes(k))
    .map((k) => String(e[k]))
    .join("|");
}
export function comboKey(s: ExhaustSystem, e: EngineSpec): string {
  return `${systemKey(s)}#${engineKey(e)}`;
}

// ---------------------------------------------------------------------------
// Modellannahmen und Eingaben des Kerns

type Assumption = Pick<
  Required<KernelInput>,
  | "flow"
  | "fm"
  | "etc"
  | "hw"
  | "bd"
  | "rk"
  | "Kin"
  | "pl"
  | "fe"
  | "tw"
  | "tx"
  | "ht"
  | "rd"
  | "re"
  | "kk"
  | "sv1"
  | "sv2"
> & {
  /** Zuschlag auf die Ansauglänge (m). */
  dL: number;
};

// Was sich nicht messen ließ (Wandwärme, Brenndauer, wirksame Ansauglänge …),
// geht als vier gleichwertige Annahmen ein. Alle vier sind an gemessenen
// Volllastkurven eines 2,3-l-S14-Rennmotors abgeglichen; das Ergebnis ist ihr
// Mittel, ihre Streuung zeigt die Unsicherheit des Abgleichs.
const COMMON = {
  etc: 1,
  rk: 1,
  Kin: 0.05,
  pl: 0.98,
  fe: 1.15,
  tw: 0.9427,
  tx: 0.3941,
  ht: 2.2329,
  rd: 3.3122,
  re: 0.5224,
  kk: 0,
  sv1: 4.5,
  sv2: 2.033,
};
export const ASSUMPTIONS: Assumption[] = [
  { ...COMMON, flow: 0.856, fm: 0.6, dL: -0.0016, hw: 1.4898, bd: 0.92 },
  { ...COMMON, flow: 0.8374, fm: 0.6626, dL: 0.0044, hw: 1.3441, bd: 0.8113 },
  { ...COMMON, flow: 0.8609, fm: 0.6, dL: 0.0308, hw: 1.6, bd: 0.8038 },
  { ...COMMON, flow: 0.9077, fm: 0.6, dL: 0.005, hw: 1.6, bd: 0.7956 },
];
const MEAN_ASSUMPTION: Assumption = {
  ...COMMON,
  flow: 0.8655,
  fm: 0.6157,
  dL: 0.0097,
  hw: 1.5085,
  bd: 0.8327,
};

/** Verluste je Primärrohr, Einmündungswinkel und Verengung der Paare. */
const BENDS = {
  tight: { K: [0.57, 0.3, 0.32, 0.35], angle: 33, neck: 0.8966 },
  smooth: { K: [0.42, 0.4, 0.4, 0.42], angle: 26, neck: 0.92 },
};

/** Druckverlustbeiwert der Drosselklappenwelle aus dem verdeckten Flächenanteil. */
function shaftLoss(e: EngineSpec): number {
  const q = (4 * e.throttleShaft) / (Math.PI * e.throttleBore);
  return (1.1 * q) / (1 - q) ** 2;
}

function kernelInput(system: ExhaustSystem, e: EngineSpec, a: Assumption): KernelInput {
  const s = resolveSystem(system);
  const bends = BENDS[s.bends];
  const mm = 0.001;
  const { dL, ...assumed } = a;
  const base: KernelInput = {
    ...assumed,
    bore: e.bore * mm,
    str: e.stroke * mm,
    rod: e.rodLength * mm,
    CR: e.compression,
    kw: shaftLoss(e),
    dvi: e.intakeValve * mm,
    dve: e.exhaustValve * mm,
    din: e.throttleBore * mm,
    db: e.trumpetDia * mm,
    dpt: e.intakePort * mm * Math.SQRT2,
    flow: (a.flow * e.headFlowPct) / 100,
    fm: (a.fm * e.frictionPct) / 100,
    kh: 2.5,
    pf: 2,
    pin: e.airbox ? 1 : 0.99,
    Lin: e.runnerLength * mm + dL,
    hi: e.intakeLift,
    he: e.exhaustLift,
    di: e.intakeDuration,
    de: e.exhaustDuration,
    ci: e.intakeLobe,
    ce: e.exhaustLobe,
    Lport: e.exhaustPortLength * mm,
    pout: (Math.PI / 2) * (e.exhaustPort * mm) ** 2,
    fla: (Math.PI / 4) * (e.exhaustFlangePort * mm) ** 2,
    Ta: e.airTemp + 273,
    pa: e.airPressure * 100,
    Vp: e.airbox ? e.airboxVolume * mm : 0,
    Dd: e.inletDia * mm,
    Ld: e.inletLength * mm,
    Kd: e.inletLoss,
    // Der Kern zählt die Zylinder vom Flansch aus, hier ist Zylinder 1 vorn.
    // Die Zündfolge 1-3-4-2 bleibt dabei erhalten.
    L4: s.primary1 * mm,
    L3: s.primary2 * mm,
    L2: s.primary3 * mm,
    L1: s.primary4 * mm,
    K1: bends.K[0],
    K2: bends.K[1],
    K3: bends.K[2],
    K4: bends.K[3],
    dp: s.primaryDia * mm,
    neck: (bends.neck * Math.PI * (s.primaryDia * mm) ** 2) / 4,
    ang: bends.angle,
    Ls14: s.stub14 * mm,
    Ls23: s.stub23 * mm,
    ds: s.stubDia * mm,
    dh: s.secondaryDia * mm,
    dr: s.tailDia * mm,
    Lx: s.junctionPos * mm,
  };
  if (s.junction === "collector") {
    const end = s.junctionPos + s.collectorLength;
    return {
      ...base,
      mode: 0,
      dc: s.collectorDia * mm,
      L80: s.collectorLength * mm,
      Lr: (s.totalLength - end) * mm,
      sm: (s.mufflerPos - end) * mm,
    };
  }
  return {
    ...base,
    mode: s.junction === "windowX" ? 5 : 2,
    Ltot: s.totalLength * mm,
    Lr: (s.totalLength - s.mufflerPos + 200) * mm,
    dq: s.atXDia * mm,
    dn: s.afterXDia * mm,
    Aw: 0.0025, // Fensterfläche 25 cm²
  };
}

// ---------------------------------------------------------------------------
// Rechenaufträge

/** Drehzahlen der genauen Kurve und der Sofortkurve. */
export const RPM_EXACT = Array.from({ length: 29 }, (_, i) => 1500 + 250 * i);
export const RPM_PREVIEW = RPM_EXACT.filter((n) => n % 500 === 0);

const GRID_EXACT: KernelGrid = [0.02, 0.014, 0.028, 0.9, 3, 12, 0.003];
const GRID_PREVIEW: KernelGrid = [0.035, 0.028, 0.05, 0.9, 4, 10, 0.004];

export interface IndexedJob {
  /** Zu welchen Stützstellen die Ergebnisse gehören. */
  index: number[];
  job: KernelJob;
}

export function exactJobs(s: ExhaustSystem, e: EngineSpec): IndexedJob[] {
  const lanes = ASSUMPTIONS.map((a) => kernelInput(s, e, a));
  const out: IndexedJob[] = [];
  for (let i = 0; i < RPM_EXACT.length;) {
    // Unten dauern die Umläufe am längsten, dort einzeln – sonst paarweise.
    const index = i < 4 ? [i] : [i, i + 1].filter((k) => k < RPM_EXACT.length);
    out.push({
      index,
      job: { lanes, rpm: index.map((k) => RPM_EXACT[k]), lanesAreRpm: false, grid: GRID_EXACT },
    });
    i += index.length;
  }
  return out;
}

export function previewJobs(s: ExhaustSystem, e: EngineSpec): IndexedJob[] {
  const lanes = [kernelInput(s, e, MEAN_ASSUMPTION)];
  const last = RPM_PREVIEW.length - 1;
  const out: IndexedJob[] = [];
  for (let i = 0; i <= last; i += 4) {
    const index = [0, 1, 2, 3].map((k) => Math.min(i + k, last));
    out.push({
      index,
      job: { lanes, rpm: index.map((k) => RPM_PREVIEW[k]), lanesAreRpm: true, grid: GRID_PREVIEW },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Auswertung

export interface ExhaustCurve {
  exact: boolean;
  rpm: number[];
  nm: number[];
  ps: number[];
  peakPs: number;
  peakPsRpm: number;
  peakNm: number;
  peakNmRpm: number;
  /** Mittleres Drehmoment 3.000–8.000/min – Maß für die Fahrbarkeit. */
  meanNm: number;
  /** Kleinste und größte Spitzenleistung der vier Modellannahmen. */
  psRange?: [number, number];
}

const PS_PER_NM = (2 * Math.PI) / 60 / 735.49875;

export function makeCurve(
  rpm: number[],
  nm: number[],
  exact: boolean,
  psRange?: [number, number],
): ExhaustCurve {
  const ps = nm.map((v, i) => v * rpm[i] * PS_PER_NM);
  const iPs = ps.indexOf(Math.max(...ps));
  const iNm = nm.indexOf(Math.max(...nm));
  const mid = nm.filter((_, i) => rpm[i] >= 3000 && rpm[i] <= 8000);
  return {
    exact,
    rpm,
    nm,
    ps,
    peakPs: ps[iPs],
    peakPsRpm: rpm[iPs],
    peakNm: nm[iNm],
    peakNmRpm: rpm[iNm],
    meanNm: mid.reduce((a, b) => a + b, 0) / mid.length,
    psRange,
  };
}

/** Leichte Glättung (1-2-1) über die Stützstellen. */
export function smooth121(y: number[]): number[] {
  return y.map((v, i) =>
    i === 0
      ? (3 * v + y[1]) / 4
      : i === y.length - 1
        ? (3 * v + y[i - 1]) / 4
        : (y[i - 1] + 2 * v + y[i + 1]) / 4,
  );
}

/** Genaue Kurve aus dem Drehmoment der vier Annahmen (je eine Zeile). */
export function curveFromAssumptions(torque: number[][]): ExhaustCurve {
  const rows = torque.map(smooth121);
  const nm = RPM_EXACT.map((_, i) => rows.reduce((a, r) => a + r[i], 0) / rows.length);
  const peaks = rows.map((r) => Math.max(...r.map((v, i) => v * RPM_EXACT[i] * PS_PER_NM)));
  return makeCurve(RPM_EXACT, nm, true, [Math.min(...peaks), Math.max(...peaks)]);
}

export function toResult(s: ExhaustSystem, e: EngineSpec, c: ExhaustCurve): ExhaustResult {
  return {
    model: MODEL_VERSION,
    key: comboKey(s, e),
    rpm: c.rpm,
    nm: c.nm.map((v) => +v.toFixed(1)),
  };
}
/** Gespeicherte Kurve, sofern sie noch zu Motor, Anlage und Modellstand passt. */
export function storedCurve(v: ExhaustVariant, engine: EngineSpec): ExhaustCurve | null {
  const r = v.result;
  if (!r || r.model !== MODEL_VERSION || r.key !== comboKey(v.system, engine)) return null;
  if (!Array.isArray(r.nm) || r.nm.length !== r.rpm?.length) return null;
  return r.nm.every(Number.isFinite) ? makeCurve(r.rpm, r.nm, true) : null;
}

/** Varianten eines Fahrzeugs samt ihrem Motor; verwaiste Verweise fallen weg. */
export function resolveVariants(
  vehicle: Pick<Vehicle, "engines" | "exhaustVariants">,
): Array<{ variant: ExhaustVariant; engine: EngineDef }> {
  const engines = vehicle.engines ?? [];
  return (vehicle.exhaustVariants ?? []).flatMap((variant) => {
    const engine = engines.find((e) => e.id === variant.engineId);
    return engine ? [{ variant, engine }] : [];
  });
}

/** Drehmoment oder Leistung an einer beliebigen Drehzahl, linear dazwischen. */
export function valueAt(xs: number[], ys: number[], x: number): number | null {
  for (let i = 0; i < xs.length - 1; i++) {
    if (x >= xs[i] && x <= xs[i + 1]) {
      return ys[i] + ((x - xs[i]) / (xs[i + 1] - xs[i])) * (ys[i + 1] - ys[i]);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Austausch als Datei

const FILE_TYPE = "dragy-exhaust";

export interface ExhaustFile {
  engines: EngineDef[];
  variants: ExhaustVariant[];
}

export function exportExhaust(data: ExhaustFile): string {
  return JSON.stringify({ type: FILE_TYPE, version: 1, ...data }, null, 1);
}

function parseExhaust(text: string): ExhaustFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Die Datei ist kein gültiges JSON.");
  }
  const file = data as { type?: string; engines?: unknown; variants?: unknown };
  if (file?.type !== FILE_TYPE || !Array.isArray(file.engines) || !Array.isArray(file.variants)) {
    throw new Error("Die Datei enthält keine Motoren und Varianten des Auspuff-Simulators.");
  }
  const nameOf = (raw: unknown, fallback: string) =>
    (typeof raw === "string" && raw.trim() ? raw.trim() : fallback).slice(0, 60);
  const engines = file.engines.slice(0, 50).map((raw, i): EngineDef => {
    const e = (raw ?? {}) as Partial<EngineDef>;
    return { id: String(e.id), name: nameOf(e.name, `Motor ${i + 1}`), spec: healEngine(e.spec) };
  });
  const variants = file.variants.slice(0, 200).map((raw, i): ExhaustVariant => {
    const v = (raw ?? {}) as Partial<ExhaustVariant>;
    return {
      id: String(v.id),
      name: nameOf(v.name, `Variante ${i + 1}`),
      engineId: String(v.engineId),
      system: healSystem(v.system),
      result: v.result,
    };
  });
  return { engines, variants };
}

/**
 * Datei in den Bestand eines Fahrzeugs übernehmen. Motoren und Varianten, die es
 * mit gleichen Maßen schon gibt, werden nicht verdoppelt.
 */
export function mergeExhaustFile(
  vehicle: Pick<Vehicle, "engines" | "exhaustVariants">,
  text: string,
  newId: () => string,
): ExhaustFile & { addedEngines: number; addedVariants: number; skipped: number } {
  const file = parseExhaust(text);
  const engines = [...(vehicle.engines ?? [])];
  const variants = [...(vehicle.exhaustVariants ?? [])];
  const before = { e: engines.length, v: variants.length };
  const idMap = new Map<string, string>();
  for (const e of file.engines) {
    const same = engines.find((x) => engineKey(x.spec) === engineKey(e.spec));
    const id = same?.id ?? newId();
    if (!same) engines.push({ ...e, id });
    idMap.set(e.id, id);
  }
  let skipped = 0;
  for (const v of file.variants) {
    const engineId = idMap.get(v.engineId);
    const spec = engines.find((e) => e.id === engineId)?.spec;
    const known = variants.some(
      (x) => x.engineId === engineId && systemKey(x.system) === systemKey(v.system),
    );
    if (!engineId || !spec || known) {
      skipped++;
      continue;
    }
    const next: ExhaustVariant = { ...v, id: newId(), engineId };
    if (!storedCurve(next, spec)) delete next.result;
    variants.push(next);
  }
  return {
    engines,
    variants,
    addedEngines: engines.length - before.e,
    addedVariants: variants.length - before.v,
    skipped,
  };
}

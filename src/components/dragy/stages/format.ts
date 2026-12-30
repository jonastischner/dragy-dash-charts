import type { Course, Rally, RallyStage, TransportStatus } from "@/lib/stages/types";
import type { StoredRun } from "@/lib/stages/session";

/** m:ss,t – abgeschnitten wie bei der Zeitnahme, nicht gerundet. */
export function fmtTime(ms: number | null | undefined, decimals = 1): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  const k = 10 ** decimals;
  const u = Math.floor((Math.max(0, ms) / 1000) * k + 1e-6);
  const h = Math.floor(u / (3600 * k));
  const m = Math.floor(u / (60 * k)) % 60;
  const s = Math.floor(u / k) % 60;
  const head = h
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
  return decimals ? `${head},${String(u % k).padStart(decimals, "0")}` : head;
}

export function fmtDelta(ms: number | null | undefined, decimals = 1): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  const v = (Math.abs(ms) / 1000).toFixed(decimals);
  const sign = Number(v) === 0 ? "±" : ms < 0 ? "−" : "+";
  return sign + v.replace(".", ",");
}

export const fmtNum = (v: number | null | undefined, decimals = 0): string =>
  v === null || v === undefined || !Number.isFinite(v)
    ? "–"
    : v.toLocaleString("de-DE", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });

export const fmtKm = (m: number | null | undefined, decimals = 2): string =>
  m === null || m === undefined ? "–" : `${fmtNum(m / 1000, decimals)} km`;

export const fmtClock = (ms: number, seconds = false): string =>
  new Date(ms).toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });

export const fmtDate = (ms: number): string =>
  new Date(ms).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });

/** YYYY-MM-DD ohne Zeitzonen-Sprung. */
export function fmtIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return d ? `${d}.${m}.${y}` : iso;
}

export const fmtRange = (r: Pick<Rally, "dateStart" | "dateEnd">): string =>
  r.dateStart === r.dateEnd
    ? fmtIsoDate(r.dateStart)
    : `${fmtIsoDate(r.dateStart)} bis ${fmtIsoDate(r.dateEnd)}`;

export function localIso(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "5:12,3", "5.12,34", "312,3" → ms. */
export function parseTime(text: string): number | null {
  const m = /^\s*(?:(\d{1,2})\s*[:.]\s*)?(\d{1,3})(?:\s*[,.]\s*(\d{1,3}))?\s*$/.exec(text);
  if (!m) return null;
  const s = Number(m[2]);
  if (m[1] !== undefined && s > 59) return null;
  return (Number(m[1] ?? 0) * 60 + s) * 1000 + Number((m[3] ?? "0").padEnd(3, "0"));
}

/** So weit lag die gefahrene Linie neben der angegebenen Koordinate. */
export const offsetOf = (r: StoredRun, which: "start" | "finish"): number | null => {
  const v = which === "start" ? r.startOffsetM : r.finishOffsetM;
  return typeof v === "number" && Number.isFinite(v) ? Math.abs(v) : null;
};

/** Was die GPS-Lücke für die Zeit bedeutet, hängt davon ab, wo sie lag. */
function gapText(r: StoredRun, about: string): string {
  if (r.finishMs === null || r.status === "aborted")
    return "GPS-Lücke unterwegs. Lag das Ziel darin, fehlt deshalb die Zeit";
  // Ein geschätztes Losrollen meldet die Erkennung über mindestens 0,3 s Unsicherheit.
  if (r.uncertaintyMs >= 300)
    return r.stageTimeMs !== null
      ? "GPS-Lücke beim Losfahren, die Zeit ab Losrollen ist geschätzt"
      : `GPS-Lücke beim Losfahren, Zeit nur auf ${about} genau`;
  return "GPS-Lücke unterwegs, Start und Ziel sind sauber gemessen";
}

/** Kennzeichen eines Laufs in Alltagssprache, das Wichtigste zuerst. */
export function flagTexts(r: StoredRun): string[] {
  const about = `±${fmtNum(Math.max(100, r.uncertaintyMs) / 1000, 1)} s`;
  const off = (which: "start" | "finish") => {
    const m = offsetOf(r, which);
    return m === null ? "neben" : `${fmtNum(m)} m neben`;
  };
  const text: Array<[string, () => string]> = [
    ["start-missing", () => "Gefahren, aber ohne Zeit: Am Start fehlen die GPS-Daten"],
    [
      "length-unknown",
      () => "Rundenzahl nicht geprüft, weil Länge und Runden fehlen. Bitte prüfen",
    ],
    ["finish-in-gap", () => `GPS-Lücke im Ziel, Zeit ${about}`],
    ["extra-run", () => "Keiner WP zugeordnet"],
    ["finish-offset", () => `Ziel lag ${off("finish")} der angegebenen Koordinate`],
    ["start-offset", () => `Start lag ${off("start")} der angegebenen Koordinate`],
    ["length-mismatch", () => "Gefahrene Strecke passt nicht zur Länge aus den Unterlagen"],
    ["low-accuracy", () => `Schwacher GPS-Empfang an Start oder Ziel, Zeit ${about}`],
    ["gps-gap", () => gapText(r, about)],
    [
      "no-official-start",
      () => "Kein Start zur vollen Minute erkannt, es gilt die Zeit ab Losrollen",
    ],
    ["jump-start", () => "Vor der vollen Minute losgerollt"],
    ["rolling-start", () => "Ohne Halt über die Startlinie gefahren"],
    ["stopped-on-stage", () => "Halt unterwegs"],
  ];
  const has = r.flags as string[];
  const lateMs = r.officialStartMs === null ? 0 : r.launchMs - r.officialStartMs;
  const late =
    lateMs > 2500 && !has.includes("gps-gap")
      ? [
          `Erst ${fmtNum(lateMs / 1000, 1)} s nach der vollen Minute losgerollt. Passt „Zeit zählt ab“?`,
        ]
      : [];
  return late.concat(
    text
      .filter(
        ([f]) =>
          has.includes(f) &&
          !(f === "gps-gap" && (has.includes("finish-in-gap") || has.includes("start-missing"))) &&
          !(f === "no-official-start" && has.includes("start-missing")) &&
          // Aus einer GPS-Lücke heraus geschätzt, taugt das Losrollen nicht für diesen Vorwurf.
          !(f === "jump-start" && has.includes("gps-gap") && r.uncertaintyMs >= 300),
      )
      .map(([, t]) => t()),
  );
}

const SERIOUS = [
  "start-missing",
  "length-unknown",
  "finish-in-gap",
  "extra-run",
  "finish-offset",
  "start-offset",
  "length-mismatch",
];
/** Hinweis, den der Fahrer schon in der Liste sehen muss. */
export const seriousNote = (r: StoredRun): string | null =>
  r.flags.some((f: string) => SERIOUS.includes(f) || (f === "gps-gap" && r.status === "aborted"))
    ? (flagTexts(r)[0] ?? null)
    : null;

/** WPs ohne Lauf, obwohl schon eine spätere gefahren ist (oder der Tag vorbei). */
export function unrecorded(rally: Rally, runs: StoredRun[], nowMs = Date.now()): RallyStage[] {
  const has = new Set(runs.filter((r) => r.kind === "race").map((r) => r.stageId));
  const last = rally.stages.reduce((m, s, i) => (has.has(s.id) ? i : m), -1);
  // Ganz ohne Läufe ist die Rallye noch gar nicht gefahren.
  return rally.stages.filter(
    (s, i) => i < last && !has.has(s.id) && (s.plannedStartMs === null || s.plannedStartMs < nowMs),
  );
}

/** Verbindung in Alltagssprache: Kurzfassung, Einzelheiten, Zustand. */
export function linkText(l: TransportStatus): {
  title: string;
  detail: string;
  tone: "ok" | "wait" | "bad" | "off";
} {
  const detail = [
    l.rateHz ? `${l.rateHz} Hz` : null,
    l.numSv ? `${l.numSv} Satelliten` : null,
    l.batteryPct !== null ? `Akku ${l.batteryPct} %` : null,
  ].filter(Boolean) as string[];
  switch (l.state) {
    case "live":
      return { title: "Dragy verbunden", detail: detail.join(", "), tone: "ok" };
    case "searching":
      return {
        title: "Suche Dragy",
        detail: "Dragy einschalten, Dragy-App schließen",
        tone: "wait",
      };
    case "connecting":
      return { title: "Verbinde mit Dragy", detail: l.deviceName ?? "", tone: "wait" };
    case "lost":
      return {
        title: "Verbindung unterbrochen",
        detail: "Verbindet sich von selbst wieder",
        tone: "wait",
      };
    case "unsupported":
      return {
        title: "Kein Bluetooth in diesem Browser",
        detail: "Zum Aufnehmen die iPhone-App oder Chrome auf Android nehmen",
        tone: "bad",
      };
    case "error":
      return { title: "Dragy nicht verbunden", detail: l.message ?? "", tone: "bad" };
    default:
      return { title: "Dragy nicht verbunden", detail: l.message ?? "", tone: "off" };
  }
}

export const stageOf = (rally: Rally | null | undefined, stageId: string | null) =>
  rally?.stages.find((s) => s.id === stageId) ?? null;

/** "WP 4", bei importierten Läufen deren Name. */
export function runTitle(r: StoredRun, rally: Rally | null | undefined): string {
  return (
    stageOf(rally, r.stageId)?.number ?? r.label ?? (r.kind === "recce" ? "Durchfahrt" : "Ohne WP")
  );
}

/** Für Vergleiche über Jahre: "WP 1, 2025". */
export const runLabel = (r: StoredRun, rally: Rally | null | undefined): string =>
  `${runTitle(r, rally)}, ${new Date(r.launchMs).getFullYear()}`;

export const cleanCourseName = (c: Pick<Course, "name"> | null | undefined): string =>
  c?.name.replace(/\s*\(Simulation\)$/, "") ?? "Unbekannte Strecke";

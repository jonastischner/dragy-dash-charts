// CSV für das deutsche Excel: Semikolon, Dezimalkomma, UTF-8 mit BOM, CRLF.
import type { CompareResult, GpsSample, StageRun } from "../types";

const BOM = "\uFEFF";
const NL = "\r\n";

const n = (v: number | null | undefined, digits: number) =>
  v === null || v === undefined || !Number.isFinite(v) ? "" : v.toFixed(digits).replace(".", ",");

/** Text absichern: Trennzeichen maskieren, Formeln in Zellen entschärfen. */
function t(s: string): string {
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const build = (rows: string[][]) => BOM + rows.map((r) => r.join(";")).join(NL) + NL;

const offset = (ms: number) =>
  `${String(Math.floor(ms / 3_600_000) % 24).padStart(2, "0")}:${String(Math.floor(ms / 60_000) % 60).padStart(2, "0")}:${((ms % 60_000) / 1000).toFixed(3).padStart(6, "0").replace(".", ",")}`;

/** Vergleich über die Strecke: je Lauf Zeit, Differenz, Tempo, G. */
export function compareToCsv(result: CompareResult, names: Record<string, string> = {}): string {
  const nm = (id: string) => names[id] ?? id;
  const head = ["Strecke [m]"];
  for (const r of result.runs) {
    const x = nm(r.runId);
    head.push(
      `${x} Zeit [s]`,
      `${x} Differenz [s]`,
      `${x} Tempo [km/h]`,
      `${x} längs [g]`,
      `${x} quer [g]`,
    );
  }
  const rows = [head.map(t)];
  const len = result.runs[0]?.distM.length ?? 0;
  for (let i = 0; i < len; i++) {
    const row = [n(result.runs[0].distM[i], 1)];
    for (const r of result.runs)
      row.push(
        n(r.elapsedMs[i] / 1000, 3),
        n((result.deltaMs[r.runId]?.[i] ?? NaN) / 1000, 3),
        n(r.speedKmh[i], 1),
        n(r.longG[i], 2),
        n(r.latG[i], 2),
      );
    rows.push(row);
  }
  return build(rows);
}

/** Abschnittstabelle zum Vergleich. */
export function sectionsToCsv(result: CompareResult, names: Record<string, string> = {}): string {
  const ids = result.runs.map((r) => r.runId);
  const nm = (id: string) => names[id] ?? id;
  const rows = [
    [
      "Abschnitt",
      "von [m]",
      "bis [m]",
      ...ids.flatMap((id) => [`${nm(id)} Zeit [s]`, `${nm(id)} min. Tempo [km/h]`]),
      "Schnellster",
    ].map(t),
  ];
  for (const s of result.sections)
    rows.push([
      t(s.label),
      n(s.fromM, 0),
      n(s.toM, 0),
      ...ids.flatMap((id) => [n(s.timeMs[id] / 1000, 3), n(s.minSpeedKmh[id], 1)]),
      t(nm(s.bestRunId)),
    ]);
  return build(rows);
}

/** Alle Rohpunkte, Zeit in UTC und ab Losrollen. */
export function samplesToCsv(samples: GpsSample[], launchMs?: number): string {
  const rows = [
    [
      "Datum (UTC)",
      "Uhrzeit (UTC)",
      "Zeit ab Start [s]",
      "Breite [°]",
      "Länge [°]",
      "Tempo [km/h]",
      "Kurs [°]",
      "Höhe [m]",
      "Lagegenauigkeit [m]",
      "Tempogenauigkeit [km/h]",
      "Satelliten",
    ],
  ];
  const t0 = launchMs ?? samples[0]?.tMs ?? 0;
  for (const s of samples)
    rows.push([
      new Date(s.tMs).toISOString().slice(0, 10).split("-").reverse().join("."),
      offset(((s.tMs % 86_400_000) + 86_400_000) % 86_400_000),
      n((s.tMs - t0) / 1000, 3),
      n(s.lat, 8),
      n(s.lon, 8),
      n(s.speedMs * 3.6, 2),
      n(s.headingDeg, 1),
      n(s.heightM, 1),
      n(s.hAccM, 2),
      n(s.sAccMs * 3.6, 2),
      String(s.numSv),
    ]);
  return build(rows);
}

/** Ergebnisliste: ein Lauf je Zeile. */
export function runsToCsv(runs: StageRun[], names: Record<string, string> = {}): string {
  const rows = [
    [
      "Lauf",
      "Datum (UTC)",
      "Startzeit (UTC)",
      "WP-Zeit [s]",
      "Fahrzeit [s]",
      "Offizielle Zeit [s]",
      "Unsicherheit [s]",
      "Länge [m]",
      "Schnitt [km/h]",
      "Spitze [km/h]",
      "Status",
      "Hinweise",
    ],
  ];
  for (const r of runs)
    rows.push([
      t(names[r.id] ?? r.label ?? r.id),
      new Date(r.launchMs).toISOString().slice(0, 10).split("-").reverse().join("."),
      offset((r.officialStartMs ?? r.launchMs) % 86_400_000),
      n(r.stageTimeMs === null ? null : r.stageTimeMs / 1000, 3),
      n(r.driveTimeMs === null ? null : r.driveTimeMs / 1000, 3),
      n(r.officialResultMs == null ? null : r.officialResultMs / 1000, 3),
      n(r.uncertaintyMs / 1000, 3),
      n(r.distanceM, 0),
      n(r.avgSpeedKmh, 1),
      n(r.topSpeedKmh, 1),
      r.status === "complete" ? "gewertet" : "abgebrochen",
      t(r.flags.join(", ")),
    ]);
  return build(rows);
}

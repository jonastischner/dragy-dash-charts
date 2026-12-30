// Sicherung als JSON: Veranstaltungen, Strecken und Läufe. Roh-UBX wird getrennt exportiert.
import type { Course, Rally, StageRun } from "../types";
import { packedFromJson, packedToJson, packSamples, unpackSamples, type PackedJson } from "./pack";

export const BACKUP_FORMAT = "rally-stages-backup";
export const BACKUP_VERSION = 1;

export interface BackupData {
  rallies: Rally[];
  courses: Course[];
  runs: StageRun[];
}

type JsonRun = Omit<StageRun, "samples"> & { samples: PackedJson };

export function createBackup(data: BackupData, now = Date.now()): string {
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date(now).toISOString(),
    rallies: data.rallies,
    courses: data.courses,
    runs: data.runs.map((r): JsonRun => ({ ...r, samples: packedToJson(packSamples(r.samples)) })),
  });
}

export function parseBackup(json: string): BackupData {
  let o: {
    format?: string;
    version?: number;
    rallies?: Rally[];
    courses?: Course[];
    runs?: JsonRun[];
  };
  try {
    o = JSON.parse(json.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Die Sicherung ist keine gültige JSON-Datei.");
  }
  if (o?.format !== BACKUP_FORMAT) throw new Error("Das ist keine Sicherung des WP-Moduls.");
  if ((o.version ?? 0) > BACKUP_VERSION)
    throw new Error(
      "Die Sicherung stammt aus einer neueren App-Version. Bitte zuerst aktualisieren.",
    );
  const list = <T extends { id: string }>(x: T[] | undefined): T[] =>
    Array.isArray(x) ? x.filter((e) => e && typeof e.id === "string") : [];
  return {
    rallies: list(o.rallies),
    courses: list(o.courses),
    runs: list(o.runs).map((r) => ({ ...r, samples: unpackSamples(packedFromJson(r.samples)) })),
  };
}

export interface MergeResult {
  /** Nur das, was neu gespeichert werden muss. */
  put: BackupData;
  added: { rallies: number; courses: number; runs: number };
  updated: { rallies: number; courses: number; runs: number };
  /** Bereits vorhanden, unverändert gelassen. */
  skipped: number;
}

/** Zwei Läufe sind derselbe, wenn Strecke und Losrollen übereinstimmen (z. B. neu geschnitten). */
const SAME_LAUNCH_MS = 500;

/**
 * Sicherung in den Bestand einfügen. Rallyes/Strecken: die neuere Fassung gewinnt.
 * Läufe: der vorhandene bleibt, nur fehlende Nachträge (offizielle Zeit, Name) kommen dazu.
 */
export function mergeBackup(existing: BackupData, incoming: BackupData): MergeResult {
  const res: MergeResult = {
    put: { rallies: [], courses: [], runs: [] },
    added: { rallies: 0, courses: 0, runs: 0 },
    updated: { rallies: 0, courses: 0, runs: 0 },
    skipped: 0,
  };
  const newer = <T extends { id: string; updatedAt: number }>(
    key: "rallies" | "courses",
    old: T[],
    inc: T[],
    out: T[],
  ) => {
    const byId = new Map(old.map((x) => [x.id, x]));
    for (const x of inc) {
      const o = byId.get(x.id);
      if (!o) res.added[key]++;
      else if ((x.updatedAt ?? 0) > (o.updatedAt ?? 0)) res.updated[key]++;
      else {
        res.skipped++;
        continue;
      }
      byId.set(x.id, x);
      out.push(x);
    }
  };
  newer("rallies", existing.rallies, incoming.rallies, res.put.rallies);
  newer("courses", existing.courses, incoming.courses, res.put.courses);
  const runs = [...existing.runs];
  for (const r of incoming.runs) {
    const i = runs.findIndex(
      (x) =>
        x.id === r.id ||
        (x.courseId === r.courseId && Math.abs(x.launchMs - r.launchMs) < SAME_LAUNCH_MS),
    );
    if (i < 0) {
      res.added.runs++;
      runs.push(r);
      res.put.runs.push(r);
      continue;
    }
    const o = runs[i];
    const m: StageRun = {
      ...o,
      officialResultMs: o.officialResultMs ?? r.officialResultMs ?? null,
      label: o.label ?? r.label,
    };
    if ((o.officialResultMs ?? null) !== m.officialResultMs || o.label !== m.label) {
      res.updated.runs++;
      runs[i] = m;
      res.put.runs.push(m);
    } else res.skipped++;
  }
  return res;
}

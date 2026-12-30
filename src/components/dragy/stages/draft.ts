// Entwurf einer Rallye im Editor: Strecken mit ihren WPs, auch wenn Start oder Ziel noch fehlen.
import { parseCoordinate, parseCoordinates } from "@/lib/stages/coords";
import { haversineM } from "@/lib/stages/geo";
import { stageNumbers, waypointRole, type GeoStage } from "@/lib/stages/io";
import { isSim, type StoredRally } from "@/lib/stages/session";
import type { StageSuggestion } from "@/lib/stages/suggest";
import type { Course, Gate, GateSource, RallyStage, RefPath, StartRule } from "@/lib/stages/types";
import type { CloudStage } from "./context";

export interface DraftPass {
  id: string;
  number: string;
  plannedStartMs: number | null;
  startRule: StartRule;
}

export interface DraftCourse {
  id: string;
  /** Aus dem Speicher; null = neu. */
  stored: Course | null;
  name: string;
  kind: Course["kind"];
  lengthM: number | null;
  laps: number | null;
  start: Gate | null;
  finish: Gate | null;
  splits: Gate[];
  reference: RefPath | null;
  passes: DraftPass[];
}

/** Gefunden in Unterlagen, Datei oder Aufzeichnung. */
export interface FoundStage {
  numbers: string[];
  name: string;
  start: { lat: number; lon: number } | null;
  finish: { lat: number; lon: number } | null;
  source: GateSource;
  lengthM: number | null;
  plannedStartMs: number | null;
  kind?: Course["kind"];
  course?: Course;
  note?: string;
}

export const uid = (prefix: string): string =>
  prefix +
  (typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

export const makeGate = (p: { lat: number; lon: number }, source: GateSource): Gate => ({
  lat: p.lat,
  lon: p.lon,
  headingDeg: null,
  halfWidthM: 25,
  source,
});

export const fmtPoint = (p: { lat: number; lon: number } | null): string =>
  p ? `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}` : "";

/** "Voßwinkel 2", "Voßwinkel II" und "Voßwinkel" sind dieselbe Strecke. */
export const baseName = (s: string): string =>
  s
    .replace(/\s*(?:[(/-]\s*)?(?:\b(?:I{1,3}|IV)\b|\b\d\b)\)?\s*$/, "")
    .trim()
    .toLowerCase();

const numOf = (s: string) => Number(/\d+/.exec(s)?.[0] ?? NaN);

export function nextNumber(list: DraftCourse[]): string {
  const n = Math.max(0, ...list.flatMap((c) => c.passes.map((p) => numOf(p.number) || 0)));
  return `WP ${n + 1}`;
}

export const newPass = (number: string, plannedStartMs: number | null = null): DraftPass => ({
  id: uid("stage-"),
  number,
  plannedStartMs,
  startRule: "launch",
});

export const emptyCourse = (number: string): DraftCourse => ({
  id: uid("course-"),
  stored: null,
  name: "",
  kind: "sprint",
  lengthM: null,
  laps: null,
  start: null,
  finish: null,
  splits: [],
  reference: null,
  passes: [newPass(number)],
});

export const fromCourse = (c: Course, passes: DraftPass[]): DraftCourse => ({
  id: c.id,
  stored: c,
  name: c.name,
  kind: c.kind,
  lengthM: c.lengthM,
  laps: c.laps,
  start: c.start,
  finish: c.finish,
  splits: c.splits,
  reference: c.reference,
  passes,
});

export function loadDraft(rally: StoredRally | null, courses: Course[]): DraftCourse[] {
  if (!rally) return [];
  const out: DraftCourse[] = [];
  for (const s of rally.stages) {
    const c = courses.find((x) => x.id === s.courseId);
    if (!c) continue;
    let d = out.find((x) => x.id === c.id);
    if (!d) out.push((d = fromCourse(c, [])));
    d.passes.push({
      id: s.id,
      number: s.number,
      plannedStartMs: s.plannedStartMs,
      startRule: s.startRule,
    });
  }
  return [...out, ...((rally.drafts ?? []) as DraftCourse[])];
}

export const isReady = (d: DraftCourse): boolean => d.start !== null && d.finish !== null;

/** Entwurf → Strecken und WPs für den Speicher. Unfertiges bleibt als Entwurf liegen. */
export function buildDraft(list: DraftCourse[], now = Date.now()) {
  const ready = list.filter(isReady);
  const courses = ready.map((d): Course => {
    const base = {
      id: d.id,
      name: d.name.trim() || d.passes.map((p) => p.number).join("/"),
      kind: d.kind,
      start: d.start as Gate,
      finish: d.finish as Gate,
      splits: d.splits,
      lengthM: d.lengthM,
      laps: d.laps,
      reference: d.reference,
    };
    const same =
      d.stored &&
      (Object.keys(base) as Array<keyof typeof base>).every(
        (k) => JSON.stringify(base[k]) === JSON.stringify((d.stored as Course)[k]),
      );
    return same
      ? (d.stored as Course)
      : { ...base, createdAt: d.stored?.createdAt ?? now, updatedAt: now };
  });
  const stages = ready
    .flatMap((d) => d.passes.map((p): RallyStage => ({ ...p, courseId: d.id })))
    .sort((a, b) =>
      a.plannedStartMs !== null && b.plannedStartMs !== null
        ? a.plannedStartMs - b.plannedStartMs
        : numOf(a.number) - numOf(b.number) || a.number.localeCompare(b.number),
    );
  return {
    courses: courses.filter((c, i) => c !== ready[i].stored),
    stages,
    drafts: list.filter((d) => !isReady(d)),
  };
}

/** Gefundenes einsortieren: gleiche Strecke → weiterer Durchgang, sonst neue Karte. */
export function mergeFound(list: DraftCourse[], found: FoundStage[]): DraftCourse[] {
  const out = list.map((d) => ({ ...d, passes: [...d.passes] }));
  for (const f of found) {
    const numbers = f.numbers.length ? f.numbers : [nextNumber(out)];
    // Dieselbe WP noch einmal (z. B. erst PDF, dann Koordinaten): ergänzen statt verdoppeln.
    let d = out.find((x) =>
      x.passes.some((p) => numbers.some((n) => numOf(n) === numOf(p.number))),
    );
    d ??= out.find(
      (x) =>
        (f.name && x.name && baseName(f.name) === baseName(x.name)) ||
        (!!f.start &&
          !!f.finish &&
          !!x.start &&
          !!x.finish &&
          haversineM(f.start, x.start) < 100 &&
          haversineM(f.finish, x.finish) < 100),
    );
    if (!d) {
      d = f.course ? fromCourse(f.course, []) : { ...emptyCourse(""), passes: [] };
      d.stored = null;
      d.name = f.name;
      out.push(d);
    }
    if (!d.name) d.name = f.name;
    if (f.start) d.start = f.course?.start ?? makeGate(f.start, f.source);
    if (f.finish) d.finish = f.course?.finish ?? makeGate(f.finish, f.source);
    if (f.course?.reference) d.reference = f.course.reference;
    if (f.lengthM) d.lengthM = f.lengthM;
    if (f.kind) d.kind = f.kind;
    else if (
      /rundkurs|rundstrecke|circuit/i.test(f.name) ||
      (d.start && d.finish && haversineM(d.start, d.finish) < 150)
    )
      d.kind = "circuit";
    for (const n of numbers) {
      const p = d.passes.find((x) => numOf(x.number) === numOf(n));
      if (!p) d.passes.push(newPass(n, numbers.length === 1 ? f.plannedStartMs : null));
      else if (f.plannedStartMs !== null && numbers.length === 1)
        p.plannedStartMs = f.plannedStartMs;
    }
    d.passes.sort((a, b) => numOf(a.number) - numOf(b.number));
  }
  return out;
}

/** Bekannte Strecke aus früheren Jahren mit Start in der Nähe. */
export function knownNearby(d: DraftCourse, courses: Course[], used: string[]) {
  if (!d.start || d.stored) return null;
  let best: { course: Course; startM: number } | null = null;
  for (const c of courses) {
    if (isSim(c) || used.includes(c.id)) continue;
    const startM = haversineM(d.start, c.start);
    if (startM > 200 || (d.finish && haversineM(d.finish, c.finish) > 300)) continue;
    if (!best || startM < best.startM) best = { course: c, startM };
  }
  return best;
}

// -------------------------------------------------------- Text aus Unterlagen

const TIME = /\b([01]?\d|2[0-3])[:.]([0-5]\d)\b(?!\s*km)/;
const LENGTH = /(\d{1,2}(?:[.,]\d{1,3})?)\s*km\b/i;

/** Eingefügter Text → WPs. Erkennt "WP 1/4 Voßwinkel, 9,2 km, 10:12" und Koordinaten darunter. */
export function stagesFromText(text: string, dateIso: string): FoundStage[] {
  const all = parseCoordinates(text);
  const lines = text.split(/\r?\n/);
  const perLine = lines.map((l) => parseCoordinates(l));
  const split = perLine.reduce((n, l) => n + l.length, 0);
  // Breite und Länge auf zwei Zeilen: nur im Ganzen lesbar, dann paarweise Start/Ziel.
  if (split < all.length) return pairUp(all);

  const out: FoundStage[] = [];
  let cur: FoundStage | null = null;
  const open = (numbers: string[], name: string) => {
    cur = {
      numbers,
      name,
      start: null,
      finish: null,
      source: "document",
      lengthM: null,
      plannedStartMs: null,
    };
    out.push(cur);
    return cur;
  };
  lines.forEach((line, i) => {
    const nums = stageNumbers(line);
    if (nums.length) {
      const known: FoundStage | undefined = out.find((f) =>
        f.numbers.some((n) => nums.includes(numOf(n))),
      );
      cur =
        known ??
        open(
          nums.map((n) => `WP ${n}`),
          titleOf(line),
        );
      if (known && !known.name) known.name = titleOf(line);
    }
    const pts = perLine[i];
    if (cur) {
      const km = LENGTH.exec(line);
      if (km && cur.lengthM === null)
        cur.lengthM = Math.round(Number(km[1].replace(",", ".")) * 1000);
      const t = pts.length ? null : TIME.exec(line.replace(LENGTH, ""));
      if (t && cur.plannedStartMs === null) cur.plannedStartMs = atTime(dateIso, +t[1], +t[2]);
    }
    for (const p of pts) {
      const role = waypointRole(p.label ?? "") ?? (pts.length === 1 ? waypointRole(line) : null);
      if (role === "other" || role === "split") continue;
      // Ohne Überschrift beginnt mit jedem weiteren Start eine neue WP.
      if (
        !cur ||
        (cur.start && (role === "start" || (cur.finish && role === null)) && !nums.length)
      )
        cur = open([], "");
      if (role === "finish" || (role === null && cur.start)) cur.finish ??= p;
      else cur.start ??= p;
    }
  });
  return out.filter((f) => f.start || f.finish || f.numbers.length);
}

function pairUp(pts: Array<{ label: string | null; lat: number; lon: number }>): FoundStage[] {
  const out: FoundStage[] = [];
  const use = pts.filter((p) => !["other", "split"].includes(waypointRole(p.label ?? "") ?? ""));
  for (let i = 0; i < use.length; i += 2)
    out.push({
      numbers: [],
      name: "",
      start: use[i],
      finish: use[i + 1] ?? null,
      source: "document",
      lengthM: null,
      plannedStartMs: null,
    });
  return out;
}

function titleOf(line: string): string {
  const cut = line
    .replace(/https?:\/\/\S+/g, " ")
    .replace(
      /\b(?:WP|SS|SP|PS|ES|GP|Wertungsprüfung|Prüfung|Stage)\s*[\d/+&,\s-]*(?:und\s*\d+)?/i,
      " ",
    )
    .replace(/\b(start|ziel|finish)\b.*$/i, " ")
    .replace(LENGTH, " ")
    .replace(TIME, " ")
    .replace(/\bUhr\b/gi, " ");
  // Koordinaten am Zeilenende abschneiden.
  const k = cut.search(/[NSEOW]?\s*\d{1,3}(?:°|[.,]\d{3,})/);
  return (k >= 0 ? cut.slice(0, k) : cut).replace(/^[\s:;,.\-–|]+|[\s:;,.\-–|]+$/g, "").trim();
}

export function atTime(dateIso: string, h: number, m: number): number | null {
  const [y, mo, d] = dateIso.split("-").map(Number);
  const t = new Date(y, mo - 1, d, h, m).getTime();
  return Number.isFinite(t) ? t : null;
}

export const foundFromGeo = (stages: GeoStage[]): FoundStage[] =>
  stages.map((s) => ({
    numbers: s.numbers,
    name: s.course.name === s.numbers.join("/") ? "" : s.course.name,
    start: s.course.start,
    finish: s.course.finish,
    source: "document",
    lengthM: s.course.lengthM,
    plannedStartMs: null,
    kind: s.course.kind,
    course: s.course,
    note: s.notes.join(", ") || undefined,
  }));

export const foundFromCloud = (stages: CloudStage[]): FoundStage[] =>
  stages.map((s) => {
    const t = s.startIso ? Date.parse(s.startIso) : NaN;
    const nums = s.number ? stageNumbers(`WP ${s.number}`) : [];
    return {
      numbers: nums.length ? nums.map((n) => `WP ${n}`) : s.number ? [s.number] : [],
      name: s.name.replace(/^WP\s*\d+\s*[:-]?\s*/i, ""),
      start: s.startText ? parseCoordinate(s.startText) : null,
      finish: s.finishText ? parseCoordinate(s.finishText) : null,
      source: "document",
      lengthM: s.lengthKm ? Math.round(s.lengthKm * 1000) : null,
      plannedStartMs: Number.isFinite(t) ? t : null,
    };
  });

export const foundFromTrack = (
  s: StageSuggestion | { startMs: number; course: Course },
): FoundStage => ({
  numbers: [],
  name: "",
  start: s.course.start,
  finish: s.course.finish,
  source: "track",
  lengthM: null,
  plannedStartMs: Math.floor((s.startMs + 1500) / 60_000) * 60_000,
  kind: s.course.kind,
  course: s.course,
});

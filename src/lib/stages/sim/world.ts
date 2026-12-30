// Erfundene Strecken der Simulation. Keine dieser Straßen oder Prüfungen existiert.
// Die Welt hängt nur am worldSeed: Durchgänge und Jahre benutzen dieselbe Straße.
import type { Course, CourseKind, Gate } from "../types";
import type { Rng } from "./rng";
import type { Projection } from "./gnss";
import {
  fromCurvature,
  join,
  lengthOf,
  loopRoad,
  poseAt,
  rad,
  resample,
  reverse,
  slice,
  smoothLine,
  stageCurvature,
  stageRoad,
  selfClearance,
  curvature,
  toCompass,
  type Line,
  type Pose,
} from "./road";

export interface WorldCourse {
  id: string;
  name: string;
  kind: CourseKind;
  laps: number | null;
  /** Mittellinie einschließlich Anfahrt vor dem Start und Auslauf nach dem Ziel. */
  line: Line;
  iStart: number;
  iFinish: number;
  /** Gemalte Linien: Punkt auf der Mittellinie und Fahrtrichtung. */
  start: Pose;
  finish: Pose;
  lengthM: number;
  /** Abschnitte mit schlechterem Empfang (Wegpunkt von/bis relativ zur Mittellinie). */
  shade: Array<{ from: number; to: number; level: number }>;
}

/** Anfahrt vor der Startlinie bzw. Auslauf nach dem Ziel in m. */
export const PRE = 260;
export const POST = 360;

function make(
  id: string,
  name: string,
  line: Line,
  iStart: number,
  iFinish: number,
  extra: Partial<WorldCourse> = {},
): WorldCourse {
  return {
    id: `sim-${id}`,
    name: `${name} (Simulation)`,
    kind: "sprint",
    laps: null,
    line,
    iStart,
    iFinish,
    start: poseAt(line, iStart),
    finish: poseAt(line, iFinish),
    lengthM: lengthOf(line, iStart, iFinish),
    shade: [],
    ...extra,
  };
}

function sprint(rng: Rng, id: string, name: string, at: Pose, lengthM: number, bias: number) {
  const r = rng.fork(id);
  const line = stageRoad(r, at, lengthM + PRE + POST, bias, lengthM + PRE);
  const n = line.x.length;
  // Leichter Wald mitten auf der Strecke, Start und Ziel frei
  const a = PRE + Math.round(lengthM * r.range(0.25, 0.4));
  const b = PRE + Math.round(lengthM * r.range(0.6, 0.75));
  return make(id, name, line, PRE, n - 1 - POST, {
    shade: [
      { from: a, to: a + r.int(200, 500), level: 0.3 },
      { from: b, to: b + r.int(200, 400), level: 0.35 },
    ],
  });
}

/** Weg, der sich nach rechts von einer Lage auf dem Rundkurs löst und dann gerade weiterläuft. */
function branch(p: Pose, radius: number, turn: number, straight: number): Line {
  const k: number[] = [];
  const n = Math.round(radius * Math.abs(turn));
  for (let i = 0; i < n; i++) k.push(turn / n);
  for (let i = 0; i < straight; i++) k.push(0);
  return fromCurvature(p, k);
}
const flip = (p: Pose): Pose => ({ ...p, h: p.h + Math.PI });

/** Stelle im Rundkurs, an der er am deutlichsten nach innen (links) wegzieht. */
function bestSeam(loop: Line, reach: number): number {
  const k = curvature(join(loop, loop));
  const n = loop.x.length;
  let best = 0;
  let bestV = -Infinity;
  for (let i = 0; i < n; i += 5) {
    let sum = 0;
    let lo = Infinity;
    for (let j = Math.max(3, i + 20); j < i + reach; j++) {
      sum += k[j];
      lo = Math.min(lo, k[j]);
    }
    const v = sum / reach + 2 * Math.min(0, lo);
    if (v > bestV) {
      bestV = v;
      best = i;
    }
  }
  return best;
}
const rotate = (l: Line, i: number): Line => ({
  x: [...l.x.slice(i), ...l.x.slice(0, i)],
  y: [...l.y.slice(i), ...l.y.slice(0, i)],
});

/** Rundkurs mit Einmündung: Start auf der Zufahrt, 3 Runden, Ziel auf der Ausfahrt. */
function joinedCircuit(rng: Rng, id: string, name: string, cx: number, cy: number): WorldCourse {
  const r = rng.fork(id);
  const raw = loopRoad(r, cx, cy, 1900);
  const loop = rotate(raw, bestSeam(raw, 330));
  const inAt = 20;
  const outAt = 300;
  // Zufahrt rückwärts konstruiert: löst sich in Gegenrichtung nach außen
  const entry = reverse(branch(flip(poseAt(loop, inAt)), 170, 0.42, 330));
  const exit = branch(poseAt(loop, outAt), 170, -0.42, 440);
  const laps = 3;
  const line = smoothLine(
    join(entry, slice(loop, inAt, loop.x.length), loop, loop, slice(loop, 0, outAt + 1), exit),
    4,
  );
  const iStart = entry.x.length - 130;
  const iFinish = line.x.length - 1 - POST - 20;
  return make(id, name, line, iStart, iFinish, { kind: "circuit", laps });
}

/** Start und Ziel liegen selbst auf dem Rundkurs, das Ziel 150 m hinter dem Start. */
function onLoopCircuit(rng: Rng, id: string, name: string, cx: number, cy: number): WorldCourse {
  const r = rng.fork(id);
  const raw = loopRoad(r, cx, cy, 1650);
  const loop = rotate(raw, bestSeam(raw, 380));
  const laps = 4;
  const inAt = 90;
  const startAt = 130;
  const finishAt = startAt + 150;
  const outAt = finishAt + 120;
  const entry = reverse(branch(flip(poseAt(loop, inAt)), 80, 0.6, 260));
  const exit = branch(poseAt(loop, outAt), 80, -0.6, 280);
  const line = smoothLine(
    join(
      entry,
      slice(loop, inAt, loop.x.length),
      loop,
      loop,
      loop,
      slice(loop, 0, outAt + 1),
      exit,
    ),
    4,
  );
  const iStart = nearest(line, loop.x[startAt], loop.y[startAt], 0, entry.x.length + 200);
  const n = line.x.length;
  const iFinish = nearest(line, loop.x[finishAt], loop.y[finishAt], n - exit.x.length - 300, n);
  return make(id, name, line, iStart, iFinish, { kind: "circuit", laps });
}

/** Hin und zurück auf zwei Spuren mit 18 m Abstand, Kehren an den Enden, Ziel = Startlinie. */
function parallelCircuit(rng: Rng, id: string, name: string, at: Pose): WorldCourse {
  const r = rng.fork(id);
  const mid = fromCurvature(at, stageCurvatureSoft(r, 760));
  const half = 9;
  const side = (sgn: number): Line => {
    const l: Line = { x: [], y: [] };
    for (let i = 0; i < mid.x.length; i++) {
      const p = poseAt(mid, i);
      l.x.push(p.x - sgn * half * Math.sin(p.h));
      l.y.push(p.y + sgn * half * Math.cos(p.h));
    }
    return l;
  };
  // Hinweg rechts, Rückweg links, gegen den Uhrzeigersinn
  const out = side(-1);
  const back = reverse(side(1));
  const a = poseAt(mid, mid.x.length - 1);
  const b = poseAt(mid, 0);
  const turn = (p: Pose) => {
    const l: Line = { x: [], y: [] };
    for (let i = 1; i < 28; i++) {
      const w = p.h - Math.PI / 2 + (i / 28) * Math.PI;
      l.x.push(p.x + half * Math.cos(w));
      l.y.push(p.y + half * Math.sin(w));
    }
    return l;
  };
  const loop = resample(join(out, turn(a), back, turn(flip(b))), 1);
  const laps = 3;
  const startAt = 330;
  const outAt = startAt + 170;
  const inAt = 240;
  const entry = reverse(branch(flip(poseAt(loop, inAt)), 70, 0.7, 190));
  const exit = branch(poseAt(loop, outAt), 70, -0.7, 280);
  const line = smoothLine(
    join(entry, slice(loop, inAt, loop.x.length), loop, loop, slice(loop, 0, outAt + 1), exit),
    2.5,
  );
  const n = line.x.length;
  const iStart = nearest(line, loop.x[startAt], loop.y[startAt], 0, entry.x.length + 200);
  const iFinish = nearest(line, line.x[iStart], line.y[iStart], n - exit.x.length - 260, n);
  const c = make(id, name, line, iStart, iFinish, { kind: "circuit", laps });
  // Dieselbe gemalte Linie für Start und Ziel
  return { ...c, finish: c.start };
}
function stageCurvatureSoft(r: Rng, n: number): number[] {
  const a = r.range(0.007, 0.01);
  const p = r.range(0, 6.28);
  return Array.from({ length: n }, (_, i) => a * Math.sin((i / n) * 10 * Math.PI + p));
}

function nearest(l: Line, x: number, y: number, from: number, to: number): number {
  let best = Math.max(0, from);
  let d = Infinity;
  for (let i = best; i < Math.min(to, l.x.length); i++) {
    const e = Math.hypot(l.x[i] - x, l.y[i] - y);
    if (e < d) {
      d = e;
      best = i;
    }
  }
  return best;
}

/** Zwei Prüfungen mit gemeinsamem Start, die sich nach 2,1 km trennen, plus eine in Gegenrichtung. */
function forkedPair(rng: Rng): { nord: WorldCourse; ost: WorldCourse; rueck: WorldCourse } {
  const r = rng.fork("wolfsgrat");
  const bias = rad(60);
  const a = stageRoad(
    r.fork("a"),
    { x: 2200, y: -3200, h: bias },
    4600 + PRE + POST,
    bias,
    4600 + PRE,
  );
  const split = PRE + 2100;
  const p = poseAt(a, split);
  let b = a;
  let bestC = -1;
  for (let i = 0; i < 40; i++) {
    const tail = fromCurvature(p, [
      ...new Array<number>(12).fill(0),
      ...Array.from({ length: 60 }, (_, j) => -Math.sin(((j + 0.5) / 60) * Math.PI) / 45),
      ...stageCurvature(r.fork(`b${i}`), 3000 + POST, p.h - 0.85, bias - 1.3, 3000),
    ]);
    const cand = join(slice(a, 0, split + 1), tail);
    // Abstand zur eigenen Spur und nach der Trennung zur Nachbarstrecke
    let c = selfClearance(cand);
    for (let j = split + 250; j < cand.x.length; j += 12)
      for (let k = split; k < a.x.length; k += 12)
        c = Math.min(c, Math.hypot(cand.x[j] - a.x[k], cand.y[j] - a.y[k]));
    if (c > bestC) {
      bestC = c;
      b = cand;
    }
    if (c > 45) break;
  }
  const rev = reverse(a);
  const n = a.x.length;
  return {
    nord: make("wolfsgrat-nord", "Wolfsgrat Nord", a, PRE, n - 1 - POST),
    ost: make("wolfsgrat-ost", "Wolfsgrat Ost", b, PRE, b.x.length - 1 - POST),
    // Gegenrichtung: Start 40 m hinter dem Ziel von „Nord“, Ziel 60 m vor dessen Startlinie
    rueck: make("wolfsgrat-rueck", "Wolfsgrat Rückwärts", rev, POST - 40, n - 1 - PRE - 60),
  };
}

export type CourseKey =
  | "dachsgrund"
  | "eulenfeld"
  | "hoheBirke"
  | "kalteRinne"
  | "steinernerSteg"
  | "kreuzkuppe"
  | "hagenschleife"
  | "wolfsgratNord"
  | "wolfsgratOst"
  | "wolfsgratRueck";

export function createWorld(rng: Rng): (key: CourseKey) => WorldCourse {
  const cache = new Map<CourseKey, WorldCourse>();
  const build = (key: CourseKey): WorldCourse => {
    switch (key) {
      case "dachsgrund":
        return sprint(rng, "dachsgrund", "Dachsgrund", { x: 2500, y: 800, h: 0.2 }, 6200, 0.15);
      case "eulenfeld":
        return joinedCircuit(rng, "eulenfeld", "Rundkurs Eulenfeld", 7000, 4300);
      case "hoheBirke":
        return sprint(rng, "hohe-birke", "Hohe Birke", { x: 4200, y: 6400, h: 3 }, 7400, 3.3);
      case "kalteRinne":
        return sprint(
          rng,
          "kalte-rinne",
          "Kalte Rinne",
          { x: -1400, y: -1800, h: -2.6 },
          3300,
          -2.7,
        );
      case "steinernerSteg":
        return sprint(
          rng,
          "steinerner-steg",
          "Steinerner Steg",
          { x: 1300, y: -1600, h: -0.6 },
          3700,
          -0.5,
        );
      case "kreuzkuppe":
        return onLoopCircuit(rng, "kreuzkuppe", "Rundkurs Kreuzkuppe", -3500, 1800);
      case "hagenschleife":
        return parallelCircuit(rng, "hagenschleife", "Rundkurs Hagenschleife", {
          x: -3200,
          y: -1500,
          h: 2.4,
        });
      default: {
        const f = forkedPair(rng);
        cache.set("wolfsgratNord", f.nord);
        cache.set("wolfsgratOst", f.ost);
        cache.set("wolfsgratRueck", f.rueck);
        return cache.get(key) as WorldCourse;
      }
    }
  };
  return (key) => {
    const hit = cache.get(key);
    if (hit) return hit;
    const c = build(key);
    cache.set(key, c);
    return c;
  };
}

/** Startlinie um meters in Fahrtrichtung versetzen (neue Ausschreibung, gleiche Straße). */
export function moveStart(c: WorldCourse, meters: number): WorldCourse {
  const iStart = c.iStart + Math.round(meters);
  return {
    ...c,
    iStart,
    start: poseAt(c.line, iStart),
    lengthM: lengthOf(c.line, iStart, c.iFinish),
  };
}

const gate = (
  p: Pose,
  proj: Projection,
  headingDeg: number | null,
  source: Gate["source"],
): Gate => ({
  ...proj.toGeo(p.x, p.y),
  headingDeg,
  halfWidthM: 25,
  source,
});

/**
 * Strecke, wie sie in den Unterlagen steht: zwei Punkte und eine auf 10 m gerundete Länge,
 * keine Richtung, keine Referenz. gateErrorM verschiebt die abgedruckten Punkte zufällig
 * gegenüber der gemalten Linie; die Wahrheit bezieht sich immer auf die gemalte Linie.
 */
export function coursesFromDocument(
  list: WorldCourse[],
  proj: Projection,
  gateErrorM: number,
  rng: Rng,
  createdAt: number,
): Course[] {
  return list.map((c) => {
    const r = rng.fork(c.id);
    const shifted = (p: Pose): Pose => {
      const a = r.range(0, 2 * Math.PI);
      const d = gateErrorM * r.range(0.5, 1);
      return { ...p, x: p.x + d * Math.cos(a), y: p.y + d * Math.sin(a) };
    };
    return {
      id: c.id,
      name: c.name,
      kind: c.kind,
      start: gate(shifted(c.start), proj, null, "document"),
      finish: gate(shifted(c.finish), proj, null, "document"),
      splits: [],
      lengthM: Math.round(c.lengthM / 10) * 10,
      laps: c.laps,
      reference: null,
      createdAt,
      updatedAt: createdAt,
    };
  });
}

/** Dieselben Strecken exakt vermessen, mit Fahrtrichtung der Tore. */
export function coursesSurveyed(
  list: WorldCourse[],
  proj: Projection,
  createdAt: number,
): Course[] {
  return list.map((c) => ({
    id: c.id,
    name: c.name,
    kind: c.kind,
    start: gate(c.start, proj, toCompass(c.start.h), "manual"),
    finish: gate(c.finish, proj, toCompass(c.finish.h), "manual"),
    splits: [],
    lengthM: Math.round(c.lengthM),
    laps: c.laps,
    reference: null,
    createdAt,
    updatedAt: createdAt,
  }));
}

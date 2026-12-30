// ---------------------------------------------------------------------------
// Vergleich mehrerer Läufe über die Strecke statt über die Zeit.
// Jeder Lauf wird monoton auf die Referenzlinie gelegt (Kehren und mehrfach
// gefahrene Runden springen nicht) und auf gemeinsame Streckenpunkte abgetastet.
// ---------------------------------------------------------------------------
import type {
  AlignedRun,
  CompareResult,
  CompareSection,
  Course,
  Gate,
  GpsSample,
  RefPath,
  StageRun,
} from "./types";
import {
  angleDiffDeg,
  createPathTracker,
  localPath,
  lowerBound,
  median,
  toLocal,
  turnDeg,
  vecHeadingDeg,
  type LocalPath,
} from "./geo";

const RAD = Math.PI / 180;
const G = 9.80665;
const REF_STEP_M = 5;
/** Lücken bis zu dieser Dauer werden interpoliert, längere bleiben NaN. */
const MAX_BRIDGE_MS = 3000;
/** Größte glaubwürdige Zielkorrektur durch calibrateFinish. */
const MAX_SHIFT_M = 60;

// -- Referenz ---------------------------------------------------------------

/** Referenzlinie Start→Ziel, Punkte alle ~5 m. Sie endet auf der Ziellinie. */
export function buildReference(run: StageRun, course: Course): RefPath {
  const t1 = run.finishMs === null ? lastT(run.samples) : planeCrossingMs(run, course.finish);
  const ref = referenceFromSamples(run.samples, run.launchMs, t1);
  ref.sourceRunId = run.id;
  return ref;
}

function lastT(s: GpsSample[]): number {
  return s.length ? s[s.length - 1].tMs : 0;
}

/** Referenzlinie aus einem Ausschnitt; auch für WP-Vorschläge. */
export function referenceFromSamples(samples: GpsSample[], t0: number, t1: number): RefPath {
  const at = (i: number) => samples[i].tMs;
  const i0 = Math.max(0, lowerBound(samples.length, at, t0) - 1);
  const i1 = Math.min(samples.length, lowerBound(samples.length, at, t1) + 1);
  const s = samples.slice(i0, i1);
  const out: RefPath = { lat: [], lon: [], heightM: [], distM: [] };
  if (s.length < 2) return out;
  const f = toLocal(s[0].lat, s[0].lon);

  // Positionen über ±0,2 s mitteln, Weg aus dem Tempo.
  const n = s.length;
  const x: number[] = [];
  const y: number[] = [];
  const h: number[] = [];
  const odo: number[] = [];
  let a = 0;
  let b = 0;
  let sx = 0;
  let sy = 0;
  let sh = 0;
  const X = s.map((p) => f.x(p.lon));
  const Y = s.map((p) => f.y(p.lon, p.lat));
  for (let i = 0; i < n; i++) {
    while (b < n && s[b].tMs <= s[i].tMs + 200) {
      sx += X[b];
      sy += Y[b];
      sh += s[b].heightM;
      b++;
    }
    while (s[a].tMs < s[i].tMs - 200) {
      sx -= X[a];
      sy -= Y[a];
      sh -= s[a].heightM;
      a++;
    }
    // Am Rand und an Lücken wäre das Fenster einseitig und zöge die Position nach.
    const m = b - a;
    const sym = Math.min(i - a, b - 1 - i) >= 0.5 * (m - 1) - 1;
    x.push(sym ? sx / m : X[i]);
    y.push(sym ? sy / m : Y[i]);
    h.push(sh / m);
    if (!i) odo.push(0);
    else {
      const dt = (s[i].tMs - s[i - 1].tMs) / 1000;
      const v = (s[i].speedMs + s[i - 1].speedMs) / 2;
      const chord = Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
      odo.push(odo[i - 1] + (v < 0.7 ? 0 : dt > 0.5 ? Math.max(chord, v * dt) : v * dt));
    }
  }

  const atOdo = (d: number) => {
    const k = Math.max(
      1,
      Math.min(
        n - 1,
        lowerBound(n, (j) => odo[j], d),
      ),
    );
    const span = odo[k] - odo[k - 1];
    const u = span > 0 ? Math.max(0, Math.min(1, (d - odo[k - 1]) / span)) : 0;
    const gap = s[k].tMs - s[k - 1].tMs > 500 && s[k - 1].speedMs > 2 && s[k].speedMs > 2;
    if (gap) {
      // Datenlücke als Bogen, der an beiden Enden in Fahrtrichtung liegt.
      const c = Math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]);
      const h0 = s[k - 1].headingDeg * RAD;
      const h1 = s[k].headingDeg * RAD;
      const u2 = u * u;
      const u3 = u2 * u;
      const p0 = 2 * u3 - 3 * u2 + 1;
      const m0 = (u3 - 2 * u2 + u) * c;
      const p1 = 3 * u2 - 2 * u3;
      const m1 = (u3 - u2) * c;
      return [
        p0 * x[k - 1] + m0 * Math.sin(h0) + p1 * x[k] + m1 * Math.sin(h1),
        p0 * y[k - 1] + m0 * Math.cos(h0) + p1 * y[k] + m1 * Math.cos(h1),
        h[k - 1] + (h[k] - h[k - 1]) * u,
      ];
    }
    return [
      x[k - 1] + (x[k] - x[k - 1]) * u,
      y[k - 1] + (y[k] - y[k - 1]) * u,
      h[k - 1] + (h[k] - h[k - 1]) * u,
    ];
  };

  const odoAtT = (t: number) => {
    const k = Math.max(
      1,
      Math.min(
        n - 1,
        lowerBound(n, (j) => s[j].tMs, t),
      ),
    );
    const u = Math.max(0, Math.min(1, (t - s[k - 1].tMs) / (s[k].tMs - s[k - 1].tMs || 1)));
    return odo[k - 1] + (odo[k] - odo[k - 1]) * u;
  };
  const d0 = odoAtT(t0);
  const total = odoAtT(t1) - d0;
  const cnt = Math.max(1, Math.round(total / REF_STEP_M));
  let px = 0;
  let py = 0;
  let dist = 0;
  for (let i = 0; i <= cnt; i++) {
    const [qx, qy, qh] = atOdo(d0 + (total * i) / cnt);
    if (i) {
      const step = Math.hypot(qx - px, qy - py);
      if (step < 0.05) continue;
      dist += step;
    }
    const g = f.inverse(qx, qy);
    out.lat.push(g.lat);
    out.lon.push(g.lon);
    out.heightM.push(qh);
    out.distM.push(dist);
    px = qx;
    py = qy;
  }
  return out;
}

/** Zeitpunkt, zu dem die Antenne (nicht die Front) die Torebene kreuzt, nahe der Zielzeit. */
function planeCrossingMs(run: StageRun, gate: Gate): number {
  const tf = run.finishMs as number;
  const s = run.samples;
  const f = toLocal(gate.lat, gate.lon);
  let best = tf;
  let bestDt = Infinity;
  const from = Math.max(
    1,
    lowerBound(s.length, (i) => s[i].tMs, tf - 4000),
  );
  for (let i = from; i < s.length && s[i].tMs < tf + 8000; i++) {
    const p = s[i - 1];
    const q = s[i];
    if (q.speedMs < 0.5) continue;
    const dir = (gate.headingDeg === null ? q.headingDeg : gate.headingDeg) * RAD;
    const a0 = f.x(p.lon) * Math.sin(dir) + f.y(p.lon, p.lat) * Math.cos(dir);
    const a1 = f.x(q.lon) * Math.sin(dir) + f.y(q.lon, q.lat) * Math.cos(dir);
    if (a0 < 0 && a1 >= 0) {
      const t = p.tMs + ((q.tMs - p.tMs) * -a0) / (a1 - a0);
      if (Math.abs(t - tf) < bestDt) {
        bestDt = Math.abs(t - tf);
        best = t;
      }
    }
  }
  return best;
}

/** Referenz und Tor-Richtungen aus einem gewerteten Lauf übernehmen. */
export function adoptRun(course: Course, run: StageRun): Course {
  if (run.status !== "complete" || run.finishMs === null) return course;
  const reference = buildReference(run, course);
  const n = reference.lat.length;
  if (n < 3) return course;
  const p = localPath(reference);
  const headingAt = (i: number, back: number, fwd: number) => {
    let a = i;
    let b = i;
    while (a > 0 && p.s[i] - p.s[a] < back) a--;
    while (b < n - 1 && p.s[b] - p.s[i] < fwd) b++;
    return vecHeadingDeg(p.x[b] - p.x[a], p.y[b] - p.y[a]);
  };
  const nearest = (g: Gate) => {
    const x = p.frame.x(g.lon);
    const y = p.frame.y(g.lon, g.lat);
    let k = 0;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(p.x[i] - x, p.y[i] - y);
      if (d < best) {
        best = d;
        k = i;
      }
    }
    return best <= g.halfWidthM + 10 ? k : -1;
  };
  return {
    ...course,
    reference,
    start: { ...course.start, headingDeg: headingAt(0, 0, 20) },
    finish: { ...course.finish, headingDeg: headingAt(n - 1, 12, 0) },
    splits: course.splits.map((g) => {
      const k = nearest(g);
      return k < 0 ? g : { ...g, headingDeg: headingAt(k, 8, 8) };
    }),
    updatedAt: Date.now(),
  };
}

// -- Zuordnung eines Laufs --------------------------------------------------

interface Track {
  t: number[];
  s: number[];
  v: number[];
  longG: number[];
  latG: number[];
  lat: number[];
  lon: number[];
  /** true = hier passt die Position zur Referenz. */
  ok: boolean[];
}

/**
 * Monotone Zuordnung: Vorhersage aus dem gefahrenen Weg, sanft auf die
 * Projektion gezogen (Zeitkonstante 0,3 s), damit Positionsrauschen keine
 * Zeitsprünge erzeugt.
 */
function mapRun(run: StageRun, path: LocalPath): Track {
  const smp = run.samples;
  const tEnd = run.finishMs === null ? Infinity : run.finishMs + 10000;
  const tr = createPathTracker(path, 0, 25);
  const out: Track = { t: [], s: [], v: [], longG: [], latG: [], lat: [], lon: [], ok: [] };
  const i0 = lowerBound(smp.length, (i) => smp[i].tMs, run.launchMs);
  const { long, lateral } = accelerations(smp);
  let sf = 0;
  for (let i = i0; i < smp.length && smp[i].tMs <= tEnd; i++) {
    const q = smp[i];
    const p = i > i0 ? smp[i - 1] : q;
    const dt = (q.tMs - p.tMs) / 1000;
    let ds = ((p.speedMs + q.speedMs) / 2) * dt;
    if (q.speedMs < 0.5) ds = 0;
    const x = path.frame.x(q.lon);
    const y = path.frame.y(q.lon, q.lat);
    if (dt > 0.5)
      ds = Math.max(ds, Math.hypot(x - path.frame.x(p.lon), y - path.frame.y(p.lon, p.lat)));
    tr.update(x, y, ds, q.speedMs > 1.5 && Number.isFinite(q.headingDeg) ? q.headingDeg : null);
    const pred = sf + ds;
    const err = tr.s - pred;
    // Große Abweichung (Lücke, Wiederfinden) sofort übernehmen.
    const k = i === i0 || Math.abs(err) > 15 ? 1 : Math.min(1, dt / 0.3);
    sf = Math.max(sf, pred + k * err);
    out.t.push(q.tMs);
    out.s.push(sf);
    out.v.push(q.speedMs);
    out.longG.push(long[i]);
    out.latG.push(lateral[i]);
    out.lat.push(q.lat);
    out.lon.push(q.lon);
    out.ok.push(tr.matched);
    if (sf > path.lengthM + 40) break;
  }
  return out;
}

/** Längs- und Querbeschleunigung in g aus Tempo und Kursänderung (+ quer = Rechtskurve). */
function accelerations(s: GpsSample[]): { long: number[]; lateral: number[] } {
  const n = s.length;
  const long: number[] = new Array(n).fill(0);
  const lateral: number[] = new Array(n).fill(0);
  // Kurs abwickeln, damit 359°→1° kein Sprung ist. Unter 2 m/s ist er bedeutungslos.
  const h: number[] = new Array(n).fill(0);
  let prevH: number | null = null;
  for (let i = 0; i < n; i++) {
    const good = s[i].speedMs > 2 && Number.isFinite(s[i].headingDeg);
    if (good) {
      h[i] = prevH === null ? s[i].headingDeg : h[i - 1] + turnDeg(prevH, s[i].headingDeg);
      prevH = s[i].headingDeg;
    } else h[i] = i ? h[i - 1] : 0;
  }
  // Steigung einer Ausgleichsgeraden über ±0,2 s.
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    while (b < n && s[b].tMs <= s[i].tMs + 200) b++;
    while (s[a].tMs < s[i].tMs - 200) a++;
    let lo = a;
    let hi = b - 1;
    if (hi - lo < 2) {
      lo = Math.max(0, i - 1);
      hi = Math.min(n - 1, i + 1);
      if (s[hi].tMs - s[lo].tMs > MAX_BRIDGE_MS) continue;
    }
    let m = 0;
    let st = 0;
    let sv = 0;
    let sh = 0;
    let stt = 0;
    let stv = 0;
    let sth = 0;
    for (let k = lo; k <= hi; k++) {
      const t = (s[k].tMs - s[i].tMs) / 1000;
      m++;
      st += t;
      sv += s[k].speedMs;
      sh += h[k];
      stt += t * t;
      stv += t * s[k].speedMs;
      sth += t * h[k];
    }
    const den = m * stt - st * st;
    if (den <= 0) continue;
    long[i] = (m * stv - st * sv) / den / G;
    if (s[i].speedMs > 3) lateral[i] = (s[i].speedMs * RAD * ((m * sth - st * sh) / den)) / G;
  }
  return { long, lateral };
}

function align(run: StageRun, path: LocalPath, grid: number[], zeroMs: number): AlignedRun {
  const tr = mapRun(run, path);
  const out: AlignedRun = {
    runId: run.id,
    distM: grid.slice(),
    elapsedMs: [],
    speedKmh: [],
    longG: [],
    latG: [],
    lat: [],
    lon: [],
  };
  const n = tr.t.length;
  const L = path.lengthM;
  let k = 0;
  const pushNaN = () => {
    out.elapsedMs.push(NaN);
    out.speedKmh.push(NaN);
    out.longG.push(NaN);
    out.latG.push(NaN);
    out.lat.push(NaN);
    out.lon.push(NaN);
  };
  grid.forEach((d, gi) => {
    if (!n) return pushNaN();
    // Punkt 0 ist per Definition das Losrollen – auch wenn die Startposition je
    // Lauf ein paar Meter vor oder hinter der Referenz lag.
    if (gi === 0) {
      out.elapsedMs.push(run.launchMs - zeroMs);
      out.speedKmh.push(0);
      out.longG.push(tr.longG[0]);
      out.latG.push(0);
      out.lat.push(tr.lat[0]);
      out.lon.push(tr.lon[0]);
      return;
    }
    while (k < n && tr.s[k] < d) k++;
    if (k >= n) {
      // Letzter Punkt: Rundung auf den letzten Metern vor dem Ziel zulassen.
      if (run.finishMs !== null && gi === grid.length - 1 && d - tr.s[n - 1] < 3) {
        out.elapsedMs.push(run.finishMs - zeroMs);
        out.speedKmh.push(tr.v[n - 1] * 3.6);
        out.longG.push(tr.longG[n - 1]);
        out.latG.push(tr.latG[n - 1]);
        out.lat.push(tr.lat[n - 1]);
        out.lon.push(tr.lon[n - 1]);
      } else pushNaN();
      return;
    }
    const j = Math.max(1, k);
    if (k > 0 && tr.t[k] - tr.t[k - 1] > MAX_BRIDGE_MS) return pushNaN();
    if (!tr.ok[k] || (k > 0 && !tr.ok[k - 1])) return pushNaN();
    const i = k > 0 ? j - 1 : 0;
    const span = tr.s[k] - tr.s[i];
    const u = span > 0 ? (d - tr.s[i]) / span : 1;
    const mix = (a: number[]) => a[i] + (a[k] - a[i]) * u;
    out.elapsedMs.push(mix(tr.t) - zeroMs);
    out.speedKmh.push(mix(tr.v) * 3.6);
    out.longG.push(mix(tr.longG));
    out.latG.push(mix(tr.latG));
    out.lat.push(mix(tr.lat));
    out.lon.push(mix(tr.lon));
  });

  // Die gestoppte Zielzeit ist genauer als die Projektion: letzte 300 m darauf
  // hinziehen. Große Abweichungen bleiben (Ziel wurde seither versetzt).
  const m = grid.length - 1;
  if (run.finishMs !== null && Number.isFinite(out.elapsedMs[m])) {
    const err = run.finishMs - zeroMs - out.elapsedMs[m];
    if (Math.abs(err) < 400)
      for (let i = m; i > 0 && grid[i] > L - 300; i--)
        out.elapsedMs[i] += err * Math.max(0, 1 - (L - grid[i]) / 300);
  }
  return out;
}

// -- Vergleich --------------------------------------------------------------

export function compareRuns(
  course: Course,
  runs: StageRun[],
  opts: {
    baseRunId?: string;
    stepM?: number;
    /** Nullzeit: Startraster oder Losrollen. Standard: Startraster, wenn es alle Läufe haben. */
    zero?: "official" | "launch";
    sectionM?: number;
  } = {},
): CompareResult {
  const empty: CompareResult = {
    baseRunId: opts.baseRunId || "",
    runs: [],
    deltaMs: {},
    sections: [],
    theoreticalBestMs: null,
  };
  if (!runs.length) return empty;
  const zero = opts.zero || (runs.every((r) => r.officialStartMs !== null) ? "official" : "launch");
  const zeroOf = (r: StageRun) =>
    zero === "official" && r.officialStartMs !== null ? r.officialStartMs : r.launchMs;
  const timeOf = (r: StageRun) =>
    r.status === "complete" && r.finishMs !== null ? r.finishMs - zeroOf(r) : Infinity;
  const base =
    runs.filter((r) => r.id === opts.baseRunId)[0] ||
    runs.reduce((a, b) => (timeOf(b) < timeOf(a) ? b : a));

  const ref =
    course.reference && course.reference.lat.length >= 2
      ? course.reference
      : buildReference(base, course);
  if (ref.lat.length < 2) return { ...empty, baseRunId: base.id };
  const path = localPath(ref, 60);
  const L = path.lengthM;

  const step = opts.stepM && opts.stepM > 0 ? opts.stepM : 5;
  const grid: number[] = [];
  for (let i = 0; i * step < L - step * 0.2; i++) grid.push(i * step);
  grid.push(L);

  const aligned = runs.map((r) => align(r, path, grid, zeroOf(r)));
  const baseEl = aligned[runs.indexOf(base)].elapsedMs;
  const deltaMs: Record<string, number[]> = {};
  for (const a of aligned) deltaMs[a.runId] = a.elapsedMs.map((e, i) => e - baseEl[i]);

  const { sections, best } = buildSections(runs, aligned, grid, L, opts.sectionM, base.id);
  return { baseRunId: base.id, runs: aligned, deltaMs, sections, theoreticalBestMs: best };
}

/** Abschnittslänge so, dass 5–20 Abschnitte entstehen; im Normalfall 500 m. */
function defaultSection(L: number): number {
  if (L < 2500) return Math.max(100, Math.round(L / 5 / 50) * 50);
  if (L <= 12000) return 500;
  return L <= 25000 ? 1000 : 2000;
}

function buildSections(
  runs: StageRun[],
  aligned: AlignedRun[],
  grid: number[],
  L: number,
  sectionM: number | undefined,
  baseId: string,
): { sections: CompareSection[]; best: number | null } {
  const len = sectionM && sectionM > 0 ? sectionM : defaultSection(L);
  const cuts = [0];
  // Kurzer Rest wandert in den letzten Abschnitt.
  for (let d = len; d < L - 0.4 * len; d += len) cuts.push(d);
  cuts.push(L);
  const at = (a: number[], d: number) => {
    const k = Math.max(
      1,
      Math.min(
        grid.length - 1,
        lowerBound(grid.length, (i) => grid[i], d),
      ),
    );
    if (Math.abs(grid[k] - d) < 1e-6) return a[k];
    const u = (d - grid[k - 1]) / (grid[k] - grid[k - 1]);
    return a[k - 1] + (a[k] - a[k - 1]) * u;
  };
  const complete = runs.map((r) => r.status === "complete" && r.finishMs !== null);
  const dec = len < 100 ? 2 : len % 100 === 0 ? 1 : 2;
  const km = (d: number) => (d / 1000).toFixed(dec).replace(".", ",");
  const sections: CompareSection[] = [];
  let sum: number | null = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const fromM = cuts[i];
    const toM = cuts[i + 1];
    const timeMs: Record<string, number> = {};
    const minSpeedKmh: Record<string, number> = {};
    let bestAll = Infinity;
    let bestRunId = baseId;
    let bestComplete = Infinity;
    const g0 = lowerBound(grid.length, (k) => grid[k], fromM);
    const g1 = lowerBound(grid.length, (k) => grid[k], toM);
    aligned.forEach((a, r) => {
      // Der erste Abschnitt beginnt bei der Nullzeit, enthält also die Reaktionszeit.
      const t = at(a.elapsedMs, toM) - (i ? at(a.elapsedMs, fromM) : 0);
      if (!Number.isFinite(t)) return;
      timeMs[a.runId] = t;
      let v = Infinity;
      // Das Stehen am Start ist keine Kurvengeschwindigkeit.
      for (
        let k = Math.max(g0, i ? 0 : lowerBound(grid.length, (q) => grid[q], 50));
        k <= g1 && k < grid.length;
        k++
      )
        if (a.speedKmh[k] < v) v = a.speedKmh[k];
      minSpeedKmh[a.runId] = Number.isFinite(v) ? v : at(a.speedKmh, toM);
      if (t < bestAll) {
        bestAll = t;
        bestRunId = a.runId;
      }
      if (complete[r] && t < bestComplete) bestComplete = t;
    });
    if (sum !== null) sum = Number.isFinite(bestComplete) ? sum + bestComplete : null;
    sections.push({
      index: i,
      fromM,
      toM,
      label: `km ${km(fromM)}–${km(toM)}`,
      timeMs,
      minSpeedKmh,
      bestRunId,
    });
  }
  return { sections, best: sum };
}

// -- Ziel einmessen ---------------------------------------------------------

/**
 * Ziellinie anhand offizieller Zeiten entlang der Strecke verschieben.
 * shiftM > 0: die echte Linie liegt weiter hinten. Danach müssen die Läufe aus
 * den Rohdaten neu geschnitten werden, damit ihre Zeiten zum neuen Tor passen.
 */
export function calibrateFinish(
  course: Course,
  runs: StageRun[],
): { course: Course; shiftM: number; usedRuns: number } | null {
  const found: Array<{ shift: number; run: StageRun; tMs: number }> = [];
  for (const r of runs) {
    if (r.status !== "complete" || r.finishMs === null) continue;
    if (r.courseId !== course.id || r.kind !== "race") continue;
    const off = r.officialResultMs;
    if (off === null || off === undefined || !(off > 0)) continue;
    // Ohne Startsignal gilt das Losrollen; die Reaktionszeit steckt dann mit im Ergebnis.
    const tOff = (r.officialStartMs ?? r.launchMs) + off;
    // Gemessen wird gegen das aktuelle Tor, nicht gegen die gespeicherte
    // Zielzeit – sonst verschöbe ein zweites Einmessen doppelt.
    const tGate = planeCrossingMs(r, course.finish);
    const noseM = noseOf(r, tGate);
    const d = travelled(r.samples, tGate, tOff);
    if (d === null) continue;
    const shift = d + noseM;
    // Tippfehler und Strafzeiten nicht mitmitteln.
    if (Math.abs(shift) <= 150) found.push({ shift, run: r, tMs: tGate });
  }
  if (!found.length) return null;
  const shiftM = median(found.map((q) => q.shift));
  if (Math.abs(shiftM) > MAX_SHIFT_M) return null;

  // Neuer Torpunkt auf der gefahrenen Linie des Laufs, der dem Median am nächsten kommt.
  const pick = found.reduce((a, b) =>
    Math.abs(b.shift - shiftM) < Math.abs(a.shift - shiftM) ? b : a,
  );
  const s = pick.run.samples;
  const tNew = timeAfter(s, pick.tMs, shiftM);
  const p = tNew === null ? null : posAt(s, tNew);
  if (!p || tNew === null) return null;
  const finish: Gate = {
    ...course.finish,
    lat: p.lat,
    lon: p.lon,
    headingDeg: p.headingDeg,
    source: "track",
  };
  return {
    course: {
      ...course,
      finish,
      reference: course.reference ? moveEnd(course.reference, finish, s, tNew) : null,
      updatedAt: Date.now(),
    },
    shiftM,
    usedRuns: found.length,
  };
}

/** Abstand Antenne→Front, aus dem Lauf selbst zurückgerechnet (sonst 2 m). */
function noseOf(r: StageRun, tGate: number): number {
  const v = (r.finishSpeedKmh || 0) / 3.6;
  const d = ((tGate - (r.finishMs as number)) / 1000) * v;
  return d >= 0 && d <= 6 ? d : 2;
}

function posAt(s: GpsSample[], t: number): { lat: number; lon: number; headingDeg: number } | null {
  const k = lowerBound(s.length, (i) => s[i].tMs, t);
  if (k <= 0 || k >= s.length) return null;
  const u = (t - s[k - 1].tMs) / (s[k].tMs - s[k - 1].tMs);
  return {
    lat: s[k - 1].lat + (s[k].lat - s[k - 1].lat) * u,
    lon: s[k - 1].lon + (s[k].lon - s[k - 1].lon) * u,
    headingDeg: s[k].headingDeg,
  };
}

/** Zwischen zwei Zeiten gefahrene Meter, negativ rückwärts; null außerhalb der Daten. */
function travelled(s: GpsSample[], a: number, b: number): number | null {
  if (b < a) {
    const d = travelled(s, b, a);
    return d === null ? null : -d;
  }
  if (!s.length || a < s[0].tMs || b > s[s.length - 1].tMs) return null;
  let sum = 0;
  let i = Math.max(
    1,
    lowerBound(s.length, (k) => s[k].tMs, a),
  );
  let t = a;
  for (; i < s.length && t < b; i++) {
    const t1 = Math.min(b, s[i].tMs);
    sum += (((s[i - 1].speedMs + s[i].speedMs) / 2) * (t1 - t)) / 1000;
    t = t1;
  }
  return sum;
}

/** Zeitpunkt, zu dem ab t0 noch d Meter gefahren wurden (d darf negativ sein). */
function timeAfter(s: GpsSample[], t0: number, d: number): number | null {
  const lim = d < 0 ? s[0].tMs : s[s.length - 1].tMs;
  let lo = Math.min(t0, lim);
  let hi = Math.max(t0, lim);
  const full = travelled(s, t0, lim);
  if (full === null || Math.abs(full) < Math.abs(d)) return null;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if ((travelled(s, t0, mid) as number) < d) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Referenzende auf das verschobene Tor legen: kürzen oder mit Lauf-Punkten verlängern. */
function moveEnd(ref: RefPath, gate: Gate, s: GpsSample[], tGate: number): RefPath {
  const f = toLocal(gate.lat, gate.lon);
  const dir = (gate.headingDeg || 0) * RAD;
  const along = (lat: number, lon: number) =>
    f.x(lon) * Math.sin(dir) + f.y(lon, lat) * Math.cos(dir);
  const out: RefPath = {
    lat: ref.lat.slice(),
    lon: ref.lon.slice(),
    heightM: ref.heightM.slice(),
    distM: ref.distM.slice(),
    sourceRunId: ref.sourceRunId,
  };
  const L = ref.distM[ref.distM.length - 1];
  const pop = () => {
    out.lat.pop();
    out.lon.pop();
    out.heightM.pop();
    out.distM.pop();
  };
  const last = () => out.lat.length - 1;
  while (
    out.lat.length > 2 &&
    L - out.distM[last()] < 2 * MAX_SHIFT_M &&
    along(out.lat[last()], out.lon[last()]) > -1
  )
    pop();
  const add = (lat: number, lon: number, h: number) => {
    const g = toLocal(out.lat[last()], out.lon[last()]);
    const d = Math.hypot(g.x(lon), g.y(lon, lat));
    if (d < 1) return;
    out.lat.push(lat);
    out.lon.push(lon);
    out.heightM.push(h);
    out.distM.push(out.distM[out.distM.length - 1] + d);
  };
  // Verlängerung: Punkte des Laufs zwischen altem Ende und neuem Tor.
  const e = toLocal(out.lat[last()], out.lon[last()]);
  let from = lowerBound(s.length, (i) => s[i].tMs, tGate);
  let near = Infinity;
  for (let i = from - 1; i >= 0 && tGate - s[i].tMs < 10000; i--) {
    const d = Math.hypot(e.x(s[i].lon), e.y(s[i].lon, s[i].lat));
    if (d < near) {
      near = d;
      from = i;
    }
  }
  for (let i = from; i < s.length && s[i].tMs < tGate; i++) {
    const g = toLocal(out.lat[last()], out.lon[last()]);
    if (
      Math.hypot(g.x(s[i].lon), g.y(s[i].lon, s[i].lat)) >= REF_STEP_M &&
      angleDiffDeg(vecHeadingDeg(g.x(s[i].lon), g.y(s[i].lon, s[i].lat)), s[i].headingDeg) < 90
    )
      add(s[i].lat, s[i].lon, s[i].heightM);
  }
  add(gate.lat, gate.lon, out.heightM[last()]);
  return out;
}

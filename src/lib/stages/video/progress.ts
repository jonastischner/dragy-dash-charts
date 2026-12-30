// Läufe auf eine gemeinsame Streckenachse legen: Zeit ↔ Strecke für Live-Differenz,
// Geisterpunkt und ortsgleichen Videovergleich.
import type { Course, GpsSample, StageRun } from "../types";

const RAD = Math.PI / 180;
const R = 6_371_008.8;

export interface TrackLine {
  /** Ebene Koordinaten in m um den ersten Punkt. */
  x: Float64Array;
  y: Float64Array;
  /** Bogenlänge ab Start. */
  d: Float64Array;
  lat0: number;
  lon0: number;
  kx: number;
  length: number;
}

/** Lauf, Punkt für Punkt auf die Achse projiziert. */
export interface RunTrace {
  run: StageRun;
  t: Float64Array;
  /** Streng nicht fallend; 0 bis zum Losrollen, Gesamtlänge ab dem Ziel. */
  d: Float64Array;
  x: Float64Array;
  y: Float64Array;
  kmh: Float64Array;
  longG: Float64Array;
  latG: Float64Array;
  launchMs: number;
  finishMs: number | null;
}

const KY = RAD * R;

function lineFrom(lat: ArrayLike<number>, lon: ArrayLike<number>): TrackLine {
  const lat0 = lat[0];
  const lon0 = lon[0];
  const kx = KY * Math.cos(lat0 * RAD);
  const x: number[] = [0];
  const y: number[] = [0];
  const d: number[] = [0];
  for (let i = 1; i < lat.length; i++) {
    const px = (lon[i] - lon0) * kx;
    const py = (lat[i] - lat0) * KY;
    const s = Math.hypot(px - x[x.length - 1], py - y[y.length - 1]);
    // ≥ 3 m: Zittern im Stand und Rauschen verlängern die Linie sonst künstlich.
    if (s < 3 && i < lat.length - 1) continue;
    if (s <= 0) continue;
    x.push(px);
    y.push(py);
    d.push(d[d.length - 1] + s);
  }
  return {
    x: Float64Array.from(x),
    y: Float64Array.from(y),
    d: Float64Array.from(d),
    lat0,
    lon0,
    kx,
    length: d[d.length - 1],
  };
}

const endOf = (r: StageRun) => r.finishMs ?? r.samples[r.samples.length - 1]?.tMs ?? r.launchMs;

/** Achse: bevorzugt die Referenz der Strecke, sonst der gefahrene Weg des Laufs. */
export function buildLine(run: StageRun, course: Course | null): TrackLine {
  const ref = course?.reference;
  if (ref && ref.lat.length > 5) return lineFrom(ref.lat, ref.lon);
  const end = endOf(run);
  const s = run.samples.filter((p) => p.tMs >= run.launchMs && p.tMs <= end);
  if (s.length < 2) throw new Error("Der Lauf enthält zu wenige GPS-Punkte.");
  return lineFrom(
    s.map((p) => p.lat),
    s.map((p) => p.lon),
  );
}

export function traceRun(run: StageRun, line: TrackLine): RunTrace {
  const s = run.samples;
  const n = s.length;
  if (n < 2) throw new Error("Der Lauf enthält zu wenige GPS-Punkte.");
  const out: RunTrace = {
    run,
    t: new Float64Array(n),
    d: new Float64Array(n),
    x: new Float64Array(n),
    y: new Float64Array(n),
    kmh: new Float64Array(n),
    longG: new Float64Array(n),
    latG: new Float64Array(n),
    launchMs: run.launchMs,
    finishMs: run.finishMs,
  };
  let seg = 0;
  let cur = 0;
  for (let i = 0; i < n; i++) {
    const p = s[i];
    const x = (p.lon - line.lon0) * line.kx;
    const y = (p.lat - line.lat0) * KY;
    out.t[i] = p.tMs;
    out.x[i] = x;
    out.y[i] = y;
    out.kmh[i] = p.speedMs * 3.6;
    if (p.tMs <= run.launchMs) continue;
    if (run.finishMs !== null && p.tMs >= run.finishMs) {
      out.d[i] = line.length;
      continue;
    }
    // Nur in Fahrtrichtung und nur so weit suchen, wie das Auto gekommen sein kann:
    // So bleiben Runden und Kehren auseinander.
    const dt = i > 0 ? (p.tMs - s[i - 1].tMs) / 1000 : 0.04;
    const reach = cur + 25 + 1.6 * Math.max(p.speedMs, i > 0 ? s[i - 1].speedMs : 0) * dt;
    let bestE = Infinity;
    let bestD = cur;
    let bestSeg = seg;
    for (let k = seg; k < line.d.length - 1 && line.d[k] <= reach; k++) {
      const ax = line.x[k];
      const ay = line.y[k];
      const vx = line.x[k + 1] - ax;
      const vy = line.y[k + 1] - ay;
      const l2 = vx * vx + vy * vy;
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2)) : 0;
      const e = Math.hypot(x - ax - u * vx, y - ay - u * vy);
      if (e < bestE - 1e-9) {
        bestE = e;
        bestD = line.d[k] + u * Math.sqrt(l2);
        bestSeg = k;
      }
    }
    // Weit neben der Strecke (Ausreißer): mit dem Tempo weiterrechnen.
    if (bestE > 60) bestD = cur + p.speedMs * dt;
    else seg = Math.max(0, bestSeg - 1);
    cur = Math.min(line.length, Math.max(cur, bestD));
    out.d[i] = cur;
  }
  accelerations(s, out);
  return out;
}

/** Längs-/Quer-G per Regression über ±0,25 s: ruhig genug für die Anzeige, ohne Verzug. */
function accelerations(s: GpsSample[], o: RunTrace): void {
  const n = s.length;
  const psi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const h = s[i].headingDeg * RAD;
    if (i === 0) psi[0] = h;
    else {
      let dh = h - (psi[i - 1] % (2 * Math.PI));
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      // Im Stand ist der Kurs Zufall.
      psi[i] = psi[i - 1] + (s[i].speedMs > 2 ? dh : 0);
    }
  }
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    while (s[i].tMs - s[a].tMs > 250) a++;
    while (b + 1 < n && s[b + 1].tMs - s[i].tMs <= 250) b++;
    const m = b - a + 1;
    if (m < 3) {
      o.longG[i] = i ? o.longG[i - 1] : 0;
      o.latG[i] = i ? o.latG[i - 1] : 0;
      continue;
    }
    let st = 0;
    let sv = 0;
    let sp = 0;
    for (let k = a; k <= b; k++) {
      st += s[k].tMs;
      sv += s[k].speedMs;
      sp += psi[k];
    }
    st /= m;
    sv /= m;
    sp /= m;
    let tt = 0;
    let tv = 0;
    let tp = 0;
    for (let k = a; k <= b; k++) {
      const q = (s[k].tMs - st) / 1000;
      tt += q * q;
      tv += q * (s[k].speedMs - sv);
      tp += q * (psi[k] - sp);
    }
    const lim = (g: number) => Math.max(-3, Math.min(3, g));
    o.longG[i] = lim(tv / tt / 9.81);
    o.latG[i] = lim((sv * tp) / tt / 9.81);
  }
}

/** Letzter Index mit arr[i] <= v (−1, wenn keiner). */
export function lowerIndex(arr: Float64Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

export function interp(xs: Float64Array, ys: Float64Array, v: number): number {
  const i = lowerIndex(xs, v);
  if (i < 0) return ys[0];
  if (i >= xs.length - 1) return ys[ys.length - 1];
  const w = xs[i + 1] - xs[i];
  return w > 0 ? ys[i] + ((ys[i + 1] - ys[i]) * (v - xs[i])) / w : ys[i];
}

/** Strecke zur Zeit t; Losrollen und Ziel sind feste Stützstellen zwischen den Messpunkten. */
export function distAt(tr: RunTrace, length: number, tMs: number): number {
  if (tMs <= tr.launchMs) return 0;
  if (tr.finishMs !== null && tMs >= tr.finishMs) return length;
  const i = lowerIndex(tr.t, tMs);
  if (i < 0) return 0;
  const last = i >= tr.t.length - 1;
  let t0 = tr.t[i];
  let d0 = tr.d[i];
  if (t0 < tr.launchMs) [t0, d0] = [tr.launchMs, 0];
  if (last) return d0;
  let t1 = tr.t[i + 1];
  let d1 = tr.d[i + 1];
  if (tr.finishMs !== null && t1 > tr.finishMs) [t1, d1] = [tr.finishMs, length];
  return t1 > t0 ? d0 + ((d1 - d0) * (tMs - t0)) / (t1 - t0) : d0;
}

/** Zeit, zu der die Strecke d zuerst erreicht wurde; null, wenn der Lauf nicht so weit kam. */
export function timeAt(tr: RunTrace, length: number, d: number): number | null {
  if (d <= 0) return tr.launchMs;
  if (d >= length) return tr.finishMs;
  let lo = 0;
  let hi = tr.d.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (tr.d[m] < d) lo = m + 1;
    else hi = m;
  }
  if (lo >= tr.d.length) return null;
  let t1 = tr.t[lo];
  const d1 = tr.d[lo];
  let t0 = lo > 0 ? tr.t[lo - 1] : tr.launchMs;
  let d0 = lo > 0 ? tr.d[lo - 1] : 0;
  if (t0 < tr.launchMs) [t0, d0] = [tr.launchMs, 0];
  if (tr.finishMs !== null && t1 > tr.finishMs) t1 = tr.finishMs;
  return d1 > d0 ? t0 + ((t1 - t0) * (d - d0)) / (d1 - d0) : t1;
}

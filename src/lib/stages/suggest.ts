// ---------------------------------------------------------------------------
// WPs ohne jede Vorgabe aus einer Tagesaufzeichnung vorschlagen.
//
// Gesucht wird das Muster einer Prüfung: Stehen an der Linie → scharfes Losfahren
// (nicht zwingend zur vollen Minute, siehe echte Daten 09/2026) → durchgehend sportliches Fahren → hart gebremst bis
// zum Halt an der Stop-Kontrolle. Lieber eine WP übersehen als eine Ampel melden:
// alle Merkmale müssen gleichzeitig passen.
// ---------------------------------------------------------------------------
import type { Course, Gate, GpsSample, RefPath } from "./types";
import { referenceFromSamples } from "./align";
import { angleDiffDeg, haversineM, lowerBound, median, toLocal } from "./geo";

export interface StageSuggestion {
  startMs: number;
  finishMs: number;
  course: Course;
}

const STAND_MS = 10000;
const MIN_LEN_M = 1200;
const MIN_TIME_MS = 45000;
const MAX_TIME_MS = 45 * 60000;
/** Mittlere Gesamtbeschleunigung (m/s², quadratisch gemittelt); Straßenverkehr liegt um 1. */
const MIN_DYNAMIC = 2;

interface Leg {
  /** Erster bewegter Punkt, erster Punkt des nächsten Halts. */
  i0: number;
  i1: number;
  standMs: number;
  dynamic: number;
  distM: number;
}

export function suggestStages(samples: GpsSample[]): StageSuggestion[] {
  const s = samples.filter((p) => p.fixType >= 2 && !(p.hAccM > 50));
  if (s.length < 50) return [];
  const v = smooth(s);
  const legs = joinStops(s, v, splitLegs(s, v));
  const longLegs = legs.filter((l) => l.distM > 800).map((l) => l.dynamic);
  const out: StageSuggestion[] = [];
  let count = 0;

  for (const leg of legs) {
    if (leg.standMs < STAND_MS || leg.dynamic < MIN_DYNAMIC) continue;
    // Deutlich flotter als die übrigen Etappen des Tages (sofern es welche gibt).
    const others = longLegs.filter((d) => d < leg.dynamic * 0.8);
    if (others.length && leg.dynamic < 1.6 * median(others)) continue;

    const startMs = launchTime(s, v, leg.i0);
    // Zügig weg: 45 km/h nach spätestens 8 s.
    const i8 = Math.min(
      leg.i1,
      lowerBound(s.length, (i) => s[i].tMs, startMs + 8000),
    );
    let peak = 0;
    for (let i = leg.i0; i <= i8; i++) peak = Math.max(peak, v[i]);
    if (peak < 12.5) continue;

    const iF = finishIndex(s, v, leg);
    if (iF === null) continue;
    const finishMs = s[iF].tMs;
    const dur = finishMs - startMs;
    const reference = referenceFromSamples(s, startMs, finishMs);
    const n = reference.lat.length;
    const len = n ? reference.distM[n - 1] : 0;
    if (dur < MIN_TIME_MS || dur > MAX_TIME_MS || len < MIN_LEN_M) continue;
    if (len / (dur / 1000) < 11) continue; // unter 40 km/h Schnitt

    const known = out.filter((o) => sameRoad(o.course, reference))[0];
    if (known) {
      out.push({
        startMs,
        finishMs: passMs(s, leg, known.course.finish, finishMs),
        course: known.course,
      });
      continue;
    }
    count++;
    const gate = (i: number, heading: number): Gate => ({
      lat: reference.lat[i],
      lon: reference.lon[i],
      headingDeg: heading,
      halfWidthM: 25,
      source: "track",
    });
    const k = lowerBound(s.length, (i) => s[i].tMs, startMs + 2500);
    out.push({
      startMs,
      finishMs,
      course: {
        id: `course-${Math.round(startMs)}`,
        name: `WP-Vorschlag ${count}`,
        kind: isLoop(reference) ? "circuit" : "sprint",
        start: gate(0, s[Math.min(k, s.length - 1)].headingDeg),
        finish: gate(n - 1, s[iF].headingDeg),
        splits: [],
        lengthM: null,
        laps: null,
        reference,
        createdAt: Math.round(startMs),
        updatedAt: Math.round(startMs),
      },
    });
  }
  return out;
}

/** Tempo über ±0,2 s gemittelt. */
function smooth(s: GpsSample[]): number[] {
  const out: number[] = [];
  let a = 0;
  let b = 0;
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    while (b < s.length && s[b].tMs <= s[i].tMs + 200) sum += s[b++].speedMs;
    while (s[a].tMs < s[i].tMs - 200) sum -= s[a++].speedMs;
    out.push(sum / (b - a));
  }
  return out;
}

/** Fahrten zwischen zwei Halten; Halte unter 3 s (Dreher, Kehre) trennen nicht. */
function splitLegs(s: GpsSample[], v: number[]): Leg[] {
  const stands: Array<{ a: number; b: number }> = [];
  let a = -1;
  for (let i = 0; i < s.length; i++) {
    const slow = v[i] < (a >= 0 ? 1 : 0.7);
    if (slow && a < 0) a = i;
    if (a >= 0 && (!slow || i === s.length - 1)) {
      if (s[i].tMs - s[a].tMs >= 3000) stands.push({ a, b: i });
      a = -1;
    }
  }
  const legs: Leg[] = [];
  for (let k = 0; k + 1 < stands.length; k++) {
    const i0 = stands[k].b;
    const i1 = stands[k + 1].a;
    if (i1 - i0 < 20) continue;
    const { dynamic, distM } = measure(s, v, i0, i1);
    legs.push({ i0, i1, standMs: s[i0].tMs - s[stands[k].a].tMs, dynamic, distM });
  }
  return legs;
}

/**
 * Halt mitten auf der WP (Dreher, Abwürgen): Geht es nach höchstens 60 s ebenso
 * scharf weiter, gehören beide Teile zusammen. Nach der Stop-Kontrolle wird gebummelt.
 */
function joinStops(s: GpsSample[], v: number[], legs: Leg[]): Leg[] {
  const out: Leg[] = [];
  for (const leg of legs) {
    const prev = out[out.length - 1];
    const sporty = (l: Leg) => l.dynamic >= MIN_DYNAMIC;
    if (prev && leg.standMs < 60000 && sporty(prev) && sporty(leg) && leg.distM > 300) {
      const { dynamic, distM } = measure(s, v, prev.i0, leg.i1);
      out[out.length - 1] = { ...prev, i1: leg.i1, dynamic, distM };
    } else out.push(leg);
  }
  return out;
}

/** Gesamtbeschleunigung aus Tempo- und Kursänderung im 0,5-s-Raster. */
function measure(s: GpsSample[], v: number[], i0: number, i1: number) {
  let sum = 0;
  let cnt = 0;
  let distM = 0;
  let p = i0;
  for (let i = i0 + 1; i <= i1; i++) {
    const dt = (s[i].tMs - s[p].tMs) / 1000;
    if (dt < 0.48) continue;
    const vm = (v[i] + v[p]) / 2;
    distM += vm * dt;
    if (dt < 1.6 && vm > 3) {
      const ax = (v[i] - v[p]) / dt;
      const ay = (vm * angleDiffDeg(s[p].headingDeg, s[i].headingDeg) * Math.PI) / 180 / dt;
      if (ay < 20) {
        sum += ax * ax + ay * ay;
        cnt++;
      }
    }
    p = i;
  }
  return { dynamic: cnt ? Math.sqrt(sum / cnt) : 0, distM };
}

/** Losrollen: Gerade durch die ersten Sekunden, auf v = 0 zurückgerechnet. */
function launchTime(s: GpsSample[], v: number[], i0: number): number {
  let i = i0;
  while (i < s.length - 1 && v[i] < 1.2) i++;
  let j = i;
  while (j < s.length - 1 && v[j] < 4 && s[j].tMs - s[i].tMs < 1500) j++;
  const dv = v[j] - v[i];
  const dt = s[j].tMs - s[i].tMs;
  return dv > 0.3 ? Math.max(s[i].tMs - 2500, s[i].tMs - (v[i] * dt) / dv) : s[i].tMs;
}

/**
 * Geschätztes Ziel: Man fährt voll über die Linie und bremst dann zur
 * Stop-Kontrolle. Also vom Halt rückwärts bis dorthin, wo das Bremsen begann.
 */
function finishIndex(s: GpsSample[], v: number[], leg: Leg): number | null {
  let peak = leg.i1;
  let i = leg.i1;
  const v0 = 12;
  while (i > leg.i0 && s[leg.i1].tMs - s[i].tMs < 60000) {
    i--;
    if (v[i] > v[peak]) peak = i;
    // Tempo fällt rückwärts wieder: das Maximum davor war der Bremspunkt.
    if (v[peak] >= v0 && v[i] < v[peak] - 1.5) break;
  }
  if (v[peak] < v0) return null;
  // Kante statt Scheitel: letzter Punkt mit fast vollem Tempo.
  let k = peak;
  while (k < leg.i1 && v[k + 1] > v[peak] - 0.4) k++;
  // "Hart gebremst": mindestens einmal > 3 m/s² auf 1 s.
  let brake = 0;
  for (let j = k; j < leg.i1; j++) {
    const m = lowerBound(s.length, (q) => s[q].tMs, s[j].tMs + 1000, j);
    if (m <= leg.i1) brake = Math.max(brake, (v[j] - v[m]) / ((s[m].tMs - s[j].tMs) / 1000 || 1));
  }
  return brake > 3 ? k : null;
}

/** Gleicher Start und auf voller Länge dieselbe Straße. */
function sameRoad(c: Course, ref: RefPath): boolean {
  const a = c.reference as RefPath;
  const la = a.distM[a.distM.length - 1];
  const lb = ref.distM[ref.distM.length - 1];
  if (Math.abs(la - lb) > 250) return false;
  for (let q = 0; q <= 10; q++) {
    const d = (Math.min(la, lb) * q) / 10;
    const i = Math.min(
      a.lat.length - 1,
      lowerBound(a.lat.length, (k) => a.distM[k], d),
    );
    const p = { lat: a.lat[i], lon: a.lon[i] };
    let best = Infinity;
    for (let j = 0; j < ref.lat.length; j++) {
      if (Math.abs(ref.distM[j] - d) > 80) continue;
      best = Math.min(best, haversineM(p, { lat: ref.lat[j], lon: ref.lon[j] }));
    }
    if (best > 30) return false;
  }
  return true;
}

/** Zeitpunkt des geringsten Abstands zum Tor, nahe der eigenen Schätzung. */
function passMs(s: GpsSample[], leg: Leg, g: Gate, near: number): number {
  let best = Infinity;
  let t = near;
  for (let i = leg.i0; i <= leg.i1; i++) {
    if (Math.abs(s[i].tMs - near) > 20000) continue;
    const d = haversineM(s[i], g);
    if (d < best) {
      best = d;
      t = s[i].tMs;
    }
  }
  return best < 40 ? t : near;
}

/** Rundkurs: ein nennenswerter Teil der Straße wird in gleicher Richtung erneut befahren. */
function isLoop(r: RefPath): boolean {
  const n = r.lat.length;
  const f = toLocal(r.lat[0], r.lon[0]);
  const cell = 20;
  const seen = new Map<string, number>();
  let again = 0;
  for (let i = 1; i < n; i++) {
    const x = f.x(r.lon[i]);
    const y = f.y(r.lon[i], r.lat[i]);
    const dx = x - f.x(r.lon[i - 1]);
    const dy = y - f.y(r.lon[i - 1], r.lat[i - 1]);
    const oct = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) & 7;
    let hit = false;
    for (let a = -1; a <= 1 && !hit; a++)
      for (let b = -1; b <= 1 && !hit; b++)
        for (let o = -1; o <= 1 && !hit; o++) {
          const j = seen.get(
            `${Math.floor(x / cell) + a}:${Math.floor(y / cell) + b}:${(oct + o) & 7}`,
          );
          hit = j !== undefined && r.distM[i] - r.distM[j] > 400;
        }
    if (hit) again++;
    const key = `${Math.floor(x / cell)}:${Math.floor(y / cell)}:${oct}`;
    if (!seen.has(key)) seen.set(key, i);
  }
  return again > 0.15 * n;
}

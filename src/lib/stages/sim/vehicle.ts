// Fahrzeugmodell: ca. 310 PS, 1100 kg leer, Hinterradantrieb, Asphalt.
// Die Bewegung ist eine Folge von Stützpunkten mit konstanter Beschleunigung dazwischen.
// Dadurch lassen sich Losrollen und Zieldurchfahrt exakt angeben, ohne die Messpunkte zu nutzen.

export const G = 9.81;
/** Fahrfertig mit Besatzung und Benzin. */
export const MASS_KG = 1290;
/** 310 PS, abzüglich Antriebsverlusten, Schaltpausen und Drehzahlen neben dem Leistungsgipfel. */
export const WHEEL_POWER_W = 228_000 * 0.72;
/** 0,5 · Luftdichte · cw·A */
const DRAG = 0.5 * 1.2 * 0.75;

export interface DriveMode {
  /** Querbeschleunigung, die der Fahrer nutzt, in g. */
  latG: number;
  /** Traktionsgrenze der Hinterachse in g. */
  tracG: number;
  brakeG: number;
  powerW: number;
  vMaxMs: number;
}

export const STAGE_DRY: DriveMode = {
  latG: 1.05,
  tracG: 0.56,
  brakeG: 0.98,
  powerW: WHEEL_POWER_W,
  vMaxMs: 49,
};
export const STAGE_WET: DriveMode = {
  latG: 0.74,
  tracG: 0.37,
  brakeG: 0.68,
  powerW: WHEEL_POWER_W,
  vMaxMs: 46,
};
/** Nach der Ziellinie: kräftig, aber nicht am Limit bremsen. */
export const RUN_OUT: DriveMode = {
  latG: 0.7,
  tracG: 0.2,
  brakeG: 0.8,
  powerW: 60_000,
  vMaxMs: 54,
};
export const LIAISON: DriveMode = {
  latG: 0.28,
  tracG: 0.22,
  brakeG: 0.25,
  powerW: 60_000,
  vMaxMs: 22,
};

/** Gesamter Fahrweg der GPS-Antenne. S = Bogenlänge, h = Fahrtrichtung (mathematisch). */
export interface Path {
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  h: Float64Array;
  k: Float64Array;
  S: Float64Array;
}

export interface Launch {
  /** Zeit bis zum vollen Vortrieb in s (Kupplung kommt). */
  rampS: number;
  /** Anfahrbeschleunigung in m/s². */
  accel: number;
  /** Zuerst nur langsam anrollen: Dauer in s und Beschleunigung in m/s². */
  creepS?: number;
  creepAccel?: number;
}

export interface Motion {
  t: number[];
  s: number[];
  v: number[];
}

/** Grenzgeschwindigkeit je Wegpunkt aus Modus, Krümmung, Kuppe und Fahrervorgaben. */
export interface Limits {
  modes: DriveMode[];
  mode: Uint8Array;
  /** Tempo-Faktor des Fahrers, 1 = Limit. */
  pace: Float64Array;
  /** Zusätzliche Obergrenze in m/s (Fehler, Ortschaft, Neutralisation). */
  cap: Float64Array;
}

const interp = (S: Float64Array, a: ArrayLike<number>, i: number, s: number) => {
  const d = S[i + 1] - S[i];
  return d > 0 ? a[i] + ((a[i + 1] - a[i]) * (s - S[i])) / d : a[i];
};

export function indexAt(S: Float64Array, s: number): number {
  let lo = 0;
  let hi = S.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (S[m] <= s) lo = m;
    else hi = m - 1;
  }
  return lo;
}

/** Fährt von s0 (Stillstand) nach s1 (Stillstand), Start zur Zeit t0. Hängt an m an, liefert die Ankunft. */
export function driveLeg(
  path: Path,
  lim: Limits,
  s0: number,
  s1: number,
  t0: number,
  launch: Launch,
  m: Motion,
): number {
  const put = (t: number, s: number, v: number) => {
    m.t.push(t);
    m.s.push(s);
    m.v.push(v);
  };
  put(t0, s0, 0);
  const L = s1 - s0;
  if (L < 16) {
    // Vorrücken / kurzer Satz: beschleunigen, rollen, anhalten
    const a = launch.accel;
    const b = Math.max(1.2, a * 0.9);
    const v = Math.min(1.6 + a * 0.5, Math.sqrt((2 * L * a * b) / (a + b)));
    const ta = v / a;
    const tb = v / b;
    const sa = (v * ta) / 2;
    const sb = (v * tb) / 2;
    const tc = Math.max(0, (L - sa - sb) / v);
    put(t0 + ta, s0 + sa, v);
    if (tc > 1e-6) put(t0 + ta + tc, s1 - sb, v);
    put(t0 + ta + tc + tb, s1, 0);
    return t0 + ta + tc + tb;
  }

  const { S } = path;
  // Rasterpunkte zwischen Start und Halt
  let first = indexAt(S, s0) + 1;
  while (S[first] - s0 < 4) first++;
  let last = indexAt(S, s1);
  while (s1 - S[last] < 0.05) last--;
  const n = last - first + 1;
  const vMax = new Float64Array(n);
  const modeOf = (i: number) => lim.modes[lim.mode[i]];
  for (let j = 0; j < n; j++) {
    const i = first + j;
    const md = modeOf(i);
    let v = Math.min(md.vMaxMs, lim.cap[i]);
    const k = Math.abs(path.k[i]);
    if (k > 1e-5) v = Math.min(v, lim.pace[i] * Math.sqrt((md.latG * G) / k));
    // Kuppe: höchstens 0,75 g Entlastung
    if (i > 8 && i < S.length - 9) {
      const kz = (path.z[i - 8] - 2 * path.z[i] + path.z[i + 8]) / 64;
      if (kz < -1e-4) v = Math.min(v, Math.sqrt((0.75 * G) / -kz));
    }
    vMax[j] = v;
  }
  const grade = (i: number) => (path.z[i + 1] - path.z[i]) / Math.max(0.2, S[i + 1] - S[i]);
  // Reibkreis: was die Querkraft verbraucht, fehlt längs.
  const rest = (i: number, v: number, latG: number) => {
    const used = (v * v * Math.abs(path.k[i])) / (latG * G);
    return Math.sqrt(Math.max(0.04, 1 - Math.min(1, used * used)));
  };

  // Rückwärts: Bremspunkte
  const vb = new Float64Array(n);
  let next = 0;
  let nextS = s1;
  for (let j = n - 1; j >= 0; j--) {
    const i = first + j;
    const md = modeOf(i);
    const a = Math.max(0.5, md.brakeG * G * rest(i, next, md.latG) + G * grade(i));
    next = Math.min(vMax[j], Math.sqrt(next * next + 2 * a * (nextS - S[i])));
    vb[j] = next;
    nextS = S[i];
  }

  // Anfahren mit weichem Kraftaufbau bis zum ersten Rasterpunkt
  const dt = 0.005;
  let t = t0;
  let s = s0;
  let v = 0;
  const target = S[first];
  const creep = launch.creepS ?? 0;
  for (;;) {
    const e = t - t0;
    const a =
      e < creep
        ? (launch.creepAccel ?? 0.4) * Math.min(1, (e + dt) / 0.2)
        : launch.accel * Math.min(1, (e - creep + dt) / launch.rampS);
    const vn = v + a * dt;
    const sn = s + ((v + vn) / 2) * dt;
    if (sn >= target) {
      const tau = (Math.sqrt(v * v + 2 * a * (target - s)) - v) / a;
      t += tau;
      v += a * tau;
      break;
    }
    t += dt;
    s = sn;
    v = vn;
    put(t, s, v);
  }
  v = Math.min(v, vb[0]);
  put(t, target, v);

  for (let j = 0; j + 1 < n; j++) {
    const i = first + j;
    const md = modeOf(i);
    const ds = S[i + 1] - S[i];
    const drive = Math.min(
      md.tracG * G * rest(i, v, md.latG),
      md.powerW / (MASS_KG * Math.max(v, 3)),
    );
    const a = drive - (DRAG * v * v) / MASS_KG - 0.015 * G - G * grade(i);
    const vn = Math.max(0.8, Math.min(vb[j + 1], Math.sqrt(Math.max(0.6, v * v + 2 * a * ds))));
    t += (2 * ds) / (v + vn);
    v = vn;
    put(t, S[i + 1], v);
  }
  t += (2 * (s1 - S[last])) / v;
  put(t, s1, 0);
  return t;
}

/** Weg und Tempo zu einer Zeit; i = Index des Stützpunkts davor. */
export function motionAt(m: Motion, i: number, t: number): { s: number; v: number } {
  const t0 = m.t[i];
  const dt = m.t[i + 1] - t0;
  if (dt <= 0) return { s: m.s[i], v: m.v[i] };
  const tau = Math.max(0, Math.min(dt, t - t0));
  const a = (m.v[i + 1] - m.v[i]) / dt;
  return { s: m.s[i] + m.v[i] * tau + 0.5 * a * tau * tau, v: m.v[i] + a * tau };
}

export function knotAt(arr: number[], value: number): number {
  let lo = 0;
  let hi = arr.length - 2;
  while (lo < hi) {
    const k = (lo + hi + 1) >> 1;
    if (arr[k] <= value) lo = k;
    else hi = k - 1;
  }
  return lo;
}

export interface Placed {
  x: number;
  y: number;
  z: number;
  h: number;
}

export function placeAt(path: Path, s: number, i = indexAt(path.S, s)): Placed {
  const { S } = path;
  const f = S[i + 1] > S[i] ? Math.max(0, Math.min(1, (s - S[i]) / (S[i + 1] - S[i]))) : 0;
  let dh = path.h[i + 1] - path.h[i];
  dh -= 2 * Math.PI * Math.round(dh / (2 * Math.PI));
  return {
    x: path.x[i] + (path.x[i + 1] - path.x[i]) * f,
    y: path.y[i] + (path.y[i + 1] - path.y[i]) * f,
    z: interp(S, path.z, i, Math.min(S[i + 1], Math.max(S[i], s))),
    h: path.h[i] + dh * f,
  };
}

/**
 * Zeitpunkt, zu dem die Fahrzeugfront (noseM vor der Antenne) die gemalte Linie erreicht.
 * Gesucht wird nur um die Bogenlänge sNear, also genau in der gemeinten Durchfahrt.
 */
export function noseCrossing(
  path: Path,
  m: Motion,
  line: { x: number; y: number; h: number },
  noseM: number,
  sNear: number,
): number {
  const f = (t: number) => {
    const p = placeAt(path, motionAt(m, knotAt(m.t, t), t).s);
    const nx = p.x + noseM * Math.cos(p.h) - line.x;
    const ny = p.y + noseM * Math.sin(p.h) - line.y;
    return nx * Math.cos(line.h) + ny * Math.sin(line.h);
  };
  const timeAt = (s: number) => m.t[knotAt(m.s, s)];
  let lo = timeAt(sNear - noseM - 5);
  let hi = m.t[Math.min(m.t.length - 1, knotAt(m.s, sNear - noseM + 5) + 1)];
  if (!(f(lo) < 0 && f(hi) > 0)) throw new Error("Simulator: Ziellinie nicht eingegrenzt");
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

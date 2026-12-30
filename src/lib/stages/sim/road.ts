// Straßengeometrie in einer lokalen Ebene (x = Ost, y = Nord, Meter).
// Mittellinien sind Punktfolgen mit rund 1 m Abstand und stetiger Krümmung.
import type { Rng } from "./rng";

export interface Line {
  x: number[];
  y: number[];
}

/** Lage mit Fahrtrichtung h im Bogenmaß, mathematisch (0 = Ost, gegen den Uhrzeigersinn). */
export interface Pose {
  x: number;
  y: number;
  h: number;
}

export const wrapPi = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
export const rad = (deg: number) => (deg * Math.PI) / 180;
/** Mathematischer Winkel → Kompasskurs 0–360°. */
export const toCompass = (h: number) => (((90 - (h * 180) / Math.PI) % 360) + 360) % 360;

export function fromCurvature(start: Pose, kappa: number[]): Line {
  const x = [start.x];
  const y = [start.y];
  let h = start.h;
  for (const k of kappa) {
    const mid = h + k / 2;
    x.push(x[x.length - 1] + Math.cos(mid));
    y.push(y[y.length - 1] + Math.sin(mid));
    h += k;
  }
  return { x, y };
}

export function poseAt(l: Line, i: number): Pose {
  const n = l.x.length;
  const a = Math.max(0, Math.min(n - 1, i - 1));
  const b = Math.min(n - 1, Math.max(0, i + 1));
  return { x: l.x[i], y: l.y[i], h: Math.atan2(l.y[b] - l.y[a], l.x[b] - l.x[a]) };
}

export const slice = (l: Line, a: number, b: number): Line => ({
  x: l.x.slice(a, b),
  y: l.y.slice(a, b),
});

/** Hängt b an a; ein doppelter Nahtpunkt entfällt. */
export function join(...parts: Line[]): Line {
  const x: number[] = [];
  const y: number[] = [];
  for (const p of parts) {
    for (let i = 0; i < p.x.length; i++) {
      const n = x.length;
      if (n && Math.hypot(p.x[i] - x[n - 1], p.y[i] - y[n - 1]) < 0.3) continue;
      x.push(p.x[i]);
      y.push(p.y[i]);
    }
  }
  return { x, y };
}

export function reverse(l: Line): Line {
  return { x: [...l.x].reverse(), y: [...l.y].reverse() };
}

export function lengthOf(l: Line, a = 0, b = l.x.length - 1): number {
  let s = 0;
  for (let i = a; i < b; i++) s += Math.hypot(l.x[i + 1] - l.x[i], l.y[i + 1] - l.y[i]);
  return s;
}

export function resample(l: Line, step = 1): Line {
  const x = [l.x[0]];
  const y = [l.y[0]];
  let need = step;
  for (let i = 0; i + 1 < l.x.length; i++) {
    const dx = l.x[i + 1] - l.x[i];
    const dy = l.y[i + 1] - l.y[i];
    const d = Math.hypot(dx, dy);
    let at = need;
    while (at <= d) {
      x.push(l.x[i] + (dx * at) / d);
      y.push(l.y[i] + (dy * at) / d);
      at += step;
    }
    need = at - d;
  }
  return { x, y };
}

/** Gauß-Glättung einer Reihe; die Ränder werden punktgespiegelt, Endpunkte bleiben liegen. */
export function smoothSeries(v: ArrayLike<number>, sigma: number): number[] {
  const n = v.length;
  const r = Math.max(1, Math.ceil(sigma * 3));
  const w: number[] = [];
  let sum = 0;
  for (let k = -r; k <= r; k++) {
    const g = Math.exp(-(k * k) / (2 * sigma * sigma));
    w.push(g);
    sum += g;
  }
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) {
      const j = i + k;
      let s: number;
      if (j < 0) s = 2 * v[0] - v[Math.min(n - 1, -j)];
      else if (j >= n) s = 2 * v[n - 1] - v[Math.max(0, 2 * (n - 1) - j)];
      else s = v[j];
      acc += s * w[k + r];
    }
    out[i] = acc / sum;
  }
  return out;
}

export const smoothLine = (l: Line, sigma: number): Line =>
  resample({ x: smoothSeries(l.x, sigma), y: smoothSeries(l.y, sigma) });

/** Kleinster Abstand zweier Straßenstellen, die entlang der Strecke weit auseinander liegen. */
export function selfClearance(l: Line, minArc = 90): number {
  const step = 6;
  const cell = 30;
  const grid = new Map<string, number[]>();
  let best = Infinity;
  for (let i = 0; i < l.x.length; i += step) {
    const cx = Math.floor(l.x[i] / cell);
    const cy = Math.floor(l.y[i] / cell);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const j of grid.get(`${cx + a},${cy + b}`) ?? [])
          if (i - j > minArc) best = Math.min(best, Math.hypot(l.x[i] - l.x[j], l.y[i] - l.y[j]));
    const key = `${cx},${cy}`;
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  }
  return best;
}

/** Eine Kurve mit Klothoiden am Ein- und Ausgang (Krümmung stetig). */
function pushCorner(out: number[], radius: number, angle: number, sign: number) {
  const k = 1 / radius;
  const total = angle * radius;
  const ramp = Math.max(4, Math.min(total * 0.7, 10 + radius * 0.25));
  const arc = Math.max(0, total - ramp);
  const nRamp = Math.round(ramp);
  for (let i = 0; i < nRamp; i++) out.push((sign * k * (i + 0.5)) / nRamp);
  for (let i = 0; i < Math.round(arc); i++) out.push(sign * k);
  for (let i = nRamp - 1; i >= 0; i--) out.push((sign * k * (i + 0.5)) / nRamp);
}

/**
 * Krümmungsverlauf einer typischen Asphalt-WP: schnelle Passagen, Ecken, Kehrenpaare.
 * Rund um finishAt (Meter) bleibt die Straße schnell: fliegendes Ziel mit Bremsweg dahinter.
 */
export function stageCurvature(
  rng: Rng,
  lengthM: number,
  h0: number,
  bias: number,
  finishAt: number,
): number[] {
  const out: number[] = [];
  let h = h0;
  let seen = 0;
  while (out.length < lengthM) {
    for (; seen < out.length; seen++) h += out[seen];
    const dev = wrapPi(h - bias);
    const sign = Math.abs(dev) > 0.7 ? -Math.sign(dev) : rng.chance(0.5) ? 1 : -1;
    const calm = out.length > finishAt - 190 && out.length < finishAt + 200;
    const t = calm ? 0 : rng.next();
    if (calm) pushCorner(out, rng.range(150, 300), rng.range(0.1, 0.35), sign);
    else if (t < 0.24) pushCorner(out, rng.range(90, 260), rng.range(0.2, 0.7), sign);
    else if (t < 0.58) pushCorner(out, rng.range(30, 75), rng.range(0.6, 1.4), sign);
    else if (t < 0.87) pushCorner(out, rng.range(13, 30), rng.range(1, 1.9), sign);
    else if (t < 0.93 && Math.abs(dev) < 0.6 && out.length > 400 && out.length < lengthM - 500) {
      // Kehrenpaar am Hang
      pushCorner(out, rng.range(10, 14), rng.range(2.5, 2.9), sign);
      const gap = rng.int(70, 170);
      for (let i = 0; i < gap; i++) out.push(0);
      pushCorner(out, rng.range(10, 14), rng.range(2.5, 2.9), -sign);
    }
    const straight = rng.chance(0.14) ? rng.int(100, 240) : rng.int(10, 55);
    for (let i = 0; i < straight; i++) out.push(0);
  }
  return out.slice(0, Math.round(lengthM));
}

/** Zeichnet so lange neu, bis sich die Straße nirgends selbst zu nahe kommt. */
export function stageRoad(
  rng: Rng,
  start: Pose,
  lengthM: number,
  bias: number,
  finishAt: number,
): Line {
  let best: Line | null = null;
  let bestClear = -1;
  for (let i = 0; i < 40; i++) {
    const l = fromCurvature(
      start,
      stageCurvature(rng.fork(`v${i}`), lengthM, start.h, bias, finishAt),
    );
    const c = selfClearance(l);
    if (c > bestClear) {
      best = l;
      bestClear = c;
    }
    if (c > 45) break;
  }
  return best as Line;
}

/** Geschlossener Rundkurs gegen den Uhrzeigersinn, Punktabstand 1 m, letzter Punkt vor dem ersten. */
export function loopRoad(rng: Rng, cx: number, cy: number, targetLen: number): Line {
  for (let attempt = 0; attempt < 300; attempt++) {
    const r = rng.fork(`loop${attempt}`);
    const amp = [0, 0, r.range(0.1, 0.22), r.range(0.06, 0.14)];
    // Enge Wellen überall außer rund um die Nahtstelle (Zu- und Ausfahrt)
    const fine = [5, 7, 9, 11].map((k) => ({
      k,
      a: r.range(0.5, 1) * (4.6 / (k * k)),
      p: r.range(0, 2 * Math.PI),
    }));
    const ph = amp.map(() => r.range(0, 2 * Math.PI));
    const make = (scale: number): Line => {
      const l: Line = { x: [], y: [] };
      for (let i = 0; i <= 3600; i++) {
        const a = (i / 3600) * 2 * Math.PI;
        let q = 1;
        for (let k = 2; k < amp.length; k++) q += amp[k] * Math.cos(k * a + ph[k]);
        const off = Math.abs(wrapPi(a)) / 1.1;
        const w = 1 - Math.exp(-(off ** 4));
        for (const f of fine) q += w * f.a * Math.cos(f.k * a + f.p);
        l.x.push(cx + scale * q * Math.cos(a));
        l.y.push(cy + scale * q * Math.sin(a));
      }
      return l;
    };
    const n = Math.round(targetLen);
    const unit = lengthOf(make(100));
    // Schritt so wählen, dass der Umfang exakt n Schritte hat (Runden sind deckungsgleich).
    const l = resample(make((100 * n) / unit), 1);
    const c = curvature(l);
    let kMax = 0;
    for (const k of c) kMax = Math.max(kMax, Math.abs(k));
    if (kMax > 1 / 14 || selfClearance(slice(l, 0, n - 100), 120) < 40) continue;
    return slice(l, 0, n);
  }
  throw new Error("Simulator: kein gültiger Rundkurs gefunden");
}

/** Krümmung je Punkt aus der Richtungsänderung über ±3 m. */
export function curvature(l: Line): number[] {
  const n = l.x.length;
  const out = new Array<number>(n).fill(0);
  for (let i = 3; i < n - 3; i++) {
    const ax = l.x[i] - l.x[i - 3];
    const ay = l.y[i] - l.y[i - 3];
    const bx = l.x[i + 3] - l.x[i];
    const by = l.y[i + 3] - l.y[i];
    const cross = ax * by - ay * bx;
    const dot = ax * bx + ay * by;
    const len = (Math.hypot(ax, ay) + Math.hypot(bx, by)) / 2;
    out[i] = len > 0.01 ? Math.atan2(cross, dot) / len : 0;
  }
  return out;
}

/** Kürzeste Verbindung Kreis–Gerade–Kreis zwischen zwei Lagen (Dubins, ohne Kreis–Kreis–Kreis). */
export function connect(a: Pose, b: Pose, radius: number): Line {
  let best: { s1: number; s2: number; t1: number; d: number; t2: number } | null = null;
  let bestLen = Infinity;
  const mod = (v: number) => ((v % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  for (const s1 of [1, -1])
    for (const s2 of [1, -1]) {
      const c1x = a.x - s1 * radius * Math.sin(a.h);
      const c1y = a.y + s1 * radius * Math.cos(a.h);
      const c2x = b.x - s2 * radius * Math.sin(b.h);
      const c2y = b.y + s2 * radius * Math.cos(b.h);
      const D = Math.hypot(c2x - c1x, c2y - c1y);
      const dir = Math.atan2(c2y - c1y, c2x - c1x);
      let h: number;
      let d: number;
      if (s1 === s2) {
        h = dir;
        d = D;
      } else {
        if (D < 2 * radius) continue;
        d = Math.sqrt(D * D - 4 * radius * radius);
        h = dir + s1 * Math.asin((2 * radius) / D);
      }
      const t1 = mod(s1 * (h - a.h));
      const t2 = mod(s2 * (b.h - h));
      const len = (t1 + t2) * radius + d;
      if (len < bestLen) {
        bestLen = len;
        best = { s1, s2, t1, d, t2 };
      }
    }
  const w = best as NonNullable<typeof best>;
  // Exakt konstruieren (nicht aufintegrieren), damit die Naht zum nächsten Stück sitzt.
  const x: number[] = [];
  const y: number[] = [];
  const arc = (p: Pose, s: number, t: number): Pose => {
    const cx = p.x - s * radius * Math.sin(p.h);
    const cy = p.y + s * radius * Math.cos(p.h);
    const n = Math.max(1, Math.round(t * radius));
    let q = p;
    for (let i = 1; i <= n; i++) {
      const h = p.h + (s * t * i) / n;
      q = { x: cx + s * radius * Math.sin(h), y: cy - s * radius * Math.cos(h), h };
      x.push(q.x);
      y.push(q.y);
    }
    return q;
  };
  x.push(a.x);
  y.push(a.y);
  const p1 = arc(a, w.s1, w.t1);
  const n = Math.max(1, Math.round(w.d));
  for (let i = 1; i <= n; i++) {
    x.push(p1.x + (Math.cos(p1.h) * w.d * i) / n);
    y.push(p1.y + (Math.sin(p1.h) * w.d * i) / n);
  }
  arc({ x: x[x.length - 1], y: y[y.length - 1], h: p1.h }, w.s2, w.t2);
  return { x, y };
}

/** Verbindungsstraße: mehrere leicht versetzte Zwischenpunkte, weich geglättet. */
export function liaisonRoad(rng: Rng, a: Pose, b: Pose): Line {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  const chord = Math.atan2(b.y - a.y, b.x - a.x);
  const n = Math.max(1, Math.round(dist / 700));
  const parts: Line[] = [];
  let from = a;
  for (let i = 1; i < n; i++) {
    const off = rng.range(-0.13, 0.13) * Math.min(dist, 2500);
    const to: Pose = {
      x: a.x + ((b.x - a.x) * i) / n - Math.sin(chord) * off,
      y: a.y + ((b.y - a.y) * i) / n + Math.cos(chord) * off,
      h: chord + rng.range(-0.6, 0.6),
    };
    parts.push(connect(from, to, rng.range(80, 200)));
    from = to;
  }
  parts.push(connect(from, b, dist > 200 ? 35 : 9));
  return join(...parts);
}

/** Gelände: Höhe als feste Funktion des Orts, damit jede Vorbeifahrt dieselbe Höhe sieht. */
export function createTerrain(rng: Rng): (x: number, y: number) => number {
  const waves = [
    [3000, 32],
    [1100, 11],
    [420, 3.2],
    [150, 0.7],
    [85, 0.3],
  ].map(([len, amp]) => {
    const dir = rng.range(0, 2 * Math.PI);
    const k = (2 * Math.PI) / len;
    return [k * Math.cos(dir), k * Math.sin(dir), rng.range(0, 2 * Math.PI), amp];
  });
  return (x, y) => {
    let z = 410;
    for (const w of waves) z += w[3] * Math.sin(w[0] * x + w[1] * y + w[2]);
    return z;
  };
}

// Geometrie des WP-Moduls: ebene Näherung in Metern, Winkel und der
// Strecken-Verfolger, der eine Fahrt fortlaufend auf eine Referenzlinie legt.
// Kein DOM, keine Abhängigkeiten – läuft auch in JavaScriptCore.
import type { RefPath } from "./types";

export interface LatLon {
  lat: number;
  lon: number;
}

const RAD = Math.PI / 180;
const EARTH_M = 6371008.8;
const WGS_A = 6378137;
const WGS_E2 = 0.00669437999014;

export function haversineM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface LocalFrame {
  /** Meter je Grad Ost bzw. Nord am Ursprung (WGS84). */
  kx: number;
  ky: number;
  /** Osten in m. Reihenfolge wie im Vertrag: erst lon, dann lat. */
  x(lon: number, lat?: number): number;
  /** Norden in m. */
  y(lon: number, lat: number): number;
  inverse(x: number, y: number): LatLon;
}

/** Ebene Näherung um einen Ursprung; auf 50 km unter 0,5 % Fehler. */
export function toLocal(originLat: number, originLon: number): LocalFrame {
  const sin = Math.sin(originLat * RAD);
  const w = Math.sqrt(1 - WGS_E2 * sin * sin);
  const kx = (WGS_A / w) * Math.cos(originLat * RAD) * RAD;
  const ky = ((WGS_A * (1 - WGS_E2)) / (w * w * w)) * RAD;
  return {
    kx,
    ky,
    x: (lon) => (lon - originLon) * kx,
    y: (_lon, lat) => (lat - originLat) * ky,
    inverse: (x, y) => ({ lat: originLat + y / ky, lon: originLon + x / kx }),
  };
}

/** Kleinster Winkel zwischen zwei Kursen, 0–180°. */
export function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Vorzeichenbehaftete Kursänderung von a nach b, −180…180° (+ = rechts). */
export function turnDeg(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

/** Kurs eines Vektors (Ost, Nord), 0–360°. */
export function vecHeadingDeg(dx: number, dy: number): number {
  const h = Math.atan2(dx, dy) / RAD;
  return h < 0 ? h + 360 : h;
}

export function bearingDeg(a: LatLon, b: LatLon): number {
  const f = toLocal((a.lat + b.lat) / 2, a.lon);
  return vecHeadingDeg((b.lon - a.lon) * f.kx, (b.lat - a.lat) * f.ky);
}

export function median(values: number[]): number {
  if (!values.length) return NaN;
  const v = values.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Erster Index mit t[i] >= x in aufsteigend sortierter Folge. */
export function lowerBound(n: number, at: (i: number) => number, x: number, from = 0): number {
  let lo = from;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at(mid) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------------------
// Strecken-Verfolger
// ---------------------------------------------------------------------------

/** Referenz in lokalen Metern, beidseitig gerade verlängert. */
export interface LocalPath {
  frame: LocalFrame;
  x: number[];
  y: number[];
  s: number[];
  lengthM: number;
}

export function localPath(ref: RefPath, extendM = 0): LocalPath {
  const n = ref.lat.length;
  const frame = toLocal(ref.lat[n >> 1], ref.lon[n >> 1]);
  const x: number[] = [];
  const y: number[] = [];
  const s: number[] = [];
  for (let i = 0; i < n; i++) {
    x.push(frame.x(ref.lon[i]));
    y.push(frame.y(ref.lon[i], ref.lat[i]));
    s.push(ref.distM[i]);
  }
  const lengthM = s[n - 1];
  if (extendM > 0 && n >= 2) {
    // Richtung über ~15 m gemittelt, damit Rauschen im Endpunkt nicht durchschlägt.
    const far = (from: number, step: number) => {
      let k = from;
      while (k + step >= 0 && k + step < n && Math.abs(s[k] - s[from]) < 15) k += step;
      return k;
    };
    const a = far(0, 1);
    const la = Math.hypot(x[a] - x[0], y[a] - y[0]) || 1;
    const b = far(n - 1, -1);
    const lb = Math.hypot(x[n - 1] - x[b], y[n - 1] - y[b]) || 1;
    const head = [x[0] - ((x[a] - x[0]) / la) * extendM, y[0] - ((y[a] - y[0]) / la) * extendM];
    const tail = [
      x[n - 1] + ((x[n - 1] - x[b]) / lb) * extendM,
      y[n - 1] + ((y[n - 1] - y[b]) / lb) * extendM,
    ];
    x.unshift(head[0]);
    y.unshift(head[1]);
    s.unshift(s[0] - extendM);
    x.push(tail[0]);
    y.push(tail[1]);
    s.push(lengthM + extendM);
  }
  return { frame, x, y, s, lengthM };
}

export interface PathTracker {
  /** Aktueller Fortschritt auf der Referenz in m. */
  s: number;
  /** Querabstand der letzten Zuordnung in m. */
  lateralM: number;
  matched: boolean;
  /** Seit so vielen gefahrenen Metern passt die Position nicht mehr zur Referenz. */
  offM: number;
  /**
   * Nächster Punkt. ds = seit dem letzten Punkt gefahrene Meter, headingDeg = null
   * bei Stillstand. Gesucht wird nur im Fenster um die Vorhersage s + ds, deshalb
   * springt die Zuordnung weder auf die Nachbarkehre noch auf eine andere Runde.
   */
  update(x: number, y: number, ds: number, headingDeg: number | null): void;
}

export function createPathTracker(path: LocalPath, startS = 0, startUncM = 15): PathTracker {
  const { x: px, y: py, s: ps } = path;
  const n = px.length;
  let idx = 0;
  while (idx < n - 2 && ps[idx + 1] < startS) idx++;
  let unc = startUncM;

  const t: PathTracker = {
    s: startS,
    lateralM: 0,
    matched: true,
    offM: 0,
    update(x, y, ds, headingDeg) {
      const pred = t.s + ds;
      unc += 0.05 * ds;
      const win = Math.min(1500, 10 + 3 * unc);
      while (idx > 0 && ps[idx] > pred - win) idx--;
      while (idx < n - 2 && ps[idx + 1] < pred - win) idx++;
      const ux = headingDeg === null ? 0 : Math.sin(headingDeg * RAD);
      const uy = headingDeg === null ? 0 : Math.cos(headingDeg * RAD);
      const sig = unc + 3;
      let best = Infinity;
      let bestS = pred;
      let bestD = Infinity;
      for (let i = idx; i < n - 1 && ps[i] <= pred + win; i++) {
        const dx = px[i + 1] - px[i];
        const dy = py[i + 1] - py[i];
        const l2 = dx * dx + dy * dy || 1e-9;
        let f = ((x - px[i]) * dx + (y - py[i]) * dy) / l2;
        f = f < 0 ? 0 : f > 1 ? 1 : f;
        const ex = x - px[i] - f * dx;
        const ey = y - py[i] - f * dy;
        const d2 = ex * ex + ey * ey;
        const sc = ps[i] + f * (ps[i + 1] - ps[i]);
        const dev = (sc - pred) / sig;
        let cost = d2 + 9 * dev * dev;
        // Gegenrichtung (andere Kehrenseite) kostet wie ~20 m Querabstand.
        if (headingDeg !== null && ux * dx + uy * dy < 0) cost += 400;
        if (cost < best) {
          best = cost;
          bestS = sc;
          bestD = d2;
        }
      }
      if (bestD <= 30 * 30) {
        t.s = bestS;
        t.lateralM = Math.sqrt(bestD);
        t.matched = true;
        t.offM = 0;
        unc = Math.max(4, unc * 0.7);
      } else {
        // Koppelnavigation, Fenster wächst mit der gefahrenen Strecke.
        t.s = Math.min(pred, ps[n - 1]);
        t.lateralM = Math.sqrt(bestD);
        t.matched = false;
        t.offM += ds;
        unc += 0.2 * ds;
      }
    },
  };
  return t;
}

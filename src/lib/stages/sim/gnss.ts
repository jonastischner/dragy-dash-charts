// Fehlermodell eines u-blox M10 mit mehreren Satellitensystemen bei 25 Hz.
import type { GpsSample } from "../types";
import type { Rng } from "./rng";
import { motionAt, placeAt, type Motion, type Path } from "./vehicle";
import { toCompass } from "./road";

export const EPOCH_MS = 40;

// WGS84-Krümmungsradien statt Kugel: die Engine darf sich nicht auf dieselbe Näherung stützen.
export interface Projection {
  toGeo(x: number, y: number): { lat: number; lon: number };
}
export function createProjection(lat0: number, lon0: number): Projection {
  const a = 6378137;
  const e2 = 0.00669437999014;
  const f = (lat0 * Math.PI) / 180;
  const w = 1 - e2 * Math.sin(f) ** 2;
  const M = (a * (1 - e2)) / w ** 1.5;
  const N = a / Math.sqrt(w);
  const kLat = 180 / Math.PI / M;
  const kLon = 180 / Math.PI / (N * Math.cos(f));
  return { toGeo: (x, y) => ({ lat: lat0 + y * kLat, lon: lon0 + x * kLon }) };
}

export interface GnssOptions {
  /** Langsam wandernder Versatz: 1 Sigma je Achse in m und Zeitkonstante in s. */
  biasSigmaM: number;
  biasTauS: number;
  /** Tempo-Rauschen (Doppler) je Achse in m/s. */
  speedSigmaMs: number;
  /** Laufzeit des Empfängerfilters in s (Position, Geschwindigkeit). */
  posLagS: number;
  velTauS: number;
}

export interface FixGap {
  fromMs: number;
  toMs: number;
  /** "fix": Empfänger sendet weiter ohne gültige Position. "link": es kommt gar nichts an. */
  kind: "fix" | "link";
}

export function measure(
  rng: Rng,
  path: Path,
  m: Motion,
  /** Empfangsgüte je Wegpunkt: 0 freie Sicht … 1 dichter Wald in der Schlucht. */
  shade: Float32Array,
  t0Ms: number,
  endS: number,
  proj: Projection,
  opt: GnssOptions,
  gaps: FixGap[],
): GpsSample[] {
  const dt = EPOCH_MS / 1000;
  const out: GpsSample[] = [];
  const n = Math.floor(endS / dt);
  const gm = (tau: number) => ({
    keep: Math.exp(-dt / tau),
    kick: Math.sqrt(1 - Math.exp((-2 * dt) / tau)),
  });
  const slow = gm(opt.biasTauS);
  const mid = gm(4);
  const multi = gm(12);
  const dop = gm(0.6);
  const acc = gm(40);
  let bx = rng.gauss() * opt.biasSigmaM;
  let by = rng.gauss() * opt.biasSigmaM;
  let bz = rng.gauss() * opt.biasSigmaM * 1.8;
  let mx = 0;
  let my = 0;
  let wx = 0;
  let wy = 0;
  let dx = 0;
  let dy = 0;
  let q = rng.gauss();
  let vx = 0;
  let vy = 0;
  let env = 0;
  let knot = 0;
  let pi = 0;
  const alpha = 1 - Math.exp(-dt / opt.velTauS);
  const sorted = [...gaps].sort((a, b) => a.fromMs - b.fromMs);
  let g = 0;
  let last: GpsSample | null = null;
  const lastKnot = m.t.length - 2;

  for (let i = 0; i <= n; i++) {
    const t = i * dt;
    const tMs = t0Ms + i * EPOCH_MS;
    const tp = Math.max(0, t - opt.posLagS);
    while (knot < lastKnot && m.t[knot + 1] <= tp) knot++;
    const st = motionAt(m, knot, tp);
    while (pi < path.S.length - 2 && path.S[pi + 1] <= st.s) pi++;
    const p = placeAt(path, st.s, pi);
    // Umgebung wechselt nicht schlagartig
    env += (shade[pi] - env) * 0.02;

    bx = bx * slow.keep + rng.gauss() * slow.kick * opt.biasSigmaM;
    by = by * slow.keep + rng.gauss() * slow.kick * opt.biasSigmaM;
    bz = bz * slow.keep + rng.gauss() * slow.kick * opt.biasSigmaM * 1.8;
    mx = mx * mid.keep + rng.gauss() * mid.kick * 0.08;
    my = my * mid.keep + rng.gauss() * mid.kick * 0.08;
    // Mehrwege im Wald
    const sw = 3.6 * env * env;
    wx = wx * multi.keep + rng.gauss() * multi.kick * sw;
    wy = wy * multi.keep + rng.gauss() * multi.kick * sw;
    const sv = opt.speedSigmaMs * (1 + 3 * env);
    dx = dx * dop.keep + rng.gauss() * dop.kick * sv * 0.6;
    dy = dy * dop.keep + rng.gauss() * dop.kick * sv * 0.6;
    q = q * acc.keep + rng.gauss() * acc.kick;

    // Geschwindigkeitsvektor mit kleinem Filterverzug, danach Rauschen
    const cos = Math.cos(p.h);
    const sin = Math.sin(p.h);
    // Filter läuft auf Tempo und Richtung, damit enge Kurven das Tempo nicht verfälschen
    vx += (st.v * cos - vx) * alpha;
    vy += (st.v * sin - vy) * alpha;
    const ex = vx + dx + rng.gauss() * sv * 0.8;
    const ey = vy + dy + rng.gauss() * sv * 0.8;
    const white = 0.02 + 0.06 * env;
    const px = p.x + bx + mx + wx + rng.gauss() * white;
    const py = p.y + by + my + wy + rng.gauss() * white;

    while (g < sorted.length && sorted[g].toMs <= tMs) g++;
    const gap = g < sorted.length && sorted[g].fromMs <= tMs ? sorted[g] : null;
    if (gap?.kind === "link") continue;
    const hAcc = (0.95 + 0.14 * q) * (1 + 9.5 * env * env) + 0.1 * Math.abs(q);
    if (gap && last) {
      // Ohne Fix wiederholt der Empfänger die letzte Lage und meldet große Unsicherheit.
      const lost = (tMs - gap.fromMs) / 1000;
      out.push({
        ...last,
        tMs,
        hAccM: Math.round((15 + 12 * lost) * 1000) / 1000,
        sAccMs: 5,
        numSv: rng.int(0, 3),
        fixType: 0,
      });
      continue;
    }
    const geo = proj.toGeo(px, py);
    const s: GpsSample = {
      tMs,
      // Auflösung des NAV-PVT-Frames: 1e-7°, mm, mm/s, 1e-5°
      lat: Math.round(geo.lat * 1e7) / 1e7,
      lon: Math.round(geo.lon * 1e7) / 1e7,
      speedMs: Math.round(Math.hypot(ex, ey) * 1000) / 1000,
      headingDeg: Math.round(toCompass(Math.atan2(ey, ex)) * 1e5) / 1e5,
      heightM: Math.round((p.z + bz + rng.gauss() * 0.05) * 1000) / 1000,
      hAccM: Math.round(Math.max(0.45, hAcc) * 1000) / 1000,
      sAccMs: Math.round((0.1 + 0.5 * env + 0.01 * Math.abs(q)) * 1000) / 1000,
      numSv: Math.max(5, Math.round(28 - 19 * env + q * 1.5)),
      fixType: 3,
      timeValid: true,
    };
    out.push(s);
    last = s;
  }
  return out;
}

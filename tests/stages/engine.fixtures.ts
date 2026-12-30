// Kleine Kunst-Strecken für die Engine-Tests – bewusst unabhängig vom Simulator.
import { toLocal, vecHeadingDeg } from "../../src/lib/stages/geo";
import type {
  Course,
  EngineConfig,
  Gate,
  GpsSample,
  Rally,
  RallyStage,
} from "../../src/lib/stages/types";

export const ORIGIN = { lat: 51.4321, lon: 6.8765 };
const F = toLocal(ORIGIN.lat, ORIGIN.lon);
export const T0 = Date.UTC(2026, 5, 13, 8, 0, 0);
export const NOSE = 2;

export function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const n = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
  return { u, n };
}

type Seg = number | [radius: number, angleDeg: number]; // Gerade in m | Kurve (+ = rechts)

/** Weg in 1-m-Schritten. */
export class Road {
  x: number[] = [];
  y: number[] = [];
  h: number[] = [];
  /** Zulässiges Kurventempo je Meter bei 1 m/s² Querbeschleunigung. */
  k: number[] = [];

  constructor(x: number, y: number, h: number) {
    this.add(x, y, h, 0);
  }
  private add(x: number, y: number, h: number, k: number) {
    this.x.push(x);
    this.y.push(y);
    this.h.push(h);
    this.k.push(k);
  }
  get len() {
    return this.x.length - 1;
  }
  go(...segs: Seg[]): this {
    for (const s of segs) {
      const L = Math.round(typeof s === "number" ? s : (s[0] * Math.abs(s[1]) * Math.PI) / 180);
      const dh = typeof s === "number" ? 0 : s[1] / L;
      for (let i = 0; i < L; i++) {
        const n = this.len;
        const h = this.h[n] + dh;
        const m = ((this.h[n] + h) / 2) * (Math.PI / 180);
        this.add(
          this.x[n] + Math.sin(m),
          this.y[n] + Math.cos(m),
          h,
          (Math.abs(dh) * Math.PI) / 180,
        );
      }
    }
    return this;
  }
  at(s: number) {
    const i = Math.max(0, Math.min(this.len - 1, Math.floor(s)));
    const f = s - i;
    return {
      x: this.x[i] + (this.x[i + 1] - this.x[i]) * f,
      y: this.y[i] + (this.y[i + 1] - this.y[i]) * f,
      h: this.h[i] + (this.h[i + 1] - this.h[i]) * f,
    };
  }
  part(from: number, to: number): Road {
    const r = new Road(0, 0, 0);
    const c = <T>(a: T[]) => a.slice(from, to + 1);
    r.x = c(this.x);
    r.y = c(this.y);
    r.h = c(this.h);
    r.k = c(this.k);
    return r;
  }
  reversed(): Road {
    const r = this.part(0, this.len);
    r.x.reverse();
    r.y.reverse();
    r.h = r.h.reverse().map((h) => h + 180);
    r.k.reverse();
    return r;
  }
  gate(s: number, o: { offX?: number; offY?: number; heading?: boolean } = {}): Gate {
    const p = this.at(s);
    const g = F.inverse(p.x + (o.offX ?? 0), p.y + (o.offY ?? 0));
    return {
      lat: g.lat,
      lon: g.lon,
      headingDeg: o.heading ? ((p.h % 360) + 360) % 360 : null,
      halfWidthM: 25,
      source: "document",
    };
  }
}

/** Kurvige WP, ca. 5,3 km, mit Kehre (Fahrbahnen 12 m auseinander). */
export function twisty(x = 0, y = 0, h = 30): Road {
  return new Road(x, y, h).go(
    300,
    [60, 70],
    200,
    [40, -90],
    350,
    [6, 180],
    330,
    [50, -120],
    500,
    [80, 60],
    250,
    [30, -80],
    400,
    [100, 50],
    700,
    [45, -60],
    300,
    [60, 60],
    600,
    [200, 30],
    700,
  );
}

export interface DriveOpts {
  vmax?: number;
  acc?: number;
  dec?: number;
  lat?: number;
  /** Aufbau der Beschleunigung in s (Kupplung). */
  ramp?: number;
  /** Ausrollen bis zu diesem Tempo statt anhalten. */
  vEnd?: number;
}

export interface NoiseOpts {
  hz?: number;
  drift?: number;
  white?: number;
  speed?: number;
  stillSpeed?: number;
  hAcc?: number;
}

/** Tagesablauf Stück für Stück; merkt sich die wahren Zeiten. */
export class Day {
  t: number;
  samples: GpsSample[] = [];
  private r;
  private bx = 0;
  private by = 0;
  private v = 0;
  private road: Road | null = null;
  private s = 0;
  private o: Required<NoiseOpts>;

  constructor(seed: number, start = T0, o: NoiseOpts = {}) {
    this.t = start;
    this.r = rng(seed);
    this.o = { hz: 25, drift: 1, white: 0.03, speed: 0.06, stillSpeed: 0.12, hAcc: 1.2, ...o };
    this.bx = this.r.n() * this.o.drift;
    this.by = this.r.n() * this.o.drift;
  }

  private emit(p: { x: number; y: number; h: number }, v: number) {
    const { o, r } = this;
    // Gauß-Markov-Drift, Zeitkonstante 40 s
    const dt = 1 / o.hz;
    const q = o.drift * Math.sqrt((2 * dt) / 40);
    this.bx += -this.bx * (dt / 40) + q * r.n();
    this.by += -this.by * (dt / 40) + q * r.n();
    const g = F.inverse(p.x + this.bx + o.white * r.n(), p.y + this.by + o.white * r.n());
    const moving = v > 0.3;
    const h = moving ? p.h + (0.4 + 2 / v) * r.n() : r.u() * 360;
    this.samples.push({
      tMs: this.t,
      lat: g.lat,
      lon: g.lon,
      speedMs: Math.abs(v + (moving ? o.speed : o.stillSpeed) * r.n()),
      headingDeg: ((h % 360) + 360) % 360,
      heightM: 100,
      hAccM: o.hAcc,
      sAccMs: 0.1,
      numSv: 22,
      fixType: 3,
      timeValid: true,
    });
  }

  place(road: Road, s: number): this {
    this.road = road;
    this.s = s;
    return this;
  }

  /** Stehen bis zum Zeitpunkt (ms) bzw. für eine Dauer. */
  until(tMs: number): this {
    const p = (this.road as Road).at(this.s);
    const step = 1000 / this.o.hz;
    while (this.t < tMs) {
      this.emit(p, 0);
      this.t += step;
    }
    return this;
  }
  wait(sec: number): this {
    return this.until(this.t + sec * 1000);
  }

  /**
   * Fährt auf der aktuellen Straße bis s1. launchAt = exakter Zeitpunkt des
   * Losrollens (auch zwischen zwei Abtastungen). Liefert die Zeiten, zu denen
   * die Fahrzeugfront die Marken passiert.
   */
  drive(s1: number, d: DriveOpts = {}, marks: number[] = [], launchAt?: number) {
    const road = this.road as Road;
    const o = { vmax: 38, acc: 5, dec: 8, lat: 9, ramp: 0.08, vEnd: 0, ...d };
    const n = Math.ceil(s1 - this.s) + 2;
    const base = this.s;
    const lim = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) {
      const k = road.k[Math.min(road.len, Math.floor(base) + i)] || 0;
      lim[i] = Math.min(o.vmax, k > 0 ? Math.sqrt(o.lat / k) : o.vmax);
    }
    const iEnd = Math.min(n, Math.round(s1 - base));
    for (let i = iEnd; i <= n; i++) lim[i] = o.vEnd;
    for (let i = n - 1; i >= 0; i--)
      lim[i] = Math.min(lim[i], Math.sqrt(lim[i + 1] ** 2 + 2 * o.dec));
    const step = 1000 / this.o.hz;
    const sub = 1;
    let tt = launchAt ?? this.t;
    if (launchAt !== undefined) this.until(launchAt);
    let v = this.v;
    let s = this.s;
    const t0 = tt;
    const hit: number[] = marks.map(() => NaN);
    let next = this.t;
    for (;;) {
      if (tt >= next - 1e-6) {
        this.t = next;
        this.emit(road.at(s), v);
        next += step;
      }
      const g = Math.min(n - 1, Math.max(0, s - base));
      const gi = Math.floor(g);
      const target = Math.max(
        0.25,
        Math.sqrt(lim[gi] ** 2 + (lim[gi + 1] ** 2 - lim[gi] ** 2) * (g - gi)),
      );
      const a = o.acc * Math.min(1, (tt - t0) / 1000 / o.ramp || 0.001) * (1 - (v / 70) ** 2);
      const vNew = Math.min(target, v + a * (sub / 1000));
      const ds = ((v + vNew) / 2) * (sub / 1000);
      marks.forEach((m, i) => {
        const rest = m - NOSE - s;
        if (Number.isNaN(hit[i]) && rest >= 0 && ds >= rest && ds > 0)
          hit[i] = tt + (sub * rest) / ds;
      });
      s += ds;
      v = vNew;
      tt += sub;
      if (s >= s1 - 0.02) break;
    }
    this.s = Math.min(s, s1);
    this.v = o.vEnd > 0 ? v : 0;
    this.t = next;
    return { launch: t0, hit, end: tt };
  }
  get pos() {
    return this.s;
  }
  /** Straße gegen eine anschließende tauschen (lückenlos). */
  onto(road: Road, s = 0): this {
    this.road = road;
    this.s = s;
    return this;
  }
  /** Ortswechsel ohne Aufzeichnung (Liaison, 15 min o. ä.). */
  jump(min: number): this {
    this.t = Math.ceil((this.t + min * 60000) / 40) * 40;
    this.v = 0;
    return this;
  }
}

export function gapped(s: GpsSample[], from: number, to: number): GpsSample[] {
  return s.filter((p) => p.tMs <= from || p.tMs >= to);
}

export function course(id: string, start: Gate, finish: Gate, o: Partial<Course> = {}): Course {
  return {
    id,
    name: id,
    kind: "sprint",
    start,
    finish,
    splits: [],
    lengthM: null,
    laps: null,
    reference: null,
    createdAt: 0,
    updatedAt: 0,
    ...o,
  };
}

export function stage(
  id: string,
  courseId: string,
  plannedStartMs: number | null = null,
  o: Partial<RallyStage> = {},
): RallyStage {
  return { id, number: id, courseId, plannedStartMs, startRule: "fullMinute", ...o };
}

export function config(
  courses: Course[],
  stages: RallyStage[],
  o: Partial<Rally> = {},
): EngineConfig {
  return {
    rally: {
      id: "r",
      name: "Test",
      dateStart: "2026-06-13",
      dateEnd: "2026-06-13",
      vehicleName: "",
      antennaToNoseM: NOSE,
      stages,
      createdAt: 0,
      updatedAt: 0,
      ...o,
    },
    courses,
    source: "sim",
  };
}

export { vecHeadingDeg };

// Ablauf eines Rallyetags: Service → Verbindungsetappe → Zeitkontrolle → Schlange →
// Startlinie → WP → Stoppkontrolle → … Zuerst entsteht der gesamte Fahrweg mit allen Halten,
// dann rechnet das Fahrzeugmodell die Zeiten, danach misst der simulierte Empfänger.
import type { Rng } from "./rng";
import {
  curvature,
  liaisonRoad,
  connect,
  poseAt,
  slice,
  smoothSeries,
  type Line,
  type Pose,
} from "./road";
import {
  driveLeg,
  LIAISON,
  noseCrossing,
  RUN_OUT,
  STAGE_DRY,
  STAGE_WET,
  type DriveMode,
  type Launch,
  type Motion,
  type Path,
} from "./vehicle";
import { PRE, type WorldCourse } from "./world";

const MIN = 60;
const MODES: DriveMode[] = [LIAISON, STAGE_DRY, STAGE_WET, RUN_OUT];
const M_LIAISON = 0;
const M_DRY = 1;
const M_WET = 2;
const M_OUT = 3;

/** Störung auf der WP; atM = Meter nach der Startlinie. */
export type Incident =
  | { type: "mistake"; atM: number; factor: number }
  | { type: "spin"; atM: number; standS: number }
  | { type: "red-flag"; atM: number; speedMs: number }
  | { type: "dnf"; atM: number; standS: number };

export interface StartPlan {
  /** Losrollen relativ zur vollen Minute in s (negativ = Frühstart). */
  reactionS?: number;
  /** Mindeststandzeit an der Linie in s, bevor die nächste volle Minute gilt. */
  minStandS?: number;
  /** Genaue Standzeit vor der vollen Minute in s (kurz vor knapp vorgefahren). */
  exactStandS?: number;
  /** Abwürgen: rollt so weit und steht dann so lange. */
  stall?: { rollM: number; standS: number };
  /** Langsam anrollen, bevor voller Vortrieb kommt. */
  creepS?: number;
  /** Zahl der Halte in der Schlange. */
  queue?: number;
  queueStandS?: [number, number];
}

export interface StagePlan {
  course: WorldCourse;
  stageId: string;
  number: string;
  /** Fahrertempo, 1 = am Limit des Modells. */
  pace: number;
  wet?: boolean;
  incidents?: Incident[];
  start?: StartPlan;
}

interface Stop {
  s: () => number;
  /** Abfahrtszeit aus Ankunftszeit. */
  leave: (arrive: number) => number;
  launch: Launch;
  onArrive?: string;
  onLeave?: string;
  arrived?: number;
  left?: number;
}

export interface RawRun {
  plan: StagePlan;
  startStop: Stop;
  relaunchStop: Stop | null;
  dnfStop: Stop | null;
  finishIndex: number;
  /** Volle Minute, auf die gestartet wurde (s ab Tagesbeginn). */
  minute: number;
}

export interface RawPass {
  course: WorldCourse;
  startIndex: number;
  finishIndex: number;
  standing: boolean;
}

export interface BuiltRun {
  plan: StagePlan;
  officialS: number;
  launchS: number;
  relaunchS: number | null;
  finishS: number | null;
  abortS: number | null;
}

export interface BuiltDay {
  path: Path;
  motion: Motion;
  shade: Float32Array;
  runs: BuiltRun[];
  passes: Array<{ course: WorldCourse; standing: boolean; startS: number; finishS: number }>;
  events: Array<{ s: number; label: string }>;
  endS: number;
}

export class DayBuilder {
  private x: number[] = [];
  private y: number[] = [];
  private mode: number[] = [];
  private pace: number[] = [];
  private cap: number[] = [];
  private shade: number[] = [];
  private stops: Stop[] = [];
  private runs: RawRun[] = [];
  private passes: RawPass[] = [];
  private marks: Array<{ index: number; label: string }> = [];
  private S: Float64Array | null = null;
  private gates: Pose[] = [];

  constructor(
    private rng: Rng,
    private noseM: number,
    /** Alle Straßen dieses Tages; in der Nähe ihrer Linien wird auf der Verbindung nie gehalten. */
    courses: WorldCourse[],
    start: Pose,
  ) {
    this.gates = courses.flatMap((c) => [c.start, c.finish]);
    const straight: Line = {
      x: Array.from({ length: 40 }, (_, i) => start.x + i * Math.cos(start.h)),
      y: Array.from({ length: 40 }, (_, i) => start.y + i * Math.sin(start.h)),
    };
    this.append(straight, () => ({ mode: M_LIAISON, cap: 8 }));
  }

  private append(
    l: Line,
    at: (i: number) => { mode: number; cap?: number; pace?: number; shade?: number },
  ): number {
    const n = this.x.length;
    const skip = n > 0 && Math.hypot(l.x[0] - this.x[n - 1], l.y[0] - this.y[n - 1]) < 0.3 ? 1 : 0;
    for (let i = skip; i < l.x.length; i++) {
      const a = at(i);
      this.x.push(l.x[i]);
      this.y.push(l.y[i]);
      this.mode.push(a.mode);
      this.cap.push(a.cap ?? 99);
      this.pace.push(a.pace ?? 1);
      this.shade.push(a.shade ?? 0);
    }
    return n - skip; // Offset: globaler Index von l[0]
  }

  private stopAt(index: number, frac: number, stop: Omit<Stop, "s">): Stop {
    const full: Stop = { ...stop, s: () => (this.S as Float64Array)[index] + frac };
    this.stops.push(full);
    return full;
  }

  /** Bisherige Durchfahrten ohne Wertung (Wendemanöver zählen nicht). */
  get passCount(): number {
    return this.passes.length;
  }

  private get pose(): Pose {
    const n = this.x.length;
    return poseAt({ x: this.x.slice(n - 3), y: this.y.slice(n - 3) }, 2);
  }

  private calm(): Launch {
    return { rampS: 0.4, accel: this.rng.range(1.2, 1.9) };
  }

  /** Halt am aktuellen Wegende (Service, Regrouping, Streckensperrung). */
  pause(label: string, seconds: number, leaveLabel?: string) {
    const p = this.pose;
    const l: Line = {
      x: Array.from({ length: 30 }, (_, i) => p.x + i * Math.cos(p.h)),
      y: Array.from({ length: 30 }, (_, i) => p.y + i * Math.sin(p.h)),
    };
    const at = this.append(l, () => ({ mode: M_LIAISON, cap: 6 }));
    this.stopAt(at + 22, this.rng.range(0, 0.9), {
      leave: (t) => t + seconds,
      launch: this.calm(),
      onArrive: label,
      onLeave: leaveLabel,
    });
  }

  /** Verbindungsetappe bis zu einer Lage, mit wechselndem Tempo und Ampeln. */
  liaison(to: Pose, lights = 1, vMax = 21) {
    const r = this.rng;
    const from = this.pose;
    const l = liaisonRoad(r, from, to);
    const limits: number[] = [];
    while (limits.length < l.x.length) {
      const v = r.pick([13.6, vMax * 0.8, vMax, vMax]) * r.range(0.93, 1.05);
      for (let i = r.int(250, 900); i > 0; i--) limits.push(v);
    }
    const at = this.append(l, (i) => ({ mode: M_LIAISON, cap: limits[i] }));
    if (l.x.length > 400) this.marks.push({ index: at + 5, label: "Verbindungsetappe" });
    // Ampeln nur weit weg von allen Linien
    const spots: number[] = [];
    for (let k = 0; k < 60 && spots.length < lights; k++) {
      const i = r.int(100, Math.max(101, l.x.length - 150));
      if (i >= l.x.length - 60) continue;
      if (spots.some((o) => Math.abs(o - i) < 200)) continue;
      if (this.gates.some((g) => Math.hypot(g.x - l.x[i], g.y - l.y[i]) < 150)) continue;
      spots.push(i);
    }
    for (const i of spots.sort((a, b) => a - b)) {
      const wait = r.range(8, 45);
      this.stopAt(at + i, 0, { leave: (t) => t + wait, launch: this.calm(), onArrive: "Ampel" });
    }
  }

  /** Fahrspur: innen durch die Kurven, dazu die kleinen Unterschiede jedes Durchgangs. */
  private racingLine(c: WorldCourse, r: Rng, to: number): Line {
    const k = curvature(c.line);
    const near = smoothSeries(k, 14);
    const wide = smoothSeries(k, 40);
    const raw: number[] = [];
    let w = 0;
    for (let i = 0; i < k.length; i++) {
      w = w * 0.98 + r.gauss() * 0.2;
      raw.push(w);
    }
    const drift = smoothSeries(raw, 18);
    const x: number[] = [];
    const y: number[] = [];
    const a = c.iStart;
    const b = c.iFinish;
    for (let i = 0; i <= to; i++) {
      const fade = Math.max(0, Math.min(1, (i - a - 5) / 70, (b + 120 - i) / 70));
      const f = fade * fade * (3 - 2 * fade);
      const n = f * (1.35 * Math.tanh(70 * (near[i] - 0.6 * wide[i])) + 0.35 * drift[i]);
      const p = poseAt(c.line, i);
      x.push(p.x - n * Math.sin(p.h));
      y.push(p.y + n * Math.cos(p.h));
    }
    return { x, y };
  }

  private shadeOf(c: WorldCourse): Float32Array {
    const s = new Float32Array(c.line.x.length);
    for (const z of c.shade)
      for (let i = z.from; i < z.to && i < s.length; i++) s[i] = Math.max(s[i], z.level);
    return s;
  }

  /** Eine WP mit allem Drum und Dran. */
  stage(p: StagePlan) {
    const c = p.course;
    const r = this.rng.fork(`run-${p.stageId}`);
    const begin = Math.max(0, c.iStart - PRE);
    const stopM = r.int(150, Math.min(285, c.line.x.length - 1 - c.iFinish - 20));
    const last = Math.min(c.line.x.length - 1, c.iFinish + stopM + 60);
    const line = this.racingLine(c, r, last);
    const shade = this.shadeOf(c);
    const slip = p.wet ? M_WET : M_DRY;

    // Tempo: Grundniveau plus langsam schwankende Tagesform entlang der Strecke
    const form: number[] = [];
    let w = 0;
    for (let i = 0; i <= last; i++) {
      w = w * 0.985 + r.gauss() * 0.0055;
      form.push(p.pace * (1 + w));
    }
    const cap = new Array<number>(last + 1).fill(99);
    const mode = (i: number) =>
      i < c.iStart - 12
        ? M_LIAISON
        : i < c.iFinish + 8
          ? slip
          : i < c.iFinish + stopM + 1
            ? M_OUT
            : M_LIAISON;
    // Kleine Unsauberkeiten je Durchgang: Kurve mit weniger Tempo als möglich
    for (let i = c.iStart + 80; i < c.iFinish - 60; i += 90)
      if (r.chance(0.1)) {
        const f = r.range(0.82, 0.95);
        for (let j = i; j < i + 45; j++) form[j] *= f;
      }
    let slowFrom = Infinity;
    let slowMs = 99;
    const holds: Array<{ index: number; stand: number; kind: "spin" | "dnf" }> = [];
    for (const e of p.incidents ?? []) {
      const i = c.iStart + Math.round(e.atM);
      if (e.type === "mistake") {
        for (let j = i; j < i + 60; j++) form[j] *= e.factor;
        for (let j = i + 20; j < i + 40; j++) cap[j] = Math.min(cap[j], 26 * e.factor);
        this.marks.push({
          index: this.x.length + i - begin,
          label: `Fahrfehler ${p.number}, km ${(e.atM / 1000).toFixed(1).replace(".", ",")}`,
        });
      } else if (e.type === "red-flag") {
        slowFrom = i;
        slowMs = e.speedMs;
      } else {
        holds.push({ index: i, stand: e.standS, kind: e.type });
        if (e.type === "dnf") {
          slowFrom = i;
          slowMs = 8;
        }
      }
    }
    const off =
      this.append(slice(line, begin, last + 1), (k) => {
        const i = k + begin;
        const towed = i >= slowFrom && i < c.iFinish + stopM;
        return {
          mode: towed ? M_LIAISON : mode(i),
          cap: Math.min(cap[i], towed ? slowMs : 99, i < c.iStart - 12 ? 12 : 99),
          pace: form[i],
          shade: shade[i],
        };
      }) - begin;
    if (Number.isFinite(slowFrom) && !holds.some((h) => h.kind === "dnf"))
      this.marks.push({ index: off + slowFrom, label: `Rote Flagge ${p.number}` });

    // Zeitkontrolle und Schlange. Der Halt an der Linie: Front 0,1–0,6 m davor.
    const st = p.start ?? {};
    const lineStop = c.iStart - Math.ceil(this.noseM) - 1;
    const lineFrac = Math.ceil(this.noseM) + 1 - this.noseM - r.range(0.1, 0.6);
    const tcWait = r.range(30, 80);
    this.stopAt(off + c.iStart - r.int(150, 210), 0, {
      leave: (t) => t + tcWait,
      launch: this.calm(),
      onArrive: `Zeitkontrolle ${p.number}`,
    });
    const steps = st.queue ?? r.int(1, 4);
    const [qa, qb] = st.queueStandS ?? [12, 55];
    // Halte rückwärts von der Linie aus verteilt, 8–24 m Abstand wie Autos in der Schlange
    const queue: number[] = [];
    let d = r.range(7.5, 11);
    for (let i = 0; i < steps && d < 115; i++) {
      queue.push(d);
      d += steps > 5 ? r.range(5.5, 8) : r.range(8, 24);
    }
    for (const q of queue.reverse()) {
      const wait = r.range(qa, qb);
      this.stopAt(off + lineStop - Math.round(q), 0, {
        leave: (t) => t + wait,
        launch: { rampS: 0.4, accel: r.range(0.7, 1.4) },
        onArrive: "Vorrücken in der Schlange",
      });
    }

    const run: RawRun = {
      plan: p,
      startStop: null as unknown as Stop,
      relaunchStop: null,
      dnfStop: null,
      finishIndex: off + c.iFinish,
      minute: 0,
    };
    const reaction = st.reactionS ?? r.range(0.2, 0.9);
    const minStand = st.minStandS ?? r.range(12, 25);
    const drive: Launch = {
      rampS: r.range(0.06, 0.16),
      accel: (p.wet ? 3.3 : 5.0) * r.range(0.9, 1.08),
      creepS: st.creepS,
      creepAccel: 0.35,
    };
    if (st.exactStandS !== undefined) {
      // Letzten Schlangenhalt so verlängern, dass genau diese Standzeit übrig bleibt
      const prev = this.stops[this.stops.length - 1];
      const stand = st.exactStandS;
      const move = legSeconds(prev, () => run.startStop.s());
      prev.leave = (t) => {
        const travel = move();
        const m = Math.ceil((t + 5 + travel + stand) / MIN) * MIN;
        return m - stand - travel;
      };
    }
    run.startStop = this.stopAt(off + lineStop, lineFrac, {
      leave: (t) => {
        const need = st.exactStandS !== undefined ? st.exactStandS - 0.5 : minStand;
        run.minute = Math.ceil((t + need) / MIN) * MIN;
        return run.minute + reaction;
      },
      launch: st.stall ? { rampS: 0.1, accel: 3.2 } : drive,
      onArrive: `An der Startlinie ${p.number}`,
      onLeave: `Start ${p.number}`,
    });
    if (st.stall) {
      const { rollM, standS } = st.stall;
      run.relaunchStop = this.stopAt(off + lineStop + Math.round(rollM), 0.4, {
        leave: (t) => t + standS,
        launch: drive,
        onArrive: `Abgewürgt ${p.number}`,
        onLeave: `Zweiter Anlauf ${p.number}`,
      });
    }
    for (const h of holds.sort((a, b) => a.index - b.index)) {
      const stop = this.stopAt(off + h.index, 0, {
        leave: (t) => t + h.stand,
        launch: h.kind === "dnf" ? this.calm() : { rampS: 0.3, accel: 3 },
        onArrive: h.kind === "dnf" ? `Ausfall auf ${p.number}` : `Dreher ${p.number}`,
        onLeave: h.kind === "dnf" ? "Abgeschleppt" : undefined,
      });
      if (h.kind === "dnf") run.dnfStop = stop;
    }
    const stand = r.range(20, 60);
    this.stopAt(off + c.iFinish + stopM, 0, {
      leave: (t) => t + stand,
      launch: this.calm(),
      onArrive: `Stoppkontrolle ${p.number}`,
    });
    this.runs.push(run);
  }

  /** Durchfahrt ohne Wertung: Besichtigung oder neutralisierte WP im Konvoi. */
  pass(
    c: WorldCourse,
    vMs: number,
    opt: { stopAtStartS?: number; stopsOnStage?: number; label: string; uTurnAtM?: number },
  ) {
    const r = this.rng;
    const begin = Math.max(0, c.iStart - 120);
    const end =
      opt.uTurnAtM !== undefined
        ? c.iStart + Math.round(opt.uTurnAtM)
        : Math.min(c.line.x.length - 1, c.iFinish + 200);
    const shade = this.shadeOf(c);
    const caps: number[] = [];
    while (caps.length <= end) {
      const v = vMs * r.range(0.6, 1.1);
      for (let i = r.int(80, 400); i > 0; i--) caps.push(v);
    }
    const off =
      this.append(slice(c.line, begin, end + 1), (k) => ({
        mode: M_LIAISON,
        cap: caps[k + begin],
        shade: shade[k + begin],
      })) - begin;
    this.marks.push({ index: off + c.iStart, label: opt.label });
    if (opt.stopAtStartS !== undefined) {
      const stand = opt.stopAtStartS;
      this.stopAt(off + c.iStart - 4, 0, {
        // Tripmaster nullen: Abfahrt mitten in der Minute
        leave: (t) => {
          const u = t + stand;
          return u % MIN < 20 || u % MIN > 50 ? u + 25 : u;
        },
        launch: this.calm(),
        onArrive: "Halt an der Startlinie (Tripmaster nullen)",
      });
    }
    const n = opt.stopsOnStage ?? 0;
    for (let i = 1; i <= n; i++) {
      const at =
        c.iStart +
        Math.round(((i - 0.5 + r.range(-0.2, 0.2)) / n) * (Math.min(end, c.iFinish) - c.iStart));
      const wait = r.range(10, 35);
      this.stopAt(off + at, 0, {
        leave: (t) => t + wait,
        launch: this.calm(),
        onArrive: "Notiz im Aufschrieb",
      });
    }
    if (opt.uTurnAtM === undefined)
      this.passes.push({
        course: c,
        startIndex: off + c.iStart,
        finishIndex: off + c.iFinish,
        standing: opt.stopAtStartS !== undefined,
      });
    else {
      // Wenden und in Gegenrichtung über die Startlinie zurück
      const rear = slice(c.line, begin, end + 1);
      rear.x.reverse();
      rear.y.reverse();
      const turn = connect(this.pose, poseAt(rear, 25), 7);
      this.append(turn, () => ({ mode: M_LIAISON, cap: 5 }));
      this.append(slice(rear, 25, rear.x.length), () => ({ mode: M_LIAISON, cap: vMs }));
    }
  }

  /** Lage, an der die Straße einer WP für dieses Auto beginnt. */
  static entry(c: WorldCourse, before = PRE): Pose {
    return poseAt(c.line, Math.max(0, c.iStart - before));
  }

  build(terrain: (x: number, y: number) => number): BuiltDay {
    const n = this.x.length;
    const line: Line = { x: this.x, y: this.y };
    const S = new Float64Array(n);
    const h = new Float64Array(n);
    const z = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (i) S[i] = S[i - 1] + Math.hypot(this.x[i] - this.x[i - 1], this.y[i] - this.y[i - 1]);
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      h[i] = Math.atan2(this.y[b] - this.y[a], this.x[b] - this.x[a]);
      z[i] = terrain(this.x[i], this.y[i]);
    }
    this.S = S;
    const path: Path = {
      x: Float64Array.from(this.x),
      y: Float64Array.from(this.y),
      z,
      h,
      k: Float64Array.from(curvature(line)),
      S,
    };
    const limits = {
      modes: MODES,
      mode: Uint8Array.from(this.mode),
      pace: Float64Array.from(this.pace),
      cap: Float64Array.from(this.cap),
    };

    const m: Motion = { t: [], s: [], v: [] };
    const events: BuiltDay["events"] = [];
    const stops = this.stops;
    let t = 0;
    stops.forEach((stop, i) => {
      stop.arrived = t;
      if (stop.onArrive) events.push({ s: t, label: stop.onArrive });
      m.t.push(t);
      m.s.push(stop.s());
      m.v.push(0);
      t = stop.leave(t);
      stop.left = t;
      if (stop.onLeave) events.push({ s: t, label: stop.onLeave });
      if (i + 1 < stops.length)
        t = driveLeg(path, limits, stop.s(), stops[i + 1].s(), t, stop.launch, m);
    });
    m.t.push(t);
    m.s.push(stops[stops.length - 1].s());
    m.v.push(0);

    const passageS = (index: number) => {
      const s = S[index];
      let lo = 0;
      let hi = m.s.length - 1;
      while (lo < hi) {
        const k = (lo + hi) >> 1;
        if (m.s[k] < s) lo = k + 1;
        else hi = k;
      }
      return m.t[lo];
    };
    const runs = this.runs.map((r): BuiltRun => {
      const finishS = r.dnfStop
        ? null
        : noseCrossing(path, m, r.plan.course.finish, this.noseM, S[r.finishIndex]);
      if (finishS !== null) events.push({ s: finishS, label: `Ziel ${r.plan.number}` });
      return {
        plan: r.plan,
        officialS: r.minute,
        launchS: r.startStop.left as number,
        relaunchS: r.relaunchStop?.left ?? null,
        finishS,
        abortS: r.dnfStop?.arrived ?? null,
      };
    });
    for (const k of this.marks) events.push({ s: passageS(k.index), label: k.label });
    events.sort((a, b) => a.s - b.s);
    return {
      path,
      motion: m,
      shade: Float32Array.from(this.shade),
      runs,
      passes: this.passes.map((p) => ({
        course: p.course,
        standing: p.standing,
        startS: passageS(p.startIndex),
        finishS: passageS(p.finishIndex),
      })),
      events,
      endS: t,
    };
  }
}

/** Fahrzeit eines kurzen Vorrück-Satzes, passend zur Formel in driveLeg. */
function legSeconds(from: Stop, to: () => number): () => number {
  return () => {
    const L = to() - from.s();
    const a = from.launch.accel;
    const b = Math.max(1.2, a * 0.9);
    const v = Math.min(1.6 + a * 0.5, Math.sqrt((2 * L * a * b) / (a + b)));
    return v / a + v / b + Math.max(0, (L - (v * v) / (2 * a) - (v * v) / (2 * b)) / v);
  };
}

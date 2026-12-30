// ---------------------------------------------------------------------------
// Rallyetag-Simulator: erzeugt einen ganzen Tag 25-Hz-GPS samt exakter Wahrheit.
// Unabhängig von der Engine, ohne DOM, deterministisch je Seed. Alle Orte, Namen
// und Strecken sind erfunden.
// ---------------------------------------------------------------------------
import type { RallyStage } from "../types";
import { DayBuilder, type Incident, type StagePlan, type StartPlan } from "./day";
import { createProjection, measure, type FixGap } from "./gnss";
import { createTerrain, toCompass, type Pose } from "./road";
import { createRng, type Rng } from "./rng";
import type {
  ScenarioId,
  ScenarioInfo,
  SimDay,
  SimOptions,
  SimPass,
  SimTruth,
  TrueState,
} from "./types";
import { G, indexAt, knotAt, motionAt, placeAt } from "./vehicle";
import {
  coursesFromDocument,
  coursesSurveyed,
  createWorld,
  moveStart,
  type CourseKey,
  type WorldCourse,
} from "./world";

export type * from "./types";
export type { FixGap } from "./gnss";
export { chunkBytes, encodeFrame, encodePvtFrame, toUbxStream } from "./ubxStream";

export const SCENARIOS: ScenarioInfo[] = [
  {
    id: "standard",
    title: "Normaler Rallyetag",
    description:
      "Zwei Schleifen mit drei Prüfungen, darunter ein Rundkurs mit drei Runden; WP 4–6 wiederholen WP 1–3.",
  },
  {
    id: "naechstes-jahr",
    title: "Ein Jahr später",
    description:
      "Dieselben Strecken im Folgejahr mit anderem Tempo, einer nassen Prüfung und einer um 40 m verlegten Startlinie.",
  },
  {
    id: "rundkurs",
    title: "Schwierige Rundkurse",
    description:
      "Start- und Ziellinie liegen auf der Runde und werden mehrfach überfahren, einmal auch dicht daneben in Gegenrichtung.",
  },
  {
    id: "gemeinsamer-start",
    title: "Gemeinsamer Start",
    description:
      "Zwei Prüfungen beginnen an derselben Linie und trennen sich später, eine dritte fährt dieselbe Straße in Gegenrichtung.",
  },
  {
    id: "startprobleme",
    title: "Probleme am Start",
    description:
      "Abgewürgt hinter der Linie, Frühstart, lange Schlange, langsames Anrollen, später Start und Vorfahren im letzten Moment.",
  },
  {
    id: "gps-schlecht",
    title: "Schlechter GPS-Empfang",
    description:
      "Dichter Wald mit bis zu 10 m Ungenauigkeit und Aussetzern, auch genau an der Ziellinie und beim Losfahren.",
  },
  {
    id: "bluetooth-abriss",
    title: "Bluetooth-Abrisse",
    description:
      "Die Verbindung zum GPS-Modul fehlt mehrfach für 3 bis 40 Sekunden, mitten auf der WP und über die Ziellinie hinweg.",
  },
  {
    id: "ausfall",
    title: "Rote Flagge, Absage und Ausfall",
    description:
      "Eine Prüfung wird neutralisiert, eine abgesagt, der Zeitplan rutscht um 70 Minuten und der Tag endet mit einem Ausfall.",
  },
  {
    id: "besichtigung",
    title: "Besichtigung und Rallye am selben Tag",
    description:
      "Vormittags langsame Besichtigung mit Halten und Wenden auf der Strecke, nachmittags vier gewertete Prüfungen.",
  },
];

/** Fester Ort in ländlicher Gegend; die Straßen dort sind erfunden. */
const ORIGIN = { lat: 49.93, lon: 7.27 };
const WORLD_SEED = 20260912;
const SERVICE: Pose = { x: 0, y: 0, h: 0.3 };

interface Script {
  keys: CourseKey[];
  /** Strecken verändern, z. B. verlegter Start. */
  adapt?: (key: CourseKey, c: WorldCourse) => WorldCourse;
  drive: (k: Kit) => void;
  delays?: (index: number, base: number) => number;
  gaps?: (truth: SimTruth[], r: Rng) => FixGap[];
  badGnss?: string[];
}

interface Kit {
  r: Rng;
  b: DayBuilder;
  c: (key: CourseKey) => WorldCourse;
  /** Verbindungsetappe zur nächsten WP und die WP selbst. */
  wp: (
    key: CourseKey,
    opt?: Partial<Omit<StagePlan, "stageId" | "number">> & { lights?: number },
  ) => void;
  cancelled: (key: CourseKey) => void;
  service: (minutes: number, label?: string) => void;
}

const mistake = (atM: number, factor: number): Incident => ({ type: "mistake", atM, factor });
const shaded = (c: WorldCourse, level: number): WorldCourse => ({
  ...c,
  shade: [{ from: 0, to: c.line.x.length, level }],
});

const SCRIPTS: Record<ScenarioId, Script> = {
  standard: {
    keys: ["dachsgrund", "eulenfeld", "hoheBirke"],
    drive: ({ wp, service, r }) => {
      // Zweite Schleife etwas schneller, aber mit einem deutlichen Fehler
      wp("dachsgrund", { pace: 0.935, incidents: [mistake(r.int(3800, 4600), 0.7)] });
      wp("eulenfeld", { pace: 0.94 });
      wp("hoheBirke", { pace: 0.945 });
      service(9);
      wp("dachsgrund", { pace: 0.96, incidents: [mistake(r.int(1500, 2300), 0.62)] });
      wp("eulenfeld", { pace: 0.965 });
      wp("hoheBirke", { pace: 0.94, incidents: [mistake(r.int(4800, 5600), 0.75)] });
    },
  },
  "naechstes-jahr": {
    keys: ["dachsgrund", "eulenfeld", "hoheBirke"],
    adapt: (key, c) => (key === "hoheBirke" ? moveStart(c, 40) : c),
    drive: ({ wp, service, r }) => {
      wp("dachsgrund", { pace: 0.965 });
      wp("eulenfeld", { pace: 0.95, wet: true });
      wp("hoheBirke", { pace: 0.955, incidents: [mistake(r.int(2000, 3000), 0.7)] });
      service(9);
      wp("dachsgrund", { pace: 0.98 });
      wp("eulenfeld", {
        pace: 0.97,
        incidents: [{ type: "spin", atM: r.int(2500, 3000), standS: 7 }],
      });
      wp("hoheBirke", { pace: 0.975 });
    },
  },
  rundkurs: {
    keys: ["kreuzkuppe", "hagenschleife"],
    drive: ({ wp, service }) => {
      wp("kreuzkuppe", { pace: 0.94 });
      wp("hagenschleife", { pace: 0.94 });
      service(4);
      wp("kreuzkuppe", { pace: 0.96 });
      wp("hagenschleife", { pace: 0.955 });
    },
  },
  "gemeinsamer-start": {
    keys: ["wolfsgratNord", "wolfsgratOst", "wolfsgratRueck"],
    drive: ({ wp, service }) => {
      wp("wolfsgratNord", { pace: 0.94 });
      wp("wolfsgratOst", { pace: 0.94 });
      wp("wolfsgratRueck", { pace: 0.94 });
      service(4);
      wp("wolfsgratOst", { pace: 0.96 });
      wp("wolfsgratNord", { pace: 0.96 });
    },
  },
  startprobleme: {
    keys: ["kalteRinne", "steinernerSteg"],
    drive: ({ wp, service }) => {
      const s = (start: StartPlan) => ({ pace: 0.95, start });
      wp("kalteRinne", s({ stall: { rollM: 7, standS: 8 } }));
      wp("steinernerSteg", s({ reactionS: -0.6 }));
      wp("kalteRinne", s({ queue: 7, queueStandS: [15, 70] }));
      service(3);
      wp("steinernerSteg", s({ creepS: 2.5 }));
      wp("kalteRinne", s({ reactionS: 4.3 }));
      wp("steinernerSteg", s({ queue: 2, exactStandS: 2.6 }));
    },
  },
  "gps-schlecht": {
    keys: ["kalteRinne", "steinernerSteg"],
    drive: ({ wp, service, c }) => {
      wp("kalteRinne", { pace: 0.94 });
      wp("steinernerSteg", { pace: 0.94, course: shaded(c("steinernerSteg"), 0.6) });
      wp("kalteRinne", { pace: 0.95 });
      service(3);
      wp("steinernerSteg", { pace: 0.95 });
      wp("kalteRinne", { pace: 0.96, course: shaded(c("kalteRinne"), 1) });
      wp("steinernerSteg", { pace: 0.96, course: shaded(c("steinernerSteg"), 0.5) });
    },
    badGnss: ["wp2", "wp3", "wp4", "wp5", "wp6"],
    gaps: (t, r) => {
      const out: FixGap[] = [
        { fromMs: t[2].finishMs - 1300, toMs: t[2].finishMs + 1300, kind: "fix" },
        { fromMs: t[3].launchMs - 2500, toMs: t[3].launchMs + 1800, kind: "fix" },
      ];
      const len = t[5].finishMs - t[5].launchMs;
      [1000, 3000, 8000, 5000].forEach((d, i) => {
        const at = t[5].launchMs + len * (0.15 + 0.2 * i + r.range(0, 0.08));
        out.push({ fromMs: at, toMs: at + d, kind: "fix" });
      });
      return out;
    },
  },
  "bluetooth-abriss": {
    keys: ["kalteRinne", "steinernerSteg"],
    drive: ({ wp, service }) => {
      wp("kalteRinne", { pace: 0.94 });
      wp("steinernerSteg", { pace: 0.94 });
      service(3);
      wp("kalteRinne", { pace: 0.95 });
      wp("steinernerSteg", { pace: 0.95, start: { minStandS: 14 } });
    },
    badGnss: ["wp2"],
    gaps: (t, r) => {
      const mid = (i: number, f: number) => t[i].launchMs + (t[i].finishMs - t[i].launchMs) * f;
      const link = (fromMs: number, seconds: number): FixGap => ({
        fromMs,
        toMs: fromMs + seconds * 1000,
        kind: "link",
      });
      return [
        link(mid(0, r.range(0.35, 0.5)), 12),
        link(t[0].finishMs + 90_000, 40),
        link(t[1].finishMs - r.range(2000, 3500), 6),
        link(t[2].launchMs - 75_000, 20),
        link(mid(2, 0.2), 3),
        link(mid(2, 0.7), 8),
        link(t[3].launchMs - 12_000, 7),
        link(mid(3, 0.4), 30),
      ];
    },
  },
  ausfall: {
    keys: ["kalteRinne", "steinernerSteg", "eulenfeld"],
    delays: (i, base) => (i >= 3 ? base + 70 : base),
    drive: ({ wp, service, cancelled, r }) => {
      wp("kalteRinne", { pace: 0.94 });
      wp("steinernerSteg", {
        pace: 0.94,
        incidents: [{ type: "red-flag", atM: r.int(1500, 2000), speedMs: 11 }],
      });
      cancelled("eulenfeld");
      service(66, "Service, Neustart um 70 Minuten verschoben");
      wp("kalteRinne", { pace: 0.96 });
      wp("eulenfeld", { pace: 0.95 });
      wp("steinernerSteg", {
        pace: 0.96,
        incidents: [{ type: "dnf", atM: r.int(1800, 2300), standS: 400 }],
      });
    },
  },
  besichtigung: {
    keys: ["kalteRinne", "steinernerSteg"],
    drive: ({ wp, service, b, c }) => {
      const kr = c("kalteRinne");
      const ss = c("steinernerSteg");
      b.liaison(DayBuilder.entry(kr, 120), 0);
      b.pass(kr, 13, { stopsOnStage: 3, label: "Besichtigung Kalte Rinne, 1. Durchgang" });
      b.liaison(DayBuilder.entry(ss, 120), 1);
      b.pass(ss, 12, {
        stopsOnStage: 2,
        stopAtStartS: 18,
        label: "Besichtigung Steinerner Steg, 1. Durchgang",
      });
      b.liaison(DayBuilder.entry(kr, 120), 1);
      b.pass(kr, 13, { uTurnAtM: 700, label: "Besichtigung mit Wenden auf der Strecke" });
      b.liaison(DayBuilder.entry(kr, 120), 0);
      b.pass(kr, 15, { label: "Besichtigung Kalte Rinne, 2. Durchgang" });
      b.liaison(DayBuilder.entry(ss, 120), 1);
      b.pass(ss, 15, { label: "Besichtigung Steinerner Steg, 2. Durchgang" });
      service(12, "Mittagspause im Service");
      wp("kalteRinne", { pace: 0.94 });
      wp("steinernerSteg", { pace: 0.94 });
      wp("kalteRinne", { pace: 0.96 });
      wp("steinernerSteg", { pace: 0.96 });
    },
  },
};

/** Zweiter Samstag im September. */
function rallyDate(year: number): number {
  const first = new Date(Date.UTC(year, 8, 1)).getUTCDay();
  return Date.UTC(year, 8, 1 + ((6 - first + 7) % 7) + 7);
}

export interface DetailedDay {
  day: SimDay;
  /** Fehlerfreier Fahrzeugzustand zu einer UTC-Zeit, unabhängig von den Messpunkten. */
  trueStateAt(tMs: number): TrueState;
}

export function simulateRallyDayDetailed(opts: SimOptions): DetailedDay {
  const script = SCRIPTS[opts.scenario];
  const year = opts.year ?? (opts.scenario === "naechstes-jahr" ? 2027 : 2026);
  const noseM = opts.antennaToNoseM ?? 2;
  const rng = createRng(opts.seed).fork(`${opts.scenario}-${year}`);
  const worldRng = createRng(opts.worldSeed ?? WORLD_SEED);
  const world = createWorld(worldRng.fork("roads"));
  const terrain = createTerrain(worldRng.fork("terrain"));
  const proj = createProjection(ORIGIN.lat, ORIGIN.lon);

  const used = new Map<CourseKey, WorldCourse>();
  for (const k of script.keys) {
    const c = world(k);
    used.set(k, script.adapt ? script.adapt(k, c) : c);
  }
  const c = (k: CourseKey) => used.get(k) as WorldCourse;
  const list = script.keys.map(c);

  const b = new DayBuilder(rng.fork("day"), noseM, list, SERVICE);
  const r = rng.fork("script");
  const order: Array<{
    id: string;
    number: string;
    course: WorldCourse;
    cancelledPass: number | null;
  }> = [];
  const add = (course: WorldCourse, cancelledPass: number | null) => {
    const n = order.length + 1;
    const e = { id: `wp${n}`, number: `WP ${n}`, course, cancelledPass };
    order.push(e);
    return e;
  };
  const kit: Kit = {
    r,
    b,
    c,
    wp: (key, opt = {}) => {
      const { lights = 1, ...plan } = opt;
      const course = plan.course ?? c(key);
      const e = add(c(key), null);
      b.liaison(DayBuilder.entry(course), lights);
      b.stage({ pace: 0.95, ...plan, course, stageId: e.id, number: e.number });
    },
    cancelled: (key) => {
      const course = c(key);
      b.liaison(DayBuilder.entry(course, 120), 1);
      const e = add(course, b.passCount);
      b.pass(course, 14, { label: `${e.number} abgesagt, Durchfahrt im Konvoi` });
    },
    service: (minutes, label = "Regrouping und Service") => {
      b.liaison(SERVICE, 1);
      b.pause(label, minutes * 60, "Ausfahrt Service");
    },
  };
  b.pause("Service, Aufnahme läuft", r.range(50, 90), "Ausfahrt Service");
  script.drive(kit);
  b.liaison(SERVICE, 1);
  b.pause("Ziel der Rallye (Simulation)", 45);
  const built = b.build(terrain);

  // Tagesbeginn 08:40 MESZ auf voller Minute
  const day0 = rallyDate(year) + (6 * 60 + 40) * 60_000;
  const ms = (s: number) => day0 + s * 1000;
  const bad = new Set(script.badGnss ?? []);

  const truth: SimTruth[] = built.runs.map((run) => ({
    stageId: run.plan.stageId,
    courseId: run.plan.course.id,
    launchMs: ms(run.launchS),
    officialStartMs: ms(run.officialS),
    finishMs: run.finishS === null ? NaN : ms(run.finishS),
    expect: run.finishS === null ? "aborted" : "complete",
    relaunchMs: run.relaunchS === null ? null : ms(run.relaunchS),
    abortMs: run.abortS === null ? null : ms(run.abortS),
    lengthM: run.plan.course.lengthM,
    surface: run.plan.wet ? "nass" : "trocken",
    goodGnss: !bad.has(run.plan.stageId),
  }));

  const simPasses: SimPass[] = built.passes.map((p) => ({
    courseId: p.course.id,
    standing: p.standing,
    startMs: ms(p.startS),
    finishMs: ms(p.finishS),
  }));

  // Zeitplan: tatsächliche Startminute abzüglich eines wachsenden Verzugs
  let late = r.pick([0, 0, 1, 2]);
  const stages: RallyStage[] = order.map((e, i) => {
    late += r.pick([0, 0, 0, 1, 1, 2]);
    const delay = script.delays ? script.delays(i, late) : late;
    const run = truth.find((t) => t.stageId === e.id);
    const actual = run
      ? run.officialStartMs
      : Math.floor(simPasses[e.cancelledPass as number].startMs / 60_000) * 60_000;
    return {
      id: e.id,
      number: e.number,
      courseId: e.course.id,
      plannedStartMs: actual - delay * 60_000,
      startRule: "fullMinute",
    };
  });

  const gaps = script.gaps ? script.gaps(truth, rng.fork("gaps")) : [];
  const g = rng.fork("gnss");
  const samples = measure(
    g.fork("noise"),
    built.path,
    built.motion,
    built.shade,
    day0,
    built.endS,
    proj,
    {
      biasSigmaM: g.range(0.5, 1),
      biasTauS: g.range(100, 300),
      speedSigmaMs: 0.05,
      posLagS: 0.01,
      velTauS: 0.03,
    },
    gaps,
  );

  const iso = new Date(day0).toISOString().slice(0, 10);
  const created = rallyDate(year) - 14 * 86_400_000;
  const day: SimDay = {
    scenario: opts.scenario,
    rally: {
      id: `sim-${opts.scenario}-${year}`,
      name: `Simulation: Rallye Nebelwald ${year}`,
      dateStart: iso,
      dateEnd: iso,
      vehicleName: "Historisches Rallyeauto, 310 PS (Simulation)",
      eventId: null,
      antennaToNoseM: noseM,
      stages,
      createdAt: created,
      updatedAt: created,
    },
    courses: coursesFromDocument(list, proj, opts.gateErrorM ?? 0, rng.fork("document"), created),
    surveyedCourses: coursesSurveyed(list, proj, created),
    samples,
    truth,
    passes: simPasses,
    cancelledStageIds: order.filter((e) => e.cancelledPass !== null).map((e) => e.id),
    gaps,
    events: built.events.map((e) => ({ tMs: Math.round(ms(e.s)), label: e.label })),
  };

  const { path, motion } = built;
  return {
    day,
    trueStateAt(tMs) {
      const t = (tMs - day0) / 1000;
      const k = knotAt(motion.t, t);
      const { s, v } = motionAt(motion, k, t);
      const p = placeAt(path, s);
      const dt = motion.t[k + 1] - motion.t[k];
      return {
        ...proj.toGeo(p.x, p.y),
        heightM: p.z,
        speedMs: v,
        headingDeg: toCompass(p.h),
        latG: (v * v * path.k[indexAt(path.S, s)]) / G,
        longG: dt > 0 ? (motion.v[k + 1] - motion.v[k]) / dt / G : 0,
      };
    },
  };
}

export function simulateRallyDay(opts: SimOptions): SimDay {
  return simulateRallyDayDetailed(opts).day;
}

import { describe, expect, test } from "bun:test";
import { adoptRun } from "../../src/lib/stages/align";
import { analyzeRecording, gridFor, StageEngine } from "../../src/lib/stages/engine";
import type {
  Course,
  EngineConfig,
  EngineEvent,
  GpsSample,
  StageRun,
} from "../../src/lib/stages/types";
import {
  config,
  course,
  Day,
  gapped,
  NOSE,
  Road,
  stage,
  T0,
  twisty,
  type DriveOpts,
} from "./engine.fixtures";

const S = 100;
const FIN = 5000;
const STOP = 5250;
const MIN = 60000;
const road = twisty();

const med = (a: number[]) => a.map(Math.abs).sort((x, y) => x - y)[a.length >> 1];
const max = (a: number[]) => Math.max(...a.map(Math.abs));

/** Standardlauf: 40 s an der Linie, Start, Ziel, Halt an der Stop-Kontrolle. */
function pass(
  d: Day,
  launchAt: number,
  o: DriveOpts = {},
  r: Road = road,
  m: { start?: number; finish?: number; stop?: number; stand?: number } = {},
) {
  const start = m.start ?? S;
  const finish = m.finish ?? FIN;
  d.t = Math.ceil((launchAt - (m.stand ?? 40) * 1000) / 40) * 40;
  d.place(r, start - NOSE);
  const x = d.drive(m.stop ?? finish + 250, o, [finish], launchAt);
  d.wait(25);
  return { launch: x.launch, finish: x.hit[0] };
}

function courseA(o: Partial<Course> = {}, gates: Parameters<Road["gate"]>[1] = {}): Course {
  return course("A", road.gate(S, gates), road.gate(FIN, gates), o);
}

function run1(samples: GpsSample[], cfg: EngineConfig): StageRun {
  const r = analyzeRecording(samples, cfg);
  expect(r.map((x) => `${x.stageId} ${x.status} ${x.kind}`)).toHaveLength(1);
  return r[0];
}

function live(samples: GpsSample[], cfg: EngineConfig, chunk = 1) {
  const e = new StageEngine(cfg);
  const log: Array<{ seen: number; e: EngineEvent }> = [];
  for (let i = 0; i < samples.length; i += chunk) {
    const part = samples.slice(i, i + chunk);
    for (const ev of e.push(part)) log.push({ seen: part[part.length - 1].tMs, e: ev });
  }
  const end = samples[samples.length - 1].tMs;
  for (const ev of e.flush()) log.push({ seen: end, e: ev });
  return { log, e };
}

const refCourse = (() => {
  const d = new Day(999, T0 - MIN, { drift: 0.3 });
  pass(d, T0 + 300);
  const c = courseA();
  return adoptRun(c, run1(d.samples, config([c], [stage("WP1", "A", T0)])));
})();

describe("Start", () => {
  test("Schlange, langes Stehen, ungenaue Koordinaten: Losrollen und Ziel im Zielbereich", () => {
    const eL: number[] = [];
    const eF: number[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const at = T0 + 200 + seed * 11.3;
      const d = new Day(seed, T0 - 4 * MIN).place(road, 40);
      d.wait(20);
      d.drive(60, { vmax: 2, acc: 1 });
      d.until(T0 - MIN + 5000); // vorgerückt kurz nach der vollen Minute – kein Start
      d.drive(78, { vmax: 2.5, acc: 1 });
      d.until(T0 - 35000);
      d.drive(S - NOSE, { vmax: 1.5, acc: 1 });
      const x = d.drive(STOP, { acc: 3 + (seed % 4) }, [FIN], at);
      d.wait(30);
      const a = seed * 0.7;
      const off = 5 + (seed % 11);
      const c = course(
        "A",
        road.gate(S, { offX: off * Math.sin(a), offY: off * Math.cos(a) }),
        road.gate(FIN),
      );
      const r = run1(d.samples, config([c], [stage("WP1", "A", T0 - 10 * MIN)]));
      expect(r.status).toBe("complete");
      expect(r.stageId).toBe("WP1");
      expect(r.officialStartMs).toBe(T0);
      expect(r.flags).toEqual([]);
      eL.push(r.launchMs - at);
      eF.push((r.finishMs as number) - x.hit[0]);
    }
    console.log(
      `Losrollen med ${med(eL).toFixed(0)} max ${max(eL).toFixed(0)} ms · Ziel med ${med(eF).toFixed(0)} max ${max(eF).toFixed(0)} ms`,
    );
    expect(med(eL)).toBeLessThan(30);
    expect(max(eL)).toBeLessThan(60);
    expect(med(eF)).toBeLessThan(40);
    expect(max(eF)).toBeLessThan(120);
  });

  test("10 Hz und 1 Hz bleiben brauchbar", () => {
    for (const [hz, lim] of [
      [10, 90],
      [1, 700],
    ]) {
      const d = new Day(3, T0 - 2 * MIN, { hz });
      const x = pass(d, T0 + 400);
      const c = courseA();
      const r = run1(d.samples, config([c], [stage("WP1", "A", T0)]));
      expect(Math.abs(r.launchMs - x.launch)).toBeLessThan(lim);
      expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(hz === 1 ? 200 : 100);
      expect(r.flags).not.toContain("gps-gap");
    }
  });

  test("Frühstart: volle Minute bleibt Startzeit", () => {
    const d = new Day(4, T0 - 2 * MIN);
    const x = pass(d, T0 - 600);
    const r = run1(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
    expect(r.officialStartMs).toBe(T0);
    expect(r.flags).toContain("jump-start");
    expect(Math.abs((r.stageTimeMs as number) - (x.finish - T0))).toBeLessThan(100);
    expect(r.driveTimeMs as number).toBeGreaterThan(r.stageTimeMs as number);
  });

  test("Start neben dem Raster: keine offizielle Zeit, trotzdem Fahrzeit", () => {
    const d = new Day(5, T0 - 2 * MIN);
    const x = pass(d, T0 + 25000);
    const r = run1(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
    expect(r.officialStartMs).toBeNull();
    expect(r.stageTimeMs).toBeNull();
    expect(r.flags).toContain("no-official-start");
    expect(r.stageId).toBe("WP1");
    expect(Math.abs((r.driveTimeMs as number) - (x.finish - x.launch))).toBeLessThan(120);
  });

  test("halbe Minute und Startart 'launch'", () => {
    expect(gridFor(T0 + 30400, "halfMinute")).toBe(T0 + 30000);
    expect(gridFor(T0 + 30400, "fullMinute")).toBeNull();
    const d = new Day(6, T0 - 2 * MIN);
    pass(d, T0 + 30400);
    const half = run1(
      d.samples,
      config([courseA()], [stage("WP1", "A", T0, { startRule: "halfMinute" })]),
    );
    expect(half.officialStartMs).toBe(T0 + 30000);
    const free = run1(
      d.samples,
      config([courseA()], [stage("WP1", "A", T0, { startRule: "launch" })]),
    );
    expect(free.officialStartMs).toBeNull();
    expect(free.stageTimeMs).toBeNull();
    expect(free.driveTimeMs).toBeGreaterThan(0);
    expect(free.flags).toEqual([]);
  });

  test("abgewürgt hinter der Linie: Startraster des ersten Losfahrens bleibt", () => {
    for (const [roll, halt] of [
      [2.5, 5],
      [9, 14],
      [30, 6],
    ]) {
      const d = new Day(7, T0 - 2 * MIN).place(road, S - NOSE);
      d.until(T0 + 500);
      d.drive(S - NOSE + roll, { acc: 4 }, [], T0 + 500);
      d.wait(halt);
      const x = d.drive(STOP, {}, [FIN]);
      d.wait(20);
      const r = run1(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
      expect(r.officialStartMs).toBe(T0);
      expect(Math.abs(r.launchMs - (T0 + 500))).toBeLessThan(120);
      expect(r.flags).toEqual(["stopped-on-stage"]);
      expect(Math.abs((r.finishMs as number) - x.hit[0])).toBeLessThan(120);
    }
  });

  test("unruhiger Stand (0,3 m/s Rauschen, 2 m Drift) löst nichts aus", () => {
    const d = new Day(8, T0 - 12 * MIN, { stillSpeed: 0.3, drift: 2, white: 0.2 });
    d.place(road, S - NOSE).until(T0 - MIN);
    const x = pass(d, T0 + 350, {}, road, { stand: 60 });
    const { log } = live(d.samples, config([courseA()], [stage("WP1", "A", T0)]), 7);
    const kinds = log.map((l) => l.e.type);
    expect(kinds).toEqual(["at-start", "launch", "finish", "run"]);
    const l = log[1].e as Extract<EngineEvent, { type: "launch" }>;
    expect(Math.abs(l.tMs - x.launch)).toBeLessThan(150);
  });

  test("Anrollen ohne richtigen Halt: 0,6 s Stand bzw. nur 1 m/s", () => {
    for (const vEnd of [0, 1]) {
      const d = new Day(9, T0 - 60000).place(road, 40);
      d.wait(5);
      // So losrollen, dass der Wagen knapp vor der vollen Minute an der Linie ist.
      const probe = new Day(9, T0).place(road, 40);
      const need = probe.drive(S - NOSE, { vmax: 1.3, acc: 1, vEnd }).end - T0;
      d.until(T0 - need - (vEnd ? 0 : 600));
      d.drive(S - NOSE, { vmax: 1.3, acc: 1, vEnd });
      const x = d.drive(STOP, { acc: 5 }, [FIN], vEnd ? undefined : T0 + 300);
      d.wait(20);
      const r = run1(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
      expect(r.kind).toBe("race");
      expect(r.officialStartMs).toBe(T0);
      expect(Math.abs((r.stageTimeMs as number) - (x.hit[0] - T0))).toBeLessThan(120);
    }
  });

  test("Startkoordinate 60 m daneben: Losfahren auf dem Raster zählt trotzdem", () => {
    const d = new Day(10, T0 - 2 * MIN);
    pass(d, T0 + 300);
    const c = course("A", road.gate(S + 60), road.gate(FIN));
    const r = run1(d.samples, config([c], [stage("WP1", "A", T0)]));
    expect(r.kind).toBe("race");
    expect(r.officialStartMs).toBe(T0);
  });

  test("Losfahren in die falsche Richtung ist kein Start", () => {
    const d = new Day(11, T0 - 2 * MIN).place(road.reversed(), road.len - 98);
    d.until(T0 + 300);
    d.drive(road.len - 5, { vmax: 15 }, [], T0 + 300);
    d.wait(5);
    const { log } = live(
      d.samples,
      config([courseA({}, { heading: true })], [stage("WP1", "A", T0)]),
    );
    expect(log.map((l) => l.e.type)).toEqual(["at-start", "left-start"]);
  });
});

describe("Ziel", () => {
  test("Meldung spätestens 0,5 s nach der Durchfahrt, Nachlauf und Umfang der Rohdaten", () => {
    const d = new Day(20, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    for (const c of [courseA(), refCourse, courseA({ lengthM: 4900 })]) {
      const { log } = live(d.samples, config([c], [stage("WP1", "A", T0)]));
      const f = log.filter((l) => l.e.type === "finish");
      expect(f).toHaveLength(1);
      expect(f[0].seen - x.finish).toBeLessThanOrEqual(500);
      const ev = f[0].e as Extract<EngineEvent, { type: "finish" }>;
      expect(ev.provisional).toBe(c.lengthM === null && c.reference === null);
      expect(ev.stageId).toBe("WP1");
      const r = (log[log.length - 1].e as Extract<EngineEvent, { type: "run" }>).run;
      expect(r.finishMs).toBe(ev.tMs);
      expect(r.samples[0].tMs).toBeWithin(r.launchMs - 10001, r.launchMs - 9950);
      const last = r.samples[r.samples.length - 1].tMs - (r.finishMs as number);
      expect(last).toBeWithin(9900, 10001);
      expect(Math.abs(r.distanceM - (FIN - S))).toBeLessThan(20);
      expect(r.topSpeedKmh).toBeWithin(130, 140);
    }
  });

  test("Lichtschranke löst an der Front aus: Abstand der Antenne wird abgezogen", () => {
    const d = new Day(21, T0 - 2 * MIN, { drift: 0, white: 0 });
    const x = pass(d, T0 + 400);
    const a = run1(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
    const b = run1(d.samples, config([courseA()], [stage("WP1", "A", T0)], { antennaToNoseM: 0 }));
    expect(Math.abs((a.finishMs as number) - x.finish)).toBeLessThan(12);
    expect((b.finishMs as number) - (a.finishMs as number)).toBeWithin(48, 58); // 2 m bei 38 m/s
  });

  test("Durchfahrt weiter als halfWidthM neben dem Tor oder in Gegenrichtung zählt nicht", () => {
    const d = new Day(22, T0 - 2 * MIN);
    pass(d, T0 + 400);
    const h = (road.at(FIN).h + 90) * (Math.PI / 180);
    const far = course(
      "A",
      road.gate(S),
      road.gate(FIN, { offX: 45 * Math.sin(h), offY: 45 * Math.cos(h) }),
    );
    const near = course(
      "A",
      road.gate(S),
      road.gate(FIN, { offX: 18 * Math.sin(h), offY: 18 * Math.cos(h) }),
    );
    const st = [stage("WP1", "A", T0)];
    expect(run1(d.samples, config([far], st)).status).toBe("aborted");
    expect(run1(d.samples, config([near], st)).status).toBe("complete");
    const wrong = road.gate(FIN);
    wrong.headingDeg = (road.at(FIN).h + 180) % 360;
    expect(run1(d.samples, config([course("A", road.gate(S), wrong)], st)).status).toBe("aborted");
  });

  test("frühe Durchfahrt unter 85 % der Länge zählt nicht, falsche Länge wird gemeldet", () => {
    const d = new Day(23, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    const st = [stage("WP1", "A", T0)];
    // Kehre: die Straße führt nach 1000 m noch einmal 12 m am "Ziel" vorbei.
    const c = course("A", road.gate(S), road.gate(FIN), { lengthM: 6900 });
    const r = run1(d.samples, config([c], st)); // 71 %, aber dahinter gehalten
    expect(r.status).toBe("complete");
    expect(r.flags).toContain("length-mismatch");
    expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(100);
    const short = course("A", road.gate(S), road.gate(700), { lengthM: 4900 });
    expect(run1(d.samples, config([short], st)).status).toBe("aborted");
  });

  test("Nachbarstraße einer Kehre ersetzt die richtige Durchfahrt nicht", () => {
    // Ziel kurz vor einer engen Kehre, Rückweg 14 m daneben, ohne Länge und Richtung.
    const r = new Road(0, 0, 10).go(400, [80, 60], 900, [60, -80], 1200, [7, 180], 300);
    const fin = 400 + 84 + 900 + 84 + 1200 - 120;
    const d = new Day(24, T0 - 2 * MIN);
    const x = pass(d, T0 + 400, {}, r, { finish: fin, stop: r.len - 5 });
    const c = course("A", r.gate(S), r.gate(fin));
    const q = run1(d.samples, config([c], [stage("WP1", "A", T0)]));
    expect(Math.abs((q.finishMs as number) - x.finish)).toBeLessThan(100);
  });

  test("Unsicherheit steigt mit schlechter Genauigkeit und wird markiert", () => {
    const d = new Day(25, T0 - 2 * MIN);
    pass(d, T0 + 400);
    const st = [stage("WP1", "A", T0)];
    const good = run1(d.samples, config([courseA()], st));
    const bad = run1(
      d.samples.map((s) => (s.tMs > T0 + 60000 ? { ...s, hAccM: 9 } : s)),
      config([courseA()], st),
    );
    expect(good.uncertaintyMs).toBeWithin(20, 60);
    expect(bad.uncertaintyMs).toBeGreaterThan(130);
    expect(good.flags).toEqual([]);
    expect(bad.flags).toEqual(["low-accuracy"]);
  });
});

describe("Rundkurs", () => {
  // Zubringer 400 m → Kreis 1885 m, n Runden → Ausfahrt. Der Kreis kommt 17 m am Start vorbei.
  const loop = (laps: number) => new Road(0, 0, 0).go(400, [300, 360 * laps], 700);
  const LAP = Math.round((300 * 360 * Math.PI) / 180);
  const start = 300;

  const cases: Array<[string, number]> = [
    ["Ziel auf der Ausfahrt", 250],
    ["Ziel auf der Runde, wird jede Runde durchfahren", 40],
  ];
  for (const [name, exit] of cases) {
    for (const laps of [2, 3, 4]) {
      const r = loop(laps);
      const fin = 400 + LAP * laps + exit;
      const L = fin - start;
      const make = (o: Partial<Course>) =>
        course("R", r.gate(start), r.gate(fin), { kind: "circuit", laps, ...o });
      const day = () => {
        const d = new Day(30 + laps, T0 - 2 * MIN);
        const x = pass(d, T0 + 400, { vmax: 32 }, r, { start, finish: fin, stop: fin + 300 });
        return { d, x };
      };
      test(`${name}, ${laps} Runden: Länge bekannt (±2 %), unbekannt, Referenz`, () => {
        const { d, x } = day();
        const st = [stage("WP2", "R", T0)];
        const check = (c: Course) => {
          const { log } = live(d.samples, config([c], st), 5);
          const runs = log.filter((l) => l.e.type === "run");
          expect(runs).toHaveLength(1);
          const q = (runs[0].e as Extract<EngineEvent, { type: "run" }>).run;
          expect(q.status).toBe("complete");
          expect(q.stageId).toBe("WP2");
          expect(Math.abs((q.finishMs as number) - x.finish)).toBeLessThan(120);
          return log.filter((l) => l.e.type === "finish").map((l) => l.e) as Array<
            Extract<EngineEvent, { type: "finish" }>
          >;
        };
        expect(check(make({ lengthM: L }))).toHaveLength(1);
        expect(check(make({ lengthM: L * 0.98 }))).toHaveLength(1);
        expect(check(make({ lengthM: L * 1.02 }))).toHaveLength(1);
        const open = check(make({ laps: null }));
        expect(open.every((e) => e.provisional)).toBe(true);
        expect(open).toHaveLength(exit === 40 ? laps : 1);
        const counted = check(make({}));
        expect(counted.map((e) => e.provisional)).toEqual([false]);
        const c = make({ laps: null });
        const ref = adoptRun(c, run1(d.samples, config([c], st)));
        const f = check(ref);
        expect(f).toHaveLength(1);
        expect(f[0].provisional).toBe(false);
      });
    }
  }

  test("Dreher mit Halt neben der Startlinie in Runde 2 bricht nicht ab", () => {
    const r = loop(3);
    const fin = 400 + LAP * 3 + 250;
    const d = new Day(40, T0 - 2 * MIN).place(r, start - NOSE);
    d.until(T0 + 400);
    d.drive(400 + LAP - 90, { vmax: 32 }, [], T0 + 400);
    d.wait(9);
    const x = d.drive(fin + 300, { vmax: 32 }, [fin]);
    d.wait(20);
    const c = course("R", r.gate(start), r.gate(fin), { kind: "circuit", lengthM: fin - start });
    const q = run1(d.samples, config([c], [stage("WP2", "R", T0)]));
    expect(q.status).toBe("complete");
    expect(q.flags).toEqual(["stopped-on-stage"]);
    expect(q.officialStartMs).toBe(T0);
    expect(Math.abs((q.finishMs as number) - x.hit[0])).toBeLessThan(120);
  });
});

describe("Zuordnung zur WP", () => {
  const H = 60 * MIN;
  const three = [
    stage("WP1", "A", T0),
    stage("WP3", "A", T0 + 4 * H),
    stage("WP5", "A", T0 + 8 * H),
  ];
  const day = (starts: number[], seed = 50) => {
    const d = new Day(seed, T0 - 2 * H);
    const x = starts.map((t) => pass(d, t + 400, {}, road));
    return { s: d.samples, x };
  };
  const ids = (s: GpsSample[], cfg: EngineConfig) => analyzeRecording(s, cfg).map((r) => r.stageId);

  test("gleiche Strecke dreimal am Tag", () => {
    const { s, x } = day([T0 + 5 * MIN, T0 + 4 * H + 5 * MIN, T0 + 8 * H + 5 * MIN]);
    const runs = analyzeRecording(s, config([courseA()], three));
    expect(runs.map((r) => r.stageId)).toEqual(["WP1", "WP3", "WP5"]);
    runs.forEach((r, i) =>
      expect(Math.abs((r.driveTimeMs as number) - (x[i].finish - x[i].launch))).toBeLessThan(150),
    );
  });

  test("Zeitplan rutscht um 70, dann 130 min; ausgefallene WP wird übersprungen", () => {
    const c = config([courseA()], three);
    const slip = day([T0 + 70 * MIN, T0 + 4 * H + 130 * MIN, T0 + 8 * H + 130 * MIN]);
    expect(ids(slip.s, c)).toEqual(["WP1", "WP3", "WP5"]);
    expect(ids(day([T0 + 4 * H + 20 * MIN]).s, c)).toEqual(["WP3"]);
    expect(ids(day([T0, T0 + 8 * H + 60 * MIN]).s, c)).toEqual(["WP1", "WP5"]);
  });

  test("ohne Planzeiten der Reihe nach, verpasste WP zählt als vorbei", () => {
    const o = new Road(9000, 0, 0).go(300, [80, 70], 900, [50, -60], 1500);
    const cB = course("B", o.gate(S), o.gate(2500));
    const st = [stage("WP1", "A"), stage("WP2", "B"), stage("WP3", "A"), stage("WP4", "B")];
    const c = config([courseA(), cB], st);
    const d = new Day(52, T0 - H);
    pass(d, T0 + 400);
    pass(d, T0 + H + 400, {}, o, { finish: 2500 });
    pass(d, T0 + 2 * H + 400);
    expect(ids(d.samples, c)).toEqual(["WP1", "WP2", "WP3"]);
    const e = new Day(53, T0 - H);
    pass(e, T0 + H + 400, {}, o, { finish: 2500 });
    pass(e, T0 + 2 * H + 400);
    expect(ids(e.samples, c)).toEqual(["WP2", "WP3"]);
  });

  test("completedStageIds wird fortgeschrieben", () => {
    const { s } = day([T0 + 4 * H + 5 * MIN]);
    const e = new StageEngine({ ...config([courseA()], three), completedStageIds: ["WP1"] });
    const ev = e.push(s).concat(e.flush());
    const r = ev.filter((q) => q.type === "run")[0] as Extract<EngineEvent, { type: "run" }>;
    expect(r.run.stageId).toBe("WP3");
    expect(e.snapshot().completedStageIds).toEqual(["WP1", "WP3"]);
  });

  test("gemeinsamer Start, verschiedene Ziele – auch ohne Halt am kurzen Ziel", () => {
    const short = course("K", road.gate(S), road.gate(2600));
    const long = course("L", road.gate(S), road.gate(FIN));
    const plan = [stage("WP1", "K", T0), stage("WP2", "L", T0 + 3 * H)];
    const none = [stage("WP1", "K"), stage("WP2", "L")];
    const d = new Day(54, T0 - H);
    const a = pass(d, T0 + 400, {}, road, { finish: 2600 });
    const b = pass(d, T0 + 3 * H + 400);
    for (const st of [plan, none]) {
      for (const [k, l] of [
        [short, long],
        [
          { ...short, lengthM: 2500 },
          { ...long, lengthM: 4900 },
        ],
      ]) {
        const r = analyzeRecording(d.samples, config([k, l], st));
        expect(r.map((q) => `${q.stageId} ${q.courseId}`)).toEqual(["WP1 K", "WP2 L"]);
        expect(Math.abs((r[0].finishMs as number) - a.finish)).toBeLessThan(120);
        expect(Math.abs((r[1].finishMs as number) - b.finish)).toBeLessThan(120);
      }
    }
    // Nur die lange WP gefahren (kurze ausgefallen), ohne Planzeiten
    const e = new Day(55, T0 - H);
    pass(e, T0 + 400);
    const r = analyzeRecording(e.samples, config([short, long], none));
    expect(r.map((q) => q.courseId)).toEqual(["L"]);
  });

  test("Gegenrichtung ist eine eigene Strecke", () => {
    const back = road.reversed();
    const n = road.len;
    const cB = course("B", back.gate(n - FIN), back.gate(n - S));
    const d = new Day(56, T0 - H);
    pass(d, T0 + 400);
    pass(d, T0 + H + 400, {}, back, { start: n - FIN, finish: n - S, stop: n - 5 });
    for (const st of [
      [stage("WP1", "A"), stage("WP2", "B")],
      [stage("WP1", "A", T0), stage("WP2", "B", T0 + H)],
    ])
      expect(
        analyzeRecording(d.samples, config([courseA(), cB], st)).map((r) => r.stageId),
      ).toEqual(["WP1", "WP2"]);
  });

  test("Verbindungsetappe über Start- und Zieltor erzeugt keinen Rennlauf", () => {
    const d = new Day(57, T0 - 3 * H).place(road, 5);
    d.wait(25);
    d.drive(road.len - 5, { vmax: 17, acc: 2, dec: 3, lat: 3 });
    d.wait(20);
    pass(d, T0 + 400);
    const runs = analyzeRecording(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
    expect(runs.map((r) => `${r.kind} ${r.stageId}`)).toEqual(["recce null", "race WP1"]);
    expect(runs[0].flags).toContain("rolling-start");
    // Mit bekannter Richtung zählt die Gegenrichtung gar nicht.
    const e = new Day(58, T0 - 3 * H).place(road.reversed(), 5);
    e.wait(5);
    e.drive(road.len - 5, { vmax: 17, acc: 2, dec: 3, lat: 3 });
    e.wait(20);
    expect(analyzeRecording(e.samples, config([refCourse], [stage("WP1", "A", T0)]))).toEqual([]);
  });
});

describe("Besichtigung", () => {
  const slow: DriveOpts = { vmax: 15, acc: 1.8, dec: 2.5, lat: 3 };
  test("stehender Start am Vortag, zwei Stunden vorher und ganz ohne Planzeit", () => {
    const st = [stage("WP1", "A", T0)];
    const cases: Array<[number, EngineConfig]> = [
      [T0 - 24 * 60 * MIN + 400, config([courseA()], st)], // zufällig auf dem Raster
      [T0 - 120 * MIN + 22000, config([courseA()], st)],
      [T0 + 22000, config([courseA()], [stage("WP1", "A")])],
    ];
    for (const [at, cfg] of cases) {
      const d = new Day(60, at - MIN);
      pass(d, at, slow);
      const r = run1(d.samples, cfg);
      expect(r.kind).toBe("recce");
      expect(r.stageId).toBeNull();
      expect(r.status).toBe("complete");
    }
  });

  test("Besichtigung verbraucht keine WP; Rote-Flagge-Tempo zur Planzeit bleibt Rennen", () => {
    const d = new Day(61, T0 - 5 * 60 * MIN);
    pass(d, T0 - 4 * 60 * MIN + 20000, slow);
    const x = pass(d, T0 + 400, { vmax: 12, lat: 3 });
    const r = analyzeRecording(d.samples, config([courseA()], [stage("WP1", "A", T0)]));
    expect(r.map((q) => `${q.kind} ${q.stageId}`)).toEqual(["recce null", "race WP1"]);
    expect(Math.abs((r[1].finishMs as number) - x.finish)).toBeLessThan(250);
  });
});

describe("Lücken und schlechter Empfang", () => {
  const st = [stage("WP1", "A", T0)];
  test("Lücke am Ziel von 0,6 bis 20 s", () => {
    for (const [len, lim] of [
      [0.6, 80],
      [2, 120],
      [5, 500],
      [10, 1200],
      [20, 2500],
    ]) {
      for (const c of [courseA(), courseA({ lengthM: 4900 }), refCourse]) {
        const d = new Day(70, T0 - 2 * MIN);
        const x = pass(d, T0 + 400);
        const s = gapped(d.samples, x.finish - len * 400, x.finish + len * 600);
        const r = run1(s, config([c], st));
        expect(r.status).toBe("complete");
        expect(r.flags).toContain("gps-gap");
        expect(r.flags).toContain("finish-in-gap");
        const err = Math.abs((r.finishMs as number) - x.finish);
        expect(err).toBeLessThan(lim);
        expect(err).toBeLessThan(4 * r.uncertaintyMs);
        expect(r.uncertaintyMs).toBeGreaterThan(30);
      }
    }
  });

  test("Lücke beim Losfahren", () => {
    for (const len of [0.6, 1.5, 4]) {
      const d = new Day(71, T0 - 2 * MIN);
      const x = pass(d, T0 + 400, { acc: 5 });
      const s = gapped(d.samples, x.launch - 300, x.launch + len * 1000);
      const r = run1(s, config([courseA()], st));
      expect(r.officialStartMs).toBe(T0);
      expect(Math.abs(r.launchMs - x.launch)).toBeLessThan(200 + 150 * len);
      expect(r.flags).toContain("gps-gap");
      expect(Math.abs((r.stageTimeMs as number) - (x.finish - T0))).toBeLessThan(120);
    }
  });

  test("Lücken unterwegs ändern die Zielzeit nicht", () => {
    const d = new Day(72, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    let s = d.samples;
    for (const [a, b] of [
      [30, 31],
      [50, 62],
      [90, 110],
    ])
      s = gapped(s, T0 + a * 1000, T0 + b * 1000);
    for (const c of [courseA(), refCourse, courseA({ lengthM: 4900 })]) {
      const r = run1(s, config([c], st));
      expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(120);
      expect(r.flags).toEqual(["gps-gap"]);
      expect(Math.abs(r.distanceM - 4900)).toBeLessThan(250);
    }
  });

  test("Punkte ohne Fix oder mit 80 m Genauigkeit werden wie eine Lücke behandelt", () => {
    const d = new Day(73, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    const s = d.samples.map((p) => {
      if (p.tMs > T0 + 60000 && p.tMs < T0 + 64000)
        return { ...p, fixType: 0, lat: 0, lon: 0, speedMs: 0 };
      if (p.tMs > T0 + 80000 && p.tMs < T0 + 83000) return { ...p, hAccM: 80, lat: p.lat + 0.002 };
      return p;
    });
    const r = run1(s, config([courseA()], st));
    expect(r.flags).toEqual(["gps-gap"]);
    expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(120);
    const two = run1(
      d.samples.map((p) => (p.tMs > T0 + 60000 ? { ...p, fixType: 2 } : p)),
      config([courseA()], st),
    );
    expect(two.flags).toEqual(["low-accuracy"]);
  });

  test("ohne aufgelöste Uhr keine offizielle Startzeit, Fahrzeit stimmt trotzdem", () => {
    const d = new Day(74, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    const never = d.samples.map((p) => ({ ...p, timeValid: false }));
    const r = run1(never, config([courseA()], st));
    expect(r.officialStartMs).toBeNull();
    expect(Math.abs((r.driveTimeMs as number) - (x.finish - x.launch))).toBeLessThan(120);
    // War die Uhr schon einmal gültig, läuft sie über die Wochenzeit richtig weiter.
    const later = d.samples.map((p, i) => ({ ...p, timeValid: i < 100 }));
    expect(run1(later, config([courseA()], st)).officialStartMs).toBe(T0);
  });
});

describe("Abbruch und Halt", () => {
  const st = [stage("WP1", "A", T0), stage("WP2", "A", T0 + 180 * MIN)];
  test("Halt auf der WP und weiter: gewertet, markiert", () => {
    const d = new Day(80, T0 - 2 * MIN).place(road, S - NOSE);
    d.until(T0 + 400);
    d.drive(2200, {}, [], T0 + 400);
    d.wait(95);
    const x = d.drive(STOP, {}, [FIN]);
    d.wait(20);
    const r = run1(d.samples, config([courseA()], st));
    expect(r.status).toBe("complete");
    expect(r.flags).toEqual(["stopped-on-stage"]);
    expect(Math.abs((r.finishMs as number) - x.hit[0])).toBeLessThan(120);
  });

  test("Ausfall: > 4 min Stand → aborted, nächster Durchgang ist die nächste WP", () => {
    const d = new Day(81, T0 - 2 * MIN).place(road, S - NOSE);
    d.until(T0 + 400);
    d.drive(2200, {}, [], T0 + 400);
    const stopAt = d.t;
    d.wait(300);
    d.drive(STOP, { vmax: 10 });
    d.wait(20);
    pass(d, T0 + 180 * MIN + 400);
    const r = analyzeRecording(d.samples, config([courseA()], st));
    expect(r.map((q) => `${q.stageId} ${q.status}`)).toEqual(["WP1 aborted", "WP2 complete"]);
    expect(r[0].finishMs).toBeNull();
    expect(r[0].driveTimeMs).toBeNull();
    const last = r[0].samples[r[0].samples.length - 1].tMs;
    expect(last).toBeWithin(stopAt, stopAt + 11000);
  });

  test("zurück zum Start und neu gestartet", () => {
    const d = new Day(82, T0 - 2 * MIN).place(road, S - NOSE);
    d.until(T0 + 400);
    d.drive(1500, {}, [], T0 + 400);
    d.wait(30);
    pass(d, T0 + 20 * MIN + 400);
    const r = analyzeRecording(d.samples, config([courseA()], st));
    expect(r.map((q) => `${q.stageId} ${q.status}`)).toEqual(["WP1 aborted", "WP1 complete"]);
  });

  test("Aufzeichnung endet kurz nach dem Ziel bzw. mitten auf der WP", () => {
    const d = new Day(83, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    const cut = (t: number) => d.samples.filter((s) => s.tMs < t);
    const a = run1(cut(x.finish + 100), config([courseA()], st));
    expect(a.status).toBe("complete");
    expect(Math.abs((a.finishMs as number) - x.finish)).toBeLessThan(100);
    expect(run1(cut(x.finish - 5000), config([courseA()], st)).status).toBe("aborted");
  });

  test("Parken am Starttor und wegfahren hinterlässt keinen Lauf", () => {
    const d = new Day(84, T0 - 2 * MIN).place(road, S - NOSE);
    d.until(T0 + 21000);
    const away = new Road(road.at(S).x, road.at(S).y, 200).go(500, [100, 40], 6000);
    d.place(away, 0);
    d.drive(6500, { vmax: 18, acc: 1.5, dec: 2, lat: 3 });
    d.wait(300);
    const { log } = live(d.samples, config([courseA()], st), 25);
    expect(log.map((l) => l.e.type)).toEqual(["at-start", "launch", "left-start"]);
  });
});

describe("Zwischenzeiten", () => {
  test("Tore, auch in einer Lücke", () => {
    const marks = [1500, 3300];
    const d = new Day(90, T0 - 2 * MIN).place(road, S - NOSE);
    d.until(T0 + 400);
    const x = d.drive(STOP, {}, [...marks, FIN], T0 + 400);
    d.wait(20);
    const c = courseA({ splits: marks.map((m) => road.gate(m)) });
    const st = [stage("WP1", "A", T0)];
    const { log } = live(d.samples, config([c], st));
    const ev = log.filter((l) => l.e.type === "split");
    expect(ev).toHaveLength(2);
    ev.forEach((l, i) => expect(l.seen - x.hit[i]).toBeLessThan(500));
    const r = run1(d.samples, config([c], st));
    r.splits.forEach((q, i) => {
      expect(q.index).toBe(i);
      expect(Math.abs(q.tMs - x.hit[i])).toBeLessThan(150);
      expect(q.elapsedMs).toBe(q.tMs - T0);
    });
    expect(r.splits).toHaveLength(2);
    const g = run1(gapped(d.samples, x.hit[1] - 900, x.hit[1] + 1100), config([c], st));
    expect(g.splits).toHaveLength(2);
    expect(Math.abs(g.splits[1].tMs - x.hit[1])).toBeLessThan(250);
  });
});

describe("Wiederholbarkeit und Umfang", () => {
  const st = [stage("WP1", "A", T0), stage("WP2", "A", T0 + 60 * MIN)];
  test("Stückelung, doppelt eingespielte Daten und Neustart liefern dieselben Ereignisse", () => {
    const d = new Day(100, T0 - 2 * MIN);
    pass(d, T0 + 400);
    pass(d, T0 + 60 * MIN + 700);
    const cfg = config([courseA()], st);
    const ref = JSON.stringify(live(d.samples, cfg, 1).log.map((l) => l.e));
    for (const n of [3, 25, 4000])
      expect(JSON.stringify(live(d.samples, cfg, n).log.map((l) => l.e))).toBe(ref);
    // Neustart mitten auf der WP: alles bis hierher erneut, mit Überlappung weiter.
    const e = new StageEngine(cfg);
    const mid = d.samples.findIndex((s) => s.tMs > T0 + 60000);
    const ev = e.push(d.samples.slice(0, mid));
    expect(e.snapshot().phase).toBe("on-stage");
    expect(e.snapshot().stageId).toBe("WP1");
    ev.push(...e.push(d.samples.slice(mid - 700, mid + 10)));
    ev.push(...e.push(d.samples.slice(mid - 5)), ...e.flush());
    expect(JSON.stringify(ev)).toBe(ref);
  });

  test("Zustand für die Anzeige", () => {
    const d = new Day(101, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    const e = new StageEngine(config([courseA()], st));
    const to = (t: number) => e.push(d.samples.filter((s) => s.tMs <= t));
    expect(e.snapshot().phase).toBe("roaming");
    to(T0 - 1000);
    expect(e.snapshot()).toMatchObject({ phase: "at-start", stageId: "WP1", courseId: "A" });
    to(T0 + 30000);
    expect(e.snapshot()).toMatchObject({ phase: "on-stage", officialStartMs: T0 });
    expect(e.snapshot().distanceM).toBeGreaterThan(500);
    to(x.finish + 1000);
    expect(e.snapshot().phase).toBe("finishing");
    to(x.finish + 30000);
    expect(e.snapshot()).toMatchObject({ phase: "roaming", completedStageIds: ["WP1"] });
  });

  test("10-Stunden-Tag mit 900 000 Punkten unter 5 s", () => {
    const d = new Day(102, T0 - 60 * MIN);
    const starts = [0, 180, 360].map((m) => T0 + m * MIN + 400);
    const other = new Road(0, 9000, 90).go(...Array.from({ length: 60 }, () => [300, 1000]).flat());
    for (const t of starts) {
      d.place(other, 0);
      while (d.t < t - 20 * MIN) {
        d.drive(d.pos + 5000, { vmax: 20, acc: 2, dec: 2 });
        d.wait(90);
        if (d.pos > other.len - 6000) d.place(other, 0);
      }
      pass(d, t);
    }
    d.place(other, 0).wait(4 * 3600);
    const cfg = config(
      [
        courseA(),
        ...Array.from({ length: 11 }, (_, i) =>
          course(`X${i}`, other.gate(900 + 700 * i), other.gate(9000 + 900 * i)),
        ),
      ],
      [stage("WP1", "A", T0), stage("WP2", "A", T0 + 180 * MIN), stage("WP3", "A", T0 + 360 * MIN)],
    );
    expect(d.samples.length).toBeGreaterThan(850000);
    const t0 = performance.now();
    const r = analyzeRecording(d.samples, cfg);
    const ms = performance.now() - t0;
    console.log(`${d.samples.length} Punkte in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(5000);
    expect(r.filter((q) => q.courseId === "A").map((q) => q.stageId)).toEqual([
      "WP1",
      "WP2",
      "WP3",
    ]);
  }, 60000);
});

describe("Start in einer Datenlücke", () => {
  const H = 60 * MIN;
  const plan = [stage("WP1", "A", T0), stage("WP4", "A", T0 + 4 * H)];
  const none = [stage("WP1", "A"), stage("WP4", "A")];
  const two = (seed: number) => {
    const d = new Day(seed, T0 - 5 * MIN).place(road, 5);
    d.wait(120);
    const a = pass(d, T0 + 400);
    const b = pass(d, T0 + 4 * H + 400);
    return { s: d.samples, a, b };
  };

  test("gefahren ohne Zeit: start-missing, WP 4 bleibt WP 4", () => {
    const { s, a, b } = two(110);
    for (const [from, to] of [
      [-60, 40],
      [-90, 5],
      [-Infinity, 6], // Aufzeichnung beginnt erst kurz nach dem Start
    ]) {
      const cut = s.filter((p) => p.tMs < T0 + from * 1000 || p.tMs > T0 + to * 1000);
      for (const st of [plan, none])
        for (const c of [courseA({ lengthM: 4900 }), refCourse]) {
          const { log, e } = live(cut, config([c], st), 25);
          const r = log.flatMap((l) => (l.e.type === "run" ? [l.e.run] : []));
          expect(r.map((q) => `${q.stageId} ${q.status} ${q.kind}`)).toEqual([
            "WP1 aborted race",
            "WP4 complete race",
          ]);
          expect(r[0].flags).toContain("start-missing");
          expect(r[0].flags.includes("gps-gap")).toBe(from > -Infinity);
          const { driveTimeMs, stageTimeMs, officialStartMs } = r[0];
          expect([driveTimeMs, stageTimeMs, officialStartMs]).toEqual([null, null, null]);
          expect(Math.abs((r[0].finishMs as number) - a.finish)).toBeLessThan(120);
          // Das run-Ereignis kommt live, sobald der Nachlauf komplett ist.
          const ev = log.filter((l) => l.e.type === "run")[0];
          expect(ev.seen - a.finish).toBeLessThan(15000);
          expect(r[0].samples.length).toBeGreaterThan(2000);
          expect(r[1].flags).toEqual([]);
          expect(Math.abs((r[1].finishMs as number) - b.finish)).toBeLessThan(120);
          expect(e.snapshot().completedStageIds).toEqual(["WP1", "WP4"]);
        }
    }
  });

  test("Losrollen in langer Lücke: eindeutiges Startraster ja, geratene Minute nein", () => {
    const { s, a } = two(111);
    const c = courseA({ lengthM: 4900 });
    const only = (from: number, to: number) =>
      analyzeRecording(gapped(s, T0 + from * 1000, T0 + to * 1000), config([c], plan))[0];
    const ok = only(-20, 25);
    expect(ok.officialStartMs).toBe(T0);
    expect(Math.abs((ok.stageTimeMs as number) - (a.finish - T0))).toBeLessThan(120);
    expect(ok.uncertaintyMs).toBeGreaterThanOrEqual(300);
    // Zwei volle Minuten möglich: lieber keine Zeit als eine Minute daneben.
    const d = new Day(112, T0 - 5 * MIN).place(road, S - NOSE);
    d.until(T0 + 400);
    d.drive(STOP, {}, [FIN], T0 + 400);
    d.wait(20);
    const r = run1(gapped(d.samples, T0 - 90000, T0 + 100000), config([c], plan));
    expect([r.stageId, r.status, r.stageTimeMs]).toEqual(["WP1", "aborted", null]);
    expect(r.finishMs).not.toBeNull();
    expect(r.flags).toContain("start-missing");
  });

  test("geschätztes Losrollen: nie Frühstart, Unsicherheit deckt den Fehler", () => {
    for (const seed of [116, 117, 118]) {
      const { s, a } = two(seed);
      for (const [from, to] of [
        [-20, 45],
        [-20, 10],
        [-5, 25],
        [-3, 3],
        [-1, 1],
        [-50, 30],
      ])
        for (const c of [courseA({ lengthM: 4900 }), courseA(), refCourse]) {
          const r = analyzeRecording(
            gapped(s, T0 + from * 1000, T0 + to * 1000),
            config([c], plan),
          )[0];
          const what = `${seed} ${from}..${to}`;
          expect(r.flags, what).not.toContain("jump-start");
          expect(r.finishMs, what).not.toBeNull();
          if (r.driveTimeMs === null) continue;
          expect(r.officialStartMs, what).toBe(T0);
          expect(Math.abs((r.stageTimeMs as number) - (a.finish - T0)), what).toBeLessThan(120);
          const err = Math.abs(r.driveTimeMs - (a.finish - a.launch));
          expect(err, `${what} ±${r.uncertaintyMs}`).toBeLessThan(2 * r.uncertaintyMs);
        }
    }
  });

  test("Datenbeginn 0,2–0,9 s nach dem Losrollen ist kein rollender Start", () => {
    const { s, a } = two(113);
    for (const late of [200, 500, 800]) {
      const cut = s.filter((p) => p.tMs > a.launch + late);
      const r = analyzeRecording(cut, config([courseA()], plan))[0];
      expect(`${r.stageId} ${r.kind} ${r.status}`).toBe("WP1 race complete");
      expect(r.officialStartMs).toBe(T0);
      expect(Math.abs(r.launchMs - a.launch)).toBeLessThan(late === 200 ? 400 : 250);
    }
  });

  test("Verbindungsetappe, Besichtigung und Gegenrichtung mit Lücken melden nichts", () => {
    const ways: Array<[Road, DriveOpts]> = [
      [road, { vmax: 19, acc: 2, dec: 3, lat: 3 }],
      [road, { vmax: 13, acc: 1.5, dec: 2, lat: 2 }],
      [road.reversed(), { vmax: 19, acc: 2, dec: 3, lat: 3 }],
      [road.reversed(), { vmax: 38, acc: 5 }],
    ];
    for (const [r, o] of ways)
      for (const cut of [20, 60, 120])
        for (const at of [T0 - 2 * H, T0 + 60 * MIN])
          for (const st of [plan, none]) {
            const d = new Day(114, at).place(r, 5);
            d.wait(20);
            d.drive(r.len - 5, o);
            d.wait(60);
            const s = d.samples.filter((p) => p.tMs > at + cut * 1000);
            for (const c of [courseA(), courseA({ lengthM: 4900 })])
              expect(analyzeRecording(s, config([c], st)).filter((q) => q.kind === "race")).toEqual(
                [],
              );
          }
  });

  test("nach Abbruch auf der WP kein zweiter Lauf für dieselbe Durchfahrt", () => {
    const d = new Day(115, T0 - 2 * MIN).place(road, S - NOSE);
    d.until(T0 + 400);
    d.drive(1500, {}, [], T0 + 400);
    d.wait(300);
    const t = d.t;
    d.drive(STOP);
    d.wait(30);
    const s = gapped(d.samples, t + 5000, t + 15000);
    const r = analyzeRecording(s, config([courseA({ lengthM: 4900 })], plan));
    expect(r.map((q) => `${q.stageId} ${q.status}`)).toEqual(["WP1 aborted"]);
    expect(r[0].flags).not.toContain("start-missing");
  });
});

describe("Uhr des Empfängers", () => {
  const st = [stage("WP1", "A", T0)];
  const day = () => {
    const d = new Day(120, T0 - 10 * MIN).place(road, 5);
    d.wait(300);
    const x = pass(d, T0 + 400);
    return { s: d.samples, x };
  };
  const want = (() => {
    const { s } = day();
    return JSON.stringify(live(s, config([courseA()], st), 25).log.map((l) => l.e));
  })();

  test("einzelne Punkte mit falscher Zeit ändern nichts", () => {
    const { s, x } = day();
    const cfg = config([courseA()], st);
    for (const jump of [86400000, 3600000, 30000, -3600000, -86400000])
      for (const at of [T0 - 60000, T0 + 200, T0 + 60000, x.finish + 60])
        for (const n of [1, 3]) {
          const i = s.findIndex((p) => p.tMs > at);
          const bad = s.slice(i, i + n).map((p) => ({ ...p, tMs: p.tMs + jump }));
          const t = [...s.slice(0, i), ...bad, ...s.slice(i)];
          expect(JSON.stringify(live(t, cfg, 25).log.map((l) => l.e))).toBe(want);
        }
    // Ganz am Anfang der Aufzeichnung
    const t = [{ ...s[0], tMs: s[0].tMs + 86400000 }, ...s.slice(1)];
    expect(run1(t, cfg).officialStartMs).toBe(T0);
  });

  test("bestätigte Korrektur: Uhr lief vor oder nach, live und beim Wiederholen gleich", () => {
    const { s, x } = day();
    const cfg = config([courseA()], st);
    for (const off of [3600000, 20000, 86400000, -3600000]) {
      const t = s.map((p) => (p.tMs < T0 - 3 * MIN ? { ...p, tMs: p.tMs + off } : p));
      const a = live(t, cfg, 1).log.map((l) => l.e);
      const r = run1(t, cfg);
      expect(`${r.stageId} ${r.status}`).toBe("WP1 complete");
      expect(r.officialStartMs).toBe(T0);
      expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(120);
      expect(JSON.stringify(live(t, cfg, 700).log.map((l) => l.e))).toBe(JSON.stringify(a));
      const e = new StageEngine(cfg);
      const k = Math.floor(t.length / 2);
      const again = [...e.push(t.slice(0, k)), ...e.push(t.slice(k - 2000)), ...e.flush()];
      expect(again.filter((q) => q.type === "run")).toHaveLength(1);
    }
  });

  test("0,5 s zurück mitten auf der WP kostet den Lauf nicht", () => {
    const { s, x } = day();
    const t = s.map((p) => (p.tMs < T0 + 30000 ? { ...p, tMs: p.tMs + 500 } : p));
    const r = run1(t, config([courseA()], st));
    expect(r.status).toBe("complete");
    expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(120);
  });
});

describe("Rundkurs ohne Länge", () => {
  const LAP = Math.round((300 * 360 * Math.PI) / 180);
  const st = [stage("WP2", "R", T0)];
  /** Zubringer lead, laps Runden, danach evtl. eine Auslaufrunde. */
  const day = (lead: number, laps: number, exit: number, cool: number) => {
    const r = new Road(0, 0, 0).go(lead, [300, 360 * (laps + cool)], 900);
    const fin = lead + LAP * laps + exit;
    const d = new Day(130 + laps, T0 - 2 * MIN);
    const end = lead + LAP * (laps + cool) + 700;
    const x = pass(d, T0 + 400, { vmax: 30 }, r, { start: 100, finish: fin, stop: end });
    const c = (o: Partial<Course>) =>
      course("R", r.gate(100), r.gate(fin), { kind: "circuit", ...o });
    return { s: d.samples, x, c };
  };

  test("Runden zählen: Ziel auf der Runde, auf der Ausfahrt, langer Zubringer, Auslaufrunde", () => {
    for (const [lead, laps, exit, cool] of [
      [400, 3, 40, 0],
      [400, 3, 40, 1],
      [1900, 3, 40, 1],
      [400, 2, 1200, 1],
      [400, 3, 250, 0],
      [400, 4, -30, 1], // Ziel kurz vor der Einmündung
      [110, 3, -9, 1], // Start auf der Ziellinie
      [110, 1, -9, 1],
    ]) {
      const { s, x, c } = day(lead, laps, exit, cool);
      const { log } = live(s, config([c({ laps })], st));
      const f = log.flatMap((l) => (l.e.type === "finish" ? [l] : []));
      const r = log.flatMap((l) => (l.e.type === "run" ? [l.e.run] : []));
      const what = `${lead}/${laps}/${exit}/${cool}`;
      expect(r, what).toHaveLength(1);
      expect(Math.abs((r[0].finishMs as number) - x.finish), what).toBeLessThan(150);
      expect(r[0].flags, what).toEqual([]);
      expect(f, what).toHaveLength(1);
      expect(f[0].seen - x.finish, what).toBeLessThan(500);
    }
  });

  test("weder Länge noch Runden noch Referenz: length-unknown", () => {
    const { s, x, c } = day(400, 3, 40, 0);
    const r = run1(s, config([c({})], st));
    expect(r.flags).toEqual(["length-unknown"]);
    expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(120);
    expect(run1(s, config([c({ lengthM: LAP * 3 + 340 })], st)).flags).toEqual([]);
    const ref = adoptRun(c({}), r);
    expect(run1(s, config([ref], st)).flags).toEqual([]);
  });
});

describe("Ungenaue Koordinaten", () => {
  const st = [stage("WP1", "A", T0)];
  const h = (s: number) => road.at(s).h * (Math.PI / 180);
  const side = (s: number, m: number) =>
    road.gate(s, { offX: m * Math.cos(h(s)), offY: -m * Math.sin(h(s)) });
  const drive = (seed = 140) => {
    const d = new Day(seed, T0 - 2 * MIN);
    const x = pass(d, T0 + 400);
    return { s: d.samples, x };
  };

  test("Start bis 120 m daneben: Rennen mit start-offset, live gemeldet", () => {
    const { s, x } = drive();
    const starts = [
      side(S, 60),
      side(S, -110),
      road.gate(S + 90),
      road.gate(S - 70),
      road.gate(S + 118),
    ];
    for (const g of starts)
      for (const lengthM of [null, 4900]) {
        const { log } = live(s, config([course("A", g, road.gate(FIN), { lengthM })], st), 5);
        expect(log.filter((l) => l.e.type === "launch")).toHaveLength(1);
        const r = log.flatMap((l) => (l.e.type === "run" ? [l.e.run] : []));
        expect(r).toHaveLength(1);
        expect(`${r[0].stageId} ${r[0].kind}`).toBe("WP1 race");
        expect(r[0].officialStartMs).toBe(T0);
        expect(Math.abs(r[0].launchMs - x.launch)).toBeLessThan(80);
        expect(r[0].flags).toEqual(["start-offset"]);
        expect(r[0].startOffsetM as number).toBeWithin(45, 126);
      }
  });

  test("Start daneben zählt nicht: neben dem Raster, zu weit, sanft, anderes Tor näher", () => {
    const { s } = drive();
    const cfg = (g: Course["start"], more: Course[] = []) =>
      config([course("A", g, road.gate(FIN), { lengthM: 4900 }), ...more], st);
    const race = (q: GpsSample[], c: EngineConfig) =>
      analyzeRecording(q, c).filter((r) => r.kind === "race");
    expect(race(s, cfg(side(S, 160)))).toEqual([]);
    const near = course("B", side(S, 20), road.gate(3000), { lengthM: 2900 });
    expect(race(s, cfg(side(S, 90), [near])).every((r) => r.courseId === "B")).toBe(true);
    const soft = new Day(141, T0 - 2 * MIN);
    pass(soft, T0 + 400, { acc: 1.5, vmax: 15 });
    expect(race(soft.samples, cfg(side(S, 90)))).toEqual([]);
    const off = new Day(142, T0 - 2 * MIN);
    pass(off, T0 + 25000);
    expect(race(off.samples, cfg(side(S, 90)))).toEqual([]);
  });

  test("Zeitkontrolle 90 m vor dem Start löst keinen Start aus", () => {
    const d = new Day(143, T0 - 6 * MIN).place(road, 20);
    d.until(T0 - 3 * MIN + 300);
    d.drive(110, { vmax: 9, acc: 3 }, [], T0 - 3 * MIN + 300);
    d.until(T0 + 400);
    d.drive(STOP, {}, [FIN], T0 + 400);
    d.wait(20);
    const c = course("A", road.gate(112), road.gate(FIN), { lengthM: 4890 });
    const { log } = live(d.samples, config([c], st), 5);
    expect(log.map((l) => l.e.type)).toEqual(["at-start", "launch", "finish", "run"]);
  });

  test("Ziel 28–44 m seitlich: Zeit mit finish-offset, sofort gemeldet", () => {
    const { s, x } = drive(144);
    for (const m of [-40, -28, 30, 42])
      for (const o of [{ lengthM: 4900 }, { lengthM: null }]) {
        const c = course("A", road.gate(S), side(FIN, m), o);
        const { log } = live(s, config([c], st), 5);
        const r = log.flatMap((l) => (l.e.type === "run" ? [l.e.run] : []))[0];
        expect(r.status).toBe("complete");
        expect(Math.abs((r.finishMs as number) - x.finish)).toBeLessThan(150);
        expect(r.flags).toEqual(["finish-offset"]);
        expect(Math.abs((r.finishOffsetM as number) - Math.abs(m))).toBeLessThan(5);
        const f = log.filter((l) => l.e.type === "finish");
        expect(f).toHaveLength(1);
        if (o.lengthM) expect(f[0].seen - x.finish).toBeLessThan(500);
      }
    expect(
      run1(s, config([course("A", road.gate(S), side(FIN, 60), { lengthM: 4900 })], st)).status,
    ).toBe("aborted");
  });

  test("richtige Durchfahrt schlägt die Nachbarstraße", () => {
    // 260 m vor dem Ziel läuft die Straße 34 m daneben entlang (Kehre mit 17 m Radius).
    const r = new Road(0, 0, 10).go(400, [80, 60], 900, [60, -80], 1200, [17, 180], 500);
    const fin = r.len - 370;
    const d = new Day(145, T0 - 2 * MIN);
    const x = pass(d, T0 + 400, {}, r, { finish: fin, stop: r.len - 10 });
    for (const lengthM of [null, fin - S]) {
      const c = course("A", r.gate(S), r.gate(fin), { lengthM });
      const q = run1(d.samples, config([c], st));
      expect(Math.abs((q.finishMs as number) - x.finish)).toBeLessThan(120);
      expect(q.flags).toEqual([]);
    }
  });
});

describe("Zusätzlicher Durchgang", () => {
  const H = 60 * MIN;
  const plan = [stage("WP1", "A", T0), stage("WP4", "A", T0 + 4 * H)];
  const ids = (starts: number[], st = plan) => {
    const d = new Day(150, T0 - 5 * H);
    for (const t of starts) pass(d, t + 400);
    return analyzeRecording(d.samples, config([courseA()], st)).map(
      (r) => `${r.stageId}${r.flags.includes("extra-run") ? "+" : ""}`,
    );
  };

  test("Wiederholung kurz nach WP 1 verbraucht WP 4 nicht", () => {
    expect(ids([T0, T0 + 20 * MIN, T0 + 4 * H])).toEqual(["WP1", "null+", "WP4"]);
    expect(ids([T0 + 70 * MIN, T0 + 110 * MIN, T0 + 5 * H])).toEqual(["WP1", "null+", "WP4"]);
    // Bis 45 min vor Plan ist es WP 4.
    expect(ids([T0, T0 + 4 * H - 30 * MIN])).toEqual(["WP1", "WP4"]);
  });

  test("ohne oder mit durchweg falschen Planzeiten wie bisher der Reihe nach", () => {
    expect(ids([T0, T0 + 20 * MIN], [stage("WP1", "A"), stage("WP4", "A")])).toEqual([
      "WP1",
      "WP4",
    ]);
    // Plan 2 h zu spät eingetragen (Zeitzone)
    const late = plan.map((s) => ({ ...s, plannedStartMs: (s.plannedStartMs as number) + 2 * H }));
    expect(ids([T0, T0 + 4 * H], late)).toEqual(["WP1", "WP4"]);
    // WP 1 abgesagt, WP 4 vorgezogen
    expect(ids([T0 + 3 * H])).toEqual(["WP4"]);
  });
});

test("launchLagMs verschiebt nur das Losrollen", () => {
  const d = new Day(160, T0 - 2 * MIN);
  pass(d, T0 + 400);
  const cfg = config([courseA()], [stage("WP1", "A", T0)]);
  const a = run1(d.samples, cfg);
  const b = run1(d.samples, { ...cfg, launchLagMs: 120 });
  const zero = run1(d.samples, { ...cfg, launchLagMs: 0 });
  expect(a.launchMs - b.launchMs).toBeWithin(69, 71);
  expect(zero.launchMs - a.launchMs).toBeWithin(49, 51);
  expect([b.finishMs, b.stageTimeMs]).toEqual([a.finishMs, a.stageTimeMs]);
});

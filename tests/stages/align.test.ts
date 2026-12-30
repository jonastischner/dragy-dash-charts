import { describe, expect, test } from "bun:test";
import { adoptRun, buildReference, calibrateFinish, compareRuns } from "../../src/lib/stages/align";
import { analyzeRecording } from "../../src/lib/stages/engine";
import { angleDiffDeg, haversineM } from "../../src/lib/stages/geo";
import type { Course, StageRun } from "../../src/lib/stages/types";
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
const road = twisty();
const MARKS = Array.from({ length: 19 }, (_, i) => S + 250 * (i + 1)).concat(FIN);

function drive(
  seed: number,
  o: DriveOpts,
  c: Course,
  r = road,
  marks = MARKS,
  cut?: [number, number],
  reaction = 300 + seed * 40,
) {
  const at = T0 + reaction;
  const d = new Day(seed, T0 - 60000).place(r, S - NOSE);
  d.until(at);
  const end = marks[marks.length - 1];
  const x = d.drive(end + 250, o, marks, at);
  d.wait(20);
  const samples = cut ? gapped(d.samples, T0 + cut[0] * 1000, T0 + cut[1] * 1000) : d.samples;
  const run = analyzeRecording(samples, config([c], [stage("WP1", c.id, T0)]))[0];
  return { run: { ...run, id: `r${seed}` }, hit: x.hit, launch: at };
}

const A = course("A", road.gate(S), road.gate(FIN));
const slow: DriveOpts = { vmax: 32, acc: 4, lat: 7 };
const fast: DriveOpts = { vmax: 40, acc: 5.5, lat: 10 };

describe("Referenz", () => {
  test("5-m-Raster, monoton, endet auf der Ziellinie", () => {
    const { run } = drive(1, slow, A);
    const ref = buildReference(run, A);
    const n = ref.distM.length;
    expect(ref.sourceRunId).toBe("r1");
    expect(ref.distM[0]).toBe(0);
    for (let i = 1; i < n; i++) expect(ref.distM[i] - ref.distM[i - 1]).toBeWithin(4, 6);
    expect(Math.abs(ref.distM[n - 1] - (FIN - S + NOSE))).toBeLessThan(15);
    expect(haversineM({ lat: ref.lat[n - 1], lon: ref.lon[n - 1] }, A.finish)).toBeLessThan(4);
  });

  test("adoptRun setzt Referenz und Richtungen, lässt Torpunkte stehen", () => {
    const c0 = { ...A, splits: [road.gate(2000)] };
    const { run } = drive(2, slow, c0);
    const c = adoptRun(c0, run);
    expect(c.finish.lat).toBe(A.finish.lat);
    const dir = (s: number) => ((road.at(s).h % 360) + 360) % 360;
    expect(angleDiffDeg(c.start.headingDeg as number, dir(S))).toBeLessThan(8);
    expect(angleDiffDeg(c.finish.headingDeg as number, dir(FIN))).toBeLessThan(5);
    expect(angleDiffDeg(c.splits[0].headingDeg as number, dir(2000))).toBeLessThan(5);
    expect(adoptRun(A, { ...run, status: "aborted", finishMs: null })).toBe(A);
  });
});

describe("Vergleich", () => {
  test("Zeitdifferenz an jeder Stelle stimmt mit der Wahrheit", () => {
    const a = drive(3, slow, A);
    const b = drive(4, fast, A);
    for (const c of [A, adoptRun(A, drive(5, slow, A).run)]) {
      const q = compareRuns(c, [a.run, b.run], { baseRunId: "r3", zero: "launch" });
      expect(q.baseRunId).toBe("r3");
      const el = (k: number, d: number) => {
        const r = q.runs[k];
        const i = r.distM.findIndex((x) => x >= d - 1e-6);
        const u = (d - r.distM[i - 1]) / (r.distM[i] - r.distM[i - 1]);
        return r.elapsedMs[i - 1] + (r.elapsedMs[i] - r.elapsedMs[i - 1]) * u;
      };
      const L = q.runs[0].distM[q.runs[0].distM.length - 1];
      const errs = MARKS.slice(0, -1).map((m, i) => {
        const d = ((m - S) / (FIN - S + NOSE)) * L;
        const truth = b.hit[i] - b.launch - (a.hit[i] - a.launch);
        return Math.abs(el(1, d) - el(0, d) - truth);
      });
      console.log(`Delta-Fehler max ${Math.max(...errs).toFixed(0)} ms`);
      expect(Math.max(...errs)).toBeLessThan(200);
      const n = q.runs[0].distM.length;
      expect(q.runs[1].elapsedMs[n - 1]).toBeCloseTo(b.run.driveTimeMs as number, 6);
      expect(q.deltaMs.r4[n - 1]).toBeCloseTo(
        (b.run.driveTimeMs as number) - (a.run.driveTimeMs as number),
        6,
      );
      expect(q.deltaMs.r3.every((v) => v === 0)).toBe(true);
      for (const r of q.runs) {
        for (const k of ["elapsedMs", "speedKmh", "longG", "latG", "lat", "lon"] as const)
          expect(r[k]).toHaveLength(n);
        for (let i = 1; i < n; i++)
          expect(r.elapsedMs[i]).toBeGreaterThanOrEqual(r.elapsedMs[i - 1]);
      }
    }
  });

  test("Nullzeit: Startraster enthält die Reaktionszeit", () => {
    const a = drive(6, slow, A);
    const b = drive(7, fast, A);
    const off = compareRuns(A, [a.run, b.run]);
    expect(off.baseRunId).toBe("r7"); // schnellster
    expect(off.runs[0].elapsedMs[0]).toBe(a.run.launchMs - T0);
    const n = off.runs[0].distM.length;
    expect(off.runs[0].elapsedMs[n - 1]).toBeCloseTo(a.run.stageTimeMs as number, 6);
    const sum = off.sections.reduce((s, x) => s + x.timeMs.r6, 0);
    expect(sum).toBeCloseTo(a.run.stageTimeMs as number, 6);
    const mixed = compareRuns(A, [a.run, { ...b.run, officialStartMs: null }]);
    expect(mixed.runs[0].elapsedMs[0]).toBe(0);
  });

  test("g-Werte: Anfahren, Bremsen und Kurvenrichtung", () => {
    // Rechtskreis 60 m Radius bei 15 m/s = 0,382 g
    const r = new Road(0, 0, 0).go(300, [60, 270], 400, [60, -90], 400);
    const c = course("A", r.gate(S), r.gate(1200));
    const { run } = drive(8, { vmax: 15, lat: 99, acc: 4 }, c, r, [1200]);
    const a = compareRuns(c, [run]).runs[0];
    const at = (d: number) => a.distM.findIndex((x) => x >= d);
    expect(a.latG[at(350)]).toBeWithin(0.33, 0.44);
    expect(a.latG[at(930)]).toBeWithin(-0.44, -0.33);
    expect(Math.abs(a.latG[at(700)])).toBeLessThan(0.06);
    expect(a.longG[at(10)]).toBeWithin(0.3, 0.5);
    expect(Math.abs(a.longG[at(700)])).toBeLessThan(0.06);
    expect(a.speedKmh[at(700)]).toBeWithin(53, 55);
  });

  test("Abschnitte, Beschriftung und theoretische Bestzeit nur aus vollständigen Läufen", () => {
    const a = drive(9, { vmax: 32, lat: 11, acc: 4 }, A);
    const b = drive(10, { vmax: 42, lat: 6, acc: 5 }, A);
    const part: StageRun = {
      ...drive(11, { vmax: 45, lat: 12 }, A).run,
      status: "aborted",
      finishMs: null,
    };
    const cutT = part.launchMs + 60000;
    part.samples = part.samples.filter((s) => s.tMs < cutT);
    const q = compareRuns(A, [a.run, b.run, part]);
    expect(q.sections.map((s) => s.label).slice(0, 4)).toEqual([
      "km 0,0–0,5",
      "km 0,5–1,0",
      "km 1,0–1,5",
      "km 1,5–2,0",
    ]);
    expect(q.sections[q.sections.length - 1].toM).toBe(q.runs[0].distM[q.runs[0].distM.length - 1]);
    const best = q.sections.reduce((s, x) => s + Math.min(x.timeMs.r9, x.timeMs.r10), 0);
    expect(q.theoreticalBestMs as number).toBeCloseTo(best, 6);
    expect(q.theoreticalBestMs as number).toBeLessThan(
      Math.min(a.run.stageTimeMs as number, b.run.stageTimeMs as number),
    );
    // Abgebrochener Lauf: vorne Werte, hinten NaN, Bestzeit im Abschnitt darf er haben.
    const p = q.runs[2];
    expect(Number.isFinite(p.elapsedMs[100])).toBe(true);
    expect(p.elapsedMs[p.elapsedMs.length - 1]).toBeNaN();
    expect(q.sections[1].bestRunId).toBe("r11");
    expect(q.sections[q.sections.length - 1].timeMs.r11).toBeUndefined();
    expect(compareRuns(A, [part]).theoreticalBestMs).toBeNull();
    expect(compareRuns(A, []).runs).toEqual([]);
    expect(compareRuns(A, [a.run], { sectionM: 1000, stepM: 10 }).sections).toHaveLength(5);
  });

  test("Datenlücke: kurze überbrückt, lange NaN, dahinter wieder richtig", () => {
    const a = drive(12, slow, A);
    const b = drive(12, slow, A, road, MARKS, [60, 70]);
    const s = drive(12, slow, A, road, MARKS, [60, 61.5]);
    const c = adoptRun(A, a.run);
    const q = compareRuns(c, [a.run, { ...b.run, id: "b" }, { ...s.run, id: "s" }], {
      baseRunId: "r12",
    });
    const nan = q.runs[1].elapsedMs.filter((v) => Number.isNaN(v)).length;
    expect(nan * 5).toBeWithin(150, 400);
    const last = q.deltaMs.b.length - 20;
    expect(Math.abs(q.deltaMs.b[last])).toBeLessThan(80);
    expect(q.deltaMs.s.some((v) => Number.isNaN(v))).toBe(false);
    expect(Math.max(...q.deltaMs.s.map(Math.abs))).toBeLessThan(150);
  });

  test("Kehren im 10-m-Abstand und vier Runden: kein Springen", () => {
    const hair = new Road(0, 0, 0).go(
      300,
      [5, 180],
      200,
      [5, -180],
      200,
      [5, 180],
      200,
      [5, -180],
      500,
    );
    const laps = new Road(0, 0, 0).go(400, [200, 360 * 4], 500);
    for (const [r, fin] of [
      [hair, 1300],
      [laps, 400 + Math.round(1600 * Math.PI) + 200],
    ] as Array<[Road, number]>) {
      const marks = Array.from(
        { length: Math.floor((fin - S) / 100) - 1 },
        (_, i) => S + 100 * (i + 1),
      );
      marks.push(fin);
      const c = course("A", r.gate(S), r.gate(fin), { kind: "circuit", lengthM: fin - S });
      const a = drive(13, { vmax: 20, lat: 5 }, c, r, marks);
      const b = drive(14, { vmax: 26, lat: 8 }, c, r, marks);
      const q = compareRuns(adoptRun(c, a.run), [a.run, b.run], {
        baseRunId: "r13",
        zero: "launch",
      });
      const L = q.runs[0].distM[q.runs[0].distM.length - 1];
      marks.slice(0, -1).forEach((m, i) => {
        const d = ((m - S) / (fin - S + NOSE)) * L;
        const k = q.runs[0].distM.findIndex((x) => x >= d);
        const truth = b.hit[i] - b.launch - (a.hit[i] - a.launch);
        expect(Math.abs(q.deltaMs.r14[k] - truth)).toBeLessThan(350);
      });
    }
  });
});

describe("Ziel einmessen", () => {
  /** Echte Linie bei FIN + shift, das Tor steht bei FIN. */
  const official = (seed: number, shift: number, c: Course, extra = 0) => {
    const { run, hit } = drive(seed, seed % 2 ? slow : fast, c, road, [FIN + shift, FIN]);
    return { ...run, officialResultMs: Math.floor((hit[0] - T0) / 100) * 100 + extra };
  };

  test("Versatz wird erkannt und das Tor verschoben", () => {
    const ref = adoptRun(A, drive(20, slow, A).run);
    for (const shift of [-35, 0, 28]) {
      const runs = [21, 22, 23, 24, 25].map((s) => official(s, shift, ref));
      const q = calibrateFinish(ref, runs);
      expect(q).not.toBeNull();
      if (!q) continue;
      expect(q.usedRuns).toBe(5);
      expect(Math.abs(q.shiftM - shift)).toBeLessThan(5);
      expect(haversineM(q.course.finish, road.gate(FIN + shift))).toBeLessThan(6);
      const r = q.course.reference as NonNullable<Course["reference"]>;
      const n = r.distM.length;
      expect(Math.abs(r.distM[n - 1] - (FIN + shift - S + NOSE))).toBeLessThan(12);
      for (let i = 1; i < n; i++) expect(r.distM[i]).toBeGreaterThan(r.distM[i - 1]);
      // Zweites Einmessen mit denselben Läufen ändert nichts mehr.
      const again = calibrateFinish(q.course, runs);
      expect(Math.abs((again as NonNullable<typeof again>).shiftM)).toBeLessThan(4);
      // Neu geschnitten passt die Zeit zur offiziellen.
      const re = drive(26, fast, q.course, road, [FIN + shift, FIN + 60]);
      expect(Math.abs((re.run.finishMs as number) - re.hit[0])).toBeLessThan(200);
      expect(re.run.flags).toEqual([]);
    }
  });

  test("Tippfehler stört nicht, ohne Daten oder über 60 m wird abgelehnt", () => {
    const runs = [31, 32, 33].map((s) => official(s, 20, A));
    runs.push(official(34, 20, A, 60000));
    const q = calibrateFinish(A, runs);
    expect(q?.usedRuns).toBe(3);
    expect(Math.abs((q?.shiftM ?? 0) - 20)).toBeLessThan(5);
    expect(calibrateFinish(A, [])).toBeNull();
    expect(calibrateFinish(A, [drive(35, slow, A).run])).toBeNull();
    expect(calibrateFinish(A, [official(36, 90, A)])).toBeNull();
  });
});

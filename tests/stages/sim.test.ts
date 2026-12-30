import { describe, expect, test } from "bun:test";
import {
  chunkBytes,
  encodeFrame,
  encodePvtFrame,
  SCENARIOS,
  simulateRallyDay,
  simulateRallyDayDetailed,
  toUbxStream,
  type DetailedDay,
  type ScenarioId,
} from "../../src/lib/stages/sim";
import { createUbxDecoder, encodeNavPvt } from "../../src/lib/stages/ubx";

const RAD = Math.PI / 180;
/** Ebene Meter um einen Punkt, WGS84-Radien bei 49,9° Nord. */
const local = (o: { lat: number; lon: number }, p: { lat: number; lon: number }) => ({
  x:
    (p.lon - o.lon) *
    111_412.9 *
    Math.cos(o.lat * RAD) *
    (1 + 0.00167 * Math.sin(o.lat * RAD) ** 2 * 2),
  y: (p.lat - o.lat) * 111_229,
});
const dist = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const d = local(a, b);
  return Math.hypot(d.x, d.y);
};
const cache = new Map<string, DetailedDay>();
const get = (scenario: ScenarioId, seed = 1) => {
  const k = `${scenario}${seed}`;
  if (!cache.has(k)) cache.set(k, simulateRallyDayDetailed({ seed, scenario }));
  return cache.get(k) as DetailedDay;
};
const std = (v: number[]) => {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};

describe("Rallyetag-Simulator", () => {
  test("Standardtag: Umfang, Zeitraster, Tempo der Erzeugung", () => {
    const t = performance.now();
    const day = simulateRallyDay({ seed: 11, scenario: "standard" });
    expect(performance.now() - t).toBeLessThan(3000);
    const min = (day.samples.at(-1)!.tMs - day.samples[0].tMs) / 60_000;
    expect(min).toBeGreaterThan(60);
    expect(min).toBeLessThan(115);
    expect(day.rally.stages.map((s) => s.number)).toEqual([
      "WP 1",
      "WP 2",
      "WP 3",
      "WP 4",
      "WP 5",
      "WP 6",
    ]);
    expect(day.truth.map((s) => s.courseId).slice(0, 3)).toEqual(
      day.truth.map((s) => s.courseId).slice(3),
    );
    for (let i = 0; i < day.samples.length; i++) {
      if (day.samples[i].tMs % 40 !== 0) throw new Error(`Raster bei ${i}`);
      if (i && day.samples[i].tMs - day.samples[i - 1].tMs !== 40)
        throw new Error(`Lücke bei ${i}`);
    }
    for (const c of day.courses) {
      expect(c.start.headingDeg).toBeNull();
      expect(c.reference).toBeNull();
      expect(c.lengthM).toBeGreaterThan(3000);
      expect(c.name).toContain("Simulation");
    }
    expect(day.rally.name).toContain("Simulation");
  });

  test("gleicher Seed = gleicher Tag, anderer Seed = anderer Tag, gleiche Strecken", () => {
    const a = simulateRallyDay({ seed: 5, scenario: "bluetooth-abriss" });
    const b = simulateRallyDay({ seed: 5, scenario: "bluetooth-abriss" });
    const c = simulateRallyDay({ seed: 6, scenario: "bluetooth-abriss" });
    expect(Bun.hash(JSON.stringify(a))).toBe(Bun.hash(JSON.stringify(b)));
    expect(c.truth[0].finishMs).not.toBe(a.truth[0].finishMs);
    expect(c.courses).toEqual(a.courses);
  });

  for (const { id } of SCENARIOS) {
    test(`Fahrphysik plausibel: ${id}`, () => {
      const { day, trueStateAt } = get(id);
      expect(day.truth.length).toBeGreaterThanOrEqual(4);
      for (const t of day.truth) {
        const end = t.expect === "complete" ? t.finishMs : (t.abortMs as number);
        let sum = 0;
        let lat = 0;
        let acc = 0;
        let brake = 0;
        let top = 0;
        for (let u = t.launchMs; u < end; u += 40) {
          const s = trueStateAt(u);
          lat = Math.max(lat, Math.abs(s.latG));
          acc = Math.max(acc, s.longG);
          brake = Math.min(brake, s.longG);
          top = Math.max(top, s.speedMs * 3.6);
          sum += s.speedMs * 0.04;
        }
        expect(lat).toBeGreaterThan(0.6);
        expect(lat).toBeLessThan(1.25);
        expect(acc).toBeLessThan(0.75);
        expect(brake).toBeGreaterThan(-1.2);
        expect(top).toBeGreaterThan(110);
        expect(top).toBeLessThan(185);
        if (t.expect === "complete") {
          // Gefahrene Linie ist durch das Kurvenschneiden etwas kürzer als die Mittellinie
          expect(sum / t.lengthM).toBeGreaterThan(0.96);
          expect(sum / t.lengthM).toBeLessThan(1.02);
          const avg = (t.lengthM / (end - t.launchMs)) * 3600;
          expect(avg).toBeGreaterThan(id === "ausfall" ? 40 : 60);
          expect(avg).toBeLessThan(120);
        }
      }
    });

    test(`Wahrheit in sich stimmig: ${id}`, () => {
      const { day, trueStateAt } = get(id);
      const nose = day.rally.antennaToNoseM;
      let prev = 0;
      for (const t of day.truth) {
        expect(t.officialStartMs % 60_000).toBe(0);
        expect(t.launchMs).toBeGreaterThan(prev);
        // Vor dem Losrollen steht das Auto, danach rollt es
        expect(trueStateAt(t.launchMs - 50).speedMs).toBe(0);
        expect(trueStateAt(t.launchMs + 150).speedMs).toBeGreaterThan(0);
        const course = day.surveyedCourses.find((c) => c.id === t.courseId)!;
        const tip = (tMs: number) => {
          const s = trueStateAt(tMs);
          return { s, d: local({ lat: s.lat, lon: s.lon }, course.finish), h: s.headingDeg * RAD };
        };
        const front = trueStateAt(t.launchMs);
        const toLine = dist(front, course.start) - nose;
        expect(toLine).toBeGreaterThan(-0.05);
        expect(toLine).toBeLessThan(0.8);
        if (t.expect === "aborted") {
          expect(t.finishMs).toBeNaN();
          expect(trueStateAt((t.abortMs as number) + 240_000).speedMs).toBe(0);
          prev = t.abortMs as number;
          continue;
        }
        // Front (nicht Antenne) liegt zur Zielzeit auf der gemalten Linie
        const { d, h, s } = tip(t.finishMs);
        const g = course.finish.headingDeg! * RAD;
        const along =
          (nose * Math.sin(h) - d.x) * Math.sin(g) + (nose * Math.cos(h) - d.y) * Math.cos(g);
        expect(Math.abs(along)).toBeLessThan(0.03);
        expect(Math.hypot(d.x, d.y)).toBeLessThan(6);
        expect(s.speedMs * 3.6).toBeGreaterThan(id === "ausfall" ? 30 : 70);
        prev = t.finishMs;
      }
      // Geplante Zeiten aufsteigend und nie später als der Start
      const plan = day.rally.stages.map((s) => s.plannedStartMs as number);
      for (let i = 1; i < plan.length; i++) expect(plan[i]).toBeGreaterThan(plan[i - 1]);
      for (const t of day.truth)
        expect(
          day.rally.stages.find((s) => s.id === t.stageId)!.plannedStartMs!,
        ).toBeLessThanOrEqual(t.officialStartMs);
    });
  }

  test("Messfehler bei freier Sicht wie ein M10-Empfänger", () => {
    const { day, trueStateAt } = get("standard");
    const ex: number[] = [];
    const white: number[] = [];
    const ev: number[] = [];
    let before: { x: number; y: number } | null = null;
    for (let i = 0; i < day.samples.length; i++) {
      const s = day.samples[i];
      const w = trueStateAt(s.tMs);
      const e = local({ lat: w.lat, lon: w.lon }, s);
      ex.push(Math.hypot(e.x, e.y));
      if (w.speedMs === 0) {
        if (before) white.push(e.x - before.x);
        before = e;
      } else before = null;
      if (w.speedMs > 15) ev.push(s.speedMs - w.speedMs);
    }
    ex.sort((a, b) => a - b);
    const p50 = ex[ex.length >> 1];
    expect(p50).toBeGreaterThan(0.3);
    expect(p50).toBeLessThan(2);
    expect(ex[Math.floor(ex.length * 0.99)]).toBeLessThan(6);
    // Von Punkt zu Punkt glatt: Versatz wandert langsam
    expect(std(white)).toBeLessThan(0.06);
    expect(std(ev)).toBeLessThan(0.35);
    expect(Math.abs(ev.reduce((a, b) => a + b, 0) / ev.length)).toBeLessThan(0.05);
    const still = day.samples.filter((s) => trueStateAt(s.tMs).speedMs === 0);
    expect(std(still.map((s) => s.headingDeg))).toBeGreaterThan(60); // Kurs im Stand bedeutungslos
    expect(still.filter((s) => s.speedMs < 0.3).length / still.length).toBeGreaterThan(0.99);
  });

  test("Störungen liegen dort, wo das Szenario sie verspricht", () => {
    const bad = get("gps-schlecht").day;
    const acc = (d: typeof bad, i: number) => {
      const t = d.truth[i];
      const v = d.samples.filter(
        (s) => s.tMs > t.launchMs && s.tMs < t.finishMs && s.fixType === 3,
      );
      return v.map((s) => s.hAccM).sort((a, b) => a - b)[v.length >> 1];
    };
    expect(acc(bad, 0)).toBeLessThan(1.6);
    expect(acc(bad, 4)).toBeGreaterThan(7);
    const at = (d: typeof bad, tMs: number) => d.samples.find((s) => Math.abs(s.tMs - tMs) <= 20);
    expect(at(bad, bad.truth[2].finishMs)!.fixType).toBe(0);
    expect(at(bad, bad.truth[3].launchMs)!.fixType).toBe(0);
    const bt = get("bluetooth-abriss").day;
    expect(at(bt, bt.truth[1].finishMs)).toBeUndefined();
    const holes = bt.gaps.map((g) => Math.round((g.toMs - g.fromMs) / 1000));
    expect(Math.min(...holes)).toBe(3);
    expect(Math.max(...holes)).toBe(40);
  });

  test("Folgejahr: gleiche Straßen, ein Start um 40 m versetzt, anderes Tempo", () => {
    const a = get("standard").day;
    const b = get("naechstes-jahr").day;
    expect(b.rally.dateStart.slice(0, 4)).toBe("2027");
    const moved = a.courses.map((c, i) => dist(c.start, b.courses[i].start));
    expect(moved[0]).toBe(0);
    expect(moved[2]).toBeGreaterThan(35);
    expect(moved[2]).toBeLessThan(41);
    expect(b.truth[1].finishMs - b.truth[1].launchMs).toBeGreaterThan(
      a.truth[1].finishMs - a.truth[1].launchMs + 10_000, // nass
    );
  });

  test("gateErrorM verschiebt nur die Unterlagen, nicht die Wahrheit", () => {
    const a = get("rundkurs").day;
    const b = simulateRallyDay({ seed: 1, scenario: "rundkurs", gateErrorM: 6 });
    expect(b.truth).toEqual(a.truth);
    const d = dist(a.courses[0].finish, b.courses[0].finish);
    expect(d).toBeGreaterThan(2.9);
    expect(d).toBeLessThan(6.1);
  });
});

describe("UBX-Strom", () => {
  test("Goldener Frame aus PROTOCOL.md 5.2 (unabhängige Quelle)", () => {
    const golden = (
      "B5 62 01 07 5C 00 40 E2 01 00 EA 07 0C 12 08 00 00 00 00 00 00 00 00 00 00 00 03 00 00 0C 50 5E " +
      "1E 24 60 CA E0 21 00 00 00 00 90 D0 03 00 B0 04 00 00 D0 07 00 00 00 00 00 00 00 00 00 00 00 00 " +
      "00 00 82 6C 00 00 40 54 89 00 64 00 00 00 40 0D 03 00 55 00 00 00 00 00 00 00 00 00 00 00 00 00 " +
      "00 00 CA 23"
    ).split(" ");
    const f = encodePvtFrame({
      tMs: Date.UTC(2026, 11, 18, 8, 0, 0, 456),
      lat: 56.838,
      lon: 60.597,
      speedMs: 27.778,
      headingDeg: 90,
      heightM: 250,
      hAccM: 1.2,
      sAccMs: 0.1,
      numSv: 12,
      fixType: 3,
      timeValid: true,
    });
    const g = Uint8Array.from(golden.map((h) => parseInt(h, 16)));
    // Kopf, Datum, Fix, Satelliten, Position, Höhe, Genauigkeit, Tempo, Kurs
    const same = (from: number, to: number) =>
      expect([...f.slice(6 + from, 6 + to)]).toEqual([...g.slice(6 + from, 6 + to)]);
    expect([...f.slice(0, 6)]).toEqual([...g.slice(0, 6)]);
    same(4, 11);
    same(20, 21);
    same(23, 32);
    same(36, 44);
    same(60, 72);
    expect(f.length).toBe(100);
    expect(g.length).toBe(100);
    // Prüfsummenverfahren: aus der goldenen Nutzlast muss derselbe Frame entstehen
    expect([...encodeFrame(1, 7, g.slice(6, 98))]).toEqual([...g]);
  });

  test("Decoder der Engine liest den Strom des Simulators verlustfrei, auch zerstückelt", () => {
    const list = get("gps-schlecht").day.samples.slice(0, 60_000);
    const dec = createUbxDecoder();
    const out = [];
    for (const c of chunkBytes(toUbxStream(list), 3)) out.push(...dec.push(c));
    expect(dec.stats().badChecksums).toBe(0);
    expect(out.length).toBe(list.length);
    for (let i = 0; i < out.length; i += 7) {
      expect(out[i].tMs).toBe(list[i].tMs);
      expect(Math.abs(out[i].lat - list[i].lat)).toBeLessThan(1e-7);
      expect(Math.abs(out[i].lon - list[i].lon)).toBeLessThan(1e-7);
      expect(out[i].speedMs).toBeCloseTo(list[i].speedMs, 3);
      expect(out[i].fixType).toBe(list[i].fixType);
    }
  });

  test("Encoder von Engine und Simulator stimmen in Zeit und Position überein", () => {
    const s = get("standard").day.samples[1234];
    const [a] = createUbxDecoder().push(encodeNavPvt(s));
    const [b] = createUbxDecoder().push(encodePvtFrame(s, -15_000));
    expect(b.tMs).toBe(a.tMs);
    expect(b).toEqual(a);
  });
});

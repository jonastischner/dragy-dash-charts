// Form einer echten WP (aus der Streckenskizze einer Dragy-Lap-Aufzeichnung):
// vom Start ein Stichstück hinunter, links herum durch eine Schleife zurück ÜBER
// die Startlinie, dasselbe Stück noch einmal, dann weiter zum Ziel. Maßstab und
// Lage sind angenommen, nur die Form stammt aus der Skizze.
import { describe, expect, test } from "bun:test";
import { StageEngine, analyzeRecording } from "../../src/lib/stages/engine";
import { adoptRun, compareRuns } from "../../src/lib/stages/align";
import type { StageRun } from "../../src/lib/stages/types";
import { Day, Road, T0, config, course, stage } from "./engine.fixtures";

const SPUR = [
  [142, 150],
  [135, 178],
];
const LOOP = [
  [128, 183],
  [112, 180],
  [110, 170],
  [106, 150],
  [93, 140],
  [80, 150],
  [68, 170],
  [57, 178],
  [52, 150],
  [40, 135],
  [46, 118],
  [62, 128],
  [76, 134],
  [90, 125],
  [105, 119],
  [125, 124],
  [140, 129],
];
const OUT = [
  [140, 184],
  [152, 181],
  [170, 192],
  [187, 207],
  [180, 225],
  [170, 242],
  [186, 246],
  [204, 257],
  [217, 238],
  [232, 230],
  [245, 220],
  [232, 208],
  [225, 190],
  [228, 187],
  [240, 198],
  [255, 212],
  [264, 198],
  [276, 193],
  [292, 210],
  [302, 214],
  [325, 230],
  [345, 243],
  [360, 250],
  [358, 265],
  [345, 272],
  [328, 281],
  [318, 287],
  [300, 297],
];
const PTS = [[146, 110], [143, 134], ...SPUR, ...LOOP, [143, 136], ...SPUR, ...OUT];

function road(scale: number): Road {
  const px: number[][] = [];
  for (let i = 0; i < PTS.length - 1; i++) {
    const p = [PTS[Math.max(0, i - 1)], PTS[i], PTS[i + 1], PTS[Math.min(PTS.length - 1, i + 2)]];
    for (let u = 0; u < 1; u += 0.01)
      px.push(
        [0, 1].map(
          (a) =>
            0.5 *
            (2 * p[1][a] +
              (p[2][a] - p[0][a]) * u +
              (2 * p[0][a] - 5 * p[1][a] + 4 * p[2][a] - p[3][a]) * u * u +
              (3 * p[1][a] - p[0][a] - 3 * p[2][a] + p[3][a]) * u ** 3),
        ),
      );
  }
  const r = new Road(0, 0, 0);
  r.x = [];
  r.y = [];
  r.h = [];
  r.k = [];
  let s = 0,
    next = 0;
  for (let i = 1; i < px.length; i++) {
    const [ax, ay] = [px[i - 1][0] * scale, -px[i - 1][1] * scale];
    const [bx, by] = [px[i][0] * scale, -px[i][1] * scale];
    const d = Math.hypot(bx - ax, by - ay);
    while (d > 0 && next <= s + d) {
      const f = (next - s) / d;
      r.x.push(ax + (bx - ax) * f);
      r.y.push(ay + (by - ay) * f);
      r.h.push((Math.atan2(bx - ax, by - ay) * 180) / Math.PI);
      next += 1;
    }
    s += d;
  }
  for (let i = 1; i < r.h.length; i++) {
    let d = r.h[i] - r.h[i - 1];
    while (d > 180) d -= 360;
    while (d < -180) d += 360;
    r.h[i] = r.h[i - 1] + d;
  }
  for (let i = 0; i < r.h.length; i++) {
    const a = Math.max(0, i - 8),
      b = Math.min(r.h.length - 1, i + 8);
    r.k.push((Math.abs(r.h[b] - r.h[a]) * Math.PI) / 180 / Math.max(1, b - a));
  }
  return r;
}
/** Weg bis zum nächsten Punkt an einer Bildkoordinate, ab from gesucht. */
const at = (r: Road, scale: number, p: number[], from: number) => {
  let best = from,
    bd = Infinity;
  for (let i = from; i < r.len; i++) {
    const d = Math.hypot(r.x[i] - p[0] * scale, r.y[i] + p[1] * scale);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
};

describe("Startlinie wird während der WP noch einmal überfahren", () => {
  for (const scale of [10, 14, 20])
    for (const known of [true, false])
      for (const off of [0, 12])
        test(`Maßstab ${scale} m/px, Länge ${known ? "bekannt" : "unbekannt"}, Koordinate ${off} m daneben`, () => {
          const r = road(scale);
          const s0 =
            at(r, scale, [143, 134], 0) > 1000
              ? Math.round(24 * scale)
              : at(r, scale, [143, 134], 0);
          const fin = at(r, scale, [328, 281], Math.round(r.len / 2));
          const start = Math.min(s0, Math.round(25 * scale));
          const c = course("WP25", r.gate(start, { offX: off }), r.gate(fin), {
            lengthM: known ? Math.round((fin - start) / 100) * 100 : null,
          });
          const cfg = config(
            [c],
            [stage("WP2", "WP25", T0), stage("WP5", "WP25", T0 + 189 * 60000)],
          );
          const d = new Day(7 + scale + off, T0 - 120000);
          const truth: { stage: number; drive: number }[] = [];
          for (const [k, reac, lat] of [
            [0, 420, 8.5],
            [189, 510, 9.5],
          ] as const) {
            if (k) d.jump(180);
            const m = T0 + k * 60000;
            d.place(r, start - 3).until(m - 1000);
            const run = d.drive(Math.min(r.len - 2, fin + 250), { lat, vmax: 45 }, [fin], m + reac);
            truth.push({ stage: run.hit[0] - m, drive: run.hit[0] - run.launch });
            d.wait(40);
          }
          const runs = analyzeRecording(d.samples, cfg);
          expect(runs.map((x) => [x.stageId, x.status])).toEqual([
            ["WP2", "complete"],
            ["WP5", "complete"],
          ]);
          runs.forEach((x, i) =>
            expect(Math.abs((x.stageTimeMs as number) - truth[i].stage)).toBeLessThan(150),
          );
          // Live dasselbe Ergebnis
          const e = new StageEngine(cfg);
          const live: StageRun[] = [];
          for (let i = 0; i < d.samples.length; i += 5)
            for (const ev of e.push(d.samples.slice(i, i + 5)))
              if (ev.type === "run") live.push(ev.run);
          for (const ev of e.flush()) if (ev.type === "run") live.push(ev.run);
          expect(live.map((x) => x.stageTimeMs)).toEqual(runs.map((x) => x.stageTimeMs));
          // Vergleich: Abstand im Ziel = Zeitdifferenz, also richtig über die doppelte Stelle hinweg
          const cmp = compareRuns(adoptRun(c, runs[0]), runs, {
            baseRunId: runs[0].id,
            zero: "official",
          });
          const dl = cmp.deltaMs[runs[1].id];
          const jump = Math.max(
            ...dl
              .slice(20)
              .map((v, i, a) => (i ? Math.abs(v - a[i - 1]) : 0))
              .filter(Number.isFinite),
          );
          expect(
            Math.abs(
              (dl.at(-1) as number) -
                ((runs[1].stageTimeMs as number) - (runs[0].stageTimeMs as number)),
            ),
          ).toBeLessThan(5);
          expect(jump).toBeLessThan(400);
          console.log(
            `${((fin - start) / 1000).toFixed(1)} km`,
            runs.map((x, i) => Math.round((x.stageTimeMs as number) - truth[i].stage)),
            "ms",
          );
        });
});

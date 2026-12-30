import { describe, expect, test } from "bun:test";
import { analyzeRecording } from "../../src/lib/stages/engine";
import { haversineM } from "../../src/lib/stages/geo";
import { suggestStages } from "../../src/lib/stages/suggest";
import { config, Day, NOSE, Road, stage, T0, twisty } from "./engine.fixtures";

const road = twisty();
const MIN = 60000;
const town = new Road(20000, 0, 0).go(
  ...Array.from(
    { length: 12 },
    (_, i) => [600, [40, i % 2 ? 90 : -90]] as [number, [number, number]],
  ).flat(),
);
const calm = { vmax: 15, acc: 1.6, dec: 2, lat: 2.5 };

function wp(d: Day, at: number, r = road, start = 100, fin = 5000) {
  d.t = Math.ceil((at - 40000) / 40) * 40;
  d.place(r, start - NOSE);
  const x = d.drive(fin + 220, { vmax: 38, acc: 4.5 }, [fin], at);
  d.wait(25);
  return x;
}
/** Verbindungsetappe mit Ampeln, die zufällig auf die volle Minute umspringen. */
function liaison(d: Day) {
  d.place(town, 0);
  for (let k = 1; k <= 6; k++) {
    d.until(Math.ceil((d.t + 11000) / MIN) * MIN + 300);
    d.drive(k * 1200, calm);
  }
  d.wait(30);
}

describe("WPs vorschlagen", () => {
  test("Rallyetag ohne Vorgaben: beide Durchgänge derselben Strecke, keine Ampel", () => {
    const d = new Day(1, T0 - 30 * MIN);
    const other = new Road(-8000, 3000, 45).go(
      400,
      [50, 100],
      700,
      [40, -110],
      900,
      [70, 60],
      1500,
    );
    liaison(d);
    const a = wp(d, T0 + 400);
    liaison(d);
    const b = wp(d, T0 + 60 * MIN + 30500, other, 60, 3000);
    liaison(d);
    const c = wp(d, T0 + 180 * MIN + 700);
    liaison(d);
    const s = suggestStages(d.samples);
    expect(s).toHaveLength(3);
    [a, b, c].forEach((x, i) => {
      expect(Math.abs(s[i].startMs - x.launch)).toBeLessThan(200);
      // Schätzung: Bremspunkt, höchstens ein paar Sekunden neben der Linie
      expect(Math.abs(s[i].finishMs - x.hit[0])).toBeLessThan(6000);
    });
    expect(s[2].course).toBe(s[0].course);
    expect(s[1].course.id).not.toBe(s[0].course.id);
    expect(s[0].course.kind).toBe("sprint");
    expect(haversineM(s[0].course.start, road.gate(100))).toBeLessThan(6);
    // Der Vorschlag ist direkt als Definition brauchbar.
    const runs = analyzeRecording(
      d.samples,
      config([s[0].course], [stage("WP1", s[0].course.id), stage("WP3", s[0].course.id)]),
    );
    expect(runs.map((r) => `${r.stageId} ${r.status}`)).toEqual(["WP1 complete", "WP3 complete"]);
    const dt = (runs[1].driveTimeMs as number) - (runs[0].driveTimeMs as number);
    expect(Math.abs(dt - (c.hit[0] - c.launch - (a.hit[0] - a.launch)))).toBeLessThan(250);
  });

  test("Rundkurs wird als solcher erkannt", () => {
    const r = new Road(0, 0, 0).go(400, [300, 720], 600);
    const d = new Day(2, T0 - 5 * MIN);
    wp(d, T0 + 400, r, 100, 400 + Math.round(1200 * Math.PI) + 200);
    const s = suggestStages(d.samples);
    expect(s).toHaveLength(1);
    expect(s[0].course.kind).toBe("circuit");
  });

  test("Dreher mit Halt auf der WP zerlegt sie nicht", () => {
    const d = new Day(4, T0 - 60000).place(road, 98);
    d.until(T0 + 400);
    d.drive(2600, { acc: 4.5 }, [], T0 + 400);
    d.wait(8);
    const x = d.drive(5220, { acc: 4.5 }, [5000]);
    d.wait(25);
    const s = suggestStages(d.samples);
    expect(s).toHaveLength(1);
    expect(Math.abs(s[0].finishMs - x.hit[0])).toBeLessThan(6000);
  });

  test("nur Straßenverkehr, leere und kurze Daten: kein Vorschlag", () => {
    const d = new Day(3, T0);
    for (let i = 0; i < 4; i++) liaison(d);
    expect(suggestStages(d.samples)).toEqual([]);
    expect(suggestStages([])).toEqual([]);
    expect(suggestStages(d.samples.slice(0, 60))).toEqual([]);
  });
});

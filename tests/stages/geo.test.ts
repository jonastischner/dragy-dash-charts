import { describe, expect, test } from "bun:test";
import {
  angleDiffDeg,
  bearingDeg,
  createPathTracker,
  haversineM,
  localPath,
  median,
  toLocal,
  turnDeg,
} from "../../src/lib/stages/geo";
import type { RefPath } from "../../src/lib/stages/types";
import { Road, rng, twisty } from "./engine.fixtures";

function refOf(r: Road): RefPath {
  const f = toLocal(51.4321, 6.8765);
  const out: RefPath = { lat: [], lon: [], heightM: [], distM: [] };
  for (let s = 0; s < r.len; s += 5) {
    const p = r.at(s);
    const g = f.inverse(p.x, p.y);
    out.lat.push(g.lat);
    out.lon.push(g.lon);
    out.heightM.push(0);
    out.distM.push(s);
  }
  return out;
}

/** Fährt die Straße mit Querversatz und Rauschen ab; größter Fehler des Fortschritts. */
function follow(r: Road, seed: number, scale: number, skip: [number, number] = [0, 0]) {
  const path = localPath(refOf(r), 60);
  const f = toLocal(51.4321, 6.8765);
  const t = createPathTracker(path);
  const n = rng(seed);
  let worst = 0;
  let odo = 0;
  for (let s = 0; s < r.len - 5; s += 1.2) {
    odo += 1.2 * scale;
    if (s > skip[0] && s < skip[1]) continue;
    const p = r.at(s);
    const h = (p.h * Math.PI) / 180;
    const q = 1.5 * Math.sin(s / 80) + 0.4 * n.n();
    const g = f.inverse(p.x + q * Math.cos(h), p.y - q * Math.sin(h));
    t.update(path.frame.x(g.lon), path.frame.y(g.lon, g.lat), odo, ((p.h % 360) + 360) % 360);
    odo = 0;
    expect(t.matched).toBe(true);
    worst = Math.max(worst, Math.abs(t.s - s));
  }
  return worst;
}

describe("Geometrie", () => {
  test("Entfernung, Winkel und Kurs", () => {
    const a = { lat: 51.4321, lon: 6.8765 };
    expect(haversineM(a, a)).toBe(0);
    expect(haversineM(a, { lat: 52.4321, lon: 6.8765 })).toBeWithin(111000, 111400);
    expect(angleDiffDeg(350, 10)).toBe(20);
    expect(turnDeg(350, 10)).toBe(20);
    expect(turnDeg(10, 350)).toBe(-20);
    expect(bearingDeg(a, { lat: 51.4321, lon: 6.9 })).toBeCloseTo(90, 0);
    expect(median([3, 1, 2])).toBe(2);
    const f = toLocal(a.lat, a.lon);
    const g = f.inverse(1234, -567);
    expect(f.x(g.lon, g.lat)).toBeCloseTo(1234, 6);
    expect(f.y(g.lon, g.lat)).toBeCloseTo(-567, 6);
    expect(haversineM(a, f.inverse(3000, 4000))).toBeWithin(4975, 5025);
  });

  test("Verfolger springt nicht auf die Nachbarkehre", () => {
    // Fünf Kehren mit 10 m Abstand der Fahrbahnen
    const r = new Road(0, 0, 0).go(
      200,
      [5, 180],
      180,
      [5, -180],
      180,
      [5, 180],
      180,
      [5, -180],
      180,
      [5, 180],
      300,
    );
    for (const seed of [1, 2, 3]) expect(follow(r, seed, 1.02)).toBeLessThan(6);
    expect(follow(twisty(), 4, 0.98)).toBeLessThan(6);
  });

  test("Runden bleiben auseinander, auch nach einer Lücke von 400 m", () => {
    const r = new Road(0, 0, 0).go(300, [200, 360 * 4], 300);
    expect(follow(r, 5, 1.01)).toBeLessThan(6);
    expect(follow(r, 6, 1.02, [1700, 2100])).toBeLessThan(12);
  });
});

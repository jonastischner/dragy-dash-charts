// Ganze Rallyetage von Ende zu Ende: Simulator → UBX-Bytes → Decoder → Engine → Vergleich
// mit der Wahrheit aus der Fahrzeugbewegung. Grenzwerte stammen aus docs/wp-modul/SPEC.md und
// der Physik des jeweiligen Fehlers, nicht aus dem Verhalten der Engine.
import { afterAll, describe, expect, test } from "bun:test";
import { analyzeRecording, StageEngine } from "../../src/lib/stages/engine";
import {
  chunkBytes,
  SCENARIOS,
  simulateRallyDay,
  toUbxStream,
  type ScenarioId,
  type SimDay,
  type SimTruth,
} from "../../src/lib/stages/sim";
import type { EngineConfig, GpsSample, StageRun } from "../../src/lib/stages/types";
import { createUbxDecoder } from "../../src/lib/stages/ubx";

/** Dauerlauf: SIM_SEEDS=4,5,6 SIM_WORLD=99 bun test tests/stages/rally-day.test.ts */
const SEEDS = (process.env.SIM_SEEDS ?? "1,2,3").split(",").map(Number);
const worldSeed = process.env.SIM_WORLD ? Number(process.env.SIM_WORLD) : undefined;

/** Über die echte Bytekette, nicht direkt aus dem Simulator. */
function throughBytes(day: SimDay, seed: number): GpsSample[] {
  const dec = createUbxDecoder();
  const out: GpsSample[] = [];
  for (const c of chunkBytes(toUbxStream(day.samples, { seed }), seed)) out.push(...dec.push(c));
  return out;
}

interface Limit {
  driveMs: number;
  stageMs: number;
}
const GOOD: Limit = { driveMs: 200, stageMs: 200 };
/** Erlaubte Abweichung dort, wo der Empfang selbst nicht mehr hergibt. */
function limitFor(id: ScenarioId, t: SimTruth): Limit {
  if (t.goodGnss) return GOOD;
  if (id === "bluetooth-abriss") return { driveMs: 800, stageMs: 800 }; // 6 s ohne Daten am Ziel
  switch (t.stageId) {
    case "wp3":
      return { driveMs: 400, stageMs: 400 }; // 2,6 s ohne Fix am Ziel
    case "wp4":
      return { driveMs: 1500, stageMs: 200 }; // Losrollen unsichtbar, Startraster aber bekannt
    default:
      return { driveMs: 500, stageMs: 500 }; // 3,6 m Streuung je Achse bei etwa 40 m/s
  }
}

interface Row {
  scenario: string;
  drive: number[];
  stage: number[];
  runs: number;
  expected: number;
}
const rows = new Map<string, Row>();
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? NaN;

function check(id: ScenarioId, seed: number, gateErrorM = 0, scale = 1) {
  const day = simulateRallyDay({ seed, scenario: id, gateErrorM, worldSeed });
  const samples = throughBytes(day, seed);
  const cfg: EngineConfig = { rally: day.rally, courses: day.courses, source: "sim" };
  const all = analyzeRecording(samples, cfg);
  const race = all.filter((r) => r.kind === "race");
  const key = gateErrorM ? `${id} (Tor ±${gateErrorM} m)` : id;
  const row = rows.get(key) ?? { scenario: key, drive: [], stage: [], runs: 0, expected: 0 };
  rows.set(key, row);
  const problems: string[] = [];
  const claimed = new Set<StageRun>();

  for (const t of day.truth) {
    row.expected++;
    const mine = race.filter((r) => r.stageId === t.stageId);
    if (mine.length !== 1) {
      const near = race.filter((r) => Math.abs(r.launchMs - t.launchMs) < 15_000);
      problems.push(
        `${t.stageId}: ${mine.length} Läufe statt 1 (zeitlich passend: ${near.map((r) => `${r.stageId}/${r.courseId}/${r.status}`).join(", ") || "keiner"})`,
      );
      mine.forEach((r) => claimed.add(r));
      continue;
    }
    const r = mine[0];
    claimed.add(r);
    if (r.courseId !== t.courseId) problems.push(`${t.stageId}: Strecke ${r.courseId}`);
    if (r.status !== t.expect) {
      problems.push(`${t.stageId}: ${r.status} statt ${t.expect}`);
      continue;
    }
    if (t.expect === "aborted") {
      if (Math.abs(r.launchMs - t.launchMs) > 1000) problems.push(`${t.stageId}: falscher Start`);
      row.runs++;
      continue;
    }
    const lim = limitFor(id, t);
    // Beim Abwürgen ist offen, ab welchem Losrollen die Fahrzeit zählt; das Startraster nicht.
    const drives = [t.launchMs, ...(t.relaunchMs === null ? [] : [t.relaunchMs])].map(
      (l) => (r.driveTimeMs as number) - (t.finishMs - l),
    );
    const drive = drives.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
    if (r.stageTimeMs === null || r.officialStartMs !== t.officialStartMs) {
      problems.push(
        `${t.stageId}: offizieller Start ${r.officialStartMs === null ? "fehlt" : `${(r.officialStartMs - t.officialStartMs) / 1000} s daneben`}`,
      );
      continue;
    }
    const stage = r.stageTimeMs - (t.finishMs - t.officialStartMs);
    if (t.goodGnss && r.flags.includes("jump-start") !== t.launchMs < t.officialStartMs)
      problems.push(`${t.stageId}: Frühstart falsch gemeldet`);
    row.drive.push(Math.abs(drive));
    row.stage.push(Math.abs(stage));
    row.runs++;
    if (!(Math.abs(drive) <= lim.driveMs * scale))
      problems.push(`${t.stageId}: Fahrzeit ${drive.toFixed(0)} ms daneben`);
    if (!(Math.abs(stage) <= lim.stageMs * scale))
      problems.push(`${t.stageId}: WP-Zeit ${stage.toFixed(0)} ms daneben`);
  }
  for (const r of race)
    if (!claimed.has(r))
      problems.push(
        `erfundener Lauf ${r.stageId ?? "ohne WP"} ${r.courseId} ${r.status} um ${new Date(r.launchMs).toISOString().slice(11, 19)}`,
      );
  return { day, samples, cfg, all, race, problems };
}

describe("Rallyetage Ende zu Ende", () => {
  for (const { id } of SCENARIOS)
    for (const seed of SEEDS)
      test(`${id}, Seed ${seed}`, () => {
        expect(check(id, seed).problems).toEqual([]);
      }, 30_000);

  test("Genauigkeitsziel bei guter Sicht: Median der Fahrzeit unter 60 ms", () => {
    const v = (["standard", "naechstes-jahr", "rundkurs", "gemeinsamer-start"] as const).flatMap(
      (id) => rows.get(id)?.drive ?? [],
    );
    expect(v.length).toBeGreaterThan(50);
    expect(median(v)).toBeLessThan(60);
  });

  test("Unterlagen 5 m ungenau: jede WP erkannt, Fehler höchstens doppelt so groß", () => {
    const p = SEEDS.flatMap((seed) => check("standard", seed, 5, 2).problems);
    expect(p).toEqual([]);
  }, 30_000);

  test("Kennzeichen: Frühstart, Ziel in der Lücke, Halt auf der WP", () => {
    const flags = (id: ScenarioId, stage: string) =>
      check(id, 1).race.find((r) => r.stageId === stage)?.flags ?? [];
    expect(flags("startprobleme", "wp2")).toContain("jump-start");
    expect(flags("bluetooth-abriss", "wp2")).toContain("finish-in-gap");
    expect(flags("bluetooth-abriss", "wp1")).toContain("gps-gap");
    expect(flags("naechstes-jahr", "wp5")).toContain("stopped-on-stage");
  }, 60_000);

  test("live wie nachträglich, Zielmeldung innerhalb von 0,5 s", () => {
    const { day, samples, cfg, race } = check("standard", 1);
    const engine = new StageEngine(cfg);
    const seen = new Map<string, number>();
    const runs: StageRun[] = [];
    const take = (list: ReturnType<StageEngine["push"]>, now: number) => {
      for (const e of list) {
        if (e.type === "finish" && e.stageId && !seen.has(e.stageId)) seen.set(e.stageId, now);
        if (e.type === "run" && e.run.kind === "race") runs.push(e.run);
      }
    };
    for (const s of samples) take(engine.push([s]), s.tMs);
    take(engine.flush(), samples.at(-1)!.tMs);
    expect(runs.map((r) => [r.stageId, r.stageTimeMs])).toEqual(
      race.map((r) => [r.stageId, r.stageTimeMs]),
    );
    for (const t of day.truth) {
      const delay = (seen.get(t.stageId) ?? Infinity) - t.finishMs;
      expect(delay).toBeLessThan(600); // 0,5 s zuzüglich Messfehler
    }
  }, 30_000);
});

afterAll(() => {
  const f = (v: number) => (Number.isFinite(v) ? v.toFixed(0) : "–").padStart(5);
  console.log("\nSzenario                       Läufe   Fahrzeit med/max   WP-Zeit med/max (ms)");
  for (const r of rows.values())
    console.log(
      `${r.scenario.padEnd(28)} ${String(r.runs).padStart(3)}/${String(r.expected).padEnd(3)} ${f(median(r.drive))} ${f(Math.max(...r.drive))}        ${f(median(r.stage))} ${f(Math.max(...r.stage))}`,
    );
});

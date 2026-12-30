// Ablaufsteuerung über die echte Bytekette, ohne Browser: ganzer Tag, Neustart mitten
// in der WP, Nachauswerten, Abgleich mit der nativen Aufnahme.
import { describe, expect, test } from "bun:test";
import {
  StageSession,
  type Binding,
  type StoredRally,
  type StoredRun,
} from "../../src/lib/stages/session";
import {
  simulateRallyDay,
  toUbxStream,
  type ScenarioId,
  type SimDay,
} from "../../src/lib/stages/sim";
import { createStageStore, type StageStore } from "../../src/lib/stages/store";
import {
  createNativeTransport,
  createSimTransport,
  OFF_STATUS,
  type StageRecorderPlugin,
  type Transport,
} from "../../src/lib/stages/transport";
import type { Rally } from "../../src/lib/stages/types";
import { movePoint } from "../../src/lib/stages/io/common";

const days = new Map<string, SimDay>();
function dayOf(scenario: ScenarioId, seed = 1, year?: number): SimDay {
  const k = `${scenario}-${seed}-${year}`;
  if (!days.has(k)) days.set(k, simulateRallyDay({ scenario, seed, year }));
  return days.get(k)!;
}

async function setup(day: SimDay, id = day.rally.id): Promise<StageStore> {
  const store = createStageStore("memory");
  for (const c of day.courses) await store.saveCourse(c);
  await store.saveRally({ ...day.rally, id });
  return store;
}

/** Verbindung von Hand: Der Test bestimmt, wann welche Bytes kommen. */
function hand() {
  let raw: (b: Uint8Array) => void = () => undefined;
  const transport: Transport = {
    async start() {},
    stop() {},
    onSamples: () => () => undefined,
    onStatus(cb) {
      cb({ ...OFF_STATUS, state: "live" });
      return () => undefined;
    },
    onRaw(cb) {
      raw = cb;
      return () => (raw = () => undefined);
    },
  };
  return { binding: { mode: "sim", transport } as Binding, feed: (b: Uint8Array) => raw(b) };
}

const race = async (store: StageStore, rallyId: string) =>
  ((await store.listRunsByRally(rallyId)) as StoredRun[]).filter((r) => r.kind === "race");

function expectTruth(day: SimDay, runs: StoredRun[]) {
  for (const t of day.truth.filter((x) => x.expect === "complete")) {
    const r = runs.filter((x) => x.stageId === t.stageId);
    expect(r.length).toBe(1);
    expect(Math.abs((r[0].stageTimeMs as number) - (t.finishMs - t.officialStartMs))).toBeLessThan(
      200,
    );
  }
}

const noSamples = (r: StoredRun) => {
  const { samples: _s, distanceM, avgSpeedKmh, ...rest } = r;
  return { ...rest, distanceM: distanceM.toFixed(3), avgSpeedKmh: avgSpeedKmh.toFixed(3) };
};

async function feedAll(h: ReturnType<typeof hand>, s: StageSession, bytes: Uint8Array) {
  for (let i = 0; i < bytes.length; i += 100_000) {
    h.feed(bytes.subarray(i, i + 100_000));
    if (i % 1_000_000 === 0) await s.idle();
  }
  await s.idle();
}

describe("Rallyetag", () => {
  test("ganzer Tag ohne Eingriff: sechs Zeiten, Differenz, Referenz, Rohdaten", async () => {
    const day = dayOf("standard");
    const store = await setup(day);
    const session = new StageSession({ store });
    const t = createSimTransport(day.samples, { speed: 1 });
    await session.arm(day.rally.id, { mode: "sim", transport: t });
    const shown: Array<[string | null, number | null, string | null]> = [];
    for (const truth of day.truth) {
      t.seek(truth.launchMs + 30_000);
      await session.idle();
      expect(session.getState().phase).toBe("on-stage");
      expect(session.getState().stageId).toBe(truth.stageId);
      t.seek(truth.finishMs + 1000);
      const f = session.getState().lastFinish!;
      shown.push([f.stageId, f.deltaMs, f.deltaTo]);
      t.seek(truth.finishMs + 15_000);
      await session.idle();
    }
    t.seek(t.toMs);
    await session.stop();
    const runs = await race(store, day.rally.id);
    expect(runs.length).toBe(6);
    expectTruth(day, runs);
    expect(shown.map((x) => x[0])).toEqual(day.truth.map((x) => x.stageId));
    expect(shown.map((x) => x[2])).toEqual([null, null, null, "WP 1", "WP 2", "WP 3"]);
    expect(shown[3][1]!).toBeCloseTo(runs[3].stageTimeMs! - runs[0].stageTimeMs!, -1);
    // Übernommene Referenz hat keine bereits gezeigte Zeit verändert.
    expect(runs.every((r) => !r.recut && !r.stale)).toBe(true);
    for (const c of await store.listCourses()) expect(c.reference).not.toBeNull();
    const recs = await store.listRecordings(day.rally.id);
    expect(recs.reduce((n, r) => n + r.bytes, 0)).toBe(day.samples.length * 100);
    expect(recs.every((r) => r.endedAt !== null)).toBe(true);
    expect(((await store.getRally(day.rally.id)) as StoredRally).armedAt).toBeNull();
    expect(session.getState().armed).toBe(false);
  }, 30_000);

  test("Funkloch über dem Start: WP gilt als gefahren, die folgenden bleiben richtig", async () => {
    const day = dayOf("standard");
    const store = await setup(day, "echt-4");
    const t = day.truth[0];
    const kept = day.samples.filter(
      (s) => s.tMs < t.launchMs - 200_000 || s.tMs > t.launchMs + 45_000,
    );
    let session = new StageSession({ store, now: () => day.samples[0].tMs });
    let h = hand();
    await session.arm("echt-4", h.binding);
    const bytes = toUbxStream(kept);
    const half = Math.floor(bytes.length * 0.2);
    await feedAll(h, session, bytes.subarray(0, half));
    await session.flush();
    session.dispose();
    session = new StageSession({ store, now: () => day.samples[0].tMs });
    h = hand();
    await session.resume(h.binding);
    await feedAll(h, session, bytes.subarray(half));
    await session.stop();
    const runs = await race(store, "echt-4");
    expect(runs.map((r) => r.stageId)).toEqual(day.truth.map((x) => x.stageId));
    expect(runs[0].flags).toContain("start-missing");
    expect(runs[0].driveTimeMs).toBeNull();
    expect(Math.abs(runs[0].finishMs! - t.finishMs)).toBeLessThan(500);
    expectTruth({ ...day, truth: day.truth.slice(1) }, runs);
    expect(await session.recutRally("echt-4")).toMatchObject({ changed: 0, added: 0, removed: 0 });
  }, 30_000);

  test("Neustart mitten in WP 2 und WP 5 ändert nichts", async () => {
    const day = dayOf("standard");
    const bytes = toUbxStream(day.samples, { seed: 3 });
    const at = (t: number) =>
      Math.floor(
        ((t - day.samples[0].tMs) / (day.samples.at(-1)!.tMs - day.samples[0].tMs)) * bytes.length,
      );
    const cuts = [
      0,
      at(day.truth[1].launchMs + 60_000),
      at(day.truth[4].launchMs + 90_000) + 37,
      bytes.length,
    ];

    const run = async (parts: number[]) => {
      const id = "echt-1";
      const store = await setup(day, id);
      let session!: StageSession;
      for (let i = 0; i + 1 < parts.length; i++) {
        session = new StageSession({ store, now: () => day.samples[0].tMs });
        const h = hand();
        if (i === 0) await session.arm(id, h.binding);
        else expect(await session.resume(h.binding)).toBe(true);
        if (i > 0) expect(session.getState().phase).toBe("on-stage");
        await feedAll(h, session, bytes.subarray(parts[i], parts[i + 1]));
        // Absturz: höchstens das letzte ungesicherte Stück fehlt; hier sauber gesichert.
        await session.flush();
        if (i + 2 < parts.length) session.dispose();
      }
      await session.stop();
      return race(store, id);
    };
    const a = await run([0, bytes.length]);
    const b = await run(cuts);
    expectTruth(day, b);
    expect(b.map(noSamples)).toEqual(a.map(noSamples));
  }, 60_000);

  test("Strecken ohne Länge (bei der Besichtigung gesetzt)", async () => {
    const day = dayOf("standard");
    const store = await setup(day);
    for (const c of day.courses)
      await store.saveCourse({ ...c, lengthM: c.kind === "circuit" ? c.lengthM : null });
    const session = new StageSession({ store });
    const h = hand();
    await session.arm(day.rally.id, h.binding);
    await feedAll(h, session, toUbxStream(day.samples));
    await session.stop();
    expectTruth(day, await race(store, day.rally.id));
  }, 30_000);
});

describe("Nachträglich", () => {
  async function driven() {
    const day = dayOf("standard");
    const store = await setup(day);
    const session = new StageSession({ store });
    const h = hand();
    await session.arm(day.rally.id, h.binding);
    await feedAll(h, session, toUbxStream(day.samples));
    await session.stop();
    return { day, store, session, runs: await race(store, day.rally.id) };
  }

  test("neu auswerten ist wiederholbar und achtet Eingaben und Löschungen", async () => {
    const { day, store, session, runs } = await driven();
    await session.setOfficialResult(runs[0].id, 233_800);
    await session.deleteRun(runs[1].id);
    await session.assignRun(runs[3].id, "wp1");
    const sum = await session.recutRally(day.rally.id);
    expect(sum).toMatchObject({ changed: 0, added: 0, removed: 0, stale: 0 });
    const after = await race(store, day.rally.id);
    expect(after.length).toBe(5);
    expect(after.find((r) => r.id === runs[0].id)?.officialResultMs).toBe(233_800);
    expect(after.find((r) => r.id === runs[3].id)?.stageId).toBe("wp1");
    expect(after.find((r) => r.id === runs[1].id)).toBeUndefined();
    expect(session.assignRun(runs[0].id, "wp3")).rejects.toThrow("WP 3");
  }, 30_000);

  test("verschobene Ziellinie: alle Läufe aller Jahre neu, alte Zeit bleibt sichtbar", async () => {
    const { day, store, session, runs } = await driven();
    const next = dayOf("naechstes-jahr", 2);
    // Zweite Rallye ohne Rohdaten, dieselbe Strecke wie im Vorjahr.
    await store.saveRally(next.rally);
    const h = hand();
    await session.arm(next.rally.id, h.binding);
    await feedAll(h, session, toUbxStream(next.samples));
    await session.stop();
    for (const r of await store.listRecordings(next.rally.id)) await store.deleteRecording(r.id);
    const id = runs[0].courseId;
    const course = (await store.getCourse(id))!;
    const before = (await store.listRunsByCourse(id)) as StoredRun[];
    expect(before.length).toBe(4);
    const p = movePoint(course.finish.lat, course.finish.lon, course.finish.headingDeg! + 180, 40);
    const sum = await session.saveCourse({ ...course, finish: { ...course.finish, ...p } });
    expect(sum).toMatchObject({ changed: 4, stale: 0 });
    const after = (await store.listRunsByCourse(id)) as StoredRun[];
    after.forEach((r, i) => {
      const d = before[i].stageTimeMs! - r.stageTimeMs!;
      expect(d).toBeGreaterThan(600);
      expect(d).toBeLessThan(6000);
      expect(r.recut?.prevStageTimeMs).toBe(before[i].stageTimeMs);
    });
    expect(day.rally.id).not.toBe(next.rally.id);
  }, 60_000);

  test("Löschen lässt sich rückgängig machen, auch über eine Neuauswertung hinweg", async () => {
    const { day, store, session, runs } = await driven();
    const undo = await session.deleteRun(runs[2].id);
    await session.recutRally(day.rally.id);
    expect((await race(store, day.rally.id)).length).toBe(5);
    await undo();
    const back = (await store.getRun(runs[2].id)) as StoredRun;
    expect(back.stageTimeMs).toBe(runs[2].stageTimeMs);
    expect(back.samples.length).toBeGreaterThan(5000);
    expect(((await store.getRally(day.rally.id)) as StoredRally).deletedRuns).toEqual([]);
    expect(await session.recutRally(day.rally.id)).toMatchObject({ added: 0, removed: 0 });
    expect((await race(store, day.rally.id)).length).toBe(6);
  }, 30_000);

  test("Linie an die gefahrene Stelle legen ändert die Zeit nicht", async () => {
    const { store, session, runs } = await driven();
    for (const which of ["finish", "start"] as const) await session.moveLineTo(runs[0].id, which);
    const after = (await store.getRun(runs[0].id)) as StoredRun;
    expect(Math.abs(after.stageTimeMs! - runs[0].stageTimeMs!)).toBeLessThan(40);
    const c = (await store.getCourse(runs[0].courseId))!;
    expect(c.finish.source).toBe("track");
    expect(c.reference).not.toBeNull();
  }, 30_000);

  test("Ziellinie nach offiziellen Zeiten ausrichten", async () => {
    const { store, session, runs } = await driven();
    // Zeitnahme steht 12 m weiter hinten als in den Unterlagen.
    for (const r of [runs[0], runs[3]])
      await session.setOfficialResult(
        r.id,
        r.stageTimeMs! + (12 / (r.finishSpeedKmh! / 3.6)) * 1000,
      );
    const cal = (await session.previewCalibration(runs[0].courseId))!;
    expect(cal.usedRuns).toBe(2);
    expect(cal.shiftM).toBeGreaterThan(10);
    expect(cal.shiftM).toBeLessThan(14);
    expect((await session.applyCalibration(cal.course)).changed).toBe(2);
    const r = (await store.getRun(runs[0].id)) as StoredRun;
    expect(Math.abs(r.stageTimeMs! - r.officialResultMs!)).toBeLessThan(80);
  }, 30_000);
});

describe("iPhone", () => {
  test("holt Rohdaten stückweise nach und schneidet die Läufe daraus", async () => {
    const day = dayOf("standard");
    const id = "echt-2";
    const store = await setup(day, id);
    const all = toUbxStream(day.samples, { seed: 5 });
    let size = 0;
    let reads = 0;
    let armed = false;
    const events: string[] = [];
    let configured: {
      previousBest?: Record<string, number>;
      completedStageIds?: string[];
      completedRuns?: Array<{ stageId: string; finishMs: number; timeMs: number | null }>;
      completedUntilMs?: number;
    } = {};
    const plugin = {
      async configure(o: { configJson: string }) {
        configured = JSON.parse(o.configJson);
      },
      async start() {
        armed = true;
      },
      async stop() {
        armed = false;
      },
      async getStatus() {
        return {
          ...OFF_STATUS,
          state: armed ? "live" : "off",
          armed,
          snapshotJson: null,
          recentEventsJson: `[${events.join(",")}]`,
        };
      },
      async listRecordings() {
        return {
          recordings: [{ name: "dragy-x.ubx", startedMs: day.samples[0].tMs, bytes: size }],
        };
      },
      async readRecording(o: { offset: number; length: number }) {
        reads++;
        const b = all.subarray(o.offset, Math.min(size, o.offset + o.length));
        return { base64: Buffer.from(b).toString("base64"), eof: o.offset + b.length >= size };
      },
      async deleteRecording() {},
      async openSettings() {},
      async addListener() {
        return { remove: async () => undefined };
      },
    } as unknown as StageRecorderPlugin;
    const session = new StageSession({ store, now: () => day.samples[0].tMs });
    const at = (t: number) =>
      Math.floor(
        ((t - day.samples[0].tMs) / (day.samples.at(-1)!.tMs - day.samples[0].tMs)) * all.length,
      );
    await session.arm(id, { mode: "native", transport: createNativeTransport(plugin), plugin });
    await session.syncNative();
    expect(configured.previousBest).toEqual({});
    expect(configured).toMatchObject({ completedRuns: [], completedUntilMs: 0 });
    // Vor dem ersten Abgleich weiß die Oberfläche nicht, was im Hintergrund fertig wurde.
    const early = configured.completedStageIds;
    expect(early === undefined || early.length === 0).toBe(true);
    // Handy war gesperrt, WP 1–3 sind gefahren, WP 4 läuft gerade.
    size = at(day.truth[3].launchMs + 60_000);
    await session.syncNative();
    let runs = await race(store, id);
    expect(runs.map((r) => [r.stageId, r.status])).toEqual([
      ["wp1", "complete"],
      ["wp2", "complete"],
      ["wp3", "complete"],
    ]);
    const done = reads;
    await session.syncNative();
    expect(reads).toBe(done); // nichts doppelt geladen
    size = all.length;
    await session.syncNative();
    runs = await race(store, id);
    expect(runs.length).toBe(6);
    expectTruth(day, runs);
    expect((await store.getRun(runs[5].id))!.samples.length).toBeGreaterThan(5000);
    // Löschen und Rückgängig melden der nativen Seite den verbindlichen Stand.
    const undo = await session.deleteRun(runs[5].id);
    expect(configured.completedStageIds?.toSorted()).toEqual(["wp1", "wp2", "wp3", "wp4", "wp5"]);
    expect(configured.completedRuns?.map((r) => r.stageId)).toEqual(
      expect.arrayContaining(["wp1", "wp5"]),
    );
    expect(configured.completedRuns?.length).toBe(5);
    // Auch ein gelöschter Lauf ist hier schon bekannt.
    expect(configured.completedUntilMs).toBe(runs[5].finishMs!);
    await undo();
    expect(configured.completedStageIds?.length).toBe(6);
    expect(configured.completedRuns?.find((r) => r.stageId === "wp6")).toMatchObject({
      finishMs: runs[5].finishMs,
      timeMs: runs[5].stageTimeMs,
    });
    await session.assignRun(runs[5].id, null);
    expect(configured.completedRuns?.some((r) => r.stageId === null)).toBe(true);
    await session.assignRun(runs[5].id, "wp6");
    const bytes = (await store.listRecordings(id)).reduce((n, r) => n + r.bytes, 0);
    expect(bytes).toBe(all.length);
    await session.stop();
    expect(armed).toBe(false);
  }, 60_000);
});

test("Simuliertes entfernen lässt echte Rallyes stehen", async () => {
  const day = dayOf("standard");
  const store = await setup(day);
  const real: Rally = { ...day.rally, id: "echt-3", name: "Echt", stages: [] };
  await store.saveRally(real);
  const session = new StageSession({ store });
  const h = hand();
  await session.arm(day.rally.id, h.binding);
  h.feed(toUbxStream(day.samples.slice(0, 5000)));
  await session.removeSimulated();
  expect((await store.listRallies()).map((r) => r.id)).toEqual(["echt-3"]);
  expect(await store.listCourses()).toEqual([]);
  expect(await store.listRecordings()).toEqual([]);
});

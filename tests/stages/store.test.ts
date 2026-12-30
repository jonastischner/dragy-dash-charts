import { describe, expect, test } from "bun:test";
import { analyzeRecording } from "../../src/lib/stages/engine";
import { decodeUbxChunks, writeUbxFile } from "../../src/lib/stages/io";
import { simulateRallyDay } from "../../src/lib/stages/sim";
import { createStageStore, type StoreChange } from "../../src/lib/stages/store";

// Arbeitsspeicher-Variante; dieselben Abläufe gegen echtes IndexedDB prüft browser/video-store.mjs.
const y1 = simulateRallyDay({ seed: 1, scenario: "standard", year: 2026 });
const y2 = simulateRallyDay({ seed: 2, scenario: "naechstes-jahr", year: 2027 });
const cut = (d: typeof y1) =>
  analyzeRecording(d.samples, { rally: d.rally, courses: d.courses, source: "sim" });
const runs1 = cut(y1);
const runs2 = cut(y2);

describe("Speicher", () => {
  test("Läufe einer Strecke über Rallyes und Jahre", async () => {
    const s = createStageStore();
    expect(await s.isPersistent()).toBe(false);
    const seen: StoreChange[] = [];
    const off = s.subscribe((c) => seen.push(c));
    for (const r of [y2.rally, y1.rally]) await s.saveRally(r);
    for (const c of y1.courses) await s.saveCourse(c);
    await s.saveRuns([...runs2, ...runs1]);
    const id = y1.courses[0].id;
    const list = await s.listRunsByCourse(id);
    const want = [...runs1, ...runs2]
      .filter((r) => r.courseId === id)
      .sort((a, b) => a.launchMs - b.launchMs);
    expect(list.map((r) => r.id)).toEqual(want.map((r) => r.id));
    expect(new Set(list.map((r) => r.rallyId)).size).toBe(2);
    expect(list[0].samples.length).toBe(0);
    const full = (await s.getRun(list[0].id))!;
    expect(full.samples.length).toBe(want[0].samples.length);
    expect(full.finishMs).toBe(want[0].finishMs);
    expect(seen.map((c) => c.kind)).toContain("runs");
    off();
    const n = seen.length;
    await s.deleteRun(list[0].id);
    expect(seen.length).toBe(n);
    expect(await s.getRun(list[0].id)).toBeNull();
  });

  test("offizielle Zeit nachtragen lässt Messpunkte unberührt, auch gleichzeitig", async () => {
    const s = createStageStore("memory");
    await s.saveRun(runs1[0]);
    await Promise.all([
      s.updateRun(runs1[0].id, { officialResultMs: 233_100 }),
      s.updateRun(runs1[0].id, { label: "WP 1" }),
    ]);
    const r = (await s.getRun(runs1[0].id))!;
    expect(r.officialResultMs).toBe(233_100);
    expect(r.label).toBe("WP 1");
    expect(r.samples.length).toBe(runs1[0].samples.length);
    expect(await s.updateRun("fehlt", { label: "x" })).toBeNull();
  });

  test("Rohaufnahme: Stücke in Reihenfolge, auch ohne Abschluss lesbar", async () => {
    const s = createStageStore("memory");
    const rec = await s.createRecording({ rallyId: "r1", deviceName: "DRG70" });
    const src = y1.samples.slice(0, 5000);
    const bytes = writeUbxFile(src);
    const buf = new Uint8Array(3331);
    const jobs: Promise<unknown>[] = [];
    // Derselbe Puffer wird wiederverwendet und nicht gewartet, wie im Live-Betrieb.
    for (let i = 0; i < bytes.length; i += buf.length) {
      const part = bytes.subarray(i, i + buf.length);
      buf.set(part);
      jobs.push(
        s.appendRecordingChunk(rec.id, buf.subarray(0, part.length), { firstMs: i, lastMs: i + 1 }),
      );
    }
    await Promise.all(jobs);
    expect(Buffer.compare(await s.readRecording(rec.id), bytes)).toBe(0);
    const meta = (await s.getRecording(rec.id))!;
    expect(meta.endedAt).toBeNull();
    expect(meta.bytes).toBe(bytes.length);
    expect(meta.firstMs).toBe(0);
    expect((await decodeUbxChunks(s.readRecordingChunks(rec.id))).samples.length).toBe(5000);
    await s.finishRecording(rec.id);
    expect((await s.listRecordings("r1"))[0].endedAt).not.toBeNull();
    await s.deleteRecording(rec.id);
    await expect(s.readRecording(rec.id)).rejects.toThrow();
  });

  test("Videos und Sicherung", async () => {
    const a = createStageStore("memory");
    await a.saveRally(y1.rally);
    for (const c of y1.courses) await a.saveCourse(c);
    await a.saveRuns(runs1);
    const v = await a.saveVideo({ runId: runs1[0].id, fileName: "VID.mp4" });
    await a.saveVideo({ ...v, offsetMs: 42, syncMethod: "launch" });
    expect((await a.listVideos(runs1[0].id)).map((x) => x.offsetMs)).toEqual([42]);
    const json = await a.exportBackup();
    const b = createStageStore("memory");
    expect((await b.importBackup(json)).added).toEqual({
      rallies: 1,
      courses: y1.courses.length,
      runs: runs1.length,
    });
    const second = await b.importBackup(json);
    expect(second.added).toEqual({ rallies: 0, courses: 0, runs: 0 });
    expect((await b.getRun(runs1[1].id))!.samples.length).toBe(runs1[1].samples.length);
    // Nachtrag aus der Sicherung darf vorhandene Messpunkte nicht leeren.
    await a.updateRun(runs1[0].id, { officialResultMs: 1 });
    expect((await b.importBackup(await a.exportBackup())).updated.runs).toBe(1);
    expect((await b.getRun(runs1[0].id))!.samples.length).toBe(runs1[0].samples.length);
    await b.deleteRally(y1.rally.id, { withRuns: true });
    expect((await b.listRuns()).length).toBe(0);
    expect((await b.listCourses()).length).toBe(y1.courses.length);
  });
});

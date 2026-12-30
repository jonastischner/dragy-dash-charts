import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptRun, compareRuns } from "../../src/lib/stages/align";
import { analyzeRecording } from "../../src/lib/stages/engine";
import { simulateRallyDay } from "../../src/lib/stages/sim";
import type { ScenarioId } from "../../src/lib/stages/sim";
import { coverRect, outputSize, sideBySideTimeMap } from "../../src/lib/stages/video/render";
import {
  drawOverlay,
  formatDelta,
  formatStageTime,
  overlayStateAt,
  type Ctx2D,
} from "../../src/lib/stages/video/overlay";
import {
  checkTwoMarks,
  guessOffsets,
  nudgeOffset,
  offsetFromFinish,
  offsetFromLaunch,
  readVideoMeta,
  type VideoMeta,
} from "../../src/lib/stages/video/sync";

const load = (scenario: ScenarioId) => {
  const d = simulateRallyDay({ seed: 1, scenario });
  const runs = analyzeRecording(d.samples, { rally: d.rally, courses: d.courses, source: "sim" });
  const c0 = d.courses[0];
  const pair = runs.filter(
    (r) => r.courseId === c0.id && r.kind === "race" && r.status === "complete",
  );
  return { d, runs, pair, course: adoptRun(c0, pair[0]) };
};
const std = load("standard");
const [wp1, wp4] = std.pair;

describe("Zuordnung Video ↔ GPS", () => {
  const meta = (o: Partial<VideoMeta>): VideoMeta => ({
    fileName: "",
    sizeBytes: 1,
    lastModified: null,
    durationMs: 330_000,
    width: 1920,
    height: 1080,
    rotationDeg: 0,
    fps: 30,
    videoCodec: "avc1",
    audioCodec: "mp4a",
    creationMs: null,
    quickTimeCreationMs: null,
    make: null,
    model: null,
    ...o,
  });
  const T0 = wp4.launchMs - 40_000; // wahrer Aufnahmebeginn
  const tz = { tzOffsetMin: 120 };
  const best = (m: Partial<VideoMeta>) => guessOffsets(meta(m), std.runs, tz)[0];
  const okay = (c: ReturnType<typeof best>) => {
    expect(c.runId).toBe(wp4.id);
    expect(Math.abs(c.offsetMs - T0)).toBeLessThan(1500);
  };

  test("iPhone mit Zeitzone", () => {
    const c = best({ quickTimeCreationMs: T0 });
    okay(c);
    expect(c.confidence).toBeGreaterThan(0.8);
  });
  test("Kamera schreibt Ortszeit als UTC", () => {
    const c = best({ creationMs: T0 + 120 * 60_000 });
    okay(c);
    expect(c.reason).toContain("Ortszeit");
  });
  test("Zeitstempel = Ende der Aufnahme", () => okay(best({ creationMs: T0 + 330_000 })));
  test("Insta360-Dateiname (Ortszeit) stützt mvhd", () => {
    const local = new Date(T0 + 120 * 60_000).toISOString().replace(/[-:T]/g, "");
    const name = `VID_${local.slice(0, 8)}_${local.slice(8, 14)}_00_012.mp4`;
    const one = best({ fileName: name });
    okay(one);
    const both = best({ fileName: name, creationMs: Math.floor(T0 / 1000) * 1000 });
    okay(both);
    expect(both.confidence).toBeGreaterThan(one.confidence);
    expect(both.sources.length).toBe(2);
  });
  test("falsche Uhr um volle Stunden: Kandidat mit geringem Vertrauen", () => {
    const c = guessOffsets(meta({ creationMs: T0 - 7 * 3_600_000 }), std.runs, tz);
    const hit = c.find((x) => x.runId === wp4.id && Math.abs(x.offsetMs - T0) < 1500)!;
    expect(hit).toBeDefined();
    expect(hit.confidence).toBeLessThan(0.35);
  });
  test("Export-Zeitstempel Tage später: nichts behaupten", () => {
    expect(guessOffsets(meta({ creationMs: T0 + 3 * 86_400_000 }), std.runs, tz)).toEqual([]);
  });
  test("genaue Marken, Feinjustage, Kontrolle", () => {
    expect(offsetFromLaunch(wp4, 40_000)).toBe(T0);
    expect(offsetFromFinish(wp4, wp4.finishMs! - T0)).toBeCloseTo(T0, 6);
    expect(nudgeOffset(1000, 1, 25)).toBe(1040);
    expect(checkTwoMarks(wp4, 40_000, wp4.finishMs! - T0 + 20, 30).ok).toBe(true);
    expect(checkTwoMarks(wp4, 40_000, wp4.finishMs! - T0 + 900, 30).ok).toBe(false);
  });
});

const ff = Bun.which("ffmpeg");
describe.skipIf(!ff)("MP4-Kopfdaten", () => {
  const dir = mkdtempSync(join(tmpdir(), "wpv-"));
  const make = (name: string, args: string[]) => {
    const f = join(dir, name);
    const r = Bun.spawnSync([
      ff!,
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=s=640x360:r=30000/1001:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=d=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      ...args,
      f,
    ]);
    if (!existsSync(f)) throw new Error(r.stderr.toString());
    return f;
  };
  /** Zählt, wie viel wirklich gelesen wird. */
  const spy = (f: string) => {
    const b = Bun.file(f);
    const stat = { bytes: 0 };
    const p = new Proxy(b, {
      get(t, k) {
        if (k === "slice")
          return (a: number, e: number) => ((stat.bytes += Math.min(e, t.size) - a), t.slice(a, e));
        if (k === "arrayBuffer")
          return () => {
            throw new Error("ganze Datei gelesen");
          };
        const v = Reflect.get(t, k, t);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    return { file: p as unknown as File, stat, size: b.size };
  };

  test("moov am Ende, creation_time, Bildrate, nur Kopf gelesen", async () => {
    const f = make("end.mp4", ["-metadata", "creation_time=2026-04-18T12:35:12Z"]);
    const { file, stat, size } = spy(f);
    const m = await readVideoMeta(file);
    expect(m.creationMs).toBe(Date.UTC(2026, 3, 18, 12, 35, 12));
    expect([m.width, m.height, m.videoCodec, m.audioCodec]).toEqual([640, 360, "avc1", "mp4a"]);
    expect(m.fps).toBeCloseTo(29.97, 2);
    expect(m.durationMs!).toBeCloseTo(2000, -2);
    expect(stat.bytes).toBeLessThan(size / 2);
  });
  test("MOV mit Apple-creationdate und Drehung", async () => {
    const a = make("a.mov", [
      "-movflags",
      "use_metadata_tags",
      "-metadata",
      "com.apple.quicktime.creationdate=2026-04-18T14:35:12+0200",
      "-metadata",
      "com.apple.quicktime.model=iPhone 17 Pro",
    ]);
    const b = join(dir, "rot.mov");
    Bun.spawnSync([
      ff!,
      "-y",
      "-v",
      "error",
      "-display_rotation",
      "90",
      "-i",
      a,
      "-c",
      "copy",
      "-movflags",
      "use_metadata_tags",
      "-map_metadata",
      "0",
      b,
    ]);
    const m = await readVideoMeta(spy(b).file);
    expect(m.quickTimeCreationMs).toBe(Date.UTC(2026, 3, 18, 12, 35, 12));
    expect(m.model).toBe("iPhone 17 Pro");
    expect([m.width, m.height]).toEqual([360, 640]);
    rmSync(dir, { recursive: true });
  });
  test("große Datei > 4 GB: 64-Bit-Boxgröße, ohne sie zu laden", async () => {
    // ftyp + mdat (6 GB, nur behauptet) + moov aus einer echten Datei wäre zu groß → Attrappe.
    const head = new Uint8Array(40);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, 16);
    head.set(new TextEncoder().encode("ftypisom"), 4);
    dv.setUint32(16, 1);
    head.set(new TextEncoder().encode("mdat"), 20);
    const mdat = 6_000_000_000;
    dv.setBigUint64(24, BigInt(mdat));
    const mvhd = new Uint8Array(8 + 108);
    const mv = new DataView(mvhd.buffer);
    mv.setUint32(0, 116);
    mvhd.set(new TextEncoder().encode("mvhd"), 4);
    mv.setUint32(12, 2_082_844_800 + 1_776_515_712);
    mv.setUint32(20, 1000);
    mv.setUint32(24, 90_000);
    const moov = new Uint8Array(124);
    new DataView(moov.buffer).setUint32(0, 124);
    moov.set(new TextEncoder().encode("moov"), 4);
    moov.set(mvhd, 8);
    const at = 16 + mdat;
    const file = {
      name: "gross.mp4",
      lastModified: 0,
      size: at + 124,
      slice: (a: number, e: number) =>
        new Blob([a >= at ? moov.slice(a - at, e - at) : head.slice(a, e)]),
    } as unknown as File;
    const m = await readVideoMeta(file);
    expect(m.durationMs).toBe(90_000);
    expect(m.creationMs).toBe(1_776_515_712_000);
  });
  test("kein Video", async () => {
    await expect(readVideoMeta(new File(["hallo welt, kein video"], "x.mp4"))).rejects.toThrow(
      "MP4",
    );
  });
});

describe("Stand der Einblendung", () => {
  test("Uhren: vor dem Start, unterwegs, eingefroren im Ziel", () => {
    const at = (t: number) => overlayStateAt(wp4, wp1, std.course, t);
    const pre = at(wp4.officialStartMs! - 3000);
    expect(pre.phase).toBe("pre");
    expect(pre.countdownMs).toBe(3000);
    const wait = at(wp4.officialStartMs! + 100);
    expect(wait.stageMs).toBe(100);
    expect(wait.driveMs).toBe(0);
    const fin = at(wp4.finishMs! + 4000);
    expect(fin.phase).toBe("finished");
    expect(fin.stageMs).toBeCloseTo(wp4.stageTimeMs!, 6);
    expect(fin.driveMs).toBeCloseTo(wp4.driveTimeMs!, 6);
    expect(fin.deltaMs).toBeCloseTo(wp4.stageTimeMs! - wp1.stageTimeMs!, 6);
    expect(fin.progress).toBe(1);
  });

  for (const sc of ["standard", "rundkurs"] as ScenarioId[])
    test(`Differenz gleich dem Diagramm (${sc})`, () => {
      const { d, runs } = load(sc);
      for (const c of d.courses) {
        const [a, b] = runs.filter(
          (r) => r.courseId === c.id && r.status === "complete" && r.kind === "race",
        );
        if (!b) continue;
        const cc = adoptRun(c, a);
        const cmp = compareRuns(cc, [a, b], { baseRunId: a.id, zero: "launch" });
        const bb = cmp.runs.find((r) => r.runId === b.id)!;
        let max = 0;
        for (let i = 10; i < bb.distM.length - 1; i++) {
          const st = overlayStateAt(b, a, cc, b.launchMs + bb.elapsedMs[i], { zero: "launch" });
          max = Math.max(max, Math.abs(st.deltaMs! - cmp.deltaMs[b.id][i]));
        }
        console.log(`${c.name}: größte Abweichung zum Diagramm ${max.toFixed(1)} ms`);
        expect(max).toBeLessThan(25);
      }
    });

  test("ortsgleiche Zuordnung: gleicher Ort auf wenige Meter, Zeit läuft nie rückwärts", () => {
    const map = sideBySideTimeMap(wp1, wp4, std.course, "distance");
    let prev = -Infinity;
    let worst = 0;
    const ip = (r: typeof wp1, t: number) => {
      const i = Math.max(
        1,
        r.samples.findIndex((s) => s.tMs >= t),
      );
      const [p, q] = [r.samples[i - 1], r.samples[i]];
      const f = Math.min(1, Math.max(0, (t - p.tMs) / (q.tMs - p.tMs)));
      return [p.lat + (q.lat - p.lat) * f, p.lon + (q.lon - p.lon) * f];
    };
    for (let t = wp1.launchMs - 3000; t < wp1.finishMs! + 3000; t += 40) {
      const tb = map(t);
      expect(tb).toBeGreaterThanOrEqual(prev);
      prev = tb;
      if (t > wp1.launchMs && t < wp1.finishMs!) {
        const [a, b] = [ip(wp1, t), ip(wp4, tb)];
        worst = Math.max(
          worst,
          Math.hypot(
            (a[0] - b[0]) * 111_200,
            (a[1] - b[1]) * 111_200 * Math.cos((a[0] * Math.PI) / 180),
          ),
        );
      }
    }
    console.log(`Ortsgleich: größter Abstand A–B ${worst.toFixed(1)} m (inkl. Linienwahl quer)`);
    expect(worst).toBeLessThan(10);
    expect(map(wp1.finishMs!)).toBe(wp4.finishMs!);
  });

  test("abgebrochener Lauf und Lauf ohne Strecke zeichnen ohne Fehler", () => {
    const calls = { n: 0, nan: 0 };
    const ctx = new Proxy(
      {},
      {
        get: (_, k) => {
          if (k === "measureText") return (s: string) => ({ width: s.length * 10 });
          return (...a: unknown[]) => {
            calls.n++;
            if (a.some((x) => typeof x === "number" && !Number.isFinite(x))) calls.nan++;
            return { addColorStop() {} };
          };
        },
        set: () => true,
      },
    ) as unknown as Ctx2D;
    const half = {
      ...wp4,
      status: "aborted" as const,
      finishMs: null,
      driveTimeMs: null,
      stageTimeMs: null,
      officialStartMs: null,
      samples: wp4.samples.slice(0, 2500),
    };
    for (const [run, cmp, course] of [
      [wp1, half, std.course],
      [half, wp1, std.course],
      [half, null, null],
    ] as const)
      for (const size of [
        { width: 1280, height: 720 },
        { width: 2160, height: 3840 },
      ])
        for (let t = run.launchMs - 8000; t < run.launchMs + 260_000; t += 1777)
          drawOverlay(
            ctx,
            size,
            overlayStateAt(run, cmp, course, t, { labels: { number: "WP 1", compare: "WP 4" } }),
          );
    expect(calls.n).toBeGreaterThan(1000);
    expect(calls.nan).toBe(0);
  });

  test("Formate und Größen", () => {
    expect(formatStageTime(192_349, 1)).toBe("3:12,3");
    expect(formatStageTime(192_349, 2)).toBe("3:12,34");
    expect(formatStageTime(59_999, 1)).toBe("0:59,9");
    expect(formatDelta(-1234, 1)).toBe("\u22121,2");
    expect(formatDelta(20, 1)).toBe("±0,0");
    expect(outputSize(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(outputSize(1280, 720, 1080)).toEqual({ width: 1280, height: 720 });
    expect(outputSize(3840, 2160, 1080, "9:16")).toEqual({ width: 1080, height: 1920 });
    expect(outputSize(1920, 1080, 1080, "9:16")).toEqual({ width: 1080, height: 1920 });
    expect(coverRect(1920, 1080, 1080, 1920).w).toBeCloseTo(607.5, 3);
  });
});

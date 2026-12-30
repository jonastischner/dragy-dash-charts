// Läuft im Browser (gebündelt von video-run.mjs). Stellt globalThis.T bereit.
import { adoptRun } from "../../../src/lib/stages/align";
import { analyzeRecording } from "../../../src/lib/stages/engine";
import { simulateRallyDay } from "../../../src/lib/stages/sim";
import { createStageStore } from "../../../src/lib/stages/store";
import * as V from "../../../src/lib/stages/video";
import * as MB from "mediabunny";

// Kurze WP aus dem simulierten Tag: Ziel nach ~22 s Fahrt, ein Split. Läufe schneidet die echte Engine.
const day = simulateRallyDay({ seed: 1, scenario: "standard" });
const full = analyzeRecording(day.samples, {
  rally: day.rally,
  courses: day.courses,
  source: "sim",
});
const c0 = day.courses[0];
const longPair = full.filter((r) => r.courseId === c0.id && r.kind === "race");
const gateAt = (r, ms) => {
  const s = r.samples.find((x) => x.tMs >= r.launchMs + ms);
  return { lat: s.lat, lon: s.lon, headingDeg: s.headingDeg, halfWidthM: 25, source: "track" };
};
const shortCourse = {
  ...c0,
  finish: gateAt(longPair[0], 22_000),
  splits: [gateAt(longPair[0], 12_000)],
  lengthM: null,
  kind: "sprint",
};
const cut = longPair.map(
  (r) =>
    analyzeRecording(
      r.samples.filter((s) => s.tMs < r.launchMs + 32_000),
      {
        rally: { ...day.rally, stages: day.rally.stages.filter((s) => s.courseId === c0.id) },
        courses: [shortCourse],
        source: "sim",
      },
    )[0],
);
const [A, B] = cut;
const course = adoptRun(shortCourse, A);
// Auch die lange WP für realistische Standbilder.
const longCourse = adoptRun(
  { ...c0, splits: [gateAt(longPair[0], 70_000), gateAt(longPair[0], 150_000)] },
  longPair[0],
);
const withSplits = (r) => ({
  ...r,
  splits: longCourse.splits.map((g, i) => {
    let best = null;
    let bd = Infinity;
    for (const s of r.samples) {
      const d = (s.lat - g.lat) ** 2 + ((s.lon - g.lon) * 0.63) ** 2;
      if (s.tMs > r.launchMs && d < bd) [bd, best] = [d, s];
    }
    return { index: i, tMs: best.tMs, elapsedMs: best.tMs - r.launchMs };
  }),
});
const [LA, LB] = longPair.map(withSplits);

const LEAD_A = 8123; // ms Video vor dem Losrollen
const LEAD_B = 6040;
const offA = A.launchMs - LEAD_A;
const offB = B.launchMs - LEAD_B;
const labels = {
  number: "WP 1",
  title: "Dachsgrund",
  subtitle: "Rallye Nebelwald 2026 · BMW M3 E30",
  compare: "WP 4",
};

const get = async (n) => new File([await (await fetch(`/work/${n}`)).blob()], n);
const save = (n, blob) => fetch(`/save/${n}`, { method: "POST", body: blob });
const out = (r) => ({ ...r, blob: undefined, bytes: r.blob?.size });

/** Bildnummer aus den 12 Schwarz-Weiß-Feldern in der Bildmitte. */
function readCode(ctx, x, y, w, h) {
  let n = 0;
  for (let i = 0; i < 12; i++) {
    const px = ctx.getImageData(
      Math.round(x + w * (0.35 + (i + 0.5) * 0.025)),
      Math.round(y + h * 0.4),
      1,
      1,
    ).data;
    if (px[0] > 128) n |= 1 << i;
  }
  return n;
}

async function frameAt(blob, times) {
  const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  const res = [];
  for await (const s of new MB.VideoSampleSink(track).samplesAtTimestamps(times)) {
    const c = new OffscreenCanvas(s.displayWidth, s.displayHeight);
    const ctx = c.getContext("2d", { willReadFrequently: true });
    s.draw(ctx, 0, 0);
    res.push({ c, ctx, t: s.timestamp, w: c.width, h: c.height });
    s.close();
  }
  input.dispose();
  return res;
}

const T = (globalThis.T = {
  info: () => ({
    A: [A.status, A.driveTimeMs, A.stageTimeMs, A.splits.length],
    B: [B.status, B.driveTimeMs, B.stageTimeMs],
    leadA: LEAD_A,
    offA,
  }),
  support: () => V.checkRenderSupport(),

  async stage(name, src, opts = {}) {
    const file = await get(src);
    const prog = [];
    const t0 = performance.now();
    const r = await V.renderStageVideo({
      video: { file, offsetMs: offA, run: A },
      compareRun: B,
      course,
      labels,
      onProgress: (p) => prog.push(p.done),
      ...opts,
    });
    await save(name, r.blob);
    globalThis.last = r;
    return {
      ...out(r),
      ms: Math.round(performance.now() - t0),
      monotone: prog.every((p, i) => !i || p >= prog[i - 1]),
      lastProgress: prog.at(-1),
    };
  },

  /**
   * Gleichlauf messen: Bildnummer aus dem Export lesen → Quellbild k. Dann die Einblendung für
   * k−3…k+3 selbst darüberzeichnen; die kleinste Pixelabweichung zeigt, zu welchem Bild sie gehört.
   */
  async checkSync(src, fps, opts = {}) {
    const r = globalThis.last;
    const source = await get(src);
    const res = [];
    for (let i = 0; i < 12; i++) {
      const t = 1 + (r.durationMs / 1000 - 2) * (i / 11);
      const [o] = await frameAt(r.blob, [t]);
      const sc = Math.max(o.w / 1920, o.h / 1080);
      const k = readCode(o.ctx, (o.w - 1920 * sc) / 2, (o.h - 1080 * sc) / 2, 1920 * sc, 1080 * sc);
      const [s] = await frameAt(source, [(k + 0.5) / fps]);
      const box = [
        Math.round(o.w * 0.02),
        Math.round(o.h * 0.6),
        Math.round(o.w * 0.96),
        Math.round(o.h * 0.38),
      ];
      const want = o.ctx.getImageData(...box).data;
      const diffs = [];
      for (let d = -3; d <= 3; d++) {
        const c = new OffscreenCanvas(o.w, o.h);
        const x = c.getContext("2d", { willReadFrequently: true });
        const cr = V.coverRect(s.w, s.h, o.w, o.h);
        x.drawImage(s.c, cr.x, cr.y, cr.w, cr.h, 0, 0, o.w, o.h);
        const gps = offA + ((k + d) * 1000) / fps;
        V.drawOverlay(
          x,
          { width: o.w, height: o.h },
          V.overlayStateAt(A, B, course, gps, { labels }),
          opts.style,
        );
        const got = x.getImageData(...box).data;
        let e = 0;
        for (let q = 0; q < got.length; q += 4) e += Math.abs(got[q + 1] - want[q + 1]);
        diffs.push(e / (got.length / 4));
      }
      const best = diffs.indexOf(Math.min(...diffs)) - 3;
      const bare = (() => {
        // Gegenprobe: ohne Einblendung muss die Abweichung deutlich größer sein.
        const c = new OffscreenCanvas(o.w, o.h);
        const x = c.getContext("2d", { willReadFrequently: true });
        const cr = V.coverRect(s.w, s.h, o.w, o.h);
        x.drawImage(s.c, cr.x, cr.y, cr.w, cr.h, 0, 0, o.w, o.h);
        const got = x.getImageData(...box).data;
        let e = 0;
        for (let q = 0; q < got.length; q += 4) e += Math.abs(got[q + 1] - want[q + 1]);
        return e / (got.length / 4);
      })();
      // Bild k muss im Export genau an seiner Stelle liegen.
      const startS = Math.max(0, (Math.min(A.officialStartMs, A.launchMs) - 5000 - offA) / 1000);
      res.push({
        t: +o.t.toFixed(3),
        k,
        best,
        err: +diffs[best + 3].toFixed(2),
        bare: +bare.toFixed(1),
        shiftFrames: +((k / fps - startS - o.t) * fps).toFixed(2),
      });
    }
    return res;
  },

  async overlayOnly(name, opts = {}) {
    const r = await V.renderOverlayOnly({ run: A, compareRun: B, course, labels, ...opts });
    await save(name, r.blob);
    return out(r);
  },

  async side(name, a, b, opts = {}) {
    const r = await V.renderSideBySide({
      a: { file: await get(a), offsetMs: offA, run: A },
      b: { file: await get(b), offsetMs: offB, run: B },
      course,
      labelA: "WP 1 · 2026",
      labelB: "WP 4 · 2026",
      ...opts,
    });
    await save(name, r.blob);
    globalThis.last = r;
    return out(r);
  },

  /** Bildnummern beider Hälften lesen und mit der Soll-Zuordnung vergleichen. */
  async checkSide(align, fpsA, fpsB, vertical) {
    const r = globalThis.last;
    const map = V.sideBySideTimeMap(A, B, course, align);
    const res = [];
    for (let i = 0; i < 10; i++) {
      const t = 5.5 + (r.durationMs / 1000 - 8) * (i / 9);
      const [o] = await frameAt(r.blob, [t]);
      const [cw, ch] = vertical ? [o.w, o.h / 2] : [o.w / 2, o.h];
      // Quellen sind 16:9, die Hälften schneiden mittig aus.
      const code = (x0, y0) => {
        const cr = V.coverRect(1920, 1080, cw, ch);
        const k = cw / cr.w;
        return readCode(o.ctx, x0 - cr.x * k, y0 - cr.y * k, 1920 * k, 1080 * k);
      };
      const ka = code(0, 0);
      const kb = code(o.w - cw, o.h - ch);
      const wantB = ((map(offA + (ka * 1000) / fpsA) - offB) / 1000) * fpsB;
      res.push({ ka, kb, errB: +(kb + 0.5 - wantB).toFixed(2) });
    }
    return res;
  },

  /** Wie WKWebView vor createWritable(): Export über Blob-Stücke, Bildschirmsperre nicht verfügbar. */
  async withoutOpfs(name, src) {
    const proto = FileSystemFileHandle.prototype;
    const cw = proto.createWritable;
    delete proto.createWritable;
    try {
      return await T.stage(name, src);
    } finally {
      proto.createWritable = cw;
    }
  },
  async cancel(src) {
    const ac = new AbortController();
    const file = await get(src);
    try {
      await V.renderStageVideo({
        video: { file, offsetMs: offA, run: A },
        compareRun: B,
        course,
        signal: ac.signal,
        onProgress: (p) => p.frame === 20 && ac.abort(),
      });
      return "nicht abgebrochen";
    } catch (e) {
      return e.name;
    }
  },
  async errors(src) {
    const file = await get(src);
    const msg = async (f) =>
      f().then(
        () => "kein Fehler",
        (e) => e.message,
      );
    return [
      await msg(() =>
        V.renderStageVideo({ video: { file, offsetMs: offA + 1e7, run: A }, course }),
      ),
      await msg(() =>
        V.renderStageVideo({ video: { file: new Blob(["xx"]), offsetMs: offA, run: A }, course }),
      ),
    ];
  },

  /** Standbild auf gemalter Waldszene, um das Aussehen zu beurteilen. */
  async still(name, w, h, at, opts = {}) {
    const c = document.getElementById("c");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d");
    scene(x, w, h, opts.bright);
    const t =
      at === "pre"
        ? LA.officialStartMs - 3200
        : at === "finish"
          ? LA.finishMs + 1800
          : at === "split"
            ? LA.splits[0].tMs + 1500
            : LA.launchMs + at * 1000;
    const st = V.overlayStateAt(LA, opts.solo ? null : LB, longCourse, t, {
      labels: { ...labels, title: opts.title ?? labels.title },
    });
    if (opts.side)
      V.drawSideBySideOverlay(
        x,
        { width: w, height: h },
        st,
        V.overlayStateAt(
          LB,
          null,
          longCourse,
          V.sideBySideTimeMap(LA, LB, longCourse, "distance")(t),
        ),
        { labelA: "WP 1 · 2026", labelB: "WP 4 · 2026", align: "distance" },
      );
    else V.drawOverlay(x, { width: w, height: h }, st, opts.style);
    await save(name, await new Promise((r) => c.toBlob(r, "image/png")));
    const t0 = performance.now();
    for (let i = 0; i < 100; i++)
      V.drawOverlay(
        x,
        { width: w, height: h },
        V.overlayStateAt(LA, LB, longCourse, t + i * 40, { labels }),
      );
    return ((performance.now() - t0) / 100).toFixed(2) + " ms/Bild";
  },

  // ---- Speicher gegen echtes IndexedDB ----
  async store1() {
    const s = createStageStore();
    await s.saveRally(day.rally);
    for (const c of day.courses) await s.saveCourse(c);
    await s.saveRuns(full);
    const rec = await s.createRecording({ rallyId: day.rally.id });
    for (let i = 0; i < 40; i++)
      void s.appendRecordingChunk(rec.id, new Uint8Array(12_500).fill(i));
    await s.appendRecordingChunk(rec.id, new Uint8Array([1, 2, 3]));
    // Kein finishRecording: Seite wird gleich "abstürzen" (neu geladen).
    return { persistent: await s.isPersistent(), rec: rec.id };
  },
  async store2(id) {
    const s = createStageStore();
    const t0 = performance.now();
    const runs = await s.listRunsByRally(day.rally.id, { samples: true });
    const ms = performance.now() - t0;
    const t1 = performance.now();
    await s.listRuns();
    const headMs = performance.now() - t1;
    const raw = await s.readRecording(id);
    const rec = await s.getRecording(id);
    let ordered = true;
    for (let i = 0; i < 40; i++)
      ordered &&= raw[i * 12_500] === i && raw[i * 12_500 + 12_499] === i;
    await Promise.all([
      s.updateRun(runs[0].id, { officialResultMs: 7 }),
      s.updateRun(runs[0].id, { label: "x" }),
    ]);
    const r0 = await s.getRun(runs[0].id);
    const byCourse = (await s.listRunsByCourse(c0.id)).length;
    const imp = await s.importBackup(await s.exportBackup());
    await s.deleteRecording(id);
    // Verbindung verloren, wie iOS es im Hintergrund macht: Der nächste Zugriff muss neu öffnen.
    const orig = IDBDatabase.prototype.transaction;
    let broken = 0;
    const breakOnce = () => {
      IDBDatabase.prototype.transaction = function () {
        IDBDatabase.prototype.transaction = orig;
        broken++;
        throw new DOMException("Connection to Indexed Database server lost", "InvalidStateError");
      };
    };
    breakOnce();
    const afterLoss = (await s.listRallies()).length;
    const rec2 = await s.createRecording();
    breakOnce();
    await s.appendRecordingChunk(rec2.id, new Uint8Array([9, 9]));
    const chunkAfterLoss = (await s.readRecording(rec2.id)).length;
    return {
      runs: runs.length,
      points: runs.reduce((a, r) => a + r.samples.length, 0),
      loadMs: Math.round(ms),
      headMs: Math.round(headMs),
      samePoints: runs.every(
        (r) => r.samples.length === full.find((f) => f.id === r.id)?.samples.length,
      ),
      rawBytes: raw.length,
      ordered,
      endedAt: rec.endedAt,
      official: r0.officialResultMs,
      label: r0.label,
      r0Points: r0.samples.length,
      byCourse,
      addedAgain: imp.added,
      broken,
      afterLoss,
      chunkAfterLoss,
    };
  },
});

function scene(x, w, h, bright) {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sky = x.createLinearGradient(0, 0, 0, h * 0.5);
  sky.addColorStop(0, bright ? "#dfeaf5" : "#9fb9cf");
  sky.addColorStop(1, bright ? "#ffffff" : "#dde6e6");
  x.fillStyle = sky;
  x.fillRect(0, 0, w, h);
  for (let i = 0; i < 420; i++) {
    const side = rnd() < 0.5 ? -1 : 1;
    const z = rnd() ** 1.6;
    const px = w / 2 + side * w * (0.06 + z * 0.62);
    const hh = h * (0.1 + z * 0.75);
    x.fillStyle = `hsl(${95 + rnd() * 40}, ${22 + rnd() * 20}%, ${12 + rnd() * 20 + (1 - z) * 14}%)`;
    x.beginPath();
    x.moveTo(px, h * 0.52 - hh * 0.75);
    x.lineTo(px - hh * 0.16, h * 0.52 + hh * 0.2);
    x.lineTo(px + hh * 0.16, h * 0.52 + hh * 0.2);
    x.fill();
  }
  x.fillStyle = bright ? "#c9c6bd" : "#7d7a72";
  x.beginPath();
  x.moveTo(w * 0.47, h * 0.5);
  x.lineTo(w * 0.53, h * 0.5);
  x.lineTo(w * 1.15, h);
  x.lineTo(-w * 0.15, h);
  x.fill();
  for (let i = 0; i < 6000; i++) {
    const v = rnd();
    x.fillStyle = `rgba(${rnd() < 0.5 ? "0,0,0" : "255,255,255"}, 0.12)`;
    const y = h * (0.5 + 0.5 * v);
    x.fillRect(w / 2 + (rnd() - 0.5) * w * 1.3 * v, y, 1 + 5 * v, 1 + 3 * v);
  }
}
T.ready = true;

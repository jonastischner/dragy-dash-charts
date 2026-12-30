// ---------------------------------------------------------------------------
// Video mit eingebrannter Einblendung im Gerät exportieren: WebCodecs dekodiert und
// kodiert, mediabunny (MPL-2.0) liest und schreibt MP4. Der Ton wird unverändert kopiert.
// Nichts verlässt das Gerät. mediabunny wird erst beim Export nachgeladen.
//
// iOS: VideoDecoder/VideoEncoder gibt es ab Safari/WKWebView 16.4. AudioEncoder fehlt dort
// lange – deshalb Tonkopie statt Neukodierung. Während des Exports muss die App vorn bleiben.
// ---------------------------------------------------------------------------
import type { Input, InputVideoTrack, VideoSample } from "mediabunny";
import type { Course, StageRun } from "../types";
import {
  distanceTimeMap,
  drawOverlay,
  overlayStateAt,
  type Ctx2D,
  type OverlayLabels,
  type OverlaySize,
  type OverlayStateOptions,
  type OverlayStyleInput,
} from "./overlay";
import { drawSideBySideOverlay } from "./sideBySide";

type MB = typeof import("mediabunny");
const load = (): Promise<MB> => import("mediabunny");

// ------------------------------------------------------------- Unterstützung

export interface RenderSupport {
  ok: boolean;
  /** Anzeigetext, falls nicht möglich. */
  reason: string | null;
  /** Größte kurze Kante, die H.264 hier kodieren kann. */
  maxShortSide: 720 | 1080 | 1440 | 2160 | null;
}

export async function checkRenderSupport(): Promise<RenderSupport> {
  const no = (reason: string): RenderSupport => ({ ok: false, reason, maxShortSide: null });
  if (typeof VideoEncoder === "undefined" || typeof VideoDecoder === "undefined")
    return no(
      "Dieses Gerät kann keine Videos in der App exportieren. Nötig ist iOS 16.4 oder neuer bzw. ein aktueller Browser.",
    );
  const { canEncodeVideo } = await load();
  let max: RenderSupport["maxShortSide"] = null;
  for (const s of [720, 1080, 1440, 2160] as const)
    if (await canEncodeVideo("avc", { width: Math.round((s * 16) / 18) * 2, height: s })) max = s;
  return max
    ? { ok: true, reason: null, maxShortSide: max }
    : no("Dieses Gerät kann kein H.264-Video schreiben.");
}

// ------------------------------------------------------------------ Optionen

export type OutputAspect = "source" | "16:9" | "9:16" | "1:1";

export interface RenderProgress {
  /** 0–1. */
  done: number;
  frame: number;
  etaMs: number | null;
}

export interface RenderOptions {
  /** Kurze Kante in Pixeln, nie größer als das Original. Standard 1080. */
  shortSide?: number;
  /** Bildausschnitt, mittig beschnitten. Standard: wie Original. */
  aspect?: OutputAspect;
  /** Bilder pro Sekunde begrenzen (z. B. 60 → 30). Standard: wie Original. */
  maxFps?: number;
  /** Bit pro Sekunde. Standard: passend zu Größe und Bildrate. */
  bitrate?: number;
  /** Vor-/Nachlauf um die WP, Standard 5 s. */
  padBeforeMs?: number;
  padAfterMs?: number;
  /** Ton mitnehmen (Standard ja). */
  audio?: boolean;
  onProgress?: (p: RenderProgress) => void;
  signal?: AbortSignal;
  /** Direkt in eine Datei schreiben (showSaveFilePicker). Dann ist `blob` null. */
  writable?: FileSystemWritableFileStream;
}

export interface RenderResult {
  blob: Blob | null;
  width: number;
  height: number;
  durationMs: number;
  frames: number;
  warnings: string[];
}

export interface StageVideoInput {
  file: Blob;
  /** Siehe sync.ts: GPS-Zeit des Bildes bei 0:00. */
  offsetMs: number;
  run: StageRun;
}

// ------------------------------------------------------------------ Bausteine

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

export function outputSize(
  srcW: number,
  srcH: number,
  shortSide = 1080,
  aspect: OutputAspect = "source",
): OverlaySize {
  const r =
    aspect === "source" ? srcW / srcH : aspect === "16:9" ? 16 / 9 : aspect === "9:16" ? 9 / 16 : 1;
  const cropShort = Math.min(srcW, srcW / r, srcH, srcH * r);
  // Original nie hochrechnen. Beim Zuschnitt (Reel) doch bis 1080, sonst wird die Schrift unscharf.
  const s = Math.min(shortSide, aspect === "source" ? cropShort : Math.max(1080, cropShort));
  return r >= 1 ? { width: even(s * r), height: even(s) } : { width: even(s), height: even(s / r) };
}

const defaultBitrate = (s: OverlaySize, fps: number) =>
  Math.round(Math.min(60e6, Math.max(4e6, s.width * s.height * Math.min(60, fps) * 0.2)));

/** Ausschnitt der Quelle, der die Zielfläche füllt (mittig). */
export function coverRect(srcW: number, srcH: number, dstW: number, dstH: number) {
  const k = Math.min(srcW / dstW, srcH / dstH);
  const w = dstW * k;
  const h = dstH * k;
  return { x: (srcW - w) / 2, y: (srcH - h) / 2, w, h };
}

function makeCanvas(
  w: number,
  h: number,
): { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: Ctx2D } {
  const canvas =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d", { alpha: false }) as Ctx2D | null;
  if (!ctx) throw new Error("Zeichenfläche für das Video lässt sich nicht anlegen.");
  ctx.imageSmoothingQuality = "high";
  return { canvas, ctx };
}

function abortError(): Error {
  return new DOMException("Export abgebrochen.", "AbortError");
}

/**
 * Ziel ohne riesigen Arbeitsspeicher-Puffer: gewählte Datei, sonst privates Dateisystem
 * des Browsers, sonst Blob-Stücke (WebKit hält Blobs außerhalb der Seite).
 */
async function openSink(writable?: FileSystemWritableFileStream) {
  type Chunk = { type: "write"; data: Uint8Array<ArrayBuffer>; position: number };
  if (writable)
    return {
      stream: writable as unknown as WritableStream<Chunk>,
      result: async () => null as Blob | null,
      discard: async () => undefined,
    };
  if (
    typeof FileSystemFileHandle !== "undefined" &&
    "createWritable" in FileSystemFileHandle.prototype
  ) {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle("wp-export", { create: true });
      // Reste früherer Exporte (älter als 1 h) aufräumen; jüngere werden evtl. noch geteilt.
      const old = Date.now() - 3_600_000;
      const names: string[] = [];
      for await (const n of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
        names.push(n);
      for (const n of names)
        if (Number(n.split("-")[0]) < old) await dir.removeEntry(n).catch(() => undefined);
      const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`;
      const h = await dir.getFileHandle(name, { create: true });
      const w = await h.createWritable();
      return {
        stream: w as unknown as WritableStream<Chunk>,
        result: async (): Promise<Blob | null> =>
          (await h.getFile()).slice(0, undefined, "video/mp4"),
        discard: async () => void (await dir.removeEntry(name).catch(() => undefined)),
      };
    } catch {
      // Privater Modus o. ä. → Blob-Weg.
    }
  }
  let file = new Blob([], { type: "video/mp4" });
  const t = { type: "video/mp4" };
  return {
    stream: new WritableStream<Chunk>({
      write({ data, position }) {
        const copy = data.slice();
        // Fast immer Anhängen; nur die mdat-Größe am Anfang wird nachgetragen.
        file =
          position >= file.size
            ? new Blob([file, new Uint8Array(position - file.size), copy], t)
            : new Blob([file.slice(0, position), copy, file.slice(position + copy.length)], t);
      },
    }),
    result: async (): Promise<Blob | null> => file,
    discard: async () => void (file = new Blob([])),
  };
}

async function openVideo(
  mb: MB,
  file: Blob,
): Promise<{ input: Input; track: InputVideoTrack; w: number; h: number }> {
  const input = new mb.Input({
    source: new mb.BlobSource(file),
    formats: [mb.MP4, mb.QTFF, mb.MATROSKA, mb.WEBM],
  });
  try {
    if (!(await input.canRead()))
      throw new Error("Das ist keine lesbare Videodatei (MP4 oder MOV).");
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("Die Datei enthält kein Bild.");
    if (!(await track.canDecode())) {
      const c = await track.getCodec();
      throw new Error(
        c === "hevc"
          ? "Dieses Gerät kann HEVC/H.265 nicht lesen. Bitte am iPhone exportieren oder das Video vorher in H.264 umwandeln."
          : `Das Videoformat${c ? ` (${c})` : ""} kann dieses Gerät nicht lesen.`,
      );
    }
    return { input, track, w: await track.getDisplayWidth(), h: await track.getDisplayHeight() };
  } catch (e) {
    input.dispose();
    throw e instanceof Error ? e : new Error("Das Video lässt sich nicht öffnen.");
  }
}

interface EncodeJob {
  size: OverlaySize;
  fps: number;
  durationS: number;
  opts: RenderOptions;
  /** Tonquelle: Datei und Beginn in ihrer Zeitachse. */
  audioFrom?: { input: Input; startS: number };
  /** Liefert je Bild Zeit (s ab Ausgabebeginn) und zeichnet es. Reihenfolge aufsteigend. */
  frames: AsyncIterable<{
    t: number;
    dur: number;
    draw: (ctx: Ctx2D) => void;
    release: () => void;
  }>;
  warnings: string[];
}

async function encode(mb: MB, job: EncodeJob): Promise<RenderResult> {
  const { size, opts, warnings } = job;
  const { signal } = opts;
  if (signal?.aborted) throw abortError();
  const sink = await openSink(opts.writable);
  const output = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: false }),
    target: new mb.StreamTarget(sink.stream, { chunked: true, chunkSize: 8 * 1024 * 1024 }),
  });
  const { canvas, ctx } = makeCanvas(size.width, size.height);
  const video = new mb.CanvasSource(canvas, {
    codec: "avc",
    quality: new mb.Quality({
      bitrate: opts.bitrate ?? defaultBitrate(size, job.fps),
      bitrateMode: "variable",
    }),
    keyFrameInterval: 2,
    latencyMode: "quality",
  });
  output.addVideoTrack(video);

  let pumpAudio: (untilS: number) => Promise<void> = async () => undefined;
  if (job.audioFrom && (opts.audio ?? true)) {
    const p = await prepareAudio(
      mb,
      job.audioFrom.input,
      job.audioFrom.startS,
      job.durationS,
      warnings,
    );
    if (p) {
      output.addAudioTrack(p.source);
      pumpAudio = p.pump;
    }
  }
  // Bildschirm anlassen: Bei gesperrtem iPhone hält iOS den Export an.
  let lock: { release(): Promise<void> } | null = null;
  try {
    lock = (await navigator.wakeLock?.request("screen")) ?? null;
  } catch {
    lock = null;
  }
  const t0 = performance.now();
  let frames = 0;
  let last = 0;
  try {
    await output.start();
    for await (const f of job.frames) {
      try {
        if (signal?.aborted) throw abortError();
        f.draw(ctx);
      } finally {
        f.release();
      }
      await video.add(f.t, f.dur);
      await pumpAudio(f.t + 0.5);
      frames++;
      last = f.t + f.dur;
      const done = Math.min(1, last / job.durationS);
      opts.onProgress?.({
        done: Math.min(0.99, done),
        frame: frames,
        etaMs: frames > 10 && done > 0 ? ((performance.now() - t0) * (1 - done)) / done : null,
      });
    }
    if (!frames)
      throw new Error(
        "Im gewählten Zeitraum enthält das Video keine Bilder. Bitte die Zuordnung prüfen.",
      );
    await pumpAudio(job.durationS);
    await output.finalize();
    opts.onProgress?.({ done: 1, frame: frames, etaMs: 0 });
    return {
      blob: await sink.result(),
      width: size.width,
      height: size.height,
      durationMs: last * 1000,
      frames,
      warnings,
    };
  } catch (e) {
    await output.cancel().catch(() => undefined);
    await sink.discard();
    if (signal?.aborted) throw abortError();
    if ((e as DOMException)?.name === "QuotaExceededError")
      throw new Error("Zu wenig Speicherplatz für den Export.");
    throw e;
  } finally {
    void lock?.release().catch(() => undefined);
  }
}

async function prepareAudio(
  mb: MB,
  input: Input,
  startS: number,
  durationS: number,
  warnings: string[],
) {
  const track = await input.getPrimaryAudioTrack();
  if (!track) return null;
  const codec = await track.getCodec();
  const config = await track.getDecoderConfig();
  if (codec && config && (codec === "aac" || codec === "mp3")) {
    // Kopieren: verlustfrei, schnell, braucht keinen AudioEncoder.
    const source = new mb.EncodedAudioPacketSource(codec);
    const packets = new mb.EncodedPacketSink(track);
    let next = (await packets.getPacket(startS)) ?? (await packets.getFirstPacket());
    if (next && next.timestamp < startS) next = await packets.getNextPacket(next);
    let first = true;
    return {
      source,
      pump: async (until: number) => {
        while (next && next.timestamp - startS < Math.min(until, durationS)) {
          await source.add(
            next.clone({ timestamp: next.timestamp - startS }),
            first ? { decoderConfig: config } : undefined,
          );
          first = false;
          next = await packets.getNextPacket(next);
        }
      },
    };
  }
  if ((await track.canDecode()) && (await mb.canEncodeAudio("aac"))) {
    const source = new mb.AudioSampleSource({
      codec: "aac",
      quality: new mb.Quality({ bitrate: 192_000 }),
    });
    const it = new mb.AudioSampleSink(track).samples(startS, startS + durationS);
    let cur = await it.next();
    return {
      source,
      pump: async (until: number) => {
        while (!cur.done && cur.value.timestamp - startS < until) {
          const s = cur.value;
          s.setTimestamp(Math.max(0, s.timestamp - startS));
          await source.add(s);
          s.close();
          cur = await it.next();
        }
      },
    };
  }
  warnings.push(
    `Der Ton (${codec ?? "unbekannt"}) kann hier nicht übernommen werden, das Video ist stumm.`,
  );
  return null;
}

/** Zeitfenster der WP in Videosekunden, auf die vorhandene Aufnahme begrenzt. */
async function clipWindow(
  v: StageVideoInput,
  track: InputVideoTrack,
  o: RenderOptions,
  warnings: string[],
) {
  const { run, offsetMs } = v;
  const endMs = run.finishMs ?? run.samples[run.samples.length - 1]?.tMs ?? run.launchMs;
  const begin = Math.min(run.officialStartMs ?? run.launchMs, run.launchMs);
  const want0 = (begin - (o.padBeforeMs ?? 5000) - offsetMs) / 1000;
  const want1 = (endMs + (o.padAfterMs ?? 5000) - offsetMs) / 1000;
  const first = Math.max(0, await track.getFirstTimestamp());
  const dur = await track.computeDuration();
  const start = Math.max(first, want0);
  const end = Math.min(dur, want1);
  if (end - start < 0.2)
    throw new Error(
      "Video und Lauf überschneiden sich nicht. Bitte zuerst den Start im Video markieren.",
    );
  if ((begin - offsetMs) / 1000 < first - 0.05)
    warnings.push("Das Video beginnt erst nach dem Start der WP.");
  if ((endMs - offsetMs) / 1000 > dur + 0.05) warnings.push("Das Video endet vor dem Ziel.");
  return { start, end };
}

async function* sourceFrames(
  mb: MB,
  track: InputVideoTrack,
  start: number,
  end: number,
  maxFps?: number,
) {
  const it = new mb.VideoSampleSink(track).samples(start, end);
  let nextT = -Infinity;
  for await (const s of it) {
    // Das erste Bild kann knapp vor dem Schnitt liegen: gezeigt wird es ab 0.
    if (maxFps && s.timestamp < nextT - 0.25 / maxFps) {
      s.close();
      continue;
    }
    nextT =
      (Number.isFinite(nextT) && s.timestamp - nextT < 1 / (maxFps ?? 1) ? nextT : s.timestamp) +
      (maxFps ? 1 / maxFps : 0);
    yield s;
  }
}

/** Anzeigezeiten aller Bilder in [start, end), nur aus dem Index gelesen. */
async function frameTimes(
  mb: MB,
  track: InputVideoTrack,
  start: number,
  end: number,
  maxFps?: number,
) {
  const sink = new mb.EncodedPacketSink(track);
  const meta = { metadataOnly: true };
  const first = (await sink.getKeyPacket(start, meta)) ?? (await sink.getFirstPacket(meta));
  const all: number[] = [];
  if (first)
    for await (const p of sink.packets(first, undefined, meta)) {
      // Pakete liegen in Dekodier-Reihenfolge: etwas über das Ende hinaus lesen.
      if (p.timestamp > end + 2) break;
      if (p.timestamp < end) all.push(p.timestamp);
    }
  all.sort((x, y) => x - y);
  // Das Bild, das beim Schnitt gerade läuft, gehört dazu (wie bei sourceFrames).
  while (all.length > 1 && all[1] <= start) all.shift();
  if (!maxFps) return all;
  const out: number[] = [];
  let next = -Infinity;
  for (const t of all)
    if (t >= next - 0.25 / maxFps) {
      out.push(t);
      next = (t - next < 1 / maxFps ? next : t) + 1 / maxFps;
    }
  return out;
}

function drawCover(ctx: Ctx2D, s: VideoSample, dx: number, dy: number, dw: number, dh: number) {
  const r = coverRect(s.displayWidth, s.displayHeight, dw, dh);
  s.draw(ctx, r.x, r.y, r.w, r.h, dx, dy, dw, dh);
}

const frameRate = async (t: InputVideoTrack) => {
  const s = await t.computePacketStats(120);
  return s.averagePacketRate > 0 ? s.averagePacketRate : 30;
};

// ------------------------------------------------------------------- Exporte

export interface StageRenderOptions extends RenderOptions {
  video: StageVideoInput;
  compareRun?: StageRun | null;
  course: Course | null;
  labels?: OverlayLabels;
  zero?: OverlayStateOptions["zero"];
  style?: OverlayStyleInput;
}

/** Ein Video mit eingebrannter Einblendung, zugeschnitten auf die WP. */
export async function renderStageVideo(o: StageRenderOptions): Promise<RenderResult> {
  const mb = await load();
  const warnings: string[] = [];
  const { input, track, w, h } = await openVideo(mb, o.video.file);
  try {
    const size = outputSize(w, h, o.shortSide, o.aspect);
    const { start, end } = await clipWindow(o.video, track, o, warnings);
    const srcFps = await frameRate(track);
    const fps = Math.min(o.maxFps ?? Infinity, srcFps);
    const limit = o.maxFps && o.maxFps < srcFps * 0.95 ? o.maxFps : undefined;
    const { run, offsetMs } = o.video;
    const so: OverlayStateOptions = { labels: o.labels, zero: o.zero };
    async function* frames() {
      for await (const s of sourceFrames(mb, track, start, end, limit)) {
        // Zeit des Bildes auf der GPS-Uhr – unabhängig vom Schnitt.
        const gps = offsetMs + s.timestamp * 1000;
        yield {
          t: Math.max(0, s.timestamp - start),
          dur: limit ? 1 / limit : s.duration || 1 / fps,
          draw: (ctx: Ctx2D) => {
            drawCover(ctx, s, 0, 0, size.width, size.height);
            drawOverlay(
              ctx,
              size,
              overlayStateAt(run, o.compareRun ?? null, o.course, gps, so),
              o.style,
            );
          },
          release: () => s.close(),
        };
      }
    }
    return await encode(mb, {
      size,
      fps,
      durationS: end - start,
      opts: o,
      audioFrom: { input, startS: start },
      frames: frames(),
      warnings,
    });
  } finally {
    input.dispose();
  }
}

export interface OverlayOnlyOptions extends Omit<
  RenderOptions,
  "audio" | "maxFps" | "aspect" | "shortSide"
> {
  run: StageRun;
  compareRun?: StageRun | null;
  course: Course | null;
  labels?: OverlayLabels;
  zero?: OverlayStateOptions["zero"];
  style?: OverlayStyleInput;
  width?: number;
  height?: number;
  fps?: number;
  /** Fläche hinter der Einblendung. Grün für den Chroma-Key in CapCut, Premiere, Insta360. */
  background?: string;
}

/** Nur die Einblendung auf Grün, um sie in einem Schnittprogramm darüberzulegen. */
export async function renderOverlayOnly(o: OverlayOnlyOptions): Promise<RenderResult> {
  const mb = await load();
  const size = { width: even(o.width ?? 1920), height: even(o.height ?? 1080) };
  const fps = o.fps ?? 30;
  const { run } = o;
  const endMs = run.finishMs ?? run.samples[run.samples.length - 1].tMs;
  const t0 = Math.min(run.officialStartMs ?? run.launchMs, run.launchMs) - (o.padBeforeMs ?? 5000);
  const durationS = (endMs + (o.padAfterMs ?? 5000) - t0) / 1000;
  // Halbdurchsichtiges würde auf Grün einen Farbsaum geben: deckende Schilder.
  const style: OverlayStyleInput = { backdrop: "panels", ...o.style };
  async function* frames() {
    const n = Math.round(durationS * fps);
    for (let i = 0; i < n; i++)
      yield {
        t: i / fps,
        dur: 1 / fps,
        draw: (ctx: Ctx2D) => {
          ctx.fillStyle = o.background ?? "#00ff00";
          ctx.fillRect(0, 0, size.width, size.height);
          const st = overlayStateAt(run, o.compareRun ?? null, o.course, t0 + (i * 1000) / fps, {
            labels: o.labels,
            zero: o.zero,
          });
          drawOverlay(ctx, size, st, style);
        },
        release: () => undefined,
      };
  }
  return encode(mb, { size, fps, durationS, opts: o, frames: frames(), warnings: [] });
}

export interface SideBySideOptions extends Omit<RenderOptions, "aspect"> {
  a: StageVideoInput;
  b: StageVideoInput;
  course: Course | null;
  /** launch = gleichzeitig losgefahren; distance = beide immer am selben Ort. */
  align?: "launch" | "distance";
  /** horizontal = nebeneinander (16:9), vertical = übereinander (9:16). */
  direction?: "horizontal" | "vertical";
  labelA?: string;
  labelB?: string;
  style?: OverlayStyleInput;
}

/** GPS-Zeit Lauf A → GPS-Zeit Lauf B für die gewählte Ausrichtung (auch für die Vorschau). */
export function sideBySideTimeMap(
  a: StageRun,
  b: StageRun,
  course: Course | null,
  align: "launch" | "distance",
): (tAMs: number) => number {
  return align === "distance"
    ? distanceTimeMap(a, b, course)
    : (t) => b.launchMs + (t - a.launchMs);
}

/** Zwei Durchgänge in einem Bild, Differenz in der Mitte. Bildtakt und Ton kommen von A. */
export async function renderSideBySide(o: SideBySideOptions): Promise<RenderResult> {
  const mb = await load();
  const warnings: string[] = [];
  const A = await openVideo(mb, o.a.file);
  let B: Awaited<ReturnType<typeof openVideo>> | null = null;
  try {
    B = await openVideo(mb, o.b.file);
    const vertical = o.direction === "vertical";
    const short = Math.min(o.shortSide ?? 1080, Math.min(A.w, A.h));
    const long = even((short * 16) / 9);
    const size = vertical
      ? { width: even(short), height: long }
      : { width: long, height: even(short) };
    const cell = vertical
      ? { width: size.width, height: size.height / 2 }
      : { width: size.width / 2, height: size.height };
    const { start, end } = await clipWindow(o.a, A.track, o, warnings);
    const srcFps = await frameRate(A.track);
    const limit = o.maxFps && o.maxFps < srcFps * 0.95 ? o.maxFps : undefined;
    const align = o.align ?? "distance";
    const map = sideBySideTimeMap(o.a.run, o.b.run, o.course, align);
    const lastB = await B.track.computeDuration();
    const firstB = Math.max(0, await B.track.getFirstTimestamp());
    const bTrack = B.track;
    const toB = (tVideoA: number) => (map(o.a.offsetMs + tVideoA * 1000) - o.b.offsetMs) / 1000;
    if (toB((o.a.run.launchMs - o.a.offsetMs) / 1000) < firstB - 0.05 || toB(end) > lastB + 1)
      warnings.push("Das zweite Video deckt die WP nicht vollständig ab.");
    // Bildzeiten von A vorab aus dem Index: So laufen beide Dekoder unabhängig voneinander.
    // (Einander Bild für Bild zu füttern blockiert, weil Dekoder beliebig viel Vorlauf wollen.)
    const times = await frameTimes(mb, A.track, start, end, limit);
    async function* frames() {
      const itA = new mb.VideoSampleSink(A.track).samplesAtTimestamps(times);
      const itB = new mb.VideoSampleSink(bTrack).samplesAtTimestamps(
        times.map((t) => Math.min(toB(t), Math.max(0, lastB - 0.001))),
      );
      try {
        for (const time of times) {
          const [ra, rb] = await Promise.all([itA.next(), itB.next()]);
          const a = ra.value as VideoSample | null | undefined;
          const b = rb.value as VideoSample | null | undefined;
          const gpsA = o.a.offsetMs + time * 1000;
          yield {
            t: Math.max(0, time - start),
            dur: limit ? 1 / limit : a?.duration || 1 / srcFps,
            draw: (ctx: Ctx2D) => {
              ctx.fillStyle = "#000000";
              ctx.fillRect(0, 0, size.width, size.height);
              if (a) drawCover(ctx, a, 0, 0, cell.width, cell.height);
              if (b)
                drawCover(
                  ctx,
                  b,
                  size.width - cell.width,
                  size.height - cell.height,
                  cell.width,
                  cell.height,
                );
              const sa = overlayStateAt(o.a.run, o.b.run, o.course, gpsA);
              const sb = overlayStateAt(o.b.run, null, o.course, map(gpsA));
              drawSideBySideOverlay(ctx, size, sa, sb, {
                labelA: o.labelA,
                labelB: o.labelB,
                align,
                style: o.style,
              });
            },
            release: () => {
              a?.close();
              b?.close();
            },
          };
        }
      } finally {
        await itA.return(undefined);
        await itB.return(undefined);
      }
    }
    return await encode(mb, {
      size,
      fps: Math.min(srcFps, o.maxFps ?? Infinity),
      durationS: end - start,
      opts: o,
      audioFrom: { input: A.input, startS: start },
      frames: frames(),
      warnings,
    });
  } finally {
    A.input.dispose();
    B?.input.dispose();
  }
}

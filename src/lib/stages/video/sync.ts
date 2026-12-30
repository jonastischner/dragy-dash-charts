// ---------------------------------------------------------------------------
// Zeitversatz zwischen Video und GPS-Uhr.
//   gpsMs = offsetMs + videoMs      (offsetMs = GPS-Zeit des Bildes bei 0:00)
//
// Grob: aus Aufnahmezeit in der Datei bzw. im Dateinamen, als Rangliste.
// Genau: Fahrer markiert das Bild, in dem das Auto losrollt oder das Ziel passiert.
// ---------------------------------------------------------------------------
import type { StageRun } from "../types";

// ------------------------------------------------------- MP4/MOV-Kopfdaten

export interface VideoMeta {
  fileName: string;
  sizeBytes: number;
  lastModified: number | null;
  durationMs: number | null;
  /** Anzeigegröße, Drehung bereits berücksichtigt. */
  width: number | null;
  height: number | null;
  rotationDeg: number;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  /** mvhd-Zeitstempel. Laut Norm UTC, viele Kameras schreiben aber Ortszeit. */
  creationMs: number | null;
  /** Apple „creationdate" mit Zeitzone – Aufnahmebeginn, sehr verlässlich. */
  quickTimeCreationMs: number | null;
  make: string | null;
  model: string | null;
}

/** Sekunden zwischen 1904 (QuickTime) und 1970 (Unix). */
const QT_EPOCH_S = 2_082_844_800;
const MAX_MOOV = 128 * 1024 * 1024;

interface Box {
  type: string;
  start: number;
  end: number;
}

const fourcc = (dv: DataView, o: number) =>
  String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));

/** Kind-Boxen in [from, to); bricht bei unsinnigen Größen ab, statt zu werfen. */
function boxes(dv: DataView, from: number, to: number): Box[] {
  const out: Box[] = [];
  let p = from;
  while (p + 8 <= to) {
    let size = dv.getUint32(p);
    let head = 8;
    if (size === 1 && p + 16 <= to) {
      size = Number(dv.getBigUint64(p + 8));
      head = 16;
    } else if (size === 0) size = to - p;
    if (size < head || p + size > to) break;
    out.push({ type: fourcc(dv, p + 4), start: p + head, end: p + size });
    p += size;
  }
  return out;
}

const find = (l: Box[], type: string) => l.find((b) => b.type === type);

/** Liest nur Boxköpfe und den moov-Block, nie die Videodaten selbst. */
export async function readVideoMeta(
  file: Blob & { name?: string; lastModified?: number },
): Promise<VideoMeta> {
  const meta: VideoMeta = {
    fileName: file.name ?? "",
    sizeBytes: file.size,
    lastModified: file.lastModified ?? null,
    durationMs: null,
    width: null,
    height: null,
    rotationDeg: 0,
    fps: null,
    videoCodec: null,
    audioCodec: null,
    creationMs: null,
    quickTimeCreationMs: null,
    make: null,
    model: null,
  };
  let p = 0;
  for (let guard = 0; p + 8 <= file.size && guard < 10_000; guard++) {
    const h = new DataView(await file.slice(p, p + 16).arrayBuffer());
    if (h.byteLength < 8) break;
    let size = h.getUint32(0);
    let head = 8;
    const type = fourcc(h, 4);
    if (guard === 0 && !/^(ftyp|moov|mdat|wide|free|skip|pnot|uuid)$/.test(type))
      throw new Error("Kein MP4- oder MOV-Video.");
    if (size === 1 && h.byteLength >= 16) {
      size = Number(h.getBigUint64(8));
      head = 16;
    } else if (size === 0) size = file.size - p;
    if (size < head) break;
    if (type === "moov") {
      if (size > MAX_MOOV) throw new Error("Die Kopfdaten des Videos sind ungewöhnlich groß.");
      const dv = new DataView(await file.slice(p + head, p + size).arrayBuffer());
      parseMoov(dv, meta);
      return meta;
    }
    p += size;
  }
  throw new Error("Das Video hat keine Kopfdaten – vermutlich wurde die Aufnahme abgebrochen.");
}

function qtTime(
  dv: DataView,
  b: Box,
): { creation: number | null; timescale: number; duration: number } {
  const v1 = dv.getUint8(b.start) === 1;
  const c = v1 ? Number(dv.getBigUint64(b.start + 4)) : dv.getUint32(b.start + 4);
  const o = b.start + (v1 ? 20 : 12);
  const timescale = dv.getUint32(o) || 1;
  const duration = v1 ? Number(dv.getBigUint64(o + 4)) : dv.getUint32(o + 4);
  // 0 oder 1970/2000er-Platzhalter: Kamera-Uhr war nicht gestellt.
  const ms = (c - QT_EPOCH_S) * 1000;
  return { creation: ms > Date.UTC(2005, 0, 1) ? ms : null, timescale, duration };
}

function parseMoov(dv: DataView, meta: VideoMeta): void {
  const top = boxes(dv, 0, dv.byteLength);
  const mvhd = find(top, "mvhd");
  if (mvhd) {
    const t = qtTime(dv, mvhd);
    meta.creationMs = t.creation;
    meta.durationMs = (t.duration / t.timescale) * 1000;
  }
  for (const trak of top.filter((b) => b.type === "trak")) {
    const tb = boxes(dv, trak.start, trak.end);
    const mdia = find(tb, "mdia");
    if (!mdia) continue;
    const mb = boxes(dv, mdia.start, mdia.end);
    const hdlr = find(mb, "hdlr");
    const kind = hdlr ? fourcc(dv, hdlr.start + 8) : "";
    const minf = find(mb, "minf");
    const stbl = minf && find(boxes(dv, minf.start, minf.end), "stbl");
    if (!stbl) continue;
    const sb = boxes(dv, stbl.start, stbl.end);
    const stsd = find(sb, "stsd");
    const entry = stsd ? boxes(dv, stsd.start + 8, stsd.end)[0] : undefined;
    if (kind === "soun") meta.audioCodec ??= entry?.type ?? null;
    if (kind !== "vide" || meta.videoCodec) continue;
    meta.videoCodec = entry?.type ?? null;
    const mdhd = find(mb, "mdhd");
    const time = mdhd ? qtTime(dv, mdhd) : null;
    meta.creationMs ??= time?.creation ?? null;
    let w = entry ? dv.getUint16(entry.start + 24) : 0;
    let h = entry ? dv.getUint16(entry.start + 26) : 0;
    const tkhd = find(tb, "tkhd");
    if (tkhd) {
      const m = tkhd.start + (dv.getUint8(tkhd.start) === 1 ? 52 : 40);
      const a = dv.getInt32(m) / 65536;
      const b = dv.getInt32(m + 4) / 65536;
      meta.rotationDeg = ((Math.round((Math.atan2(b, a) * 180) / Math.PI) % 360) + 360) % 360;
      w = dv.getUint32(m + 36) >>> 16 || w;
      h = dv.getUint32(m + 40) >>> 16 || h;
    }
    const turned = meta.rotationDeg % 180 !== 0;
    meta.width = (turned ? h : w) || null;
    meta.height = (turned ? w : h) || null;
    const stts = find(sb, "stts");
    if (stts && time) {
      let n = 0;
      let d = 0;
      const cnt = dv.getUint32(stts.start + 4);
      for (let i = 0, o = stts.start + 8; i < cnt && o + 8 <= stts.end; i++, o += 8) {
        const c = dv.getUint32(o);
        n += c;
        d += c * dv.getUint32(o + 4);
      }
      if (n > 1 && d > 0) meta.fps = Math.round(((n * time.timescale) / d) * 1000) / 1000;
    }
  }
  // Apple-Schlüssel: moov/meta (keys + ilst), teils auch unter udta.
  const metas = top.filter((b) => b.type === "meta");
  const udta = find(top, "udta");
  if (udta) {
    const ub = boxes(dv, udta.start, udta.end);
    metas.push(...ub.filter((b) => b.type === "meta"));
    const day = ub.find((b) => b.type === "\u00a9day");
    if (day && day.end - day.start > 4)
      meta.quickTimeCreationMs ??= zonedDate(utf8(dv, day.start + 4, day.end));
    const mk = ub.find((b) => b.type === "\u00a9mak");
    const md = ub.find((b) => b.type === "\u00a9mod");
    if (mk && mk.end - mk.start > 4) meta.make ??= utf8(dv, mk.start + 4, mk.end);
    if (md && md.end - md.start > 4) meta.model ??= utf8(dv, md.start + 4, md.end);
  }
  for (const m of metas) {
    // QuickTime: ohne Versionsfeld; ISO: mit 4 Byte davor.
    let mb = boxes(dv, m.start, m.end);
    if (!find(mb, "keys") && !find(mb, "ilst")) mb = boxes(dv, m.start + 4, m.end);
    const keys = find(mb, "keys");
    const ilst = find(mb, "ilst");
    if (!keys || !ilst) continue;
    const names = boxes(dv, keys.start + 8, keys.end).map((k) => utf8(dv, k.start, k.end));
    for (const it of boxes(dv, ilst.start, ilst.end)) {
      const idx = dv.getUint32(it.start - 4) - 1;
      const data = find(boxes(dv, it.start, it.end), "data");
      if (!data) continue;
      const v = utf8(dv, data.start + 8, data.end);
      if (names[idx] === "com.apple.quicktime.creationdate")
        meta.quickTimeCreationMs = zonedDate(v);
      else if (names[idx] === "com.apple.quicktime.make") meta.make = v;
      else if (names[idx] === "com.apple.quicktime.model") meta.model = v;
    }
  }
}

const utf8 = (dv: DataView, a: number, b: number) =>
  new TextDecoder()
    .decode(new Uint8Array(dv.buffer, dv.byteOffset + a, b - a))
    .replace(/\0/g, "")
    .trim();

/** Nur mit Zeitzone eindeutig: "2026-04-18T14:35:12+0200". */
function zonedDate(s: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})$/.exec(s);
  if (!m) return null;
  const z = m[2] === "Z" || m[2].includes(":") ? m[2] : `${m[2].slice(0, 3)}:${m[2].slice(3)}`;
  const t = Date.parse(m[1] + z);
  return Number.isFinite(t) ? t : null;
}

// ------------------------------------------------------------ Grobe Zuordnung

export interface SyncCandidate {
  offsetMs: number;
  runId: string;
  /** 0–1. Unter ~0,5 unbedingt nachfragen, genau ist es immer erst nach der Bildmarke. */
  confidence: number;
  /** Für die Anzeige, deutsch. */
  reason: string;
  sources: string[];
  /** Enthält das Video Start und Ziel vollständig? */
  covers: "full" | "start" | "partial";
}

export interface GuessOptions {
  /** Ortszeit minus UTC in Minuten. Standard: Zeitzone dieses Geräts zum Zeitpunkt des Laufs. */
  tzOffsetMin?: number;
  limit?: number;
}

interface StampSource {
  ms: number;
  label: string;
  /** true: Stempel meint UTC; false: Ortszeit (Dateiname). */
  utc: boolean;
  /** Grundvertrauen, je nachdem ob der Stempel Beginn oder Ende der Aufnahme ist. */
  asStart: number;
  asEnd: number;
}

/** VID_20260418_143512_…, GX…, DJI_20260418143512_… → Ortszeit als "UTC"-ms. */
function stampFromName(name: string): number | null {
  const m =
    /(?<!\d)(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})[-_ T.]{0,3}(\d{2})[-_.h:]?(\d{2})[-_.m:]?(\d{2})(?!\d{4})/.exec(
      name,
    );
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/**
 * Alle plausiblen Deutungen der Aufnahmezeit gegen die Läufe prüfen.
 * Bekannte Fallen: Kamera schreibt Ortszeit als UTC, vergessene Sommerzeit, Uhr um volle
 * Stunden falsch, Zeitstempel = Ende der Aufnahme (Android), Export überschreibt die Zeit.
 */
export function guessOffsets(
  meta: VideoMeta,
  runs: StageRun[],
  opts: GuessOptions = {},
): SyncCandidate[] {
  const dur = meta.durationMs ?? 0;
  const src: StampSource[] = [];
  if (meta.quickTimeCreationMs !== null)
    src.push({
      ms: meta.quickTimeCreationMs,
      label: "Aufnahmezeit mit Zeitzone",
      utc: true,
      asStart: 0.9,
      asEnd: 0.15,
    });
  if (meta.creationMs !== null)
    src.push({
      ms: meta.creationMs,
      label: "Aufnahmezeit der Datei",
      utc: true,
      asStart: 0.65,
      asEnd: 0.5,
    });
  const fn = stampFromName(meta.fileName);
  if (fn !== null)
    src.push({ ms: fn, label: "Zeit im Dateinamen", utc: false, asStart: 0.75, asEnd: 0.1 });
  if (meta.lastModified)
    src.push({
      ms: meta.lastModified,
      label: "Änderungsdatum",
      utc: true,
      asStart: 0.05,
      asEnd: 0.3,
    });

  const found: SyncCandidate[] = [];
  for (const run of runs) {
    const tz = opts.tzOffsetMin ?? -new Date(run.launchMs).getTimezoneOffset();
    const end = run.finishMs ?? run.launchMs + (run.driveTimeMs ?? 60_000);
    for (const s of src) {
      // Verschiebung in Minuten, die vom Stempel abgezogen wird, mit Plausibilität und Text.
      const shifts: Array<[number, number, string]> = s.utc
        ? [
            [0, 1, ""],
            [tz, 0.85, ", als Ortszeit gelesen"],
            [tz - 60, 0.5, ", Ortszeit ohne Sommerzeit"],
            [tz + 60, 0.45, ", Ortszeit mit falscher Sommerzeit"],
          ]
        : [
            [tz, 1, ""],
            [0, 0.6, ", als UTC gelesen"],
            [tz - 60, 0.5, ", ohne Sommerzeit"],
            [tz + 60, 0.45, ", mit falscher Sommerzeit"],
          ];
      for (let h = -12; h <= 14; h++)
        if (!shifts.some((x) => x[0] === h * 60))
          shifts.push([h * 60, 0.3, `, Kamera-Uhr ${h > 0 ? "+" : ""}${h} h`]);
      const seen = new Set<number>();
      for (const [min, prior, text] of shifts) {
        if (seen.has(min)) continue;
        seen.add(min);
        for (const [base, isEnd] of [
          [s.asStart, false],
          [s.asEnd, true],
        ] as Array<[number, boolean]>) {
          const o = s.ms - min * 60_000 - (isEnd ? dur : 0);
          const vEnd = o + dur;
          const tol = 3000;
          let fit = 0;
          let covers: SyncCandidate["covers"] = "partial";
          if (o <= run.launchMs + tol && vEnd >= end - tol) {
            fit = run.launchMs - o > 600_000 ? 0.8 : 1;
            covers = "full";
          } else if (o <= run.launchMs + tol && vEnd > run.launchMs) {
            fit = 0.7;
            covers = "start";
          } else {
            const ov = Math.min(vEnd, end) - Math.max(o, run.launchMs);
            if (ov > 0) fit = 0.4 * (ov / Math.max(1, end - run.launchMs));
          }
          const c = base * prior * fit;
          if (c < 0.02) continue;
          found.push({
            offsetMs: o,
            runId: run.id,
            confidence: c,
            reason: `${s.label}${isEnd ? " (Ende der Aufnahme)" : ""}${text}`,
            sources: [s.label],
            covers,
          });
        }
      }
    }
  }
  found.sort((a, b) => b.confidence - a.confidence);
  // Unabhängige Quellen, die übereinstimmen, stützen sich gegenseitig.
  const out: SyncCandidate[] = [];
  for (const c of found) {
    const hit = out.find((x) => x.runId === c.runId && Math.abs(x.offsetMs - c.offsetMs) <= 4000);
    if (!hit) out.push({ ...c });
    else if (!hit.sources.includes(c.sources[0])) {
      hit.sources.push(c.sources[0]);
      hit.reason += ` + ${c.sources[0]}`;
      hit.confidence = 1 - (1 - hit.confidence) * (1 - c.confidence);
    }
  }
  for (const c of out) c.confidence = Math.min(0.95, c.confidence);
  return out.sort((a, b) => b.confidence - a.confidence).slice(0, opts.limit ?? 5);
}

// ----------------------------------------------------------- Genaue Zuordnung

/** Videobild (ms ab Videobeginn), in dem das Auto gerade losrollt. */
export const offsetFromLaunch = (run: StageRun, frameMs: number): number => run.launchMs - frameMs;

/** Videobild, in dem die Fahrzeugfront die Ziellinie passiert. */
export function offsetFromFinish(run: StageRun, frameMs: number): number {
  if (run.finishMs === null) throw new Error("Dieser Lauf hat keine Zielzeit.");
  return run.finishMs - frameMs;
}

/** Feinjustage um einzelne Bilder; + verschiebt die Anzeige nach vorn (später im GPS). */
export const nudgeOffset = (offsetMs: number, frames: number, fps: number): number =>
  offsetMs + (frames * 1000) / (fps > 0 ? fps : 30);

export const gpsToVideoMs = (offsetMs: number, gpsMs: number): number => gpsMs - offsetMs;
export const videoToGpsMs = (offsetMs: number, videoMs: number): number => offsetMs + videoMs;

export interface TwoMarkCheck {
  offsetMs: number;
  /** Abweichung zwischen beiden Marken in ms (0 = perfekt). */
  mismatchMs: number;
  mismatchFrames: number;
  /** Mehr als zwei Bilder daneben: falscher Lauf, geschnittenes oder verlangsamtes Video. */
  ok: boolean;
}

/** Losrollen UND Ziel markiert: Mittelwert als Versatz, Differenz als Kontrolle. */
export function checkTwoMarks(
  run: StageRun,
  launchFrameMs: number,
  finishFrameMs: number,
  fps: number,
): TwoMarkCheck {
  const a = offsetFromLaunch(run, launchFrameMs);
  const b = offsetFromFinish(run, finishFrameMs);
  const frames = (Math.abs(a - b) * (fps > 0 ? fps : 30)) / 1000;
  return { offsetMs: (a + b) / 2, mismatchMs: b - a, mismatchFrames: frames, ok: frames <= 2 };
}

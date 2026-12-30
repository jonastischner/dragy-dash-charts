// ---------------------------------------------------------------------------
// Telemetrie-Einblendung für Rallye-Videos: reiner Canvas-Renderer.
// overlayStateAt() berechnet den Stand zu einer GPS-Zeit, drawOverlay() zeichnet ihn.
// Vorschau und Export nutzen denselben Code, das Bild ist also identisch.
// ---------------------------------------------------------------------------
import { compareRuns } from "../align";
import type { Course, StageRun } from "../types";
import {
  buildLine,
  distAt,
  interp,
  timeAt,
  traceRun,
  type RunTrace,
  type TrackLine,
} from "./progress";

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

// -------------------------------------------------------------------- Zustand

export interface OverlayLabels {
  /** z. B. "WP 4". */
  number?: string;
  /** z. B. "Voßwinkel". */
  title?: string;
  /** z. B. "Rallye Sauerland 2026 · BMW M3". */
  subtitle?: string;
  /** z. B. "WP 1" oder "2025". */
  compare?: string;
}

export interface OverlayStateOptions {
  labels?: OverlayLabels;
  /** Nullpunkt der Differenz. auto = Startraster, wenn beide Läufe eins haben, sonst Losrollen. */
  zero?: "auto" | "official" | "launch";
}

export interface OverlaySplit {
  /** 0–1 auf der Strecke. */
  at: number;
  elapsedMs: number | null;
  deltaMs: number | null;
}

export interface OverlayMap {
  /** Strecke auf 0–1 normiert, Seitenverhältnis in aspect (Breite/Höhe). */
  x: Float64Array;
  y: Float64Array;
  d: Float64Array;
  aspect: number;
}

export interface OverlayState {
  phase: "pre" | "run" | "finished";
  tMs: number;
  labels: OverlayLabels;
  speedKmh: number;
  /** WP-Zeit ab Startraster; null ohne offizielle Startzeit. Nach dem Ziel eingefroren. */
  stageMs: number | null;
  /** Fahrzeit ab Losrollen. Nach dem Ziel eingefroren. */
  driveMs: number;
  /** Nur vor dem Start: Zeit bis zum Startraster bzw. Losrollen. */
  countdownMs: number | null;
  /** + = langsamer als der Vergleich, am selben Ort. */
  deltaMs: number | null;
  distanceM: number;
  lengthM: number;
  progress: number;
  ghostProgress: number | null;
  splits: OverlaySplit[];
  /** Zuletzt passierter Split, solange er eingeblendet wird. */
  splitFlash: { index: number; deltaMs: number | null; elapsedMs: number } | null;
  longG: number;
  latG: number;
  /** Die letzten 0,8 s als [lat, long], alt → neu. */
  gTrail: Array<[number, number]>;
  map: OverlayMap;
  pos: [number, number];
  ghost: [number, number] | null;
  sinceFinishMs: number | null;
  avgSpeedKmh: number;
  topSpeedKmh: number;
  /** Zeit steht nur vorläufig, z. B. ohne Ziel. */
  aborted: boolean;
}

interface Model {
  run: StageRun;
  compare: StageRun | null;
  course: Course | null;
  line: TrackLine;
  a: RunTrace;
  b: RunTrace | null;
  map: OverlayMap;
  norm: (x: number, y: number) => [number, number];
  /** Differenz über die Strecke aus compareRuns, je Nullpunkt – gleiche Zahlen wie im Diagramm. */
  deltas: Partial<Record<"official" | "launch", { d: Float64Array; v: Float64Array }>>;
}

const cache = new WeakMap<StageRun, Model[]>();

function modelFor(run: StageRun, compare: StageRun | null, course: Course | null): Model {
  const list = cache.get(run) ?? [];
  const hit = list.find((m) => m.compare === compare && m.course === course);
  if (hit) return hit;
  const line = buildLine(run, course);
  // Karte ausdünnen: 300 Punkte reichen auch in 4K, die Vorschau bleibt flüssig.
  const n = Math.min(300, line.d.length);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < line.x.length; i++) {
    x0 = Math.min(x0, line.x[i]);
    x1 = Math.max(x1, line.x[i]);
    y0 = Math.min(y0, line.y[i]);
    y1 = Math.max(y1, line.y[i]);
  }
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const norm = (x: number, y: number): [number, number] => [(x - x0) / w, 1 - (y - y0) / h];
  const map: OverlayMap = {
    x: new Float64Array(n),
    y: new Float64Array(n),
    d: new Float64Array(n),
    aspect: w / h,
  };
  for (let i = 0; i < n; i++) {
    const k = n > 1 ? Math.round((i * (line.d.length - 1)) / (n - 1)) : 0;
    [map.x[i], map.y[i]] = norm(line.x[k], line.y[k]);
    map.d[i] = line.d[k];
  }
  const m: Model = {
    run,
    compare,
    course,
    line,
    a: traceRun(run, line),
    b: compare ? traceRun(compare, line) : null,
    map,
    norm,
    deltas: {},
  };
  cache.set(run, [m, ...list].slice(0, 4));
  return m;
}

/** Nullzeiten beider Läufe für Differenzen. */
function zeros(run: StageRun, cmp: StageRun | null, zero: OverlayStateOptions["zero"]) {
  const official =
    zero !== "launch" && run.officialStartMs !== null && (!cmp || cmp.officialStartMs !== null);
  return {
    official,
    a: official ? run.officialStartMs! : run.launchMs,
    b: cmp ? (official ? cmp.officialStartMs! : cmp.launchMs) : 0,
  };
}

function deltaCurve(m: Model, zero: "official" | "launch") {
  if (!m.compare || !m.course) return null;
  return (m.deltas[zero] ??= (() => {
    const r = compareRuns(m.course, [m.run, m.compare], { baseRunId: m.compare.id, zero });
    // Eigene Linie und Referenz können sich um wenige Meter unterscheiden: auf 0–Ziel skalieren.
    const d = Float64Array.from(r.runs[0]?.distM ?? []);
    const k = d.length ? m.line.length / d[d.length - 1] : 1;
    return { d: d.map((x) => x * k), v: Float64Array.from(r.deltaMs[m.run.id] ?? []) };
  })());
}

const SPLIT_FLASH_MS = 5000;

export function overlayStateAt(
  run: StageRun,
  compareRun: StageRun | null,
  course: Course | null,
  tMs: number,
  opts: OverlayStateOptions = {},
): OverlayState {
  const m = modelFor(run, compareRun, course);
  const { a, b, line } = m;
  const L = line.length;
  const z = zeros(run, compareRun, opts.zero);
  const begin = Math.min(run.officialStartMs ?? run.launchMs, run.launchMs);
  const finished = run.finishMs !== null && tMs >= run.finishMs;
  const phase: OverlayState["phase"] = tMs < begin ? "pre" : finished ? "finished" : "run";
  // Uhr friert im Ziel ein, das Tempo läuft weiter.
  const tc = finished ? run.finishMs! : Math.max(begin, tMs);
  const dist = distAt(a, L, tc);

  const curve = deltaCurve(m, z.official ? "official" : "launch");
  const deltaAt = (d: number, t: number): number | null => {
    if (!b || d <= 0) return null;
    if (curve && curve.d.length && d < L) {
      const v = interp(curve.d, curve.v, d);
      if (Number.isFinite(v)) return v;
    }
    const tb = timeAt(b, L, d);
    return tb === null ? null : t - z.a - (tb - z.b);
  };
  const deltaMs = phase === "pre" ? null : deltaAt(dist, tc);

  const splits: OverlaySplit[] = [];
  let splitFlash: OverlayState["splitFlash"] = null;
  for (const s of run.splits) {
    const d = distAt(a, L, s.tMs);
    const passed = tMs >= s.tMs;
    // Gemessene Splitzeit des Vergleichs bevorzugen, sonst Zeit am selben Ort.
    const cb = compareRun?.splits.find((q) => q.index === s.index);
    const delta = cb ? s.tMs - z.a - (cb.tMs - z.b) : deltaAt(d, s.tMs);
    splits.push({
      at: L > 0 ? d / L : 0,
      elapsedMs: passed ? s.tMs - z.a : null,
      deltaMs: passed ? delta : null,
    });
    if (passed && !finished && tMs - s.tMs < SPLIT_FLASH_MS)
      splitFlash = { index: s.index, deltaMs: delta, elapsedMs: s.tMs - z.a };
  }

  const pos = m.norm(interp(a.t, a.x, tMs), interp(a.t, a.y, tMs));
  // Geist: Vergleichslauf zur gleichen Zeit nach dem Start.
  let ghost: [number, number] | null = null;
  let ghostProgress: number | null = null;
  if (b && phase !== "pre") {
    const tb = z.b + (tc - z.a);
    ghostProgress = L > 0 ? distAt(b, L, tb) / L : 0;
    ghost = m.norm(interp(b.t, b.x, tb), interp(b.t, b.y, tb));
  }
  const gTrail: Array<[number, number]> = [];
  for (let k = 8; k >= 0; k--) {
    const t = tMs - k * 100;
    gTrail.push([interp(a.t, a.latG, t), interp(a.t, a.longG, t)]);
  }
  return {
    phase,
    tMs,
    labels: opts.labels ?? {},
    speedKmh: interp(a.t, a.kmh, tMs),
    stageMs: run.officialStartMs === null ? null : Math.max(0, tc - run.officialStartMs),
    driveMs: Math.max(0, tc - run.launchMs),
    countdownMs: phase === "pre" ? begin - tMs : null,
    deltaMs,
    distanceM: dist,
    lengthM: L,
    progress: L > 0 ? dist / L : 0,
    ghostProgress,
    splits,
    splitFlash,
    longG: interp(a.t, a.longG, tMs),
    latG: interp(a.t, a.latG, tMs),
    gTrail,
    map: m.map,
    pos,
    ghost,
    sinceFinishMs: finished ? tMs - run.finishMs! : null,
    avgSpeedKmh: run.avgSpeedKmh,
    topSpeedKmh: run.topSpeedKmh,
    aborted: run.status === "aborted",
  };
}

/**
 * Zeit in Lauf A → Zeit in Lauf B am selben Ort. Außerhalb der WP läuft B in Echtzeit
 * weiter, damit auch Anrollen und Auslauf zueinander passen.
 */
export function distanceTimeMap(
  runA: StageRun,
  runB: StageRun,
  course: Course | null,
): (tAMs: number) => number {
  const m = modelFor(runA, runB, course);
  const L = m.line.length;
  const b = m.b!;
  // Falls B nicht so weit kam: ab dort in Echtzeit weiter.
  const dMaxB = b.d.reduce((x, y) => Math.max(x, y), 0);
  const reachT = timeAt(m.a, L, dMaxB);
  return (tA) => {
    if (tA <= runA.launchMs) return runB.launchMs + (tA - runA.launchMs);
    if (runA.finishMs !== null && runB.finishMs !== null && tA >= runA.finishMs)
      return runB.finishMs + (tA - runA.finishMs);
    const d = distAt(m.a, L, tA);
    const tb = timeAt(b, L, d);
    if (tb !== null) return tb;
    return (timeAt(b, L, dMaxB) ?? runB.launchMs) + (reachT === null ? 0 : tA - reachT);
  };
}

// ----------------------------------------------------------------------- Stil

export interface OverlayStyle {
  layout: "auto" | "16:9" | "9:16";
  accent: string;
  text: string;
  textDim: string;
  /** Dunkle Grundfarbe für Verlauf, Schilder und Konturen, als "r, g, b". */
  shadeRgb: string;
  faster: string;
  slower: string;
  ghost: string;
  /** Text auf der Akzentfläche. */
  onAccent: string;
  fontFamily: string;
  /** scrim = weicher Verlauf im Bild, panels = deckende Schilder (für Greenscreen). */
  backdrop: "scrim" | "panels";
  decimal: "," | ".";
  /** Randabstände für 9:16, damit Bedienelemente von Instagram/TikTok nichts verdecken. */
  safeTop: number;
  safeBottom: number;
  show: {
    title: boolean;
    time: boolean;
    speed: boolean;
    delta: boolean;
    g: boolean;
    map: boolean;
    progress: boolean;
  };
}

export const DEFAULT_OVERLAY_STYLE: OverlayStyle = {
  layout: "auto",
  accent: "#ff5c1a",
  text: "#ffffff",
  textDim: "rgba(255, 255, 255, 0.72)",
  shadeRgb: "8, 11, 16",
  faster: "#3ee08a",
  slower: "#ff5468",
  ghost: "#7cc4ff",
  onAccent: "#140800",
  fontFamily:
    'Inter, -apple-system, "SF Pro Display", system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
  backdrop: "scrim",
  decimal: ",",
  safeTop: 0.08,
  safeBottom: 0.17,
  show: { title: true, time: true, speed: true, delta: true, g: true, map: true, progress: true },
};

export type OverlayStyleInput = Partial<Omit<OverlayStyle, "show">> & {
  show?: Partial<OverlayStyle["show"]>;
};

export const resolveStyle = (s: OverlayStyleInput = {}): OverlayStyle => ({
  ...DEFAULT_OVERLAY_STYLE,
  ...s,
  show: { ...DEFAULT_OVERLAY_STYLE.show, ...s.show },
});

// ----------------------------------------------------------------- Formatierung

/** Abgeschnitten statt gerundet, wie bei der Zeitnahme. */
export function formatStageTime(ms: number, decimals: number, sep = ","): string {
  const k = 10 ** decimals;
  const u = Math.floor((Math.max(0, ms) / 1000) * k + 1e-6);
  const min = Math.floor(u / (60 * k));
  const s = Math.floor(u / k) % 60;
  const head = `${min}:${String(s).padStart(2, "0")}`;
  return decimals ? `${head}${sep}${String(u % k).padStart(decimals, "0")}` : head;
}

export function formatDelta(ms: number, decimals: number, sep = ","): string {
  const v = (Math.abs(ms) / 1000).toFixed(decimals);
  const sign = Number(v) === 0 ? "±" : ms < 0 ? "\u2212" : "+";
  return sign + v.replace(".", sep);
}

// -------------------------------------------------------------------- Zeichnen

type Align = "left" | "center" | "right";

export class Pen {
  constructor(
    readonly c: Ctx2D,
    readonly st: OverlayStyle,
  ) {}
  font(size: number, weight = 700) {
    this.c.font = `${weight} ${size}px ${this.st.fontFamily}`;
  }
  text(
    s: string,
    x: number,
    y: number,
    size: number,
    o: { color?: string; weight?: number; align?: Align } = {},
  ) {
    this.font(size, o.weight);
    this.c.fillStyle = o.color ?? this.st.text;
    this.c.textAlign = o.align ?? "left";
    this.c.textBaseline = "alphabetic";
    this.c.fillText(s, x, y);
  }
  width(s: string, size: number, weight = 700) {
    this.font(size, weight);
    return this.c.measureText(s).width;
  }
  /** Feste Ziffernbreite, sonst zittert die laufende Uhr. */
  digits(
    s: string,
    x: number,
    y: number,
    size: number,
    o: { color?: string; weight?: number; align?: Align } = {},
  ) {
    this.font(size, o.weight ?? 800);
    const c = this.c;
    const wd = this.digitW();
    const ws = [...s].map((ch) => (/\d/.test(ch) ? wd : c.measureText(ch).width));
    const total = ws.reduce((a, b) => a + b, 0);
    let px = o.align === "right" ? x - total : o.align === "center" ? x - total / 2 : x;
    c.fillStyle = o.color ?? this.st.text;
    c.textAlign = "center";
    c.textBaseline = "alphabetic";
    [...s].forEach((ch, i) => {
      c.fillText(ch, px + ws[i] / 2, y);
      px += ws[i];
    });
    return total;
  }
  private digitW() {
    let w = 0;
    for (const d of "0123456789") w = Math.max(w, this.c.measureText(d).width);
    return w;
  }
  digitsWidth(s: string, size: number, weight = 800) {
    this.font(size, weight);
    const wd = this.digitW();
    return [...s].reduce((a, ch) => a + (/\d/.test(ch) ? wd : this.c.measureText(ch).width), 0);
  }
  /** Text kürzen, bis er passt. */
  fit(s: string, size: number, weight: number, max: number) {
    if (this.width(s, size, weight) <= max) return s;
    let t = s;
    while (t.length > 1 && this.width(`${t}…`, size, weight) > max) t = t.slice(0, -1);
    return `${t.trimEnd()}…`;
  }
  /** Schräges Schild im Stil von Startnummern-Tafeln. */
  plate(x: number, y: number, w: number, h: number, color: string) {
    const k = h * 0.22;
    const c = this.c;
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(x + k, y);
    c.lineTo(x + w + k, y);
    c.lineTo(x + w, y + h);
    c.lineTo(x, y + h);
    c.closePath();
    c.fill();
  }
  shade(a: number) {
    return `rgba(${this.st.shadeRgb}, ${a})`;
  }
  panel(x: number, y: number, w: number, h: number) {
    if (this.st.backdrop !== "panels") return;
    const c = this.c;
    const r = 18;
    c.fillStyle = `rgb(${this.st.shadeRgb})`;
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
    c.fill();
  }
}

export interface OverlaySize {
  width: number;
  height: number;
}

export function overlayLayout(size: OverlaySize, st: OverlayStyle): "16:9" | "9:16" {
  return st.layout === "auto" ? (size.width >= size.height ? "16:9" : "9:16") : st.layout;
}

/** Zeichnet über das vorhandene Bild, löscht nichts. */
export function drawOverlay(
  ctx: Ctx2D,
  size: OverlaySize,
  state: OverlayState,
  style: OverlayStyleInput | OverlayStyle = {},
): void {
  const st = resolveStyle(style);
  const portrait = overlayLayout(size, st) === "9:16";
  const u = portrait
    ? Math.min(size.width / 1080, size.height / 1920)
    : Math.min(size.width / 1920, size.height / 1080);
  if (!(u > 0)) return;
  ctx.save();
  ctx.scale(u, u);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const p = new Pen(ctx, st);
  const W = size.width / u;
  const H = size.height / u;
  if (portrait) drawPortrait(p, W, H, state);
  else drawLandscape(p, W, H, state);
  ctx.restore();
}

function scrim(p: Pen, W: number, y0: number, y1: number, alpha: number) {
  if (p.st.backdrop !== "scrim") return;
  // y0 = durchsichtig, y1 = dunkel; mehrere Stufen gegen sichtbare Kante.
  const g = p.c.createLinearGradient(0, y0, 0, y1);
  for (const [o, a] of [
    [0, 0],
    [0.35, 0.28],
    [0.7, 0.75],
    [1, 1],
  ])
    g.addColorStop(o, p.shade(a * alpha));
  p.c.fillStyle = g;
  p.c.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
}

function drawLandscape(p: Pen, W: number, H: number, s: OverlayState) {
  const { show } = p.st;
  const M = 64;
  scrim(p, W, H - 400, H, 0.86);
  if (show.title || show.map) scrim(p, W, 260, 0, 0.5);
  if (show.title) drawTitle(p, M, 52, W * 0.55, s, 1);
  if (show.map) drawMap(p, W - M - 380, 52, 380, 250, s, 1, "top");

  const base = H - 92;
  if (show.speed) {
    p.panel(M - 24, H - 240, 500, 170);
    drawSpeed(p, M, base, 168, s);
  }
  if (show.g) drawG(p, W - M - 432, H - 158, 74, s, 1);
  if (show.time) drawTime(p, W / 2, base, 112, s);
  if (show.progress) {
    p.panel(W - M - 316, H - 190, 340, 120);
    drawDistance(p, W - M, base, 72, s, "right");
    drawProgress(p, M, H - 44, W - 2 * M, 10, s);
  }
}

function drawPortrait(p: Pen, W: number, H: number, s: OverlayState) {
  const { show } = p.st;
  const M = 56;
  const top = H * p.st.safeTop;
  const bottom = H * (1 - p.st.safeBottom);
  scrim(p, W, top + 640, 0, 0.8);
  scrim(p, W, bottom - 520, H, 0.86);
  if (show.title) drawTitle(p, M, top, W - 2 * M, s, 1.12);
  if (show.time) drawTime(p, W / 2, top + 448, 168, s, true);
  if (show.progress) {
    drawProgress(p, M, bottom - 12, W - 2 * M, 14, s);
    drawDistance(p, W - M, bottom + 72, 60, s, "right");
  }
  if (show.speed) {
    p.panel(M - 20, bottom - 262, 620, 216);
    drawSpeed(p, M, bottom - 78, 208, s);
  }
  if (show.map) drawMap(p, W - M - 340, bottom - 560, 340, 250, s, 1.15, "bottom");
  if (show.g) drawG(p, W - M - 100, bottom - 168, 92, s, 1.2);
}

function drawTitle(p: Pen, x: number, y: number, maxW: number, s: OverlayState, k: number) {
  const { number, title, subtitle } = s.labels;
  const h = 62 * k;
  const size = 36 * k;
  let px = x;
  if (number) {
    const w = p.width(number, size, 800) + 44 * k;
    p.plate(px, y, w, h, p.st.accent);
    p.text(number, px + w / 2 + h * 0.11, y + h * 0.71, size, {
      color: p.st.onAccent,
      weight: 800,
      align: "center",
    });
    px += w + 5;
  }
  if (title) {
    const t = p.fit(title, size, 700, maxW - (px - x) - 60 * k);
    const w = p.width(t, size, 700) + 48 * k;
    p.plate(px, y, w, h, p.shade(p.st.backdrop === "panels" ? 1 : 0.78));
    p.text(t, px + w / 2 + h * 0.11, y + h * 0.71, size, { weight: 700, align: "center" });
  }
  if (subtitle) {
    const sz = 25 * k;
    const t = p.fit(subtitle, sz, 600, maxW);
    // Eigenes Schild: Über Laub und Himmel wäre die kleine Zeile sonst nicht lesbar.
    p.plate(
      x - 9 * k,
      y + h + 5 * k,
      p.width(t, sz, 600) + 34 * k,
      40 * k,
      p.shade(p.st.backdrop === "panels" ? 1 : 0.6),
    );
    p.text(t, x + 12 * k, y + h + 34 * k, sz, { weight: 600 });
  }
}

function drawSpeed(p: Pen, x: number, base: number, size: number, s: OverlayState) {
  // Linksbündig zum Rand; die Einheit springt nur beim Wechsel der Stellenzahl.
  const w = p.digits(String(Math.round(s.speedKmh)), x - size * 0.04, base, size);
  p.text("km/h", x + w + size * 0.05, base, size * 0.24, { color: p.st.textDim, weight: 600 });
}

function drawTime(
  p: Pen,
  cx: number,
  base: number,
  size: number,
  s: OverlayState,
  rowPlate = false,
) {
  const { st } = p;
  const sep = st.decimal;
  const hasStage = s.stageMs !== null;
  const main = hasStage ? s.stageMs! : s.driveMs;
  const lab = size * 0.23;
  if (s.phase === "pre") {
    const sec = Math.ceil(s.countdownMs! / 1000 - 1e-6);
    p.panel(cx - size * 1.7, base - size * 1.35, size * 3.4, size * 1.7);
    p.text("START IN", cx, base - size * 0.95, lab, {
      color: st.textDim,
      weight: 700,
      align: "center",
    });
    p.digits(sec >= 60 ? formatStageTime(sec * 1000, 0) : String(sec), cx, base, size, {
      align: "center",
    });
    return;
  }
  const done = s.phase === "finished";
  // Zielmoment: kurz größer, dann auf Endgröße einschwingen.
  const pop = done ? 1 + 0.16 * Math.exp(-s.sinceFinishMs! / 260) : 1;
  const sz = size * pop;
  const txt = formatStageTime(main, done ? 2 : 1, sep);
  const w = p.digitsWidth(txt, sz);
  const showDelta = st.show.delta && (s.deltaMs !== null || s.splitFlash !== null);
  const rowGap = size * 0.62;
  const y = showDelta || done ? base - rowGap : base - size * 0.12;
  const half = Math.max(w / 2 + size * 0.3, size * 2.05);
  p.panel(
    cx - half,
    y - size * 1.32,
    half * 2,
    size * 1.32 + (showDelta || done ? rowGap + size * 0.2 : size * 0.3),
  );

  if (done) p.plate(cx - w / 2 - size * 0.32, y - sz * 0.86, w + size * 0.42, sz * 1.08, st.accent);
  p.digits(txt, cx, y, sz, { align: "center", color: done ? st.onAccent : st.text });

  const ly = y - size * (done ? 1.0 : 0.92);
  const title = s.aborted && done ? "ABBRUCH" : done ? "ZIEL" : hasStage ? "WP-ZEIT" : "FAHRZEIT";
  if (hasStage) {
    const drive = `FAHRZEIT ${formatStageTime(s.driveMs, done ? 2 : 1, sep)}`;
    const total = Math.max(
      w,
      p.width(title, lab, 800) + p.digitsWidth(drive, lab, 600) + size * 0.3,
    );
    p.text(title, cx - total / 2, ly, lab, { weight: 800, color: st.text });
    p.digits(drive, cx + total / 2, ly, lab, { weight: 600, color: st.textDim, align: "right" });
  } else p.text(title, cx, ly, lab, { weight: 800, align: "center", color: st.text });

  if (!showDelta && !done) return;
  const dSize = size * 0.46;
  const parts: Array<{ t: string; size: number; color: string; weight: number; digits?: boolean }> =
    [];
  if (showDelta) {
    const flash = s.splitFlash;
    const d = flash ? flash.deltaMs : s.deltaMs;
    if (flash)
      parts.push({ t: `SPLIT ${flash.index + 1}`, size: lab, color: st.text, weight: 800 });
    if (d !== null)
      parts.push({
        t: formatDelta(d, done || flash ? 2 : 1, sep),
        size: dSize,
        color: Math.abs(d) < 50 ? st.text : d < 0 ? st.faster : st.slower,
        weight: 800,
        digits: true,
      });
    if (d !== null && s.labels.compare)
      parts.push({ t: `zu ${s.labels.compare}`, size: lab, color: st.textDim, weight: 600 });
  } else if (done)
    parts.push({
      t: `Ø ${Math.round(s.avgSpeedKmh)} km/h   max. ${Math.round(s.topSpeedKmh)} km/h`,
      size: lab * 1.1,
      color: st.textDim,
      weight: 600,
    });
  const gap = size * 0.14;
  const ws = parts.map((q) =>
    q.digits ? p.digitsWidth(q.t, q.size, q.weight) : p.width(q.t, q.size, q.weight),
  );
  const rowW = ws.reduce((a, b) => a + b, 0) + gap * (parts.length - 1);
  let x = cx - rowW / 2;
  // Im Hochformat liegt die Zeile vor dem Himmel: eigenes Schild für den Kontrast.
  if (rowPlate && st.backdrop === "scrim")
    p.plate(x - size * 0.2, base - size * 0.415, rowW + size * 0.3, size * 0.52, p.shade(0.72));
  parts.forEach((q, i) => {
    if (q.digits) p.digits(q.t, x, base, q.size, { color: q.color, weight: q.weight });
    else p.text(q.t, x, base, q.size, { color: q.color, weight: q.weight });
    x += ws[i] + gap;
  });
}

function drawDistance(
  p: Pen,
  x: number,
  base: number,
  size: number,
  s: OverlayState,
  align: Align,
) {
  const km = (m: number) => (m / 1000).toFixed(1).replace(".", p.st.decimal);
  const tail = ` / ${km(s.lengthM)} km`;
  const small = size * 0.5;
  const tw = p.width(tail, small, 600);
  p.text(tail, x, base, small, { color: p.st.textDim, weight: 600, align });
  p.digits(km(s.distanceM), x - tw, base, size, { align: "right" });
}

export function drawProgress(p: Pen, x: number, y: number, w: number, h: number, s: OverlayState) {
  const c = p.c;
  const { st } = p;
  const bar = (from: number, to: number, color: string) => {
    if (to <= from) return;
    c.fillStyle = color;
    c.fillRect(x + from * w, y - h / 2, (to - from) * w, h);
  };
  p.panel(x - 16, y - h / 2 - 14, w + 32, h + 28);
  bar(0, 1, st.backdrop === "panels" ? "#4a505a" : "rgba(255, 255, 255, 0.28)");
  bar(0, s.progress, st.accent);
  for (const sp of s.splits) {
    // Marke in der Farbe des Splits, sobald er gefahren ist.
    c.fillStyle = sp.deltaMs === null ? st.text : sp.deltaMs < 0 ? st.faster : st.slower;
    c.fillRect(x + sp.at * w - 2.5, y - h * 1.25, 5, h * 2.5);
  }
  const dot = (at: number, color: string, r: number) => {
    c.beginPath();
    c.arc(x + at * w, y, r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = p.shade(0.9);
    c.stroke();
  };
  if (s.ghostProgress !== null) dot(s.ghostProgress, st.ghost, h * 0.95);
  dot(s.progress, st.text, h * 1.15);
}

function drawMap(
  p: Pen,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  s: OverlayState,
  k: number,
  valign: "top" | "bottom",
) {
  const { map } = s;
  const c = p.c;
  // Rechtsbündig einpassen, Seitenverhältnis erhalten.
  let w = bw;
  let h = bw / map.aspect;
  if (h > bh) {
    h = bh;
    w = bh * map.aspect;
  }
  const ox = bx + bw - w;
  const oy = valign === "bottom" ? by + bh - h : by;
  p.panel(ox - 24, oy - 24, w + 48, h + 48);
  const X = (v: number) => ox + v * w;
  const Y = (v: number) => oy + v * h;
  const n = map.x.length;
  const at = s.progress * s.lengthM;
  let cut = 0;
  while (cut < n && map.d[cut] <= at) cut++;
  const path = (a: number, b: number, here: "end" | "start" | null) => {
    c.beginPath();
    let open = false;
    const go = (x: number, y: number) => {
      if (open) c.lineTo(x, y);
      else c.moveTo(x, y);
      open = true;
    };
    if (here === "start") go(X(s.pos[0]), Y(s.pos[1]));
    for (let i = a; i < b; i++) go(X(map.x[i]), Y(map.y[i]));
    if (here === "end") go(X(s.pos[0]), Y(s.pos[1]));
  };
  const running = s.phase === "run";
  path(0, n, null);
  c.lineWidth = 13 * k;
  c.strokeStyle = p.shade(0.62);
  c.stroke();
  path(running ? cut : 0, n, running ? "start" : null);
  c.lineWidth = 5 * k;
  c.strokeStyle = p.st.text;
  c.stroke();
  if (s.phase !== "pre") {
    path(0, running ? cut : n, running ? "end" : null);
    c.lineWidth = 6.5 * k;
    c.strokeStyle = p.st.accent;
    c.stroke();
  }
  // Zielflagge als kleines Quadrat.
  const q = 6.5 * k;
  c.fillStyle = p.st.text;
  c.fillRect(X(map.x[n - 1]) - q, Y(map.y[n - 1]) - q, 2 * q, 2 * q);
  c.lineWidth = 2.5 * k;
  c.strokeStyle = p.shade(0.95);
  c.strokeRect(X(map.x[n - 1]) - q, Y(map.y[n - 1]) - q, 2 * q, 2 * q);
  const dot = (v: [number, number], color: string, r: number) => {
    // Außerhalb der WP (An-/Abfahrt) am Kartenrand halten.
    const cl = (z: number) => Math.max(-0.04, Math.min(1.04, z));
    c.beginPath();
    c.arc(X(cl(v[0])), Y(cl(v[1])), r, 0, Math.PI * 2);
    c.fillStyle = color;
    c.fill();
    c.lineWidth = 3 * k;
    c.strokeStyle = p.shade(0.95);
    c.stroke();
  };
  if (s.ghost) dot(s.ghost, p.st.ghost, 9 * k);
  dot(s.pos, p.st.text, 11 * k);
}

/**
 * G-Kreis als Kugel, die der Fliehkraft folgt: Bremsen = oben, Beschleunigen = unten,
 * Rechtskurve = links – so, wie es der Fahrer im Sitz spürt.
 */
function drawG(p: Pen, cx: number, cy: number, r: number, s: OverlayState, k: number) {
  const c = p.c;
  const { st } = p;
  const MAX = 1.25;
  p.panel(cx - r - 14, cy - r - 14, 2 * r + 28, 2 * r + 28);
  c.beginPath();
  c.arc(cx, cy, r, 0, Math.PI * 2);
  c.fillStyle = p.shade(st.backdrop === "panels" ? 1 : 0.42);
  c.fill();
  c.lineWidth = 3 * k;
  c.strokeStyle = "rgba(255, 255, 255, 0.8)";
  c.stroke();
  c.lineWidth = 1.5 * k;
  c.strokeStyle = "rgba(255, 255, 255, 0.32)";
  c.beginPath();
  c.arc(cx, cy, (r * 0.5) / MAX, 0, Math.PI * 2);
  c.moveTo(cx + r / MAX, cy);
  c.arc(cx, cy, r / MAX, 0, Math.PI * 2);
  c.moveTo(cx - r, cy);
  c.lineTo(cx + r, cy);
  c.moveTo(cx, cy - r);
  c.lineTo(cx, cy + r);
  c.stroke();
  const at = (lat: number, long: number): [number, number] => {
    const m = Math.hypot(lat, long);
    const f = (m > MAX ? MAX / m : 1) * (r / MAX);
    return [cx - lat * f, cy + long * f];
  };
  const tr = s.gTrail.map(([a, b]) => at(a, b));
  c.beginPath();
  tr.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  c.lineWidth = 5 * k;
  c.strokeStyle = st.accent;
  c.globalAlpha = 0.65;
  c.stroke();
  c.globalAlpha = 1;
  const [x, y] = at(s.latG, s.longG);
  c.beginPath();
  c.arc(x, y, 11 * k, 0, Math.PI * 2);
  c.fillStyle = st.accent;
  c.fill();
  c.lineWidth = 3 * k;
  c.strokeStyle = st.text;
  c.stroke();
}

// Verteilt Rechnungen des Auspuff-Simulators auf mehrere Worker und merkt sich
// Ergebnisse. Zwei Stufen: die Sofortkurve (grobes Netz, eine Annahme, an
// ähnlichen genauen Rechnungen abgeglichen) steht nach Sekundenbruchteilen, die
// genaue Kurve (feines Netz, vier Annahmen) nach wenigen Sekunden.

import type { EngineSpec, ExhaustSystem } from "../types";
import { ANCHORS } from "./anchors";
import type { WorkerReply } from "./exhaust.worker";
// Als Blob eingebettet: so braucht der Worker keine eigene Datei, die im
// iOS-Bundle (Assets unter /client/assets) unter einem anderen Pfad läge.
import ExhaustWorker from "./exhaust.worker?worker&inline";
import type { KernelJob } from "./kernel";
import {
  ASSUMPTIONS,
  ENGINE_GROUPS,
  ENGINE_PRESETS,
  MODEL_VERSION,
  RPM_EXACT,
  RPM_PREVIEW,
  SYSTEM_GROUPS,
  SYSTEM_PRESETS,
  comboKey,
  curveFromAssumptions,
  exactJobs,
  makeCurve,
  previewJobs,
  resolveSystem,
  smooth121,
  type ExhaustCurve,
} from "./model";

/** 0 = Sofortkurve am Regler … 3 = Hintergrund. */
export type Priority = 0 | 1 | 2 | 3;
export type Cancelled = () => boolean;

interface QueuedJob {
  job: KernelJob;
  cancelled: Cancelled;
  done(value: number[][] | null): void;
}
interface Slot {
  worker: Worker;
  idle: boolean;
  current: QueuedJob | null;
}

/** Genau gerechneter Fall, an dem ähnliche Sofortkurven ausgerichtet werden. */
interface Anchor {
  system: ExhaustSystem;
  engine: EngineSpec;
  exact: number[]; // Nm bei RPM_PREVIEW
  raw: number[]; // Rohwert der Sofortrechnung, geglättet
}

interface CacheEntry {
  s: ExhaustSystem;
  e: EngineSpec;
  nm: number[];
  range: [number, number];
  raw: number[];
}

const CACHE_KEY = "dragy.exhaust.cache";
const CACHE_MAX = 40;

const round1 = (y: number[]) => y.map((v) => +v.toFixed(1));

class ExhaustSolver {
  private slots: Slot[] = [];
  private queues: QueuedJob[][] = [[], [], [], []];
  private exactCache = new Map<string, ExhaustCurve>();
  private previewCache = new Map<string, ExhaustCurve>();
  private rawCache = new Map<string, number[]>();
  private anchors: Anchor[] = [];
  private stored = new Map<string, CacheEntry>();
  private loaded = false;
  private started = false;
  /** Grund, warum auf diesem Gerät nicht gerechnet werden kann. */
  error: string | null = null;
  private errorListeners = new Set<() => void>();

  onError(fn: () => void): () => void {
    this.errorListeners.add(fn);
    return () => this.errorListeners.delete(fn);
  }

  /** Bestes schon bekanntes Ergebnis, ohne zu rechnen. */
  peek(s: ExhaustSystem, e: EngineSpec): ExhaustCurve | undefined {
    this.load();
    const k = comboKey(s, e);
    return this.exactCache.get(k) ?? this.previewCache.get(k);
  }
  peekExact(s: ExhaustSystem, e: EngineSpec): ExhaustCurve | undefined {
    this.load();
    return this.exactCache.get(comboKey(s, e));
  }

  /** Sofortkurve. null, wenn abgebrochen oder nicht berechenbar. */
  async preview(
    s: ExhaustSystem,
    e: EngineSpec,
    priority: Priority,
    cancelled: Cancelled,
  ): Promise<ExhaustCurve | null> {
    const known = this.peek(s, e);
    if (known) return known;
    const raw = RPM_PREVIEW.map(() => NaN);
    await Promise.all(
      previewJobs(s, e).map(async ({ index, job }) => {
        const r = await this.enqueue(job, priority, cancelled);
        if (r) index.forEach((i, lane) => (raw[i] = r[0][lane]));
      }),
    );
    if (cancelled() || !raw.every(Number.isFinite)) return null;
    const curve = this.align(raw, s, e);
    this.rawCache.set(comboKey(s, e), raw);
    this.previewCache.set(comboKey(s, e), curve);
    return curve;
  }

  /** Genaue Kurve. null, wenn abgebrochen oder numerisch nicht stabil. */
  async exact(
    s: ExhaustSystem,
    e: EngineSpec,
    priority: Priority,
    cancelled: Cancelled,
    onProgress?: (share: number) => void,
  ): Promise<ExhaustCurve | null> {
    const known = this.peekExact(s, e);
    if (known) return known;
    const torque = ASSUMPTIONS.map(() => RPM_EXACT.map(() => NaN));
    const jobs = exactJobs(s, e);
    let finished = 0;
    await Promise.all(
      jobs.map(async ({ index, job }) => {
        const r = await this.enqueue(job, priority, cancelled);
        if (r) index.forEach((i, z) => r[z].forEach((v, lane) => (torque[lane][i] = v)));
        if (!cancelled()) onProgress?.(++finished / jobs.length);
      }),
    );
    if (cancelled() || !torque.flat().every(Number.isFinite)) return null;
    const c = curveFromAssumptions(torque);
    const curve = makeCurve(c.rpm, round1(c.nm), true, c.psRange);
    const raw = this.rawCache.get(comboKey(s, e));
    this.remember(s, e, curve, raw);
    if (raw && curve.psRange) {
      this.stored.set(comboKey(s, e), {
        s,
        e,
        nm: curve.nm,
        range: curve.psRange,
        raw: round1(raw),
      });
      this.save();
    }
    return curve;
  }

  /** Beendet die Worker, sobald niemand mehr rechnet (Speicher, Akku). */
  dispose() {
    for (const slot of this.slots) {
      slot.worker.terminate();
      slot.current?.done(null);
    }
    this.slots = [];
    for (const q of this.queues.splice(0, 4, [], [], [], [])) for (const j of q) j.done(null);
    this.started = false;
  }

  // -------------------------------------------------------------------------

  private enqueue(
    job: KernelJob,
    priority: Priority,
    cancelled: Cancelled,
  ): Promise<number[][] | null> {
    this.start();
    if (this.error) return Promise.resolve(null);
    return new Promise((done) => {
      this.queues[priority].push({ job, cancelled, done });
      this.pump();
    });
  }

  private next(): QueuedJob | undefined {
    for (const q of this.queues) {
      let j: QueuedJob | undefined;
      while ((j = q.shift())) {
        if (!j.cancelled()) return j;
        j.done(null);
      }
    }
    return undefined;
  }

  private pump() {
    for (const slot of this.slots) {
      if (!slot.idle) continue;
      const j = this.next();
      if (!j) return;
      slot.idle = false;
      slot.current = j;
      slot.worker.postMessage(j.job);
    }
  }

  private fail(message: string) {
    if (this.error) return;
    this.error = message;
    this.dispose();
    for (const fn of this.errorListeners) fn();
  }

  private start() {
    if (this.started || this.error) return;
    this.started = true;
    const count = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    try {
      for (let i = 0; i < count; i++) {
        const slot: Slot = { worker: new ExhaustWorker(), idle: false, current: null };
        slot.worker.onmessage = (ev: MessageEvent<WorkerReply>) => {
          const m = ev.data;
          if (m.type === "unsupported") {
            this.fail(m.message);
            return;
          }
          if (m.type === "result") {
            const j = slot.current;
            slot.current = null;
            j?.done(m.value);
          }
          slot.idle = true;
          this.pump();
        };
        slot.worker.onerror = () => this.fail("Rechenkern startet nicht");
        this.slots.push(slot);
      }
    } catch (err) {
      this.fail(String(err));
    }
  }

  /** Vorgerechnete Vorlagen und den Zwischenspeicher dieses Geräts laden. */
  private load() {
    if (this.loaded) return;
    this.loaded = true;
    for (const a of ANCHORS) {
      const s = SYSTEM_PRESETS.find((p) => p.id === a.system)?.system;
      const e = ENGINE_PRESETS.find((p) => p.id === a.engine)?.engine;
      if (s && e) this.remember(s, e, makeCurve(RPM_EXACT, a.nm, true, a.range), a.raw);
    }
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
      if (c?.model !== MODEL_VERSION) return;
      for (const x of c.entries as CacheEntry[]) {
        if (x.nm.length !== RPM_EXACT.length || x.raw.length !== RPM_PREVIEW.length) continue;
        this.remember(x.s, x.e, makeCurve(RPM_EXACT, x.nm, true, x.range), x.raw);
        this.stored.set(comboKey(x.s, x.e), x);
      }
    } catch {
      /* Zwischenspeicher ist nur eine Abkürzung */
    }
  }

  private save() {
    while (this.stored.size > CACHE_MAX) this.stored.delete(this.stored.keys().next().value!);
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ model: MODEL_VERSION, entries: [...this.stored.values()] }),
      );
    } catch {
      /* voll oder gesperrt */
    }
  }

  private remember(s: ExhaustSystem, e: EngineSpec, curve: ExhaustCurve, raw?: number[]) {
    this.exactCache.set(comboKey(s, e), curve);
    if (!raw) return;
    this.anchors.push({
      system: resolveSystem(s),
      engine: e,
      exact: RPM_PREVIEW.map((n) => curve.nm[RPM_EXACT.indexOf(n)]),
      raw: smooth121(raw),
    });
  }

  /**
   * Das grobe Netz liegt systematisch daneben, für ähnliche Anlagen aber gleich
   * weit. Deshalb wird die Sofortkurve um das Verhältnis genau/grob des
   * ähnlichsten schon genau gerechneten Falls verschoben.
   */
  private align(raw: number[], s: ExhaustSystem, e: EngineSpec): ExhaustCurve {
    const sys = resolveSystem(s);
    let best: Anchor | null = null;
    let bestDist = Infinity;
    for (const a of this.anchors) {
      const d = distance(a, sys, e);
      if (d < bestDist) {
        bestDist = d;
        best = a;
      }
    }
    const y = smooth121(raw);
    const nm = best
      ? y.map((v, i) => v * Math.max(0.75, Math.min(1.35, best.exact[i] / best.raw[i])))
      : y;
    return makeCurve(RPM_PREVIEW, nm, false);
  }
}

function distance(a: Anchor, s: ExhaustSystem, e: EngineSpec): number {
  let d = 0;
  for (const p of SYSTEM_GROUPS.flatMap((g) => g.params)) {
    d += Math.abs(a.system[p.key] - s[p.key]) / (p.max - p.min);
  }
  for (const p of ENGINE_GROUPS.flatMap((g) => g.params)) {
    d += Math.abs(a.engine[p.key] - e[p.key]) / (p.max - p.min);
  }
  if (a.system.junction !== s.junction) d += 1;
  if (a.system.bends !== s.bends) d += 0.3;
  if (a.engine.airbox !== e.airbox) d += 1;
  return d;
}

export const exhaustSolver = new ExhaustSolver();

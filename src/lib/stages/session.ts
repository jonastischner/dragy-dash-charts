// ---------------------------------------------------------------------------
// Ablaufsteuerung des WP-Moduls ohne React: Verbindung → Rohdaten sichern →
// WP-Erkennung → Läufe speichern → Oberfläche benachrichtigen.
//
// Regeln für Zeiten, die der Fahrer schon gesehen hat:
//  * Live, nach einem Neustart und beim Nachauswerten rechnet derselbe Code auf
//    denselben Rohbytes. Ein Lauf wird an Losrollen (±1 s) und Strecke erkannt.
//  * Ändert sich eine Mess-Linie, werden ALLE Läufe der Strecke neu geschnitten,
//    über alle Jahre. Jeder Lauf, dessen Zeit sich dadurch ändert, trägt danach
//    `recut` mit der alten Zeit ("neu ausgewertet"). Nichts ändert sich stumm.
//  * Eingaben des Fahrers (offizielle Zeit, Zuordnung, Löschen) gewinnen immer.
//
// Fortsetzen nach einem Neustart: ab 10 s nach dem letzten fertigen Lauf werden
// die gesicherten Rohdaten erneut eingespielt. Eine laufende WP geht so weiter.
// ---------------------------------------------------------------------------
import { adoptRun, calibrateFinish } from "./align";
import { analyzeRecording, StageEngine } from "./engine";
import { haversineM } from "./geo";
import { stageStore, type Recording, type StageStore, type StageVideo } from "./store";
import {
  createNativeTransport,
  createWebBluetoothTransport,
  nativeRecorderAvailable,
  StageRecorder,
  type NativeTransport,
  type StageRecorderPlugin,
  type Transport,
} from "./transport";
import type {
  Course,
  EngineConfig,
  EngineEvent,
  EnginePhase,
  EngineSnapshot,
  GpsSample,
  Rally,
  RallyStage,
  StageRun,
  TransportStatus,
} from "./types";
import { createUbxDecoder, encodeNavPvt, type UbxDecoder } from "./ubx";

// -------------------------------------------------- Zusatzfelder im Speicher

export interface RecutInfo {
  atMs: number;
  reason: string;
  prevStageTimeMs: number | null;
  prevDriveTimeMs: number | null;
}

/** Lauf, wie er im Speicher liegt: Vertrag plus Merker der Oberfläche. */
export type StoredRun = StageRun & {
  recut?: RecutInfo | null;
  /** Vom Fahrer einer WP zugeordnet; Neuauswertungen lassen das stehen. */
  stageEdited?: boolean;
  /** Zeit steht schon, die Messpunkte sind noch nicht übertragen (iPhone im Hintergrund). */
  noSamples?: boolean;
  /** Umstände für den Vergleich, z. B. "Nass gefahren". */
  note?: string;
  /** Passt nach einer Änderung der Strecke nicht mehr; Zeit stammt noch von vorher. */
  stale?: boolean;
};

export type StoredRally = Rally & {
  /** Gesetzt, solange der Rallyetag läuft – überlebt einen Neustart. */
  armedAt?: number | null;
  /** Gelöschte Läufe dürfen beim Nachauswerten nicht wieder auftauchen. */
  deletedRuns?: Array<{ courseId: string; launchMs: number; endMs?: number }>;
  /** Unfertige WPs aus dem Editor (z. B. noch ohne Koordinaten). */
  drafts?: unknown[];
};

export const SIM_PREFIX = "sim-";
export const isSim = (x: { id: string }): boolean => x.id.startsWith(SIM_PREFIX);

// ------------------------------------------------------------------- Zustand

export type SessionMode = "off" | "web" | "native" | "sim";

export interface FinishInfo {
  stageId: string | null;
  courseId: string;
  tMs: number;
  stageTimeMs: number | null;
  driveTimeMs: number;
  uncertaintyMs: number;
  provisional: boolean;
  /** Differenz zum letzten früheren Durchgang derselben Strecke; + = langsamer. */
  deltaMs: number | null;
  deltaTo: string | null;
  runId: string | null;
}

export interface SessionState {
  mode: SessionMode;
  armed: boolean;
  rally: StoredRally | null;
  courses: Course[];
  link: TransportStatus;
  /** Der Browser verlangt einen Tastendruck, um die Dragy wieder zu verbinden. */
  needsTap: boolean;
  phase: EnginePhase;
  stageId: string | null;
  courseId: string | null;
  launchMs: number | null;
  officialStartMs: number | null;
  distanceM: number;
  /** GPS-Zeit des letzten Punkts und wann er hier ankam (performance.now). */
  gpsMs: number | null;
  gpsAt: number;
  speedKmh: number;
  lastFinish: FinishInfo | null;
  completedStageIds: string[];
  recordedBytes: number;
  /** Lange Arbeit im Hintergrund, als Anzeigetext. */
  busy: string | null;
  error: string | null;
}

const LINK_OFF: TransportStatus = {
  state: "off",
  deviceName: null,
  batteryPct: null,
  rateHz: null,
  numSv: null,
  hAccM: null,
};

const IDLE: SessionState = {
  mode: "off",
  armed: false,
  rally: null,
  courses: [],
  link: LINK_OFF,
  needsTap: false,
  phase: "roaming",
  stageId: null,
  courseId: null,
  launchMs: null,
  officialStartMs: null,
  distanceM: 0,
  gpsMs: null,
  gpsAt: 0,
  speedKmh: 0,
  lastFinish: null,
  completedStageIds: [],
  recordedBytes: 0,
  busy: null,
  error: null,
};

export type Binding =
  | { mode: "web"; transport: Transport & { resume?(): Promise<boolean> } }
  | { mode: "sim"; transport: Transport }
  | { mode: "native"; transport: NativeTransport; plugin: StageRecorderPlugin };

export function defaultBinding(): Binding {
  return nativeRecorderAvailable()
    ? { mode: "native", transport: createNativeTransport(), plugin: StageRecorder }
    : { mode: "web", transport: createWebBluetoothTransport() };
}

export interface SessionOptions {
  store?: StageStore;
  /** Verbindung, wenn arm() keine mitbekommt. */
  binding?: () => Binding;
  flushMs?: number;
  /** Höchstens so oft wird die Oberfläche benachrichtigt (Ereignisse sofort). */
  notifyMs?: number;
  now?: () => number;
}

export interface RecutSummary {
  /** Zeiten, die sich geändert haben. */
  changed: number;
  added: number;
  removed: number;
  /** Läufe, die zur neuen Linie nicht mehr passen; ihre alte Zeit bleibt stehen. */
  stale: number;
  total: number;
}

const HOUR = 3_600_000;
const TAIL_MS = 10_000;
const SAME_LAUNCH_MS = 1000;
const ROTATE_BYTES = 12_000_000;
const NATIVE_PART_BYTES = 8_000_000;
const NATIVE_READ_BYTES = 512 * 1024;
const SLICE = 4096;

const pause = () => new Promise<void>((r) => setTimeout(r, 0));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const perfNow = () => (typeof performance === "undefined" ? Date.now() : performance.now());

export const bestTimeOf = (r: StageRun): number | null => r.stageTimeMs ?? r.driveTimeMs;

/** 3 Uhr nachts nach dem letzten Rallyetag, Ortszeit. */
export function rallyEndMs(r: Rally): number {
  const [y, m, d] = r.dateEnd.split("-").map(Number);
  const t = new Date(y, m - 1, d + 1, 3).getTime();
  return Number.isFinite(t) ? t : Infinity;
}

/** Selbsttätiges Ende; ein Probelauf außerhalb der Rallyetage endet nach 12 Stunden. */
function autoStopMs(r: StoredRally): number {
  const end = rallyEndMs(r);
  const armed = r.armedAt ?? 0;
  return armed > end || armed < Date.parse(`${r.dateStart}T00:00:00`) - 12 * HOUR
    ? armed + 12 * HOUR
    : end;
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** WP ist gefahren: mit Zeit, oder ohne, weil am Start die GPS-Daten fehlten. */
const driven = (r: StageRun): boolean =>
  r.status === "complete" || r.flags.includes("start-missing");

/** Tauglich als Referenz: vollständig und ohne Störung an den Linien. */
function goodReference(r: StageRun): boolean {
  const bad = [
    "gps-gap",
    "finish-in-gap",
    "length-mismatch",
    "length-unknown",
    "finish-offset",
    "low-accuracy",
    "rolling-start",
  ];
  return r.status === "complete" && r.kind === "race" && !r.flags.some((f) => bad.includes(f));
}

export class StageSession {
  readonly store: StageStore;
  private readonly makeBinding: () => Binding;
  private readonly flushMs: number;
  private readonly notifyMs: number;
  private readonly now: () => number;

  private state: SessionState = IDLE;
  private readonly listeners = new Set<() => void>();
  private readonly sampleListeners = new Set<(s: GpsSample[]) => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastNotify = 0;

  private binding: Binding | null = null;
  private unwire: Array<() => void> = [];
  private engine: StageEngine | null = null;
  private decoder: UbxDecoder = createUbxDecoder();
  /** Eigener Decoder nur für die Zeitstempel der gesicherten Stücke. */
  private stampDecoder: UbxDecoder = createUbxDecoder();
  private ticker: ReturnType<typeof setInterval> | null = null;

  /** Während die Erkennung neu aufgesetzt wird, warten Live-Daten hier. */
  private hold = false;
  private held: Uint8Array[] = [];
  private raw: Uint8Array[] = [];
  private rawBytes = 0;
  private rawFirst: number | null = null;
  private rawLast: number | null = null;
  private recordingId: string | null = null;
  private recordingBytes = 0;
  private flushChain: Promise<void> = Promise.resolve();
  private lastFlush = 0;

  /** iPhone: Erst nach dem ersten Abgleich kennt diese Seite alle erledigten WPs. */
  private nativeSynced = false;

  /** Alles, was Läufe oder Strecken ändert, läuft hintereinander. */
  private jobs: Promise<unknown> = Promise.resolve();
  private priors: StoredRun[] = [];
  private rallyNames = new Map<string, Rally>();
  private nativeSync: Promise<void> | null = null;
  private disposed = false;

  constructor(o: SessionOptions = {}) {
    this.store = o.store ?? stageStore;
    this.makeBinding = o.binding ?? defaultBinding;
    this.flushMs = o.flushMs ?? 5000;
    this.notifyMs = o.notifyMs ?? 150;
    this.now = o.now ?? Date.now;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibility);
      window.addEventListener("pagehide", this.onHide);
    }
  }

  // ------------------------------------------------------------- Beobachten

  getState = (): SessionState => this.state;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  /** Rohe Messpunkte, z. B. für "Start hier" bei der Besichtigung. */
  onSamples(l: (s: GpsSample[]) => void): () => void {
    this.sampleListeners.add(l);
    return () => void this.sampleListeners.delete(l);
  }

  private set(patch: Partial<SessionState>, urgent = true) {
    this.state = { ...this.state, ...patch };
    const fire = () => {
      this.notifyTimer = null;
      this.lastNotify = perfNow();
      for (const l of [...this.listeners]) l();
    };
    if (urgent) {
      if (this.notifyTimer) clearTimeout(this.notifyTimer);
      fire();
    } else if (!this.notifyTimer) {
      const wait = Math.max(0, this.notifyMs - (perfNow() - this.lastNotify));
      this.notifyTimer = setTimeout(fire, wait);
    }
  }

  /** Aufträge nacheinander; ein Fehler blockiert die folgenden nicht. */
  private run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.jobs.then(job);
    this.jobs = p.catch(() => undefined);
    return p;
  }

  /** Wartet, bis alle angestoßenen Arbeiten (Speichern, Neuauswertung) fertig sind. */
  async idle(): Promise<void> {
    for (let seen: unknown = null; seen !== this.jobs;) {
      seen = this.jobs;
      await this.jobs;
    }
    await this.flushChain;
  }

  // ------------------------------------------------------------ Start, Ende

  /**
   * Rallyetag starten. Muss im Browser direkt aus einem Tastendruck kommen, weil
   * nur dann die Geräteauswahl erscheinen darf.
   */
  async arm(rallyId: string, binding?: Binding): Promise<void> {
    this.disconnect();
    const b = (this.binding = binding ?? this.makeBinding());
    this.state = { ...IDLE, mode: b.mode };
    this.hold = true;
    this.held = [];
    this.wire(b);
    // Erst die Verbindung anstoßen, dann laden: Der Tastendruck verfällt schnell.
    const started = b.mode === "native" ? null : b.transport.start();
    await this.prepare(rallyId, true);
    if (b.mode === "native") {
      await this.configureNative();
      await b.transport.start();
      void this.syncNative();
    } else await started;
  }

  /**
   * Nach einem Neustart der App: laufenden Rallyetag ohne Zutun fortsetzen.
   * Liefert false, wenn keiner läuft.
   */
  async resume(binding?: Binding): Promise<boolean> {
    if (this.state.armed) return true;
    const list = (await this.store.listRallies()) as StoredRally[];
    const rally = list.find((r) => r.armedAt && !isSim(r));
    if (!rally) return false;
    if (this.now() > autoStopMs(rally)) {
      await this.store.saveRally({ ...rally, armedAt: null } as Rally);
      return false;
    }
    const b = (this.binding = binding ?? this.makeBinding());
    this.state = { ...IDLE, mode: b.mode };
    this.hold = true;
    this.held = [];
    this.wire(b);
    await this.prepare(rally.id, false);
    if (b.mode === "native") {
      await this.configureNative();
      await b.transport.start();
      void this.syncNative();
    } else if (b.mode === "web" && b.transport.resume) {
      const ok = await b.transport.resume();
      if (!ok) this.set({ needsTap: true });
    } else await b.transport.start();
    return true;
  }

  /** Aus einem Tastendruck: Verbindung wieder aufnehmen. */
  async reconnect(): Promise<void> {
    this.set({ needsTap: false, error: null });
    await this.binding?.transport.start();
  }

  /** Nur verbinden (Besichtigung), ohne Aufzeichnung und Erkennung. */
  async monitor(binding?: Binding): Promise<void> {
    if (this.state.armed) return;
    this.disconnect();
    const b = (this.binding = binding ?? this.makeBinding());
    this.state = { ...IDLE, mode: b.mode };
    this.unwire.push(
      b.transport.onStatus((link) => this.set({ link })),
      b.transport.onSamples((s) => this.live(s)),
    );
    await b.transport.start();
  }

  /** Rallyetag beenden: offene Läufe abschließen, Aufnahme schließen. */
  async stop(): Promise<void> {
    const { rally, armed } = this.state;
    const native = this.binding?.mode === "native";
    if (!armed || !rally) {
      this.disconnect();
      this.set({ ...IDLE });
      return;
    }
    if (native) await this.syncNative();
    for (const u of this.unwire.splice(0)) u();
    this.binding?.transport.stop();
    this.binding = null;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    await this.idle();
    if (this.engine && !native) this.handle(this.engine.flush());
    this.engine = null;
    await this.idle();
    await this.closeRecording();
    const fresh = (await this.store.getRally(rally.id)) as StoredRally | null;
    if (fresh) await this.store.saveRally({ ...fresh, armedAt: null } as Rally);
    this.set({ ...IDLE, lastFinish: this.state.lastFinish });
  }

  dispose(): void {
    this.disposed = true;
    void this.flush();
    this.disconnect();
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
      window.removeEventListener("pagehide", this.onHide);
    }
    if (this.notifyTimer) clearTimeout(this.notifyTimer);
    this.listeners.clear();
  }

  private disconnect() {
    for (const u of this.unwire.splice(0)) u();
    // Die native Aufnahme läuft ohne die Oberfläche weiter; nur stop() beendet sie.
    if (this.binding && this.binding.mode !== "native") this.binding.transport.stop();
    this.binding = null;
    this.engine = null;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.nativeSynced = false;
    this.recordingId = null;
    this.recordingBytes = 0;
    this.raw = [];
    this.rawBytes = 0;
    this.held = [];
    this.hold = false;
  }

  private wire(b: Binding) {
    const t = b.transport;
    this.unwire.push(
      t.onStatus((link) => {
        this.set({ link, needsTap: link.state === "live" ? false : this.state.needsTap });
        if (b.mode === "native" && this.state.armed && link.state === "off") this.checkNativeEnd();
      }),
    );
    if (b.mode === "native") {
      this.unwire.push(
        b.transport.onSamples((s) => this.live(s)),
        b.transport.onStageEvent((e) => {
          this.handle([e]);
          if (e.type === "run") void this.syncNative();
        }),
      );
    } else if (t.onRaw) this.unwire.push(t.onRaw((x) => this.receive(x)));
    // Simulation: Punkte als echte UBX-Bytes durch dieselbe Kette schicken.
    else this.unwire.push(t.onSamples((s) => this.receive(concat(s.map(encodeNavPvt)))));
    this.ticker = setInterval(() => this.tick(), 1000);
  }

  private async prepare(rallyId: string, fresh: boolean) {
    const rally = (await this.store.getRally(rallyId)) as StoredRally | null;
    if (!rally) throw new Error("Diese Rallye gibt es nicht mehr.");
    const armed: StoredRally = {
      ...rally,
      armedAt: fresh ? this.now() : (rally.armedAt ?? this.now()),
    };
    await this.store.saveRally(armed as Rally);
    await this.loadContext(armed);
    this.decoder = createUbxDecoder();
    this.stampDecoder = createUbxDecoder();
    this.set({ armed: true, rally: armed, error: null });
    if (this.binding?.mode !== "native") await this.run(() => this.rebuild());
    else this.hold = false;
  }

  private async loadContext(rally: StoredRally) {
    const ids = new Set(rally.stages.map((s) => s.courseId));
    const [courses, runs, rallies] = await Promise.all([
      this.store.listCourses(),
      this.store.listRuns(),
      this.store.listRallies(),
    ]);
    this.priors = runs.filter((r) => ids.has(r.courseId)) as StoredRun[];
    this.rallyNames = new Map(rallies.map((r) => [r.id, r]));
    this.state = {
      ...this.state,
      rally,
      courses: courses.filter((c) => ids.has(c.id)),
      completedStageIds: this.completedOf(rally.id),
    };
  }

  private completedOf(rallyId: string): string[] {
    const out = new Set<string>();
    for (const r of this.priors)
      if (r.rallyId === rallyId && r.kind === "race" && r.stageId && driven(r)) out.add(r.stageId);
    return [...out];
  }

  /** Erledigte WPs für das Nachspielen ab `from`: Was danach kommt, findet die Erkennung selbst. */
  private completedBefore(rallyId: string, from: number): string[] {
    return this.completedOf(rallyId).filter((id) =>
      this.priors.some(
        (r) =>
          r.rallyId === rallyId &&
          r.stageId === id &&
          driven(r) &&
          !r.noSamples &&
          r.launchMs < from,
      ),
    );
  }

  private config(completed: string[]): EngineConfig {
    return {
      rally: this.state.rally as Rally,
      courses: this.state.courses,
      completedStageIds: completed,
      source: this.binding?.mode === "sim" ? "sim" : "dragy",
    };
  }

  // --------------------------------------------------------------- Datenfluss

  private receive(bytes: Uint8Array) {
    this.raw.push(bytes);
    this.rawBytes += bytes.length;
    const stamped = this.stampDecoder.push(bytes);
    if (stamped.length) {
      this.rawFirst ??= stamped[0].tMs;
      this.rawLast = stamped[stamped.length - 1].tMs;
    }
    if (this.hold) this.held.push(bytes);
    else this.process(bytes);
    if (this.rawBytes > 256 * 1024 && !this.hold) void this.flush();
  }

  private process(bytes: Uint8Array) {
    const s = this.decoder.push(bytes);
    if (!s.length) return;
    if (this.engine) this.handle(this.engine.push(s));
    this.live(s);
  }

  /** Anzeige aus dem letzten Punkt; die Oberfläche hört das gedrosselt. */
  private live(s: GpsSample[]) {
    if (!s.length) return;
    for (const l of [...this.sampleListeners]) l(s);
    const last = s[s.length - 1];
    const snap = this.engine?.snapshot() ?? null;
    let distanceM = this.state.distanceM;
    if (snap) distanceM = snap.distanceM;
    else if (this.state.phase === "on-stage" && this.state.gpsMs !== null)
      for (const p of s) distanceM += p.speedMs * 0.04;
    this.set(
      {
        gpsMs: last.tMs,
        gpsAt: perfNow(),
        speedKmh: last.speedMs * 3.6,
        distanceM,
        ...(snap && snap.phase !== this.state.phase ? this.fromSnapshot(snap) : {}),
      },
      false,
    );
  }

  private fromSnapshot(s: EngineSnapshot): Partial<SessionState> {
    return {
      phase: s.phase,
      stageId: s.stageId,
      courseId: s.courseId,
      launchMs: s.launchMs,
      officialStartMs: s.officialStartMs,
      distanceM: s.distanceM,
    };
  }

  private handle(events: EngineEvent[]) {
    for (const e of events) {
      switch (e.type) {
        case "at-start":
          this.set({
            phase: "at-start",
            stageId: e.stageId,
            courseId: e.courseId,
            launchMs: null,
            officialStartMs: null,
            distanceM: 0,
          });
          break;
        case "left-start":
          this.set({ phase: "roaming", stageId: null, courseId: null, launchMs: null });
          break;
        case "launch":
          this.set({
            phase: "on-stage",
            stageId: e.stageId,
            courseId: e.courseId,
            launchMs: e.tMs,
            officialStartMs: e.officialStartMs,
            distanceM: 0,
          });
          break;
        case "finish":
          // Rollend durchfahrene Strecken (Besichtigung) sind keine Zeit für die Anzeige.
          if (e.stageId === null && e.stageTimeMs === null) break;
          this.set({
            phase: "finishing",
            lastFinish: {
              stageId: e.stageId,
              courseId: e.courseId,
              tMs: e.tMs,
              stageTimeMs: e.stageTimeMs,
              driveTimeMs: e.driveTimeMs,
              uncertaintyMs: e.uncertaintyMs,
              provisional: e.provisional,
              ...this.deltaFor(e.courseId, e.tMs - e.driveTimeMs, e.stageTimeMs, e.driveTimeMs),
              runId: null,
            },
          });
          break;
        case "split":
          break;
        case "run":
          this.onRun(e.run);
          break;
      }
    }
  }

  private onRun(run: StageRun) {
    const snap = this.engine?.snapshot() ?? null;
    if (snap) this.set(this.fromSnapshot(snap));
    else this.set({ phase: "roaming", stageId: null, launchMs: null });
    void this.run(async () => {
      try {
        const [saved] = await this.apply(
          [run.samples.length ? run : ({ ...run, noSamples: true } as StoredRun)],
          "Erkennung",
        );
        if (!saved) return;
        this.showResult(saved);
        if (this.binding && this.binding.mode !== "native") {
          await this.closeRecording();
          if (await this.adoptIfNeeded(saved)) await this.rebuild();
        }
      } catch (e) {
        this.set({ error: `Der Lauf konnte nicht gespeichert werden: ${message(e)}` });
      }
    });
  }

  private showResult(r: StoredRun) {
    if (r.status !== "complete" || r.kind !== "race" || r.driveTimeMs === null) return;
    const f = this.state.lastFinish;
    if (f && r.finishMs !== null && f.tMs > r.finishMs + 5000) return;
    this.set({
      completedStageIds: this.completedOf(r.rallyId),
      lastFinish: {
        stageId: r.stageId,
        courseId: r.courseId,
        tMs: r.finishMs as number,
        stageTimeMs: r.stageTimeMs,
        driveTimeMs: r.driveTimeMs,
        uncertaintyMs: r.uncertaintyMs,
        provisional: false,
        ...this.deltaFor(r.courseId, r.launchMs, r.stageTimeMs, r.driveTimeMs),
        runId: r.id,
      },
    });
  }

  private deltaFor(
    courseId: string,
    launchMs: number,
    stageTimeMs: number | null,
    driveTimeMs: number,
  ): { deltaMs: number | null; deltaTo: string | null } {
    const p = previousRun(this.priors, courseId, launchMs);
    if (!p) return { deltaMs: null, deltaTo: null };
    // Gleiches mit Gleichem: ab Startsignal nur, wenn beide eins haben.
    const official = stageTimeMs !== null && p.stageTimeMs !== null;
    const mine = official ? stageTimeMs : driveTimeMs;
    const theirs = official ? p.stageTimeMs : p.driveTimeMs;
    if (theirs === null) return { deltaMs: null, deltaTo: null };
    return { deltaMs: mine - theirs, deltaTo: this.runName(p) };
  }

  private runName(r: StoredRun): string {
    const rally = this.rallyNames.get(r.rallyId);
    const number = rally?.stages.find((s) => s.id === r.stageId)?.number ?? "früherem Lauf";
    if (r.rallyId === this.state.rally?.id) return number;
    return `${number} ${new Date(r.launchMs).getFullYear()}`;
  }

  // ------------------------------------------------------- Rohdaten sichern

  /** Alles Gepufferte festschreiben. */
  flush(): Promise<void> {
    this.lastFlush = perfNow();
    if (!this.raw.length || !this.state.rally) return this.flushChain;
    const rallyId = this.state.rally.id;
    const data = concat(this.raw);
    const gps = {
      firstMs: this.rawFirst ?? undefined,
      lastMs: this.rawLast ?? undefined,
    };
    this.raw = [];
    this.rawBytes = 0;
    this.rawFirst = this.rawLast = null;
    this.flushChain = this.flushChain.then(async () => {
      try {
        if (!this.recordingId) {
          const rec = await this.store.createRecording({
            rallyId,
            deviceName: this.state.link.deviceName,
            startedAt: gps.firstMs ?? this.now(),
          });
          this.recordingId = rec.id;
          this.recordingBytes = 0;
        }
        const rec = await this.store.appendRecordingChunk(this.recordingId, data, gps);
        this.recordingBytes = rec.bytes;
        this.set({ recordedBytes: this.state.recordedBytes + data.length }, false);
      } catch (e) {
        // Nicht verwerfen: beim nächsten Mal zusammen mit den neuen Daten versuchen.
        this.raw.unshift(data);
        this.rawBytes += data.length;
        this.rawFirst = gps.firstMs ?? this.rawFirst;
        this.rawLast ??= gps.lastMs ?? null;
        this.set({ error: `Aufzeichnung wird gerade nicht gespeichert: ${message(e)}` });
      }
    });
    return this.flushChain;
  }

  /** Neues Stück je WP: Nach einem Neustart muss nur das letzte gelesen werden. */
  private async closeRecording() {
    await this.flush();
    const id = this.recordingId;
    if (!id) return;
    this.recordingId = null;
    this.recordingBytes = 0;
    await this.store.finishRecording(id);
  }

  private tick() {
    if (this.disposed || !this.state.armed) return;
    if (this.binding?.mode === "native") {
      if (this.now() > autoStopMs(this.state.rally as StoredRally)) void this.stop();
      return;
    }
    if (!this.hold && perfNow() - this.lastFlush >= this.flushMs) void this.flush();
    if (this.recordingBytes > ROTATE_BYTES && this.state.phase === "roaming")
      void this.run(() => this.closeRecording());
    if (this.binding?.mode === "web" && this.now() > autoStopMs(this.state.rally as StoredRally))
      void this.stop();
  }

  private onVisibility = () => {
    if (document.visibilityState === "hidden") void this.flush();
    else if (this.binding?.mode === "native") void this.syncNative();
  };
  private onHide = () => void this.flush();

  // -------------------------------------------- Erkennung (wieder) aufsetzen

  /** Ende des letzten fertig geschnittenen Laufs dieser Rallye. */
  private cutoff(rallyId: string): number {
    let t = -Infinity;
    for (const r of this.priors)
      if (
        r.rallyId === rallyId &&
        driven(r) &&
        r.kind === "race" &&
        r.finishMs !== null &&
        !r.noSamples &&
        ownRecording(r)
      )
        t = Math.max(t, r.finishMs + TAIL_MS);
    // Sonst würde ein gelöschter Lauf beim Nachspielen seine WP wieder als erledigt melden.
    if (this.state.rally?.id === rallyId)
      for (const d of this.state.rally.deletedRuns ?? [])
        if (d.endMs !== undefined) t = Math.max(t, d.endMs + TAIL_MS);
    return t;
  }

  /**
   * Erkennung mit aktuellen Strecken neu starten und alles seit dem letzten
   * fertigen Lauf aus den Rohdaten nachspielen. Live-Daten warten solange.
   */
  private async rebuild(): Promise<void> {
    const rally = this.state.rally;
    if (!rally) return;
    if (!this.hold) {
      this.hold = true;
      this.held = [];
    }
    // Was bis hier ankam, liegt gleich im Speicher und wird von dort gelesen.
    const before = this.held.length;
    await this.flush();
    this.held.splice(0, before);
    const { engine, decoder } = await this.replay(rally);
    this.engine = engine;
    this.decoder = decoder;
    this.set({ ...this.fromSnapshot(engine.snapshot()) });
    this.hold = false;
    for (const b of this.held.splice(0)) this.process(b);
  }

  private async replay(rally: StoredRally) {
    const from = this.cutoff(rally.id);
    const engine = new StageEngine(this.config(this.completedBefore(rally.id, from)));
    const decoder = createUbxDecoder();
    const recs = (await this.store.listRecordings(rally.id))
      .filter((r) => r.chunks > 0 && (r.lastMs === null || r.lastMs > from))
      .sort((a, b) => a.startedAt - b.startedAt);
    const bytes = recs.reduce((n, r) => n + r.bytes, 0);
    if (bytes > 3_000_000) this.set({ busy: "Aufzeichnung wird geladen …" });
    const runs: StageRun[] = [];
    let finish: EngineEvent | null = null;
    let n = 0;
    try {
      for (const r of recs)
        for await (const c of this.store.readRecordingChunks(r.id)) {
          const s = decoder.push(c).filter((p) => p.tMs > from);
          for (const e of engine.push(s)) {
            if (e.type === "run") runs.push(e.run);
            else if (e.type === "finish") finish = e;
          }
          if ((n += c.length) > 2_000_000) {
            n = 0;
            await pause();
          }
        }
    } finally {
      if (this.state.busy) this.set({ busy: null });
    }
    if (finish) this.handle([finish]);
    if (runs.length)
      for (const r of await this.apply(runs, "Fortsetzen")) {
        this.showResult(r);
        // Referenz erst übernehmen, dann gilt sie beim nächsten Neuaufsetzen.
        await this.adoptIfNeeded(r);
      }
    return { engine, decoder };
  }

  // --------------------------------------------------------- Läufe speichern

  /**
   * Läufe einfügen oder ersetzen. Derselbe Lauf = gleiche Rallye, Losrollen ±1 s.
   * Gibt die gespeicherten Fassungen zurück; Gelöschtes wird übersprungen.
   */
  private async apply(runs: StageRun[], reason: string): Promise<StoredRun[]> {
    const out: StoredRun[] = [];
    const byRally = new Map<string, { rally: StoredRally | null; list: StoredRun[] }>();
    for (const cut of runs) {
      // Ohne gemessenen Start gibt es keine Zeit, das Ziel ist trotzdem bekannt: Der Lauf
      // endet 10 s danach. Ohne diese Angabe hielte die native Seite die WP für offen.
      const end = cut.samples.at(-1)?.tMs;
      const run =
        cut.flags.includes("start-missing") && cut.finishMs === null && end !== undefined
          ? { ...cut, finishMs: Math.round(end - TAIL_MS) }
          : cut;
      let ctx = byRally.get(run.rallyId);
      if (!ctx) {
        ctx = {
          rally: (await this.store.getRally(run.rallyId)) as StoredRally | null,
          list: (await this.store.listRunsByRally(run.rallyId)) as StoredRun[],
        };
        byRally.set(run.rallyId, ctx);
      }
      const gone = ctx.rally?.deletedRuns?.some(
        (d) => d.courseId === run.courseId && Math.abs(d.launchMs - run.launchMs) <= SAME_LAUNCH_MS,
      );
      const near = ctx.list.filter((r) => Math.abs(r.launchMs - run.launchMs) <= SAME_LAUNCH_MS);
      const old = near.find((r) => r.courseId === run.courseId) ?? near[0];
      // Nur solange er wirklich fehlt: Rückgängig oder ein anderes Gerät kann ihn zurückgeholt haben.
      if (gone && !old) continue;
      if (old?.stageEdited && old.courseId !== run.courseId) continue;
      if (old && !run.samples.length && !old.noSamples) {
        out.push(old);
        continue;
      }
      const next = old ? mergeRun(old, run, reason, this.now()) : (run as StoredRun);
      if (old) ctx.list.splice(ctx.list.indexOf(old), 1);
      ctx.list.push(next);
      out.push(next);
    }
    if (out.length) await this.store.saveRuns(out);
    for (const r of out) this.remember(r);
    return out;
  }

  private remember(r: StoredRun) {
    const { samples: _s, ...head } = r;
    this.priors = this.priors.filter((x) => x.id !== r.id);
    this.priors.push({ ...head, samples: [] } as StoredRun);
  }

  /**
   * Erster sauberer Lauf auf einer Strecke ohne Referenz: Linie und Richtungen
   * übernehmen. Danach alle Läufe der Strecke mit derselben Fassung neu schneiden.
   */
  private async adoptIfNeeded(run: StoredRun): Promise<boolean> {
    if (!goodReference(run)) return false;
    const course = await this.store.getCourse(run.courseId);
    if (!course || course.reference) return false;
    const full = run.samples.length ? run : await this.store.getRun(run.id);
    if (!full?.samples.length) return false;
    const next = adoptRun(course, full);
    if (!next.reference || next.reference === course.reference) return false;
    await this.saveCourseInner(next);
    await this.recutCourseInner(next, "Streckenverlauf übernommen");
    return true;
  }

  private async saveCourseInner(course: Course) {
    await this.store.saveCourse(course);
    if (this.state.courses.some((c) => c.id === course.id))
      this.set({ courses: this.state.courses.map((c) => (c.id === course.id ? course : c)) });
  }

  // -------------------------------------------------------- Neu auswerten

  /** Messpunkte rund um einen Lauf: aus den Rohdaten, sonst aus dem Lauf selbst. */
  private async samplesAround(run: StoredRun): Promise<GpsSample[]> {
    const from = run.launchMs - 90_000;
    const to = (run.finishMs ?? run.launchMs + 60_000) + 180_000;
    const recs = (run.rallyId ? await this.store.listRecordings(run.rallyId) : []).filter(
      (r) => r.firstMs !== null && r.lastMs !== null && r.firstMs < to && r.lastMs > from,
    );
    const out: GpsSample[] = [];
    if (ownRecording(run)) for (const s of await this.decode(recs, from, to)) out.push(s);
    const covers =
      out.length > 1 &&
      out[0].tMs <= run.launchMs - 3000 &&
      out[out.length - 1].tMs >= to - 170_000;
    if (covers) return out;
    return run.samples.length ? run.samples : ((await this.store.getRun(run.id))?.samples ?? []);
  }

  private async decode(recs: Recording[], from = -Infinity, to = Infinity): Promise<GpsSample[]> {
    const dec = createUbxDecoder();
    const out: GpsSample[] = [];
    let n = 0;
    for (const r of [...recs].sort((a, b) => a.startedAt - b.startedAt))
      for await (const c of this.store.readRecordingChunks(r.id)) {
        for (const s of dec.push(c)) if (s.tMs >= from && s.tMs <= to) out.push(s);
        if ((n += c.length) > 2_000_000) {
          n = 0;
          await pause();
        }
      }
    return out;
  }

  /** Alle Messpunkte einer Rallye, z. B. um WPs nachträglich zu setzen. */
  async rallySamples(rallyId: string): Promise<GpsSample[]> {
    if (this.state.rally?.id === rallyId) await this.flush();
    return this.decode(await this.store.listRecordings(rallyId));
  }

  async rallyRaw(rallyId: string): Promise<Uint8Array> {
    if (this.state.rally?.id === rallyId) await this.flush();
    const recs = (await this.store.listRecordings(rallyId)).sort(
      (a, b) => a.startedAt - b.startedAt,
    );
    const parts: Uint8Array[] = [];
    for (const r of recs) parts.push(await this.store.readRecording(r.id));
    return concat(parts);
  }

  /** Einen Lauf mit genau dieser Strecke und WP neu schneiden. */
  private async cutOne(
    run: StoredRun,
    course: Course,
    stage: RallyStage | null,
  ): Promise<StageRun | null> {
    const rally = (await this.store.getRally(run.rallyId)) ?? pseudoRally(run, course);
    const samples = await this.samplesAround(run);
    if (samples.length < 20) return null;
    const rule = stage?.startRule ?? (run.officialStartMs === null ? "launch" : "fullMinute");
    const one: RallyStage = stage ?? {
      id: "",
      number: "",
      courseId: course.id,
      plannedStartMs: null,
      startRule: rule,
    };
    const found = analyzeRecording(samples, {
      rally: { ...rally, stages: [{ ...one, courseId: course.id, plannedStartMs: null }] },
      courses: [course],
      source: run.source,
    })
      .filter((r) => Math.abs(r.launchMs - run.launchMs) < 5000 && r.status === run.status)
      .sort((a, b) => Math.abs(a.launchMs - run.launchMs) - Math.abs(b.launchMs - run.launchMs));
    const hit = found[0];
    if (!hit) return null;
    // Startregel "launch" vergibt formal eine Startzeit; ohne Raster bleibt sie leer.
    const official = run.officialStartMs !== null || rule !== "launch" || !!stage;
    return {
      ...hit,
      stageId: run.stageId,
      kind: run.kind,
      officialStartMs: official ? hit.officialStartMs : null,
      stageTimeMs: official ? hit.stageTimeMs : null,
      flags: [
        ...hit.flags,
        ...(official ? [] : (["no-official-start"] as const)),
        ...(!stage && run.flags.includes("extra-run") ? (["extra-run"] as const) : []),
      ],
    };
  }

  private async recutCourseInner(course: Course, reason: string): Promise<RecutSummary> {
    const runs = (await this.store.listRunsByCourse(course.id)) as StoredRun[];
    const sum: RecutSummary = { changed: 0, added: 0, removed: 0, stale: 0, total: runs.length };
    const save: StoredRun[] = [];
    for (const r of runs) {
      // Ohne gemessenen Start gibt es nichts neu zu schneiden.
      if (r.noSamples || r.flags.includes("start-missing")) continue;
      const rally = await this.store.getRally(r.rallyId);
      const cut = await this.cutOne(
        r,
        course,
        rally?.stages.find((s) => s.id === r.stageId) ?? null,
      );
      if (!cut) {
        if (!r.stale) await this.store.updateRun(r.id, { stale: true } as Partial<StageRun>);
        this.remember({ ...r, stale: true });
        sum.stale++;
        continue;
      }
      const next = mergeRun(r, cut, reason, this.now());
      if (timesDiffer(r, next)) sum.changed++;
      save.push(next);
      await pause();
    }
    if (save.length) await this.store.saveRuns(save);
    save.forEach((r) => this.remember(r));
    return sum;
  }

  /** Nach einer verschobenen Linie: Verlauf aus dem ersten sauberen Lauf neu übernehmen. */
  private async refit(courseId: string) {
    const list = (await this.store.listRunsByCourse(courseId)) as StoredRun[];
    for (const r of list) if (!r.stale && (await this.adoptIfNeeded(r))) return;
  }

  /** Strecke speichern. Ändern sich Mess-Linien, werden alle Läufe neu geschnitten. */
  saveCourse(course: Course, reason = "Strecke geändert"): Promise<RecutSummary | null> {
    return this.run(async () => {
      const old = await this.store.getCourse(course.id);
      const next = old && gatesDiffer(old, course) ? dropOldReference(old, course) : course;
      await this.saveCourseInner(next);
      const sum = old && gatesDiffer(old, next) ? await this.recutCourseInner(next, reason) : null;
      if (sum && !next.reference) await this.refit(next.id);
      await this.afterConfigChange();
      return sum;
    });
  }

  /** Vorschlag: Ziellinie nach den eingetragenen offiziellen Zeiten verschieben. */
  async previewCalibration(courseId: string) {
    const course = await this.store.getCourse(courseId);
    if (!course) return null;
    const runs = (await this.store.listRunsByCourse(courseId)).filter((r) => r.officialResultMs);
    return calibrateFinish(course, await this.store.getRuns(runs.map((r) => r.id)));
  }

  /** Start- oder Ziellinie dorthin legen, wo dieser Lauf wirklich begann bzw. endete. */
  async moveLineTo(runId: string, which: "start" | "finish"): Promise<RecutSummary | null> {
    const run = await this.store.getRun(runId);
    const course = run && (await this.store.getCourse(run.courseId));
    const rally = run && (await this.store.getRally(run.rallyId));
    if (!run || !course || !run.samples.length)
      throw new Error("Für diesen Lauf gibt es hier keine Messpunkte.");
    let p: { lat: number; lon: number } | null = null;
    if (which === "start") {
      // Im Stand vor dem Losrollen mitteln.
      const s = run.samples.filter(
        (q) => q.tMs >= run.launchMs - 3000 && q.tMs <= run.launchMs && q.speedMs < 1,
      );
      if (s.length)
        p = {
          lat: s.reduce((a, q) => a + q.lat, 0) / s.length,
          lon: s.reduce((a, q) => a + q.lon, 0) / s.length,
        };
    } else if (run.finishMs !== null) {
      // Die Zielzeit gilt für die Front; auf der Linie ist die Antenne etwas später.
      const v = Math.max(1, (run.finishSpeedKmh ?? 36) / 3.6);
      const t = run.finishMs + ((rally?.antennaToNoseM ?? 2) / v) * 1000;
      const k = run.samples.findIndex((q) => q.tMs >= t);
      const [a, b] = [run.samples[k - 1], run.samples[k]];
      if (a && b) {
        const u = (t - a.tMs) / (b.tMs - a.tMs || 1);
        p = { lat: a.lat + (b.lat - a.lat) * u, lon: a.lon + (b.lon - a.lon) * u };
      }
    }
    if (!p) throw new Error("Die Stelle lässt sich aus diesem Lauf nicht bestimmen.");
    return this.saveCourse(
      { ...course, [which]: { ...course[which], ...p, source: "track" } },
      which === "start" ? "Startlinie verschoben" : "Ziellinie verschoben",
    );
  }

  applyCalibration(course: Course): Promise<RecutSummary> {
    return this.run(async () => {
      await this.saveCourseInner(course);
      const sum = await this.recutCourseInner(
        course,
        "Ziellinie nach offizieller Zeit ausgerichtet",
      );
      await this.afterConfigChange();
      return sum;
    });
  }

  /**
   * Ganzen Rallyetag aus den Rohdaten neu auswerten. Findet auch WPs, die live
   * nicht erkannt wurden. Ohne Rohdaten werden die vorhandenen Läufe neu geschnitten.
   */
  recutRally(rallyId: string): Promise<RecutSummary> {
    return this.run(async () => {
      const rally = (await this.store.getRally(rallyId)) as StoredRally | null;
      if (!rally) throw new Error("Diese Rallye gibt es nicht mehr.");
      const all = await this.store.listCourses();
      const courses = all.filter((c) => rally.stages.some((s) => s.courseId === c.id));
      const samples = await this.rallySamples(rallyId);
      if (!samples.length) {
        const sum: RecutSummary = { changed: 0, added: 0, removed: 0, stale: 0, total: 0 };
        for (const c of courses) {
          const s = await this.recutCourseInner(c, "Neu ausgewertet");
          for (const k of Object.keys(sum) as Array<keyof RecutSummary>) sum[k] += s[k];
        }
        return sum;
      }
      const before = (await this.store.listRunsByRally(rallyId)) as StoredRun[];
      const live = this.state.armed && this.state.rally?.id === rallyId;
      const cut = analyzeRecording(samples, {
        rally,
        courses,
        source: isSim(rally) ? "sim" : "dragy",
      }).filter(
        // Läuft der Tag noch, wäre die gerade gefahrene WP hier ein "Abbruch".
        (r) => !(live && r.status === "aborted" && r.launchMs === this.state.launchMs),
      );
      const saved = await this.apply(cut, "Neu ausgewertet");
      const ids = new Set(saved.map((r) => r.id));
      const byId = new Map(before.map((r) => [r.id, r]));
      const sum: RecutSummary = {
        changed: saved.filter((r) => byId.has(r.id) && timesDiffer(byId.get(r.id)!, r)).length,
        added: saved.filter((r) => !byId.has(r.id)).length,
        removed: 0,
        stale: 0,
        total: saved.length,
      };
      const first = samples[0].tMs;
      const last = samples[samples.length - 1].tMs;
      for (const r of before) {
        if (ids.has(r.id) || !ownRecording(r)) continue;
        if (r.launchMs < first || r.launchMs > last) continue;
        if (r.officialResultMs || r.stageEdited || r.label) {
          await this.store.updateRun(r.id, { stale: true } as Partial<StageRun>);
          sum.stale++;
        } else {
          await this.store.deleteRun(r.id);
          this.priors = this.priors.filter((x) => x.id !== r.id);
          sum.removed++;
        }
      }
      for (const r of saved) await this.adoptIfNeeded(r);
      await this.afterConfigChange();
      return sum;
    });
  }

  // ------------------------------------------------------ Eingaben am Lauf

  setOfficialResult(runId: string, ms: number | null) {
    return this.store.updateRun(runId, { officialResultMs: ms });
  }

  /** Lauf einer anderen WP zuordnen; liegt die auf einer anderen Strecke, wird neu geschnitten. */
  assignRun(runId: string, stageId: string | null): Promise<void> {
    return this.run(async () => {
      const run = (await this.store.getRun(runId)) as StoredRun | null;
      if (!run) return;
      const rally = await this.store.getRally(run.rallyId);
      const stage = rally?.stages.find((s) => s.id === stageId) ?? null;
      let next: StoredRun = {
        ...run,
        stageId,
        stageEdited: true,
        flags: run.flags.filter((f) => f !== "extra-run"),
      };
      if (stage) next.kind = "race";
      if (stage && stage.courseId !== run.courseId) {
        const course = await this.store.getCourse(stage.courseId);
        const cut = course ? await this.cutOne({ ...run, stageId }, course, stage) : null;
        if (!cut)
          throw new Error(`Dieser Lauf führt nicht von Start bis Ziel über ${stage.number}.`);
        next = { ...mergeRun(next, cut, "Andere WP zugeordnet", this.now()), stageId };
      }
      await this.store.saveRun(next);
      this.remember(next);
      await this.afterConfigChange();
    });
  }

  /** Löscht den Lauf und gibt die Funktion zum Rückgängigmachen zurück. */
  deleteRun(runId: string): Promise<() => Promise<void>> {
    return this.run(async () => {
      const run = (await this.store.getRun(runId)) as StoredRun | null;
      if (!run) return async () => undefined;
      const videos = await this.store.listVideos(runId);
      const rally = (await this.store.getRally(run.rallyId)) as StoredRally | null;
      if (rally) {
        const next: StoredRally = {
          ...rally,
          deletedRuns: [
            ...(rally.deletedRuns ?? []),
            {
              courseId: run.courseId,
              launchMs: run.launchMs,
              ...(run.finishMs !== null && ownRecording(run) ? { endMs: run.finishMs } : {}),
            },
          ],
        };
        await this.store.saveRally(next as Rally);
        if (this.state.rally?.id === rally.id) this.set({ rally: next });
      }
      await this.store.deleteRun(runId);
      this.priors = this.priors.filter((r) => r.id !== runId);
      if (this.state.rally?.id === run.rallyId) await this.afterConfigChange();
      return () => this.restoreRun(run, videos);
    });
  }

  private restoreRun(run: StoredRun, videos: StageVideo[]): Promise<void> {
    return this.run(async () => {
      await this.store.saveRun(run);
      for (const v of videos) await this.store.saveVideo(v);
      this.remember(run);
      const rally = (await this.store.getRally(run.rallyId)) as StoredRally | null;
      if (rally)
        await this.store.saveRally({
          ...rally,
          deletedRuns: rally.deletedRuns?.filter(
            (d) => d.courseId !== run.courseId || d.launchMs !== run.launchMs,
          ),
        } as Rally);
      if (this.state.rally?.id === run.rallyId) await this.afterConfigChange();
    });
  }

  /** Rallye aus dem Editor speichern; ein laufender Tag übernimmt die Änderung sofort. */
  saveRally(rally: Rally, courses: Course[]): Promise<RecutSummary | null> {
    return this.run(async () => {
      let sum: RecutSummary | null = null;
      for (const c of courses) {
        const old = await this.store.getCourse(c.id);
        const next = old && gatesDiffer(old, c) ? dropOldReference(old, c) : c;
        await this.saveCourseInner(next);
        if (old && gatesDiffer(old, next)) {
          const s = await this.recutCourseInner(next, "Strecke geändert");
          if (!next.reference) await this.refit(next.id);
          sum = sum ? { ...s, changed: s.changed + sum.changed, stale: s.stale + sum.stale } : s;
        }
      }
      const old = (await this.store.getRally(rally.id)) as StoredRally | null;
      await this.store.saveRally({
        ...rally,
        armedAt: old?.armedAt ?? null,
        deletedRuns: old?.deletedRuns ?? [],
        updatedAt: this.now(),
      } as Rally);
      // Anderer Antennenabstand verschiebt jede Zielzeit dieser Rallye.
      if (old && old.antennaToNoseM !== rally.antennaToNoseM)
        for (const id of new Set(rally.stages.map((s) => s.courseId))) {
          const c = await this.store.getCourse(id);
          if (c) sum = await this.recutCourseInner(c, "Antennenabstand geändert");
        }
      await this.afterConfigChange();
      return sum;
    });
  }

  private async afterConfigChange() {
    const { armed, rally } = this.state;
    if (!armed || !rally) return;
    const fresh = (await this.store.getRally(rally.id)) as StoredRally | null;
    if (!fresh) return;
    await this.loadContext(fresh);
    if (this.binding?.mode === "native") {
      // Zuerst holen, was inzwischen im Hintergrund fertig wurde: Die Liste der erledigten WPs
      // gilt der nativen Seite als verbindlich.
      if (this.nativeSynced) await this.pullNative();
      await this.configureNative();
    } else await this.rebuild();
  }

  /** Kontoabgleich: etwas ändern, während sonst niemand Läufe oder Strecken ändert. */
  exclusive<T>(job: () => Promise<T>): Promise<T> {
    return this.run(job);
  }

  /**
   * Kontoabgleich: Rallyes und Strecken wurden am anderen Gerät geändert. Läufe, die hier
   * noch mit der alten Mess-Linie entstanden sind, werden neu geschnitten; ein laufender
   * Rallyetag übernimmt den neuen Stand sofort.
   */
  absorb(changed: { rallies: string[]; courses: string[]; recut: string[] }): Promise<void> {
    return this.run(async () => {
      for (const id of changed.recut) {
        const c = await this.store.getCourse(id);
        if (c) await this.recutCourseInner(c, "Strecke am anderen Gerät geändert");
      }
      const { armed, rally, courses } = this.state;
      if (!armed || !rally) return;
      if (changed.rallies.includes(rally.id) || courses.some((c) => changed.courses.includes(c.id)))
        await this.afterConfigChange();
    });
  }

  /** Fremde Aufzeichnung (VBOX, alter Dragy-Export) als Läufe einer Strecke übernehmen. */
  importRuns(
    course: Course,
    samples: GpsSample[],
    source: StageRun["source"],
    label: string,
    rally: Rally | null,
  ): Promise<StoredRun[]> {
    return this.run(async () => {
      const base = rally ?? pseudoRally({ launchMs: samples[0]?.tMs ?? 0 }, course);
      const cut = (startRule: RallyStage["startRule"]) =>
        analyzeRecording(samples, {
          rally: {
            ...base,
            stages: [1, 2, 3, 4, 5, 6].map((n) => ({
              id: `import-${n}`,
              number: "",
              courseId: course.id,
              plannedStartMs: null,
              startRule,
            })),
          },
          courses: [course],
          source,
        }).filter((r) => r.status === "complete");
      const runs = cut(
        rally?.stages.find((s) => s.courseId === course.id)?.startRule ?? "launch",
      ).map((r): StoredRun => {
        const own = rally?.stages.filter((s) => s.courseId === course.id) ?? [];
        return {
          ...r,
          rallyId: rally?.id ?? "",
          stageId: own.length === 1 ? own[0].id : null,
          kind: r.flags.includes("rolling-start") ? "recce" : "race",
          label,
          id: `import-${r.id}`,
        };
      });
      return runs.length ? this.apply(runs, "Import") : [];
    });
  }

  /** Alles Simulierte entfernen; echte Rallyes bleiben unberührt. */
  async removeSimulated(): Promise<void> {
    if (this.state.mode === "sim") await this.stop();
    await this.run(async () => {
      for (const r of await this.store.listRallies())
        if (isSim(r)) await this.store.deleteRally(r.id, { withRuns: true });
      for (const c of await this.store.listCourses())
        if (isSim(c)) {
          for (const r of await this.store.listRunsByCourse(c.id)) await this.store.deleteRun(r.id);
          await this.store.deleteCourse(c.id);
        }
      for (const r of await this.store.listRecordings())
        if (r.rallyId?.startsWith(SIM_PREFIX)) await this.store.deleteRecording(r.id);
    });
    if (!this.state.armed) this.set({ ...IDLE });
  }

  // ------------------------------------------------------------ iPhone nativ

  private async configureNative() {
    const b = this.binding;
    if (b?.mode !== "native" || !this.state.rally) return;
    const best: Record<string, number> = {};
    for (const r of this.priors) {
      if (r.status !== "complete" || r.kind !== "race" || r.rallyId === this.state.rally.id)
        continue;
      const t = bestTimeOf(r);
      if (t !== null) best[r.courseId] = Math.min(t, best[r.courseId] ?? Infinity);
    }
    const { completedStageIds: _c, ...base } = this.config([]);
    const { id, deletedRuns } = this.state.rally;
    const done = this.priors.filter(
      (r) => r.rallyId === id && r.kind === "race" && r.finishMs !== null && driven(r),
    );
    const cfg = {
      ...base,
      previousBest: best,
      // Womit die native Seite ihre Liste abgleicht: Bis completedUntilMs gilt der Stand hier,
      // spätere Läufe kennt nur sie.
      completedRuns: done.map((r) => ({
        stageId: r.stageId,
        courseId: r.courseId,
        launchMs: r.launchMs,
        finishMs: r.finishMs,
        timeMs: r.flags.includes("start-missing") ? null : bestTimeOf(r),
      })),
      completedUntilMs: Math.max(
        0,
        ...done.map((r) => r.finishMs as number),
        ...(deletedRuns ?? []).map((d) => d.endMs ?? 0),
      ),
      // Fehlt der Eintrag, führt die native Seite ihre eigene Liste weiter.
      ...(this.nativeSynced ? { completedStageIds: this.completedOf(this.state.rally.id) } : {}),
    };
    try {
      await b.transport.configure(cfg);
    } catch (e) {
      this.set({ error: `Die Aufnahme konnte nicht eingerichtet werden: ${message(e)}` });
    }
  }

  private checkNativeEnd() {
    const b = this.binding;
    if (b?.mode !== "native") return;
    void b.plugin.getStatus().then((s) => {
      // Die native Seite beendet den Tag nachts selbst.
      if ((s as { armed?: boolean }).armed === false && this.state.armed) void this.stop();
    });
  }

  /** Nachholen, was im Hintergrund passiert ist: Stand, Ereignisse, Rohdaten, Läufe. */
  syncNative(): Promise<void> {
    if (this.binding?.mode !== "native") return Promise.resolve();
    return (this.nativeSync ??= this.run(() => this.pullNative())
      .catch((e) => this.set({ error: `Abgleich mit der Aufnahme fehlgeschlagen: ${message(e)}` }))
      .then(() => {
        this.nativeSync = null;
      }));
  }

  private async pullNative() {
    const b = this.binding;
    const rally = this.state.rally;
    if (b?.mode !== "native" || !rally) return;
    const st = (await b.plugin.getStatus()) as TransportStatus & {
      snapshotJson?: string | null;
      recentEventsJson?: string | null;
    };
    const events = parseJson<EngineEvent[]>(st.recentEventsJson) ?? [];
    const own = events.filter((e) => e.type === "run" && e.run.rallyId === rally.id);
    // Zeiten sofort zeigen, auch wenn die Rohdaten noch unterwegs sind.
    const heads = own.map(
      (e) => ({ ...(e as { run: StageRun }).run, samples: [], noSamples: true }) as StoredRun,
    );
    for (const r of await this.apply(heads, "Erkennung")) this.showResult(r);
    const lastFinish = events.filter((e) => e.type === "finish").at(-1);
    if (lastFinish?.type === "finish" && lastFinish.tMs > (this.state.lastFinish?.tMs ?? 0))
      this.handle([lastFinish]);
    const snap = parseJson<EngineSnapshot>(st.snapshotJson);
    if (snap?.phase) this.set(this.fromSnapshot(snap));

    await this.pullRecordings(b.plugin, rally);
    const { engine: _e, runs } = await this.cutNative(rally);
    for (const r of runs) {
      this.showResult(r);
      if (await this.adoptIfNeeded(r)) await this.configureNative();
    }
    this.nativeSynced = true;
    this.set({ completedStageIds: this.completedOf(rally.id) });
  }

  private async cutNative(rally: StoredRally) {
    const from = this.cutoff(rally.id);
    const recs = (await this.store.listRecordings(rally.id)).filter(
      (r) => r.lastMs === null || r.lastMs > from,
    );
    const engine = new StageEngine(this.config(this.completedBefore(rally.id, from)));
    const samples = (await this.decode(recs)).filter((s) => s.tMs > from);
    const found: StageRun[] = [];
    // Kein flush(): Eine noch laufende WP wäre sonst ein "Abbruch".
    for (let i = 0; i < samples.length; i += SLICE)
      for (const e of engine.push(samples.slice(i, i + SLICE)))
        if (e.type === "run") found.push(e.run);
    return { engine, runs: await this.apply(found, "Rohdaten ausgewertet") };
  }

  /** Neue Bytes der nativen Tagesdateien holen. Die gespeicherte Länge ist die Fortsetzungsstelle. */
  private async pullRecordings(plugin: StageRecorderPlugin, rally: StoredRally) {
    const { recordings } = await plugin.listRecordings();
    const a = Date.parse(`${rally.dateStart}T00:00:00Z`) - 26 * HOUR;
    const z = Date.parse(`${rally.dateEnd}T00:00:00Z`) + 50 * HOUR;
    const all = await this.store.listRecordings();
    for (const f of recordings.sort((x, y) => x.startedMs - y.startedMs)) {
      if (f.startedMs < a || f.startedMs > z) continue;
      const parts = all
        .filter((r) => r.id.startsWith(`native-${f.name}#`))
        .sort((x, y) => x.startedAt - y.startedAt);
      let offset = parts.reduce((n, r) => n + r.bytes, 0);
      if (offset >= f.bytes) continue;
      let part = parts.at(-1) ?? null;
      let index = parts.length;
      const dec = createUbxDecoder();
      const big = f.bytes - offset > 2_000_000;
      for (;;) {
        if (big)
          this.set({
            busy: `Aufzeichnung wird übertragen … ${Math.round((offset / f.bytes) * 100)} %`,
          });
        const r = await plugin.readRecording({ name: f.name, offset, length: NATIVE_READ_BYTES });
        const bytes = base64ToBytes(r.base64);
        if (!bytes.length) break;
        const s = dec.push(bytes);
        if (!part || part.rallyId !== rally.id || part.bytes > NATIVE_PART_BYTES) {
          if (part) await this.store.finishRecording(part.id);
          part = await this.store.createRecording({
            id: `native-${f.name}#${String(index++).padStart(3, "0")}`,
            rallyId: rally.id,
            deviceName: this.state.link.deviceName,
            startedAt: s[0]?.tMs ?? f.startedMs + index,
          });
        }
        part = await this.store.appendRecordingChunk(part.id, bytes, {
          firstMs: s[0]?.tMs,
          lastMs: s.at(-1)?.tMs,
        });
        offset += bytes.length;
        if (r.eof) break;
      }
    }
    if (this.state.busy) this.set({ busy: null });
  }
}

// -------------------------------------------------------------------- Hilfen

function parseJson<T>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

/** Stammt aus der eigenen Tagesaufzeichnung, nicht aus einer importierten Datei. */
const ownRecording = (r: StageRun): boolean =>
  (r.source === "dragy" || r.source === "sim") && !r.id.startsWith("import-");

/** Jüngster früherer Durchgang derselben Strecke. */
export function previousRun<T extends StageRun>(
  runs: T[],
  courseId: string,
  launchMs: number,
): T | null {
  let best: T | null = null;
  for (const r of runs)
    if (
      r.courseId === courseId &&
      r.status === "complete" &&
      r.kind === "race" &&
      r.driveTimeMs !== null &&
      r.launchMs < launchMs - SAME_LAUNCH_MS &&
      (!best || r.launchMs > best.launchMs)
    )
      best = r;
  return best;
}

/** Ab hier gilt eine Zeit als geändert; das GPS löst um ein Vielfaches gröber auf. */
const NOTICEABLE_MS = 5;

function timesDiffer(a: StageRun, b: StageRun): boolean {
  const d = (x: number | null, y: number | null) =>
    x === null || y === null ? x !== y : Math.abs(x - y) >= NOTICEABLE_MS;
  return d(a.stageTimeMs, b.stageTimeMs) || d(a.driveTimeMs, b.driveTimeMs);
}

/** Neue Messung übernehmen, Eingaben des Fahrers behalten, Änderungen kenntlich machen. */
function mergeRun(old: StoredRun, cut: StageRun, reason: string, atMs: number): StoredRun {
  const changed = timesDiffer(old, cut);
  return {
    ...cut,
    // Unterhalb der Messgenauigkeit bleibt die bereits gezeigte Zeit stehen.
    ...(changed || old.noSamples
      ? {}
      : {
          launchMs: old.launchMs,
          officialStartMs: old.officialStartMs,
          finishMs: old.finishMs,
          stageTimeMs: old.stageTimeMs,
          driveTimeMs: old.driveTimeMs,
        }),
    id: old.id,
    officialResultMs: old.officialResultMs ?? null,
    ...(old.label !== undefined ? { label: old.label } : {}),
    stageId: old.stageEdited ? old.stageId : cut.stageId,
    flags: old.stageEdited ? cut.flags.filter((f) => f !== "extra-run") : cut.flags,
    kind: old.stageEdited ? old.kind : cut.kind,
    ...(old.stageEdited ? { stageEdited: true } : {}),
    ...(old.note ? { note: old.note } : {}),
    recut: changed
      ? {
          atMs,
          reason,
          // Bei mehrfacher Neuauswertung zählt die zuletzt gezeigte Zeit.
          prevStageTimeMs: old.stageTimeMs,
          prevDriveTimeMs: old.driveTimeMs,
        }
      : (old.recut ?? null),
    stale: false,
    noSamples: (cut as StoredRun).noSamples ?? false,
  };
}

export function gatesDiffer(a: Course, b: Course): boolean {
  const g = (x: Course["start"], y: Course["start"]) =>
    haversineM(x, y) > 0.05 || x.headingDeg !== y.headingDeg || x.halfWidthM !== y.halfWidthM;
  return (
    g(a.start, b.start) ||
    g(a.finish, b.finish) ||
    a.kind !== b.kind ||
    a.lengthM !== b.lengthM ||
    a.laps !== b.laps ||
    a.splits.length !== b.splits.length ||
    a.splits.some((s, i) => g(s, b.splits[i]))
  );
}

/**
 * Verschobene Linie: Richtung und Referenz stammen noch von der alten. Beides
 * fällt weg und kommt mit dem nächsten sauberen Lauf neu dazu.
 */
function dropOldReference(old: Course, next: Course): Course {
  const moved = haversineM(old.start, next.start) > 1 || haversineM(old.finish, next.finish) > 1;
  if (!moved || next.reference !== old.reference) return next;
  return {
    ...next,
    reference: null,
    start: { ...next.start, headingDeg: null },
    finish: { ...next.finish, headingDeg: null },
  };
}

function pseudoRally(at: { launchMs: number }, course: Course): Rally {
  const day = new Date(at.launchMs).toISOString().slice(0, 10);
  return {
    id: "",
    name: "Import",
    dateStart: day,
    dateEnd: day,
    vehicleName: "",
    antennaToNoseM: 2,
    stages: [
      { id: "", number: "", courseId: course.id, plannedStartMs: null, startRule: "launch" },
    ],
    createdAt: 0,
    updatedAt: 0,
  };
}

let shared: StageSession | null = null;
/** Eine Sitzung je App: Der Rallyetag läuft weiter, auch wenn das WP-Modul geschlossen ist. */
export const appSession = (): StageSession => (shared ??= new StageSession());

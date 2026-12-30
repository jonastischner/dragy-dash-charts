// ---------------------------------------------------------------------------
// Lokaler Speicher des WP-Moduls: eigene IndexedDB "rally-stages", getrennt von
// der bestehenden Datenbank "dragy-analyse". Ohne IndexedDB (Tests, privater
// Modus) arbeitet dieselbe API im Arbeitsspeicher – `isPersistent()` sagt es der UI.
//
// Messpunkte liegen getrennt von den Lauf-Kopfdaten: Listen laden in Millisekunden,
// 25-Hz-Daten nur bei Bedarf. Roh-UBX wird stückweise angehängt und je Stück in
// einer Transaktion festgeschrieben – ein Absturz kostet höchstens das letzte Stück.
// ---------------------------------------------------------------------------
import type { Course, Rally, StageRun } from "./types";
import { newId } from "./io/common";
import { packSamples, unpackSamples, type PackedSamples } from "./io/pack";
import { createBackup, mergeBackup, parseBackup, type MergeResult } from "./io/backup";

const DB_NAME = "rally-stages";
/** 2: Merker für den Kontoabgleich (cloud/sync.ts). Vorhandene Daten bleiben unangetastet. */
const DB_VERSION = 2;

export interface Recording {
  id: string;
  rallyId: string | null;
  deviceName: string | null;
  startedAt: number;
  /** null = läuft noch oder wurde durch Absturz beendet (Daten sind trotzdem da). */
  endedAt: number | null;
  /** GPS-Zeit des ersten/letzten Punkts, sofern gemeldet. */
  firstMs: number | null;
  lastMs: number | null;
  bytes: number;
  chunks: number;
  note?: string;
}

/** Zuordnung Video ↔ Lauf. Die Videodatei selbst bleibt in der Mediathek. */
export interface StageVideo {
  id: string;
  runId: string;
  fileName: string;
  sizeBytes: number;
  lastModified: number;
  /** GPS-Zeit (UTC ms) des Videobilds bei 0:00 → gpsMs = offsetMs + Videozeit. */
  offsetMs: number | null;
  syncMethod: "auto" | "launch" | "finish" | "manual" | null;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  createdAt: number;
  updatedAt: number;
}

type RunHead = Omit<StageRun, "samples">;
interface RunSamples {
  id: string;
  data: PackedSamples;
}
interface Chunk {
  recordingId: string;
  seq: number;
  data: Uint8Array;
}

type StoreName =
  | "rallies"
  | "courses"
  | "runs"
  | "runSamples"
  | "recordings"
  | "recordingChunks"
  | "videos"
  | "outbox"
  | "syncState"
  | "syncBase"
  | "syncMeta";

export type ChangeKind = "rallies" | "courses" | "runs" | "recordings" | "videos";
export interface StoreChange {
  kind: ChangeKind;
  op: "put" | "delete";
  ids: string[];
  /** Kam aus dem Konto, nicht von diesem Gerät. */
  remote?: boolean;
}

// ------------------------------------------------------------ Kontoabgleich

/** Merker "hier geändert, noch nicht im Konto". Entsteht in derselben Transaktion wie die Änderung. */
export interface OutboxEntry {
  /** `${kind}:${id}` */
  key: string;
  kind: ChangeKind;
  id: string;
  op: "put" | "delete";
  at: number;
  /** Zählt je Änderung hoch: So fällt auf, wenn während des Abgleichs noch etwas dazukam. */
  n: number;
  /** Auch die Messpunkte wurden neu geschrieben. */
  samples: boolean;
}

/** Zugriff für cloud/sync.ts. Die Datensätze in `syncState`/`syncBase` gehören dem Abgleich. */
export interface StageSyncStore {
  outbox(): Promise<OutboxEntry[]>;
  pendingEntry(key: string): Promise<OutboxEntry | null>;
  states<T>(): Promise<T[]>;
  state<T>(key: string): Promise<T | null>;
  base(key: string): Promise<unknown>;
  meta<T>(key: string): Promise<T | null>;
  setMeta(key: string, value: unknown): Promise<void>;
  /** Kopfdatensatz ohne Messpunkte. */
  item<T>(kind: ChangeKind, id: string): Promise<T | null>;
  packed(runId: string): Promise<PackedSamples | null>;
  /**
   * Schreibt alles in einer Transaktion – aber nur, wenn der Merker noch so aussieht wie beim
   * Lesen (`seen`). Liefert false, wenn der Benutzer inzwischen weitergearbeitet hat.
   */
  apply(w: SyncWrite): Promise<boolean>;
  /** Quelle für Messpunkte, die nur im Konto liegen. */
  setRemote(r: RemoteSource | null): void;
  /** Alle WP-Daten dieses Geräts entfernen (Kontowechsel). */
  wipe(): Promise<void>;
  /** Merker des Abgleichs vergessen: Alles gilt danach als noch nicht im Konto. */
  resetSync(): Promise<void>;
}

export interface SyncWrite {
  kind: ChangeKind;
  id: string;
  /** undefined = Merker nicht prüfen. */
  seen?: OutboxEntry | null;
  item?: { id: string };
  remove?: boolean;
  packed?: PackedSamples;
  /** Stücke einer aus dem Konto geladenen Aufnahme. */
  chunks?: Uint8Array[];
  state?: { key: string };
  base?: unknown;
  clearOutbox?: boolean;
  /** Bleibt nach dem Zusammenführen noch hochzuladen, obwohl es bisher keinen Merker gab. */
  mark?: { at: number; samples: boolean };
  /** Oberfläche nicht benachrichtigen. */
  silent?: boolean;
}

export interface RemoteSource {
  /** Fehlende Messpunkte aus dem Konto holen; true = danach vollständig vorhanden. */
  ensureRun(runId: string): Promise<boolean>;
  ensureRecording(recordingId: string): Promise<boolean>;
}

// ------------------------------------------------------------------ Backends

type Key = string | [string, number];
interface Op {
  store: StoreName;
  put?: unknown;
  del?: Key;
  /** Alle Stücke einer Aufnahme löschen. */
  delRecordingChunks?: string;
  /** Merker für den Kontoabgleich setzen bzw. fortschreiben. */
  mark?: Omit<OutboxEntry, "n" | "key">;
  clear?: boolean;
}

const nextMark = (old: OutboxEntry | undefined, m: NonNullable<Op["mark"]>): OutboxEntry => ({
  ...m,
  key: `${m.kind}:${m.id}`,
  n: (old?.n ?? 0) + 1,
  samples: m.op === "put" && (m.samples || (old?.op === "put" && old.samples)),
});
const sameMark = (a: OutboxEntry | null | undefined, b: OutboxEntry | null | undefined) =>
  (!a && !b) || (!!a && !!b && a.n === b.n && a.at === b.at && a.op === b.op);

interface Backend {
  persistent: boolean;
  get<T>(store: StoreName, key: Key): Promise<T | undefined>;
  all<T>(store: StoreName, index?: string, value?: string): Promise<T[]>;
  /** Alles oder nichts. */
  write(ops: Op[], durable?: boolean): Promise<void>;
  /** Wie write, aber nur, wenn der Merker unter `key` noch `seen` entspricht. */
  writeIf(key: string, seen: OutboxEntry | null, ops: Op[]): Promise<boolean>;
  /** Lesen–Ändern–Schreiben in EINER Transaktion. */
  append(
    recordingId: string,
    data: Uint8Array,
    patch: (r: Recording) => Recording,
  ): Promise<Recording>;
  chunk(recordingId: string, seq: number): Promise<Uint8Array | undefined>;
}

const chunkRange = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);

class IdbBackend implements Backend {
  persistent = true;
  private db: Promise<IDBDatabase> | null = null;

  open(): Promise<IDBDatabase> {
    this.db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const mk = (n: StoreName, keyPath: string | string[], idx: string[] = []) => {
          if (db.objectStoreNames.contains(n)) return;
          const s = db.createObjectStore(n, { keyPath });
          for (const i of idx) s.createIndex(i, i);
        };
        mk("rallies", "id");
        mk("courses", "id");
        mk("runs", "id", ["courseId", "rallyId"]);
        mk("runSamples", "id");
        mk("recordings", "id", ["rallyId"]);
        mk("recordingChunks", ["recordingId", "seq"]);
        mk("videos", "id", ["runId"]);
        mk("outbox", "key");
        mk("syncState", "key");
        mk("syncBase", "key");
        mk("syncMeta", "key");
      };
      req.onsuccess = () => {
        const db = req.result;
        const drop = () => (this.db = null);
        // iOS trennt die Verbindung im Hintergrund gern von sich aus.
        db.onclose = drop;
        db.onversionchange = () => {
          db.close();
          drop();
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error("Datenbank lässt sich nicht öffnen."));
      req.onblocked = () => reject(new Error("Datenbank ist in einem anderen Fenster gesperrt."));
    }).catch((e) => {
      this.db = null;
      throw e;
    });
    return this.db;
  }

  private async tx<T>(
    stores: StoreName[],
    mode: IDBTransactionMode,
    run: (t: IDBTransaction, done: (v: T) => void) => void,
    durable = false,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let started = false;
      try {
        const db = await this.open();
        return await new Promise<T>((resolve, reject) => {
          const t = durable
            ? db.transaction(stores, mode, { durability: "strict" })
            : db.transaction(stores, mode);
          started = true;
          let value: T;
          run(t, (v) => (value = v));
          // Erst nach "complete" ist es wirklich geschrieben.
          t.oncomplete = () => resolve(value);
          t.onabort = () => reject(t.error ?? new Error("Speichern abgebrochen."));
          t.onerror = () => reject(t.error);
        });
      } catch (e) {
        const name = (e as DOMException)?.name;
        // Verlorene Verbindung: einmal neu öffnen. Abgebrochene Transaktionen haben nichts
        // geschrieben, eine Wiederholung erzeugt also keine doppelten Stücke.
        const lost =
          name === "InvalidStateError" || (name === "UnknownError" && attempt === 0) || !started;
        if (attempt === 0 && lost && name !== "QuotaExceededError") {
          this.db = null;
          continue;
        }
        if (name === "QuotaExceededError")
          throw new Error("Der Speicher des Geräts ist voll. Bitte alte Aufnahmen löschen.");
        throw e;
      }
    }
  }

  get<T>(store: StoreName, key: Key) {
    return this.tx<T | undefined>([store], "readonly", (t, done) => {
      const r = t.objectStore(store).get(key);
      r.onsuccess = () => done(r.result as T | undefined);
    });
  }

  all<T>(store: StoreName, index?: string, value?: string) {
    return this.tx<T[]>([store], "readonly", (t, done) => {
      const s = t.objectStore(store);
      const r = index ? s.index(index).getAll(value) : s.getAll();
      r.onsuccess = () => done(r.result as T[]);
    });
  }

  write(ops: Op[], durable = false) {
    if (!ops.length) return Promise.resolve();
    return this.tx<void>(
      [...new Set(ops.map((o) => o.store))],
      "readwrite",
      (t, done) => {
        this.run(t, ops);
        done();
      },
      durable,
    );
  }

  private run(t: IDBTransaction, ops: Op[]) {
    for (const o of ops) {
      const s = t.objectStore(o.store);
      const m = o.mark;
      if (m) {
        const g = s.get(`${m.kind}:${m.id}`);
        g.onsuccess = () => s.put(nextMark(g.result as OutboxEntry | undefined, m));
      } else if (o.clear) s.clear();
      else if (o.put !== undefined) s.put(o.put);
      else if (o.delRecordingChunks !== undefined) s.delete(chunkRange(o.delRecordingChunks));
      else if (o.del !== undefined) s.delete(o.del);
    }
  }

  writeIf(key: string, seen: OutboxEntry | null, ops: Op[]) {
    return this.tx<boolean>(
      [...new Set<StoreName>(["outbox", ...ops.map((o) => o.store)])],
      "readwrite",
      (t, done) => {
        const g = t.objectStore("outbox").get(key);
        g.onsuccess = () => {
          const ok = sameMark(g.result as OutboxEntry | undefined, seen);
          if (ok) this.run(t, ops);
          done(ok);
        };
      },
      true,
    );
  }

  append(recordingId: string, data: Uint8Array, patch: (r: Recording) => Recording) {
    return this.tx<Recording>(
      ["recordings", "recordingChunks"],
      "readwrite",
      (t, done) => {
        const rs = t.objectStore("recordings");
        const g = rs.get(recordingId);
        g.onsuccess = () => {
          const rec = g.result as Recording | undefined;
          if (!rec) return t.abort();
          const chunk: Chunk = { recordingId, seq: rec.chunks, data };
          t.objectStore("recordingChunks").add(chunk);
          const next = patch(rec);
          rs.put(next);
          done(next);
        };
      },
      true,
    );
  }

  async chunk(recordingId: string, seq: number) {
    return (await this.get<Chunk>("recordingChunks", [recordingId, seq]))?.data;
  }
}

class MemoryBackend implements Backend {
  persistent = false;
  private m = new Map<StoreName, Map<string, unknown>>();
  private s(n: StoreName) {
    let x = this.m.get(n);
    if (!x) this.m.set(n, (x = new Map()));
    return x;
  }
  private key(store: StoreName, v: unknown) {
    const o = v as { id: string; key?: string } & Chunk;
    if (store === "recordingChunks") return `${o.recordingId}#${o.seq}`;
    return store === "outbox" || store.startsWith("sync") ? (o.key as string) : o.id;
  }
  async get<T>(store: StoreName, key: Key) {
    const v = this.s(store).get(Array.isArray(key) ? `${key[0]}#${key[1]}` : key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async all<T>(store: StoreName, index?: string, value?: string) {
    const v = [...this.s(store).values()] as Array<Record<string, unknown>>;
    return structuredClone(index ? v.filter((x) => x[index] === value) : v) as T[];
  }
  async write(ops: Op[]) {
    // Erst kopieren, dann übernehmen: ein Kopierfehler lässt nichts halb zurück.
    const c = ops.map((o) => ({
      ...o,
      put: o.put === undefined ? undefined : structuredClone(o.put),
    }));
    for (const o of c) {
      const s = this.s(o.store);
      if (o.mark) {
        const k = `${o.mark.kind}:${o.mark.id}`;
        s.set(k, nextMark(s.get(k) as OutboxEntry | undefined, o.mark));
      } else if (o.clear) s.clear();
      else if (o.put !== undefined) s.set(this.key(o.store, o.put), o.put);
      else if (o.delRecordingChunks !== undefined) {
        for (const k of s.keys()) if (k.startsWith(`${o.delRecordingChunks}#`)) s.delete(k);
      } else if (o.del !== undefined)
        s.delete(Array.isArray(o.del) ? `${o.del[0]}#${o.del[1]}` : o.del);
    }
  }
  async writeIf(key: string, seen: OutboxEntry | null, ops: Op[]) {
    if (!sameMark(this.s("outbox").get(key) as OutboxEntry | undefined, seen)) return false;
    await this.write(ops);
    return true;
  }
  async append(recordingId: string, data: Uint8Array, patch: (r: Recording) => Recording) {
    const rec = this.s("recordings").get(recordingId) as Recording | undefined;
    if (!rec) throw new Error("Aufnahme nicht gefunden.");
    this.s("recordingChunks").set(`${recordingId}#${rec.chunks}`, {
      recordingId,
      seq: rec.chunks,
      data: data.slice(),
    });
    const next = patch(rec);
    this.s("recordings").set(recordingId, next);
    return { ...next };
  }
  async chunk(recordingId: string, seq: number) {
    return (this.s("recordingChunks").get(`${recordingId}#${seq}`) as Chunk | undefined)?.data;
  }
}

// -------------------------------------------------------------- Öffentliche API

export interface ListOptions {
  /** Messpunkte mitladen (Standard: nein, `samples` ist dann leer). */
  samples?: boolean;
}

export interface StageStore {
  isPersistent(): Promise<boolean>;
  subscribe(listener: (c: StoreChange) => void): () => void;

  listRallies(): Promise<Rally[]>;
  getRally(id: string): Promise<Rally | null>;
  saveRally(r: Rally): Promise<void>;
  /** Läufe und Aufnahmen bleiben erhalten, außer `withRuns`. */
  deleteRally(id: string, opts?: { withRuns?: boolean }): Promise<void>;

  listCourses(): Promise<Course[]>;
  getCourse(id: string): Promise<Course | null>;
  saveCourse(c: Course): Promise<void>;
  deleteCourse(id: string): Promise<void>;

  getRun(id: string): Promise<StageRun | null>;
  /** Mehrere Läufe mit Messpunkten, in der gewünschten Reihenfolge. */
  getRuns(ids: string[]): Promise<StageRun[]>;
  listRuns(opts?: ListOptions): Promise<StageRun[]>;
  /** Alle Durchgänge einer Strecke über alle Rallyes und Jahre, älteste zuerst. */
  listRunsByCourse(courseId: string, opts?: ListOptions): Promise<StageRun[]>;
  listRunsByRally(rallyId: string, opts?: ListOptions): Promise<StageRun[]>;
  saveRun(run: StageRun): Promise<void>;
  saveRuns(runs: StageRun[]): Promise<void>;
  /** Kopfdaten ändern (offizielle Zeit, Name …), ohne Messpunkte anzufassen. */
  updateRun(id: string, patch: Partial<Omit<StageRun, "id" | "samples">>): Promise<StageRun | null>;
  deleteRun(id: string): Promise<void>;

  createRecording(
    r?: Partial<Pick<Recording, "id" | "rallyId" | "deviceName" | "startedAt" | "note">>,
  ): Promise<Recording>;
  /** Roh-UBX anhängen (~alle 5 s). Aufrufe werden je Aufnahme in Reihenfolge geschrieben. */
  appendRecordingChunk(
    id: string,
    data: Uint8Array,
    gps?: { firstMs?: number; lastMs?: number },
  ): Promise<Recording>;
  finishRecording(id: string): Promise<void>;
  listRecordings(rallyId?: string): Promise<Recording[]>;
  getRecording(id: string): Promise<Recording | null>;
  readRecording(id: string): Promise<Uint8Array>;
  /** Stückweise lesen – für lange Tage, ohne alles im Speicher zu halten. */
  readRecordingChunks(id: string): AsyncGenerator<Uint8Array>;
  deleteRecording(id: string): Promise<void>;

  listVideos(runId?: string): Promise<StageVideo[]>;
  saveVideo(v: Partial<StageVideo> & Pick<StageVideo, "runId" | "fileName">): Promise<StageVideo>;
  deleteVideo(id: string): Promise<void>;

  exportBackup(): Promise<string>;
  importBackup(json: string): Promise<Omit<MergeResult, "put">>;

  readonly sync: StageSyncStore;
}

export function createStageStore(
  kind: "auto" | "memory" = "auto",
  now: () => number = Date.now,
): StageStore {
  let backend: Promise<Backend> | null = null;
  const be = () =>
    (backend ??= (async (): Promise<Backend> => {
      if (kind === "memory" || typeof indexedDB === "undefined") return new MemoryBackend();
      const b = new IdbBackend();
      try {
        await b.open();
      } catch (e) {
        // Nur wenn IndexedDB grundsätzlich fehlt (privater Modus) auf den Arbeitsspeicher
        // ausweichen. Alles andere melden, sonst gingen Daten unbemerkt verloren.
        const n = (e as DOMException)?.name;
        if (n === "InvalidStateError" || n === "SecurityError" || n === "NotSupportedError")
          return new MemoryBackend();
        backend = null;
        throw e;
      }
      // Bitte an den Browser, die Daten nicht bei Platzmangel zu räumen.
      void navigator.storage?.persist?.().catch(() => undefined);
      return b;
    })());

  const listeners = new Set<(c: StoreChange) => void>();
  const emit = (kindOf: ChangeKind, op: StoreChange["op"], ids: string[], fromCloud = false) => {
    if (ids.length)
      for (const l of [...listeners])
        l({ kind: kindOf, op, ids, ...(fromCloud ? { remote: true } : {}) });
  };

  let remote: RemoteSource | null = null;
  const mark = (k: ChangeKind, id: string, op: OutboxEntry["op"] = "put", samples = false): Op => ({
    store: "outbox",
    mark: { kind: k, id, op, at: now(), samples },
  });

  const split = (run: StageRun): Op[] => {
    const { samples, ...head } = run;
    return [
      { store: "runs", put: head },
      { store: "runSamples", put: { id: run.id, data: packSamples(samples) } satisfies RunSamples },
      mark("runs", run.id, "put", true),
    ];
  };
  const join = async (b: Backend, h: RunHead, withSamples: boolean): Promise<StageRun> => {
    if (withSamples) await remote?.ensureRun(h.id).catch(() => false);
    const s = withSamples ? await b.get<RunSamples>("runSamples", h.id) : undefined;
    return { ...h, samples: s ? unpackSamples(s.data) : [] };
  };
  const heads = async (b: Backend, list: RunHead[], o?: ListOptions) =>
    Promise.all(
      list.sort((x, y) => x.launchMs - y.launchMs).map((h) => join(b, h, o?.samples ?? false)),
    );

  // Anhängen je Aufnahme hintereinander, damit die Reihenfolge der Bytes stimmt.
  const queues = new Map<string, Promise<unknown>>();
  // Gleichzeitige updateRun-Aufrufe dürfen sich nicht gegenseitig überschreiben.
  let runQueue: Promise<unknown> = Promise.resolve();

  const api: StageStore = {
    async isPersistent() {
      return (await be()).persistent;
    },
    subscribe(l) {
      listeners.add(l);
      return () => void listeners.delete(l);
    },

    async listRallies() {
      const r = await (await be()).all<Rally>("rallies");
      return r.sort((a, b) => b.dateStart.localeCompare(a.dateStart));
    },
    async getRally(id) {
      return (await (await be()).get<Rally>("rallies", id)) ?? null;
    },
    async saveRally(r) {
      await (await be()).write([{ store: "rallies", put: r }, mark("rallies", r.id)]);
      emit("rallies", "put", [r.id]);
    },
    async deleteRally(id, opts) {
      const b = await be();
      const runs = opts?.withRuns ? await b.all<RunHead>("runs", "rallyId", id) : [];
      await b.write([
        { store: "rallies", del: id },
        mark("rallies", id, "delete"),
        ...runs.flatMap((r): Op[] => [
          { store: "runs", del: r.id },
          { store: "runSamples", del: r.id },
          mark("runs", r.id, "delete"),
        ]),
      ]);
      emit("rallies", "delete", [id]);
      emit(
        "runs",
        "delete",
        runs.map((r) => r.id),
      );
    },

    async listCourses() {
      const c = await (await be()).all<Course>("courses");
      return c.sort((a, b) => a.name.localeCompare(b.name, "de", { numeric: true }));
    },
    async getCourse(id) {
      return (await (await be()).get<Course>("courses", id)) ?? null;
    },
    async saveCourse(c) {
      await (await be()).write([{ store: "courses", put: c }, mark("courses", c.id)]);
      emit("courses", "put", [c.id]);
    },
    async deleteCourse(id) {
      await (await be()).write([{ store: "courses", del: id }, mark("courses", id, "delete")]);
      emit("courses", "delete", [id]);
    },

    async getRun(id) {
      const b = await be();
      const h = await b.get<RunHead>("runs", id);
      return h ? join(b, h, true) : null;
    },
    async getRuns(ids) {
      return (await Promise.all(ids.map((i) => api.getRun(i)))).filter((r): r is StageRun => !!r);
    },
    async listRuns(o) {
      const b = await be();
      return heads(b, await b.all<RunHead>("runs"), o);
    },
    async listRunsByCourse(courseId, o) {
      const b = await be();
      return heads(b, await b.all<RunHead>("runs", "courseId", courseId), o);
    },
    async listRunsByRally(rallyId, o) {
      const b = await be();
      return heads(b, await b.all<RunHead>("runs", "rallyId", rallyId), o);
    },
    saveRun: (run) => api.saveRuns([run]),
    async saveRuns(runs) {
      await (await be()).write(runs.flatMap(split), true);
      emit(
        "runs",
        "put",
        runs.map((r) => r.id),
      );
    },
    updateRun(id, patch) {
      const job = runQueue.then(async () => {
        const b = await be();
        const h = await b.get<RunHead>("runs", id);
        if (!h) return null;
        const next: RunHead = { ...h, ...patch, id };
        delete (next as Partial<StageRun>).samples;
        await b.write([{ store: "runs", put: next }, mark("runs", id)], true);
        emit("runs", "put", [id]);
        return { ...next, samples: [] } as StageRun;
      });
      runQueue = job.catch(() => undefined);
      return job;
    },
    async deleteRun(id) {
      const b = await be();
      const videos = await b.all<StageVideo>("videos", "runId", id);
      await b.write([
        { store: "runs", del: id },
        { store: "runSamples", del: id },
        mark("runs", id, "delete"),
        ...videos.flatMap((v): Op[] => [
          { store: "videos", del: v.id },
          mark("videos", v.id, "delete"),
        ]),
      ]);
      emit("runs", "delete", [id]);
      emit(
        "videos",
        "delete",
        videos.map((v) => v.id),
      );
    },

    async createRecording(r = {}) {
      const rec: Recording = {
        id: r.id ?? newId("rec-"),
        rallyId: r.rallyId ?? null,
        deviceName: r.deviceName ?? null,
        startedAt: r.startedAt ?? now(),
        endedAt: null,
        firstMs: null,
        lastMs: null,
        bytes: 0,
        chunks: 0,
        ...(r.note ? { note: r.note } : {}),
      };
      await (await be()).write([{ store: "recordings", put: rec }], true);
      emit("recordings", "put", [rec.id]);
      return rec;
    },
    appendRecordingChunk(id, data, gps) {
      // Kopie sofort ziehen: Aufrufer dürfen ihren Puffer weiterverwenden.
      const copy = data.slice();
      const job = (queues.get(id) ?? Promise.resolve()).then(async () => {
        const rec = await (
          await be()
        ).append(id, copy, (r) => ({
          ...r,
          chunks: r.chunks + 1,
          bytes: r.bytes + copy.length,
          firstMs: r.firstMs ?? gps?.firstMs ?? null,
          lastMs: gps?.lastMs ?? r.lastMs,
        }));
        emit("recordings", "put", [id]);
        return rec;
      });
      queues.set(
        id,
        job.catch(() => undefined),
      );
      return job;
    },
    async finishRecording(id) {
      await queues.get(id);
      queues.delete(id);
      const b = await be();
      const r = await b.get<Recording>("recordings", id);
      if (!r || r.endedAt !== null) return;
      await b.write([{ store: "recordings", put: { ...r, endedAt: now() } }], true);
      emit("recordings", "put", [id]);
    },
    async listRecordings(rallyId) {
      const b = await be();
      const r = await b.all<Recording>("recordings", rallyId ? "rallyId" : undefined, rallyId);
      return r.sort((x, y) => y.startedAt - x.startedAt);
    },
    async getRecording(id) {
      return (await (await be()).get<Recording>("recordings", id)) ?? null;
    },
    async readRecording(id) {
      const parts: Uint8Array[] = [];
      let n = 0;
      for await (const c of api.readRecordingChunks(id)) {
        parts.push(c);
        n += c.length;
      }
      const out = new Uint8Array(n);
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return out;
    },
    async *readRecordingChunks(id) {
      await queues.get(id);
      const b = await be();
      let rec = await b.get<Recording>("recordings", id);
      // Auf diesem Gerät liegt nur der Kopf: Daten aus dem Konto holen.
      if (rec?.chunks === 0 && remote && (await remote.ensureRecording(id).catch(() => false)))
        rec = await b.get<Recording>("recordings", id);
      if (!rec) throw new Error("Aufnahme nicht gefunden.");
      for (let i = 0; i < rec.chunks; i++) {
        const c = await b.chunk(id, i);
        if (c) yield c;
      }
    },
    async deleteRecording(id) {
      await queues.get(id);
      await (
        await be()
      ).write([
        { store: "recordings", del: id },
        { store: "recordingChunks", delRecordingChunks: id },
        mark("recordings", id, "delete"),
      ]);
      emit("recordings", "delete", [id]);
    },

    async listVideos(runId) {
      const v = await (await be()).all<StageVideo>("videos", runId ? "runId" : undefined, runId);
      return v.sort((a, b) => a.createdAt - b.createdAt);
    },
    async saveVideo(v) {
      const b = await be();
      const old = v.id ? await b.get<StageVideo>("videos", v.id) : undefined;
      const stamp = now();
      const next: StageVideo = {
        id: v.id ?? newId("vid-"),
        sizeBytes: 0,
        lastModified: 0,
        offsetMs: null,
        syncMethod: null,
        durationMs: null,
        width: null,
        height: null,
        fps: null,
        createdAt: stamp,
        ...old,
        ...v,
        updatedAt: stamp,
      } as StageVideo;
      await b.write([{ store: "videos", put: next }, mark("videos", next.id)]);
      emit("videos", "put", [next.id]);
      return next;
    },
    async deleteVideo(id) {
      await (await be()).write([{ store: "videos", del: id }, mark("videos", id, "delete")]);
      emit("videos", "delete", [id]);
    },

    async exportBackup() {
      const [rallies, courses, runs] = await Promise.all([
        api.listRallies(),
        api.listCourses(),
        api.listRuns({ samples: true }),
      ]);
      return createBackup({ rallies, courses, runs });
    },
    async importBackup(json) {
      const incoming = parseBackup(json);
      const b = await be();
      const [rallies, courses, runs] = await Promise.all([
        api.listRallies(),
        api.listCourses(),
        api.listRuns(),
      ]);
      const { put, ...rest } = mergeBackup({ rallies, courses, runs }, incoming);
      const known = new Set(runs.map((r) => r.id));
      await b.write(
        [
          ...put.rallies.flatMap((r): Op[] => [
            { store: "rallies", put: r },
            mark("rallies", r.id),
          ]),
          ...put.courses.flatMap((c): Op[] => [
            { store: "courses", put: c },
            mark("courses", c.id),
          ]),
          // Bestehende Läufe kamen ohne Messpunkte aus der Liste: nur Kopfdaten schreiben.
          ...put.runs.flatMap((r): Op[] =>
            known.has(r.id) ? [split(r)[0], mark("runs", r.id)] : split(r),
          ),
        ],
        true,
      );
      emit(
        "rallies",
        "put",
        put.rallies.map((x) => x.id),
      );
      emit(
        "courses",
        "put",
        put.courses.map((x) => x.id),
      );
      emit(
        "runs",
        "put",
        put.runs.map((x) => x.id),
      );
      return rest;
    },

    sync: {
      async outbox() {
        return (await be()).all<OutboxEntry>("outbox");
      },
      async pendingEntry(key) {
        return (await (await be()).get<OutboxEntry>("outbox", key)) ?? null;
      },
      async states<T>() {
        return (await be()).all<T>("syncState");
      },
      async state<T>(key: string) {
        return (await (await be()).get<T>("syncState", key)) ?? null;
      },
      async base(key) {
        return (await (await be()).get<{ item: unknown }>("syncBase", key))?.item ?? null;
      },
      async meta<T>(key: string) {
        return (await (await be()).get<{ value: T }>("syncMeta", key))?.value ?? null;
      },
      async setMeta(key, value) {
        await (await be()).write([{ store: "syncMeta", put: { key, value } }]);
      },
      async item<T>(k: ChangeKind, id: string) {
        return (await (await be()).get<T>(k, id)) ?? null;
      },
      async packed(runId) {
        return (await (await be()).get<RunSamples>("runSamples", runId))?.data ?? null;
      },
      async apply(w) {
        const key = `${w.kind}:${w.id}`;
        const ops: Op[] = [];
        if (w.item) ops.push({ store: w.kind, put: w.item });
        if (w.remove) {
          ops.push({ store: w.kind, del: w.id });
          if (w.kind === "runs") ops.push({ store: "runSamples", del: w.id });
          if (w.kind === "recordings")
            ops.push({ store: "recordingChunks", delRecordingChunks: w.id });
        }
        if (w.packed)
          ops.push({ store: "runSamples", put: { id: w.id, data: w.packed } satisfies RunSamples });
        w.chunks?.forEach((data, seq) =>
          ops.push({ store: "recordingChunks", put: { recordingId: w.id, seq, data } }),
        );
        if (w.state) ops.push({ store: "syncState", put: w.state });
        if (w.base !== undefined) ops.push({ store: "syncBase", put: { key, item: w.base } });
        if (w.clearOutbox) ops.push({ store: "outbox", del: key });
        else if (w.mark)
          ops.push({ store: "outbox", mark: { kind: w.kind, id: w.id, op: "put", ...w.mark } });
        const job = async () => {
          const b = await be();
          if (w.seen !== undefined) return b.writeIf(key, w.seen, ops);
          await b.write(ops, true);
          return true;
        };
        // updateRun liest und schreibt in zwei Schritten; dazwischen darf nichts einfließen.
        const p = w.kind === "runs" ? runQueue.then(job) : job();
        if (w.kind === "runs") runQueue = p.catch(() => undefined);
        const ok = await p;
        if (ok && !w.silent && (w.item || w.remove))
          emit(w.kind, w.remove ? "delete" : "put", [w.id], true);
        return ok;
      },
      setRemote(r) {
        remote = r;
      },
      async wipe() {
        const all: StoreName[] = [
          "rallies",
          "courses",
          "runs",
          "runSamples",
          "recordings",
          "recordingChunks",
          "videos",
          "outbox",
          "syncState",
          "syncBase",
        ];
        const b = await be();
        const ids = await Promise.all(
          (["rallies", "courses", "runs"] as const).map(async (k) => ({
            k,
            ids: (await b.all<{ id: string }>(k)).map((x) => x.id),
          })),
        );
        await b.write(all.map((store): Op => ({ store, clear: true })));
        for (const x of ids) emit(x.k, "delete", x.ids, true);
      },
      async resetSync() {
        await (
          await be()
        ).write(
          (["outbox", "syncState", "syncBase"] as const).map((store): Op => ({
            store,
            clear: true,
          })),
        );
      },
    },
  };
  return api;
}

/** Gemeinsamer Speicher der App. */
export const stageStore: StageStore = createStageStore();

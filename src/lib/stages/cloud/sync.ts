// ---------------------------------------------------------------------------
// Kontoabgleich des WP-Moduls. Läuft ohne React und ohne Supabase-Bezug.
//
// Grundsätze:
//  * Das Gerät hat immer recht: Erst wird lokal gespeichert, der Merker "noch nicht im
//    Konto" entsteht in derselben Transaktion (store.ts). Fehler hier berühren die
//    Aufnahme nie, und während einer WP ruht der Abgleich.
//  * Je Datensatz merkt sich das Gerät die letzte gemeinsame Fassung. Daraus folgt, was
//    hier und was drüben geändert wurde – ohne Verlass auf richtig gehende Uhren.
//  * Im Konto zählt `rev` je Datensatz hoch. Geschrieben wird nur auf die Fassung, die
//    das Gerät kennt; war ein anderes schneller, wird erst zusammengeführt.
//  * Messpunkte liegen als Dateien in der Ablage, benannt nach ihrem Inhalt. Der Kopf
//    wird erst geschrieben, wenn alle Teile oben sind: Ein Abbruch hinterlässt nie einen
//    halben Lauf, und fertige Teile werden nicht noch einmal übertragen.
// ---------------------------------------------------------------------------
import { packSamples, unpackSamples, type PackedSamples } from "../io/pack";
import { gatesDiffer, SIM_PREFIX } from "../session";
import type { ChangeKind, OutboxEntry, Recording, StageStore } from "../store";
import type { Course, GpsSample, Rally } from "../types";
import { createUbxDecoder, encodeNavPvt } from "../ubx";
import {
  BLOCK,
  compress,
  decodeBlock,
  decompress,
  encodeBlock,
  hashBytes,
  hashText,
  joinPacked,
} from "./codec";
import { merge3, stable } from "./merge";
import {
  CloudError,
  type CloudBlob,
  type CloudBlobPart,
  type CloudIndexRow,
  type CloudRow,
  type CloudUser,
  type StageCloud,
} from "./types";

type Obj = Record<string, unknown>;

/** Was dieses Gerät über den Stand im Konto weiß. */
interface SyncState {
  key: string;
  kind: ChangeKind;
  id: string;
  /** Zuletzt gesehene Fassung; null = noch nie im Konto. */
  rev: number | null;
  updatedAt: number;
  deleted: boolean;
  /** Prüfsumme der gemeinsamen Fassung. */
  hash: string;
  blob: CloudBlob | null;
  /** Prüfsumme der Messpunkte, die auf diesem Gerät liegen. */
  local: string | null;
  /** Aufnahme: so viele Stücke stecken in `blob`. */
  chunks?: number;
  /** Bereits hochgeladene Teile eines unterbrochenen Vorgangs. */
  upload?: CloudBlobPart[];
}

export type SyncPhase =
  | "starting"
  | "signed-out"
  | "other-account"
  | "offline"
  | "setup-missing"
  | "auth"
  | "paused" // WP läuft
  | "syncing"
  | "waiting"
  | "error"
  | "ok";

export interface SyncStatus {
  phase: SyncPhase;
  pending: { runs: number; recordings: number; other: number };
  /** Klartext, nur wenn etwas zu sagen ist. */
  message: string | null;
  /** Woran gerade gearbeitet wird. */
  progress: string | null;
  lastSyncAt: number | null;
  /** Konto, zu dem die Daten auf diesem Gerät gehören. */
  account: CloudUser | null;
  /** Angemeldetes fremdes Konto (phase "other-account"). */
  otherAccount: CloudUser | null;
  /** Eingaben, die einer neueren vom anderen Gerät weichen mussten. */
  conflicts: string[];
  uploadRecordings: boolean;
}

/** Anbindung an die laufende Aufnahme. */
export interface SyncHost {
  /** true während einer WP und am Start. */
  blocked(): boolean;
  subscribe(l: () => void): () => void;
  /** Führt die Arbeit aus, während sonst niemand Läufe oder Strecken ändert. */
  exclusive?<T>(job: () => Promise<T>): Promise<T>;
  /**
   * Es kamen Änderungen aus dem Konto. `recut`: Strecken, bei denen Läufe noch mit den
   * alten Mess-Linien geschnitten sind.
   */
  absorb?(changed: { rallies: string[]; courses: string[]; recut: string[] }): Promise<void>;
}

export interface SyncEnv {
  now(): number;
  online(): boolean;
  /** Meldet Rückkehr ins Netz ("online"), in den Vordergrund ("foreground") und Netzverlust. */
  onWake?(l: (why: "online" | "offline" | "foreground") => void): () => void;
  /** Nur ein Fenster gleicht ab. Liefert false, wenn ein anderes gerade dran ist. */
  lock?(job: () => Promise<void>): Promise<boolean>;
  /** Abstand für das regelmäßige Nachsehen, solange die App sichtbar ist. */
  pollMs?: number;
  visible?(): boolean;
}

const ORDER: ChangeKind[] = ["courses", "rallies", "runs", "videos", "recordings"];
const BATCH = 25;
const DEBOUNCE_MS = 4000;
const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 600_000;
const SETUP_RETRY_MS = 3_600_000;
/** Eine nie abgeschlossene Aufnahme (Absturz) gilt nach dieser Ruhe als fertig. */
const STALE_RECORDING_MS = 30 * 60_000;
const MAX_ROUNDS = 5;
const UBX_CHUNK = 5000;

const keyOf = (kind: ChangeKind, id: string) => `${kind}:${id}`;
const safe = (id: string) =>
  id.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`);
const pause = () => new Promise<void>((r) => setTimeout(r, 0));
const simId = (v: unknown) => typeof v === "string" && v.startsWith(SIM_PREFIX);
const isSimulated = (o: Obj) =>
  simId(o.id) || simId(o.rallyId) || simId(o.courseId) || o.source === "sim";

/** Nur auf diesem Gerät gültige Felder gehören nicht ins Konto. */
function strip(kind: ChangeKind, item: Obj): Obj {
  const o = { ...item };
  if (kind === "rallies") delete o.armedAt;
  if (kind === "runs") delete o.samples;
  if (kind === "recordings") {
    delete o.chunks;
    delete o.bytes;
  }
  // Genau die Form, in der es aus dem Konto zurückkommt.
  return JSON.parse(stable(o)) as Obj;
}

function unstrip(kind: ChangeKind, item: Obj, local: Obj | null, blob: CloudBlob | null): Obj {
  const o = { ...item };
  if (kind === "rallies" && local && "armedAt" in local) o.armedAt = local.armedAt;
  if (kind === "recordings") {
    o.chunks = local?.chunks ?? 0;
    o.bytes = o.chunks ? local?.bytes : (blob?.n ?? 0) * 100;
  }
  return o;
}

const hashItem = (o: Obj) => hashText(stable(o));
const blobHash = (parts: Array<{ h: string }>) =>
  parts.length === 1 ? parts[0].h : hashText(parts.map((p) => p.h).join("|"));

function hashPacked(p: PackedSamples): string {
  const parts: Array<{ h: string }> = [];
  for (let i = 0; i < p.n; i += BLOCK)
    parts.push({ h: hashBytes(encodeBlock(p, i, Math.min(p.n, i + BLOCK))) });
  return blobHash(parts);
}

class Halt extends Error {
  constructor(readonly why: "paused" | "stopped") {
    super(why);
  }
}

export class StageCloudSync {
  private status: SyncStatus = {
    phase: "starting",
    pending: { runs: 0, recordings: 0, other: 0 },
    message: null,
    progress: null,
    lastSyncAt: null,
    account: null,
    otherAccount: null,
    conflicts: [],
    uploadRecordings: true,
  };
  private readonly listeners = new Set<() => void>();
  private host: SyncHost | null = null;
  private user: CloudUser | null = null;
  private stopped = true;
  private off: Array<() => void> = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = 0;
  private countTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private setupMissingAt = 0;
  private ready: Promise<void> | null = null;
  /** Läufe, deren Messpunkte hier fehlen oder veraltet sind. */
  private readonly missing = new Map<string, CloudBlob>();
  private readonly fetching = new Map<string, Promise<boolean>>();
  private slots = 4;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly store: StageStore,
    private readonly cloud: StageCloud,
    private readonly env: SyncEnv = { now: Date.now, online: () => true },
  ) {}

  // ------------------------------------------------------------- Beobachten

  getStatus = (): SyncStatus => this.status;
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  private set(p: Partial<SyncStatus>) {
    const next = { ...this.status, ...p };
    if (stable(next) === stable(this.status)) return;
    this.status = next;
    for (const l of [...this.listeners]) l();
  }

  // ------------------------------------------------------------ Start, Ende

  /** Automatik einschalten. Gibt die Funktion zum Abschalten zurück. */
  start(): () => void {
    if (!this.stopped) return () => this.stop();
    this.stopped = false;
    this.store.sync.setRemote({
      ensureRun: (id) => this.ensureRunSamples(id),
      ensureRecording: (id) => this.ensureRecording(id),
    });
    this.off.push(
      this.store.subscribe((c) => {
        if (c.remote) return;
        // Rohdaten-Stücke kommen alle 5 s; dafür reicht seltenes Nachsehen.
        const slow = c.kind === "recordings" && c.op === "put";
        this.recount(slow ? 30_000 : 300);
        this.schedule(slow ? 60_000 : DEBOUNCE_MS);
      }),
      this.cloud.onAuthChange((u) => {
        const was = this.user?.id ?? null;
        this.user = u;
        if (!u) this.set({ phase: "signed-out", otherAccount: null, progress: null });
        else if (was !== u.id || this.status.phase === "auth" || this.status.phase === "signed-out")
          this.kick();
      }),
    );
    if (this.env.onWake)
      this.off.push(
        this.env.onWake((why) => {
          if (why === "offline") this.set({ phase: this.user ? "offline" : this.status.phase });
          else if (why === "online") this.kick();
          else if (
            this.status.phase !== "setup-missing" ||
            this.env.now() - this.setupMissingAt > RETRY_MAX_MS
          )
            this.kick();
        }),
      );
    if (this.env.pollMs) {
      const t = setInterval(() => {
        if ((this.env.visible?.() ?? true) && this.status.phase === "ok") this.schedule(0);
      }, this.env.pollMs);
      this.off.push(() => clearInterval(t));
    }
    // Klemmt der lokale Speicher gerade, versucht es once() mit Wartezeit erneut.
    void this.init()
      .catch(() => undefined)
      .then(() => this.schedule(0));
    return () => this.stop();
  }

  stop() {
    this.stopped = true;
    for (const f of this.off.splice(0)) f();
    this.store.sync.setRemote(null);
    if (this.timer) clearTimeout(this.timer);
    if (this.countTimer) clearTimeout(this.countTimer);
    this.timer = this.countTimer = null;
  }

  /** Aufnahme anbinden; ohne Bindung gilt "keine WP läuft". */
  attach(host: SyncHost): () => void {
    this.host = host;
    let was = host.blocked();
    const off = host.subscribe(() => {
      const b = host.blocked();
      if (was && !b) this.schedule(1500);
      was = b;
    });
    return () => {
      off();
      if (this.host === host) this.host = null;
    };
  }

  private init(): Promise<void> {
    return (this.ready ??= (async () => {
      const m = this.store.sync;
      const [account, last, conflicts, recs, states, outbox] = await Promise.all([
        m.meta<CloudUser>("account"),
        m.meta<number>("lastSyncAt"),
        m.meta<string[]>("conflicts"),
        m.meta<boolean>("uploadRecordings"),
        m.states<SyncState>(),
        m.outbox(),
      ]);
      const fresh = new Set(outbox.filter((o) => o.samples).map((o) => o.key));
      for (const s of states) if (!fresh.has(s.key)) this.track(s);
      this.set({
        account,
        lastSyncAt: last,
        conflicts: conflicts ?? [],
        uploadRecordings: recs ?? true,
      });
      await this.count();
    })().catch((e) => {
      this.ready = null;
      throw e;
    }));
  }

  private track(s: SyncState) {
    if (s.kind !== "runs") return;
    if (!s.deleted && s.blob && s.local !== s.blob.hash) this.missing.set(s.id, s.blob);
    else this.missing.delete(s.id);
  }

  // ---------------------------------------------------------------- Zeitplan

  /** Sofort versuchen, auch wenn gerade eine Wartezeit läuft. */
  private kick() {
    this.failures = 0;
    this.schedule(0, true);
  }

  private schedule(ms: number, force = false) {
    if (this.stopped) return;
    // Nach Fehlern nicht durch jede kleine Änderung die Wartezeit abkürzen.
    if (!force && this.failures > 0 && this.timer) return;
    const at = this.env.now() + ms;
    if (this.timer && !force && this.timerAt <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.syncNow();
    }, ms);
  }

  private recount(ms: number) {
    if (this.stopped || this.countTimer) return;
    this.countTimer = setTimeout(() => {
      this.countTimer = null;
      void this.count().catch(() => undefined);
    }, ms);
  }

  private async count() {
    const s = this.store.sync;
    const [outbox, states, runs, recs, rallies, courses, videos] = await Promise.all([
      s.outbox(),
      s.states<SyncState>(),
      this.store.listRuns(),
      this.store.listRecordings(),
      this.store.listRallies(),
      this.store.listCourses(),
      this.store.listVideos(),
    ]);
    const known = new Map(states.map((x) => [x.key, x]));
    const marked = new Map(outbox.map((x) => [x.key, x]));
    const open = (kind: ChangeKind, list: unknown[]) =>
      (list as Obj[]).filter((o) => {
        const k = keyOf(kind, o.id as string);
        return !isSimulated(o) && (marked.has(k) || (known.get(k)?.rev ?? null) === null);
      }).length;
    const sims = new Set(runs.filter((r) => isSimulated(r as unknown as Obj)).map((r) => r.id));
    this.set({
      pending: {
        runs: open("runs", runs),
        recordings: recs.filter((r) => this.recordingDue(r, known.get(keyOf("recordings", r.id))))
          .length,
        other:
          open("rallies", rallies) +
          open("courses", courses) +
          open(
            "videos",
            videos.filter((v) => !sims.has(v.runId)),
          ) +
          outbox.filter((o) => o.op === "delete" && (known.get(o.key)?.rev ?? null) !== null)
            .length,
      },
    });
  }

  private recordingDue(r: Recording, st: SyncState | undefined | null): boolean {
    if (isSimulated(r as unknown as Obj) || r.chunks === 0) return false;
    if (!st?.blob && !this.status.uploadRecordings) return false;
    const last = r.lastMs ?? r.startedAt;
    if (r.endedAt === null && this.env.now() - last < STALE_RECORDING_MS) return false;
    return !st || st.deleted || st.chunks !== r.chunks;
  }

  // ------------------------------------------------------------------ Ablauf

  /** Einmal abgleichen. Wirft nie; das Ergebnis steht im Status. */
  syncNow(opts: { manual?: boolean } = {}): Promise<SyncStatus> {
    if (opts.manual) this.failures = 0;
    if (this.running) this.again = true;
    else
      this.running = (async () => {
        do {
          this.again = false;
          await this.once();
        } while (this.again && this.status.phase === "ok");
      })().finally(() => {
        this.running = null;
      });
    return this.running.then(() => this.status);
  }

  private check() {
    if (this.host?.blocked()) throw new Halt("paused");
  }

  private async once(): Promise<void> {
    try {
      await this.init();
      if (this.host?.blocked()) throw new Halt("paused");
      if (!this.env.online()) throw new CloudError("offline", "Kein Internet.");
      const user = await this.cloud.getUser();
      this.user = user;
      if (!user) {
        await this.count();
        this.set({ phase: "signed-out", otherAccount: null, message: null, progress: null });
        return;
      }
      const owner = this.status.account;
      if (owner && owner.id !== user.id) {
        // Fremdes Konto: weder hochladen noch laden, bis der Benutzer entscheidet.
        this.set({ phase: "other-account", otherAccount: user, message: null, progress: null });
        return;
      }
      if (!owner || owner.email !== user.email) {
        await this.store.sync.setMeta("account", user);
        this.set({ account: user });
      }
      this.set({ otherAccount: null });
      const job = () => this.rounds(user);
      if (this.env.lock) {
        if (!(await this.env.lock(job))) {
          this.schedule(30_000);
          return;
        }
      } else await job();
      this.failures = 0;
      const at = this.env.now();
      await this.store.sync.setMeta("lastSyncAt", at);
      await this.count();
      this.set({ phase: "ok", message: null, progress: null, lastSyncAt: at });
    } catch (e) {
      await this.count().catch(() => undefined);
      this.failed(e);
    }
  }

  private failed(e: unknown) {
    if (e instanceof Halt) {
      // attach() stößt den Abgleich nach der WP wieder an.
      this.set({ phase: "paused", progress: null, message: null });
      return;
    }
    const code = e instanceof CloudError ? e.code : "other";
    const message = e instanceof Error ? e.message : String(e);
    this.failures++;
    if (code === "setup") {
      this.setupMissingAt = this.env.now();
      this.set({ phase: "setup-missing", message: null, progress: null });
      this.schedule(SETUP_RETRY_MS, true);
      return;
    }
    if (code === "auth") {
      this.set({ phase: "auth", message: null, progress: null });
      this.schedule(RETRY_MAX_MS, true);
      return;
    }
    const wait =
      Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 3 ** Math.min(this.failures - 1, 6)) *
      (0.8 + Math.random() * 0.4);
    this.set({
      phase: code === "offline" ? "offline" : "error",
      message: code === "offline" ? null : message,
      progress: null,
    });
    this.schedule(wait, true);
  }

  private async rounds(user: CloudUser): Promise<void> {
    for (let i = 0; i < MAX_ROUNDS; i++) {
      this.check();
      const index = await this.cloud.index(user.id);
      await this.pull(user, index);
      if (!(await this.push(user))) break;
    }
    await this.collectGarbage(user);
    await this.prefetch();
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    return this.host?.exclusive ? this.host.exclusive(job) : job();
  }

  // ------------------------------------------------------------------- Holen

  private async pull(user: CloudUser, index: CloudIndexRow[]) {
    const states = new Map((await this.store.sync.states<SyncState>()).map((s) => [s.key, s]));
    const listed = new Set(index.map((r) => keyOf(r.kind, r.id)));
    for (const st of states.values()) {
      if (st.rev === null || listed.has(st.key)) continue;
      // Im Konto verschwunden (Speicher neu angelegt): gilt wieder als nicht gespeichert.
      const seen = await this.store.sync.pendingEntry(st.key);
      const state: SyncState = { ...st, rev: null, blob: null, hash: "" };
      delete state.chunks;
      await this.commit({ kind: st.kind, id: st.id, seen, state, base: null });
    }
    const news = index.filter((r) => states.get(keyOf(r.kind, r.id))?.rev !== r.rev);
    if (!news.length) return;
    let done = 0;
    const changed = { rallies: new Set<string>(), courses: new Set<string>() };
    const recut = new Set<string>();
    for (const kind of ORDER) {
      const ids = news.filter((r) => r.kind === kind).map((r) => r.id);
      for (let i = 0; i < ids.length; i += BATCH) {
        this.check();
        this.set({ phase: "syncing", progress: `Lade Daten: ${done} von ${news.length}` });
        const rows = await this.cloud.rows(user.id, kind, ids.slice(i, i + BATCH));
        for (const row of rows) {
          this.check();
          const hit = await this.exclusive(() => this.applyRow(row));
          if (hit && (kind === "rallies" || kind === "courses")) changed[kind].add(row.id);
          if (hit && hit !== true) recut.add(hit.recut);
          done++;
        }
      }
    }
    if (this.host?.absorb && (changed.rallies.size || changed.courses.size || recut.size))
      await this.host.absorb({
        rallies: [...changed.rallies],
        courses: [...changed.courses],
        recut: [...recut],
      });
  }

  /** Eine Zeile aus dem Konto einarbeiten. false = hier ändert sich nichts Sichtbares. */
  private async applyRow(row: CloudRow): Promise<boolean | { recut: string }> {
    const { kind, id } = row;
    const key = keyOf(kind, id);
    const s = this.store.sync;
    for (let attempt = 0; attempt < 8; attempt++) {
      const seen = await s.pendingEntry(key);
      const [had, local] = await Promise.all([s.state<SyncState>(key), s.item<Obj>(kind, id)]);
      const st = had && had.rev !== null ? had : null;
      const state: SyncState = {
        key,
        kind,
        id,
        rev: row.rev,
        updatedAt: row.updated_at,
        deleted: row.deleted,
        hash: "",
        blob: null,
        local: st?.local ?? null,
        ...(had?.chunks !== undefined ? { chunks: had.chunks } : {}),
        ...(had?.upload ? { upload: had.upload } : {}),
      };
      const at = seen?.at ?? Number(local?.updatedAt ?? 0);

      if (row.deleted) {
        const L = local ? strip(kind, local) : null;
        const edited = !!L && (!st || st.deleted || st.hash !== hashItem(L));
        if (L && edited && at > row.updated_at) {
          // Hier nach dem Löschen noch bearbeitet: behalten und wieder hochladen.
          const w = {
            kind,
            id,
            seen,
            state,
            base: null,
            ...(seen ? {} : { mark: { at, samples: true } }),
          };
          if (!(await this.commit(w))) continue;
          await this.note(
            "Ein am anderen Gerät gelöschter Eintrag wurde hier danach geändert und bleibt erhalten.",
          );
          return false;
        }
        state.local = null;
        if (
          await this.commit({ kind, id, seen, remove: true, state, base: null, clearOutbox: true })
        )
          return !!local;
        continue;
      }

      const R = JSON.parse(stable(row.data.item ?? {})) as Obj;
      const blob = row.data.blob ?? null;
      state.blob = blob;
      state.hash = hashItem(R);

      if (!local) {
        if (seen?.op === "delete" && at >= row.updated_at) {
          // Hier gelöscht, drüben davor geändert: Löschung bleibt und geht gleich hoch.
          if (await this.commit({ kind, id, seen, state, base: R })) return false;
          continue;
        }
        state.local = null;
        delete state.chunks;
        const item = unstrip(kind, R, null, blob) as { id: string };
        if (!(await this.commit({ kind, id, seen, item, state, base: R, clearOutbox: true })))
          continue;
        if (seen?.op === "delete")
          await this.note(
            "Ein hier gelöschter Eintrag wurde am anderen Gerät danach geändert und ist wieder da.",
          );
        // Neuer Lauf auf einer Strecke, deren Linien hier schon weitergerückt sind.
        if (kind === "runs" && (await this.courseMoved(String(R.courseId))))
          return { recut: String(R.courseId) };
        return true;
      }

      const L = strip(kind, local);
      let mine = st?.local ?? null;
      if (kind === "runs") {
        if (!st || seen?.samples) {
          const p = await s.packed(id);
          mine = p?.n ? hashPacked(p) : null;
        }
        state.local = mine;
        // Kopf und Messpunkte gehören zusammen; die Prüfsumme läuft als Feld mit.
        L.__samples = mine !== null && (!st || seen?.samples) ? mine : (st?.blob?.hash ?? mine);
        R.__samples = blob?.hash ?? null;
      }
      const base = st && !st.deleted ? ((await s.base(key)) as Obj | null) : null;
      const B = base && kind === "runs" ? { ...base, __samples: st?.blob?.hash ?? null } : base;
      const m = merge3(kind, B, L, R, at > row.updated_at ? "local" : "remote");
      const localWins = m.item.__samples !== R.__samples;
      for (const o of [m.item, R, L]) delete o.__samples;
      const merged = JSON.parse(stable(m.item)) as Obj;
      const dirty = hashItem(merged) !== state.hash || localWins;
      const item = unstrip(kind, merged, local, blob) as { id: string };
      const changed = hashItem(merged) !== hashItem(L);
      const orphans = state.upload ?? [];
      if (!dirty) delete state.upload;
      const mark =
        dirty && (!seen || (localWins && !seen.samples)) ? { at, samples: localWins } : null;
      const ok = await this.commit({
        kind,
        id,
        seen,
        ...(changed ? { item } : {}),
        state,
        base: R,
        ...(mark ? { mark } : {}),
        clearOutbox: !dirty,
      });
      if (!ok) continue;
      if (!dirty) await this.trash(orphans);
      for (const c of m.conflicts) await this.note(c);
      if (kind === "courses" && changed) {
        const moved = gatesDiffer(local as unknown as Course, item as unknown as Course);
        if (moved && (await this.hasOwnRuns(id))) return { recut: id };
      }
      return changed;
    }
    // Benutzer arbeitet gerade ununterbrochen daran: nächste Runde.
    this.again = true;
    return false;
  }

  private async courseMoved(courseId: string): Promise<boolean> {
    const s = this.store.sync;
    const key = keyOf("courses", courseId);
    if (!(await s.pendingEntry(key))) return false;
    const [now, base] = await Promise.all([s.item<Course>("courses", courseId), s.base(key)]);
    return !!now && !!base && gatesDiffer(now, base as Course);
  }

  /** Läufe dieser Strecke, die das andere Gerät beim Ändern der Linie noch nicht kannte. */
  private async hasOwnRuns(courseId: string): Promise<boolean> {
    for (const r of await this.store.listRunsByCourse(courseId)) {
      const st = await this.store.sync.state<SyncState>(keyOf("runs", r.id));
      if ((st?.rev ?? null) === null && !isSimulated(r as unknown as Obj)) return true;
    }
    return false;
  }

  private async commit(w: Parameters<StageStore["sync"]["apply"]>[0]): Promise<boolean> {
    const ok = await this.store.sync.apply(w);
    if (ok && w.state) this.track(w.state as SyncState);
    return ok;
  }

  private async note(text: string) {
    const list = [...this.status.conflicts.filter((x) => x !== text), text].slice(-10);
    await this.store.sync.setMeta("conflicts", list);
    this.set({ conflicts: list });
  }

  // -------------------------------------------------------------- Hochladen

  /** true = ein anderes Gerät war schneller, noch eine Runde nötig. */
  private async push(user: CloudUser): Promise<boolean> {
    const s = this.store.sync;
    const [outbox, states, courses, rallies, runs, videos, recs] = await Promise.all([
      s.outbox(),
      s.states<SyncState>(),
      this.store.listCourses(),
      this.store.listRallies(),
      this.store.listRuns(),
      this.store.listVideos(),
      this.store.listRecordings(),
    ]);
    const known = new Map(states.map((x) => [x.key, x]));
    const sims = new Set(runs.filter((r) => isSimulated(r as unknown as Obj)).map((r) => r.id));
    const jobs = new Map<string, { kind: ChangeKind; id: string }>();
    const add = (kind: ChangeKind, id: string) => jobs.set(keyOf(kind, id), { kind, id });
    const unseen = (kind: ChangeKind, list: Array<{ id: string }>) => {
      for (const x of list)
        if ((known.get(keyOf(kind, x.id))?.rev ?? null) === null) add(kind, x.id);
    };
    unseen("courses", courses);
    unseen("rallies", rallies);
    unseen("runs", runs);
    unseen("videos", videos);
    for (const r of recs)
      if (this.recordingDue(r, known.get(keyOf("recordings", r.id)))) add("recordings", r.id);
    for (const o of outbox) add(o.kind, o.id);
    const list = [...jobs.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
    let conflict = false;
    let done = 0;
    let failure: unknown = null;
    for (const j of list) {
      this.check();
      this.set({ phase: "syncing", progress: `Speichere im Konto: ${done} von ${list.length}` });
      try {
        if (!(await this.pushOne(user, j.kind, j.id, sims))) conflict = true;
      } catch (e) {
        // Ein einzelner unbrauchbarer Datensatz darf die übrigen nicht aufhalten.
        if (e instanceof Halt || (e instanceof CloudError && e.code !== "other")) throw e;
        failure ??= e;
      }
      done++;
    }
    if (failure) throw failure;
    return conflict;
  }

  private async pushOne(
    user: CloudUser,
    kind: ChangeKind,
    id: string,
    sims: Set<string>,
  ): Promise<boolean> {
    const s = this.store.sync;
    const key = keyOf(kind, id);
    const seen = await s.pendingEntry(key);
    const [st, local] = await Promise.all([s.state<SyncState>(key), s.item<Obj>(kind, id)]);
    const expected = st?.rev ?? null;
    const updated_at = Math.max(
      seen?.at ?? Number(local?.updatedAt ?? 0),
      (st?.updatedAt ?? 0) + 1,
      expected === null && !seen && !local?.updatedAt ? this.env.now() : 0,
    );

    if (!local) {
      if (seen?.op !== "delete" || expected === null || st?.deleted) {
        await s.apply({ kind, id, seen, clearOutbox: true, silent: true });
        return true;
      }
      const row: CloudRow = { kind, id, rev: expected + 1, data: {}, updated_at, deleted: true };
      if (!(await this.cloud.put(user.id, row, expected))) return false;
      await this.trash([...(st?.blob?.parts ?? []), ...(st?.upload ?? [])]);
      const state: SyncState = {
        key,
        kind,
        id,
        rev: expected + 1,
        updatedAt: updated_at,
        deleted: true,
        hash: "",
        blob: null,
        local: null,
      };
      await this.commit({ kind, id, seen, state, base: null, clearOutbox: true });
      return true;
    }

    if (isSimulated(local) || (kind === "videos" && sims.has(String(local.runId)))) {
      if (seen) await s.apply({ kind, id, seen, clearOutbox: true, silent: true });
      return true;
    }

    const L = strip(kind, local);
    const live = st && !st.deleted && st.rev !== null ? st : null;
    let blob = live?.blob ?? null;
    let mine = st?.local ?? null;
    let chunks = st?.chunks;
    if (kind === "runs" && (seen?.samples || !live)) {
      const p = await s.packed(id);
      // Leer heißt hier: noch nicht geladen – nie die Messpunkte im Konto löschen.
      if (p?.n) {
        const blocks = async function* () {
          for (let i = 0; i < p.n; i += BLOCK) yield encodeBlock(p, i, Math.min(p.n, i + BLOCK));
        };
        blob = await this.upload(user, kind, id, st, blob, blocks());
        mine = blob.hash;
      }
    } else if (kind === "recordings") {
      const rec = local as unknown as Recording;
      if (this.recordingDue(rec, st)) {
        const up = await this.upload(user, kind, id, st, blob, this.recordingBlocks(id));
        if (up.n) blob = up;
        chunks = rec.chunks;
      } else if (!live) return true;
    }

    const hash = hashItem(L);
    const state: SyncState = {
      key,
      kind,
      id,
      rev: expected,
      updatedAt: st?.updatedAt ?? 0,
      deleted: false,
      hash,
      blob,
      local: mine,
      ...(chunks !== undefined ? { chunks } : {}),
    };
    const clean =
      !!live && live.hash === hash && (live.blob?.hash ?? null) === (blob?.hash ?? null);
    if (!clean) {
      const row: CloudRow = {
        kind,
        id,
        rev: (expected ?? 0) + 1,
        data: { v: 1, item: L, blob },
        updated_at,
        deleted: false,
      };
      if (!(await this.cloud.put(user.id, row, expected))) return false;
      state.rev = row.rev;
      state.updatedAt = updated_at;
      const kept = new Set(blob?.parts.map((p) => p.p));
      await this.trash(
        [...(st?.blob?.parts ?? []), ...(st?.upload ?? [])].filter((p) => !kept.has(p.p)),
      );
    }
    // Wurde während des Hochladens weitergearbeitet, bleibt der Merker für die nächste Runde.
    if (!(await this.commit({ kind, id, seen, state, base: L, clearOutbox: true }))) {
      await this.commit({ kind, id, state, base: L });
      this.again = true;
    }
    return true;
  }

  /** Teile hochladen; nach jedem Teil den Fortschritt festhalten. */
  private async upload(
    user: CloudUser,
    kind: ChangeKind,
    id: string,
    st: SyncState | null,
    current: CloudBlob | null,
    blocks: AsyncIterable<Uint8Array<ArrayBuffer>>,
  ): Promise<CloudBlob> {
    const have = new Map([...(current?.parts ?? []), ...(st?.upload ?? [])].map((p) => [p.p, p]));
    const parts: CloudBlobPart[] = [];
    const key = keyOf(kind, id);
    for await (const b of blocks) {
      this.check();
      const h = hashBytes(b);
      const p = `${kind}/${safe(id)}/${parts.length}-${h}.wps`;
      let part = have.get(p);
      if (!part) {
        const z = await compress(b);
        part = { p, n: new DataView(b.buffer).getUint32(4, true), size: z.length, h };
        await this.cloud.putBlob(`${user.id}/${p}`, z);
        have.set(p, part);
        const now = (await this.store.sync.state<SyncState>(key)) ?? {
          key,
          kind,
          id,
          rev: null,
          updatedAt: 0,
          deleted: false,
          hash: "",
          blob: null,
          local: null,
        };
        await this.store.sync.apply({
          kind,
          id,
          silent: true,
          state: { ...now, upload: [...(now.upload ?? []), part] } as SyncState,
        });
      }
      parts.push(part);
    }
    return { n: parts.reduce((a, p) => a + p.n, 0), hash: blobHash(parts), parts };
  }

  /** Roh-UBX der Aufnahme als kompakte Blöcke, ohne den ganzen Tag im Speicher zu halten. */
  private async *recordingBlocks(id: string): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    const dec = createUbxDecoder();
    let buf: GpsSample[] = [];
    for await (const c of this.store.readRecordingChunks(id)) {
      for (const x of dec.push(c)) buf.push(x);
      while (buf.length >= BLOCK) {
        yield encodeBlock(packSamples(buf.slice(0, BLOCK)));
        buf = buf.slice(BLOCK);
      }
      await pause();
    }
    if (buf.length) yield encodeBlock(packSamples(buf));
  }

  private async trash(parts: CloudBlobPart[]) {
    if (!parts.length) return;
    const old = (await this.store.sync.meta<string[]>("garbage")) ?? [];
    await this.store.sync.setMeta("garbage", [...new Set([...old, ...parts.map((p) => p.p)])]);
  }

  private async collectGarbage(user: CloudUser) {
    const list = (await this.store.sync.meta<string[]>("garbage")) ?? [];
    if (!list.length) return;
    const used = new Set(
      (await this.store.sync.states<SyncState>()).flatMap((s) => [
        ...(s.blob?.parts ?? []).map((p) => p.p),
        ...(s.upload ?? []).map((p) => p.p),
      ]),
    );
    const gone = list.filter((p) => !used.has(p)).map((p) => `${user.id}/${p}`);
    try {
      for (let i = 0; i < gone.length; i += 100)
        await this.cloud.removeBlobs(gone.slice(i, i + 100));
      await this.store.sync.setMeta("garbage", []);
    } catch (e) {
      // Aufräumen eilt nicht; beim nächsten Abgleich erneut.
      if (e instanceof CloudError && e.code === "offline") throw e;
    }
  }

  // ------------------------------------------------- Messpunkte nachladen

  /** Fehlen hier Messpunkte dieses Laufs? */
  isRemoteOnly(runId: string): boolean {
    return this.missing.has(runId);
  }

  /** Messpunkte eines Laufs bei Bedarf aus dem Konto holen. true = vollständig auf dem Gerät. */
  async ensureRunSamples(runId: string): Promise<boolean> {
    await this.init();
    const blob = this.missing.get(runId);
    if (!blob) return true;
    const key = keyOf("runs", runId);
    // Hier gerade neu geschnitten: Die eigenen Messpunkte sind die richtigen.
    if ((await this.store.sync.pendingEntry(key))?.samples) return true;
    return this.shared(key, async () => {
      const got = await this.download(blob);
      if (got === "gone") {
        // Inzwischen neu geschnitten: neuen Kopf holen, dann noch einmal.
        void this.syncNow();
        return false;
      }
      if (!got) return false;
      const s = this.store.sync;
      const [seen, st] = await Promise.all([s.pendingEntry(key), s.state<SyncState>(key)]);
      if (seen?.samples || !st || st.blob?.hash !== blob.hash) return !this.missing.has(runId);
      return this.commit({
        kind: "runs",
        id: runId,
        seen,
        packed: joinPacked(got),
        state: { ...st, local: blob.hash } as SyncState,
        silent: true,
      });
    });
  }

  /** Ganze Tagesaufzeichnung auf dieses Gerät laden (für Neuauswertung und Export). */
  async ensureRecording(recordingId: string): Promise<boolean> {
    await this.init();
    const rec = await this.store.getRecording(recordingId);
    if (!rec) return false;
    if (rec.chunks > 0) return true;
    const key = keyOf("recordings", recordingId);
    return this.shared(key, async () => {
      const st = await this.store.sync.state<SyncState>(key);
      if (!st?.blob || st.deleted) return false;
      const got = await this.download(st.blob);
      if (!got || got === "gone") return false;
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (const p of got) {
        const samples = unpackSamples(p);
        for (let i = 0; i < samples.length; i += UBX_CHUNK) {
          const part = samples.slice(i, i + UBX_CHUNK);
          const u = new Uint8Array(part.length * 100);
          part.forEach((x, k) => u.set(encodeNavPvt(x), k * 100));
          chunks.push(u);
          bytes += u.length;
          await pause();
        }
      }
      const seen = await this.store.sync.pendingEntry(key);
      return this.commit({
        kind: "recordings",
        id: recordingId,
        seen,
        item: { ...rec, chunks: chunks.length, bytes } as Recording,
        chunks,
        state: { ...st, chunks: chunks.length } as SyncState,
      });
    });
  }

  private async download(blob: CloudBlob): Promise<PackedSamples[] | "gone" | null> {
    if (!this.env.online()) return null;
    const user = this.user ?? (await this.cloud.getUser());
    if (!user || user.id !== this.status.account?.id) return null;
    await this.acquire();
    try {
      const out: PackedSamples[] = [];
      for (const part of blob.parts) {
        const z = await this.cloud.getBlob(`${user.id}/${part.p}`);
        if (!z) return "gone";
        const raw = await decompress(z);
        if (hashBytes(raw) !== part.h) throw new Error("Messdaten im Konto sind beschädigt.");
        out.push(decodeBlock(raw));
      }
      return out;
    } finally {
      this.release();
    }
  }

  private shared(key: string, job: () => Promise<boolean>): Promise<boolean> {
    let p = this.fetching.get(key);
    if (!p) {
      p = job().finally(() => this.fetching.delete(key));
      this.fetching.set(key, p);
    }
    return p;
  }
  private async acquire() {
    if (this.slots > 0) this.slots--;
    else await new Promise<void>((r) => this.waiters.push(r));
  }
  private release() {
    const next = this.waiters.shift();
    if (next) next();
    else this.slots++;
  }

  /** Vergleichsläufe für aktuelle und kommende Rallyes vorab laden – im Wald gibt es kein Netz. */
  private async prefetch() {
    if (!this.missing.size) return;
    const from = new Date(this.env.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    const courses = new Set(
      (await this.store.listRallies())
        .filter((r: Rally) => r.dateEnd >= from)
        .flatMap((r) => r.stages.map((x) => x.courseId)),
    );
    const want = (await this.store.listRuns())
      .filter((r) => this.missing.has(r.id) && courses.has(r.courseId))
      .reverse();
    for (const r of want) {
      this.check();
      this.set({ progress: "Lade frühere Läufe für unterwegs" });
      await this.ensureRunSamples(r.id).catch((e) => {
        if (e instanceof CloudError && e.code !== "other") throw e;
        return false;
      });
    }
  }

  // ----------------------------------------------------------- Einstellungen

  async setUploadRecordings(on: boolean) {
    await this.store.sync.setMeta("uploadRecordings", on);
    this.set({ uploadRecordings: on });
    await this.count();
    if (on) this.kick();
  }

  async dismissConflicts() {
    await this.store.sync.setMeta("conflicts", []);
    this.set({ conflicts: [] });
  }

  /**
   * Auf diesem Gerät liegen Daten eines anderen Kontos.
   * "adopt": sie zusätzlich ins angemeldete Konto übernehmen.
   * "replace": vom Gerät entfernen und die Daten des angemeldeten Kontos laden – nur,
   * wenn beim bisherigen Konto nichts mehr aussteht.
   */
  async resolveAccount(how: "adopt" | "replace"): Promise<void> {
    const user = this.status.otherAccount;
    if (!user) return;
    if (how === "replace") {
      await this.count();
      const p = this.status.pending;
      if (p.runs + p.recordings + p.other > 0)
        throw new Error(
          "Hier liegen noch Daten, die nicht im bisherigen Konto gespeichert sind. Bitte zuerst dort anmelden und abgleichen.",
        );
      await this.store.sync.wipe();
    } else {
      // Fehlende Messpunkte ließen sich danach nicht mehr aus dem alten Konto holen.
      if (this.missing.size)
        throw new Error(
          `${this.missing.size} Läufe liegen nur mit ihrer Zeit auf diesem Gerät. Bitte zuerst im bisherigen Konto öffnen.`,
        );
      await this.store.sync.resetSync();
    }
    this.missing.clear();
    await this.store.sync.setMeta("garbage", []);
    await this.store.sync.setMeta("lastSyncAt", null);
    await this.store.sync.setMeta("account", user);
    this.set({ account: user, otherAccount: null, lastSyncAt: null });
    await this.count();
    await this.syncNow({ manual: true });
  }
}

export type { OutboxEntry };

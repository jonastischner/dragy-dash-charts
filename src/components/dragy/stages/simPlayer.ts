// Testrallye: spielt einen simulierten Tag als UBX-Bytes durch dieselbe Kette wie die Dragy.
// Lebt außerhalb von React, damit sie beim Wechsel der Ansicht weiterläuft.
import { adoptRun } from "@/lib/stages/align";
import { analyzeRecording } from "@/lib/stages/engine";
import { isSim, SIM_PREFIX, type StageSession, type StoredRun } from "@/lib/stages/session";
import {
  SCENARIOS,
  simulateRallyDay,
  toUbxStream,
  type ScenarioId,
  type SimDay,
} from "@/lib/stages/sim";
import type { StageStore } from "@/lib/stages/store";
import { createSimTransport, type SimTransport } from "@/lib/stages/transport";
import type { Rally, StageRun } from "@/lib/stages/types";
import { createUbxDecoder } from "@/lib/stages/ubx";

export interface PlayerState {
  scenario: ScenarioId | null;
  rallyId: string | null;
  status: "idle" | "preparing" | "playing" | "paused" | "done";
  speed: number;
  positionMs: number;
  fromMs: number;
  toMs: number;
  events: SimDay["events"];
}

const EMPTY: PlayerState = {
  scenario: null,
  rallyId: null,
  status: "idle",
  speed: 30,
  positionMs: 0,
  fromMs: 0,
  toMs: 0,
  events: [],
};

const WET = "Strecke war nass";

const breathe = () => new Promise<void>((r) => setTimeout(r, 30));

class SimPlayer {
  private state = EMPTY;
  private listeners = new Set<() => void>();
  private transport: SimTransport | null = null;
  private lastEmit = 0;

  getState = () => this.state;
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  private set(p: Partial<PlayerState>) {
    this.state = { ...this.state, ...p };
    for (const l of [...this.listeners]) l();
  }

  async start(session: StageSession, scenario: ScenarioId): Promise<void> {
    const s = session.getState();
    if (s.armed && s.mode !== "sim")
      throw new Error("Ein echter Rallyetag läuft. Beende ihn zuerst unter „Heute“.");
    this.set({ ...EMPTY, scenario, status: "preparing", speed: this.state.speed });
    await breathe();
    try {
      if (s.armed) await session.stop();
      const { store } = session;
      const day = simulateRallyDay({ scenario, seed: 3, year: 2027 });
      const id = `${SIM_PREFIX}live-${scenario}`;
      // Jede Vorführung beginnt leer; andere simulierte Rallyes bleiben zum Vergleichen.
      await store.deleteRally(id, { withRuns: true });
      for (const r of await store.listRecordings(id)) await store.deleteRecording(r.id);
      for (const c of day.courses) if (!(await store.getCourse(c.id))) await store.saveCourse(c);
      const title = SCENARIOS.find((x) => x.id === scenario)?.title ?? scenario;
      await store.saveRally({ ...day.rally, id, name: `Testrallye: ${title} (Simulation)` });

      const t = (this.transport = createSimTransport(day.samples, { speed: this.state.speed }));
      t.onPosition((ms) => {
        const now = performance.now();
        if (now - this.lastEmit > 150 || ms >= t.toMs) {
          this.lastEmit = now;
          this.set({ positionMs: ms });
        }
        if (ms >= t.toMs && this.state.status !== "done") {
          this.set({ status: "done" });
          setTimeout(
            () =>
              void session.stop().then(async () => {
                for (const x of day.truth.filter((y) => y.surface === "nass"))
                  for (const r of await store.listRunsByRally(id))
                    if (r.stageId === x.stageId)
                      await store.updateRun(r.id, { note: WET } as Partial<StageRun>);
              }),
            0,
          );
        }
      });
      await session.arm(id, { mode: "sim", transport: t });
      this.set({
        rallyId: id,
        status: "playing",
        positionMs: t.fromMs,
        fromMs: t.fromMs,
        toMs: t.toMs,
        events: day.events,
      });
    } catch (e) {
      this.set({ ...EMPTY });
      throw e;
    }
  }

  setSpeed(f: number) {
    this.transport?.setSpeed(f);
    this.set({ speed: f });
  }
  toggle() {
    const t = this.transport;
    if (!t || !["playing", "paused"].includes(this.state.status)) return;
    if (t.playing) t.pause();
    else t.play();
    this.set({ status: t.playing ? "playing" : "paused" });
  }
  /** Zum nächsten Ereignis; alles dazwischen läuft trotzdem durch die Erkennung. */
  next() {
    const e = this.nextEvent();
    if (e) this.transport?.seek(e.tMs + 300);
  }
  nextEvent() {
    const now = this.transport?.positionMs ?? Infinity;
    // Das Vorrücken in der Schlange ist für einen Sprung zu kleinteilig.
    return (
      this.state.events.find((e) => e.tMs > now + 500 && !/Schlange|Ampel/.test(e.label)) ?? null
    );
  }
  async quit(session: StageSession) {
    if (session.getState().mode === "sim") await session.stop();
    this.transport = null;
    this.set({ ...EMPTY, speed: this.state.speed });
  }
}
export const simPlayer = new SimPlayer();

export const DEMO_IDS = ["sim-testtal-2025", "sim-testtal-2026"];

/** Zwei ausgewertete Beispieljahre. Arbeitet in Schritten, damit die Seite bedienbar bleibt. */
export async function seedDemo(
  store: StageStore,
  onProgress: (done: number, label: string) => void = () => undefined,
): Promise<void> {
  const plan = [
    { id: DEMO_IDS[0], year: 2025, scenario: "standard" as const, seed: 1 },
    { id: DEMO_IDS[1], year: 2026, scenario: "naechstes-jahr" as const, seed: 2 },
  ];
  const steps = plan.length * 3;
  let done = 0;
  const step = async (label: string) => {
    onProgress(done++ / steps, label);
    await breathe();
  };
  for (const p of plan) {
    await step(`Rallye ${p.year} wird gefahren`);
    const day = simulateRallyDay({ scenario: p.scenario, seed: p.seed, year: p.year });
    await step(`GPS-Daten ${p.year} werden empfangen`);
    const samples = createUbxDecoder().push(toUbxStream(day.samples, { seed: p.seed }));
    await step(`WPs ${p.year} werden erkannt`);
    const known = (await store.listCourses()).filter(isSim);
    let courses = day.courses.map((c) => known.find((k) => k.id === c.id) ?? c);
    const rally: Rally = {
      ...day.rally,
      id: p.id,
      name: `Rallye Testtal ${p.year} (Simulation)`,
    };
    const runs = analyzeRecording(samples, { rally, courses, source: "sim" }) as StoredRun[];
    courses = courses.map((c) => {
      const first = runs.find(
        (r) => r.courseId === c.id && r.status === "complete" && !r.flags.length,
      );
      return c.reference || !first ? c : adoptRun(c, first);
    });
    for (const r of runs) {
      const t = day.truth.find((x) => x.stageId === r.stageId);
      if (t?.surface === "nass") r.note = WET;
    }
    // Nur für die erste Schleife 2025 liegt schon eine "Ergebnisliste" vor.
    if (p.year === 2025)
      for (const r of runs.slice(0, 3)) {
        const t = day.truth.find((x) => x.stageId === r.stageId);
        if (t) r.officialResultMs = Math.floor((t.finishMs - t.officialStartMs) / 100) * 100;
      }
    for (const c of courses) await store.saveCourse(c);
    await store.saveRally(rally);
    await store.saveRuns(runs);
  }
  onProgress(1, "Fertig");
}

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { StageSession, StoredRally, StoredRun } from "@/lib/stages/session";
import type { StageStore } from "@/lib/stages/store";
import type { Course, Rally } from "@/lib/stages/types";

/** WP aus Veranstaltung oder PDF, bevor Start und Ziel feststehen. */
export interface CloudStage {
  number: string | null;
  name: string;
  lengthKm: number | null;
  startIso: string | null;
  startText: string | null;
  finishText: string | null;
}
export interface CloudEvent {
  id: string;
  name: string;
  dateStart: string | null;
  dateEnd: string | null;
}
/** Zugang zu "Veranstaltungen". Von außen gereicht, damit die Demo ohne Supabase auskommt. */
export interface StagesCloud {
  loggedIn: boolean;
  listEvents(): Promise<CloudEvent[]>;
  listStages(eventId: string): Promise<CloudStage[]>;
  readPdf(
    file: File,
    rally: { eventId: string | null; name: string; dateStart: string; dateEnd: string },
  ): Promise<{ eventId: string; stages: CloudStage[] }>;
}

export type View =
  | { name: "today" }
  | { name: "results"; rallyId?: string }
  | { name: "run"; runId: string }
  | { name: "compare"; courseId?: string; runIds?: string[] }
  | { name: "video"; runId?: string }
  | { name: "test" }
  | {
      name: "editor";
      rallyId: string | null;
      /** Start und Ziel dieser WP gleich auf der Tagesaufzeichnung wählen. */
      trackFor?: string;
    };

export interface StagesData {
  loading: boolean;
  error: string | null;
  rallies: StoredRally[];
  courses: Course[];
  /** Läufe ohne Messpunkte, älteste zuerst. */
  runs: StoredRun[];
}

interface Ctx {
  session: StageSession;
  store: StageStore;
  cloud: StagesCloud | null;
  demo: boolean;
  data: StagesData;
  view: View;
  go(v: View): void;
  back(): void;
  toast(text: string, tone?: "ok" | "bad", action?: { label: string; run: () => void }): void;
  openDrive(): void;
  onOpenEvents?: () => void;
}

const StagesContext = createContext<Ctx | null>(null);
export const StagesProvider = ({ value, children }: { value: Ctx; children: ReactNode }) => (
  <StagesContext.Provider value={value}>{children}</StagesContext.Provider>
);

export function useStages(): Ctx {
  const c = useContext(StagesContext);
  if (!c) throw new Error("StagesProvider fehlt");
  return c;
}

/** Stand der Sitzung; die Sitzung selbst drosselt auf ~7 Aktualisierungen je Sekunde. */
export function useSession(session?: StageSession) {
  const c = useContext(StagesContext);
  const s = session ?? (c as Ctx).session;
  return useSyncExternalStore(s.subscribe, s.getState, s.getState);
}

/** Ein Ausschnitt der Sitzung: rendert nur neu, wenn sich dieser Wert ändert. */
export function useSessionValue<T>(pick: (s: ReturnType<StageSession["getState"]>) => T): T {
  const { session } = useStages();
  const get = () => pick(session.getState());
  return useSyncExternalStore(session.subscribe, get, get);
}

export function useStoreData(store: StageStore): StagesData {
  const [data, setData] = useState<StagesData>({
    loading: true,
    error: null,
    rallies: [],
    courses: [],
    runs: [],
  });
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      timer = null;
      try {
        const [rallies, courses, runs] = await Promise.all([
          store.listRallies(),
          store.listCourses(),
          store.listRuns(),
        ]);
        if (alive)
          setData({
            loading: false,
            error: null,
            rallies: rallies as StoredRally[],
            courses,
            runs: runs as StoredRun[],
          });
      } catch (e) {
        if (alive)
          setData((d) => ({
            ...d,
            loading: false,
            error: e instanceof Error ? e.message : String(e),
          }));
      }
    };
    void load();
    const off = store.subscribe((c) => {
      // Rohdaten-Stücke kommen alle paar Sekunden und betreffen die Listen nicht.
      if (c.kind === "recordings" || c.kind === "videos") return;
      timer ??= setTimeout(load, 80);
    });
    return () => {
      alive = false;
      off();
      if (timer) clearTimeout(timer);
    };
  }, [store]);
  return data;
}

/** Läufe samt Messpunkten; hält die alten, bis die neuen da sind. */
export function useFullRuns(ids: string[]): { runs: StoredRun[]; loading: boolean } {
  const { store, data } = useStages();
  // Neu laden, sobald sich ein beteiligter Lauf ändert (neu geschnitten).
  const key = useMemo(
    () =>
      ids
        .map((id) => {
          const r = data.runs.find((x) => x.id === id);
          return `${id}:${r?.finishMs}:${r?.launchMs}:${r?.noSamples}`;
        })
        .join("|"),
    [ids, data.runs],
  );
  const [state, setState] = useState<{ key: string; runs: StoredRun[] }>({ key: "", runs: [] });
  useEffect(() => {
    let alive = true;
    const list = key ? key.split("|").map((k) => k.slice(0, k.indexOf(":"))) : [];
    void store
      .getRuns(list)
      .then((runs) => alive && setState({ key, runs: runs as StoredRun[] }))
      .catch(() => alive && setState({ key, runs: [] }));
    return () => {
      alive = false;
    };
  }, [store, key]);
  return { runs: state.runs, loading: state.key !== key };
}

export const rallyOf = (rallies: Rally[], id: string) => rallies.find((r) => r.id === id) ?? null;

/** Lange Arbeit auf Knopfdruck: sperrt den Knopf, meldet Fehler als Hinweis. */
export function useAction() {
  const { toast } = useStages();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const run = useCallback(
    async (job: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await job();
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "bad");
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [toast],
  );
  return [busy, run] as const;
}

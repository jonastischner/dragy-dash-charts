import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Note } from "@/components/dragy/ui";
import { appSession, type StageSession } from "@/lib/stages/session";
import { CompareScreen } from "./CompareScreen";
import { StagesProvider, useSession, useStoreData, type StagesCloud, type View } from "./context";
import { DriveView } from "./DriveView";
import { useToasts } from "./parts";
import { RallyEditor } from "./RallyEditor";
import { ResultsScreen } from "./ResultsScreen";
import { RunDetail } from "./RunDetail";
import { TestScreen } from "./TestScreen";
import { TodayScreen } from "./TodayScreen";
import { VideoScreen } from "./VideoScreen";

const TABS = [
  { id: "today", label: "Heute" },
  { id: "results", label: "Zeiten" },
  { id: "compare", label: "Vergleich" },
  { id: "video", label: "Video" },
  { id: "test", label: "Test" },
] as const;

const tabOf = (v: View): (typeof TABS)[number]["id"] =>
  v.name === "run" ? "results" : v.name === "editor" ? "today" : v.name;

export function StagesWorkspace({
  onBack,
  onOpenEvents,
  demo = false,
  cloud = null,
  session: given,
  initialView = { name: "today" },
  syncStatus,
}: {
  onBack?: () => void;
  onOpenEvents?: () => void;
  /** Eigenständige Vorführung: keine echte Dragy, kein Konto. */
  demo?: boolean;
  cloud?: StagesCloud | null;
  session?: StageSession;
  initialView?: View;
  /** Platz für den Kontoabgleich unter "Heute"; nur in der echten App belegt. */
  syncStatus?: ReactNode;
}) {
  const session = useMemo(() => given ?? appSession(), [given]);
  const { store } = session;
  const data = useStoreData(store);
  const [stack, setStack] = useState<View[]>([initialView]);
  const [drive, setDrive] = useState(false);
  const { toast, node } = useToasts();
  const top = useRef<HTMLDivElement>(null);
  const view = stack[stack.length - 1];

  const go = useCallback((v: View) => {
    setStack((s) => {
      const cur = s[s.length - 1];
      // Reiterwechsel ersetzt, Einzelheiten stapeln sich für "Zurück".
      if (v.name === "run" || v.name === "editor") return [...s, v];
      if (v.name === cur.name) return [...s.slice(0, -1), v];
      return cur.name === "run" ? [...s, v] : [v];
    });
  }, []);
  const back = useCallback(
    () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : [{ name: "today" }])),
    [],
  );
  const openDrive = useCallback(() => setDrive(true), []);

  useEffect(() => {
    // Nach oben, sobald eine andere Ansicht erscheint, nicht bei jeder Auswahl darin.
    if ((top.current?.getBoundingClientRect().top ?? 0) < 0)
      top.current?.scrollIntoView({ block: "start" });
  }, [view.name]);

  const ctx = useMemo(
    () => ({
      session,
      store,
      cloud,
      demo,
      data,
      view,
      go,
      back,
      toast,
      openDrive,
      onOpenEvents,
    }),
    [session, store, cloud, demo, data, view, go, back, toast, openDrive, onOpenEvents],
  );
  const sub = view.name === "run" || view.name === "editor";

  return (
    <StagesProvider value={ctx}>
      <div
        ref={top}
        className="scroll-mt-20 [color-scheme:light] dark:[color-scheme:dark]"
        data-view={view.name}
      >
        {!sub && (
          <div className="mb-4 grid grid-cols-1 gap-3">
            <div className="flex items-center gap-3">
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  aria-label="Zurück zur Übersicht"
                  className="grid h-11 w-11 flex-none place-items-center rounded-md border border-border text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft className="h-5 w-5" aria-hidden="true" />
                </button>
              )}
              <h2 className="min-w-0 flex-1 text-subtitle text-foreground">WP-Zeitnahme</h2>
              <ArmedChip />
            </div>
            <nav aria-label="WP-Zeitnahme" className="flex border-b border-border">
              {TABS.map((t) => {
                const on = tabOf(view) === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-current={on ? "page" : undefined}
                    onClick={() => go({ name: t.id })}
                    className={`-mb-px min-h-11 min-w-0 flex-1 border-b-2 px-1 text-[15px] transition-ui sm:flex-none sm:px-5 ${
                      on
                        ? "border-primary font-semibold text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </nav>
          </div>
        )}
        {data.error && (
          <div className="mb-4">
            <Note>Gespeicherte Daten lassen sich nicht lesen: {data.error}</Note>
          </div>
        )}
        {view.name === "today" && (
          <>
            <TodayScreen />
            {/* Kontoabgleich (SyncStatus) */}
            {syncStatus && (
              <div className="mt-4" data-slot="sync-status">
                {syncStatus}
              </div>
            )}
          </>
        )}
        {view.name === "results" && <ResultsScreen rallyId={view.rallyId} />}
        {view.name === "run" && <RunDetail runId={view.runId} />}
        {view.name === "compare" && <CompareScreen courseId={view.courseId} runIds={view.runIds} />}
        {view.name === "video" && <VideoScreen runId={view.runId} />}
        {view.name === "test" && <TestScreen />}
        {view.name === "editor" && <RallyEditor rallyId={view.rallyId} trackFor={view.trackFor} />}
      </div>
      {drive && <DriveView onClose={() => setDrive(false)} />}
      {node}
    </StagesProvider>
  );
}

/** Läuft der Rallyetag, ist das in jeder Ansicht zu sehen und führt zur Fahransicht. */
function ArmedChip() {
  const s = useSession();
  const [open, setOpen] = useState(false);
  if (!s.armed) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center gap-2 rounded-pill bg-elevated px-4 text-caption font-semibold text-foreground"
      >
        <span
          aria-hidden="true"
          className={`h-2.5 w-2.5 rounded-full ${s.link.state === "live" ? "bg-success" : "bg-warning"}`}
        />
        {s.mode === "sim" ? "Testrallye läuft" : "Aufnahme läuft"}
      </button>
      {open && <DriveView onClose={() => setOpen(false)} />}
    </>
  );
}

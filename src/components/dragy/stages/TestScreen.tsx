import { useMemo, useState, useSyncExternalStore } from "react";
import { FastForward, Gauge, Pause, Play } from "lucide-react";
import { Button, Skeleton } from "@/components/dragy/ui";
import { SCENARIOS, type ScenarioId } from "@/lib/stages/sim";
import { isSim } from "@/lib/stages/session";
import { useAction, useSession, useStages } from "./context";
import { fmtClock, linkText } from "./format";
import { Confirm, Panel, ProgressBar, Segmented, SimBadge } from "./parts";
import { DEMO_IDS, seedDemo, simPlayer } from "./simPlayer";
import { LinkLine, LiveStage } from "./TodayScreen";

const SPEEDS = ["1", "10", "30", "60", "120"] as const;

export function TestScreen() {
  const { session, store, data, go, openDrive, toast } = useStages();
  const p = useSyncExternalStore(simPlayer.subscribe, simPlayer.getState, simPlayer.getState);
  const s = useSession();
  const [busy, act] = useAction();
  const [asking, setAsking] = useState(false);
  const [seeding, setSeeding] = useState<{ done: number; label: string } | null>(null);
  const [pick, setPick] = useState<ScenarioId>("standard");
  const simulated = data.rallies.some(isSim) || data.courses.some(isSim);
  const hasDemo = DEMO_IDS.every((id) => data.rallies.some((r) => r.id === id));
  const active = p.status === "playing" || p.status === "paused";

  const past = useMemo(
    () =>
      p.events
        .filter((e) => e.tMs <= p.positionMs)
        .slice(-6)
        .reverse(),
    [p.events, p.positionMs],
  );
  const upcoming = active ? simPlayer.nextEvent() : null;
  const start = (id: ScenarioId) => act(() => simPlayer.start(session, id));

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
      <div className="grid grid-cols-1 gap-4">
        {p.status === "idle" ? (
          <Panel title="Eine Rallye ausprobieren">
            <p className="text-body text-muted-foreground">
              Eine simulierte Dragy sendet dieselben Daten wie die echte. Erkennung, Zeiten und
              Auswertung laufen genau wie am Rallyetag.
            </p>
            <Button
              className="mt-4 h-14 w-full text-subtitle"
              loading={busy}
              onClick={() => start(pick)}
            >
              <Play className="h-5 w-5" aria-hidden="true" />
              Testrallye abspielen
            </Button>
          </Panel>
        ) : p.status === "preparing" ? (
          <Panel title="Testrallye wird vorbereitet">
            <Skeleton className="h-32 w-full" />
          </Panel>
        ) : (
          <Panel title={SCENARIOS.find((x) => x.id === p.scenario)?.title} actions={<SimBadge />}>
            <ProgressBar
              value={(p.positionMs - p.fromMs) / Math.max(1, p.toMs - p.fromMs)}
              label={`${fmtClock(p.positionMs)} Uhr, Tag zu`}
            />
            {p.status === "done" ? (
              <div className="mt-4 grid grid-cols-1 gap-2">
                <p className="text-body text-foreground">
                  Rallye zu Ende. Alle Zeiten sind gespeichert, ohne dass jemand etwas gedrückt hat.
                </p>
                <Button onClick={() => p.rallyId && go({ name: "results", rallyId: p.rallyId })}>
                  Zeiten ansehen
                </Button>
                <Button variant="secondary" onClick={() => act(() => simPlayer.quit(session))}>
                  Andere Testrallye
                </Button>
              </div>
            ) : (
              <>
                <div className="mt-3">
                  <Segmented
                    label="Geschwindigkeit"
                    value={String(p.speed) as (typeof SPEEDS)[number]}
                    onChange={(v) => simPlayer.setSpeed(Number(v))}
                    options={SPEEDS.map((v) => ({ value: v, label: `${v}×` }))}
                  />
                </div>
                <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-2">
                  <Button
                    variant="secondary"
                    aria-label={p.status === "playing" ? "Anhalten" : "Weiter"}
                    onClick={() => simPlayer.toggle()}
                  >
                    {p.status === "playing" ? (
                      <Pause className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <Play className="h-5 w-5" aria-hidden="true" />
                    )}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={!upcoming}
                    data-testid="sim-next"
                    onClick={() => simPlayer.next()}
                    className="min-w-0"
                  >
                    <FastForward className="h-5 w-5 flex-none" aria-hidden="true" />
                    <span className="truncate">
                      {upcoming ? `Springen zu: ${upcoming.label}` : "Kein weiteres Ereignis"}
                    </span>
                  </Button>
                </div>
                <Button className="mt-2 w-full" onClick={openDrive}>
                  <Gauge className="h-5 w-5" aria-hidden="true" />
                  Fahransicht
                </Button>
                <Button
                  variant="ghost"
                  className="mt-2 w-full"
                  onClick={() => act(() => simPlayer.quit(session))}
                >
                  Testrallye abbrechen
                </Button>
              </>
            )}
          </Panel>
        )}

        {active && s.armed && (
          <Panel title="Was die App gerade erkennt">
            <LiveStage />
            <LinkLine {...linkText(s.link)} />
          </Panel>
        )}
        {past.length > 0 && active && (
          <Panel title="Was gerade passiert">
            <ol className="grid grid-cols-1 gap-1.5">
              {past.map((e, i) => (
                <li
                  key={`${e.tMs}${e.label}`}
                  className={`flex gap-3 text-body ${i ? "text-muted-foreground" : "text-foreground"}`}
                >
                  <span className="tabular-nums">{fmtClock(e.tMs, true)}</span>
                  <span className="min-w-0">{e.label}</span>
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4">
        {!active && p.status !== "preparing" && (
          <Panel title="Was passieren soll">
            <ul className="-mx-2 grid" role="radiogroup" aria-label="Ablauf der Testrallye">
              {SCENARIOS.map((x) => {
                const on = pick === x.id;
                return (
                  <li key={x.id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => {
                        setPick(x.id);
                        if (p.status === "done") void act(() => simPlayer.quit(session));
                      }}
                      className={`w-full rounded-md px-3 py-2.5 text-left hover:bg-accent ${on ? "bg-primary/10 ring-1 ring-primary" : ""}`}
                    >
                      <span className="block text-body font-medium text-foreground">{x.title}</span>
                      <span className="block text-caption text-muted-foreground">
                        {x.description}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
        <Panel title="Simulierte Daten">
          <p className="text-body text-muted-foreground">
            Alles Simulierte ist gekennzeichnet und bleibt von deinen echten Rallyes getrennt.
          </p>
          {seeding && (
            <div className="mt-3">
              <ProgressBar value={seeding.done} label={`${seeding.label},`} />
            </div>
          )}
          <div className="mt-3 grid grid-cols-1 gap-2">
            {!hasDemo && !seeding && (
              <Button
                variant="secondary"
                onClick={() =>
                  act(async () => {
                    try {
                      await seedDemo(store, (done, label) => setSeeding({ done, label }));
                      toast("Zwei Beispieljahre geladen");
                    } finally {
                      setSeeding(null);
                    }
                  })
                }
              >
                Zwei Beispieljahre zum Vergleichen laden
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={!simulated || busy}
              onClick={() => setAsking(true)}
            >
              Alles Simulierte entfernen
            </Button>
          </div>
        </Panel>
      </div>
      {asking && (
        <Confirm
          title="Simulierte Daten entfernen?"
          text="Testrallyes und Beispieljahre werden gelöscht. Deine echten Rallyes bleiben unverändert."
          action="Entfernen"
          danger
          onClose={() => setAsking(false)}
          onConfirm={() =>
            void act(async () => {
              await simPlayer.quit(session);
              await session.removeSimulated();
              toast("Simulierte Daten entfernt");
            })
          }
        />
      )}
    </div>
  );
}

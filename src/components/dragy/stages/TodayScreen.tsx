import { useMemo, useState } from "react";
import { Bluetooth, ChevronRight, Flag, Gauge, Pencil, Plus } from "lucide-react";
import { Button, EmptyState, Note, Select, Skeleton } from "@/components/dragy/ui";
import { isSim, previousRun, type StoredRally, type StoredRun } from "@/lib/stages/session";
import { useAction, useSession, useStages } from "./context";
import type { RallyStage } from "@/lib/stages/types";
import {
  seriousNote,
  unrecorded,
  cleanCourseName,
  fmtClock,
  fmtDelta,
  fmtRange,
  fmtTime,
  linkText,
  localIso,
} from "./format";
import { Confirm, Delta, Panel, SimBadge } from "./parts";

/** Laufende Rallye, sonst die nächste anstehende, sonst die letzte. */
function pickRally(list: StoredRally[], today: string): StoredRally | null {
  const real = list.filter((r) => !isSim(r));
  const pool = real.length ? real : list;
  const up = pool
    .filter((r) => r.dateEnd >= today)
    .sort((a, b) => a.dateStart.localeCompare(b.dateStart));
  return up[0] ?? pool[0] ?? null;
}

export function TodayScreen() {
  const { data, session, go, openDrive, demo } = useStages();
  const s = useSession();
  const [chosen, setChosen] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, act] = useAction();
  const today = localIso();

  const rally =
    (s.armed ? data.rallies.find((r) => r.id === s.rally?.id) : null) ??
    data.rallies.find((r) => r.id === chosen) ??
    pickRally(data.rallies, today);

  if (data.loading) return <Skeleton className="h-64 w-full" />;
  if (!rally)
    return (
      <EmptyState
        icon={<Flag />}
        title="Noch keine Rallye"
        description="Lege die Rallye mit Start und Ziel jeder WP einmal an. Am Rallyetag tippst du nur auf Start, alles andere läuft von selbst."
        actionLabel="Rallye anlegen"
        onAction={() => go({ name: "editor", rallyId: null })}
      />
    );

  const link = linkText(s.link);
  const missing = rally.stages.length === 0;
  const wrongDay = !isSim(rally) && (today < rally.dateStart || today > rally.dateEnd);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:items-start">
      <div className="grid grid-cols-1 gap-4">
        <Panel>
          {data.rallies.length > 1 && !s.armed ? (
            <Select
              aria-label="Rallye"
              value={rally.id}
              onChange={(e) => setChosen(e.target.value)}
              className="mb-1 font-semibold"
            >
              {data.rallies.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          ) : (
            <h3 className="text-subtitle text-foreground">{rally.name}</h3>
          )}
          <p className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
            {fmtRange(rally)}
            {rally.vehicleName && <span>{rally.vehicleName.replace(" (Simulation)", "")}</span>}
            {isSim(rally) && <SimBadge />}
          </p>

          {s.armed ? (
            <div className="mt-4">
              <p className="text-title text-foreground">Läuft</p>
              <p className="text-body text-muted-foreground">
                Du musst nichts mehr tun. Die Aufnahme endet nachts von selbst.
              </p>
              <LinkLine tone={link.tone} title={link.title} detail={link.detail} />
              {s.needsTap && (
                <Button className="mt-3 w-full" onClick={() => void session.reconnect()}>
                  <Bluetooth className="h-4 w-4" aria-hidden="true" />
                  Dragy wieder verbinden
                </Button>
              )}
              {s.link.state === "off" && !s.needsTap && s.mode === "web" && (
                <Button className="mt-3 w-full" onClick={() => void session.reconnect()}>
                  <Bluetooth className="h-4 w-4" aria-hidden="true" />
                  Dragy verbinden
                </Button>
              )}
              <div className="mt-4 grid grid-cols-[1fr_auto] gap-2">
                <Button onClick={openDrive}>
                  <Gauge className="h-4 w-4" aria-hidden="true" />
                  Fahransicht
                </Button>
                <Button variant="secondary" loading={busy} onClick={() => setAsking(true)}>
                  Beenden
                </Button>
              </div>
            </div>
          ) : isSim(rally) ? (
            <div className="mt-4 grid grid-cols-1 gap-2">
              <Button className="h-14 w-full text-subtitle" onClick={() => go({ name: "test" })}>
                Testrallye live abspielen
              </Button>
              {demo && (
                <p className="text-caption text-muted-foreground">
                  Am echten Rallyetag steht hier „Rallyetag starten“. Danach läuft alles wie in der
                  Testrallye ab.
                </p>
              )}
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-2">
              <Button
                className="h-14 w-full text-subtitle"
                disabled={missing}
                loading={busy}
                onClick={() => act(() => session.arm(rally.id))}
              >
                Rallyetag starten
              </Button>
              <p className="text-caption text-muted-foreground">
                {missing
                  ? "Zuerst mindestens eine WP mit Start und Ziel anlegen."
                  : wrongDay
                    ? "Heute ist kein Rallyetag. Zum Ausprobieren kannst du trotzdem starten."
                    : "Dragy einschalten und die Dragy-App schließen."}
              </p>
            </div>
          )}
          {s.busy && <p className="mt-3 text-caption text-muted-foreground">{s.busy}</p>}
          {s.error && (
            <div className="mt-3">
              <Note>{s.error}</Note>
            </div>
          )}
        </Panel>

        {s.armed && s.lastFinish && <LastResult />}
      </div>

      <StageList rally={rally} />

      {asking && (
        <Confirm
          title="Rallyetag beenden?"
          text="Danach werden keine WPs mehr erkannt. Alle bisherigen Zeiten bleiben gespeichert."
          action="Beenden"
          danger
          onClose={() => setAsking(false)}
          onConfirm={() => void act(() => session.stop())}
        />
      )}
    </div>
  );
}

export function LinkLine({
  tone,
  title,
  detail,
}: {
  tone: "ok" | "wait" | "bad" | "off";
  title: string;
  detail: string;
}) {
  const dot = {
    ok: "bg-success",
    wait: "bg-warning",
    bad: "bg-destructive",
    off: "bg-neutral-300",
  };
  return (
    <div className="mt-3 flex items-start gap-3 rounded-md bg-elevated px-3 py-2.5">
      <span
        aria-hidden="true"
        className={`mt-1.5 h-3 w-3 flex-none rounded-full ${dot[tone]} ${tone === "wait" ? "animate-pulse" : ""}`}
      />
      <span className="min-w-0">
        <span className="block text-body font-medium text-foreground">{title}</span>
        {detail && <span className="block text-caption text-muted-foreground">{detail}</span>}
      </span>
    </div>
  );
}

function LastResult() {
  const { data, go } = useStages();
  const s = useSession();
  const f = s.lastFinish;
  if (!f) return null;
  const stage = s.rally?.stages.find((x) => x.id === f.stageId);
  const course = data.courses.find((c) => c.id === f.courseId);
  return (
    <Panel>
      <button
        type="button"
        disabled={!f.runId}
        onClick={() => f.runId && go({ name: "run", runId: f.runId })}
        className="w-full rounded-md text-left"
      >
        <span className="flex items-center justify-between text-body text-muted-foreground">
          <span>
            {stage?.number} {cleanCourseName(course)}
          </span>
          {f.runId && <ChevronRight className="h-5 w-5" aria-hidden="true" />}
        </span>
        <span className="mt-1 flex flex-wrap items-baseline gap-x-4">
          <span className="text-[44px] font-bold leading-tight tabular-nums text-foreground">
            {fmtTime(f.stageTimeMs ?? f.driveTimeMs)}
          </span>
          {f.deltaMs !== null && (
            <span className="text-subtitle">
              <Delta ms={f.deltaMs}>{fmtDelta(f.deltaMs)}</Delta>{" "}
              <span className="text-caption text-muted-foreground">zu {f.deltaTo}</span>
            </span>
          )}
        </span>
        {f.provisional && (
          <span className="block text-caption text-muted-foreground">
            Vorläufig, wird noch bestätigt
          </span>
        )}
      </button>
    </Panel>
  );
}

function StageList({ rally }: { rally: StoredRally }) {
  const { data, go } = useStages();
  const s = useSession();
  const live = s.armed && s.rally?.id === rally.id;
  const runs = useMemo(
    () => data.runs.filter((r) => r.rallyId === rally.id && r.kind === "race"),
    [data.runs, rally.id],
  );
  const done = new Set(
    runs
      .filter((r) => r.status === "complete" || r.flags.includes("start-missing"))
      .map((r) => r.stageId),
  );
  const missing = unrecorded(rally, runs);
  const gone = new Set(missing.map((x) => x.id));
  const next = rally.stages.find((x) => !done.has(x.id) && !gone.has(x.id));
  const extra = runs.filter((r) => !rally.stages.some((x) => x.id === r.stageId));
  return (
    <Panel
      title="Wertungsprüfungen"
      actions={
        !isSim(rally) && (
          <Button
            variant="ghost"
            className="-my-2 -mr-2"
            onClick={() => go({ name: "editor", rallyId: rally.id })}
          >
            <Pencil className="h-4 w-4" aria-hidden="true" />
            Bearbeiten
          </Button>
        )
      }
    >
      {rally.stages.length === 0 ? (
        <div className="rounded-md border border-dashed border-border p-4 text-center">
          <p className="text-body text-muted-foreground">
            {rally.drafts?.length
              ? `${rally.drafts.length} WPs angelegt, Start oder Ziel fehlt noch.`
              : "Noch keine WP angelegt."}
          </p>
          <Button
            variant="secondary"
            className="mt-3"
            onClick={() => go({ name: "editor", rallyId: rally.id })}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            WPs eintragen
          </Button>
        </div>
      ) : (
        <ul className="-mx-2 divide-y divide-border">
          {rally.stages.map((st) => {
            const run =
              runs.filter((r) => r.stageId === st.id && r.status === "complete").at(-1) ??
              runs.filter((r) => r.stageId === st.id).at(-1);
            if (gone.has(st.id))
              return (
                <li key={st.id} className="px-2">
                  <MissingRow rally={rally} stage={st} />
                </li>
              );
            const course = data.courses.find((c) => c.id === st.courseId);
            const timeless = !!run && run.driveTimeMs === null;
            const startMissing = !!run && run.flags.includes("start-missing");
            const note = run && [run.note, seriousNote(run)].filter(Boolean).join(". ");
            const running = live && s.phase === "on-stage" && s.stageId === st.id;
            const at = live && s.phase === "at-start" && s.stageId === st.id;
            const status = running
              ? "läuft"
              : at
                ? "am Start"
                : timeless && startMissing
                  ? "ohne Zeit"
                  : run?.status === "aborted"
                    ? "abgebrochen"
                    : next?.id === st.id && live
                      ? "als Nächstes"
                      : st.plannedStartMs !== null && !run
                        ? `${fmtClock(st.plannedStartMs)} Uhr`
                        : run
                          ? null
                          : "offen";
            return (
              <li key={st.id}>
                <button
                  type="button"
                  disabled={!run}
                  onClick={() => run && go({ name: "run", runId: run.id })}
                  className={`flex min-h-14 w-full items-center gap-3 rounded-md px-2 py-2 text-left enabled:hover:bg-accent ${running || at ? "bg-primary/10" : ""}`}
                >
                  <span className="w-14 flex-none text-body font-semibold tabular-nums text-foreground">
                    {st.number}
                  </span>
                  <span className="min-w-0 flex-1 text-body text-foreground [overflow-wrap:anywhere]">
                    {cleanCourseName(course)}
                    {note && <span className="block text-caption text-warning">{note}</span>}
                  </span>
                  {status && (
                    <span className="flex-none text-caption text-muted-foreground">{status}</span>
                  )}
                  {run && !timeless && <RowTime run={run} runs={data.runs} />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {extra.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-caption text-muted-foreground">
            Weitere Läufe ohne WP. Antippen, um sie zuzuordnen.
          </p>
          <ul className="-mx-2">
            {extra.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => go({ name: "run", runId: r.id })}
                  className="flex min-h-12 w-full items-center gap-3 rounded-md px-2 text-left hover:bg-accent"
                >
                  <span className="min-w-0 flex-1 text-body text-foreground">
                    {fmtClock(r.launchMs)} Uhr{" "}
                    {cleanCourseName(data.courses.find((c) => c.id === r.courseId))}
                  </span>
                  {r.driveTimeMs === null ? (
                    <span className="text-caption text-muted-foreground">ohne Zeit</span>
                  ) : (
                    <RowTime run={r} runs={data.runs} />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

/** Gefahren oder nicht: Für diese WP gibt es keinen Lauf, obwohl spätere einen haben. */
export function MissingRow({ rally, stage }: { rally: StoredRally; stage: RallyStage }) {
  const { data, go } = useStages();
  const course = data.courses.find((c) => c.id === stage.courseId);
  return (
    <div className="flex gap-3 py-3" data-missing={stage.id}>
      <span className="w-14 flex-none text-body font-semibold tabular-nums text-foreground">
        {stage.number}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="text-body text-foreground">{cleanCourseName(course)}</span>
          <span className="text-caption font-semibold text-warning">nicht aufgezeichnet</span>
        </div>
        <Button
          variant="secondary"
          className="mt-2"
          onClick={() => go({ name: "editor", rallyId: rally.id, trackFor: stage.id })}
        >
          In der Aufzeichnung suchen
        </Button>
      </div>
    </div>
  );
}

export function RowTime({ run, runs }: { run: StoredRun; runs: StoredRun[] }) {
  const prev = previousRun(runs, run.courseId, run.launchMs);
  const official = run.stageTimeMs !== null && prev?.stageTimeMs != null;
  const d = prev
    ? official
      ? (run.stageTimeMs as number) - (prev.stageTimeMs as number)
      : (run.driveTimeMs ?? NaN) - (prev.driveTimeMs ?? NaN)
    : null;
  return (
    <span className="flex flex-none items-baseline gap-2 text-right tabular-nums">
      {d !== null && Number.isFinite(d) && (
        <span className="text-caption">
          <Delta ms={d}>{fmtDelta(d)}</Delta>
        </span>
      )}
      <span className="w-16 text-subtitle text-foreground">
        {fmtTime(run.stageTimeMs ?? run.driveTimeMs)}
      </span>
    </span>
  );
}

/** Aktueller Stand in einem Satz, z. B. "WP 4 läuft, 1:23". */
export function LiveStage() {
  const s = useSession();
  const { data } = useStages();
  const stage = s.rally?.stages.find((x) => x.id === s.stageId);
  const course = data.courses.find((c) => c.id === s.courseId);
  const zero = s.officialStartMs ?? s.launchMs;
  if (s.phase === "on-stage" && zero !== null && s.gpsMs !== null)
    return (
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 text-body text-foreground">
        <span>
          {stage?.number} {cleanCourseName(course)} läuft
        </span>
        <span className="text-title tabular-nums">{fmtTime(Math.max(0, s.gpsMs - zero), 0)}</span>
      </p>
    );
  if (s.phase === "at-start")
    return (
      <p className="text-body text-foreground">
        Steht am Start von {stage?.number} {cleanCourseName(course)}
      </p>
    );
  if (s.lastFinish)
    return (
      <p className="flex flex-wrap items-baseline justify-between gap-x-4 text-body text-foreground">
        <span>{s.rally?.stages.find((x) => x.id === s.lastFinish?.stageId)?.number} im Ziel</span>
        <span className="text-title tabular-nums">
          {fmtTime(s.lastFinish.stageTimeMs ?? s.lastFinish.driveTimeMs)}
        </span>
      </p>
    );
  return <p className="text-body text-foreground">Unterwegs, wartet auf die nächste WP</p>;
}

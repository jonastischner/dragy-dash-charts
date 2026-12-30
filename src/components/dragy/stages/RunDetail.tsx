import { useEffect, useMemo, useState } from "react";
import { GitCompare, Trash2, Video } from "lucide-react";
import { Button, Field, Note, Select, Skeleton, TextInput } from "@/components/dragy/ui";
import { compareRuns } from "@/lib/stages/align";
import { runToGpx, runsToVbo, safeFileName, samplesToCsv, writeUbxFile } from "@/lib/stages/io";
import { savedText, savesAsText, saveFile, type SaveData } from "@/lib/stages/saveFile";
import { previousRun, type StoredRun } from "@/lib/stages/session";
import type { Course } from "@/lib/stages/types";
import {
  DistanceChart,
  indexAt,
  LegendRow,
  speedPieces,
  TrackMap,
  useCursor,
  valueAt,
} from "./charts";
import { useAction, useFullRuns, useStages } from "./context";
import {
  cleanCourseName,
  flagTexts,
  fmtClock,
  fmtDate,
  fmtDelta,
  fmtKm,
  fmtNum,
  fmtTime,
  parseTime,
  runLabel,
  runTitle,
} from "./format";
import { Confirm, Delta, Dialog, PageHead, Panel, Stat } from "./parts";
import { ExportRow, summaryText } from "./ResultsScreen";

export function RunDetail({ runId }: { runId: string }) {
  const { data, go, back, session, toast } = useStages();
  const ids = useMemo(() => [runId], [runId]);
  const { runs, loading } = useFullRuns(ids);
  const [asking, setAsking] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [move, setMove] = useState<"start" | "finish" | null>(null);
  const [busy, act] = useAction();
  const head = data.runs.find((r) => r.id === runId);
  const run = runs[0]?.id === runId ? runs[0] : null;
  if (!head)
    return (
      <>
        <PageHead title="Lauf nicht gefunden" />
        <p className="text-body text-muted-foreground">Dieser Lauf wurde gelöscht.</p>
      </>
    );

  const rally = data.rallies.find((r) => r.id === head.rallyId) ?? null;
  const course = data.courses.find((c) => c.id === head.courseId) ?? null;
  const prev = previousRun(data.runs, head.courseId, head.launchMs);
  const others = data.runs.filter(
    (r) => r.courseId === head.courseId && r.status === "complete" && r.id !== head.id,
  );
  const official = head.stageTimeMs !== null;
  const mainMs = head.stageTimeMs ?? head.driveTimeMs;
  const prevMs = official ? prev?.stageTimeMs : prev?.driveTimeMs;
  const flags = flagTexts(head);
  const title = `${runTitle(head, rally)} ${cleanCourseName(course)}`;

  const save = (name: string, make: (r: StoredRun) => SaveData) =>
    act(async () => {
      if (!run?.samples.length) throw new Error("Für diesen Lauf gibt es hier keine Messpunkte.");
      const r = await saveFile(name, make(run));
      if (r.status === "failed") toast(r.message, "bad");
      else if (r.status === "saved") toast(savedText(r));
    });
  const base = safeFileName(`${rally?.name ?? "Import"}_${title}`);

  return (
    <>
      <PageHead
        title={title}
        sub={`${rally?.name ?? "Import"}, ${fmtDate(head.launchMs)} ${fmtClock(head.launchMs)} Uhr`}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
        <div className="grid grid-cols-1 gap-4">
          <Panel>
            {mainMs === null && head.flags.includes("start-missing") ? (
              <>
                <p className="text-title text-foreground">Ohne Zeit</p>
                <p className="text-body text-muted-foreground">
                  Die WP wurde gefahren, aber am Start fehlen die GPS-Daten.
                </p>
              </>
            ) : head.status === "aborted" ? (
              <>
                <p className="text-title text-foreground">Abgebrochen</p>
                <p className="text-body text-muted-foreground">
                  Nach {fmtKm(head.distanceM)} ohne Zieldurchfahrt.
                </p>
              </>
            ) : (
              <>
                <p className="text-[48px] font-bold leading-none tabular-nums text-foreground">
                  {fmtTime(mainMs, 3)}
                </p>
                <p className="mt-2 text-body text-muted-foreground">
                  {official ? "ab Startsignal" : "ab Losrollen"}, ±
                  {fmtNum(Math.max(100, head.uncertaintyMs) / 1000, 1)} s
                </p>
                {prev && prevMs != null && mainMs !== null && (
                  <p className="text-body text-muted-foreground">
                    <Delta ms={mainMs - prevMs}>{fmtDelta(mainMs - prevMs, 2)} s</Delta> zu{" "}
                    {prev.rallyId === head.rallyId
                      ? runTitle(prev, rally)
                      : runLabel(
                          prev,
                          data.rallies.find((r) => r.id === prev.rallyId),
                        )}
                  </p>
                )}
              </>
            )}
            <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 lg:grid-cols-2">
              {official && <Stat label="Ab Losrollen" value={fmtTime(head.driveTimeMs, 3)} />}
              {official && head.officialStartMs !== null && (
                <Stat
                  label="Reaktion am Start"
                  value={`${fmtNum((head.launchMs - head.officialStartMs) / 1000, 2)} s`}
                />
              )}
              <Stat label="Schnitt" value={`${fmtNum(head.avgSpeedKmh, 1)} km/h`} />
              <Stat label="Spitze" value={`${fmtNum(head.topSpeedKmh)} km/h`} />
              {head.finishSpeedKmh !== null && (
                <Stat label="Tempo im Ziel" value={`${fmtNum(head.finishSpeedKmh)} km/h`} />
              )}
              <Stat label="Gefahren" value={fmtKm(head.distanceM)} />
            </dl>
            {(flags.length > 0 || head.recut || head.stale || head.note) && (
              <ul className="mt-4 grid gap-1 rounded-md bg-elevated px-3 py-2.5 text-caption text-foreground">
                {head.stale && (
                  <li>
                    Passt nicht mehr zur geänderten Strecke. Die Zeit stammt noch von der alten
                    Ziellinie.
                  </li>
                )}
                {head.recut && (
                  <li>
                    Neu ausgewertet am {fmtDate(head.recut.atMs)} ({head.recut.reason}). Vorher{" "}
                    {fmtTime(head.recut.prevStageTimeMs ?? head.recut.prevDriveTimeMs, 3)}.
                  </li>
                )}
                {head.note && <li>{head.note}</li>}
                {flags.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            )}
            {(["start", "finish"] as const).map(
              (w) =>
                head.flags.includes(`${w}-offset`) &&
                run?.samples.length && (
                  <Button
                    key={w}
                    variant="secondary"
                    className="mt-3 w-full"
                    loading={busy}
                    onClick={() => setMove(w)}
                  >
                    {w === "start" ? "Startlinie" : "Ziellinie"} hierhin verschieben
                  </Button>
                ),
            )}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <Button
                disabled={!others.length || head.status !== "complete"}
                onClick={() =>
                  go({
                    name: "compare",
                    courseId: head.courseId,
                    runIds: [(prev ?? others[0]).id, head.id],
                  })
                }
              >
                <GitCompare className="h-4 w-4" aria-hidden="true" />
                Vergleichen
              </Button>
              <Button variant="secondary" onClick={() => go({ name: "video", runId: head.id })}>
                <Video className="h-4 w-4" aria-hidden="true" />
                Video
              </Button>
            </div>
            {!others.length && head.status === "complete" && (
              <p className="mt-2 text-caption text-muted-foreground">
                Vergleichen geht ab dem zweiten Durchgang dieser Strecke.
              </p>
            )}
          </Panel>

          {head.status === "complete" && <OfficialTime run={head} course={course} />}

          <Panel title="Verwalten">
            {rally && rally.stages.length > 0 && (
              <Field label="Gehört zu">
                <Select
                  value={head.stageId ?? ""}
                  disabled={busy}
                  onChange={(e) => {
                    const id = e.target.value || null;
                    void act(() => session.assignRun(head.id, id));
                  }}
                >
                  <option value="">Keiner WP</option>
                  {rally.stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.number} {cleanCourseName(data.courses.find((c) => c.id === s.courseId))}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={() => setSheet(true)}>
                Exportieren
              </Button>
              <Button variant="secondary" onClick={() => setAsking(true)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                Löschen
              </Button>
            </div>
          </Panel>
        </div>

        <div className="grid grid-cols-1 gap-4">
          {!run && loading ? (
            <Skeleton className="h-80 w-full" />
          ) : run?.samples.length && course ? (
            <RunCharts run={run} course={course} />
          ) : (
            <NoSamples />
          )}
        </div>
      </div>

      {move && (
        <Confirm
          title={`${move === "start" ? "Startlinie" : "Ziellinie"} verschieben?`}
          text={`Die Linie von ${cleanCourseName(course)} kommt dorthin, wo du ${move === "start" ? "gestartet" : "durchs Ziel gefahren"} bist. Alle Läufe dieser Strecke werden neu ausgewertet.`}
          action="Verschieben"
          onClose={() => setMove(null)}
          onConfirm={() =>
            void act(async () => {
              const s = await session.moveLineTo(head.id, move);
              toast(s ? summaryText(s) : "Linie verschoben");
            })
          }
        />
      )}
      {asking && (
        <Confirm
          title="Lauf löschen?"
          text={`${title} mit ${fmtTime(mainMs)} wird entfernt und taucht auch beim Neuauswerten nicht wieder auf.`}
          action="Löschen"
          danger
          onClose={() => setAsking(false)}
          onConfirm={() =>
            void act(async () => {
              const undo = await session.deleteRun(head.id);
              back();
              toast("Lauf gelöscht", "ok", {
                label: "Rückgängig",
                run: () =>
                  void undo().then(
                    () => toast("Lauf wiederhergestellt"),
                    (e) => toast(e instanceof Error ? e.message : String(e), "bad"),
                  ),
              });
            })
          }
        />
      )}
      {sheet && (
        <Dialog title="Lauf exportieren" onClose={() => setSheet(false)}>
          <div className="grid grid-cols-1 gap-2">
            {savesAsText() && <TxtHint />}
            {course && (
              <ExportRow
                title="Für Circuit Tools"
                text="Mit Start- und Ziellinie (.vbo)"
                onClick={() => save(`${base}.vbo`, (r) => runsToVbo(course, [r], title))}
              />
            )}
            <ExportRow
              title="GPS-Spur"
              text="Auch für Insta360 und Kartenprogramme (.gpx)"
              onClick={() => save(`${base}.gpx`, (r) => runToGpx(r, title))}
            />
            <ExportRow
              title="Alle Messpunkte"
              text="Tabelle für Excel (.csv)"
              onClick={() => save(`${base}.csv`, (r) => samplesToCsv(r.samples, r.launchMs))}
            />
            <ExportRow
              title="Rohformat"
              text="Messpunkte dieses Laufs (.ubx)"
              onClick={() => save(`${base}.ubx`, (r) => writeUbxFile(r.samples))}
            />
          </div>
        </Dialog>
      )}
    </>
  );
}

/** Nur in der Vorschau auf claude.ai: Dort sind .vbo und .gpx nicht zugelassen. */
export const TxtHint = () => (
  <p className="rounded-md bg-elevated px-3 py-2.5 text-caption text-foreground">
    In dieser Vorschau werden .vbo und .gpx mit „.txt“ am Ende gespeichert. Lösche das „.txt“ im
    Dateinamen, dann öffnen sie Circuit Tools und Insta360. In der App ist das nicht nötig.
  </p>
);

/** Zeit ist da, die Messpunkte noch nicht (iPhone im Hintergrund oder anderes Gerät). */
export function NoSamples() {
  return (
    <Panel>
      <div className="grid grid-cols-1 gap-3" aria-busy="true">
        <Skeleton className="h-40 w-full" />
        <p className="text-body text-muted-foreground">
          Die Messpunkte dieses Laufs sind noch nicht auf diesem Gerät. Diagramm und Karte
          erscheinen, sobald sie übertragen sind.
        </p>
      </div>
    </Panel>
  );
}

function RunCharts({ run, course }: { run: StoredRun; course: Course }) {
  const [cursor, setCursor] = useCursor();
  // Gleiche Streckenachse wie im Vergleich.
  const a = useMemo(() => compareRuns(course, [run]).runs[0], [course, run]);
  const series = useMemo(
    () => (a ? [{ id: run.id, label: "Tempo", slot: 0, y: a.speedKmh }] : []),
    [a, run.id],
  );
  const pieces = useMemo(() => (a ? speedPieces(a.speedKmh) : []), [a]);
  const gates = useMemo(() => gatesOf(course), [course]);
  if (!a) return null;
  const i = cursor === null ? -1 : indexAt(a.distM, cursor);
  return (
    <>
      <Panel>
        <DistanceChart
          title="Tempo"
          unit="km/h"
          x={a.distM}
          series={series}
          cursor={cursor}
          onCursor={setCursor}
          height={230}
        />
        <p className="mt-1 text-caption tabular-nums text-muted-foreground">
          {cursor === null
            ? "Über das Diagramm wischen zeigt die Stelle auf der Karte."
            : `km ${fmtNum(cursor / 1000, 2)}, ${fmtTime(valueAt(a.distM, a.elapsedMs, cursor))} nach dem ${run.officialStartMs !== null ? "Startsignal" : "Losrollen"}`}
        </p>
      </Panel>
      <Panel title="Strecke">
        <TrackMap
          label={`Streckenverlauf ${cleanCourseName(course)}`}
          line={a}
          pieces={pieces}
          gates={gates}
          height={320}
          onPick={(k) => setCursor(a.distM[k])}
          dots={
            i >= 0
              ? [{ id: "car", lat: a.lat[i], lon: a.lon[i], color: "var(--foreground)" }]
              : undefined
          }
        />
        <LegendRow>
          <span className="flex items-center gap-2">
            langsam
            <span
              aria-hidden="true"
              className="h-2 w-24 rounded-full"
              style={{
                background:
                  "linear-gradient(90deg, color-mix(in oklab, var(--chart-1) 20%, var(--neutral-200)), var(--chart-1))",
              }}
            />
            schnell
          </span>
        </LegendRow>
      </Panel>
    </>
  );
}

/** Beschriftete Linien für die Karte; liegen beide nah beieinander, nur einmal beschriften. */
export function gatesOf(c: Course) {
  const near =
    Math.abs(c.start.lat - c.finish.lat) < 0.0015 && Math.abs(c.start.lon - c.finish.lon) < 0.002;
  return near
    ? [{ lat: c.start.lat, lon: c.start.lon, label: "Start und Ziel" }]
    : [
        { lat: c.start.lat, lon: c.start.lon, label: "Start" },
        { lat: c.finish.lat, lon: c.finish.lon, label: "Ziel" },
      ];
}

/** Zeit aus der Ergebnisliste eintragen und auf Wunsch die Ziellinie danach ausrichten. */
function OfficialTime({ run, course }: { run: StoredRun; course: Course | null }) {
  const { session, data, toast } = useStages();
  const [text, setText] = useState("");
  const [busy, act] = useAction();
  const [plan, setPlan] = useState<{
    course: Course;
    shiftM: number;
    usedRuns: number;
  } | null>(null);
  useEffect(() => {
    setText(run.officialResultMs ? fmtTime(run.officialResultMs, 2) : "");
  }, [run.id, run.officialResultMs]);
  const ms = parseTime(text);
  const bad = text.trim() !== "" && ms === null;
  const dirty = !bad && (ms ?? null) !== (run.officialResultMs ?? null);
  const gpsMs = run.stageTimeMs ?? run.driveTimeMs;
  const diff = run.officialResultMs && gpsMs !== null ? gpsMs - run.officialResultMs : null;
  const entered = data.runs.filter((r) => r.courseId === run.courseId && r.officialResultMs).length;

  return (
    <Panel title="Offizielle Zeit">
      <form
        className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty) void act(() => session.setOfficialResult(run.id, ms));
        }}
      >
        <Field label="Aus der Ergebnisliste">
          <TextInput
            placeholder="3:52,4"
            value={text}
            aria-invalid={bad}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={!dirty} loading={busy}>
          Speichern
        </Button>
      </form>
      {bad && <p className="mt-1 text-caption text-destructive">Bitte wie 3:52,4 eingeben</p>}
      {diff !== null && (
        <>
          <p className="mt-3 text-body text-foreground">
            Die GPS-Zeit weicht um <b className="tabular-nums">{fmtDelta(diff, 2)} s</b> ab.
          </p>
          {run.stageTimeMs === null && (
            <p className="mt-1 text-caption text-muted-foreground">
              Die offizielle Zeit enthält meist auch deine Reaktion am Start, die GPS-Zeit beginnt
              erst mit dem Losrollen.
            </p>
          )}
          {Math.abs(diff) > 5000 ? (
            <p className="mt-1 text-caption text-muted-foreground">
              Das ist mehr, als eine verschobene Ziellinie erklärt. Enthält die Zeit eine Strafe?
            </p>
          ) : (
            <Button
              variant="secondary"
              className="mt-3 w-full"
              loading={busy}
              onClick={() =>
                act(async () => {
                  const p = await session.previewCalibration(run.courseId);
                  if (!p)
                    throw new Error("Aus diesen Zeiten lässt sich keine Ziellinie bestimmen.");
                  if (Math.abs(p.shiftM) < 0.5)
                    toast("Die Ziellinie passt schon auf den halben Meter.");
                  else setPlan(p);
                })
              }
            >
              Ziellinie danach ausrichten
            </Button>
          )}
        </>
      )}
      {plan && (
        <Confirm
          title="Ziellinie verschieben?"
          text={
            <>
              <p>
                Die Ziellinie von {cleanCourseName(course)} wandert um{" "}
                {fmtNum(Math.abs(plan.shiftM), 1)} m {plan.shiftM > 0 ? "nach hinten" : "nach vorn"}
                . Grundlage{" "}
                {plan.usedRuns === 1
                  ? "ist eine offizielle Zeit"
                  : `sind ${plan.usedRuns} offizielle Zeiten`}
                .
              </p>
              <p className="mt-2 text-caption text-muted-foreground">
                Alle Läufe dieser Strecke werden neu ausgewertet, auch aus früheren Jahren.
                {entered < 2 && " Mit zwei oder mehr offiziellen Zeiten wird es genauer."}
              </p>
            </>
          }
          action="Verschieben"
          onClose={() => setPlan(null)}
          onConfirm={() =>
            void act(async () => toast(summaryText(await session.applyCalibration(plan.course))))
          }
        />
      )}
    </Panel>
  );
}

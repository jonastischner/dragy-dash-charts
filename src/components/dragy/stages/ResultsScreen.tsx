import { Fragment, useMemo, useState } from "react";
import { ChevronRight, Download, Flag, RefreshCw } from "lucide-react";
import { Button, EmptyState, Select, Skeleton } from "@/components/dragy/ui";
import { rallyToVboFiles, runsToCsv, safeFileName, writeGpx } from "@/lib/stages/io";
import { isSim, type RecutSummary, type StoredRally, type StoredRun } from "@/lib/stages/session";
import { savedText, savesAsText, saveFile } from "@/lib/stages/saveFile";
import type { RallyStage } from "@/lib/stages/types";
import { useAction, useStages } from "./context";
import {
  cleanCourseName,
  flagTexts,
  fmtDelta,
  fmtNum,
  fmtRange,
  fmtTime,
  localIso,
  runTitle,
  seriousNote,
  unrecorded,
} from "./format";
import { Dialog, FilePick, Panel, SimBadge } from "./parts";
import { TxtHint } from "./RunDetail";
import { MissingRow, RowTime } from "./TodayScreen";

export function summaryText(s: RecutSummary): string {
  const p: string[] = [];
  if (s.added) p.push(`${s.added} neu gefunden`);
  if (s.changed) p.push(`${s.changed} mit geänderter Zeit`);
  if (s.removed) p.push(`${s.removed} entfallen`);
  if (s.stale) p.push(`${s.stale} passen nicht mehr zur Strecke`);
  return p.length ? `Neu ausgewertet: ${p.join(", ")}` : "Neu ausgewertet, alle Zeiten unverändert";
}

const NONE = "ohne";

export function ResultsScreen({ rallyId }: { rallyId?: string }) {
  const { data, go, session, store, toast } = useStages();
  const [busy, act] = useAction();
  const [sheet, setSheet] = useState(false);
  const loose = data.runs.filter((r) => !data.rallies.some((x) => x.id === r.rallyId));
  const withRuns = data.rallies.filter((r) => data.runs.some((x) => x.rallyId === r.id));
  const active =
    rallyId ?? (withRuns.find((r) => !isSim(r)) ?? withRuns[0])?.id ?? (loose.length ? NONE : null);
  const rally = data.rallies.find((r) => r.id === active) ?? null;
  const runs = useMemo(
    () =>
      active === NONE
        ? data.runs.filter((r) => !data.rallies.some((x) => x.id === r.rallyId))
        : data.runs.filter((r) => r.rallyId === active),
    [data.runs, data.rallies, active],
  );

  if (data.loading) return <Skeleton className="h-64 w-full" />;
  if (!active)
    return (
      <div className="grid grid-cols-1 gap-4">
        <EmptyState
          icon={<Flag />}
          title="Noch keine Zeiten"
          description="Nach der ersten WP stehen hier alle Zeiten. Zum Kennenlernen gibt es eine simulierte Rallye."
          actionLabel="Testrallye ansehen"
          onAction={() => go({ name: "test" })}
        />
        <RestoreBackup />
      </div>
    );

  const save = async (name: string, content: string | Uint8Array) => {
    const r = await saveFile(name, content);
    if (r.status === "failed") toast(r.message, "bad");
    else if (r.status === "saved") toast(savedText(r));
  };
  const full = async () => {
    const list = (await store.getRuns(runs.map((r) => r.id))) as StoredRun[];
    const ok = list.filter((r) => r.samples.length);
    if (!ok.length) throw new Error("Die Messpunkte sind auf diesem Gerät noch nicht geladen.");
    return ok;
  };
  const base = safeFileName(rally?.name ?? "Importe");
  const names = Object.fromEntries(
    runs.map((r) => {
      const c = data.courses.find((x) => x.id === r.courseId);
      return [r.id, `${runTitle(r, rally)} ${cleanCourseName(c)}`];
    }),
  );
  const race = runs.filter((r) => r.kind === "race");
  const missing = rally ? unrecorded(rally, runs) : [];
  const passes = runs.filter((r) => r.kind === "recce");

  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label="Rallye"
          value={active}
          onChange={(e) => go({ name: "results", rallyId: e.target.value })}
          className="min-w-0 flex-1 basis-64 font-semibold"
        >
          {data.rallies.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
          {loose.length > 0 && <option value={NONE}>Importe ohne Rallye</option>}
        </Select>
        <Button variant="secondary" onClick={() => setSheet(true)} disabled={!runs.length}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Exportieren
        </Button>
        {rally && (
          <Button
            variant="secondary"
            loading={busy}
            onClick={() => act(async () => toast(summaryText(await session.recutRally(rally.id))))}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Neu auswerten
          </Button>
        )}
      </div>
      {rally && (
        <p className="-mt-2 flex items-center gap-2 text-caption text-muted-foreground">
          {fmtRange(rally)} {isSim(rally) && <SimBadge />}
        </p>
      )}

      {race.length === 0 ? (
        <EmptyState
          title="Für diese Rallye gibt es noch keine Zeiten"
          description="WPs werden am Rallyetag automatisch gestoppt. Fehlt eine, hilft „Neu auswerten“ mit der Tagesaufzeichnung."
        />
      ) : (
        <Panel>
          <RunTable runs={race} missing={missing} rally={rally} />
        </Panel>
      )}
      {passes.length > 0 && (
        <details className="rounded-lg border border-border bg-card">
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-body text-foreground">
            {passes.length} Durchfahrten ohne Wertung
          </summary>
          <div className="px-4 pb-2">
            <RunTable runs={passes} />
          </div>
        </details>
      )}

      <RestoreBackup />

      {sheet && (
        <Dialog title="Exportieren" onClose={() => setSheet(false)}>
          <div className="grid grid-cols-1 gap-2">
            {savesAsText() && <TxtHint />}
            <ExportRow
              title="Ergebnisliste"
              text="Tabelle für Excel (.csv)"
              onClick={() =>
                act(async () => save(`${base}_Ergebnisse.csv`, runsToCsv(runs, names)))
              }
            />
            <ExportRow
              title="Alle Läufe für Circuit Tools"
              text="Je Strecke eine .vbo-Datei"
              onClick={() =>
                act(async () => {
                  const files = rallyToVboFiles(
                    rally?.name ?? "Import",
                    data.courses,
                    await full(),
                  );
                  for (const f of files) await save(f.fileName, f.text);
                })
              }
            />
            <ExportRow
              title="GPS-Spuren"
              text="Alle Läufe in einer .gpx-Datei"
              onClick={() =>
                act(async () =>
                  save(
                    `${base}.gpx`,
                    writeGpx(
                      rally?.name ?? "Import",
                      (await full()).map((r) => ({ name: names[r.id], samples: r.samples })),
                    ),
                  ),
                )
              }
            />
            {rally && (
              <ExportRow
                title="Rohdaten der Dragy"
                text="Ganze Tagesaufzeichnung (.ubx)"
                onClick={() =>
                  act(async () => {
                    const raw = await session.rallyRaw(rally.id);
                    if (!raw.length)
                      throw new Error("Auf diesem Gerät liegen keine Rohdaten dieser Rallye.");
                    await save(`${base}.ubx`, raw);
                  })
                }
              />
            )}
            <ExportRow
              title="Sicherung von allem"
              text="Alle Rallyes, Strecken und Läufe (.json)"
              onClick={() =>
                act(async () => save(`WP-Sicherung_${localIso()}.json`, await store.exportBackup()))
              }
            />
          </div>
        </Dialog>
      )}
    </div>
  );
}

function RestoreBackup() {
  const { store, toast } = useStages();
  const [busy, act] = useAction();
  return (
    <FilePick
      accept="application/json,.json"
      busy={busy}
      className="justify-self-start"
      onFile={(f) =>
        act(async () => {
          const r = await store.importBackup(await f.text());
          toast(
            r.added.runs || r.added.rallies
              ? `${r.added.rallies} Rallyes und ${r.added.runs} Läufe eingespielt`
              : "Alles aus der Sicherung war schon da",
          );
        })
      }
    >
      Sicherung einspielen
    </FilePick>
  );
}

export function ExportRow({
  title,
  text,
  onClick,
}: {
  title: string;
  text: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-14 w-full items-center gap-3 rounded-md border border-border px-3 py-2 text-left hover:border-ring"
    >
      <Download className="h-5 w-5 flex-none text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0">
        <span className="block text-body text-foreground">{title}</span>
        <span className="block text-caption text-muted-foreground">{text}</span>
      </span>
    </button>
  );
}

function RunTable({
  runs,
  missing = [],
  rally: own = null,
}: {
  runs: StoredRun[];
  /** WPs ohne Lauf; sie stehen an ihrer Stelle im Ablauf. */
  missing?: RallyStage[];
  rally?: StoredRally | null;
}) {
  const { data, go } = useStages();
  const place = (id: string | null) => own?.stages.findIndex((x) => x.id === id) ?? -1;
  const open = [...missing];
  return (
    <ul className="-mx-2 divide-y divide-border">
      {runs.map((r) => {
        const rally = data.rallies.find((x) => x.id === r.rallyId);
        const course = data.courses.find((c) => c.id === r.courseId);
        const notes = [
          ...(r.stale ? ["Passt nicht mehr zur Strecke"] : []),
          ...(r.note ? [r.note] : []),
          ...(r.recut ? ["Neu ausgewertet"] : []),
          ...(r.officialResultMs
            ? [
                `Offiziell ${fmtTime(r.officialResultMs)} (${fmtDelta((r.stageTimeMs ?? r.driveTimeMs ?? NaN) - r.officialResultMs, 2)} s)`,
              ]
            : []),
          ...flagTexts(r).slice(0, 2),
        ];
        const before = open.splice(0, open.filter((m) => place(m.id) < place(r.stageId)).length);
        const row = (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => go({ name: "run", runId: r.id })}
              className="flex min-h-14 w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-accent"
            >
              <span className="min-w-0 flex-1">
                <span className="flex gap-2 text-body text-foreground">
                  <b className="flex-none font-semibold">{runTitle(r, rally)}</b>
                  <span className="min-w-0">{cleanCourseName(course)}</span>
                </span>
                <span className="block text-caption text-muted-foreground">
                  {r.flags.includes("start-missing")
                    ? "Ohne Zeit"
                    : r.status === "aborted"
                      ? "Abgebrochen"
                      : `Schnitt ${fmtNum(r.avgSpeedKmh)}, Spitze ${fmtNum(r.topSpeedKmh)} km/h`}
                </span>
                {notes.map((n) => (
                  <span
                    key={n}
                    className={`block text-caption ${n === seriousNote(r) ? "text-warning" : "text-muted-foreground"}`}
                  >
                    {n}
                  </span>
                ))}
              </span>
              {r.driveTimeMs !== null && <RowTime run={r} runs={data.runs} />}
              <ChevronRight
                className="h-4 w-4 flex-none text-muted-foreground"
                aria-hidden="true"
              />
            </button>
          </li>
        );
        return own && before.length ? (
          <Fragment key={r.id}>
            {before.map((m) => (
              <li key={m.id} className="px-2">
                <MissingRow rally={own} stage={m} />
              </li>
            ))}
            {row}
          </Fragment>
        ) : (
          row
        );
      })}
    </ul>
  );
}

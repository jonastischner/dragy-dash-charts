import { useMemo, useRef, useState } from "react";
import { Check, GitCompare, Upload, ZoomOut } from "lucide-react";
import { Button, EmptyState, Field, Select, Skeleton } from "@/components/dragy/ui";
import { compareRuns } from "@/lib/stages/align";
import { compareToCsv, importStageFile, safeFileName, sectionsToCsv } from "@/lib/stages/io";
import { saveFile } from "@/lib/stages/saveFile";
import { isSim, type StoredRun } from "@/lib/stages/session";
import type { Course } from "@/lib/stages/types";
import {
  deltaPieces,
  DistanceChart,
  indexAt,
  LegendRow,
  RUN_STYLE,
  RunKey,
  Swatch,
  TrackMap,
  useCursor,
} from "./charts";
import { useAction, useFullRuns, useStages } from "./context";
import { cleanCourseName, fmtDate, fmtDelta, fmtNum, fmtTime, runLabel } from "./format";
import { Delta, Dialog, FilePick, Panel, Segmented, Stat } from "./parts";
import { gatesOf, NoSamples } from "./RunDetail";

const MAX = 4;

export function CompareScreen({ courseId, runIds }: { courseId?: string; runIds?: string[] }) {
  const { data, go } = useStages();
  const [adding, setAdding] = useState(false);
  const complete = useMemo(
    () => data.runs.filter((r) => r.status === "complete" && r.driveTimeMs !== null),
    [data.runs],
  );
  const courses = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of complete) n.set(r.courseId, (n.get(r.courseId) ?? 0) + 1);
    return data.courses
      .filter((c) => n.has(c.id))
      .map((c) => ({ course: c, n: n.get(c.id) as number }))
      .sort((a, b) => Number(isSim(a.course)) - Number(isSim(b.course)) || b.n - a.n);
  }, [complete, data.courses]);
  const active = courses.find((c) => c.course.id === courseId)?.course ?? courses[0]?.course;
  const list = useMemo(
    () => (active ? complete.filter((r) => r.courseId === active.id) : []),
    [complete, active],
  );
  // Vorgabe: die beiden jüngsten gewerteten Durchgänge.
  const picked = useMemo(() => {
    const want = (runIds ?? []).filter((id) => list.some((r) => r.id === id));
    if (want.length || runIds) return want;
    return list
      .filter((r) => r.kind === "race")
      .slice(-2)
      .map((r) => r.id);
  }, [runIds, list]);

  if (data.loading) return <Skeleton className="h-64 w-full" />;
  if (!active)
    return (
      <EmptyState
        icon={<GitCompare />}
        title="Noch nichts zu vergleichen"
        description="Sobald eine Strecke zweimal gefahren ist, etwa als WP 1 und WP 4, zeigt der Vergleich, wo die Zeit liegt."
        actionLabel="Testrallye ansehen"
        onAction={() => go({ name: "test" })}
      />
    );

  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id].slice(-MAX);
    go({ name: "compare", courseId: active.id, runIds: next });
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_minmax(0,1fr)] lg:items-start">
      <Panel>
        <Field label="Strecke">
          <Select
            value={active.id}
            onChange={(e) => go({ name: "compare", courseId: e.target.value })}
            className="font-semibold"
          >
            {courses.map(({ course, n }) => (
              <option key={course.id} value={course.id}>
                {course.name} ({n})
              </option>
            ))}
          </Select>
        </Field>
        <p className="mb-1 mt-3 text-caption text-muted-foreground">Bis zu vier Läufe antippen</p>
        <ul className="-mx-2 grid sm:grid-cols-2 lg:grid-cols-1">
          {list.map((r) => {
            const slot = picked.indexOf(r.id);
            const rally = data.rallies.find((x) => x.id === r.rallyId);
            return (
              <li key={r.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={slot >= 0}
                  onClick={() => toggle(r.id)}
                  className="flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent"
                >
                  <span
                    aria-hidden="true"
                    className={`grid h-5 w-5 flex-none place-items-center rounded-xs border ${slot >= 0 ? "border-primary bg-primary text-primary-foreground" : "border-input"}`}
                  >
                    {slot >= 0 && <Check className="h-4 w-4" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-body text-foreground">
                      <span className="truncate">{runLabel(r, rally)}</span>
                      {slot >= 0 && <RunKey slot={slot} />}
                    </span>
                    <span className="block truncate text-caption text-muted-foreground">
                      {fmtDate(r.launchMs)}
                      {r.kind === "recce" ? ", Durchfahrt" : ""}
                      {r.note ? `, ${r.note}` : ""}
                    </span>
                  </span>
                  <span className="text-body tabular-nums text-foreground">
                    {fmtTime(r.stageTimeMs ?? r.driveTimeMs)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <Button variant="secondary" className="mt-3 w-full" onClick={() => setAdding(true)}>
          <Upload className="h-4 w-4" aria-hidden="true" />
          Lauf aus Datei
        </Button>
      </Panel>

      <div className="grid min-w-0 grid-cols-1 gap-4">
        {picked.length < 2 ? (
          <EmptyState
            title={picked.length ? "Noch einen Lauf antippen" : "Zwei Läufe antippen"}
            description="Der erste ist die Basis, die anderen werden dagegen gemessen."
          />
        ) : (
          <Comparison key={active.id} course={active} ids={picked} />
        )}
      </div>
      {adding && <ImportRuns course={active} onClose={() => setAdding(false)} />}
    </div>
  );
}

function Comparison({ course, ids }: { course: Course; ids: string[] }) {
  const { data, toast } = useStages();
  const { runs, loading } = useFullRuns(ids);
  const [cursor, setCursor] = useCursor();
  const [zoom, setZoom] = useState<number | null>(null);
  const charts = useRef<HTMLDivElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [, act] = useAction();

  const usable = useMemo(() => runs.filter((r) => r.samples.length > 20), [runs]);
  // Platz (Farbe) folgt der Auswahl, nicht der Rangfolge.
  const slotOf = (id: string) => Math.max(0, ids.indexOf(id));
  const base = usable[0];
  const cmp = useMemo(
    () => (usable.length > 1 ? compareRuns(course, usable, { baseRunId: usable[0].id }) : null),
    [course, usable],
  );
  const names = useMemo(
    () =>
      Object.fromEntries(
        usable.map((r) => [
          r.id,
          runLabel(
            r,
            data.rallies.find((x) => x.id === r.rallyId),
          ),
        ]),
      ),
    [usable, data.rallies],
  );
  const others = usable.slice(1);
  const focus = others.find((r) => r.id === focusId) ?? others[0];
  const x = cmp?.runs[0]?.distM ?? [];
  const delta = useMemo(
    () =>
      cmp
        ? usable.slice(1).map((r) => ({
            id: r.id,
            label: names[r.id],
            slot: slotOf(r.id),
            y: cmp.deltaMs[r.id].map((v) => v / 1000),
          }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cmp, names],
  );
  const speed = useMemo(
    () =>
      cmp
        ? cmp.runs.map((a) => ({
            id: a.runId,
            label: names[a.runId],
            slot: slotOf(a.runId),
            y: a.speedKmh,
          }))
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cmp, names],
  );
  const pieces = useMemo(
    () => (cmp && focus ? deltaPieces(cmp.runs[0].distM, cmp.deltaMs[focus.id]) : []),
    [cmp, focus],
  );
  const gates = useMemo(() => gatesOf(course), [course]);

  if (loading && !usable.length) return <Skeleton className="h-96 w-full" />;
  if (!cmp || !focus || !base || !cmp.runs.length) return <NoSamples />;

  const section = zoom === null ? null : cmp.sections[zoom];
  const range: [number, number] | null = section ? [section.fromM, section.toM] : null;
  const baseLine = cmp.runs.find((a) => a.runId === base.id) ?? cmp.runs[0];
  const i = cursor === null ? -1 : indexAt(x, cursor);
  const official = usable.every((r) => r.officialStartMs !== null);
  const timeOf = (r: StoredRun) => (official ? r.stageTimeMs : r.driveTimeMs);
  const total = (timeOf(focus) ?? NaN) - (timeOf(base) ?? NaN);
  const bestReal = Math.min(...usable.map((r) => timeOf(r) ?? Infinity));
  const rows = cmp.sections
    .map((s) => ({ s, d: s.timeMs[focus.id] - s.timeMs[base.id] }))
    .sort((a, b) => (Number.isFinite(b.d) ? b.d : -1e9) - (Number.isFinite(a.d) ? a.d : -1e9));
  const biggest = Math.max(1, ...rows.map((r) => (Number.isFinite(r.d) ? Math.abs(r.d) : 0)));

  const exportCsv = () =>
    act(async () => {
      const name = safeFileName(`Vergleich_${cleanCourseName(course)}`);
      for (const [n, t] of [
        [`${name}_Abschnitte.csv`, sectionsToCsv(cmp, names)],
        [`${name}_Verlauf.csv`, compareToCsv(cmp, names)],
      ]) {
        const r = await saveFile(n, t);
        if (r.status === "failed") return toast(r.message, "bad");
        if (r.status === "cancelled") return;
      }
      toast("Vergleich gespeichert");
    });

  return (
    <>
      <Panel>
        <p className="text-subtitle text-foreground" data-testid="compare-headline">
          {names[focus.id]} ist{" "}
          <Delta ms={total}>
            {fmtNum(Math.abs(total) / 1000, 2)} s {total < 0 ? "schneller" : "langsamer"}
          </Delta>{" "}
          als {names[base.id]}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {usable.map((r) => (
            <Stat
              key={r.id}
              label={names[r.id]}
              note={r.note}
              value={
                <span className="inline-flex items-center gap-2">
                  {fmtTime(timeOf(r))} <RunKey slot={slotOf(r.id)} />
                </span>
              }
            />
          ))}
          {cmp.theoreticalBestMs !== null && (
            <Stat
              label="Beste Abschnitte zusammen"
              value={fmtTime(cmp.theoreticalBestMs)}
              note={`${fmtDelta(cmp.theoreticalBestMs - bestReal, 2)} s zum schnellsten Lauf`}
            />
          )}
        </dl>
        <p className="mt-3 text-caption text-muted-foreground">
          {official ? "Alle Zeiten ab Startsignal." : "Alle Zeiten ab Losrollen."}
        </p>
        {others.length > 1 && (
          <div className="mt-3">
            <p className="mb-1 text-caption text-muted-foreground">Karte und Abschnitte zeigen</p>
            <Segmented
              label="Lauf für Karte und Abschnitte"
              value={focus.id}
              onChange={setFocusId}
              options={others.map((r) => ({ value: r.id, label: names[r.id] }))}
            />
          </div>
        )}
      </Panel>

      <div
        ref={charts}
        className="grid scroll-mt-24 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] xl:items-start"
      >
        <Panel
          title={section ? section.label : "Ganze Strecke"}
          actions={
            section && (
              <Button variant="secondary" onClick={() => setZoom(null)}>
                <ZoomOut className="h-4 w-4" aria-hidden="true" />
                Ganze Strecke
              </Button>
            )
          }
        >
          <DistanceChart
            title={`Abstand zu ${names[base.id]}`}
            unit="s, unten schneller"
            x={x}
            series={delta}
            range={range}
            cursor={cursor}
            onCursor={setCursor}
            signed
            height={190}
          />
          <div className="h-4" />
          <DistanceChart
            title="Tempo"
            unit="km/h"
            x={x}
            series={speed}
            range={range}
            cursor={cursor}
            onCursor={setCursor}
            height={190}
          />
        </Panel>
        <Panel title={`Wo ${names[focus.id]} Zeit gewinnt`}>
          <TrackMap
            label="Streckenverlauf, gefärbt nach Zeitgewinn und Zeitverlust"
            line={baseLine}
            pieces={pieces}
            gates={gates}
            focus={range ? [indexAt(x, range[0]), indexAt(x, range[1])] : null}
            height={300}
            onPick={(k) => setCursor(x[k])}
            dots={
              i >= 0
                ? cmp.runs.map((a) => ({
                    id: a.runId,
                    lat: a.lat[i],
                    lon: a.lon[i],
                    color: RUN_STYLE[slotOf(a.runId) % 4].color,
                  }))
                : undefined
            }
          />
          <LegendRow>
            <span>
              <Swatch color="var(--success)" h={4} />
              gewinnt
            </span>
            <span>
              <Swatch color="color-mix(in oklab, var(--muted-foreground) 45%, transparent)" h={3} />
              gleich
            </span>
            <span>
              <Swatch color="var(--destructive)" h={9} />
              verliert (dicker)
            </span>
          </LegendRow>
        </Panel>
      </div>

      <Panel
        title="Wo liegt die Zeit?"
        actions={
          <Button variant="ghost" className="-my-2 -mr-2" onClick={exportCsv}>
            Tabelle sichern
          </Button>
        }
      >
        <p className="mb-2 text-caption text-muted-foreground">
          Größter Verlust von {names[focus.id]} zuerst. Antippen zeigt den Abschnitt oben groß.
        </p>
        <ul className="-mx-2 divide-y divide-border">
          {rows.map(({ s, d }) => (
            <li key={s.index}>
              <button
                type="button"
                aria-pressed={zoom === s.index}
                onClick={() => {
                  setZoom(zoom === s.index ? null : s.index);
                  // Die Liste steht unter den Diagrammen: sonst bliebe die Wirkung am Handy unsichtbar.
                  if (zoom !== s.index) charts.current?.scrollIntoView({ block: "start" });
                }}
                className={`grid min-h-14 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-md px-2 py-2 text-left hover:bg-accent sm:grid-cols-[130px_minmax(0,1fr)_auto_80px] ${zoom === s.index ? "bg-primary/10" : ""}`}
              >
                <span className="text-body tabular-nums text-foreground">{s.label}</span>
                <span className="col-start-1 text-caption tabular-nums text-muted-foreground sm:col-start-3 sm:row-start-1">
                  langsamste Stelle {fmtNum(s.minSpeedKmh[focus.id])} statt{" "}
                  {fmtNum(s.minSpeedKmh[base.id])} km/h
                </span>
                <span
                  aria-hidden="true"
                  className="relative col-span-2 col-start-1 hidden h-2 sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:block"
                >
                  <span className="absolute inset-y-0 left-1/2 w-px bg-input" />
                  {Number.isFinite(d) && (
                    <span
                      className={`absolute inset-y-0 rounded-xs ${d < 0 ? "bg-success" : "bg-destructive"}`}
                      style={{
                        width: `${(Math.abs(d) / biggest) * 49}%`,
                        ...(d < 0 ? { right: "50%" } : { left: "50%" }),
                      }}
                    />
                  )}
                </span>
                <span className="col-start-2 row-span-2 row-start-1 text-right text-subtitle sm:col-start-4 sm:row-span-1">
                  <Delta ms={d}>{fmtDelta(d, 2)}</Delta>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}

function ImportRuns({ course, onClose }: { course: Course; onClose: () => void }) {
  const { data, session, toast } = useStages();
  const [rallyId, setRallyId] = useState("");
  const [busy, act] = useAction();
  const [error, setError] = useState<string | null>(null);
  const pick = (file: File) =>
    act(async () => {
      setError(null);
      try {
        const f = await importStageFile(file);
        if (f.kind !== "samples")
          throw new Error("Diese Datei enthält keine gefahrene Spur mit Zeiten.");
        const runs = await session.importRuns(
          course,
          f.samples,
          f.format === "ubx" ? "dragy" : f.format,
          file.name.replace(/\.\w+$/, ""),
          data.rallies.find((r) => r.id === rallyId) ?? null,
        );
        if (!runs.length)
          throw new Error(
            `In der Datei führt kein Lauf von Start bis Ziel über ${cleanCourseName(course)}. Der Start muss mit in der Aufzeichnung sein.`,
          );
        toast(runs.length === 1 ? "1 Lauf übernommen" : `${runs.length} Läufe übernommen`);
        onClose();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    });
  return (
    <Dialog title="Lauf aus Datei" onClose={onClose}>
      <div className="grid grid-cols-1 gap-4">
        <p className="text-body text-foreground">
          Für {cleanCourseName(course)}. Passt für VBOX- und dragy-Lap-Dateien (.vbo), GPS-Spuren
          (.gpx) und Dragy-Rohdaten (.ubx). Start und Ziel findet die App selbst.
        </p>
        <Field label="Gehört zu">
          <Select value={rallyId} onChange={(e) => setRallyId(e.target.value)}>
            <option value="">Keiner Rallye</option>
            {data.rallies.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
        {error && <p className="text-body text-destructive">{error}</p>}
        <FilePick
          accept=".vbo,.gpx,.ubx,.data,application/gpx+xml,text/plain,application/octet-stream"
          onFile={pick}
          busy={busy}
          variant="primary"
        >
          Datei wählen
        </FilePick>
      </div>
    </Dialog>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Button, Note, Skeleton } from "@/components/dragy/ui";
import { referenceFromSamples } from "@/lib/stages/align";
import { haversineM, lowerBound } from "@/lib/stages/geo";
import { suggestStages, type StageSuggestion } from "@/lib/stages/suggest";
import type { Course, GpsSample } from "@/lib/stages/types";
import { TrackMap } from "./charts";
import { useStages } from "./context";
import { foundFromTrack, makeGate, uid, type FoundStage } from "./draft";
import { fmtClock, fmtKm, fmtNum, fmtTime } from "./format";
import { Dialog, Segmented } from "./parts";

/** Start und Ziel nachträglich auf der gefahrenen Spur wählen. */
export function TrackPicker({
  rallyId,
  given,
  replaces = null,
  onAdd,
  onClose,
}: {
  rallyId: string | null;
  /** Spur aus einer Datei statt aus der eigenen Aufzeichnung. */
  given?: GpsSample[];
  /** Name der vorhandenen Strecke, deren Linien neu gesetzt werden. */
  replaces?: string | null;
  onAdd: (f: FoundStage) => void;
  onClose: () => void;
}) {
  const { session } = useStages();
  const [samples, setSamples] = useState<GpsSample[] | null>(given ?? null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [mode, setMode] = useState<"start" | "finish">("start");
  const [added, setAdded] = useState<number[]>([]);

  useEffect(() => {
    if (given || !rallyId) return;
    let alive = true;
    session
      .rallySamples(rallyId)
      .then((s) => alive && setSamples(s))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [given, rallyId, session]);

  const hints = useMemo(() => (samples ? suggestStages(samples) : []), [samples]);
  // Fünf Punkte je Sekunde reichen zum Antippen; der Rest bliebe unsichtbar.
  const thin = useMemo(() => {
    const out: GpsSample[] = [];
    for (const p of samples ?? [])
      if (!out.length || p.tMs - out[out.length - 1].tMs >= 200) out.push(p);
    return out;
  }, [samples]);
  const idx = (t: number) =>
    Math.min(
      thin.length - 1,
      lowerBound(thin.length, (i) => thin[i].tMs, t),
    );
  useEffect(() => {
    if (sel || !thin.length) return;
    if (hints.length) setSel([idx(hints[0].startMs), idx(hints[0].finishMs)]);
    else setSel([Math.floor(thin.length * 0.3), Math.floor(thin.length * 0.6)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thin, hints]);

  const line = useMemo(
    () => ({ lat: thin.map((p) => p.lat), lon: thin.map((p) => p.lon) }),
    [thin],
  );
  const lengthM = useMemo(() => {
    if (!sel) return 0;
    let d = 0;
    for (let i = sel[0] + 1; i <= sel[1]; i++) d += haversineM(thin[i - 1], thin[i]);
    return d;
  }, [sel, thin]);

  if (error || (samples && samples.length < 100))
    return (
      <Dialog title="Aus der Aufzeichnung" onClose={onClose}>
        <Note>
          {error ??
            "Zu dieser Rallye gibt es noch keine Aufzeichnung. Starte den Rallyetag und fahre los, danach kannst du Start und Ziel hier wählen."}
        </Note>
      </Dialog>
    );
  if (!samples || !sel)
    return (
      <Dialog title="Aus der Aufzeichnung" onClose={onClose} wide>
        <Skeleton className="h-64 w-full" />
        <p className="mt-2 text-caption text-muted-foreground">Aufzeichnung wird geladen …</p>
      </Dialog>
    );

  const [i0, i1] = sel;
  const a = thin[i0];
  const b = thin[i1];
  const move = (which: "start" | "finish", i: number) => {
    const k = Math.max(0, Math.min(thin.length - 1, i));
    setSel(which === "start" ? [Math.min(k, i1 - 5), i1] : [i0, Math.max(k, i0 + 5)]);
  };
  const pickHint = (h: StageSuggestion) => setSel([idx(h.startMs), idx(h.finishMs)]);
  const add = () => {
    const hint = hints.find((h) => idx(h.startMs) === i0 && idx(h.finishMs) === i1);
    const reference = referenceFromSamples(samples, a.tMs, b.tMs);
    const course: Course = hint?.course ?? {
      id: uid("course-"),
      name: "",
      kind: haversineM(a, b) < 150 ? "circuit" : "sprint",
      start: { ...makeGate(a, "track"), headingDeg: null },
      finish: { ...makeGate(b, "track"), headingDeg: b.speedMs > 2 ? b.headingDeg : null },
      splits: [],
      lengthM: null,
      laps: null,
      reference: reference.lat.length > 3 ? reference : null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    onAdd(foundFromTrack({ startMs: a.tMs, course: { ...course, id: uid("course-"), name: "" } }));
    setAdded((l) => [...l, a.tMs]);
  };

  return (
    <Dialog title="Aus der Aufzeichnung" onClose={onClose} wide>
      <div className="grid grid-cols-1 gap-3">
        {hints.length > 0 && (
          <div>
            <p className="mb-1 text-caption text-muted-foreground">
              Diese Abschnitte sehen nach einer WP aus
            </p>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {hints.map((h) => {
                const on = idx(h.startMs) === i0 && idx(h.finishMs) === i1;
                return (
                  <button
                    key={h.startMs}
                    type="button"
                    aria-pressed={on}
                    onClick={() => pickHint(h)}
                    className={`min-h-12 flex-none rounded-md border px-3 text-left text-caption tabular-nums ${on ? "border-primary bg-primary/10" : "border-border"}`}
                  >
                    <span className="block text-body text-foreground">
                      {fmtClock(h.startMs)} Uhr
                    </span>
                    <span className="text-muted-foreground">
                      {added.some((t) => Math.abs(t - h.startMs) < 3000)
                        ? "hinzugefügt"
                        : fmtTime(h.finishMs - h.startMs)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <Segmented
          label="Was wird verschoben"
          value={mode}
          onChange={setMode}
          options={[
            { value: "start", label: `Start ${fmtClock(a.tMs, true)}` },
            { value: "finish", label: `Ziel ${fmtClock(b.tMs, true)}` },
          ]}
        />
        <TrackMap
          label="Gefahrene Spur mit Start und Ziel"
          line={line}
          pieces={[{ from: i0, to: i1, color: "var(--primary)", width: 5 }]}
          focus={sel}
          height={300}
          gates={[
            { lat: a.lat, lon: a.lon, label: "Start" },
            { lat: b.lat, lon: b.lon, label: "Ziel" },
          ]}
          onPick={(k) => move(mode, k)}
        />
        <input
          type="range"
          aria-label={mode === "start" ? "Startpunkt" : "Zielpunkt"}
          min={0}
          max={thin.length - 1}
          value={mode === "start" ? i0 : i1}
          onChange={(e) => move(mode, Number(e.target.value))}
          className="h-11 w-full accent-[var(--primary)]"
        />
        <div className="grid grid-cols-4 gap-2">
          {([-25, -1, 1, 25] as const).map((n) => (
            <Button
              key={n}
              variant="secondary"
              className="px-1"
              onClick={() => move(mode, (mode === "start" ? i0 : i1) + n)}
            >
              {n > 0 ? "+" : "−"}
              {fmtNum(Math.abs(n) / 5, Math.abs(n) < 5 ? 1 : 0)} s
            </Button>
          ))}
        </div>
        <p className="text-body tabular-nums text-foreground">
          {fmtTime(b.tMs - a.tMs)} für {fmtKm(lengthM)}, am {mode === "start" ? "Start" : "Ziel"}{" "}
          {fmtNum((mode === "start" ? a : b).speedMs * 3.6)} km/h
        </p>
        <Button onClick={add}>
          {replaces === null ? "Als WP übernehmen" : `Als Start und Ziel von ${replaces} setzen`}
        </Button>
        {added.length > 0 && (
          <Button variant="secondary" onClick={onClose}>
            Fertig, {added.length} übernommen
          </Button>
        )}
      </div>
    </Dialog>
  );
}

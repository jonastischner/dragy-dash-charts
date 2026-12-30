import { useCallback, useEffect, useMemo, useState } from "react";
import { MapPin, Plus, Trash2 } from "lucide-react";
import {
  Button,
  EmptyState,
  Field,
  NumInput,
  Select,
  Skeleton,
  TextInput,
} from "@/components/dragy/ui";
import { parseCoordinate } from "@/lib/stages/coords";
import type { StoredRally } from "@/lib/stages/session";
import type { GpsSample, Rally, StartRule } from "@/lib/stages/types";
import { AddStages } from "./AddStages";
import { useAction, useStages } from "./context";
import {
  buildDraft,
  emptyCourse,
  fmtPoint,
  fromCourse,
  knownNearby,
  loadDraft,
  makeGate,
  mergeFound,
  newPass,
  nextNumber,
  uid,
  type DraftCourse,
  type FoundStage,
} from "./draft";
import { cleanCourseName, fmtClock, fmtDate, fmtKm, fmtNum, localIso } from "./format";
import { Confirm, Dialog, PageHead, Panel, Segmented } from "./parts";
import { RecceDialog } from "./RecceDialog";
import { summaryText } from "./ResultsScreen";
import { TrackPicker } from "./TrackPicker";

const AHEAD = 2;

export function RallyEditor({ rallyId, trackFor }: { rallyId: string | null; trackFor?: string }) {
  const { data } = useStages();
  if (data.loading) return <Skeleton className="h-64 w-full" />;
  const rally = data.rallies.find((r) => r.id === rallyId) ?? null;
  return <Editor key={rallyId ?? "neu"} rally={rally} trackFor={trackFor} />;
}

type Sheet =
  | null
  | { name: "add" }
  | { name: "course"; id: string }
  | { name: "recce"; id: string }
  | { name: "track"; samples?: GpsSample[]; courseId?: string }
  | { name: "length"; courses: string }
  | { name: "delete" }
  | { name: "leave" };

function Editor({ rally, trackFor }: { rally: StoredRally | null; trackFor?: string }) {
  const { data, session, store, go, back, toast } = useStages();
  const [busy, act] = useAction();
  const [id] = useState(() => rally?.id ?? uid("rally-"));
  const [name, setName] = useState(rally?.name ?? "");
  const [from, setFrom] = useState(rally?.dateStart ?? localIso());
  const [to, setTo] = useState(rally?.dateEnd ?? localIso());
  const [car, setCar] = useState(rally?.vehicleName ?? data.rallies[0]?.vehicleName ?? "");
  const [ahead, setAhead] = useState(rally?.antennaToNoseM ?? AHEAD);
  const [eventId, setEventId] = useState<string | null>(rally?.eventId ?? null);
  const [list, setList] = useState<DraftCourse[]>(() => loadDraft(rally, data.courses));
  const [sheet, setSheet] = useState<Sheet>(() => {
    const courseId = rally?.stages.find((s) => s.id === trackFor)?.courseId;
    return courseId ? { name: "track", courseId } : null;
  });
  const [touched, setTouched] = useState(false);
  const [recorded, setRecorded] = useState(false);

  useEffect(() => {
    void store.listRecordings(id).then((r) => setRecorded(r.some((x) => x.bytes > 0)));
  }, [store, id]);

  const change = useCallback((fn: (l: DraftCourse[]) => DraftCourse[]) => {
    setTouched(true);
    setList(fn);
  }, []);
  const patch = useCallback(
    (cid: string, p: Partial<DraftCourse>) =>
      change((l) => l.map((d) => (d.id === cid ? { ...d, ...p } : d))),
    [change],
  );
  const mark =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      setTouched(true);
      set(v);
    };

  const badDates = to < from;
  // Ohne Länge oder Rundenzahl ist auf einem Rundkurs jede Durchfahrt ein mögliches Ziel.
  const vague = list.filter((d) => d.kind === "circuit" && !d.lengthM && !d.laps && !d.reference);
  const save = (anyway = false) => {
    if (vague.length && !anyway)
      return setSheet({
        name: "length",
        courses: vague.map((d) => d.name || d.passes.map((p) => p.number).join(" und ")).join(", "),
      });
    void write();
  };
  const write = () =>
    act(async () => {
      const built = buildDraft(list);
      const next: StoredRally = {
        ...(rally ?? {}),
        id,
        name: name.trim() || `Rallye ${fmtDate(Date.parse(`${from}T12:00:00`))}`,
        dateStart: from,
        dateEnd: to,
        vehicleName: car.trim(),
        eventId,
        antennaToNoseM: ahead,
        stages: built.stages,
        drafts: built.drafts,
        createdAt: rally?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      };
      const sum = await session.saveRally(next as Rally, built.courses);
      setTouched(false);
      // Strecken aus der Aufzeichnung: gleich die Zeiten dazu holen.
      if (recorded && built.courses.length) toast(summaryText(await session.recutRally(id)));
      else if (sum && (sum.changed || sum.stale)) toast(summaryText(sum));
      else toast("Rallye gespeichert");
      go({ name: "today" });
    });

  const editing = sheet?.name === "course" ? list.find((d) => d.id === sheet.id) : undefined;
  const recce = sheet?.name === "recce" ? list.find((d) => d.id === sheet.id) : undefined;
  const close = () => setSheet(null);

  return (
    <>
      <PageHead
        title={rally ? "Rallye bearbeiten" : "Neue Rallye"}
        onBack={() => (touched ? setSheet({ name: "leave" }) : back())}
        actions={
          rally && (
            <button
              type="button"
              aria-label="Rallye löschen"
              onClick={() => setSheet({ name: "delete" })}
              className="grid h-11 w-11 flex-none place-items-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="h-5 w-5" aria-hidden="true" />
            </button>
          )
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
        <Panel title="Rallye">
          <div className="grid grid-cols-1 gap-3">
            <Field label="Name">
              <TextInput
                value={name}
                placeholder="Rallye Voßwinkel 2027"
                onChange={(e) => mark(setName)(e.target.value)}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Von">
                <TextInput
                  type="date"
                  value={from}
                  className="min-w-0 appearance-none"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) return;
                    mark(setFrom)(v);
                    if (to < v || to === from) setTo(v);
                  }}
                />
              </Field>
              <Field label="Bis" error={badDates ? "Liegt vor dem ersten Tag" : undefined}>
                <TextInput
                  type="date"
                  value={to}
                  className="min-w-0 appearance-none"
                  onChange={(e) => e.target.value && mark(setTo)(e.target.value)}
                />
              </Field>
            </div>
            <Field label="Auto">
              <TextInput value={car} onChange={(e) => mark(setCar)(e.target.value)} />
            </Field>
            <Field
              label="Dragy bis Fahrzeugfront (m)"
              hint="Die Lichtschranke misst an der Stoßstange, die Dragy an ihrem Platz."
            >
              <NumInput
                value={fmtNum(ahead, 1)}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v >= 0 && v <= 8) mark(setAhead)(v);
                }}
              />
            </Field>
          </div>
        </Panel>

        <div className="grid grid-cols-1 gap-3">
          {list.length === 0 ? (
            <EmptyState
              icon={<MapPin />}
              title="Noch keine WP"
              description="Start und Ziel kommen aus den Unterlagen, von der Besichtigung oder nachträglich aus deiner Fahrt."
              actionLabel="WPs hinzufügen"
              onAction={() => setSheet({ name: "add" })}
            />
          ) : (
            <>
              {list.map((d) => (
                <CourseCard
                  key={d.id}
                  d={d}
                  list={list}
                  onEdit={() => setSheet({ name: "course", id: d.id })}
                  onRecce={() => setSheet({ name: "recce", id: d.id })}
                  onAgain={() => patch(d.id, { passes: [...d.passes, newPass(nextNumber(list))] })}
                  onUseKnown={(c) =>
                    change((l) => l.map((x) => (x.id === d.id ? fromCourse(c, d.passes) : x)))
                  }
                />
              ))}
              <Button variant="secondary" onClick={() => setSheet({ name: "add" })}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                Weitere WPs hinzufügen
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="sticky bottom-[calc(72px+env(safe-area-inset-bottom))] z-20 mt-4 md:bottom-4">
        <Button
          className="h-14 w-full text-subtitle shadow-e2"
          loading={busy}
          disabled={badDates}
          onClick={() => save()}
        >
          Rallye speichern
        </Button>
      </div>

      {sheet?.name === "add" && (
        <AddStages
          rally={{ id, eventId, name: name.trim() || "Rallye", dateStart: from, dateEnd: to }}
          hasRecording={recorded}
          onClose={close}
          onFound={(f, ev) => {
            change((l) => mergeFound(l, f));
            if (ev) setEventId(ev);
            close();
          }}
          onCourse={(c) => {
            change((l) =>
              l.some((d) => d.id === c.id)
                ? l.map((d) =>
                    d.id === c.id ? { ...d, passes: [...d.passes, newPass(nextNumber(l))] } : d,
                  )
                : [...l, fromCourse(c, [newPass(nextNumber(l))])],
            );
            close();
          }}
          onRecce={() => {
            const d = emptyCourse(nextNumber(list));
            change((l) => [...l, d]);
            setSheet({ name: "recce", id: d.id });
          }}
          onTrack={(samples) => setSheet({ name: "track", samples })}
        />
      )}
      {sheet?.name === "track" && (
        <TrackPicker
          rallyId={id}
          given={sheet.samples}
          replaces={sheet.courseId ? (list.find((d) => d.id === sheet.courseId)?.name ?? "") : null}
          onClose={close}
          onAdd={(f: FoundStage) => {
            if (sheet.courseId) {
              patch(sheet.courseId, {
                start: f.course?.start ?? null,
                finish: f.course?.finish ?? null,
                reference: f.course?.reference ?? null,
              });
              toast(
                "Start und Ziel gesetzt. Jetzt die Rallye speichern, dann kommt die Zeit dazu.",
              );
              return close();
            }
            change((l) => mergeFound(l, [f]));
            toast("Als WP übernommen");
          }}
        />
      )}
      {recce && (
        <RecceDialog
          title={recce.name || recce.passes.map((p) => p.number).join(" und ")}
          onClose={close}
          onSet={(which, p) => patch(recce.id, { [which]: makeGate(p, "recce"), reference: null })}
        />
      )}
      {editing && (
        <CourseSheet
          d={editing}
          rallyId={id}
          dateIso={from}
          multiDay={from !== to}
          onChange={(p) => patch(editing.id, p)}
          onRemove={() => {
            change((l) => l.filter((x) => x.id !== editing.id));
            close();
          }}
          onRecce={() => setSheet({ name: "recce", id: editing.id })}
          onClose={close}
        />
      )}
      {sheet?.name === "length" && (
        <Confirm
          title="Länge oder Runden fehlen"
          text={`${sheet.courses} ist ein Rundkurs. Ohne Länge oder Rundenzahl weiß die App nicht, welche Durchfahrt das Ziel ist, und kann eine Runde zu früh oder zu spät stoppen.`}
          action="Ohne Länge speichern"
          onClose={close}
          onConfirm={() => save(true)}
        />
      )}
      {sheet?.name === "leave" && (
        <Confirm
          title="Ohne Speichern verlassen?"
          text="Deine Änderungen an dieser Rallye gehen verloren."
          action="Verlassen"
          danger
          onClose={close}
          onConfirm={back}
        />
      )}
      {sheet?.name === "delete" && rally && (
        <Confirm
          title="Rallye löschen?"
          text={`${rally.name} und alle Zeiten dieser Rallye werden gelöscht. Die Strecken bleiben für andere Jahre erhalten.`}
          action="Löschen"
          danger
          onClose={close}
          onConfirm={() =>
            void act(async () => {
              if (session.getState().rally?.id === id) await session.stop();
              await store.deleteRally(id, { withRuns: true });
              for (const r of await store.listRecordings(id)) await store.deleteRecording(r.id);
              toast("Rallye gelöscht");
              go({ name: "today" });
            })
          }
        />
      )}
    </>
  );
}

function CourseCard({
  d,
  list,
  onEdit,
  onRecce,
  onAgain,
  onUseKnown,
}: {
  d: DraftCourse;
  list: DraftCourse[];
  onEdit: () => void;
  onRecce: () => void;
  onAgain: () => void;
  onUseKnown: (c: NonNullable<ReturnType<typeof knownNearby>>["course"]) => void;
}) {
  const { data } = useStages();
  const near = useMemo(
    () =>
      knownNearby(
        d,
        data.courses,
        list.map((x) => x.id),
      ),
    [d, data.courses, list],
  );
  const nearRuns = near ? data.runs.filter((r) => r.courseId === near.course.id) : [];
  const missing = [!d.start && "Start", !d.finish && "Ziel"].filter(Boolean).join(" und ");
  return (
    <Panel>
      <button type="button" onClick={onEdit} className="w-full rounded-md text-left">
        <span className="block text-body font-semibold text-foreground">
          {d.name ? cleanCourseName(d) : "Ohne Namen"}
          <span className="ml-2 font-normal text-muted-foreground">
            {[d.lengthM ? fmtKm(d.lengthM) : null, d.kind === "circuit" ? "Rundkurs" : null]
              .filter(Boolean)
              .join(", ")}
          </span>
        </span>
        <span className="mt-2 flex flex-wrap gap-2">
          {d.passes.map((p) => (
            <span
              key={p.id}
              className="rounded bg-elevated px-2 py-1 text-caption tabular-nums text-foreground"
            >
              {p.number}
              {p.plannedStartMs !== null && ` ${fmtClock(p.plannedStartMs)} Uhr`}
            </span>
          ))}
        </span>
        <span className={`mt-2 block text-caption ${missing ? "text-warning" : "text-success"}`}>
          {missing ? `${missing} fehlt noch` : "Start und Ziel gesetzt"}
        </span>
      </button>
      {near && (
        <div className="mt-3 rounded-md bg-elevated px-3 py-2.5">
          <p className="text-caption text-foreground">
            Du kennst diese Strecke: {near.course.name}
            {nearRuns.length > 0 &&
              `, ${nearRuns.length === 1 ? "1 Lauf" : `${nearRuns.length} Läufe`} seit ${new Date(Math.min(...nearRuns.map((r) => r.launchMs))).getFullYear()}`}
            .
            {near.startM > 30 &&
              ` Der Start liegt ${fmtNum(near.startM)} m daneben. Nur übernehmen, wenn die Linie nicht verlegt wurde.`}
          </p>
          <Button variant="secondary" className="mt-2" onClick={() => onUseKnown(near.course)}>
            Übernehmen und vergleichbar machen
          </Button>
        </div>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={onAgain} className="px-2">
          + {d.passes.length + 1}. Durchgang
        </Button>
        {missing ? (
          <Button variant="secondary" onClick={onRecce} className="px-2">
            <MapPin className="h-4 w-4 flex-none" aria-hidden="true" />
            Vor Ort setzen
          </Button>
        ) : (
          <Button variant="secondary" onClick={onEdit}>
            Bearbeiten
          </Button>
        )}
      </div>
    </Panel>
  );
}

const RULES: Array<{ value: StartRule; label: string }> = [
  { value: "launch", label: "Losrollen" },
  { value: "fullMinute", label: "Volle Minute (GPS-Uhr)" },
  { value: "halfMinute", label: "Halbe Minute (GPS-Uhr)" },
];

const toLocalInput = (ms: number | null, day: string, multi: boolean) => {
  if (ms === null) return "";
  const t = fmtClock(ms);
  return multi ? `${localIso(new Date(ms)) || day}T${t}` : t;
};

function CourseSheet({
  d,
  rallyId,
  dateIso,
  multiDay,
  onChange,
  onRemove,
  onRecce,
  onClose,
}: {
  d: DraftCourse;
  rallyId: string;
  dateIso: string;
  multiDay: boolean;
  onChange: (p: Partial<DraftCourse>) => void;
  onRemove: () => void;
  onRecce: () => void;
  onClose: () => void;
}) {
  const { data } = useStages();
  const elsewhere = data.rallies.filter(
    (r) => r.id !== rallyId && r.stages.some((s) => s.courseId === d.id),
  );
  const setPass = (id: string, p: Partial<DraftCourse["passes"][number]>) =>
    onChange({ passes: d.passes.map((x) => (x.id === id ? { ...x, ...p } : x)) });
  return (
    <Dialog title={d.name || "WP bearbeiten"} onClose={onClose}>
      <div className="grid grid-cols-1 gap-3">
        <Field label="Name der Strecke">
          <TextInput
            value={d.name}
            placeholder="Voßwinkel"
            onChange={(e) => onChange({ name: e.target.value })}
          />
        </Field>
        <Segmented
          label="Art"
          value={d.kind}
          onChange={(kind) => onChange({ kind })}
          options={[
            { value: "sprint", label: "Von A nach B" },
            { value: "circuit", label: "Rundkurs" },
          ]}
        />
        <Field
          label="Länge (km)"
          hint={
            d.kind === "circuit"
              ? "Gesamte Länge mit allen Runden. Daran erkennt die App die richtige Zieldurchfahrt."
              : "Wenn sie in den Unterlagen steht. Sonst leer lassen."
          }
        >
          <NumInput
            allowEmpty
            value={d.lengthM ? fmtNum(d.lengthM / 1000, 2) : ""}
            onChange={(e) => {
              const v = Number(e.target.value);
              onChange({
                lengthM: e.target.value && v > 0 && v < 100 ? Math.round(v * 1000) : null,
              });
            }}
          />
        </Field>
        {d.kind === "circuit" && (
          <Field label="Runden" hint="Reicht auch ohne Länge.">
            <NumInput
              allowEmpty
              inputMode="numeric"
              value={d.laps ?? ""}
              onChange={(e) => {
                const v = Math.round(Number(e.target.value));
                onChange({ laps: e.target.value && v > 0 && v < 50 ? v : null });
              }}
            />
          </Field>
        )}
        <PointField
          label="Startlinie"
          value={d.start}
          onSet={(p) => onChange({ start: p && makeGate(p, "manual"), reference: null })}
        />
        <PointField
          label="Ziellinie"
          value={d.finish}
          onSet={(p) => onChange({ finish: p && makeGate(p, "manual"), reference: null })}
        />
        <Button variant="secondary" onClick={onRecce}>
          <MapPin className="h-4 w-4" aria-hidden="true" />
          Vor Ort setzen
        </Button>
        {elsewhere.length > 0 && (
          <p className="text-caption text-muted-foreground">
            Diese Strecke gehört auch zu {elsewhere.map((r) => r.name).join(", ")}. Verschobene
            Linien gelten für alle Läufe, sie werden dann neu ausgewertet.
          </p>
        )}

        <h4 className="mt-2 text-body font-semibold text-foreground">Durchgänge</h4>
        {d.passes.map((p) => (
          <div key={p.id} className="grid grid-cols-1 gap-2 rounded-md bg-elevated p-3">
            <div
              className={`grid items-end gap-2 ${multiDay ? "grid-cols-1" : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"}`}
            >
              <Field label="Nummer">
                <TextInput
                  value={p.number}
                  onChange={(e) => setPass(p.id, { number: e.target.value })}
                />
              </Field>
              <Field label="Geplanter Start">
                <TextInput
                  type={multiDay ? "datetime-local" : "time"}
                  className="min-w-0 appearance-none"
                  value={toLocalInput(p.plannedStartMs, dateIso, multiDay)}
                  onChange={(e) => {
                    const v = e.target.value;
                    const t = v ? new Date(multiDay ? v : `${dateIso}T${v}`).getTime() : NaN;
                    setPass(p.id, { plannedStartMs: Number.isFinite(t) ? t : null });
                  }}
                />
              </Field>
              <button
                type="button"
                aria-label={`${p.number} entfernen`}
                disabled={d.passes.length === 1}
                onClick={() => onChange({ passes: d.passes.filter((x) => x.id !== p.id) })}
                className="grid h-11 w-11 place-items-center rounded-md text-muted-foreground hover:text-destructive disabled:opacity-40"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <Field label="Zeit zählt ab">
              <Select
                value={p.startRule}
                onChange={(e) => setPass(p.id, { startRule: e.target.value as StartRule })}
              >
                {RULES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ))}
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={onRemove}>
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Entfernen
          </Button>
          <Button onClick={onClose}>Fertig</Button>
        </div>
      </div>
    </Dialog>
  );
}

function PointField({
  label,
  value,
  onSet,
}: {
  label: string;
  value: { lat: number; lon: number } | null;
  onSet: (p: { lat: number; lon: number } | null) => void;
}) {
  const [text, setText] = useState(fmtPoint(value));
  const parsed = text.trim() ? parseCoordinate(text) : null;
  const bad = text.trim() !== "" && !parsed;
  // Von außen gesetzt (vor Ort, übernommene Strecke): Feld nachziehen.
  useEffect(() => {
    setText((t) => {
      const p = t.trim() ? parseCoordinate(t) : null;
      const same = p && value ? fmtPoint(p) === fmtPoint(value) : !p && !value;
      return same ? t : fmtPoint(value);
    });
  }, [value]);
  return (
    <Field label={label} error={bad ? "Keine Koordinate erkannt" : undefined}>
      <TextInput
        value={text}
        placeholder="N 51° 25.926' E 7° 58.114'"
        aria-invalid={bad}
        onChange={(e) => {
          setText(e.target.value);
          const p = e.target.value.trim() ? parseCoordinate(e.target.value) : null;
          if (p || !e.target.value.trim()) onSet(p);
        }}
      />
    </Field>
  );
}

import { useEffect, useMemo, useState } from "react";
import {
  CalendarDays,
  ChevronRight,
  ClipboardPaste,
  FileText,
  History,
  Map as MapIcon,
  MapPin,
  Route,
} from "lucide-react";
import { Button, Field, Note, Select, Skeleton, TextArea } from "@/components/dragy/ui";
import { importStageFile } from "@/lib/stages/io";
import { isSim } from "@/lib/stages/session";
import type { Course, GpsSample } from "@/lib/stages/types";
import { useAction, useStages, type CloudEvent } from "./context";
import { fmtPoint, foundFromCloud, foundFromGeo, stagesFromText, type FoundStage } from "./draft";
import { cleanCourseName, fmtClock, fmtIsoDate, fmtKm } from "./format";
import { Dialog, FilePick } from "./parts";

export type AddKind = "menu" | "event" | "text" | "file" | "pdf" | "course";

/** Auswahl, woher die WPs kommen. Alles landet zuerst in einer Vorschau. */
export function AddStages({
  rally,
  hasRecording,
  onFound,
  onCourse,
  onRecce,
  onTrack,
  onClose,
}: {
  rally: { id: string; eventId: string | null; name: string; dateStart: string; dateEnd: string };
  hasRecording: boolean;
  onFound: (f: FoundStage[], eventId?: string | null) => void;
  onCourse: (c: Course) => void;
  onRecce: () => void;
  onTrack: (samples?: GpsSample[]) => void;
  onClose: () => void;
}) {
  const { cloud, data, demo } = useStages();
  const [kind, setKind] = useState<AddKind>("menu");
  const [found, setFound] = useState<FoundStage[] | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, act] = useAction();
  const known = data.courses.filter((c) => demo || !isSim(c));

  const guard = (job: () => Promise<void>) =>
    act(async () => {
      setError(null);
      try {
        await job();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    });
  const show = (f: FoundStage[], what: string) => {
    if (!f.length) throw new Error(`${what} wurden keine WPs gefunden.`);
    setFound(f);
  };

  const file = (f: File) =>
    guard(async () => {
      const r = await importStageFile(f);
      if (r.kind === "samples") return onTrack(r.samples);
      if (r.kind === "backup")
        throw new Error("Das ist eine Sicherung. Du kannst sie unter „Zeiten“ einspielen.");
      show(foundFromGeo(r.stages), "In dieser Datei");
    });
  const pdf = (f: File) =>
    guard(async () => {
      const r = await cloud!.readPdf(f, rally);
      setEventId(r.eventId);
      show(foundFromCloud(r.stages), "In diesem PDF");
    });

  const login = cloud ? "Dafür unter „Mehr“ anmelden" : "Nur in der App, mit Anmeldung";
  const titles: Record<AddKind, string> = {
    menu: "WPs hinzufügen",
    event: "Aus Veranstaltung",
    text: "Koordinaten einfügen",
    file: "Aus Datei",
    pdf: "Aus PDF",
    course: "Strecke von früher",
  };

  if (found)
    return (
      <Dialog title={`${found.length} gefunden`} onClose={onClose}>
        <FoundList list={found} />
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button variant="secondary" onClick={() => setFound(null)}>
            Zurück
          </Button>
          <Button onClick={() => onFound(found, eventId)}>Übernehmen</Button>
        </div>
      </Dialog>
    );

  return (
    <Dialog title={titles[kind]} onClose={onClose}>
      {error && (
        <div className="mb-3">
          <Note>{error}</Note>
        </div>
      )}
      {kind === "menu" && (
        <div className="grid grid-cols-1 gap-2">
          <Item
            icon={<ClipboardPaste />}
            title="Koordinaten einfügen"
            text="Text aus Roadbook, E-Mail oder Google Maps"
            onClick={() => setKind("text")}
          />
          <Item
            icon={<MapPin />}
            title="Bei der Besichtigung setzen"
            text="Vor Ort auf „Start hier“ und „Ziel hier“ tippen"
            onClick={onRecce}
          />
          <Item
            icon={<FileText />}
            title="Aus PDF"
            text={cloud?.loggedIn ? "Ausschreibung oder Roadbook auslesen lassen" : login}
            disabled={!cloud?.loggedIn}
            onClick={() => setKind("pdf")}
          />
          <Item
            icon={<CalendarDays />}
            title="Aus Veranstaltung"
            text={cloud?.loggedIn ? "WP-Plan mit Namen, Längen und Startzeiten" : login}
            disabled={!cloud?.loggedIn}
            onClick={() => setKind("event")}
          />
          <Item
            icon={<MapIcon />}
            title="Aus Datei"
            text="Karte vom Veranstalter oder Spur (.gpx, .kml, .kmz, .vbo)"
            onClick={() => setKind("file")}
          />
          <Item
            icon={<History />}
            title="Strecke von früher"
            text={known.length ? `${known.length} gespeichert` : "Noch keine gespeichert"}
            disabled={!known.length}
            onClick={() => setKind("course")}
          />
          <Item
            icon={<Route />}
            title="Aus der Aufzeichnung"
            text={
              hasRecording
                ? "Start und Ziel nachträglich auf deiner Spur wählen"
                : "Geht nach der ersten Fahrt mit dieser Rallye"
            }
            disabled={!hasRecording}
            onClick={() => onTrack()}
          />
        </div>
      )}
      {kind === "text" && <PasteText dateIso={rally.dateStart} onFound={setFound} />}
      {kind === "file" && (
        <div className="grid grid-cols-1 gap-3">
          <p className="text-body text-foreground">
            Karten mit benannten Punkten wie „WP 1 Start“ oder Linien wie „WP 1“ werden direkt
            erkannt. Bei einer gefahrenen Spur wählst du Start und Ziel selbst.
          </p>
          <FilePick
            accept=".gpx,.kml,.kmz,.vbo,.ubx,.data,application/gpx+xml,application/vnd.google-earth.kml+xml,application/octet-stream,text/xml"
            onFile={file}
            busy={busy}
            variant="primary"
          >
            Datei wählen
          </FilePick>
        </div>
      )}
      {kind === "pdf" && (
        <div className="grid grid-cols-1 gap-3">
          <p className="text-body text-foreground">
            Das PDF wird hochgeladen und ausgelesen. Du prüfst alles, bevor es übernommen wird.
            {!rally.eventId && " Die Rallye wird dafür auch unter „Veranstaltungen“ angelegt."}
          </p>
          <FilePick accept="application/pdf" onFile={pdf} busy={busy} variant="primary">
            PDF wählen
          </FilePick>
          {busy && (
            <p className="text-caption text-muted-foreground">
              PDF wird ausgelesen, das kann eine Minute dauern.
            </p>
          )}
        </div>
      )}
      {kind === "event" && (
        <EventPick
          preset={rally.eventId}
          busy={busy}
          onPick={(id) =>
            guard(async () => {
              const f = foundFromCloud(await cloud!.listStages(id));
              setEventId(id);
              show(f, "In dieser Veranstaltung");
            })
          }
        />
      )}
      {kind === "course" && (
        <ul className="grid grid-cols-1 gap-2">
          {known.map((c) => {
            const n = data.runs.filter((r) => r.courseId === c.id).length;
            return (
              <li key={c.id}>
                <Item
                  title={cleanCourseName(c)}
                  text={`${c.lengthM ? `${fmtKm(c.lengthM)}, ` : ""}${n === 1 ? "1 Lauf" : `${n} Läufe`}`}
                  onClick={() => onCourse(c)}
                />
              </li>
            );
          })}
        </ul>
      )}
      {kind !== "menu" && (
        <Button
          variant="ghost"
          className="mt-3 w-full"
          onClick={() => {
            setError(null);
            setKind("menu");
          }}
        >
          Anderer Weg
        </Button>
      )}
    </Dialog>
  );
}

function Item({
  icon,
  title,
  text,
  onClick,
  disabled,
}: {
  icon?: React.ReactNode;
  title: string;
  text: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex min-h-14 w-full items-center gap-3 rounded-md border border-border px-3 py-2 text-left enabled:hover:border-ring disabled:opacity-55"
    >
      {icon && (
        <span
          className="flex-none text-muted-foreground [&>svg]:h-5 [&>svg]:w-5"
          aria-hidden="true"
        >
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-body text-foreground">{title}</span>
        <span className="block text-caption text-muted-foreground">{text}</span>
      </span>
      <ChevronRight className="h-4 w-4 flex-none text-muted-foreground" aria-hidden="true" />
    </button>
  );
}

function FoundList({ list }: { list: FoundStage[] }) {
  return (
    <ul className="grid grid-cols-1 gap-2" data-testid="found-list">
      {list.map((f, i) => (
        <li key={i} className="rounded-md bg-elevated px-3 py-2.5">
          <p className="text-body font-medium text-foreground">
            {[f.numbers.join(" und ") || "WP ohne Nummer", f.name].filter(Boolean).join(" ")}
          </p>
          <p className="text-caption tabular-nums text-muted-foreground">
            {[
              f.lengthM ? fmtKm(f.lengthM) : null,
              f.plannedStartMs !== null ? `${fmtClock(f.plannedStartMs)} Uhr` : null,
            ]
              .filter(Boolean)
              .join(", ")}
          </p>
          <PointLine label="Start" p={f.start} />
          <PointLine label="Ziel" p={f.finish} />
          {f.note && <p className="text-caption text-muted-foreground">{f.note}</p>}
        </li>
      ))}
    </ul>
  );
}

const PointLine = ({ label, p }: { label: string; p: { lat: number; lon: number } | null }) => (
  <p className="text-caption tabular-nums text-foreground">
    <span className="inline-block w-10 text-muted-foreground">{label}</span>
    {p ? fmtPoint(p) : <span className="text-warning">fehlt noch</span>}
  </p>
);

const EXAMPLE = `WP 1/4 Voßwinkel 9,2 km 10:12 Uhr
Start N 51° 25.926' E 7° 58.114'
Ziel N 51° 27.310' E 7° 55.482'`;

function PasteText({ dateIso, onFound }: { dateIso: string; onFound: (f: FoundStage[]) => void }) {
  const [text, setText] = useState("");
  const found = useMemo(() => stagesFromText(text, dateIso), [text, dateIso]);
  return (
    <div className="grid grid-cols-1 gap-3">
      <Field label="Text mit Koordinaten">
        <TextArea
          rows={7}
          value={text}
          placeholder={EXAMPLE}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <p className="text-caption text-muted-foreground">
        Alle üblichen Schreibweisen und Links aus Google Maps gehen. „WP 1/4“ legt beide Durchgänge
        an.
      </p>
      {text.trim() &&
        (found.length ? <FoundList list={found} /> : <Note>Noch keine Koordinate erkannt.</Note>)}
      <Button disabled={!found.length} onClick={() => onFound(found)}>
        {found.length > 1 ? `${found.length} Strecken prüfen` : "Prüfen"}
      </Button>
    </div>
  );
}

function EventPick({
  preset,
  busy,
  onPick,
}: {
  preset: string | null;
  busy: boolean;
  onPick: (id: string) => void;
}) {
  const { cloud, onOpenEvents } = useStages();
  const [list, setList] = useState<CloudEvent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [id, setId] = useState(preset ?? "");
  useEffect(() => {
    let alive = true;
    cloud
      ?.listEvents()
      .then((l) => {
        if (!alive) return;
        setList(l);
        setId((v) => v || (l[0]?.id ?? ""));
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [cloud]);
  if (error) return <Note>{error}</Note>;
  if (!list) return <Skeleton className="h-24 w-full" />;
  if (!list.length)
    return (
      <div className="grid grid-cols-1 gap-3">
        <p className="text-body text-muted-foreground">Es gibt noch keine Veranstaltung.</p>
        {onOpenEvents && <Button onClick={onOpenEvents}>Veranstaltungen öffnen</Button>}
      </div>
    );
  return (
    <div className="grid grid-cols-1 gap-3">
      <Field label="Veranstaltung">
        <Select value={id} onChange={(e) => setId(e.target.value)}>
          {list.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
              {e.dateStart ? `, ${fmtIsoDate(e.dateStart.slice(0, 10))}` : ""}
            </option>
          ))}
        </Select>
      </Field>
      <p className="text-caption text-muted-foreground">
        Im WP-Plan stehen keine Koordinaten. Start und Ziel trägst du danach ein oder setzt sie bei
        der Besichtigung.
      </p>
      <Button loading={busy} disabled={!id} onClick={() => onPick(id)}>
        WP-Plan übernehmen
      </Button>
    </div>
  );
}

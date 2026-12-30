import { useEffect, useRef, useState } from "react";
import { Button, Note } from "@/components/dragy/ui";
import type { GpsSample } from "@/lib/stages/types";
import { useSession, useStages } from "./context";
import { fmtNum, linkText } from "./format";
import { Dialog, Segmented } from "./parts";

type Fix = Pick<GpsSample, "lat" | "lon" | "speedMs" | "headingDeg" | "hAccM"> & { at: number };

/** Mittelwert, genaue Punkte zählen mehr. */
export function averageFix(list: Fix[]): { lat: number; lon: number; hAccM: number } {
  let w = 0;
  let lat = 0;
  let lon = 0;
  for (const f of list) {
    const k = 1 / Math.max(0.5, f.hAccM) ** 2;
    w += k;
    lat += f.lat * k;
    lon += f.lon * k;
  }
  return { lat: lat / w, lon: lon / w, hAccM: Math.min(...list.map((f) => f.hAccM)) };
}

/** Punkt im Vorbeifahren: letzte Messung um ihr Alter in Fahrtrichtung weitergerechnet. */
export function passingFix(f: Fix, now: number): { lat: number; lon: number } {
  const d = f.speedMs * Math.min(1.5, Math.max(0, (now - f.at) / 1000));
  const h = (f.headingDeg * Math.PI) / 180;
  if (!Number.isFinite(h) || !d) return { lat: f.lat, lon: f.lon };
  return {
    lat: f.lat + (d * Math.cos(h)) / 111_320,
    lon: f.lon + (d * Math.sin(h)) / (111_320 * Math.cos((f.lat * Math.PI) / 180)),
  };
}

const STAND_MS = 4000;

/** Start oder Ziel an Ort und Stelle setzen: im Stand gemittelt, sonst im Vorbeifahren. */
export function RecceDialog({
  title,
  onSet,
  onClose,
}: {
  title: string;
  onSet: (which: "start" | "finish", p: { lat: number; lon: number }) => void;
  onClose: () => void;
}) {
  const { session, demo } = useStages();
  const s = useSession();
  const [source, setSource] = useState<"dragy" | "phone">(
    s.link.state === "live" ? "dragy" : "phone",
  );
  const [fix, setFix] = useState<Fix | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<{ which: "start" | "finish"; until: number } | null>(null);
  const [done, setDone] = useState<Partial<Record<"start" | "finish", string>>>({});
  const recent = useRef<Fix[]>([]);
  const mine = useRef(false);

  const take = useRef((f: Fix) => {
    recent.current = [...recent.current.filter((x) => f.at - x.at < 6000), f];
    setFix(f);
  }).current;

  useEffect(() => {
    recent.current = [];
    setFix(null);
    setError(null);
    if (source === "dragy")
      return session.onSamples((l) => {
        const p = l[l.length - 1];
        take({ ...p, at: performance.now() });
      });
    if (!("geolocation" in navigator)) {
      setError("Dieses Gerät gibt keinen Standort frei.");
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (p) =>
        take({
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          speedMs: p.coords.speed ?? 0,
          headingDeg: p.coords.heading ?? NaN,
          hAccM: p.coords.accuracy,
          at: performance.now(),
        }),
      (e) =>
        setError(
          e.code === 1
            ? "Der Standort ist nicht freigegeben. Erlaube ihn in den Einstellungen oder nimm die Dragy."
            : "Das Handy findet gerade keinen Standort.",
        ),
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [source, session, take]);

  // Nur zum Setzen verbunden: beim Schließen wieder freigeben.
  useEffect(
    () => () => {
      if (mine.current && !session.getState().armed) void session.stop();
    },
    [session],
  );

  useEffect(() => {
    if (!job) return;
    const id = setTimeout(() => {
      const list = recent.current.filter((f) => f.speedMs < 0.7).slice(-150);
      if (list.length) {
        const p = averageFix(list);
        onSet(job.which, p);
        setDone((d) => ({ ...d, [job.which]: `gesetzt, ±${fmtNum(p.hAccM, 1)} m` }));
      }
      setJob(null);
    }, job.until - performance.now());
    return () => clearTimeout(id);
  }, [job, onSet]);

  const press = (which: "start" | "finish") => {
    if (!fix) return;
    if (fix.speedMs < 0.7) return setJob({ which, until: performance.now() + STAND_MS });
    onSet(which, passingFix(fix, performance.now()));
    setDone((d) => ({ ...d, [which]: "im Vorbeifahren gesetzt" }));
  };

  const link = linkText(s.link);
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="grid grid-cols-1 gap-4">
        <Segmented
          label="Quelle"
          value={source}
          onChange={setSource}
          options={[
            { value: "dragy", label: "Dragy (genauer)" },
            { value: "phone", label: "Handy-GPS" },
          ]}
        />
        {source === "dragy" && s.link.state !== "live" ? (
          <div className="grid grid-cols-1 gap-2">
            <p className="text-body text-foreground">{link.title}</p>
            <p className="text-caption text-muted-foreground">{link.detail}</p>
            {!demo && !s.armed && (
              <Button
                onClick={() => {
                  mine.current = true;
                  void session.monitor();
                }}
              >
                Dragy verbinden
              </Button>
            )}
          </div>
        ) : error ? (
          <Note>{error}</Note>
        ) : !fix ? (
          <p className="text-body text-muted-foreground">Standort wird gesucht …</p>
        ) : (
          <p className="text-body tabular-nums text-foreground">
            Genau auf ±{fmtNum(fix.hAccM, 1)} m,{" "}
            {fix.speedMs < 0.7 ? "steht" : `${fmtNum(fix.speedMs * 3.6)} km/h`}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          {(["start", "finish"] as const).map((w) => (
            <div key={w}>
              <Button
                className="h-24 w-full text-subtitle"
                disabled={!fix || !!job}
                loading={job?.which === w}
                onClick={() => press(w)}
              >
                {w === "start" ? "Start hier" : "Ziel hier"}
              </Button>
              <p className="mt-1 min-h-5 text-center text-caption text-muted-foreground">
                {job?.which === w ? "Stehen bleiben …" : (done[w] ?? "")}
              </p>
            </div>
          ))}
        </div>
        <p className="text-caption text-muted-foreground">
          Auf Höhe der Linie tippen. Im Stand misst die App vier Sekunden, im Vorbeifahren gilt der
          Moment des Tippens. Tippen soll der Beifahrer.
        </p>
        <p className="text-caption text-muted-foreground">
          Bei FFSA-Rallyes ist die Ausrüstung bei der Besichtigung eingeschränkt. Schau vorher ins
          Reglement deiner Veranstaltung.
        </p>
        {fix && fix.hAccM > 10 && (
          <Note>Der Empfang ist schwach. Mit freier Sicht zum Himmel wird der Punkt genauer.</Note>
        )}
        <Button variant="secondary" onClick={onClose}>
          Fertig
        </Button>
      </div>
    </Dialog>
  );
}

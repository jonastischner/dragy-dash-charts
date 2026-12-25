import { useRef, useState } from "react";
import type { EngineDef, ExhaustVariant } from "@/lib/dragy/types";
import { num, systemLabel, valueAt, type ExhaustCurve } from "@/lib/dragy/exhaust/model";
import type { MeasuredRun } from "@/lib/dragy/exhaust/measured";
import { Button, IconButton, TextInput } from "../ui";
import { signed } from "./ParamControls";

const POINTS = [3500, 4500, 6000, 7500];

/** Kennzahlen einer Kurve, mit Abstand zur aktuellen Einstellung. */
function CurveFigures({ curve, base }: { curve: ExhaustCurve | null; base: ExhaustCurve | null }) {
  if (!curve) return <p className="mt-1 text-caption text-muted-foreground">rechnet …</p>;
  return (
    <div className="mt-2">
      <div className="flex flex-wrap gap-x-4 text-caption tabular-nums text-foreground">
        <span className="whitespace-nowrap">
          <b>{num(curve.peakPs)} PS</b> bei {num(curve.peakPsRpm)}/min
        </span>
        <span className="whitespace-nowrap">
          <b>{num(curve.peakNm)} Nm</b> bei {num(curve.peakNmRpm)}/min
        </span>
      </div>
      <dl className="mt-1 grid grid-cols-4 gap-2 text-caption tabular-nums">
        {POINTS.map((n) => {
          const v = valueAt(curve.rpm, curve.nm, n);
          const b = base ? valueAt(base.rpm, base.nm, n) : null;
          return (
            <div key={n}>
              <dt className="text-muted-foreground">{num(n)}</dt>
              <dd className="text-foreground">
                {v == null ? "—" : `${num(v)} Nm`}
                {v != null && b != null && (
                  <span className="block text-muted-foreground">{signed(v - b)}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

export interface VariantRow {
  engine: EngineDef;
  variant: ExhaustVariant;
  curve: ExhaustCurve | null;
  color: string;
}

export function VariantsPanel({
  rows,
  base,
  shown,
  onShownChange,
  currentId,
  onLoad,
  onRename,
  onDelete,
  onSetCurrent,
  onImport,
  onExport,
  measured,
  measuredShown,
  onMeasuredChange,
}: {
  rows: VariantRow[];
  base: ExhaustCurve | null;
  shown: string[];
  onShownChange: (ids: string[]) => void;
  currentId?: string;
  onLoad: (v: ExhaustVariant) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onSetCurrent: (id: string) => void;
  onImport: (text: string) => Promise<string>;
  onExport: () => string;
  measured: Array<MeasuredRun & { color: string }>;
  measuredShown: string[];
  onMeasuredChange: (ids: string[]) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [log, setLog] = useState("");
  const toggle = (ids: string[], id: string, on: boolean) =>
    on ? [...ids.filter((x) => x !== id), id] : ids.filter((x) => x !== id);

  const doExport = () => {
    const blob = new Blob([onExport()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "motoren-und-auspuff.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const doImport = async (file: File) => {
    try {
      setLog(await onImport(await file.text()));
    } catch (e) {
      setLog(`Import nicht möglich: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div>
      <p className="text-caption text-muted-foreground">
        Eine Variante ist eine Abgasanlage an einem Motor des Fahrzeugs. Das Häkchen zeigt sie im
        Diagramm. Kleine Zahlen: Unterschied zur aktuellen Einstellung.
      </p>
      {rows.length === 0 && (
        <p className="mt-3 text-body text-muted-foreground">
          Noch keine Varianten. Speichere die aktuelle Einstellung oben oder importiere eine Datei.
        </p>
      )}
      <ul className="mt-3 divide-y divide-border">
        {rows.map(({ variant: v, engine, curve, color }) => {
          const isCurrent = v.id === currentId;
          return (
            <li key={v.id} className="py-3">
              <div className="flex items-start gap-3">
                <label className="-ml-1 flex h-11 w-9 flex-none items-center justify-center">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-primary"
                    checked={shown.includes(v.id)}
                    onChange={(e) => onShownChange(toggle(shown, v.id, e.target.checked))}
                    aria-label={`${v.name} im Diagramm zeigen`}
                  />
                </label>
                <div className="min-w-0 flex-1">
                  {editing?.id === v.id ? (
                    <form
                      className="flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (editing.name.trim()) onRename(v.id, editing.name.trim());
                        setEditing(null);
                      }}
                    >
                      <TextInput
                        autoFocus
                        maxLength={60}
                        aria-label="Name der Variante"
                        value={editing.name}
                        onChange={(e) => setEditing({ id: v.id, name: e.target.value })}
                      />
                      <Button variant="secondary">OK</Button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2 pt-2">
                      <span
                        className="h-3 w-3 flex-none rounded-full"
                        style={{ background: color }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 text-body font-medium text-foreground">
                        {v.name}
                      </span>
                      {isCurrent && (
                        <span className="flex-none rounded bg-primary px-1 text-caption text-primary-foreground">
                          verbaut
                        </span>
                      )}
                    </div>
                  )}
                  <p className="mt-1 text-caption text-muted-foreground">
                    Motor: {engine.name}
                    <br />
                    {systemLabel(v.system)}
                  </p>
                  <CurveFigures curve={curve} base={base} />
                </div>
              </div>
              <div className="-ml-2 mt-1 flex items-center">
                <Button
                  variant="ghost"
                  className="px-2! text-caption whitespace-nowrap"
                  onClick={() => onLoad(v)}
                >
                  Laden
                </Button>
                <Button
                  variant="ghost"
                  className="px-2! text-caption whitespace-nowrap"
                  onClick={() => setEditing({ id: v.id, name: v.name })}
                >
                  Umbenennen
                </Button>
                {!isCurrent && (
                  <Button
                    variant="ghost"
                    className="px-2! text-caption whitespace-nowrap"
                    onClick={() => onSetCurrent(v.id)}
                  >
                    Als verbaut
                  </Button>
                )}
                <span className="ml-auto">
                  <IconButton
                    label={`${v.name} löschen`}
                    onClick={() => {
                      if (confirm(`Variante „${v.name}“ löschen?`)) onDelete(v.id);
                    }}
                  />
                </span>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="mt-2 flex flex-wrap gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) doImport(f);
          }}
        />
        <Button variant="secondary" onClick={() => fileRef.current?.click()}>
          Aus Datei importieren
        </Button>
        {rows.length > 0 && (
          <Button variant="ghost" onClick={doExport}>
            Exportieren
          </Button>
        )}
      </div>
      {log && (
        <p role="status" className="mt-2 text-caption text-muted-foreground">
          {log}
        </p>
      )}

      <h3 className="mt-6 text-body font-semibold text-foreground">Gemessene Läufe</h3>
      {measured.length === 0 ? (
        <p className="mt-1 text-caption text-muted-foreground">
          Für dieses Fahrzeug gibt es noch keinen auswertbaren Lauf im Modul „Leistung &amp;
          Drehmoment“. Importierte Prüfstandsprotokolle zählen auch.
        </p>
      ) : (
        <ul className="mt-1 divide-y divide-border">
          {measured.map((m) => (
            <li key={m.id}>
              <label className="flex min-h-[52px] items-center gap-3 py-2">
                <input
                  type="checkbox"
                  className="h-5 w-5 flex-none accent-primary"
                  checked={measuredShown.includes(m.id)}
                  onChange={(e) => onMeasuredChange(toggle(measuredShown, m.id, e.target.checked))}
                />
                <span
                  className="h-3 w-3 flex-none rounded-full"
                  style={{ background: m.color }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 text-caption text-foreground">{m.name}</span>
                <span className="flex-none text-right text-caption tabular-nums text-muted-foreground">
                  {num(m.curve.peakPs)} PS · {num(m.curve.peakNm)} Nm
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

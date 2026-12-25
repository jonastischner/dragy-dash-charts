import { useEffect, useRef, useState } from "react";
import type { EngineSpec, ExhaustSystem } from "@/lib/dragy/types";
import {
  ENGINE_GROUPS,
  SYSTEM_GROUPS,
  comboKey,
  engineParamActive,
  formatParam,
  num,
  resolveSystem,
  setSystemParam,
  systemParamActive,
  type EngineParam,
  type ExhaustCurve,
  type SystemParam,
} from "@/lib/dragy/exhaust/model";
import { exhaustSolver } from "@/lib/dragy/exhaust/solver";
import { Button, Field, Select } from "../ui";
import { signed } from "./ParamControls";

interface Step {
  label: string;
  system: ExhaustSystem;
  engine: EngineSpec;
  curve: ExhaustCurve | null;
}

const PRIMARIES = ["primary1", "primary2", "primary3", "primary4"] as const;

function buildSteps(id: string, system: ExhaustSystem, engine: EngineSpec): Step[] {
  const step = (label: string, patch: Partial<Step>): Step => ({
    label,
    system,
    engine,
    curve: null,
    ...patch,
  });
  if (id === "primaries") {
    return [-60, -30, 0, 30, 60].map((d) => {
      const s = { ...system };
      for (const k of PRIMARIES) s[k] = Math.min(650, Math.max(80, s[k] + d));
      return step(d === 0 ? "wie jetzt" : `alle ${signed(d)} mm`, { system: s });
    });
  }
  const [scope, key] = id.split(".");
  const isEngine = scope === "engine";
  const p = (isEngine ? ENGINE_GROUPS : SYSTEM_GROUPS)
    .flatMap((g) => g.params as Array<(typeof g.params)[number]>)
    .find((x) => x.key === key)!;
  const now = isEngine ? engine[key as EngineParam] : resolveSystem(system)[key as SystemParam];
  let values: number[];
  if (p.sweepValues) {
    values = [...new Set([...p.sweepValues, now])].sort((a, b) => a - b);
    // Höchstens sechs Werte, die aktuelle Einstellung bleibt immer dabei.
    while (values.length > 6) values.splice(values[0] === now ? values.length - 1 : 0, 1);
  } else {
    values = [-2, -1, 0, 1, 2].map(
      (i) => +Math.min(p.max, Math.max(p.min, now + i * p.sweep)).toFixed(3),
    );
    values = [...new Set(values)];
  }
  return values.map((v) =>
    step(
      formatParam(p, v),
      isEngine
        ? { engine: { ...engine, [key]: v } }
        : { system: v === now ? system : setSystemParam(system, key as SystemParam, v) },
    ),
  );
}

function Bar({ value, max, className }: { value: number; max: number; className: string }) {
  const w = (Math.abs(value) / max) * 50;
  return (
    <span className="relative block h-2.5 rounded-sm bg-muted">
      <span className="absolute inset-y-0 left-1/2 w-px bg-input" />
      <span
        className={`absolute inset-y-0 rounded-sm ${className}`}
        style={{ width: `${w}%`, left: `${value < 0 ? 50 - w : 50}%` }}
      />
    </span>
  );
}

export function SweepPanel({
  system,
  engine,
  onApply,
}: {
  system: ExhaustSystem;
  engine: EngineSpec;
  onApply: (system: ExhaustSystem, engine: EngineSpec) => void;
}) {
  const [param, setParam] = useState("system.secondaryDia");
  const [steps, setSteps] = useState<Step[]>([]);
  const [status, setStatus] = useState("");
  const [running, setRunning] = useState(false);
  const runId = useRef(0);
  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );

  const run = async () => {
    const id = ++runId.current;
    const cancelled = () => id !== runId.current;
    const list = buildSteps(param, system, engine);
    const put = (i: number, curve: ExhaustCurve | null) => {
      if (cancelled() || !curve) return;
      list[i] = { ...list[i], curve };
      setSteps([...list]);
    };
    setSteps(list);
    setRunning(true);
    setStatus("Rechne …");
    await Promise.all(
      list.map(async (x, i) =>
        put(i, await exhaustSolver.preview(x.system, x.engine, 2, cancelled)),
      ),
    );
    if (cancelled()) return;
    let done = 0;
    let failed = 0;
    const report = () => setStatus(`Sofortwerte. Genaue Rechnung: ${done} von ${list.length}`);
    report();
    await Promise.all(
      list.map(async (x, i) => {
        const curve = await exhaustSolver.exact(x.system, x.engine, 3, cancelled);
        if (cancelled()) return;
        done++;
        if (!curve) failed++;
        put(i, curve);
        report();
      }),
    );
    if (cancelled()) return;
    setRunning(false);
    setStatus(
      failed > 0
        ? "Die genaue Rechnung lief nicht bei allen Werten stabil, dort stehen Sofortwerte."
        : "Genaue Rechnung",
    );
  };

  const nowKey = comboKey(system, engine);
  const known = steps.filter((s) => s.curve);
  const ref = known.find((s) => comboKey(s.system, s.engine) === nowKey) ?? known[0];
  const max = Math.max(
    10,
    ...known.flatMap((s) => [
      Math.abs(s.curve!.peakPs - ref!.curve!.peakPs),
      Math.abs(s.curve!.meanNm - ref!.curve!.meanNm),
    ]),
  );

  return (
    <div>
      <p className="text-caption text-muted-foreground">
        Ändert nur dieses eine Maß in Schritten, alles andere bleibt wie eingestellt. Tippe auf eine
        Zeile, um den Wert zu übernehmen.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-[220px] flex-1">
          <Field label="Maß">
            <Select value={param} onChange={(e) => setParam(e.target.value)}>
              <optgroup label="Abgasanlage">
                <option value="primaries">Primärlängen gemeinsam</option>
                {SYSTEM_GROUPS.flatMap((g) => g.params)
                  .filter((p) => systemParamActive(system, p.key))
                  .map((p) => (
                    <option key={p.key} value={`system.${p.key}`}>
                      {p.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Motor">
                {ENGINE_GROUPS.flatMap((g) => g.params)
                  .filter((p) => engineParamActive(engine, p.key))
                  .map((p) => (
                    <option key={p.key} value={`engine.${p.key}`}>
                      {p.label}
                    </option>
                  ))}
              </optgroup>
            </Select>
          </Field>
        </div>
        <Button onClick={run} loading={running}>
          Durchrechnen
        </Button>
      </div>
      {status && (
        <p role="status" className="mt-2 text-caption text-muted-foreground">
          {status}
        </p>
      )}
      {steps.length > 0 && (
        <>
          <div className="mt-3 flex flex-wrap gap-4 text-caption text-muted-foreground">
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-4 rounded-sm bg-primary" /> Spitzenleistung
            </span>
            <span className="flex items-center gap-2">
              <span className="h-2.5 w-4 rounded-sm bg-warning" /> Mittleres Drehmoment
              3000–8000/min
            </span>
          </div>
          <ul className="mt-2 divide-y divide-border">
            {steps.map((s) => {
              const isNow = comboKey(s.system, s.engine) === nowKey;
              return (
                <li key={s.label}>
                  <button
                    type="button"
                    onClick={() => onApply(s.system, s.engine)}
                    aria-pressed={isNow}
                    className="grid min-h-[56px] w-full grid-cols-[7.5rem_1fr_4.5rem] items-center gap-3 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span
                      className={`text-caption ${isNow ? "font-semibold text-primary" : "text-foreground"}`}
                    >
                      {s.label}
                    </span>
                    {s.curve && ref ? (
                      <span className="grid gap-1">
                        <Bar
                          value={s.curve.peakPs - ref.curve!.peakPs}
                          max={max}
                          className="bg-primary"
                        />
                        <Bar
                          value={s.curve.meanNm - ref.curve!.meanNm}
                          max={max}
                          className="bg-warning"
                        />
                      </span>
                    ) : (
                      <span className="text-caption text-muted-foreground">rechnet …</span>
                    )}
                    <span className="text-right text-caption tabular-nums text-foreground">
                      {s.curve ? (
                        <>
                          {num(s.curve.peakPs)} PS
                          <br />
                          {num(s.curve.meanNm)} Nm
                        </>
                      ) : (
                        "—"
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Gauge, Layers, Ruler, Wind } from "lucide-react";
import {
  Button,
  EmptyState,
  Field,
  Note,
  Section,
  Select,
  TextInput,
  usePersistedState,
} from "../ui";
import { Chart, type Series } from "../Chart";
import { segmentAlpha, sessionCorrection, useCorrectionStandard } from "../useCorrection";
import { useAppStore } from "@/lib/dragy/store";
import { uid } from "@/lib/dragy/db";
import type {
  EngineDef,
  EngineSpec,
  ExhaustSystem,
  ExhaustVariant,
  Vehicle,
} from "@/lib/dragy/types";
import {
  DEFAULT_ENGINE,
  DEFAULT_SYSTEM,
  ENGINE_GROUPS,
  ENGINE_PRESETS,
  SYSTEM_GROUPS,
  SYSTEM_PRESETS,
  comboKey,
  displacementCc,
  engineKey,
  engineLabel,
  engineParamActive,
  exportExhaust,
  healEngine,
  healSystem,
  mergeExhaustFile,
  num,
  overlapDeg,
  resolveSystem,
  resolveVariants,
  setSystemParam,
  storedCurve,
  systemKey,
  systemParamActive,
  toResult,
  type ExhaustCurve,
} from "@/lib/dragy/exhaust/model";
import { measuredRuns } from "@/lib/dragy/exhaust/measured";
import { exhaustSolver } from "@/lib/dragy/exhaust/solver";
import { EnginesPanel } from "./EnginesPanel";
import { Choice, ParamGroups } from "./ParamControls";
import { PipeDrawing } from "./PipeDrawing";
import { SweepPanel } from "./SweepPanel";
import { VariantsPanel } from "./VariantsPanel";
import { useExhaustCurve, type LiveCurve } from "./useExhaustCurve";

type View = "system" | "engine" | "variants" | "sweep";
const VIEWS: Array<{ id: View; label: string; icon: typeof Wind }> = [
  { id: "system", label: "Auspuff", icon: Wind },
  { id: "engine", label: "Motor", icon: Gauge },
  { id: "variants", label: "Varianten", icon: Layers },
  { id: "sweep", label: "Maß testen", icon: Ruler },
];

const CURRENT_COLOR = "#38bdf8";
const VARIANT_COLORS = ["#f472b6", "#a3e635", "#fbbf24", "#c084fc", "#f97316", "#22d3ee"];
const MEASURED_COLORS = ["#e5e5e5", "#a3a3a3", "#737373"];

interface Draft {
  engine: EngineSpec;
  system: ExhaustSystem;
  /** Motor und Variante, aus denen die Einstellung geladen wurde. */
  engineId?: string;
  variantId?: string;
}

interface SaveForm {
  kind: "variant" | "overwrite" | "engine";
  name: string;
  /** Nur gefragt, wenn der eingestellte Motor noch nicht am Fahrzeug gespeichert ist. */
  engineName: string;
}

export function ExhaustSimWorkspace({
  onBack,
  onOpenGarage,
}: {
  onBack: () => void;
  onOpenGarage?: () => void;
}) {
  const { state } = useAppStore();
  const vehicle = state.vehicles.find((v) => v.id === state.activeVehicleId);

  // Worker nur so lange halten, wie das Modul offen ist.
  useEffect(() => {
    window.scrollTo(0, 0);
    return () => exhaustSolver.dispose();
  }, []);

  return (
    <div>
      <div className="mb-4 flex items-start gap-3">
        <button
          onClick={onBack}
          className="flex h-11 w-11 flex-none items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground"
          aria-label="Zurück zur Übersicht"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div>
          <h2 className="text-body font-semibold text-foreground">Auspuff-Simulator</h2>
          <p className="text-caption text-muted-foreground">
            Krümmer, Rohre und Motorparameter ändern und die Volllastkurve sofort sehen.
          </p>
        </div>
      </div>
      {vehicle ? (
        <VehicleSim key={vehicle.id} vehicle={vehicle} />
      ) : (
        <Section title="Auspuff-Simulator">
          <EmptyState
            title="Kein aktives Fahrzeug"
            description="Motoren und Abgasanlagen gehören zu einem Fahrzeug. Wähle oben eines aus oder lege eines in der Garage an."
            actionLabel="Zur Garage"
            onAction={onOpenGarage}
          />
        </Section>
      )}
    </div>
  );
}

function VehicleSim({ vehicle }: { vehicle: Vehicle }) {
  const { state, saveVehicle } = useAppStore();
  const [standard] = useCorrectionStandard();
  const engines = useMemo(() => vehicle.engines ?? [], [vehicle.engines]);
  const entries = useMemo(
    () => resolveVariants({ engines, exhaustVariants: vehicle.exhaustVariants }),
    [engines, vehicle.exhaustVariants],
  );

  const [view, setView] = usePersistedState<View>("exhaust.view", "system");
  const [quantity, setQuantity] = usePersistedState<"nm" | "ps">("exhaust.quantity", "nm");
  const start = entries.find((x) => x.variant.id === vehicle.currentExhaustId) ?? entries[0];
  const startEngine =
    start?.engine ?? engines.find((e) => e.id === vehicle.currentEngineId) ?? engines[0];
  const [rawDraft, setDraft] = usePersistedState<Draft>(`exhaust.draft.${vehicle.id}`, {
    engine: startEngine?.spec ?? DEFAULT_ENGINE,
    engineId: startEngine?.id,
    system: start?.variant.system ?? DEFAULT_SYSTEM,
    variantId: start?.variant.id,
  });
  const draft = useMemo<Draft>(
    () => ({
      engine: healEngine(rawDraft.engine),
      system: healSystem(rawDraft.system),
      engineId: rawDraft.engineId,
      variantId: rawDraft.variantId,
    }),
    [rawDraft],
  );
  const { engine, system } = draft;
  const live = useExhaustCurve(system, engine);

  const [solverError, setSolverError] = useState(exhaustSolver.error);
  useEffect(() => exhaustSolver.onError(() => setSolverError(exhaustSolver.error)), []);

  // ---- Speichern am Fahrzeug
  const vehicleRef = useRef(vehicle);
  vehicleRef.current = vehicle;
  const save = async (patch: Partial<Vehicle>) => {
    const next = { ...vehicleRef.current, ...patch };
    // Sofort merken: zwei Änderungen kurz nacheinander dürfen sich nicht überschreiben.
    vehicleRef.current = next;
    await saveVehicle(next);
  };
  const savedVariants = () => vehicleRef.current.exhaustVariants ?? [];
  const savedEngines = () => vehicleRef.current.engines ?? [];

  // ---- Kurven der Varianten: gespeichertes Ergebnis, sonst im Hintergrund rechnen
  const [extra, setExtra] = useState<Record<string, ExhaustCurve>>({});
  const curves = useMemo(() => {
    const out: Record<string, ExhaustCurve | null> = {};
    for (const { variant: v, engine: e } of entries) {
      out[v.id] =
        storedCurve(v, e.spec) ??
        extra[comboKey(v.system, e.spec)] ??
        exhaustSolver.peek(v.system, e.spec) ??
        null;
    }
    return out;
  }, [entries, extra]);
  const missing = entries.filter((x) => !storedCurve(x.variant, x.engine.spec));
  const missingKey = missing.map((x) => comboKey(x.variant.system, x.engine.spec)).join("\n");
  useEffect(() => {
    if (!missingKey) return;
    let stale = false;
    const cancelled = () => stale;
    const jobs = missing.map((x) => ({ s: x.variant.system, e: x.engine.spec }));
    const show = (s: ExhaustSystem, e: EngineSpec, c: ExhaustCurve) =>
      setExtra((x) => ({ ...x, [comboKey(s, e)]: c }));
    (async () => {
      for (const { s, e } of jobs) {
        const quick = await exhaustSolver.preview(s, e, 2, cancelled);
        if (stale) return;
        if (quick) show(s, e, quick);
      }
      const results = new Map<string, ExhaustCurve>();
      for (const { s, e } of jobs) {
        const curve = await exhaustSolver.exact(s, e, 3, cancelled);
        if (stale) return;
        if (!curve) continue;
        show(s, e, curve);
        results.set(comboKey(s, e), curve);
      }
      if (results.size === 0) return;
      const specs = new Map(savedEngines().map((e) => [e.id, e.spec]));
      await save({
        exhaustVariants: savedVariants().map((v) => {
          const e = specs.get(v.engineId);
          const c = e && results.get(comboKey(v.system, e));
          return e && c ? { ...v, result: toResult(v.system, e, c) } : v;
        }),
      });
    })();
    return () => {
      stale = true;
    };
    // missing/save ändern sich mit jedem Rendern; maßgeblich ist, was fehlt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingKey]);

  // ---- Gemessene Läufe
  const measured = useMemo(
    () =>
      measuredRuns(vehicle, state.sessions, state.segments, (s, g) =>
        segmentAlpha(g, sessionCorrection(standard, s)),
      ).map((m, i) => ({ ...m, color: MEASURED_COLORS[i % MEASURED_COLORS.length] })),
    [vehicle, state.sessions, state.segments, standard],
  );
  const [pickedRuns, setPickedRuns] = usePersistedState<string[] | null>(
    `exhaust.runs.${vehicle.id}`,
    null,
  );
  const measuredShown = pickedRuns ?? measured.slice(0, 1).map((m) => m.id);
  const [shown, setShown] = usePersistedState<string[]>(`exhaust.shown.${vehicle.id}`, []);

  const rows = entries.map(({ variant, engine: def }, i) => ({
    variant,
    engine: def,
    curve: curves[variant.id],
    color: VARIANT_COLORS[i % VARIANT_COLORS.length],
  }));

  const series: Series[] = useMemo(() => {
    const pts = (c: ExhaustCurve) => c.rpm.map((x, i) => ({ x, y: c[quantity][i] }));
    const out: Series[] = [];
    for (const m of measured) {
      if (!measuredShown.includes(m.id)) continue;
      out.push({
        label: `Gemessen: ${m.name}`,
        color: m.color,
        dashed: true,
        points: pts(m.curve),
      });
    }
    for (const r of rows) {
      if (shown.includes(r.variant.id) && r.curve) {
        out.push({ label: r.variant.name, color: r.color, points: pts(r.curve) });
      }
    }
    if (live.curve) {
      out.push({ label: "Aktuelle Einstellung", color: CURRENT_COLOR, points: pts(live.curve) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measured, pickedRuns, shown, entries, curves, live.curve, quantity]);

  // ---- Bedienung
  const setSystem = (next: ExhaustSystem) => setDraft((d) => ({ ...d, system: next }));
  const setEngine = (next: EngineSpec) => setDraft((d) => ({ ...d, engine: next }));
  const loadEngine = (e: EngineDef) => setDraft((d) => ({ ...d, engine: e.spec, engineId: e.id }));
  const loadVariant = (v: ExhaustVariant) => {
    const e = savedEngines().find((x) => x.id === v.engineId);
    if (e) setDraft({ engine: e.spec, engineId: e.id, system: v.system, variantId: v.id });
  };

  // Motor des Fahrzeugs mit genau diesen Daten; sonst ist die Einstellung ungespeichert.
  const savedEngine = engines.find((e) => engineKey(e.spec) === engineKey(engine));
  const baseEngine = engines.find((e) => e.id === draft.engineId);
  const loaded = entries.find((x) => x.variant.id === draft.variantId);
  const isSaved =
    !!loaded && comboKey(loaded.variant.system, loaded.engine.spec) === comboKey(system, engine);
  const suggestedEngineName = () => {
    if (baseEngine) return `${baseEngine.name} 2`;
    const preset = ENGINE_PRESETS.find((p) => engineKey(p.engine) === engineKey(engine));
    return preset?.name ?? "";
  };

  const [form, setForm] = useState<SaveForm | null>(null);
  const [notice, setNotice] = useState("");

  /** Motor am Fahrzeug anlegen, der erste gilt gleich als verbaut. */
  const engineToSave = (name: string): { def: EngineDef; patch: Partial<Vehicle> } => {
    if (savedEngine) return { def: savedEngine, patch: {} };
    const def: EngineDef = { id: uid(), name, spec: engine };
    return {
      def,
      patch: {
        engines: [...savedEngines(), def],
        ...(vehicleRef.current.currentEngineId ? {} : { currentEngineId: def.id }),
      },
    };
  };
  const submitForm = async (f: SaveForm) => {
    const { def, patch } = engineToSave(f.engineName.trim());
    if (f.kind === "engine") {
      await save(patch);
      setDraft((d) => ({ ...d, engineId: def.id }));
      setNotice(`Motor „${def.name}“ gespeichert.`);
    } else {
      const curve = exhaustSolver.peekExact(system, engine);
      const result = curve ? toResult(system, engine, curve) : undefined;
      const body = { engineId: def.id, system, result };
      const id = f.kind === "overwrite" && loaded ? loaded.variant.id : uid();
      const name = f.kind === "overwrite" && loaded ? loaded.variant.name : f.name.trim();
      await save({
        ...patch,
        exhaustVariants:
          f.kind === "overwrite"
            ? savedVariants().map((v) => (v.id === id ? { ...v, ...body } : v))
            : [...savedVariants(), { id, name, ...body }],
      });
      setDraft((d) => ({ ...d, engineId: def.id, variantId: id }));
      setNotice(`„${name}“ ${f.kind === "overwrite" ? "überschrieben" : "gespeichert"}.`);
    }
    setForm(null);
  };
  const overwriteEngine = async () => {
    if (!baseEngine) return;
    await save({
      engines: savedEngines().map((e) => (e.id === baseEngine.id ? { ...e, spec: engine } : e)),
    });
    setNotice(`Motor „${baseEngine.name}“ geändert. Seine Varianten werden neu gerechnet.`);
  };
  const variantCount = (engineId: string) => entries.filter((x) => x.engine.id === engineId).length;

  // Vorlagen und gespeicherte Motoren/Anlagen, auch die anderer Fahrzeuge.
  const library = [...state.vehicles].sort(
    (a, b) => Number(b.id === vehicle.id) - Number(a.id === vehicle.id),
  );
  const picker = (kind: "engine" | "system") => {
    type Item = { id: string; name: string; engine?: EngineSpec; system?: ExhaustSystem };
    const nowKey = kind === "engine" ? engineKey(engine) : systemKey(system);
    const keyOf = (v: Item) => (kind === "engine" ? engineKey(v.engine!) : systemKey(v.system!));
    const groups: Array<{ label: string; items: Item[] }> = [
      ...library.map((v) => ({
        label: v.name,
        items:
          kind === "engine"
            ? (v.engines ?? []).map((e) => ({
                id: `${v.id}/${e.id}`,
                name: e.name,
                engine: e.spec,
              }))
            : (v.exhaustVariants ?? []).map((x) => ({ ...x, id: `${v.id}/${x.id}` })),
      })),
      { label: "Vorlagen", items: kind === "engine" ? ENGINE_PRESETS : SYSTEM_PRESETS },
    ].filter((g) => g.items.length > 0);
    const all = groups.flatMap((g) => g.items);
    const match = all.find((x) => keyOf(x) === nowKey);
    return (
      <Field label={kind === "engine" ? "Motor übernehmen von" : "Abgasanlage übernehmen von"}>
        <Select
          value={match?.id ?? ""}
          onChange={(e) => {
            const x = all.find((i) => i.id === e.target.value);
            if (!x) return;
            if (kind === "engine") {
              const own = engines.find((d) => `${vehicle.id}/${d.id}` === x.id);
              setDraft((d) => ({ ...d, engine: x.engine!, engineId: own?.id }));
            } else setSystem(x.system!);
          }}
        >
          {!match && <option value="">Eigene Einstellung</option>}
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.items.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
    );
  };

  const resolved = resolveSystem(system);

  return (
    <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-4">
      <div className="lg:sticky lg:top-36">
        <Section title="Volllastkurve">
          {solverError ? (
            <Note>
              Auf diesem Gerät kann der Simulator nicht rechnen. Nötig ist iOS 16.4 oder neuer bzw.
              ein aktueller Browser. Vorlagen und gespeicherte Varianten lassen sich trotzdem
              ansehen.
            </Note>
          ) : (
            <Status live={live} />
          )}
          <div className="my-3 flex flex-wrap gap-2">
            {(["nm", "ps"] as const).map((q) => (
              <button
                key={q}
                type="button"
                aria-pressed={quantity === q}
                onClick={() => setQuantity(q)}
                className={`min-h-11 rounded px-3 text-caption ${
                  quantity === q
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary text-foreground"
                }`}
              >
                {q === "nm" ? "Drehmoment" : "Leistung"}
              </button>
            ))}
          </div>
          {/* Hier zählen kleine Unterschiede zwischen Varianten, deshalb beginnt
              das Drehmoment ausnahmsweise nicht bei null. */}
          <Chart
            series={series}
            xLabel="U/min"
            yLabel={quantity === "nm" ? "Nm" : "PS"}
            xFormat={(v) => v.toFixed(0)}
            yFormat={(v) => v.toFixed(0)}
            height={260}
            yFromZero={quantity === "ps"}
            showLegend={false}
          />
          <div className="mt-3 border-t border-border pt-3">
            <PipeDrawing system={system} />
          </div>
          <div className="mt-3 border-t border-border pt-3">
            {form === null ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setNotice("");
                    setForm({
                      kind: "variant",
                      name: loaded && !isSaved ? `${loaded.variant.name} 2` : "",
                      engineName: suggestedEngineName(),
                    });
                  }}
                >
                  Als Variante speichern
                </Button>
                {loaded && !isSaved && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      const f: SaveForm = {
                        kind: "overwrite",
                        name: loaded.variant.name,
                        engineName: suggestedEngineName(),
                      };
                      if (savedEngine) submitForm(f);
                      else setForm(f);
                    }}
                  >
                    „{loaded.variant.name}“ überschreiben
                  </Button>
                )}
              </div>
            ) : (
              <SaveFormFields
                form={form}
                needsEngine={!savedEngine}
                onChange={setForm}
                onSubmit={() => submitForm(form)}
                onCancel={() => setForm(null)}
              />
            )}
            {(notice || loaded) && (
              <p role="status" className="mt-2 text-caption text-muted-foreground">
                {notice ||
                  `${isSaved ? "Geladen" : "Geändert"}: ${loaded!.variant.name} am Motor ${loaded!.engine.name}`}
              </p>
            )}
          </div>
        </Section>
      </div>

      <div className="min-w-0">
        <div
          role="tablist"
          aria-label="Simulator-Bereiche"
          className="mb-4 flex gap-1 rounded-md border border-border bg-muted p-1"
        >
          {VIEWS.map((v) => (
            <button
              key={v.id}
              role="tab"
              aria-selected={view === v.id}
              onClick={() => setView(v.id)}
              className={`flex min-h-11 flex-1 items-center justify-center gap-2 rounded px-1 text-caption font-medium sm:px-3 ${
                view === v.id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground"
              }`}
            >
              <v.icon className="hidden h-4 w-4 sm:block" aria-hidden="true" />
              {v.label}
            </button>
          ))}
        </div>

        {view === "system" && (
          <Section title="Abgasanlage">
            {picker("system")}
            <ParamGroups
              groups={SYSTEM_GROUPS}
              prefix="exhaust.system"
              valueOf={(k) => resolved[k]}
              active={(k) => systemParamActive(system, k)}
              onChange={(k, v) => setSystem(setSystemParam(system, k, v))}
              extra={{
                Krümmer: (
                  <Choice
                    label="Bögen"
                    value={system.bends}
                    options={[
                      { value: "tight", label: "eng wie Serie" },
                      { value: "smooth", label: "weit geschwungen" },
                    ]}
                    onChange={(bends) => setSystem({ ...system, bends })}
                  />
                ),
                "Rohre und Zusammenführung": (
                  <Choice
                    label="Zusammenführung"
                    value={system.junction}
                    options={[
                      { value: "windowX", label: "Fenster-X" },
                      { value: "openX", label: "Offenes X" },
                      { value: "collector", label: "Ein Rohr" },
                    ]}
                    onChange={(junction) => {
                      const next = { ...system, junction };
                      setSystem({ ...next, totalLength: resolveSystem(next).totalLength });
                    }}
                  />
                ),
              }}
            />
          </Section>
        )}
        {view === "engine" && (
          <Section title="Motor">
            <EnginesPanel
              engines={engines}
              currentId={vehicle.currentEngineId}
              activeId={savedEngine?.id}
              variantCount={variantCount}
              onLoad={loadEngine}
              onRename={(id, name) =>
                save({
                  engines: savedEngines().map((e) => (e.id === id ? { ...e, name } : e)),
                })
              }
              onSetCurrent={(id) => save({ currentEngineId: id })}
              onDelete={(id) => {
                const v = vehicleRef.current;
                const rest = savedVariants().filter((x) => x.engineId !== id);
                return save({
                  engines: savedEngines().filter((e) => e.id !== id),
                  exhaustVariants: rest,
                  currentEngineId: v.currentEngineId === id ? undefined : v.currentEngineId,
                  currentExhaustId: rest.some((x) => x.id === v.currentExhaustId)
                    ? v.currentExhaustId
                    : undefined,
                });
              }}
            />
            <div className="mt-4 border-t border-border pt-4">{picker("engine")}</div>
            <p className="mt-2 text-caption text-muted-foreground">
              {engineLabel(engine)}. Überschneidung bei 1 mm Hub {num(overlapDeg(engine), 1)}°.
            </p>
            {!savedEngine && form?.kind !== "engine" && (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() =>
                    setForm({ kind: "engine", name: "", engineName: suggestedEngineName() })
                  }
                >
                  Als neuen Motor speichern
                </Button>
                {baseEngine && (
                  <Button variant="ghost" onClick={overwriteEngine}>
                    Motor „{baseEngine.name}“ überschreiben
                  </Button>
                )}
              </div>
            )}
            <ParamGroups
              groups={ENGINE_GROUPS}
              prefix="exhaust.engine"
              valueOf={(k) => engine[k]}
              active={(k) => engineParamActive(engine, k)}
              onChange={(k, v) => setEngine({ ...engine, [k]: v })}
              extra={{
                "Hubraum und Verdichtung": (
                  <p className="text-caption text-muted-foreground">
                    {num(displacementCc(engine))} cm³ Hubraum, mittlere Kolbengeschwindigkeit{" "}
                    {num((engine.stroke * 8500) / 30000, 1)} m/s bei 8500/min
                  </p>
                ),
                "Ansaugung und Luft": (
                  <Choice
                    label="Luftführung"
                    value={engine.airbox ? "box" : "open"}
                    options={[
                      { value: "open", label: "Offene Trichter" },
                      { value: "box", label: "Airbox" },
                    ]}
                    onChange={(v) => setEngine({ ...engine, airbox: v === "box" })}
                  />
                ),
              }}
            />
          </Section>
        )}
        {view === "variants" && (
          <Section title="Varianten vergleichen">
            <VariantsPanel
              rows={rows}
              base={live.curve}
              shown={shown}
              onShownChange={setShown}
              currentId={vehicle.currentExhaustId}
              onLoad={loadVariant}
              onRename={(id, name) =>
                save({
                  exhaustVariants: savedVariants().map((v) => (v.id === id ? { ...v, name } : v)),
                })
              }
              onDelete={(id) =>
                save({
                  exhaustVariants: savedVariants().filter((v) => v.id !== id),
                  ...(vehicle.currentExhaustId === id ? { currentExhaustId: undefined } : {}),
                })
              }
              onSetCurrent={(id) => {
                const v = savedVariants().find((x) => x.id === id);
                return save({
                  currentExhaustId: id,
                  ...(v ? { currentEngineId: v.engineId } : {}),
                });
              }}
              onExport={() => exportExhaust({ engines, variants: entries.map((x) => x.variant) })}
              onImport={async (text) => {
                const r = mergeExhaustFile(vehicleRef.current, text, uid);
                await save({
                  engines: r.engines,
                  exhaustVariants: r.variants,
                  currentEngineId: vehicleRef.current.currentEngineId ?? r.engines[0]?.id,
                });
                const count = (n: number, one: string, many: string) =>
                  `${n} ${n === 1 ? one : many}`;
                return (
                  `${count(r.addedEngines, "Motor", "Motoren")} und ` +
                  `${count(r.addedVariants, "Variante", "Varianten")} importiert` +
                  `${r.skipped > 0 ? `, ${r.skipped} schon vorhanden` : ""}.`
                );
              }}
              measured={measured}
              measuredShown={measuredShown}
              onMeasuredChange={setPickedRuns}
            />
          </Section>
        )}
        {view === "sweep" && (
          <Section title="Ein Maß testen">
            <SweepPanel
              system={system}
              engine={engine}
              onApply={(s, e) => setDraft((d) => ({ ...d, system: s, engine: e }))}
            />
          </Section>
        )}

        <Section title="Was die Rechnung kann">
          <ul className="list-disc space-y-1 pl-4 text-caption text-muted-foreground">
            <li>
              Eindimensionale Gasdynamik für Vierzylinder-Sauger mit vier Ventilen je Zylinder und
              Zündfolge 1-3-4-2. Turbomotoren und andere Zylinderzahlen sind nicht abgebildet.
            </li>
            <li>
              Abgeglichen an gemessenen Volllastkurven eines BMW S14. Bei anderen Motoren stimmt
              eher die Richtung einer Änderung als der Betrag.
            </li>
            <li>
              Unterschiede unter etwa 10 PS oder 10 Nm sind nicht belastbar. Unter 4000/min ist das
              Modell am unsichersten. X-Rohre sind bisher nicht durch eine eigene Messung bestätigt.
            </li>
          </ul>
        </Section>
      </div>
    </div>
  );
}

function SaveFormFields({
  form,
  needsEngine,
  onChange,
  onSubmit,
  onCancel,
}: {
  form: SaveForm;
  needsEngine: boolean;
  onChange: (f: SaveForm) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const named = form.kind !== "variant" || form.name.trim() !== "";
  const engineNamed = !needsEngine || form.engineName.trim() !== "";
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (named && engineNamed) onSubmit();
      }}
    >
      {form.kind === "variant" && (
        <Field label="Name der Variante">
          <TextInput
            autoFocus
            maxLength={60}
            value={form.name}
            onChange={(e) => onChange({ ...form, name: e.target.value })}
            placeholder="z.B. 60er mit offenem X"
          />
        </Field>
      )}
      {needsEngine && (
        <Field
          label="Name des Motors"
          hint="Dieser Motor ist am Fahrzeug noch nicht gespeichert und wird mit angelegt."
        >
          <TextInput
            maxLength={60}
            value={form.engineName}
            onChange={(e) => onChange({ ...form, engineName: e.target.value })}
            placeholder="z.B. 2,3 l Rallye"
          />
        </Field>
      )}
      <div className="flex gap-2">
        <Button disabled={!named || !engineNamed}>Speichern</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}

function Status({ live }: { live: LiveCurve }) {
  const c = live.curve;
  const text = {
    preview: "Rechne …",
    exact: `Sofortkurve. Genaue Rechnung läuft: ${Math.round(live.progress * 100)} %`,
    done: live.seconds
      ? `Genaue Rechnung, in ${num(live.seconds, 1)} s gerechnet`
      : "Genaue Rechnung",
    failed: "Mit diesen Maßen läuft die genaue Rechnung nicht stabil. Gezeigt ist die Sofortkurve.",
  }[live.phase];
  return (
    <div>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <span className="text-caption text-muted-foreground">
          <b className="text-title tabular-nums text-foreground">{c ? num(c.peakPs) : "—"} PS</b>
          {c && ` bei ${num(c.peakPsRpm)}/min`}
        </span>
        <span className="text-caption text-muted-foreground">
          <b className="text-title tabular-nums text-foreground">{c ? num(c.peakNm) : "—"} Nm</b>
          {c && ` bei ${num(c.peakNmRpm)}/min`}
        </span>
      </div>
      <p role="status" className="mt-1 min-h-[18px] text-caption text-muted-foreground">
        {text}
      </p>
      <div className="mt-1 h-1 overflow-hidden rounded-sm bg-muted" aria-hidden="true">
        <div
          className="h-full bg-primary"
          style={{
            width: `${live.phase === "done" ? 100 : live.phase === "exact" ? live.progress * 100 : 0}%`,
          }}
        />
      </div>
    </div>
  );
}

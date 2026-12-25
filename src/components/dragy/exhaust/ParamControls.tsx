import { Minus, Plus } from "lucide-react";
import { formatParam, num, type ParamDef, type ParamGroup } from "@/lib/dragy/exhaust/model";
import { Collapsible } from "../ui";

const round = (v: number) => +v.toFixed(3);

function ParamSlider<K extends string>({
  param,
  value,
  onChange,
}: {
  param: ParamDef<K>;
  value: number;
  onChange: (v: number) => void;
}) {
  const clamp = (v: number) => round(Math.min(param.max, Math.max(param.min, v)));
  const text = formatParam(param, value);
  const btn =
    "flex h-11 w-11 flex-none items-center justify-center rounded-md border border-input text-foreground transition-ui hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40";
  return (
    <div className="py-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-caption text-muted-foreground">{param.label}</span>
        <span className="flex-none text-body font-medium tabular-nums text-foreground">{text}</span>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <button
          type="button"
          className={btn}
          disabled={value <= param.min}
          onClick={() => onChange(clamp(value - param.nudge))}
          aria-label={`${param.label} kleiner`}
        >
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        <input
          type="range"
          className="h-11 min-w-0 flex-1 accent-primary"
          min={param.min}
          max={param.max}
          step={param.step}
          value={value}
          onChange={(e) => onChange(clamp(+e.target.value))}
          aria-label={param.label}
          aria-valuetext={text}
        />
        <button
          type="button"
          className={btn}
          disabled={value >= param.max}
          onClick={() => onChange(clamp(value + param.nudge))}
          aria-label={`${param.label} größer`}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function ParamGroups<K extends string>({
  groups,
  prefix,
  valueOf,
  active,
  onChange,
  extra,
}: {
  groups: ParamGroup<K>[];
  prefix: string;
  valueOf: (key: K) => number;
  active: (key: K) => boolean;
  onChange: (key: K, v: number) => void;
  /** Zusätzliches oben in einer Gruppe, nach deren Titel. */
  extra?: Record<string, React.ReactNode>;
}) {
  return (
    <>
      {groups.map((g) => (
        <Collapsible
          key={g.title}
          title={g.title}
          defaultOpen={g.open}
          persistKey={`${prefix}.${g.title}`}
        >
          {extra?.[g.title]}
          {g.params
            .filter((p) => active(p.key))
            .map((p) => (
              <ParamSlider
                key={p.key}
                param={p}
                value={valueOf(p.key)}
                onChange={(v) => onChange(p.key, v)}
              />
            ))}
        </Collapsible>
      ))}
    </>
  );
}

/** Auswahl aus wenigen festen Möglichkeiten. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="py-2">
      <div className="mb-1 text-caption text-muted-foreground">{label}</div>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={o.value === value}
            onClick={() => onChange(o.value)}
            className={`min-h-11 rounded px-3 text-caption ${
              o.value === value
                ? "bg-primary text-primary-foreground"
                : "bg-secondary text-foreground"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Zahl mit Vorzeichen, für Abweichungen. */
export function signed(v: number, digits = 0): string {
  const r = +v.toFixed(digits);
  return r === 0 ? "±0" : `${r > 0 ? "+" : "−"}${num(Math.abs(r), digits)}`;
}

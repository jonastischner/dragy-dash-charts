import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { toLocal } from "@/lib/stages/geo";
import { fmtNum } from "./format";

/**
 * Feste Plätze je Lauf, Reihenfolge auf Farbfehlsichtigkeit geprüft (Blau, Orange,
 * Grün, Violett). Ab dem dritten Lauf trägt zusätzlich das Strichmuster.
 */
export const RUN_STYLE = [
  { color: "var(--chart-1)", dash: undefined },
  { color: "var(--chart-3)", dash: undefined },
  { color: "var(--chart-2)", dash: "7 4" },
  { color: "var(--chart-4)", dash: "2 4" },
] as const;

export function RunKey({ slot }: { slot: number }) {
  const st = RUN_STYLE[slot % 4];
  return (
    <svg width="22" height="10" aria-hidden="true" className="flex-none">
      <line
        x1="1"
        x2="21"
        y1="5"
        y2="5"
        stroke={st.color}
        strokeWidth="3"
        strokeDasharray={st.dash}
      />
    </svg>
  );
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export interface ChartSeries {
  id: string;
  label: string;
  slot: number;
  y: number[];
}

/** Index des letzten x <= v. */
export function indexAt(x: number[], v: number): number {
  let lo = 0;
  let hi = x.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (x[m] <= v) lo = m + 1;
    else hi = m;
  }
  return Math.max(0, lo - 1);
}

export function valueAt(x: number[], y: number[], v: number): number {
  const i = indexAt(x, v);
  if (i >= x.length - 1) return y[x.length - 1];
  const u = (v - x[i]) / (x[i + 1] - x[i] || 1);
  return y[i] + (y[i + 1] - y[i]) * Math.max(0, Math.min(1, u));
}

function ticksFor(lo: number, hi: number, n: number): number[] {
  const raw = (hi - lo) / Math.max(1, n);
  if (!(raw > 0)) return [lo];
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-6; k++)
    out.push(Number((k * step).toPrecision(12)));
  return out;
}

/** Je Bildpunkt kleinster und größter Wert: 15.000 Punkte bleiben flüssig, Spitzen sichtbar. */
function linePath(
  x: number[],
  y: number[],
  i0: number,
  i1: number,
  sx: (v: number) => number,
  sy: (v: number) => number,
  px: number,
): string {
  const n = i1 - i0 + 1;
  const every = Math.max(1, Math.floor(n / (px * 1.5)));
  let d = "";
  let pen = false;
  const put = (i: number) => {
    if (!Number.isFinite(y[i])) {
      pen = false;
      return;
    }
    d += `${pen ? "L" : "M"}${sx(x[i]).toFixed(1)} ${sy(y[i]).toFixed(1)}`;
    pen = true;
  };
  for (let i = i0; i <= i1; i += every) {
    if (every === 1) {
      put(i);
      continue;
    }
    let a = i;
    let b = i;
    for (let k = i; k < Math.min(i1 + 1, i + every); k++) {
      if (y[k] < y[a]) a = k;
      if (y[k] > y[b]) b = k;
    }
    put(Math.min(a, b));
    if (a !== b) put(Math.max(a, b));
  }
  return d;
}

const PAD = { l: 44, r: 10, t: 10, b: 24 };

/** Linien über der Strecke in Metern. Mehrere Diagramme teilen sich den Cursor. */
export const DistanceChart = memo(function DistanceChart({
  title,
  unit,
  x,
  series,
  range,
  cursor,
  onCursor,
  height = 200,
  decimals = 0,
  signed,
}: {
  title: string;
  unit: string;
  x: number[];
  series: ChartSeries[];
  /** Sichtbarer Ausschnitt in m. */
  range?: [number, number] | null;
  cursor: number | null;
  onCursor: (m: number | null) => void;
  height?: number;
  decimals?: number;
  /** Differenz: Nulllinie, Vorzeichen, Mindestbereich um null. */
  signed?: boolean;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const clip = useId();
  const total = x[x.length - 1] ?? 1;
  const [x0, x1] = range ?? [0, total];
  const iw = Math.max(1, w - PAD.l - PAD.r);
  const ih = height - PAD.t - PAD.b;
  const named = series.length > 1 || !!signed;

  const geo = useMemo(() => {
    const i0 = Math.max(0, indexAt(x, x0));
    const i1 = Math.min(x.length - 1, indexAt(x, x1) + 1);
    let lo = signed ? -0.2 : Infinity;
    let hi = signed ? 0.2 : -Infinity;
    for (const s of series)
      for (let i = i0; i <= i1; i++) {
        const v = s.y[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    if (!Number.isFinite(lo)) [lo, hi] = [0, 1];
    const pad = (hi - lo || 1) * 0.06;
    hi += pad;
    lo = !signed && lo < 0.25 * hi ? 0 : lo - pad;
    const sx = (v: number) => PAD.l + ((v - x0) / (x1 - x0 || 1)) * iw;
    const sy = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * ih;
    return {
      sx,
      sy,
      yTicks: ticksFor(lo, hi, 4),
      xTicks: ticksFor(x0 / 1000, x1 / 1000, Math.max(2, Math.floor(iw / 48))),
      paths: series.map((s) => linePath(x, s.y, i0, i1, sx, sy, iw)),
    };
  }, [x, series, x0, x1, iw, ih, signed]);

  const move = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
    onCursor(x0 + u * (x1 - x0));
  };
  const show = cursor !== null && cursor >= x0 && cursor <= x1;
  const fmt = (v: number, d = decimals) =>
    !Number.isFinite(v)
      ? "–"
      : signed
        ? `${v > 0.0005 ? "+" : v < -0.0005 ? "−" : ""}${fmtNum(Math.abs(v), d)}`
        : fmtNum(v, d);
  const tickDec = Math.max(
    0,
    ...geo.yTicks.map((t) => Math.min(2, String(t).split(".")[1]?.length ?? 0)),
  );

  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
        <span className="text-caption font-semibold text-foreground">
          {title} <span className="font-normal text-muted-foreground">({unit})</span>
        </span>
        {series.map((s) => (
          <span
            key={s.id}
            className="inline-flex items-center gap-1.5 text-caption text-muted-foreground"
          >
            {named && <RunKey slot={s.slot} />}
            {named && s.label}
            {show && (
              <b className="tabular-nums text-foreground">
                {fmt(valueAt(x, s.y, cursor), signed ? 2 : decimals)}
              </b>
            )}
          </span>
        ))}
      </figcaption>
      <div ref={ref} className="w-full">
        {w > 0 && (
          <svg
            width={w}
            height={height}
            role="img"
            aria-label={`${title} über der Strecke`}
            className="block select-none"
          >
            <defs>
              <clipPath id={clip}>
                <rect x={PAD.l} y={0} width={iw} height={height - PAD.b} />
              </clipPath>
            </defs>
            {geo.yTicks.map((t) => (
              <g key={t}>
                <line
                  x1={PAD.l}
                  x2={w - PAD.r}
                  y1={geo.sy(t)}
                  y2={geo.sy(t)}
                  stroke="var(--border)"
                  strokeWidth={1}
                />
                <text
                  x={PAD.l - 6}
                  y={geo.sy(t) + 4}
                  textAnchor="end"
                  fontSize={12}
                  fill="var(--muted-foreground)"
                  className="tabular-nums"
                >
                  {fmt(t, tickDec)}
                </text>
              </g>
            ))}
            {geo.xTicks.map((t, i) => (
              <text
                key={t}
                x={geo.sx(t * 1000)}
                y={height - 6}
                textAnchor="middle"
                fontSize={12}
                fill="var(--muted-foreground)"
              >
                {t.toLocaleString("de-DE")}
                {i === 0 ? " km" : ""}
              </text>
            ))}
            {signed && (
              <line
                x1={PAD.l}
                x2={w - PAD.r}
                y1={geo.sy(0)}
                y2={geo.sy(0)}
                stroke="var(--muted-foreground)"
                strokeWidth={1.5}
              />
            )}
            <g clipPath={`url(#${clip})`}>
              {geo.paths.map((d, i) => (
                <path
                  key={series[i].id}
                  d={d}
                  fill="none"
                  stroke={RUN_STYLE[series[i].slot % 4].color}
                  strokeDasharray={RUN_STYLE[series[i].slot % 4].dash}
                  strokeWidth={2}
                  strokeLinejoin="round"
                />
              ))}
            </g>
            {show && (
              <g pointerEvents="none">
                <line
                  x1={geo.sx(cursor)}
                  x2={geo.sx(cursor)}
                  y1={PAD.t}
                  y2={PAD.t + ih}
                  stroke="var(--foreground)"
                  strokeWidth={1}
                />
                {series.map((s) => {
                  const v = valueAt(x, s.y, cursor);
                  return Number.isFinite(v) ? (
                    <circle
                      key={s.id}
                      cx={geo.sx(cursor)}
                      cy={geo.sy(v)}
                      r={5}
                      fill={RUN_STYLE[s.slot % 4].color}
                      stroke="var(--card)"
                      strokeWidth={2}
                    />
                  ) : null;
                })}
              </g>
            )}
            <rect
              x={PAD.l}
              y={0}
              width={iw}
              height={height}
              fill="transparent"
              style={{ touchAction: "pan-y", cursor: "crosshair" }}
              onPointerMove={move}
              onPointerDown={move}
            />
          </svg>
        )}
      </div>
    </figure>
  );
});

// --------------------------------------------------------------------- Karte

export interface MapLine {
  lat: number[];
  lon: number[];
}
export interface MapPiece {
  from: number;
  to: number;
  color: string;
  width: number;
}
export interface MapDot {
  id: string;
  lat: number;
  lon: number;
  color: string;
}

/** Strecke aus GPS-Punkten, ohne Kartendienst: funktioniert ohne Netz. */
export const TrackMap = memo(function TrackMap({
  line,
  pieces,
  dots = [],
  focus,
  height: maxHeight = 280,
  gates,
  onPick,
  label,
}: {
  line: MapLine;
  pieces?: MapPiece[];
  dots?: MapDot[];
  /** Ausschnitt als Index-Bereich der Linie. */
  focus?: [number, number] | null;
  height?: number;
  gates?: Array<{ lat: number; lon: number; label: string }>;
  /** Antippen liefert den nächstgelegenen Index der Linie. */
  onPick?: (index: number) => void;
  label: string;
}) {
  const [ref, w] = useWidth<HTMLDivElement>();
  // Flache Strecken brauchen keine hohe Karte; beim Zoomen bleibt sie ruhig stehen.
  const height = useMemo(() => {
    const lat = line.lat.filter(Number.isFinite);
    const lon = line.lon.filter(Number.isFinite);
    if (!w || lat.length < 2) return maxHeight;
    const span = (a: number[]) =>
      a.reduce((m, v) => Math.max(m, v), -Infinity) - a.reduce((m, v) => Math.min(m, v), Infinity);
    const wide = span(lon) * Math.cos((lat[0] * Math.PI) / 180);
    const need = (span(lat) / Math.max(1e-9, wide)) * (w - 60) + 80;
    return Math.round(Math.min(maxHeight, Math.max(200, need)));
  }, [line, w, maxHeight]);
  const f0 = focus?.[0];
  const f1 = focus?.[1];
  const g = useMemo(() => {
    const ok = line.lat.map((_, i) => i).filter((i) => Number.isFinite(line.lat[i]));
    if (!ok.length || !w) return null;
    const f = toLocal(line.lat[ok[0]], line.lon[ok[0]]);
    const X = line.lon.map((v) => f.x(v));
    const Y = line.lat.map((v, i) => f.y(line.lon[i], v));
    let [ax, bx, ay, by] = [Infinity, -Infinity, Infinity, -Infinity];
    const inView = f0 !== undefined && f1 !== undefined ? ok.filter((i) => i >= f0 && i <= f1) : ok;
    for (const i of inView.length ? inView : ok) {
      ax = Math.min(ax, X[i]);
      bx = Math.max(bx, X[i]);
      ay = Math.min(ay, Y[i]);
      by = Math.max(by, Y[i]);
    }
    const pad = 30;
    const k = Math.min(
      (w - 2 * pad) / Math.max(20, bx - ax),
      (height - 2 * pad) / Math.max(20, by - ay),
    );
    const ox = w / 2 - ((ax + bx) / 2) * k;
    const oy = height / 2 + ((ay + by) / 2) * k;
    const px = X.map((v) => ox + v * k);
    const py = Y.map((v) => oy - v * k);
    const path = (a: number, b: number) => {
      let d = "";
      let pen = false;
      let lx = 0;
      let ly = 0;
      for (let i = a; i <= b; i++) {
        if (!Number.isFinite(px[i])) {
          pen = false;
          continue;
        }
        if (pen && i < b && Math.hypot(px[i] - lx, py[i] - ly) < 1.2) continue;
        d += `${pen ? "L" : "M"}${px[i].toFixed(1)} ${py[i].toFixed(1)}`;
        [lx, ly, pen] = [px[i], py[i], true];
      }
      return d;
    };
    return {
      px,
      py,
      path,
      k,
      at: (lat: number, lon: number) => [ox + f.x(lon) * k, oy - f.y(lon, lat) * k] as const,
    };
  }, [line, w, height, f0, f1]);

  const base = useMemo(() => g?.path(0, line.lat.length - 1) ?? "", [g, line]);
  const parts = useMemo(
    () => (g && pieces ? pieces.map((p) => ({ ...p, d: g.path(p.from, p.to) })) : []),
    [g, pieces],
  );
  const pick = useCallback(
    (e: PointerEvent<SVGSVGElement>) => {
      if (!g || !onPick) return;
      const box = e.currentTarget.getBoundingClientRect();
      const mx = e.clientX - box.left;
      const my = e.clientY - box.top;
      let best = -1;
      let bd = 40 * 40;
      for (let i = 0; i < g.px.length; i++) {
        const d = (g.px[i] - mx) ** 2 + (g.py[i] - my) ** 2;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      if (best >= 0) onPick(best);
    },
    [g, onPick],
  );

  const scale = g
    ? ([5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((m) => m * g.k > 48) ?? 10000)
    : 0;
  return (
    <div ref={ref} className="w-full overflow-hidden rounded-md bg-elevated" style={{ height }}>
      {g && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label={label}
          className="block"
          style={{ touchAction: "pan-y", cursor: onPick ? "pointer" : undefined }}
          onPointerDown={onPick ? pick : undefined}
        >
          <path
            d={base}
            fill="none"
            stroke="color-mix(in oklab, var(--muted-foreground) 45%, transparent)"
            strokeWidth={pieces ? 7 : 4}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={pieces ? 0.3 : 1}
          />
          {parts.map((p) => (
            <path
              key={p.from}
              d={p.d}
              fill="none"
              stroke={p.color}
              strokeWidth={p.width}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
          {gates?.map((q) => {
            const [x, y] = g.at(q.lat, q.lon);
            const left = x > w - 90;
            return (
              <g key={q.label}>
                <circle
                  cx={x}
                  cy={y}
                  r={5}
                  fill="var(--foreground)"
                  stroke="var(--card)"
                  strokeWidth={2}
                />
                <text
                  x={left ? x - 10 : x + 10}
                  y={y + 4}
                  textAnchor={left ? "end" : "start"}
                  fontSize={13}
                  fontWeight={600}
                  fill="var(--foreground)"
                  stroke="var(--elevated)"
                  strokeWidth={4}
                  paintOrder="stroke"
                >
                  {q.label}
                </text>
              </g>
            );
          })}
          {dots.map((d) => {
            if (!Number.isFinite(d.lat)) return null;
            const [x, y] = g.at(d.lat, d.lon);
            return (
              <circle
                key={d.id}
                cx={x}
                cy={y}
                r={7}
                fill={d.color}
                stroke="var(--card)"
                strokeWidth={2.5}
                pointerEvents="none"
              />
            );
          })}
          <g transform={`translate(12 ${height - 12})`} pointerEvents="none">
            <path
              d={`M0 -5V0H${(scale * g.k).toFixed(1)}V-5`}
              fill="none"
              stroke="var(--muted-foreground)"
              strokeWidth={1.5}
            />
            <text x={4} y={-7} fontSize={12} fill="var(--muted-foreground)">
              {scale >= 1000 ? `${scale / 1000} km` : `${scale} m`}
            </text>
          </g>
        </svg>
      )}
    </div>
  );
});

/** Tempo-Färbung: ein Farbton, heller = langsamer. */
export function speedPieces(kmh: number[], step = 4): MapPiece[] {
  const v = kmh.filter((x) => Number.isFinite(x) && x > 5).sort((a, b) => a - b);
  const lo = v[Math.floor(v.length * 0.03)] ?? 0;
  const hi = v[Math.floor(v.length * 0.97)] ?? 1;
  const out: MapPiece[] = [];
  let last: { level: number; piece: MapPiece } | null = null;
  for (let i = 0; i + 1 < kmh.length; i += step) {
    const to = Math.min(kmh.length - 1, i + step);
    if (!Number.isFinite(kmh[i])) {
      last = null;
      continue;
    }
    const level = Math.round(Math.max(0, Math.min(1, (kmh[i] - lo) / (hi - lo || 1))) * 5);
    if (last && last.level === level) {
      last.piece.to = to;
      continue;
    }
    const piece: MapPiece = {
      from: i,
      to,
      color: `color-mix(in oklab, var(--chart-1) ${20 + level * 16}%, var(--neutral-200))`,
      width: 5,
    };
    out.push(piece);
    last = { level, piece };
  }
  return out;
}

/** Gewinn/Verlust gegen die Basis: Farbe UND Strichstärke, damit es ohne Farbsehen lesbar ist. */
export function deltaPieces(x: number[], deltaMs: number[], windowM = 100): MapPiece[] {
  const out: MapPiece[] = [];
  let last: { level: number; piece: MapPiece } | null = null;
  let i = 0;
  while (i + 1 < x.length) {
    let j = i + 1;
    while (j + 1 < x.length && x[j] - x[i] < windowM) j++;
    const slope = (deltaMs[j] - deltaMs[i]) / Math.max(1, x[j] - x[i]); // ms je m
    if (Number.isFinite(slope)) {
      const a = Math.abs(slope);
      const level = a < 0.5 ? 0 : (a < 1.5 ? 1 : 2) * Math.sign(slope);
      if (last && last.level === level) last.piece.to = j;
      else {
        const tone = level > 0 ? "var(--destructive)" : "var(--success)";
        const piece: MapPiece = {
          from: i,
          to: j,
          color:
            level === 0
              ? "color-mix(in oklab, var(--muted-foreground) 45%, transparent)"
              : Math.abs(level) === 1
                ? `color-mix(in oklab, ${tone} 60%, var(--neutral-200))`
                : tone,
          width: level > 1 ? 8 : level === 1 ? 6 : level === 0 ? 3.5 : 5,
        };
        out.push(piece);
        last = { level, piece };
      }
    } else last = null;
    i = j;
  }
  return out;
}

/** Höchstens eine Cursor-Aktualisierung je Bild. */
export function useCursor(): [number | null, (m: number | null) => void] {
  const [c, setC] = useState<number | null>(null);
  const raf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  const set = useCallback((m: number | null) => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setC(m));
  }, []);
  return [c, set];
}

export const LegendRow = ({ children }: { children: ReactNode }) => (
  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-caption text-muted-foreground">
    {children}
  </div>
);

export const Swatch = ({ color, h = 5 }: { color: string; h?: number }) => (
  <span
    aria-hidden="true"
    className="mr-1.5 inline-block w-5 rounded-full align-middle"
    style={{ background: color, height: h }}
  />
);

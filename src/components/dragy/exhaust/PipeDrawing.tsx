import { useEffect, useRef, useState } from "react";
import type { ExhaustSystem } from "@/lib/dragy/types";
import { num, resolveSystem } from "@/lib/dragy/exhaust/model";

const H = 132;
const HEAD = 620; // Platz für den Krümmer links vom Flansch, mm
const LEFT = 16; // Rand für die Zylindernummern

/** Draufsicht der Anlage: Längen maßstäblich, Durchmesser überhöht. */
export function PipeDrawing({ system }: { system: ExhaustSystem }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(340);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(240, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const s = resolveSystem(system);
  const end = Math.max(3400, s.totalLength) + 60;
  const X = (mm: number) => LEFT + ((mm + HEAD) / (end + HEAD)) * (w - LEFT - 6);
  const mid = 54;
  const gap = 18;
  const dia = (d: number) => d * 0.22;
  const manifold = "var(--chart-5)";
  const secondary = "var(--chart-3)";
  const joint = "var(--chart-1)";
  const rear = "var(--neutral-400)";

  const pipes: Array<{ d: string; width: number; color: string }> = [];
  const add = (d: string, width: number, color: string) =>
    pipes.push({ d, width: dia(width), color });

  // Reihenfolge im Bild von oben: 1 und 4 in den oberen Strang, 2 und 3 unten.
  const cylinders = [
    { n: 1, len: s.primary1, y: -42, side: -1 },
    { n: 4, len: s.primary4, y: -24, side: -1 },
    { n: 3, len: s.primary3, y: 24, side: 1 },
    { n: 2, len: s.primary2, y: 42, side: 1 },
  ];
  for (const c of cylinders) {
    const stub = c.side < 0 ? s.stub14 : s.stub23;
    const from = -stub - Math.min(c.len, HEAD - stub - 40) * 0.9;
    const bend = from + (-stub - from) * 0.55;
    add(
      `M${X(from)} ${mid + c.y}C${X(bend)} ${mid + c.y} ${X(bend)} ${mid + c.side * gap} ${X(-stub)} ${mid + c.side * gap}`,
      s.primaryDia,
      manifold,
    );
  }
  for (const side of [-1, 1]) {
    const y = mid + side * gap;
    add(`M${X(side < 0 ? -s.stub14 : -s.stub23)} ${y}H${X(0)}`, s.stubDia, manifold);
    if (s.junction === "collector") {
      const out = s.junctionPos + s.collectorLength;
      add(
        `M${X(0)} ${y}H${X(s.junctionPos - 90)}L${X(s.junctionPos)} ${mid + side * 4}`,
        s.secondaryDia,
        secondary,
      );
      add(`M${X(out)} ${mid + side * 4}L${X(out + 90)} ${y}H${X(s.totalLength)}`, s.tailDia, rear);
    } else {
      // Beim offenen X laufen die Rohre ineinander, beim Fenster-X berühren sie sich.
      const near = mid + side * dia(s.atXDia) * (s.junction === "windowX" ? 0.5 : 0.18);
      const run = Math.min(130, s.junctionPos - 20);
      const a = s.junctionPos;
      add(
        `M${X(0)} ${y}H${X(a - run)}C${X(a - run / 2)} ${y} ${X(a - run / 2)} ${near} ${X(a)} ${near}`,
        s.secondaryDia,
        secondary,
      );
      add(
        `M${X(a)} ${near}C${X(a + 65)} ${near} ${X(a + 65)} ${y} ${X(a + 130)} ${y}H${X(s.mufflerPos)}`,
        s.afterXDia,
        secondary,
      );
      add(`M${X(s.mufflerPos)} ${y}H${X(s.totalLength)}`, s.tailDia, rear);
    }
  }
  if (s.junction === "collector") {
    add(
      `M${X(s.junctionPos)} ${mid}H${X(s.junctionPos + s.collectorLength)}`,
      s.collectorDia,
      joint,
    );
  }

  const rearMuffler = Math.max(s.totalLength - 1000, s.mufflerPos + 450);
  const marks: Array<{ at: number; text: string; anchor: "start" | "middle" | "end" }> = [
    { at: 0, text: "Flansch", anchor: "end" },
    { at: s.junctionPos, text: num(s.junctionPos), anchor: "middle" },
    { at: s.mufflerPos, text: `Topf ${num(s.mufflerPos)}`, anchor: "middle" },
    { at: s.totalLength, text: `${num(s.totalLength)} mm`, anchor: "end" },
  ];
  // Beschriftungen, die sich überlappen würden, weglassen (Enden haben Vorrang).
  const shown = marks.filter((m, i) => {
    if (i === 1) return X(m.at) - X(0) > 22;
    if (i === 2) return X(m.at) - X(s.junctionPos) > 56 && X(s.totalLength) - X(m.at) > 96;
    return true;
  });

  return (
    <div ref={ref} className="w-full">
      <svg
        width={w}
        height={H}
        role="img"
        aria-label={`Abgasanlage in der Draufsicht: Zusammenführung ${num(s.junctionPos)} mm, Vortöpfe ${num(s.mufflerPos)} mm, Ende ${num(s.totalLength)} mm hinter dem Flansch`}
      >
        {pipes.map((p, i) => (
          <path
            key={i}
            d={p.d}
            fill="none"
            stroke={p.color}
            strokeWidth={p.width}
            strokeLinejoin="round"
          />
        ))}
        {s.junction !== "collector" && (
          <ellipse
            cx={X(s.junctionPos)}
            cy={mid}
            rx={s.junction === "windowX" ? 5 : 8}
            ry={s.junction === "windowX" ? 3 : 8}
            fill={joint}
          />
        )}
        {[-1, 1].map((side) => (
          <rect
            key={side}
            x={X(s.mufflerPos)}
            y={mid + side * gap - 12}
            width={X(s.mufflerPos + 430) - X(s.mufflerPos)}
            height={24}
            rx={6}
            fill={rear}
          />
        ))}
        <rect
          x={X(rearMuffler)}
          y={mid - gap - 14}
          width={Math.max(6, X(s.totalLength - 450) - X(rearMuffler))}
          height={2 * gap + 28}
          rx={8}
          fill={rear}
        />
        <rect
          x={X(0) - 2}
          y={mid - gap - 12}
          width={4}
          height={2 * gap + 24}
          fill="var(--foreground)"
        />
        {cylinders.map((c) => {
          const stub = c.side < 0 ? s.stub14 : s.stub23;
          const from = -stub - Math.min(c.len, HEAD - stub - 40) * 0.9;
          return (
            <text
              key={c.n}
              x={X(from) - 6}
              y={mid + c.y + 4}
              textAnchor="end"
              fontSize={13}
              fill="var(--muted-foreground)"
            >
              {c.n}
            </text>
          );
        })}
        {shown.map((m) => (
          <g key={m.text}>
            <line x1={X(m.at)} x2={X(m.at)} y1={mid + gap + 16} y2={H - 20} stroke="var(--input)" />
            <text
              x={X(m.at)}
              y={H - 5}
              textAnchor={m.anchor}
              fontSize={13}
              fill="var(--muted-foreground)"
            >
              {m.text}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

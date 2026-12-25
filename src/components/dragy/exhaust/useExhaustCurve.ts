import { useEffect, useRef, useState } from "react";
import type { EngineSpec, ExhaustSystem } from "@/lib/dragy/types";
import { comboKey, type ExhaustCurve } from "@/lib/dragy/exhaust/model";
import { exhaustSolver } from "@/lib/dragy/exhaust/solver";

export type SolvePhase = "preview" | "exact" | "done" | "failed";

export interface LiveCurve {
  curve: ExhaustCurve | null;
  phase: SolvePhase;
  /** Fortschritt der genauen Rechnung, 0–1. */
  progress: number;
  /** Rechenzeit der genauen Kurve, null bei schon bekannten Ergebnissen. */
  seconds: number | null;
}

/**
 * Rechnet die Kurve zur aktuellen Einstellung: beim Schieben eines Reglers
 * laufend Sofortkurven, nach kurzer Ruhe die genaue Rechnung.
 */
export function useExhaustCurve(system: ExhaustSystem, engine: EngineSpec): LiveCurve {
  const [live, setLive] = useState<LiveCurve>({
    curve: null,
    phase: "preview",
    progress: 0,
    seconds: null,
  });
  const key = comboKey(system, engine);
  const latest = useRef({ system, engine, key });
  latest.current = { system, engine, key };
  const mounted = useRef(false);
  const busy = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { system: s, engine: e } = latest.current;

    const showExact = () => {
      const curve = exhaustSolver.peekExact(s, e);
      if (curve) setLive({ curve, phase: "done", progress: 1, seconds: null });
      return !!curve;
    };
    const solveExact = async () => {
      const t0 = performance.now();
      const curve = await exhaustSolver.exact(
        s,
        e,
        1,
        () => stale,
        (progress) => !stale && setLive((l) => ({ ...l, progress })),
      );
      if (stale) return;
      const seconds = (performance.now() - t0) / 1000;
      setLive((l) =>
        curve
          ? { curve, phase: "done", progress: 1, seconds }
          : { ...l, phase: "failed", progress: 0 },
      );
    };
    const solve = async () => {
      if (stale || showExact()) return;
      setLive((l) => ({ ...l, phase: "preview", progress: 0 }));
      // Eine laufende Sofortrechnung wird zu Ende gebracht, nicht abgebrochen:
      // sonst bliebe die Kurve stehen, solange der Regler in Bewegung ist.
      while (busy.current) {
        await new Promise((r) => setTimeout(r, 15));
        if (stale) return;
      }
      busy.current = true;
      const curve = await exhaustSolver.preview(s, e, 0, () => !mounted.current);
      busy.current = false;
      if (!mounted.current) return;
      if (curve) setLive((l) => (l.phase === "done" && stale ? l : { ...l, curve }));
      if (stale) return;
      setLive((l) => ({ ...l, phase: "exact", progress: 0, seconds: null }));
      timer = setTimeout(solveExact, 250);
    };
    solve();

    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key]);

  return live;
}

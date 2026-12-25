// Gemessene Leistungs-Läufe eines Fahrzeugs als Vergleichskurven für den
// Auspuff-Simulator – GPS-Läufe wie importierte Prüfstandskurven.

import { sessionModule } from "../modules";
import { segmentSamples } from "../physics";
import type { Segment, Session, Vehicle } from "../types";
import { makeCurve, smooth121, type ExhaustCurve } from "./model";

export interface MeasuredRun {
  id: string;
  name: string;
  curve: ExhaustCurve;
}

/**
 * Motordrehmoment je Lauf in 100er-Drehzahlschritten, stärkster Lauf zuerst.
 * alphaFor liefert den Faktor der eingestellten Normkorrektur.
 */
export function measuredRuns(
  vehicle: Vehicle,
  sessions: Session[],
  segments: Segment[],
  alphaFor: (s: Session, g: Segment) => number,
): MeasuredRun[] {
  const out: MeasuredRun[] = [];
  for (const s of sessions) {
    if (s.vehicleId !== vehicle.id || sessionModule(s) !== "power") continue;
    for (const g of segments) {
      if (g.sessionId !== s.id) continue;
      const alpha = alphaFor(s, g);
      const bins = new Map<number, { sum: number; n: number }>();
      for (const p of segmentSamples(s, g, vehicle)) {
        if (!(p.rpm >= 1500 && p.rpm <= 9500) || !Number.isFinite(p.torqueEngineNm)) continue;
        const key = Math.round(p.rpm / 100) * 100;
        const b = bins.get(key) ?? { sum: 0, n: 0 };
        b.sum += p.torqueEngineNm * alpha;
        b.n += 1;
        bins.set(key, b);
      }
      if (bins.size < 5) continue;
      const rpm = [...bins.keys()].sort((a, b) => a - b);
      const nm = smooth121(rpm.map((r) => bins.get(r)!.sum / bins.get(r)!.n));
      out.push({ id: g.id, name: `${s.name} · ${g.name}`, curve: makeCurve(rpm, nm, true) });
    }
  }
  return out.sort((a, b) => b.curve.peakPs - a.curve.peakPs);
}

// Kleine Helfer für Ein-/Ausgabe (DOM-frei).
import { bearingDeg as geoBearing, haversineM } from "../geo";
import type { GpsSample } from "../types";

/** Quellen ohne Genauigkeitsangabe (VBO, GPX): vorsichtige, typische Werte statt Schein-Präzision. */
export const UNKNOWN_HACC_M = 2.5;
export const UNKNOWN_SACC_MS = 0.3;

export const DAY_MS = 86_400_000;

const RAD = Math.PI / 180;

export const distM = (aLat: number, aLon: number, bLat: number, bLon: number): number =>
  haversineM({ lat: aLat, lon: aLon }, { lat: bLat, lon: bLon });

/** Kurs von a nach b, 0–360°. */
export const bearingDeg = (aLat: number, aLon: number, bLat: number, bLon: number): number =>
  geoBearing({ lat: aLat, lon: aLon }, { lat: bLat, lon: bLon });

/** Punkt um dist m in Richtung headingDeg verschieben. */
export function movePoint(lat: number, lon: number, headingDeg: number, dist: number) {
  const d = dist / 6_371_008.8 / RAD;
  return {
    lat: lat + d * Math.cos(headingDeg * RAD),
    lon: lon + (d * Math.sin(headingDeg * RAD)) / Math.cos(lat * RAD),
  };
}

export const pad = (n: number, len = 2) => String(Math.trunc(n)).padStart(len, "0");

export function newId(prefix = ""): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  const id =
    c && typeof c.randomUUID === "function"
      ? c.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  return prefix + id;
}

/** Dateiname ohne Sonderzeichen, Umlaute lesbar umgeschrieben. */
export function safeFileName(s: string): string {
  return (
    ascii(s)
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^[_.]+|_+$/g, "")
      .slice(0, 80) || "wp"
  );
}

/** Reines ASCII: VBO-Leser sind sich bei der Zeichenkodierung nicht einig. */
export function ascii(s: string): string {
  return s
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae")
    .replace(/Ö/g, "Oe")
    .replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[^\x20-\x7e]/g, "");
}

/** Fehlende Tempi/Kurse aus Position und Zeit ergänzen (GPX ohne Erweiterungen). */
export function fillMotion(samples: GpsSample[], hasSpeed: boolean, hasHeading: boolean): void {
  if ((hasSpeed && hasHeading) || samples.length < 2) return;
  const n = samples.length;
  const speed = new Float64Array(n);
  const head = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = samples[Math.max(0, i - 1)];
    const b = samples[Math.min(n - 1, i + 1)];
    const dt = (b.tMs - a.tMs) / 1000;
    const d = distM(a.lat, a.lon, b.lat, b.lon);
    speed[i] = dt > 0 ? d / dt : 0;
    // Im Stand würde der Kurs nur Rauschen zeigen: letzten Wert halten.
    head[i] = d > 0.3 ? bearingDeg(a.lat, a.lon, b.lat, b.lon) : i > 0 ? head[i - 1] : 0;
  }
  for (let i = 0; i < n; i++) {
    if (!hasSpeed) samples[i].speedMs = speed[i];
    if (!hasHeading) samples[i].headingDeg = head[i];
  }
}

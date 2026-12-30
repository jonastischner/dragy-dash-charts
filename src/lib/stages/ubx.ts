// Fragmentfester UBX-Leser für den Live-Strom der Dragy und für Rohdateien.
// Ausgewertet wird nur NAV-PVT (01 07). Dazu die exakte Umkehrung für
// Simulator und Tests.
import type { GpsSample } from "./types";

export interface UbxStats {
  /** Gültige NAV-PVT-Frames. */
  frames: number;
  badChecksums: number;
  /** Dubletten und Frames, denen sich keine Zeit zuordnen ließ. */
  dropped: number;
}

export interface UbxDecoder {
  push(chunk: Uint8Array): GpsSample[];
  reset(): void;
  stats(): UbxStats;
}

const WEEK_MS = 604800000;
const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
const LEAP_MS = 18000;
/** Längere Frames sendet die Dragy nicht – so eine Länge ist ein Zufallstreffer im Müll. */
const MAX_LEN = 1024;
/** So viele Punkte warten höchstens auf die erste gültige Uhrzeit (1 min bei 25 Hz). */
const MAX_PENDING = 1500;

export function createUbxDecoder(): UbxDecoder {
  let buf = new Uint8Array(4096);
  let start = 0;
  let end = 0;
  let frames = 0;
  let badChecksums = 0;
  let dropped = 0;
  let anchor: { tMs: number; iTow: number } | null = null;
  let recent: number[] = [];
  let pending: Array<{ s: GpsSample; iTow: number }> = [];

  const reset = () => {
    start = end = 0;
    frames = badChecksums = dropped = 0;
    anchor = null;
    recent = [];
    pending = [];
  };

  const append = (chunk: Uint8Array) => {
    if (end + chunk.length > buf.length) {
      const rest = end - start;
      const need = rest + chunk.length;
      const next = need > buf.length ? new Uint8Array(need * 2) : buf;
      next.set(buf.subarray(start, end), 0);
      buf = next;
      start = 0;
      end = rest;
    }
    buf.set(chunk, end);
    end += chunk.length;
  };

  const emit = (s: GpsSample, out: GpsSample[]) => {
    if (recent.indexOf(s.tMs) >= 0) {
      dropped++;
      return;
    }
    recent.push(s.tMs);
    if (recent.length > 32) recent.shift();
    out.push(s);
  };

  const push = (chunk: Uint8Array): GpsSample[] => {
    append(chunk);
    const out: GpsSample[] = [];
    while (end - start >= 2) {
      if (buf[start] !== 0xb5 || buf[start + 1] !== 0x62) {
        start++;
        continue;
      }
      if (end - start < 6) break;
      const cls = buf[start + 2];
      const id = buf[start + 3];
      const len = buf[start + 4] | (buf[start + 5] << 8);
      const isPvt = cls === 0x01 && id === 0x07;
      if (len > MAX_LEN || (isPvt && (len < 84 || len > 100))) {
        start++;
        continue;
      }
      if (end - start < len + 8) break;
      const p = start + 6;
      let a = 0;
      let b = 0;
      for (let k = start + 2; k < p + len; k++) {
        a = (a + buf[k]) & 0xff;
        b = (b + a) & 0xff;
      }
      if (a !== buf[p + len] || b !== buf[p + len + 1]) {
        // Nur ein Byte weiter: im kaputten Frame kann der nächste echte beginnen.
        badChecksums++;
        start++;
        continue;
      }
      if (isPvt) {
        frames++;
        const { s, iTow, dated } = readPvt(buf, p);
        if (dated) {
          anchor = { tMs: s.tMs, iTow };
          for (const q of pending) {
            q.s.tMs = s.tMs - towDelta(q.iTow, iTow);
            emit(q.s, out);
          }
          pending = [];
          emit(s, out);
        } else if (anchor) {
          // Datum gerade ungültig: Wochenzeit läuft weiter, auch über den Wochenwechsel.
          s.tMs = anchor.tMs + towDelta(anchor.iTow, iTow);
          anchor = { tMs: s.tMs, iTow };
          emit(s, out);
        } else {
          pending.push({ s, iTow });
          if (pending.length > MAX_PENDING) {
            pending.shift();
            dropped++;
          }
        }
      }
      start = p + len + 2;
    }
    if (start === end) start = end = 0;
    return out;
  };

  return { push, reset, stats: () => ({ frames, badChecksums, dropped }) };
}

/** Zeit von a nach b in der GPS-Wochenzeit, über den Wochenwechsel hinweg. */
function towDelta(a: number, b: number): number {
  let d = b - a;
  if (d < -WEEK_MS / 2) d += WEEK_MS;
  if (d > WEEK_MS / 2) d -= WEEK_MS;
  return d;
}

function readPvt(d: Uint8Array, p: number): { s: GpsSample; iTow: number; dated: boolean } {
  const dv = new DataView(d.buffer, d.byteOffset + p, 84);
  const iTow = dv.getUint32(0, true);
  const year = dv.getUint16(4, true);
  const month = dv.getUint8(6);
  const day = dv.getUint8(7);
  const hour = dv.getUint8(8);
  const min = dv.getUint8(9);
  const sec = dv.getUint8(10);
  const valid = dv.getUint8(11);
  const dated =
    (valid & 0x03) === 0x03 &&
    year >= 2015 &&
    year <= 2100 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= 31 &&
    hour <= 23 &&
    min <= 59 &&
    sec <= 60;
  // nano darf negativ sein (Sekunde aufgerundet).
  const tMs = dated
    ? Date.UTC(year, month - 1, day, hour, min, sec) + Math.round(dv.getInt32(16, true) / 1e6)
    : 0;
  const rawFix = dv.getUint8(20);
  const fixOk = (dv.getUint8(21) & 0x01) !== 0;
  const fixType = rawFix > 4 || (rawFix >= 2 && !fixOk) ? 0 : rawFix;
  return {
    iTow,
    dated,
    s: {
      tMs,
      lat: dv.getInt32(28, true) / 1e7,
      lon: dv.getInt32(24, true) / 1e7,
      speedMs: dv.getInt32(60, true) / 1000,
      headingDeg: dv.getInt32(64, true) / 1e5,
      heightM: dv.getInt32(36, true) / 1000,
      hAccM: dv.getUint32(40, true) / 1000,
      sAccMs: dv.getUint32(68, true) / 1000,
      numSv: dv.getUint8(23),
      fixType,
      timeValid: dated && (valid & 0x04) !== 0,
    },
  };
}

/** Umkehrung von readPvt auf die Auflösung des Protokolls (1 ms, 1e-7°, 1 mm/s). */
export function encodeNavPvt(s: GpsSample): Uint8Array {
  const out = new Uint8Array(100);
  const dv = new DataView(out.buffer);
  out[0] = 0xb5;
  out[1] = 0x62;
  out[2] = 0x01;
  out[3] = 0x07;
  dv.setUint16(4, 92, true);
  const p = 6;
  const t = Math.round(s.tMs);
  // Wie der u-blox: Sekunde gerundet, Rest in nano (−0,5…+0,5 s).
  const secMs = Math.round(t / 1000) * 1000;
  const d = new Date(secMs);
  dv.setUint32(p, (((t + LEAP_MS - GPS_EPOCH_MS) % WEEK_MS) + WEEK_MS) % WEEK_MS, true);
  dv.setUint16(p + 4, d.getUTCFullYear(), true);
  dv.setUint8(p + 6, d.getUTCMonth() + 1);
  dv.setUint8(p + 7, d.getUTCDate());
  dv.setUint8(p + 8, d.getUTCHours());
  dv.setUint8(p + 9, d.getUTCMinutes());
  dv.setUint8(p + 10, d.getUTCSeconds());
  dv.setUint8(p + 11, s.timeValid ? 0x07 : 0x03);
  dv.setUint32(p + 12, 25, true);
  dv.setInt32(p + 16, (t - secMs) * 1e6, true);
  dv.setUint8(p + 20, s.fixType);
  dv.setUint8(p + 21, s.fixType >= 2 ? 0x01 : 0x00);
  dv.setUint8(p + 23, Math.max(0, Math.min(255, Math.round(s.numSv))));
  dv.setInt32(p + 24, Math.round(s.lon * 1e7), true);
  dv.setInt32(p + 28, Math.round(s.lat * 1e7), true);
  dv.setInt32(p + 32, Math.round((s.heightM + 47) * 1000), true);
  dv.setInt32(p + 36, Math.round(s.heightM * 1000), true);
  dv.setUint32(p + 40, clampU32(s.hAccM * 1000), true);
  dv.setUint32(p + 44, clampU32(s.hAccM * 1500), true);
  const h = (Number.isFinite(s.headingDeg) ? s.headingDeg : 0) * (Math.PI / 180);
  dv.setInt32(p + 48, Math.round(s.speedMs * Math.cos(h) * 1000), true);
  dv.setInt32(p + 52, Math.round(s.speedMs * Math.sin(h) * 1000), true);
  dv.setInt32(p + 60, Math.round(s.speedMs * 1000), true);
  dv.setInt32(p + 64, Math.round((Number.isFinite(s.headingDeg) ? s.headingDeg : 0) * 1e5), true);
  dv.setUint32(p + 68, clampU32(s.sAccMs * 1000), true);
  dv.setUint32(p + 72, 100000, true);
  dv.setUint16(p + 76, 120, true);
  let a = 0;
  let b = 0;
  for (let k = 2; k < 98; k++) {
    a = (a + out[k]) & 0xff;
    b = (b + a) & 0xff;
  }
  out[98] = a;
  out[99] = b;
  return out;
}

function clampU32(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(0xffffffff, Math.round(v))) : 0xffffffff;
}

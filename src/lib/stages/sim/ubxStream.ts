// UBX-Bytes, wie sie die Dragy auf FD02 sendet. Bewusst ein eigener Encoder statt des
// Encoders der Engine: ein gemeinsamer Denkfehler würde sonst beide Seiten unsichtbar treffen.
import type { GpsSample } from "../types";
import { createRng } from "./rng";

const WEEK_MS = 604_800_000;
/** Sonntag 1980-01-06 00:00 UTC (GPS-Epoche) und Schaltsekunden GPS − UTC. */
const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
const LEAP_MS = 18_000;

export function encodeFrame(cls: number, id: number, payload: Uint8Array): Uint8Array {
  const f = new Uint8Array(payload.length + 8);
  f[0] = 0xb5;
  f[1] = 0x62;
  f[2] = cls;
  f[3] = id;
  f[4] = payload.length & 255;
  f[5] = payload.length >> 8;
  f.set(payload, 6);
  let a = 0;
  let b = 0;
  for (let i = 2; i < payload.length + 6; i++) {
    a = (a + f[i]) & 255;
    b = (b + a) & 255;
  }
  f[payload.length + 6] = a;
  f[payload.length + 7] = b;
  return f;
}

/** NAV-PVT, 100 Byte. clockNs: Uhrenfehler des Empfängers, macht nano an der Sekundengrenze negativ. */
export function encodePvtFrame(s: GpsSample, clockNs = 0): Uint8Array {
  const p = new Uint8Array(92);
  const v = new DataView(p.buffer);
  const ms = Math.round(s.tMs);
  const sec = Math.floor(ms / 1000);
  const d = new Date(sec * 1000);
  v.setUint32(0, (ms - GPS_EPOCH_MS + LEAP_MS) % WEEK_MS, true);
  v.setUint16(4, d.getUTCFullYear(), true);
  p[6] = d.getUTCMonth() + 1;
  p[7] = d.getUTCDate();
  p[8] = d.getUTCHours();
  p[9] = d.getUTCMinutes();
  p[10] = d.getUTCSeconds();
  p[11] = s.timeValid ? 0x07 : 0x00; // validDate | validTime | fullyResolved
  v.setUint32(12, 25, true);
  v.setInt32(16, (ms - sec * 1000) * 1_000_000 + Math.round(clockNs), true);
  p[20] = s.fixType;
  p[21] = s.fixType >= 2 ? 0x01 : 0x00;
  p[22] = s.timeValid ? 0xe0 : 0x20;
  p[23] = s.numSv;
  v.setInt32(24, Math.round(s.lon * 1e7), true);
  v.setInt32(28, Math.round(s.lat * 1e7), true);
  v.setInt32(32, Math.round((s.heightM + 47) * 1000), true);
  v.setInt32(36, Math.round(s.heightM * 1000), true);
  v.setUint32(40, Math.round(s.hAccM * 1000), true);
  v.setUint32(44, Math.round(s.hAccM * 1500), true);
  const h = (s.headingDeg * Math.PI) / 180;
  v.setInt32(48, Math.round(s.speedMs * Math.cos(h) * 1000), true);
  v.setInt32(52, Math.round(s.speedMs * Math.sin(h) * 1000), true);
  v.setInt32(60, Math.round(s.speedMs * 1000), true);
  v.setInt32(64, Math.round(s.headingDeg * 1e5), true);
  v.setUint32(68, Math.round(s.sAccMs * 1000), true);
  v.setUint32(
    72,
    Math.round(Math.min(180, 57 * (s.sAccMs / Math.max(s.speedMs, 0.05))) * 1e5),
    true,
  );
  v.setUint16(76, Math.round(85 + 30 * Math.max(0, s.hAccM - 1)), true);
  return encodeFrame(0x01, 0x07, p);
}

function satFrame(numSv: number): Uint8Array {
  const n = Math.max(4, Math.min(40, numSv));
  const p = new Uint8Array(8 + 12 * n);
  p[4] = 1;
  p[5] = n;
  for (let i = 0; i < n; i++) {
    p[8 + i * 12 + 1] = i + 1;
    p[8 + i * 12 + 2] = 32 + (i % 14);
    p[8 + i * 12 + 8] = 0x0f;
  }
  return encodeFrame(0x01, 0x35, p);
}

function dopFrame(): Uint8Array {
  const p = new Uint8Array(18);
  new DataView(p.buffer).setUint16(12, 72, true);
  return encodeFrame(0x01, 0x04, p);
}

/** Alle Messpunkte als Bytefolge; extras mischt je Sekunde NAV-SAT und NAV-DOP dazwischen. */
export function toUbxStream(
  samples: GpsSample[],
  opt: { extras?: boolean; seed?: number } = {},
): Uint8Array {
  const rng = createRng(opt.seed ?? 1);
  const extras = opt.extras ?? true;
  const parts: Uint8Array[] = [];
  let size = 0;
  const add = (f: Uint8Array) => {
    parts.push(f);
    size += f.length;
  };
  for (const s of samples) {
    add(encodePvtFrame(s, rng.range(-20_000, 20_000)));
    if (extras && s.tMs % 1000 === 0) {
      add(satFrame(s.numSv));
      add(dopFrame());
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const f of parts) {
    out.set(f, at);
    at += f.length;
  }
  return out;
}

/** Zerlegt in zufällig lange Bluetooth-Pakete, ohne Rücksicht auf Frame-Grenzen. */
export function* chunkBytes(
  bytes: Uint8Array,
  seed = 1,
  min = 20,
  max = 244,
): Generator<Uint8Array> {
  const rng = createRng(seed);
  for (let i = 0; i < bytes.length;) {
    const n = rng.int(min, max);
    yield bytes.subarray(i, i + n);
    i += n;
  }
}

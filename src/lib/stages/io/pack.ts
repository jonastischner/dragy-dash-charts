// Messpunkte spaltenweise in Typed Arrays: 39 Byte statt rund 200 je Punkt.
// Auflösung wie in UBX NAV-PVT, dadurch für Dragy-Daten verlustfrei.
import type { GpsSample } from "../types";

export interface PackedSamples {
  v: 1;
  n: number;
  tMs: Float64Array;
  /** 1e-7 Grad. */
  lat: Int32Array;
  lon: Int32Array;
  /** mm/s, 1e-5 Grad, mm, mm, mm/s. */
  speed: Int32Array;
  heading: Int32Array;
  height: Int32Array;
  hAcc: Int32Array;
  sAcc: Int32Array;
  numSv: Uint8Array;
  fixType: Uint8Array;
  timeValid: Uint8Array;
}

const I32 = 2_147_483_647;
const q = (v: number, k: number) =>
  Number.isFinite(v) ? Math.max(-I32, Math.min(I32, Math.round(v * k))) : 0;
const u8 = (v: number) => Math.max(0, Math.min(255, Math.round(v) || 0));

export function packSamples(s: GpsSample[]): PackedSamples {
  const n = s.length;
  const p: PackedSamples = {
    v: 1,
    n,
    tMs: new Float64Array(n),
    lat: new Int32Array(n),
    lon: new Int32Array(n),
    speed: new Int32Array(n),
    heading: new Int32Array(n),
    height: new Int32Array(n),
    hAcc: new Int32Array(n),
    sAcc: new Int32Array(n),
    numSv: new Uint8Array(n),
    fixType: new Uint8Array(n),
    timeValid: new Uint8Array(n),
  };
  for (let i = 0; i < n; i++) {
    const a = s[i];
    p.tMs[i] = a.tMs;
    p.lat[i] = q(a.lat, 1e7);
    p.lon[i] = q(a.lon, 1e7);
    p.speed[i] = q(a.speedMs, 1000);
    p.heading[i] = q(a.headingDeg, 1e5);
    p.height[i] = q(a.heightM, 1000);
    p.hAcc[i] = q(a.hAccM, 1000);
    p.sAcc[i] = q(a.sAccMs, 1000);
    p.numSv[i] = u8(a.numSv);
    p.fixType[i] = u8(a.fixType);
    p.timeValid[i] = a.timeValid ? 1 : 0;
  }
  return p;
}

export function unpackSamples(p: PackedSamples): GpsSample[] {
  const out = new Array<GpsSample>(p.n);
  for (let i = 0; i < p.n; i++)
    out[i] = {
      tMs: p.tMs[i],
      lat: p.lat[i] / 1e7,
      lon: p.lon[i] / 1e7,
      speedMs: p.speed[i] / 1000,
      headingDeg: p.heading[i] / 1e5,
      heightM: p.height[i] / 1000,
      hAccM: p.hAcc[i] / 1000,
      sAccMs: p.sAcc[i] / 1000,
      numSv: p.numSv[i],
      fixType: p.fixType[i],
      timeValid: p.timeValid[i] === 1,
    };
  return out;
}

// ---- Base64-Form für JSON-Sicherungen ----

const KEYS = [
  "tMs",
  "lat",
  "lon",
  "speed",
  "heading",
  "height",
  "hAcc",
  "sAcc",
  "numSv",
  "fixType",
  "timeValid",
] as const;
export type PackedJson = { v: 1; n: number } & Record<(typeof KEYS)[number], string>;

export function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b;
}

export function packedToJson(p: PackedSamples): PackedJson {
  const o = { v: 1, n: p.n } as PackedJson;
  for (const k of KEYS)
    o[k] = toBase64(new Uint8Array(p[k].buffer, p[k].byteOffset, p[k].byteLength));
  return o;
}

export function packedFromJson(o: PackedJson): PackedSamples {
  const raw = (k: (typeof KEYS)[number], size: number) => {
    const b = fromBase64(o[k]);
    if (b.length !== o.n * size) throw new Error("Messdaten in der Sicherung sind beschädigt.");
    return b.buffer;
  };
  return {
    v: 1,
    n: o.n,
    tMs: new Float64Array(raw("tMs", 8)),
    lat: new Int32Array(raw("lat", 4)),
    lon: new Int32Array(raw("lon", 4)),
    speed: new Int32Array(raw("speed", 4)),
    heading: new Int32Array(raw("heading", 4)),
    height: new Int32Array(raw("height", 4)),
    hAcc: new Int32Array(raw("hAcc", 4)),
    sAcc: new Int32Array(raw("sAcc", 4)),
    numSv: new Uint8Array(raw("numSv", 1)),
    fixType: new Uint8Array(raw("fixType", 1)),
    timeValid: new Uint8Array(raw("timeValid", 1)),
  };
}

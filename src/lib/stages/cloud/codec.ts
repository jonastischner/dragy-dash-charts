// ---------------------------------------------------------------------------
// Messpunkte für den Kontospeicher: verlustfrei, möglichst klein, ohne Bibliothek.
//
// Je Spalte zweite Differenzen (Position, Tempo ändern sich bei 25 Hz gleichmäßig),
// Vorzeichen ins unterste Bit, dann die vier Bytes getrennt hintereinander. Danach
// gzip. Ein Block fasst höchstens BLOCK Punkte und ist für sich lesbar – dadurch
// bleibt jedes Teilstück unter 5 MB und ein Abbruch kostet höchstens einen Block.
// ---------------------------------------------------------------------------
import type { PackedSamples } from "../io/pack";

/** 100 000 Punkte × 39 Byte = 3,9 MB, selbst ohne jede Kompression unter 5 MB. */
export const BLOCK = 100_000;

const MAGIC = 0x31535057; // "WPS1"
const RAW = 0;
const GZIP = 1;
const INT_COLS = ["lat", "lon", "speed", "heading", "height", "hAcc", "sAcc"] as const;
const BYTE_COLS = ["numSv", "fixType", "timeValid"] as const;

type Order = 0 | 1 | 2;

function putInts(src: ArrayLike<number>, n: number, order: Order, out: Uint8Array, o: number) {
  let p = 0;
  let pd = 0;
  for (let i = 0; i < n; i++) {
    const v = src[i];
    let d = v;
    if (order > 0) {
      d = (v - p) | 0;
      p = v;
      if (order === 2) {
        const dd = (d - pd) | 0;
        pd = d;
        d = dd;
      }
    }
    const z = ((d << 1) ^ (d >> 31)) >>> 0;
    out[o + i] = z & 0xff;
    out[o + n + i] = (z >>> 8) & 0xff;
    out[o + 2 * n + i] = (z >>> 16) & 0xff;
    out[o + 3 * n + i] = z >>> 24;
  }
  return o + 4 * n;
}

function getInts(src: Uint8Array, o: number, n: number, order: Order, out: Int32Array) {
  let p = 0;
  let pd = 0;
  for (let i = 0; i < n; i++) {
    const z =
      (src[o + i] |
        (src[o + n + i] << 8) |
        (src[o + 2 * n + i] << 16) |
        (src[o + 3 * n + i] << 24)) >>>
      0;
    let d = (z >>> 1) ^ -(z & 1);
    if (order === 2) {
      d = (d + pd) | 0;
      pd = d;
    }
    if (order > 0) {
      d = (d + p) | 0;
      p = d;
    }
    out[i] = d;
  }
  return o + 4 * n;
}

/** Reihenfolge der Differenzen je Spalte; Kurs springt im Stand und bei 0/360°. */
const ORDER: Record<(typeof INT_COLS)[number], Order> = {
  lat: 2,
  lon: 2,
  speed: 1,
  heading: 1,
  height: 1,
  hAcc: 1,
  sAcc: 1,
};

/** Punkte [from, to) als unkomprimierter Block. */
export function encodeBlock(p: PackedSamples, from = 0, to = p.n): Uint8Array<ArrayBuffer> {
  const n = to - from;
  const t = p.tMs.subarray(from, to);
  // GPS-Zeiten sind ganze Millisekunden. Importierte Dateien dürfen krumm sein: dann exakt.
  let whole = true;
  for (let i = 0; i < n && whole; i++)
    whole =
      Number.isSafeInteger(t[i]) && Math.abs(t[i] - t[0]) < 0x3fffffff && !Object.is(t[i], -0);
  const out = new Uint8Array(18 + n * (whole ? 35 : 39));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, n, true);
  dv.setUint8(8, whole ? 1 : 0);
  dv.setFloat64(10, whole && n ? t[0] : 0, true);
  let o = 18;
  if (whole) {
    const rel = new Int32Array(n);
    for (let i = 0; i < n; i++) rel[i] = t[i] - t[0];
    o = putInts(rel, n, 2, out, o);
  } else {
    out.set(new Uint8Array(t.slice().buffer), o);
    o += n * 8;
  }
  for (const c of INT_COLS) o = putInts(p[c].subarray(from, to), n, ORDER[c], out, o);
  for (const c of BYTE_COLS) {
    out.set(p[c].subarray(from, to), o);
    o += n;
  }
  return out;
}

export function decodeBlock(b: Uint8Array): PackedSamples {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 18 || dv.getUint32(0, true) !== MAGIC) throw new Error("Messdaten unlesbar.");
  const n = dv.getUint32(4, true);
  const whole = dv.getUint8(8) === 1;
  if (b.length !== 18 + n * (whole ? 35 : 39)) throw new Error("Messdaten unvollständig.");
  const t0 = dv.getFloat64(10, true);
  let o = 18;
  let tMs: Float64Array;
  if (whole) {
    const rel = new Int32Array(n);
    o = getInts(b, o, n, 2, rel);
    tMs = Float64Array.from(rel, (x) => x + t0);
  } else {
    tMs = new Float64Array(b.slice(o, o + n * 8).buffer);
    o += n * 8;
  }
  const p = { v: 1, n, tMs } as PackedSamples;
  for (const c of INT_COLS) {
    p[c] = new Int32Array(n);
    o = getInts(b, o, n, ORDER[c], p[c]);
  }
  for (const c of BYTE_COLS) {
    p[c] = b.slice(o, o + n);
    o += n;
  }
  return p;
}

export function joinPacked(parts: PackedSamples[]): PackedSamples {
  if (parts.length === 1) return parts[0];
  const n = parts.reduce((a, p) => a + p.n, 0);
  const cat = <T extends Float64Array | Int32Array | Uint8Array>(
    out: T,
    k: keyof PackedSamples,
  ) => {
    let o = 0;
    for (const p of parts) {
      out.set(p[k] as T, o);
      o += p.n;
    }
    return out;
  };
  const r = { v: 1, n, tMs: cat(new Float64Array(n), "tMs") } as PackedSamples;
  for (const c of INT_COLS) r[c] = cat(new Int32Array(n), c);
  for (const c of BYTE_COLS) r[c] = cat(new Uint8Array(n), c);
  return r;
}

async function pipe(b: Uint8Array<ArrayBuffer>, s: GenericTransformStream) {
  const r = new Blob([b]).stream().pipeThrough(s as ReadableWritablePair<Uint8Array, BufferSource>);
  return new Uint8Array(await new Response(r).arrayBuffer());
}

/** Erstes Byte sagt, wie der Rest gepackt ist; ohne CompressionStream bleibt er roh. */
export async function compress(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  let body = b;
  let how = RAW;
  if (typeof CompressionStream !== "undefined") {
    const z = await pipe(b, new CompressionStream("gzip"));
    if (z.length < b.length) {
      body = z;
      how = GZIP;
    }
  }
  const out = new Uint8Array(body.length + 1);
  out[0] = how;
  out.set(body, 1);
  return out;
}

export async function decompress(b: Uint8Array): Promise<Uint8Array> {
  const body = b.slice(1);
  if (b[0] === RAW) return body;
  if (b[0] !== GZIP) throw new Error("Messdaten in unbekanntem Format.");
  if (typeof DecompressionStream === "undefined")
    throw new Error("Dieser Browser ist zu alt, um die Messpunkte zu laden. Bitte aktualisieren.");
  return pipe(body, new DecompressionStream("gzip"));
}

/** Schnelle 106-Bit-Prüfsumme. Kein Schutz gegen Absicht, nur gegen Verwechslung und Abbruch. */
export function hashBytes(b: Uint8Array): string {
  const run = (seed: number) => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < b.length; i++) {
      h1 = Math.imul(h1 ^ b[i], 2654435761);
      h2 = Math.imul(h2 ^ b[i], 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
  };
  return run(b.length) + run(b.length ^ 0x5bd1e995);
}

export const hashText = (s: string): string => hashBytes(new TextEncoder().encode(s));

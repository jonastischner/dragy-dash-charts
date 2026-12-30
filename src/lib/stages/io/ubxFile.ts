// Roh-UBX (.ubx, Dragy .data) lesen und schreiben.
import type { GpsSample } from "../types";
import { createUbxDecoder, encodeNavPvt, type UbxStats } from "../ubx";

export interface UbxFileResult {
  samples: GpsSample[];
  stats: UbxStats;
}

const STEP = 1 << 20;

export function readUbxFile(data: ArrayBuffer | Uint8Array): UbxFileResult {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  const dec = createUbxDecoder();
  const samples: GpsSample[] = [];
  for (let i = 0; i < u8.length; i += STEP)
    for (const s of dec.push(u8.subarray(i, i + STEP))) samples.push(s);
  if (!samples.length) throw new Error("In der Datei stecken keine GPS-Punkte (UBX NAV-PVT).");
  return { samples, stats: dec.stats() };
}

/** Aufnahme aus dem Speicher stückweise dekodieren (ganzer Tag, ohne Kopie am Stück). */
export async function decodeUbxChunks(chunks: AsyncIterable<Uint8Array>): Promise<UbxFileResult> {
  const dec = createUbxDecoder();
  const samples: GpsSample[] = [];
  for await (const c of chunks) for (const s of dec.push(c)) samples.push(s);
  return { samples, stats: dec.stats() };
}

export function writeUbxFile(samples: GpsSample[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(samples.length * 100);
  let o = 0;
  for (const s of samples) {
    const f = encodeNavPvt(s);
    out.set(f, o);
    o += f.length;
  }
  return out.slice(0, o);
}

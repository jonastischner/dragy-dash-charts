import { describe, expect, test } from "bun:test";
import type { GpsSample } from "../../src/lib/stages/types";
import { createUbxDecoder, encodeNavPvt } from "../../src/lib/stages/ubx";
import { rng } from "./engine.fixtures";

const base: GpsSample = {
  tMs: Date.UTC(2026, 5, 13, 8, 0, 0, 40),
  lat: 51.4321001,
  lon: 6.8765002,
  speedMs: 27.123,
  headingDeg: 359.12345,
  heightM: 112.345,
  hAccM: 1.234,
  sAccMs: 0.087,
  numSv: 23,
  fixType: 3,
  timeValid: true,
};

const series = (n: number, t0 = base.tMs): GpsSample[] =>
  Array.from({ length: n }, (_, i) => ({
    ...base,
    tMs: t0 + i * 40,
    lat: Math.round((51.4 + i * 1e-5) * 1e7) / 1e7,
  }));

function join(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Prüfsumme nach einer Änderung im Nutzteil neu setzen. */
function seal(f: Uint8Array): Uint8Array {
  let a = 0;
  let b = 0;
  for (let k = 2; k < 98; k++) {
    a = (a + f[k]) & 0xff;
    b = (b + a) & 0xff;
  }
  f[98] = a;
  f[99] = b;
  return f;
}

function patch(s: GpsSample, edit: (p: DataView) => void): Uint8Array {
  const f = encodeNavPvt(s);
  edit(new DataView(f.buffer, 6, 92));
  return seal(f);
}

describe("UBX", () => {
  test("Kodieren und Lesen sind exakt umkehrbar", () => {
    const r = rng(1);
    const dec = createUbxDecoder();
    for (let i = 0; i < 2000; i++) {
      const s: GpsSample = {
        tMs: base.tMs + i * 3600123 + Math.floor(r.u() * 1000),
        lat: Math.round((r.u() * 180 - 90) * 1e7) / 1e7,
        lon: Math.round((r.u() * 360 - 180) * 1e7) / 1e7,
        speedMs: Math.round(r.u() * 70000) / 1000,
        headingDeg: Math.round(r.u() * 36000000) / 1e5,
        heightM: Math.round((r.u() * 3000 - 400) * 1000) / 1000,
        hAccM: Math.round(r.u() * 50000) / 1000,
        sAccMs: Math.round(r.u() * 5000) / 1000,
        numSv: Math.floor(r.u() * 40),
        fixType: Math.floor(r.u() * 5),
        timeValid: r.u() > 0.5,
      };
      const f = encodeNavPvt(s);
      expect(f).toHaveLength(100);
      expect(dec.push(f)).toEqual([s]);
    }
    expect(dec.stats()).toEqual({ frames: 2000, badChecksums: 0, dropped: 0 });
  });

  test("negatives nano: Sekunde ist aufgerundet", () => {
    const f = encodeNavPvt({ ...base, tMs: Date.UTC(2026, 11, 31, 23, 59, 59, 960) });
    const dv = new DataView(f.buffer, 6);
    expect(dv.getInt32(16, true)).toBe(-40000000);
    expect(dv.getUint16(4, true)).toBe(2027);
    expect(createUbxDecoder().push(f)[0].tMs).toBe(Date.UTC(2026, 11, 31, 23, 59, 59, 960));
  });

  test("beliebige Stückelung, Müll dazwischen, fremde Frames", () => {
    const s = series(200);
    const r = rng(2);
    const noise = (n: number) =>
      Uint8Array.from(
        { length: n },
        () => [0xb5, 0x62, 0x01, 0x07, 0x5c, 0xff][Math.floor(r.u() * 6)],
      );
    const ack = Uint8Array.of(0xb5, 0x62, 0x05, 0x01, 2, 0, 0x06, 0x8a, 0x98, 0xc1);
    const bytes = join(
      ...s.flatMap((q, i) => [i % 3 ? new Uint8Array(0) : ack, noise(i % 7), encodeNavPvt(q)]),
    );
    for (const size of [1, 7, 20, 100, 182, 5000]) {
      const dec = createUbxDecoder();
      const out: GpsSample[] = [];
      for (let i = 0; i < bytes.length; i += size)
        out.push(...dec.push(bytes.subarray(i, i + size)));
      expect(out).toEqual(s);
    }
  });

  test("verlorenes Fragment kostet nur den betroffenen Frame", () => {
    const s = series(20);
    const f = s.map(encodeNavPvt);
    const dec = createUbxDecoder();
    const out = dec.push(join(...f.slice(0, 5), f[5].subarray(0, 40), ...f.slice(6)));
    expect(out).toEqual(s.filter((_, i) => i !== 5));
    expect(dec.stats().badChecksums).toBeGreaterThan(0);
  });

  test("falsche Prüfsumme und Dubletten", () => {
    const s = series(3);
    const bad = encodeNavPvt(s[1]);
    bad[50] ^= 1;
    const dec = createUbxDecoder();
    const out = dec.push(join(encodeNavPvt(s[0]), bad, encodeNavPvt(s[0]), encodeNavPvt(s[2])));
    expect(out).toEqual([s[0], s[2]]);
    expect(dec.stats()).toEqual({ frames: 3, badChecksums: 1, dropped: 1 });
    dec.reset();
    expect(dec.stats()).toEqual({ frames: 0, badChecksums: 0, dropped: 0 });
  });

  test("ungültiges Datum: Zeit läuft über iTOW weiter, auch über den Wochenwechsel", () => {
    // Samstag 23:59:42 UTC = GPS-Wochenende (18 s Schaltsekunden)
    const s = series(10, Date.UTC(2026, 5, 13, 23, 59, 41, 800));
    const dec = createUbxDecoder();
    const out = s.flatMap((q, i) =>
      dec.push(
        i < 2
          ? encodeNavPvt(q)
          : patch(q, (p) => {
              p.setUint8(11, 0);
              p.setUint16(4, 2000, true);
            }),
      ),
    );
    expect(out.map((q) => q.tMs)).toEqual(s.map((q) => q.tMs));
    expect(out.map((q) => q.timeValid)).toEqual(s.map((_, i) => i < 2));
  });

  test("Zeit kommt erst später: frühere Punkte werden rückwirkend datiert", () => {
    const s = series(5);
    const dec = createUbxDecoder();
    const undated = (q: GpsSample) => patch(q, (p) => p.setUint8(11, 0));
    expect(dec.push(join(undated(s[0]), undated(s[1])))).toEqual([]);
    const out = dec.push(encodeNavPvt(s[2]));
    expect(out.map((q) => q.tMs)).toEqual(s.slice(0, 3).map((q) => q.tMs));
    expect(out.map((q) => q.timeValid)).toEqual([false, false, true]);
  });

  test("gnssFixOK nicht gesetzt oder nur Zeit: kein Fix", () => {
    const dec = createUbxDecoder();
    const a = dec.push(patch(base, (p) => p.setUint8(21, 0)))[0];
    const b = dec.push(patch({ ...base, tMs: base.tMs + 40 }, (p) => p.setUint8(20, 5)))[0];
    expect([a.fixType, b.fixType]).toEqual([0, 0]);
  });
});

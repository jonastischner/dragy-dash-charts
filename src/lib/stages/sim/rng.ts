// Deterministischer Zufall (mulberry32 + Box-Muller). Gleicher Seed = gleicher Rallyetag.

export interface Rng {
  /** Gleichverteilt [0,1). */
  next(): number;
  range(lo: number, hi: number): number;
  int(lo: number, hi: number): number;
  chance(p: number): boolean;
  pick<T>(list: readonly T[]): T;
  gauss(): number;
  /** Unabhängiger Teilstrom, damit Änderungen an einer Stelle den Rest nicht verschieben. */
  fork(label: string): Rng;
}

function hash(seed: number, label: string): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  for (let i = 0; i < label.length; i++) {
    h = Math.imul(h ^ label.charCodeAt(i), 0x01000193) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
  }
  return h >>> 0;
}

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  let spare: number | null = null;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const range = (lo: number, hi: number) => lo + (hi - lo) * next();
  return {
    next,
    range,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    gauss() {
      if (spare !== null) {
        const s = spare;
        spare = null;
        return s;
      }
      const u = Math.sqrt(-2 * Math.log(1 - next()));
      const v = 2 * Math.PI * next();
      spare = u * Math.sin(v);
      return u * Math.cos(v);
    },
    fork: (label) => createRng(hash(seed, label)),
  };
}

// Anbindung des WebAssembly-Rechenkerns (Quelle: scripts/exhaust-kernel/kernel.c).
// Läuft im Worker, im Browser wie in Bun – hier darf nichts vom DOM abhängen.

/** Eingaben des Kerns in der Reihenfolge der PARS-Liste in kernel.c. */
export const KERNEL_PARAMS = [
  "rpm",
  "Ta",
  "pa",
  "Kin",
  "pin",
  "fm",
  "bore",
  "str",
  "rod",
  "CR",
  "Lin",
  "din",
  "db",
  "dpt",
  "flow",
  "etc",
  "L1",
  "L2",
  "L3",
  "L4",
  "K1",
  "K2",
  "K3",
  "K4",
  "ang",
  "dp",
  "ds",
  "dh",
  "dq",
  "dn",
  "dr",
  "Ls14",
  "Ls23",
  "Lx",
  "dc",
  "L80",
  "Lr",
  "Ltot",
  "neck",
  "fla",
  "pout",
  "Lport",
  "mode",
  "Aw",
  "tau",
  "dvi",
  "dve",
  "nvi",
  "nve",
  "hi",
  "he",
  "di",
  "de",
  "ci",
  "ce",
  "Vp",
  "Ld",
  "Dd",
  "Kd",
  "sv1",
  "sv2",
  "cam",
  "d01i",
  "d01e",
  "tdci",
  "tdce",
  "hw",
  "bd",
  "rk",
  "kw",
  "kh",
  "pf",
  "pl",
  "fe",
  "mq",
  "tw",
  "tx",
  "ht",
  "rd",
  "re",
  "kk",
  "sm",
] as const;
export type KernelParam = (typeof KERNEL_PARAMS)[number];
export type KernelInput = Partial<Record<KernelParam, number>>;

/** Netz: Zelle Ansaugung, Auslass, hinten (m), CFL, Umläufe min/max, Abbruchgrenze. */
export type KernelGrid = readonly [number, number, number, number, number, number, number];

/** Der Kern rechnet immer vier Spuren zugleich. */
export const LANES = 4;

export interface KernelJob {
  /** Eingaben je Spur; fehlt eine Spur, gilt die erste. */
  lanes: KernelInput[];
  /**
   * lanesAreRpm = false: jede Drehzahl nacheinander, alle vier Spuren (= vier
   * Modellannahmen) mit derselben Drehzahl. true: vier Drehzahlen gleichzeitig.
   */
  rpm: number[];
  lanesAreRpm: boolean;
  grid: KernelGrid;
}

/** Drehmoment (Nm): je Drehzahl ein Wert je Spur; NaN, wenn die Rechnung nicht stabil lief. */
export type KernelResult = number[][];

interface KernelExports {
  set(param: number, lane: number, value: number): void;
  std(param: number): number;
  netz(a: number, b: number, c: number, d: number, e: number, f: number, g: number): void;
  aufbau(): void;
  lauf(): number;
  out(what: number, lane: number): number;
}

export function createKernel(wasmBase64: string): (job: KernelJob) => KernelResult {
  const bytes = Uint8Array.from(atob(wasmBase64), (c) => c.charCodeAt(0));
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
  const k = instance.exports as unknown as KernelExports;
  const lanes = Array.from({ length: LANES }, (_, l) => l);

  return (job) => {
    KERNEL_PARAMS.forEach((name, i) => {
      for (const l of lanes) k.set(i, l, (job.lanes[l] ?? job.lanes[0])[name] ?? k.std(i));
    });
    k.netz(...(job.grid as [number, number, number, number, number, number, number]));

    if (job.lanesAreRpm) {
      job.rpm.forEach((r, l) => k.set(0, l, r));
      k.aufbau();
      const failed = k.lauf() !== 0;
      return [job.rpm.map((_, l) => (failed ? NaN : k.out(0, l)))];
    }

    // Benachbarte Drehzahlen starten mit dem Zustand der vorigen (Warmstart).
    k.set(0, 0, job.rpm[0]);
    k.aufbau();
    return job.rpm.map((r) => {
      for (const l of lanes) k.set(0, l, r);
      const failed = k.lauf() !== 0;
      return lanes.map((l) => (failed ? NaN : k.out(0, l)));
    });
  };
}

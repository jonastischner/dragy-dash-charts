// Rechnet alle Vorlagen einmal vor und schreibt src/lib/dragy/exhaust/anchors.ts.
// Aufruf: bun scripts/exhaust-kernel/anchors.ts
import { writeFileSync } from "node:fs";
import { createKernel } from "../../src/lib/dragy/exhaust/kernel";
import { KERNEL_WASM_BASE64 } from "../../src/lib/dragy/exhaust/kernelWasm";
import {
  ASSUMPTIONS,
  ENGINE_PRESETS,
  RPM_EXACT,
  RPM_PREVIEW,
  SYSTEM_PRESETS,
  curveFromAssumptions,
  exactJobs,
  previewJobs,
} from "../../src/lib/dragy/exhaust/model";

const run = createKernel(KERNEL_WASM_BASE64);
const r1 = (v: number) => +v.toFixed(1);
const lines: string[] = [];
for (const e of ENGINE_PRESETS) {
  for (const s of SYSTEM_PRESETS) {
    const raw = RPM_PREVIEW.map(() => NaN);
    for (const { index, job } of previewJobs(s.system, e.engine)) {
      const r = run(job);
      index.forEach((i, lane) => (raw[i] = r[0][lane]));
    }
    const torque = ASSUMPTIONS.map(() => RPM_EXACT.map(() => NaN));
    for (const { index, job } of exactJobs(s.system, e.engine)) {
      const r = run(job);
      index.forEach((i, z) => r[z].forEach((v, lane) => (torque[lane][i] = v)));
    }
    if (![...raw, ...torque.flat()].every(Number.isFinite)) {
      throw new Error(`Nicht stabil: ${s.id} / ${e.id}`);
    }
    const c = curveFromAssumptions(torque);
    console.log(e.id, s.id, c.peakPs.toFixed(0), "PS", c.peakNm.toFixed(0), "Nm");
    lines.push(
      `  ${JSON.stringify({ system: s.id, engine: e.id, nm: c.nm.map(r1), range: c.psRange!.map(r1), raw: raw.map(r1) })},`,
    );
  }
}
writeFileSync(
  new URL("../../src/lib/dragy/exhaust/anchors.ts", import.meta.url),
  `// Automatisch erzeugt von scripts/exhaust-kernel/anchors.ts – nicht von Hand ändern.
export interface PresetAnchor {
  system: string;
  engine: string;
  nm: number[]; // genaue Kurve
  range: [number, number]; // Spitzenleistung der vier Annahmen
  raw: number[]; // Rohwert der Sofortrechnung
}
// prettier-ignore
export const ANCHORS: PresetAnchor[] = [
${lines.join("\n")}
];
`,
);

// Bündelt die WP-Engine als einzelne Datei für JavaScriptCore (iOS-Hintergrund).
// Aufruf: node scripts/build-stage-engine.mjs   (braucht "bun" im PATH)
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(root, process.argv[2] ?? "ios/App/App/StageRecorder/stage-engine.js");
mkdirSync(dirname(out), { recursive: true });

const r = spawnSync(
  "bun",
  [
    "build",
    resolve(root, "src/lib/stages/bridge.ts"),
    "--format=iife",
    "--target=browser",
    `--outfile=${out}`,
  ],
  { cwd: root, encoding: "utf8" },
);
if (r.status !== 0) {
  console.error(r.stderr || r.error?.message || "bun build fehlgeschlagen");
  process.exit(1);
}
// Buns Vorspann nutzt "??=" (ES2021); ältere iOS-Versionen kennen das nicht.
const code = readFileSync(out, "utf8").replace(
  /\((\w+) \?\?= new WeakMap\)/g,
  "($1 || ($1 = new WeakMap))",
);
if (/\?\?=|\|\|=|&&=/.test(code)) {
  console.error("Bündel enthält Syntax nach ES2020");
  process.exit(1);
}
writeFileSync(
  out,
  "// Automatisch erzeugt aus src/lib/stages/bridge.ts – nicht von Hand ändern.\n" +
    "// Neu bauen: node scripts/build-stage-engine.mjs\n" +
    code,
);
console.log(`${out} (${(code.length / 1024).toFixed(0)} kB)`);

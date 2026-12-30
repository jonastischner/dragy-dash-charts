// Erzeugt einen simulierten Rallyetag für den Selbsttest auf macOS:
//   bun ios/App/App/StageRecorder/SelfTest/make-day.ts <ordner>
// Schreibt config.json, tag.ubx und anzahl.txt (erwartete Zieldurchfahrten).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { simulateRallyDay, toUbxStream } from "../../../../../src/lib/stages/sim";

const dir = process.argv[2] ?? ".";
const day = simulateRallyDay({ seed: 1, scenario: "standard" });
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "config.json"), JSON.stringify({ rally: day.rally, courses: day.courses }));
writeFileSync(join(dir, "tag.ubx"), toUbxStream(day.samples));
const finishes = day.truth.filter((t) => t.expect === "complete").length;
writeFileSync(join(dir, "anzahl.txt"), String(finishes));
console.log(`${finishes} Zieldurchfahrten, ${day.samples.length} Messpunkte`);

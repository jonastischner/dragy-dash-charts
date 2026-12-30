// ---------------------------------------------------------------------------
// Brücke für JavaScriptCore (iOS-Hintergrund): Text rein, JSON-Text raus.
// Gebaut mit scripts/build-stage-engine.mjs zu stage-engine.js.
//
//   StageBridge.configure(json)  EngineConfig → EngineSnapshot (JSON)
//   StageBridge.pushHex(hex)     roher FD02-Strom als Hex → EngineEvent[] (JSON)
//   StageBridge.flush()          Aufnahmeende → EngineEvent[] (JSON)
//   StageBridge.snapshot()       → EngineSnapshot (JSON)
//
// Es wird nie geworfen: Fehler kommen als {"error":"…"} zurück.
// In "run"-Ereignissen ist run.samples immer leer – die Web-Seite schneidet die
// Punkte aus dem Rohmitschnitt. Nach einem App-Neustart: configure() OHNE die
// heute schon gefahrenen WPs in completedStageIds, dann den Rohmitschnitt des
// Tages erneut durch pushHex() schicken; Läufe und Ids kommen identisch heraus.
// ---------------------------------------------------------------------------
import { StageEngine } from "./engine";
import { createUbxDecoder } from "./ubx";
import type { EngineConfig, EngineEvent } from "./types";

export interface StageBridgeApi {
  configure(json: string): string;
  pushHex(hex: string): string;
  flush(): string;
  snapshot(): string;
}

function createStageBridge(): StageBridgeApi {
  let engine: StageEngine | null = null;
  const decoder = createUbxDecoder();
  /** Angebrochenes Zeichen, falls ein Aufrufer mitten im Byte trennt. */
  let half = "";

  const guard = (fn: () => string): string => {
    try {
      return fn();
    } catch (e) {
      return JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
    }
  };
  const need = (): StageEngine => {
    if (!engine) throw new Error("configure() fehlt");
    return engine;
  };
  const strip = (ev: EngineEvent[]): string =>
    JSON.stringify(
      ev.map((e) => (e.type === "run" ? { type: e.type, run: { ...e.run, samples: [] } } : e)),
    );

  return {
    configure: (json) =>
      guard(() => {
        const cfg = JSON.parse(json) as EngineConfig;
        if (!cfg || !cfg.rally || !Array.isArray(cfg.rally.stages) || !Array.isArray(cfg.courses))
          throw new Error("Ungültige Konfiguration");
        const next = new StageEngine(cfg);
        decoder.reset();
        half = "";
        engine = next;
        return JSON.stringify(engine.snapshot());
      }),
    pushHex: (hex) =>
      guard(() => {
        const eng = need();
        const clean = half + hex.replace(/[^0-9a-fA-F]/g, "");
        const n = clean.length >> 1;
        half = clean.length % 2 ? clean[clean.length - 1] : "";
        const bytes = new Uint8Array(n);
        for (let i = 0; i < n; i++) bytes[i] = parseInt(clean.substr(2 * i, 2), 16);
        return strip(eng.push(decoder.push(bytes)));
      }),
    flush: () => guard(() => strip(need().flush())),
    snapshot: () => guard(() => JSON.stringify(need().snapshot())),
  };
}

(globalThis as unknown as { StageBridge: StageBridgeApi }).StageBridge = createStageBridge();

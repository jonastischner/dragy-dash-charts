import { beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { StageEngine } from "../../src/lib/stages/engine";
import type { EngineEvent } from "../../src/lib/stages/types";
import { createUbxDecoder, encodeNavPvt } from "../../src/lib/stages/ubx";
import { config, course, Day, NOSE, stage, T0, twisty } from "./engine.fixtures";

const root = resolve(import.meta.dir, "../..");
let code = "";

beforeAll(() => {
  const out = join(mkdtempSync(join(tmpdir(), "stage-engine-")), "stage-engine.js");
  const r = spawnSync("node", ["scripts/build-stage-engine.mjs", out], { cwd: root });
  expect(r.status).toBe(0);
  code = readFileSync(out, "utf8");
});

interface Bridge {
  configure(j: string): string;
  pushHex(h: string): string;
  flush(): string;
  snapshot(): string;
}

/** Leerer Kontext wie JSContext: kein console, kein setTimeout, kein TextDecoder. */
function load(): Bridge {
  const ctx = vm.createContext(Object.create(null));
  vm.runInContext(code, ctx);
  const call =
    (m: string) =>
    (...a: string[]) =>
      vm.runInContext(
        `StageBridge.${m}(${a.map((x) => JSON.stringify(x)).join(",")})`,
        ctx,
      ) as string;
  return {
    configure: call("configure"),
    pushHex: call("pushHex"),
    flush: call("flush"),
    snapshot: call("snapshot"),
  };
}

const road = twisty();
const cfg = config([course("A", road.gate(100), road.gate(5000))], [stage("WP1", "A", T0)]);
const bytes = (() => {
  const d = new Day(1, T0 - 60000).place(road, 100 - NOSE);
  d.until(T0 + 400);
  d.drive(5250, {}, [], T0 + 400);
  d.wait(20);
  const out = new Uint8Array(d.samples.length * 100);
  d.samples.forEach((s, i) => out.set(encodeNavPvt(s), i * 100));
  return out;
})();
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("Bündel für JavaScriptCore", () => {
  test("gleiche Ereignisse wie die Engine direkt, Läufe ohne Rohdaten", () => {
    const dec = createUbxDecoder();
    const eng = new StageEngine(cfg);
    const want = [...eng.push(dec.push(bytes)), ...eng.flush()].map((e: EngineEvent) =>
      e.type === "run" ? { ...e, run: { ...e.run, samples: [] } } : e,
    );
    const b = load();
    expect(JSON.parse(b.configure(JSON.stringify(cfg))).phase).toBe("roaming");
    const got: EngineEvent[] = [];
    for (let i = 0; i < bytes.length; i += 182)
      got.push(...JSON.parse(b.pushHex(hex(bytes.subarray(i, i + 182)))));
    expect(JSON.parse(b.snapshot()).completedStageIds).toEqual(["WP1"]);
    got.push(...JSON.parse(b.flush()));
    expect(got).toEqual(JSON.parse(JSON.stringify(want)));
    expect(got.map((e) => e.type)).toEqual(["at-start", "launch", "finish", "run"]);
  });

  test("Hex mit Leerzeichen, Großbuchstaben und halbem Byte am Ende", () => {
    const h = hex(bytes).toUpperCase();
    const b = load();
    b.configure(JSON.stringify(cfg));
    const cut = 200001;
    const got = [
      ...JSON.parse(b.pushHex(h.slice(0, cut).replace(/(.{64})/g, "$1 "))),
      ...JSON.parse(b.pushHex(h.slice(cut))),
    ];
    expect(got.filter((e) => e.type === "finish")).toHaveLength(1);
  });

  test("Fehler kommen als JSON zurück, nie als Ausnahme", () => {
    const b = load();
    expect(JSON.parse(b.pushHex("b562")).error).toBeString();
    expect(JSON.parse(b.snapshot()).error).toBeString();
    expect(JSON.parse(b.configure("{kaputt")).error).toBeString();
    expect(JSON.parse(b.configure("{}")).error).toBeString();
    expect(JSON.parse(b.configure(JSON.stringify(cfg))).error).toBeUndefined();
    expect(b.pushHex("")).toBe("[]");
  });

  test("ausgeliefertes Bündel ist aktuell", () => {
    const shipped = readFileSync(join(root, "ios/App/App/StageRecorder/stage-engine.js"), "utf8");
    expect(shipped === code).toBe(true);
  });
});

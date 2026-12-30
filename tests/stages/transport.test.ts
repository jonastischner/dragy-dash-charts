import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { simulateRallyDay } from "../../src/lib/stages/sim";
import {
  classifyDragy,
  commandBytes,
  handshakeResponse,
  hexToBytes,
  parseBattery,
  parseRateReply,
  RATE_25HZ_HEX,
  RATE_QUERY_HEX,
} from "../../src/lib/stages/transport/dragyProtocol";
import {
  createMockDragy,
  createSimTransport,
  type MockDragy,
} from "../../src/lib/stages/transport/mock";
import {
  createNativeTransport,
  type StageRecorderPlugin,
} from "../../src/lib/stages/transport/native";
import { createWebBluetoothTransport } from "../../src/lib/stages/transport/webBluetooth";
import { toUbxStream } from "../../src/lib/stages/sim";
import type { GpsSample, TransportStatus } from "../../src/lib/stages/types";

const day = simulateRallyDay({ seed: 3, scenario: "rundkurs" });
const cut = (n: number, from = 5000) => day.samples.slice(from, from + n);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("Zeit überschritten");
    await wait(5);
  }
};
const FAST = { backoffMs: [5, 10, 20], silenceMs: 150, batteryEveryMs: 60_000 };

const open: MockDragy[] = [];
const mock = (...a: Parameters<typeof createMockDragy>) => {
  const m = createMockDragy(...a);
  open.push(m);
  return m;
};
afterEach(() => open.splice(0).forEach((m) => m.dispose()));

function collect(m: MockDragy) {
  const got: GpsSample[] = [];
  const states: TransportStatus[] = [];
  m.transport.onSamples((s) => got.push(...s));
  m.transport.onStatus((s) => states.push(s));
  return { got, states };
}

describe("Dragy-Protokoll", () => {
  test("Handshake, Akku, Modelle, Rate", () => {
    expect([...handshakeResponse(new Uint8Array([0x12, 0x34, 9]))]).toEqual([
      0x12, 0x34, 0x26, 0x10,
    ]);
    expect(() => handshakeResponse(new Uint8Array([1]))).toThrow();
    expect(parseBattery(new Uint8Array([0, 86]))).toBe(86);
    expect(parseBattery(new Uint8Array([0]))).toBeNull();
    expect(classifyDragy("DRG70-123").ubx).toBe(true);
    expect(classifyDragy("DRGPR-1").handshake).toBe(true);
    expect(classifyDragy("DRGLT-1").handshake).toBe(false);
    expect(classifyDragy("DRG69-1").ubx).toBe(false);
    expect(parseRateReply(hexToBytes("B562068B0A0001000000010021302800164F"))).toBe(25);
    expect(parseRateReply(hexToBytes("B562068B0A000100000001002130640052C7"))).toBe(10);
  });

  test("Freigegebene Befehle haben gültige Prüfsummen", () => {
    for (const hex of [RATE_25HZ_HEX, RATE_QUERY_HEX]) {
      const f = commandBytes(hex);
      let a = 0;
      let b = 0;
      for (let i = 2; i < f.length - 2; i++) {
        a = (a + f[i]) & 255;
        b = (b + a) & 255;
      }
      expect([a, b]).toEqual([f[f.length - 2], f[f.length - 1]]);
      expect(f.length).toBe(8 + f[4] + 256 * f[5]);
    }
  });

  test("Verbotene Befehle kommen nirgends vor und werden verweigert", () => {
    const dir = new URL("../../src/lib/stages/transport/", import.meta.url).pathname;
    const code = readdirSync(dir)
      .map((f) =>
        readFileSync(dir + f, "utf8")
          .toLowerCase()
          .replace(/[\s_,]|0x/g, ""),
      )
      .join("\n");
    const forbidden = [
      "b5620641", // OTP-Brennbefehl (192-MHz-Modus)
      "a42027d76f6d28ef", // dessen Kennung
      "b56206040400", // Neustart
      "b562068a22", // Signalkonfiguration
      "b562068a09",
      "fd05", // MCU-Update
      "fd11", // Werkstest
      "00006287", // DFU
      "00006487",
      "0000d0ff",
    ];
    for (const f of forbidden) expect(code.includes(f)).toBe(false);
    expect(
      code
        .match(/b562[0-9a-f]{8,}/g)!
        .every((h) =>
          [RATE_25HZ_HEX, RATE_QUERY_HEX, "B562068B0A000100000001002130"]
            .map((x) => x.toLowerCase())
            .includes(h),
        ),
    ).toBe(true);
    expect(() => commandBytes("B56206040400FFFF02000E61")).toThrow();
  });
});

describe("Web Bluetooth gegen simulierte Dragy", () => {
  test("alle Punkte kommen trotz zerstückelter Pakete unverändert an", async () => {
    const src = cut(1500);
    const m = mock(src, { speedup: 60, chunkSizes: [1, 60], client: FAST });
    const { got, states } = collect(m);
    let raw = 0;
    m.transport.onRaw((b) => (raw += b.length));
    await m.transport.start();
    await m.finished;
    expect(got.length).toBe(src.length);
    expect(got[700].tMs).toBe(src[700].tMs);
    expect(got[700].lat).toBeCloseTo(src[700].lat, 7);
    expect(raw).toBe(src.length * 100);
    const live = states.at(-1)!;
    expect(live.state).toBe("live");
    expect(live.deviceName).toContain("DRG70");
    await until(() => states.at(-1)!.batteryPct === 86);
    expect(m.writes.every((w) => w.uuid.startsWith("0000fd03"))).toBe(true); // 25 Hz lief schon
  });

  test("Abriss: verbindet selbst neu, Handshake jedes Mal, ohne zweite Kopplung", async () => {
    const src = cut(3000);
    const m = mock(src, {
      speedup: 60,
      client: FAST,
      dropouts: [
        { atMs: 20_000, durationMs: 9_000, kind: "disconnect" },
        { atMs: 70_000, durationMs: 6_000, kind: "disconnect" },
      ],
    });
    const { got, states } = collect(m);
    await m.transport.start();
    await m.finished;
    expect(m.connections).toBeGreaterThanOrEqual(3);
    expect(m.bluetooth.requests).toBe(1);
    expect(m.writes.filter((w) => w.uuid.startsWith("0000fd03")).length).toBe(m.connections);
    expect(states.some((s) => s.state === "lost")).toBe(true);
    expect(states.at(-1)!.state).toBe("live");
    // Vor, zwischen und nach den Abrissen Daten; keine doppelten oder rückwärts laufenden Zeiten
    const rel = got.map((s) => s.tMs - src[0].tMs);
    for (const [a, b] of [
      [0, 19_000],
      [40_000, 69_000],
      [90_000, 119_000],
    ])
      expect(rel.filter((t) => t >= a && t < b).length).toBeGreaterThan(((b - a) / 40) * 0.9);
    expect(rel.some((t) => t > 21_500 && t < 28_500)).toBe(false);
    for (let i = 1; i < rel.length; i++) expect(rel[i]).toBeGreaterThan(rel[i - 1]);
  });

  test("Stille Verbindung: Wächter erzwingt Neuaufbau", async () => {
    const m = mock(cut(3000), {
      speedup: 60,
      client: FAST,
      dropouts: [{ atMs: 20_000, durationMs: 20_000, kind: "silence" }],
    });
    const { got } = collect(m);
    await m.transport.start();
    await m.finished;
    expect(m.connections).toBeGreaterThanOrEqual(2);
    expect(got.at(-1)!.tMs).toBeGreaterThan(cut(3000)[2900].tMs);
  });

  test("langsames Gerät wird genau einmal auf 25 Hz gestellt", async () => {
    const m = mock(cut(4000), { speedup: 60, initialHz: 5, client: FAST });
    const { states } = collect(m);
    await m.transport.start();
    await until(() => m.hz === 25);
    await until(() => states.at(-1)!.rateHz === 25);
    const cmds = m.writes.filter((w) => w.uuid.startsWith("0000fd01"));
    expect(cmds).toEqual([{ uuid: cmds[0].uuid, hex: RATE_25HZ_HEX }]);
  });

  test("Dragy Lite ohne Handshake, altes Modell mit klarer Meldung", async () => {
    const lite = mock(cut(300), { speedup: 60, name: "DRGLT-SIM", client: FAST });
    const a = collect(lite);
    await lite.transport.start();
    await lite.finished;
    expect(a.got.length).toBe(300);
    expect(lite.writes.length).toBe(0);
    const old = mock(cut(10), { name: "DRG69-SIM", client: FAST });
    const b = collect(old);
    await old.transport.start();
    expect(b.states.at(-1)!.state).toBe("error");
    expect(old.connections).toBe(0);
  });

  test("abgelehnter Handshake liefert keine Daten und versucht es weiter", async () => {
    const m = mock(cut(500), {
      speedup: 1,
      rejectHandshake: true,
      client: { ...FAST, silenceMs: 60 },
    });
    const { got } = collect(m);
    await m.transport.start();
    await until(() => m.connections >= 3);
    expect(got.length).toBe(0);
  });

  test("resume() ohne Tastendruck erst nach der ersten Kopplung", async () => {
    const m = mock(cut(2000), { speedup: 20, client: FAST });
    const { got, states } = collect(m);
    expect(await m.transport.resume()).toBe(false);
    expect(m.bluetooth.requests).toBe(0);
    await m.transport.start();
    await until(() => got.length > 100);
    m.transport.stop();
    expect(states.at(-1)!.state).toBe("off");
    const n = got.length;
    await wait(60);
    expect(got.length).toBe(n); // nach stop() kommt nichts mehr
    // App neu geöffnet: neuer Client, dasselbe bekannte Gerät
    const again = createWebBluetoothTransport({
      bluetooth: m.bluetooth,
      storage: null,
      wakeLock: null,
      ...FAST,
    });
    const more: GpsSample[] = [];
    again.onSamples((s) => more.push(...s));
    expect(await again.resume()).toBe(true);
    await until(() => more.length > 50);
    expect(m.bluetooth.requests).toBe(1);
    again.stop();
  });

  test("ohne Bluetooth: verständlicher Zustand; Auswahl abgebrochen: aus", async () => {
    let last: TransportStatus | null = null;
    const none = createWebBluetoothTransport({ bluetooth: null, storage: null, wakeLock: null });
    none.onStatus((s) => (last = s));
    await none.start();
    expect(last!.state).toBe("unsupported");
    const cancelled = createWebBluetoothTransport({
      bluetooth: {
        requestDevice: () =>
          Promise.reject(Object.assign(new Error("x"), { name: "NotFoundError" })),
      },
      storage: null,
      wakeLock: null,
    });
    cancelled.onStatus((s) => (last = s));
    await cancelled.start();
    expect(last!.state).toBe("off");
  });

  test("Bildschirmsperre wird angefordert und beim Stopp freigegeben", async () => {
    const calls: string[] = [];
    const m = mock(cut(100), {
      client: {
        ...FAST,
        wakeLock: {
          request: async (t) => {
            calls.push(t);
            return { release: async () => void calls.push("release") };
          },
        },
      },
    });
    await m.transport.start();
    await wait(5);
    m.transport.stop();
    expect(calls).toEqual(["screen", "release"]);
  });
});

describe("SimTransport", () => {
  test("Vorspulen liefert jeden Punkt genau einmal, Zurückspulen meldet sich", async () => {
    const src = cut(5000);
    const t = createSimTransport(src, { speed: 50, tickMs: 5 });
    const got: GpsSample[] = [];
    let rewinds = 0;
    t.onSamples((s) => got.push(...s));
    t.onRewind(() => {
      rewinds++;
      got.length = 0;
    });
    await t.start();
    await wait(60);
    t.pause();
    const n = got.length;
    expect(n).toBeGreaterThan(10);
    await wait(20);
    expect(got.length).toBe(n);
    t.seek(src[3000].tMs);
    expect(got.map((s) => s.tMs)).toEqual(src.slice(0, 3001).map((s) => s.tMs));
    t.seek(src[100].tMs);
    expect(rewinds).toBe(1);
    expect(got.length).toBe(101);
    t.setSpeed(5000);
    t.play();
    await until(() => !t.playing);
    expect(got.length).toBe(src.length);
    t.stop();
  });
});

describe("Native Aufnahme", () => {
  test("Ereignisse, Rohdaten stückweise, Fehler als Status", async () => {
    const listeners = new Map<string, (e: never) => void>();
    const src = cut(400);
    const bytes = toUbxStream(src);
    const log: string[] = [];
    const base: TransportStatus = {
      state: "live",
      deviceName: "DRG70-X",
      batteryPct: 50,
      rateHz: 25,
      numSv: 20,
      hAccM: 1,
    };
    const plugin = {
      addListener: async (e: string, cb: (v: never) => void) => {
        listeners.set(e, cb);
        return { remove: async () => {} };
      },
      getStatus: async () => base,
      start: async () => void log.push("start"),
      stop: async () => void log.push("stop"),
      configure: async (o: { configJson: string }) => void log.push(o.configJson),
      listRecordings: async () => ({
        recordings: [{ name: "a.ubx", startedMs: 1, bytes: bytes.length }],
      }),
      readRecording: async (o: { offset: number; length: number }) => {
        const part = bytes.slice(o.offset, o.offset + o.length);
        return {
          base64: Buffer.from(part).toString("base64"),
          eof: o.offset + o.length >= bytes.length,
        };
      },
      deleteRecording: async () => {},
      openSettings: async () => {},
    } as unknown as StageRecorderPlugin;
    const t = createNativeTransport(plugin, { chunkBytes: 7001 });
    const got: GpsSample[] = [];
    const events: string[] = [];
    let status: TransportStatus | null = null;
    t.onSamples((s) => got.push(...s));
    t.onStageEvent((e) => events.push(e.type));
    t.onStatus((s) => (status = s));
    await t.start();
    expect(status!.state).toBe("live");
    listeners.get("samples")!({ hex: Buffer.from(bytes.slice(0, 1050)).toString("hex") } as never);
    listeners.get("samples")!({ hex: Buffer.from(bytes.slice(1050)).toString("hex") } as never);
    expect(got.length).toBe(src.length);
    listeners.get("stageEvent")!({ json: '{"type":"left-start","tMs":1}' } as never);
    listeners.get("stageEvent")!({ json: "kaputt" } as never);
    expect(events).toEqual(["left-start"]);
    const [rec] = await t.listRecordings();
    expect(Bun.hash(await t.readRecording(rec.name))).toBe(Bun.hash(bytes));
    await t.configure({ rally: day.rally, courses: day.courses });
    expect(JSON.parse(log.at(-1)!).rally.id).toBe(day.rally.id);
    t.stop();
    expect(log).toContain("stop");
  });
});

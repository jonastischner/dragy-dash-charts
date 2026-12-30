// Simulierte Dragy auf GATT-Byte-Ebene plus einfacher Abspieler für die Demo.
import type { GpsSample, TransportStatus } from "../types";
import { createRng } from "../sim/rng";
import { encodeFrame, encodePvtFrame } from "../sim/ubxStream";
import {
  bytesToHex,
  classifyDragy,
  DRAGY_COMMAND,
  DRAGY_HANDSHAKE,
  DRAGY_SERVICE,
  DRAGY_STATUS,
  DRAGY_STREAM,
  RATE_25HZ_HEX,
  RATE_QUERY_HEX,
} from "./dragyProtocol";
import { createEmitter, OFF_STATUS, type Transport } from "./types";
import type { BtApi, BtCharacteristic, BtDevice, BtServer } from "./webBluetooth";
import { createWebBluetoothTransport, type WebBluetoothOptions } from "./webBluetooth";

export interface MockDropout {
  /** Zeitpunkt in ms nach dem ersten Messpunkt. */
  atMs: number;
  durationMs: number;
  /** "disconnect": Verbindung bricht ab. "silence": verbunden, aber es kommt nichts. */
  kind: "disconnect" | "silence";
}

export interface MockDragyOptions {
  speedup?: number;
  /** Kleinste und größte Paketlänge in Byte. */
  chunkSizes?: [number, number];
  dropouts?: MockDropout[];
  name?: string;
  battery?: number;
  /** Messrate, bis der 25-Hz-Befehl kommt. */
  initialHz?: number;
  seed?: number;
  tickMs?: number;
  /** Nur für Fehlerfälle: Handshake wird nie akzeptiert. */
  rejectHandshake?: boolean;
  /** Einstellungen für den mitgelieferten Client. */
  client?: WebBluetoothOptions;
}

export interface MockDragy {
  /** Ersatz für navigator.bluetooth. */
  bluetooth: BtApi & { requests: number };
  /** Echter Web-Bluetooth-Client, verbunden mit dem simulierten Gerät. */
  transport: ReturnType<typeof createWebBluetoothTransport>;
  /** Alles, was der Client geschrieben hat. */
  writes: Array<{ uuid: string; hex: string }>;
  readonly connections: number;
  readonly hz: number;
  /** Alle Messpunkte sind durchgelaufen. */
  finished: Promise<void>;
  /** Verbindung von Geräteseite trennen. */
  drop(): void;
  dispose(): void;
}

const later = <T>(v: T, ms = 1): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));
const gattError = (msg: string, name = "NetworkError") => Object.assign(new Error(msg), { name });

export function createMockDragy(samples: GpsSample[], opt: MockDragyOptions = {}): MockDragy {
  const speedup = opt.speedup ?? 1;
  const [minLen, maxLen] = opt.chunkSizes ?? [20, 244];
  const rng = createRng(opt.seed ?? 7);
  const name = opt.name ?? "DRG70-SIMULATION";
  const needsShake = classifyDragy(name).handshake;
  const dropouts = opt.dropouts ?? [];
  const writes: MockDragy["writes"] = [];
  const t0 = samples[0]?.tMs ?? 0;

  let connected = false;
  let unlocked = false;
  let notifying = false;
  let hz = opt.initialHz ?? 25;
  let connections = 0;
  let next = 0;
  let clock = 0;
  let last = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let busy = false;
  let challenge = new Uint8Array(4);
  let queue: Uint8Array[] = [];
  let done: () => void = () => {};
  const finished = new Promise<void>((r) => (done = r));

  const outage = () => dropouts.find((d) => clock >= d.atMs && clock < d.atMs + d.durationMs);

  /** Wie Chrome: ein zweiter Vorgang während des ersten schlägt fehl. */
  async function op<T>(fn: () => T): Promise<T> {
    if (busy) throw gattError("GATT operation already in progress.");
    if (!connected) throw gattError("GATT Server is disconnected.");
    busy = true;
    try {
      await later(null);
      if (!connected) throw gattError("GATT Server is disconnected.");
      return fn();
    } finally {
      busy = false;
    }
  }

  class Characteristic extends EventTarget implements BtCharacteristic {
    value: DataView | null = null;
    constructor(readonly uuid: string) {
      super();
    }
    readValue(): Promise<DataView> {
      return op(() => {
        if (this.uuid === DRAGY_HANDSHAKE) {
          challenge = new Uint8Array([rng.int(0, 255), rng.int(0, 255), 0x55, 0xaa]);
          return new DataView(challenge.buffer);
        }
        if (this.uuid === DRAGY_STATUS)
          return new DataView(new Uint8Array([0, opt.battery ?? 86, 0, 0]).buffer);
        throw gattError("GATT operation not permitted.", "NotSupportedError");
      });
    }
    writeValueWithResponse(v: BufferSource): Promise<void> {
      const src = ArrayBuffer.isView(v)
        ? new Uint8Array(v.buffer as ArrayBuffer, v.byteOffset, v.byteLength)
        : new Uint8Array(v);
      const b = src.slice();
      return op(() => {
        writes.push({ uuid: this.uuid, hex: bytesToHex(b) });
        if (this.uuid === DRAGY_HANDSHAKE) {
          const [a, c] = challenge;
          // Falsche Antwort: das Gerät schweigt einfach, wie das Original
          unlocked =
            !opt.rejectHandshake &&
            b.length === 4 &&
            b[0] === a &&
            b[1] === c &&
            b[2] === (a ^ c) &&
            b[3] === (a & c);
        } else if (this.uuid === DRAGY_COMMAND && (unlocked || !needsShake)) {
          const hex = bytesToHex(b);
          if (hex === RATE_25HZ_HEX) hz = 25;
          if (hex === RATE_QUERY_HEX) {
            const ms = 1000 / hz;
            queue.push(
              encodeFrame(
                6,
                0x8b,
                new Uint8Array([1, 0, 0, 0, 1, 0, 0x21, 0x30, ms & 255, ms >> 8]),
              ),
            );
          }
        }
      });
    }
    startNotifications(): Promise<unknown> {
      return op(() => {
        notifying = true;
        begin();
        return this;
      });
    }
    deliver(b: Uint8Array) {
      this.value = new DataView(b.slice().buffer);
      this.dispatchEvent(new Event("characteristicvaluechanged"));
    }
  }

  const chars = new Map(
    [DRAGY_COMMAND, DRAGY_STREAM, DRAGY_HANDSHAKE, DRAGY_STATUS].map((u) => [
      u,
      new Characteristic(u),
    ]),
  );
  const stream = chars.get(DRAGY_STREAM) as Characteristic;

  class Device extends EventTarget implements BtDevice {
    readonly id = "mock-dragy";
    readonly name = name;
    readonly gatt: BtServer = {
      get connected() {
        return connected;
      },
      connect: async () => {
        await later(null, 2);
        if (outage()?.kind === "disconnect") throw gattError("Connection attempt failed.");
        connected = true;
        unlocked = false;
        notifying = false;
        queue = [];
        connections++;
        return this.gatt;
      },
      disconnect: () => cut(),
      getPrimaryService: async (uuid: string) => {
        if (!connected) throw gattError("GATT Server is disconnected.");
        if (uuid !== DRAGY_SERVICE) throw gattError("No Services matching UUID.", "NotFoundError");
        return {
          getCharacteristic: async (u: string) => {
            const c = chars.get(u);
            if (!connected || !c)
              throw gattError("No Characteristics matching UUID.", "NotFoundError");
            return c;
          },
        };
      },
    };
  }
  const device = new Device();

  function cut() {
    if (!connected) return;
    connected = false;
    notifying = false;
    queue = []; // halber Frame geht verloren
    device.dispatchEvent(new Event("gattserverdisconnected"));
  }

  /** Virtuelle Zeit läuft ab dem ersten Abonnement und auch während der Abrisse weiter. */
  function begin() {
    if (timer) return;
    last = performance.now();
    timer = setInterval(tick, opt.tickMs ?? 10);
  }
  function tick() {
    const now = performance.now();
    // Sprünge begrenzen, damit ein ausgelasteter Rechner keine Abrisse überspringt
    clock += Math.min(now - last, 50) * speedup;
    last = now;
    const out = outage();
    if (out?.kind === "disconnect") cut();
    const live = connected && notifying && (unlocked || !needsShake) && !out;
    while (next < samples.length && samples[next].tMs - t0 <= clock) {
      const s = samples[next++];
      const step = 1000 / hz;
      if (!live || Math.round(s.tMs / 40) % Math.round(step / 40) !== 0) continue;
      queue.push(encodePvtFrame(s, rng.range(-20_000, 20_000)));
    }
    if (live && queue.length) {
      let total = 0;
      for (const f of queue) total += f.length;
      const all = new Uint8Array(total);
      let at = 0;
      for (const f of queue) {
        all.set(f, at);
        at += f.length;
      }
      queue = [];
      for (let i = 0; i < all.length && connected;) {
        const n = rng.int(minLen, maxLen);
        stream.deliver(all.subarray(i, i + n));
        i += n;
      }
    }
    if (next >= samples.length) done();
  }

  const bluetooth = {
    requests: 0,
    async requestDevice() {
      bluetooth.requests++;
      return device;
    },
    /** Wie im Browser: erst nach der ersten Kopplung bekannt. */
    async getDevices() {
      return bluetooth.requests > 0 ? [device] : [];
    },
  };

  const transport = createWebBluetoothTransport({
    bluetooth,
    storage: null,
    wakeLock: null,
    ...opt.client,
  });
  return {
    bluetooth,
    transport,
    writes,
    get connections() {
      return connections;
    },
    get hz() {
      return hz;
    },
    finished,
    drop: cut,
    dispose() {
      transport.stop();
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Abspieler für die Demo
// ---------------------------------------------------------------------------

export interface SimTransport extends Transport {
  play(): void;
  pause(): void;
  readonly playing: boolean;
  /** Vorwärts liefert alle übersprungenen Punkte in einem Rutsch; rückwärts meldet onRewind. */
  seek(tMs: number): void;
  setSpeed(factor: number): void;
  readonly speed: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly positionMs: number;
  onPosition(cb: (tMs: number) => void): () => void;
  /** Vor erneuter Ausgabe früherer Punkte: Engine neu anlegen. */
  onRewind(cb: () => void): () => void;
}

export function createSimTransport(
  samples: GpsSample[],
  opt: { speed?: number; tickMs?: number } = {},
): SimTransport {
  const out = createEmitter<GpsSample[]>();
  const statusOut = createEmitter<TransportStatus>();
  const position = createEmitter<number>();
  const rewind = createEmitter<void>();
  const fromMs = samples[0]?.tMs ?? 0;
  const toMs = samples[samples.length - 1]?.tMs ?? 0;
  let speed = opt.speed ?? 10;
  let pos = fromMs;
  let next = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let last = 0;
  let status: TransportStatus = { ...OFF_STATUS };

  const setStatus = (s: TransportStatus) => {
    status = s;
    statusOut.emit(s);
  };
  const report = () => {
    const s = next > 0 ? samples[next - 1] : null;
    // Bluetooth-Lücke in den Daten auch als Abriss anzeigen
    const lost = s !== null && next < samples.length && pos - s.tMs > 1500;
    setStatus({
      state: lost ? "lost" : "live",
      deviceName: "Dragy (Simulation)",
      batteryPct: 86,
      rateHz: lost ? null : 25,
      numSv: lost ? null : (s?.numSv ?? null),
      hAccM: lost ? null : (s?.hAccM ?? null),
    });
  };
  const advance = (to: number) => {
    pos = Math.min(to, toMs);
    const a = next;
    while (next < samples.length && samples[next].tMs <= pos) next++;
    if (next > a) out.emit(samples.slice(a, next));
    position.emit(pos);
  };
  const halt = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  let sinceReport = 0;
  const tick = () => {
    const now = performance.now();
    const dt = now - last;
    last = now;
    advance(pos + dt * speed);
    sinceReport += dt;
    if (sinceReport > 250) {
      sinceReport = 0;
      report();
    }
    if (pos >= toMs) {
      halt();
      report();
    }
  };
  const play = () => {
    if (timer || !samples.length) return;
    last = performance.now();
    timer = setInterval(tick, opt.tickMs ?? 40);
    report();
  };
  return {
    async start() {
      play();
    },
    stop() {
      halt();
      setStatus({ ...OFF_STATUS });
    },
    play,
    pause: halt,
    get playing() {
      return timer !== null;
    },
    seek(tMs) {
      const t = Math.max(fromMs, Math.min(toMs, tMs));
      if (t < pos) {
        rewind.emit();
        next = 0;
      }
      advance(t);
    },
    setSpeed(f) {
      speed = Math.max(0.1, f);
    },
    get speed() {
      return speed;
    },
    fromMs,
    toMs,
    get positionMs() {
      return pos;
    },
    onSamples: out.on,
    onStatus(cb) {
      cb(status);
      return statusOut.on(cb);
    },
    onPosition: position.on,
    onRewind: (cb) => rewind.on(cb),
  };
}

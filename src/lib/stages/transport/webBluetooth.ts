// Dragy über Web Bluetooth (Chrome/Edge auf Android und Desktop).
// Einmal koppeln, danach verbindet sich der Client ohne Zutun immer wieder neu.
import type { GpsSample, TransportStatus } from "../types";
import { createUbxDecoder } from "../ubx";
import {
  classifyDragy,
  commandBytes,
  DRAGY_COMMAND,
  DRAGY_HANDSHAKE,
  DRAGY_NAME_PREFIX,
  DRAGY_SERVICE,
  DRAGY_STATUS,
  DRAGY_STREAM,
  handshakeResponse,
  parseBattery,
  RATE_25HZ_HEX,
} from "./dragyProtocol";
import { createEmitter, OFF_STATUS, type Transport } from "./types";

// Nur der benutzte Ausschnitt der Web-Bluetooth-API (nicht in lib.dom enthalten).
export interface BtCharacteristic extends EventTarget {
  readonly value?: DataView | null;
  readValue(): Promise<DataView>;
  writeValue?(v: BufferSource): Promise<void>;
  writeValueWithResponse?(v: BufferSource): Promise<void>;
  startNotifications(): Promise<unknown>;
}
export interface BtServer {
  readonly connected: boolean;
  connect(): Promise<BtServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{
    getCharacteristic(uuid: string): Promise<BtCharacteristic>;
  }>;
}
export interface BtDevice extends EventTarget {
  readonly id: string;
  readonly name?: string;
  readonly gatt?: BtServer;
  watchAdvertisements?(opts?: { signal?: AbortSignal }): Promise<void>;
}
export interface BtApi {
  requestDevice(opts: unknown): Promise<BtDevice>;
  getDevices?(): Promise<BtDevice[]>;
}

export interface WebBluetoothOptions {
  bluetooth?: BtApi | null;
  /** Merkt sich das zuletzt benutzte Gerät. */
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  wakeLock?: { request(type: "screen"): Promise<{ release(): Promise<void> }> } | null;
  /** Wartezeiten zwischen Verbindungsversuchen in ms. */
  backoffMs?: number[];
  /** Ohne Daten länger als das gilt die Verbindung als tot. */
  silenceMs?: number;
  connectTimeoutMs?: number;
  batteryEveryMs?: number;
}

export interface WebBluetoothTransport extends Transport {
  /** Automatischer Start ohne Tastendruck. false = noch kein Gerät gekoppelt. */
  resume(): Promise<boolean>;
  onRaw(cb: (bytes: Uint8Array) => void): () => void;
}

const STORAGE_KEY = "stages.dragyId";
const env = globalThis as unknown as {
  navigator?: { bluetooth?: BtApi; wakeLock?: WebBluetoothOptions["wakeLock"] };
  localStorage?: Storage;
  document?: Document;
};

export function webBluetoothSupported(): boolean {
  return !!env.navigator?.bluetooth;
}

const bytesOf = (v: DataView) =>
  new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));

export function createWebBluetoothTransport(opt: WebBluetoothOptions = {}): WebBluetoothTransport {
  const bt = opt.bluetooth === undefined ? env.navigator?.bluetooth : opt.bluetooth;
  const wake = opt.wakeLock === undefined ? env.navigator?.wakeLock : opt.wakeLock;
  let storage: WebBluetoothOptions["storage"] = opt.storage ?? null;
  if (opt.storage === undefined) {
    try {
      storage = env.localStorage ?? null;
    } catch {
      storage = null; // Speicher gesperrt (privates Fenster)
    }
  }
  const backoff = opt.backoffMs ?? [300, 1000, 2000, 4000, 8000, 15000];
  const silenceMs = opt.silenceMs ?? 5000;
  const connectTimeoutMs = opt.connectTimeoutMs ?? 20_000;
  const batteryEveryMs = opt.batteryEveryMs ?? 60_000;

  const samples = createEmitter<GpsSample[]>();
  const raw = createEmitter<Uint8Array>();
  const statusOut = createEmitter<TransportStatus>();
  let status: TransportStatus = { ...OFF_STATUS };
  const setStatus = (p: Partial<TransportStatus>) => {
    const next = { ...status, ...p };
    if ((Object.keys(next) as Array<keyof TransportStatus>).every((k) => next[k] === status[k]))
      return;
    status = next;
    statusOut.emit(next);
  };

  /** Jede start()/stop()-Runde bekommt eine Nummer; Reste alter Runden beenden sich selbst. */
  let round = 0;
  let device: BtDevice | null = null;
  let endLink: ((why: string) => void) | null = null;
  let wakeUp: (() => void) | null = null;
  let advertAbort: AbortController | null = null;
  let lock: { release(): Promise<void> } | null = null;

  const holdScreen = async () => {
    if (!wake || lock || env.document?.visibilityState === "hidden") return;
    try {
      const l = (lock = await wake.request("screen"));
      // Das System gibt die Sperre beim Verdecken der Seite selbst frei.
      (l as unknown as Partial<EventTarget>).addEventListener?.("release", () => {
        if (lock === l) lock = null;
      });
    } catch {
      // Akku schwach o. Ä.: Aufnahme läuft trotzdem
    }
  };
  const onVisible = () => {
    if (env.document?.visibilityState !== "visible") return;
    void holdScreen();
    wakeUp?.();
  };

  const withTimeout = <T>(p: Promise<T>, ms: number, what: string): Promise<T> =>
    new Promise((ok, fail) => {
      const t = setTimeout(() => fail(new Error(`${what}: Zeit überschritten`)), ms);
      p.then(
        (v) => {
          clearTimeout(t);
          ok(v);
        },
        (e) => {
          clearTimeout(t);
          fail(e);
        },
      );
    });

  const write = (c: BtCharacteristic, b: Uint8Array): Promise<void> => {
    const buf = b as unknown as BufferSource;
    if (c.writeValueWithResponse) return c.writeValueWithResponse(buf);
    if (c.writeValue) return c.writeValue(buf);
    return Promise.reject(new Error("Schreiben nicht möglich"));
  };

  /** Eine Verbindung von Anfang bis Ende. Liefert true, wenn Daten geflossen sind. */
  async function runLink(dev: BtDevice, my: number): Promise<boolean> {
    const gatt = dev.gatt;
    if (!gatt) throw new Error("Gerät ohne GATT");
    const model = classifyDragy(dev.name);
    let gotData = false;
    let finish: () => void = () => {};
    const ended = new Promise<void>((r) => (finish = r));
    let over = false;
    const end = () => {
      over = true;
      finish();
    };
    endLink = end;
    dev.addEventListener("gattserverdisconnected", end);
    const timers: Array<ReturnType<typeof setInterval>> = [];
    let stream: BtCharacteristic | null = null;
    let onValue: (() => void) | null = null;
    const guard = () => {
      if (over || my !== round) throw new Error("Verbindung abgebrochen");
    };
    try {
      const server = await withTimeout(gatt.connect(), connectTimeoutMs, "Verbinden");
      guard();
      const service = await withTimeout(server.getPrimaryService(DRAGY_SERVICE), 10_000, "Dienst");
      if (model.handshake) {
        const shake = await service.getCharacteristic(DRAGY_HANDSHAKE);
        let challenge = bytesOf(await withTimeout(shake.readValue(), 5000, "Handshake"));
        if (challenge.length < 2) challenge = bytesOf(await shake.readValue());
        await withTimeout(write(shake, handshakeResponse(challenge)), 5000, "Handshake");
        guard();
      }

      const decoder = createUbxDecoder(); // frisch je Verbindung: Frame-Reste sind wertlos
      const s = (stream = await service.getCharacteristic(DRAGY_STREAM));
      let lastData = Date.now();
      let window: number[] = [];
      let rate: number | null = null;
      let rateAsked = false;
      let lastSample: GpsSample | null = null;
      onValue = () => {
        if (!s.value || my !== round) return;
        const bytes = bytesOf(s.value);
        lastData = Date.now();
        raw.emit(bytes);
        const list = decoder.push(bytes);
        if (!list.length) return;
        gotData = true;
        lastSample = list[list.length - 1];
        for (const p of list) window.push(p.tMs);
        if (window.length > 60) window = window.slice(-60);
        if (window.length >= 15) {
          // Median der Abstände: einzelne verlorene Pakete drücken die Rate nicht.
          const d = window.slice(1).map((t, i) => t - window[i]);
          d.sort((a, b) => a - b);
          const mid = d[d.length >> 1];
          if (mid > 0) rate = Math.round(1000 / mid);
        }
        if (status.state !== "live") publish();
        samples.emit(list);
      };
      const publish = () =>
        setStatus({
          state: "live",
          message: undefined,
          rateHz: rate,
          numSv: lastSample?.numSv ?? null,
          hAccM: lastSample?.hAccM ?? null,
        });
      s.addEventListener("characteristicvaluechanged", onValue);
      await withTimeout(s.startNotifications(), 10_000, "Abonnieren");
      guard();
      lastData = Date.now();

      // GATT erlaubt nur einen Vorgang gleichzeitig: alles Weitere läuft hintereinander.
      let chain: Promise<unknown> = Promise.resolve();
      const enqueue = (job: () => Promise<unknown>) => {
        chain = chain
          .then(() => (over ? undefined : withTimeout(job(), 5000, "GATT")))
          .catch(() => undefined);
      };
      const battery = () =>
        enqueue(async () => {
          const c = await service.getCharacteristic(DRAGY_STATUS);
          const pct = parseBattery(bytesOf(await c.readValue()));
          if (!over) setStatus({ batteryPct: pct });
        });
      battery();
      timers.push(setInterval(battery, batteryEveryMs));
      timers.push(
        setInterval(
          () => {
            if (Date.now() - lastData > silenceMs) return end();
            if (gotData) publish();
            if (rate !== null && rate < 20 && !rateAsked && window.length >= 25) {
              rateAsked = true;
              window = [];
              enqueue(async () =>
                write(await service.getCharacteristic(DRAGY_COMMAND), commandBytes(RATE_25HZ_HEX)),
              );
            }
          },
          Math.min(1000, silenceMs / 3),
        ),
      );
      await ended;
      return gotData;
    } finally {
      over = true;
      timers.forEach(clearInterval);
      if (stream && onValue) stream.removeEventListener("characteristicvaluechanged", onValue);
      dev.removeEventListener("gattserverdisconnected", end);
      if (endLink === end) endLink = null;
      try {
        gatt.disconnect(); // bricht auch einen hängenden Verbindungsversuch ab
      } catch {
        // schon getrennt
      }
    }
  }

  /** Pause bis zum nächsten Versuch; endet früher, sobald sich das Gerät per Funk meldet. */
  function pause(dev: BtDevice, ms: number): Promise<void> {
    return new Promise((ok) => {
      const done = () => {
        clearTimeout(t);
        dev.removeEventListener("advertisementreceived", done);
        advertAbort?.abort();
        advertAbort = null;
        if (wakeUp === done) wakeUp = null;
        ok();
      };
      const t = setTimeout(done, ms);
      wakeUp = done;
      if (dev.watchAdvertisements && ms >= 1000) {
        advertAbort = new AbortController();
        dev.addEventListener("advertisementreceived", done);
        dev.watchAdvertisements({ signal: advertAbort.signal }).catch(() => undefined);
      }
    });
  }

  async function keepConnected(dev: BtDevice, my: number) {
    let tries = 0;
    let everLive = false;
    while (my === round) {
      setStatus({ state: everLive ? "lost" : "connecting", deviceName: dev.name ?? "Dragy" });
      try {
        if (await runLink(dev, my)) {
          tries = 0;
          everLive = true;
        }
        if (my === round) setStatus({ message: "Verbindung unterbrochen, verbinde neu …" });
      } catch (e) {
        if (my === round)
          setStatus({ message: `Verbinde neu … (${e instanceof Error ? e.message : String(e)})` });
      }
      if (my !== round) return;
      setStatus({ state: everLive ? "lost" : "searching", rateHz: null, numSv: null, hAccM: null });
      await pause(dev, backoff[Math.min(tries++, backoff.length - 1)]);
    }
  }

  async function knownDevice(): Promise<BtDevice | null> {
    if (device) return device;
    if (!bt?.getDevices) return null;
    try {
      const list = (await bt.getDevices()).filter((d) => d.name?.startsWith(DRAGY_NAME_PREFIX));
      const id = storage?.getItem(STORAGE_KEY);
      return list.find((d) => d.id === id) ?? list[0] ?? null;
    } catch {
      return null;
    }
  }

  function launch(dev: BtDevice): boolean {
    if (!classifyDragy(dev.name).ubx) {
      setStatus({
        state: "error",
        deviceName: dev.name ?? null,
        message: "Dieses ältere Dragy-Modell wird nicht unterstützt.",
      });
      return false;
    }
    device = dev;
    try {
      storage?.setItem(STORAGE_KEY, dev.id);
    } catch {
      // ohne Merkzettel geht es auch
    }
    const my = ++round;
    env.document?.addEventListener("visibilitychange", onVisible);
    void holdScreen();
    void keepConnected(dev, my);
    return true;
  }

  const running = () => ["searching", "connecting", "live", "lost"].includes(status.state);

  return {
    async start() {
      if (running()) return;
      if (!bt) {
        setStatus({
          state: "unsupported",
          message: "Dieser Browser kann kein Bluetooth. Chrome auf Android oder die App benutzen.",
        });
        return;
      }
      const my = round;
      setStatus({ state: "searching", message: undefined });
      let dev = await knownDevice();
      if (!dev) {
        try {
          dev = await bt.requestDevice({
            filters: [{ services: [DRAGY_SERVICE] }, { namePrefix: DRAGY_NAME_PREFIX }],
            optionalServices: [DRAGY_SERVICE],
          });
        } catch (e) {
          const name = (e as { name?: string })?.name;
          setStatus(
            name === "NotFoundError"
              ? { state: "off", message: "Kein Gerät ausgewählt." }
              : { state: "error", message: e instanceof Error ? e.message : String(e) },
          );
          return;
        }
      }
      if (my === round) launch(dev);
    },
    async resume() {
      if (running()) return true;
      const my = round;
      const dev = await knownDevice();
      if (!dev || my !== round) return false;
      return launch(dev);
    },
    stop() {
      round++;
      endLink?.("stop");
      wakeUp?.();
      env.document?.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => undefined);
      lock = null;
      setStatus({ ...OFF_STATUS, message: undefined });
    },
    onSamples: samples.on,
    onRaw: raw.on,
    onStatus(cb) {
      cb(status);
      return statusOut.on(cb);
    },
  };
}

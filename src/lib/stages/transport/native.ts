// Native Aufnahme (iOS): Bluetooth, Speicherung und Engine laufen in Swift weiter, auch wenn die
// WebView eingefroren ist. Diese Datei ist nur die Fernbedienung und die Live-Anzeige dazu.
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { EngineConfig, EngineEvent, GpsSample, TransportStatus } from "../types";
import { createUbxDecoder } from "../ubx";
import { hexToBytes } from "./dragyProtocol";
import { createEmitter, OFF_STATUS, type Transport, type Unsubscribe } from "./types";

export interface NativeRecording {
  name: string;
  startedMs: number;
  bytes: number;
}

export interface StageRecorderPlugin {
  configure(o: { configJson: string }): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  getStatus(): Promise<TransportStatus>;
  listRecordings(): Promise<{ recordings: NativeRecording[] }>;
  readRecording(o: { name: string; offset: number; length: number }): Promise<{
    base64: string;
    eof: boolean;
  }>;
  deleteRecording(o: { name: string }): Promise<void>;
  openSettings(): Promise<void>;
  addListener(event: "status", cb: (s: TransportStatus) => void): Promise<PluginListenerHandle>;
  /** Nur im Vordergrund und gebündelt; vollständig ist allein die Aufzeichnung. */
  addListener(event: "samples", cb: (e: { hex: string }) => void): Promise<PluginListenerHandle>;
  addListener(
    event: "stageEvent",
    cb: (e: { json: string }) => void,
  ): Promise<PluginListenerHandle>;
}

export const StageRecorder = registerPlugin<StageRecorderPlugin>("StageRecorder");

export function nativeRecorderAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("StageRecorder");
}

export interface NativeTransport extends Transport {
  configure(cfg: EngineConfig): Promise<void>;
  onStageEvent(cb: (e: EngineEvent) => void): Unsubscribe;
  listRecordings(): Promise<NativeRecording[]>;
  /** Ganze Aufzeichnung (rohes UBX) stückweise holen. */
  readRecording(name: string, onProgress?: (bytes: number) => void): Promise<Uint8Array>;
  deleteRecording(name: string): Promise<void>;
  openSettings(): Promise<void>;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function createNativeTransport(
  plugin: StageRecorderPlugin = StageRecorder,
  opt: { chunkBytes?: number } = {},
): NativeTransport {
  const chunk = opt.chunkBytes ?? 512 * 1024;
  const samples = createEmitter<GpsSample[]>();
  const statusOut = createEmitter<TransportStatus>();
  const stage = createEmitter<EngineEvent>();
  const decoder = createUbxDecoder();
  let status: TransportStatus = { ...OFF_STATUS };
  let wired: Promise<void> | null = null;

  const setStatus = (s: TransportStatus) => {
    status = { ...OFF_STATUS, ...s };
    statusOut.emit(status);
  };
  /** Einmal anmelden und angemeldet bleiben: die native Aufnahme kann schon laufen. */
  const wire = () =>
    (wired ??= (async () => {
      await plugin.addListener("status", setStatus);
      await plugin.addListener("samples", (e) => {
        const list = decoder.push(hexToBytes(e.hex));
        if (list.length) samples.emit(list);
      });
      await plugin.addListener("stageEvent", (e) => {
        let ev: EngineEvent;
        try {
          ev = JSON.parse(e.json) as EngineEvent;
        } catch {
          return;
        }
        stage.emit(ev);
      });
      setStatus(await plugin.getStatus());
    })().catch((e) => {
      wired = null;
      throw e;
    }));

  const fail = (e: unknown) =>
    setStatus({ ...status, state: "error", message: e instanceof Error ? e.message : String(e) });

  return {
    async start() {
      try {
        await wire();
        await plugin.start();
      } catch (e) {
        fail(e);
      }
    },
    stop() {
      plugin.stop().catch(fail);
    },
    async configure(cfg) {
      await wire();
      // Funktionen (newId) fallen in JSON weg, die native Engine vergibt eigene Kennungen.
      await plugin.configure({ configJson: JSON.stringify(cfg) });
    },
    onSamples: samples.on,
    onStageEvent: stage.on,
    onStatus(cb) {
      cb(status);
      wire().catch(fail);
      return statusOut.on(cb);
    },
    async listRecordings() {
      return (await plugin.listRecordings()).recordings;
    },
    async readRecording(name, onProgress) {
      const parts: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const r = await plugin.readRecording({ name, offset: size, length: chunk });
        const b = base64ToBytes(r.base64);
        parts.push(b);
        size += b.length;
        onProgress?.(size);
        // Leeres Stück ohne eof wäre sonst eine Endlosschleife
        if (r.eof || b.length === 0) break;
      }
      const out = new Uint8Array(size);
      let at = 0;
      for (const p of parts) {
        out.set(p, at);
        at += p.length;
      }
      return out;
    },
    deleteRecording: (name) => plugin.deleteRecording({ name }),
    openSettings: () => plugin.openSettings(),
  };
}

import type { GpsSample, TransportStatus } from "../types";

export type Unsubscribe = () => void;

/** Gemeinsame Schnittstelle: Web Bluetooth, native Aufnahme, Simulation. */
export interface Transport {
  /** Web Bluetooth: beim allerersten Mal aus einem Tastendruck heraus aufrufen (Kopplung). */
  start(): Promise<void>;
  stop(): void;
  onSamples(cb: (s: GpsSample[]) => void): Unsubscribe;
  onStatus(cb: (s: TransportStatus) => void): Unsubscribe;
  /** Rohbytes von FD02 für die Tagesaufzeichnung; fehlt, wenn die native Seite selbst speichert. */
  onRaw?(cb: (bytes: Uint8Array) => void): Unsubscribe;
}

export interface Emitter<T> {
  on(cb: (v: T) => void): Unsubscribe;
  emit(v: T): void;
}

export function createEmitter<T>(): Emitter<T> {
  const set = new Set<(v: T) => void>();
  return {
    on(cb) {
      set.add(cb);
      return () => void set.delete(cb);
    },
    emit(v) {
      for (const cb of [...set]) {
        try {
          cb(v);
        } catch (e) {
          // Ein Fehler in der Anzeige darf die Aufnahme nicht anhalten.
          console.error("[transport]", e);
        }
      }
    },
  };
}

export const OFF_STATUS: TransportStatus = {
  state: "off",
  deviceName: null,
  batteryPct: null,
  rateHz: null,
  numSv: null,
  hAccM: null,
};

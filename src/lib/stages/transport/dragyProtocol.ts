// Dragy-BLE: Kennungen, Handshake und die einzigen beiden Befehle, die wir je senden.
// Alles andere (Signalmodus-Umschaltung, Geräteupdate, Werkstest) bleibt bewusst draußen:
// Teile davon beschreiben einmalig brennbaren Speicher im Empfänger.

const uuid = (short: string) => `0000${short}-0000-1000-8000-00805f9b34fb`;

export const DRAGY_SERVICE = uuid("fd00");
export const DRAGY_COMMAND = uuid("fd01");
export const DRAGY_STREAM = uuid("fd02");
export const DRAGY_HANDSHAKE = uuid("fd03");
export const DRAGY_STATUS = uuid("fd04");
export const DRAGY_NAME_PREFIX = "DRG";

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s.toUpperCase();
}

/** Fragt die eingestellte Messrate ab, ändert nichts. */
export const RATE_QUERY_HEX = "B562068B08000000000001002130EB07";
/** 40 ms Messintervall, Ziel RAM + BBR, also umkehrbar. */
export const RATE_25HZ_HEX = "B562068A0A00000300000100213028001753";

const ALLOWED: readonly string[] = [RATE_QUERY_HEX, RATE_25HZ_HEX];

/** Liefert die Bytes eines Befehls und verweigert alles, was nicht auf der Liste steht. */
export function commandBytes(hex: string): Uint8Array {
  if (!ALLOWED.includes(hex.toUpperCase())) throw new Error("Dragy: Befehl nicht freigegeben");
  return hexToBytes(hex);
}

/** Antwort auf die zwei Zufallsbytes aus FD03. */
export function handshakeResponse(challenge: Uint8Array): Uint8Array {
  if (challenge.length < 2) throw new Error("Dragy: Handshake-Antwort zu kurz");
  const a = challenge[0];
  const b = challenge[1];
  return new Uint8Array([a, b, a ^ b, a & b]);
}

/** Akkustand in % aus FD04 (Byte 1), null wenn nicht enthalten. */
export function parseBattery(status: Uint8Array): number | null {
  return status.length >= 2 && status[1] <= 100 ? status[1] : null;
}

/** Messrate aus der Antwort auf RATE_QUERY_HEX, sonst null. */
export function parseRateReply(frame: Uint8Array): number | null {
  // B5 62 | 06 8B | 0A 00 | 01 00 00 00 | 01 00 21 30 | ms (LE) | Prüfsumme
  if (
    frame.length !== 18 ||
    !bytesToHex(frame.subarray(0, 14)).startsWith("B562068B0A000100000001002130")
  )
    return null;
  const ms = frame[14] | (frame[15] << 8);
  return ms > 0 ? 1000 / ms : null;
}

export interface DragyModel {
  label: string;
  /** Sendet UBX NAV-PVT auf FD02 (ältere Geräte senden Text). */
  ubx: boolean;
  handshake: boolean;
}

export function classifyDragy(name: string | null | undefined): DragyModel {
  const n = (name ?? "").toUpperCase();
  if (n.includes("DRGLT")) return { label: "Dragy Lite", ubx: true, handshake: false };
  if (n.includes("DRGPR")) return { label: "Dragy Pro", ubx: true, handshake: true };
  if (/DRG7\d/.test(n)) return { label: "Dragy", ubx: true, handshake: true };
  if (n.includes("DRG69") || n.includes("DRGUS") || n.includes("P-GEAR"))
    return { label: "Dragy (alte Bauart)", ubx: false, handshake: true };
  // Unbekannte neue Bezeichnung: wie das aktuelle Gerät behandeln.
  return { label: "Dragy", ubx: true, handshake: true };
}

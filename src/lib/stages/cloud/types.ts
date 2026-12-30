// Schmale Schnittstelle zum Kontospeicher. Der Abgleich kennt nur sie – im Test
// steckt eine Attrappe dahinter, in der App supabaseAdapter.ts.
import type { ChangeKind } from "../store";

export interface CloudBlobPart {
  /** Pfad unterhalb des Benutzerordners. */
  p: string;
  /** Messpunkte und Bytes in diesem Teil. */
  n: number;
  size: number;
  /** Prüfsumme des ungepackten Inhalts. */
  h: string;
}
export interface CloudBlob {
  n: number;
  hash: string;
  parts: CloudBlobPart[];
}

export interface CloudIndexRow {
  kind: ChangeKind;
  id: string;
  rev: number;
}
export interface CloudRow extends CloudIndexRow {
  data: { v?: 1; item?: Record<string, unknown>; blob?: CloudBlob | null };
  updated_at: number;
  deleted: boolean;
}

export interface CloudUser {
  id: string;
  email: string | null;
}

export interface StageCloud {
  /** Angemeldeter Benutzer aus der gespeicherten Sitzung, ohne Serveranfrage. */
  getUser(): Promise<CloudUser | null>;
  onAuthChange(l: (u: CloudUser | null) => void): () => void;
  /** Alle Datensätze des Benutzers, nur Kennung und Fassung. */
  index(userId: string): Promise<CloudIndexRow[]>;
  rows(userId: string, kind: ChangeKind, ids: string[]): Promise<CloudRow[]>;
  /**
   * Schreibt nur, wenn im Konto noch Fassung `expectedRev` steht (null = noch nichts).
   * false = ein anderes Gerät war schneller.
   */
  put(userId: string, row: CloudRow, expectedRev: number | null): Promise<boolean>;
  /** Überschreiben mit gleichem Inhalt ist erlaubt. */
  putBlob(path: string, data: Uint8Array<ArrayBuffer>): Promise<void>;
  /** null = gibt es nicht (mehr). */
  getBlob(path: string): Promise<Uint8Array | null>;
  removeBlobs(paths: string[]): Promise<void>;
}

/** offline: später erneut · server: antwortet nicht · setup: Tabelle/Ablage fehlt · auth: neu anmelden · full: Kontingent erschöpft */
export type CloudErrorCode = "offline" | "server" | "setup" | "auth" | "full" | "other";

export class CloudError extends Error {
  constructor(
    readonly code: CloudErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CloudError";
  }
}

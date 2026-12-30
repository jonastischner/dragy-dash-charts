// Anbindung an Supabase: Tabelle cloud_stage_items, Ablage stage-data.
// Nur per import() laden – die eigenständige Demo kommt ohne Supabase aus.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase as typed } from "@/integrations/supabase/client";
import {
  CloudError,
  type CloudErrorCode,
  type CloudIndexRow,
  type CloudRow,
  type CloudUser,
  type StageCloud,
} from "./types";

const TABLE = "cloud_stage_items";
const BUCKET = "stage-data";
/** PostgREST liefert höchstens 1000 Zeilen je Anfrage. */
const PAGE = 1000;
const TIMEOUT_MS = 30_000;
const BLOB_TIMEOUT_MS = 120_000;

// Die erzeugten Typen kennen die neue Tabelle erst nach der Migration.
const supabase = typed as unknown as SupabaseClient;

interface ErrLike {
  code?: string;
  message?: string;
  name?: string;
  status?: number | string;
  statusCode?: number | string;
  originalError?: { status?: number };
}

export function toCloudError(e: unknown, httpStatus?: number): CloudError {
  if (e instanceof CloudError) return e;
  const x = (e ?? {}) as ErrLike;
  const msg = x.message ?? String(e);
  const status = Number(x.statusCode ?? x.originalError?.status ?? x.status ?? httpStatus ?? 0);
  const pg = x.code ?? "";
  const mk = (code: CloudErrorCode, text: string) => new CloudError(code, text);
  if (
    /failed to fetch|load failed|networkerror|network request failed|network connection|timed? ?out|aborted|fetch failed/i.test(
      msg,
    ) ||
    x.name === "AbortError" ||
    x.name === "TimeoutError" ||
    x.name === "AuthRetryableFetchError"
  )
    return mk("offline", "Keine Verbindung zum Konto.");
  if (
    ["42P01", "42703", "42501", "PGRST205", "PGRST204"].includes(pg) ||
    /bucket not found|row-level security/i.test(msg)
  )
    return mk("setup", "Kontospeicher noch nicht eingerichtet.");
  if (["PGRST301", "PGRST302", "PGRST303"].includes(pg) || status === 401 || /jwt/i.test(msg))
    return mk("auth", "Bitte neu anmelden.");
  if (
    pg === "25006" ||
    pg === "53100" ||
    status === 402 ||
    status === 413 ||
    /quota|exceeded/i.test(msg)
  )
    return mk("full", "Der Speicherplatz des Kontos ist aufgebraucht.");
  if (status >= 500 || status === 429)
    return mk("server", "Der Kontospeicher antwortet gerade nicht.");
  return mk("other", msg);
}

async function limit<T>(p: PromiseLike<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        t = setTimeout(() => rej(new CloudError("offline", "Keine Verbindung zum Konto.")), ms);
      }),
    ]);
  } catch (e) {
    throw toCloudError(e);
  } finally {
    clearTimeout(t);
  }
}

const userOf = (u: { id: string; email?: string } | null | undefined): CloudUser | null =>
  u ? { id: u.id, email: u.email ?? null } : null;

export function createSupabaseStageCloud(): StageCloud {
  return {
    async getUser() {
      // getSession liest die gespeicherte Sitzung; getUser würde jedes Mal den Server fragen.
      const { data, error } = await limit(supabase.auth.getSession(), TIMEOUT_MS);
      if (data.session) return userOf(data.session.user);
      if (error) {
        const e = toCloudError(error);
        // Verlängern nur wegen fehlender Verbindung gescheitert: nicht abgemeldet.
        if (e.code === "offline" || e.code === "server") throw e;
      }
      return null;
    },
    onAuthChange(l) {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        // Ohne Netz und mit abgelaufener Sitzung meldet Supabase zunächst "keine Sitzung".
        if (session) l(userOf(session.user));
        else if (event === "SIGNED_OUT") l(null);
      });
      return () => data.subscription.unsubscribe();
    },
    async index(userId) {
      const out: CloudIndexRow[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error, status } = await limit(
          supabase
            .from(TABLE)
            .select("kind,id,rev")
            .eq("user_id", userId)
            .order("kind")
            .order("id")
            .range(from, from + PAGE - 1),
          TIMEOUT_MS,
        );
        if (error) throw toCloudError(error, status);
        out.push(...(data as CloudIndexRow[]));
        if (data.length < PAGE) return out;
      }
    },
    async rows(userId, kind, ids) {
      const { data, error, status } = await limit(
        supabase
          .from(TABLE)
          .select("kind,id,rev,data,updated_at,deleted")
          .eq("user_id", userId)
          .eq("kind", kind)
          .in("id", ids),
        BLOB_TIMEOUT_MS,
      );
      if (error) throw toCloudError(error, status);
      return data as CloudRow[];
    },
    async put(userId, row, expectedRev) {
      if (expectedRev === null) {
        const { error, status } = await limit(
          supabase.from(TABLE).insert({ user_id: userId, ...row }),
          BLOB_TIMEOUT_MS,
        );
        if (error?.code === "23505") return false;
        if (error) throw toCloudError(error, status);
        return true;
      }
      const { data, error, status } = await limit(
        supabase
          .from(TABLE)
          .update({
            data: row.data,
            updated_at: row.updated_at,
            deleted: row.deleted,
            rev: row.rev,
          })
          .eq("user_id", userId)
          .eq("kind", row.kind)
          .eq("id", row.id)
          .eq("rev", expectedRev)
          .select("rev"),
        BLOB_TIMEOUT_MS,
      );
      if (error) throw toCloudError(error, status);
      return data.length > 0;
    },
    async putBlob(path, data) {
      const { error } = await limit(
        supabase.storage.from(BUCKET).upload(path, new Blob([data]), {
          contentType: "application/octet-stream",
          upsert: true,
        }),
        BLOB_TIMEOUT_MS,
      );
      if (error) throw toCloudError(error);
    },
    async getBlob(path) {
      const { data, error } = await limit(
        supabase.storage.from(BUCKET).download(path),
        BLOB_TIMEOUT_MS,
      );
      if (error) {
        const e = toCloudError(error);
        const x = error as ErrLike;
        const st = Number(x.statusCode ?? x.originalError?.status ?? x.status ?? 0);
        if (e.code === "other" && (st === 400 || st === 404 || /not.?found/i.test(e.message)))
          return null;
        throw e;
      }
      return new Uint8Array(await data.arrayBuffer());
    },
    async removeBlobs(paths) {
      const { error } = await limit(supabase.storage.from(BUCKET).remove(paths), TIMEOUT_MS);
      if (error) throw toCloudError(error);
    },
  };
}

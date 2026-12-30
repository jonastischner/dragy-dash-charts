// Ein Abgleich je Fenster, gestartet von der App (nicht von der eigenständigen Demo).
import { stageStore } from "../store";
import { appSession, type StageSession } from "../session";
import { StageCloudSync, type SyncEnv } from "./sync";

const POLL_MS = 120_000;

function browserEnv(): SyncEnv {
  return {
    now: Date.now,
    online: () => navigator.onLine !== false,
    pollMs: POLL_MS,
    visible: () => document.visibilityState === "visible",
    onWake(l) {
      const on = () => l("online");
      const off = () => l("offline");
      const vis = () => {
        if (document.visibilityState === "visible") l("foreground");
      };
      window.addEventListener("online", on);
      window.addEventListener("offline", off);
      document.addEventListener("visibilitychange", vis);
      return () => {
        window.removeEventListener("online", on);
        window.removeEventListener("offline", off);
        document.removeEventListener("visibilitychange", vis);
      };
    },
    ...(navigator.locks
      ? {
          lock: (job: () => Promise<void>) =>
            navigator.locks
              .request("wp-kontoabgleich", { ifAvailable: true }, async (l) => {
                if (!l) return false;
                await job();
                return true;
              })
              .then((ok) => ok),
        }
      : {}),
  };
}

let starting: Promise<StageCloudSync | null> | null = null;

/** Mehrfach aufrufbar. null, wenn es hier kein Konto gibt (Server, fehlende Konfiguration). */
export function startStageCloudSync(): Promise<StageCloudSync | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  return (starting ??= import("./supabaseAdapter")
    .then(({ createSupabaseStageCloud }) => {
      const sync = new StageCloudSync(stageStore, createSupabaseStageCloud(), browserEnv());
      attachSession(sync, appSession());
      sync.start();
      return sync;
    })
    .catch(() => {
      starting = null;
      return null;
    }));
}

/** Während einer WP ruht der Abgleich; Änderungen aus dem Konto laufen durch die Sitzung. */
export function attachSession(sync: StageCloudSync, session: StageSession): () => void {
  return sync.attach({
    blocked: () => {
      const s = session.getState();
      return s.armed && s.mode !== "sim" && (s.phase === "on-stage" || s.phase === "finishing");
    },
    subscribe: session.subscribe,
    exclusive: (job) => session.exclusive(job),
    absorb: (c) => session.absorb(c),
  });
}

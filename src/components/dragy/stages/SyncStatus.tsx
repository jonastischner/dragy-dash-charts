import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Button, Note } from "@/components/dragy/ui";
import { offlineReady } from "@/lib/pwa/share-target";
import { startStageCloudSync } from "@/lib/stages/cloud/start";
import type { StageCloudSync, SyncStatus as Status } from "@/lib/stages/cloud/sync";

// Nur für die echte App: Diese Datei zieht das Konto mit. Die eigenständige Vorführung
// lässt den Platz im StagesWorkspace leer.
export { startStageCloudSync };

const nothing = () => () => undefined;

/** Startet den Abgleich (einmal je Fenster) und liefert seinen Stand; null, solange unbekannt. */
export function useStageCloudSync(): { sync: StageCloudSync | null; status: Status | null } {
  const [sync, setSync] = useState<StageCloudSync | null>(null);
  useEffect(() => {
    let alive = true;
    void startStageCloudSync().then((s) => alive && setSync(s));
    return () => void (alive = false);
  }, []);
  const get = useCallback(() => sync?.getStatus() ?? null, [sync]);
  const status = useSyncExternalStore(sync?.subscribe ?? nothing, get, () => null);
  return { sync, status };
}

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** "3 Läufe und 2 Aufzeichnungen", leer, wenn nichts aussteht. */
export function pendingText(p: Status["pending"]): string {
  const parts = [
    p.runs ? count(p.runs, "Lauf", "Läufe") : "",
    p.recordings ? count(p.recordings, "Aufzeichnung", "Aufzeichnungen") : "",
    p.other ? count(p.other, "Änderung", "Änderungen") : "",
  ].filter(Boolean);
  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} und ${parts.at(-1)}`
    : (parts[0] ?? "");
}

type Tone = "ok" | "wait" | "bad" | "idle";
interface Line {
  tone: Tone;
  text: string;
  note?: string;
}

export function describe(s: Status): Line {
  const open = pendingText(s.pending);
  const many = s.pending.runs + s.pending.recordings + s.pending.other > 1;
  const waits = `${open} ${many ? "warten" : "wartet"}`;
  const safe = "Alles ist auf diesem Gerät gespeichert.";
  switch (s.phase) {
    case "starting":
      return { tone: "idle", text: "Konto wird geprüft" };
    case "ok":
    case "waiting":
      return open
        ? { tone: "wait", text: `${open} ${many ? "werden" : "wird"} gleich gespeichert` }
        : {
            tone: "ok",
            text: "Im Konto gespeichert",
            note: s.lastSyncAt
              ? `Zuletzt abgeglichen: ${new Date(s.lastSyncAt).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}`
              : undefined,
          };
    case "syncing":
      return { tone: "wait", text: s.progress ?? "Gleiche mit dem Konto ab" };
    case "paused":
      return { tone: "wait", text: "Abgleich pausiert, bis die WP vorbei ist", note: safe };
    case "offline":
      if (!s.account) break;
      return open
        ? { tone: "wait", text: `${waits} auf Internet`, note: safe }
        : { tone: "ok", text: "Im Konto gespeichert", note: "Gerade ohne Internet." };
    case "setup-missing":
      return {
        tone: "bad",
        text: "Kontospeicher noch nicht eingerichtet",
        note: `${safe} Damit es auch am Rechner erscheint, muss die Datenbank einmalig erweitert werden.`,
      };
    case "auth":
      return {
        tone: "bad",
        text: "Bitte neu anmelden",
        note: open ? `${waits}. ${safe}` : undefined,
      };
    case "other-account":
      return {
        tone: "bad",
        text: "Daten gehören zu einem anderen Konto",
        note: `Auf diesem Gerät liegen Läufe von ${s.account?.email ?? "einem anderen Konto"}. Angemeldet ist ${s.otherAccount?.email ?? "ein anderes Konto"}. Es wird nichts vermischt.`,
      };
    case "error":
      return {
        tone: "bad",
        text: "Abgleich hat nicht geklappt",
        note: `${s.message ?? ""} ${safe}`.trim(),
      };
  }
  return { tone: "idle", text: "Nur auf diesem Gerät – anmelden, um sie am Rechner zu sehen" };
}

const DOT: Record<Tone, string> = {
  ok: "bg-success",
  wait: "bg-warning",
  bad: "bg-destructive",
  idle: "bg-muted-foreground",
};

export function SyncStatus({ onOpenAccount }: { onOpenAccount?: () => void }) {
  const { sync, status } = useStageCloudSync();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void offlineReady().then(setReady);
  }, [status?.lastSyncAt]);
  if (!sync || !status) return null;

  const line = describe(status);
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const login =
    status.phase === "signed-out" ||
    status.phase === "auth" ||
    (status.phase === "offline" && !status.account);
  const other = status.phase === "other-account";

  return (
    <section
      aria-label="Speichern im Konto"
      className="rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-3" role="status">
          <span
            aria-hidden="true"
            className={`mt-1.5 h-2.5 w-2.5 flex-none rounded-full ${DOT[line.tone]}`}
          />
          <div className="min-w-0">
            <p className="text-body text-foreground">{line.text}</p>
            {line.note && <p className="mt-0.5 text-caption text-muted-foreground">{line.note}</p>}
          </div>
        </div>
        {login
          ? onOpenAccount && <Button onClick={onOpenAccount}>Anmelden</Button>
          : !other && (
              <Button
                variant="secondary"
                loading={busy || status.phase === "syncing"}
                disabled={status.phase === "paused" || status.phase === "starting"}
                onClick={() => void run(() => sync.syncNow({ manual: true }))}
              >
                {status.phase === "setup-missing" ? "Erneut prüfen" : "Jetzt abgleichen"}
              </Button>
            )}
      </div>

      {other && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void run(() => sync.resolveAccount("replace"))}
          >
            Vom Gerät entfernen und eigene laden
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void run(() => sync.resolveAccount("adopt"))}
          >
            In dieses Konto übernehmen
          </Button>
        </div>
      )}
      {error && <p className="mt-3 text-caption text-destructive">{error}</p>}

      {status.conflicts.length > 0 && (
        <div className="mt-3 grid gap-2">
          <Note>Auf zwei Geräten unterschiedlich geändert. {status.conflicts.join(" ")}</Note>
          <Button variant="ghost" onClick={() => void sync.dismissConflicts()}>
            Verstanden
          </Button>
        </div>
      )}

      {!login && !other && (
        <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-3 border-t border-border pt-3 text-body text-foreground">
          <input
            type="checkbox"
            className="h-5 w-5 flex-none accent-primary"
            checked={status.uploadRecordings}
            onChange={(e) => void sync.setUploadRecordings(e.target.checked)}
          />
          <span>
            Ganze Tagesaufzeichnung mitspeichern
            <span className="block text-caption text-muted-foreground">
              Im Testlauf rund 6 MB je 10 Stunden. Damit lassen sich WPs auch am Rechner neu
              schneiden.
            </span>
          </span>
        </label>
      )}
      {ready && (
        <p className="mt-2 text-caption text-muted-foreground">
          Diese App startet auf diesem Gerät auch ohne Internet.
        </p>
      )}
    </section>
  );
}

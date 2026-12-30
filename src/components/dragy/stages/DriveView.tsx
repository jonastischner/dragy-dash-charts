import { useEffect, useReducer, useState } from "react";
import { X } from "lucide-react";
import type { SessionState } from "@/lib/stages/session";
import { useSession, useStages } from "./context";
import {
  cleanCourseName,
  fmtClock,
  fmtDelta,
  fmtKm,
  fmtNum,
  fmtTime,
  linkText,
  stageOf,
} from "./format";

/** Bildschirm wach halten; das System löst die Sperre beim Wegwischen, danach neu anfordern. */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    // In eingebetteten Ansichten gesperrt; ein Versuch gäbe nur Fehlermeldungen.
    const policy = (document as { featurePolicy?: { allowsFeature(f: string): boolean } })
      .featurePolicy;
    if (policy && !policy.allowsFeature("screen-wake-lock")) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const get = () => {
      if (done || document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then(
        (l) => {
          if (done) void l.release();
          else lock = l;
        },
        () => undefined,
      );
    };
    get();
    document.addEventListener("visibilitychange", get);
    return () => {
      done = true;
      document.removeEventListener("visibilitychange", get);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

/** GPS-Uhr, zwischen zwei Messpunkten höchstens 2 s weitergezählt. */
export function gpsNow(s: SessionState): number | null {
  if (s.gpsMs === null) return null;
  if (s.mode === "sim") return s.gpsMs;
  return s.gpsMs + Math.min(2000, Math.max(0, performance.now() - s.gpsAt));
}

export type Scene = "waiting" | "at-start" | "running" | "result";
export function sceneOf(s: SessionState): Scene {
  if (s.phase === "at-start") return "at-start";
  if (s.phase === "on-stage") return "running";
  return s.lastFinish ? "result" : "waiting";
}

/** Zeit so groß, wie Breite und Höhe es hergeben – im Hoch- und Querformat. */
function Huge({ text, dim, tall = 46 }: { text: string; dim?: boolean; tall?: number }) {
  return (
    <div
      className={`font-bold leading-none tracking-tight tabular-nums ${dim ? "text-muted-foreground" : "text-foreground"}`}
      style={{ fontSize: `min(calc(88vw / ${(text.length * 0.58).toFixed(2)}), ${tall}dvh)` }}
    >
      {text}
    </div>
  );
}

export function DriveView({ onClose }: { onClose: () => void }) {
  const s = useSession();
  const { data } = useStages();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const [shown, setShown] = useState(false);
  const scene = sceneOf(s);
  useWakeLock(true);
  useEffect(() => {
    const id = setInterval(tick, scene === "running" ? 100 : 500);
    return () => clearInterval(id);
  }, [scene]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const now = gpsNow(s);
  const link = linkText(s.link);
  const f = s.lastFinish;
  const stageId = scene === "result" ? (f?.stageId ?? null) : s.stageId;
  const courseId = scene === "result" ? (f?.courseId ?? null) : s.courseId;
  const stage = stageOf(s.rally, stageId);
  const course = data.courses.find((c) => c.id === courseId);
  const next = s.rally?.stages.find(
    (x) => !s.completedStageIds.includes(x.id) && x.id !== f?.stageId,
  );
  const nextCourse = data.courses.find((c) => c.id === next?.courseId);
  const zero = s.officialStartMs ?? s.launchMs;

  return (
    <div
      className="dark fixed inset-0 z-[70] flex flex-col bg-background text-foreground"
      style={{
        padding:
          "calc(12px + env(safe-area-inset-top)) calc(16px + env(safe-area-inset-right)) calc(16px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left))",
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Fahransicht"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className={`h-3 w-3 flex-none rounded-full ${link.tone === "ok" ? "bg-success" : "bg-warning"}`}
        />
        <p className="min-w-0 flex-1 truncate text-body text-muted-foreground">
          <span className="text-foreground">{link.title}</span>
          {link.detail && <span className="max-[430px]:hidden"> {link.detail}</span>}
        </p>
        {now !== null && (
          <span className="text-body tabular-nums text-muted-foreground">{fmtClock(now)} Uhr</span>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Fahransicht schließen"
          className="grid h-12 w-12 flex-none place-items-center rounded-md border border-border"
        >
          <X className="h-6 w-6" aria-hidden="true" />
        </button>
      </div>

      <div
        data-scene={scene}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[2.5dvh] text-center"
      >
        {scene === "waiting" && (
          <>
            <p className="text-[clamp(28px,8vw,56px)] font-bold leading-tight">
              {s.armed ? "Bereit" : "Rallyetag läuft nicht"}
            </p>
            <p className="max-w-[28ch] text-[min(clamp(18px,4.6vw,28px),7dvh)] leading-snug text-muted-foreground">
              {s.armed
                ? "Die nächste WP wird an der Startlinie von selbst erkannt."
                : "Starte zuerst den Rallyetag."}
            </p>
          </>
        )}

        {scene === "at-start" && (
          <>
            <p className="text-[min(clamp(24px,6.5vw,44px),9dvh)] leading-tight font-semibold">
              {stage?.number ?? "Startlinie"} {cleanCourseName(course)}
            </p>
            <Huge text="Am Start" />
            <p className="text-[min(clamp(18px,4.6vw,28px),7dvh)] text-muted-foreground">
              GPS-Uhr {now !== null ? fmtClock(now, true) : "–"}
            </p>
          </>
        )}

        {scene === "running" && zero !== null && (
          <>
            <p className="text-[min(clamp(24px,6.5vw,44px),9dvh)] leading-tight font-semibold">
              {stage?.number ?? cleanCourseName(course)}
            </p>
            <Huge text={fmtTime(Math.max(0, (now ?? zero) - zero), 0)} />
            <p className="text-[min(clamp(20px,5.5vw,34px),8dvh)] tabular-nums text-muted-foreground">
              {fmtNum(s.speedKmh)} km/h, {fmtKm(s.distanceM, 1)}
            </p>
          </>
        )}

        {scene === "result" && f && (
          <>
            <p className="text-[min(clamp(24px,6.5vw,44px),9dvh)] leading-tight font-semibold">
              {stage?.number ?? "Strecke"} {cleanCourseName(course)}
            </p>
            <Huge text={fmtTime(f.stageTimeMs ?? f.driveTimeMs)} dim={f.provisional} tall={34} />
            {f.deltaMs !== null && (
              <p
                className={`text-[min(clamp(34px,11vw,84px),16dvh)] font-bold leading-none tabular-nums ${f.deltaMs < 0 ? "text-success" : "text-destructive"}`}
              >
                {fmtDelta(f.deltaMs)}
                <span className="ml-3 text-[0.42em] font-medium text-muted-foreground">
                  zu {f.deltaTo}
                </span>
              </p>
            )}
            <p className="text-[min(clamp(16px,4.2vw,24px),5dvh)] leading-snug text-muted-foreground">
              {f.stageTimeMs !== null ? "ab Startsignal" : "ab Losrollen"}, ±
              {fmtNum(Math.max(100, f.uncertaintyMs) / 1000, 1)} s{f.stageTimeMs !== null && ","}
              {f.stageTimeMs !== null && (
                <>
                  <br className="[@media(max-height:480px)]:hidden" /> ab Losrollen{" "}
                  {fmtTime(f.driveTimeMs)}
                </>
              )}
              {f.provisional && (
                <>
                  <br className="[@media(max-height:480px)]:hidden" /> vorläufig, wird noch
                  bestätigt
                </>
              )}
            </p>
            <button
              type="button"
              onClick={() => setShown(!shown)}
              aria-expanded={shown}
              className="min-h-11 px-3 text-body text-muted-foreground underline underline-offset-4 [@media(max-height:480px)]:hidden"
            >
              {shown ? "Erklärung schließen" : "Was heißt das?"}
            </button>
            {shown && (
              <p className="max-w-[46ch] text-body text-foreground">
                Ab Startsignal zählt ab der vollen Minute wie die offizielle Zeitnahme. Ab Losrollen
                zählt, sobald sich das Auto bewegt, also ohne deine Reaktionszeit. Beide sind
                GPS-Zeiten, gewertet wird nur die offizielle Zeit.
              </p>
            )}
          </>
        )}
      </div>

      {s.armed && scene !== "running" && (
        <p className="text-center text-[min(clamp(16px,4.2vw,24px),5dvh)] text-muted-foreground">
          {next ? (
            <>
              {scene === "at-start" ? "" : "Als Nächstes "}
              {scene !== "at-start" && (
                <span className="text-foreground">
                  {next.number} {cleanCourseName(nextCourse)}
                </span>
              )}
              {scene !== "at-start" &&
                next.plannedStartMs !== null &&
                `, ${fmtClock(next.plannedStartMs)} Uhr`}
            </>
          ) : (
            "Alle WPs gefahren"
          )}
        </p>
      )}
    </div>
  );
}

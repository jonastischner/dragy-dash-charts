import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Film,
  Pause,
  Play,
  X,
} from "lucide-react";
import { Button, EmptyState, Field, Note, Select, Skeleton } from "@/components/dragy/ui";
import { safeFileName } from "@/lib/stages/io";
import { saveFile } from "@/lib/stages/saveFile";
import { previousRun, type StoredRun } from "@/lib/stages/session";
import type { Course } from "@/lib/stages/types";
import {
  checkRenderSupport,
  coverRect,
  drawOverlay,
  drawSideBySideOverlay,
  guessOffsets,
  nudgeOffset,
  offsetFromFinish,
  offsetFromLaunch,
  outputSize,
  overlayStateAt,
  readVideoMeta,
  renderOverlayOnly,
  renderSideBySide,
  renderStageVideo,
  sideBySideTimeMap,
  type OverlayLabels,
  type RenderSupport,
  type SyncCandidate,
  type VideoMeta,
} from "@/lib/stages/video";
import { useAction, useFullRuns, useStages } from "./context";
import { cleanCourseName, fmtNum, fmtTime, runLabel, runTitle } from "./format";
import { FilePick, Panel, ProgressBar, Segmented } from "./parts";
import { NoSamples } from "./RunDetail";

type Aspect = "16:9" | "9:16";
type Mode = "single" | "double";

interface Clip {
  file: File;
  url: string;
  meta: VideoMeta;
  offsetMs: number | null;
  /** Was zur Zuordnung geführt hat, für die Anzeige. */
  how: string;
  exact: boolean;
  storedId: string | null;
}

const fpsOf = (c: Clip) => c.meta.fps ?? 30;

export function VideoScreen({ runId }: { runId?: string }) {
  const { data, go } = useStages();
  const list = useMemo(
    () => data.runs.filter((r) => r.status === "complete" && r.kind === "race"),
    [data.runs],
  );
  const run = list.find((r) => r.id === runId) ?? list[list.length - 1];
  if (data.loading) return <Skeleton className="h-64 w-full" />;
  if (!run)
    return (
      <EmptyState
        icon={<Film />}
        title="Noch kein Lauf für ein Video"
        description="Nach der ersten WP kannst du hier dein Onboard-Video wählen und Zeit, Tempo und Abstand einblenden."
        actionLabel="Testrallye ansehen"
        onAction={() => go({ name: "test" })}
      />
    );
  return <Studio key={run.id} run={run} list={list} />;
}

function Studio({ run: head, list }: { run: StoredRun; list: StoredRun[] }) {
  const { data, go, store, toast } = useStages();
  const course = data.courses.find((c) => c.id === head.courseId) ?? null;
  const same = useMemo(
    () => list.filter((r) => r.courseId === head.courseId && r.id !== head.id),
    [list, head.courseId, head.id],
  );
  const [compareId, setCompareId] = useState<string>(
    () => (previousRun(list, head.courseId, head.launchMs) ?? same[0])?.id ?? "",
  );
  const [mode, setMode] = useState<Mode>("single");
  const [aspect, setAspect] = useState<Aspect>("16:9");
  const [align, setAlign] = useState<"launch" | "distance">("distance");
  const [a, setA] = useState<Clip | null>(null);
  const [b, setB] = useState<Clip | null>(null);
  const videoA = useRef<HTMLVideoElement>(null);
  const videoB = useRef<HTMLVideoElement>(null);
  const [loading, act] = useAction();

  const ids = useMemo(() => (compareId ? [head.id, compareId] : [head.id]), [head.id, compareId]);
  const { runs, loading: fetching } = useFullRuns(ids);
  const run = runs.find((r) => r.id === head.id) ?? null;
  const other = runs.find((r) => r.id === compareId) ?? null;

  const nameOf = useCallback(
    (r: StoredRun) =>
      runLabel(
        r,
        data.rallies.find((x) => x.id === r.rallyId),
      ),
    [data.rallies],
  );
  const rally = data.rallies.find((r) => r.id === head.rallyId) ?? null;
  const labels: OverlayLabels = useMemo(
    () => ({
      number: runTitle(head, rally),
      title: cleanCourseName(course),
      subtitle: rally?.name,
      compare: other ? nameOf(other) : undefined,
    }),
    [head, rally, course, other, nameOf],
  );

  const pick = (file: File, target: StoredRun, set: (c: Clip) => void) =>
    act(async () => {
      const meta = await readVideoMeta(file);
      const known = (await store.listVideos(target.id)).find(
        (v) => v.fileName === file.name && v.sizeBytes === file.size && v.offsetMs !== null,
      );
      const guesses: SyncCandidate[] = known ? [] : guessOffsets(meta, list);
      const hit = guesses.find((g) => g.runId === target.id);
      const better = !hit && guesses[0]?.confidence > 0.5 ? guesses[0] : null;
      set({
        file,
        url: URL.createObjectURL(file),
        meta,
        offsetMs: known?.offsetMs ?? hit?.offsetMs ?? null,
        exact: !!known && known.syncMethod !== "auto",
        how: known
          ? "Zuordnung vom letzten Mal"
          : hit
            ? `Grob zugeordnet: ${hit.reason}`
            : "Die Aufnahmezeit passt zu keinem Lauf. Markiere das Bild, in dem das Auto losrollt.",
        storedId: known?.id ?? null,
      });
      if (better) {
        const r = list.find((x) => x.id === better.runId);
        if (r)
          toast(
            `Das Video passt zeitlich eher zu ${nameOf(r)} ${cleanCourseName(
              data.courses.find((c) => c.id === r.courseId),
            )}`,
          );
      }
    });

  const sync = (
    clip: Clip,
    target: StoredRun,
    set: (c: Clip) => void,
    offsetMs: number,
    method: "launch" | "finish" | "manual",
  ) => {
    const how = {
      launch: "Am Losrollen ausgerichtet",
      finish: "Am Ziel ausgerichtet",
      manual: "Bildweise verschoben",
    }[method];
    set({ ...clip, offsetMs, exact: true, how });
    void store
      .saveVideo({
        ...(clip.storedId ? { id: clip.storedId } : {}),
        runId: target.id,
        fileName: clip.file.name,
        sizeBytes: clip.file.size,
        lastModified: clip.file.lastModified,
        offsetMs,
        syncMethod: method,
        durationMs: clip.meta.durationMs,
        width: clip.meta.width,
        height: clip.meta.height,
        fps: clip.meta.fps,
      })
      .then((v) => set({ ...clip, offsetMs, exact: true, how, storedId: v.id }))
      .catch(() => undefined);
  };

  useEffect(() => () => void (a && URL.revokeObjectURL(a.url)), [a?.url]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => void (b && URL.revokeObjectURL(b.url)), [b?.url]); // eslint-disable-line react-hooks/exhaustive-deps

  const double = mode === "double" && !!other;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:items-start">
      <div className="grid grid-cols-1 gap-4">
        {run?.samples.length ? (
          <Preview
            run={run}
            other={other?.samples.length ? other : null}
            course={course}
            labels={labels}
            aspect={aspect}
            double={double}
            align={align}
            a={a}
            b={b}
            videoA={videoA}
            videoB={videoB}
            nameOf={nameOf}
          />
        ) : fetching ? (
          <Skeleton className="aspect-video w-full" />
        ) : (
          <NoSamples />
        )}
        {a && (
          <SyncPanel
            title={double ? `Video zu ${nameOf(head)}` : "Video und Daten ausrichten"}
            clip={a}
            run={head}
            video={videoA}
            onSync={(o, m) => sync(a, head, setA, o, m)}
            onRemove={() => setA(null)}
          />
        )}
        {double && b && other && (
          <SyncPanel
            title={`Video zu ${nameOf(other)}`}
            clip={b}
            run={other}
            video={videoB}
            onSync={(o, m) => sync(b, other, setB, o, m)}
            onRemove={() => setB(null)}
          />
        )}
      </div>

      <div className="grid grid-cols-1 gap-4">
        <Panel title="Inhalt">
          <div className="grid grid-cols-1 gap-3">
            <Field label="Lauf">
              <Select
                value={head.id}
                onChange={(e) => go({ name: "video", runId: e.target.value })}
              >
                {[...list].reverse().map((r) => (
                  <option key={r.id} value={r.id}>
                    {nameOf(r)} {cleanCourseName(data.courses.find((c) => c.id === r.courseId))}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Vergleich einblenden">
              <Select value={compareId} onChange={(e) => setCompareId(e.target.value)}>
                <option value="">Ohne Vergleich</option>
                {same.map((r) => (
                  <option key={r.id} value={r.id}>
                    {nameOf(r)}, {fmtTime(r.stageTimeMs ?? r.driveTimeMs)}
                  </option>
                ))}
              </Select>
            </Field>
            <Segmented
              label="Art"
              value={double ? "double" : "single"}
              onChange={setMode}
              options={[
                { value: "single", label: "Ein Video" },
                { value: "double", label: "Zwei Videos", disabled: !other },
              ]}
            />
            <Segmented
              label="Format"
              value={aspect}
              onChange={setAspect}
              options={[
                { value: "16:9", label: "Quer 16:9" },
                { value: "9:16", label: "Hoch 9:16" },
              ]}
            />
            {double && (
              <Segmented
                label="Gleichlauf"
                value={align}
                onChange={setAlign}
                options={[
                  { value: "distance", label: "Gleicher Ort" },
                  { value: "launch", label: "Gleicher Start" },
                ]}
              />
            )}
            <FilePick
              accept="video/*,.mp4,.mov"
              variant={a ? "secondary" : "primary"}
              busy={loading}
              onFile={(f) => pick(f, head, setA)}
            >
              <Film className="h-4 w-4" aria-hidden="true" />
              {a ? "Anderes Video wählen" : double ? `Video zu ${nameOf(head)}` : "Video wählen"}
            </FilePick>
            {double && other && (
              <FilePick
                accept="video/*,.mp4,.mov"
                variant={b ? "secondary" : "primary"}
                busy={loading}
                onFile={(f) => pick(f, other, setB)}
              >
                <Film className="h-4 w-4" aria-hidden="true" />
                {b ? "Zweites Video ändern" : `Video zu ${nameOf(other)}`}
              </FilePick>
            )}
            <p className="text-caption text-muted-foreground">
              Das Video bleibt auf deinem Gerät. 360-Grad-Aufnahmen vorher in der Insta360-App als
              normales Video ausgeben.
            </p>
          </div>
        </Panel>
        {run?.samples.length ? (
          <ExportPanel
            run={run}
            other={other}
            course={course}
            labels={labels}
            aspect={aspect}
            double={double}
            align={align}
            a={a}
            b={b}
            nameOf={nameOf}
          />
        ) : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Vorschau

/** Neutraler Hintergrund, wenn kein Video gewählt ist: Straße, die mit dem Tempo läuft. */
function drawPlaceholder(ctx: CanvasRenderingContext2D, w: number, h: number, distM: number) {
  const hz = h * 0.46;
  const sky = ctx.createLinearGradient(0, 0, 0, hz);
  sky.addColorStop(0, "#5d6b78");
  sky.addColorStop(1, "#97a3ad");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, hz);
  ctx.fillStyle = "#4b5a4d";
  ctx.fillRect(0, hz, w, h - hz);
  const cx = w / 2;
  ctx.fillStyle = "#3b4046";
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.02, hz);
  ctx.lineTo(cx + w * 0.02, hz);
  ctx.lineTo(cx + w * 0.62, h);
  ctx.lineTo(cx - w * 0.62, h);
  ctx.fill();
  // Leitpfosten im 25-m-Abstand, perspektivisch.
  for (let k = 14; k >= 0; k--) {
    const z = k * 25 - (distM % 25) + 6;
    if (z < 3) continue;
    const s = 6 / z;
    const y = hz + (h - hz) * s;
    ctx.fillStyle = "#e8eaec";
    for (const side of [-1, 1])
      ctx.fillRect(
        cx + side * w * 0.75 * s - w * 0.006 * s,
        y - h * 0.16 * s,
        w * 0.014 * s,
        h * 0.16 * s,
      );
  }
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  v: HTMLVideoElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  ctx.fillStyle = "#000";
  ctx.fillRect(x, y, w, h);
  if (!v || v.readyState < 2 || !v.videoWidth) return;
  const r = coverRect(v.videoWidth, v.videoHeight, w, h);
  ctx.drawImage(v, r.x, r.y, r.w, r.h, x, y, w, h);
}

function Preview({
  run,
  other,
  course,
  labels,
  aspect,
  double,
  align,
  a,
  b,
  videoA,
  videoB,
  nameOf,
}: {
  run: StoredRun;
  other: StoredRun | null;
  course: Course | null;
  labels: OverlayLabels;
  aspect: Aspect;
  double: boolean;
  align: "launch" | "distance";
  a: Clip | null;
  b: Clip | null;
  videoA: RefObject<HTMLVideoElement | null>;
  videoB: RefObject<HTMLVideoElement | null>;
  nameOf: (r: StoredRun) => string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const endMs = run.finishMs ?? run.samples[run.samples.length - 1].tMs;
  const t0 = Math.min(run.officialStartMs ?? run.launchMs, run.launchMs) - 5000;
  const lengthMs = a ? (a.meta.durationMs ?? 0) : endMs + 5000 - t0;
  /** Ohne Video: eigene Uhr, beginnend mitten auf der WP, damit sofort etwas zu sehen ist. */
  const free = useRef((endMs - t0) * 0.4);
  const size = useMemo(
    () => (aspect === "16:9" ? { width: 1280, height: 720 } : { width: 720, height: 1280 }),
    [aspect],
  );
  const map = useMemo(
    () => (double && other ? sideBySideTimeMap(run, other, course, align) : null),
    [double, other, run, course, align],
  );

  const position = useCallback(
    () => (a ? (videoA.current?.currentTime ?? 0) * 1000 : free.current),
    [a, videoA],
  );
  const gpsAt = useCallback(
    (ms: number) => (a ? (a.offsetMs === null ? null : a.offsetMs + ms) : t0 + ms),
    [a, t0],
  );

  const draw = useCallback(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    const ms = position();
    const t = gpsAt(ms);
    const { width: W, height: H } = size;
    const labelOpt = { labels };
    if (double && other && map) {
      const wide = W > H;
      const cw = wide ? W / 2 : W;
      const ch = wide ? H : H / 2;
      const tb = t === null ? null : map(t);
      const vb = videoB.current;
      if (vb && b?.offsetMs != null && tb !== null) {
        const want = (tb - b.offsetMs) / 1000;
        if (Math.abs(vb.currentTime - want) > (vb.paused ? 0.02 : 0.2) && !vb.seeking)
          vb.currentTime = Math.max(0, want);
      }
      const cell = (
        clip: Clip | null,
        v: HTMLVideoElement | null,
        x: number,
        y: number,
        d: number,
      ) => {
        if (clip) drawFrame(ctx, v, x, y, cw, ch);
        else {
          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, cw, ch);
          ctx.clip();
          ctx.translate(x, y);
          drawPlaceholder(ctx, cw, ch, d);
          ctx.restore();
        }
      };
      const sa = t === null ? null : overlayStateAt(run, other, course, t, labelOpt);
      const sb = tb === null ? null : overlayStateAt(other, null, course, tb, {});
      cell(a, videoA.current, 0, 0, sa?.distanceM ?? 0);
      cell(b, vb, wide ? cw : 0, wide ? 0 : ch, sb?.distanceM ?? 0);
      if (sa && sb)
        drawSideBySideOverlay(ctx, size, sa, sb, {
          align,
          labelA: nameOf(run),
          labelB: nameOf(other),
        });
    } else {
      const s = t === null ? null : overlayStateAt(run, other, course, t, labelOpt);
      if (a) drawFrame(ctx, videoA.current, 0, 0, W, H);
      else drawPlaceholder(ctx, W, H, s?.distanceM ?? 0);
      if (s) drawOverlay(ctx, size, s);
    }
    if (slider.current && document.activeElement !== slider.current)
      slider.current.value = String(ms);
    if (clock.current) clock.current.textContent = `${fmtTime(ms, 1)} von ${fmtTime(lengthMs, 0)}`;
  }, [
    a,
    b,
    align,
    course,
    double,
    gpsAt,
    labels,
    lengthMs,
    map,
    nameOf,
    other,
    position,
    run,
    size,
    videoA,
    videoB,
  ]);

  // Beim Abspielen je Bild, sonst nur nach Änderungen zeichnen.
  useEffect(() => {
    draw();
    const list = [videoA.current, videoB.current].filter((v): v is HTMLVideoElement => !!v);
    const on = () => draw();
    for (const v of list)
      for (const e of ["seeked", "loadeddata", "timeupdate"]) v.addEventListener(e, on);
    return () => {
      for (const v of list)
        for (const e of ["seeked", "loadeddata", "timeupdate"]) v.removeEventListener(e, on);
    };
  }, [draw, videoA, videoB]);

  useEffect(() => {
    if (!playing) return;
    const va = a ? videoA.current : null;
    const vb = double && b ? videoB.current : null;
    va?.play().catch(() => setPlaying(false));
    vb?.play().catch(() => undefined);
    let id = 0;
    let last = performance.now();
    const step = (now: number) => {
      if (!va) {
        free.current += now - last;
        if (free.current >= lengthMs) free.current = 0;
      } else if (va.ended) setPlaying(false);
      last = now;
      draw();
      id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(id);
      va?.pause();
      vb?.pause();
    };
  }, [playing, a, b, double, draw, lengthMs, videoA, videoB]);

  const seek = (ms: number) => {
    const v = Math.max(0, Math.min(lengthMs, ms));
    if (a && videoA.current) videoA.current.currentTime = v / 1000;
    else free.current = v;
    draw();
    if (slider.current) slider.current.value = String(v);
  };
  const toRun = (tMs: number) => a?.offsetMs != null && seek(tMs - a.offsetMs);

  return (
    <Panel>
      {/* Im Dokument, aber unsichtbar: iOS dekodiert sonst keine Bilder. */}
      {a && (
        <video
          ref={videoA}
          src={a.url}
          playsInline
          preload="auto"
          className="pointer-events-none absolute h-px w-px opacity-0"
        />
      )}
      {double && b && (
        <video
          ref={videoB}
          src={b.url}
          playsInline
          muted
          preload="auto"
          className="pointer-events-none absolute h-px w-px opacity-0"
        />
      )}
      <canvas
        ref={canvas}
        width={size.width}
        height={size.height}
        data-testid="video-preview"
        className={`mx-auto block rounded-md bg-black ${aspect === "16:9" ? "aspect-video w-full" : "aspect-[9/16] max-h-[62dvh]"}`}
        aria-label="Vorschau mit Einblendung"
      />
      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setPlaying(!playing)}
          aria-label={playing ? "Pause" : "Abspielen"}
          className="grid h-11 w-11 flex-none place-items-center rounded-md bg-primary text-primary-foreground"
        >
          {playing ? (
            <Pause className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Play className="h-5 w-5" aria-hidden="true" />
          )}
        </button>
        <input
          ref={slider}
          type="range"
          min={0}
          max={Math.max(1, lengthMs)}
          step={10}
          defaultValue={free.current}
          aria-label="Stelle im Video"
          onChange={(e) => seek(Number(e.target.value))}
          onPointerUp={(e) => e.currentTarget.blur()}
          className="h-11 min-w-0 flex-1 accent-[var(--primary)]"
        />
        <span
          ref={clock}
          className="w-28 flex-none text-right text-caption tabular-nums text-muted-foreground"
        />
      </div>
      {!a ? (
        <p className="mt-2 text-caption text-muted-foreground">
          Beispielbild statt Video. Zeit, Tempo und Abstand stammen aus diesem Lauf.
        </p>
      ) : (
        a.offsetMs !== null && (
          <div className="mt-2 flex gap-2">
            <Button variant="secondary" onClick={() => toRun(run.launchMs)}>
              Zum Losrollen
            </Button>
            {run.finishMs !== null && (
              <Button variant="secondary" onClick={() => toRun(run.finishMs as number)}>
                Zum Ziel
              </Button>
            )}
          </div>
        )
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- Ausrichten

function SyncPanel({
  title,
  clip,
  run,
  video,
  onSync,
  onRemove,
}: {
  title: string;
  clip: Clip;
  run: StoredRun;
  video: RefObject<HTMLVideoElement | null>;
  onSync: (offsetMs: number, method: "launch" | "finish" | "manual") => void;
  onRemove: () => void;
}) {
  const fps = fpsOf(clip);
  const frame = () => (video.current?.currentTime ?? 0) * 1000;
  const step = (n: number) => {
    const v = video.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, v.currentTime + n / fps);
  };
  const nudge = (n: number) =>
    clip.offsetMs !== null && onSync(nudgeOffset(clip.offsetMs, n, fps), "manual");
  return (
    <Panel
      title={title}
      actions={
        <button
          type="button"
          onClick={onRemove}
          aria-label="Video entfernen"
          className="grid h-11 w-11 place-items-center rounded-md text-muted-foreground hover:bg-accent"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      }
    >
      <p className="truncate text-caption text-muted-foreground">{clip.file.name}</p>
      <p className="mt-1 text-body text-foreground">{clip.how}</p>
      <p className="mt-3 text-caption text-muted-foreground">
        Zum Bild blättern, in dem das Auto gerade losrollt
      </p>
      <div className="mt-1 grid grid-cols-4 gap-2">
        {(
          [
            [-fps, ChevronsLeft, "Eine Sekunde zurück"],
            [-1, ChevronLeft, "Ein Bild zurück"],
            [1, ChevronRight, "Ein Bild vor"],
            [fps, ChevronsRight, "Eine Sekunde vor"],
          ] as const
        ).map(([n, Icon, label]) => (
          <Button
            key={label}
            variant="secondary"
            aria-label={label}
            onClick={() => step(n)}
            className="px-0"
          >
            <Icon className="h-5 w-5" aria-hidden="true" />
          </Button>
        ))}
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <Button onClick={() => onSync(offsetFromLaunch(run, frame()), "launch")}>
          Hier rollt das Auto los
        </Button>
        {run.finishMs !== null && (
          <Button
            variant="secondary"
            onClick={() => onSync(offsetFromFinish(run, frame()), "finish")}
          >
            Hier ist das Ziel
          </Button>
        )}
      </div>
      {clip.offsetMs !== null && (
        <div className="mt-3 flex items-center gap-2">
          <span className="min-w-0 flex-1 text-caption text-muted-foreground">
            Daten feiner verschieben
          </span>
          <Button variant="secondary" onClick={() => nudge(-1)}>
            1 Bild früher
          </Button>
          <Button variant="secondary" onClick={() => nudge(1)}>
            später
          </Button>
        </div>
      )}
    </Panel>
  );
}

// -------------------------------------------------------------- Exportieren

function ExportPanel({
  run,
  other,
  course,
  labels,
  aspect,
  double,
  align,
  a,
  b,
  nameOf,
}: {
  run: StoredRun;
  other: StoredRun | null;
  course: Course | null;
  labels: OverlayLabels;
  aspect: Aspect;
  double: boolean;
  align: "launch" | "distance";
  a: Clip | null;
  b: Clip | null;
  nameOf: (r: StoredRun) => string;
}) {
  const { toast } = useStages();
  const [support, setSupport] = useState<RenderSupport | null>(null);
  const [job, setJob] = useState<{ done: number; etaMs: number | null } | null>(null);
  const [done, setDone] = useState<{ blob: Blob; name: string; warnings: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    let alive = true;
    checkRenderSupport()
      .then((s) => alive && setSupport(s))
      .catch((e) => {
        console.warn("[video] Prüfung fehlgeschlagen", e);
        if (alive)
          setSupport({
            ok: false,
            reason: "Dieser Browser kann keine Videos ausgeben.",
            maxShortSide: null,
          });
      });
    return () => {
      alive = false;
      abort.current?.abort();
    };
  }, []);
  // Andere Auswahl: Das fertige Video gehört nicht mehr dazu.
  useEffect(() => setDone(null), [run.id, other?.id, aspect, double, align, a, b]);

  const shortSide = Math.min(1080, support?.maxShortSide ?? 1080);
  const start = async (what: "video" | "green") => {
    const ctl = (abort.current = new AbortController());
    setError(null);
    setDone(null);
    setJob({ done: 0, etaMs: null });
    const common = {
      signal: ctl.signal,
      onProgress: (p: { done: number; etaMs: number | null }) =>
        setJob({ done: p.done, etaMs: p.etaMs }),
    };
    try {
      let r;
      if (what === "green") {
        const s =
          aspect === "16:9" ? outputSize(1920, 1080, shortSide) : outputSize(1080, 1920, shortSide);
        r = await renderOverlayOnly({
          ...common,
          ...s,
          run,
          compareRun: other,
          course,
          labels,
          background: "#00b140",
        });
      } else if (double && other) {
        r = await renderSideBySide({
          ...common,
          a: { file: a!.file, offsetMs: a!.offsetMs!, run },
          b: { file: b!.file, offsetMs: b!.offsetMs!, run: other },
          course,
          align,
          direction: aspect === "16:9" ? "horizontal" : "vertical",
          labelA: nameOf(run),
          labelB: nameOf(other),
          shortSide,
          maxFps: 30,
        });
      } else
        r = await renderStageVideo({
          ...common,
          video: { file: a!.file, offsetMs: a!.offsetMs!, run },
          compareRun: other,
          course,
          labels,
          aspect,
          shortSide,
        });
      if (!r.blob) throw new Error("Das Video ist leer.");
      setDone({
        blob: r.blob,
        name: `${safeFileName(`${labels.number}_${labels.title}_${aspect === "16:9" ? "quer" : "hoch"}${what === "green" ? "_Einblendung" : ""}`)}.mp4`,
        warnings: r.warnings,
      });
    } catch (e) {
      if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setJob(null);
    }
  };

  const ready = double
    ? a?.offsetMs != null && b?.offsetMs != null
    : a !== null && a.offsetMs !== null;
  const missing = double
    ? "Zuerst beide Videos wählen und ausrichten."
    : "Zuerst ein Video wählen.";
  return (
    <Panel title="Video ausgeben">
      {support && !support.ok ? (
        <Note>{support.reason}</Note>
      ) : job ? (
        <div className="grid grid-cols-1 gap-3">
          <ProgressBar value={job.done} label="Video wird erstellt," />
          <p className="text-caption text-muted-foreground">
            {job.etaMs !== null && `Noch etwa ${fmtTime(job.etaMs, 0)} min. `}
            App geöffnet lassen, sonst hält das iPhone die Ausgabe an.
          </p>
          <Button variant="secondary" onClick={() => abort.current?.abort()}>
            Abbrechen
          </Button>
        </div>
      ) : done ? (
        <div className="grid grid-cols-1 gap-3">
          <p className="text-body text-foreground">Fertig, {fmtNum(done.blob.size / 1e6)} MB.</p>
          {done.warnings.map((w) => (
            <p key={w} className="text-caption text-muted-foreground">
              {w}
            </p>
          ))}
          {/* Eigener Tastendruck: Der Teilen-Dialog öffnet sich sonst auf dem iPhone nicht. */}
          <Button
            onClick={() =>
              void saveFile(done.name, done.blob).then((r) =>
                r.status === "failed" ? toast(r.message, "bad") : undefined,
              )
            }
          >
            Video sichern
          </Button>
          <Button variant="ghost" onClick={() => setDone(null)}>
            Neu ausgeben
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          {error && <Note>{error}</Note>}
          <Button disabled={!ready || !support} onClick={() => void start("video")}>
            {double ? "Beide Videos ausgeben" : "Video mit Einblendung ausgeben"}
          </Button>
          {!ready && <p className="text-caption text-muted-foreground">{missing}</p>}
          {ready && !double && a && !a.exact && (
            <p className="text-caption text-muted-foreground">
              Erst grob ausgerichtet. Für genaue Zeiten das Losrollen im Bild markieren.
            </p>
          )}
          {!double && (
            <Button variant="ghost" disabled={!support} onClick={() => void start("green")}>
              Nur Einblendung auf Grün
            </Button>
          )}
          {!double && (
            <p className="text-caption text-muted-foreground">
              Auf Grün lässt sie sich in Insta360, CapCut oder Premiere über jedes Video legen.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}

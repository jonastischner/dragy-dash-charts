// ---------------------------------------------------------------------------
// WP-Engine: erkennt Start, Zwischenzeiten und Ziel aus dem GPS-Strom.
// Derselbe Code läuft live (WebView, iOS-Hintergrund) und beim Nachauswerten.
// Verarbeitet wird strikt Punkt für Punkt und ohne Systemuhr – das Ergebnis
// hängt weder von der Stückelung noch vom Zeitpunkt der Verarbeitung ab, ein
// erneut eingespielter Rohmitschnitt liefert exakt dieselben Läufe und Ids.
//
// Aufbau: Die Stillstands-Verfolgung liefert Startkandidaten. Ein bestätigter
// Start eröffnet einen "Versuch" (Attempt) mit einem Kandidaten je Strecke, die
// hier beginnt. Jeder Kandidat beobachtet sein Zieltor; entschieden wird erst
// zwischen den Kandidaten, wenn die Durchfahrten vorliegen.
// ---------------------------------------------------------------------------
import type {
  Course,
  EngineConfig,
  EngineEvent,
  EnginePhase,
  EngineSnapshot,
  Gate,
  GpsSample,
  RallyStage,
  RunFlag,
  RunKind,
  RunStatus,
  SplitTime,
  StageRun,
  StartRule,
} from "./types";
import {
  angleDiffDeg,
  bearingDeg,
  createPathTracker,
  haversineM,
  localPath,
  lowerBound,
  median,
  toLocal,
  vecHeadingDeg,
  type LatLon,
  type LocalPath,
  type PathTracker,
} from "./geo";

const RAD = Math.PI / 180;

// Stillstand
const STILL_IN_MS = 0.7;
const STILL_OUT_MS = 1.0;
const SMOOTH_MS = 200;
const AT_START_AFTER_MS = 1500;
// Start
const START_ZONE_M = 40;
const CONFIRM_SPEED_MS = 8;
const CONFIRM_DIST_M = 40;
const AWAY_M = 150;
const GRID_EARLY_MS = 1500;
const GRID_LATE_MS = 8000;
// Versuch
const ABORT_STILL_MS = 240000;
const ABORT_GAP_MS = 300000;
const ABORT_TIME_MS = 9000000;
const OFF_TRACK_M = 1500;
const MAX_LEN_UNKNOWN_M = 60000;
const MIN_FINISH_M = 250;
const TAIL_MS = 10000;
const PRE_MS = 10000;
const RING_MS = 180000;
const REFINE_BEFORE_MS = 800;
const REFINE_AFTER_MS = 280;
const HOUR = 3600000;
/**
 * Die Gerade durch die ersten Tempopunkte trifft v = 0 etwas zu spät, weil die
 * Kupplung erst greifen muss (~0,1 s) und der Empfänger das Tempo filtert (~30 ms).
 */
const LAUNCH_LAG_MS = 50;
// Ungenaue Koordinaten aus Unterlagen
const START_OFFSET_M = 125;
const FINISH_WIDE_M = 45;
// Uhrsprünge: so viele zusammenhängende Punkte müssen die neue Zeit bestätigen.
const CLOCK_CONFIRM = 5;
// Start in einer Datenlücke
const HOLE_MS = 3000;
/** Ist das Losrollen unsicherer und das Startraster unklar, gibt es keine Zeit. */
const MAX_START_ERR_MS = 5000;
const HOLE_AGE_MS = 45 * 60000;
/** So früh vor der Planzeit fährt niemand eine WP, die schon einmal gefahren wurde. */
const EARLY_MS = 45 * 60000;

interface Buffer {
  s: GpsSample[];
  /** Gefahrene Meter seit Engine-Start (Tempo-Integral). */
  odo: number[];
}

interface Launch {
  tMs: number;
  /** Beginn des harten Losfahrens; später als tMs, wenn das Auto erst nur anrollt. */
  hardMs: number;
  accel: number;
  inGap: boolean;
  /** Losgefahren in einer Lücke: deren Ränder und das mögliche Fenster dazwischen. */
  gap?: { fromMs: number; earliestMs: number; latestMs: number; toMs: number };
}

interface Stand {
  t0: number;
  t1: number;
  n: number;
  lat: number;
  lon: number;
  odo: number;
  hAccM: number;
  fix2d: boolean;
  launch: Launch | null;
  confirmed: boolean;
  /** Start abseits der Koordinate schon geprüft. */
  offsetTried: boolean;
}

interface Crossing {
  tMs: number;
  v: number;
  lateralM: number;
  dirDeg: number;
  hAccM: number;
  poorFix: boolean;
  inGap: boolean;
  gapErrMs: number;
  odo: number;
  /** Weiter seitlich als halfWidthM (nur bei Zieltoren). */
  wide: boolean;
}

/** Datenbeginn oder Lücke ab 3 s, in der ein Start unsichtbar geblieben sein kann. */
interface Hole {
  pre: GpsSample | null;
  post: GpsSample;
  /** Stand des Wegzählers am ersten Punkt danach. */
  odo: number;
  /** Auf einen Start unmittelbar davor geprüft (lateData). */
  checked: boolean;
}

/** Zieldurchfahrt ohne gesehenen Start; gilt erst mit dem Halt an der Stop-Kontrolle. */
interface Orphan {
  course: Course;
  c: Crossing;
  hole: Hole;
  stage: RallyStage | null;
  extra: boolean;
  cost: number;
}

interface GateWatcher {
  step(i: number): Crossing | null;
  /** Offene Durchfahrt sofort auswerten (Datenende). */
  force(): Crossing | null;
  reset(): void;
}

interface Finish {
  c: Crossing;
  d: number;
  certain: boolean;
  /** Rundenzahl gegen course.laps geprüft. */
  lapsOk?: boolean;
}

interface Candidate {
  course: Course;
  /** Startplatz des Autos (rollend: die Startkoordinate). */
  startPos: LatLon;
  stage: RallyStage | null;
  cost: number;
  recceByTime: boolean;
  /** Zusätzlicher Durchgang: die einzige offene WP liegt noch weit in der Zukunft. */
  extra: boolean;
  launchMs: number;
  officialMs: number | null;
  odo0: number;
  /** So viele Meter können in einer Lücke beim Losfahren ungezählt geblieben sein. */
  slackM: number;
  tracker: PathTracker | null;
  path: LocalPath | null;
  finS: number;
  finish: GateWatcher;
  splitWatch: GateWatcher[];
  splits: Array<Crossing | null>;
  passes: Array<{ c: Crossing; d: number; halted: boolean }>;
  fin: Finish | null;
  /** Durchfahrt seitlich außerhalb von halfWidthM, Ersatz falls keine bessere kommt. */
  wide: { c: Crossing; d: number; halted: boolean } | null;
  dead: boolean;
  lastFarCheckOdo: number;
}

interface Attempt {
  standing: boolean;
  start: LatLon;
  startHAccM: number;
  startPoor: boolean;
  startInGap: boolean;
  startErrMs: number;
  /** Losrollen lag in einer Lücke und ist nicht bestimmbar: gefahren, aber ohne Zeit. */
  noTime: boolean;
  odo0: number;
  away: boolean;
  gaps: Array<{ t0: number; t1: number }>;
  stops: Stand[];
  topMs: number;
  cands: Candidate[];
  reported: { cand: Candidate; c: Crossing } | null;
  final: boolean;
}

export class StageEngine {
  declare private readonly core: ReturnType<typeof createCore>;

  constructor(cfg: EngineConfig) {
    this.core = createCore(cfg);
  }

  /** Punkte in Zeitfolge. Bereits gesehene Zeitpunkte werden ignoriert. */
  push(samples: GpsSample[]): EngineEvent[] {
    return this.core.push(samples);
  }

  /** Datenende: offene Durchfahrten und Läufe abschließen. */
  flush(): EngineEvent[] {
    return this.core.flush();
  }

  snapshot(): EngineSnapshot {
    return this.core.snapshot();
  }
}

/** Ganze Aufzeichnung nachträglich schneiden – identischer Code wie live. */
export function analyzeRecording(samples: GpsSample[], cfg: EngineConfig): StageRun[] {
  // Nicht nach Zeit sortieren: Aufzeichnungsreihenfolge ist die Wahrheit, auch wenn
  // die Empfängeruhr zwischendurch korrigiert wurde (siehe clockGuard).
  const core = createCore(cfg);
  const runs: StageRun[] = [];
  const take = (ev: EngineEvent[]) => {
    for (const e of ev) if (e.type === "run") runs.push(e.run);
  };
  take(core.push(samples));
  take(core.flush());
  return runs.sort((a, b) => a.launchMs - b.launchMs);
}

/** Startraster: volle bzw. halbe Minute, zu der dieses Losrollen gehört. */
export function gridFor(launchMs: number, rule: StartRule): number | null {
  if (rule === "launch") return launchMs;
  const step = rule === "halfMinute" ? 30000 : 60000;
  const m = Math.floor((launchMs + GRID_EARLY_MS) / step) * step;
  return launchMs - m <= GRID_LATE_MS ? m : null;
}

function usable(s: GpsSample): boolean {
  return (
    s.fixType >= 2 &&
    s.fixType <= 4 &&
    Number.isFinite(s.lat) &&
    Number.isFinite(s.lon) &&
    Number.isFinite(s.speedMs) &&
    Number.isFinite(s.tMs) &&
    !(s.hAccM > 50)
  );
}

function createCore(cfg: EngineConfig) {
  const { rally, courses } = cfg;
  const nose = Number.isFinite(rally.antennaToNoseM) ? rally.antennaToNoseM : 0;
  const lagMs =
    typeof cfg.launchLagMs === "number" && Number.isFinite(cfg.launchLagMs)
      ? cfg.launchLagMs
      : LAUNCH_LAG_MS;
  const completed: string[] = (cfg.completedStageIds || []).slice();
  const orderedStages = orderStages(rally.stages);

  let events: EngineEvent[] = [];
  const buf: Buffer = { s: [], odo: [] };
  let last: GpsSample | null = null;
  let odo = 0;
  /** Üblicher Punktabstand; aus dem Strom gelernt (Dragy 40 ms, GPX oft 1 s). */
  let typDt = 0;
  let timeEverValid = false;

  let still = false;
  let stand: Stand | null = null;
  let chain: Stand[] = [];
  let atStart: { courseId: string; stageId: string | null; odo: number } | null = null;
  let dip: { t: number; v: number; odo: number; s: GpsSample } | null = null;

  let active: Attempt | null = null;
  let rolling: Attempt[] = [];
  /** Fertige Läufe, die noch auf ihren 10-s-Nachlauf warten. */
  let tails: Array<{ a: Attempt; cand: Candidate; c: Crossing }> = [];

  /** Stellen, an denen ein Start unbemerkt geblieben sein kann. */
  let holes: Hole[] = [];
  let orphans: Orphan[] = [];
  /** Wo der letzte gemeldete Durchgang je Strecke begann (Wegzähler). */
  const lastPassOdo = new Map<string, number>();
  /** Begonnene, aber nicht gewertete WPs (abgebrochen). */
  const attempted: string[] = [];

  /** Punkte mit gesprungener Zeit, bis sich entscheidet, ob die neue Zeit gilt. */
  let held: GpsSample[] = [];
  /** Je Sekunde ein Fingerabdruck, um erneut Eingespieltes von Uhrkorrekturen zu trennen. */
  const seen = new Map<number, number>();

  /** Verspätung des Zeitplans, geschätzt aus der letzten gefahrenen WP. */
  let slipMs = 0;
  /** Wie weit die letzte WP vor ihrer Planzeit lag (≤ 0): Planzeiten sind dann falsch. */
  let planErrMs = 0;
  /** Reihenfolge-Index der letzten gestarteten WP; frühere gelten als vorbei. */
  let lastStageIdx = -1;
  for (const id of completed) {
    lastStageIdx = Math.max(
      lastStageIdx,
      orderedStages.findIndex((s) => s.id === id),
    );
  }
  /** Bestes Renntempo je Strecke, um Besichtigungen zu erkennen. */
  const bestAvgMs = new Map<string, number>();

  const startWatch = courses.map((c) => ({
    course: c,
    w: createGateWatcher(c.start, buf, () => typDt, nose),
  }));

  const finishWatch = courses.map((c) => ({
    course: c,
    w: createGateWatcher(c.finish, buf, () => typDt, nose, FINISH_WIDE_M),
  }));

  const gapLimit = () => Math.max(500, 2.6 * typDt);

  // -- Hauptschleife --------------------------------------------------------

  function push(samples: GpsSample[]): EngineEvent[] {
    events = [];
    for (let i = 0; i < samples.length; i++) step(samples[i]);
    return events;
  }

  function step(s: GpsSample) {
    if (usable(s)) clockGuard(s);
  }

  /**
   * Uhrsprünge abfangen. Ein einzelner Punkt mit falscher Zeit darf weder die Zeit
   * vorstellen (dann wäre alles Folgende "alt") noch zurück. Springt die Zeit, warten
   * die Punkte, bis fünf zusammenhängende die neue Zeit bestätigen; bei einer echten
   * Datenlücke kostet das 0,2 s. Rückwärts wird zusätzlich geprüft, ob es sich nur um
   * erneut eingespielte Daten handelt.
   */
  function clockGuard(s: GpsSample) {
    if (!last) {
      process(s);
      return;
    }
    const dt = s.tMs - last.tMs;
    const limit = typDt ? Math.max(1000, 5 * typDt) : 60000;
    if (dt > 0 && dt <= limit) {
      held = [];
      process(s);
      return;
    }
    // Bis 2 s zurück (Dublette, Schaltsekunden-Korrektur): warten, bis die Zeit aufholt.
    // Auf der WP bis 60 s, denn ein Neubeginn würde den Lauf kosten.
    if (dt <= 0 && (dt >= -2000 || (active && !active.final && dt >= -60000))) return;
    const q = held[held.length - 1];
    if (q) {
      const step = s.tMs - q.tMs;
      if (step === 0) return;
      if (step < 0 || step > limit || q.tMs > last.tMs !== dt > 0) held = [];
    }
    if (dt <= 0) {
      const f = seen.get(Math.floor(s.tMs / 1000));
      if (f === fingerprint(s)) {
        held = [];
        return;
      }
      held.push(s);
      // Nach 1,2 s wäre bei Wiederholung mindestens ein bekannter Punkt dabei gewesen.
      const span = s.tMs - held[0].tMs;
      const fresh = held.every((h) => !seen.has(Math.floor(h.tMs / 1000)));
      if (held.length < CLOCK_CONFIRM || (!fresh && span < 1200)) return;
      resetStream();
    } else {
      held.push(s);
      if (held.length < CLOCK_CONFIRM) return;
    }
    const ready = held;
    held = [];
    for (const h of ready) process(h);
  }

  function process(s: GpsSample) {
    const sec = Math.floor(s.tMs / 1000);
    if (!last || Math.floor(last.tMs / 1000) !== sec) seen.set(sec, fingerprint(s));
    if (s.timeValid) timeEverValid = true;
    const dt = last ? s.tMs - last.tMs : 0;
    if (last && (!typDt || dt < typDt / 2)) typDt = Math.min(dt, 2000);
    const isGap = dt > gapLimit();
    if (last) {
      if (dt < 2000 && !isGap) typDt += (dt - typDt) * 0.05;
      const trap = ((last.speedMs + s.speedMs) / 2) * (dt / 1000);
      const chord = isGap ? haversineM(last, s) : 0;
      // Aus dem Stand weiß man nicht, wie lange noch gestanden wurde: Luftlinie zählt.
      if (isGap) odo += Math.max(chord, still ? Math.min(trap, 1.1 * chord) : trap);
      else if (!still || s.speedMs > STILL_OUT_MS) odo += trap;
    }
    if (!last || dt >= Math.max(HOLE_MS, 2 * gapLimit())) noteHole(last, s);
    buf.s.push(s);
    buf.odo.push(odo);
    const i = buf.s.length - 1;
    const prev = last;
    last = s;

    updateStill(s, prev, dt, isGap);
    updateStart(i, s, isGap);
    updateAttempts(i, s, prev, dt, isGap);
    updateOrphans(i, s);
    flushTails(false);
    if ((i & 1023) === 1023) trim();
  }

  function resetStream() {
    finishAll();
    buf.s.length = 0;
    buf.odo.length = 0;
    last = null;
    still = false;
    stand = null;
    chain = [];
    atStart = null;
    dip = null;
    holes = [];
    orphans = [];
    for (const w of startWatch.concat(finishWatch)) w.w.reset();
  }

  /** Ringpuffer: 3 min plus der Bereich laufender Versuche. */
  function trim() {
    if (!last) return;
    let keep = last.tMs - RING_MS;
    const need = (a: Attempt) => {
      for (const c of a.cands) keep = Math.min(keep, c.launchMs - PRE_MS - 1000);
    };
    if (active) need(active);
    rolling.forEach(need);
    if (holes.length) keep = Math.min(keep, holes[0].post.tMs - 1000);
    for (const t of tails) keep = Math.min(keep, t.cand.launchMs - PRE_MS - 1000);
    const k = lowerBound(buf.s.length, (j) => buf.s[j].tMs, keep);
    if (k > 0 && k * 4 > buf.s.length) {
      buf.s.splice(0, k);
      buf.odo.splice(0, k);
    }
  }

  // -- Stillstand -----------------------------------------------------------

  function smoothSpeed(): number {
    const n = buf.s.length;
    const t = buf.s[n - 1].tMs;
    let sum = 0;
    let cnt = 0;
    for (let k = n - 1; k >= 0 && t - buf.s[k].tMs < SMOOTH_MS; k--) {
      sum += buf.s[k].speedMs;
      cnt++;
    }
    return sum / cnt;
  }

  let vs = 0;

  function newStand(s: GpsSample): Stand {
    return {
      t0: s.tMs,
      t1: s.tMs,
      n: 1,
      lat: s.lat,
      lon: s.lon,
      odo,
      hAccM: s.hAccM,
      fix2d: s.fixType < 3,
      launch: null,
      confirmed: false,
      offsetTried: false,
    };
  }

  function updateStill(s: GpsSample, prev: GpsSample | null, dt: number, isGap: boolean) {
    vs = smoothSpeed();
    if (still && stand) {
      if (isGap && haversineM(stand, s) > 15) {
        // Während der Lücke weitergefahren. Fährt er noch, rechnet estimateLaunch zurück,
        // steht er schon wieder, bleibt nur die Mitte der Lücke.
        const from = prev ? prev.tMs : s.tMs;
        const mid = from + dt / 2;
        if (s.speedMs < 2.2)
          stand.launch = {
            tMs: mid,
            hardMs: mid,
            accel: 0,
            inGap: true,
            gap: { fromMs: from, earliestMs: from, latestMs: s.tMs, toMs: s.tMs },
          };
        still = false;
      } else if (vs > STILL_OUT_MS) {
        still = false;
      } else {
        stand.t1 = s.tMs;
        stand.n++;
        // Mittelwert folgt dem Wandern der Position langsam.
        const k = 1 / Math.min(stand.n, 500);
        stand.lat += (s.lat - stand.lat) * k;
        stand.lon += (s.lon - stand.lon) * k;
        stand.hAccM = s.hAccM;
        stand.fix2d = s.fixType < 3;
        return;
      }
    }
    if (!still && stand && prev && dt >= HOLE_MS) {
      // Beim Vorrücken abgerissen: Der Halt an der Linie und das Losfahren können in der
      // Lücke liegen. Bleibt es dabei, gilt nur dieses Fenster. Wer vor der Lücke schon
      // mit über 2,5 m/s² losgefahren war, war dagegen wirklich gestartet.
      const moved = buf.odo[buf.odo.length - 2] - stand.odo;
      const creeping = prev.speedMs ** 2 < 5 * Math.max(0.5, moved);
      const undo = active && active.standing && !active.away && !active.reported;
      if (creeping && (!stand.confirmed || undo)) {
        stand.launch = gapLaunch(stand, prev.tMs, s, 0, lagMs);
        if (undo) {
          active = null;
          stand.confirmed = false;
          noteHole(prev, s);
        }
      }
    }
    if (!still && vs < STILL_IN_MS) {
      still = true;
      dip = null;
      const moved = stand ? odo - stand.odo : Infinity;
      if (stand && !stand.confirmed && moved < 0.8 && haversineM(stand, s) < 4) {
        // Nur Rauschen oder Zucken, kein Vorrücken.
        stand.launch = null;
        return;
      }
      if (stand && !stand.launch) stand.launch = estimateLaunch(buf, stand, gapLimit(), lagMs);
      stand = newStand(s);
      chain = chain.filter((c) => s.tMs - c.t1 < 600000 && odo - c.odo < AWAY_M);
      chain.push(stand);
    }
  }

  // -- Start ----------------------------------------------------------------

  function updateStart(i: number, s: GpsSample, isGap: boolean) {
    if (still && stand) {
      const dur = s.tMs - stand.t0;
      if (dur >= AT_START_AFTER_MS) onStanding(s, stand, dur);
      return;
    }
    const h = holes[holes.length - 1];
    if (h && !h.checked && s.tMs - h.post.tMs >= 600) {
      h.checked = true;
      lateData(h);
    }
    // Rollender Start: Durchfahrt des Starttors.
    for (const sw of startWatch) {
      const c = sw.w.step(i);
      if (c && c.v > 2) onStartGate(sw.course, c);
    }
    if (stand && !stand.confirmed) {
      const moved = odo - stand.odo;
      if (vs > CONFIRM_SPEED_MS || moved > CONFIRM_DIST_M || (isGap && moved > 15)) {
        stand.confirmed = true;
        if (!stand.launch) stand.launch = estimateLaunch(buf, stand, gapLimit(), lagMs);
        const ok = tryStanding(stand, null);
        if (!ok && atStart && !active) leaveStart(s);
      }
    } else if (stand && !stand.offsetTried && !active && odo - stand.odo > AWAY_M) {
      // Erst jetzt: Von der Zeitkontrolle zum Start fährt man keine 150 m ohne Halt.
      stand.offsetTried = true;
      tryOffset(stand);
    }
    if (atStart && !active && odo - atStart.odo > AWAY_M) leaveStart(s);
    trackDip(s);
  }

  function leaveStart(s: GpsSample) {
    atStart = null;
    events.push({ type: "left-start", tMs: s.tMs });
  }

  /** Steht seit mindestens 1,5 s. */
  function onStanding(s: GpsSample, st: Stand, dur: number) {
    if (atStart && odo - atStart.odo < 1) return;
    const here = coursesAt(st, START_ZONE_M);
    if (!here.length) return;
    if (active) {
      // Neuer Stillstand am Start einer WP beendet den alten Versuch. Auf einem
      // Rundkurs führt die Runde am Start vorbei: dort entscheidet erst der neue Start.
      if (!active.away || dur < 10000) return;
      if (
        !active.final &&
        !active.reported &&
        active.cands.some((c) => c.course.kind === "circuit")
      )
        return;
      closeActive();
    }
    const now = rank(here, s.tMs)[0];
    const first = !atStart;
    const changed = !atStart || atStart.courseId !== now.course.id;
    atStart = { courseId: now.course.id, stageId: now.stage ? now.stage.id : null, odo };
    if (first || changed)
      events.push({
        type: "at-start",
        tMs: s.tMs,
        stageId: atStart.stageId,
        courseId: atStart.courseId,
      });
  }

  function coursesAt(p: LatLon, radius: number): Course[] {
    return courses.filter((c) => haversineM(p, c.start) <= radius);
  }

  /**
   * Losfahren bestätigt (schnell oder weit genug weg): Versuch eröffnen.
   * forced = Strecke, deren Starttor gerade durchfahren wurde, obwohl der
   * Stillstand außerhalb des 40-m-Kreises lag (ungenaue Startkoordinate).
   */
  function tryStanding(st: Stand, forced: Course[] | null): boolean {
    const now = last as GpsSample;
    const zone = chain.filter((c) => c === st || (c.launch && st.t1 - c.t1 < 600000));
    const near = forced
      ? forced
      : courses.filter((c) =>
          haversineM(st, c.start) <= START_ZONE_M
            ? true
            : // Abgewürgt und jenseits des Kreises wieder angehalten.
              haversineM(st, c.start) <= 2 * START_ZONE_M &&
              zone.some((z) => z !== st && haversineM(z, c.start) <= START_ZONE_M),
        );
    const disp = haversineM(st, now);
    const course = disp > 8 ? bearingDeg(st, now) : now.headingDeg;
    const here = near.filter(
      (c) => c.start.headingDeg === null || angleDiffDeg(c.start.headingDeg, course) <= 100,
    );
    if (!here.length) return false;

    const picks = here.map((c) => {
      const r = rank([c], st.launch ? st.launch.tMs : now.tMs)[0];
      const rule = r.rule;
      const s0 = chooseLaunchStand(zone, st, rule, c.kind);
      const clockOk = now.timeValid || timeEverValid;
      const g = startTimes(s0.launch as Launch, rule, c.kind);
      return {
        ...r,
        stand: s0,
        launchMs: g.launchMs,
        officialMs: clockOk ? g.officialMs : null,
        errMs: g.errMs,
      };
    });
    picks.sort((a, b) => a.cost - b.cost);

    if (active) {
      if (!active.away) {
        const same = active.cands.some((c) => c.launchMs === picks[0].launchMs);
        if (same) return true;
        // Der "Start" war nur ein Vorrücken in der Schlange.
        active = null;
      } else {
        const circuit = active.cands.some((c) => !c.dead && c.course.kind === "circuit");
        const dur = st.t1 - st.t0;
        if (
          circuit &&
          !active.reported &&
          !(dur >= 20000 && picks[0].officialMs !== null) &&
          dur < 90000
        )
          return true;
        closeActive();
      }
    }
    for (const r of rolling) if (r.reported) finalize(r);
    rolling = [];
    holes = [];
    orphans = [];
    const s0 = picks[0].stand;
    active = openAttempt(true, s0, s0.odo, (s0.launch as Launch).inGap);
    active.cands = picks.map((p) =>
      openCandidate(
        p.course,
        p.stage,
        p.cost,
        p.recceByTime,
        p.extra,
        p.launchMs,
        p.officialMs,
        p.stand.odo,
      ),
    );
    for (const c of active.cands) c.startPos = active.start;
    const lost = (s0.launch as Launch).gap;
    if (lost) for (const c of active.cands) startInGap(c, s0, lost);
    active.startErrMs = picks[0].errMs;
    active.noTime =
      picks[0].errMs > MAX_START_ERR_MS &&
      (picks[0].officialMs === null || picks[0].rule === "launch");
    // Abgewürgt: die Halte nach dem gewerteten Losfahren gehören schon zur WP.
    active.stops = zone.filter((z) => z.t0 > s0.t1 && z.t1 - z.t0 >= 3000);
    // Schon gefahrene Meter seit dem Losrollen nachholen.
    replayInto(active, s0.t1);
    atStart = null;
    const lead = active.cands[0];
    events.push({
      type: "launch",
      tMs: lead.launchMs,
      stageId: lead.recceByTime ? null : lead.stage ? lead.stage.id : null,
      courseId: lead.course.id,
      officialStartMs: signalMs(lead),
    });
    return true;
  }

  /** Nach einer Lücke beim Losfahren ist nur die Luftlinie bekannt, der Weg war evtl. länger. */
  function startInGap(c: Candidate, st: Stand, g: NonNullable<Launch["gap"]>) {
    const n = buf.s.length;
    const post =
      buf.s[
        Math.min(
          n - 1,
          lowerBound(n, (j) => buf.s[j].tMs, g.toMs),
        )
      ];
    const chord = haversineM(st, post);
    c.slackM = Math.max(0, ((g.toMs - g.fromMs) / 1000) * 40 - chord);
    if (!c.path || c.slackM < 50) return;
    c.tracker = null;
    if (c.course.kind === "circuit") return; // Runde unbekannt
    const x = c.path.frame.x(post.lon);
    const y = c.path.frame.y(post.lon, post.lat);
    let best = 40;
    c.path.x.forEach((px, i) => {
      const p = c.path as LocalPath;
      const d = Math.hypot(px - x, p.y[i] - y);
      if (d >= best || p.s[i] < 0.9 * chord || p.s[i] > chord + c.slackM) return;
      best = d;
      c.tracker = createPathTracker(p, p.s[i] - chord, 25);
    });
  }

  /**
   * Startkoordinate bis 120 m daneben: Hart auf dem Raster losgefahren, ohne neuen
   * Halt unterwegs und kein anderes Starttor näher – dann war das der Start.
   */
  function tryOffset(st: Stand) {
    const l = st.launch;
    if (!l || l.inGap || l.accel < 2.5 || !last) return;
    let nearest = Infinity;
    for (const c of courses) nearest = Math.min(nearest, haversineM(st, c.start));
    if (nearest <= START_ZONE_M || nearest > START_OFFSET_M) return;
    const now = last;
    const going = bearingDeg(st, now);
    const list = courses.filter((c) => {
      if (haversineM(st, c.start) > nearest + 5) return false;
      const rule = rank([c], l.tMs)[0].rule;
      if (rule === "launch" || gridFor(l.hardMs, rule) === null) return false;
      if (c.start.headingDeg !== null && angleDiffDeg(c.start.headingDeg, going) > 60) return false;
      if (!usableRef(c)) return true;
      // Mit Referenz muss die gefahrene Straße dieselbe sein.
      const p = localPath(c.reference as NonNullable<Course["reference"]>, START_OFFSET_M);
      return distToPath(p, now) < 30;
    });
    if (list.length) tryStanding(st, list);
  }

  /** Beinahe-Stillstand am Starttor (Rollen bis zum Umspringen der Uhr). */
  function trackDip(s: GpsSample) {
    if (active) {
      dip = null;
      return;
    }
    if (vs < 1.6 && (!dip || vs <= dip.v) && coursesAt(s, 25).length) {
      dip = { t: s.tMs, v: vs, odo, s };
      return;
    }
    if (!dip) return;
    if (odo - dip.odo > 60) dip = null;
    else if (vs > CONFIRM_SPEED_MS) {
      const d = dip;
      dip = null;
      const st: Stand = { ...newStand(d.s), odo: d.odo, confirmed: true };
      st.launch = estimateLaunch(buf, st, gapLimit(), lagMs);
      const c = coursesAt(st, 25)[0];
      const rule = rank([c], st.launch.tMs)[0].rule;
      if (rule !== "launch" && gridFor(st.launch.hardMs, rule) !== null && st.launch.accel > 1.8) {
        chain.push(st);
        tryStanding(st, null);
      }
    }
  }

  /** Starttor durchfahren. Ohne vorherigen Stillstand ist das höchstens eine Besichtigung. */
  function onStartGate(course: Course, c: Crossing) {
    if (active) return;
    if (
      stand &&
      stand.confirmed &&
      stand.launch &&
      stand.launch.accel > 1.5 &&
      c.odo - stand.odo < 100
    ) {
      const rule = rank([course], stand.launch.tMs)[0].rule;
      if (gridFor(stand.launch.hardMs, rule) !== null && tryStanding(stand, [course])) return;
    }
    const old = rolling.filter((a) => a.cands[0].course === course)[0];
    if (old) {
      const cand = old.cands[0];
      const len = courseLength(course);
      const inLap =
        course.kind === "circuit" && (len === null || c.odo - cand.odo0 < 1.1 * len) && !old.final;
      if (inLap) return;
      if (old.reported) finalize(old);
      rolling = rolling.filter((a) => a !== old);
    }
    const p = sampleAt(c.tMs);
    const a = openAttempt(false, { ...newStand(p), hAccM: c.hAccM }, c.odo, false);
    a.cands = [openCandidate(course, null, 0, true, false, c.tMs, null, c.odo)];
    rolling.push(a);
    replayInto(a, c.tMs);
  }

  /**
   * Daten setzen erst kurz nach dem Losrollen ein, noch im Startbereich: Das ist kein
   * rollender Start. Losrollen aus Tempo und Beschleunigung zurückrechnen.
   */
  function lateData(h: Hole) {
    // Stand vor dem Losrollen gesehen: der übliche Weg ist genauer.
    if (active || (stand && odo - stand.odo < 40) || h.post.speedMs > 10) return;
    const n = buf.s.length;
    const i0 = lowerBound(n, (j) => buf.s[j].tMs, h.post.tMs);
    const dt = (buf.s[n - 1].tMs - buf.s[i0].tMs) / 1000;
    const acc = (buf.s[n - 1].speedMs - buf.s[i0].speedMs) / dt;
    if (!(acc >= 2) || dt > 2) return;
    const tMs = Math.round(h.post.tMs - (h.post.speedMs / acc) * 1000 - lagMs);
    if (h.pre && tMs < h.pre.tMs) return;
    const here = coursesAt(h.post, START_ZONE_M).filter((c) => {
      const rule = rank([c], tMs)[0].rule;
      return rule === "launch" || gridFor(tMs, rule) !== null;
    });
    if (!here.length) return;
    const st: Stand = {
      ...newStand(h.post),
      odo: h.odo,
      confirmed: true,
      offsetTried: true,
      launch: { tMs, hardMs: tMs, accel: acc, inGap: true },
    };
    stand = st;
    chain.push(st);
    tryStanding(st, here);
  }

  function sampleAt(t: number): GpsSample {
    const k = lowerBound(buf.s.length, (j) => buf.s[j].tMs, t);
    return buf.s[Math.min(k, buf.s.length - 1)];
  }

  // -- Zuordnung zur WP -----------------------------------------------------

  function ruleFor(c: Course): StartRule {
    const s = rally.stages.filter((x) => x.courseId === c.id)[0] || rally.stages[0];
    return s ? s.startRule : "launch";
  }

  function sinceSignal(c: Candidate, tMs: number): number | null {
    const g = signalMs(c);
    return g === null ? null : tMs - g;
  }

  /** Startsignal zur Ausgabe; bei Zeit ab Losrollen gibt es keins. */
  function signalMs(c: Candidate): number | null {
    return (c.stage ? c.stage.startRule : ruleFor(c.course)) === "launch" ? null : c.officialMs;
  }

  /**
   * Beste noch offene WP je Strecke mit "Kosten" in Minuten, beste zuerst.
   * Planzeiten sind Frühestzeiten: zu früh zählt doppelt, Verspätung bis zum
   * bereits beobachteten Rückstand des Zeitplans fast nichts. WPs, die in der
   * Reihenfolge vor der zuletzt gefahrenen liegen, gelten als ausgefallen.
   * Wurde die Strecke heute schon gefahren und liegt die nächste WP noch mehr als
   * 45 min in der Zukunft, ist es ein zusätzlicher Durchgang (extra). Lief schon die
   * vorige WP zu früh, stimmt der Plan nicht und verschiebt die Grenze mit.
   */
  function rank(list: Course[], tMs: number) {
    const out = list.map((course) => {
      let best: RallyStage | null = null;
      let cost = 1e6;
      let known = false;
      let plausible = false;
      let extra = false;
      orderedStages.forEach((st, idx) => {
        if (st.courseId !== course.id) return;
        const plan = st.plannedStartMs;
        if (plan !== null) {
          known = true;
          if (tMs > plan - 3 * HOUR && tMs < plan + 8 * HOUR) plausible = true;
        }
        if (completed.indexOf(st.id) >= 0) return;
        let c = 60 + idx * 0.1;
        if (plan !== null) {
          const d = tMs - plan;
          if (tMs < plan + planErrMs - EARLY_MS && drivenBefore(course, plan)) {
            extra = true;
            return;
          }
          c = d < 0 ? (-2 * d) / 60000 : (Math.max(0, d - slipMs) + 0.05 * d) / 60000;
        }
        if (idx <= lastStageIdx) c += 120;
        if (c < cost) {
          cost = c;
          best = st;
        }
      });
      const stage = best as RallyStage | null;
      return {
        course,
        stage,
        cost,
        recceByTime: known && !plausible,
        extra: extra && !stage,
        rule: (stage ? stage.startRule : ruleFor(course)) as StartRule,
      };
    });
    return out.sort((a, b) => a.cost - b.cost);
  }

  /** Eine früher geplante WP derselben Strecke ist heute schon gefahren oder begonnen. */
  function drivenBefore(course: Course, planMs: number): boolean {
    return rally.stages.some(
      (s) =>
        s.courseId === course.id &&
        s.plannedStartMs !== null &&
        s.plannedStartMs < planMs &&
        (completed.indexOf(s.id) >= 0 || attempted.indexOf(s.id) >= 0),
    );
  }

  // -- Versuche -------------------------------------------------------------

  function openAttempt(standing: boolean, st: Stand, odo0: number, inGap: boolean): Attempt {
    return {
      standing,
      start: { lat: st.lat, lon: st.lon },
      startHAccM: st.hAccM,
      startPoor: st.fix2d,
      startInGap: inGap,
      startErrMs: 0,
      noTime: false,
      odo0,
      away: false,
      gaps: [],
      stops: [],
      topMs: 0,
      cands: [],
      reported: null,
      final: false,
    };
  }

  function openCandidate(
    course: Course,
    stage: RallyStage | null,
    cost: number,
    recceByTime: boolean,
    extra: boolean,
    launchMs: number,
    officialMs: number | null,
    odo0: number,
  ): Candidate {
    const path = usableRef(course)
      ? localPath(course.reference as NonNullable<Course["reference"]>, 60)
      : null;
    const dt = () => typDt;
    return {
      course,
      startPos: course.start,
      stage,
      cost,
      recceByTime,
      extra,
      launchMs,
      officialMs,
      odo0,
      slackM: 0,
      path,
      tracker: path ? createPathTracker(path, 0, 25) : null,
      finS: path ? finishProgress(path, course.finish) : 0,
      finish: createGateWatcher(course.finish, buf, dt, nose, FINISH_WIDE_M),
      splitWatch: course.splits.map((g) => createGateWatcher(g, buf, dt, nose)),
      splits: course.splits.map(() => null),
      passes: [],
      fin: null,
      wide: null,
      dead: false,
      lastFarCheckOdo: odo0,
    };
  }

  /** Bestätigt wird erst nach einigen Metern – die Punkte davor nachreichen. */
  function replayInto(a: Attempt, fromMs: number) {
    const n = buf.s.length;
    for (let k = lowerBound(n, (j) => buf.s[j].tMs, fromMs); k < n - 1; k++)
      if (k > 0) feed(a, k, false);
  }

  function updateAttempts(
    i: number,
    s: GpsSample,
    prev: GpsSample | null,
    dt: number,
    isGap: boolean,
  ) {
    const all = active ? [active].concat(rolling) : rolling;
    if (!all.length) return;
    for (const a of all) {
      if (prev && isGap) a.gaps.push({ t0: prev.tMs, t1: s.tMs });
      feed(a, i, true);
      if (still && stand && s.tMs - stand.t0 >= 3000 && a.stops[a.stops.length - 1] !== stand)
        a.stops.push(stand);
      if (!a.away && (haversineM(a.start, s) > AWAY_M || odo - a.odo0 > 2 * AWAY_M)) a.away = true;
      decide(a, s);
      if (!a.final) checkAbort(a, s, dt);
    }
  }

  function feed(a: Attempt, i: number, live: boolean) {
    const s = buf.s[i];
    if (s.speedMs > a.topMs) a.topMs = s.speedMs;
    const ds = buf.odo[i] - buf.odo[i - 1];
    for (const c of a.cands) {
      if (c.dead) continue;
      if (c.tracker && c.path) {
        const f = c.path.frame;
        c.tracker.update(f.x(s.lon), f.y(s.lon, s.lat), ds, s.speedMs > 1.5 ? s.headingDeg : null);
      }
      for (let k = 0; k < c.splitWatch.length; k++) {
        const x = c.splitWatch[k].step(i);
        if (x) onSplit(a, c, k, x);
      }
      const x = c.finish.step(i);
      if (x) onFinishGate(c, x);
      if (live) checkDead(c, s, i);
    }
  }

  function onSplit(a: Attempt, c: Candidate, k: number, x: Crossing) {
    if (c.splits[k] || x.odo - c.odo0 < 50 || c.fin) return;
    // Im Rundkurs zählt die Reihenfolge, sonst nähme Runde 1 spätere Tore vorweg.
    if (c.course.kind === "circuit" && k > 0 && !c.splits[k - 1]) return;
    c.splits[k] = x;
    if (a === active && c === a.cands[0])
      events.push({
        type: "split",
        tMs: x.tMs,
        index: k,
        elapsedMs: x.tMs - (c.officialMs === null ? c.launchMs : c.officialMs),
        stageId: c.recceByTime || !c.stage ? null : c.stage.id,
        courseId: c.course.id,
      });
  }

  /** Ist diese Durchfahrt des Zieltors plausibel? */
  function onFinishGate(c: Candidate, x: Crossing) {
    const d = x.odo - c.odo0;
    if (x.wide) {
      onWidePass(c, x, d);
      return;
    }
    // Eine richtige Durchfahrt schlägt jede seitlich versetzte.
    if (c.fin && c.fin.c.wide) c.fin = null;
    c.wide = null;
    const prevPass = c.passes[c.passes.length - 1];
    c.passes.push({ c: x, d, halted: false });
    const { course, tracker } = c;
    const L = c.slackM > 0 ? courseLength(course) : course.lengthM;
    const straight = haversineM(course.start, course.finish);

    if (tracker && tracker.offM < 150) {
      if (tracker.s < c.finS - Math.max(80, 0.02 * c.finS)) return;
      if (!c.fin) c.fin = { c: x, d, certain: true };
      return;
    }
    if (L !== null && L > 0) {
      const ratio = d / L;
      if (d + c.slackM < 0.85 * L) return;
      let certain = ratio >= 0.95;
      if (course.kind === "circuit") {
        const lap =
          prevPass && angleDiffDeg(prevPass.c.dirDeg, x.dirDeg) < 90 && d - prevPass.d > 200
            ? d - prevPass.d
            : 0;
        certain =
          c.slackM < 100 &&
          (d >= L || Math.abs(d - L) <= Math.min(0.03 * L + 60, lap > 0 ? 0.4 * lap : Infinity));
      }
      if (c.slackM >= 100 && course.kind === "circuit") {
        // Weg in der Lücke unbekannt, die Länge entscheidet nicht genau genug: Bis zum
        // Halt gilt die jeweils letzte Durchfahrt auf der Seite des Tores.
        if (d <= L + c.slackM && gateSide(c, x) >= 0) c.fin = { c: x, d, certain: false };
        return;
      }
      if (!c.fin || (!c.fin.certain && Math.abs(d - L) < Math.abs(c.fin.d - L)))
        c.fin = { c: x, d, certain };
      return;
    }
    if (d < Math.max(MIN_FINISH_M, 0.9 * straight)) return;
    if (course.kind === "circuit" && course.laps !== null && course.laps > 0) {
      const done = lapsDone(c, x);
      if (done < course.laps) return;
      const side = gateSide(c, x);
      if (side < 0) return;
      if (!c.fin || !c.fin.certain)
        c.fin = {
          c: x,
          d,
          certain: side > 0 && (done > 1 || c.passes.length > 1),
          lapsOk: done === course.laps,
        };
      return;
    }
    if (c.fin) {
      // Spätere Durchfahrt ersetzt die frühere, im Rundkurs immer. Sonst nicht, wenn
      // sie nur die Nachbarstraße ist (Gegenrichtung und nicht näher am Zielpunkt).
      const sameDir = angleDiffDeg(c.fin.c.dirDeg, x.dirDeg) < 90;
      const better = x.lateralM < c.fin.c.lateralM - 3;
      if (course.kind !== "circuit" && !(better || (sameDir && x.lateralM <= c.fin.c.lateralM + 8)))
        return;
    }
    c.fin = { c: x, d, certain: false };
  }

  /**
   * Führt ein Rundkurs auch in Gegenrichtung dicht am Ziel vorbei, zählt die Seite, auf
   * der das Tor steht: 1 = diese, −1 = die andere, 0 = nicht zu unterscheiden.
   */
  function gateSide(c: Candidate, x: Crossing): number {
    const miss = (same: boolean) =>
      median(
        c.passes
          .filter((p) => angleDiffDeg(p.c.dirDeg, x.dirDeg) < 90 === same)
          .map((p) => p.c.lateralM),
      );
    const mine = miss(true);
    const other = miss(false);
    if (other < mine - 3) return -1;
    return other <= mine + 3 ? 0 : 1;
  }

  /**
   * Zieltor 25–45 m seitlich passiert. Mit bekannter Länge oder Referenz zählt das
   * sofort (vorläufig), wenn die Strecke genau passt; sonst erst rückblickend in
   * salvage(). Im Rundkurs läuft oft eine Nachbarstraße vorbei: immer rückblickend.
   */
  function onWidePass(c: Candidate, x: Crossing, d: number) {
    if (c.fin && !c.fin.c.wide) return;
    const { course, tracker } = c;
    if (course.finish.headingDeg !== null && angleDiffDeg(course.finish.headingDeg, x.dirDeg) > 45)
      return;
    if (tracker && tracker.offM < 150) {
      if (tracker.s < c.finS - Math.max(80, 0.02 * c.finS)) return;
    } else if (course.lengthM !== null && course.lengthM > 0) {
      if (Math.abs(d - course.lengthM) > Math.max(150, 0.05 * course.lengthM)) return;
    } else if (d < Math.max(MIN_FINISH_M, 0.9 * haversineM(course.start, course.finish))) return;
    c.wide = { c: x, d, halted: false };
    if (courseLength(course) !== null && course.kind !== "circuit")
      c.fin = { c: x, d, certain: false };
  }

  /** Wegpunkte alle stepM zwischen zwei Ständen des Wegzählers, mit Fahrtrichtung. */
  function trail(fromOdo: number, toOdo: number, stepM: number) {
    const out: Array<{ x: number; y: number; h: number; odo: number }> = [];
    const n = buf.odo.length;
    const f = toLocal(buf.s[n - 1].lat, buf.s[n - 1].lon);
    let k = lowerBound(n, (j) => buf.odo[j], fromOdo);
    for (let o = fromOdo; o <= toOdo && k < n; o += stepM) {
      while (k < n - 1 && buf.odo[k] < o) k++;
      const p = buf.s[k];
      out.push({ x: f.x(p.lon), y: f.y(p.lon, p.lat), h: p.headingDeg, odo: buf.odo[k] });
    }
    return out;
  }

  /**
   * Volle Runden bis zu einer Zieldurchfahrt, aus dem Fahrweg selbst: Die Rundenlänge
   * ist der Abstand, nach dem dieselbe Stelle in gleicher Richtung wiederkommt; die
   * Runde reicht vom ersten Punkt mit späterer bis zum letzten mit früherer
   * Wiederkehr. Damit ist es egal, ob das Ziel auf der Runde oder der Ausfahrt liegt.
   */
  function lapsDone(c: Candidate, x: Crossing): number {
    const p = trail(c.odo0, x.odo, 20);
    const pairs: Array<{ a: number; b: number }> = [];
    p.forEach((a, i) => {
      for (let j = i + 1; j < p.length; j++) {
        const b = p[j];
        if (b.odo - a.odo < 200) continue;
        if ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 > 400 || angleDiffDeg(a.h, b.h) > 50) continue;
        pairs.push({ a: a.odo, b: b.odo });
        return;
      }
    });
    if (pairs.length < 2) return 1;
    const lap = median(pairs.map((q) => q.b - q.a));
    let from = Infinity;
    let to = -Infinity;
    for (const q of pairs) {
      if (Math.abs(q.b - q.a - lap) > 0.1 * lap + 30) continue;
      from = Math.min(from, q.a);
      to = Math.max(to, q.b);
    }
    // Ziel kurz vor der Einmündung: die letzten 12 % der Runde dürfen fehlen.
    return Math.max(1, Math.floor((to - from) / lap + 0.12));
  }

  function checkDead(c: Candidate, s: GpsSample, i: number) {
    if (c.fin) return;
    const d = odo - c.odo0;
    const len = courseLength(c.course);
    if (d > (len !== null ? len * 1.15 + OFF_TRACK_M : MAX_LEN_UNKNOWN_M)) {
      c.dead = true;
      return;
    }
    if (c.tracker && c.path && c.tracker.offM > 300 && odo - c.lastFarCheckOdo > 100) {
      c.lastFarCheckOdo = odo;
      const x = c.path.frame.x(s.lon);
      const y = c.path.frame.y(s.lon, s.lat);
      let best = Infinity;
      for (let k = 0; k < c.path.x.length; k += 4)
        best = Math.min(best, Math.hypot(c.path.x[k] - x, c.path.y[k] - y));
      if (best > OFF_TRACK_M) c.dead = true;
    }
  }

  /** Stillstand seit x ms, gezählt ab tMs. */
  function haltedSince(tMs: number, now: number): number {
    return still && stand ? now - Math.max(stand.t0, tMs) : 0;
  }

  function decide(a: Attempt, s: GpsSample) {
    for (const c of a.cands) {
      const p = c.passes[c.passes.length - 1];
      if (p && !p.halted && odo - c.odo0 - p.d < 1200 && haltedSince(p.c.tMs, s.tMs) > 3000)
        p.halted = true;
      const w = c.wide;
      if (w && !w.halted && odo - c.odo0 - w.d < 1200 && haltedSince(w.c.tMs, s.tMs) > 3000)
        w.halted = true;
    }
    if (a.final) return;
    const pick = pickFinish(a);
    if (!pick || !pick.fin) return;
    const fin = pick.fin;
    const others = a.cands.filter((c) => c !== pick && !c.dead && !c.fin);
    const pref = a.cands[0];
    const strong = a.cands.length > 1 && a.cands[1].cost - pref.cost >= 30;
    const halted = haltedSince(fin.c.tMs, s.tMs);
    const since = s.tMs - fin.c.tMs;
    const circuit = pick.course.kind === "circuit";
    const L = pick.course.lengthM;

    if (pick !== pref && !pref.dead && !pref.fin && strong && halted < 3000) return;

    let done = fin.certain;
    if (!done) {
      done = halted >= (circuit ? 8000 : 3000);
      if (!circuit && since > 60000) done = true;
      if (circuit && since > 600000) done = true;
      if (circuit && L !== null && odo - pick.odo0 > 2 * L - fin.d + 50) done = true;
    }
    // Eine andere Strecke mit gleichem Start könnte noch weitergehen.
    if (done && others.length && !(pick === pref && strong) && halted < 3000) done = false;

    if (!a.reported || a.reported.c !== fin.c) {
      a.reported = { cand: pick, c: fin.c };
      const cl = classify(a, pick, fin.c);
      if (!a.noTime)
        events.push({
          type: "finish",
          tMs: fin.c.tMs,
          stageId: cl.stageId,
          courseId: pick.course.id,
          stageTimeMs: sinceSignal(pick, fin.c.tMs),
          driveTimeMs: fin.c.tMs - pick.launchMs,
          uncertaintyMs: uncertainty(a, fin.c),
          provisional: !done,
        });
    }
    if (done) finalize(a);
  }

  /**
   * Beste Strecke unter denen mit Zieldurchfahrt: erst passende Länge, dann das
   * spätere Ziel (wer am kurzen Ziel gehalten hat, ist hier schon gewertet), dann
   * der Zeitplan.
   */
  function pickFinish(a: Attempt): Candidate | null {
    let best: Candidate | null = null;
    let bestMiss = false;
    for (const c of a.cands) {
      if (!c.fin) continue;
      const len = courseLength(c.course);
      const miss = len !== null && Math.abs(c.fin.d - len) > 0.06 * len;
      // Kandidaten sind nach Kosten sortiert: bei Gleichstand bleibt der erste.
      const later = best !== null && best.fin !== null && c.fin.c.tMs > best.fin.c.tMs + 2000;
      // Eine andere Strecke mit sauberer Durchfahrt schlägt eine seitlich versetzte.
      if (best && best.fin && best.fin.c.wide !== c.fin.c.wide) {
        if (best.fin.c.wide) {
          best = c;
          bestMiss = miss;
        }
        continue;
      }
      if (!best || (bestMiss && !miss) || (bestMiss === miss && later)) {
        best = c;
        bestMiss = miss;
      }
    }
    return best;
  }

  /** Ergebnis steht fest: WP als erledigt merken, Lauf nach dem Nachlauf ausgeben. */
  function finalize(a: Attempt) {
    if (!a.reported || a.final) return;
    a.final = true;
    const { cand, c } = a.reported;
    lastPassOdo.set(cand.course.id, cand.odo0);
    const cl = classify(a, cand, c);
    if (cl.stageId !== null) {
      completed.push(cl.stageId);
      noteStage(cand);
    }
    if (cl.kind === "race") {
      const avg = (c.odo - cand.odo0) / Math.max(1, (c.tMs - cand.launchMs) / 1000);
      bestAvgMs.set(cand.course.id, Math.max(avg, bestAvgMs.get(cand.course.id) || 0));
    }
    tails.push({ a, cand, c });
  }

  function noteStage(c: { stage: RallyStage | null; launchMs: number }) {
    if (!c.stage) return;
    lastStageIdx = Math.max(lastStageIdx, orderedStages.indexOf(c.stage));
    const plan = c.stage.plannedStartMs;
    if (plan !== null) {
      slipMs = Math.max(0, Math.min(4 * HOUR, c.launchMs - plan));
      planErrMs = Math.min(0, c.launchMs - plan);
    }
  }

  function flushTails(force: boolean) {
    if (!tails.length || !last) return;
    const now = last.tMs;
    const ready = tails.filter((t) => force || now >= t.c.tMs + TAIL_MS);
    if (!ready.length) return;
    tails = tails.filter((t) => ready.indexOf(t) < 0);
    for (const t of ready) {
      events.push({ type: "run", run: buildRun(t.a, t.cand, t.c, "complete", 0) });
      if (active === t.a) active = null;
      rolling = rolling.filter((r) => r !== t.a);
    }
  }

  function checkAbort(a: Attempt, s: GpsSample, dt: number) {
    const stillFor = still && stand ? s.tMs - Math.max(stand.t0, a.cands[0].launchMs) : 0;
    const over =
      stillFor > ABORT_STILL_MS ||
      dt > ABORT_GAP_MS ||
      s.tMs - a.cands[0].launchMs > ABORT_TIME_MS ||
      a.cands.every((c) => c.dead);
    if (!over) return;
    if (a === active) closeActive();
    else {
      if (a.reported) finalize(a);
      rolling = rolling.filter((r) => r !== a);
    }
  }

  /** Laufenden Versuch beenden: fertig, nachträglich gewertet oder abgebrochen. */
  function closeActive() {
    const a = active;
    if (!a) return;
    active = null;
    if (a.final) return;
    if (!a.reported) {
      const pick = pickFinish(a) || salvage(a);
      if (pick && pick.fin) {
        a.reported = { cand: pick, c: pick.fin.c };
        const cl = classify(a, pick, pick.fin.c);
        if (!a.noTime)
          events.push({
            type: "finish",
            tMs: pick.fin.c.tMs,
            stageId: cl.stageId,
            courseId: pick.course.id,
            stageTimeMs: sinceSignal(pick, pick.fin.c.tMs),
            driveTimeMs: pick.fin.c.tMs - pick.launchMs,
            uncertaintyMs: uncertainty(a, pick.fin.c),
            provisional: false,
          });
      }
    }
    if (a.reported) {
      finalize(a);
      return;
    }
    const lead = a.cands.filter((c) => !c.dead)[0] || a.cands[0];
    const now = last as GpsSample;
    const d = buf.odo[buf.odo.length - 1] - lead.odo0;
    const followed = lead.tracker !== null && lead.tracker.s > 300 && lead.tracker.offM < d / 2;
    const official =
      lead.stage !== null && lead.stage.startRule !== "launch" && lead.officialMs !== null;
    const plan = lead.stage ? lead.stage.plannedStartMs : null;
    // Abseits der Startkoordinate losgefahren zählt ohne Ziel nur zur Planzeit.
    const due =
      startOffset(a, lead) === null ||
      (plan !== null && lead.launchMs > plan - 600000 && lead.launchMs < plan + slipMs + 2 * HOUR);
    const credible =
      d > 200 && a.topMs > 10 && (followed || (official && !lead.recceByTime && due));
    if (!credible) {
      events.push({ type: "left-start", tMs: now.tMs });
      return;
    }
    // Ende = erster langer Halt, sonst jetzt.
    const long = a.stops.filter((x) => x.t1 - x.t0 >= 60000 || x === stand)[0];
    const run = buildRun(a, lead, null, "aborted", long ? long.t0 : now.tMs);
    if (lead.stage && !lead.recceByTime) {
      noteStage(lead);
      attempted.push(lead.stage.id);
    }
    lastPassOdo.set(lead.course.id, lead.odo0);
    events.push({ type: "run", run });
  }

  /** Abstand Startplatz → Startkoordinate, wenn er größer als der 40-m-Kreis ist. */
  function startOffset(a: Attempt, c: Candidate): number | null {
    if (!a.standing) return null;
    const d = haversineM(a.start, c.course.start);
    return d > START_ZONE_M + 5 ? Math.round(d) : null;
  }

  // -- Start in einer Datenlücke --------------------------------------------

  function noteHole(pre: GpsSample | null, post: GpsSample) {
    if (active && !active.final) return;
    holes.push({ pre, post, odo, checked: false });
    if (holes.length > 30) holes.shift();
  }

  /**
   * Zieldurchfahrt, obwohl kein Start gesehen wurde: Lag er in einer Datenlücke, wird
   * der Durchgang als "aborted" mit Flag start-missing gemeldet und die WP gilt als
   * gefahren. Eine Zeit gibt es nicht. Lieber keine Meldung als eine falsche.
   */
  function updateOrphans(i: number, s: GpsSample) {
    // Immer mitlaufen lassen, sonst bliebe eine angefangene Durchfahrt hängen.
    for (const fw of finishWatch) {
      const x = fw.w.step(i);
      if (x && !active && holes.length) noteOrphan(fw.course, x);
    }
    if (holes.length && s.tMs - holes[0].post.tMs > HOLE_AGE_MS)
      holes = holes.filter((h) => s.tMs - h.post.tMs <= HOLE_AGE_MS);
    if (!orphans.length) return;
    orphans = orphans.filter((o) => odo - o.c.odo < 1200 && s.tMs - o.c.tMs < 180000);
    if (
      orphans.some((o) => haltedSince(o.c.tMs, s.tMs) >= 3000) &&
      orphans.every((o) => s.tMs - o.c.tMs >= TAIL_MS)
    )
      emitOrphan();
  }

  function noteOrphan(course: Course, x: Crossing) {
    if (x.wide || x.v < 10) return;
    // Start gesehen (rollend): kein Fall für die Lücke. Im Rundkurs kommt jede Runde
    // am Start vorbei, dort sagt das nichts.
    if (
      rolling.some(
        (a) =>
          a.cands[0].course === course &&
          !a.cands[0].dead &&
          (course.kind !== "circuit" || a.reported),
      )
    )
      return;
    // Die Lücke, deren Anfang dem Start am nächsten liegt, hat ihn verschluckt.
    let best: Orphan | null = null;
    let bestM = Infinity;
    for (const hole of holes) {
      const m = haversineM(hole.pre || hole.post, course.start);
      const o = m < bestM ? checkOrphan(course, x, hole) : null;
      if (!o) continue;
      best = o;
      bestM = m;
    }
    if (!best) return;
    orphans = orphans.filter((q) => q.course !== course);
    orphans.push(best);
  }

  function checkOrphan(course: Course, x: Crossing, h: Hole): Orphan | null {
    const d = x.odo - h.odo;
    const L = courseLength(course);
    const straight = haversineM(course.start, course.finish);
    if (d < 300 || d > (L !== null ? 1.05 * L + 100 : 4 * straight + 1500)) return null;
    // Dieser Durchgang wurde schon gemeldet (z. B. nach 4 min Stand abgebrochen).
    const prev = lastPassOdo.get(course.id);
    if (prev !== undefined && x.odo - prev < (L !== null ? 1.3 * L : 5 * straight + 3000))
      return null;

    const r = rank([course], h.post.tMs)[0];
    const plan = r.stage ? r.stage.plannedStartMs : null;
    if (plan !== null && (x.tMs < plan - EARLY_MS || x.tMs > plan + 8 * HOUR)) return null;
    const due = plan !== null && x.tMs > plan - 600000 && x.tMs < plan + slipMs + 2 * HOUR;
    if (outsideRally(x.tMs) || r.recceByTime) return null;

    // Der Start muss in die Lücke passen: von davor erreichbar, danach schon vorbei.
    if (h.pre) {
      const gapS = (h.post.tMs - h.pre.tMs) / 1000;
      if (haversineM(h.pre, course.start) > 40 * gapS + 300) return null;
    }
    if (L !== null ? d < 0.3 * L && !due : !due && !h.pre) return null;

    // Nach der Lücke muss er schon fahren und darf nicht noch lange gestanden haben –
    // sonst wäre der Start zu sehen gewesen.
    if (h.post.speedMs < 3 || longestStand(h.post.tMs, x.tMs) > 30000) return null;

    // Renntempo: Schnitt und entweder Kurvenarbeit, sehr hoher Schnitt oder Planzeit.
    const avg = d / Math.max(1, (x.tMs - h.post.tMs) / 1000);
    const best = bestAvgMs.get(course.id);
    if (avg < 15 || (best !== undefined && avg < 0.55 * best)) return null;
    if (avg < 25 && dynamics(h.post.tMs, x.tMs) < (due ? 1.8 : 2.3)) return null;

    // Der sichtbare Teil muss auf der WP liegen: Von jedem Punkt aus darf der Start
    // höchstens so weit weg sein, wie die Strecke davor lang ist.
    const pts = trail(h.odo, x.odo, 50);
    const last = buf.s[buf.s.length - 1];
    const f = toLocal(last.lat, last.lon);
    const sx = f.x(course.start.lon);
    const sy = f.y(course.start.lon, course.start.lat);
    if (L !== null)
      for (const p of pts) {
        const before = L - (x.odo - p.odo);
        if (Math.hypot(p.x - sx, p.y - sy) > Math.max(0, before) * 1.05 + 150) return null;
      }
    if (usableRef(course)) {
      const path = localPath(course.reference as NonNullable<Course["reference"]>, 60);
      const on = pts.filter((p) => distToPath(path, f.inverse(p.x, p.y)) < 40).length;
      if (on < 0.85 * pts.length) return null;
    }
    return { course, c: x, hole: h, stage: r.stage, extra: r.extra, cost: r.cost };
  }

  function longestStand(t0: number, t1: number): number {
    const n = buf.s.length;
    let since = -1;
    let max = 0;
    for (let k = lowerBound(n, (j) => buf.s[j].tMs, t0); k < n && buf.s[k].tMs <= t1; k++) {
      if (buf.s[k].speedMs > STILL_OUT_MS) since = -1;
      else if (since < 0) since = buf.s[k].tMs;
      if (since >= 0) max = Math.max(max, buf.s[k].tMs - since);
    }
    return max;
  }

  /** Mittlere Gesamtbeschleunigung in m/s²; Straßenverkehr um 1, WP über 2. */
  function dynamics(t0: number, t1: number): number {
    const n = buf.s.length;
    let p = lowerBound(n, (j) => buf.s[j].tMs, t0);
    let sum = 0;
    let cnt = 0;
    for (let k = p + 1; k < n && buf.s[k].tMs <= t1; k++) {
      const dt = (buf.s[k].tMs - buf.s[p].tMs) / 1000;
      if (dt < 0.48) continue;
      const a = buf.s[p];
      const b = buf.s[k];
      if (dt < 1.6 && a.speedMs > 3 && b.speedMs > 3) {
        const ax = (b.speedMs - a.speedMs) / dt;
        const ay = (b.speedMs * angleDiffDeg(a.headingDeg, b.headingDeg) * RAD) / dt;
        if (ay < 20) {
          sum += ax * ax + ay * ay;
          cnt++;
        }
      }
      p = k;
    }
    return cnt ? Math.sqrt(sum / cnt) : 0;
  }

  function emitOrphan() {
    const list = orphans.slice().sort((a, b) => a.cost - b.cost);
    orphans = [];
    const o = list[0];
    if (!o) return;
    // Mehrere Strecken mit demselben Ziel: WP nur zuordnen, wenn der Zeitplan entscheidet.
    const clear = list.length === 1 || list[1].cost - o.cost >= 30;
    const a = openAttempt(true, { ...newStand(o.hole.post), odo: o.hole.odo }, o.hole.odo, false);
    const c = openCandidate(
      o.course,
      clear ? o.stage : null,
      o.cost,
      false,
      o.extra,
      o.hole.post.tMs,
      null,
      o.hole.odo,
    );
    a.cands = [c];
    const run = buildRun(a, c, null, "aborted", o.c.tMs);
    const flags: RunFlag[] = ["start-missing"];
    if (o.hole.pre || holes.some((h) => h.odo > o.hole.odo && h.odo < o.c.odo))
      flags.push("gps-gap");
    if (o.extra) flags.push("extra-run");
    run.flags = flags;
    // Zielzeitpunkt für Anzeige und Mitteilung; eine Fahrzeit gibt es nicht.
    run.finishMs = o.c.tMs;
    run.finishSpeedKmh = o.c.v * 3.6;
    delete run.startOffsetM;
    if (c.stage) {
      completed.push(c.stage.id);
      noteStage(c);
    }
    lastPassOdo.set(o.course.id, o.hole.odo);
    rolling = rolling.filter((q) => q.cands[0].course !== o.course);
    holes = [];
    events.push({ type: "run", run });
  }

  /**
   * Falsche Länge in den Unterlagen: Zieltor bei 50–85 % der Länge durchfahren und
   * kurz danach gehalten, später nie wieder – dann war das das Ziel.
   */
  function salvage(a: Attempt): Candidate | null {
    for (const c of a.cands) {
      if (!c.wide || !c.wide.halted) continue;
      c.fin = { c: c.wide.c, d: c.wide.d, certain: true };
      return c;
    }
    // Rundkurs, dessen Rundenzahl nicht aufging: Am Ziel gehalten und danach weggefahren,
    // ohne noch einmal durchs Ziel zu kommen (ein Ausfall bliebe dort stehen).
    for (const c of a.cands) {
      const p = c.passes[c.passes.length - 1];
      if (c.course.kind !== "circuit" || courseLength(c.course) !== null || !p || !p.halted)
        continue;
      if (odo - c.odo0 - p.d < 1200 || p.d < MIN_FINISH_M) continue;
      c.fin = { c: p.c, d: p.d, certain: true };
      return c;
    }
    for (const c of a.cands) {
      const p = c.passes[c.passes.length - 1];
      const len = courseLength(c.course);
      if (!p || len === null || c.course.kind === "circuit" || !p.halted) continue;
      if (p.d < 0.5 * len || (c.tracker && c.tracker.offM < 150)) continue;
      c.fin = { c: p.c, d: p.d, certain: true };
      return c;
    }
    return null;
  }

  // -- Ergebnis -------------------------------------------------------------

  /**
   * Rennen oder Besichtigung? Besichtigung ist
   *  1. jeder rollende Start,
   *  2. mehr als 3 h vor bzw. 8 h nach jeder Planzeit dieser Strecke,
   *  3. mehr als 45 min zu früh und dabei unter 60 km/h Schnitt oder langsamer
   *     als 55 % des besten Rennschnitts auf dieser Strecke,
   *  4. ohne Startraster UND mit einem weiteren Indiz: > 45 min zu früh, unter 55 %
   *     des Rennschnitts, außerhalb der Veranstaltungstage oder (ganz ohne Planzeit)
   *     unter 55 km/h Schnitt.
   * Eine langsame Fahrt zur richtigen Zeit auf dem Raster (rote Flagge) bleibt Rennen.
   */
  function classify(
    a: Attempt,
    c: Candidate,
    x: Crossing,
  ): { kind: RunKind; stageId: string | null } {
    const recce = { kind: "recce" as RunKind, stageId: null };
    if (!a.standing || c.recceByTime) return recce;
    const rule = c.stage ? c.stage.startRule : ruleFor(c.course);
    const offGrid = rule !== "launch" && c.officialMs === null && timeEverValid;
    const avg = (x.odo - c.odo0) / Math.max(1, (x.tMs - c.launchMs) / 1000);
    const best = bestAvgMs.get(c.course.id);
    const slow = best !== undefined && avg < 0.55 * best;
    const plan = c.stage ? c.stage.plannedStartMs : null;
    const early = plan !== null && c.launchMs < plan - 45 * 60000;
    const hint = early || slow || outsideRally(c.launchMs) || (plan === null && avg < 55 / 3.6);
    if ((offGrid && hint) || (early && (slow || avg < 60 / 3.6))) return recce;
    return { kind: "race", stageId: c.stage ? c.stage.id : null };
  }

  function outsideRally(t: number): boolean {
    const a = Date.parse(rally.dateStart + "T00:00:00Z");
    const b = Date.parse(rally.dateEnd + "T00:00:00Z");
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return t < a - 12 * HOUR || t > b + 36 * HOUR;
  }

  function uncertainty(a: Attempt, x: Crossing): number {
    // hAcc ist der 2D-Radius; längs der Fahrt wirkt davon 1/√2.
    const pos = ((x.hAccM || 0) * 0.71 * 1000) / Math.max(1, x.v);
    // Losrollen in einer Lücke geschätzt: Die halbe Breite des möglichen Fensters zählt mit.
    const start = a.startInGap ? Math.max(300, a.startErrMs) : 0;
    return Math.round(Math.hypot(pos, 20, x.gapErrMs, start));
  }

  function buildRun(
    a: Attempt,
    c: Candidate,
    x: Crossing | null,
    status: RunStatus,
    endMs: number,
  ): StageRun {
    const n = buf.s.length;
    const at = (j: number) => buf.s[j].tMs;
    const tEnd = x ? x.tMs : endMs;
    const i0 = lowerBound(n, at, c.launchMs - PRE_MS);
    const i1 = lowerBound(n, at, tEnd + TAIL_MS + 1);
    const iEnd = Math.max(0, lowerBound(n, at, tEnd) - 1);
    const iLaunch = lowerBound(n, at, c.launchMs);
    const distanceM = Math.max(0, (x ? x.odo : buf.odo[iEnd]) - c.odo0);

    // Spitze als Median aus drei Punkten gegen einzelne Ausreißer.
    let top = 0;
    for (let k = iLaunch; k <= iEnd; k++) {
      const p = buf.s[Math.max(iLaunch, k - 1)].speedMs;
      const q = buf.s[k].speedMs;
      const r = buf.s[Math.min(iEnd, k + 1)].speedMs;
      top = Math.max(top, Math.max(Math.min(p, q), Math.min(Math.max(p, q), r)));
    }

    const flags: RunFlag[] = [];
    const cl = x
      ? classify(a, c, x)
      : {
          kind: (c.recceByTime ? "recce" : "race") as RunKind,
          stageId: c.stage && !c.recceByTime ? c.stage.id : null,
        };
    if (a.startInGap || a.gaps.some((g) => g.t1 > c.launchMs && g.t0 < tEnd)) flags.push("gps-gap");
    if (x && x.inGap) flags.push("finish-in-gap");
    if (a.startHAccM > 5 || a.startPoor || (x && (x.hAccM > 5 || x.poorFix)))
      flags.push("low-accuracy");
    if (!a.standing) flags.push("rolling-start");
    else if (c.officialMs === null) flags.push("no-official-start");
    else if (c.launchMs < c.officialMs - 50 && !a.startInGap) flags.push("jump-start");
    if (a.stops.some((st) => st.t0 > c.launchMs && st.t0 < tEnd)) flags.push("stopped-on-stage");
    const len = courseLength(c.course);
    if (x && !c.slackM && len !== null && Math.abs(distanceM - len) > Math.max(100, 0.04 * len))
      flags.push("length-mismatch");

    if (x && c.course.kind === "circuit" && len === null && !(c.fin && c.fin.lapsOk))
      flags.push("length-unknown");
    const offM = startOffset(a, c);
    if (offM !== null) flags.push("start-offset");
    if (x && x.wide) flags.push("finish-offset");
    if (c.extra && cl.kind === "race") flags.push("extra-run");

    // Ohne bestimmbaren Start keine Zeit, der Durchgang bleibt aber belegt.
    const timed = a.noTime ? null : x;
    if (x && a.noTime) {
      status = "aborted";
      const k = flags.indexOf("no-official-start");
      if (k >= 0) flags.splice(k, 1);
      flags.unshift("start-missing");
    }
    const driveTimeMs = timed ? timed.tMs - c.launchMs : null;
    const zero = c.officialMs === null ? c.launchMs : c.officialMs;
    const splits: SplitTime[] = [];
    c.splits.forEach((q, index) => {
      if (q && q.tMs < tEnd && (!splits.length || q.tMs > splits[splits.length - 1].tMs))
        splits.push({ index, tMs: q.tMs, elapsedMs: q.tMs - zero });
    });
    return {
      id: cfg.newId ? cfg.newId() : `run-${c.course.id}-${Math.round(c.launchMs)}`,
      rallyId: rally.id,
      stageId: cl.stageId,
      courseId: c.course.id,
      status,
      kind: cl.kind,
      launchMs: c.launchMs,
      officialStartMs: a.noTime ? null : signalMs(c),
      finishMs: x ? x.tMs : null,
      driveTimeMs,
      stageTimeMs: timed ? sinceSignal(c, timed.tMs) : null,
      uncertaintyMs: timed ? uncertainty(a, timed) : 0,
      splits: a.noTime ? [] : splits,
      distanceM,
      topSpeedKmh: top * 3.6,
      avgSpeedKmh: (distanceM / Math.max(1, (tEnd - c.launchMs) / 1000)) * 3.6,
      finishSpeedKmh: x ? x.v * 3.6 : null,
      flags,
      ...(offM !== null ? { startOffsetM: offM } : {}),
      ...(x && x.wide ? { finishOffsetM: Math.round(x.lateralM) } : {}),
      source: cfg.source || "dragy",
      samples: buf.s.slice(i0, i1),
    };
  }

  // -- Abschluss, Zustand ---------------------------------------------------

  function finishAll() {
    if (last) {
      const all = active ? [active].concat(rolling) : rolling;
      for (const a of all) {
        for (const c of a.cands) {
          const x = c.dead ? null : c.finish.force();
          if (x) onFinishGate(c, x);
        }
        decide(a, last);
      }
      closeActive();
      if (!active && !tails.length) emitOrphanAtEnd();
      for (const r of rolling) if (r.reported) finalize(r);
      flushTails(true);
    }
    active = null;
    rolling = [];
  }

  /** Aufzeichnung endet vor dem Halt: nur melden, wenn das Tempo eindeutig ist. */
  function emitOrphanAtEnd() {
    orphans = orphans.filter(
      (o) => (o.c.odo - o.hole.odo) / ((o.c.tMs - o.hole.post.tMs) / 1000) >= 20,
    );
    emitOrphan();
  }

  function flush(): EngineEvent[] {
    events = [];
    finishAll();
    return events;
  }

  function snapshot(): EngineSnapshot {
    const a = active;
    const lead = a ? (a.reported ? a.reported.cand : a.cands[0]) : null;
    const phase: EnginePhase = a
      ? a.reported
        ? "finishing"
        : "on-stage"
      : atStart
        ? "at-start"
        : "roaming";
    return {
      phase,
      stageId: lead
        ? lead.stage && !lead.recceByTime
          ? lead.stage.id
          : null
        : atStart
          ? atStart.stageId
          : null,
      courseId: lead ? lead.course.id : atStart ? atStart.courseId : null,
      launchMs: lead ? lead.launchMs : null,
      officialStartMs: lead ? signalMs(lead) : null,
      distanceM: lead ? Math.max(0, (a && a.reported ? a.reported.c.odo : odo) - lead.odo0) : 0,
      lastSample: last,
      completedStageIds: completed.slice(),
    };
  }

  return { push, flush, snapshot };
}

// ---------------------------------------------------------------------------
// Hilfen ohne Zustand
// ---------------------------------------------------------------------------

function orderStages(stages: RallyStage[]): RallyStage[] {
  if (stages.some((s) => s.plannedStartMs === null)) return stages.slice();
  return stages.slice().sort((a, b) => (a.plannedStartMs as number) - (b.plannedStartMs as number));
}

function usableRef(c: Course): boolean {
  return c.reference !== null && c.reference.lat.length >= 2;
}

function courseLength(c: Course): number | null {
  if (c.lengthM !== null && c.lengthM > 0) return c.lengthM;
  if (c.reference && usableRef(c)) return c.reference.distM[c.reference.distM.length - 1];
  return null;
}

/** Kennzahl eines Punktes: Millisekunde und Ort, für den Vergleich mit schon Gesehenem. */
function fingerprint(s: GpsSample): number {
  const lat = Math.abs(Math.round(s.lat * 1e7)) % 1000003;
  const lon = Math.abs(Math.round(s.lon * 1e7)) % 997;
  return (((Math.round(s.tMs) % 1000) * 1000003 + lat) * 997 + lon) % 9007199254740881;
}

/** Abstand eines Punktes zur Referenzlinie in m. */
function distToPath(p: LocalPath, q: LatLon): number {
  const x = p.frame.x(q.lon);
  const y = p.frame.y(q.lon, q.lat);
  let best = Infinity;
  for (let i = 0; i + 1 < p.x.length; i++) {
    const dx = p.x[i + 1] - p.x[i];
    const dy = p.y[i + 1] - p.y[i];
    const u = ((x - p.x[i]) * dx + (y - p.y[i]) * dy) / (dx * dx + dy * dy || 1e-9);
    const k = u < 0 ? 0 : u > 1 ? 1 : u;
    best = Math.min(best, Math.hypot(x - p.x[i] - k * dx, y - p.y[i] - k * dy));
  }
  return best;
}

/** Fortschritt des Zieltors auf der Referenz: letzte Vorbeifahrt nah am Torpunkt. */
function finishProgress(p: LocalPath, g: Gate): number {
  const x = p.frame.x(g.lon);
  const y = p.frame.y(g.lon, g.lat);
  const lim = g.halfWidthM + 15;
  let best = Infinity;
  let at = p.lengthM;
  for (let i = p.x.length - 1; i >= 0; i--) {
    const d = Math.hypot(p.x[i] - x, p.y[i] - y);
    if (d < best) {
      best = d;
      if (d <= lim) at = p.s[i];
    } else if (best <= lim && d > best + 40) break;
  }
  return Math.min(p.lengthM, Math.max(0, at));
}

/**
 * Losrollen, bezogen auf das Startraster: Wer schon vor dem erlaubten Fenster
 * ein Stück rollt, aber auf die Minute losfährt, ist auf die Minute gestartet.
 */
function startOf(l: Launch, rule: StartRule): number {
  return gridFor(l.tMs, rule) === null && gridFor(l.hardMs, rule) !== null ? l.hardMs : l.tMs;
}

/**
 * Startzeiten eines Losfahrens. Lag es in einer Lücke, ist nur ein Zeitfenster
 * bekannt: Der gefahrene Weg ist mindestens die Luftlinie, auf einem Rundkurs evtl.
 * viel mehr. Fällt genau ein Startraster hinein, gilt dieses.
 */
function startTimes(
  l: Launch,
  rule: StartRule,
  kind: Course["kind"],
): { launchMs: number; officialMs: number | null; errMs: number } {
  const launchMs = startOf(l, rule);
  if (!l.gap) return { launchMs, officialMs: gridFor(launchMs, rule), errMs: 0 };
  const { fromMs, earliestMs, latestMs } = l.gap;
  const from = kind === "circuit" ? fromMs : earliestMs;
  const errMs = Math.max(0, latestMs - from) / 2;
  if (rule === "launch") return { launchMs, officialMs: launchMs, errMs };
  const step = rule === "halfMinute" ? 30000 : 60000;
  const lo = Math.ceil((from - GRID_LATE_MS) / step) * step;
  const hi = latestMs + GRID_EARLY_MS;
  // Kleine Unsicherheit: normal zuordnen. Sonst muss das Raster eindeutig sein.
  if (errMs < 2000) return { launchMs, officialMs: gridFor(launchMs, rule), errMs };
  if (lo > hi || lo + step <= hi) return { launchMs, officialMs: null, errMs };
  const near = launchMs >= lo - GRID_EARLY_MS && launchMs <= lo + GRID_LATE_MS;
  return { launchMs: near ? launchMs : Math.max(from, lo), officialMs: lo, errMs };
}

/**
 * Welcher Stillstand gehört zum Start? Normal der letzte. Ausnahme Abwürgen:
 * wurde kurz vorher schon auf dem Raster losgefahren und passt das neue
 * Losfahren auf keine andere volle Minute, dann zählt das erste Losfahren.
 */
function chooseLaunchStand(zone: Stand[], st: Stand, rule: StartRule, kind: Course["kind"]): Stand {
  // In einer langen Lücke losgefahren: Das neue Losfahren kann überall darin liegen,
  // daraus lässt sich kein Abwürgen des vorigen ableiten.
  const own = startTimes(st.launch as Launch, rule, kind);
  if (own.errMs >= 2000) return st;
  const tn = startOf(st.launch as Launch, rule);
  const gn = gridFor(tn, rule);
  let pick = st;
  for (let k = zone.length - 1; k >= 0; k--) {
    const z = zone[k];
    if (z === st || !z.launch) continue;
    const l = z.launch;
    if (rule === "launch") {
      if (tn - l.tMs < 15000 && l.accel > 2.5) pick = z;
      continue;
    }
    const tk = startOf(l, rule);
    const gk = gridFor(tk, rule);
    if (gk === null) continue;
    if (gn !== null) {
      if (gk !== gn) break;
      if (tk >= gk) pick = z;
      continue;
    }
    const halt = st.t1 - st.t0;
    const since = tn - tk;
    if ((since < 45000 && (halt < 20000 || l.accel > 2)) || (since < 120000 && l.accel > 3))
      pick = z;
  }
  return pick;
}

/**
 * Losgefahren in einer Lücke. Schätzung: gleichmäßig beschleunigt, bei längerem Weg
 * danach mit dem Tempo hinter der Lücke weiter. Dazu das Fenster, in dem das
 * Losrollen überhaupt liegen kann (Vollgas bis 40 m/s … 12 m/s Schnitt mit Umwegen).
 */
function gapLaunch(
  st: Stand,
  fromMs: number,
  first: GpsSample,
  rise: number,
  lagMs: number,
): Launch {
  const d = haversineM(st, first);
  const v = Math.max(1, first.speedMs);
  let back = d / v + Math.min(d / v, v / 8);
  // Kurz nach dem Losrollen ist das Tempo aussagekräftiger als der Weg (Drift ~1 m).
  if (first.speedMs < 8 && rise > 1) back = first.speedMs / rise + lagMs / 1000;
  const fastest = d < 114 ? Math.sqrt((2 * d) / 7) : d / 40 + 2.9;
  const slowest = (1.5 * d) / 12 + 6;
  const clamp = (ms: number) => Math.min(first.tMs, Math.max(fromMs, ms));
  const tMs = clamp(first.tMs - back * 1000);
  return {
    tMs,
    hardMs: tMs,
    accel: first.speedMs / Math.max(0.2, (first.tMs - tMs) / 1000),
    inGap: true,
    gap: {
      fromMs,
      earliestMs: Math.min(tMs, clamp(first.tMs - slowest * 1000)),
      latestMs: Math.max(tMs, clamp(first.tMs - fastest * 1000)),
      toMs: first.tMs,
    },
  };
}

/**
 * Losrollen auf v = 0 zurückrechnen: Gerade durch die ersten Punkte über dem
 * Rauschen, begrenzt auf den Bereich zwischen Stillstand und klarer Bewegung.
 */
function estimateLaunch(buf: Buffer, st: Stand, gapMs: number, lagMs: number): Launch {
  const { s } = buf;
  const n = s.length;
  const i0 = Math.max(
    0,
    lowerBound(n, (j) => s[j].tMs, st.t1 - 1000),
  );
  // Erster klar bewegter Punkt.
  let hi = i0;
  let peak = i0;
  while (hi < n && s[hi].speedMs < 2.2) {
    if (s[hi].speedMs > s[peak].speedMs) peak = hi;
    hi++;
  }
  if (hi >= n) hi = peak;
  let lo = hi;
  while (
    lo > 0 &&
    s[lo - 1].tMs >= st.t0 &&
    s[lo - 1].speedMs >= 0.8 &&
    s[lo].tMs - s[lo - 1].tMs <= gapMs
  )
    lo--;
  const first = s[lo];
  if (lo > 0 && first.tMs - s[lo - 1].tMs > gapMs) {
    const j = Math.min(
      n - 1,
      lowerBound(n, (k) => s[k].tMs, first.tMs + 500),
    );
    const rise = (s[j].speedMs - first.speedMs) / ((s[j].tMs - first.tMs) / 1000 || 1);
    return gapLaunch(st, s[lo - 1].tMs, first, rise, lagMs);
  }
  // Nur der ansteigende Teil: beim Vorrücken oder Abwürgen ist bei 2–3 m/s Schluss.
  let top = 0;
  for (let k = lo; k < n && s[k].tMs - first.tMs < 2500; k++) {
    if (s[k].speedMs < top * 0.6) break;
    top = Math.max(top, s[k].speedMs);
  }
  const vFit = Math.min(4.5, 0.8 * top);
  let m = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let k = lo; k < n; k++) {
    const x = (s[k].tMs - first.tMs) / 1000;
    if (m >= 2 && (s[k].speedMs > vFit || x > 1.5)) break;
    if (k > lo && (s[k].tMs - s[k - 1].tMs > gapMs || s[k].speedMs < 0.5)) break;
    m++;
    sx += x;
    sy += s[k].speedMs;
    sxx += x * x;
    sxy += x * s[k].speedMs;
  }
  const den = m * sxx - sx * sx;
  const slope = den > 0 ? (m * sxy - sx * sy) / den : 0;
  if (slope < 0.15) {
    const only = Math.max(st.t0, first.tMs);
    return { tMs: only, hardMs: only, accel: Math.max(0, slope), inGap: false };
  }
  const t0 = first.tMs + (-(sy - slope * sx) / m / slope) * 1000 - lagMs;
  const lower = Math.max(st.t0, first.tMs - 2500);
  const hardMs = Math.round(Math.min(first.tMs, Math.max(lower, t0)));
  const soft = softRoll(s, st, hardMs, lagMs);
  return { tMs: soft === null ? hardMs : soft, hardMs, accel: slope, inGap: false };
}

/**
 * Langsames Anrollen vor dem eigentlichen Losfahren (bis 4 s): Das Tempo steigt
 * schon unterhalb der Stillstandsschwelle stetig aus dem Rauschen heraus.
 */
function softRoll(s: GpsSample[], st: Stand, hardMs: number, lagMs: number): number | null {
  const at = (j: number) => s[j].tMs;
  const iH = lowerBound(s.length, at, hardMs);
  const iB = lowerBound(s.length, at, Math.max(st.t0, hardMs - 14000));
  const iE = lowerBound(s.length, at, hardMs - 4000);
  if (iE - iB < 10) return null;
  let mean = 0;
  for (let k = iB; k < iE; k++) mean += s[k].speedMs;
  mean /= iE - iB;
  let sd = 0;
  for (let k = iB; k < iE; k++) sd += (s[k].speedMs - mean) ** 2;
  const limit = mean + Math.max(0.06, 1.5 * Math.sqrt(sd / (iE - iB)));
  // Rückwärts, solange das Mittel über 0,3 s klar über dem Standrauschen liegt.
  let k0 = iH;
  for (let k = iH - 1; k >= iE; k--) {
    let sum = 0;
    let cnt = 0;
    for (let j = k; j < iH && s[j].tMs - s[k].tMs <= 300; j++) {
      sum += s[j].speedMs;
      cnt++;
    }
    if (sum / cnt < limit) break;
    k0 = k;
  }
  if (iH - k0 < 5 || s[iH].tMs - s[k0].tMs < 300) return null;
  let m = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  let dist = 0;
  for (let k = k0; k < iH; k++) {
    const x = (s[k].tMs - s[k0].tMs) / 1000;
    m++;
    sx += x;
    sy += s[k].speedMs;
    sxx += x * x;
    sxy += x * s[k].speedMs;
    dist += (s[k].speedMs * (s[k + 1 < s.length ? k + 1 : k].tMs - s[k].tMs)) / 1000;
  }
  const slope = (m * sxy - sx * sy) / (m * sxx - sx * sx);
  if (dist < 0.3 || !(slope > 0.05)) return null;
  // Beim sanften Kommenlassen dauert der Kraftaufbau etwa doppelt so lang.
  const t0 = s[k0].tMs - ((sy - slope * sx) / m / slope) * 1000 - 2 * lagMs;
  return Math.round(Math.min(hardMs, Math.max(t0, s[k0].tMs - 1000, st.t0)));
}

/** Fahrtrichtung am Punkt i; bei Schritttempo aus der Bewegung statt aus dem Kurs. */
function travelDir(buf: Buffer, i: number): number | null {
  const s = buf.s[i];
  if (s.speedMs > 1.5 && Number.isFinite(s.headingDeg)) return s.headingDeg;
  const f = toLocal(s.lat, s.lon);
  for (let k = i - 1; k >= 0 && s.tMs - buf.s[k].tMs < 15000; k--) {
    const dx = -f.x(buf.s[k].lon);
    const dy = -f.y(buf.s[k].lon, buf.s[k].lat);
    if (dx * dx + dy * dy > 9) return vecHeadingDeg(dx, dy);
  }
  return null;
}

/**
 * Beobachtet ein Tor. Ohne bekannte Richtung steht die Linie senkrecht zur
 * Fahrtrichtung am nächsten Punkt, sonst fest quer zur Torrichtung.
 */
function createGateWatcher(
  gate: Gate,
  buf: Buffer,
  typDt: () => number,
  noseM: number,
  maxLateralM = 0,
): GateWatcher {
  const reachM = Math.max(gate.halfWidthM, maxLateralM);
  const f = toLocal(gate.lat, gate.lon);
  const gx = (i: number) => f.x(buf.s[i].lon);
  const gy = (i: number) => f.y(buf.s[i].lon, buf.s[i].lat);
  let sleepUntil = -Infinity;
  let blockUntil = -Infinity;
  let pending: { tMs: number; dir: number } | null = null;

  const accept = (c: Crossing | null): Crossing | null => {
    pending = null;
    if (!c || c.lateralM > reachM) return null;
    c.wide = c.lateralM > gate.halfWidthM;
    // Nach einer versetzten Durchfahrt kann die richtige noch kommen.
    if (!c.wide) blockUntil = c.tMs + 3000;
    return c;
  };

  function step(i: number): Crossing | null {
    if (i < 1) return null;
    const p = buf.s[i - 1];
    const q = buf.s[i];
    const dt = q.tMs - p.tMs;
    const gapMs = Math.max(500, 2.6 * typDt());
    if (pending) {
      if (dt > gapMs) return accept(refine(buf, i - 1, pending, gate, f, noseM, gapMs));
      if (q.tMs - pending.tMs >= REFINE_AFTER_MS)
        return accept(refine(buf, i, pending, gate, f, noseM, gapMs));
      return null;
    }
    const wide = dt > Math.max(1000, gapMs);
    if (!wide && q.tMs < sleepUntil) return null;
    const x1 = gx(i);
    const y1 = gy(i);
    const r1 = Math.hypot(x1, y1);
    if (wide) {
      sleepUntil = -Infinity;
      return q.tMs < blockUntil ? null : accept(gapCrossing(i));
    }
    if (r1 > 400) {
      // Weit weg: bis zur frühestmöglichen Ankunft (mit 90 m/s) nicht mehr rechnen.
      sleepUntil = q.tMs + ((r1 - 300) / 90) * 1000;
      return null;
    }
    if (r1 > gate.halfWidthM + 120 || q.tMs < blockUntil || q.speedMs < 0.5) return null;
    const d1 = travelDir(buf, i);
    const d0 = travelDir(buf, i - 1);
    if (d1 === null || d0 === null) return null;
    const x0 = gx(i - 1);
    const y0 = gy(i - 1);
    let dir: number;
    let a0: number;
    let a1: number;
    if (gate.headingDeg !== null) {
      if (angleDiffDeg(d1, gate.headingDeg) > 80) return null;
      dir = gate.headingDeg;
      a0 = along(x0, y0, dir);
      a1 = along(x1, y1, dir);
    } else {
      a0 = along(x0, y0, d0);
      a1 = along(x1, y1, d1);
      dir = vecHeadingDeg(
        Math.sin(d0 * RAD) + Math.sin(d1 * RAD),
        Math.cos(d0 * RAD) + Math.cos(d1 * RAD),
      );
    }
    if (!(a0 < 0 && a1 >= 0)) return null;
    const cr = Math.abs(x1 * Math.cos(dir * RAD) - y1 * Math.sin(dir * RAD));
    if (cr > reachM + 5) return null;
    pending = { tMs: p.tMs + (dt * -a0) / (a1 - a0), dir };
    // Bei niedriger Datenrate ist schon jetzt genug Nachlauf da.
    if (q.tMs - pending.tMs >= REFINE_AFTER_MS)
      return accept(refine(buf, i, pending, gate, f, noseM, gapMs));
    return null;
  }

  /** Tor lag in einer Datenlücke > 1 s: Weg und Tempo an beiden Rändern verbinden. */
  function gapCrossing(i: number): Crossing | null {
    const p = buf.s[i - 1];
    const q = buf.s[i];
    const T = (q.tMs - p.tMs) / 1000;
    if (T > 60) return null;
    const x0 = gx(i - 1);
    const y0 = gy(i - 1);
    const x1 = gx(i);
    const y1 = gy(i);
    const cx = x1 - x0;
    const cy = y1 - y0;
    const chord = Math.hypot(cx, cy);
    if (chord < 10) return null;
    const chordDir = vecHeadingDeg(cx, cy);
    const r0 = Math.hypot(x0, y0);
    const r1 = Math.hypot(x1, y1);
    const driven = buf.odo[i] - buf.odo[i - 1];
    if (r0 + r1 > Math.max(chord, Math.min(driven, 1.6 * chord)) * 1.1 + 10) return null;
    const lateral = Math.abs(x0 * cy - y0 * cx) / chord;
    if (lateral > Math.max(gate.halfWidthM, 0.3 * chord)) return null;
    const d0 = p.speedMs > 1.5 ? p.headingDeg : chordDir;
    if (gate.headingDeg !== null) {
      if (angleDiffDeg(chordDir, gate.headingDeg) > 90) return null;
      if (along(x0, y0, gate.headingDeg) >= 0 || along(x1, y1, gate.headingDeg) < 0) return null;
    } else {
      const d1 = q.speedMs > 1.5 ? q.headingDeg : chordDir;
      if (along(x0, y0, d0) >= 0 || along(x1, y1, d1) < 0) return null;
      if (along(x0, y0, chordDir) >= 0 || along(x1, y1, chordDir) < 0) return null;
    }
    const D = r0 + r1;
    const target = r0;
    const v0 = p.speedMs;
    const v1 = q.speedMs;
    const pos = (u: number) => {
      // Kubisch: Weg und Tempo stimmen an beiden Rändern.
      const u2 = u * u;
      const u3 = u2 * u;
      return (u3 - 2 * u2 + u) * T * v0 + (3 * u2 - 2 * u3) * D + (u3 - u2) * T * v1;
    };
    let lo = 0;
    let hi = 1;
    // Erste Überschreitung suchen, dann einschachteln.
    for (let k = 1; k <= 40; k++) {
      if (pos(k / 40) >= target) {
        hi = k / 40;
        lo = (k - 1) / 40;
        break;
      }
    }
    for (let k = 0; k < 20; k++) {
      const mid = (lo + hi) / 2;
      if (pos(mid) < target) lo = mid;
      else hi = mid;
    }
    const t = p.tMs + hi * T * 1000;
    const v = Math.max(1, (pos(Math.min(1, hi + 0.01)) - pos(Math.max(0, hi - 0.01))) / (0.02 * T));
    return {
      tMs: Math.round(t - (noseM / v) * 1000),
      v,
      lateralM: Math.min(lateral, gate.halfWidthM),
      dirDeg: chordDir,
      hAccM: Math.max(p.hAccM, q.hAccM),
      poorFix: p.fixType < 3 || q.fixType < 3,
      inGap: true,
      gapErrMs: Math.min(80 * T, 0.5 * (t - p.tMs), Infinity) + 50,
      odo: buf.odo[i - 1] + driven * Math.min(1, target / D),
      wide: false,
    };
  }

  function force(): Crossing | null {
    if (!pending) return null;
    return accept(
      refine(buf, buf.s.length - 1, pending, gate, f, noseM, Math.max(500, 2.6 * typDt())),
    );
  }

  function reset() {
    pending = null;
    sleepUntil = blockUntil = -Infinity;
  }

  return { step, force, reset };
}

/** Komponente in Richtung dir (Grad). */
function along(x: number, y: number, dir: number): number {
  return x * Math.sin(dir * RAD) + y * Math.cos(dir * RAD);
}

/**
 * Durchfahrtszeit aus allen Punkten rund um die Linie: Das Tempo-Integral gibt
 * die Form vor, die Positionen nur den mittleren Versatz. Das unterdrückt das
 * Rauschen einzelner Positionen deutlich besser als eine Zwei-Punkt-Interpolation.
 */
function refine(
  buf: Buffer,
  iEnd: number,
  pend: { tMs: number; dir: number },
  gate: Gate,
  f: ReturnType<typeof toLocal>,
  noseM: number,
  gapMs: number,
): Crossing {
  const { s } = buf;
  let k0 = iEnd;
  while (
    k0 > 0 &&
    (s[k0].tMs > pend.tMs || s[k0 - 1].tMs >= pend.tMs - REFINE_BEFORE_MS) &&
    (s[k0].tMs - s[k0 - 1].tMs <= gapMs || s[k0].tMs > pend.tMs)
  )
    k0--;
  const n = iEnd - k0 + 1;
  const v: number[] = [];
  const S: number[] = [];
  let sum = 0;
  let wsum = 0;
  for (let j = 0; j < n; j++) {
    const q = s[k0 + j];
    const cos =
      q.speedMs > 1.5 && Number.isFinite(q.headingDeg)
        ? Math.cos((q.headingDeg - pend.dir) * RAD)
        : 1;
    v.push(q.speedMs * cos);
    S.push(j ? S[j - 1] + ((v[j - 1] + v[j]) / 2) * ((q.tMs - s[k0 + j - 1].tMs) / 1000) : 0);
    const a = along(f.x(q.lon), f.y(q.lon, q.lat), pend.dir);
    const w = 1 / Math.max(0.5, q.hAccM || 0.5) ** 2;
    sum += w * (a - S[j]);
    wsum += w;
  }
  const b = sum / wsum;
  // Nullstelle von S + b, im Abschnitt mit linearem Tempo.
  let j = 0;
  while (j < n - 2 && S[j + 1] + b < 0) j++;
  let t: number;
  let vt: number;
  if (n < 2) {
    t = pend.tMs;
    vt = Math.max(0.5, v[0]);
  } else {
    const h = (s[k0 + j + 1].tMs - s[k0 + j].tMs) / 1000;
    const acc = (v[j + 1] - v[j]) / h;
    const need = -(S[j] + b);
    let tau = need / Math.max(0.5, (v[j] + v[j + 1]) / 2);
    for (let r = 0; r < 4; r++) {
      const vv = v[j] + acc * tau;
      if (vv < 0.3) break;
      tau -= (v[j] * tau + (acc * tau * tau) / 2 - need) / vv;
    }
    if (!Number.isFinite(tau) || tau < -1 || tau > h + 1) tau = (pend.tMs - s[k0 + j].tMs) / 1000;
    t = s[k0 + j].tMs + tau * 1000;
    vt = Math.max(0.5, v[j] + acc * Math.max(0, Math.min(h, tau)));
  }
  const i1 = Math.min(
    k0 + n - 1,
    Math.max(
      1,
      lowerBound(iEnd + 1, (m) => s[m].tMs, t, k0),
    ),
  );
  const i0 = Math.max(0, i1 - 1);
  const P = s[i0];
  const Q = s[i1];
  const span = Q.tMs - P.tMs || 1;
  const u = Math.max(0, Math.min(1, (t - P.tMs) / span));
  const x = f.x(P.lon + (Q.lon - P.lon) * u);
  const y = f.y(0, P.lat + (Q.lat - P.lat) * u);
  const inGap = span > gapMs;
  return {
    tMs: Math.round(t - (noseM / vt) * 1000),
    v: vt,
    lateralM: Math.abs(x * Math.cos(pend.dir * RAD) - y * Math.sin(pend.dir * RAD)),
    dirDeg: pend.dir,
    hAccM: Math.max(P.hAccM, Q.hAccM),
    poorFix: P.fixType < 3 || Q.fixType < 3,
    inGap,
    gapErrMs: inGap ? 0.05 * span : 0,
    odo: buf.odo[i0] + (buf.odo[i1] - buf.odo[i0]) * u,
    wide: false,
  };
}

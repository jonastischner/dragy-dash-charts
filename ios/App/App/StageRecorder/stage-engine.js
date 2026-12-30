// Automatisch erzeugt aus src/lib/stages/bridge.ts – nicht von Hand ändern.
// Neu bauen: node scripts/build-stage-engine.mjs
(() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  function __accessProp(key) {
    return this[key];
  }
  var __toCommonJS = (from) => {
    var entry = (__moduleCache || (__moduleCache = new WeakMap)).get(from), desc;
    if (entry)
      return entry;
    entry = __defProp({}, "__esModule", { value: true });
    if (from && typeof from === "object" || typeof from === "function") {
      for (var key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(entry, key))
          __defProp(entry, key, {
            get: __accessProp.bind(from, key),
            enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable
          });
    }
    __moduleCache.set(from, entry);
    return entry;
  };
  var __moduleCache;

  // src/lib/stages/bridge.ts
  var exports_bridge = {};

  // src/lib/stages/geo.ts
  var RAD = Math.PI / 180;
  var EARTH_M = 6371008.8;
  var WGS_A = 6378137;
  var WGS_E2 = 0.00669437999014;
  function haversineM(a, b) {
    const dLat = (b.lat - a.lat) * RAD;
    const dLon = (b.lon - a.lon) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function toLocal(originLat, originLon) {
    const sin = Math.sin(originLat * RAD);
    const w = Math.sqrt(1 - WGS_E2 * sin * sin);
    const kx = WGS_A / w * Math.cos(originLat * RAD) * RAD;
    const ky = WGS_A * (1 - WGS_E2) / (w * w * w) * RAD;
    return {
      kx,
      ky,
      x: (lon) => (lon - originLon) * kx,
      y: (_lon, lat) => (lat - originLat) * ky,
      inverse: (x, y) => ({ lat: originLat + y / ky, lon: originLon + x / kx })
    };
  }
  function angleDiffDeg(a, b) {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }
  function vecHeadingDeg(dx, dy) {
    const h = Math.atan2(dx, dy) / RAD;
    return h < 0 ? h + 360 : h;
  }
  function bearingDeg(a, b) {
    const f = toLocal((a.lat + b.lat) / 2, a.lon);
    return vecHeadingDeg((b.lon - a.lon) * f.kx, (b.lat - a.lat) * f.ky);
  }
  function median(values) {
    if (!values.length)
      return NaN;
    const v = values.slice().sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }
  function lowerBound(n, at, x, from = 0) {
    let lo = from;
    let hi = n;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (at(mid) < x)
        lo = mid + 1;
      else
        hi = mid;
    }
    return lo;
  }
  function localPath(ref, extendM = 0) {
    const n = ref.lat.length;
    const frame = toLocal(ref.lat[n >> 1], ref.lon[n >> 1]);
    const x = [];
    const y = [];
    const s = [];
    for (let i = 0;i < n; i++) {
      x.push(frame.x(ref.lon[i]));
      y.push(frame.y(ref.lon[i], ref.lat[i]));
      s.push(ref.distM[i]);
    }
    const lengthM = s[n - 1];
    if (extendM > 0 && n >= 2) {
      const far = (from, step) => {
        let k = from;
        while (k + step >= 0 && k + step < n && Math.abs(s[k] - s[from]) < 15)
          k += step;
        return k;
      };
      const a = far(0, 1);
      const la = Math.hypot(x[a] - x[0], y[a] - y[0]) || 1;
      const b = far(n - 1, -1);
      const lb = Math.hypot(x[n - 1] - x[b], y[n - 1] - y[b]) || 1;
      const head = [x[0] - (x[a] - x[0]) / la * extendM, y[0] - (y[a] - y[0]) / la * extendM];
      const tail = [
        x[n - 1] + (x[n - 1] - x[b]) / lb * extendM,
        y[n - 1] + (y[n - 1] - y[b]) / lb * extendM
      ];
      x.unshift(head[0]);
      y.unshift(head[1]);
      s.unshift(s[0] - extendM);
      x.push(tail[0]);
      y.push(tail[1]);
      s.push(lengthM + extendM);
    }
    return { frame, x, y, s, lengthM };
  }
  function createPathTracker(path, startS = 0, startUncM = 15) {
    const { x: px, y: py, s: ps } = path;
    const n = px.length;
    let idx = 0;
    while (idx < n - 2 && ps[idx + 1] < startS)
      idx++;
    let unc = startUncM;
    const t = {
      s: startS,
      lateralM: 0,
      matched: true,
      offM: 0,
      update(x, y, ds, headingDeg) {
        const pred = t.s + ds;
        unc += 0.05 * ds;
        const win = Math.min(1500, 10 + 3 * unc);
        while (idx > 0 && ps[idx] > pred - win)
          idx--;
        while (idx < n - 2 && ps[idx + 1] < pred - win)
          idx++;
        const ux = headingDeg === null ? 0 : Math.sin(headingDeg * RAD);
        const uy = headingDeg === null ? 0 : Math.cos(headingDeg * RAD);
        const sig = unc + 3;
        let best = Infinity;
        let bestS = pred;
        let bestD = Infinity;
        for (let i = idx;i < n - 1 && ps[i] <= pred + win; i++) {
          const dx = px[i + 1] - px[i];
          const dy = py[i + 1] - py[i];
          const l2 = dx * dx + dy * dy || 0.000000001;
          let f = ((x - px[i]) * dx + (y - py[i]) * dy) / l2;
          f = f < 0 ? 0 : f > 1 ? 1 : f;
          const ex = x - px[i] - f * dx;
          const ey = y - py[i] - f * dy;
          const d2 = ex * ex + ey * ey;
          const sc = ps[i] + f * (ps[i + 1] - ps[i]);
          const dev = (sc - pred) / sig;
          let cost = d2 + 9 * dev * dev;
          if (headingDeg !== null && ux * dx + uy * dy < 0)
            cost += 400;
          if (cost < best) {
            best = cost;
            bestS = sc;
            bestD = d2;
          }
        }
        if (bestD <= 30 * 30) {
          t.s = bestS;
          t.lateralM = Math.sqrt(bestD);
          t.matched = true;
          t.offM = 0;
          unc = Math.max(4, unc * 0.7);
        } else {
          t.s = Math.min(pred, ps[n - 1]);
          t.lateralM = Math.sqrt(bestD);
          t.matched = false;
          t.offM += ds;
          unc += 0.2 * ds;
        }
      }
    };
    return t;
  }

  // src/lib/stages/engine.ts
  var RAD2 = Math.PI / 180;
  var STILL_IN_MS = 0.7;
  var STILL_OUT_MS = 1;
  var SMOOTH_MS = 200;
  var AT_START_AFTER_MS = 1500;
  var START_ZONE_M = 40;
  var CONFIRM_SPEED_MS = 8;
  var CONFIRM_DIST_M = 40;
  var AWAY_M = 150;
  var GRID_EARLY_MS = 1500;
  var GRID_LATE_MS = 8000;
  var ABORT_STILL_MS = 240000;
  var ABORT_GAP_MS = 300000;
  var ABORT_TIME_MS = 9000000;
  var OFF_TRACK_M = 1500;
  var MAX_LEN_UNKNOWN_M = 60000;
  var MIN_FINISH_M = 250;
  var TAIL_MS = 1e4;
  var PRE_MS = 1e4;
  var RING_MS = 180000;
  var REFINE_BEFORE_MS = 800;
  var REFINE_AFTER_MS = 280;
  var HOUR = 3600000;
  var LAUNCH_LAG_MS = 50;
  var START_OFFSET_M = 125;
  var FINISH_WIDE_M = 45;
  var CLOCK_CONFIRM = 5;
  var HOLE_MS = 3000;
  var MAX_START_ERR_MS = 5000;
  var HOLE_AGE_MS = 45 * 60000;
  var EARLY_MS = 45 * 60000;

  class StageEngine {
    constructor(cfg) {
      this.core = createCore(cfg);
    }
    push(samples) {
      return this.core.push(samples);
    }
    flush() {
      return this.core.flush();
    }
    snapshot() {
      return this.core.snapshot();
    }
  }
  function gridFor(launchMs, rule) {
    if (rule === "launch")
      return launchMs;
    const step = rule === "halfMinute" ? 30000 : 60000;
    const m = Math.floor((launchMs + GRID_EARLY_MS) / step) * step;
    return launchMs - m <= GRID_LATE_MS ? m : null;
  }
  function usable(s) {
    return s.fixType >= 2 && s.fixType <= 4 && Number.isFinite(s.lat) && Number.isFinite(s.lon) && Number.isFinite(s.speedMs) && Number.isFinite(s.tMs) && !(s.hAccM > 50);
  }
  function createCore(cfg) {
    const { rally, courses } = cfg;
    const nose = Number.isFinite(rally.antennaToNoseM) ? rally.antennaToNoseM : 0;
    const lagMs = typeof cfg.launchLagMs === "number" && Number.isFinite(cfg.launchLagMs) ? cfg.launchLagMs : LAUNCH_LAG_MS;
    const completed = (cfg.completedStageIds || []).slice();
    const orderedStages = orderStages(rally.stages);
    let events = [];
    const buf = { s: [], odo: [] };
    let last = null;
    let odo = 0;
    let typDt = 0;
    let timeEverValid = false;
    let still = false;
    let stand = null;
    let chain = [];
    let atStart = null;
    let dip = null;
    let active = null;
    let rolling = [];
    let tails = [];
    let holes = [];
    let orphans = [];
    const lastPassOdo = new Map;
    const attempted = [];
    let held = [];
    const seen = new Map;
    let slipMs = 0;
    let planErrMs = 0;
    let lastStageIdx = -1;
    for (const id of completed) {
      lastStageIdx = Math.max(lastStageIdx, orderedStages.findIndex((s) => s.id === id));
    }
    const bestAvgMs = new Map;
    const startWatch = courses.map((c) => ({
      course: c,
      w: createGateWatcher(c.start, buf, () => typDt, nose)
    }));
    const finishWatch = courses.map((c) => ({
      course: c,
      w: createGateWatcher(c.finish, buf, () => typDt, nose, FINISH_WIDE_M)
    }));
    const gapLimit = () => Math.max(500, 2.6 * typDt);
    function push(samples) {
      events = [];
      for (let i = 0;i < samples.length; i++)
        step(samples[i]);
      return events;
    }
    function step(s) {
      if (usable(s))
        clockGuard(s);
    }
    function clockGuard(s) {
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
      if (dt <= 0 && (dt >= -2000 || active && !active.final && dt >= -60000))
        return;
      const q = held[held.length - 1];
      if (q) {
        const step = s.tMs - q.tMs;
        if (step === 0)
          return;
        if (step < 0 || step > limit || q.tMs > last.tMs !== dt > 0)
          held = [];
      }
      if (dt <= 0) {
        const f = seen.get(Math.floor(s.tMs / 1000));
        if (f === fingerprint(s)) {
          held = [];
          return;
        }
        held.push(s);
        const span = s.tMs - held[0].tMs;
        const fresh = held.every((h) => !seen.has(Math.floor(h.tMs / 1000)));
        if (held.length < CLOCK_CONFIRM || !fresh && span < 1200)
          return;
        resetStream();
      } else {
        held.push(s);
        if (held.length < CLOCK_CONFIRM)
          return;
      }
      const ready = held;
      held = [];
      for (const h of ready)
        process(h);
    }
    function process(s) {
      const sec = Math.floor(s.tMs / 1000);
      if (!last || Math.floor(last.tMs / 1000) !== sec)
        seen.set(sec, fingerprint(s));
      if (s.timeValid)
        timeEverValid = true;
      const dt = last ? s.tMs - last.tMs : 0;
      if (last && (!typDt || dt < typDt / 2))
        typDt = Math.min(dt, 2000);
      const isGap = dt > gapLimit();
      if (last) {
        if (dt < 2000 && !isGap)
          typDt += (dt - typDt) * 0.05;
        const trap = (last.speedMs + s.speedMs) / 2 * (dt / 1000);
        const chord = isGap ? haversineM(last, s) : 0;
        if (isGap)
          odo += Math.max(chord, still ? Math.min(trap, 1.1 * chord) : trap);
        else if (!still || s.speedMs > STILL_OUT_MS)
          odo += trap;
      }
      if (!last || dt >= Math.max(HOLE_MS, 2 * gapLimit()))
        noteHole(last, s);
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
      if ((i & 1023) === 1023)
        trim();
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
      for (const w of startWatch.concat(finishWatch))
        w.w.reset();
    }
    function trim() {
      if (!last)
        return;
      let keep = last.tMs - RING_MS;
      const need = (a) => {
        for (const c of a.cands)
          keep = Math.min(keep, c.launchMs - PRE_MS - 1000);
      };
      if (active)
        need(active);
      rolling.forEach(need);
      if (holes.length)
        keep = Math.min(keep, holes[0].post.tMs - 1000);
      for (const t of tails)
        keep = Math.min(keep, t.cand.launchMs - PRE_MS - 1000);
      const k = lowerBound(buf.s.length, (j) => buf.s[j].tMs, keep);
      if (k > 0 && k * 4 > buf.s.length) {
        buf.s.splice(0, k);
        buf.odo.splice(0, k);
      }
    }
    function smoothSpeed() {
      const n = buf.s.length;
      const t = buf.s[n - 1].tMs;
      let sum = 0;
      let cnt = 0;
      for (let k = n - 1;k >= 0 && t - buf.s[k].tMs < SMOOTH_MS; k--) {
        sum += buf.s[k].speedMs;
        cnt++;
      }
      return sum / cnt;
    }
    let vs = 0;
    function newStand(s) {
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
        offsetTried: false
      };
    }
    function updateStill(s, prev, dt, isGap) {
      vs = smoothSpeed();
      if (still && stand) {
        if (isGap && haversineM(stand, s) > 15) {
          const from = prev ? prev.tMs : s.tMs;
          const mid = from + dt / 2;
          if (s.speedMs < 2.2)
            stand.launch = {
              tMs: mid,
              hardMs: mid,
              accel: 0,
              inGap: true,
              gap: { fromMs: from, earliestMs: from, latestMs: s.tMs, toMs: s.tMs }
            };
          still = false;
        } else if (vs > STILL_OUT_MS) {
          still = false;
        } else {
          stand.t1 = s.tMs;
          stand.n++;
          const k = 1 / Math.min(stand.n, 500);
          stand.lat += (s.lat - stand.lat) * k;
          stand.lon += (s.lon - stand.lon) * k;
          stand.hAccM = s.hAccM;
          stand.fix2d = s.fixType < 3;
          return;
        }
      }
      if (!still && stand && prev && dt >= HOLE_MS) {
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
          stand.launch = null;
          return;
        }
        if (stand && !stand.launch)
          stand.launch = estimateLaunch(buf, stand, gapLimit(), lagMs);
        stand = newStand(s);
        chain = chain.filter((c) => s.tMs - c.t1 < 600000 && odo - c.odo < AWAY_M);
        chain.push(stand);
      }
    }
    function updateStart(i, s, isGap) {
      if (still && stand) {
        const dur = s.tMs - stand.t0;
        if (dur >= AT_START_AFTER_MS)
          onStanding(s, stand, dur);
        return;
      }
      const h = holes[holes.length - 1];
      if (h && !h.checked && s.tMs - h.post.tMs >= 600) {
        h.checked = true;
        lateData(h);
      }
      for (const sw of startWatch) {
        const c = sw.w.step(i);
        if (c && c.v > 2)
          onStartGate(sw.course, c);
      }
      if (stand && !stand.confirmed) {
        const moved = odo - stand.odo;
        if (vs > CONFIRM_SPEED_MS || moved > CONFIRM_DIST_M || isGap && moved > 15) {
          stand.confirmed = true;
          if (!stand.launch)
            stand.launch = estimateLaunch(buf, stand, gapLimit(), lagMs);
          const ok = tryStanding(stand, null);
          if (!ok && atStart && !active)
            leaveStart(s);
        }
      } else if (stand && !stand.offsetTried && !active && odo - stand.odo > AWAY_M) {
        stand.offsetTried = true;
        tryOffset(stand);
      }
      if (atStart && !active && odo - atStart.odo > AWAY_M)
        leaveStart(s);
      trackDip(s);
    }
    function leaveStart(s) {
      atStart = null;
      events.push({ type: "left-start", tMs: s.tMs });
    }
    function onStanding(s, st, dur) {
      if (atStart && odo - atStart.odo < 1)
        return;
      const here = coursesAt(st, START_ZONE_M);
      if (!here.length)
        return;
      if (active) {
        if (!active.away || dur < 1e4)
          return;
        if (!active.final && !active.reported && active.cands.some((c) => c.course.kind === "circuit"))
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
          courseId: atStart.courseId
        });
    }
    function coursesAt(p, radius) {
      return courses.filter((c) => haversineM(p, c.start) <= radius);
    }
    function tryStanding(st, forced) {
      const now = last;
      const zone = chain.filter((c) => c === st || c.launch && st.t1 - c.t1 < 600000);
      const near = forced ? forced : courses.filter((c) => haversineM(st, c.start) <= START_ZONE_M ? true : haversineM(st, c.start) <= 2 * START_ZONE_M && zone.some((z) => z !== st && haversineM(z, c.start) <= START_ZONE_M));
      const disp = haversineM(st, now);
      const course = disp > 8 ? bearingDeg(st, now) : now.headingDeg;
      const here = near.filter((c) => c.start.headingDeg === null || angleDiffDeg(c.start.headingDeg, course) <= 100);
      if (!here.length)
        return false;
      const picks = here.map((c) => {
        const r = rank([c], st.launch ? st.launch.tMs : now.tMs)[0];
        const rule = r.rule;
        const s0 = chooseLaunchStand(zone, st, rule, c.kind);
        const clockOk = now.timeValid || timeEverValid;
        const g = startTimes(s0.launch, rule, c.kind);
        return {
          ...r,
          stand: s0,
          launchMs: g.launchMs,
          officialMs: clockOk ? g.officialMs : null,
          errMs: g.errMs
        };
      });
      picks.sort((a, b) => a.cost - b.cost);
      if (active) {
        if (!active.away) {
          const same = active.cands.some((c) => c.launchMs === picks[0].launchMs);
          if (same)
            return true;
          active = null;
        } else {
          const circuit = active.cands.some((c) => !c.dead && c.course.kind === "circuit");
          const dur = st.t1 - st.t0;
          if (circuit && !active.reported && !(dur >= 20000 && picks[0].officialMs !== null) && dur < 90000)
            return true;
          closeActive();
        }
      }
      for (const r of rolling)
        if (r.reported)
          finalize(r);
      rolling = [];
      holes = [];
      orphans = [];
      const s0 = picks[0].stand;
      active = openAttempt(true, s0, s0.odo, s0.launch.inGap);
      active.cands = picks.map((p) => openCandidate(p.course, p.stage, p.cost, p.recceByTime, p.extra, p.launchMs, p.officialMs, p.stand.odo));
      for (const c of active.cands)
        c.startPos = active.start;
      const lost = s0.launch.gap;
      if (lost)
        for (const c of active.cands)
          startInGap(c, s0, lost);
      active.startErrMs = picks[0].errMs;
      active.noTime = picks[0].errMs > MAX_START_ERR_MS && (picks[0].officialMs === null || picks[0].rule === "launch");
      active.stops = zone.filter((z) => z.t0 > s0.t1 && z.t1 - z.t0 >= 3000);
      replayInto(active, s0.t1);
      atStart = null;
      const lead = active.cands[0];
      events.push({
        type: "launch",
        tMs: lead.launchMs,
        stageId: lead.recceByTime ? null : lead.stage ? lead.stage.id : null,
        courseId: lead.course.id,
        officialStartMs: signalMs(lead)
      });
      return true;
    }
    function startInGap(c, st, g) {
      const n = buf.s.length;
      const post = buf.s[Math.min(n - 1, lowerBound(n, (j) => buf.s[j].tMs, g.toMs))];
      const chord = haversineM(st, post);
      c.slackM = Math.max(0, (g.toMs - g.fromMs) / 1000 * 40 - chord);
      if (!c.path || c.slackM < 50)
        return;
      c.tracker = null;
      if (c.course.kind === "circuit")
        return;
      const x = c.path.frame.x(post.lon);
      const y = c.path.frame.y(post.lon, post.lat);
      let best = 40;
      c.path.x.forEach((px, i) => {
        const p = c.path;
        const d = Math.hypot(px - x, p.y[i] - y);
        if (d >= best || p.s[i] < 0.9 * chord || p.s[i] > chord + c.slackM)
          return;
        best = d;
        c.tracker = createPathTracker(p, p.s[i] - chord, 25);
      });
    }
    function tryOffset(st) {
      const l = st.launch;
      if (!l || l.inGap || l.accel < 2.5 || !last)
        return;
      let nearest = Infinity;
      for (const c of courses)
        nearest = Math.min(nearest, haversineM(st, c.start));
      if (nearest <= START_ZONE_M || nearest > START_OFFSET_M)
        return;
      const now = last;
      const going = bearingDeg(st, now);
      const list = courses.filter((c) => {
        if (haversineM(st, c.start) > nearest + 5)
          return false;
        const rule = rank([c], l.tMs)[0].rule;
        if (rule === "launch" || gridFor(l.hardMs, rule) === null)
          return false;
        if (c.start.headingDeg !== null && angleDiffDeg(c.start.headingDeg, going) > 60)
          return false;
        if (!usableRef(c))
          return true;
        const p = localPath(c.reference, START_OFFSET_M);
        return distToPath(p, now) < 30;
      });
      if (list.length)
        tryStanding(st, list);
    }
    function trackDip(s) {
      if (active) {
        dip = null;
        return;
      }
      if (vs < 1.6 && (!dip || vs <= dip.v) && coursesAt(s, 25).length) {
        dip = { t: s.tMs, v: vs, odo, s };
        return;
      }
      if (!dip)
        return;
      if (odo - dip.odo > 60)
        dip = null;
      else if (vs > CONFIRM_SPEED_MS) {
        const d = dip;
        dip = null;
        const st = { ...newStand(d.s), odo: d.odo, confirmed: true };
        st.launch = estimateLaunch(buf, st, gapLimit(), lagMs);
        const c = coursesAt(st, 25)[0];
        const rule = rank([c], st.launch.tMs)[0].rule;
        if (rule !== "launch" && gridFor(st.launch.hardMs, rule) !== null && st.launch.accel > 1.8) {
          chain.push(st);
          tryStanding(st, null);
        }
      }
    }
    function onStartGate(course, c) {
      if (active)
        return;
      if (stand && stand.confirmed && stand.launch && stand.launch.accel > 1.5 && c.odo - stand.odo < 100) {
        const rule = rank([course], stand.launch.tMs)[0].rule;
        if (gridFor(stand.launch.hardMs, rule) !== null && tryStanding(stand, [course]))
          return;
      }
      const old = rolling.filter((a) => a.cands[0].course === course)[0];
      if (old) {
        const cand = old.cands[0];
        const len = courseLength(course);
        const inLap = course.kind === "circuit" && (len === null || c.odo - cand.odo0 < 1.1 * len) && !old.final;
        if (inLap)
          return;
        if (old.reported)
          finalize(old);
        rolling = rolling.filter((a) => a !== old);
      }
      const p = sampleAt(c.tMs);
      const a = openAttempt(false, { ...newStand(p), hAccM: c.hAccM }, c.odo, false);
      a.cands = [openCandidate(course, null, 0, true, false, c.tMs, null, c.odo)];
      rolling.push(a);
      replayInto(a, c.tMs);
    }
    function lateData(h) {
      if (active || stand && odo - stand.odo < 40 || h.post.speedMs > 10)
        return;
      const n = buf.s.length;
      const i0 = lowerBound(n, (j) => buf.s[j].tMs, h.post.tMs);
      const dt = (buf.s[n - 1].tMs - buf.s[i0].tMs) / 1000;
      const acc = (buf.s[n - 1].speedMs - buf.s[i0].speedMs) / dt;
      if (!(acc >= 2) || dt > 2)
        return;
      const tMs = Math.round(h.post.tMs - h.post.speedMs / acc * 1000 - lagMs);
      if (h.pre && tMs < h.pre.tMs)
        return;
      const here = coursesAt(h.post, START_ZONE_M).filter((c) => {
        const rule = rank([c], tMs)[0].rule;
        return rule === "launch" || gridFor(tMs, rule) !== null;
      });
      if (!here.length)
        return;
      const st = {
        ...newStand(h.post),
        odo: h.odo,
        confirmed: true,
        offsetTried: true,
        launch: { tMs, hardMs: tMs, accel: acc, inGap: true }
      };
      stand = st;
      chain.push(st);
      tryStanding(st, here);
    }
    function sampleAt(t) {
      const k = lowerBound(buf.s.length, (j) => buf.s[j].tMs, t);
      return buf.s[Math.min(k, buf.s.length - 1)];
    }
    function ruleFor(c) {
      const s = rally.stages.filter((x) => x.courseId === c.id)[0] || rally.stages[0];
      return s ? s.startRule : "launch";
    }
    function sinceSignal(c, tMs) {
      const g = signalMs(c);
      return g === null ? null : tMs - g;
    }
    function signalMs(c) {
      return (c.stage ? c.stage.startRule : ruleFor(c.course)) === "launch" ? null : c.officialMs;
    }
    function rank(list, tMs) {
      const out = list.map((course) => {
        let best = null;
        let cost = 1e6;
        let known = false;
        let plausible = false;
        let extra = false;
        orderedStages.forEach((st, idx) => {
          if (st.courseId !== course.id)
            return;
          const plan = st.plannedStartMs;
          if (plan !== null) {
            known = true;
            if (tMs > plan - 3 * HOUR && tMs < plan + 8 * HOUR)
              plausible = true;
          }
          if (completed.indexOf(st.id) >= 0)
            return;
          let c = 60 + idx * 0.1;
          if (plan !== null) {
            const d = tMs - plan;
            if (tMs < plan + planErrMs - EARLY_MS && drivenBefore(course, plan)) {
              extra = true;
              return;
            }
            c = d < 0 ? -2 * d / 60000 : (Math.max(0, d - slipMs) + 0.05 * d) / 60000;
          }
          if (idx <= lastStageIdx)
            c += 120;
          if (c < cost) {
            cost = c;
            best = st;
          }
        });
        const stage = best;
        return {
          course,
          stage,
          cost,
          recceByTime: known && !plausible,
          extra: extra && !stage,
          rule: stage ? stage.startRule : ruleFor(course)
        };
      });
      return out.sort((a, b) => a.cost - b.cost);
    }
    function drivenBefore(course, planMs) {
      return rally.stages.some((s) => s.courseId === course.id && s.plannedStartMs !== null && s.plannedStartMs < planMs && (completed.indexOf(s.id) >= 0 || attempted.indexOf(s.id) >= 0));
    }
    function openAttempt(standing, st, odo0, inGap) {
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
        final: false
      };
    }
    function openCandidate(course, stage, cost, recceByTime, extra, launchMs, officialMs, odo0) {
      const path = usableRef(course) ? localPath(course.reference, 60) : null;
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
        lastFarCheckOdo: odo0
      };
    }
    function replayInto(a, fromMs) {
      const n = buf.s.length;
      for (let k = lowerBound(n, (j) => buf.s[j].tMs, fromMs);k < n - 1; k++)
        if (k > 0)
          feed(a, k, false);
    }
    function updateAttempts(i, s, prev, dt, isGap) {
      const all = active ? [active].concat(rolling) : rolling;
      if (!all.length)
        return;
      for (const a of all) {
        if (prev && isGap)
          a.gaps.push({ t0: prev.tMs, t1: s.tMs });
        feed(a, i, true);
        if (still && stand && s.tMs - stand.t0 >= 3000 && a.stops[a.stops.length - 1] !== stand)
          a.stops.push(stand);
        if (!a.away && (haversineM(a.start, s) > AWAY_M || odo - a.odo0 > 2 * AWAY_M))
          a.away = true;
        decide(a, s);
        if (!a.final)
          checkAbort(a, s, dt);
      }
    }
    function feed(a, i, live) {
      const s = buf.s[i];
      if (s.speedMs > a.topMs)
        a.topMs = s.speedMs;
      const ds = buf.odo[i] - buf.odo[i - 1];
      for (const c of a.cands) {
        if (c.dead)
          continue;
        if (c.tracker && c.path) {
          const f = c.path.frame;
          c.tracker.update(f.x(s.lon), f.y(s.lon, s.lat), ds, s.speedMs > 1.5 ? s.headingDeg : null);
        }
        for (let k = 0;k < c.splitWatch.length; k++) {
          const x = c.splitWatch[k].step(i);
          if (x)
            onSplit(a, c, k, x);
        }
        const x = c.finish.step(i);
        if (x)
          onFinishGate(c, x);
        if (live)
          checkDead(c, s, i);
      }
    }
    function onSplit(a, c, k, x) {
      if (c.splits[k] || x.odo - c.odo0 < 50 || c.fin)
        return;
      if (c.course.kind === "circuit" && k > 0 && !c.splits[k - 1])
        return;
      c.splits[k] = x;
      if (a === active && c === a.cands[0])
        events.push({
          type: "split",
          tMs: x.tMs,
          index: k,
          elapsedMs: x.tMs - (c.officialMs === null ? c.launchMs : c.officialMs),
          stageId: c.recceByTime || !c.stage ? null : c.stage.id,
          courseId: c.course.id
        });
    }
    function onFinishGate(c, x) {
      const d = x.odo - c.odo0;
      if (x.wide) {
        onWidePass(c, x, d);
        return;
      }
      if (c.fin && c.fin.c.wide)
        c.fin = null;
      c.wide = null;
      const prevPass = c.passes[c.passes.length - 1];
      c.passes.push({ c: x, d, halted: false });
      const { course, tracker } = c;
      const L = c.slackM > 0 ? courseLength(course) : course.lengthM;
      const straight = haversineM(course.start, course.finish);
      if (tracker && tracker.offM < 150) {
        if (tracker.s < c.finS - Math.max(80, 0.02 * c.finS))
          return;
        if (!c.fin)
          c.fin = { c: x, d, certain: true };
        return;
      }
      if (L !== null && L > 0) {
        const ratio = d / L;
        if (d + c.slackM < 0.85 * L)
          return;
        let certain = ratio >= 0.95;
        if (course.kind === "circuit") {
          const lap = prevPass && angleDiffDeg(prevPass.c.dirDeg, x.dirDeg) < 90 && d - prevPass.d > 200 ? d - prevPass.d : 0;
          certain = c.slackM < 100 && (d >= L || Math.abs(d - L) <= Math.min(0.03 * L + 60, lap > 0 ? 0.4 * lap : Infinity));
        }
        if (c.slackM >= 100 && course.kind === "circuit") {
          if (d <= L + c.slackM && gateSide(c, x) >= 0)
            c.fin = { c: x, d, certain: false };
          return;
        }
        if (!c.fin || !c.fin.certain && Math.abs(d - L) < Math.abs(c.fin.d - L))
          c.fin = { c: x, d, certain };
        return;
      }
      if (d < Math.max(MIN_FINISH_M, 0.9 * straight))
        return;
      if (course.kind === "circuit" && course.laps !== null && course.laps > 0) {
        const done = lapsDone(c, x);
        if (done < course.laps)
          return;
        const side = gateSide(c, x);
        if (side < 0)
          return;
        if (!c.fin || !c.fin.certain)
          c.fin = {
            c: x,
            d,
            certain: side > 0 && (done > 1 || c.passes.length > 1),
            lapsOk: done === course.laps
          };
        return;
      }
      if (c.fin) {
        const sameDir = angleDiffDeg(c.fin.c.dirDeg, x.dirDeg) < 90;
        const better = x.lateralM < c.fin.c.lateralM - 3;
        if (course.kind !== "circuit" && !(better || sameDir && x.lateralM <= c.fin.c.lateralM + 8))
          return;
      }
      c.fin = { c: x, d, certain: false };
    }
    function gateSide(c, x) {
      const miss = (same) => median(c.passes.filter((p) => angleDiffDeg(p.c.dirDeg, x.dirDeg) < 90 === same).map((p) => p.c.lateralM));
      const mine = miss(true);
      const other = miss(false);
      if (other < mine - 3)
        return -1;
      return other <= mine + 3 ? 0 : 1;
    }
    function onWidePass(c, x, d) {
      if (c.fin && !c.fin.c.wide)
        return;
      const { course, tracker } = c;
      if (course.finish.headingDeg !== null && angleDiffDeg(course.finish.headingDeg, x.dirDeg) > 45)
        return;
      if (tracker && tracker.offM < 150) {
        if (tracker.s < c.finS - Math.max(80, 0.02 * c.finS))
          return;
      } else if (course.lengthM !== null && course.lengthM > 0) {
        if (Math.abs(d - course.lengthM) > Math.max(150, 0.05 * course.lengthM))
          return;
      } else if (d < Math.max(MIN_FINISH_M, 0.9 * haversineM(course.start, course.finish)))
        return;
      c.wide = { c: x, d, halted: false };
      if (courseLength(course) !== null && course.kind !== "circuit")
        c.fin = { c: x, d, certain: false };
    }
    function trail(fromOdo, toOdo, stepM) {
      const out = [];
      const n = buf.odo.length;
      const f = toLocal(buf.s[n - 1].lat, buf.s[n - 1].lon);
      let k = lowerBound(n, (j) => buf.odo[j], fromOdo);
      for (let o = fromOdo;o <= toOdo && k < n; o += stepM) {
        while (k < n - 1 && buf.odo[k] < o)
          k++;
        const p = buf.s[k];
        out.push({ x: f.x(p.lon), y: f.y(p.lon, p.lat), h: p.headingDeg, odo: buf.odo[k] });
      }
      return out;
    }
    function lapsDone(c, x) {
      const p = trail(c.odo0, x.odo, 20);
      const pairs = [];
      p.forEach((a, i) => {
        for (let j = i + 1;j < p.length; j++) {
          const b = p[j];
          if (b.odo - a.odo < 200)
            continue;
          if ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 > 400 || angleDiffDeg(a.h, b.h) > 50)
            continue;
          pairs.push({ a: a.odo, b: b.odo });
          return;
        }
      });
      if (pairs.length < 2)
        return 1;
      const lap = median(pairs.map((q) => q.b - q.a));
      let from = Infinity;
      let to = -Infinity;
      for (const q of pairs) {
        if (Math.abs(q.b - q.a - lap) > 0.1 * lap + 30)
          continue;
        from = Math.min(from, q.a);
        to = Math.max(to, q.b);
      }
      return Math.max(1, Math.floor((to - from) / lap + 0.12));
    }
    function checkDead(c, s, i) {
      if (c.fin)
        return;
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
        for (let k = 0;k < c.path.x.length; k += 4)
          best = Math.min(best, Math.hypot(c.path.x[k] - x, c.path.y[k] - y));
        if (best > OFF_TRACK_M)
          c.dead = true;
      }
    }
    function haltedSince(tMs, now) {
      return still && stand ? now - Math.max(stand.t0, tMs) : 0;
    }
    function decide(a, s) {
      for (const c of a.cands) {
        const p = c.passes[c.passes.length - 1];
        if (p && !p.halted && odo - c.odo0 - p.d < 1200 && haltedSince(p.c.tMs, s.tMs) > 3000)
          p.halted = true;
        const w = c.wide;
        if (w && !w.halted && odo - c.odo0 - w.d < 1200 && haltedSince(w.c.tMs, s.tMs) > 3000)
          w.halted = true;
      }
      if (a.final)
        return;
      const pick = pickFinish(a);
      if (!pick || !pick.fin)
        return;
      const fin = pick.fin;
      const others = a.cands.filter((c) => c !== pick && !c.dead && !c.fin);
      const pref = a.cands[0];
      const strong = a.cands.length > 1 && a.cands[1].cost - pref.cost >= 30;
      const halted = haltedSince(fin.c.tMs, s.tMs);
      const since = s.tMs - fin.c.tMs;
      const circuit = pick.course.kind === "circuit";
      const L = pick.course.lengthM;
      if (pick !== pref && !pref.dead && !pref.fin && strong && halted < 3000)
        return;
      let done = fin.certain;
      if (!done) {
        done = halted >= (circuit ? 8000 : 3000);
        if (!circuit && since > 60000)
          done = true;
        if (circuit && since > 600000)
          done = true;
        if (circuit && L !== null && odo - pick.odo0 > 2 * L - fin.d + 50)
          done = true;
      }
      if (done && others.length && !(pick === pref && strong) && halted < 3000)
        done = false;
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
            provisional: !done
          });
      }
      if (done)
        finalize(a);
    }
    function pickFinish(a) {
      let best = null;
      let bestMiss = false;
      for (const c of a.cands) {
        if (!c.fin)
          continue;
        const len = courseLength(c.course);
        const miss = len !== null && Math.abs(c.fin.d - len) > 0.06 * len;
        const later = best !== null && best.fin !== null && c.fin.c.tMs > best.fin.c.tMs + 2000;
        if (best && best.fin && best.fin.c.wide !== c.fin.c.wide) {
          if (best.fin.c.wide) {
            best = c;
            bestMiss = miss;
          }
          continue;
        }
        if (!best || bestMiss && !miss || bestMiss === miss && later) {
          best = c;
          bestMiss = miss;
        }
      }
      return best;
    }
    function finalize(a) {
      if (!a.reported || a.final)
        return;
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
    function noteStage(c) {
      if (!c.stage)
        return;
      lastStageIdx = Math.max(lastStageIdx, orderedStages.indexOf(c.stage));
      const plan = c.stage.plannedStartMs;
      if (plan !== null) {
        slipMs = Math.max(0, Math.min(4 * HOUR, c.launchMs - plan));
        planErrMs = Math.min(0, c.launchMs - plan);
      }
    }
    function flushTails(force) {
      if (!tails.length || !last)
        return;
      const now = last.tMs;
      const ready = tails.filter((t) => force || now >= t.c.tMs + TAIL_MS);
      if (!ready.length)
        return;
      tails = tails.filter((t) => ready.indexOf(t) < 0);
      for (const t of ready) {
        events.push({ type: "run", run: buildRun(t.a, t.cand, t.c, "complete", 0) });
        if (active === t.a)
          active = null;
        rolling = rolling.filter((r) => r !== t.a);
      }
    }
    function checkAbort(a, s, dt) {
      const stillFor = still && stand ? s.tMs - Math.max(stand.t0, a.cands[0].launchMs) : 0;
      const over = stillFor > ABORT_STILL_MS || dt > ABORT_GAP_MS || s.tMs - a.cands[0].launchMs > ABORT_TIME_MS || a.cands.every((c) => c.dead);
      if (!over)
        return;
      if (a === active)
        closeActive();
      else {
        if (a.reported)
          finalize(a);
        rolling = rolling.filter((r) => r !== a);
      }
    }
    function closeActive() {
      const a = active;
      if (!a)
        return;
      active = null;
      if (a.final)
        return;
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
              provisional: false
            });
        }
      }
      if (a.reported) {
        finalize(a);
        return;
      }
      const lead = a.cands.filter((c) => !c.dead)[0] || a.cands[0];
      const now = last;
      const d = buf.odo[buf.odo.length - 1] - lead.odo0;
      const followed = lead.tracker !== null && lead.tracker.s > 300 && lead.tracker.offM < d / 2;
      const official = lead.stage !== null && lead.stage.startRule !== "launch" && lead.officialMs !== null;
      const plan = lead.stage ? lead.stage.plannedStartMs : null;
      const due = startOffset(a, lead) === null || plan !== null && lead.launchMs > plan - 600000 && lead.launchMs < plan + slipMs + 2 * HOUR;
      const credible = d > 200 && a.topMs > 10 && (followed || official && !lead.recceByTime && due);
      if (!credible) {
        events.push({ type: "left-start", tMs: now.tMs });
        return;
      }
      const long = a.stops.filter((x) => x.t1 - x.t0 >= 60000 || x === stand)[0];
      const run = buildRun(a, lead, null, "aborted", long ? long.t0 : now.tMs);
      if (lead.stage && !lead.recceByTime) {
        noteStage(lead);
        attempted.push(lead.stage.id);
      }
      lastPassOdo.set(lead.course.id, lead.odo0);
      events.push({ type: "run", run });
    }
    function startOffset(a, c) {
      if (!a.standing)
        return null;
      const d = haversineM(a.start, c.course.start);
      return d > START_ZONE_M + 5 ? Math.round(d) : null;
    }
    function noteHole(pre, post) {
      if (active && !active.final)
        return;
      holes.push({ pre, post, odo, checked: false });
      if (holes.length > 30)
        holes.shift();
    }
    function updateOrphans(i, s) {
      for (const fw of finishWatch) {
        const x = fw.w.step(i);
        if (x && !active && holes.length)
          noteOrphan(fw.course, x);
      }
      if (holes.length && s.tMs - holes[0].post.tMs > HOLE_AGE_MS)
        holes = holes.filter((h) => s.tMs - h.post.tMs <= HOLE_AGE_MS);
      if (!orphans.length)
        return;
      orphans = orphans.filter((o) => odo - o.c.odo < 1200 && s.tMs - o.c.tMs < 180000);
      if (orphans.some((o) => haltedSince(o.c.tMs, s.tMs) >= 3000) && orphans.every((o) => s.tMs - o.c.tMs >= TAIL_MS))
        emitOrphan();
    }
    function noteOrphan(course, x) {
      if (x.wide || x.v < 10)
        return;
      if (rolling.some((a) => a.cands[0].course === course && !a.cands[0].dead && (course.kind !== "circuit" || a.reported)))
        return;
      let best = null;
      let bestM = Infinity;
      for (const hole of holes) {
        const m = haversineM(hole.pre || hole.post, course.start);
        const o = m < bestM ? checkOrphan(course, x, hole) : null;
        if (!o)
          continue;
        best = o;
        bestM = m;
      }
      if (!best)
        return;
      orphans = orphans.filter((q) => q.course !== course);
      orphans.push(best);
    }
    function checkOrphan(course, x, h) {
      const d = x.odo - h.odo;
      const L = courseLength(course);
      const straight = haversineM(course.start, course.finish);
      if (d < 300 || d > (L !== null ? 1.05 * L + 100 : 4 * straight + 1500))
        return null;
      const prev = lastPassOdo.get(course.id);
      if (prev !== undefined && x.odo - prev < (L !== null ? 1.3 * L : 5 * straight + 3000))
        return null;
      const r = rank([course], h.post.tMs)[0];
      const plan = r.stage ? r.stage.plannedStartMs : null;
      if (plan !== null && (x.tMs < plan - EARLY_MS || x.tMs > plan + 8 * HOUR))
        return null;
      const due = plan !== null && x.tMs > plan - 600000 && x.tMs < plan + slipMs + 2 * HOUR;
      if (outsideRally(x.tMs) || r.recceByTime)
        return null;
      if (h.pre) {
        const gapS = (h.post.tMs - h.pre.tMs) / 1000;
        if (haversineM(h.pre, course.start) > 40 * gapS + 300)
          return null;
      }
      if (L !== null ? d < 0.3 * L && !due : !due && !h.pre)
        return null;
      if (h.post.speedMs < 3 || longestStand(h.post.tMs, x.tMs) > 30000)
        return null;
      const avg = d / Math.max(1, (x.tMs - h.post.tMs) / 1000);
      const best = bestAvgMs.get(course.id);
      if (avg < 15 || best !== undefined && avg < 0.55 * best)
        return null;
      if (avg < 25 && dynamics(h.post.tMs, x.tMs) < (due ? 1.8 : 2.3))
        return null;
      const pts = trail(h.odo, x.odo, 50);
      const last = buf.s[buf.s.length - 1];
      const f = toLocal(last.lat, last.lon);
      const sx = f.x(course.start.lon);
      const sy = f.y(course.start.lon, course.start.lat);
      if (L !== null)
        for (const p of pts) {
          const before = L - (x.odo - p.odo);
          if (Math.hypot(p.x - sx, p.y - sy) > Math.max(0, before) * 1.05 + 150)
            return null;
        }
      if (usableRef(course)) {
        const path = localPath(course.reference, 60);
        const on = pts.filter((p) => distToPath(path, f.inverse(p.x, p.y)) < 40).length;
        if (on < 0.85 * pts.length)
          return null;
      }
      return { course, c: x, hole: h, stage: r.stage, extra: r.extra, cost: r.cost };
    }
    function longestStand(t0, t1) {
      const n = buf.s.length;
      let since = -1;
      let max = 0;
      for (let k = lowerBound(n, (j) => buf.s[j].tMs, t0);k < n && buf.s[k].tMs <= t1; k++) {
        if (buf.s[k].speedMs > STILL_OUT_MS)
          since = -1;
        else if (since < 0)
          since = buf.s[k].tMs;
        if (since >= 0)
          max = Math.max(max, buf.s[k].tMs - since);
      }
      return max;
    }
    function dynamics(t0, t1) {
      const n = buf.s.length;
      let p = lowerBound(n, (j) => buf.s[j].tMs, t0);
      let sum = 0;
      let cnt = 0;
      for (let k = p + 1;k < n && buf.s[k].tMs <= t1; k++) {
        const dt = (buf.s[k].tMs - buf.s[p].tMs) / 1000;
        if (dt < 0.48)
          continue;
        const a = buf.s[p];
        const b = buf.s[k];
        if (dt < 1.6 && a.speedMs > 3 && b.speedMs > 3) {
          const ax = (b.speedMs - a.speedMs) / dt;
          const ay = b.speedMs * angleDiffDeg(a.headingDeg, b.headingDeg) * RAD2 / dt;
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
      if (!o)
        return;
      const clear = list.length === 1 || list[1].cost - o.cost >= 30;
      const a = openAttempt(true, { ...newStand(o.hole.post), odo: o.hole.odo }, o.hole.odo, false);
      const c = openCandidate(o.course, clear ? o.stage : null, o.cost, false, o.extra, o.hole.post.tMs, null, o.hole.odo);
      a.cands = [c];
      const run = buildRun(a, c, null, "aborted", o.c.tMs);
      const flags = ["start-missing"];
      if (o.hole.pre || holes.some((h) => h.odo > o.hole.odo && h.odo < o.c.odo))
        flags.push("gps-gap");
      if (o.extra)
        flags.push("extra-run");
      run.flags = flags;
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
    function salvage(a) {
      for (const c of a.cands) {
        if (!c.wide || !c.wide.halted)
          continue;
        c.fin = { c: c.wide.c, d: c.wide.d, certain: true };
        return c;
      }
      for (const c of a.cands) {
        const p = c.passes[c.passes.length - 1];
        if (c.course.kind !== "circuit" || courseLength(c.course) !== null || !p || !p.halted)
          continue;
        if (odo - c.odo0 - p.d < 1200 || p.d < MIN_FINISH_M)
          continue;
        c.fin = { c: p.c, d: p.d, certain: true };
        return c;
      }
      for (const c of a.cands) {
        const p = c.passes[c.passes.length - 1];
        const len = courseLength(c.course);
        if (!p || len === null || c.course.kind === "circuit" || !p.halted)
          continue;
        if (p.d < 0.5 * len || c.tracker && c.tracker.offM < 150)
          continue;
        c.fin = { c: p.c, d: p.d, certain: true };
        return c;
      }
      return null;
    }
    function classify(a, c, x) {
      const recce = { kind: "recce", stageId: null };
      if (!a.standing || c.recceByTime)
        return recce;
      const rule = c.stage ? c.stage.startRule : ruleFor(c.course);
      const offGrid = rule !== "launch" && c.officialMs === null && timeEverValid;
      const avg = (x.odo - c.odo0) / Math.max(1, (x.tMs - c.launchMs) / 1000);
      const best = bestAvgMs.get(c.course.id);
      const slow = best !== undefined && avg < 0.55 * best;
      const plan = c.stage ? c.stage.plannedStartMs : null;
      const early = plan !== null && c.launchMs < plan - 45 * 60000;
      const hint = early || slow || outsideRally(c.launchMs) || plan === null && avg < 55 / 3.6;
      if (offGrid && hint || early && (slow || avg < 60 / 3.6))
        return recce;
      return { kind: "race", stageId: c.stage ? c.stage.id : null };
    }
    function outsideRally(t) {
      const a = Date.parse(rally.dateStart + "T00:00:00Z");
      const b = Date.parse(rally.dateEnd + "T00:00:00Z");
      if (!Number.isFinite(a) || !Number.isFinite(b))
        return false;
      return t < a - 12 * HOUR || t > b + 36 * HOUR;
    }
    function uncertainty(a, x) {
      const pos = (x.hAccM || 0) * 0.71 * 1000 / Math.max(1, x.v);
      const start = a.startInGap ? Math.max(300, a.startErrMs) : 0;
      return Math.round(Math.hypot(pos, 20, x.gapErrMs, start));
    }
    function buildRun(a, c, x, status, endMs) {
      const n = buf.s.length;
      const at = (j) => buf.s[j].tMs;
      const tEnd = x ? x.tMs : endMs;
      const i0 = lowerBound(n, at, c.launchMs - PRE_MS);
      const i1 = lowerBound(n, at, tEnd + TAIL_MS + 1);
      const iEnd = Math.max(0, lowerBound(n, at, tEnd) - 1);
      const iLaunch = lowerBound(n, at, c.launchMs);
      const distanceM = Math.max(0, (x ? x.odo : buf.odo[iEnd]) - c.odo0);
      let top = 0;
      for (let k = iLaunch;k <= iEnd; k++) {
        const p = buf.s[Math.max(iLaunch, k - 1)].speedMs;
        const q = buf.s[k].speedMs;
        const r = buf.s[Math.min(iEnd, k + 1)].speedMs;
        top = Math.max(top, Math.max(Math.min(p, q), Math.min(Math.max(p, q), r)));
      }
      const flags = [];
      const cl = x ? classify(a, c, x) : {
        kind: c.recceByTime ? "recce" : "race",
        stageId: c.stage && !c.recceByTime ? c.stage.id : null
      };
      if (a.startInGap || a.gaps.some((g) => g.t1 > c.launchMs && g.t0 < tEnd))
        flags.push("gps-gap");
      if (x && x.inGap)
        flags.push("finish-in-gap");
      if (a.startHAccM > 5 || a.startPoor || x && (x.hAccM > 5 || x.poorFix))
        flags.push("low-accuracy");
      if (!a.standing)
        flags.push("rolling-start");
      else if (c.officialMs === null)
        flags.push("no-official-start");
      else if (c.launchMs < c.officialMs - 50 && !a.startInGap)
        flags.push("jump-start");
      if (a.stops.some((st) => st.t0 > c.launchMs && st.t0 < tEnd))
        flags.push("stopped-on-stage");
      const len = courseLength(c.course);
      if (x && !c.slackM && len !== null && Math.abs(distanceM - len) > Math.max(100, 0.04 * len))
        flags.push("length-mismatch");
      if (x && c.course.kind === "circuit" && len === null && !(c.fin && c.fin.lapsOk))
        flags.push("length-unknown");
      const offM = startOffset(a, c);
      if (offM !== null)
        flags.push("start-offset");
      if (x && x.wide)
        flags.push("finish-offset");
      if (c.extra && cl.kind === "race")
        flags.push("extra-run");
      const timed = a.noTime ? null : x;
      if (x && a.noTime) {
        status = "aborted";
        const k = flags.indexOf("no-official-start");
        if (k >= 0)
          flags.splice(k, 1);
        flags.unshift("start-missing");
      }
      const driveTimeMs = timed ? timed.tMs - c.launchMs : null;
      const zero = c.officialMs === null ? c.launchMs : c.officialMs;
      const splits = [];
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
        avgSpeedKmh: distanceM / Math.max(1, (tEnd - c.launchMs) / 1000) * 3.6,
        finishSpeedKmh: x ? x.v * 3.6 : null,
        flags,
        ...offM !== null ? { startOffsetM: offM } : {},
        ...x && x.wide ? { finishOffsetM: Math.round(x.lateralM) } : {},
        source: cfg.source || "dragy",
        samples: buf.s.slice(i0, i1)
      };
    }
    function finishAll() {
      if (last) {
        const all = active ? [active].concat(rolling) : rolling;
        for (const a of all) {
          for (const c of a.cands) {
            const x = c.dead ? null : c.finish.force();
            if (x)
              onFinishGate(c, x);
          }
          decide(a, last);
        }
        closeActive();
        if (!active && !tails.length)
          emitOrphanAtEnd();
        for (const r of rolling)
          if (r.reported)
            finalize(r);
        flushTails(true);
      }
      active = null;
      rolling = [];
    }
    function emitOrphanAtEnd() {
      orphans = orphans.filter((o) => (o.c.odo - o.hole.odo) / ((o.c.tMs - o.hole.post.tMs) / 1000) >= 20);
      emitOrphan();
    }
    function flush() {
      events = [];
      finishAll();
      return events;
    }
    function snapshot() {
      const a = active;
      const lead = a ? a.reported ? a.reported.cand : a.cands[0] : null;
      const phase = a ? a.reported ? "finishing" : "on-stage" : atStart ? "at-start" : "roaming";
      return {
        phase,
        stageId: lead ? lead.stage && !lead.recceByTime ? lead.stage.id : null : atStart ? atStart.stageId : null,
        courseId: lead ? lead.course.id : atStart ? atStart.courseId : null,
        launchMs: lead ? lead.launchMs : null,
        officialStartMs: lead ? signalMs(lead) : null,
        distanceM: lead ? Math.max(0, (a && a.reported ? a.reported.c.odo : odo) - lead.odo0) : 0,
        lastSample: last,
        completedStageIds: completed.slice()
      };
    }
    return { push, flush, snapshot };
  }
  function orderStages(stages) {
    if (stages.some((s) => s.plannedStartMs === null))
      return stages.slice();
    return stages.slice().sort((a, b) => a.plannedStartMs - b.plannedStartMs);
  }
  function usableRef(c) {
    return c.reference !== null && c.reference.lat.length >= 2;
  }
  function courseLength(c) {
    if (c.lengthM !== null && c.lengthM > 0)
      return c.lengthM;
    if (c.reference && usableRef(c))
      return c.reference.distM[c.reference.distM.length - 1];
    return null;
  }
  function fingerprint(s) {
    const lat = Math.abs(Math.round(s.lat * 1e7)) % 1000003;
    const lon = Math.abs(Math.round(s.lon * 1e7)) % 997;
    return ((Math.round(s.tMs) % 1000 * 1000003 + lat) * 997 + lon) % 9007199254740881;
  }
  function distToPath(p, q) {
    const x = p.frame.x(q.lon);
    const y = p.frame.y(q.lon, q.lat);
    let best = Infinity;
    for (let i = 0;i + 1 < p.x.length; i++) {
      const dx = p.x[i + 1] - p.x[i];
      const dy = p.y[i + 1] - p.y[i];
      const u = ((x - p.x[i]) * dx + (y - p.y[i]) * dy) / (dx * dx + dy * dy || 0.000000001);
      const k = u < 0 ? 0 : u > 1 ? 1 : u;
      best = Math.min(best, Math.hypot(x - p.x[i] - k * dx, y - p.y[i] - k * dy));
    }
    return best;
  }
  function finishProgress(p, g) {
    const x = p.frame.x(g.lon);
    const y = p.frame.y(g.lon, g.lat);
    const lim = g.halfWidthM + 15;
    let best = Infinity;
    let at = p.lengthM;
    for (let i = p.x.length - 1;i >= 0; i--) {
      const d = Math.hypot(p.x[i] - x, p.y[i] - y);
      if (d < best) {
        best = d;
        if (d <= lim)
          at = p.s[i];
      } else if (best <= lim && d > best + 40)
        break;
    }
    return Math.min(p.lengthM, Math.max(0, at));
  }
  function startOf(l, rule) {
    return gridFor(l.tMs, rule) === null && gridFor(l.hardMs, rule) !== null ? l.hardMs : l.tMs;
  }
  function startTimes(l, rule, kind) {
    const launchMs = startOf(l, rule);
    if (!l.gap)
      return { launchMs, officialMs: gridFor(launchMs, rule), errMs: 0 };
    const { fromMs, earliestMs, latestMs } = l.gap;
    const from = kind === "circuit" ? fromMs : earliestMs;
    const errMs = Math.max(0, latestMs - from) / 2;
    if (rule === "launch")
      return { launchMs, officialMs: launchMs, errMs };
    const step = rule === "halfMinute" ? 30000 : 60000;
    const lo = Math.ceil((from - GRID_LATE_MS) / step) * step;
    const hi = latestMs + GRID_EARLY_MS;
    if (errMs < 2000)
      return { launchMs, officialMs: gridFor(launchMs, rule), errMs };
    if (lo > hi || lo + step <= hi)
      return { launchMs, officialMs: null, errMs };
    const near = launchMs >= lo - GRID_EARLY_MS && launchMs <= lo + GRID_LATE_MS;
    return { launchMs: near ? launchMs : Math.max(from, lo), officialMs: lo, errMs };
  }
  function chooseLaunchStand(zone, st, rule, kind) {
    const own = startTimes(st.launch, rule, kind);
    if (own.errMs >= 2000)
      return st;
    const tn = startOf(st.launch, rule);
    const gn = gridFor(tn, rule);
    let pick = st;
    for (let k = zone.length - 1;k >= 0; k--) {
      const z = zone[k];
      if (z === st || !z.launch)
        continue;
      const l = z.launch;
      if (rule === "launch") {
        if (tn - l.tMs < 15000 && l.accel > 2.5)
          pick = z;
        continue;
      }
      const tk = startOf(l, rule);
      const gk = gridFor(tk, rule);
      if (gk === null)
        continue;
      if (gn !== null) {
        if (gk !== gn)
          break;
        if (tk >= gk)
          pick = z;
        continue;
      }
      const halt = st.t1 - st.t0;
      const since = tn - tk;
      if (since < 45000 && (halt < 20000 || l.accel > 2) || since < 120000 && l.accel > 3)
        pick = z;
    }
    return pick;
  }
  function gapLaunch(st, fromMs, first, rise, lagMs) {
    const d = haversineM(st, first);
    const v = Math.max(1, first.speedMs);
    let back = d / v + Math.min(d / v, v / 8);
    if (first.speedMs < 8 && rise > 1)
      back = first.speedMs / rise + lagMs / 1000;
    const fastest = d < 114 ? Math.sqrt(2 * d / 7) : d / 40 + 2.9;
    const slowest = 1.5 * d / 12 + 6;
    const clamp = (ms) => Math.min(first.tMs, Math.max(fromMs, ms));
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
        toMs: first.tMs
      }
    };
  }
  function estimateLaunch(buf, st, gapMs, lagMs) {
    const { s } = buf;
    const n = s.length;
    const i0 = Math.max(0, lowerBound(n, (j) => s[j].tMs, st.t1 - 1000));
    let hi = i0;
    let peak = i0;
    while (hi < n && s[hi].speedMs < 2.2) {
      if (s[hi].speedMs > s[peak].speedMs)
        peak = hi;
      hi++;
    }
    if (hi >= n)
      hi = peak;
    let lo = hi;
    while (lo > 0 && s[lo - 1].tMs >= st.t0 && s[lo - 1].speedMs >= 0.8 && s[lo].tMs - s[lo - 1].tMs <= gapMs)
      lo--;
    const first = s[lo];
    if (lo > 0 && first.tMs - s[lo - 1].tMs > gapMs) {
      const j = Math.min(n - 1, lowerBound(n, (k) => s[k].tMs, first.tMs + 500));
      const rise = (s[j].speedMs - first.speedMs) / ((s[j].tMs - first.tMs) / 1000 || 1);
      return gapLaunch(st, s[lo - 1].tMs, first, rise, lagMs);
    }
    let top = 0;
    for (let k = lo;k < n && s[k].tMs - first.tMs < 2500; k++) {
      if (s[k].speedMs < top * 0.6)
        break;
      top = Math.max(top, s[k].speedMs);
    }
    const vFit = Math.min(4.5, 0.8 * top);
    let m = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (let k = lo;k < n; k++) {
      const x = (s[k].tMs - first.tMs) / 1000;
      if (m >= 2 && (s[k].speedMs > vFit || x > 1.5))
        break;
      if (k > lo && (s[k].tMs - s[k - 1].tMs > gapMs || s[k].speedMs < 0.5))
        break;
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
    const t0 = first.tMs + -(sy - slope * sx) / m / slope * 1000 - lagMs;
    const lower = Math.max(st.t0, first.tMs - 2500);
    const hardMs = Math.round(Math.min(first.tMs, Math.max(lower, t0)));
    const soft = softRoll(s, st, hardMs, lagMs);
    return { tMs: soft === null ? hardMs : soft, hardMs, accel: slope, inGap: false };
  }
  function softRoll(s, st, hardMs, lagMs) {
    const at = (j) => s[j].tMs;
    const iH = lowerBound(s.length, at, hardMs);
    const iB = lowerBound(s.length, at, Math.max(st.t0, hardMs - 14000));
    const iE = lowerBound(s.length, at, hardMs - 4000);
    if (iE - iB < 10)
      return null;
    let mean = 0;
    for (let k = iB;k < iE; k++)
      mean += s[k].speedMs;
    mean /= iE - iB;
    let sd = 0;
    for (let k = iB;k < iE; k++)
      sd += (s[k].speedMs - mean) ** 2;
    const limit = mean + Math.max(0.06, 1.5 * Math.sqrt(sd / (iE - iB)));
    let k0 = iH;
    for (let k = iH - 1;k >= iE; k--) {
      let sum = 0;
      let cnt = 0;
      for (let j = k;j < iH && s[j].tMs - s[k].tMs <= 300; j++) {
        sum += s[j].speedMs;
        cnt++;
      }
      if (sum / cnt < limit)
        break;
      k0 = k;
    }
    if (iH - k0 < 5 || s[iH].tMs - s[k0].tMs < 300)
      return null;
    let m = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let dist = 0;
    for (let k = k0;k < iH; k++) {
      const x = (s[k].tMs - s[k0].tMs) / 1000;
      m++;
      sx += x;
      sy += s[k].speedMs;
      sxx += x * x;
      sxy += x * s[k].speedMs;
      dist += s[k].speedMs * (s[k + 1 < s.length ? k + 1 : k].tMs - s[k].tMs) / 1000;
    }
    const slope = (m * sxy - sx * sy) / (m * sxx - sx * sx);
    if (dist < 0.3 || !(slope > 0.05))
      return null;
    const t0 = s[k0].tMs - (sy - slope * sx) / m / slope * 1000 - 2 * lagMs;
    return Math.round(Math.min(hardMs, Math.max(t0, s[k0].tMs - 1000, st.t0)));
  }
  function travelDir(buf, i) {
    const s = buf.s[i];
    if (s.speedMs > 1.5 && Number.isFinite(s.headingDeg))
      return s.headingDeg;
    const f = toLocal(s.lat, s.lon);
    for (let k = i - 1;k >= 0 && s.tMs - buf.s[k].tMs < 15000; k--) {
      const dx = -f.x(buf.s[k].lon);
      const dy = -f.y(buf.s[k].lon, buf.s[k].lat);
      if (dx * dx + dy * dy > 9)
        return vecHeadingDeg(dx, dy);
    }
    return null;
  }
  function createGateWatcher(gate, buf, typDt, noseM, maxLateralM = 0) {
    const reachM = Math.max(gate.halfWidthM, maxLateralM);
    const f = toLocal(gate.lat, gate.lon);
    const gx = (i) => f.x(buf.s[i].lon);
    const gy = (i) => f.y(buf.s[i].lon, buf.s[i].lat);
    let sleepUntil = -Infinity;
    let blockUntil = -Infinity;
    let pending = null;
    const accept = (c) => {
      pending = null;
      if (!c || c.lateralM > reachM)
        return null;
      c.wide = c.lateralM > gate.halfWidthM;
      if (!c.wide)
        blockUntil = c.tMs + 3000;
      return c;
    };
    function step(i) {
      if (i < 1)
        return null;
      const p = buf.s[i - 1];
      const q = buf.s[i];
      const dt = q.tMs - p.tMs;
      const gapMs = Math.max(500, 2.6 * typDt());
      if (pending) {
        if (dt > gapMs)
          return accept(refine(buf, i - 1, pending, gate, f, noseM, gapMs));
        if (q.tMs - pending.tMs >= REFINE_AFTER_MS)
          return accept(refine(buf, i, pending, gate, f, noseM, gapMs));
        return null;
      }
      const wide = dt > Math.max(1000, gapMs);
      if (!wide && q.tMs < sleepUntil)
        return null;
      const x1 = gx(i);
      const y1 = gy(i);
      const r1 = Math.hypot(x1, y1);
      if (wide) {
        sleepUntil = -Infinity;
        return q.tMs < blockUntil ? null : accept(gapCrossing(i));
      }
      if (r1 > 400) {
        sleepUntil = q.tMs + (r1 - 300) / 90 * 1000;
        return null;
      }
      if (r1 > gate.halfWidthM + 120 || q.tMs < blockUntil || q.speedMs < 0.5)
        return null;
      const d1 = travelDir(buf, i);
      const d0 = travelDir(buf, i - 1);
      if (d1 === null || d0 === null)
        return null;
      const x0 = gx(i - 1);
      const y0 = gy(i - 1);
      let dir;
      let a0;
      let a1;
      if (gate.headingDeg !== null) {
        if (angleDiffDeg(d1, gate.headingDeg) > 80)
          return null;
        dir = gate.headingDeg;
        a0 = along(x0, y0, dir);
        a1 = along(x1, y1, dir);
      } else {
        a0 = along(x0, y0, d0);
        a1 = along(x1, y1, d1);
        dir = vecHeadingDeg(Math.sin(d0 * RAD2) + Math.sin(d1 * RAD2), Math.cos(d0 * RAD2) + Math.cos(d1 * RAD2));
      }
      if (!(a0 < 0 && a1 >= 0))
        return null;
      const cr = Math.abs(x1 * Math.cos(dir * RAD2) - y1 * Math.sin(dir * RAD2));
      if (cr > reachM + 5)
        return null;
      pending = { tMs: p.tMs + dt * -a0 / (a1 - a0), dir };
      if (q.tMs - pending.tMs >= REFINE_AFTER_MS)
        return accept(refine(buf, i, pending, gate, f, noseM, gapMs));
      return null;
    }
    function gapCrossing(i) {
      const p = buf.s[i - 1];
      const q = buf.s[i];
      const T = (q.tMs - p.tMs) / 1000;
      if (T > 60)
        return null;
      const x0 = gx(i - 1);
      const y0 = gy(i - 1);
      const x1 = gx(i);
      const y1 = gy(i);
      const cx = x1 - x0;
      const cy = y1 - y0;
      const chord = Math.hypot(cx, cy);
      if (chord < 10)
        return null;
      const chordDir = vecHeadingDeg(cx, cy);
      const r0 = Math.hypot(x0, y0);
      const r1 = Math.hypot(x1, y1);
      const driven = buf.odo[i] - buf.odo[i - 1];
      if (r0 + r1 > Math.max(chord, Math.min(driven, 1.6 * chord)) * 1.1 + 10)
        return null;
      const lateral = Math.abs(x0 * cy - y0 * cx) / chord;
      if (lateral > Math.max(gate.halfWidthM, 0.3 * chord))
        return null;
      const d0 = p.speedMs > 1.5 ? p.headingDeg : chordDir;
      if (gate.headingDeg !== null) {
        if (angleDiffDeg(chordDir, gate.headingDeg) > 90)
          return null;
        if (along(x0, y0, gate.headingDeg) >= 0 || along(x1, y1, gate.headingDeg) < 0)
          return null;
      } else {
        const d1 = q.speedMs > 1.5 ? q.headingDeg : chordDir;
        if (along(x0, y0, d0) >= 0 || along(x1, y1, d1) < 0)
          return null;
        if (along(x0, y0, chordDir) >= 0 || along(x1, y1, chordDir) < 0)
          return null;
      }
      const D = r0 + r1;
      const target = r0;
      const v0 = p.speedMs;
      const v1 = q.speedMs;
      const pos = (u) => {
        const u2 = u * u;
        const u3 = u2 * u;
        return (u3 - 2 * u2 + u) * T * v0 + (3 * u2 - 2 * u3) * D + (u3 - u2) * T * v1;
      };
      let lo = 0;
      let hi = 1;
      for (let k = 1;k <= 40; k++) {
        if (pos(k / 40) >= target) {
          hi = k / 40;
          lo = (k - 1) / 40;
          break;
        }
      }
      for (let k = 0;k < 20; k++) {
        const mid = (lo + hi) / 2;
        if (pos(mid) < target)
          lo = mid;
        else
          hi = mid;
      }
      const t = p.tMs + hi * T * 1000;
      const v = Math.max(1, (pos(Math.min(1, hi + 0.01)) - pos(Math.max(0, hi - 0.01))) / (0.02 * T));
      return {
        tMs: Math.round(t - noseM / v * 1000),
        v,
        lateralM: Math.min(lateral, gate.halfWidthM),
        dirDeg: chordDir,
        hAccM: Math.max(p.hAccM, q.hAccM),
        poorFix: p.fixType < 3 || q.fixType < 3,
        inGap: true,
        gapErrMs: Math.min(80 * T, 0.5 * (t - p.tMs), Infinity) + 50,
        odo: buf.odo[i - 1] + driven * Math.min(1, target / D),
        wide: false
      };
    }
    function force() {
      if (!pending)
        return null;
      return accept(refine(buf, buf.s.length - 1, pending, gate, f, noseM, Math.max(500, 2.6 * typDt())));
    }
    function reset() {
      pending = null;
      sleepUntil = blockUntil = -Infinity;
    }
    return { step, force, reset };
  }
  function along(x, y, dir) {
    return x * Math.sin(dir * RAD2) + y * Math.cos(dir * RAD2);
  }
  function refine(buf, iEnd, pend, gate, f, noseM, gapMs) {
    const { s } = buf;
    let k0 = iEnd;
    while (k0 > 0 && (s[k0].tMs > pend.tMs || s[k0 - 1].tMs >= pend.tMs - REFINE_BEFORE_MS) && (s[k0].tMs - s[k0 - 1].tMs <= gapMs || s[k0].tMs > pend.tMs))
      k0--;
    const n = iEnd - k0 + 1;
    const v = [];
    const S = [];
    let sum = 0;
    let wsum = 0;
    for (let j = 0;j < n; j++) {
      const q = s[k0 + j];
      const cos = q.speedMs > 1.5 && Number.isFinite(q.headingDeg) ? Math.cos((q.headingDeg - pend.dir) * RAD2) : 1;
      v.push(q.speedMs * cos);
      S.push(j ? S[j - 1] + (v[j - 1] + v[j]) / 2 * ((q.tMs - s[k0 + j - 1].tMs) / 1000) : 0);
      const a = along(f.x(q.lon), f.y(q.lon, q.lat), pend.dir);
      const w = 1 / Math.max(0.5, q.hAccM || 0.5) ** 2;
      sum += w * (a - S[j]);
      wsum += w;
    }
    const b = sum / wsum;
    let j = 0;
    while (j < n - 2 && S[j + 1] + b < 0)
      j++;
    let t;
    let vt;
    if (n < 2) {
      t = pend.tMs;
      vt = Math.max(0.5, v[0]);
    } else {
      const h = (s[k0 + j + 1].tMs - s[k0 + j].tMs) / 1000;
      const acc = (v[j + 1] - v[j]) / h;
      const need = -(S[j] + b);
      let tau = need / Math.max(0.5, (v[j] + v[j + 1]) / 2);
      for (let r = 0;r < 4; r++) {
        const vv = v[j] + acc * tau;
        if (vv < 0.3)
          break;
        tau -= (v[j] * tau + acc * tau * tau / 2 - need) / vv;
      }
      if (!Number.isFinite(tau) || tau < -1 || tau > h + 1)
        tau = (pend.tMs - s[k0 + j].tMs) / 1000;
      t = s[k0 + j].tMs + tau * 1000;
      vt = Math.max(0.5, v[j] + acc * Math.max(0, Math.min(h, tau)));
    }
    const i1 = Math.min(k0 + n - 1, Math.max(1, lowerBound(iEnd + 1, (m) => s[m].tMs, t, k0)));
    const i0 = Math.max(0, i1 - 1);
    const P = s[i0];
    const Q = s[i1];
    const span = Q.tMs - P.tMs || 1;
    const u = Math.max(0, Math.min(1, (t - P.tMs) / span));
    const x = f.x(P.lon + (Q.lon - P.lon) * u);
    const y = f.y(0, P.lat + (Q.lat - P.lat) * u);
    const inGap = span > gapMs;
    return {
      tMs: Math.round(t - noseM / vt * 1000),
      v: vt,
      lateralM: Math.abs(x * Math.cos(pend.dir * RAD2) - y * Math.sin(pend.dir * RAD2)),
      dirDeg: pend.dir,
      hAccM: Math.max(P.hAccM, Q.hAccM),
      poorFix: P.fixType < 3 || Q.fixType < 3,
      inGap,
      gapErrMs: inGap ? 0.05 * span : 0,
      odo: buf.odo[i0] + (buf.odo[i1] - buf.odo[i0]) * u,
      wide: false
    };
  }

  // src/lib/stages/ubx.ts
  var WEEK_MS = 604800000;
  var GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
  var MAX_LEN = 1024;
  var MAX_PENDING = 1500;
  function createUbxDecoder() {
    let buf = new Uint8Array(4096);
    let start = 0;
    let end = 0;
    let frames = 0;
    let badChecksums = 0;
    let dropped = 0;
    let anchor = null;
    let recent = [];
    let pending = [];
    const reset = () => {
      start = end = 0;
      frames = badChecksums = dropped = 0;
      anchor = null;
      recent = [];
      pending = [];
    };
    const append = (chunk) => {
      if (end + chunk.length > buf.length) {
        const rest = end - start;
        const need = rest + chunk.length;
        const next = need > buf.length ? new Uint8Array(need * 2) : buf;
        next.set(buf.subarray(start, end), 0);
        buf = next;
        start = 0;
        end = rest;
      }
      buf.set(chunk, end);
      end += chunk.length;
    };
    const emit = (s, out) => {
      if (recent.indexOf(s.tMs) >= 0) {
        dropped++;
        return;
      }
      recent.push(s.tMs);
      if (recent.length > 32)
        recent.shift();
      out.push(s);
    };
    const push = (chunk) => {
      append(chunk);
      const out = [];
      while (end - start >= 2) {
        if (buf[start] !== 181 || buf[start + 1] !== 98) {
          start++;
          continue;
        }
        if (end - start < 6)
          break;
        const cls = buf[start + 2];
        const id = buf[start + 3];
        const len = buf[start + 4] | buf[start + 5] << 8;
        const isPvt = cls === 1 && id === 7;
        if (len > MAX_LEN || isPvt && (len < 84 || len > 100)) {
          start++;
          continue;
        }
        if (end - start < len + 8)
          break;
        const p = start + 6;
        let a = 0;
        let b = 0;
        for (let k = start + 2;k < p + len; k++) {
          a = a + buf[k] & 255;
          b = b + a & 255;
        }
        if (a !== buf[p + len] || b !== buf[p + len + 1]) {
          badChecksums++;
          start++;
          continue;
        }
        if (isPvt) {
          frames++;
          const { s, iTow, dated } = readPvt(buf, p);
          if (dated) {
            anchor = { tMs: s.tMs, iTow };
            for (const q of pending) {
              q.s.tMs = s.tMs - towDelta(q.iTow, iTow);
              emit(q.s, out);
            }
            pending = [];
            emit(s, out);
          } else if (anchor) {
            s.tMs = anchor.tMs + towDelta(anchor.iTow, iTow);
            anchor = { tMs: s.tMs, iTow };
            emit(s, out);
          } else {
            pending.push({ s, iTow });
            if (pending.length > MAX_PENDING) {
              pending.shift();
              dropped++;
            }
          }
        }
        start = p + len + 2;
      }
      if (start === end)
        start = end = 0;
      return out;
    };
    return { push, reset, stats: () => ({ frames, badChecksums, dropped }) };
  }
  function towDelta(a, b) {
    let d = b - a;
    if (d < -WEEK_MS / 2)
      d += WEEK_MS;
    if (d > WEEK_MS / 2)
      d -= WEEK_MS;
    return d;
  }
  function readPvt(d, p) {
    const dv = new DataView(d.buffer, d.byteOffset + p, 84);
    const iTow = dv.getUint32(0, true);
    const year = dv.getUint16(4, true);
    const month = dv.getUint8(6);
    const day = dv.getUint8(7);
    const hour = dv.getUint8(8);
    const min = dv.getUint8(9);
    const sec = dv.getUint8(10);
    const valid = dv.getUint8(11);
    const dated = (valid & 3) === 3 && year >= 2015 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && min <= 59 && sec <= 60;
    const tMs = dated ? Date.UTC(year, month - 1, day, hour, min, sec) + Math.round(dv.getInt32(16, true) / 1e6) : 0;
    const rawFix = dv.getUint8(20);
    const fixOk = (dv.getUint8(21) & 1) !== 0;
    const fixType = rawFix > 4 || rawFix >= 2 && !fixOk ? 0 : rawFix;
    return {
      iTow,
      dated,
      s: {
        tMs,
        lat: dv.getInt32(28, true) / 1e7,
        lon: dv.getInt32(24, true) / 1e7,
        speedMs: dv.getInt32(60, true) / 1000,
        headingDeg: dv.getInt32(64, true) / 1e5,
        heightM: dv.getInt32(36, true) / 1000,
        hAccM: dv.getUint32(40, true) / 1000,
        sAccMs: dv.getUint32(68, true) / 1000,
        numSv: dv.getUint8(23),
        fixType,
        timeValid: dated && (valid & 4) !== 0
      }
    };
  }

  // src/lib/stages/bridge.ts
  function createStageBridge() {
    let engine = null;
    const decoder = createUbxDecoder();
    let half = "";
    const guard = (fn) => {
      try {
        return fn();
      } catch (e) {
        return JSON.stringify({ error: e instanceof Error ? e.message : String(e) });
      }
    };
    const need = () => {
      if (!engine)
        throw new Error("configure() fehlt");
      return engine;
    };
    const strip = (ev) => JSON.stringify(ev.map((e) => e.type === "run" ? { type: e.type, run: { ...e.run, samples: [] } } : e));
    return {
      configure: (json) => guard(() => {
        const cfg = JSON.parse(json);
        if (!cfg || !cfg.rally || !Array.isArray(cfg.rally.stages) || !Array.isArray(cfg.courses))
          throw new Error("Ungültige Konfiguration");
        const next = new StageEngine(cfg);
        decoder.reset();
        half = "";
        engine = next;
        return JSON.stringify(engine.snapshot());
      }),
      pushHex: (hex) => guard(() => {
        const eng = need();
        const clean = half + hex.replace(/[^0-9a-fA-F]/g, "");
        const n = clean.length >> 1;
        half = clean.length % 2 ? clean[clean.length - 1] : "";
        const bytes = new Uint8Array(n);
        for (let i = 0;i < n; i++)
          bytes[i] = parseInt(clean.substr(2 * i, 2), 16);
        return strip(eng.push(decoder.push(bytes)));
      }),
      flush: () => guard(() => strip(need().flush())),
      snapshot: () => guard(() => JSON.stringify(need().snapshot()))
    };
  }
  globalThis.StageBridge = createStageBridge();
})();

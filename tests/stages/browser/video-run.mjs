// Browser-Test für Videoexport und IndexedDB.
//   bun tests/stages/browser/video-run.mjs [Ausgabeordner] [--stills]
// Braucht google-chrome/chromium und ffmpeg. Beendet sich mit Code 1 bei Fehlern.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const outDir =
  process.argv[2] && !process.argv[2].startsWith("--")
    ? process.argv[2]
    : mkdtempSync(join(tmpdir(), "wpvideo-"));
const stillsOnly = process.argv.includes("--stills");
mkdirSync(outDir, { recursive: true });
const here = import.meta.dir;
const chrome = ["google-chrome", "chromium", "chrome"].map((x) => Bun.which(x)).find(Boolean);
if (!chrome || !Bun.which("ffmpeg")) throw new Error("google-chrome und ffmpeg werden gebraucht.");

const sh = (...a) => {
  const r = Bun.spawnSync(a);
  if (r.exitCode) throw new Error(`${a[0]}: ${r.stderr.toString().slice(-800)}`);
  return r.stdout.toString();
};
const clip = (name, size, fps, dur, extra = []) => {
  const f = join(outDir, name);
  // Bildnummer als 12 Bit im mittleren Drittel, auch im 9:16-Ausschnitt sichtbar, lesbar nach jeder Kompression.
  const bits = Array.from(
    { length: 12 },
    (_, i) =>
      `drawbox=x=iw*${(0.35 + i * 0.025).toFixed(3)}:y=ih*0.36:w=iw*0.025:h=ih*0.08:c=black:t=fill,drawbox=x=iw*${(0.35 + i * 0.025).toFixed(3)}:y=ih*0.36:w=iw*0.025:h=ih*0.08:c=white:t=fill:enable='mod(floor(n/${2 ** i}),2)'`,
  ).join(",");
  sh(
    "ffmpeg",
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=s=${size}:r=${fps}:d=${dur}`,
    "-f",
    "lavfi",
    "-i",
    `aevalsrc='if(between(mod(t,5),2,2.1),sin(2*PI*1000*t),0)':s=48000:d=${dur}`,
    "-vf",
    `eq=brightness=-0.2:saturation=0.5,${bits},drawtext=text='%{pts\\:hms}':fontsize=h*0.05:x=(w-tw)/2:y=h*0.47:fontcolor=white:box=1:boxcolor=black`,
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-bf",
    "3",
    "-g",
    "90",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    ...extra,
    f,
  );
};

const built = await Bun.build({
  entrypoints: [join(here, "video-harness.mjs")],
  target: "browser",
  minify: false,
});
if (!built.success) throw new Error(built.logs.join("\n"));
const js = await built.outputs[0].text();

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  maxRequestBodySize: 2 ** 31,
  idleTimeout: 120,
  async fetch(req) {
    const p = decodeURIComponent(new URL(req.url).pathname);
    if (p === "/")
      return new Response(readFileSync(join(here, "video.html")), {
        headers: { "content-type": "text/html" },
      });
    if (p === "/harness.js")
      return new Response(js, { headers: { "content-type": "text/javascript" } });
    const m = /^\/(work|save)\/([\w.-]+)$/.exec(p);
    if (m?.[1] === "work") return new Response(Bun.file(join(outDir, m[2])));
    if (m) {
      await Bun.write(join(outDir, m[2]), await req.arrayBuffer());
      return new Response("ok");
    }
    return new Response("", { status: 404 });
  },
});

// Chrome direkt über das DevTools-Protokoll, ohne zusätzliche Abhängigkeit.
const profile = mkdtempSync(join(tmpdir(), "wpchrome-"));
const proc = Bun.spawn(
  [
    chrome,
    "--headless=new",
    "--no-sandbox",
    "--no-first-run",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdout: "ignore", stderr: "ignore" },
);
let port = "";
for (let i = 0; i < 100 && !port; i++) {
  await Bun.sleep(100);
  try {
    port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0];
  } catch {}
}
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(
  (t) => t.type === "page",
);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) waiting.get(m.id)?.(m);
};
const cdp = (method, params = {}) =>
  new Promise((res) => (waiting.set(++id, res), ws.send(JSON.stringify({ id, method, params }))));
const ev = async (expression) => {
  // Zeitgrenze: Ein Stillstand im Export soll als Fehler erscheinen, nicht als Hänger.
  let timer;
  const late = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error(`Zeitüberschreitung: ${expression}`)), 240_000);
  });
  const run = cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  const r = (await Promise.race([run, late]).finally(() => clearTimeout(timer))).result;
  if (r.exceptionDetails)
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const open = async () => {
  await cdp("Page.navigate", { url: `http://127.0.0.1:${server.port}/` });
  for (let i = 0; i < 200; i++) {
    await Bun.sleep(50);
    if (await ev("!!globalThis.T?.ready").catch(() => false)) return;
  }
  throw new Error("Testseite lädt nicht.");
};

let failed = 0;
const check = (name, ok, info = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FEHLER"} ${name}`, info);
};
const probe = (f) => {
  const j = JSON.parse(
    sh(
      "ffprobe",
      "-v",
      "error",
      "-count_packets",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      join(outDir, f),
    ),
  );
  const v = j.streams.find((s) => s.codec_type === "video");
  const a = j.streams.find((s) => s.codec_type === "audio");
  return {
    v: `${v.codec_name} ${v.width}x${v.height} ${v.avg_frame_rate}`,
    frames: +v.nb_read_packets,
    dur: +j.format.duration,
    a: a?.codec_name ?? null,
    aDur: +(a?.duration ?? 0),
    aStart: +(a?.start_time ?? 0),
  };
};

try {
  await open();
  const stills = async () => {
    for (const [n, w, h, at, o] of [
      ["still-169-run.png", 1920, 1080, 95, {}],
      ["still-169-bright.png", 1920, 1080, 178, { bright: true }],
      ["still-169-pre.png", 1920, 1080, "pre", {}],
      ["still-169-split.png", 1920, 1080, "split", {}],
      ["still-169-finish.png", 1920, 1080, "finish", {}],
      [
        "still-169-solo-720.png",
        1280,
        720,
        60,
        { solo: true, title: "Sehr langer Prüfungsname Oberholz–Niederdorf–Waldhütte" },
      ],
      ["still-916-run.png", 1080, 1920, 95, {}],
      ["still-916-finish.png", 1080, 1920, "finish", { bright: true }],
      ["still-green.png", 1920, 1080, 95, { style: { backdrop: "panels" } }],
      ["still-side-169.png", 1920, 1080, 95, { side: true }],
      ["still-side-916.png", 1080, 1920, 95, { side: true }],
      ["still-4k.png", 3840, 2160, 95, {}],
    ])
      console.log(
        n,
        await ev(
          `T.still(${JSON.stringify(n)},${w},${h},${JSON.stringify(at)},${JSON.stringify(o)})`,
        ),
      );
  };
  await stills();
  if (!stillsOnly) {
    clip("a.mp4", "1920x1080", "30000/1001", 42);
    clip("b.mp4", "1280x720", "25", 40);
    console.log("Läufe", await ev("T.info()"));
    console.log("Unterstützung", await ev("T.support()"));
    const FA = 30000 / 1001;

    const s1 = await ev(`T.stage("out-169.mp4","a.mp4")`);
    const p1 = probe("out-169.mp4");
    console.log(s1, p1);
    check(
      "16:9 Export H.264 + AAC, Ton gleich lang",
      p1.v.startsWith("h264 1920x1080") && p1.a === "aac" && Math.abs(p1.aDur - p1.dur) < 0.1,
    );
    check(
      "Bildzahl und Dauer",
      p1.frames === s1.frames && Math.abs(p1.dur - s1.durationMs / 1000) < 0.05,
    );
    check("Fortschritt steigt bis 1", s1.monotone && s1.lastProgress === 1);
    const c1 = await ev(`T.checkSync("a.mp4",${FA})`);
    console.table(c1);
    check(
      "Einblendung bildgenau (±1 Bild)",
      c1.every((x) => Math.abs(x.best) <= 1 && x.bare > 2 * x.err),
    );
    check(
      "Bilder an der richtigen Stelle (±1 Bild)",
      c1.every((x) => Math.abs(x.shiftFrames) <= 1),
    );
    // Piepton muss zur Bildnummer passen: Pieptöne bei 2, 7, 12 … s der Quelle.
    const pcm = new Float32Array(
      Bun.spawnSync([
        "ffmpeg",
        "-v",
        "error",
        "-i",
        join(outDir, "out-169.mp4"),
        "-ac",
        "1",
        "-ar",
        "48000",
        "-f",
        "f32le",
        "-",
      ]).stdout.buffer.slice(0),
    );
    const start = c1[0].k / FA - c1[0].t;
    const on = pcm.findIndex((v) => Math.abs(v) > 0.3) / 48000 + p1.aStart;
    const src = start + on;
    const beep = Math.round((src - 2) / 5) * 5 + 2;
    check(
      "Ton synchron zum Bild (< 1 Bild)",
      Math.abs(src - beep) < 1 / FA,
      `${((src - beep) * 1000).toFixed(1)} ms`,
    );

    const s2 = await ev(`T.stage("out-916.mp4","a.mp4",{aspect:"9:16"})`);
    console.log(s2, probe("out-916.mp4"));
    const c2 = await ev(`T.checkSync("a.mp4",${FA})`);
    check(
      "9:16 bildgenau, 1080x1920",
      s2.width === 1080 && s2.height === 1920 && c2.every((x) => Math.abs(x.best) <= 1),
      JSON.stringify(c2.map((x) => x.best)),
    );
    const s3 = await ev(`T.stage("out-720p25.mp4","a.mp4",{shortSide:720,maxFps:15,audio:false})`);
    const p3 = probe("out-720p25.mp4");
    check(
      "720p, 15 Bilder/s, ohne Ton",
      p3.v.startsWith("h264 1280x720") && Math.abs(p3.frames / p3.dur - 15) < 0.3 && !p3.a,
      JSON.stringify(p3),
    );

    clip("rot0.mp4", "1920x1080", "30", 42);
    sh(
      "ffmpeg",
      "-y",
      "-v",
      "error",
      "-display_rotation",
      "90",
      "-i",
      join(outDir, "rot0.mp4"),
      "-c",
      "copy",
      join(outDir, "rot.mp4"),
    );
    await ev(`T.stage("out-rot.mp4","rot.mp4")`);
    check("Hochkant über Drehungs-Metadaten", probe("out-rot.mp4").v.startsWith("h264 1080x1920"));

    const g = await ev(`T.overlayOnly("out-green.mp4")`);
    check(
      "Nur Einblendung auf Grün",
      probe("out-green.mp4").frames === g.frames,
      JSON.stringify(g),
    );

    for (const [align, dir] of [
      ["distance", "horizontal"],
      ["launch", "horizontal"],
      ["distance", "vertical"],
    ]) {
      const n = `out-side-${align}-${dir}.mp4`;
      const r = await ev(`T.side("${n}","a.mp4","b.mp4",{align:"${align}",direction:"${dir}"})`);
      const c = await ev(`T.checkSide("${align}",${FA},25,${dir === "vertical"})`);
      console.log(r, JSON.stringify(c));
      check(
        `Zwei Videos ${align}/${dir}: Bild B richtig (±1 Bild)`,
        c.every((x) => Math.abs(x.errB) <= 1.01),
      );
    }
    const nb = await ev(`T.withoutOpfs("out-blob.mp4","a.mp4")`);
    const pb = probe("out-blob.mp4");
    check(
      "Ohne createWritable (iOS): gleiche Datei über Blob-Stücke",
      pb.frames === s1.frames && pb.a === "aac" && nb.bytes > 8 * 1024 * 1024,
      JSON.stringify(pb),
    );
    sh(
      "ffmpeg",
      "-y",
      "-v",
      "error",
      "-i",
      join(outDir, "a.mp4"),
      "-c:v",
      "copy",
      "-c:a",
      "pcm_s16le",
      join(outDir, "pcm.mov"),
    );
    const np = await ev(`T.stage("out-pcm.mp4","pcm.mov")`);
    const pp = probe("out-pcm.mp4");
    check(
      "PCM-Ton: AAC oder stumm mit Hinweis",
      pp.a === "aac" || (pp.a === null && np.warnings.length === 1),
      JSON.stringify([pp.a, np.warnings]),
    );
    check("Abbruch", (await ev(`T.cancel("a.mp4")`)) === "AbortError");
    console.log("Fehlertexte", await ev(`T.errors("a.mp4")`));

    const st = await ev("T.store1()");
    await open(); // Neuladen = Absturz ohne Abschluss
    const s = await ev(`T.store2("${st.rec}")`);
    console.log(st, s);
    check(
      "IndexedDB: Läufe vollständig nach Neustart",
      st.persistent && s.samePoints && s.runs === 6 && s.byCourse === 2,
    );
    check(
      "IndexedDB: Rohdaten vollständig und geordnet ohne Abschluss",
      s.rawBytes === 500_003 && s.ordered && s.endedAt === null,
    );
    check(
      "IndexedDB: Verbindungsverlust überstanden",
      s.broken === 2 && s.afterLoss === 1 && s.chunkAfterLoss === 2,
    );
    check(
      "IndexedDB: Nachträge und Sicherung",
      s.official === 7 && s.label === "x" && s.r0Points > 0 && s.addedAgain.runs === 0,
    );
  }
} catch (e) {
  failed++;
  console.error(e);
} finally {
  proc.kill();
  server.stop(true);
}
console.log(failed ? `${failed} Fehler` : "Alles bestanden", outDir);
process.exit(failed ? 1 : 0);

// GPX schreiben (Insta360 Studio, Telemetry Overlay) sowie GPX/KML/KMZ des Veranstalters lesen.
import type { Course, Gate, GpsSample, RefPath, StageRun } from "../types";
import { distM, fillMotion, newId, UNKNOWN_HACC_M, UNKNOWN_SACC_MS } from "./common";
import { child, childText, descendants, escapeXml, parseXml, type XmlNode } from "./xml";

// ---------------------------------------------------------------- Schreiben

export interface GpxSegment {
  name?: string;
  samples: GpsSample[];
}

/**
 * GPX 1.1 mit gpxtpx-Tempo in m/s. Zeiten mit Millisekunden, sonst fallen 25-Hz-Punkte
 * auf dieselbe Sekunde und Insta360 rechnet falsche Tempi.
 */
export function writeGpx(
  name: string,
  segments: GpxSegment[],
  creator = "Rallye WP-Modul",
): string {
  const first = segments.find((s) => s.samples.length)?.samples[0];
  if (!first) throw new Error("Keine GPS-Daten für den GPX-Export.");
  const iso = (t: number) => new Date(Math.round(t)).toISOString();
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="${escapeXml(creator)}" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd http://www.garmin.com/xmlschemas/TrackPointExtension/v2 https://www8.garmin.com/xmlschemas/TrackPointExtensionv2.xsd">`,
    `<metadata><name>${escapeXml(name)}</name><time>${iso(first.tMs)}</time></metadata>`,
    `<trk><name>${escapeXml(name)}</name>`,
  ];
  for (const seg of segments) {
    if (!seg.samples.length) continue;
    out.push("<trkseg>");
    for (const s of seg.samples) {
      const h = Number.isFinite(s.headingDeg)
        ? `<gpxtpx:course>${(((s.headingDeg % 360) + 360) % 360).toFixed(2)}</gpxtpx:course>`
        : "";
      out.push(
        `<trkpt lat="${s.lat.toFixed(8)}" lon="${s.lon.toFixed(8)}"><ele>${(s.heightM || 0).toFixed(2)}</ele><time>${iso(s.tMs)}</time>` +
          `<extensions><gpxtpx:TrackPointExtension><gpxtpx:speed>${(s.speedMs || 0).toFixed(4)}</gpxtpx:speed>${h}</gpxtpx:TrackPointExtension></extensions></trkpt>`,
      );
    }
    out.push("</trkseg>");
  }
  out.push("</trk>", "</gpx>", "");
  return out.join("\n");
}

export const runToGpx = (run: StageRun, name = run.label ?? "WP"): string =>
  writeGpx(name, [{ samples: run.samples }]);

// ------------------------------------------------------------------- Lesen

export interface GeoPoint {
  lat: number;
  lon: number;
  ele: number | null;
  tMs: number | null;
}
export interface GeoLine {
  name: string;
  points: GeoPoint[];
}
export interface GeoWaypoint {
  name: string;
  desc: string;
  lat: number;
  lon: number;
}
export interface GeoDocument {
  name: string;
  waypoints: GeoWaypoint[];
  /** Tracks, Routen und KML-Linien mit mindestens zwei Punkten. */
  lines: GeoLine[];
}

const valid = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function gpxPoint(n: XmlNode): GeoPoint | null {
  const lat = parseFloat(n.attrs.lat);
  const lon = parseFloat(n.attrs.lon);
  if (!valid(lat, lon)) return null;
  const ele = parseFloat(childText(n, "ele") ?? "");
  const t = Date.parse(childText(n, "time") ?? "");
  return { lat, lon, ele: Number.isFinite(ele) ? ele : null, tMs: Number.isFinite(t) ? t : null };
}

function kmlCoords(text: string): GeoPoint[] {
  const out: GeoPoint[] = [];
  for (const tok of text.trim().split(/\s+/)) {
    const [lon, lat, ele] = tok.split(",").map(Number);
    if (valid(lat, lon)) out.push({ lat, lon, ele: Number.isFinite(ele) ? ele : null, tMs: null });
  }
  return out;
}

const plain = (s: string | null) =>
  (s ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export function parseGeo(text: string): GeoDocument {
  const root = parseXml(text);
  const doc: GeoDocument = { name: "", waypoints: [], lines: [] };
  const addLine = (name: string, points: Array<GeoPoint | null>) => {
    const p = points.filter((x): x is GeoPoint => x !== null);
    if (p.length >= 2) doc.lines.push({ name: name.trim(), points: p });
  };
  const gpx = child(root, "gpx");
  if (gpx) {
    const meta = child(gpx, "metadata");
    doc.name = plain(childText(gpx, "name") ?? (meta ? childText(meta, "name") : ""));
    for (const n of gpx.children) {
      if (n.name === "wpt") {
        const p = gpxPoint(n);
        if (p)
          doc.waypoints.push({
            name: plain(childText(n, "name")),
            desc: plain(childText(n, "desc") ?? childText(n, "cmt")),
            lat: p.lat,
            lon: p.lon,
          });
      } else if (n.name === "trk")
        addLine(plain(childText(n, "name")), descendants(n, "trkpt").map(gpxPoint));
      else if (n.name === "rte") {
        const pts = n.children.filter((c) => c.name === "rtept");
        addLine(plain(childText(n, "name")), pts.map(gpxPoint));
        // Benannte Routenpunkte ("WP1 Start") sind für uns Wegpunkte.
        for (const r of pts) {
          const nm = plain(childText(r, "name"));
          const p = gpxPoint(r);
          if (nm && p) doc.waypoints.push({ name: nm, desc: "", lat: p.lat, lon: p.lon });
        }
      }
    }
    return doc;
  }
  const kml = child(root, "kml") ?? root;
  if (descendants(kml, "placemark").length === 0)
    throw new Error("Keine GPX- oder KML-Daten in der Datei gefunden.");
  const d = child(kml, "document");
  doc.name = plain(d ? childText(d, "name") : "");
  // Ordnernamen mitnehmen: Veranstalter legen oft "WP 1" als Ordner mit "Start"/"Ziel" darin an.
  const walk = (n: XmlNode, folder: string) => {
    for (const c of n.children) {
      if (c.name === "folder") walk(c, plain(childText(c, "name")) || folder);
      else if (c.name === "document") walk(c, folder);
      else if (c.name === "placemark") {
        const own = plain(childText(c, "name"));
        const name =
          stageNumbers(own).length || !stageNumbers(folder).length ? own : `${folder} ${own}`;
        const desc = plain(childText(c, "description"));
        for (const pt of descendants(c, "point")) {
          const p = kmlCoords(childText(pt, "coordinates") ?? "")[0];
          if (p) doc.waypoints.push({ name, desc, lat: p.lat, lon: p.lon });
        }
        for (const ls of descendants(c, "linestring"))
          addLine(name, kmlCoords(childText(ls, "coordinates") ?? ""));
        for (const tr of descendants(c, "track")) {
          const when = tr.children.filter((x) => x.name === "when").map((x) => Date.parse(x.text));
          addLine(
            name,
            tr.children
              .filter((x) => x.name === "coord")
              .map((x, i) => {
                const [lon, lat, ele] = x.text.trim().split(/\s+/).map(Number);
                if (!valid(lat, lon)) return null;
                return {
                  lat,
                  lon,
                  ele: Number.isFinite(ele) ? ele : null,
                  tMs: Number.isFinite(when[i]) ? when[i] : null,
                };
              }),
          );
        }
      }
    }
  };
  walk(kml, "");
  return doc;
}

/** GPX, KML oder KMZ (gezipptes KML, Standard bei Google My Maps). */
export async function readGeoFile(data: ArrayBuffer | Uint8Array): Promise<GeoDocument> {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  const isZip = u8[0] === 0x50 && u8[1] === 0x4b;
  return parseGeo(new TextDecoder().decode(isZip ? await unzipKml(u8) : u8));
}

async function unzipKml(z: Uint8Array): Promise<Uint8Array> {
  const dv = new DataView(z.buffer, z.byteOffset, z.byteLength);
  // Zentralverzeichnis vom Dateiende her: Größen in den lokalen Köpfen dürfen fehlen.
  let e = z.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("Die KMZ-Datei ist beschädigt.");
  let p = dv.getUint32(e + 16, true);
  let hit: { off: number; size: number; method: number } | null = null;
  for (let i = dv.getUint16(e + 10, true); i > 0 && dv.getUint32(p, true) === 0x02014b50; i--) {
    const nl = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(z.subarray(p + 46, p + 46 + nl));
    if (/\.kml$/i.test(name) && (!hit || /(^|\/)doc\.kml$/i.test(name)))
      hit = {
        off: dv.getUint32(p + 42, true),
        size: dv.getUint32(p + 20, true),
        method: dv.getUint16(p + 10, true),
      };
    p += 46 + nl + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  if (!hit) throw new Error("In der KMZ-Datei fehlt die KML-Karte.");
  const start = hit.off + 30 + dv.getUint16(hit.off + 26, true) + dv.getUint16(hit.off + 28, true);
  const body = z.slice(start, start + hit.size);
  if (hit.method === 0) return body;
  const s = new Blob([body]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** GPX/KML-Linie mit Zeiten → Messpunkte. Leer, wenn die Linie keine Zeiten trägt. */
export function gpxToSamples(text: string): GpsSample[] {
  const root = parseXml(text);
  const pts = descendants(root, "trkpt");
  const out: GpsSample[] = [];
  let hasSpeed = pts.length > 0;
  let hasHeading = pts.length > 0;
  for (const n of pts) {
    const p = gpxPoint(n);
    if (!p || p.tMs === null || (out.length && p.tMs <= out[out.length - 1].tMs)) continue;
    // GPX 1.0 schreibt <speed> direkt, 1.1 in beliebigen Erweiterungen.
    const sp = parseFloat(descendants(n, "speed")[0]?.text ?? "");
    const hd = parseFloat(descendants(n, "course")[0]?.text ?? "");
    const sat = parseInt(descendants(n, "sat")[0]?.text ?? "", 10);
    if (Number.isNaN(sp)) hasSpeed = false;
    if (Number.isNaN(hd)) hasHeading = false;
    out.push({
      tMs: p.tMs,
      lat: p.lat,
      lon: p.lon,
      speedMs: sp || 0,
      headingDeg: hd || 0,
      heightM: p.ele ?? 0,
      hAccM: UNKNOWN_HACC_M,
      sAccMs: UNKNOWN_SACC_MS,
      numSv: sat || 0,
      fixType: 3,
      timeValid: true,
    });
  }
  fillMotion(out, hasSpeed, hasHeading);
  return out;
}

// ------------------------------------------------ WPs aus Veranstalter-Daten

export interface GeoStage {
  /** Alle WP-Nummern dieser Strecke, z. B. ["WP 1", "WP 4"] bei "WP 1/4". */
  numbers: string[];
  course: Course;
  /** Hinweise zum Prüfen, z. B. "Ziel aus dem Ende der Linie". */
  notes: string[];
}

const NUM = String.raw`\d{1,2}(?:\s*(?:[/+&,-]|und|and|et|e)\s*(?:WP|SS|SP|PS|ES)?\s*\d{1,2})*`;
const STAGE_RE = new RegExp(
  String.raw`(?:^|[^a-z])(?:WP|SS|SP|PS|ES|GP|Wertungspr(?:ü|ue)fung|Pr(?:ü|ue)fung|Stage|Sonderpr(?:ü|ue)fung|Prova(?: speciale)?|Sp(?:é|e)ciale)[\s._#-]*(${NUM})(?!\d)`,
  "i",
);

/** "SS1/4 Finish" → [1, 4]. "WP 1-4" bleibt zweideutig und zählt als 1 und 4. */
export function stageNumbers(name: string): number[] {
  const m = STAGE_RE.exec(name);
  return m ? [...new Set((m[1].match(/\d{1,2}/g) ?? []).map(Number))].filter((n) => n > 0) : [];
}

type Role = "start" | "finish" | "split" | "other" | null;

export function waypointRole(name: string): Role {
  const s = ` ${name.toLowerCase()} `;
  // Kontrollen und der Stopp-Posten NACH dem fliegenden Ziel sind keine Messlinien.
  if (
    /\b(zk|tc|co|service|regroup|regrouping|refuel|tanken|parc)\b|zeitkontrolle|time control/.test(
      s,
    )
  )
    return "other";
  if (/\bstopp?\b|\bstop[- ]?(point|kontrolle)|point stop/.test(s) && !/non[- ]?stop/.test(s))
    return "other";
  if (/ziel|finish|arriv|fine ps|\bend\b|\bff\b|\bff\d/.test(s)) return "finish";
  if (/start|partenza|d[ée]part|\bbeginn\b/.test(s)) return "start";
  if (/split|zwischen|intermed|interm[ée]d|\binter\b/.test(s)) return "split";
  return null;
}

const gate = (p: { lat: number; lon: number }): Gate => ({
  lat: p.lat,
  lon: p.lon,
  headingDeg: null,
  halfWidthM: 25,
  source: "document",
});

function refPath(points: GeoPoint[]): RefPath {
  const r: RefPath = { lat: [], lon: [], heightM: [], distM: [] };
  let d = 0;
  for (const p of points) {
    const n = r.lat.length;
    const step = n ? distM(r.lat[n - 1], r.lon[n - 1], p.lat, p.lon) : 0;
    if (n && step < 0.5) continue;
    d += step;
    r.lat.push(p.lat);
    r.lon.push(p.lon);
    r.heightM.push(p.ele ?? 0);
    r.distM.push(d);
  }
  return r;
}

/** Teil der Linie zwischen den Toren; null, wenn die Linie nicht zu den Toren passt. */
function cutLine(points: GeoPoint[], a: GeoWaypoint, b: GeoWaypoint): GeoPoint[] | null {
  const near = (q: GeoWaypoint, from: number) => {
    let bi = -1;
    let bd = 100;
    for (let i = from; i < points.length; i++) {
      const d = distM(q.lat, q.lon, points[i].lat, points[i].lon);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bi;
  };
  const i = near(a, 0);
  const j = near(b, Math.max(0, i + 1));
  return i >= 0 && j > i ? points.slice(i, j + 1) : null;
}

/**
 * WP-Vorschläge aus Karten des Veranstalters: benannte Punkte ("WP1 Start", "SS1 Finish")
 * und/oder benannte Linien ("WP 1"). Koordinaten aus Unterlagen bitte immer bestätigen lassen.
 */
export function stagesFromGeo(doc: GeoDocument, now = Date.now()): GeoStage[] {
  type Slot = {
    nums: number[];
    start?: GeoWaypoint;
    finish?: GeoWaypoint;
    splits: GeoWaypoint[];
    line?: GeoLine;
  };
  const slots: Slot[] = [];
  const slotFor = (nums: number[]) => {
    let s = slots.find((x) => x.nums.some((n) => nums.includes(n)));
    if (!s) slots.push((s = { nums: [...nums], splits: [] }));
    s.nums = [...new Set([...s.nums, ...nums])].sort((a, b) => a - b);
    return s;
  };
  for (const w of doc.waypoints) {
    const nums = stageNumbers(w.name);
    const role = waypointRole(w.name);
    if (!nums.length || !role || role === "other") continue;
    const s = slotFor(nums);
    if (role === "split") s.splits.push(w);
    else if (!s[role]) s[role] = w;
  }
  for (const l of doc.lines) {
    const nums = stageNumbers(l.name);
    if (!nums.length) continue;
    const s = slotFor(nums);
    if (!s.line) s.line = l;
  }
  const out: GeoStage[] = [];
  for (const s of slots.sort((a, b) => a.nums[0] - b.nums[0])) {
    const notes: string[] = [];
    const pts = s.line?.points;
    const start = s.start ?? (pts && { ...pts[0], name: "", desc: "" });
    const finish = s.finish ?? (pts && { ...pts[pts.length - 1], name: "", desc: "" });
    if (!start || !finish) continue;
    if (!s.start) notes.push("Start aus dem Anfang der Linie übernommen");
    if (!s.finish) notes.push("Ziel aus dem Ende der Linie übernommen");
    // Eine Linie über den ganzen Rallyetag ohne Namen passt oft trotzdem.
    let ref: GeoPoint[] | null = null;
    for (const l of s.line ? [s.line] : doc.lines) ref ??= cutLine(l.points, start, finish);
    const reference = ref && ref.length >= 3 ? refPath(ref) : null;
    const len = reference ? reference.distM[reference.distM.length - 1] : null;
    const direct = distM(start.lat, start.lon, finish.lat, finish.lon);
    const numbers = s.nums.map((n) => `WP ${n}`);
    out.push({
      numbers,
      notes,
      course: {
        id: newId("course-"),
        name: numbers.join("/"),
        kind: direct < 150 && (len ?? 0) > 1000 ? "circuit" : "sprint",
        start: gate(start),
        finish: gate(finish),
        splits: s.splits.map(gate),
        lengthM: len === null ? null : Math.round(len),
        laps: null,
        reference,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
  return out;
}

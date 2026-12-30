// ---------------------------------------------------------------------------
// Koordinaten aus Veranstaltungsunterlagen lesen: Dezimalgrad mit Punkt oder
// Komma, Grad/Minuten, Grad/Minuten/Sekunden, N/S/E/O/W vorn oder hinten,
// Google-/Apple-Maps-Links, mehrzeilige Texte mit "Start/Ziel" (de, en, fr, it).
// Im Zweifel lieber nichts liefern als einen falschen Punkt.
// ---------------------------------------------------------------------------

export interface LatLonPoint {
  lat: number;
  lon: number;
}

/** Eine Zahl mit Rolle, wie sie im Text steht. */
interface Angle {
  value: number;
  /** "lat"/"lon" aus der Himmelsrichtung, sonst null. */
  axis: "lat" | "lon" | null;
  from: number;
  to: number;
  /** Nachkommastellen bzw. Minuten vorhanden – reine Ganzzahlen sind keine Koordinate. */
  precise: boolean;
}

const LABELS: Array<[RegExp, string]> = [
  // Reihenfolge zählt: "Start Ziel…" vermeiden, längere Begriffe zuerst.
  [/zwischenzeit|split|temps\s+interm[ée]diaire|intermedio|\bZZ\s*\d*/gi, "Zwischenzeit"],
  [/\bstop\b(?:\s*kontrolle)?|\bhalt\b/gi, "Stop"],
  [/\bstart\b|\bd[ée]part\b|\bpartenza\b|\binizio\b/gi, "Start"],
  [/\bziel\b|\bfinish\b|\barriv[ée]e?\b|\barrivo\b|\bflying\s+finish\b|\bfine\b/gi, "Ziel"],
];

/** Erste Koordinate im Text, sonst null. */
export function parseCoordinate(text: string): LatLonPoint | null {
  const all = parseCoordinates(text);
  return all.length ? { lat: all[0].lat, lon: all[0].lon } : null;
}

/** Alle Koordinaten eines Textes mit Beschriftung (Start, Ziel, Zwischenzeit, Stop oder Zeilentext). */
export function parseCoordinates(
  text: string,
): Array<{ label: string | null; lat: number; lon: number }> {
  if (!text) return [];
  const src = normalize(text);
  const hits: Array<{ lat: number; lon: number; from: number; to: number }> = [];
  const rest = takeLinks(src, hits);
  takeAngles(rest, hits);
  hits.sort((a, b) => a.from - b.from);
  let prevEnd = 0;
  return hits.map((h) => {
    const label = labelFor(rest, prevEnd, h.from, h.to);
    prevEnd = h.to;
    return { label, lat: h.lat, lon: h.lon };
  });
}

/** Schreibvarianten angleichen, Länge bleibt erhalten (Positionen gelten weiter). */
function normalize(t: string): string {
  return t
    .replace(/[\u00a0\u2007\u2009\u202f\t]/g, " ")
    .replace(/[\u2212\u2010\u2011]/g, "-")
    .replace(/[\u00ba\u02da]/g, "°")
    .replace(/[\u2032\u2019\u2018\u00b4`]/g, "'")
    .replace(/[\u2033\u201d\u201c\u201e]/g, '"')
    .replace(/''/g, '" ');
}

function inRange(lat: number, lon: number): boolean {
  // 0/0 ist der klassische Platzhalter, keine WP.
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180 &&
    !(lat === 0 && lon === 0)
  );
}

// -- Links ------------------------------------------------------------------

/** Kartenlinks auswerten und durch Leerzeichen ersetzen. */
function takeLinks(
  src: string,
  hits: Array<{ lat: number; lon: number; from: number; to: number }>,
): string {
  return src.replace(/(?:https?:\/\/|geo:|(?:www\.|maps\.)[a-z])\S+/gi, (url, pos: number) => {
    const plain = url
      .replace(/%2C/gi, ",")
      .replace(/%20|\+/g, " ")
      .replace(/%C2%B0/gi, "°");
    const num = "(-?\\d{1,3}(?:\\.\\d+)?)";
    const patterns = [
      // Google: !3d/!4d ist der angetippte Ort, @ nur die Kartenmitte.
      new RegExp(`!3d${num}!4d${num}`),
      new RegExp(
        `[?&](?:q|query|ll|sll|daddr|destination|coordinate|center|mlat)=(?:loc:)?\\s*${num}\\s*,\\s*${num}`,
        "i",
      ),
      new RegExp(`/(?:place|search|dir/[^@]*?)/?${num}\\s*,\\s*${num}`, "i"),
      new RegExp(`@${num},${num}`),
      new RegExp(`^geo:${num},${num}`, "i"),
      new RegExp(`[?&]mlat=${num}&mlon=${num}`, "i"),
      new RegExp(`#map=\\d+/${num}/${num}`, "i"),
    ];
    for (const p of patterns) {
      const m = p.exec(plain);
      if (!m) continue;
      const lat = parseFloat(m[1]);
      const lon = parseFloat(m[2]);
      if (inRange(lat, lon)) {
        hits.push({ lat, lon, from: pos, to: pos + url.length });
        break;
      }
    }
    return " ".repeat(url.length);
  });
}

// -- Winkel -----------------------------------------------------------------

const DIR = "[NSEWO]";
// Dezimalkomma nur, wenn direkt Ziffern folgen und davor direkt Ziffern stehen.
const NUM = "\\d{1,3}(?:[.,]\\d+)?";
/**
 * Grad mit Zeichen (oder Himmelsrichtung), optional Minuten und Sekunden.
 * Was vor dem Treffer steht, prüft cleanStart() – Lookbehind kennt WebKit erst ab
 * iOS 16.4, ein einziger würde auf älteren Geräten das ganze Bündel lahmlegen.
 * Gruppen: 1 Richtung vorn, 2 Vorzeichen, 3 Grad, 4 Minuten, 5 Sekunden, 6 Richtung hinten.
 */
const MARKED = new RegExp(
  `(?:(${DIR})\\s*[:.]?\\s*)?([-+])?(${NUM})\\s*(?:°|deg|d(?=\\s*\\d))\\s*` +
    `(?:(\\d{1,2}(?:[.,]\\d+)?)\\s*(?:'|min|m(?=\\s*\\d)|(?=\\s*(?:${DIR}(?![A-Za-zÀ-ÿ])|$|[,;\\n])))\\s*)?` +
    `(?:(\\d{1,2}(?:[.,]\\d+)?)\\s*(?:"|sec|s(?![A-Za-z])|(?=\\s*(?:${DIR}(?![A-Za-zÀ-ÿ])|$|[,;\\n])))\\s*)?` +
    `(?:(${DIR})(?![A-Za-zÀ-ÿ]))?`,
  "gi",
);
/** Zahlen mit Himmelsrichtung, aber ohne Gradzeichen: "N 51.4321 E 6.8765", "N51 25.926". */
const LETTERED = new RegExp(
  `(${DIR})\\s*[:.]?\\s*([-+])?(${NUM})(?:[ ]+(\\d{1,2}(?:[.,]\\d+)?)(?:[ ]+(\\d{1,2}(?:[.,]\\d+)?))?)?(?![\\d])` +
    `|([-+])?(${NUM})(?:[ ]+(\\d{1,2}(?:[.,]\\d+)?)(?:[ ]+(\\d{1,2}(?:[.,]\\d+)?))?)?\\s*(${DIR})(?![A-Za-zÀ-ÿ])`,
  "gi",
);

/** Treffer darf nicht mitten in einem Wort bzw. einer Zahl beginnen. */
function cleanStart(text: string, at: number, numberStops: RegExp): boolean {
  if (at === 0) return true;
  const prev = text[at - 1];
  return /[A-Za-z]/.test(text[at]) ? !/[A-Za-zÀ-ÿ]/.test(prev) : !numberStops.test(prev);
}

function num(t: string | undefined): number {
  return t === undefined ? 0 : parseFloat(t.replace(",", "."));
}

function axisOf(d: string | undefined): "lat" | "lon" | null {
  if (!d) return null;
  return /[NS]/i.test(d) ? "lat" : "lon";
}

function makeAngle(
  dir: string | undefined,
  sign: string | undefined,
  deg: string,
  min: string | undefined,
  sec: string | undefined,
  from: number,
  to: number,
): Angle | null {
  const d = num(deg);
  const m = num(min);
  const s = num(sec);
  if (m >= 60 || s >= 60) return null;
  if (min !== undefined && /[.,]/.test(deg)) return null;
  if (sec !== undefined && min !== undefined && /[.,]/.test(min)) return null;
  // "O" ist im Deutschen Ost; im Italienischen/Französischen (Ouest/Ovest) West.
  // Rallyes westlich von Greenwich mit "O" sind so selten, dass Ost gilt.
  const neg = sign === "-" || (dir !== undefined && /[SW]/i.test(dir));
  const v = d + m / 60 + s / 3600;
  return {
    value: neg ? -v : v,
    axis: axisOf(dir),
    from,
    to,
    precise: min !== undefined || /[.,]\d{2,}/.test(deg),
  };
}

function takeAngles(
  src: string,
  hits: Array<{ lat: number; lon: number; from: number; to: number }>,
): void {
  let text = src;
  const blank = (from: number, to: number) => {
    text = text.slice(0, from) + " ".repeat(to - from) + text.slice(to);
  };
  const addPairs = (angles: Angle[]) => {
    for (let i = 0; i + 1 < angles.length; i++) {
      const a = angles[i];
      const b = angles[i + 1];
      // Ein Paar steht dicht beieinander, höchstens ein Zeilenumbruch oder "Länge:" dazwischen.
      const between = text.slice(a.to, b.from);
      if (between.length > 40 || (between.match(/\n/g) || []).length > 1) continue;
      if (a.axis !== null && a.axis === b.axis) continue;
      if (!a.precise || !b.precise) continue;
      const swap = a.axis === "lon" || b.axis === "lat";
      const lat = swap ? b.value : a.value;
      const lon = swap ? a.value : b.value;
      if (!inRange(lat, lon)) continue;
      hits.push({ lat, lon, from: a.from, to: b.to });
      i++;
    }
  };

  const collect = (re: RegExp, make: (m: RegExpExecArray) => Angle | null) => {
    const list: Angle[] = [];
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (!m[0].length) {
        re.lastIndex++;
        continue;
      }
      if (!cleanStart(text, m.index, /[\d.,]/)) {
        re.lastIndex = m.index + 1;
        continue;
      }
      const a = make(m);
      if (a) list.push(a);
    }
    addPairs(list);
    // Auch nicht gepaarte Winkel sperren: "95,4321° N 6,8765° O" darf nicht als
    // nackte Zahlen noch einmal durchgehen.
    for (const a of list) blank(a.from, a.to);
  };

  // Zuweisung der Himmelsrichtung vorn: "N 51° 25.9' E 006°…" – das E gehört
  // zur folgenden Zahl, nicht hinten an die Minuten.
  collect(MARKED, (m) => {
    let end = m.index + m[0].length;
    let dir = m[1] || m[6];
    if (m[1] && m[6]) {
      dir = m[1];
      end = m.index + m[0].lastIndexOf(m[6]);
      MARKED.lastIndex = end;
    }
    return makeAngle(dir, m[2], m[3], m[4], m[5], m.index, end);
  });
  collect(LETTERED, (m) => {
    const end = m.index + m[0].length;
    return m[1]
      ? makeAngle(m[1], m[2], m[3], m[4], m[5], m.index, end)
      : makeAngle(m[10], m[6], m[7], m[8], m[9], m.index, end);
  });

  // Nackte Dezimalzahlen: mindestens drei Nachkommastellen, damit Längen
  // ("12,45 km"), Uhrzeiten und Datumsangaben nicht passen. Mit Dezimalkomma
  // muss zwischen den Werten mehr stehen als nur ein Komma ohne Leerzeichen.
  const bare =
    /([-+]?\d{1,3})([.,])(\d{3,})(\s*[,;/|]\s*|\s+(?:und\s+|and\s+|et\s+|e\s+)?|\s*[,;]?\s*(?:l[aä]nge(?:ngrad)?|lon(?:gitude)?|lng|long)\s*[:=]?\s*)([-+]?\d{1,3})([.,])(\d{3,})(?![\d]|[.,]\d)/gi;
  let m: RegExpExecArray | null;
  while ((m = bare.exec(text))) {
    if (!cleanStart(text, m.index, /[\d.,:/-]/)) {
      bare.lastIndex = m.index + 1;
      continue;
    }
    // Tausendertrennung ("1.234 5.678") hat genau drei Stellen und ist zu grob.
    if (m[3].length === 3 && m[7].length === 3 && m[2] === "." && !/[,;]/.test(m[4])) continue;
    if (m[2] !== m[6]) continue;
    const lat = parseFloat(`${m[1]}.${m[3]}`);
    const lon = parseFloat(`${m[5]}.${m[7]}`);
    if (inRange(lat, lon)) hits.push({ lat, lon, from: m.index, to: m.index + m[0].length });
  }
}

// -- Beschriftung -----------------------------------------------------------

/** Nächstes Stichwort vor der Koordinate, sonst in derselben Zeile dahinter, sonst Zeilentext. */
function labelFor(text: string, prevEnd: number, from: number, to: number): string | null {
  const before = text.slice(prevEnd, from);
  const eolBefore = before.indexOf("\n");
  let best = -1;
  let label: string | null = null;
  for (const [re, name] of LABELS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(before))) {
      // "51.4 N 6.8 E Start⏎": das Stichwort hinter der vorigen Koordinate gehört zu dieser.
      if (prevEnd > 0 && m.index < eolBefore) continue;
      if (m.index > best) {
        best = m.index;
        label = name;
      }
    }
  }
  // Ein Stichwort weiter als zwei Zeilen entfernt gehört zu etwas anderem.
  if (label && (before.slice(best).match(/\n/g) || []).length <= 2) {
    if (label === "Zwischenzeit") {
      const no = /(\d+)\s*[:.)\-–]?\s*(?:lat\w*|breite)?\s*[:=]?\s*$/i.exec(before.slice(best));
      if (no) return `Zwischenzeit ${no[1]}`;
    }
    return label;
  }
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const eol = text.indexOf("\n", to);
  const after = text.slice(to, eol < 0 ? undefined : eol);
  if (!line.trim()) {
    for (const [re, name] of LABELS) {
      re.lastIndex = 0;
      const m = re.exec(after);
      if (m && m.index < 25 && !/\d{2}/.test(after.slice(0, m.index))) return name;
    }
  }
  const free = line
    .replace(
      /\b(?:gps|koordinaten?|coordinates?|coordonn[ée]es|coordinate|lat(?:itude)?|breite(?:ngrad)?)\b/gi,
      "",
    )
    .replace(/[\s:=,;()\-–]+$/g, "")
    .replace(/^[\s:=,;()\-–]+/g, "");
  return free.length >= 2 && free.length <= 60 && /[A-Za-zÀ-ÿ]/.test(free) ? free : null;
}

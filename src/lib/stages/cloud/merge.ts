// ---------------------------------------------------------------------------
// Zusammenführen, wenn derselbe Datensatz auf zwei Geräten geändert wurde.
// Grundlage ist die letzte gemeinsame Fassung (base): Hat nur eine Seite ein Feld
// geändert, gilt diese Änderung – egal, welche Uhr falsch geht. Erst wenn beide
// dasselbe Feld verschieden geändert haben, gewinnt die neuere Eingabe, und das
// wird gemeldet statt verschwiegen.
// ---------------------------------------------------------------------------
import { haversineM } from "../geo";
import type { ChangeKind } from "../store";
import type { Course, Gate } from "../types";

type Obj = Record<string, unknown>;
export type Side = "local" | "remote";

export interface MergeResult {
  item: Obj;
  /** Lesbare Meldungen zu Eingaben, die der neueren weichen mussten. */
  conflicts: string[];
  /** Woher Zeiten und Messpunkte eines Laufs stammen. */
  measured: Side;
}

/** Vergleichsform: Schlüssel sortiert, Zahlen und Leerwerte so, wie jsonb sie zurückgibt. */
export function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : typeof x === "string"
        ? x.replaceAll("\u0000", "")
        : x,
  );
}

const same = (a: unknown, b: unknown) => stable(a ?? null) === stable(b ?? null);
const pick = (o: Obj, keys: string[]) => keys.map((k) => o[k] ?? null);
const empty = (v: unknown) => v === null || v === undefined || v === false || v === "";

interface Ctx {
  prefer: Side;
  conflicts: string[];
}

/** Entscheidet für eine Gruppe zusammengehöriger Felder. */
function side(
  base: Obj | null,
  l: Obj,
  r: Obj,
  keys: string[],
  c: Ctx,
  report?: (kept: Obj, lost: Obj) => string | null,
): Side {
  const lv = pick(l, keys);
  const rv = pick(r, keys);
  if (same(lv, rv)) return c.prefer;
  if (base) {
    const bv = pick(base, keys);
    if (same(lv, bv)) return "remote";
    if (same(rv, bv)) return "local";
  } else {
    // Ohne gemeinsame Fassung: eine Eingabe schlägt ein leeres Feld.
    if (lv.every(empty)) return "remote";
    if (rv.every(empty)) return "local";
  }
  const text = report?.(c.prefer === "local" ? l : r, c.prefer === "local" ? r : l);
  if (text) c.conflicts.push(text);
  return c.prefer;
}

function take(out: Obj, from: Obj, keys: string[]) {
  for (const k of keys) if (from[k] !== undefined) out[k] = from[k];
}

const keysOf = (...o: Array<Obj | null>) => [
  ...new Set(o.flatMap((x) => (x ? Object.keys(x) : []))),
];

const clock = (ms: unknown) => {
  if (typeof ms !== "number") return "keine";
  const t = Math.round(ms / 100);
  return `${Math.floor(t / 600)}:${String(Math.floor((t % 600) / 10)).padStart(2, "0")},${t % 10}`;
};
const quoted = (v: unknown) => (empty(v) ? "leer" : `„${String(v)}“`);
const said = (what: string, f: (o: Obj) => string) => (kept: Obj, lost: Obj) =>
  `${what}: ${f(kept)} behalten, ${f(lost)} verworfen.`;

/** Listen mit id: je Eintrag und Feld zusammenführen; Reihenfolge von der bevorzugten Seite. */
function mergeList(base: unknown, l: unknown, r: unknown, c: Ctx, name: string): Obj[] {
  const arr = (x: unknown) => (Array.isArray(x) ? (x as Obj[]) : []);
  const map = (x: unknown) => new Map(arr(x).map((e) => [e.id as string, e]));
  const [b, lm, rm] = [map(base), map(l), map(r)];
  const first = c.prefer === "local" ? lm : rm;
  const second = c.prefer === "local" ? rm : lm;
  const out: Obj[] = [];
  for (const id of new Set([...first.keys(), ...second.keys()])) {
    const x = lm.get(id);
    const y = rm.get(id);
    const o = b.get(id);
    if (x && y) {
      const e: Obj = {};
      for (const k of keysOf(x, y, o ?? null)) {
        const s = side(o ?? null, x, y, [k], c, (kept, lost) =>
          said(`${name} ${x.number ?? ""}`.trim(), (z) => String(z[k] ?? "leer"))(kept, lost),
        );
        take(e, s === "local" ? x : y, [k]);
      }
      out.push(e);
    } else {
      // Nur auf einer Seite: neu dazugekommen, oder drüben gelöscht und hier unverändert.
      const e = (x ?? y) as Obj;
      if (!o || !same(e, o)) out.push(e);
    }
  }
  return out;
}

function mergeGate(base: Obj | null, l: Gate, r: Gate, c: Ctx, name: string): Gate {
  const [lo, ro] = [l as unknown as Obj, r as unknown as Obj];
  const out: Obj = {};
  const pos = ["lat", "lon", "source"];
  const where = (g: Obj) => `${Number(g.lat).toFixed(5)}/${Number(g.lon).toFixed(5)}`;
  take(out, side(base, lo, ro, pos, c, said(name, where)) === "local" ? lo : ro, pos);
  for (const k of keysOf(lo, ro).filter((x) => !pos.includes(x)))
    take(out, side(base, lo, ro, [k], c) === "local" ? lo : ro, [k]);
  return out as unknown as Gate;
}

const near = (a: Gate, b: Gate) => haversineM(a, b) <= 1;

function mergeCourse(base: Obj | null, l: Obj, r: Obj, c: Ctx): Obj {
  const out: Obj = {};
  const name = String(l.name ?? r.name ?? "Strecke");
  const [lc, rc] = [l as unknown as Course, r as unknown as Course];
  for (const g of ["start", "finish"] as const)
    out[g] = mergeGate(
      (base?.[g] as Obj) ?? null,
      lc[g],
      rc[g],
      c,
      `${g === "start" ? "Startlinie" : "Ziellinie"} von „${name}“`,
    );
  const s = side(base, l, r, ["reference"], c);
  const from = s === "local" ? lc : rc;
  // Der Streckenverlauf gilt nur für die Linien, mit denen er entstanden ist.
  const fits =
    near(out.start as unknown as Gate, from.start) &&
    near(out.finish as unknown as Gate, from.finish);
  out.reference = fits ? (from.reference ?? null) : null;
  for (const k of keysOf(l, r, base))
    if (!["start", "finish", "reference"].includes(k))
      take(
        out,
        side(
          base,
          l,
          r,
          [k],
          c,
          k === "name" ? said("Streckenname", (o) => quoted(o.name)) : undefined,
        ) === "local"
          ? l
          : r,
        [k],
      );
  return out;
}

const RUN_OWN = ["officialResultMs", "label"];
const RUN_ASSIGN = ["stageId", "stageEdited", "kind", "rallyId"];

function mergeRun(base: Obj | null, l: Obj, r: Obj, c: Ctx): { item: Obj; measured: Side } {
  const out: Obj = {};
  const src = (s: Side) => (s === "local" ? l : r);
  const offi = said("Offizielle Zeit", (o) => clock(o.officialResultMs));
  take(out, src(side(base, l, r, ["officialResultMs"], c, offi)), ["officialResultMs"]);
  take(
    out,
    src(
      side(
        base,
        l,
        r,
        ["label"],
        c,
        said("Name eines Laufs", (o) => quoted(o.label)),
      ),
    ),
    ["label"],
  );
  const rest = keysOf(l, r, base).filter((k) => !RUN_OWN.includes(k) && !RUN_ASSIGN.includes(k));
  let assign = side(base, l, r, RUN_ASSIGN, c);
  // Vom Fahrer gesetzt schlägt automatisch zugeordnet.
  const own = (o: Obj) =>
    o.stageEdited === true && !same(pick(o, RUN_ASSIGN), pick(base ?? {}, RUN_ASSIGN));
  if (own(l) !== own(r)) assign = own(l) ? "local" : "remote";
  let measured = side(base, l, r, rest, c);
  // Zuordnung zu einer anderen Strecke und Zeit gehören zusammen.
  if (l.courseId !== r.courseId) measured = assign;
  take(out, src(assign), RUN_ASSIGN);
  take(out, src(measured), rest);
  return { item: out, measured };
}

function mergeFields(
  base: Obj | null,
  l: Obj,
  r: Obj,
  c: Ctx,
  groups: string[][],
  label: string,
): Obj {
  const out: Obj = {};
  const grouped = new Set(groups.flat());
  const all = [
    ...groups,
    ...keysOf(l, r, base)
      .filter((k) => !grouped.has(k))
      .map((k) => [k]),
  ];
  for (const g of all) {
    const report =
      g[0] === "updatedAt" || g[0] === "createdAt"
        ? undefined
        : g[0] === "name" || g[0] === "vehicleName"
          ? said(label, (o) => quoted(o[g[0]]))
          : undefined;
    take(out, side(base, l, r, g, c, report) === "local" ? l : r, g);
  }
  return out;
}

export function merge3(
  kind: ChangeKind,
  base: unknown,
  local: unknown,
  remote: unknown,
  prefer: Side,
): MergeResult {
  const c: Ctx = { prefer, conflicts: [] };
  const [b, l, r] = [(base as Obj) ?? null, local as Obj, remote as Obj];
  let item: Obj;
  let measured: Side = prefer;
  if (kind === "runs") ({ item, measured } = mergeRun(b, l, r, c));
  else if (kind === "courses") item = mergeCourse(b, l, r, c);
  else if (kind === "rallies") {
    item = mergeFields(b, l, r, c, [["dateStart", "dateEnd"]], "Rallye");
    item.stages = mergeList(b?.stages, l.stages, r.stages, c, "WP");
    const gone = [l.deletedRuns, r.deletedRuns].flatMap((x) =>
      Array.isArray(x) ? (x as Obj[]) : [],
    );
    if (gone.length)
      item.deletedRuns = [...new Map(gone.map((g) => [`${g.courseId}|${g.launchMs}`, g])).values()];
  } else item = mergeFields(b, l, r, c, [["offsetMs", "syncMethod"]], "Video");
  const max = Math.max(Number(l.updatedAt ?? 0), Number(r.updatedAt ?? 0));
  if (max > 0) item.updatedAt = max;
  return { item, conflicts: c.conflicts, measured };
}

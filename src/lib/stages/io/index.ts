// Ein Einstieg für die Oberfläche: Datei hinein, Bedeutung heraus.
import type { GpsSample } from "../types";
import { BACKUP_FORMAT } from "./backup";
import { gpxToSamples, readGeoFile, stagesFromGeo, type GeoDocument, type GeoStage } from "./gpx";
import { readUbxFile } from "./ubxFile";
import { readVbo, type VboGate } from "./vbo";

export * from "./backup";
export * from "./csv";
export * from "./gpx";
export * from "./ubxFile";
export * from "./vbo";
export { safeFileName } from "./common";

export type ImportedFile =
  | {
      kind: "samples";
      format: "ubx" | "vbo" | "gpx";
      samples: GpsSample[];
      gates: VboGate[];
      warnings: string[];
    }
  | { kind: "geo"; geo: GeoDocument; stages: GeoStage[] }
  | { kind: "backup"; json: string };

/** Erkennt am Inhalt, nicht nur an der Endung (iOS benennt geteilte Dateien gern um). */
export async function importStageFile(
  file: Blob & { name?: string },
  opts: { date?: string } = {},
): Promise<ImportedFile> {
  const name = file.name ?? "";
  if (/\.dlap$/i.test(name))
    throw new Error(
      "Dragy Lap verschlüsselt die Messdaten in .dlap-Dateien. Öffne die Aufzeichnung in Dragy Lap und exportiere sie als .vbo-Datei.",
    );
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const geo = await readGeoFile(buf);
    return { kind: "geo", geo, stages: stagesFromGeo(geo) };
  }
  const headBytes = buf.subarray(0, 65536);
  if (
    /\.(ubx|data)$/i.test(name) ||
    headBytes.some((b, i) => b === 0xb5 && headBytes[i + 1] === 0x62 && headBytes[i + 2] === 0x01)
  )
    return {
      kind: "samples",
      format: "ubx",
      samples: readUbxFile(buf).samples,
      gates: [],
      warnings: [],
    };
  const text = new TextDecoder().decode(buf);
  const head = text.slice(0, 4096);
  if (/^\s*\uFEFF?\s*\{/.test(head) && text.includes(BACKUP_FORMAT))
    return { kind: "backup", json: text };
  if (/\[(header|data|column names)\]/i.test(text.slice(0, 65536))) {
    const v = readVbo(text, { fileName: name, date: opts.date });
    return {
      kind: "samples",
      format: "vbo",
      samples: v.samples,
      gates: v.gates,
      warnings: v.warnings,
    };
  }
  if (/<(\w+:)?(gpx|kml)\b/i.test(head)) {
    // Aufgezeichneter Track (≥ 1 Hz mit Zeiten) oder Karte des Veranstalters?
    const geo = await readGeoFile(buf);
    const stages = stagesFromGeo(geo);
    const samples = stages.length ? [] : gpxToSamples(text);
    return samples.length > 10
      ? {
          kind: "samples",
          format: "gpx",
          samples,
          gates: [],
          warnings: ["GPX ohne Genauigkeitsangaben: Zeiten weniger sicher als Dragy-Rohdaten."],
        }
      : { kind: "geo", geo, stages };
  }
  throw new Error(
    "Unbekanntes Format. Möglich sind .ubx, .data, .vbo, .gpx, .kml, .kmz und Sicherungen (.json).",
  );
}

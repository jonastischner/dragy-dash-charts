// Eine Stelle für alle Exporte: claude.ai-Artefakt, iPhone (Teilen-Dialog) oder Download.

export type SaveOutcome =
  | { status: "saved"; fileName: string; renamed?: boolean }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

/** In einer claude.ai-Vorschau: .vbo und .gpx sind dort nur als .txt erlaubt. */
export const savesAsText = (): boolean =>
  typeof (globalThis as { claude?: { use?: unknown } }).claude?.use === "function";

export const savedText = (r: { fileName: string; renamed?: boolean }): string =>
  r.renamed
    ? `Gespeichert als ${r.fileName}. Lösche das „.txt“ am Ende, dann öffnen es die Programme.`
    : `${r.fileName} gespeichert`;

export type SaveData = string | string[] | Uint8Array | Blob;

interface ArtifactDownloads {
  save(r: { filename: string; data: Blob }): Promise<{ status: string }>;
}
interface ArtifactApi {
  use?(name: "downloads"): Promise<ArtifactDownloads | null>;
}

const MIME: Record<string, string> = {
  csv: "text/csv;charset=utf-8",
  gpx: "application/gpx+xml",
  json: "application/json",
  mp4: "video/mp4",
  ubx: "application/octet-stream",
  vbo: "text/plain",
};

const extOf = (name: string) => name.split(".").pop()?.toLowerCase() ?? "";

function toBlob(fileName: string, data: SaveData): Blob {
  if (data instanceof Blob) return data;
  const type = MIME[extOf(fileName)] ?? "application/octet-stream";
  if (Array.isArray(data)) return new Blob(data, { type });
  if (typeof data === "string") return new Blob([data], { type });
  return new Blob([data.slice().buffer], { type });
}

const isApple = () =>
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

async function viaArtifact(api: ArtifactApi, fileName: string, blob: Blob): Promise<SaveOutcome> {
  const unavailable: SaveOutcome = {
    status: "failed",
    message: "In dieser Ansicht lassen sich keine Dateien speichern. In der App geht es.",
  };
  // Ohne Freigabe kann die Antwort lange ausbleiben.
  const d = await Promise.race([
    api.use!("downloads").catch(() => null),
    new Promise<null>((r) => setTimeout(() => r(null), 8000)),
  ]);
  if (!d) return unavailable;
  const attempt = async (filename: string, retry: boolean): Promise<SaveOutcome> => {
    try {
      await d.save({ filename, data: blob });
      return { status: "saved", fileName: filename, renamed: !retry };
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "declined") return { status: "cancelled" };
      // .vbo und .gpx sind dort nicht zugelassen: als Text speichern, Endung selbst kürzen.
      if (code === "rejected_extension" && retry && ["vbo", "gpx"].includes(extOf(filename)))
        return attempt(`${filename}.txt`, false);
      if (code === "rejected_extension")
        return {
          status: "failed",
          message: `.${extOf(filename)}-Dateien lassen sich nur in der App speichern.`,
        };
      return unavailable;
    }
  };
  return attempt(fileName, true);
}

export async function saveFile(fileName: string, data: SaveData): Promise<SaveOutcome> {
  const blob = toBlob(fileName, data);
  const api = (globalThis as { claude?: ArtifactApi }).claude;
  if (typeof api?.use === "function") return viaArtifact(api, fileName, blob);

  // Auf dem iPhone öffnet nur der Teilen-Dialog den Weg in "Dateien" und "Fotos".
  if (isApple() && typeof navigator.share === "function") {
    const file = new File([blob], fileName, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return { status: "saved", fileName };
      } catch (e) {
        if ((e as DOMException)?.name === "AbortError") return { status: "cancelled" };
        // Tastendruck verfallen o. Ä.: normaler Download als zweiter Weg.
      }
    }
  }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { status: "saved", fileName };
  } catch (e) {
    return { status: "failed", message: e instanceof Error ? e.message : String(e) };
  }
}

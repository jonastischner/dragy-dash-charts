// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import type { Plugin } from "vite";
import { createHash } from "node:crypto";

const isCapacitorBuild = process.env["CAPACITOR_BUILD"] === "true";

/** Startseite der iPhone-App: lädt nur Dateien aus dem App-Paket, funktioniert also offline. */
function capacitorIndexHtml(): Plugin {
  return {
    name: "capacitor-index-html",
    apply: "build",
    generateBundle(_options, bundle) {
      if (!isCapacitorBuild || this.environment.name !== "client") return;
      const files = Object.values(bundle);
      const entry = files.find((f) => f.type === "chunk" && f.isEntry);
      if (!entry) this.error("Kein Einstiegs-Chunk für die iPhone-App gefunden");
      const styles = files.filter((f) => f.fileName.endsWith(".css"));
      this.emitFile({
        type: "asset",
        fileName: "index.html",
        source: `<!DOCTYPE html>
<html lang="de" class="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>Dragy Leistungs- & Drehmomentanalyse</title>
${styles.map((f) => `  <link rel="stylesheet" href="/${f.fileName}">`).join("\n")}
</head>
<body class="bg-background text-foreground antialiased">
  <script type="module" src="/${entry.fileName}"></script>
</body>
</html>
`,
      });
    },
  };
}

/** Liste aller Programmteile. public/sw.js lädt sie vorab, damit die Web-App offline startet. */
function offlineAssetList(): Plugin {
  return {
    name: "offline-asset-list",
    apply: "build",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        if (isCapacitorBuild || this.environment.name !== "client") return;
        const files = Object.keys(bundle)
          .filter((f) => f.startsWith("assets/") && !f.endsWith(".map"))
          .map((f) => `/${f}`)
          .sort();
        // Dateinamen enthalten Prüfsummen, die Liste ist damit zugleich die Versionsangabe.
        const version = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 16);
        this.emitFile({
          type: "asset",
          fileName: "offline-assets.json",
          source: JSON.stringify({ version, files }),
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [capacitorIndexHtml(), offlineAssetList()],
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
    // Die iPhone-App hat keinen Server, der HTML vorrendert: eigener Client-Einstieg.
    ...(isCapacitorBuild ? { client: { entry: "client.capacitor" } } : {}),
  },
  // Für den lokalen Mac-Build (außerhalb der Lovable-Sandbox) erzwingen wir
  // dieselben Ausgabepfade wie in der Sandbox, damit Capacitor webDir: "dist"
  // findet. Das node-Preset verzichtet auf Cloudflare-Request-Mutationen,
  // die in Node 22 zu "Cannot set property ip" führen.
  nitro: isCapacitorBuild
    ? {
        preset: "node",
        output: {
          dir: "dist",
          publicDir: "dist/client",
          serverDir: "dist/server",
        },
      }
    : undefined,
});

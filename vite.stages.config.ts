// Baut die eigenständige Vorführung als EINE Datei: dist-stages/index.html.
import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Skript und Stile in die HTML-Datei ziehen, damit nichts nachgeladen werden muss. */
function singleFile(): Plugin {
  return {
    name: "stages-single-file",
    // Erst nach dem Schreiben: Vite ersetzt bis zuletzt Platzhalter im Skript.
    writeBundle(options, bundle) {
      const dir = options.dir as string;
      const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
      const names = Object.keys(bundle);
      const js = names.filter((f) => f.endsWith(".js"));
      const css = names.filter((f) => f.endsWith(".css"));
      if (js.length !== 1) throw new Error(`Erwartet ein Skript, gefunden: ${js.join(", ")}`);
      const code = read(js[0]);
      if (code.includes("__VITE_")) throw new Error("Platzhalter im Skript wurden nicht ersetzt.");
      const styles = css.map(read).join("\n");
      const html = read("index.html")
        .replace(/^\s*<!doctype html>/i, "<!DOCTYPE html>")
        .replace(/<script[^>]*src=[^>]*><\/script>\s*/g, "")
        .replace(/<link[^>]*rel="(?:stylesheet|modulepreload)"[^>]*>\s*/g, "")
        .replace(
          "</head>",
          () => `<style>${styles.replace(/<\/style/gi, "<\\/style")}</style>\n</head>`,
        )
        // "</script" im Code würde das Skript vorzeitig beenden.
        .replace(
          "</body>",
          () =>
            `<script type="module">${code
              .replace(/<\/script/gi, "<\\/script")
              .replace(/<!--/g, "<\\!--")}</script>\n</body>`,
        );
      fs.writeFileSync(path.join(dir, "index.html"), html);
      for (const f of names) if (f !== "index.html") fs.rmSync(path.join(dir, f), { force: true });
      fs.rmSync(path.join(dir, "assets"), { recursive: true, force: true });
    },
  };
}

export default defineConfig({
  root: path.resolve(import.meta.dirname, "standalone"),
  base: "./",
  publicDir: false,
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  plugins: [react(), tailwindcss(), singleFile()],
  build: {
    outDir: path.resolve(import.meta.dirname, "dist-stages"),
    emptyOutDir: true,
    target: "es2022",
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { output: { codeSplitting: false } },
  },
});

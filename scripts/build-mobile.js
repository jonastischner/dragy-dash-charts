#!/usr/bin/env node
/**
 * Mobiler Build-Wrapper für Capacitor/iOS: baut die Web-App, legt nur die
 * Client-Dateien nach dist/ (webDir) und synchronisiert sie mit dem iOS-Projekt.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const distDir = path.join(root, "dist");
const clientDir = path.join(distDir, "client");
const stagingDir = path.join(root, "node_modules", ".capacitor-client");

/** Die App lädt "/assets/…" ab dem Wurzelordner; Server-Code gehört nicht ins App-Paket. */
function keepClientOnly() {
  if (!fs.existsSync(path.join(clientDir, "index.html"))) {
    throw new Error(`${clientDir}/index.html fehlt`);
  }
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.renameSync(clientDir, stagingDir);
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.renameSync(stagingDir, distDir);
}

function run(command, args, env = {}) {
  console.log(`[capacitor] $ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
    shell: false,
  });
  return result.status ?? 1;
}

// 1. Alten Stand entfernen, damit nie versehentlich alte Dateien in die App kommen.
fs.rmSync(distDir, { recursive: true, force: true });

// 2. Web-App bauen.
const buildStatus = run("bun", ["run", "build"], { CAPACITOR_BUILD: "true" });
if (buildStatus !== 0) {
  console.error(`[capacitor] vite build fehlgeschlagen (Exit-Code ${buildStatus})`);
  process.exit(buildStatus);
}

// 3. Nur die Client-Dateien behalten.
keepClientOnly();

// 4. Capacitor mit iOS synchronisieren.
const syncStatus = run("npx", ["cap", "sync", "ios"]);
if (syncStatus !== 0) {
  console.error("[capacitor] cap sync ios fehlgeschlagen");
  process.exit(syncStatus);
}

console.log("[capacitor] iOS-Build erfolgreich vorbereitet.");
console.log("[capacitor] Öffne im Mac-Terminal: npx cap open ios");

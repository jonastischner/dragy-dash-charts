// Zwei Aufgaben:
//
// 1. Share Target: POST des Android-Teilen-Menüs an /import abfangen, die Datei in der
//    Cache Storage zwischenlegen und per Redirect an die App-Route /import weitergeben
//    (ein POST kann keine SPA-Route rendern). Später durch native Intent ersetzbar.
//
// 2. Start ohne Internet: Nach dem Laden schickt die Seite "warm". Dann holt der Worker
//    ALLE Programmteile der aktuellen Version (offline-assets.json entsteht beim Build) und
//    merkt sich erst danach die zugehörige Startseite. So passen Seite und Programmteile
//    immer zusammen, und auch nie geöffnete Bereiche sind im Wald da.
//
// Nie im Cache: Supabase, Anmeldung, Server-Funktionen, alles außer GET. Navigationen
// fragen immer zuerst das Netz – eine alte Fassung erscheint nur, wenn es nicht antwortet.

const SHARE_CACHE = "dragy-share-target-v1";
const SHARE_KEY = "/__shared-dragy-file";

const SHELL_CACHE = "app-shell-v1";
const ASSET_CACHE = "app-assets-v1";
const FONT_CACHE = "app-fonts-v1";
const KEEP = [SHARE_CACHE, SHELL_CACHE, ASSET_CACHE, FONT_CACHE];
const MANIFEST = "/offline-assets.json";
const PAGES = ["/", "/import"];
const STATIC = ["/manifest.json", "/favicon.png", "/app-icon-192.png"];
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
const NAVIGATE_TIMEOUT = 3000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("app-") && !KEEP.includes(name)) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

self.addEventListener("message", (event) => {
  if (event.data?.type === "warm") event.waitUntil(warm().catch(() => undefined));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method === "POST") {
    if (url.origin === self.location.origin && url.pathname === "/import")
      event.respondWith(receiveShare(request));
    return;
  }
  if (request.method !== "GET") return;
  if (FONT_HOSTS.includes(url.hostname)) {
    event.respondWith(font(url.href));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (PAGES.includes(url.pathname)) event.respondWith(page(event, url.pathname));
  } else if (url.pathname.startsWith("/assets/")) event.respondWith(asset(request, url.pathname));
  else if (STATIC.includes(url.pathname)) event.respondWith(staticFile(request, url.pathname));
});

// --------------------------------------------------------------- Share Target

async function receiveShare(request) {
  try {
    const formData = await request.formData();
    const file =
      formData.get("dragyData") ||
      formData.get("files") ||
      [...formData.values()].find((v) => typeof v !== "string");

    if (file && typeof file !== "string") {
      const cache = await caches.open(SHARE_CACHE);
      await cache.put(
        SHARE_KEY,
        new Response(file, {
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Shared-Filename": encodeURIComponent(file.name || "shared.data"),
          },
        }),
      );
      return Response.redirect("/import?shared=1", 303);
    }
  } catch (err) {
    // Fällt unten auf die Fehlerseite zurück
  }
  return Response.redirect("/import?shared=error", 303);
}

// --------------------------------------------------------- Start ohne Internet

/** Netz zuerst; antwortet es nicht rechtzeitig, die letzte vollständige Fassung. */
async function page(event, path) {
  const net = fetch(event.request);
  // Die Antwort darf auch nach dem Ausweichen noch eintreffen, ohne einen Fehler zu melden.
  event.waitUntil(net.then(() => undefined, () => undefined));
  const cached = await (await caches.open(SHELL_CACHE)).match(path);
  if (!cached) return net;
  try {
    const res = await Promise.race([
      net,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), NAVIGATE_TIMEOUT)),
    ]);
    return res.status >= 500 ? cached : res;
  } catch {
    return cached;
  }
}

/** Dateinamen enthalten eine Prüfsumme: Was da ist, stimmt für immer. */
async function asset(request, path) {
  const cache = await caches.open(ASSET_CACHE);
  const hit = await cache.match(path);
  if (hit) return hit;
  const res = await fetch(request);
  if (usable(res)) await cache.put(path, res.clone()).catch(() => undefined);
  return res;
}

async function staticFile(request, path) {
  try {
    const res = await fetch(request);
    if (res.ok) return res;
  } catch {
    // unten aus dem Cache
  }
  return (await (await caches.open(SHELL_CACHE)).match(path)) || Response.error();
}

/** Schriften dürfen den Start nie aufhalten: aus dem Cache, sonst kurz Netz, sonst Systemschrift. */
async function font(href) {
  const cache = await caches.open(FONT_CACHE);
  const hit = await cache.match(href);
  if (hit) return hit;
  try {
    const res = await fetch(href, {
      mode: "cors",
      credentials: "omit",
      signal: AbortSignal.timeout(NAVIGATE_TIMEOUT),
    });
    if (res.ok) await cache.put(href, res.clone()).catch(() => undefined);
    return res;
  } catch {
    return href.includes("/css")
      ? new Response("", { headers: { "Content-Type": "text/css" } })
      : Response.error();
  }
}

const usable = (res) =>
  res.ok && !res.redirected && !(res.headers.get("content-type") || "").includes("text/html");

let warming = null;
function warm() {
  return (warming ??= doWarm().finally(() => (warming = null)));
}

async function doWarm() {
  const res = await fetch(MANIFEST, { cache: "no-store" });
  if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) return;
  const next = await res.clone().json();
  const shell = await caches.open(SHELL_CACHE);
  const assets = await caches.open(ASSET_CACHE);
  const old = await shell.match(MANIFEST).then((r) => r?.json());
  const have = new Set((await assets.keys()).map((r) => new URL(r.url).pathname));
  const missing = next.files.filter((f) => !have.has(f));
  if (old?.version === next.version && !missing.length) return;

  const queue = [...missing];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const r = await fetch(f);
        if (!usable(r)) throw new Error(`${f} fehlt`);
        await assets.put(f, r);
      }
    }),
  );
  const pages = await Promise.all(
    PAGES.map(async (p) => {
      const r = await fetch(p, { cache: "no-store", credentials: "omit" });
      const html = await r.text();
      if (!r.ok || r.redirected) throw new Error(`${p} nicht ladbar`);
      // Mitten in einer Veröffentlichung: Seite und Liste stammen aus verschiedenen Fassungen.
      for (const m of html.matchAll(/["'(](\/assets\/[^"')?#\s]+)/g))
        if (!next.files.includes(m[1])) throw new Error("Fassungen passen nicht zusammen");
      return [p, html];
    }),
  );
  await Promise.all(
    STATIC.map((f) =>
      fetch(f)
        .then((r) => (r.ok ? shell.put(f, r) : undefined))
        .catch(() => undefined),
    ),
  );
  for (const [p, html] of pages)
    await shell.put(
      p,
      new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } }),
    );
  await shell.put(MANIFEST, res);
  // Die vorige Fassung bleibt für noch offene Fenster liegen, ältere werden entfernt.
  const keep = new Set([...next.files, ...(old?.files ?? [])]);
  for (const f of have) if (!keep.has(f)) await assets.delete(f);
}

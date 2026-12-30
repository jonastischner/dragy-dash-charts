// Share Target – später durch native Intent ersetzbar.
// Registriert den Service Worker (Share Target + Start ohne Internet) nur in der echten,
// installierten PWA (nie in Lovable-Preview, iframe oder Dev), und räumt dort bestehende
// Registrierungen auf. Notausgang bei Problemen: Seite einmal mit ?sw=off öffnen.

const SW_URL = "/sw.js";

function isBlockedContext(): boolean {
  if (!import.meta.env.PROD) return true;
  try {
    if (window.self !== window.top) return true;
  } catch {
    return true;
  }
  const h = window.location.hostname;
  if (h.startsWith("id-preview--") || h.startsWith("preview--")) return true;
  if (h === "lovableproject.com" || h.endsWith(".lovableproject.com")) return true;
  if (h === "lovableproject-dev.com" || h.endsWith(".lovableproject-dev.com")) return true;
  if (h === "beta.lovable.dev" || h.endsWith(".beta.lovable.dev")) return true;
  if (new URL(window.location.href).searchParams.get("sw") === "off") return true;
  return false;
}

export async function registerShareTargetWorker(): Promise<void> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

  if (isBlockedContext()) {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.allSettled(
      regs
        .filter((r) => (r.active?.scriptURL ?? r.installing?.scriptURL ?? "").endsWith(SW_URL))
        .map((r) => r.unregister()),
    );
    if ("caches" in window)
      for (const name of await caches.keys())
        if (name.startsWith("app-")) await caches.delete(name);
    return;
  }

  try {
    await navigator.serviceWorker.register(SW_URL);
    const warm = () =>
      void navigator.serviceWorker.ready.then((r) => r.active?.postMessage({ type: "warm" }));
    // Erst den Start fertig werden lassen, dann alle Programmteile für unterwegs holen.
    setTimeout(warm, 1500);
    window.addEventListener("online", warm);
  } catch {
    // Share Target und Offline-Start sind optional – Fehler still ignorieren
  }
}

/** Liegt die App vollständig auf dem Gerät, startet also auch ohne Internet? */
export async function offlineReady(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  if (!/^https?:$/.test(window.location.protocol)) return true; // iPhone-App: alles im Paket
  if (!("caches" in window) || !navigator.serviceWorker?.controller) return false;
  return !!(await caches.match("/offline-assets.json").catch(() => undefined));
}

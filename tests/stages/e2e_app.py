"""Die echte App im Browser: Rallye aus eingefügten Koordinaten anlegen, simulierte Dragy über
navigator.bluetooth, Funkabriss, Neuladen mitten in der WP, keine Bedienung bis zum Ende.

  python3 tests/stages/e2e_app.py [Bildordner]      (startet selbst einen Entwicklungsserver)
"""
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots")
OUT.mkdir(parents=True, exist_ok=True)
PORT = 5199
URL = f"http://127.0.0.1:{PORT}/"

# Ersatz für navigator.bluetooth. Nach dem Neuladen sendet das Gerät ab der letzten Stelle weiter.
MOCK = """
(() => {
  sessionStorage.setItem('loads', String(Number(sessionStorage.getItem('loads') || 0) + 1));
  let mock = null;
  const api = async () => (mock ??= (async () => {
    const sim = await import('/src/lib/stages/sim/index.ts');
    const { createMockDragy } = await import('/src/lib/stages/transport/mock.ts');
    const day = sim.simulateRallyDay({ scenario: 'standard', seed: 4 });
    const shift = Math.floor(Date.now() / 864e5) * 864e5 - Math.floor(day.samples[0].tMs / 864e5) * 864e5;
    const from = Number(sessionStorage.getItem('mock.from') || 0);
    const samples = day.samples.map(s => ({ ...s, tMs: s.tMs + shift })).filter(s => s.tMs > from);
    window.__truth = day.truth.map(t => [t.stageId, t.finishMs - t.launchMs, t.launchMs + shift, t.finishMs + shift]);
    const mid = from ? [] : [{ atMs: day.truth[0].launchMs + 90000 - day.samples[0].tMs, durationMs: 9000, kind: 'disconnect' }];
    const m = createMockDragy(samples, { speedup: 40, dropouts: mid });
    if (sessionStorage.getItem('mock.paired')) await m.bluetooth.requestDevice();
    window.__mock = m;
    return m;
  })());
  const bt = {
    async requestDevice(o) { sessionStorage.setItem('mock.paired', '1'); window.__asked = (window.__asked || 0) + 1; return (await api()).bluetooth.requestDevice(o); },
    async getDevices() { return sessionStorage.getItem('mock.paired') ? (await api()).bluetooth.getDevices() : []; },
  };
  Object.defineProperty(navigator, 'bluetooth', { value: bt, configurable: true });
})();
"""

COORDS = """async () => {
  const { simulateRallyDay } = await import('/src/lib/stages/sim/index.ts');
  const d = simulateRallyDay({ scenario: 'standard', seed: 4 });
  const p = g => `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}`;
  return d.courses.map((c, i) => `WP ${i + 1}/${i + 4} ${c.name.replace(' (Simulation)', '')} ${(c.lengthM / 1000).toFixed(2).replace('.', ',')} km\\nStart ${p(c.start)}\\nZiel ${p(c.finish)}`).join('\\n\\n');
}"""
STATE = "async () => (await import('/src/lib/stages/session.ts')).appSession().getState()"


def until(page, cond, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if page.evaluate(f"async () => {{ const s = await ({STATE})(); return {cond} }}"):
            return
        page.wait_for_timeout(150)
    raise AssertionError(f"Nicht eingetreten: {cond}")


# Verbindungs- und Phasenwechsel mitschreiben; überlebt das Neuladen im sessionStorage.
WATCH = '''async () => {
  const s = (await import('/src/lib/stages/session.ts')).appSession();
  let last = '';
  const note = () => {
    const x = s.getState();
    const k = x.link.state + '|' + x.phase + '|' + (x.stageId ?? '').slice(0, 10);
    if (k === last) return;
    last = k;
    const log = JSON.parse(sessionStorage.getItem('log') || '[]');
    log.push([x.gpsMs, k, x.link.message || '']);
    sessionStorage.setItem('log', JSON.stringify(log));
  };
  s.subscribe(note);
  note();
}'''
# Lücken über 0,5 s in den gespeicherten Rohdaten.
GAPS = '''async () => {
  const { stageStore } = await import('/src/lib/stages/store.ts');
  const { createUbxDecoder } = await import('/src/lib/stages/ubx.ts');
  const out = [];
  let prev = null;
  const recs = (await stageStore.listRecordings()).sort((a, b) => a.startedAt - b.startedAt);
  for (const r of recs) for (const p of createUbxDecoder().push(await stageStore.readRecording(r.id))) {
    if (prev && p.tMs - prev > 500) out.push([prev, p.tMs]);
    prev = Math.max(prev ?? 0, p.tMs);
  }
  return out;
}'''


def report(page):
    """Womit sich eine fehlende WP erklären lässt: Zeiten in s ab Tagesbeginn."""
    try:
        truth = page.evaluate("window.__truth || []")
        t0 = truth[0][2] if truth else 0
        sec = lambda t: None if t is None else round((t - t0) / 1000)
        print("WPs (Start, Ziel):", [(t[0], sec(t[2]), sec(t[3])) for t in truth])
        print("Wechsel:", [(sec(t), k, m) for t, k, m in page.evaluate("JSON.parse(sessionStorage.getItem('log') || '[]')")])
        print("Lücken > 0,5 s:", [(sec(a), f"{(b - a) / 1000:.1f} s") for a, b in page.evaluate(GAPS)])
        print("Neuladen der Seite:", page.evaluate("sessionStorage.getItem('loads')"))
    except Exception as e:
        print("Protokoll nicht lesbar:", str(e)[:200])


def snapshot():
    """Kopie des Arbeitsstands: Änderungen während des Laufs würden Module neu laden und
    eine zweite Sitzung neben der laufenden erzeugen."""
    d = Path(tempfile.mkdtemp(prefix="wp-e2e-"))
    skip = {"node_modules", "ios", "dist", "dist-stages", ".output", ".git", ".tanstack", ".nitro"}
    for f in ROOT.iterdir():
        if f.name in skip:
            continue
        (shutil.copytree if f.is_dir() else shutil.copy2)(f, d / f.name)
    (d / "node_modules").symlink_to(ROOT / "node_modules")
    return d


def serve(root):
    env = {**os.environ, "BROWSER": "none"}
    p = subprocess.Popen(
        ["bunx", "vite", "dev", "--host", "127.0.0.1", "--port", str(PORT), "--strictPort"],
        cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, start_new_session=True,
    )
    for _ in range(120):
        try:
            urllib.request.build_opener(urllib.request.ProxyHandler({})).open(URL, timeout=20).read()
            return p
        except Exception:
            time.sleep(1)
    raise SystemExit("Entwicklungsserver startet nicht")


def main(page, shot, errors):
    page.goto(URL)
    page.get_by_role("button", name=re.compile("^WP-Zeitnahme")).wait_for(timeout=60000)
    page.wait_for_timeout(1500)
    shot("app-01-start")
    # Der Entwicklungsserver lädt beim ersten Mal eventuell neu, sobald er Pakete vorbereitet hat.
    for _ in range(30):
        tile = page.get_by_role("button", name=re.compile("^WP-Zeitnahme"))
        if tile.count():
            tile.click()
        try:
            page.get_by_text("Noch keine Rallye").wait_for(timeout=3000)
            page.wait_for_timeout(1500)
            if page.get_by_text("Noch keine Rallye").count():
                break
        except Exception:
            pass
    shot("app-02-leer")

    # Rallye anlegen
    page.get_by_role("button", name="Rallye anlegen").click()
    page.get_by_label("Name").fill("Rallye Probelauf")
    shot("app-03-neu")
    page.get_by_role("button", name="WPs hinzufügen").click()
    shot("app-04-wege", False)
    page.get_by_role("button", name=re.compile("^Koordinaten einfügen")).click()
    page.get_by_label("Text mit Koordinaten").fill(page.evaluate(COORDS))
    assert page.get_by_test_id("found-list").locator("li").count() == 3
    shot("app-05-text", False)
    page.get_by_role("button", name="3 Strecken prüfen").click()
    page.get_by_role("button", name="Übernehmen", exact=True).click()
    page.get_by_text("Start und Ziel gesetzt").first.wait_for()
    shot("app-06-strecken")
    page.get_by_role("button", name="Bearbeiten", exact=True).first.click()
    shot("app-07-strecke", False)
    page.get_by_role("button", name="Fertig").click()
    page.get_by_role("button", name="Weitere WPs hinzufügen").click()
    page.get_by_role("button", name=re.compile("^Bei der Besichtigung")).click()
    page.wait_for_timeout(1200)
    page.get_by_role("button", name="Start hier").click()
    page.get_by_text("gesetzt, ±").wait_for(timeout=8000)
    shot("app-08-besichtigung", False)
    page.get_by_role("button", name="Fertig").click()
    page.get_by_text("Ziel fehlt noch").wait_for()
    page.get_by_role("button", name=re.compile("Ohne Namen")).click()
    page.get_by_role("button", name="Entfernen", exact=True).click()
    page.get_by_role("button", name="Rallye speichern").click()
    page.get_by_role("button", name="Rallyetag starten").wait_for()
    shot("app-09-bereit")

    # Ab hier genau ein Tastendruck
    page.evaluate(WATCH)
    page.get_by_role("button", name="Rallyetag starten").click()
    page.get_by_text("Dragy verbunden").first.wait_for(timeout=15000)
    page.get_by_text("Du musst nichts mehr tun").wait_for()
    shot("app-10-laeuft")
    until(page, "s.completedStageIds.length === 1", 60)
    assert page.evaluate("window.__mock.connections") >= 2, "Funkabriss nicht durchlaufen"
    until(page, "s.phase === 'on-stage' && s.gpsMs - s.launchMs > 60000", 60)
    at = page.evaluate("""async () => {
      const s = (await import('/src/lib/stages/session.ts')).appSession();
      const g = s.getState().gpsMs; await s.flush(); return g; }""")
    page.evaluate("g => sessionStorage.setItem('mock.from', String(g))", at)
    page.reload()
    page.get_by_text("Du musst nichts mehr tun").wait_for(timeout=60000)
    page.evaluate(WATCH)
    until(page, "s.phase === 'on-stage' && s.link.state === 'live'", 20)
    assert page.evaluate("window.__asked || 0") == 0, "Nach dem Neuladen wurde erneut nach dem Gerät gefragt"
    shot("app-11-nach-neuladen")
    until(page, "s.completedStageIds.length === 6", 170)
    page.wait_for_timeout(600)
    shot("app-12-alle-gefahren")
    res = page.evaluate("""async () => {
      const { stageStore } = await import('/src/lib/stages/store.ts');
      const r = (await stageStore.listRuns()).filter(r => r.kind === 'race');
      return r.map(x => [x.launchMs, x.driveTimeMs, x.status, x.flags]);
    }""")
    truth = page.evaluate("window.__truth")
    report(page)
    assert len(res) == 6, res
    for (sid, want, *_), r in zip(truth, res):
        d = (r[1] - want) / 1000
        print(f"{sid}: {r[1] / 1000:.3f} s, Abweichung {d:+.3f} s, {r[2]} {r[3]}")
        assert r[2] == "complete" and abs(d) < 0.2, (sid, d, r)
    page.get_by_role("button", name="Beenden").click()
    shot("app-13-beenden", False)
    page.get_by_role("dialog").get_by_role("button", name="Beenden").click()
    page.get_by_role("button", name="Rallyetag starten").wait_for(timeout=15000)

    # Offizielle Zeit und Ziellinie
    nav = page.get_by_role("navigation", name="WP-Zeitnahme")
    nav.get_by_role("button", name="Zeiten").click()
    page.get_by_role("button", name=re.compile("^WP 1")).click()
    page.get_by_label("Aus der Ergebnisliste").fill(f"{int(truth[0][1] // 60000)}:{(truth[0][1] % 60000) / 1000 + 0.6:05.2f}".replace(".", ","))
    page.get_by_role("button", name="Speichern").click()
    page.get_by_role("button", name="Ziellinie danach ausrichten").click()
    page.get_by_text("Ziellinie verschieben?").wait_for()
    shot("app-14-ziellinie", False)
    page.get_by_role("button", name="Verschieben", exact=True).click()
    page.get_by_text("Neu ausgewertet am").wait_for(timeout=20000)
    shot("app-15-neu-ausgewertet")
    page.get_by_role("button", name="Zurück").click()
    page.get_by_role("button", name="Neu auswerten").click()
    page.get_by_text("alle Zeiten unverändert").wait_for(timeout=30000)
    shot("app-16-zeiten")

    # WP aus der Aufzeichnung
    nav.get_by_role("button", name="Heute").click()
    page.get_by_role("button", name="Bearbeiten").click()
    page.get_by_role("button", name="Weitere WPs hinzufügen").click()
    page.get_by_role("button", name=re.compile("^Aus der Aufzeichnung")).click()
    page.get_by_text("sehen nach einer WP aus").wait_for(timeout=30000)
    shot("app-17-aufzeichnung", False)


WORK = snapshot()
proc = serve(WORK)
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", args=["--no-sandbox"])
        errors: list[str] = []
        ctx = browser.new_context(
            viewport={"width": 390, "height": 844}, device_scale_factor=2, color_scheme="light",
            geolocation={"latitude": 49.93, "longitude": 7.27, "accuracy": 4}, permissions=["geolocation"],
        )
        ctx.route(re.compile(r"^https?://(?!127\.0\.0\.1)"), lambda r: r.abort())
        ctx.add_init_script(MOCK)
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))

        def shot(name, full=True):
            page.wait_for_timeout(300)
            page.screenshot(path=str(OUT / f"{name}.png"), full_page=full)

        try:
            main(page, shot, errors)
        except Exception:
            page.screenshot(path=str(OUT / "app-fehler.png"))
            print("Fehler:", errors)
            report(page)
            try:
                print("Läufe:", page.evaluate("""async () => {
                  const { stageStore } = await import('/src/lib/stages/store.ts');
                  const t0 = window.__truth?.[0]?.[2] ?? 0;
                  return [(await stageStore.listRuns()).map(x => [Math.round((x.launchMs - t0) / 1000), x.stageId?.slice(0, 10), x.kind, x.status, x.driveTimeMs, x.distanceM, x.flags]),
                    (window.__truth || []).map(t => Math.round((t[2] - t0) / 1000)), window.__mock?.connections];
                }"""))
                print("Zustand:", page.evaluate(STATE))
            except Exception as e:
                print("Zustand nicht lesbar:", str(e)[:200])
            raise
        browser.close()
        print("Seitenfehler:", errors or "keine")
finally:
    os.killpg(proc.pid, signal.SIGTERM)
    shutil.rmtree(WORK, ignore_errors=True)

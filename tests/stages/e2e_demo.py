"""Vorführung im echten Browser: Testrallye abspielen, Zeiten gegen die Wahrheit prüfen,
Vergleich, Video, alle Ansichten hell/dunkel und schmal/breit.

  bun run build:stages-demo && python3 tests/stages/e2e_demo.py [Bildordner]
"""
import re
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
PAGE = (ROOT / "dist-stages/index.html").as_uri()
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots")
OUT.mkdir(parents=True, exist_ok=True)

OVERFLOW = """() => {
  const w = document.documentElement.clientWidth;
  return [...document.querySelectorAll('body *')].filter(e => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.right <= w + 1) return false;
    for (let p = e.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o !== 'visible') return false;
    }
    return true;
  }).slice(0, 5).map(e => e.tagName + ' ' + (e.textContent || '').slice(0, 40));
}"""


def tab(page, name):
    page.get_by_role("navigation", name="WP-Zeitnahme").get_by_role("button", name=name, exact=True).click()


def tour(browser, w, h, scheme, errors):
    ctx = browser.new_context(viewport={"width": w, "height": h}, color_scheme=scheme, device_scale_factor=2 if w < 600 else 1)
    page = ctx.new_page()
    page.on("pageerror", lambda e: errors.append(f"{w}/{scheme}: {e}"))
    page.on("console", lambda m: errors.append(f"{w}/{scheme}: {m.text}") if m.type == "error" else None)
    page.on("request", lambda r: errors.append(f"Netzzugriff: {r.url}") if r.url.startswith("http") else None)
    page.goto(PAGE)
    tag = f"{w}-{scheme}"

    def shot(name, full=True):
        page.wait_for_timeout(250)
        bad = page.evaluate(OVERFLOW)
        if bad:
            errors.append(f"{tag} {name}: ragt heraus {bad}")
        page.screenshot(path=str(OUT / f"{tag}-{name}.png"), full_page=full)

    page.get_by_text("Wertungsprüfungen").wait_for(timeout=60000)
    shot("01-heute")
    tab(page, "Zeiten")
    shot("02-zeiten")
    page.get_by_role("button", name="WP 4").first.click()
    page.get_by_text("Offizielle Zeit").wait_for()
    page.wait_for_timeout(400)
    shot("03-lauf")
    page.get_by_role("button", name="Vergleichen").click()
    page.get_by_test_id("compare-headline").wait_for()
    chart = page.locator("svg[aria-label^='Abstand'] rect").last
    box = chart.bounding_box()
    page.mouse.move(box["x"] + box["width"] * 0.55, box["y"] + 60)
    shot("04-vergleich")
    page.get_by_role("button", name="km ").first.click()
    shot("05-abschnitt")
    tab(page, "Video")
    page.get_by_test_id("video-preview").wait_for()
    page.wait_for_timeout(500)
    shot("06-video")
    page.get_by_role("radio", name="Hoch 9:16").click()
    shot("07-video-hoch")
    tab(page, "Test")
    shot("08-test")
    return page, shot


def live(page, shot):
    """Ganze Testrallye durch die echte Kette; liefert Abweichungen in s."""
    page.get_by_role("button", name="Testrallye abspielen").click()
    page.get_by_test_id("sim-next").wait_for(timeout=30000)
    page.get_by_role("radio", name="1×", exact=True).click()
    seen = set()
    drive = False
    for _ in range(200):
        nxt = page.get_by_test_id("sim-next")
        if not nxt.count() or nxt.is_disabled():
            break
        label = nxt.inner_text()
        nxt.click()
        # Die Beschriftung folgt gedrosselt; erst weiter, wenn sie das nächste Ereignis zeigt.
        for _ in range(10):
            page.wait_for_timeout(50)
            if not nxt.count() or nxt.inner_text() != label:
                break
        for key, name in (("An der Startlinie WP 4", "at-start"), ("Start WP 4", "running"), ("Ziel WP 4", "result")):
            if key in label and name not in seen:
                seen.add(name)
                page.wait_for_timeout(1700)
                page.get_by_role("button", name="Fahransicht", exact=True).click()
                page.locator(f"[data-scene={name}]").wait_for(timeout=5000)
                shot(f"09-fahren-{name}", full=False)
                page.get_by_role("button", name="Fahransicht schließen").click()
                if name == "running":
                    shot("10-test-laeuft")
    page.get_by_role("radio", name="120×").click() if page.get_by_role("radio", name="120×").count() else None
    page.get_by_role("button", name="Zeiten ansehen").wait_for(timeout=30000)
    assert seen == {"at-start", "running", "result"}, seen
    page.get_by_role("button", name="Zeiten ansehen").click()
    shot("11-testergebnis")
    return page.evaluate("""async () => {
      const id = 'sim-live-standard';
      const runs = (await wpDemo.store.listRunsByRally(id)).filter(r => r.kind === 'race');
      return runs.map(r => [r.stageId, r.status, r.stageTimeMs, r.launchMs, r.officialStartMs]);
    }""")


def files(page, shot):
    """VBO sichern und als Lauf einlesen, Video wählen, ausrichten und ausgeben."""
    import shutil
    import subprocess

    vbo = page.evaluate("""async () => (await wpDemo.store.listRunsByRally('sim-testtal-2025'))[0].id""")
    tab(page, "Zeiten")
    page.get_by_role("combobox", name="Rallye").select_option("sim-testtal-2025")
    page.get_by_role("button", name="WP 1").first.click()
    assert vbo
    page.get_by_text("Die GPS-Zeit weicht um").wait_for()
    page.get_by_role("button", name="Exportieren").click()
    with page.expect_download() as d:
        page.get_by_role("button", name="Für Circuit Tools").click()
    path = OUT / d.value.suggested_filename
    d.value.save_as(path)
    shot("12-export", full=False)
    page.get_by_role("button", name="Schließen").click()
    page.get_by_role("button", name="Vergleichen").click()
    n = page.get_by_role("checkbox").count()
    page.get_by_role("button", name="Lauf aus Datei").click()
    with page.expect_file_chooser() as c:
        page.get_by_role("button", name="Datei wählen").click()
    c.value.set_files(str(path))
    page.get_by_text("1 Lauf übernommen").wait_for(timeout=20000)
    page.get_by_role("checkbox").nth(n).wait_for(timeout=5000)
    times = page.evaluate("async () => (await wpDemo.store.listRuns()).filter(r => r.source === 'vbo' || r.id === '%s').map(r => r.driveTimeMs)" % vbo)
    print("VBO hin und zurück:", times)
    assert abs(times[0] - times[1]) < 60, times

    if not shutil.which("ffmpeg"):
        return
    clip = OUT / "clip.mp4"
    subprocess.check_call(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=12", "-pix_fmt", "yuv420p", str(clip)])
    tab(page, "Video")
    with page.expect_file_chooser() as c:
        page.get_by_role("button", name="Video wählen").click()
    c.value.set_files(str(clip))
    page.get_by_role("button", name="Hier rollt das Auto los").wait_for()
    for _ in range(3):
        page.get_by_role("button", name="Eine Sekunde vor").click()
        page.wait_for_timeout(200)
    page.get_by_role("button", name="Hier rollt das Auto los").click()
    page.get_by_text("Am Losrollen ausgerichtet").wait_for()
    page.get_by_role("button", name="später").click()
    for _ in range(5):
        page.get_by_role("button", name="Eine Sekunde vor").click()
        page.wait_for_timeout(200)
    shot("13-video-ausgerichtet")
    page.get_by_role("button", name="Video mit Einblendung ausgeben").click()
    page.get_by_role("button", name="Video sichern").wait_for(timeout=120000)
    with page.expect_download() as d:
        page.get_by_role("button", name="Video sichern").click()
    out = OUT / "export.mp4"
    d.value.save_as(out)
    print(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,width,height,nb_frames,duration", "-of", "csv=p=0", str(out)], text=True).strip())
    subprocess.check_call(["ffmpeg", "-y", "-v", "error", "-ss", "8", "-i", str(out), "-frames:v", "1", str(OUT / "14-export-bild.png")])


def notices(page, shot):
    """Fehlende WP, besondere Kennzeichen, Rückgängig, Rundkurs ohne Länge."""
    page.evaluate("""async () => {
      const { store } = wpDemo;
      const id = 'sim-testtal-2026';
      const r = await store.listRunsByRally(id);
      await store.saveRally({ ...(await store.getRally(id)), id: 'probe', name: 'Rallye Hinweise' });
      const mk = async (i, p) => store.saveRun({ ...(await store.getRun(r[i].id)), id: 'probe-' + i, rallyId: 'probe', ...p });
      await mk(0, { flags: ['gps-gap'], status: 'aborted', finishMs: null, stageTimeMs: null, driveTimeMs: null });
      await mk(2, { flags: ['start-missing', 'gps-gap'], stageTimeMs: null, driveTimeMs: null, officialStartMs: null, status: 'aborted' });
      await mk(3, { flags: ['finish-offset'], finishOffsetM: 34 });
      await mk(4, { flags: ['length-unknown'] });
      await mk(5, { flags: ['extra-run'], stageId: null });
    }""")
    tab(page, "Heute")
    page.wait_for_timeout(300)
    page.get_by_role("combobox", name="Rallye").select_option("probe")
    page.get_by_text("nicht aufgezeichnet").wait_for()
    shot("15-hinweise-heute")
    tab(page, "Zeiten")
    page.get_by_role("combobox", name="Rallye").select_option("probe")
    for t in ("nicht aufgezeichnet", "Am Start fehlen die GPS-Daten", "34 m neben", "Rundenzahl nicht geprüft", "Lag das Ziel darin"):
        assert page.get_by_text(t).count(), t
    shot("16-hinweise-zeiten")
    page.get_by_role("button", name="WP 4").click()
    page.get_by_role("button", name="Ziellinie hierhin verschieben").wait_for()
    shot("17-hinweise-lauf")
    page.get_by_role("button", name="Löschen", exact=True).click()
    page.get_by_role("dialog").get_by_role("button", name="Löschen").click()
    page.get_by_role("button", name="Rückgängig").wait_for()
    shot("18-rueckgaengig", full=False)
    page.get_by_role("button", name="Rückgängig").click()
    page.get_by_text("Lauf wiederhergestellt").wait_for()
    assert page.evaluate("async () => !!(await wpDemo.store.getRun('probe-3'))")
    page.get_by_role("button", name="In der Aufzeichnung suchen").first.click()
    page.get_by_role("dialog", name="Aus der Aufzeichnung").wait_for()
    shot("19-suchen", full=False)
    page.get_by_role("button", name="Schließen").click()
    page.get_by_role("button", name="Rundkurs Eulenfeld").click()
    page.get_by_label("Länge (km)").fill("")
    shot("20-rundkurs", full=False)
    page.evaluate("""async () => { const { store } = wpDemo; const c = await store.getCourse('sim-eulenfeld'); await store.saveCourse({ ...c, id: 'probe-c', reference: null, lengthM: null, laps: null });
      const r = await store.getRally('probe'); await store.saveRally({ ...r, stages: [{ ...r.stages[1], courseId: 'probe-c' }] }); }""")
    page.get_by_role("button", name="Fertig").click()
    page.get_by_role("button", name="Zurück").click()
    page.get_by_role("dialog").get_by_role("button", name="Verlassen").click()
    tab(page, "Heute")
    page.evaluate("wpDemo.store.saveRally({ ...{}, id: 'probe2', name: 'Rallye Rundkurs', dateStart: '2030-01-01', dateEnd: '2030-01-01', vehicleName: '', antennaToNoseM: 2, stages: [{ id: 'x', number: 'WP 1', courseId: 'probe-c', plannedStartMs: null, startRule: 'fullMinute' }], createdAt: 1, updatedAt: 1 })")
    page.wait_for_timeout(400)
    page.get_by_role("combobox", name="Rallye").select_option("probe2")
    page.get_by_role("button", name="Bearbeiten").click()
    page.get_by_role("button", name="Rallye speichern").click()
    page.get_by_text("Länge oder Runden fehlen").wait_for()
    shot("21-ohne-laenge", full=False)
    page.get_by_role("button", name="Abbrechen").click()
    page.get_by_role("button", name="Bearbeiten", exact=True).click()
    page.get_by_role("textbox", name=re.compile("^Runden")).fill("3")
    page.get_by_role("button", name="Fertig").click()
    page.get_by_role("button", name="Rallye speichern").click()
    page.get_by_text("Rallye gespeichert").wait_for()
    page.evaluate("""async () => { for (const id of ['probe', 'probe2']) await wpDemo.store.deleteRally(id, { withRuns: true }); await wpDemo.store.deleteCourse('probe-c'); }""")
    page.wait_for_timeout(300)


with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", args=["--no-sandbox"])
    errors: list[str] = []
    page, shot = tour(browser, 390, 844, "light", errors)
    if "--nur-hinweise" in sys.argv:
        notices(page, shot)
        sys.exit(print("Fehler:", errors or "keine") or (1 if errors else 0))
    if "--nur-dateien" in sys.argv:
        files(page, shot)
        sys.exit(1 if errors else 0)
    runs = live(page, shot)
    truth = __import__("json").loads(
        __import__("subprocess").check_output(
            ["bun", "-e", "import{simulateRallyDay as s}from'./src/lib/stages/sim';console.log(JSON.stringify(s({scenario:'standard',seed:3,year:2027}).truth.map(t=>[t.stageId,t.finishMs-t.officialStartMs])))"],
            cwd=ROOT,
        )
    )
    assert len(runs) == 6, runs
    for (sid, want), r in zip(truth, runs):
        assert r[0] == sid and r[1] == "complete", (sid, r)
        d = (r[2] - want) / 1000
        print(f"{sid}: {r[2] / 1000:.3f} s, Abweichung {d:+.3f} s")
        assert abs(d) < 0.2, (sid, d)
    files(page, shot)
    notices(page, shot)
    tour(browser, 390, 844, "dark", errors)
    tour(browser, 1200, 900, "light", errors)
    tour(browser, 1200, 900, "dark", errors)
    tour(browser, 360, 740, "light", errors)
    browser.close()
    print("Fehler:", errors or "keine")
    sys.exit(1 if errors else 0)

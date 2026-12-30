import { beforeAll, describe, expect, test } from "bun:test";
import { compress, decodeBlock, decompress, encodeBlock } from "../../src/lib/stages/cloud/codec";
import { merge3 } from "../../src/lib/stages/cloud/merge";
import { StageCloudSync, type SyncHost } from "../../src/lib/stages/cloud/sync";
import {
  CloudError,
  type CloudRow,
  type CloudUser,
  type StageCloud,
} from "../../src/lib/stages/cloud/types";
import { analyzeRecording } from "../../src/lib/stages/engine";
import { decodeUbxChunks, writeUbxFile } from "../../src/lib/stages/io";
import { packSamples } from "../../src/lib/stages/io/pack";
import { StageSession } from "../../src/lib/stages/session";
import { simulateRallyDay } from "../../src/lib/stages/sim";
import { createStageStore, type StageStore } from "../../src/lib/stages/store";
import type { Course, GpsSample, Rally, StageRun } from "../../src/lib/stages/types";

// ------------------------------------------------------------ Attrappe des Kontos

class FakeServer {
  tables = new Map<string, Map<string, CloudRow>>();
  blobs = new Map<string, Uint8Array>();
  setUp = true;
  puts = 0;
  uploads: string[] = [];
  /** Nach so vielen weiteren Teilen bricht die Verbindung ab. */
  blobBudget = Infinity;
  requests = 0;
  of(user: string) {
    let t = this.tables.get(user);
    if (!t) this.tables.set(user, (t = new Map()));
    return t;
  }
}

class Device {
  user: CloudUser | null = null;
  online = true;
  skew = 0;
  clock = { t: 0 };
  readonly store: StageStore;
  sync: StageCloudSync;
  private auth = new Set<(u: CloudUser | null) => void>();
  constructor(
    readonly server: FakeServer,
    clock: { t: number },
    user: CloudUser | null,
  ) {
    this.clock = clock;
    this.user = user;
    this.store = createStageStore("memory", this.now);
    this.sync = this.make();
  }
  now = () => this.clock.t + this.skew;
  make() {
    return new StageCloudSync(this.store, this.cloud(), {
      now: this.now,
      online: () => this.online,
    });
  }
  /** Neustart der App: neuer Abgleich auf demselben Speicher. */
  restart() {
    this.sync.stop();
    this.sync = this.make();
  }
  /** Fernzugriff auf Messpunkte ohne Zeitplan einschalten. */
  link() {
    this.store.sync.setRemote({
      ensureRun: (id) => this.sync.ensureRunSamples(id),
      ensureRecording: (id) => this.sync.ensureRecording(id),
    });
  }
  private cloud(): StageCloud {
    const s = this.server;
    const net = () => {
      s.requests++;
      if (!this.online) throw new CloudError("offline", "Failed to fetch");
      if (!s.setUp) throw new CloudError("setup", "relation does not exist");
    };
    const own = (id: string) => {
      if (id !== this.user?.id) throw new CloudError("setup", "row-level security");
    };
    return {
      getUser: async () => this.user,
      onAuthChange: (l) => {
        this.auth.add(l);
        return () => void this.auth.delete(l);
      },
      index: async (u) => {
        net();
        own(u);
        return [...s.of(u).values()].map(({ kind, id, rev }) => ({ kind, id, rev }));
      },
      rows: async (u, kind, ids) => {
        net();
        own(u);
        // Wie über jsonb und HTTP: nur, was JSON übersteht.
        return JSON.parse(
          JSON.stringify(
            [...s.of(u).values()].filter((r) => r.kind === kind && ids.includes(r.id)),
          ),
        );
      },
      put: async (u, row, expected) => {
        net();
        own(u);
        const k = `${row.kind}:${row.id}`;
        if ((s.of(u).get(k)?.rev ?? null) !== expected) return false;
        s.of(u).set(k, JSON.parse(JSON.stringify(row)));
        s.puts++;
        return true;
      },
      putBlob: async (p, d) => {
        net();
        own(p.split("/")[0]);
        if (d.length > 5e6) throw new Error("Teil zu groß");
        if (s.blobBudget-- <= 0) throw new CloudError("offline", "Failed to fetch");
        s.blobs.set(p, d.slice());
        s.uploads.push(p);
      },
      getBlob: async (p) => {
        net();
        own(p.split("/")[0]);
        return s.blobs.get(p)?.slice() ?? null;
      },
      removeBlobs: async (ps) => {
        net();
        for (const p of ps) s.blobs.delete(p);
      },
    };
  }
}

// ------------------------------------------------------------------- Testdaten

const A: CloudUser = { id: "user-a", email: "a@example.org" };
const B: CloudUser = { id: "user-b", email: "b@example.org" };

const day = simulateRallyDay({ seed: 1, scenario: "standard", year: 2026 });
/** Simulierte Fahrt, ausgegeben als echte: ohne das Kennzeichen "sim-". */
const real = <T>(x: T): T => JSON.parse(JSON.stringify(x).replaceAll('"sim-', '"echt-')) as T;
const rally: Rally = { ...real(day.rally), id: "rallye-1" };
const courses: Course[] = real(day.courses);
let runs: StageRun[] = [];
const T0 = day.samples[day.samples.length - 1].tMs + 60_000;

beforeAll(() => {
  let n = 0;
  runs = analyzeRecording(day.samples, {
    rally,
    courses,
    source: "dragy",
    newId: () => `lauf-${++n}`,
  });
  expect(runs.length).toBeGreaterThan(3);
});

const world = () => {
  const server = new FakeServer();
  const clock = { t: T0 };
  const phone = new Device(server, clock, A);
  const pc = new Device(server, clock, A);
  pc.link();
  return { server, clock, phone, pc };
};
async function record(d: Device, opts: { raw?: GpsSample[] } = {}) {
  await d.store.saveRally({ ...rally, armedAt: 5 } as Rally);
  for (const c of courses) await d.store.saveCourse(c);
  await d.store.saveRuns(runs);
  if (opts.raw) {
    const rec = await d.store.createRecording({
      id: "rec-1",
      rallyId: rally.id,
      deviceName: "DRG70",
    });
    const u = writeUbxFile(opts.raw);
    for (let i = 0; i < u.length; i += 400_000)
      await d.store.appendRecordingChunk(rec.id, u.subarray(i, i + 400_000), {
        firstMs: opts.raw[0].tMs,
        lastMs: opts.raw[opts.raw.length - 1].tMs,
      });
    await d.store.finishRecording(rec.id);
  }
}
const heads = async (d: Device) => (await d.store.listRuns()).map(({ samples: _s, ...h }) => h);
const bytes = async (d: Device, id: string) => {
  const p = (await d.store.sync.packed(id))!;
  return Buffer.concat(
    [
      p.tMs,
      p.lat,
      p.lon,
      p.speed,
      p.heading,
      p.height,
      p.hAcc,
      p.sAcc,
      p.numSv,
      p.fixType,
      p.timeValid,
    ].map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)),
  );
};

// ---------------------------------------------------------------------- Tests

describe("Kontoabgleich", () => {
  test("Handy den ganzen Tag offline, abends online: Rechner sieht bitgleich dasselbe", async () => {
    const { server, phone, pc } = world();
    phone.online = false;
    await record(phone);
    expect((await phone.sync.syncNow()).phase).toBe("offline");
    expect(phone.sync.getStatus().pending.runs).toBe(runs.length);
    expect(server.requests).toBe(0);

    phone.online = true;
    const st = await phone.sync.syncNow();
    expect(st.phase).toBe("ok");
    expect(st.pending).toEqual({ runs: 0, recordings: 0, other: 0 });

    await pc.sync.syncNow();
    expect(await heads(pc)).toEqual(await heads(phone));
    expect(await pc.store.listCourses()).toEqual(await phone.store.listCourses());
    // Nur am Handy läuft der Rallyetag.
    const { armedAt, ...plain } = (await phone.store.getRally(rally.id)) as Rally & {
      armedAt: number;
    };
    expect(armedAt).toBe(5);
    expect(await pc.store.getRally(rally.id)).toEqual(plain);
    for (const r of runs) {
      expect((await pc.store.getRun(r.id))!.samples).toEqual(
        (await phone.store.getRun(r.id))!.samples,
      );
      expect(Buffer.compare(await bytes(pc, r.id), await bytes(phone, r.id))).toBe(0);
    }
    // Noch einmal: kein Verkehr außer dem Nachsehen.
    const { puts, uploads } = server;
    const n = uploads.length;
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    expect(server.puts).toBe(puts);
    expect(server.uploads.length).toBe(n);
  });

  test("Rechner lädt erst nur Köpfe, Messpunkte beim Öffnen; aktuelle Rallyes vorab", async () => {
    const { phone, pc, clock } = world();
    await record(phone);
    await phone.sync.syncNow();
    clock.t += 30 * 86_400_000; // Rallye ist lange vorbei: nichts vorab laden
    await pc.sync.syncNow();
    expect(await pc.store.sync.packed(runs[0].id)).toBeNull();
    expect(pc.sync.isRemoteOnly(runs[0].id)).toBe(true);
    pc.online = false;
    expect((await pc.store.getRun(runs[0].id))!.samples.length).toBe(0);
    pc.online = true;
    expect(await pc.sync.ensureRunSamples(runs[0].id)).toBe(true);
    pc.online = false;
    expect((await pc.store.getRun(runs[0].id))!.samples.length).toBe(runs[0].samples.length);

    clock.t -= 30 * 86_400_000;
    const fresh = new Device(phone.server, clock, A);
    await fresh.sync.syncNow();
    fresh.online = false;
    expect((await fresh.store.getRun(runs[1].id))!.samples.length).toBe(runs[1].samples.length);
  });

  test("Tagesaufzeichnung: kompakt hoch, am Rechner wieder als UBX lesbar, abschaltbar", async () => {
    const { server, phone, pc } = world();
    await record(phone, { raw: day.samples });
    await phone.sync.setUploadRecordings(false);
    await phone.sync.syncNow();
    expect([...server.blobs.keys()].some((k) => k.includes("/recordings/"))).toBe(false);
    await phone.sync.setUploadRecordings(true);
    await phone.sync.syncNow();
    const parts = [...server.blobs].filter(([k]) => k.includes("/recordings/"));
    expect(parts.length).toBe(Math.ceil(day.samples.length / 100_000));
    const size = parts.reduce((a, [, b]) => a + b.length, 0);
    const per10h = ((size / day.samples.length) * 25 * 36_000) / 1e6;
    console.log(`Tagesaufzeichnung: ${per10h.toFixed(1)} MB je 10 h bei 25 Hz (Roh-UBX: 90 MB)`);
    expect(per10h).toBeLessThan(12);

    await pc.sync.syncNow();
    expect((await pc.store.listRecordings(rally.id))[0].chunks).toBe(0);
    const back = await decodeUbxChunks(pc.store.readRecordingChunks("rec-1"));
    const orig = await decodeUbxChunks(phone.store.readRecordingChunks("rec-1"));
    expect(back.samples.length).toBe(orig.samples.length);
    expect(packSamples(back.samples)).toEqual(packSamples(orig.samples));
    // Das Herunterladen darf keinen neuen Upload auslösen.
    const n = server.puts;
    await pc.sync.syncNow();
    expect(server.puts).toBe(n);
  });

  test("Änderung am Rechner kommt am Handy an – auch wenn die Handyuhr einen Tag nachgeht", async () => {
    const { phone, pc, clock } = world();
    phone.skew = -86_400_000;
    await record(phone);
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    clock.t += 1000;
    await pc.store.updateRun(runs[0].id, { officialResultMs: 233_100 });
    await pc.sync.syncNow();
    await phone.sync.syncNow();
    expect((await phone.store.getRun(runs[0].id))!.officialResultMs).toBe(233_100);
    // Danach am Handy korrigiert: gilt, obwohl der Zeitstempel "älter" ist.
    clock.t += 1000;
    await phone.store.updateRun(runs[0].id, { officialResultMs: 234_000 });
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    expect((await pc.store.getRun(runs[0].id))!.officialResultMs).toBe(234_000);
    expect(pc.sync.getStatus().conflicts).toEqual([]);
  });

  test("gleichzeitig verschiedene Felder: beides bleibt; gleiches Feld: neuere gilt und wird gemeldet", async () => {
    const { phone, pc, clock } = world();
    await record(phone);
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    phone.online = false;
    const id = runs[0].id;
    await phone.store.updateRun(id, { officialResultMs: 200_000, label: "Regen" });
    clock.t += 5000;
    await pc.store.updateRun(id, { officialResultMs: 201_000 });
    const c = (await pc.store.getCourse(courses[0].id))!;
    await pc.store.saveCourse({ ...c, name: "Umbenannt", updatedAt: clock.t });
    const c2 = (await phone.store.getCourse(courses[0].id))!;
    await phone.store.saveCourse({ ...c2, lengthM: 4321, updatedAt: clock.t - 3000 });
    await pc.sync.syncNow();
    phone.online = true;
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    for (const d of [phone, pc]) {
      const r = (await d.store.getRun(id))!;
      expect(r.officialResultMs).toBe(201_000);
      expect(r.label).toBe("Regen");
      expect(r.samples).toEqual((await phone.store.getRun(id))!.samples);
      const x = (await d.store.getCourse(courses[0].id))!;
      expect([x.name, x.lengthM]).toEqual(["Umbenannt", 4321]);
    }
    expect(phone.sync.getStatus().conflicts.join()).toContain("3:21,0 behalten, 3:20,0 verworfen");
  });

  test("Löschen an einem Gerät; spätere Bearbeitung am anderen gewinnt gegen das Löschen", async () => {
    const { server, phone, pc, clock } = world();
    await record(phone);
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    await pc.store.deleteRun(runs[0].id);
    await pc.store.deleteRun(runs[1].id);
    clock.t += 5000;
    await phone.store.updateRun(runs[1].id, { officialResultMs: 99_000 });
    await pc.sync.syncNow();
    expect([...server.blobs.keys()].some((k) => k.includes(`/${runs[0].id}/`))).toBe(false);
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    for (const d of [phone, pc]) {
      expect(await d.store.getRun(runs[0].id)).toBeNull();
      const r = (await d.store.getRun(runs[1].id))!;
      expect(r.officialResultMs).toBe(99_000);
      expect(r.samples.length).toBe(runs[1].samples.length);
    }
    expect(phone.sync.getStatus().conflicts.length).toBe(1);
    // Nie hochgeladene, hier gelöschte Läufe hinterlassen keine Spur.
    await phone.store.saveRun({ ...runs[0], id: "kurz" });
    await phone.store.deleteRun("kurz");
    await phone.sync.syncNow();
    expect(server.of(A.id).has("runs:kurz")).toBe(false);
  });

  test("abgebrochener Upload macht beim fehlenden Teil weiter, auch nach einem Neustart", async () => {
    const { server, phone, pc } = world();
    await record(phone, { raw: day.samples });
    const total = runs.length + Math.ceil(day.samples.length / 100_000);
    server.blobBudget = runs.length + 1; // mitten in der Tagesaufzeichnung
    expect((await phone.sync.syncNow()).phase).toBe("offline");
    expect(phone.sync.getStatus().pending.recordings).toBe(1);
    expect(server.of(A.id).has("recordings:rec-1")).toBe(false); // kein halber Datensatz
    phone.restart();
    server.blobBudget = Infinity;
    expect((await phone.sync.syncNow()).phase).toBe("ok");
    expect(server.uploads.length).toBe(total);
    expect(new Set(server.uploads).size).toBe(total);
    await pc.sync.syncNow();
    expect(await heads(pc)).toEqual(await heads(phone));
  });

  test("Neustart mit offenen Änderungen verliert nichts", async () => {
    const { phone, pc } = world();
    phone.online = false;
    await record(phone);
    await phone.store.updateRun(runs[2].id, { label: "x" });
    phone.restart();
    await phone.sync.syncNow();
    expect(phone.sync.getStatus().pending.runs).toBe(runs.length);
    phone.online = true;
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    expect((await pc.store.getRun(runs[2].id))!.label).toBe("x");
  });

  test("Bearbeiten während des Hochladens geht in der nächsten Runde hoch", async () => {
    const { server, phone, pc } = world();
    await record(phone);
    const orig = server.blobs.set.bind(server.blobs);
    let once = true;
    server.blobs.set = (k, v) => {
      if (once && k.includes(`/${runs[0].id}/`)) {
        once = false;
        void phone.store.updateRun(runs[0].id, { officialResultMs: 77_000 });
      }
      return orig(k, v);
    };
    await phone.sync.syncNow();
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    expect((await pc.store.getRun(runs[0].id))!.officialResultMs).toBe(77_000);
    expect(phone.sync.getStatus().pending.runs).toBe(0);
  });

  test("zwei Konten auf einem Gerät werden nicht vermischt", async () => {
    const { server, phone } = world();
    await record(phone);
    await phone.sync.syncNow();
    await phone.store.updateRun(runs[0].id, { label: "nur A" });
    phone.user = B;
    const st = await phone.sync.syncNow();
    expect(st.phase).toBe("other-account");
    expect([st.account?.id, st.otherAccount?.id]).toEqual([A.id, B.id]);
    expect(server.of(B.id).size).toBe(0);
    // Ungesichertes schützt vor dem Entfernen.
    await expect(phone.sync.resolveAccount("replace")).rejects.toThrow("noch Daten");
    phone.user = A;
    await phone.sync.syncNow();
    phone.user = B;
    await phone.sync.syncNow();
    await phone.sync.resolveAccount("replace");
    expect(phone.sync.getStatus().phase).toBe("ok");
    expect(await phone.store.listRuns()).toEqual([]);
    expect(server.of(B.id).size).toBe(0);
    phone.user = A;
    await phone.sync.syncNow();
    await phone.sync.resolveAccount("replace");
    expect((await phone.store.getRun(runs[0].id))!.label).toBe("nur A");
    phone.user = B;
    await phone.sync.syncNow();
    for (const r of runs) await phone.sync.ensureRunSamples(r.id);
    phone.user = A;
    await phone.sync.syncNow();
    for (const r of runs) expect(await phone.sync.ensureRunSamples(r.id)).toBe(true);
    phone.user = B;
    await phone.sync.syncNow();
    await phone.sync.resolveAccount("adopt");
    expect(server.of(B.id).has(`runs:${runs[0].id}`)).toBe(true);
    expect(server.of(A.id).get(`runs:${runs[0].id}`)!.deleted).toBe(false);
  });

  test("Kontospeicher nicht eingerichtet: klarer Zustand, keine Fehlerschleife, Aufnahme läuft weiter", async () => {
    const { server, phone } = world();
    server.setUp = false;
    const off = phone.sync.start();
    await record(phone);
    expect((await phone.sync.syncNow()).phase).toBe("setup-missing");
    const n = server.requests;
    await phone.store.updateRun(runs[0].id, { label: "geht" });
    await new Promise((r) => setTimeout(r, 4500));
    expect(server.requests).toBe(n);
    expect((await phone.store.getRun(runs[0].id))!.label).toBe("geht");
    server.setUp = true;
    expect((await phone.sync.syncNow({ manual: true })).phase).toBe("ok");
    off();
  }, 10_000);

  test("Simuliertes bleibt auf dem Gerät", async () => {
    const { server, phone } = world();
    const sim = analyzeRecording(day.samples, {
      rally: day.rally,
      courses: day.courses,
      source: "sim",
    });
    await phone.store.saveRally({ ...day.rally, id: "sim-1" });
    for (const c of day.courses) await phone.store.saveCourse({ ...c, id: `sim-${c.id}` });
    await phone.store.saveRuns(sim.map((r) => ({ ...r, rallyId: "sim-1" })));
    await phone.store.saveVideo({ runId: sim[0].id, fileName: "demo.mp4" });
    const rec = await phone.store.createRecording({ rallyId: "sim-1" });
    await phone.store.appendRecordingChunk(rec.id, writeUbxFile(day.samples.slice(0, 100)));
    await phone.store.finishRecording(rec.id);
    const st = await phone.sync.syncNow();
    expect(st.phase).toBe("ok");
    expect(st.pending).toEqual({ runs: 0, recordings: 0, other: 0 });
    expect(server.of(A.id).size).toBe(0);
    expect(server.blobs.size).toBe(0);
  });

  test("während einer WP ruht der Abgleich, danach geht es von selbst weiter", async () => {
    const { server, phone } = world();
    await record(phone);
    let busy = true;
    const ls = new Set<() => void>();
    const host: SyncHost = {
      blocked: () => busy,
      subscribe: (l) => {
        ls.add(l);
        return () => void ls.delete(l);
      },
    };
    phone.sync.attach(host);
    const off = phone.sync.start();
    expect((await phone.sync.syncNow()).phase).toBe("paused");
    expect(server.requests).toBe(0);
    busy = false;
    for (const l of ls) l();
    await new Promise((r) => setTimeout(r, 2500));
    expect(phone.sync.getStatus().phase).toBe("ok");
    off();
  });

  test("Ziellinie am Rechner verschoben: am Handy offline gefahrene Läufe werden neu geschnitten", async () => {
    const { phone, pc, clock } = world();
    const first = runs.filter((r) => r.courseId === courses[0].id && r.status === "complete");
    expect(first.length).toBeGreaterThan(1);
    await phone.store.saveRally(rally);
    for (const c of courses) await phone.store.saveCourse(c);
    await phone.store.saveRun(first[0]);
    await phone.sync.syncNow();
    await pc.sync.syncNow();

    phone.online = false;
    clock.t += 1000;
    await phone.store.saveRun(first[1]);
    const mk = (d: Device) => {
      const s = new StageSession({ store: d.store });
      d.sync.attach({
        blocked: () => false,
        subscribe: s.subscribe,
        exclusive: (j) => s.exclusive(j),
        absorb: (c) => s.absorb(c),
      });
      return s;
    };
    const sPc = mk(pc);
    mk(phone);
    const c = (await pc.store.getCourse(courses[0].id))!;
    // 60 m vor dem Ziel liegt ein echter Punkt des Laufs.
    const near = first[0].samples.filter((x) => x.tMs < first[0].finishMs! - 3000).pop()!;
    await sPc.saveCourse({
      ...c,
      finish: { ...c.finish, lat: near.lat, lon: near.lon, headingDeg: null },
      updatedAt: clock.t,
    });
    await pc.sync.syncNow();
    phone.online = true;
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    for (const d of [phone, pc])
      for (const f of first.slice(0, 2)) {
        const r = (await d.store.getRun(f.id))!;
        expect(r.driveTimeMs!).toBeLessThan(f.driveTimeMs! - 2000);
        expect(r.samples.length).toBeGreaterThan(1000);
      }
    expect(await heads(pc)).toEqual(await heads(phone));
  });

  test("Speicher im Konto neu angelegt: Gerät lädt alles wieder hoch", async () => {
    const { server, phone, pc } = world();
    await record(phone);
    await phone.sync.syncNow();
    server.tables.clear();
    server.blobs.clear();
    await phone.sync.syncNow();
    await pc.sync.syncNow();
    expect((await pc.store.getRun(runs[0].id))!.samples.length).toBe(runs[0].samples.length);
    expect(await heads(pc)).toEqual(await heads(phone));
  });
});

describe("Bausteine", () => {
  test("Codec verlustfrei, auch bei krummen Zeiten und Extremwerten", async () => {
    const s: GpsSample[] = day.samples.slice(0, 500).map((x, i) => ({
      ...x,
      tMs: x.tMs + i / 3,
      lat: i % 2 ? 90 : -90,
      lon: i % 2 ? 180 : -180,
      hAccM: 1e9,
    }));
    for (const list of [s, day.samples.slice(0, 500), []]) {
      const p = packSamples(list);
      expect(decodeBlock(await decompress(await compress(encodeBlock(p))))).toEqual(p);
    }
    const keep = globalThis.CompressionStream;
    // @ts-expect-error Browser ohne CompressionStream
    delete globalThis.CompressionStream;
    const p = packSamples(s);
    expect(decodeBlock(await decompress(await compress(encodeBlock(p))))).toEqual(p);
    globalThis.CompressionStream = keep;
  });

  test("Zusammenführen: Linie vom Rechner, Richtung vom Handy, veralteter Verlauf fällt weg", () => {
    const c = courses[0];
    const base = { ...c, reference: null, finish: { ...c.finish, headingDeg: null } };
    const phone = {
      ...base,
      finish: { ...base.finish, headingDeg: 90 },
      reference: { lat: [1], lon: [1], heightM: [0], distM: [0] },
    };
    const pc = { ...base, finish: { ...base.finish, lat: base.finish.lat + 0.001 } };
    const m = merge3("courses", base, phone, pc, "local").item as unknown as Course;
    expect(m.finish.lat).toBe(pc.finish.lat);
    expect(m.finish.headingDeg).toBe(90);
    expect(m.reference).toBeNull();
  });

  test("Zusammenführen: WPs beidseitig ergänzt, gelöschte Läufe vereinigt", () => {
    const st = (id: string, number = id) => ({
      id,
      number,
      courseId: "c",
      plannedStartMs: null,
      startRule: "launch",
    });
    const base = { ...rally, stages: [st("1"), st("2")], deletedRuns: [] };
    const l = {
      ...base,
      stages: [st("1"), st("2"), st("3")],
      deletedRuns: [{ courseId: "c", launchMs: 1 }],
    };
    const r = {
      ...base,
      stages: [st("1", "WP 1b"), st("4")],
      deletedRuns: [{ courseId: "c", launchMs: 2 }],
    };
    const m = merge3("rallies", base, l, r, "remote").item as {
      stages: { number: string }[];
      deletedRuns: unknown[];
    };
    expect(m.stages.map((x) => x.number)).toEqual(["WP 1b", "4", "3"]);
    expect(m.deletedRuns.length).toBe(2);
  });
});

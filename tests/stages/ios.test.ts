import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";

const root = join(import.meta.dir, "../..");
const dir = join(root, "ios/App/App/StageRecorder");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const swiftFiles = readdirSync(dir).filter((f) => f.endsWith(".swift"));
const swift = Object.fromEntries(swiftFiles.map((f) => [f, readFileSync(join(dir, f), "utf8")]));
const allSwift = Object.values(swift).join("\n");
const enginePath = join(dir, "stage-engine.js");
const nativePath = join(root, "src/lib/stages/transport/native.ts");

const METHODS = [
  "configure",
  "start",
  "stop",
  "getStatus",
  "listRecordings",
  "readRecording",
  "deleteRecording",
  "openSettings",
];

/** Alle Hex-Literale eines Swift-Arrays als Bytes. */
function bytesOf(source: string, name: string): number[] {
  const body = source.match(new RegExp(`${name}: \\[UInt8\\] = \\[([^\\]]*)\\]`))?.[1] ?? "";
  return [...body.matchAll(/0x([0-9A-Fa-f]{2})/g)].map((m) => parseInt(m[1], 16));
}

describe("Plugin", () => {
  const plugin = swift["StageRecorderPlugin.swift"];

  test("bietet genau die vereinbarten Methoden", () => {
    const declared = [...plugin.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]);
    expect(declared).toEqual(METHODS);
    for (const name of METHODS)
      expect(plugin).toContain(`@objc func ${name}(_ call: CAPPluginCall)`);
    expect(plugin).toContain('jsName = "StageRecorder"');
  });

  test("meldet genau die vereinbarten Ereignisse", () => {
    const events = [...plugin.matchAll(/notifyListeners\("(\w+)"/g)].map((m) => m[1]).sort();
    expect(events).toEqual(["samples", "stageEvent", "status"]);
  });

  test.skipIf(!existsSync(nativePath))("passt zu transport/native.ts", () => {
    const native = readFileSync(nativePath, "utf8");
    expect(native).toContain("StageRecorder");
    const body = native.match(/interface \w*Plugin\w*[^{]*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    const used = [...body.matchAll(/^ {2}(\w+)\(/gm)]
      .map((m) => m[1])
      .filter((n) => n !== "addListener");
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(METHODS).toContain(name);
  });

  test("wird im Startfenster wirklich angemeldet", () => {
    expect(swift["MainViewController.swift"]).toContain(
      "registerPluginInstance(StageRecorderPlugin())",
    );
    expect(read("ios/App/App/SceneDelegate.swift")).toContain(
      "rootViewController = MainViewController()",
    );
    const board = read("ios/App/App/Base.lproj/Main.storyboard");
    expect(board).toContain(
      'customClass="MainViewController" customModule="App" customModuleProvider="target"',
    );
  });

  test("setzt die Aufnahme nach einem Neustart ohne Fenster fort", () => {
    const launch = read("ios/App/App/AppDelegate.swift").match(
      /didFinishLaunchingWithOptions[\s\S]*?return true/,
    )?.[0];
    expect(launch).toContain("StageRecorder.shared.resumeIfArmed()");
  });
});

describe("Was an die Dragy gesendet wird", () => {
  test("nur Handshake und 25-Hz-Befehl", () => {
    const writes = [...allSwift.matchAll(/\.writeValue\(Data\(([^)]+)\)/g)].map((m) => m[1]);
    expect(writes.length).toBe((allSwift.match(/\.writeValue\(/g) ?? []).length);
    expect(new Set(writes)).toEqual(new Set(["answer", "DragyProtocol.rate25HzCommand"]));
  });

  test("25-Hz-Befehl stimmt samt Prüfsumme", () => {
    const cmd = bytesOf(swift["DragyProtocol.swift"], "rate25HzCommand");
    expect(Buffer.from(cmd).toString("hex").toUpperCase()).toBe(
      "B562068A0A00000300000100213028001753",
    );
    let a = 0;
    let b = 0;
    for (const byte of cmd.slice(2, -2)) {
      a = (a + byte) & 0xff;
      b = (b + a) & 0xff;
    }
    expect([a, b]).toEqual(cmd.slice(-2));
  });

  test("verbotene Befehle und Kanäle kommen nicht vor", () => {
    const hex = allSwift.replace(/0x|[\s,]/gi, "").toUpperCase();
    expect(hex).not.toContain("B5620641"); // Transfer192Mode: brennt OTP dauerhaft
    expect(allSwift).not.toMatch(/0x06,\s*0x41/i);
    expect(allSwift).not.toMatch(/FD05|FD11/i); // MCU-Update, Werkstest
    expect(allSwift).not.toMatch(/00006287|00006487/i); // DFU
    const channels = new Set(allSwift.match(/"FD0[0-9A-F]"/g));
    expect(channels).toEqual(new Set(['"FD00"', '"FD01"', '"FD02"', '"FD03"', '"FD04"']));
  });
});

describe("Projektdateien", () => {
  const plist = read("ios/App/App/Info.plist");
  const pbx = read("ios/App/App.xcodeproj/project.pbxproj");
  const section = (name: string) =>
    pbx.match(new RegExp(`Begin ${name} section \\*/([\\s\\S]*?)/\\* End ${name}`))?.[1] ?? "";

  test("Info.plist: Bluetooth-Text und Hintergrundmodus", () => {
    expect(plist).toMatch(
      /<key>NSBluetoothAlwaysUsageDescription<\/key>\s*<string>[^<]{20,}<\/string>/,
    );
    const modes =
      plist.match(/<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? "";
    expect([...modes.matchAll(/<string>([^<]+)</g)].map((m) => m[1])).toEqual([
      "bluetooth-central",
    ]);
  });

  test("alle Swift-Dateien werden kompiliert, die Engine liegt im Paket", () => {
    const sources = section("PBXSourcesBuildPhase");
    for (const file of swiftFiles) expect(sources).toContain(`/* ${file} in Sources */`);
    expect(section("PBXResourcesBuildPhase")).toContain("/* stage-engine.js in Resources */");
    expect(pbx).not.toContain("SelfTest");
  });

  test("Angaben für den Upload zu Apple sind vollständig", () => {
    expect(plist).toMatch(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);
    // Ohne diesen Text stürzt iOS ab, sobald jemand im Dateifeld "Foto aufnehmen" wählt.
    expect(plist).toContain("<key>NSCameraUsageDescription</key>");
    expect(section("PBXResourcesBuildPhase")).toContain("/* PrivacyInfo.xcprivacy in Resources */");
    const privacy = read("ios/App/App/PrivacyInfo.xcprivacy");
    expect(privacy).toContain("NSPrivacyAccessedAPICategoryUserDefaults");
    expect(privacy).toContain("NSPrivacyAccessedAPICategoryFileTimestamp");
  });

  test("Kennungen sind eindeutig und alle Verweise auflösbar", () => {
    const ids = [...pbx.matchAll(/^\t\t([0-9A-F]{24})(?: \/\*.*?\*\/)? = \{/gm)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const known = new Set(ids);
    for (const m of pbx.matchAll(/\b[0-9A-F]{24}\b/g)) expect(known.has(m[0])).toBe(true);
  });
});

describe("GitHub-Abläufe", () => {
  test("Actions sind auf einen festen Stand genagelt", () => {
    for (const file of ["ios-check.yml", "ios-testflight.yml"]) {
      const uses = [...read(`.github/workflows/${file}`).matchAll(/uses: (\S+)/g)].map((m) => m[1]);
      expect(uses.length).toBeGreaterThan(0);
      for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
    }
  });
});

describe.skipIf(!existsSync(enginePath))("Engine-Bündel", () => {
  /** Nackte JavaScript-Umgebung wie JavaScriptCore: ohne DOM, Timer, TextDecoder, crypto. */
  function load() {
    const context = createContext({});
    runInContext(readFileSync(enginePath, "utf8"), context);
    return (call: string, arg?: string) =>
      runInContext(
        `StageBridge.${call}(${arg === undefined ? "" : JSON.stringify(arg)})`,
        context,
      ) as string;
  }

  test("stellt StageBridge ohne Browser-Funktionen bereit", () => {
    const context = createContext({});
    runInContext(readFileSync(enginePath, "utf8"), context);
    for (const name of ["configure", "pushHex", "flush", "snapshot"]) {
      expect(runInContext(`typeof StageBridge.${name}`, context)).toBe("function");
    }
  });

  const simPath = join(root, "src/lib/stages/sim/index.ts");
  type Event = Record<string, any>;

  /** Schickt den Strom in 0,2-s-Paketen wie StageEngineHost.swift. */
  function feed(call: ReturnType<typeof load>, bytes: Uint8Array, events: Event[]) {
    for (let i = 0; i < bytes.length; i += 500) {
      const json = JSON.parse(
        call("pushHex", Buffer.from(bytes.subarray(i, i + 500)).toString("hex")),
      );
      if (!Array.isArray(json)) throw new Error(`Engine: ${json.error}`);
      events.push(...json);
    }
  }
  const raceRuns = (events: Event[]) =>
    events
      .filter((e) => e.type === "run" && e.run.status === "complete" && e.run.kind === "race")
      .map((e) => e.run);

  test.skipIf(!existsSync(simPath))(
    "erkennt einen simulierten Rallyetag mit den Feldern, die Swift liest",
    async () => {
      const { simulateRallyDay, toUbxStream } = await import(simPath);
      const day = simulateRallyDay({ seed: 1, scenario: "standard" });
      const call = load();
      call("configure", JSON.stringify({ rally: day.rally, courses: day.courses }));
      const events: Event[] = [];
      feed(call, toUbxStream(day.samples), events);
      events.push(...JSON.parse(call("flush")));

      const expected = day.truth.filter((t: any) => t.expect === "complete");
      expect(raceRuns(events).map((r) => r.stageId)).toEqual(expected.map((t: any) => t.stageId));
      for (const r of raceRuns(events)) {
        expect(r.samples).toHaveLength(0);
        for (const key of ["finishMs", "driveTimeMs"]) expect(typeof r[key]).toBe("number");
      }
      const finish = events.find((e) => e.type === "finish")!;
      for (const key of ["tMs", "driveTimeMs"]) expect(typeof finish[key]).toBe("number");
      expect(typeof finish.courseId).toBe("string");
      expect(typeof finish.provisional).toBe("boolean");
    },
    120_000,
  );

  test.skipIf(!existsSync(simPath))(
    "übersteht einen App-Neustart mitten in der WP (Regeln aus ReplayPlan in RecorderPolicy.swift)",
    async () => {
      const { simulateRallyDay, toUbxStream } = await import(simPath);
      const day = simulateRallyDay({ seed: 1, scenario: "standard" });
      const config = { rally: day.rally, courses: day.courses };
      const done = day.truth.filter((t: any) => t.expect === "complete");
      const bytesOfRange = (from: number, to: number) =>
        toUbxStream(day.samples.filter((s: any) => s.tMs >= from && s.tMs < to)) as Uint8Array;

      for (const target of done) {
        const killed = (target.launchMs + target.finishMs) / 2;
        const replayFrom = Math.min(killed - 45 * 60_000, target.launchMs - 2 * 60_000);
        const completed = done
          .filter((t: any) => t.finishMs < killed && t.launchMs < replayFrom + 60_000)
          .map((t: any) => t.stageId);
        const call = load();
        call("configure", JSON.stringify({ ...config, completedStageIds: completed }));
        const events: Event[] = [];
        feed(call, bytesOfRange(replayFrom, killed), events);
        // 20 s Lücke, bis iOS die App neu gestartet und die Dragy verbunden hat
        feed(call, bytesOfRange(killed + 20_000, target.finishMs + 5 * 60_000), events);
        events.push(...JSON.parse(call("flush")));
        const run = raceRuns(events).find((r) => r.stageId === target.stageId);
        expect(run).toBeDefined();
        expect(Math.abs(run!.finishMs - target.finishMs)).toBeLessThan(500);
      }
    },
    120_000,
  );

  test.skipIf(!existsSync(simPath))(
    "gelöschter Lauf: Die Vorgabe der Oberfläche bestimmt die WP des nächsten Durchgangs",
    async () => {
      const { simulateRallyDay, toUbxStream } = await import(simPath);
      const day = simulateRallyDay({ seed: 1, scenario: "standard" });
      const done = day.truth.filter((t: any) => t.expect === "complete");
      const later = done.find((t: any) =>
        done.some((o: any) => o.courseId === t.courseId && o.launchMs < t.launchMs),
      );
      const first = done.find((t: any) => t.courseId === later.courseId);
      const bytes = toUbxStream(
        day.samples.filter(
          (s: any) => s.tMs >= first.launchMs - 3 * 60_000 && s.tMs < first.finishMs + 5 * 60_000,
        ),
      );
      const stageAfter = (completed: string[]) => {
        // Planzeiten weglassen: Sie würden die Zuordnung unabhängig von der Liste festlegen.
        const stages = day.rally.stages.map((s: any) => ({ ...s, plannedStartMs: null }));
        const call = load();
        call(
          "configure",
          JSON.stringify({
            rally: { ...day.rally, stages },
            courses: day.courses,
            completedStageIds: completed,
          }),
        );
        const events: Event[] = [];
        feed(call, bytes, events);
        events.push(...JSON.parse(call("flush")));
        return raceRuns(events).find((r) => r.courseId === first.courseId)?.stageId;
      };
      // Ein Fehllauf stand als WP 1 in der Liste: Der echte Durchgang hieße sonst WP 4.
      expect(stageAfter([first.stageId])).toBe(later.stageId);
      expect(stageAfter([])).toBe(first.stageId);
    },
    120_000,
  );
});

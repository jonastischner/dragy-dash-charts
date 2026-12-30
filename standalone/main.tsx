// Eigenständige Vorführung des WP-Moduls: eine HTML-Datei, kein Konto, kein Netz.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ProgressBar } from "../src/components/dragy/stages/parts";
import { DEMO_IDS, seedDemo, simPlayer } from "../src/components/dragy/stages/simPlayer";
import { StagesWorkspace } from "../src/components/dragy/stages/StagesWorkspace";
import { StageSession } from "../src/lib/stages/session";
import { createStageStore } from "../src/lib/stages/store";
import "./styles.css";

/** Hell/Dunkel: data-theme gewinnt, sonst die Einstellung des Systems. */
function followTheme() {
  const root = document.documentElement;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    const forced = root.getAttribute("data-theme");
    const dark = forced ? forced === "dark" : media.matches;
    root.classList.toggle("dark", dark);
    root.style.colorScheme = dark ? "dark" : "light";
  };
  apply();
  media.addEventListener("change", apply);
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}
followTheme();

// Nur im Arbeitsspeicher: läuft auch dort, wo der Browser Speicher sperrt, und
// startet jedes Mal frisch.
const store = createStageStore("memory");
const session = new StageSession({
  store,
  binding: () => {
    throw new Error(
      "Eine echte Dragy verbindet sich nur in der App. Probiere hier die Testrallye.",
    );
  },
});

let seeded: Promise<void> | null = null;

function App() {
  const [progress, setProgress] = useState<{ done: number; label: string } | null>({
    done: 0,
    label: "Beispieldaten entstehen",
  });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    seeded ??= seedDemo(store, (done, label) => setProgress({ done, label }));
    seeded
      .then(() => setProgress(null))
      .catch((e) => {
        setError(e instanceof Error ? e.message : String(e));
        setProgress(null);
      });
  }, []);
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <main
        className="mx-auto max-w-[1200px] px-4 pb-16 md:px-6"
        style={{ paddingTop: "calc(16px + env(safe-area-inset-top))" }}
      >
        {error && <p className="mb-4 text-body text-destructive">{error}</p>}
        {progress ? (
          <div className="mx-auto max-w-md pt-[22dvh]">
            <h1 className="text-title text-foreground">WP-Zeitnahme</h1>
            <p className="mb-6 mt-2 text-body text-muted-foreground">
              Zwei simulierte Rallyes werden gerade gefahren und ausgewertet.
            </p>
            <ProgressBar value={progress.done} label={`${progress.label},`} />
          </div>
        ) : (
          <StagesWorkspace demo session={session} initialView={{ name: "today" }} />
        )}
      </main>
    </div>
  );
}

// Für die automatischen Tests der Vorführung.
Object.assign(window, { wpDemo: { store, session, simPlayer, DEMO_IDS } });

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

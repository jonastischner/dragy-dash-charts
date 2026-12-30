// Client-Einstieg der iPhone-App (nur mit CAPACITOR_BUILD=true, siehe vite.config.ts).
// Der normale Einstieg von TanStack Start übernimmt vom Server gerendertes HTML. In der
// App gibt es keinen Server – alles liegt im App-Paket –, deshalb hier selbst rendern.
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { getRouter } from "./router";

const router = getRouter();

// React wartet bis zu 60 s auf Stylesheets aus dem Netz. Bei schwachem Empfang bliebe der
// Bildschirm so lange leer, deshalb lädt die App hier nur Dateien aus dem eigenen Paket.
const rootOptions = router.routeTree.options;
const head = rootOptions.head;
if (head) {
  rootOptions.head = async (ctx) => {
    const tags = await head(ctx);
    return { ...tags, links: tags.links?.filter((l) => !/^https?:/.test(l?.href ?? "")) };
  };
}

createRoot(document).render(<RouterProvider router={router} />);

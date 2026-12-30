// Verbindung zu "Veranstaltungen" (Supabase). Nur die App bindet diese Datei ein, die
// eigenständige Vorführung nicht.
import {
  createEvent,
  extractEventPdf,
  listEvents,
  listStages,
  uploadEventPdf,
} from "@/lib/dragy/events";
import type { StagesCloud } from "./context";

export const createStagesCloud = (loggedIn: boolean): StagesCloud => ({
  loggedIn,
  async listEvents() {
    return (await listEvents()).map((e) => ({
      id: e.id,
      name: e.name,
      dateStart: e.datumStart,
      dateEnd: e.datumEnde,
    }));
  },
  async listStages(eventId) {
    return (await listStages(eventId)).map((s) => ({
      number: s.wpNummer,
      name: s.name,
      lengthKm: s.laengeKm,
      startIso: s.startUhrzeit,
      startText: null,
      finishText: null,
    }));
  },
  async readPdf(file, rally) {
    const eventId =
      rally.eventId ??
      (
        await createEvent({
          name: rally.name,
          datumStart: rally.dateStart,
          datumEnde: rally.dateEnd,
        })
      ).id;
    const r = await extractEventPdf(await uploadEventPdf(eventId, file));
    return {
      eventId,
      stages: r.stages.map((s) => ({
        number: s.wpNummer,
        name: s.name,
        lengthKm: s.laengeKm,
        startIso: s.startUhrzeit,
        startText: s.startKoordinate ?? null,
        finishText: s.zielKoordinate ?? null,
      })),
    };
  },
});

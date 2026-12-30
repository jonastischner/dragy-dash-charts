import { describe, expect, test } from "bun:test";
import { parseCoordinate, parseCoordinates } from "../../src/lib/stages/coords";

const P = { lat: 51.4321, lon: 6.8765 };
const near = (t: string, want: { lat: number; lon: number } = P) => {
  const p = parseCoordinate(t);
  expect(p, t).not.toBeNull();
  expect(Math.abs((p as typeof P).lat - want.lat), t).toBeLessThan(2e-5);
  expect(Math.abs((p as typeof P).lon - want.lon), t).toBeLessThan(2e-5);
};

describe("Koordinaten", () => {
  test("Dezimalgrad mit Punkt und Komma", () => {
    for (const t of [
      "51.4321, 6.8765",
      "51.4321,6.8765",
      "51.4321 6.8765",
      "51.4321; 6.8765",
      "51.4321 / 6.8765",
      "(51.4321, 6.8765)",
      "51,4321, 6,8765",
      "51,4321 6,8765",
      "51,4321,6,8765",
      "51,4321; 6,8765",
      "51,4321° N 6,8765° O",
      "51.4321°N, 6.8765°E",
      "51.4321° 6.8765°",
      "N 51.4321 E 6.8765",
      "N51.43210° E6.87650°",
      "E 6.8765 N 51.4321",
      "6.8765 E, 51.4321 N",
      "Lat: 51.4321 Lon: 6.8765",
      "Breite: 51,4321 Länge: 6,8765",
      "Breitengrad 51,4321\nLängengrad 6,8765",
    ])
      near(t);
    near("-33.8688, 151.2093", { lat: -33.8688, lon: 151.2093 });
    near("33.8688 S 151.2093 E", { lat: -33.8688, lon: 151.2093 });
    near("43,5804° N 7,1251° W", { lat: 43.5804, lon: -7.1251 });
  });

  test("Grad/Minuten und Grad/Minuten/Sekunden", () => {
    for (const t of [
      "N 51° 25.926' E 006° 52.590'",
      "N51°25.926 E006°52.590",
      "N 51 25.926 E 006 52.590",
      "N 51° 25,926' O 6° 52,590'",
      "51° 25.926′ N, 6° 52.590′ E",
      `51°25'55.6"N 6°52'35.4"E`,
      `51°25'55.6"N6°52'35.4"E`,
      "51°25′55,6″ N, 6°52′35,4″ O",
      "51º 25’ 55.6’’ N 6º 52’ 35.4’’ E",
      `N 51° 25' 55.6" / E 6° 52' 35.4"`,
      "51 25 55.6 N 6 52 35.4 E",
    ])
      near(t);
    near("S 33° 51.5' W 70° 10.1'", { lat: -33.858333, lon: -70.168333 });
  });

  test("Kartenlinks", () => {
    for (const t of [
      "https://maps.google.com/?q=51.4321,6.8765",
      "https://www.google.com/maps/search/?api=1&query=51.4321%2C6.8765",
      "https://www.google.com/maps/@51.4321,6.8765,15z",
      "https://www.google.de/maps/place/X/@51.4000,6.8000,17z/data=!3m1!4b1!4m4!3m3!8m2!3d51.4321!4d6.8765?entry=ttu",
      "https://maps.apple.com/?ll=51.4321,6.8765&q=Start",
      "https://maps.apple.com/?address=X&ll=51.4321,6.8765",
      "https://www.openstreetmap.org/?mlat=51.4321&mlon=6.8765#map=15/51.4/6.8",
      "geo:51.4321,6.8765",
    ])
      near(t);
    expect(parseCoordinate("https://maps.app.goo.gl/AbC123")).toBeNull();
  });

  test("mehrzeilige Unterlagen mit Beschriftung, vier Sprachen", () => {
    const labels = (t: string) => parseCoordinates(t).map((c) => [c.label, c.lat, c.lon]);
    const want = [
      ["Start", 51.4321, 6.8765],
      ["Ziel", 51.4501, 6.9001],
    ];
    for (const t of [
      "Start: 51.4321, 6.8765\nZiel: 51.4501, 6.9001",
      "WP 1 Musterwald 12,45 km\nStart: 51,4321 / 6,8765 Ziel: 51,4501 / 6,9001",
      "WP1;Start;51.4321;6.8765;Ziel;51.4501;6.9001",
      "Start\n51.4321, 6.8765\nZiel\n51.4501, 6.9001",
      "51.4321 N 6.8765 E Start\n51.4501 N 6.9001 E Ziel",
      "Départ : 51.4321, 6.8765\nArrivée : 51.4501, 6.9001",
      "Partenza 51.4321, 6.8765 – Arrivo 51.4501, 6.9001",
      "Start: https://maps.google.com/?q=51.4321,6.8765\nFinish: https://maps.google.com/?q=51.4501,6.9001",
    ])
      expect(labels(t), t).toEqual(want);
    expect(
      parseCoordinates(
        "Zwischenzeit 1: 51.4400, 6.8800\nZZ 2: 51.4410 6.8810\nStop 51.4420 6.8820",
      ).map((c) => c.label),
    ).toEqual(["Zwischenzeit 1", "Zwischenzeit 2", "Stop"]);
    expect(parseCoordinates("Parkplatz Süd (51.4321, 6.8765)")[0].label).toBe("Parkplatz Süd");
    expect(parseCoordinates("51.4321, 6.8765")[0].label).toBeNull();
  });

  test("keine Koordinate erfinden", () => {
    for (const t of [
      "",
      "51.4321",
      "95.1234, 6.8765",
      "51.4321, 196.8765",
      "95,4321° N 6,8765° O",
      "51° 75.0' N 6° 10.0' E",
      "0.0000, 0.0000",
      "13.06.2026 08:30 12,45 km",
      "WP 3 1.234 5.678",
      "Tel. 0201.123456 0.123",
      "Start 08:31 Uhr, 12.500 km, Ziel 09:15",
      "192.168.178.1",
      "N 51.4321 N 52.4321",
    ])
      expect(parseCoordinates(t), t).toEqual([]);
  });
});

# Auspuff-Simulator

Modul auf der Startseite: Krümmer, Abgasanlage und Motor verändern, Volllastkurve sofort sehen,
Varianten vergleichen und neben gemessene Läufe legen.

## Datenmodell

Alles hängt am Fahrzeug (`Vehicle` in `src/lib/dragy/types.ts`) und läuft dadurch ohne Migration
durch IndexedDB, Backup und Cloud-Sync:

- `engines[]` / `currentEngineId` – Motoren des Fahrzeugs, einer davon verbaut
- `exhaustVariants[]` / `currentExhaustId` – Abgasanlagen, jede verweist auf einen Motor

Eine Variante speichert ihr gerechnetes Ergebnis samt Schlüssel aus allen Maßen. Ändert sich der
Motor oder `MODEL_VERSION`, passt der Schlüssel nicht mehr und die Kurve wird neu gerechnet.

Der Getriebe-Simulator bietet fertige Varianten als Leistungskurve für die Prognose an.

## Aufbau

| Datei                                 | Aufgabe                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------ |
| `src/lib/dragy/exhaust/model.ts`      | Vorlagen, Grenzen, Umrechnung in Eingaben des Kerns, Auswertung, Import/Export |
| `src/lib/dragy/exhaust/kernel.ts`     | Anbindung des WebAssembly-Kerns                                                |
| `src/lib/dragy/exhaust/kernelWasm.ts` | Kern als Base64 (erzeugt)                                                      |
| `src/lib/dragy/exhaust/anchors.ts`    | vorgerechnete Vorlagen (erzeugt)                                               |
| `src/lib/dragy/exhaust/solver.ts`     | Worker-Verteilung, Sofort- und genaue Rechnung, Zwischenspeicher               |
| `src/lib/dragy/exhaust/measured.ts`   | gemessene Läufe als Vergleichskurven                                           |
| `src/components/dragy/exhaust/`       | Oberfläche                                                                     |
| `scripts/exhaust-kernel/`             | Quelle des Kerns und Skripte                                                   |

Der Worker ist als Blob eingebettet (`?worker&inline`). Eine eigene Worker-Datei läge im iOS-Bundle
unter `/client/assets`, würde aber unter `/assets` gesucht.

## Kern neu bauen

```sh
scripts/exhaust-kernel/build.sh          # braucht clang und wasm-ld
bun scripts/exhaust-kernel/anchors.ts    # rund 5 Minuten
```

Danach `MODEL_VERSION` in `model.ts` erhöhen.

## Grenzen

- Vierzylinder-Sauger, vier Ventile je Zylinder, Zündfolge 1-3-4-2
- abgeglichen an gemessenen Kurven eines BMW S14; Unterschiede unter etwa 10 PS / 10 Nm sind nicht
  belastbar, unter 4000/min ist das Modell am unsichersten
- braucht WebAssembly-SIMD: iOS 16.4 oder neuer. Auf älteren Geräten bleiben Vorlagen und
  gespeicherte Ergebnisse sichtbar, neu gerechnet wird nicht

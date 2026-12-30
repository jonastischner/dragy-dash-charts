import type { Course, GpsSample, Rally } from "../types";
import type { FixGap } from "./gnss";

export type ScenarioId =
  | "standard"
  | "naechstes-jahr"
  | "rundkurs"
  | "gemeinsamer-start"
  | "startprobleme"
  | "gps-schlecht"
  | "bluetooth-abriss"
  | "ausfall"
  | "besichtigung";

export interface ScenarioInfo {
  id: ScenarioId;
  title: string;
  description: string;
}

export interface SimOptions {
  seed: number;
  scenario: ScenarioId;
  year?: number;
  /** Abstand der abgedruckten Koordinaten von der gemalten Linie in m. 0 = Unterlagen exakt. */
  gateErrorM?: number;
  /** Abstand Antenne → Fahrzeugfront in m (Standard 2,0). */
  antennaToNoseM?: number;
  /** Andere Straßen erzeugen. Standard: immer dieselbe Welt, damit Jahre vergleichbar sind. */
  worldSeed?: number;
}

/**
 * Wahrheit eines WP-Laufs, berechnet aus der Fahrzeugbewegung ohne Messfehler.
 * finishMs: Fahrzeugfront erreicht die gemalte Ziellinie (Lichtschranke).
 */
export interface SimTruth {
  stageId: string;
  courseId: string;
  /** Räder beginnen zu rollen. Beim Abwürgen der erste Versuch, siehe relaunchMs. */
  launchMs: number;
  /** Volle Minute, auf die der Starter das Auto losgeschickt hat. */
  officialStartMs: number;
  /** NaN bei expect = "aborted". */
  finishMs: number;
  expect: "complete" | "aborted";
  /** Losrollen des zweiten Versuchs nach dem Abwürgen. */
  relaunchMs: number | null;
  /** Halt beim Ausfall. */
  abortMs: number | null;
  /** Gefahrene Strecke zwischen den Linien laut Mittellinie. */
  lengthM: number;
  surface: "trocken" | "nass";
  /** Empfang an Start und Ziel ungestört: hier gelten die engen Genauigkeitsziele. */
  goodGnss: boolean;
}

/** Durchfahrt, die nie als gewerteter Lauf auftauchen darf. */
export interface SimPass {
  courseId: string;
  /** Mit Halt an der Startlinie (Tripmaster nullen). */
  standing: boolean;
  startMs: number;
  finishMs: number;
}

export interface SimEvent {
  tMs: number;
  label: string;
}

export interface SimDay {
  scenario: ScenarioId;
  rally: Rally;
  /** Strecken wie in den Unterlagen: Punkte ohne Richtung, gerundete Länge, keine Referenz. */
  courses: Course[];
  /** Gemalte Linien exakt vermessen, mit Fahrtrichtung. */
  surveyedCourses: Course[];
  samples: GpsSample[];
  truth: SimTruth[];
  passes: SimPass[];
  /** WPs, die abgesagt wurden und keinen Lauf bekommen dürfen. */
  cancelledStageIds: string[];
  gaps: FixGap[];
  events: SimEvent[];
}

/** Fehlerfreier Zustand des Fahrzeugs, Bezugspunkt Antenne. */
export interface TrueState {
  lat: number;
  lon: number;
  heightM: number;
  speedMs: number;
  headingDeg: number;
  /** Querbeschleunigung in g, + = Linkskurve. */
  latG: number;
  longG: number;
}

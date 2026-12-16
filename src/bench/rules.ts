/**
 * The ten measurable checks.
 *
 * These are an encoding of commonly described conventions, written so a producer
 * can argue with each one. They are NOT ground truth, and passing them does not
 * mean a track sounds authentic — that is what the human labels are for. The
 * whole point of the benchmark is to find out which of these agree with a real
 * producer's ear and which do not.
 *
 * A rule may return "skipped" rather than guess: better a gap in the scorecard
 * than a number nobody should trust.
 */
import { AudioBuffer } from "../audio/wav.js";
import { analyzeMix } from "../audio/analysis.js";
import { deriveWarnings } from "../audio/warnings.js";
import { integratedLoudness } from "../audio/loudness.js";
import { estimateKey } from "../audio/key.js";
import { extractRhythm, RhythmExtraction } from "../rhythm/extract.js";

export type Genre = "afrobeats" | "amapiano" | "afrohouse";
export const GENRES: Genre[] = ["afrobeats", "amapiano", "afrohouse"];

export interface GenreSpec {
  label: string;
  bpm: [number, number];
  /** Share of kick hits expected to sit off the quarter-note grid. */
  kickSyncopation: [number, number];
  swing: [number, number];
  /** Hits per bar in the hat/shaker band. */
  hatDensity: [number, number];
  /** Whether a backbeat on steps 4 and 12 is expected. */
  backbeat: boolean;
}

export const GENRE_SPECS: Record<Genre, GenreSpec> = {
  afrobeats: {
    label: "Afrobeats",
    bpm: [98, 118],
    kickSyncopation: [0.25, 1],
    swing: [0, 0.22],
    hatDensity: [6, 18],
    backbeat: true,
  },
  amapiano: {
    label: "Amapiano",
    bpm: [105, 118],
    kickSyncopation: [0, 0.6],
    swing: [0.05, 0.4],
    hatDensity: [8, 18],
    backbeat: false,
  },
  afrohouse: {
    label: "Afro house",
    bpm: [116, 128],
    kickSyncopation: [0, 0.2],
    swing: [0, 0.2],
    hatDensity: [4, 16],
    backbeat: false,
  },
};

export type RuleStatus = "pass" | "fail" | "skipped";

export interface RuleResult {
  id: string;
  label: string;
  status: RuleStatus;
  /** What was measured, in plain terms. */
  detail: string;
  /** Why this rule exists — the claim a producer can disagree with. */
  why: string;
}

export interface Measured {
  bpm: number | null;
  key: string | null;
  keyAmbiguous: boolean;
  integratedLUFS: number | null;
  samplePeakDbFS: number;
  monoCorrelation: number;
  crestFactor: number;
  swing: number | null;
  kickSyncopation: number | null;
  hatDensity: number | null;
  backbeatStrength: number | null;
  tempoDriftBpm: number | null;
  rhythmConfidence: number;
  gridAnchoredOnKick: boolean;
}

const QUARTERS = [0, 4, 8, 12];

function kickSyncopation(r: RhythmExtraction): number | null {
  const steps = r.patterns.low.steps;
  if (steps.length === 0) return null;
  const off = steps.filter((s) => !QUARTERS.includes(s)).length;
  return off / steps.length;
}

/** Backbeat strength: mid-band energy on 2 and 4 against the mid-band average. */
function backbeatStrength(r: RhythmExtraction): number | null {
  const p = r.patterns.mid.stepStrength;
  const mean = p.reduce((a, b) => a + b, 0) / 16;
  if (mean <= 1e-6) return null;
  return (p[4] + p[12]) / 2 / mean;
}

export function measure(buf: AudioBuffer, genre: Genre): { measured: Measured; rhythm: RhythmExtraction | null } {
  const spec = GENRE_SPECS[genre];
  // Search a wide band around the genre so a clip at the wrong tempo is reported
  // as the wrong tempo, rather than being folded into the expected range.
  const rhythm = extractRhythm(buf, { minBpm: Math.max(60, spec.bpm[0] - 35), maxBpm: spec.bpm[1] + 35 });
  const mix = analyzeMix(buf);
  const loud = integratedLoudness(buf);
  const key = estimateKey(buf);

  return {
    rhythm,
    measured: {
      bpm: rhythm?.bpm ?? null,
      key: key?.key ?? null,
      keyAmbiguous: key ? key.margin < 0.05 : false,
      integratedLUFS: loud.integratedLUFS,
      samplePeakDbFS: Number((20 * Math.log10(Math.max(mix.peak, 1e-9))).toFixed(2)),
      monoCorrelation: Number(mix.correlation.toFixed(3)),
      // analyzeMix reports crest as a peak/RMS ratio; the rule below is in dB.
      crestFactor: Number((20 * Math.log10(Math.max(mix.crest, 1e-9))).toFixed(2)),
      swing: rhythm?.swing ?? null,
      kickSyncopation: rhythm ? kickSyncopation(rhythm) : null,
      hatDensity: rhythm?.patterns.high.density ?? null,
      backbeatStrength: rhythm ? backbeatStrength(rhythm) : null,
      tempoDriftBpm: rhythm?.tempoDriftBpm ?? null,
      rhythmConfidence: rhythm?.confidence ?? 0,
      gridAnchoredOnKick: rhythm?.gridAnchoredOnKick ?? true,
    },
  };
}

const inRange = (v: number, [lo, hi]: [number, number]) => v >= lo && v <= hi;
const fx = (v: number | null, d = 2) => (v === null ? "not measurable" : v.toFixed(d));

export function applyRules(m: Measured, genre: Genre, requestedKey?: string): RuleResult[] {
  const spec = GENRE_SPECS[genre];
  const out: RuleResult[] = [];
  const add = (id: string, label: string, status: RuleStatus, detail: string, why: string) =>
    out.push({ id, label, status, detail, why });

  // --- 1. tempo in range
  if (m.bpm === null) add("tempo_range", "Tempo in range", "skipped", "no tempo found", "");
  else add("tempo_range", "Tempo in range",
    inRange(m.bpm, spec.bpm) ? "pass" : "fail",
    `${m.bpm} BPM, expected ${spec.bpm[0]}-${spec.bpm[1]}`,
    `${spec.label} sits in a fairly narrow tempo band; outside it the groove reads as another genre.`);

  // --- 2. tempo steady
  if (m.tempoDriftBpm === null) add("tempo_steady", "Tempo steady", "skipped", "not measurable", "");
  else add("tempo_steady", "Tempo steady",
    m.tempoDriftBpm <= 2 ? "pass" : "fail",
    `${fx(m.tempoDriftBpm)} BPM difference between the first and second half`,
    "Programmed music holds one tempo. Drift usually means the generator lost the grid partway through.");

  // --- 3. kick syncopation (skipped when the kick itself fixed the grid)
  if (m.kickSyncopation === null) {
    add("kick_syncopation", "Kick syncopation", "skipped", "no kick pattern found", "");
  } else if (m.gridAnchoredOnKick) {
    add("kick_syncopation", "Kick syncopation", "skipped",
      "the kick alone fixed the grid, so measuring it against that grid would be circular", "");
  } else {
    add("kick_syncopation", "Kick syncopation",
      inRange(m.kickSyncopation, spec.kickSyncopation) ? "pass" : "fail",
      `${Math.round(m.kickSyncopation * 100)}% of kicks off the quarter grid, expected ${Math.round(spec.kickSyncopation[0] * 100)}-${Math.round(spec.kickSyncopation[1] * 100)}%`,
      "Afrobeats pushes the kick off the straight quarters; four-on-the-floor genres do not.");
  }

  // --- 4. swing
  if (m.swing === null) {
    add("swing", "Swing", "skipped", "nothing plays the swung steps, so swing cannot be measured", "");
  } else {
    add("swing", "Swing",
      inRange(m.swing, spec.swing) ? "pass" : "fail",
      `${fx(m.swing)} of a 16th, expected ${spec.swing[0]}-${spec.swing[1]}`,
      "Swing is a large part of why a groove feels human rather than typed in.");
  }

  // --- 5. backbeat
  if (m.backbeatStrength === null) {
    add("backbeat", "Backbeat", "skipped", "no mid-band pattern found", "");
  } else if (!spec.backbeat) {
    add("backbeat", "Backbeat", "skipped", `not expected in ${spec.label}`, "");
  } else {
    add("backbeat", "Backbeat",
      m.backbeatStrength >= 1.8 ? "pass" : "fail",
      `snare/clap energy on 2 and 4 is ${fx(m.backbeatStrength, 1)}x the bar average, expected 1.8x or more`,
      "A clear backbeat is what makes the bar readable; without it the groove floats.");
  }

  // --- 6. hat density
  if (m.hatDensity === null) add("hat_density", "Hat/shaker density", "skipped", "not measurable", "");
  else add("hat_density", "Hat/shaker density",
    inRange(m.hatDensity, spec.hatDensity) ? "pass" : "fail",
    `${fx(m.hatDensity, 1)} hits per bar, expected ${spec.hatDensity[0]}-${spec.hatDensity[1]}`,
    "The shaker/hat layer carries the momentum; too sparse feels empty, too dense turns to noise.");

  // --- 7. key as requested
  if (!requestedKey) add("key_match", "Key as requested", "skipped", "no key was requested", "");
  else if (m.key === null) add("key_match", "Key as requested", "skipped", "no key found", "");
  else add("key_match", "Key as requested",
    m.key.toLowerCase() === requestedKey.toLowerCase() ? "pass" : "fail",
    `detected ${m.key}, requested ${requestedKey}${m.keyAmbiguous ? " (detection flagged ambiguous)" : ""}`,
    "If a tool is asked for a key and delivers another, it is not following the brief.");

  // --- 8. mono compatibility
  add("mono", "Mono compatible",
    m.monoCorrelation >= 0.3 ? "pass" : "fail",
    `correlation ${fx(m.monoCorrelation)}, expected 0.3 or more`,
    "Phones, clubs and radio sum to mono. A track that thins out in mono fails where most people hear it.");

  // --- 9. headroom
  add("headroom", "Headroom and dynamics",
    m.samplePeakDbFS <= -0.3 && m.crestFactor >= 6 ? "pass" : "fail",
    `peak ${fx(m.samplePeakDbFS, 1)} dBFS, crest factor ${fx(m.crestFactor, 1)} dB; expected peak at or below -0.3 and crest 6 dB or more`,
    "Clipped peaks and a squashed crest factor are the usual signs of a master pushed past the point of damage.");

  // --- 10. loudness
  if (m.integratedLUFS === null) add("loudness", "Loudness in range", "skipped", "not measurable", "");
  else add("loudness", "Loudness in range",
    m.integratedLUFS >= -16 && m.integratedLUFS <= -6 ? "pass" : "fail",
    `${fx(m.integratedLUFS, 1)} LUFS, expected -16 to -6`,
    "Streaming services normalise around -14 LUFS. Far outside this band and the track arrives too quiet or already distorted.");

  return out;
}

export interface ClipScore {
  file: string;
  genre: Genre;
  measured: Measured;
  rules: RuleResult[];
  passed: number;
  applicable: number;
  percent: number | null;
  /** Mix findings from the translation checks, carried through for context. */
  mixFindings: Record<string, { status: string; diagnosis: string }>;
}

export function scoreClip(buf: AudioBuffer, file: string, genre: Genre, requestedKey?: string): ClipScore {
  const { measured } = measure(buf, genre);
  const rules = applyRules(measured, genre, requestedKey);
  const applicable = rules.filter((r) => r.status !== "skipped").length;
  const passed = rules.filter((r) => r.status === "pass").length;
  const w = deriveWarnings(analyzeMix(buf));
  const mixFindings = Object.fromEntries(
    Object.entries(w).map(([k, v]) => [k, { status: v.status, diagnosis: v.diag }]),
  );
  return {
    file, genre, measured, rules, passed, applicable,
    percent: applicable > 0 ? Math.round((passed / applicable) * 100) : null,
    mixFindings,
  };
}

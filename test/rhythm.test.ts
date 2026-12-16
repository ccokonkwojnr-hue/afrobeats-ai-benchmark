import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPattern, PATTERNS } from "./synth.js";
import { extractRhythm } from "../src/rhythm/extract.js";

const BPM = 112;
const build = (spec: Record<string, unknown>) =>
  renderPattern({ bpm: BPM, bars: 8, kick: [], snare: [], hat: [], bassNote: 45, ...spec } as never);

test("recovers tempo from a full mix, including a dense 16th pattern", () => {
  for (const [name, p] of Object.entries(PATTERNS)) {
    const r = extractRhythm(build(p));
    assert.ok(r, `${name}: extraction returned null`);
    assert.ok(Math.abs(r.bpm - BPM) <= 1.5, `${name}: got ${r.bpm} BPM, expected ${BPM}`);
  }
});

test("recovers the kick pattern, syncopated and four-on-the-floor", () => {
  for (const [name, p] of Object.entries(PATTERNS)) {
    const r = extractRhythm(build(p))!;
    assert.deepEqual(r.patterns.low.steps, p.kick, `${name}: kick steps`);
  }
});

test("recovers the backbeat even when the snare always lands on a kick", () => {
  // The four-on-the-floor case is the hard one: every snare coincides with a kick,
  // so the kick-bleed subtraction has to remove the bleed without removing the snare.
  for (const [name, p] of Object.entries(PATTERNS)) {
    const r = extractRhythm(build(p))!;
    assert.deepEqual(r.patterns.mid.steps, p.snare, `${name}: snare steps`);
  }
});

test("measures swing on a 16th-note hat line", () => {
  const straight = extractRhythm(build({ ...PATTERNS.sixteenths, swing: 0 }))!;
  assert.ok(straight.swing !== null && straight.swing < 0.05, `straight read as ${straight.swing}`);

  const swung = extractRhythm(build({ ...PATTERNS.sixteenths, swing: 0.25 }))!;
  assert.ok(swung.swing !== null && Math.abs(swung.swing - 0.25) < 0.06, `0.25 swing read as ${swung.swing}`);
});

test("reports swing as unmeasurable, not as straight, when nothing plays the swung steps", () => {
  // Hats on even steps only: there is no evidence either way, and reporting 0
  // would claim the track is straight when it simply cannot be known.
  const r = extractRhythm(build({ kick: [0, 10], snare: [4, 12], hat: [0, 4, 8, 12], swing: 0.3 }))!;
  assert.equal(r.swing, null);
});

test("a clip starting on a downbeat keeps that first hit", () => {
  // Frame 0 has no previous frame to compare against, so the opening hit is the
  // easiest one in the whole file to lose.
  const r = extractRhythm(build({ kick: [0], snare: [8], hat: [] }))!;
  assert.ok(r.patterns.low.steps.includes(0), `kick steps were ${r.patterns.low.steps}`);
});

test("flags when the kick alone fixed the grid", () => {
  // Kick only, nothing else: there is no independent evidence of where the beat
  // is, so any rule about kick placement would be circular.
  const kickOnly = extractRhythm(build({ kick: [0, 4, 8, 12], snare: [], hat: [] }))!;
  assert.equal(kickOnly.gridAnchoredOnKick, true);

  // With a backbeat and hats present, the grid no longer rests on the kick.
  const full = extractRhythm(build(PATTERNS.afro))!;
  assert.equal(full.gridAnchoredOnKick, false);
});

test("reports a steady tempo as having no drift", () => {
  const r = extractRhythm(build(PATTERNS.afro))!;
  assert.ok(r.tempoDriftBpm < 2, `drift ${r.tempoDriftBpm}`);
  assert.ok(r.confidence > 0.7, `confidence ${r.confidence}`);
});

test("survives a mix with no drums at all without crashing", () => {
  const r = extractRhythm(build({ kick: [], snare: [], hat: [], bassNote: 45 }));
  if (r) assert.ok(r.confidence < 0.9, "a drumless clip should not report high confidence");
});

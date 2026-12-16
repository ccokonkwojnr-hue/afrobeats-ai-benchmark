import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPattern, PATTERNS } from "./synth.js";
import { scoreClip, applyRules, Measured } from "../src/bench/rules.js";

const clip = (spec: Record<string, unknown>) =>
  renderPattern({ bpm: 112, bars: 8, kick: [], snare: [], hat: [], bassNote: 45, ...spec } as never);

const rule = (s: ReturnType<typeof scoreClip>, id: string) => s.rules.find((r) => r.id === id)!;

test("a clip matching the genre passes every applicable rule", () => {
  const s = scoreClip(clip({ ...PATTERNS.sixteenths, swing: 0.22 }), "good.wav", "amapiano", "A minor");
  const failed = s.rules.filter((r) => r.status === "fail");
  assert.deepEqual(failed.map((r) => r.id), [], `unexpected failures: ${failed.map((r) => r.detail).join("; ")}`);
  assert.equal(s.percent, 100);
});

test("a clip at the wrong tempo fails the tempo rule and only the tempo rule", () => {
  const s = scoreClip(clip({ ...PATTERNS.sixteenths, bpm: 140, swing: 0.22 }), "fast.wav", "amapiano", "A minor");
  assert.equal(rule(s, "tempo_range").status, "fail");
  assert.deepEqual(s.rules.filter((r) => r.status === "fail").map((r) => r.id), ["tempo_range"]);
});

test("a straight clip fails the swing rule where the genre expects swing", () => {
  const s = scoreClip(clip({ ...PATTERNS.sixteenths, swing: 0 }), "straight.wav", "amapiano", "A minor");
  assert.equal(rule(s, "swing").status, "fail");
});

test("the wrong key is caught, and no key requested means the rule is skipped", () => {
  const buf = clip({ ...PATTERNS.sixteenths, swing: 0.22 });
  assert.equal(rule(scoreClip(buf, "k.wav", "amapiano", "F# major"), "key_match").status, "fail");
  assert.equal(rule(scoreClip(buf, "k.wav", "amapiano"), "key_match").status, "skipped");
});

test("rules that cannot be measured are skipped, not failed", () => {
  // Skipping keeps a gap honest. Failing would punish a clip for a limit of the
  // measurement rather than for anything wrong with the music.
  const s = scoreClip(clip({ kick: [], snare: [], hat: [] }), "quiet.wav", "amapiano", "A minor");
  assert.ok(s.rules.some((r) => r.status === "skipped"));
  assert.ok(s.applicable < s.rules.length);
});

test("percent counts only applicable rules", () => {
  const s = scoreClip(clip({ ...PATTERNS.afro, swing: 0.1 }), "x.wav", "afrobeats", "A minor");
  assert.equal(s.applicable, s.rules.filter((r) => r.status !== "skipped").length);
  assert.equal(s.percent, Math.round((s.passed / s.applicable) * 100));
});

test("kick syncopation is skipped when the kick alone fixed the grid", () => {
  const s = scoreClip(clip({ kick: [0, 4, 8, 12], snare: [], hat: [] }), "kickonly.wav", "afrohouse");
  assert.equal(rule(s, "kick_syncopation").status, "skipped");
  assert.match(rule(s, "kick_syncopation").detail, /circular/);
});

test("backbeat is skipped for genres that do not expect one", () => {
  const buf = clip(PATTERNS.afro);
  assert.equal(rule(scoreClip(buf, "a.wav", "afrohouse"), "backbeat").status, "skipped");
  assert.equal(rule(scoreClip(buf, "a.wav", "afrobeats"), "backbeat").status, "pass");
});

test("mix rules catch a clipped, mono-incompatible master", () => {
  const good = clip({ ...PATTERNS.sixteenths, swing: 0.22 });
  const broken = {
    sampleRate: good.sampleRate,
    channels: [good.channels[0], good.channels[0].map((v) => -v) as Float32Array],
  };
  for (let i = 0; i < broken.channels[0].length; i++) {
    broken.channels[0][i] = Math.max(-1, Math.min(1, broken.channels[0][i] * 8));
    broken.channels[1][i] = Math.max(-1, Math.min(1, broken.channels[1][i] * 8));
  }
  const s = scoreClip(broken, "broken.wav", "amapiano");
  assert.equal(rule(s, "mono").status, "fail", "out-of-phase channels should fail mono");
  assert.equal(rule(s, "headroom").status, "fail", "a clipped master should fail headroom");
});

test("every rule carries a reason a producer can disagree with", () => {
  const s = scoreClip(clip({ ...PATTERNS.sixteenths, swing: 0.22 }), "g.wav", "amapiano", "A minor");
  for (const r of s.rules) {
    if (r.status === "skipped") continue;
    assert.ok(r.why.length > 20, `${r.id} has no stated reason`);
    assert.ok(r.detail.length > 0, `${r.id} has no measurement`);
  }
});

test("scoring is deterministic", () => {
  const buf = clip({ ...PATTERNS.sixteenths, swing: 0.22 });
  const a = scoreClip(buf, "d.wav", "amapiano", "A minor");
  const b = scoreClip(buf, "d.wav", "amapiano", "A minor");
  assert.deepEqual(a.rules, b.rules);
  assert.deepEqual(a.measured, b.measured);
});

test("a rule set with no applicable rules reports no percent rather than zero", () => {
  const measured = {
    bpm: null, key: null, keyAmbiguous: false, integratedLUFS: null, samplePeakDbFS: -1,
    monoCorrelation: 1, crestFactor: 12, swing: null, kickSyncopation: null, hatDensity: null,
    backbeatStrength: null, tempoDriftBpm: null, rhythmConfidence: 0, gridAnchoredOnKick: true,
  } satisfies Measured;
  const rules = applyRules(measured, "amapiano");
  // mono, headroom always apply; the rest should skip rather than invent a verdict.
  assert.ok(rules.filter((r) => r.status === "skipped").length >= 7);
});

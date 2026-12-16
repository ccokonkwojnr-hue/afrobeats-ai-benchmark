import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReport, renderMarkdown, Labels } from "../src/bench/agree.js";
import { ClipScore, RuleResult } from "../src/bench/rules.js";

function clip(file: string, percent: number, rules: Array<[string, RuleResult["status"]]>): ClipScore {
  return {
    file, genre: "amapiano",
    measured: {} as ClipScore["measured"],
    rules: rules.map(([id, status]) => ({ id, label: id, status, detail: "d", why: "a reason long enough to count" })),
    passed: rules.filter((r) => r[1] === "pass").length,
    applicable: rules.filter((r) => r[1] !== "skipped").length,
    percent,
    mixFindings: {},
  };
}

/** n clips where the scorer agrees with the ear perfectly. */
function agreeingSet(n: number) {
  const results: ClipScore[] = [];
  const labels: Labels = {};
  for (let i = 0; i < n; i++) {
    const good = i < n / 2;
    results.push(clip(`c${i}.wav`, good ? 90 : 30, [["swing", good ? "pass" : "fail"], ["mono", "pass"]]));
    labels[`c${i}.wav`] = { verdict: good ? "good" : "bad" };
  }
  return { results, labels };
}

test("detects real agreement and calls it unlikely to be chance", () => {
  const { results, labels } = agreeingSet(16);
  const rep = buildReport(results, labels);
  assert.ok(rep.rankCorrelation !== null && rep.rankCorrelation > 0.8, `rho ${rep.rankCorrelation}`);
  assert.ok(rep.pValue !== null && rep.pValue < 0.05, `p ${rep.pValue}`);
});

test("does not claim agreement when the labels are unrelated to the scores", () => {
  // Scores alternate; verdicts are split down the middle, so they carry no relation.
  const results: ClipScore[] = [];
  const labels: Labels = {};
  for (let i = 0; i < 16; i++) {
    results.push(clip(`c${i}.wav`, i % 2 === 0 ? 90 : 30, [["swing", "pass"], ["mono", "pass"]]));
    labels[`c${i}.wav`] = { verdict: i < 8 ? "good" : "bad" };
  }
  const rep = buildReport(results, labels);
  assert.ok(rep.pValue !== null && rep.pValue > 0.05, `p ${rep.pValue}`);
  assert.ok(rep.notes.some((n) => /not distinguishable from chance/.test(n)));
});

test("marks a rule that fires identically on good and bad clips as uninformative", () => {
  const { results, labels } = agreeingSet(16);
  const rep = buildReport(results, labels);
  const mono = rep.rules.find((r) => r.id === "mono")!;
  assert.equal(mono.discrimination, 0);
  assert.equal(mono.verdict, "uninformative");

  const swing = rep.rules.find((r) => r.id === "swing")!;
  assert.equal(swing.verdict, "informative");
});

test("refuses to judge a rule applied to too few clips", () => {
  const { results, labels } = agreeingSet(4);
  const rep = buildReport(results, labels);
  assert.ok(rep.rules.every((r) => r.verdict === "too few clips"));
  assert.ok(rep.notes.some((n) => /Treat every number here as a hint/.test(n)));
});

test("skipped rules are excluded from a rule's pass rate, not counted as failures", () => {
  const results = [
    clip("a.wav", 100, [["swing", "pass"]]),
    clip("b.wav", 100, [["swing", "skipped"]]),
  ];
  const labels: Labels = { "a.wav": { verdict: "good" }, "b.wav": { verdict: "bad" } };
  const rep = buildReport(results, labels);
  const swing = rep.rules.find((r) => r.id === "swing")!;
  assert.equal(swing.appliedTo, 1);
  assert.equal(swing.passRateBad, null);
});

test("flags clips where the producer named a problem the matching rule passed", () => {
  const results = [clip("a.wav", 100, [["swing", "pass"]])];
  const labels: Labels = { "a.wav": { verdict: "bad", problem: "swing / feel", reason: "stiff" } };
  const rep = buildReport(results, labels);
  assert.equal(rep.misses.length, 1);
  assert.equal(rep.misses[0].rule, "swing");
});

test("unlabelled clips are ignored rather than counted as agreement", () => {
  const { results, labels } = agreeingSet(16);
  results.push(clip("extra.wav", 100, [["swing", "pass"]]));
  const rep = buildReport(results, labels);
  assert.equal(rep.clips, 17);
  assert.equal(rep.labelled, 16);
});

test("handles having no labels at all without crashing or claiming anything", () => {
  const rep = buildReport([clip("a.wav", 50, [["swing", "pass"]])], {});
  assert.equal(rep.labelled, 0);
  assert.equal(rep.rankCorrelation, null);
  assert.match(renderMarkdown(rep), /Not enough labelled clips/);
});

test("the permutation test gives the same answer on every run", () => {
  const { results, labels } = agreeingSet(14);
  assert.equal(buildReport(results, labels).pValue, buildReport(results, labels).pValue);
});

test("the report states that scores do not measure authenticity", () => {
  const { results, labels } = agreeingSet(16);
  assert.match(renderMarkdown(buildReport(results, labels)), /do not measure whether a track sounds authentic/);
});

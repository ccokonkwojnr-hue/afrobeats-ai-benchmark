/**
 * Compare the producer's blind labels against the scorer.
 *
 * This is the step that decides whether any of the rules are worth keeping. A
 * rule that fires the same way on tracks the producer called good and on ones
 * they called bad carries no information, however reasonable it sounds.
 *
 * With 15 clips the numbers are noisy, so every headline figure here is reported
 * with a permutation test: how often does chance alone produce a result this
 * strong when the labels are shuffled? Without that, a 20-point gap on 15 clips
 * reads as a finding when it is usually nothing.
 */
import { ClipScore, RuleResult } from "./rules.js";

export type Verdict = "good" | "okay" | "bad";
export interface Label { verdict: Verdict; problem?: string; reason?: string }
export type Labels = Record<string, Label>;

const VERDICT_RANK: Record<Verdict, number> = { bad: 0, okay: 1, good: 2 };

export interface RuleAgreement {
  id: string;
  label: string;
  /** Pass rate among clips the producer called good. */
  passRateGood: number | null;
  /** Pass rate among clips the producer called bad. */
  passRateBad: number | null;
  /** passRateGood - passRateBad. Near zero means the rule tells you nothing. */
  discrimination: number | null;
  appliedTo: number;
  verdict: "informative" | "weak" | "uninformative" | "too few clips";
}

export interface AgreementReport {
  clips: number;
  labelled: number;
  /** Spearman rank correlation between score% and the producer's verdict. */
  rankCorrelation: number | null;
  /** Share of shuffled labellings that reach this correlation by chance. */
  pValue: number | null;
  meanScoreByVerdict: Record<Verdict, { clips: number; meanPercent: number | null }>;
  rules: RuleAgreement[];
  /** Cases where the producer named a problem and the matching rule still passed. */
  misses: Array<{ file: string; problem: string; rule: string; reason: string }>;
  notes: string[];
}

/** Which rule each problem tag in the labelling page is supposed to correspond to. */
const PROBLEM_TO_RULE: Record<string, string[]> = {
  "kick": ["kick_syncopation"],
  "log drum": ["kick_syncopation"],
  "swing / feel": ["swing", "tempo_steady"],
  "snare / clap": ["backbeat"],
  "bass": ["key_match"],
  "mix": ["mono", "headroom", "loudness"],
  "arrangement": [],
  "sounds generic": [],
};

function spearman(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const rank = (v: number[]) => {
    const idx = v.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
    const r = new Array(n).fill(0);
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  };
  const rx = rank(xs), ry = rank(ys);
  const mx = rx.reduce((a, b) => a + b, 0) / n, my = ry.reduce((a, b) => a + b, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mx) * (ry[i] - my);
    dx += (rx[i] - mx) ** 2;
    dy += (ry[i] - my) ** 2;
  }
  return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : null;
}

/** Deterministic PRNG so the permutation test gives the same answer every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function permutationP(xs: number[], ys: number[], observed: number, iterations = 5000): number {
  const rnd = mulberry32(12345);
  const shuffled = [...ys];
  let atLeastAsExtreme = 0;
  for (let it = 0; it < iterations; it++) {
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const r = spearman(xs, shuffled);
    if (r !== null && Math.abs(r) >= Math.abs(observed)) atLeastAsExtreme++;
  }
  return atLeastAsExtreme / iterations;
}

export function buildReport(results: ClipScore[], labels: Labels): AgreementReport {
  const paired = results
    .map((r) => ({ score: r, label: labels[r.file] }))
    .filter((p): p is { score: ClipScore; label: Label } => !!p.label?.verdict);

  const notes: string[] = [];
  if (paired.length < 12) notes.push(`Only ${paired.length} labelled clips. Treat every number here as a hint, not a result.`);
  if (paired.length === 0) {
    return {
      clips: results.length, labelled: 0, rankCorrelation: null, pValue: null,
      meanScoreByVerdict: { good: { clips: 0, meanPercent: null }, okay: { clips: 0, meanPercent: null }, bad: { clips: 0, meanPercent: null } },
      rules: [], misses: [], notes: ["No clip has both a score and a label yet."],
    };
  }

  const xs = paired.map((p) => p.score.percent ?? 0);
  const ys = paired.map((p) => VERDICT_RANK[p.label.verdict]);
  const rho = spearman(xs, ys);
  const p = rho === null ? null : permutationP(xs, ys, rho);

  const meanScoreByVerdict = {} as AgreementReport["meanScoreByVerdict"];
  for (const v of ["good", "okay", "bad"] as Verdict[]) {
    const group = paired.filter((x) => x.label.verdict === v);
    const vals = group.map((g) => g.score.percent).filter((n): n is number => n !== null);
    meanScoreByVerdict[v] = {
      clips: group.length,
      meanPercent: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
    };
  }

  const ruleIds = [...new Set(results.flatMap((r) => r.rules.map((x) => x.id)))];
  const rules: RuleAgreement[] = ruleIds.map((id) => {
    const find = (s: ClipScore): RuleResult | undefined => s.rules.find((r) => r.id === id);
    const applied = paired.filter((x) => find(x.score)?.status !== "skipped" && find(x.score));
    const rate = (v: Verdict) => {
      const g = applied.filter((x) => x.label.verdict === v);
      return g.length ? g.filter((x) => find(x.score)!.status === "pass").length / g.length : null;
    };
    const good = rate("good"), bad = rate("bad");
    const disc = good !== null && bad !== null ? good - bad : null;
    let verdict: RuleAgreement["verdict"] = "too few clips";
    const goodN = applied.filter((x) => x.label.verdict === "good").length;
    const badN = applied.filter((x) => x.label.verdict === "bad").length;
    if (goodN >= 3 && badN >= 3 && disc !== null) {
      verdict = disc >= 0.4 ? "informative" : disc >= 0.15 ? "weak" : "uninformative";
    }
    return {
      id, label: results.find((r) => find(r))?.rules.find((r) => r.id === id)?.label ?? id,
      passRateGood: good, passRateBad: bad, discrimination: disc, appliedTo: applied.length, verdict,
    };
  });

  const misses: AgreementReport["misses"] = [];
  for (const { score, label } of paired) {
    if (!label.problem) continue;
    for (const ruleId of PROBLEM_TO_RULE[label.problem] ?? []) {
      const r = score.rules.find((x) => x.id === ruleId);
      if (r && r.status === "pass") {
        misses.push({ file: score.file, problem: label.problem, rule: ruleId, reason: label.reason ?? "" });
      }
    }
  }

  if (rho !== null && p !== null && p > 0.05) {
    notes.push("The scorer's ranking is not distinguishable from chance on this set. Do not publish a scorecard from it yet.");
  }
  const uninformative = rules.filter((r) => r.verdict === "uninformative");
  if (uninformative.length) {
    notes.push(`These rules fired the same way on good and bad clips, so they add nothing as written: ${uninformative.map((r) => r.id).join(", ")}.`);
  }
  if (misses.length) {
    notes.push(`${misses.length} case(s) where you named a problem and the matching rule still passed. Those are the clearest places the rules miss what you hear.`);
  }

  return { clips: results.length, labelled: paired.length, rankCorrelation: rho, pValue: p, meanScoreByVerdict, rules, misses, notes };
}

const pct = (v: number | null) => (v === null ? "-" : `${Math.round(v * 100)}%`);

export function renderMarkdown(rep: AgreementReport): string {
  const L: string[] = [];
  L.push("# Do the rules match the ear?\n");
  L.push(`${rep.labelled} of ${rep.clips} clips have both a score and a blind label.\n`);

  L.push("## Does the overall score track the verdict?\n");
  if (rep.rankCorrelation === null) {
    L.push("Not enough labelled clips to say.\n");
  } else {
    L.push(`Rank correlation between score and verdict: **${rep.rankCorrelation.toFixed(2)}**`);
    L.push(`Chance of seeing this with shuffled labels: **${(rep.pValue! * 100).toFixed(1)}%**`);
    L.push(rep.pValue! <= 0.05
      ? "\nThe scorer's ordering agrees with the ear more than chance would explain.\n"
      : "\nThis is within what shuffled labels produce, so the scorer has not been shown to agree with the ear.\n");
  }

  L.push("| Verdict | Clips | Mean score |");
  L.push("|---|---|---|");
  for (const v of ["good", "okay", "bad"] as Verdict[]) {
    const m = rep.meanScoreByVerdict[v];
    L.push(`| ${v} | ${m.clips} | ${m.meanPercent === null ? "-" : m.meanPercent + "%"} |`);
  }

  L.push("\n## Which rules carry information?\n");
  L.push("Pass rate on clips you called good, against clips you called bad. A rule that passes equally often on both tells you nothing.\n");
  L.push("| Rule | Good | Bad | Gap | Applied to | Verdict |");
  L.push("|---|---|---|---|---|---|");
  for (const r of [...rep.rules].sort((a, b) => (b.discrimination ?? -9) - (a.discrimination ?? -9))) {
    L.push(`| ${r.label} | ${pct(r.passRateGood)} | ${pct(r.passRateBad)} | ${r.discrimination === null ? "-" : (r.discrimination >= 0 ? "+" : "") + Math.round(r.discrimination * 100) + " pts"} | ${r.appliedTo} | ${r.verdict} |`);
  }

  if (rep.misses.length) {
    L.push("\n## Where the rules missed what you heard\n");
    L.push("| Clip | You said | Rule that should have caught it | Your note |");
    L.push("|---|---|---|---|");
    for (const m of rep.misses) L.push(`| ${m.file} | ${m.problem} | ${m.rule} (passed) | ${m.reason} |`);
  }

  if (rep.notes.length) {
    L.push("\n## Read this before using the numbers\n");
    for (const n of rep.notes) L.push(`- ${n}`);
  }
  L.push("\nScores measure consistency with the rules in `src/bench/rules.ts`. They do not measure whether a track sounds authentic; only the labels speak to that.");
  return L.join("\n");
}

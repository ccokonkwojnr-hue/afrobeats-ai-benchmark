/**
 * Six-category translation warnings, ported from CX Mix Translator (deriveWarnings).
 * Thresholds are unchanged so results match the browser app.
 */
import type { MixAnalysis } from "./analysis.js";

export type Status = "ok" | "caution" | "warn";
export interface Finding { status: Status; diag: string; reco: string; score: number }
export type WarningKey = "mono" | "vocal" | "lowend" | "harsh" | "width" | "limiter";
export type Warnings = Record<WarningKey, Finding>;

export const CATEGORY_LABEL: Record<WarningKey, string> = {
  mono: "Mono compatibility",
  vocal: "Vocal presence",
  lowend: "Low-end translation",
  harsh: "Harshness risk",
  width: "Stereo width",
  limiter: "Limiter / dynamics",
};

export function deriveWarnings(a: MixAnalysis): Warnings {
  const f = (status: Status, diag: string, reco: string, score: number): Finding => ({ status, diag, reco, score });

  // Mono compatibility
  let mono: Finding;
  if (a.correlation < 0.15 || a.sideMid > 0.95)
    mono = f("warn", "Heavy side-channel content. Significant cancellation risk on mono playback.",
      "Mono-narrow harmonic layers and check pan-doubled tracks for phase issues.", 0.9);
  else if (a.correlation < 0.4 || a.sideMid > 0.7)
    mono = f("caution", "Stereo content carries meaningful weight; mono summing reduces it noticeably.",
      "Spot-check vocals, bass and kick in mono; consider tightening width on key layers.", 0.6);
  else
    mono = f("ok", "Mix retains balance and impact when summed to mono.", "Mono path looks stable — no action required.", 0.2);

  // Vocal presence (2-5 kHz vs mids)
  const presRatio = a.bandRMS.presence / (a.bandRMS.mid || 1e-9);
  let vocal: Finding;
  if (presRatio < 0.32)
    vocal = f("warn", "Presence band (2–4 kHz) is quiet relative to mids — lead vocal likely sits back on phones and laptops.",
      "Add 2–3 dB around 2.5–3.5 kHz on the lead vocal bus or de-mask competing elements.", 0.85);
  else if (presRatio < 0.48)
    vocal = f("caution", "Presence is modest. Intelligibility may dip on small speakers and phone playback.",
      "Gentle presence lift on the lead vocal or controlled bite around 3 kHz.", 0.55);
  else if (presRatio > 1.1)
    vocal = f("caution", "Presence band is forward; vocals likely cut through, but risk of edginess at low volume.",
      "Check chorus density — consider dynamic EQ to tame transient presence.", 0.5);
  else
    vocal = f("ok", "Presence band sits in a translatable range.", "Vocal projection looks healthy across small-speaker simulations.", 0.2);

  // Low-end translation
  const sub = a.bandRMS.sub;
  const upper = a.bandRMS.low + a.bandRMS.lowmid;
  const subShare = sub / (sub + upper + 1e-9);
  let lowend: Finding;
  if (subShare > 0.55)
    lowend = f("warn", "Low-end weight leans heavily on sub frequencies that phones and laptops cannot reproduce.",
      "Shift definition upward — bring out fundamentals in the 80–200 Hz region or reinforce upper bass.", 0.88);
  else if (subShare > 0.4)
    lowend = f("caution", "Some sub dependence; kick / bass groove may thin on small speakers.",
      "Sanity-check the bass arrangement on phone and laptop modes; consider 100–160 Hz support.", 0.55);
  else if (upper > 0 && a.bandRMS.lowmid / (a.bandRMS.low + 1e-9) > 2.5)
    lowend = f("caution", "Low-mid weight is heavy relative to true low end — may sound boxy on car and small-speaker playback.",
      "Trim 250–400 Hz on bass and broadband elements.", 0.5);
  else
    lowend = f("ok", "Low-end is distributed across sub and upper bass.", "Low frequencies should translate reliably across systems.", 0.2);

  // Harshness (5-10 kHz vs mid)
  const airRatio = a.bandRMS.air / (a.bandRMS.mid || 1e-9);
  let harsh: Finding;
  if (airRatio > 0.65)
    harsh = f("warn", "Upper-mid and air energy is elevated; risk of harshness at low playback levels and on hyped consumer systems.",
      "Tame 5–8 kHz on cymbals, sibilants, and bright synths; consider gentle dynamic shelf.", 0.85);
  else if (airRatio > 0.45)
    harsh = f("caution", "Upper-mid density may edge toward sharp in dense sections.",
      "De-ess vocals and re-check cymbal balance against the rest of the mix.", 0.55);
  else
    harsh = f("ok", "Upper-mid balance is contained.", "Harshness risk looks low across simulations.", 0.2);

  // Stereo width
  let width: Finding;
  if (a.sideMid > 0.8)
    width = f("caution", "Stereo width is high; impressive on monitors but exposes mono retention.",
      "Verify in mono mode and consider narrowing low-frequency content below 150 Hz.", 0.55);
  else if (a.sideMid < 0.18)
    width = f("caution", "Mix is narrow; stereo speakers will sound smaller than expected.",
      "Add controlled width on support elements (pads, doubles, reverbs).", 0.5);
  else
    width = f("ok", "Stereo width is in a translatable range.", "No widening action required.", 0.2);

  // Limiter / dynamics
  let limiter: Finding;
  if (a.peak > 0.995 && a.crest < 3.2)
    limiter = f("warn", "Peaks pinned and crest factor low — limiter likely heavy in dense sections.",
      "Reduce limiter input or pre-shape transients before final loudness pass.", 0.85);
  else if (a.peak > 0.97 || a.crest < 4.0)
    limiter = f("caution", "Peak handling is aggressive; transient detail compressed in loudest sections.",
      "Recheck transient balance and leave 0.5–1 dB of true-peak headroom.", 0.55);
  else
    limiter = f("ok", "Headroom and transient handling look healthy.", "Dynamic envelope leaves room for translation across systems.", 0.2);

  return { mono, vocal, lowend, harsh, width, limiter };
}

export function rankTopActions(w: Warnings, n = 3): Array<Finding & { key: WarningKey; label: string }> {
  return (Object.keys(w) as WarningKey[])
    .map((key) => ({ key, label: CATEGORY_LABEL[key], ...w[key] }))
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}

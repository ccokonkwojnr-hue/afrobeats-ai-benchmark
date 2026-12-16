# Afrobeats AI Benchmark

Anyone can generate an Afrobeats beat now. Almost nobody can say, with evidence, whether the result is any good.

This measures AI-generated Afrobeats, amapiano and afro-house clips against ten explicit rules, collects a producer's **blind** verdict on the same clips, and then reports how far the two agree. The agreement report is the actual output: it says which rules track a trained ear and which are worthless as written.

Built by [Christian Okonkwo (ChukieXtra)](https://christianokonkwojnr.com) — producer and AI builder. Shares its DSP with [Afrobeat Studio MCP](https://github.com/ccokonkwojnr-hue/afrobeat-studio-mcp) and [CX Mix Translator](https://github.com/ccokonkwojnr-hue/cx-mix-translator).

## What makes this a benchmark and not an opinion

1. **The labelling is blind.** Clips are shuffled, filenames hidden, scores never shown while judging. If the producer could see which tool made a clip, or what the scorer thought, the verdict would stop being independent and the comparison would prove nothing.
2. **Rules can fail the test.** Each rule is scored on how differently it fires on clips called good versus bad. A rule that fires the same way on both is reported as **uninformative** and should be changed or dropped.
3. **Small samples are called small.** Every headline figure carries a permutation test: how often shuffled labels produce a result this strong by chance. On 15 clips, a 20-point gap is usually nothing, and the report says so rather than letting it read as a finding.
4. **Unmeasurable is not the same as failed.** A rule returns `skipped` when the evidence is not there — no key was requested, nothing plays the swung steps, the kick alone fixed the grid. Scores count only applicable rules.

## How to run it

```bash
npm install
npm test                                            # 31 tests
npm run score -- --dir clips --genre amapiano --key "A minor"
# label blind: https://ccokonkwojnr-hue.github.io/afrobeats-ai-benchmark/
# (or open web/label.html locally) - load the same clips, save labels.json into clips/
npm run agree -- --dir clips                        # writes clips/AGREEMENT.md
```

The labelling page is hosted at **https://ccokonkwojnr-hue.github.io/afrobeats-ai-benchmark/** and also works offline from `web/label.html`. Either way the audio never leaves your machine: the page reads the files in the browser and uploads nothing.

## The ten rules

| # | Rule | What it measures |
|---|---|---|
| 1 | Tempo in range | Detected BPM against the genre's band |
| 2 | Tempo steady | BPM of the first half against the second |
| 3 | Kick syncopation | Share of kicks off the quarter grid |
| 4 | Swing | Lateness of odd 16ths, as a fraction of a 16th |
| 5 | Backbeat | Snare/clap energy on 2 and 4 against the bar average |
| 6 | Hat/shaker density | Hits per bar in the top band |
| 7 | Key as requested | Detected key against the key asked for |
| 8 | Mono compatible | L/R correlation |
| 9 | Headroom and dynamics | Sample peak and crest factor |
| 10 | Loudness in range | Integrated LUFS (BS.1770) |

Thresholds live in `src/bench/rules.ts` as plain data, each with a stated reason. They are an encoding of commonly described conventions, **not ground truth** — changing them and re-running is the intended workflow, not a hack.

## Getting rhythm out of a finished mix

Most AI tools emit audio, not MIDI, so the pattern has to be recovered from the mix. That is approximate, and the approximations are worth knowing:

- **Spectral flux, not band energy.** Onsets come from the positive change in each FFT bin. A sustained bass note contributes almost no flux while a drum hit contributes a lot; an energy-difference detector loses the kick entirely as soon as a loud bass shares the low band.
- **Three bands are a proxy, not source separation.** Low (30–120 Hz) is mostly kick, mid (300 Hz–3.5 kHz) mostly snare and clap, high (7 kHz+) mostly hats. Vocals, keys and toms land in these too.
- **Kick bleed is subtracted, and that has a cost.** A kick's click appears in every band, so a scaled copy of the low profile is removed from the others. Where a clap genuinely lands on the same step as a kick, this removes real evidence of it.
- **The grid is anchored partly on the kick.** Kick-on-every-quarter and hat-on-every-off-eighth are symmetric in time; only timbre breaks the tie. When the kick alone fixed the grid, rule 3 would be circular, so it is skipped and the clip says so.
- **Timing is measured to about 6 ms**, roughly a twentieth of a 16th note at 112 BPM.

Verified against synthetic mixes where the pattern is known: tempo correct on 27 of 27 across 92–140 BPM, and kick, backbeat and hat patterns recovered exactly on 17 of 18 band checks. The one miss is two hats in a continuous 16th line that coincide with a kick — the bleed-subtraction cost above.

## What this does not do

- **Synthetic validation only, so far.** Accuracy on real, dense, mastered mixes is unmeasured. That is what the first 15 real clips are for.
- **Passing the rules is not sounding good.** The rules encode conventions. Authenticity is what the labels measure, and the agreement report is where the two meet.
- **One producer is not ground truth either.** A second and third labeller on the same clips is the obvious next step, and would also give an inter-rater figure.
- **WAV only.** Convert MP3 or FLAC first.
- **Instrument naming is loose.** "Snare" means mid-band accent. A conga on the backbeat reads the same way.

## Layout

```
src/rhythm/    onsets (spectral flux) · tempo · extract (grid, patterns, swing)
src/bench/     rules (the ten checks + genre specs) · agree (labels vs scores) · CLIs
src/audio/     wav · fft · biquad · analysis · warnings · loudness · key
web/label.html blind labelling page, runs offline
test/          31 tests, including a synth that renders known patterns to audio
```

## License

MIT

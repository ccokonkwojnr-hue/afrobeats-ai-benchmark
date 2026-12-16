/** Score every WAV in a folder and write results.json next to it. */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { decodeWav } from "../audio/wav.js";
import { GENRES, Genre, scoreClip, ClipScore } from "./rules.js";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const dir = resolve(arg("dir", "clips")!);
  const genre = (arg("genre", "amapiano") as Genre);
  const key = arg("key");
  if (!GENRES.includes(genre)) throw new Error(`Unknown genre "${genre}". One of: ${GENRES.join(", ")}`);

  const files = (await readdir(dir)).filter((f) => f.toLowerCase().endsWith(".wav")).sort();
  if (files.length === 0) {
    console.error(`No .wav files in ${dir}. Put the clips there and run again.`);
    process.exit(1);
  }

  const results: ClipScore[] = [];
  for (const f of files) {
    try {
      const buf = decodeWav(new Uint8Array(await readFile(join(dir, f))));
      const s = scoreClip(buf, f, genre, key);
      results.push(s);
      const conf = s.measured.rhythmConfidence;
      console.log(
        `${f.padEnd(28)} ${String(s.percent ?? "-").padStart(3)}%  (${s.passed}/${s.applicable})  ` +
        `${s.measured.bpm ?? "?"} BPM  ${s.measured.key ?? "?"}  ` +
        `${conf < 0.6 ? "LOW CONFIDENCE - check this one by ear" : ""}`,
      );
    } catch (e) {
      console.error(`${f}: ${(e as Error).message}`);
    }
  }

  const out = join(dir, "results.json");
  await writeFile(out, JSON.stringify({ genre, requestedKey: key ?? null, generated: new Date().toISOString(), results }, null, 2));
  console.log(`\nWrote ${out} (${results.length} clips).`);
  console.log("Scores say only that a clip is consistent with the rules; whether it sounds right is what the labels decide.");
}

main().catch((e) => { console.error(e.message); process.exit(1); });

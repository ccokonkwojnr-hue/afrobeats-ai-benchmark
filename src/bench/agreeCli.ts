/** Compare labels.json against results.json and write AGREEMENT.md. */
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { buildReport, renderMarkdown, Labels } from "./agree.js";
import { ClipScore } from "./rules.js";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function main() {
  const dir = resolve(arg("dir", "clips")!);
  const results: ClipScore[] = JSON.parse(await readFile(join(dir, "results.json"), "utf8")).results;
  const labels: Labels = JSON.parse(await readFile(join(dir, "labels.json"), "utf8")).labels;
  const rep = buildReport(results, labels);
  const md = renderMarkdown(rep);
  const out = join(dir, "AGREEMENT.md");
  await writeFile(out, md);
  console.log(md);
  console.log(`\nWrote ${out}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });

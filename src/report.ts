import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { summarize, type Rec } from "./summarize.ts";

const i = process.argv.indexOf("--dir");
const dir = i >= 0 ? process.argv[i + 1] : "results/latest";

const recs: Rec[] = readFileSync(join(dir, "raw.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
const s = summarize(recs, meta.conditions);

const frac = (k: number, n: number) => `${k}/${n}`;
const pct = (k: number, n: number) => (n ? `${((k / n) * 100).toFixed(0)}%` : "-");

const lines: string[] = [];
lines.push(
  `Model: \`${meta.model}\`, temperature ${meta.temperature}, ${meta.runsPerCell} runs per task and condition, skill pinned at \`${String(meta.skillCommit).slice(0, 7)}\`, run on ${meta.date}.`,
);
if (s.harnessErrors) lines.push(`\n${s.harnessErrors} runs failed in the harness (rate limit or network) and are excluded.`);
lines.push("");
lines.push("Rule adherence per task (runs that follow the rule / valid runs):");
lines.push("");
lines.push(`| Task | ${s.conditions.join(" | ")} |`);
lines.push(`|---|${s.conditions.map(() => "---").join("|")}|`);
for (const t of s.tasks) lines.push(`| ${t.id} | ${s.conditions.map((c) => frac(t.cells[c].rule, t.cells[c].n)).join(" | ")} |`);
lines.push(`| **All tasks** | ${s.conditions.map((c) => `**${frac(s.totals[c].rule, s.totals[c].n)} (${pct(s.totals[c].rule, s.totals[c].n)})**`).join(" | ")} |`);
lines.push("");
lines.push("| Condition | Follows rule (95% CI) | Functionally correct | Mean prompt tokens | Repair rounds |");
lines.push("|---|---|---|---|---|");
for (const c of s.conditions) {
  const t = s.totals[c];
  lines.push(
    `| ${c} | ${pct(t.rule, t.n)} (${t.ruleCI[0].toFixed(0)}-${t.ruleCI[1].toFixed(0)}%) | ${pct(t.correct, t.n)} | ${t.meanPromptTokens.toFixed(0)} | ${t.repaired} |`,
  );
}
lines.push("");
lines.push("Failure reasons:");
for (const f of s.failures.slice(0, 25)) lines.push(`- ${f.count}x ${f.condition}: ${f.task}: ${f.note}`);

const out = lines.join("\n");
writeFileSync(join(dir, "summary.md"), out + "\n");
writeFileSync(join(dir, "summary.json"), JSON.stringify({ meta, summary: s }, null, 2));
console.log(out);

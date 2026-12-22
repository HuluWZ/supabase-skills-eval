import { readFileSync, writeFileSync } from "node:fs";
import type { RunRecord } from "./run.ts";

const recs: RunRecord[] = readFileSync("results/raw.jsonl", "utf8")
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));
const meta = JSON.parse(readFileSync("results/meta.json", "utf8"));

const harnessErrors = recs.filter((r) => r.note.startsWith("harness error")).length;
const valid = recs.filter((r) => !r.note.startsWith("harness error"));

/** Wilson 95% interval for a proportion, as percentages. */
function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, ((c - m) / d) * 100), Math.min(100, ((c + m) / d) * 100)];
}

const taskIds = [...new Set(valid.map((r) => r.task))];
const cell = (task: string | null, cond: string, key: "correct" | "rule") => {
  const rs = valid.filter((r) => (task ? r.task === task : true) && r.condition === cond);
  return { k: rs.filter((r) => r[key]).length, n: rs.length };
};
const pct = (c: { k: number; n: number }) => `${c.k}/${c.n}`;

const lines: string[] = [];
lines.push(`Model: \`${meta.model}\`, temperature ${meta.temperature}, ${meta.runsPerCell} runs per task and condition, skill pinned at \`${meta.skillCommit.slice(0, 7)}\`, run on ${meta.date}.`);
if (harnessErrors) lines.push(`\n${harnessErrors} runs failed in the harness (rate limit or network) and are excluded.`);
lines.push("");
lines.push("| Task | Rule probed | No skill: follows rule | With skill: follows rule | No skill: correct | With skill: correct |");
lines.push("|---|---|---|---|---|---|");
for (const t of taskIds) {
  const rule = valid.find((r) => r.task === t) ? t : t;
  lines.push(`| ${t} | | ${pct(cell(t, "no-skill", "rule"))} | ${pct(cell(t, "skill", "rule"))} | ${pct(cell(t, "no-skill", "correct"))} | ${pct(cell(t, "skill", "correct"))} |`);
}
const tot = (cond: string, key: "correct" | "rule") => cell(null, cond, key);
lines.push(`| **All tasks** | | **${pct(tot("no-skill", "rule"))}** | **${pct(tot("skill", "rule"))}** | **${pct(tot("no-skill", "correct"))}** | **${pct(tot("skill", "correct"))}** |`);

const a = tot("no-skill", "rule");
const b = tot("skill", "rule");
const [al, ah] = wilson(a.k, a.n);
const [bl, bh] = wilson(b.k, b.n);
lines.push("");
lines.push(`Follows the rule overall: **${((a.k / a.n) * 100).toFixed(0)}%** without the skill (95% CI ${al.toFixed(0)}-${ah.toFixed(0)}%) vs **${((b.k / b.n) * 100).toFixed(0)}%** with it (95% CI ${bl.toFixed(0)}-${bh.toFixed(0)}%).`);

const avg = (cond: string, f: (r: RunRecord) => number) => {
  const rs = valid.filter((r) => r.condition === cond);
  return rs.reduce((s, r) => s + f(r), 0) / Math.max(1, rs.length);
};
const pn = avg("no-skill", (r) => r.promptTokens);
const ps = avg("skill", (r) => r.promptTokens);
lines.push("");
lines.push(`Cost: mean prompt tokens per call ${pn.toFixed(0)} without the skill, ${ps.toFixed(0)} with it (${(ps / pn).toFixed(1)}x). Output tokens ${avg("no-skill", (r) => r.outputTokens).toFixed(0)} vs ${avg("skill", (r) => r.outputTokens).toFixed(0)}.`);

// Failure notes, grouped
const fails = valid.filter((r) => !r.rule);
const byNote = new Map<string, number>();
for (const r of fails) byNote.set(`${r.condition}: ${r.task}: ${r.note}`, (byNote.get(`${r.condition}: ${r.task}: ${r.note}`) ?? 0) + 1);
lines.push("");
lines.push("Failure reasons:");
for (const [k, v] of [...byNote.entries()].sort((x, y) => y[1] - x[1])) lines.push(`- ${v}x ${k}`);

const out = lines.join("\n");
writeFileSync("results/summary.md", out + "\n");
console.log(out);

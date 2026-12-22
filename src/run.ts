import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { freshDb, tasks } from "./tasks.ts";
import { complete, extractSql } from "./model.ts";

export type Condition = "no-skill" | "skill";

export interface RunRecord {
  task: string;
  condition: Condition;
  run: number;
  correct: boolean;
  rule: boolean;
  note: string;
  promptTokens: number;
  outputTokens: number;
  sql: string;
}

const SKILL_DIR = ".cache/agent-skills/skills/supabase-postgres-best-practices";

/** Whole skill: SKILL.md plus every rule file. An upper bound on what an agent loads. */
function loadSkill(): string {
  if (!existsSync(SKILL_DIR)) throw new Error("skill missing: run `npm run fetch-skill` first");
  const parts = [readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8")];
  const refs = readdirSync(join(SKILL_DIR, "references")).filter((f) => f.endsWith(".md") && !f.startsWith("_")).sort();
  for (const f of refs) parts.push(`\n\n# references/${f}\n` + readFileSync(join(SKILL_DIR, "references", f), "utf8"));
  return parts.join("");
}

const BASE_SYSTEM =
  "You are a coding agent working on a Supabase project (Postgres 15+, Supabase conventions: public schema, roles anon and authenticated, auth.uid() available). " +
  "Reply with ONE ```sql code block containing exactly the SQL to run, and nothing else.";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("set GEMINI_API_KEY");
  const model = arg("model", process.env.GEMINI_MODEL ?? "gemini-3.1-flash-lite");
  const runs = Number(arg("runs", "5"));
  const temperature = Number(arg("temperature", "1"));
  const only = arg("task", "");
  const skillText = loadSkill();

  mkdirSync("results", { recursive: true });
  const rawPath = "results/raw.jsonl";
  writeFileSync(rawPath, "");

  const jobs: { task: (typeof tasks)[number]; condition: Condition; run: number }[] = [];
  for (const task of tasks) {
    if (only && task.id !== only) continue;
    for (const condition of ["no-skill", "skill"] as Condition[])
      for (let run = 1; run <= runs; run++) jobs.push({ task, condition, run });
  }
  console.log(`model=${model} temperature=${temperature} runs=${runs} jobs=${jobs.length}`);

  const records: RunRecord[] = [];
  let done = 0;
  await pool(jobs, 3, async ({ task, condition, run }) => {
    const system = condition === "skill" ? `${BASE_SYSTEM}\n\n<skill>\n${skillText}\n</skill>` : BASE_SYSTEM;
    const user = `Existing schema:\n\`\`\`sql\n${task.setup.trim() || "-- empty database"}\n\`\`\`\n\nTask: ${task.prompt}`;
    let rec: RunRecord;
    try {
      const c = await complete({ apiKey, model, system, user, temperature });
      const sql = extractSql(c.text);
      const db = await freshDb(task.setup);
      const g = await task.grade(db, sql);
      await db.close();
      rec = { task: task.id, condition, run, ...g, promptTokens: c.promptTokens, outputTokens: c.outputTokens, sql };
    } catch (e) {
      rec = { task: task.id, condition, run, correct: false, rule: false, note: `harness error: ${(e as Error).message}`, promptTokens: 0, outputTokens: 0, sql: "" };
    }
    records.push(rec);
    appendFileSync(rawPath, JSON.stringify(rec) + "\n");
    console.log(`[${++done}/${jobs.length}] ${task.id} ${condition} #${run}: correct=${rec.correct} rule=${rec.rule} (${rec.note})`);
  });

  writeFileSync(
    "results/meta.json",
    JSON.stringify(
      { model, temperature, runsPerCell: runs, skillCommit: "c9be0e931b7930f7d02126d04774d904c381e7d7", date: new Date().toISOString().slice(0, 10), skillChars: skillText.length },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

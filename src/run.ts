import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { freshDb, tasks } from "./tasks.ts";
import { complete, extractSql } from "./model.ts";
import { lint, formatAdvisories } from "./advisor.ts";

/**
 * no-skill:        the model alone
 * skill:           the whole skill in the system prompt
 * advisor:         no skill, but the answer is linted and the model gets one repair round with the advisories
 * skill+advisor:   both
 */
export type Condition = "no-skill" | "skill" | "advisor" | "skill+advisor";
export const ALL_CONDITIONS: Condition[] = ["no-skill", "skill", "advisor", "skill+advisor"];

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
  /** Advisor conditions: the answer before the repair round, and what the linter said about it. */
  firstSql?: string;
  advisories?: string[];
  repaired?: boolean;
}

const DEFAULT_SKILL_DIR = ".cache/agent-skills/skills/supabase-postgres-best-practices";

/** Whole skill: SKILL.md plus every rule file under references/. An upper bound on what an agent loads. */
function loadSkill(dir: string): string {
  if (!existsSync(join(dir, "SKILL.md"))) throw new Error(`no SKILL.md in ${dir}: run \`npm run fetch-skill\` or pass --skill-dir`);
  const parts = [readFileSync(join(dir, "SKILL.md"), "utf8")];
  const refDir = join(dir, "references");
  if (existsSync(refDir)) {
    const refs = readdirSync(refDir).filter((f) => f.endsWith(".md") && !f.startsWith("_")).sort();
    for (const f of refs) parts.push(`\n\n# references/${f}\n` + readFileSync(join(refDir, f), "utf8"));
  }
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
  const skillDir = arg("skill-dir", DEFAULT_SKILL_DIR);
  const out = arg("out", "results/latest");
  const conditions = arg("conditions", ALL_CONDITIONS.join(",")).split(",") as Condition[];
  for (const c of conditions) if (!ALL_CONDITIONS.includes(c)) throw new Error(`unknown condition ${c}; use ${ALL_CONDITIONS.join(", ")}`);
  const skillText = conditions.some((c) => c.startsWith("skill")) ? loadSkill(skillDir) : "";

  mkdirSync(out, { recursive: true });
  const rawPath = join(out, "raw.jsonl");
  writeFileSync(rawPath, "");

  const jobs: { task: (typeof tasks)[number]; condition: Condition; run: number }[] = [];
  for (const task of tasks) {
    if (only && task.id !== only) continue;
    for (const condition of conditions) for (let run = 1; run <= runs; run++) jobs.push({ task, condition, run });
  }
  console.log(`model=${model} temperature=${temperature} runs=${runs} jobs=${jobs.length}`);

  const records: RunRecord[] = [];
  let done = 0;
  await pool(jobs, 3, async ({ task, condition, run }) => {
    const useSkill = condition.startsWith("skill");
    const useAdvisor = condition.endsWith("advisor");
    const system = useSkill ? `${BASE_SYSTEM}\n\n<skill>\n${skillText}\n</skill>` : BASE_SYSTEM;
    const user = `Existing schema:\n\`\`\`sql\n${task.setup.trim() || "-- empty database"}\n\`\`\`\n\nTask: ${task.prompt}`;
    let rec: RunRecord;
    try {
      const c = await complete({ apiKey, model, system, user, temperature });
      let sql = extractSql(c.text);
      let promptTokens = c.promptTokens;
      let outputTokens = c.outputTokens;
      let extra: Pick<RunRecord, "firstSql" | "advisories" | "repaired"> = {};
      if (useAdvisor) {
        // Run the answer as a migration, lint the result, and give the model the advisories once.
        const adv = await advise(task.setup, sql);
        if (adv.length > 0) {
          const repairUser =
            `${user}\n\nYour previous SQL:\n\`\`\`sql\n${sql}\n\`\`\`\n\nIt ran, and the project's database linter reported:\n${formatAdvisories(adv)}\n\n` +
            "Fix every advisory that applies. Reply with ONE ```sql code block containing the complete corrected SQL (it replaces your previous answer), and nothing else.";
          const c2 = await complete({ apiKey, model, system, user: repairUser, temperature });
          extra = { firstSql: sql, advisories: adv.map((a) => `[${a.lint}] ${a.detail}`), repaired: true };
          sql = extractSql(c2.text);
          promptTokens += c2.promptTokens;
          outputTokens += c2.outputTokens;
        }
      }
      const db = await freshDb(task.setup);
      const g = await task.grade(db, sql);
      await db.close();
      rec = { task: task.id, condition, run, ...g, promptTokens, outputTokens, sql, ...extra };
    } catch (e) {
      rec = { task: task.id, condition, run, correct: false, rule: false, note: `harness error: ${(e as Error).message}`, promptTokens: 0, outputTokens: 0, sql: "" };
    }
    records.push(rec);
    appendFileSync(rawPath, JSON.stringify(rec) + "\n");
    console.log(`[${++done}/${jobs.length}] ${task.id} ${condition} #${run}: correct=${rec.correct} rule=${rec.rule} (${rec.note})`);
  });

  writeFileSync(
    join(out, "meta.json"),
    JSON.stringify(
      {
        model,
        temperature,
        runsPerCell: runs,
        conditions,
        tasks: tasks.filter((t) => !only || t.id === only).map((t) => ({ id: t.id, rule: t.rule, prompt: t.prompt })),
        skillDir,
        skillCommit: skillCommit(skillDir),
        date: new Date().toISOString().slice(0, 10),
        skillChars: skillText.length,
      },
      null,
      2,
    ),
  );
}

/** Execute the answer as a migration on a fresh database and lint what it produced. Query-style answers fail to execute and are not linted. */
async function advise(setup: string, sql: string) {
  const db = await freshDb(setup);
  try {
    await db.exec(sql);
    return await lint(db);
  } catch {
    return [];
  } finally {
    await db.close();
  }
}

function skillCommit(dir: string): string {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

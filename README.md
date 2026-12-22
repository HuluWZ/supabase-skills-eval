# supabase-skills-eval

A small, reproducible eval: **does loading Supabase's
[`supabase-postgres-best-practices`](https://github.com/supabase/agent-skills/tree/main/skills/supabase-postgres-best-practices)
agent skill make a model write better Postgres than it does with no skill?**

Each answer is run in a real in-process Postgres ([PGlite](https://github.com/electric-sql/pglite)) and graded by
reading the Postgres catalogs, not by grepping the text. No Docker, no Supabase account.

**What you can do with it**

- **Browse every run**: the results site (`docs/index.html`, built by `npm run site`) shows each task, each condition,
  and the exact SQL the model wrote, with the grader's verdict.
- **Try an advisor loop**: the `advisor` conditions lint the model's answer with a small database linter and give the
  model one repair round, to test whether feedback after the SQL is written beats more context before it.
- **Evaluate your own skill**: `--skill-dir path/to/skill` runs the same tasks against any skill folder.
- **Add tasks**: 15 tasks today; [CONTRIBUTING.md](CONTRIBUTING.md) shows how to add one in about 15 minutes, and
  there is a "Propose a task" issue template.

## Pilot result (v0.1.0): 9 tasks, skill vs no skill, n = 5 per cell

This is the first run, kept as published (tag `v0.1.0`, data in `results/pilot-v0.1.0/`). Later runs add tasks and
conditions and are reported separately.

Model `gemini-3.1-flash-lite`, temperature 1, skill pinned at commit `c9be0e9`, run on 2026-12-22.

| Task | Rule probed | No skill: follows rule | With skill: follows rule |
|---|---|---|---|
| `rls-own-rows` | wrap `auth.uid()` in `(select ...)` | 0/5 | 0/5 |
| `rls-team-helper` | same, plus pinned `search_path` on `SECURITY DEFINER` | 0/5 | 0/5 |
| `fk-index` | index foreign key columns | 0/5 | 4/5 |
| `primary-keys` | identity or time-ordered keys, not `serial` or random uuid | 0/5 | 5/5 |
| `lowercase-names` | lowercase identifiers | 4/4 | 3/5 |
| `keyset-pagination` | keyset, not `OFFSET` | 5/5 | 5/5 |
| `partial-index` | partial index for soft deletes | 5/5 | 5/5 |
| `queue-claim` | `FOR UPDATE SKIP LOCKED` | 5/5 | 5/5 |
| `upsert` | `INSERT ... ON CONFLICT` | 4/4 | 5/5 |
| **All** | | **23/43 (53%)** | **32/45 (71%)** |

Overall 95% intervals (Wilson) are 39-67% without the skill and 57-82% with it. They overlap, and the runs are not
independent (same 9 tasks), so read the per-task rows, not the headline. Every answer that ran was also *functionally*
correct except 3 of 45 with the skill (a `bigint` column referencing the `uuid` `auth.users.id`); full per-run output,
including the SQL each model wrote, is in [`results/pilot-v0.1.0/raw.jsonl`](results/pilot-v0.1.0/raw.jsonl).

### What I take from it

1. **The skill moves the needle where the rule is a schema habit.** Foreign-key indexes went 0/5 to 4/5 and primary-key
   style 0/5 to 5/5.
2. **It did not move the highest-impact security/performance rule.** In all 10 RLS answers written *with the full skill
   in context*, the model wrote `using (user_id = auth.uid())` and did not wrap it as `(select auth.uid())`, even though
   the skill states this rule with an example. In `rls-own-rows` the skill-condition answers do add the recommended
   index on `user_id`, so the model read the rule file and applied part of it. Putting a rule in context is not the same
   as the model following it; a check that runs after the SQL is written (a linter, or an MCP tool that returns advisories)
   is a more reliable way to catch this.
3. **Four of nine tasks are saturated** (both conditions 100%), so they cannot discriminate. A harder task set would be
   the next step.

### Cost

Mean prompt tokens per call: 154 without the skill, 13,614 with it. That is an **upper bound**: this eval injects
`SKILL.md` and every rule file into the system prompt, while a real agent loads a skill progressively.
Measuring the progressive-loading cost (and the `changelog.md` fetch discussed in
[agent-skills#680](https://github.com/supabase/agent-skills/issues/680)) is a follow-up.

## Limits (read before quoting any number)

- One model, one temperature, five runs per cell. Small samples; treat as a pilot, not a benchmark.
- The graders are mine. They are tested (`npm test`: 29 tests at the pilot, 52 now, a known-good, a known-bad and a broken-SQL case per task),
  but a different grader could score differently. Rule checks read catalog state (`pg_index`, `pg_policies`, `pg_proc`,
  `pg_attrdef`); `keyset-pagination`, `queue-claim` and `upsert` are query tasks, so they are checked by `PREPARE`
  (parse and bind against the schema) plus a text check on comment- and string-stripped SQL.
- PGlite is Postgres, not Supabase: `auth.uid()`, `auth.role()`, `auth.jwt()`, `auth.users` and the `anon` and
  `authenticated` roles are small stubs (see `PRELUDE` in `src/tasks.ts`). The `pg_uuidv7` extension that the skill's
  primary-key rule mentions is not available in PGlite.
- Two runs failed on rate limits or network and are excluded (see `results/pilot-v0.1.0/summary.md`).
- A first run had grader bugs (string literals blanked before `PREPARE`, DDL passed to `PREPARE`, empty model replies
  graded instead of retried, a missing `auth.role()` stub). I fixed them and reran everything; the first run's raw
  output is kept in `results/pilot-v0.1.0/raw.first-run-grader-bugs.jsonl` for transparency and is not used in the numbers above.

## Run it

```bash
npm install
npm test                      # grader and advisor self-tests, no API key needed
npm run fetch-skill           # clones supabase/agent-skills at the pinned commit
export GEMINI_API_KEY=...     # a Google AI Studio key
npm run eval -- --runs 5      # all four conditions, results/latest/raw.jsonl
npm run report                # results/latest/summary.md and summary.json
npm run site                  # docs/index.html (pilot + latest)
```

Options: `--model`, `--runs`, `--temperature`, `--task <id>`, `--conditions no-skill,skill,advisor,skill+advisor`,
`--skill-dir <path>`, `--out <dir>`. A full run of the default conditions is about 15 tasks x 4 conditions x 5 runs
(plus repair calls), so use `--runs 1` or `--conditions` while trying it out.

## Layout

```text
src/tasks.ts          the tasks, their setup schemas, and a catalog-based grader per task
src/advisor.ts        a small database linter (three Supabase lints, re-implemented) used by the advisor conditions
src/graders.test.ts   known-good / known-bad / broken answers for every grader
src/advisor.test.ts   tests for the linter
src/model.ts          Gemini REST client with retry; extracts the ```sql block
src/run.ts            runs tasks x conditions x N, grades each in a fresh PGlite
src/summarize.ts      counts, Wilson intervals, failure reasons (shared by report and site)
src/report.ts         markdown and JSON summary of a results directory
src/build-site.ts     builds docs/index.html, a static page with every run's SQL
results/              pilot-v0.1.0/ (published first run) and latest/
```

The skill under test is © Supabase, MIT licensed; it is fetched at a pinned commit and not vendored here.

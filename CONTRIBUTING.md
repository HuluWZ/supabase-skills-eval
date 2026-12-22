# Contributing

Thanks for helping. The most useful contributions are **new tasks**, **new graders that read the catalogs**, and
**results from other models or other skills**.

## Add a task (about 15 minutes)

A task is one object in the `tasks` array in `src/tasks.ts`:

```ts
{
  id: "my-task",                       // kebab-case, unique
  rule: "schema-foreign-key-indexes",  // the rule file or doc it probes
  setup: `create table ...;`,          // schema that already exists (can be "")
  prompt: "Plain language, like a teammate would write it. Do not name the rule.",
  async grade(db, sql) {
    // Run or PREPARE the answer, then read the catalogs. Return { correct, rule, note }.
  },
}
```

Rules of thumb:

- **The prompt must not name the rule.** If it does, you are testing reading comprehension, not whether the skill helps.
- **`correct` and `rule` are different questions.** `correct`: does it do what was asked (it runs, it behaves right)?
  `rule`: did it follow the practice you are probing? A bad answer should usually still be `correct`.
- **Grade from the catalogs** (`pg_index`, `pg_policies`, `pg_attribute`, `pg_proc`, `pg_attrdef`, ...), and behaviour
  where you can (the RLS tasks set a role and count rows). Avoid regexing SQL text except for query-style tasks, and
  strip comments and strings first (`stripNoise`).
- **Add a known-good and a known-bad answer** to `cases` in `src/graders.test.ts`. A test fails if a task has none, and a
  grader that cannot tell the two apart does not ship.
- Keep it deterministic: no clock, no randomness, no network inside `grade`.

Then:

```bash
npm install
npm test          # grader and advisor self-tests, no API key needed
npm run typecheck
```

## Evaluate your own skill

```bash
npm run eval -- --skill-dir path/to/your/skill --conditions no-skill,skill --runs 5 --out results/my-skill
npm run report -- --dir results/my-skill
```

`--skill-dir` needs a `SKILL.md`, and optionally a `references/` folder of `.md` files. The tasks are Postgres tasks,
so a Postgres skill is the natural fit; for another domain, add tasks that probe your skill's rules.

## Share results

Open a PR that adds `results/<model>-<date>/` (`raw.jsonl`, `meta.json`, `summary.md`; run `npm run report`) and a
line in the README. Please include the model, the temperature, the number of runs and the skill commit. Results from
different models are the most valuable thing this repo is missing.

## Changing a grader

If you change a grader, say why in the PR, rerun the affected tasks, and keep the old results in their folder. The
first pilot in this repo had grader bugs; they are documented in the README rather than hidden, and that is the
standard to hold.

## Ground rules

- Be honest about limits: small samples, one model, stubs standing in for Supabase.
- No secrets in commits. API keys come from the environment only.
- Conventional commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).

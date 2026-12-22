import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { summarize, type Rec } from "./summarize.ts";
import { tasks } from "./tasks.ts";

/**
 * Builds docs/index.html: one static page (no framework, no build step for visitors) with the result tables
 * and a browser for every run's SQL. Usage: tsx src/build-site.ts [dir ...]  (default: the pilot and latest runs).
 */
const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ["results/pilot-v0.1.0", "results/latest"].filter((d) => existsSync(join(d, "raw.jsonl")));
if (dirs.length === 0) throw new Error("no result directories with raw.jsonl found");

const labels: Record<string, string> = {
  "results/pilot-v0.1.0": "Pilot (v0.1.0): 9 tasks, skill vs no skill",
  "results/latest": "Latest run: all tasks, skill and advisor conditions",
};

const datasets = dirs.map((dir) => {
  const recs: Rec[] = readFileSync(join(dir, "raw.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  // Older result sets did not record the prompts: fall back to the current task definitions.
  if (!meta.tasks) meta.tasks = tasks.map((t) => ({ id: t.id, rule: t.rule, prompt: t.prompt }));
  return { id: dir, label: labels[dir] ?? dir, meta, summary: summarize(recs, meta.conditions), runs: recs };
});

const data = JSON.stringify(datasets).replace(/</g, "\\u003c");

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>supabase-skills-eval: does a Postgres agent skill make models write better SQL?</title>
<meta name="description" content="A small reproducible eval of Supabase's postgres-best-practices agent skill, graded in a real Postgres. Browse every task, condition and the exact SQL each run produced.">
<style>
  :root { --bg:#fff; --fg:#1b1f23; --mut:#5b6570; --line:#e3e6ea; --card:#f6f8fa; --ok:#1a7f4b; --bad:#b42318; --acc:#2563eb; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0f1318; --fg:#e6e9ed; --mut:#9aa5b1; --line:#262d36; --card:#171c23; --ok:#4ade80; --bad:#f87171; --acc:#7aa7ff; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  main { max-width: 1000px; margin: 0 auto; padding: 28px 20px 80px; }
  h1 { font-size: 1.7rem; line-height:1.2; margin: 0 0 6px; }
  h2 { font-size: 1.2rem; margin: 34px 0 10px; }
  p, li { max-width: 78ch; }
  .sub { color: var(--mut); margin: 0 0 18px; }
  a { color: var(--acc); }
  code, pre { font: 13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; }
  pre { background: var(--card); border:1px solid var(--line); border-radius:8px; padding:10px 12px; overflow:auto; margin:6px 0; white-space:pre-wrap; word-break:break-word; }
  select { font:inherit; padding:6px 8px; border:1px solid var(--line); border-radius:6px; background:var(--card); color:var(--fg); max-width:100%; }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; margin:14px 0; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; }
  .card .big { font-size:2rem; font-weight:700; line-height:1.1; }
  .card .lab { color:var(--mut); font-size:.85rem; }
  .bar { height:6px; background:var(--line); border-radius:3px; margin:8px 0; overflow:hidden; }
  .bar > i { display:block; height:100%; background:var(--acc); }
  table { border-collapse:collapse; width:100%; font-size:.92rem; }
  th, td { padding:7px 9px; border-bottom:1px solid var(--line); text-align:left; }
  th { color:var(--mut); font-weight:600; }
  td.n { text-align:center; font-variant-numeric:tabular-nums; }
  .scroll { overflow-x:auto; }
  details { border:1px solid var(--line); border-radius:8px; margin:6px 0; padding:6px 10px; }
  summary { cursor:pointer; }
  .b { display:inline-block; font-size:.75rem; padding:1px 7px; border-radius:99px; margin-left:6px; border:1px solid var(--line); }
  .b.ok { color:var(--ok); border-color:var(--ok); } .b.bad { color:var(--bad); border-color:var(--bad); } .b.rep { color:var(--acc); border-color:var(--acc); }
  .tabs button { font:inherit; padding:5px 10px; margin:0 4px 6px 0; border:1px solid var(--line); background:var(--card); color:var(--fg); border-radius:6px; cursor:pointer; }
  .tabs button[aria-pressed=true] { border-color:var(--acc); color:var(--acc); }
  .note { color:var(--mut); font-size:.9rem; }
  footer { color:var(--mut); font-size:.85rem; margin-top:40px; border-top:1px solid var(--line); padding-top:14px; }
</style>
</head>
<body>
<main>
  <h1>Does a Postgres agent skill make models write better SQL?</h1>
  <p class="sub">A small, reproducible eval of Supabase's <a href="https://github.com/supabase/agent-skills/tree/main/skills/supabase-postgres-best-practices"><code>supabase-postgres-best-practices</code></a> skill. Every answer is run in a real in-process Postgres and graded from the catalogs. Source and how to run it: <a href="https://github.com/HuluWZ/supabase-skills-eval">github.com/HuluWZ/supabase-skills-eval</a>.</p>

  <label for="ds"><strong>Result set</strong></label>
  <select id="ds"></select>
  <p class="note" id="meta"></p>

  <div class="cards" id="cards"></div>

  <h2>Rule adherence by task</h2>
  <p class="note">Each cell: runs that followed the rule this task probes, out of valid runs. Darker green is better. Not significance-tested; read it as a pilot.</p>
  <div class="scroll"><table id="heat"></table></div>

  <h2>Browse every run</h2>
  <p>Pick a task to see the prompt and the exact SQL each model run produced, with the grader's verdict. In advisor conditions you also see the answer before the linter, the advisories, and the repaired answer.</p>
  <select id="task" aria-label="Task"></select>
  <p id="prompt" class="note"></p>
  <div class="tabs" id="conds"></div>
  <div id="runs"></div>

  <h2>Read before quoting any number</h2>
  <ul>
    <li>One model, one temperature, small samples (five runs per cell). The overall intervals overlap; the per-task rows are the informative part.</li>
    <li>The graders are mine. They are tested with known-good and known-bad answers, but a different grader could score differently.</li>
    <li>"Skill" injects the whole skill into the system prompt, which is an upper bound on token cost; real agents load skills progressively.</li>
    <li>The advisor is a re-implementation of three Supabase database lints over the Postgres catalogs. It is not Supabase's own linter, and it only covers those three rules.</li>
    <li>PGlite is Postgres, not Supabase: <code>auth.uid()</code> and friends are small stubs.</li>
  </ul>

  <footer>Built from <code>results/*/raw.jsonl</code> by <code>npm run site</code>. MIT licensed; the skill under test belongs to Supabase and is fetched at a pinned commit.</footer>
</main>
<script>
const DATA = ${data};
const $ = (id) => document.getElementById(id);
const pct = (k, n) => n ? Math.round(100 * k / n) + "%" : "-";
const el = (tag, props, ...kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); kids.flat().forEach(k => e.append(k)); return e; };
let ds = DATA[DATA.length - 1], cond = null;

DATA.forEach((d, i) => $("ds").append(el("option", { value: i, textContent: d.label })));
$("ds").value = DATA.length - 1;
$("ds").onchange = () => { ds = DATA[$("ds").value]; cond = null; render(); };
$("task").onchange = () => renderRuns();

function render() {
  const s = ds.summary, m = ds.meta;
  $("meta").textContent = "Model " + m.model + ", temperature " + m.temperature + ", " + m.runsPerCell + " runs per task and condition, skill pinned at " + String(m.skillCommit).slice(0, 7) + ", run on " + m.date + (s.harnessErrors ? " (" + s.harnessErrors + " harness failures excluded)" : "") + ".";

  $("cards").replaceChildren(...s.conditions.map(c => {
    const t = s.totals[c];
    return el("div", { className: "card" },
      el("div", { className: "lab", textContent: c }),
      el("div", { className: "big", textContent: pct(t.rule, t.n) }),
      el("div", { className: "bar" }, el("i", { style: "width:" + Math.round(100 * t.rule / Math.max(1, t.n)) + "%" })),
      el("div", { className: "lab", textContent: "follows the rule " + t.rule + "/" + t.n + " (95% CI " + t.ruleCI[0].toFixed(0) + "-" + t.ruleCI[1].toFixed(0) + "%)" }),
      el("div", { className: "lab", textContent: "functionally correct " + pct(t.correct, t.n) + ", " + Math.round(t.meanPromptTokens) + " prompt tokens/call" + (t.repaired ? ", " + t.repaired + " repair rounds" : "") }));
  }));

  const heat = $("heat");
  heat.replaceChildren(el("tr", {}, el("th", { textContent: "Task" }), ...s.conditions.map(c => el("th", { textContent: c }))));
  s.tasks.forEach(t => heat.append(el("tr", {}, el("td", { textContent: t.id }), ...s.conditions.map(c => {
    const x = t.cells[c], r = x.n ? x.rule / x.n : 0;
    const td = el("td", { className: "n", textContent: x.rule + "/" + x.n });
    td.style.background = "rgba(26,127,75," + (0.08 + 0.5 * r).toFixed(2) + ")";
    return td;
  }))));

  $("task").replaceChildren(...s.tasks.map(t => el("option", { value: t.id, textContent: t.id })));
  cond = cond && s.conditions.includes(cond) ? cond : s.conditions[0];
  renderRuns();
}

function renderRuns() {
  const s = ds.summary, id = $("task").value || s.tasks[0].id;
  const task = (ds.meta.tasks || []).find(t => t.id === id);
  $("prompt").textContent = task ? "Prompt: " + task.prompt + "  (probes: " + task.rule + ")" : "";
  $("conds").replaceChildren(...s.conditions.map(c => { const b = el("button", { textContent: c, onclick: () => { cond = c; renderRuns(); } }); b.setAttribute("aria-pressed", String(c === cond)); return b; }));
  const runs = ds.runs.filter(r => r.task === id && r.condition === cond && !r.note.startsWith("harness error")).sort((a, b) => a.run - b.run);
  $("runs").replaceChildren(...runs.map(r => {
    const d = el("details", {});
    d.append(el("summary", {}, "run " + r.run, el("span", { className: "b " + (r.rule ? "ok" : "bad"), textContent: r.rule ? "follows rule" : "misses rule" }),
      el("span", { className: "b " + (r.correct ? "ok" : "bad"), textContent: r.correct ? "correct" : "incorrect" }),
      r.repaired ? el("span", { className: "b rep", textContent: "repaired by advisor" }) : "", el("span", { className: "note", textContent: "  " + r.note })));
    if (r.repaired) {
      d.append(el("div", { className: "note", textContent: "Answer before the linter:" }), el("pre", { textContent: r.firstSql }),
        el("div", { className: "note", textContent: "Advisories sent back to the model:" }), el("pre", { textContent: (r.advisories || []).join("\\n") }),
        el("div", { className: "note", textContent: "Final answer (graded):" }));
    }
    d.append(el("pre", { textContent: r.sql }));
    return d;
  }));
  if (!runs.length) $("runs").textContent = "No runs for this task in this condition.";
}
render();
</script>
</body>
</html>
`;

mkdirSync("docs", { recursive: true });
writeFileSync("docs/index.html", html);
writeFileSync("docs/.nojekyll", "");
console.log(`wrote docs/index.html (${(html.length / 1024).toFixed(0)} KB) from ${dirs.join(", ")}`);

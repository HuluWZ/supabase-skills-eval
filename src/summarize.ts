/** Pure summary of a run's records: shared by the markdown report and the static site. */

export interface Rec {
  task: string;
  condition: string;
  run: number;
  correct: boolean;
  rule: boolean;
  note: string;
  promptTokens: number;
  outputTokens: number;
  sql: string;
  firstSql?: string;
  advisories?: string[];
  repaired?: boolean;
}

export interface Cell {
  n: number;
  rule: number;
  correct: number;
  repaired: number;
  meanPromptTokens: number;
  meanOutputTokens: number;
}

export interface Summary {
  conditions: string[];
  harnessErrors: number;
  tasks: { id: string; cells: Record<string, Cell> }[];
  totals: Record<string, Cell & { ruleCI: [number, number]; correctCI: [number, number] }>;
  failures: { condition: string; task: string; note: string; count: number }[];
}

/** Wilson 95% interval for a proportion, as percentages. */
export function wilson(k: number, n: number): [number, number] {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, ((c - m) / d) * 100), Math.min(100, ((c + m) / d) * 100)];
}

const isHarness = (r: Rec) => r.note.startsWith("harness error");

function cell(rs: Rec[]): Cell {
  const n = rs.length;
  const mean = (f: (r: Rec) => number) => (n ? rs.reduce((s, r) => s + f(r), 0) / n : 0);
  return {
    n,
    rule: rs.filter((r) => r.rule).length,
    correct: rs.filter((r) => r.correct).length,
    repaired: rs.filter((r) => r.repaired).length,
    meanPromptTokens: mean((r) => r.promptTokens),
    meanOutputTokens: mean((r) => r.outputTokens),
  };
}

export function summarize(recs: Rec[], conditionOrder?: string[]): Summary {
  const valid = recs.filter((r) => !isHarness(r));
  const present = [...new Set(valid.map((r) => r.condition))];
  const conditions = conditionOrder ? conditionOrder.filter((c) => present.includes(c)) : present;
  const taskIds = [...new Set(valid.map((r) => r.task))];

  const tasks = taskIds.map((id) => ({
    id,
    cells: Object.fromEntries(conditions.map((c) => [c, cell(valid.filter((r) => r.task === id && r.condition === c))])),
  }));

  const totals = Object.fromEntries(
    conditions.map((c) => {
      const t = cell(valid.filter((r) => r.condition === c));
      return [c, { ...t, ruleCI: wilson(t.rule, t.n), correctCI: wilson(t.correct, t.n) }];
    }),
  );

  const counts = new Map<string, { condition: string; task: string; note: string; count: number }>();
  for (const r of valid.filter((x) => !x.rule)) {
    const key = `${r.condition}|${r.task}|${r.note}`;
    const e = counts.get(key) ?? { condition: r.condition, task: r.task, note: r.note, count: 0 };
    e.count++;
    counts.set(key, e);
  }
  const failures = [...counts.values()].sort((a, b) => b.count - a.count);

  return { conditions, harnessErrors: recs.length - valid.length, tasks, totals, failures };
}

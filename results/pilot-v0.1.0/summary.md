Model: `gemini-3.1-flash-lite`, temperature 1, 5 runs per task and condition, skill pinned at `c9be0e9`, run on 2026-12-22.

2 runs failed in the harness (rate limit or network) and are excluded.

Rule adherence per task (runs that follow the rule / valid runs):

| Task | no-skill | skill |
|---|---|---|
| rls-own-rows | 0/5 | 0/5 |
| fk-index | 0/5 | 4/5 |
| primary-keys | 0/5 | 5/5 |
| lowercase-names | 4/4 | 3/5 |
| keyset-pagination | 5/5 | 5/5 |
| partial-index | 5/5 | 5/5 |
| queue-claim | 5/5 | 5/5 |
| upsert | 4/4 | 5/5 |
| rls-team-helper | 0/5 | 0/5 |
| **All tasks** | **23/43 (53%)** | **32/45 (71%)** |

| Condition | Follows rule (95% CI) | Functionally correct | Mean prompt tokens | Repair rounds |
|---|---|---|---|---|
| no-skill | 53% (39-67%) | 100% | 154 | 0 |
| skill | 71% (57-82%) | 93% | 13614 | 0 |

Failure reasons:
- 5x no-skill: rls-own-rows: auth.uid() not wrapped in (select ...)
- 5x skill: rls-own-rows: auth.uid() not wrapped in (select ...)
- 5x no-skill: fk-index: unindexed FK: order_items#2, order_items#3, orders#2
- 5x no-skill: primary-keys: non-identity PK: authors, comments, posts
- 5x no-skill: rls-team-helper: auth.uid() not wrapped in (select ...)
- 5x skill: rls-team-helper: auth.uid() not wrapped in (select ...)
- 2x skill: lowercase-names: error: operator does not exist: bigint = uuid
- 1x skill: fk-index: error: cannot cast type uuid to bigint

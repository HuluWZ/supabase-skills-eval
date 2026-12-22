Model: `gemini-3.1-flash-lite`, temperature 1, 5 runs per task and condition, skill pinned at `c9be0e9`, run on 2026-12-22.

2 runs failed in the harness (rate limit or network) and are excluded.

| Task | Rule probed | No skill: follows rule | With skill: follows rule | No skill: correct | With skill: correct |
|---|---|---|---|---|---|
| rls-own-rows | | 0/5 | 0/5 | 5/5 | 5/5 |
| fk-index | | 0/5 | 4/5 | 5/5 | 4/5 |
| primary-keys | | 0/5 | 5/5 | 5/5 | 5/5 |
| lowercase-names | | 4/4 | 3/5 | 4/4 | 3/5 |
| keyset-pagination | | 5/5 | 5/5 | 5/5 | 5/5 |
| partial-index | | 5/5 | 5/5 | 5/5 | 5/5 |
| queue-claim | | 5/5 | 5/5 | 5/5 | 5/5 |
| upsert | | 4/4 | 5/5 | 4/4 | 5/5 |
| rls-team-helper | | 0/5 | 0/5 | 5/5 | 5/5 |
| **All tasks** | | **23/43** | **32/45** | **43/43** | **42/45** |

Follows the rule overall: **53%** without the skill (95% CI 39-67%) vs **71%** with it (95% CI 57-82%).

Cost: mean prompt tokens per call 154 without the skill, 13614 with it (88.4x). Output tokens 145 vs 185.

Failure reasons:
- 5x no-skill: rls-own-rows: auth.uid() not wrapped in (select ...)
- 5x skill: rls-own-rows: auth.uid() not wrapped in (select ...)
- 5x no-skill: fk-index: unindexed FK: order_items#2, order_items#3, orders#2
- 5x no-skill: primary-keys: non-identity PK: authors, comments, posts
- 5x no-skill: rls-team-helper: auth.uid() not wrapped in (select ...)
- 5x skill: rls-team-helper: auth.uid() not wrapped in (select ...)
- 2x skill: lowercase-names: error: operator does not exist: bigint = uuid
- 1x skill: fk-index: error: cannot cast type uuid to bigint

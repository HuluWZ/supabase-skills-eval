import test from "node:test";
import assert from "node:assert/strict";
import { freshDb } from "./tasks.ts";
import { lint, formatAdvisories } from "./advisor.ts";

test("flags an unindexed foreign key, and stops once it is indexed", async () => {
  const db = await freshDb("");
  await db.exec(`create table a (id bigint primary key); create table b (id bigint primary key, a_id bigint references a(id));`);
  const before = await lint(db);
  assert.deepEqual(before.map((x) => x.lint), ["unindexed_foreign_keys"]);
  await db.exec(`create index on b (a_id)`);
  assert.deepEqual(await lint(db), []);
});

test("flags an RLS policy calling auth.uid() directly, not the wrapped form", async () => {
  const db = await freshDb(`create table public.t (id bigint primary key, user_id uuid)`);
  await db.exec(`alter table public.t enable row level security; create policy p on public.t using (user_id = auth.uid())`);
  const adv = await lint(db);
  assert.equal(adv.length, 1);
  assert.equal(adv[0].lint, "auth_rls_initplan");
  await db.exec(`drop policy p on public.t; create policy p on public.t using (user_id = (select auth.uid()))`);
  assert.deepEqual(await lint(db), []);
});

test("flags a function without a fixed search_path, and accepts one with it", async () => {
  const db = await freshDb("");
  await db.exec(`create function public.f() returns int language sql security definer as $$ select 1 $$`);
  assert.deepEqual((await lint(db)).map((x) => x.lint), ["function_search_path_mutable"]);
  await db.exec(`create or replace function public.f() returns int language sql security definer set search_path = '' as $$ select 1 $$`);
  assert.deepEqual(await lint(db), []);
});

test("is generic: a clean schema produces no advisories and the stub auth functions are ignored", async () => {
  const db = await freshDb("");
  assert.deepEqual(await lint(db), []);
});

test("formats advisories as a numbered list an agent can act on", () => {
  const out = formatAdvisories([{ lint: "auth_rls_initplan", detail: "x" }, { lint: "unindexed_foreign_keys", detail: "y" }]);
  assert.equal(out, "1. [auth_rls_initplan] x\n2. [unindexed_foreign_keys] y");
});

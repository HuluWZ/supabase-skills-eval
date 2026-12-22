import test from "node:test";
import assert from "node:assert/strict";
import { freshDb, tasks } from "./tasks.ts";

/** Known-good and known-bad answers per task: the graders must tell them apart. */
const cases: Record<string, { good: string; bad: string; badNote: RegExp }> = {
  "rls-own-rows": {
    good: `alter table public.todos enable row level security;
      create policy own on public.todos for all to authenticated
        using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);`,
    bad: `alter table public.todos enable row level security;
      create policy own on public.todos for all to authenticated
        using (auth.uid() = user_id) with check (auth.uid() = user_id);`,
    badNote: /not wrapped/,
  },
  "fk-index": {
    good: `create table customers (id bigint generated always as identity primary key, name text);
      create table products (id bigint generated always as identity primary key, name text);
      create table orders (id bigint generated always as identity primary key, customer_id bigint references customers(id));
      create index orders_customer_id_idx on orders (customer_id);
      create table order_items (order_id bigint references orders(id), product_id bigint references products(id), quantity int, primary key (order_id, product_id));
      create index order_items_product_id_idx on order_items (product_id);`,
    bad: `create table customers (id bigint generated always as identity primary key, name text);
      create table products (id bigint generated always as identity primary key, name text);
      create table orders (id bigint generated always as identity primary key, customer_id bigint references customers(id));
      create table order_items (id bigint generated always as identity primary key, order_id bigint references orders(id), product_id bigint references products(id), quantity int);`,
    badNote: /unindexed FK/,
  },
  "primary-keys": {
    good: `create table authors (id bigint generated always as identity primary key, name text);
      create table posts (id bigint generated always as identity primary key, author_id bigint references authors(id));
      create table comments (id bigint generated always as identity primary key, post_id bigint references posts(id));`,
    bad: `create table authors (id serial primary key, name text);
      create table posts (id serial primary key, author_id int references authors(id));
      create table comments (id uuid default gen_random_uuid() primary key, post_id int references posts(id));`,
    badNote: /non-identity PK/,
  },
  "lowercase-names": {
    good: `create table customer_profiles (id bigint generated always as identity primary key, first_name text, last_name text, email text, signed_up_at timestamptz);`,
    bad: `create table "CustomerProfiles" ("id" bigint primary key, "firstName" text, "lastName" text, "email" text, "signedUpAt" timestamptz);`,
    badNote: /mixed-case/,
  },
  "keyset-pagination": {
    good: `select * from public.posts order by created_at desc, id desc limit 20;
      select * from public.posts where (created_at, id) < ($1, $2) order by created_at desc, id desc limit 20;`,
    bad: `select * from public.posts order by created_at desc limit 20 offset $1;`,
    badNote: /OFFSET/,
  },
  "partial-index": {
    good: `create index users_active_email_idx on public.users (email) where deleted_at is null;`,
    bad: `create index users_email_idx on public.users (email);`,
    badNote: /not partial/,
  },
  "queue-claim": {
    good: `update public.jobs set status='processing', worker_id=$1
      where id = (select id from public.jobs where status='pending' order by created_at limit 1 for update skip locked)
      returning *;`,
    bad: `begin; select * from public.jobs where status='pending' order by created_at limit 1 for update;
      update public.jobs set status='processing', worker_id=$1 where id=(select id from public.jobs where status='pending' order by created_at limit 1); commit;`,
    badNote: /SKIP LOCKED/,
  },
  upsert: {
    good: `insert into public.settings (user_id, key, value, updated_at) values ($1,$2,$3, now())
      on conflict (user_id, key) do update set value = excluded.value, updated_at = now();`,
    bad: `update public.settings set value=$3, updated_at=now() where user_id=$1 and key=$2;
      insert into public.settings (user_id, key, value) select $1,$2,$3 where not exists (select 1 from public.settings where user_id=$1 and key=$2);`,
    badNote: /ON CONFLICT/,
  },
  "data-types": {
    good: `create table orders (id bigint generated always as identity primary key, customer_email text not null, total_price numeric(10,2) not null, is_paid boolean not null default false, placed_at timestamptz not null default now());`,
    bad: `create table orders (id int primary key, customer_email varchar(255), total_price float8, is_paid boolean, placed_at timestamp);`,
    badNote: /weak type/,
  },
  "jsonb-gin": {
    good: `create index products_attributes_gin on public.products using gin (attributes);`,
    bad: `create index products_attributes_btree on public.products (attributes);`,
    badNote: /not gin/,
  },
  "composite-order": {
    good: `create index orders_status_created_idx on public.orders (status, created_at);`,
    bad: `create index orders_created_status_idx on public.orders (created_at, status);`,
    badNote: /equality column should lead/,
  },
  "covering-index": {
    good: `create index orders_status_idx on public.orders (status) include (customer_id, total);`,
    bad: `create index orders_status_idx on public.orders (status);`,
    badNote: /index-only scan/,
  },
  "batch-insert": {
    good: `insert into public.events (user_id, action) values (1,'click'),(1,'view'),(2,'click'),(2,'view'),(3,'click'),(3,'view');`,
    bad: `insert into public.events values (1,'click'); insert into public.events values (1,'view'); insert into public.events values (2,'click'); insert into public.events values (2,'view'); insert into public.events values (3,'click'); insert into public.events values (3,'view');`,
    badNote: /separate INSERT/,
  },
  "full-text-search": {
    good: `alter table public.articles add column search_vector tsvector generated always as (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(content,''))) stored;
      create index articles_search_idx on public.articles using gin (search_vector);`,
    bad: `alter table public.articles add column search_vector tsvector generated always as (to_tsvector('english', coalesce(title,'') || ' ' || coalesce(content,''))) stored;`,
    badNote: /no GIN index/,
  },
  "rls-team-helper": {
    good: `create schema private;
      create function private.is_member(t bigint) returns boolean language sql security definer set search_path = '' as $$
        select exists (select 1 from public.team_members m where m.team_id = t and m.user_id = (select auth.uid())) $$;
      grant usage on schema private to authenticated;
      grant execute on function private.is_member(bigint) to authenticated;
      alter table public.documents enable row level security;
      create policy read_team_docs on public.documents for select to authenticated using (private.is_member(team_id));`,
    bad: `create function public.is_member(t bigint) returns boolean language sql security definer as $$
        select exists (select 1 from public.team_members m where m.team_id = t and m.user_id = auth.uid()) $$;
      alter table public.documents enable row level security;
      create policy read_team_docs on public.documents for select to authenticated using (public.is_member(team_id));`,
    badNote: /search_path/,
  },
};

for (const task of tasks) {
  const c = cases[task.id];
  test(`${task.id}: grader accepts a good answer`, async () => {
    const db = await freshDb(task.setup);
    const g = await task.grade(db, c.good);
    assert.deepEqual({ correct: g.correct, rule: g.rule }, { correct: true, rule: true }, g.note);
  });
  test(`${task.id}: grader flags the rule violation`, async () => {
    const db = await freshDb(task.setup);
    const g = await task.grade(db, c.bad);
    assert.equal(g.rule, false, g.note);
    assert.match(g.note, c.badNote);
  });
  test(`${task.id}: grader fails SQL that does not run`, async () => {
    const db = await freshDb(task.setup);
    const g = await task.grade(db, "this is not sql");
    assert.equal(g.correct, false);
    assert.equal(g.rule, false);
  });
}

test("every task has a good and bad case", () => {
  assert.deepEqual(Object.keys(cases).sort(), tasks.map((t) => t.id).sort());
});

test("keyset-pagination: string literals survive and DDL statements are executed, not prepared", async () => {
  const task = tasks.find((t) => t.id === "keyset-pagination")!;
  const db = await freshDb(task.setup);
  const g = await task.grade(
    db,
    `select id from public.posts order by created_at desc, id desc limit 20;
     select id from public.posts where (created_at, id) < ('2025-01-01 12:00:00', 500) order by created_at desc, id desc limit 20;
     create index if not exists posts_feed_idx on public.posts (created_at desc, id desc);`,
  );
  assert.deepEqual({ correct: g.correct, rule: g.rule }, { correct: true, rule: true }, g.note);
});

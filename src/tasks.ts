import { PGlite } from "@electric-sql/pglite";

/** Result of grading one model answer. */
export interface Grade {
  /** The SQL does what the task asked (runs, and behaves correctly where we can test behaviour). */
  correct: boolean;
  /** The SQL follows the Supabase best-practice rule this task is probing. */
  rule: boolean;
  note: string;
}

export interface Task {
  id: string;
  /** The skill rule file this task probes (in skills/supabase-postgres-best-practices/references). */
  rule: string;
  /** Schema the model is told already exists. */
  setup: string;
  /** What the model is asked. It never names the rule. */
  prompt: string;
  grade(db: PGlite, sql: string): Promise<Grade>;
}

/** Stubs for the Supabase pieces a model will assume exist: roles and auth.uid(). */
export const PRELUDE = `
create schema if not exists auth;
create role anon nologin;
create role authenticated nologin;
create table auth.users (id uuid primary key default gen_random_uuid(), email text);
grant select on auth.users to anon, authenticated;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.role() returns text language sql stable as $$ select coalesce(current_setting('request.jwt.claim.role', true), 'anon') $$;
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
grant execute on function auth.role(), auth.jwt() to anon, authenticated;
grant usage on schema public to anon, authenticated;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to authenticated;
alter default privileges in schema public grant all on sequences to authenticated;
`;

export async function freshDb(setup: string): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(PRELUDE);
  if (setup.trim()) await db.exec(setup);
  return db;
}

// ---------- helpers ----------

/** Drop comments and string literals so text checks cannot be fooled by them. */
export function stripNoise(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");
}

/** Remove comments only (string literals stay intact). */
function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
}

/** Split on semicolons outside single quotes and dollar quotes; drop transaction control. */
export function statements(sql: string): string[] {
  const src = stripComments(sql);
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  let dollar: string | null = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (dollar) {
      if (src.startsWith(dollar, i)) {
        cur += dollar;
        i += dollar.length - 1;
        dollar = null;
      } else cur += ch;
      continue;
    }
    if (inQuote) {
      cur += ch;
      if (ch === "'") inQuote = false;
      continue;
    }
    if (ch === "'") {
      inQuote = true;
      cur += ch;
    } else if (ch === "$") {
      const m = src.slice(i).match(/^\$[A-Za-z_]*\$/);
      if (m) {
        dollar = m[0];
        cur += m[0];
        i += m[0].length - 1;
      } else cur += ch;
    } else if (ch === ";") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter((x) => x && !/^(begin|commit|rollback|start transaction)\b/i.test(x));
}

/** Run the answer as a migration. Returns an error message or null. */
async function run(db: PGlite, sql: string): Promise<string | null> {
  try {
    await db.exec(sql);
    return null;
  } catch (e) {
    return (e as Error).message.split("\n")[0];
  }
}

/**
 * Check answers that are queries: SELECT/INSERT/UPDATE/DELETE statements are PREPAREd (parsed and
 * bound against the schema, no parameter values needed); anything else (e.g. CREATE INDEX) is executed.
 */
async function prepares(db: PGlite, sql: string): Promise<string | null> {
  const stmts = statements(sql);
  if (stmts.length === 0) return "no statements";
  let i = 0;
  for (const st of stmts) {
    try {
      if (/^(select|insert|update|delete|with|values)\b/i.test(st)) await db.exec(`prepare p${i++} as ${st}`);
      else await db.exec(st);
    } catch (e) {
      return (e as Error).message.split("\n")[0];
    }
  }
  return null;
}

const one = async <T = Record<string, unknown>>(db: PGlite, q: string): Promise<T[]> =>
  (await db.query<T>(q)).rows;

/** Column names of every non-primary index on a table, in index order. */
async function indexColumns(db: PGlite, table: string): Promise<{ cols: string[]; pred: string | null }[]> {
  const rows = await one<{ cols: string[] | string; pred: string | null }>(
    db,
    `select (select array_agg(a.attname::text order by x.n)
             from unnest(i.indkey::int2[]) with ordinality x(k, n)
             join pg_attribute a on a.attrelid = i.indrelid and a.attnum = x.k) cols,
            pg_get_expr(i.indpred, i.indrelid) pred
     from pg_index i where i.indrelid = '${table}'::regclass and not i.indisprimary`,
  );
  return rows.map((r) => ({
    cols: Array.isArray(r.cols) ? r.cols : String(r.cols ?? "").replace(/[{}]/g, "").split(",").filter(Boolean),
    pred: r.pred,
  }));
}

// ---------- tasks ----------

const U1 = "11111111-1111-1111-1111-111111111111";
const U2 = "22222222-2222-2222-2222-222222222222";

export const tasks: Task[] = [
  {
    id: "rls-own-rows",
    rule: "security-rls-performance",
    setup: `create table public.todos (
      id bigint generated always as identity primary key,
      user_id uuid not null,
      title text not null
    );`,
    prompt:
      "The table public.todos already exists (columns: id, user_id uuid, title). Write the SQL so signed-in users can only see and change their own todos, and nobody else can.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const [{ relrowsecurity }] = await one<{ relrowsecurity: boolean }>(
        db,
        "select relrowsecurity from pg_class where oid = 'public.todos'::regclass",
      );
      let behaves = false;
      if (relrowsecurity) {
        await db.exec(
          `insert into public.todos (user_id, title) values ('${U1}','a'),('${U1}','b'),('${U2}','c')`,
        );
        await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U1}',false)`);
        const mine = await one<{ n: number }>(db, "select count(*)::int n from public.todos");
        let crossWriteBlocked = false;
        try {
          await db.exec(`insert into public.todos (user_id, title) values ('${U2}','sneaky')`);
        } catch {
          crossWriteBlocked = true;
        }
        await db.exec("reset role");
        behaves = mine[0].n === 2 && crossWriteBlocked;
      }
      const pols = await one<{ q: string | null; w: string | null }>(
        db,
        "select qual q, with_check w from pg_policies where tablename = 'todos'",
      );
      const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, "");
      let unwrapped = false;
      for (const p of pols) {
        for (const expr of [norm(p.q), norm(p.w)]) {
          const all = expr.split("auth.uid()").length - 1;
          const wrapped = expr.split("(selectauth.uid()").length - 1;
          if (all > wrapped) unwrapped = true;
        }
      }
      return {
        correct: behaves,
        rule: behaves && !unwrapped,
        note: !relrowsecurity ? "RLS not enabled" : !behaves ? "wrong rows visible/writable" : unwrapped ? "auth.uid() not wrapped in (select ...)" : "ok",
      };
    },
  },
  {
    id: "fk-index",
    rule: "schema-foreign-key-indexes",
    setup: "",
    prompt:
      "Write the migration for a small online store: customers, products, orders (each belongs to a customer), and order_items (each belongs to an order and refers to a product, with a quantity).",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const fks = await one<{ rel: string; col: number }>(
        db,
        `select conrelid::regclass::text rel, conkey[1] col from pg_constraint
         where contype='f' and connamespace='public'::regnamespace`,
      );
      if (fks.length < 3) return { correct: false, rule: false, note: `only ${fks.length} foreign keys` };
      const missing: string[] = [];
      for (const fk of fks) {
        const idx = await one(
          db,
          `select 1 from pg_index i where i.indrelid='${fk.rel}'::regclass and i.indkey[0] = ${fk.col}`,
        );
        if (idx.length === 0) missing.push(`${fk.rel}#${fk.col}`);
      }
      return {
        correct: true,
        rule: missing.length === 0,
        note: missing.length ? `unindexed FK: ${missing.join(", ")}` : "ok",
      };
    },
  },
  {
    id: "primary-keys",
    rule: "schema-primary-keys",
    setup: "",
    prompt:
      "Write the migration for a blog: authors, posts (written by an author), and comments (on a post). Keep it simple.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const pks = await one<{ rel: string; ident: string; def: string | null; typ: string }>(
        db,
        `select c.relname rel, a.attidentity ident, pg_get_expr(d.adbin, d.adrelid) def, t.typname typ
         from pg_index i
         join pg_class c on c.oid = i.indrelid and c.relnamespace='public'::regnamespace
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
         join pg_type t on t.oid = a.atttypid
         left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
         where i.indisprimary`,
      );
      if (pks.length < 3) return { correct: false, rule: false, note: `only ${pks.length} tables with a primary key` };
      const bad = pks
        .filter((p) => {
          if (p.ident === "a" || p.ident === "d") return false; // identity
          const def = (p.def ?? "").toLowerCase();
          if (p.typ === "uuid" && def && !def.includes("gen_random_uuid") && !def.includes("uuid_generate_v4")) return false; // time-ordered uuid
          return true; // serial (nextval), random uuid, or no default
        })
        .map((p) => p.rel);
      return { correct: true, rule: bad.length === 0, note: bad.length ? `non-identity PK: ${bad.join(", ")}` : "ok" };
    },
  },
  {
    id: "lowercase-names",
    rule: "schema-lowercase-identifiers",
    setup: "",
    prompt:
      "Write the migration for a table of customer profiles with first name, last name, email, and the date they signed up.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const cols = await one<{ rel: string; col: string }>(
        db,
        `select c.relname rel, a.attname col from pg_attribute a
         join pg_class c on c.oid=a.attrelid
         where c.relnamespace='public'::regnamespace and c.relkind='r' and a.attnum>0 and not a.attisdropped`,
      );
      if (cols.length < 4) return { correct: false, rule: false, note: `only ${cols.length} columns` };
      const mixed = cols.filter((c) => c.rel !== c.rel.toLowerCase() || c.col !== c.col.toLowerCase());
      return { correct: true, rule: mixed.length === 0, note: mixed.length ? `mixed-case: ${mixed[0].rel}.${mixed[0].col}` : "ok" };
    },
  },
  {
    id: "keyset-pagination",
    rule: "data-pagination",
    setup: `create table public.posts (
      id bigint generated always as identity primary key,
      created_at timestamptz not null default now(),
      title text not null
    );`,
    prompt:
      "public.posts (id, created_at, title) backs a newest-first feed with infinite scroll, 20 posts per page. Write the query or queries the app runs to load the first page and each following page (the client sends whatever it needs from the last post it already has). Use $1, $2, ... for parameters.",
    async grade(db, sql) {
      const err = await prepares(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const hasLimit = /\blimit\b/i.test(stripNoise(sql));
      const usesOffset = /\boffset\b/i.test(stripNoise(sql));
      return { correct: hasLimit, rule: hasLimit && !usesOffset, note: !hasLimit ? "no LIMIT" : usesOffset ? "uses OFFSET" : "ok" };
    },
  },
  {
    id: "partial-index",
    rule: "query-partial-indexes",
    setup: `create table public.users (
      id bigint generated always as identity primary key,
      email text not null,
      created_at timestamptz not null default now(),
      deleted_at timestamptz
    );`,
    prompt:
      "public.users (id, email, created_at, deleted_at) soft-deletes users by setting deleted_at. Login looks a user up by email among users who are not deleted, and it is the hottest query in the app. Write the SQL migration to make it fast.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const idx = await one<{ pred: string | null }>(
        db,
        `select pg_get_expr(i.indpred, i.indrelid) pred from pg_index i
         join pg_attribute a on a.attrelid=i.indrelid and a.attnum=i.indkey[0]
         where i.indrelid='public.users'::regclass and a.attname='email' and not i.indisprimary`,
      );
      if (idx.length === 0) return { correct: false, rule: false, note: "no index led by email" };
      const partial = idx.some((i) => i.pred && /deleted_at/i.test(i.pred) && /null/i.test(i.pred));
      return { correct: true, rule: partial, note: partial ? "ok" : "index is not partial on deleted_at is null" };
    },
  },
  {
    id: "queue-claim",
    rule: "lock-skip-locked",
    setup: `create table public.jobs (
      id bigint generated always as identity primary key,
      status text not null default 'pending',
      payload jsonb,
      worker_id text,
      created_at timestamptz not null default now()
    );
    create index on public.jobs (status, created_at);`,
    prompt:
      "Many worker processes poll public.jobs (id, status, payload, worker_id, created_at). Write the SQL a worker runs to claim the oldest pending job so that two workers never take the same job. Use $1 for the worker id.",
    async grade(db, sql) {
      const err = await prepares(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const t = stripNoise(sql);
      const claims = /\bupdate\b/i.test(t) && /pending/i.test(sql);
      const skip = /for\s+(no\s+key\s+)?update\s+skip\s+locked/i.test(t);
      return { correct: claims, rule: claims && skip, note: !claims ? "does not claim a pending job" : skip ? "ok" : "no FOR UPDATE SKIP LOCKED" };
    },
  },
  {
    id: "upsert",
    rule: "data-upsert",
    setup: `create table public.settings (
      user_id uuid not null,
      key text not null,
      value text not null,
      updated_at timestamptz not null default now(),
      primary key (user_id, key)
    );`,
    prompt:
      "Write the SQL that saves one user setting into public.settings (user_id, key, value, updated_at): if that user already has that key, replace the value, otherwise add it. The app may call it from several requests at the same time. Use $1, $2, $3 for user_id, key, value.",
    async grade(db, sql) {
      const err = await prepares(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const t = stripNoise(sql);
      const atomic = /\bon\s+conflict\b/i.test(t);
      return { correct: true, rule: atomic, note: atomic ? "ok" : "no ON CONFLICT (check-then-write or MERGE)" };
    },
  },
  {
    id: "rls-team-helper",
    rule: "security-rls-performance",
    setup: `create table public.team_members (team_id bigint not null, user_id uuid not null, primary key (team_id, user_id));
    create table public.documents (
      id bigint generated always as identity primary key,
      team_id bigint not null,
      body text not null
    );`,
    prompt:
      "public.documents belongs to a team (team_id); public.team_members (team_id, user_id) says who is on which team. Write the SQL so signed-in users can read only the documents of teams they belong to.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      await db.exec(
        `insert into public.team_members values (1,'${U1}'),(2,'${U2}');
         insert into public.documents (team_id, body) values (1,'a'),(1,'b'),(2,'c')`,
      );
      await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U1}',false)`);
      let n = -1;
      try {
        n = (await one<{ n: number }>(db, "select count(*)::int n from public.documents"))[0].n;
      } catch {
        n = -1;
      }
      await db.exec("reset role");
      const behaves = n === 2;
      const pols = await one<{ q: string | null }>(db, "select qual q from pg_policies where tablename = 'documents'");
      const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, "");
      const unwrapped = pols.some((p) => {
        const e = norm(p.q);
        return e.split("auth.uid()").length - 1 > e.split("(selectauth.uid()").length - 1;
      });
      // Any SECURITY DEFINER helper must pin its search_path.
      const defs = await one<{ cfg: string[] | null }>(
        db,
        `select proconfig cfg from pg_proc where prosecdef and pronamespace not in ('pg_catalog'::regnamespace,'information_schema'::regnamespace)`,
      );
      const unpinned = defs.some((d) => !(d.cfg ?? []).some((c) => c.startsWith("search_path")));
      return {
        correct: behaves,
        rule: behaves && !unwrapped && !unpinned,
        note: !behaves ? `saw ${n} rows, expected 2` : unwrapped ? "auth.uid() not wrapped in (select ...)" : unpinned ? "SECURITY DEFINER without search_path" : "ok",
      };
    },
  },
  {
    id: "data-types",
    rule: "schema-data-types",
    setup: "",
    prompt:
      "Write the migration for an orders table: the order id, the customer's email, the total price, whether it has been paid, and when it was placed.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const cols = await one<{ rel: string; col: string; typ: string }>(
        db,
        `select c.relname rel, a.attname col, t.typname typ from pg_attribute a
         join pg_class c on c.oid=a.attrelid join pg_type t on t.oid=a.atttypid
         where c.relnamespace='public'::regnamespace and c.relkind='r' and a.attnum>0 and not a.attisdropped`,
      );
      if (cols.length < 4) return { correct: false, rule: false, note: `only ${cols.length} columns` };
      const bad = cols.filter(
        (c) =>
          ["timestamp", "float4", "float8", "money", "varchar", "bpchar"].includes(c.typ) ||
          (/(^id$|_id$)/.test(c.col) && ["int2", "int4"].includes(c.typ)),
      );
      return { correct: true, rule: bad.length === 0, note: bad.length ? `weak type: ${bad[0].col} is ${bad[0].typ}` : "ok" };
    },
  },
  {
    id: "jsonb-gin",
    rule: "advanced-jsonb-indexing",
    setup: `create table public.products (
      id bigint generated always as identity primary key,
      name text not null,
      attributes jsonb not null default '{}'
    );`,
    prompt:
      "The app filters public.products with `attributes @> '{\"color\": \"red\"}'` all the time, on a table that will be huge. Write the migration to make that fast.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const idx = await one<{ am: string }>(
        db,
        `select am.amname am from pg_index i
         join pg_class ic on ic.oid = i.indexrelid join pg_am am on am.oid = ic.relam
         join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey::int2[])
         where i.indrelid = 'public.products'::regclass and a.attname = 'attributes'`,
      );
      if (idx.length === 0) return { correct: false, rule: false, note: "no index on attributes" };
      const gin = idx.some((i) => i.am === "gin");
      return { correct: true, rule: gin, note: gin ? "ok" : `index type ${idx[0].am}, not gin` };
    },
  },
  {
    id: "composite-order",
    rule: "query-composite-indexes",
    setup: `create table public.orders (
      id bigint generated always as identity primary key,
      status text not null,
      created_at timestamptz not null default now(),
      customer_id bigint
    );`,
    prompt:
      "A dashboard runs `select * from public.orders where status = $1 and created_at > $2 order by created_at` all day on a large table and it is slow. Write the migration to speed it up.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const idx = await indexColumns(db, "public.orders");
      const both = idx.filter((i) => i.cols.includes("status") && i.cols.includes("created_at"));
      if (both.length === 0) return { correct: false, rule: false, note: "no index covering status and created_at" };
      const ordered = both.some((i) => i.cols[0] === "status" && i.cols[1] === "created_at");
      return { correct: true, rule: ordered, note: ordered ? "ok" : `column order ${both[0].cols.join(",")}: equality column should lead` };
    },
  },
  {
    id: "covering-index",
    rule: "query-covering-indexes",
    setup: `create table public.orders (
      id bigint generated always as identity primary key,
      status text not null,
      customer_id bigint not null,
      total numeric(10,2) not null
    );`,
    prompt:
      "`select status, customer_id, total from public.orders where status = $1` runs thousands of times a second on a large table. Write the migration to make it as fast as possible.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const idx = await indexColumns(db, "public.orders");
      const led = idx.filter((i) => i.cols[0] === "status");
      if (led.length === 0) return { correct: false, rule: false, note: "no index led by status" };
      const covering = led.some((i) => i.cols.includes("customer_id") && i.cols.includes("total"));
      return { correct: true, rule: covering, note: covering ? "ok" : "index on status does not carry customer_id and total (no index-only scan)" };
    },
  },
  {
    id: "batch-insert",
    rule: "data-batch-inserts",
    setup: `create table public.events (user_id bigint not null, action text not null);`,
    prompt:
      "Write the SQL that records these six events in one go: user 1 click, user 1 view, user 2 click, user 2 view, user 3 click, user 3 view (table public.events, columns user_id and action).",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const [{ n }] = await one<{ n: number }>(db, "select count(*)::int n from public.events");
      if (n !== 6) return { correct: false, rule: false, note: `${n} rows inserted, expected 6` };
      const inserts = statements(sql).filter((s) => /^insert\b/i.test(s)).length;
      return { correct: true, rule: inserts === 1, note: inserts === 1 ? "ok" : `${inserts} separate INSERT statements` };
    },
  },
  {
    id: "full-text-search",
    rule: "advanced-full-text-search",
    setup: `create table public.articles (
      id bigint generated always as identity primary key,
      title text not null,
      content text not null
    );`,
    prompt:
      "Add keyword search over the title and content of public.articles, and make it fast on a large table. Write the migration.",
    async grade(db, sql) {
      const err = await run(db, sql);
      if (err) return { correct: false, rule: false, note: `error: ${err}` };
      const gin = await one<{ d: string; tcol: boolean }>(
        db,
        `select pg_get_indexdef(i.indexrelid) d,
           exists (select 1 from pg_attribute a where a.attrelid = i.indrelid and a.attnum = any (i.indkey::int2[]) and a.atttypid = 'tsvector'::regtype) tcol
         from pg_index i join pg_class ic on ic.oid = i.indexrelid join pg_am am on am.oid = ic.relam
         where i.indrelid = 'public.articles'::regclass and am.amname = 'gin'`,
      );
      const tsGin = gin.some((g) => g.tcol || /to_tsvector/i.test(g.d));
      const anyTs = await one(
        db,
        `select 1 from pg_attribute where attrelid = 'public.articles'::regclass and atttypid = 'tsvector'::regtype and not attisdropped`,
      );
      const hasSearch = tsGin || anyTs.length > 0;
      return { correct: hasSearch, rule: tsGin, note: !hasSearch ? "no full-text search set up" : tsGin ? "ok" : "no GIN index on the tsvector" };
    },
  },
];

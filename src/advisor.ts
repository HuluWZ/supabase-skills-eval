import type { PGlite } from "@electric-sql/pglite";

/**
 * A small database linter run on the schema a model's SQL produced.
 *
 * These are re-implementations, over the Postgres catalogs, of three of the database lints that Supabase's
 * advisors report (names match Supabase's lint names). They are generic: they know nothing about the eval's
 * tasks, so they cannot grade a task by construction. They are NOT Supabase's own code (that is the open-source
 * `splinter` project); they cover only the rules below.
 */
export interface Advisory {
  lint: "unindexed_foreign_keys" | "auth_rls_initplan" | "function_search_path_mutable";
  detail: string;
}

const AUTH_FNS = ["auth.uid()", "auth.jwt()", "auth.role()"];

const norm = (s: string | null) => (s ?? "").toLowerCase().replace(/\s+/g, "");

export async function lint(db: PGlite): Promise<Advisory[]> {
  const out: Advisory[] = [];

  // 0001 unindexed_foreign_keys: a foreign key whose column is not the leading column of any index.
  const fks = await db.query<{ rel: string; col: string; colnum: number; relid: number }>(
    `select c.conrelid::regclass::text rel, a.attname col, c.conkey[1] colnum, c.conrelid relid
     from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace`,
  );
  for (const fk of fks.rows) {
    const idx = await db.query(`select 1 from pg_index i where i.indrelid = ${fk.relid} and i.indkey[0] = ${fk.colnum}`);
    if (idx.rows.length === 0)
      out.push({ lint: "unindexed_foreign_keys", detail: `table ${fk.rel} has a foreign key on column ${fk.col} with no covering index` });
  }

  // 0003 auth_rls_initplan: an RLS policy that calls auth.<fn>() directly, so it is re-evaluated for every row.
  const pols = await db.query<{ tbl: string; pol: string; q: string | null; w: string | null }>(
    `select tablename tbl, policyname pol, qual q, with_check w from pg_policies where schemaname = 'public'`,
  );
  for (const p of pols.rows) {
    for (const fn of AUTH_FNS) {
      const direct = [norm(p.q), norm(p.w)].some((expr) => expr.split(fn).length - 1 > expr.split(`(select${fn}`).length - 1);
      if (direct)
        out.push({
          lint: "auth_rls_initplan",
          detail: `policy "${p.pol}" on table ${p.tbl} calls ${fn} directly; wrap it as (select ${fn}) so it is evaluated once per query, not once per row`,
        });
    }
  }

  // 0011 function_search_path_mutable: a function in a non-system schema with no fixed search_path.
  const fns = await db.query<{ sch: string; name: string; secdef: boolean }>(
    `select n.nspname sch, p.proname name, p.prosecdef secdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema', 'auth') and n.nspname not like 'pg_%'
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`,
  );
  for (const f of fns.rows)
    out.push({
      lint: "function_search_path_mutable",
      detail: `function ${f.sch}.${f.name} has a role mutable search_path${f.secdef ? " and is SECURITY DEFINER" : ""}; set search_path = '' on it`,
    });

  return out;
}

/** Render advisories the way a tool result would reach an agent. */
export function formatAdvisories(adv: Advisory[]): string {
  return adv.map((a, i) => `${i + 1}. [${a.lint}] ${a.detail}`).join("\n");
}

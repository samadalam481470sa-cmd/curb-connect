// One-time copy of all app data from the old Render database into the new Vercel (Neon) database.
// Run by scripts/vercel-build.mjs after migrations, only when RENDER_DATABASE_URL is set and the
// copy has not finished before (RENDER_COPY_FORCE=1 runs it again). Both databases already have
// the same schema (same migrations), so this copies rows only:
//
// - Schemas "public" (app data) and "mailer" (connected mailboxes). The job queue is not copied;
//   scheduled jobs queue themselves again.
// - Rows move as JSON (row_to_json -> json_populate_recordset), so Postgres converts every type,
//   PostGIS geometry included, exactly as it stored it.
// - Row-Level Security tables are read and written as fieldline_platform, the role whose policy
//   sees every tenant (the owner login on Render cannot bypass RLS).
// - Target tables are emptied first; foreign-key and user triggers are switched off during the
//   copy so rows can arrive in any order and no trigger rewrites them.
// - Sequences are moved past the highest copied id.
import postgres from 'postgres';

const SCHEMAS = ['public', 'mailer'];
const SKIP = new Set(['public.spatial_ref_sys']);

export async function copyFromRender({ sourceUrl, targetUrl, force = false }) {
  const src = postgres(sourceUrl, { max: 1, onnotice: () => {}, ssl: 'require' });
  const dst = postgres(targetUrl, { max: 1, onnotice: () => {} });
  try {
    await dst.unsafe(`CREATE SCHEMA IF NOT EXISTS ops;
      CREATE TABLE IF NOT EXISTS ops.render_copy (done_at timestamptz NOT NULL, rows bigint NOT NULL)`);
    const [done] = await dst`select done_at from ops.render_copy limit 1`;
    if (done && !force) {
      console.info(`[copy] already copied at ${done.done_at.toISOString()}; skipping.`);
      return;
    }

    const tablesSql = (sql) => sql`
      select n.nspname as schema, c.relname as name, c.relrowsecurity as rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and n.nspname = any(${SCHEMAS})
        and not c.relispartition
      order by 1, 2`;
    const sourceTables = await tablesSql(src);
    const targetTables = await tablesSql(dst);
    const targetByName = new Map(targetTables.map((t) => [`${t.schema}.${t.name}`, t]));
    const tables = sourceTables.filter(
      (t) => targetByName.has(`${t.schema}.${t.name}`) && !SKIP.has(`${t.schema}.${t.name}`),
    );
    const missing = sourceTables.filter((t) => !targetByName.has(`${t.schema}.${t.name}`));
    if (missing.length) {
      console.warn(
        `[copy] not in the new database, skipped: ${missing.map((t) => `${t.schema}.${t.name}`).join(', ')}`,
      );
    }

    const qualified = (t) => `"${t.schema}"."${t.name}"`;
    let total = 0;

    await dst.begin(async (tx) => {
      // Foreign keys and triggers off for this transaction only.
      let replica = true;
      try {
        await tx.savepoint((sp) => sp.unsafe(`SET LOCAL session_replication_role = replica`));
      } catch {
        replica = false;
      }
      if (!replica) {
        console.warn(
          '[copy] session_replication_role not allowed; disabling user triggers instead.',
        );
        for (const t of tables) await tx.unsafe(`ALTER TABLE ${qualified(t)} DISABLE TRIGGER USER`);
        await tx.unsafe(`SET CONSTRAINTS ALL DEFERRED`);
      }
      await tx.unsafe(`TRUNCATE ${tables.map(qualified).join(', ')} CASCADE`);

      // Parents before children, in case foreign keys stay on (no replica mode).
      const fks = await tx`
        select cn.nspname || '.' || c.relname as child, pn.nspname || '.' || p.relname as parent
        from pg_constraint k
        join pg_class c on c.oid = k.conrelid join pg_namespace cn on cn.oid = c.relnamespace
        join pg_class p on p.oid = k.confrelid join pg_namespace pn on pn.oid = p.relnamespace
        where k.contype = 'f' and cn.nspname = any(${SCHEMAS})`;
      const parents = new Map();
      for (const f of fks) {
        if (f.child === f.parent) continue;
        if (!parents.has(f.child)) parents.set(f.child, new Set());
        parents.get(f.child).add(f.parent);
      }
      const ordered = [];
      const seen = new Set();
      const visit = (t, path = new Set()) => {
        const key = `${t.schema}.${t.name}`;
        if (seen.has(key) || path.has(key)) return;
        path.add(key);
        for (const parent of parents.get(key) ?? []) {
          const pt = tables.find((x) => `${x.schema}.${x.name}` === parent);
          if (pt) visit(pt, path);
        }
        seen.add(key);
        ordered.push(t);
      };
      for (const t of tables) visit(t);
      tables.splice(0, tables.length, ...ordered);

      for (const t of tables) {
        const cols = await tx`
          select a.attname as name from pg_attribute a
          where a.attrelid = ${qualified(t)}::regclass and a.attnum > 0 and not a.attisdropped
            and a.attgenerated = ''
          order by a.attnum`;
        const colList = cols.map((c) => `"${c.name}"`).join(', ');
        const readRole = t.rls ? 'fieldline_platform' : null;
        const writeRole = targetByName.get(`${t.schema}.${t.name}`).rls
          ? 'fieldline_platform'
          : null;

        let count = 0;
        await src.begin(async (read) => {
          if (readRole) await read.unsafe(`SET LOCAL ROLE ${readRole}`);
          const cursor = read
            .unsafe(`SELECT row_to_json(t)::text AS j FROM ${qualified(t)} t`)
            .cursor(500);
          for await (const batch of cursor) {
            const json = `[${batch.map((r) => r.j).join(',')}]`;
            if (writeRole) await tx.unsafe(`SET LOCAL ROLE ${writeRole}`);
            await tx.unsafe(
              `INSERT INTO ${qualified(t)} (${colList}) OVERRIDING SYSTEM VALUE
               SELECT ${colList} FROM json_populate_recordset(NULL::${qualified(t)}, $1::json)`,
              [json],
            );
            if (writeRole) await tx.unsafe(`RESET ROLE`);
            count += batch.length;
          }
        });
        if (count) console.info(`[copy] ${t.schema}.${t.name}: ${count} rows`);
        total += count;
      }

      if (!replica) {
        for (const t of tables) await tx.unsafe(`ALTER TABLE ${qualified(t)} ENABLE TRIGGER USER`);
      }

      // Sequences owned by copied columns continue after the highest copied value.
      const seqs = await tx`
        select quote_ident(sn.nspname) || '.' || quote_ident(s.relname) as seq,
               quote_ident(tn.nspname) || '.' || quote_ident(t.relname) as tbl,
               quote_ident(a.attname) as col
        from pg_depend d
        join pg_class s on s.oid = d.objid and s.relkind = 'S'
        join pg_namespace sn on sn.oid = s.relnamespace
        join pg_class t on t.oid = d.refobjid
        join pg_namespace tn on tn.oid = t.relnamespace
        join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
        where tn.nspname = any(${SCHEMAS})`;
      for (const s of seqs) {
        await tx.unsafe(
          `SELECT setval('${s.seq}', COALESCE((SELECT max(${s.col}) FROM ${s.tbl}), 0) + 1, false)`,
        );
      }

      await tx.unsafe(`DELETE FROM ops.render_copy`);
      await tx`insert into ops.render_copy (done_at, rows) values (now(), ${total})`;
    });
    console.info(`[copy] finished: ${total} rows from ${tables.length} tables.`);
  } finally {
    await src.end({ timeout: 5 }).catch(() => undefined);
    await dst.end({ timeout: 5 }).catch(() => undefined);
  }
}

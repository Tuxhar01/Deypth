/**
 * Read-only identity and readiness report for the test and production databases.
 *
 *   pnpm db:identity
 *
 * Connects with the application TLS policy, runs only SELECT/SHOW statements, and prints hashed
 * fingerprints instead of hosts, branch ids or database names.
 */
import * as crypto from 'node:crypto';
import { Pool } from 'pg';
import { resolvePoolSettings } from '../packages/db/src/config';
import { describeDatabaseUrl, loadWebEnv } from './lib/web-env';

const fp = (s: string | null | undefined) =>
  s ? crypto.createHash('sha256').update(s).digest('hex').slice(0, 10) : 'n/a';

async function inspect(label: string, url: string | undefined) {
  if (!url) {
    console.log(`${label}: not configured`);
    return null;
  }
  const settings = resolvePoolSettings({ DATABASE_URL: url, NODE_ENV: 'production' });
  const pool = new Pool({ ...settings!, max: 1 });
  try {
    const one = async (sql: string) => {
      try {
        const r = await pool.query(sql);
        return (Object.values(r.rows[0] ?? {})[0] ?? null) as string | null;
      } catch {
        return null;
      }
    };
    const db = await one('SELECT current_database()');
    const version = await one('SHOW server_version');
    const timeline = await one('SHOW neon.timeline_id');
    const tenant = await one('SHOW neon.tenant_id');
    // Neon terminates TLS at its proxy, so pg_stat_ssl on the server reports false. The client
    // side of the socket is what matters: an encrypted socket with a verified certificate.
    const conn = await pool.connect();
    const stream = (
      conn as unknown as { connection: { stream: { encrypted?: boolean; authorized?: boolean } } }
    ).connection.stream;
    const ssl = `encrypted=${!!stream.encrypted} certificateVerified=${!!stream.authorized}`;
    conn.release();
    const tables = await pool.query<{ table_schema: string; n: string }>(
      `SELECT table_schema, COUNT(*)::text AS n FROM information_schema.tables
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema') GROUP BY table_schema ORDER BY 1;`,
    );
    let migrations = 'no schema_migrations table';
    try {
      const m = await pool.query<{ version: number; has_checksum: boolean }>(
        'SELECT version, checksum IS NOT NULL AS has_checksum FROM public.schema_migrations ORDER BY version;',
      );
      migrations =
        m.rows.map((r) => `${r.version}${r.has_checksum ? '' : '(no checksum)'}`).join(',') ||
        'empty';
    } catch {
      try {
        const m = await pool.query<{ version: number }>(
          'SELECT version FROM public.schema_migrations ORDER BY version;',
        );
        migrations = m.rows.map((r) => `${r.version}(no checksum column)`).join(',') || 'empty';
      } catch {
        // table absent
      }
    }
    const facts = describeDatabaseUrl(url);
    console.log(
      `${label}: endpoint#=${facts.endpointFingerprint} pooled=${facts.pooled} db#=${fp(db)} pg=${version} tenant#=${fp(tenant)} branch#=${fp(timeline)} tls=${ssl}`,
    );
    console.log(
      `  schemas: ${tables.rows.map((r) => `${r.table_schema}(${r.n})`).join(' ') || 'none'}; migrations: ${migrations}`,
    );
    return { timeline, tenant };
  } catch (err) {
    console.log(`${label}: connection failed (${err instanceof Error ? err.name : 'Error'})`);
    return null;
  } finally {
    await pool.end();
  }
}

const { env } = loadWebEnv('development');
const test = await inspect('TEST (TEST_DATABASE_URL)', env['TEST_DATABASE_URL']);
const prod = await inspect('PRODUCTION (DATABASE_URL_UNPOOLED)', env['DATABASE_URL_UNPOOLED']);
if (test && prod) {
  const sameTenant = test.tenant && test.tenant === prod.tenant;
  const distinctBranch = !!test.timeline && !!prod.timeline && test.timeline !== prod.timeline;
  console.log(
    `same Neon project: ${sameTenant ? 'yes' : 'unknown/no'}; distinct branches: ${distinctBranch ? 'yes' : 'NO'}`,
  );
  process.exit(distinctBranch ? 0 : 1);
}
process.exit(test && prod ? 0 : 1);

import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

export type Db = NodePgDatabase<Record<string, never>>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

export function createDb(url: string, max = 10) {
  // statement_timeout: a slow query fails fast instead of piling up connections
  const pool = new pg.Pool({ connectionString: url, max, statement_timeout: 5000, connectionTimeoutMillis: 3000 });
  pool.on('error', () => { /* idle client error: pool replaces it */ });
  const db = drizzle(pool) as Db;
  return { pool, db };
}

/** Safe when many instances boot at once: a Postgres advisory lock lets exactly one run migrations at a time. */
export async function runMigrations(db: Db, folder: string) {
  const pool = (db as any).$client as pg.Pool;
  const c = await pool.connect();
  try {
    await c.query('select pg_advisory_lock(727274)');
    await migrate(db, { migrationsFolder: folder });
  } finally {
    await c.query('select pg_advisory_unlock(727274)').catch(() => {});
    c.release();
  }
}

/** Creates the database if missing (local/dev convenience). */
export async function ensureDatabase(url: string) {
  const u = new URL(url);
  const name = u.pathname.slice(1);
  u.pathname = '/postgres';
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  const r = await c.query('select 1 from pg_database where datname=$1', [name]);
  if (r.rowCount === 0) {
    // several instances may race to create it: "already exists" means another one won, which is fine
    await c.query(`create database "${name}"`).catch((e) => { if (!['42P04', '23505'].includes(e.code)) throw e; });
  }
  await c.end();
}

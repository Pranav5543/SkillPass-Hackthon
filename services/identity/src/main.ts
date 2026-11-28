import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, ensureDatabase, runMigrations, logger, env } from '@skillpass/shared';
import { buildApp, seedUsers } from './app.ts';

/**
 * Identity service: who you are. Staff log in with username + password; candidates with phone + SMS code.
 * Issues signed JWTs (role + scope) that every other service checks locally — no call back to identity per request,
 * so a short identity outage doesn't stop people who are already logged in (and never affects public verification).
 */
const dir = path.dirname(fileURLToPath(import.meta.url));
const url = env('DATABASE_URL', 'postgres://postgres@localhost:5432/skillpass_identity');
await ensureDatabase(url);
const { db } = createDb(url);
await runMigrations(db, path.join(dir, '../drizzle'));
await seedUsers(db);
const port = Number(process.env.PORT ?? 4005);
buildApp(db, { providersUrl: env('PROVIDERS_URL', 'http://localhost:4100') }).listen(port, () => logger.info({ port }, 'identity listening'));

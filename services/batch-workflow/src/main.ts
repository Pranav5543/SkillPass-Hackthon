import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createRedis, ensureDatabase, runMigrations, startOutboxRelay, logger, env, Streams } from '@skillpass/shared';
import { buildApp } from './app.ts';
import { startSlaEscalator } from './sla.ts';

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = env('DATABASE_URL', 'postgres://postgres@localhost:5432/skillpass_batch');
await ensureDatabase(url);
const { db } = createDb(url);
await runMigrations(db, path.join(dir, '../drizzle'));
const bus = createRedis(env('BUS_URL', 'redis://localhost:6380'));
const role = process.env.ROLE ?? 'all'; // api | worker | all — same image, scaled independently

if (role !== 'worker') {
  const port = Number(process.env.PORT ?? 4001);
  buildApp(db).listen(port, () => logger.info({ port }, 'batch-workflow api listening'));
}
if (role !== 'api') {
  startOutboxRelay({ db, redis: bus, stream: Streams.batch });
  startSlaEscalator(db);
  logger.info('batch-workflow workers started (outbox relay, SLA escalator)');
}

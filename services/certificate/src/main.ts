import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createRedis, ensureDatabase, runMigrations, startOutboxRelay, startConsumer, loadIssuerKeys, logger, env, Streams } from '@skillpass/shared';
import { buildApp } from './app.ts';
import { onBatchEvent, startIssuanceWorker } from './workers.ts';

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = env('DATABASE_URL', 'postgres://postgres@localhost:5432/skillpass_cert');
await ensureDatabase(url);
const { db } = createDb(url, 20);
await runMigrations(db, path.join(dir, '../drizzle'));

const keys = loadIssuerKeys(env('KEYS_DIR', path.join(dir, '../../../.keys')));
const ctx = {
  keys,
  storageDir: env('STORAGE_DIR', path.join(dir, '../../../storage')),
  verifyUrl: env('PUBLIC_VERIFY_URL', 'http://localhost:8080/verify'),
  downloadSecret: env('DOWNLOAD_SECRET', 'dev-download-secret'),
};
// publish the public key for offline verification (static file on the edge)
const edgeDir = env('EDGE_DIR', path.join(dir, '../../../edge/data'));
fs.mkdirSync(path.join(edgeDir, 'keys'), { recursive: true });
fs.writeFileSync(path.join(edgeDir, 'keys', 'issuer.json'), JSON.stringify(keys.publicJwk));

const role = process.env.ROLE ?? 'all';
if (role !== 'worker') {
  const port = Number(process.env.PORT ?? 4002);
  buildApp(db, ctx).listen(port, () => logger.info({ port }, 'certificate api listening'));
}
if (role !== 'api') {
  const bus = createRedis(env('BUS_URL', 'redis://localhost:6380'));
  startOutboxRelay({ db, redis: bus, stream: Streams.certificate });
  startConsumer({ redis: createRedis(env('BUS_URL', 'redis://localhost:6380')), stream: Streams.batch, group: 'certificate', consumer: `${os.hostname()}-${process.pid}`, db, handler: onBatchEvent });
  const n = Number(process.env.ISSUE_CONCURRENCY ?? 4);
  for (let i = 0; i < n; i++) startIssuanceWorker(db, ctx, i);
  logger.info({ workers: n }, 'certificate workers started');
}

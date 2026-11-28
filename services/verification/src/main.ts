import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createRedis, ensureDatabase, runMigrations, startConsumer, logger, env, Streams } from '@skillpass/shared';
import { buildApp } from './app.ts';
import { onCertificateEvent, CERT_EVENTS } from './projection.ts';
import { startWebhookWorker } from './webhooks.ts';

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = env('DATABASE_URL', 'postgres://postgres@localhost:5432/skillpass_verify');
await ensureDatabase(url);
const pub = createDb(url, Number(process.env.PUBLIC_POOL ?? 10));
await runMigrations(pub.db, path.join(dir, '../drizzle'));
const cache = createRedis(env('CACHE_URL', 'redis://localhost:6379'), { failFast: true });

// ROLE: api | projector | webhooks | all — the read side is split so each part fails independently
const role = process.env.ROLE ?? 'all';
if (role === 'api' || role === 'all') {
  const partner = createDb(url, Number(process.env.PARTNER_POOL ?? 4));
  const port = Number(process.env.PORT ?? 4003);
  buildApp({ publicDb: pub.db, partnerDb: partner.db, cache, certServiceUrl: env('CERT_SERVICE_URL', 'http://localhost:4002') })
    .listen(port, () => logger.info({ port }, 'verification api listening'));
}
if (role === 'projector' || role === 'all') {
  startConsumer({
    redis: createRedis(env('BUS_URL', 'redis://localhost:6380')), stream: Streams.certificate, group: 'verification',
    consumer: `${os.hostname()}-${process.pid}`, db: pub.db, handler: onCertificateEvent,
    afterCommit: async (e) => { if (CERT_EVENTS.has(e.type)) await cache.del(`v:${e.payload.certNo}`).catch(() => {}); },
  });
  logger.info('verification projector started');
}
if (role === 'webhooks' || role === 'all') { startWebhookWorker(pub.db); logger.info('webhook worker started'); }

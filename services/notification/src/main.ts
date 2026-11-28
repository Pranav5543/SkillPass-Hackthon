import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { createDb, createRedis, ensureDatabase, runMigrations, startConsumer, createApp, errorHandler, ah, logger, env, Streams } from '@skillpass/shared';
import { onCertificateEvent, startDispatcher, onReceipt } from './dispatcher.ts';

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = env('DATABASE_URL', 'postgres://postgres@localhost:5432/skillpass_notify');
await ensureDatabase(url);
const { db } = createDb(url);
await runMigrations(db, path.join(dir, '../drizzle'));

const app = createApp();
app.post('/receipts', ah(async (req, res) => {
  await onReceipt(db, z.object({ messageId: z.string(), channel: z.enum(['whatsapp', 'sms']), status: z.enum(['delivered', 'failed']) }).parse(req.body));
  res.json({ ok: true });
}));
app.get('/notifications/:certNo', ah(async (req, res) => {
  const r = await db.execute(sql`select cert_no, status, channel, wa_attempts, sms_attempts, history, delivered_at from notifications where cert_no = ${req.params.certNo}`);
  if (!r.rows.length) return res.status(404).json({ error: 'not_found' });
  res.json(r.rows[0]);
}));
app.get('/notifications', ah(async (_req, res) => {
  res.json(Object.fromEntries((await db.execute(sql`select status, count(*)::int n from notifications group by status`)).rows.map((x: any) => [x.status, x.n])));
}));
app.use(errorHandler);
app.listen(Number(process.env.PORT ?? 4004), () => logger.info('notification api listening'));

startConsumer({ redis: createRedis(env('BUS_URL', 'redis://localhost:6380')), stream: Streams.certificate, group: 'notification', consumer: `${os.hostname()}-${process.pid}`, db, handler: onCertificateEvent });
startDispatcher(db);
logger.info('notification consumer + dispatcher started');

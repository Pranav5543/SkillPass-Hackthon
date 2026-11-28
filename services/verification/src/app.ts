import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type Redis from 'ioredis';
import { RateLimiterRedis, RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import { createApp, errorHandler, ah, HttpError, requireInternal, requireInternalOr, sha256, logger, type Db } from '@skillpass/shared';
import { stateHash } from './projection.ts';
import { rebuild } from './rebuild.ts';

const CERT_NO = /^NSM-\d{2}-[0-9A-Z]{4}-[0-9A-Z]{4}$/;
const CACHE_TTL = Number(process.env.CACHE_TTL_SECONDS ?? 30);

export function toAnswer(row: any, certNo: string) {
  if (!row) return { certNo, valid: false, status: 'NOT_FOUND', checkedAt: new Date().toISOString() };
  return {
    certNo: row.cert_no, valid: row.status === 'VALID', status: row.status, holder: row.holder_masked,
    course: { id: row.course_id, name: row.course_name }, issuedAt: new Date(row.issued_at).toISOString(),
    replacedBy: row.replaced_by ?? null, replaces: row.replaces ?? null, checkedAt: new Date().toISOString(),
  };
}

/**
 * Two separate DB pools = bulkhead: partners' bulk traffic can never take the connections the public page needs.
 */
export function buildApp(o: { publicDb: Db; partnerDb: Db; cache: Redis; certServiceUrl: string }) {
  const app = createApp();
  const { publicDb, partnerDb, cache } = o;

  // ---- cache helpers: Redis is an optimisation, never a dependency ----
  const cacheGet = async (k: string) => { try { const v = await cache.get(k); return v ? JSON.parse(v) : null; } catch { return null; } };
  const cacheSet = async (k: string, v: unknown) => { try { await cache.set(k, JSON.stringify(v), 'EX', CACHE_TTL); } catch { /* ignore */ } };

  // ---- request coalescing: 1,000 simultaneous lookups of one number → 1 DB query ----
  const inflight = new Map<string, Promise<any>>();
  const lookup = (certNo: string) => {
    let p = inflight.get(certNo);
    if (!p) {
      p = publicDb.execute(sql`select * from cert_status where cert_no = ${certNo}`).then((r) => r.rows[0]).finally(() => inflight.delete(certNo));
      inflight.set(certNo, p);
    }
    return p;
  };

  // ---- load shedding: past this many in-flight requests, answer 503 immediately instead of queueing ----
  const MAX_INFLIGHT = Number(process.env.MAX_INFLIGHT ?? 500);
  let active = 0;
  app.use((req, res, next) => {
    if (req.path === '/health') return next();
    if (active >= MAX_INFLIGHT) { res.setHeader('retry-after', '2'); return res.status(503).json({ error: 'overloaded', message: 'busy, retry shortly' }); }
    active++; res.on('close', () => active--); next();
  });

  /** Public verification: no login. */
  app.get('/verify/:certNo', ah(async (req, res) => {
    const certNo = req.params.certNo.toUpperCase();
    if (!CERT_NO.test(certNo)) return res.status(400).json({ certNo, valid: false, status: 'INVALID_NUMBER' });
    const cached = await cacheGet(`v:${certNo}`);
    if (cached) return res.set('x-cache', 'HIT').status(cached.status === 'NOT_FOUND' ? 404 : 200).json({ ...cached, checkedAt: new Date().toISOString() });
    const ans = toAnswer(await lookup(certNo), certNo);
    await cacheSet(`v:${certNo}`, ans);
    res.set('x-cache', 'MISS').status(ans.status === 'NOT_FOUND' ? 404 : 200).json(ans);
  }));

  // ---- partner API: key auth, per-key budget in CERTIFICATES (not requests), per-key concurrency cap ----
  const limiters = new Map<number, RateLimiterRedis>();
  const limiterFor = (perMinute: number) => {
    let l = limiters.get(perMinute);
    if (!l) {
      l = new RateLimiterRedis({ storeClient: cache, keyPrefix: `rl:${perMinute}`, points: perMinute, duration: 60,
        // insurance: if Redis is down, keep limiting per instance in memory rather than failing open or closed
        insuranceLimiter: new RateLimiterMemory({ points: Math.ceil(perMinute / Number(process.env.API_INSTANCES ?? 1)), duration: 60 }) });
      limiters.set(perMinute, l);
    }
    return l;
  };
  const partnerInflight = new Map<string, number>();
  const PARTNER_CONCURRENCY = Number(process.env.PARTNER_CONCURRENCY ?? 2);

  const findPartner = async (key: string) =>
    key ? (await partnerDb.execute(sql`select * from partners where key_hash = ${sha256(key)} and active`)).rows[0] as any : null;

  app.post('/partner/verify', async (req, res, next) => {
    const partner = await findPartner(req.header('x-api-key') ?? '').catch(() => null);
    if (!partner) return res.status(401).json({ error: 'invalid_api_key', message: 'missing or invalid API key' });
    const body = z.object({ certNos: z.array(z.string().max(32)).min(1).max(1000) }).safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'invalid_input', message: 'certNos: 1..1000 strings', details: body.error.issues });

    const inflightNow = partnerInflight.get(partner.id) ?? 0;
    if (inflightNow >= PARTNER_CONCURRENCY) return res.status(429).set('retry-after', '1').json({ error: 'too_many_concurrent', message: `max ${PARTNER_CONCURRENCY} requests in flight per key` });
    try {
      const rl = await limiterFor(partner.per_minute).consume(partner.id, body.data.certNos.length);
      res.set({ 'x-ratelimit-limit': String(partner.per_minute), 'x-ratelimit-remaining': String(rl.remainingPoints) });
    } catch (e) {
      if (e instanceof RateLimiterRes) {
        return res.status(429).set('retry-after', String(Math.ceil(e.msBeforeNext / 1000))).json({ error: 'rate_limited', message: `budget is ${partner.per_minute} certificates/minute`, retryAfterSeconds: Math.ceil(e.msBeforeNext / 1000) });
      }
      throw e;
    }
    partnerInflight.set(partner.id, inflightNow + 1);
    try {
      const nos = [...new Set(body.data.certNos.map((s) => s.toUpperCase()))];
      const valid = nos.filter((n) => CERT_NO.test(n));
      const rows = valid.length ? (await partnerDb.execute(sql`select * from cert_status where cert_no in ${valid}`)).rows : [];
      const byNo = new Map(rows.map((r: any) => [r.cert_no, r]));
      // remember what this partner checked so we can tell them if it changes later
      if (rows.length) await partnerDb.execute(sql`insert into partner_checks (partner_id, cert_no)
        select ${partner.id}, x from unnest(array[${sql.join(rows.map((r: any) => sql`${r.cert_no}`), sql`, `)}]::text[]) as x on conflict do nothing`);
      const results = body.data.certNos.map((raw) => {
        const n = raw.toUpperCase();
        if (!CERT_NO.test(n)) return { certNo: raw, valid: false, status: 'INVALID_NUMBER' };
        return toAnswer(byNo.get(n), n);
      });
      res.json({ count: results.length, results });
    } catch (e) { next(e); }
    finally { partnerInflight.set(partner.id, (partnerInflight.get(partner.id) ?? 1) - 1); }
  });

  // ---- operations ----
  app.get('/admin/state-hash', requireInternalOr('STATE'), ah(async (_req, res) => res.json(await stateHash(publicDb))));
  app.post('/admin/rebuild', requireInternalOr('STATE'), ah(async (_req, res) => {
    const out = await rebuild(publicDb, o.certServiceUrl);
    try { const keys = await cache.keys('v:*'); if (keys.length) await cache.del(...keys); } catch { /* cache optional */ }
    logger.info(out, 'rebuild complete');
    res.json(out);
  }));
  app.post('/admin/partners', requireInternal, ah(async (req, res) => {
    const b = z.object({ id: z.string(), name: z.string(), apiKey: z.string().min(24), webhookUrl: z.string().url().optional(), webhookSecret: z.string().startsWith('whsec_').optional(), perMinute: z.number().int().positive().optional() }).parse(req.body);
    await partnerDb.execute(sql`insert into partners (id, name, key_hash, webhook_url, webhook_secret, per_minute) values (${b.id}, ${b.name}, ${sha256(b.apiKey)}, ${b.webhookUrl ?? null}, ${b.webhookSecret ?? null}, ${b.perMinute ?? 5000})
      on conflict (id) do update set key_hash = excluded.key_hash, webhook_url = excluded.webhook_url, webhook_secret = excluded.webhook_secret, per_minute = excluded.per_minute`);
    res.status(201).json({ id: b.id });
  }));
  app.get('/admin/webhooks', requireInternalOr('STATE'), ah(async (_req, res) => res.json((await publicDb.execute(sql`select id, partner_id, cert_no, type, status, attempts, next_attempt_at, last_error from webhook_deliveries order by created_at desc limit 100`)).rows)));

  app.use(errorHandler);
  return app;
}

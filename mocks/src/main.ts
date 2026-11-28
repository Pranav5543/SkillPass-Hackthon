import { randomUUID } from 'node:crypto';
import { Webhook } from 'standardwebhooks';
import { createApp, logger } from '@skillpass/shared';

/**
 * Stand-ins for the unreliable outside world. They fail, time out, report delivery late (or never),
 * de-duplicate by idempotency key like real providers, and can be switched fully offline.
 *   POST /whatsapp/send   POST /sms/send        → providers
 *   POST /partner/webhook                       → a partner job portal receiving our signed webhooks
 *   POST /chaos  { whatsapp: {...}, sms: {...}, partner: {...} }  → change behaviour live
 */
type Chaos = { failRate: number; timeoutRate: number; receiptDropRate: number; receiptFailRate: number; down: boolean };
const chaos: Record<'whatsapp' | 'sms', Chaos> = {
  whatsapp: { failRate: Number(process.env.WA_FAIL_RATE ?? 0.3), timeoutRate: Number(process.env.WA_TIMEOUT_RATE ?? 0.1), receiptDropRate: Number(process.env.WA_RECEIPT_DROP_RATE ?? 0.15), receiptFailRate: 0.05, down: false },
  sms: { failRate: Number(process.env.SMS_FAIL_RATE ?? 0.2), timeoutRate: 0.05, receiptDropRate: 0.5, receiptFailRate: 0, down: false },
};
const partnerChaos = { down: process.env.PARTNER_DOWN === 'true', failRate: 0 };

const seen = new Map<string, string>();          // idempotencyKey → messageId
const phones = new Map<string, { channel: string; text: string; at: string }[]>(); // what actually reached each phone
const partnerReceived: any[] = [];
const partnerSecret = process.env.PARTNER_WEBHOOK_SECRET ?? 'whsec_ZGVtby1wYXJ0bmVyLXdlYmhvb2stc2VjcmV0LTAx';

const app = createApp();

for (const channel of ['whatsapp', 'sms'] as const) {
  app.post(`/${channel}/send`, async (req, res) => {
    const c = chaos[channel];
    const { to, text, idempotencyKey, callbackUrl } = req.body ?? {};
    if (c.down) return res.status(503).json({ error: 'provider_unavailable' });
    if (idempotencyKey && seen.has(idempotencyKey)) return res.status(202).json({ messageId: seen.get(idempotencyKey), duplicate: true });
    if (Math.random() < c.timeoutRate) {
      // the nastiest case: we DO deliver, but the caller times out and thinks it failed
      const messageId = randomUUID(); if (idempotencyKey) seen.set(idempotencyKey, messageId);
      (phones.get(to) ?? phones.set(to, []).get(to)!).push({ channel, text, at: new Date().toISOString() });
      await new Promise((r) => setTimeout(r, 5000));
      return res.status(202).json({ messageId });
    }
    if (Math.random() < c.failRate) return res.status(502).json({ error: 'upstream_error' });
    const messageId = randomUUID();
    if (idempotencyKey) seen.set(idempotencyKey, messageId);
    (phones.get(to) ?? phones.set(to, []).get(to)!).push({ channel, text, at: new Date().toISOString() });
    res.status(202).json({ messageId });
    if (callbackUrl && Math.random() >= c.receiptDropRate) {
      const status = Math.random() < c.receiptFailRate ? 'failed' : 'delivered';
      setTimeout(() => fetch(callbackUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageId, channel, status }) }).catch(() => {}), 200 + Math.random() * 3000);
    }
  });
}

app.post('/partner/webhook', (req, res) => {
  if (partnerChaos.down) return res.status(503).json({ error: 'partner offline' });
  try {
    // Partner side: verify the signature exactly as our docs tell partners to.
    const raw = JSON.stringify(req.body);
    new Webhook(partnerSecret).verify(raw, { 'webhook-id': req.header('webhook-id')!, 'webhook-timestamp': req.header('webhook-timestamp')!, 'webhook-signature': req.header('webhook-signature')! });
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'partner rejected webhook: bad signature');
    return res.status(401).json({ error: 'bad signature' });
  }
  const id = req.header('webhook-id');
  if (!partnerReceived.some((r) => r.id === id)) partnerReceived.push({ id, body: req.body, at: new Date().toISOString() });
  res.json({ ok: true });
});

app.get('/partner/received', (_req, res) => res.json(partnerReceived));
app.get('/phones/:phone', (req, res) => res.json(phones.get(req.params.phone) ?? []));
app.get('/phones', (_req, res) => res.json(Object.fromEntries([...phones].map(([k, v]) => [k, v.length]))));
app.get('/chaos', (_req, res) => res.json({ ...chaos, partner: partnerChaos }));
app.post('/chaos', (req, res) => {
  for (const k of ['whatsapp', 'sms'] as const) if (req.body?.[k]) Object.assign(chaos[k], req.body[k]);
  if (req.body?.partner) Object.assign(partnerChaos, req.body.partner);
  res.json({ ...chaos, partner: partnerChaos });
});
app.post('/reset', (_req, res) => { seen.clear(); phones.clear(); partnerReceived.length = 0; res.json({ ok: true }); });

app.listen(Number(process.env.PORT ?? 4100), () => logger.info({ chaos }, 'mock providers + partner portal listening'));

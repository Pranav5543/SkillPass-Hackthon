import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRedis, startConsumer, logger, env, Streams, EventTypes, type EventEnvelope } from '@skillpass/shared';

/**
 * Edge publisher: turns certificate events into static files the edge (nginx locally, CDN in production) serves.
 *   /v/<certNo>.json     precomputed public answer for one certificate
 *   /revocations.json    every cancelled/replaced number — the small, fast "deny list"
 * Has NO database and NO dependency on the verification API: kill the API and its DB, these files keep answering.
 * Idempotent and order-safe: a file is only overwritten by a higher aggregate version.
 */
const dir = path.dirname(fileURLToPath(import.meta.url));
const edgeDir = env('EDGE_DIR', path.join(dir, '../../../edge/data'));
fs.mkdirSync(path.join(edgeDir, 'v'), { recursive: true });

const mask = (n: string) => n.split(/\s+/).map((w) => w.slice(0, 2) + '*'.repeat(Math.max(1, w.length - 2))).join(' ');
const atomicWrite = (file: string, data: unknown) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, file); };
const readJson = (file: string) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

const revFile = path.join(edgeDir, 'revocations.json');
if (!fs.existsSync(revFile)) atomicWrite(revFile, { updatedAt: new Date().toISOString(), entries: {} });

export async function publish(e: EventEnvelope) {
  if (![EventTypes.CertificateIssued, EventTypes.CertificateRevoked, EventTypes.CertificateReplaced].includes(e.type as any)) return;
  const p = e.payload;
  const file = path.join(edgeDir, 'v', `${p.certNo}.json`);
  const existing = readJson(file);
  // Revocations go out FIRST, to the deny list: the edge checks it before trusting any cached "valid".
  if (p.status !== 'VALID') {
    const rev = readJson(revFile) ?? { entries: {} };
    rev.entries[p.certNo] = { status: p.status, replacedBy: p.replacedBy ?? null, at: e.occurredAt };
    rev.updatedAt = new Date().toISOString();
    atomicWrite(revFile, rev);
  }
  if (existing && existing.version >= e.aggregateVersion) return; // duplicate or older event
  atomicWrite(file, {
    certNo: p.certNo, valid: p.status === 'VALID', status: p.status, holder: mask(p.name),
    course: { id: p.courseId, name: p.courseName }, issuedAt: p.issuedAt,
    replacedBy: p.replacedBy ?? existing?.replacedBy ?? null, replaces: p.replaces ?? existing?.replaces ?? null,
    version: e.aggregateVersion, publishedAt: new Date().toISOString(), source: 'edge',
  });
  logger.info({ traceId: e.traceId, certNo: p.certNo, status: p.status }, 'edge file published');
}

startConsumer({ redis: createRedis(env('BUS_URL', 'redis://localhost:6380')), stream: Streams.certificate, group: 'edge-publisher', consumer: `${os.hostname()}-${process.pid}`, handler: publish });
logger.info({ edgeDir }, 'edge publisher started');

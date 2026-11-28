import { execSync, spawn } from 'node:child_process';
import pg from 'pg';

/**
 * Stop/start parts of the running system.
 *   TEST_MODE=native    scripts/dev-native.sh (all tests, incl. crash/outage)
 *   TEST_MODE=docker    docker compose from the host
 *   TEST_MODE=container tests run inside the compose network: they can't stop services, so outage tests are skipped
 */
const MODE = process.env.TEST_MODE ?? 'native';
const DOCKER_NAMES: Record<string, string> = {
  'batch-workflow': 'batch-workflow', certificate: 'certificate', 'verify-api': 'verification-api',
  'verify-projector': 'verification-projector', notification: 'notification', 'edge-publisher': 'edge-publisher',
};
export function stop(name: string) {
  if (MODE === 'container') throw new Error('cannot stop services from inside a container');
  execSync(MODE === 'docker' ? `docker compose stop ${DOCKER_NAMES[name]}` : `scripts/dev-native.sh stop ${name}`, { stdio: 'ignore' });
}
export function startAll() {
  if (MODE === 'container') return;
  execSync(MODE === 'docker' ? 'docker compose up -d' : 'scripts/dev-native.sh up', { stdio: 'ignore' });
}
export async function waitHealthy(url: string, timeoutMs = 30000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if ((await fetch(`${url}/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${url} not healthy`);
}

/** Native mode only: run a certificate worker that dies mid-transaction after N certificates. */
export function spawnCrashingCertificateWorker(crashAfter: number) {
  const p = spawn('npx', ['tsx', 'services/certificate/src/main.ts'], {
    env: { ...process.env, ROLE: 'worker', CRASH_AFTER: String(crashAfter), ISSUE_CONCURRENCY: '1', SERVICE_NAME: 'certificate-crashy' },
    stdio: 'ignore', detached: true,
  });
  return new Promise<number | null>((resolve) => p.on('exit', (code) => resolve(code)));
}

export async function q(db: 'cert' | 'verify' | 'notify' | 'batch' | 'identity', text: string, params: unknown[] = []) {
  const names = { cert: 'skillpass_cert', verify: 'skillpass_verify', notify: 'skillpass_notify', batch: 'skillpass_batch', identity: 'skillpass_identity' };
  const base = process.env.PG_BASE_URL ?? 'postgres://postgres@localhost:5432';
  const c = new pg.Client({ connectionString: `${base}/${names[db]}` });
  await c.connect();
  try { return (await c.query(text, params)).rows; } finally { await c.end(); }
}
export const isNative = MODE === 'native';

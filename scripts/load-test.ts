/**
 * Results-day surge against verification. Compares the edge (static files) with the API path.
 *   pnpm tsx scripts/load-test.ts [seconds] [connections]
 * Production would use k6 from several machines; this is a single-laptop sanity check.
 */
import autocannon from 'autocannon';
import pg from 'pg';

const seconds = Number(process.argv[2] ?? 10), connections = Number(process.argv[3] ?? 200);
const c = new pg.Client({ connectionString: 'postgres://postgres@localhost:5432/skillpass_verify' });
await c.connect();
const nos = (await c.query(`select cert_no from cert_status limit 500`)).rows.map((r) => r.cert_no);
await c.end();

async function run(title: string, url: string, pathFor: (i: number) => string) {
  let i = 0;
  const r = await autocannon({ url, connections, duration: seconds, requests: [{ setupRequest: (req: any) => ({ ...req, path: pathFor(i++) }) }] });
  console.log(`${title.padEnd(34)} ${Math.round(r.requests.average).toString().padStart(7)} req/s   p50 ${r.latency.p50} ms   p99 ${r.latency.p99} ms   errors ${r.errors + r.non2xx}`);
}
console.log(`${connections} concurrent clients, ${seconds}s each, ${nos.length} different certificates\n`);
await run('edge: static precomputed file', 'http://localhost:8080', (i) => `/v/${nos[i % nos.length]}.json`);
await run('verification API (Redis cache + DB)', 'http://localhost:4003', (i) => `/verify/${nos[i % nos.length]}`);

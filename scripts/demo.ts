/**
 * Narrated end-to-end demo: one batch from upload to verification, then failures.
 *   pnpm demo            (system must be running: docker compose up, or scripts/dev-native.sh up)
 * Set DEMO_KILL=docker to stop containers with `docker compose stop`, or DEMO_KILL=native for local processes.
 */
import { execSync } from 'node:child_process';
import { URLS, INTERNAL, PARTNER_KEY, who, call, makeCsv, waitFor, sleep, certsOfBatch } from '../tests/helpers.ts';

const say = (s: string) => console.log(`\n\x1b[1m▶ ${s}\x1b[0m`);
const ok = (s: string) => console.log(`  \x1b[32m✔\x1b[0m ${s}`);
const info = (s: string) => console.log(`  ${s}`);
const KILL = process.env.DEMO_KILL ?? 'native';
const svc = (action: 'stop' | 'start', name: string) => {
  const map: Record<string, string> = { 'verify-api': 'verification-api', 'verify-projector': 'verification-projector', certificate: 'certificate', 'batch-workflow': 'batch-workflow' };
  execSync(KILL === 'docker' ? `docker compose ${action} ${map[name]}` : action === 'stop' ? `scripts/dev-native.sh stop ${name}` : 'scripts/dev-native.sh start', { stdio: 'ignore' });
};

say('1. Centre uploads a spreadsheet with bad rows');
const centre = who.centre();
const batch = (await call('POST', `${URLS.batch}/batches`, { token: centre, body: { courseId: 'ELEC-101' } })).body;
const bad = 'candidate_ref,name,phone,attendance_pct,marks,practical_passed\nGOOD-0001,Ravi Kumar,9876543210,80,55,yes\nbad ref,R4vi,12345,180,abc,maybe\nGOOD-0001,Duplicate Row,9876543211,80,55,yes';
const up = await call('PUT', `${URLS.batch}/batches/${batch.id}/candidates`, { token: centre, csv: bad });
ok(`HTTP ${up.status}: ${up.body.errorCount} problems reported, ${up.body.saved} rows saved`);
for (const e of up.body.errors.slice(0, 5)) info(`row ${e.row} · ${e.column ?? ''} · ${e.message}`);

say('2. Fixed spreadsheet: 75 candidates, every 5th misses attendance');
const { csv } = makeCsv(75);
const good = await call('PUT', `${URLS.batch}/batches/${batch.id}/candidates`, { token: centre, csv });
ok(`saved ${good.body.saved}, qualifying ${good.body.qualifying} (judged by rule v${good.body.previewRuleVersion})`);
const sub = await call('POST', `${URLS.batch}/batches/${batch.id}/submit`, { token: centre });
ok(`submitted → ${sub.body.stage} review, rule v${sub.body.ruleVersion} pinned`);

say('3. State office raises the pass mark while the batch is in review');
const rules = (await call('GET', `${URLS.batch}/courses/ELEC-101/rules`)).body;
const latest = rules[0];
const raised = latest.criteria.map((c: any) => c.id === 'marks' ? { ...c, label: `Marks ≥ ${40 + latest.version * 5}`, logic: { '>=': [{ var: 'marks' }, 40 + latest.version * 5] } } : c);
const nr = await call('POST', `${URLS.batch}/courses/ELEC-101/rules`, { token: who.state(), body: { criteria: raised, description: 'raised pass mark' } });
const after = (await call('GET', `${URLS.batch}/batches/${batch.id}`, { token: who.state() })).body;
ok(`new rule v${nr.body.version} published; this batch still shows rule v${after.rule.version}`);

say('4. Two district officers approve at the same moment');
const [a, b] = await Promise.all([
  call('POST', `${URLS.batch}/batches/${batch.id}/decision`, { token: who.officer('officer-a'), body: { decision: 'APPROVE' } }),
  call('POST', `${URLS.batch}/batches/${batch.id}/decision`, { token: who.officer('officer-b'), body: { decision: 'APPROVE' } }),
]);
info(`officer A → ${JSON.stringify(a.body)}`);
info(`officer B → ${JSON.stringify(b.body)}`);
const timeline = (await call('GET', `${URLS.batch}/batches/${batch.id}/timeline`, { token: who.state() })).body;
ok(`stage advanced exactly ${timeline.filter((e: any) => e.type === 'BatchStageAdvanced').length} time(s) → large batch goes to QUALITY`);
await call('POST', `${URLS.batch}/batches/${batch.id}/decision`, { token: who.quality(), body: { decision: 'APPROVE' } });
const fin = await call('POST', `${URLS.batch}/batches/${batch.id}/decision`, { token: who.state(), body: { decision: 'APPROVE' } });
ok(`state final approval → ${fin.body.status}, ${fin.body.certificatesRequested} certificates requested`);

say('5. Certificates are generated asynchronously and sent (WhatsApp, SMS fallback)');
const certs = await waitFor(async () => { const c = await certsOfBatch(batch.id); return c.length === fin.body.certificatesRequested ? c : null; }, 60000);
ok(`${certs.length} certificates issued, ${new Set(certs).size} unique numbers`);
await sleep(8000);
const notif = (await call('GET', `${URLS.notify}/notifications`, { token: who.state() })).body;
info(`notification states (all batches so far): ${JSON.stringify(notif)}`);
const sample = (await call('GET', `${URLS.notify}/notifications/${certs[0]}`, { token: who.state() })).body;
info(`history of ${certs[0]}: ${sample.history.map((h: any) => h.note).join(' → ')}`);

say('6. Anyone verifies — edge file, API, and partner bulk API (1,000 numbers)');
const target = certs[0];
const edge = await call('GET', `${URLS.edge}/v/${target}.json`);
ok(`edge: ${edge.body.status} · ${edge.body.holder} · served by ${edge.headers.get('x-served-by')}`);
const bulk = await call('POST', `${URLS.verify}/partner/verify`, { headers: { 'x-api-key': PARTNER_KEY }, body: { certNos: [...certs, ...Array.from({ length: 1000 - certs.length }, (_, i) => `NSM-26-ZZZZ-${String(i).padStart(4, '0')}`)] } });
ok(`partner: ${bulk.body.count} answers, ${bulk.body.results.filter((r: any) => r.valid).length} valid · remaining budget ${bulk.headers.get('x-ratelimit-remaining')}`);

say('7. Verification survives: stop the verification API AND its projector');
svc('stop', 'verify-api'); svc('stop', 'verify-projector');
await sleep(1000);
const direct = await fetch(`${URLS.verify}/verify/${target}`).then((r) => r.status).catch(() => 'connection refused');
info(`verification API directly: ${direct}`);
const edge2 = await call('GET', `${URLS.edge}/v/${target}.json`);
ok(`edge still answers: ${edge2.body.status} (${edge2.headers.get('x-served-by')})`);

say('8. State office cancels a fake certificate — while verification API is still down');
await call('POST', `${URLS.cert}/certificates/${target}/revoke`, { token: who.state(), body: { reason: 'Fraudulent enrolment found by audit' } });
await waitFor(async () => (await call('GET', `${URLS.edge}/v/${target}.json`)).body.status === 'REVOKED', 15000);
ok('edge now says REVOKED (edge publisher is independent of the API)');

say('9. Bring verification back: it catches up from the event stream; partner gets a signed webhook');
svc('start', 'verify-api');
await waitFor(async () => (await call('GET', `${URLS.verify}/verify/${target}`)).body.status === 'REVOKED', 30000);
ok('API says REVOKED after catching up');
const hooks = await waitFor(async () => { const r = (await call('GET', `${URLS.mocks}/partner/received`)).body; return r.find((h: any) => h.body.data.certNo === target) ? r : null; }, 30000);
ok(`partner portal received + verified signature for ${hooks.find((h: any) => h.body.data.certNo === target).body.type}`);

say('10. Name correction: old certificate REPLACED → points to the new one');
const c2 = certs[1];
const pgc = new (await import('pg')).default.Client({ connectionString: `${process.env.PG_BASE_URL ?? 'postgres://postgres@localhost:5432'}/skillpass_cert` }); await pgc.connect();
const ref = (await pgc.query('select candidate_ref from certificates where cert_no=$1', [c2])).rows[0].candidate_ref; await pgc.end();
const corr = await call('POST', `${URLS.cert}/certificates/${c2}/corrections`, { token: who.candidate(ref), body: { name: 'Ravi Kumar Reddy', reason: 'Surname missing' } });
const dec = await call('POST', `${URLS.cert}/corrections/${corr.body.id}/decision`, { token: who.state(), body: { decision: 'APPROVE' } });
await waitFor(async () => (await call('GET', `${URLS.edge}/v/${c2}.json`)).body.status === 'REPLACED', 15000);
ok(`${c2} → REPLACED by ${dec.body.newCertNo}; new one is ${(await waitFor(async () => { const r = await call('GET', `${URLS.edge}/v/${dec.body.newCertNo}.json`); return r.status === 200 ? r : null; })).body.status}`);

say('11. Verification data is lost → rebuilt from the event log, identical answers');
const before = (await call('GET', `${URLS.verify}/admin/state-hash`, { headers: INTERNAL })).body;
const rb = (await call('POST', `${URLS.verify}/admin/rebuild`, { headers: INTERNAL })).body;
ok(`before ${before.hash.slice(0, 12)}… (${before.count}) · after rebuild ${rb.hash.slice(0, 12)}… (${rb.count}) · ${rb.eventsReplayed} events in ${rb.ms} ms · identical: ${before.hash === rb.hash}`);
console.log('\nDemo complete. Open http://localhost:8080/verify and type', certs[2]);
process.exit(0);

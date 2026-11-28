import { useState } from 'react';
import { API, call, get, type Auth } from '../api';
import { Act, Badge, Card, Empty, Notice } from '../ui';

export function Verify({ auth }: { auth: Auth | null }) {
  const [apiKey, setApiKey] = useState('');
  const [no, setNo] = useState('');
  const [edge, setEdge] = useState<any>(null);
  const [api, setApi] = useState<any>(null);
  const [nums, setNums] = useState('');
  const [bulk, setBulk] = useState<any>(null);
  const check = async () => {
    const n = no.trim().toUpperCase();
    const e = await fetch(`/v/${n}.json`, { cache: 'no-store' }).then(async (r) => ({ http: r.status, by: r.headers.get('x-served-by'), body: await r.json().catch(() => null) })).catch((err) => ({ http: 'unreachable', body: { error: String(err) } }));
    const a = await fetch(`${API.verify}/verify/${n}`).then(async (r) => ({ http: r.status, body: await r.json().catch(() => null) })).catch((err) => ({ http: 'unreachable', body: { error: String(err) } }));
    setEdge(e); setApi(a);
  };
  return (
    <div className="grid2">
      <div className="stack">
        <Card title="Employers & public: check one certificate (no login)">
          <div className="row"><input className="grow" placeholder="NSM-26-XXXX-XXXX" value={no} onChange={(e) => setNo(e.target.value)} /><Act label="Check" run={check} /></div>
          <p className="small muted">Asks both the <b>edge</b> (precomputed file — keeps working when services are down) and the <b>verification API</b>, side by side.</p>
          {edge && <Answer title={`Edge (${edge.by ?? 'n/a'}) · HTTP ${edge.http}`} a={edge.body} />}
          {api && <Answer title={`Verification API · HTTP ${api.http}`} a={api.body} />}
          <a className="btn ghost" href="/verify" target="_blank" rel="noreferrer">Open the public verify page (what a QR scan opens)</a>
        </Card>
      </div>
      <Card title="Partner job portals: bulk check (API key)">
        <p className="small muted">For partner job portals with an API key issued by the State Office. Up to 1,000 numbers per request; the budget counts certificates, not requests (over budget → 429 + Retry-After). Demo key: <code>pk_demo_jobportal_0123456789abcdef</code></p>
        <input placeholder="Partner API key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        <div className="row">
          <Act label="Fill with 1,000 numbers" kind="ghost" run={async () => {
            const typed = nums.split(/\s+/).filter(Boolean);
            const real = auth?.user.role === 'STATE' ? (await get(`${API.cert}/certificates`, auth.token)).map((c: any) => c.cert_no) : typed;
            setNums([...real, ...Array.from({ length: Math.max(0, 1000 - real.length) }, (_, i) => `NSM-26-ZZZZ-${String(i).padStart(4, '0')}`)].slice(0, 1000).join('\n'));
          }} />
        </div>
        <textarea rows={6} value={nums} onChange={(e) => setNums(e.target.value)} placeholder="one certificate number per line" />
        <Act label="Send request" disabled={!apiKey} run={async () => {
          const certNos = nums.split(/\s+/).filter(Boolean);
          try {
            const r = await call('POST', '/api/partner/verify', { body: { certNos }, headers: { 'x-api-key': apiKey } });
            return { ok: true, data: r.data, remaining: r.headers.get('x-ratelimit-remaining'), limit: r.headers.get('x-ratelimit-limit') };
          } catch (e: any) { return { ok: false, status: e.status, body: e.body }; }
        }} onResult={setBulk} />
        {bulk?.ok && (
          <>
            <Notice kind="ok">{bulk.data.count} answers · {bulk.data.results.filter((r: any) => r.valid).length} valid · {bulk.data.results.filter((r: any) => ['REVOKED', 'REPLACED'].includes(r.status)).length} cancelled/replaced · budget left {bulk.remaining}/{bulk.limit} per minute</Notice>
            <div className="scroll short"><table><tbody>{bulk.data.results.filter((r: any) => r.status !== 'NOT_FOUND').slice(0, 50).map((r: any) => <tr key={r.certNo}><td><code>{r.certNo}</code></td><td><Badge s={r.status} /></td><td>{r.holder}</td><td>{r.course?.id}</td></tr>)}</tbody></table></div>
          </>)}
        {bulk && !bulk.ok && <Notice kind="bad">HTTP {bulk.status}: {bulk.body?.message ?? bulk.body?.error} {bulk.body?.retryAfterSeconds && `(retry in ${bulk.body.retryAfterSeconds}s)`}</Notice>}
      </Card>
    </div>
  );
}

function Answer({ title, a }: { title: string; a: any }) {
  if (!a) return <Empty>{title}: no answer</Empty>;
  return (
    <div className={`answer ${a.valid ? 'ok' : 'bad'}`}>
      <div className="small muted">{title}</div>
      {a.status ? <><Badge s={a.status} /> {a.valid ? '✔ Genuine and currently valid' : a.status === 'REPLACED' ? `✖ Replaced by ${a.replacedBy}` : a.status === 'REVOKED' ? '✖ Cancelled by the State Office' : '✖ Not valid'}
        {a.holder && <div>{a.holder} · {a.course?.name} · issued {a.issuedAt?.slice(0, 10)}</div>}</> : <div>{a.error ?? 'unavailable'}</div>}
    </div>
  );
}

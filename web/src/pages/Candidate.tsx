import { useState } from 'react';
import { API, call, get, fmt } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';

export function Candidate() {
  const { data: people } = usePoll(() => get(`${API.cert}/dev/candidates`), 5000);
  const [ref, setRef] = useState('');
  const { data: token } = usePoll(async () => (ref ? (await get(`${API.batch}/dev/candidate-token/${ref}`)).token : null), 600000, [ref]);
  const { data: mine, refresh } = usePoll(async () => (token ? get(`${API.cert}/my/certificates`, token) : null), 3000, [token]);
  return (
    <div className="layout">
      <aside className="stack">
        <Card title="Sign in as a candidate">
          <p className="small muted">Demo stand-in for phone + OTP login.</p>
          <select value={ref} onChange={(e) => setRef(e.target.value)} className="full">
            <option value="">Choose a candidate…</option>
            {(people ?? []).map((p: any) => <option key={p.candidate_ref} value={p.candidate_ref}>{p.name} · {p.candidate_ref}</option>)}
          </select>
        </Card>
        {mine?.corrections?.length > 0 && (
          <Card title="My correction requests">
            {mine.corrections.map((c: any) => <div key={c.id} className="version"><Badge s={c.status === 'APPROVED' ? 'VALID' : c.status === 'REJECTED' ? 'REJECTED' : 'PENDING'}>{c.status}</Badge> “{c.requested_name}” <span className="small muted">{fmt(c.created_at)}</span></div>)}
          </Card>)}
      </aside>
      <main className="stack">
        {!token ? <Card><Empty>Pick a candidate to see their certificates as they would on their phone.</Empty></Card>
          : !mine?.certificates?.length ? <Card><Empty>No certificates yet.</Empty></Card>
          : mine.certificates.map((c: any) => <CertCard key={c.cert_no} c={c} token={token} onChange={refresh} />)}
      </main>
    </div>
  );
}

function CertCard({ c, token, onChange }: { c: any; token: string; onChange: () => void }) {
  const { data: notif } = usePoll(() => get(`${API.notify}/notifications/${c.cert_no}`).catch(() => null), 3000, [c.cert_no]);
  const [name, setName] = useState(c.name);
  const [why, setWhy] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <Card title={<>{c.course_name} <code>{c.cert_no}</code></>} actions={<Badge s={c.status} />}>
      <div className="facts"><div><span>Name on certificate</span>{c.name}</div><div><span>Issued</span>{fmt(c.issued_at)}</div>
        {c.replaced_by && <div><span>Replaced by</span><code>{c.replaced_by}</code></div>}{c.replaces && <div><span>Replaces</span><code>{c.replaces}</code></div>}</div>
      <div className="row">
        <a className="btn primary" href={c.downloadUrl} target="_blank" rel="noreferrer">Download PDF</a>
        <a className="btn ghost" href={c.verifyUrl} target="_blank" rel="noreferrer">Open the QR link (verify)</a>
      </div>
      {notif && (
        <div className="small"><b>Delivery:</b> <Badge s={notif.status} /> {notif.channel && <>via {notif.channel}</>} · WhatsApp tries {notif.wa_attempts}, SMS tries {notif.sms_attempts}
          <div className="muted">{(notif.history ?? []).map((h: any) => h.note).join(' → ')}</div></div>)}
      {c.status === 'VALID' && (
        <details><summary>Spelling mistake in my name? Ask for a correction</summary>
          <div className="row wrap"><input value={name} onChange={(e) => setName(e.target.value)} /><input className="grow" value={why} placeholder="Reason (e.g. surname missing)" onChange={(e) => setWhy(e.target.value)} />
            <Act label="Request correction" run={() => call('POST', `${API.cert}/certificates/${c.cert_no}/corrections`, { token, body: { name, reason: why } })}
              onResult={(_r, e) => { setMsg(e ? `${e.message}` : 'Requested. The state office will review it (State Office → Corrections).'); onChange(); }} /></div>
          {msg && <Notice kind="info">{msg}</Notice>}
        </details>)}
    </Card>
  );
}

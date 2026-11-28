import { useState } from 'react';
import { API, call, get, fmt, type Auth } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';

export function Candidate({ auth }: { auth: Auth }) {
  const token = auth.token;
  const { data: mine, refresh } = usePoll(() => get(`${API.cert}/my/certificates`, token), 3000, [token]);
  return (
    <div className="layout">
      <aside className="stack">
        <Card title="Signed in with your phone">
          <p>{auth.user.phone}</p>
          <p className="small muted">You see every certificate issued to this number. Sign-ins last one hour.</p>
        </Card>
        {mine?.corrections?.length > 0 && (
          <Card title="My correction requests">
            {mine.corrections.map((c: any) => <div key={c.id} className="version"><Badge s={c.status === 'APPROVED' ? 'VALID' : c.status === 'REJECTED' ? 'REJECTED' : 'PENDING'}>{c.status}</Badge> “{c.requested_name}” <span className="small muted">{fmt(c.created_at)}</span></div>)}
          </Card>)}
      </aside>
      <main className="stack">
        {!mine ? <Card><Empty>Loading…</Empty></Card>
          : !mine.certificates?.length ? <Card><Empty>No certificates have been issued to this number yet.</Empty></Card>
          : mine.certificates.map((c: any) => <CertCard key={c.cert_no} c={c} token={token} onChange={refresh} />)}
      </main>
    </div>
  );
}

function CertCard({ c, token, onChange }: { c: any; token: string; onChange: () => void }) {
  const { data: notif } = usePoll(() => get(`${API.notify}/notifications/${c.cert_no}`, token).catch(() => null), 3000, [c.cert_no]);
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

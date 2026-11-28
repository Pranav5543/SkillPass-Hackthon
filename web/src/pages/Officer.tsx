import { useState } from 'react';
import { API, call, get, fmt, short, type Session } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';
import { BatchDetail } from '../BatchDetail';

/** Queue + review for district officers and the quality team (state office reuses it for final approvals). */
export function Officer({ session, tokenKey, role, title }: { session: Session; tokenKey: keyof Session['tokens']; role: 'DISTRICT_OFFICER' | 'QUALITY' | 'STATE'; title: string }) {
  const token = session.tokens[tokenKey];
  const { data: queue } = usePoll(() => get(`${API.batch}/queue`, token), 2500, [token]);
  const [selected, setSelected] = useState<string | null>(null);
  const [to, setTo] = useState('officer-c');
  const [days, setDays] = useState(3);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="layout">
      <aside className="stack">
        <Card title={`${title}: waiting for me`}>
          {!queue?.length ? <Empty>Nothing waiting. 🎉</Empty> : (
            <ul className="list">{queue.map((b: any) => (
              <li key={b.id} className={b.id === selected ? 'active' : ''} onClick={() => setSelected(b.id)}>
                <div className="row between"><b>{b.course_id}</b>{new Date(b.due_at) < new Date() ? <Badge s="FAILED">overdue</Badge> : <Badge s="IN_REVIEW">{b.stage}</Badge>}</div>
                <div className="small muted">{short(b.id)} · {b.district_id} · {b.candidate_count} candidates · due {fmt(b.due_at)}</div>
              </li>))}</ul>)}
        </Card>
        {role === 'DISTRICT_OFFICER' && tokenKey !== 'officerC' && (
          <Card title="Going on leave? Hand over your queue">
            <div className="row wrap">
              <select value={to} onChange={(e) => setTo(e.target.value)}><option value="officer-c">officer-c (Warangal)</option><option value="officer-b">officer-b</option><option value="officer-a">officer-a</option></select>
              <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ width: 70 }} /> days
              <Act label="Hand over" kind="ghost" run={() => call('POST', `${API.batch}/delegations`, { token, body: { toOfficer: to, endsAt: new Date(Date.now() + days * 86400000).toISOString() } })}
                onResult={(r, e) => setMsg(e ? e.message : `Hand-over #${r.data.id} active until ${fmt(r.data.ends_at)}. ${to} now sees your queue and can act on your behalf.`)} />
            </div>
            {msg && <Notice kind="info" onClose={() => setMsg(null)}>{msg}</Notice>}
          </Card>
        )}
        {tokenKey === 'officerC' && <Notice kind="info">Officer C works in Warangal. Hyderabad batches only appear here while a Hyderabad officer has an <b>active</b> hand-over to officer-c. Choose “On behalf of …” when deciding.</Notice>}
      </aside>
      <main>{selected ? <BatchDetail id={selected} token={token} role={role} session={session} /> : <Card><Empty>Pick a batch from your queue.</Empty></Card>}</main>
    </div>
  );
}

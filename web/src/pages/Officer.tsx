import { useState } from 'react';
import { API, call, get, fmt, short, type Auth } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';
import { BatchDetail } from '../BatchDetail';

/** Review queue for district officers, the quality team, and the state office's final approvals. */
export function Officer({ auth }: { auth: Auth }) {
  const { token, user } = auth;
  const { data: queue } = usePoll(() => get(`${API.batch}/queue`, token), 2500, [token]);
  const { data: officers } = usePoll(async () => (user.role === 'DISTRICT_OFFICER' ? get(`${API.identity}/directory/officers`, token) : []), 60000, [token]);
  const [selected, setSelected] = useState<string | null>(null);
  const [to, setTo] = useState('');
  const [days, setDays] = useState(3);
  const [msg, setMsg] = useState<string | null>(null);
  const colleagues = (officers ?? []).filter((o: any) => o.username !== user.username);
  return (
    <div className="layout">
      <aside className="stack">
        <Card title="Waiting for me">
          {!queue?.length ? <Empty>Nothing waiting. 🎉</Empty> : (
            <ul className="list">{queue.map((b: any) => (
              <li key={b.id} className={b.id === selected ? 'active' : ''} onClick={() => setSelected(b.id)}>
                <div className="row between"><b>{b.course_id}</b>{new Date(b.due_at) < new Date() ? <Badge s="FAILED">overdue</Badge> : <Badge s="IN_REVIEW">{b.stage}</Badge>}</div>
                <div className="small muted">{short(b.id)} · {b.district_id}{user.districtId && b.district_id !== user.districtId ? ' (hand-over)' : ''} · {b.candidate_count} candidates · due {fmt(b.due_at)}</div>
              </li>))}</ul>)}
        </Card>
        {user.role === 'DISTRICT_OFFICER' && (
          <Card title="Going on leave? Hand over your queue">
            <p className="small muted">Your colleague sees your district's batches until the end date and acts on your behalf. Ended or cancelled hand-overs stop working immediately.</p>
            <div className="row wrap">
              <select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a colleague…</option>
                {colleagues.map((o: any) => <option key={o.username} value={o.username}>{o.display_name}</option>)}</select>
              <input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} style={{ width: 70 }} /> days
              <Act label="Hand over" kind="ghost" disabled={!to} run={() => call('POST', `${API.batch}/delegations`, { token, body: { toOfficer: to, endsAt: new Date(Date.now() + days * 86400000).toISOString() } })}
                onResult={(r, e) => setMsg(e ? e.message : `Hand-over #${r.data.id} active until ${fmt(r.data.ends_at)}.`)} />
            </div>
            {msg && <Notice kind="info" onClose={() => setMsg(null)}>{msg}</Notice>}
          </Card>)}
      </aside>
      <main>{selected ? <BatchDetail id={selected} auth={auth} /> : <Card><Empty>Pick a batch from your queue.</Empty></Card>}</main>
    </div>
  );
}

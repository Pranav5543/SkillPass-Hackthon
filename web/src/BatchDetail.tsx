import { useState } from 'react';
import { API, call, get, fmt, short, type Auth } from './api';
import { usePoll } from './hooks';
import { Act, Badge, Card, Empty, Notice } from './ui';

type Role = 'CENTRE' | 'DISTRICT_OFFICER' | 'QUALITY' | 'STATE';
const STAGE_ROLE: Record<string, Role> = { DISTRICT: 'DISTRICT_OFFICER', QUALITY: 'QUALITY', STATE: 'STATE' };

export function BatchDetail({ id, auth, children }: { id: string; auth: Auth; children?: React.ReactNode }) {
  const token = auth.token;
  const role = auth.user.role as Role;
  const { data: b, refresh } = usePoll(() => get(`${API.batch}/batches/${id}`, token), 2500, [id, token]);
  const { data: timeline } = usePoll(() => get(`${API.batch}/batches/${id}/timeline`, token), 3000, [id, token]);
  const { data: issuance } = usePoll(async () => (b?.status === 'APPROVED' && ['CENTRE', 'STATE'].includes(role) ? get(`${API.cert}/batches/${id}/issuance`, token) : null), 2000, [id, b?.status]);
  const { data: officers } = usePoll(async () => (role === 'DISTRICT_OFFICER' ? get(`${API.identity}/directory/officers`, token) : []), 60000, [token]);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad' | 'info'; text: string } | null>(null);
  const [reason, setReason] = useState('');
  const [onBehalfOf, setOnBehalfOf] = useState('');
  const [onlyFailing, setOnlyFailing] = useState(false);
  if (!b) return <Card><Empty>Loading batch…</Empty></Card>;

  const canDecide = b.status === 'IN_REVIEW' && STAGE_ROLE[b.stage] === role;
  const decide = (decision: string) => call('POST', `${API.batch}/batches/${id}/decision`, { token, body: { decision, reason: reason || undefined, onBehalfOf: onBehalfOf || undefined } });
  const report = (r: any, e?: any) => {
    const d = r?.data;
    const text = e ? `Refused (${e.status} ${e.body?.error ?? ''}): ${e.message}`
      : d.status === 'APPROVED' ? `Final approval done: ${d.certificatesRequested} certificates are being generated and sent.`
      : d.approvals ? `Your approval is recorded (${d.approvals} of ${d.needed} needed at ${d.stage}).`
      : d.stage ? `Approved: batch moved to the ${d.stage} stage.` : `Batch is now ${d.status}.`;
    setMsg({ kind: e ? 'bad' : 'ok', text }); refresh();
  };
  const cands = (b.candidates ?? []).filter((c: any) => !onlyFailing || !c.qualifies);
  const qualifying = (b.candidates ?? []).filter((c: any) => c.qualifies).length;

  return (
    <div className="stack">
      <Card title={<>Batch <code>{short(b.id)}</code> · {b.course_id}</>} actions={<><Badge s={b.status} />{b.stage && <Badge s="IN_REVIEW">{b.stage} stage</Badge>}</>}>
        <div className="facts">
          <div><span>Centre</span>{b.centre_id}</div><div><span>District</span>{b.district_id}</div>
          <div><span>Round</span>{b.round}</div><div><span>Candidates</span>{b.candidates?.length ?? 0} ({qualifying} qualify)</div>
          <div><span>Judged by</span>{b.rule ? `rule v${b.rule.version}` : 'not submitted yet'}</div>
          <div><span>Deadline</span>{fmt(b.due_at)}{b.escalated_at && <Badge s="FAILED">escalated</Badge>}</div>
        </div>
        {b.rule && <p className="muted small">Rule v{b.rule.version}: {b.rule.criteria.map((c: any) => c.label).join(' · ')}</p>}
        {issuance && <div className="row"><b>Certificates:</b>{Object.entries(issuance).map(([k, v]) => <Badge key={k} s={k}>{k}: {String(v)}</Badge>)}{Object.keys(issuance).length === 0 && <span className="muted">queued…</span>}</div>}
      </Card>

      {canDecide && (
        <Card title={`Your decision (${b.stage} stage)`}>
          <div className="row wrap">
            <input className="grow" placeholder="Reason (required to reject or send back)" value={reason} onChange={(e) => setReason(e.target.value)} />
            {role === 'DISTRICT_OFFICER' && (
              <select value={onBehalfOf} onChange={(e) => setOnBehalfOf(e.target.value)} title="Use an active hand-over">
                <option value="">Acting as myself</option>
                {(officers ?? []).filter((o: any) => o.district_id === b.district_id && o.username !== auth.user.username).map((o: any) => <option key={o.username} value={o.username}>On behalf of {o.display_name} (needs their active hand-over)</option>)}
              </select>
            )}
          </div>
          <div className="row">
            <Act label="Approve" run={() => decide('APPROVE')} onResult={report} />
            <Act label="Send back" kind="ghost" run={() => decide('SEND_BACK')} onResult={report} />
            <Act label="Reject" kind="danger" run={() => decide('REJECT')} onResult={report} confirm="Reject this batch?" />
            <Act label="⚡ Approve twice at the same instant" kind="ghost" run={async () => {
              const rs = await Promise.allSettled([1, 2].map(() => decide('APPROVE')));
              const say = (d: any) => d.approvals ? `counted (${d.approvals} of ${d.needed})` : d.stage ? `counted, batch moved to ${d.stage}` : d.status;
              return rs.map((r, i) => `Click ${i + 1}: ${r.status === 'fulfilled' ? say(r.value.data) : `refused (${(r.reason as any).body?.error})`}`).join(' · ');
            }} onResult={(r, e) => { setMsg(e ? { kind: 'bad', text: e.message } : { kind: 'info', text: `${r}. Two simultaneous clicks; exactly one counted (row lock + unique vote per person).` }); refresh(); }} />
          </div>
          {msg && <Notice kind={msg.kind} onClose={() => setMsg(null)}>{msg.text}</Notice>}
        </Card>
      )}
      {!canDecide && msg && <Notice kind={msg.kind} onClose={() => setMsg(null)}>{msg.text}</Notice>}
      {children}

      <Card title={`Candidates (${b.candidates?.length ?? 0})`} actions={<label className="small"><input type="checkbox" checked={onlyFailing} onChange={(e) => setOnlyFailing(e.target.checked)} /> only not qualifying</label>}>
        {cands.length === 0 ? <Empty>No candidates.</Empty> : (
          <div className="scroll"><table>
            <thead><tr><th>Ref</th><th>Name</th><th>Attend.</th><th>Marks</th><th>Practical</th><th>Qualifies</th><th>Why</th>{role === 'STATE' && b.stage === 'STATE' && <th />}</tr></thead>
            <tbody>{cands.map((c: any) => (
              <tr key={c.candidate_ref}>
                <td><code>{c.candidate_ref}</code></td><td>{c.name}</td><td>{c.attendance_pct}%</td><td>{c.marks}</td>
                <td>{c.practical_passed === null ? '—' : c.practical_passed ? 'yes' : 'no'}</td>
                <td>{c.qualifies ? <Badge s="VALID">yes</Badge> : <Badge s="REJECTED">no</Badge>}</td>
                <td className="small">{c.override_reason ? <i>override: {c.override_reason}</i> : (c.reasons ?? []).filter((r: any) => !r.passed).map((r: any) => r.label).join(', ') || 'all criteria met'}</td>
                {role === 'STATE' && b.stage === 'STATE' && <td>{!c.qualifies && <Act label="Override" kind="ghost" run={async () => {
                  const why = window.prompt('Recorded reason for qualifying this candidate (min 10 chars):'); if (!why) return null;
                  return call('POST', `${API.batch}/batches/${id}/candidates/${c.candidate_ref}/override`, { token, body: { reason: why } });
                }} onResult={(_r, e) => { if (e) alert(e.message); refresh(); }} />}</td>}
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>

      <div className="grid2">
        <Card title="Decisions">
          {(b.approvals ?? []).length === 0 ? <Empty>No decisions yet.</Empty> : (
            <table><tbody>{b.approvals.map((a: any, i: number) => (
              <tr key={i}><td>{a.stage} r{a.round}</td><td><Badge s={a.decision === 'APPROVE' ? 'VALID' : 'REJECTED'}>{a.decision}</Badge></td>
                <td>{a.acted_by}{a.on_behalf_of !== a.acted_by && <span className="muted"> for {a.on_behalf_of}</span>}</td><td className="small muted">{fmt(a.created_at)}</td></tr>))}
            </tbody></table>)}
        </Card>
        <Card title="Audit timeline (events)">
          <ol className="timeline">{(timeline ?? []).map((e: any) => (
            <li key={e.eventId}><b>{e.type}</b> <span className="muted">v{e.aggregateVersion} · {e.actor} · {fmt(e.occurredAt)}</span>
              {e.payload?.reason && <div className="small">“{e.payload.reason}”</div>}
              {e.type === 'BatchStageAdvanced' && <div className="small">{e.payload.from} → {e.payload.to}</div>}
            </li>))}</ol>
        </Card>
      </div>
    </div>
  );
}

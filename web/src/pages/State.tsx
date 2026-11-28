import { useEffect, useState } from 'react';
import { API, call, get, fmt, short, type Session } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';
import { Officer } from './Officer';

type Tab = 'approvals' | 'rules' | 'certificates' | 'corrections' | 'overdue';

export function State({ session }: { session: Session }) {
  const [tab, setTab] = useState<Tab>('approvals');
  return (
    <div className="stack">
      <nav className="subtabs">{(['approvals', 'rules', 'certificates', 'corrections', 'overdue'] as Tab[]).map((t) =>
        <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{{ approvals: 'Final approvals', rules: 'Course rules', certificates: 'Certificates', corrections: 'Corrections', overdue: 'Stuck / overdue' }[t]}</button>)}</nav>
      {tab === 'approvals' && <Officer session={session} tokenKey="state" role="STATE" title="State office" />}
      {tab === 'rules' && <Rules session={session} />}
      {tab === 'certificates' && <Certificates session={session} />}
      {tab === 'corrections' && <Corrections session={session} />}
      {tab === 'overdue' && <Overdue session={session} />}
    </div>
  );
}

function Rules({ session }: { session: Session }) {
  const { data: courses } = usePoll(() => get(`${API.batch}/courses`), 60000);
  const [course, setCourse] = useState('ELEC-101');
  const { data: versions, refresh } = usePoll(() => get(`${API.batch}/courses/${course}/rules`), 5000, [course]);
  const [att, setAtt] = useState(75), [marks, setMarks] = useState(40), [practical, setPractical] = useState(true), [desc, setDesc] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    const v = versions?.[0]; if (!v) return;
    const num = (id: string) => v.criteria.find((c: any) => c.id === id)?.logic?.['>=']?.[1];
    setAtt(num('attendance') ?? 75); setMarks(num('marks') ?? 40); setPractical(!!v.criteria.find((c: any) => c.id === 'practical'));
  }, [versions?.[0]?.version, course]);
  const criteria = [
    { id: 'attendance', label: `Attendance ≥ ${att}%`, logic: { '>=': [{ var: 'attendancePct' }, att] } },
    { id: 'marks', label: `Marks ≥ ${marks}`, logic: { '>=': [{ var: 'marks' }, marks] } },
    ...(practical ? [{ id: 'practical', label: 'Practical passed', logic: { '==': [{ var: 'practicalPassed' }, true] } }] : []),
  ];
  return (
    <div className="grid2">
      <Card title="Change a course's qualifying rule (no code change)">
        <div className="row"><select value={course} onChange={(e) => setCourse(e.target.value)}>{(courses ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.id} · {c.name}</option>)}</select></div>
        <div className="form">
          <label>Minimum attendance %<input type="number" value={att} min={0} max={100} onChange={(e) => setAtt(Number(e.target.value))} /></label>
          <label>Minimum marks<input type="number" value={marks} min={0} max={100} onChange={(e) => setMarks(Number(e.target.value))} /></label>
          <label className="check"><input type="checkbox" checked={practical} onChange={(e) => setPractical(e.target.checked)} /> Practical must be passed</label>
          <label>What changed<input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. raised pass mark per 2026 guidelines" /></label>
        </div>
        <details><summary className="small">Stored as data (json-logic)</summary><pre className="json">{JSON.stringify(criteria, null, 2)}</pre></details>
        <Act label="Publish new version" run={() => call('POST', `${API.batch}/courses/${course}/rules`, { token: session.tokens.state, body: { criteria, description: desc || undefined } })}
          onResult={(r, e) => { setMsg(e ? `Refused: ${e.message}` : `Published v${r.data.version}. Batches already submitted keep the version they were judged by.`); refresh(); }} />
        {msg && <Notice kind="info" onClose={() => setMsg(null)}>{msg}</Notice>}
      </Card>
      <Card title="Version history">
        {(versions ?? []).map((v: any) => (
          <div key={v.id} className="version">
            <div className="row between"><b>v{v.version}</b><span className="small muted">{v.created_by} · {fmt(v.created_at)}</span></div>
            <div className="small">{v.criteria.map((c: any) => c.label).join(' · ')}</div>
            {v.description && <div className="small muted">“{v.description}”</div>}
          </div>))}
      </Card>
    </div>
  );
}

function Certificates({ session }: { session: Session }) {
  const [q, setQ] = useState('');
  const token = session.tokens.state;
  const { data: certs, refresh } = usePoll(() => get(`${API.cert}/certificates${q ? `?q=${encodeURIComponent(q)}` : ''}`, token), 3000, [q]);
  return (
    <Card title="Issued certificates" actions={<input placeholder="Search number, name or candidate ref" value={q} onChange={(e) => setQ(e.target.value)} />}>
      {!certs?.length ? <Empty>No certificates yet. Approve a batch first.</Empty> : (
        <div className="scroll"><table>
          <thead><tr><th>Number</th><th>Holder</th><th>Course</th><th>Status</th><th>Rule</th><th>Issued</th><th /></tr></thead>
          <tbody>{certs.map((c: any) => (
            <tr key={c.cert_no}>
              <td><a href={`/verify`} onClick={(e) => { e.preventDefault(); window.open(`/v/${c.cert_no}.json`, '_blank'); }}><code>{c.cert_no}</code></a></td>
              <td>{c.name} <span className="muted small">{c.candidate_ref}</span></td><td>{c.course_id}</td>
              <td><Badge s={c.status} />{c.replaced_by && <div className="small">→ <code>{c.replaced_by}</code></div>}{c.replaces && <div className="small muted">replaces {c.replaces}</div>}</td>
              <td>v{c.rule_version}{c.override && <Badge s="SENT_BACK">override</Badge>}</td>
              <td className="small">{fmt(c.issued_at)}</td>
              <td>{c.status === 'VALID' && <Act label="Cancel" kind="danger" run={async () => {
                const reason = window.prompt(`Why is ${c.cert_no} being cancelled?`, 'Fraudulent documents found in audit'); if (!reason) return null;
                return call('POST', `${API.cert}/certificates/${c.cert_no}/revoke`, { token, body: { reason } });
              }} onResult={(_r, e) => { if (e) alert(e.message); refresh(); }} />}</td>
            </tr>))}</tbody>
        </table></div>)}
    </Card>
  );
}

function Corrections({ session }: { session: Session }) {
  const token = session.tokens.state;
  const { data, refresh } = usePoll(() => get(`${API.cert}/corrections`, token), 2500);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <Card title="Name corrections waiting for a decision">
      {msg && <Notice kind="info" onClose={() => setMsg(null)}>{msg}</Notice>}
      {!data?.length ? <Empty>No pending corrections. Candidates request them from the Candidate tab.</Empty> : (
        <table><thead><tr><th>Certificate</th><th>New name</th><th>Reason</th><th>Requested</th><th /></tr></thead>
          <tbody>{data.map((c: any) => (
            <tr key={c.id}><td><code>{c.cert_no}</code></td><td><b>{c.requested_name}</b></td><td>{c.reason}</td><td className="small">{c.requested_by} · {fmt(c.created_at)}</td>
              <td className="row">
                <Act label="Approve" run={() => call('POST', `${API.cert}/corrections/${c.id}/decision`, { token, body: { decision: 'APPROVE' } })} onResult={(r, e) => { setMsg(e ? e.message : `Approved: ${r.data.oldCertNo} is now REPLACED by ${r.data.newCertNo}.`); refresh(); }} />
                <Act label="Reject" kind="ghost" run={() => call('POST', `${API.cert}/corrections/${c.id}/decision`, { token, body: { decision: 'REJECT', reason: 'documents do not match' } })} onResult={() => refresh()} />
              </td></tr>))}</tbody></table>)}
    </Card>
  );
}

function Overdue({ session }: { session: Session }) {
  const { data } = usePoll(() => get(`${API.batch}/stuck`, session.tokens.state), 3000);
  return (
    <Card title="Batches past their deadline">
      <p className="muted small">The SLA escalator checks every few seconds; anything overdue raises a <code>BatchEscalated</code> event (to the district head or state office) without anyone chasing it.</p>
      {!data?.length ? <Empty>Nothing is overdue.</Empty> : (
        <table><thead><tr><th>Batch</th><th>District</th><th>Stage</th><th>Was due</th><th>Escalated</th></tr></thead>
          <tbody>{data.map((b: any) => <tr key={b.id}><td><code>{short(b.id)}</code></td><td>{b.district_id}</td><td>{b.stage}</td><td>{fmt(b.due_at)}</td><td>{b.escalated_at ? <Badge s="FAILED">{fmt(b.escalated_at)}</Badge> : '…'}</td></tr>)}</tbody></table>)}
    </Card>
  );
}

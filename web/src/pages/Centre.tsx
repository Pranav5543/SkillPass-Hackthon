import { useState } from 'react';
import { API, call, get, fmt, short, type Session } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';
import { BatchDetail } from '../BatchDetail';

const NAMES = ['Ravi Kumar', 'Lakshmi Devi', 'Mohammed Irfan', 'Sravani Reddy', 'Arjun Naik', 'Priya Sharma', 'Venkat Rao', 'Anjali Gupta', 'Suresh Babu', 'Fatima Begum'];
function sampleCsv(n: number, withErrors: boolean) {
  const p = `HYD-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const rows = ['candidate_ref,name,phone,attendance_pct,marks,practical_passed'];
  for (let i = 1; i <= n; i++) rows.push(`${p}-${String(i).padStart(3, '0')},${NAMES[i % NAMES.length]},9${String(870000000 + i * 13).slice(0, 9)},${i % 6 === 0 ? 64 : 76 + (i % 22)},${i % 8 === 0 ? 33 : 45 + (i % 50)},${i % 10 === 0 ? 'no' : 'yes'}`);
  if (withErrors) rows.push('bad ref!,R4vi,12345,140,abc,maybe', `${p}-001,Duplicate Person,9876543210,80,60,yes`, `${p}-999,Asha,98765,80,,yes`);
  return rows.join('\n');
}

export function Centre({ session }: { session: Session }) {
  const token = session.tokens.centre;
  const { data: batches, refresh } = usePoll(() => get(`${API.batch}/batches`, token), 3000);
  const { data: courses } = usePoll(() => get(`${API.batch}/courses`), 60000);
  const [selected, setSelected] = useState<string | null>(null);
  const [course, setCourse] = useState('ELEC-101');
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<any>(null);
  const current = batches?.find((b: any) => b.id === selected);
  const editable = current && ['DRAFT', 'SENT_BACK'].includes(current.status);

  return (
    <div className="layout">
      <aside className="stack">
        <Card title="New batch">
          <div className="row">
            <select value={course} onChange={(e) => setCourse(e.target.value)}>{(courses ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.id} · {c.name}</option>)}</select>
            <Act label="Create" run={() => call('POST', `${API.batch}/batches`, { token, body: { courseId: course } })} onResult={(r) => { if (r) { setSelected(r.data.id); setResult(null); setCsv(''); refresh(); } }} />
          </div>
        </Card>
        <Card title="My batches">
          {!batches?.length ? <Empty>No batches yet.</Empty> : (
            <ul className="list">{batches.map((b: any) => (
              <li key={b.id} className={b.id === selected ? 'active' : ''} onClick={() => { setSelected(b.id); setResult(null); }}>
                <div className="row between"><b>{b.course_id}</b><Badge s={b.status} /></div>
                <div className="small muted">{short(b.id)} · {b.candidate_count} candidates · {fmt(b.created_at)}{b.stage ? ` · ${b.stage}` : ''}</div>
              </li>))}</ul>)}
        </Card>
      </aside>
      <main>
        {!selected ? <Card><Empty>Create a batch or pick one on the left.</Empty></Card> : (
          <BatchDetail id={selected} token={token} role="CENTRE" session={session}>
            {editable && (
              <Card title="Upload candidates (spreadsheet as CSV)" actions={<>
                <button className="btn ghost" onClick={() => setCsv(sampleCsv(20, false))}>Sample: 20 rows</button>
                <button className="btn ghost" onClick={() => setCsv(sampleCsv(75, false))}>Sample: 75 rows</button>
                <button className="btn ghost" onClick={() => setCsv(sampleCsv(10, true))}>Sample with bad rows</button>
                <label className="btn ghost">Choose .csv<input hidden type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} /></label>
              </>}>
                <textarea rows={7} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder="candidate_ref,name,phone,attendance_pct,marks,practical_passed" />
                <div className="row">
                  <Act label="Upload & check" disabled={!csv} run={() => call('PUT', `${API.batch}/batches/${selected}/candidates`, { token, csv })}
                    onResult={(r, e) => { setResult(e ? { error: e.body } : r.data); refresh(); }} />
                  <Act label="Submit for approval" kind="ghost" run={() => call('POST', `${API.batch}/batches/${selected}/submit`, { token })}
                    onResult={(r, e) => { setResult(e ? { error: e.body } : { submitted: r.data }); refresh(); }} />
                </div>
                {result?.error?.errors && (
                  <Notice kind="bad"><b>{result.error.errorCount} problems found — nothing was saved.</b> Fix these rows and upload again:
                    <table className="small"><thead><tr><th>Row</th><th>Column</th><th>Value</th><th>Problem</th></tr></thead>
                      <tbody>{result.error.errors.map((e: any, i: number) => <tr key={i}><td>{e.row}</td><td>{e.column ?? ''}</td><td><code>{e.value ?? ''}</code></td><td>{e.message}</td></tr>)}</tbody></table>
                  </Notice>)}
                {result?.error && !result.error.errors && <Notice kind="bad">{result.error.message ?? result.error.error}</Notice>}
                {result?.saved !== undefined && <Notice kind="ok">Saved {result.saved} candidates · {result.qualifying} qualify under rule v{result.previewRuleVersion}. Review below, then submit.</Notice>}
                {result?.submitted && <Notice kind="ok">Submitted: now at {result.submitted.stage} review, judged by rule v{result.submitted.ruleVersion} (pinned).</Notice>}
              </Card>
            )}
          </BatchDetail>
        )}
      </main>
    </div>
  );
}

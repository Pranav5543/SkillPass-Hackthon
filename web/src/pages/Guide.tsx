import { Card } from '../ui';

const STEPS: { who: string; title: string; body: string }[] = [
  { who: 'centre.hyd', title: '1 · Centre uploads a spreadsheet with mistakes', body: 'New batch → “Sample with bad rows” → Upload & check: every problem listed by row, nothing saved. Then a clean sample → Upload → see who qualifies and why → Submit.' },
  { who: 'state.admin', title: '2 · State office raises the pass mark', body: 'State office → Course rules → change “Minimum marks” → Publish. The submitted batch still shows the rule version it was judged by.' },
  { who: 'officer.a + officer.b', title: '3 · Two officers must agree', body: 'Sign in as officer.a in one window and officer.b in another (or a private window). Each approves. “Approve twice at the same instant” proves a double click can never count twice.' },
  { who: 'quality → state.admin', title: '4 · Large batch → quality → final approval', body: 'Batches over 50 candidates go to the quality team, then the State Office gives final approval (and can override a candidate, with a recorded reason).' },
  { who: 'state.admin', title: '5 · Flaky WhatsApp / SMS', body: 'Before the final approval: System → push the WhatsApp failure slider up or switch it off. Messages fall back to SMS.' },
  { who: 'candidate (phone + SMS code)', title: '6 · Candidate signs in with their phone', body: 'Candidate sign-in → mobile number (State office → Certificates shows them) → code from the simulated phone → download PDF, request a name correction; the State Office approves it.' },
  { who: 'anyone, no sign-in', title: '7 · Verify a certificate', body: 'Verify a certificate → type a number. Partners: paste the demo API key and send up to 1,000 numbers at once.' },
  { who: 'state.admin', title: '8 · Cancel a fake certificate', body: 'System → partner portal offline → State office → Certificates → Cancel a number the partner checked. Shows cancelled everywhere; the partner gets a signed webhook when it comes back.' },
  { who: 'terminal', title: '9 · Take services down', body: 'docker compose stop verification-api verification-projector → verification still answers from the edge. Start them again → System → Rebuild now (identical answers).' },
];

export function Guide() {
  return (
    <div className="stack">
      <Card title="Demo walkthrough">
        <p>Each step says which account to use. All demo staff passwords: <code>SkillPass@2026</code>. Only the State Office can manage users and see the System panel; candidates only ever see their own certificates.</p>
      </Card>
      <div className="grid3">{STEPS.map((s) => (
        <div key={s.title} className="card step"><h4>{s.title}</h4><div className="small"><span className="badge info">{s.who}</span></div><p className="small">{s.body}</p></div>))}</div>
    </div>
  );
}

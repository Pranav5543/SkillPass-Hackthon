import { Card } from '../ui';

const STEPS: { tab: string; title: string; body: string }[] = [
  { tab: 'centre', title: '1 · Centre uploads a spreadsheet with mistakes', body: 'Create a batch → “Sample with bad rows” → Upload & check. Every problem is listed by row and nothing is saved. Then load a clean sample, upload, see who qualifies and why, and Submit.' },
  { tab: 'state', title: '2 · State office raises the pass mark', body: 'State office → Course rules → change “Minimum marks” → Publish. The batch you just submitted still shows the rule version it was judged by.' },
  { tab: 'officerA', title: '3 · Two officers approve at the same moment', body: 'Officer A → open the batch → “⚡ Officer A + B approve at the same instant”. The timeline shows the stage advanced exactly once. (The 60-candidate demo batch is already waiting here.)' },
  { tab: 'quality', title: '4 · Large batch → quality team → state office', body: 'Batches over 50 candidates go to the Quality team, then the State office gives final approval (and can override a candidate with a recorded reason).' },
  { tab: 'system', title: '5 · Certificates go out despite flaky WhatsApp/SMS', body: 'Before the final approval, push the WhatsApp failure slider up (or switch it off). Watch notifications fall back to SMS. Candidate tab → see each attempt.' },
  { tab: 'candidate', title: '6 · Candidate downloads and asks for a correction', body: 'Pick a candidate → Download PDF / open the QR link. Request a name fix; State office → Corrections → Approve: the old certificate becomes REPLACED and points to the new one.' },
  { tab: 'verify', title: '7 · Anyone verifies; a partner checks 1,000 at once', body: 'Check a number (edge + API side by side). Partner: “Fill with 1,000 numbers” → Send. Send again quickly to see fair-usage limits.' },
  { tab: 'state', title: '8 · Cancel a fake certificate', body: 'Turn the partner portal offline (System), cancel a certificate the partner checked (State office → Certificates). It shows as cancelled everywhere in seconds; the partner gets a signed webhook when it comes back.' },
  { tab: 'system', title: '9 · Take services down', body: 'In a terminal: docker compose stop verification-api verification-projector. The Verify tab and /verify page still answer from the edge. Start them again; they catch up. Then “Rebuild now” proves the data can be rebuilt from events.' },
];

export function Guide({ go }: { go: (tab: string) => void }) {
  return (
    <div className="stack">
      <Card title="What this is">
        <p>One platform for the Navodaya Skills Mission: centres upload batches, rules decide who qualifies, officers approve, certificates reach phones by WhatsApp or SMS, and anyone can verify them — <b>even when parts of the system are down</b>.</p>
        <p className="small muted">Each tab acts as a different signed-in person. The architecture (services, events, failure handling) is in the README; this UI is a thin layer over the same APIs the tests use.</p>
      </Card>
      <div className="grid3">{STEPS.map((s) => (
        <div key={s.title} className="card step" onClick={() => go(s.tab)}><h4>{s.title}</h4><p className="small">{s.body}</p><span className="link small">Go →</span></div>))}</div>
    </div>
  );
}

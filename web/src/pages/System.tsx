import { useState } from 'react';
import { API, call, get, fmt, type Session } from '../api';
import { usePoll } from '../hooks';
import { Act, Badge, Card, Empty, Notice } from '../ui';

const SERVICES = [
  { name: 'batch-workflow', url: `${API.batch}/health`, docker: 'batch-workflow' },
  { name: 'certificate', url: `${API.cert}/health`, docker: 'certificate' },
  { name: 'verification-api', url: `${API.verify}/health`, docker: 'verification-api' },
  { name: 'notification', url: `${API.notify}/health`, docker: 'notification' },
  { name: 'providers & partner (mocks)', url: `${API.mocks}/health`, docker: 'mocks' },
  { name: 'edge files (CDN stand-in)', url: '/revocations.json', docker: 'edge' },
];

export function useHealth() {
  return usePoll(() => Promise.all(SERVICES.map(async (s) => ({ ...s, up: await fetch(s.url, { cache: 'no-store' }).then((r) => r.ok).catch(() => false) }))), 2000);
}

export function System({ session }: { session: Session }) {
  const internal = { 'x-internal-token': session.internalToken };
  const { data: health } = useHealth();
  const { data: notif } = usePoll(() => get(`${API.notify}/notifications`), 2500);
  const { data: hooks } = usePoll(() => get(`${API.verify}/admin/webhooks`, undefined, internal), 3000);
  const { data: received } = usePoll(() => get(`${API.mocks}/partner/received`), 3000);
  const { data: polled, refresh: refreshChaos } = usePoll(() => get(`${API.mocks}/chaos`), 5000);
  const [local, setLocal] = useState<any>(null);   // optimistic: controls react instantly, server confirms
  const chaos = local ?? polled;
  const [rebuild, setRebuild] = useState<any>(null);
  const setChaos = (body: any) => {
    const base = chaos ?? {};
    setLocal(Object.fromEntries(Object.entries({ ...base, ...body }).map(([k, v]) => [k, { ...(base as any)[k], ...(v as any) }])));
    return call('POST', `${API.mocks}/chaos`, { body }).then((r) => { setLocal(r.data); refreshChaos(); });
  };

  return (
    <div className="stack">
      <div className="grid3">
        <Card title="Services (live)">
          <table><tbody>{(health ?? []).map((s) => <tr key={s.name}><td>{s.name}</td><td><Badge s={s.up ? 'up' : 'down'}>{s.up ? 'up' : 'down'}</Badge></td><td><code className="small">docker compose stop {s.docker}</code></td></tr>)}</tbody></table>
          <p className="small muted">Stop any service with the command shown (in the project folder), watch the rest keep working, then <code>docker compose start &lt;name&gt;</code>. Stopping <code>verification-api verification-projector</code> shows verification answering from the edge.</p>
        </Card>
        <Card title="Break the outside world">
          {chaos && (<div className="form">
            <label>WhatsApp failure rate: <b>{Math.round(chaos.whatsapp.failRate * 100)}%</b>
              <input type="range" min={0} max={1} step={0.1} value={chaos.whatsapp.failRate} onChange={(e) => setChaos({ whatsapp: { failRate: Number(e.target.value) } })} /></label>
            <label className="check"><input type="checkbox" checked={chaos.whatsapp.down} onChange={(e) => setChaos({ whatsapp: { down: e.target.checked } })} /> WhatsApp completely down</label>
            <label>SMS failure rate: <b>{Math.round(chaos.sms.failRate * 100)}%</b>
              <input type="range" min={0} max={1} step={0.1} value={chaos.sms.failRate} onChange={(e) => setChaos({ sms: { failRate: Number(e.target.value) } })} /></label>
            <label className="check"><input type="checkbox" checked={chaos.sms.down} onChange={(e) => setChaos({ sms: { down: e.target.checked } })} /> SMS completely down</label>
            <label className="check"><input type="checkbox" checked={chaos.partner.down} onChange={(e) => setChaos({ partner: { down: e.target.checked } })} /> Partner job portal offline</label>
          </div>)}
        </Card>
        <Card title="Notifications (all certificates)">
          {notif && Object.keys(notif).length ? <div className="row wrap">{Object.entries(notif).map(([k, v]) => <Badge key={k} s={k}>{k.replace(/_/g, ' ')}: {String(v)}</Badge>)}</div> : <Empty>None yet.</Empty>}
          <p className="small muted">Each certificate has exactly one notification: WhatsApp first (3 tries), then SMS. Open the Candidate tab to see one certificate's attempt history.</p>
        </Card>
      </div>
      <div className="grid2">
        <Card title="Partner webhooks we sent (cancel / replace)">
          {!hooks?.length ? <Empty>None yet. A partner checks a certificate (Verify tab), then the State Office cancels it.</Empty> : (
            <table><thead><tr><th>Certificate</th><th>Event</th><th>Status</th><th>Attempts</th><th>Last error</th></tr></thead>
              <tbody>{hooks.slice(0, 15).map((h: any) => <tr key={h.id}><td><code>{h.cert_no}</code></td><td>{h.type}</td><td><Badge s={h.status} /></td><td>{h.attempts}</td><td className="small muted">{h.last_error ?? ''}</td></tr>)}</tbody></table>)}
          <p className="small muted">Partner side — received and signature-verified: <b>{received?.length ?? 0}</b></p>
        </Card>
        <Card title="Rebuild verification data from the event log">
          <p className="small muted">Replays every certificate event into a fresh read model inside one transaction, then compares a fingerprint of all answers.</p>
          <Act label="Rebuild now" run={async () => {
            const before = await get(`${API.verify}/admin/state-hash`, undefined, internal);
            const after = (await call('POST', `${API.verify}/admin/rebuild`, { headers: internal })).data;
            return { before, after };
          }} onResult={(r, e) => setRebuild(e ? { error: e.message } : r)} />
          {rebuild?.after && <Notice kind={rebuild.before.hash === rebuild.after.hash ? 'ok' : 'bad'}>
            Replayed {rebuild.after.eventsReplayed} events in {rebuild.after.ms} ms → {rebuild.after.count} certificates. Fingerprint before <code>{rebuild.before.hash.slice(0, 12)}</code>, after <code>{rebuild.after.hash.slice(0, 12)}</code>: {rebuild.before.hash === rebuild.after.hash ? 'identical ✔' : 'DIFFERENT'}
          </Notice>}
          {rebuild?.error && <Notice kind="bad">{rebuild.error}</Notice>}
          <p className="small muted">Checked {fmt(new Date().toISOString())}</p>
        </Card>
      </div>
    </div>
  );
}

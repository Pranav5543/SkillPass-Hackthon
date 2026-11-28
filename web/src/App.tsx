import { useEffect, useState } from 'react';
import { API, get, type Session } from './api';
import { Centre } from './pages/Centre';
import { Officer } from './pages/Officer';
import { State } from './pages/State';
import { Candidate } from './pages/Candidate';
import { Verify } from './pages/Verify';
import { System, useHealth } from './pages/System';
import { Guide } from './pages/Guide';

const TABS = [
  { id: 'guide', label: 'Start here' },
  { id: 'centre', label: 'Training centre' },
  { id: 'officerA', label: 'Officer A' },
  { id: 'officerB', label: 'Officer B' },
  { id: 'officerC', label: 'Officer C (Warangal)' },
  { id: 'quality', label: 'Quality team' },
  { id: 'state', label: 'State office' },
  { id: 'candidate', label: 'Candidate' },
  { id: 'verify', label: 'Verify & partners' },
  { id: 'system', label: 'System' },
] as const;
type TabId = typeof TABS[number]['id'];

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>(() => (localStorage.getItem('sp-tab') as TabId) || 'guide');
  const { data: health } = useHealth();
  useEffect(() => { try { localStorage.setItem('sp-tab', tab); } catch { /* ignore */ } }, [tab]);
  useEffect(() => {
    let stop = false;
    const load = () => get(`${API.batch}/dev/session`).then((s) => !stop && setSession(s)).catch((e) => { if (!stop) { setErr(e.message); setTimeout(load, 2000); } });
    load();
    return () => { stop = true; };
  }, []);

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><span className="logo">SP</span><div><b>SkillPass</b><div className="small">Navodaya Skills Mission · certificate issuance & verification</div></div></div>
        <div className="health">{(health ?? []).map((s) => <span key={s.name} title={`${s.name}: ${s.up ? 'up' : 'down'}`} className={`dot ${s.up ? 'up' : 'down'}`}>{s.name.split(' ')[0]}</span>)}</div>
      </header>
      <nav className="tabs">{TABS.map((t) => <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>{t.label}</button>)}</nav>
      <div className="content">
        {!session ? <div className="card"><p>{err ? `Waiting for batch-workflow service… (${err})` : 'Connecting…'}</p></div> : (
          <>
            {tab === 'guide' && <Guide go={(t) => setTab(t as TabId)} />}
            {tab === 'centre' && <Centre session={session} />}
            {tab === 'officerA' && <Officer key="a" session={session} tokenKey="officerA" role="DISTRICT_OFFICER" title="Officer A (Hyderabad)" />}
            {tab === 'officerB' && <Officer key="b" session={session} tokenKey="officerB" role="DISTRICT_OFFICER" title="Officer B (Hyderabad)" />}
            {tab === 'officerC' && <Officer key="c" session={session} tokenKey="officerC" role="DISTRICT_OFFICER" title="Officer C (Warangal)" />}
            {tab === 'quality' && <Officer key="q" session={session} tokenKey="quality" role="QUALITY" title="Quality team" />}
            {tab === 'state' && <State session={session} />}
            {tab === 'candidate' && <Candidate />}
            {tab === 'verify' && <Verify session={session} />}
            {tab === 'system' && <System session={session} />}
          </>)}
      </div>
      <footer className="foot small muted">Demo mode: each tab acts as a different signed-in user. Screens refresh every 2–3 s.</footer>
    </div>
  );
}

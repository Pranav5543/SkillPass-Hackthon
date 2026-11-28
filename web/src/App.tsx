import { useEffect, useState } from 'react';
import { loadAuth, saveAuth, ROLE_LABEL, type Auth, type Role } from './api';
import { Login } from './pages/Login';
import { Centre } from './pages/Centre';
import { Officer } from './pages/Officer';
import { State } from './pages/State';
import { Candidate } from './pages/Candidate';
import { Verify } from './pages/Verify';
import { System, useHealth } from './pages/System';
import { Guide } from './pages/Guide';

type TabId = 'work' | 'system' | 'verify' | 'guide' | 'login';
/** What each role may open. The APIs enforce the same rules; hiding tabs is only for convenience. */
const TABS_FOR: Record<Role, { id: TabId; label: string }[]> = {
  CENTRE: [{ id: 'work', label: 'My batches' }],
  DISTRICT_OFFICER: [{ id: 'work', label: 'My review queue' }],
  QUALITY: [{ id: 'work', label: 'Quality review' }],
  STATE: [{ id: 'work', label: 'State office' }, { id: 'system', label: 'System' }],
  CANDIDATE: [{ id: 'work', label: 'My certificates' }],
};

export function App() {
  const [auth, setAuth] = useState<Auth | null>(loadAuth);
  const [tab, setTab] = useState<TabId>(auth ? 'work' : 'login');
  const { data: health } = useHealth();
  useEffect(() => { saveAuth(auth); }, [auth]);
  useEffect(() => {
    const out = () => { setAuth(null); setTab('login'); };
    window.addEventListener('skillpass-logout', out);
    return () => window.removeEventListener('skillpass-logout', out);
  }, []);
  const role = auth?.user.role;
  const tabs = [...(role ? TABS_FOR[role] : [{ id: 'login' as TabId, label: 'Sign in' }]), { id: 'verify' as TabId, label: 'Verify a certificate' }, { id: 'guide' as TabId, label: 'Demo guide' }];

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><span className="logo">SP</span><div><b>SkillPass</b><div className="small">Navodaya Skills Mission · certificate issuance & verification</div></div></div>
        <div className="row wrap">
          <div className="health">{(health ?? []).map((s) => <span key={s.name} title={`${s.name}: ${s.up ? 'up' : 'down'}`} className={`dot ${s.up ? 'up' : 'down'}`}>{s.name.split(' ')[0]}</span>)}</div>
          {auth && (
            <div className="who">
              <span>{auth.user.displayName ?? auth.user.phone}<span className="small"> · {ROLE_LABEL[auth.user.role]}{auth.user.districtId ? ` · ${auth.user.districtId}` : ''}</span></span>
              <button className="btn ghost small" onClick={() => { setAuth(null); setTab('login'); }}>Sign out</button>
            </div>)}
        </div>
      </header>
      <nav className="tabs">{tabs.map((t) => <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>{t.label}</button>)}</nav>
      <div className="content">
        {tab === 'login' && !auth && <Login onLogin={(a) => { setAuth(a); setTab('work'); }} />}
        {tab === 'verify' && <Verify auth={auth} />}
        {tab === 'guide' && <Guide />}
        {auth && tab === 'work' && (
          <>
            {role === 'CENTRE' && <Centre auth={auth} />}
            {role === 'DISTRICT_OFFICER' && <Officer auth={auth} />}
            {role === 'QUALITY' && <Officer auth={auth} />}
            {role === 'STATE' && <State auth={auth} />}
            {role === 'CANDIDATE' && <Candidate auth={auth} />}
          </>)}
        {auth && tab === 'system' && role === 'STATE' && <System auth={auth} />}
      </div>
      <footer className="foot small muted">Signed-in sessions end when you close the browser tab. Screens refresh every 2–3 s.</footer>
    </div>
  );
}

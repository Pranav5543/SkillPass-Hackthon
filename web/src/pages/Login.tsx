import { useState } from 'react';
import { API, call, get, type Auth } from '../api';
import { Card, Notice } from '../ui';

const DEMO_ACCOUNTS = [
  ['centre.hyd', 'Training centre (Hyderabad)'], ['centre.wgl', 'Training centre (Warangal)'],
  ['officer.a', 'District officer A (Hyderabad)'], ['officer.b', 'District officer B (Hyderabad)'], ['officer.c', 'District officer C (Warangal)'],
  ['quality', 'Quality team'], ['state.admin', 'State office (admin)'],
];

export function Login({ onLogin }: { onLogin: (a: Auth) => void }) {
  const [mode, setMode] = useState<'staff' | 'candidate'>('staff');
  return (
    <div className="login-wrap">
      <div className="login">
        <div className="segmented">
          <button className={mode === 'staff' ? 'on' : ''} onClick={() => setMode('staff')}>Staff sign-in</button>
          <button className={mode === 'candidate' ? 'on' : ''} onClick={() => setMode('candidate')}>Candidate sign-in</button>
        </div>
        {mode === 'staff' ? <StaffLogin onLogin={onLogin} /> : <CandidateLogin onLogin={onLogin} />}
        <p className="small muted center">Checking a certificate? No sign-in needed — use <b>Verify a certificate</b> above.</p>
      </div>
      <Card title="Demo accounts (remove before production)">
        <p className="small">All demo staff accounts use the password <code>SkillPass@2026</code>. The State Office can add, disable and unlock users under <b>State office → Users</b>.</p>
        <table className="small"><tbody>{DEMO_ACCOUNTS.map(([u, r]) => <tr key={u}><td><code>{u}</code></td><td>{r}</td></tr>)}</tbody></table>
        <p className="small muted">Candidates sign in with the mobile number their certificate was sent to, plus a 6-digit code sent by SMS. In this demo the SMS goes to a simulated phone, shown under the candidate form.</p>
      </Card>
    </div>
  );
}

function StaffLogin({ onLogin }: { onLogin: (a: Auth) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form className="form" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setErr(null);
      try { const r = await call('POST', `${API.identity}/auth/login`, { body: { username, password } }); onLogin(r.data); }
      catch (e: any) { setErr(e.message); } finally { setBusy(false); }
    }}>
      <label>Username<input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {err && <Notice kind="bad">{err}</Notice>}
      <button className="btn primary" disabled={busy || !username || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p className="small muted">5 wrong passwords lock the account for 15 minutes.</p>
    </form>
  );
}

function CandidateLogin({ onLogin }: { onLogin: (a: Auth) => void }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [inbox, setInbox] = useState<any[] | null>(null);
  const full = phone.replace(/[\s-]/g, '').replace(/^(\+91)?/, '+91');
  const run = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e: any) { setMsg({ kind: 'bad', text: e.message }); } finally { setBusy(false); } };
  return (
    <div className="form">
      <label>Mobile number<input inputMode="tel" placeholder="98xxxxxxxx" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={sent} /></label>
      {!sent ? (
        <button className="btn primary" disabled={busy || phone.length < 10} onClick={() => run(async () => {
          await call('POST', `${API.identity}/auth/candidate/otp`, { body: { phone } });
          setSent(true); setMsg({ kind: 'ok', text: 'If this number has a certificate, a 6-digit code is on its way by SMS. It is valid for 5 minutes.' });
        })}>Send code by SMS</button>
      ) : (
        <>
          <label>6-digit code<input autoFocus inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></label>
          <button className="btn primary" disabled={busy || code.length !== 6} onClick={() => run(async () => {
            const r = await call('POST', `${API.identity}/auth/candidate/verify`, { body: { phone, code } }); onLogin(r.data);
          })}>Sign in</button>
          <button className="link" onClick={() => { setSent(false); setCode(''); setInbox(null); }}>Use a different number</button>
        </>
      )}
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {sent && (
        <div className="phone-sim">
          <div className="row between"><b className="small">📱 Simulated phone {full}</b>
            <button className="link small" onClick={async () => setInbox(await get(`${API.mocks}/phones/${encodeURIComponent(full)}`))}>Check messages</button></div>
          <p className="small muted">Demo only: stands in for the candidate's real handset (the SMS provider is simulated).</p>
          {inbox && (inbox.length === 0 ? <p className="small">No messages yet.</p> :
            [...inbox].reverse().slice(0, 3).map((m, i) => <div key={i} className="sms small">{m.text}</div>))}
        </div>)}
    </div>
  );
}

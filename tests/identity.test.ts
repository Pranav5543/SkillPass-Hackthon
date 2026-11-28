import { describe, it, expect } from 'vitest';
import { URLS, who, call, sleep } from './helpers.ts';
import { q } from './infra.ts';

const login = (username: string, password: string) => call('POST', `${URLS.identity}/auth/login`, { body: { username, password } });
const newUser = async (role = 'DISTRICT_OFFICER', extra: object = { districtId: 'DIST-HYD' }) => {
  const username = `t.${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const r = await call('POST', `${URLS.identity}/users`, { token: who.state(), body: { username, displayName: 'Test User', role, password: 'Correct-Horse-42', ...extra } });
  expect(r.status).toBe(201);
  return { username, id: r.body.id as string };
};

describe('staff sign-in', () => {
  it('right password → a token carrying role and scope; that token works on other services', async () => {
    const r = await login('officer.a', process.env.DEMO_PASSWORD ?? 'SkillPass@2026');
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ username: 'officer.a', role: 'DISTRICT_OFFICER', districtId: 'DIST-HYD' });
    expect(JSON.stringify(r.body)).not.toMatch(/password|hash/i);
    expect((await call('GET', `${URLS.batch}/queue`, { token: r.body.token })).status).toBe(200);
  });
  it('wrong password and unknown user get the same answer (no username probing)', async () => {
    const a = await login('officer.a', 'definitely-wrong-1');
    const b = await login('no.such.user', 'definitely-wrong-1');
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(a.body).toEqual(b.body);
  });
  it('locks the account after 5 wrong passwords; the State Office can unlock it', async () => {
    const u = await newUser();
    for (let i = 0; i < 5; i++) await login(u.username, 'wrong-password-1');
    const locked = await login(u.username, 'Correct-Horse-42');
    expect(locked.status).toBe(423);                 // even the right password is refused while locked
    await call('PATCH', `${URLS.identity}/users/${u.id}`, { token: who.state(), body: { unlock: true } });
    expect((await login(u.username, 'Correct-Horse-42')).status).toBe(200);
  });
  it('a disabled user cannot sign in', async () => {
    const u = await newUser();
    await call('PATCH', `${URLS.identity}/users/${u.id}`, { token: who.state(), body: { active: false } });
    expect((await login(u.username, 'Correct-Horse-42')).status).toBe(401);
  });
  it('only the State Office manages users; weak passwords are refused', async () => {
    expect((await call('GET', `${URLS.identity}/users`, { token: who.officer('officer.a') })).status).toBe(403);
    expect((await call('POST', `${URLS.identity}/users`, { token: who.centre(), body: { username: 'x.y.z', displayName: 'X', role: 'STATE', password: 'Correct-Horse-42' } })).status).toBe(403);
    expect((await call('POST', `${URLS.identity}/users`, { token: who.state(), body: { username: 'weak.pw', displayName: 'X', role: 'QUALITY', password: 'short' } })).status).toBe(400);
  });
  it('passwords are stored only as salted scrypt hashes', async () => {
    const u = await newUser();
    const [row] = await q('identity' as any, 'select password_hash from users where username = $1', [u.username]);
    expect(row.password_hash).toMatch(/^scrypt\$\d+\$/);
    expect(row.password_hash).not.toContain('Correct-Horse-42');
  });
});

describe('candidate sign-in with phone + SMS code', () => {
  it('code by SMS → sign in → sees only certificates sent to that phone; codes are single-use', async () => {
    const [c] = await q('cert', `select phone, cert_no from certificates order by issued_at desc limit 1`);
    const [other] = await q('cert', `select cert_no from certificates where phone <> $1 limit 1`, [c.phone]);
    await sleep(100);
    const sent = await call('POST', `${URLS.identity}/auth/candidate/otp`, { body: { phone: c.phone } });
    if (sent.status === 429) return; // a code was sent to this phone in the last 30 s by another run
    expect(sent.status).toBe(200);
    const inbox = (await call('GET', `${URLS.mocks}/phones/${encodeURIComponent(c.phone)}`)).body;
    const code = inbox.filter((m: any) => m.text.includes('login code')).at(-1).text.match(/(\d{6})/)[1];
    expect((await call('POST', `${URLS.identity}/auth/candidate/verify`, { body: { phone: c.phone, code: code === '000000' ? '111111' : '000000' } })).status).toBe(401);
    const ok = await call('POST', `${URLS.identity}/auth/candidate/verify`, { body: { phone: c.phone, code } });
    expect(ok.status).toBe(200);
    const mine = await call('GET', `${URLS.cert}/my/certificates`, { token: ok.body.token });
    expect(mine.body.certificates.map((x: any) => x.cert_no)).toContain(c.cert_no);
    expect(mine.body.certificates.map((x: any) => x.cert_no)).not.toContain(other.cert_no);
    expect((await call('GET', `${URLS.cert}/certificates/${other.cert_no}`, { token: ok.body.token })).status).toBe(404); // someone else's
    expect((await call('GET', `${URLS.cert}/certificates`, { token: ok.body.token })).status).toBe(403);                  // staff-only list
    expect((await call('POST', `${URLS.identity}/auth/candidate/verify`, { body: { phone: c.phone, code } })).status).toBe(401); // reused
  });
  it('refuses bad phone numbers', async () => {
    expect((await call('POST', `${URLS.identity}/auth/candidate/otp`, { body: { phone: '12345' } })).status).toBe(400);
  });
});

describe('no sign-in → no access (except public verification)', () => {
  it('protected endpoints say 401; verification stays public', async () => {
    for (const url of [`${URLS.batch}/queue`, `${URLS.batch}/batches`, `${URLS.cert}/certificates`, `${URLS.cert}/my/certificates`, `${URLS.notify}/notifications`, `${URLS.verify}/admin/webhooks`, `${URLS.identity}/users`]) {
      expect((await call('GET', url)).status, url).toBe(401);
    }
    expect((await call('GET', `${URLS.batch}/dev/session`)).status).toBe(404); // demo shortcut is off
    expect([200, 404]).toContain((await call('GET', `${URLS.verify}/verify/NSM-26-AAAA-AAAA`)).status);
  });
});

import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { RateLimiterMemory, RateLimiterRes } from 'rate-limiter-flexible';
import { createApp, errorHandler, ah, HttpError, requireAuth, principal, signToken, logger, type Db, type Role } from '@skillpass/shared';
import { hashPassword, verifyPassword, DUMMY_HASH, newOtp, hashOtp, strongEnough } from './passwords.ts';

const MAX_FAILED = 5, LOCK_MINUTES = 15, OTP_TTL_SEC = 300, OTP_MAX_ATTEMPTS = 5, OTP_RESEND_SEC = 30;
const STAFF_ROLES = ['CENTRE', 'DISTRICT_OFFICER', 'QUALITY', 'STATE'] as const;
const normalisePhone = (p: string) => { const d = p.replace(/[\s-]/g, ''); return d.startsWith('+91') ? d : `+91${d.replace(/^0/, '')}`; };
const ipOf = (req: any) => String(req.headers['x-forwarded-for'] ?? req.socket?.remoteAddress ?? '').split(',')[0].trim();

export function buildApp(db: Db, opts: { providersUrl: string }) {
  const app = createApp();
  // brute-force protection per client IP, on top of per-account lockout
  const loginLimiter = new RateLimiterMemory({ points: 20, duration: 60 });
  // per client IP, per 10 minutes (each code also has its own 5-attempt limit and a 30 s resend gap per phone)
  const otpSendLimiter = new RateLimiterMemory({ points: Number(process.env.OTP_SEND_PER_IP ?? 20), duration: 600 });
  const otpVerifyLimiter = new RateLimiterMemory({ points: Number(process.env.OTP_VERIFY_PER_IP ?? 40), duration: 600 });
  const limit = async (l: RateLimiterMemory, key: string) => {
    try { await l.consume(key); } catch (e) { if (e instanceof RateLimiterRes) throw new HttpError(429, 'too_many_attempts', `Too many attempts. Try again in ${Math.ceil(e.msBeforeNext / 1000)} s.`); throw e; }
  };
  const audit = (subject: string, kind: string, ip: string) => db.execute(sql`insert into auth_events (subject, kind, ip) values (${subject}, ${kind}, ${ip})`).catch(() => {});

  const tokenFor = (u: any) => signToken({ sub: u.username, role: u.role as Role, name: u.display_name, centreId: u.centre_id ?? undefined, districtId: u.district_id ?? undefined }, '8h');
  const publicUser = (u: any) => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, centreId: u.centre_id, districtId: u.district_id, active: u.active, lockedUntil: u.locked_until, lastLoginAt: u.last_login_at });

  // ---------------- staff login ----------------
  app.post('/auth/login', ah(async (req, res) => {
    const ip = ipOf(req);
    await limit(loginLimiter, ip);
    const { username, password } = z.object({ username: z.string().trim().toLowerCase().min(1).max(64), password: z.string().min(1).max(200) }).parse(req.body);
    const u: any = (await db.execute(sql`select * from users where username = ${username}`)).rows[0];
    // always run one hash check so response time doesn't reveal whether the username exists
    const ok = await verifyPassword(password, u?.password_hash ?? DUMMY_HASH);
    if (u && u.locked_until && new Date(u.locked_until) > new Date()) {
      await audit(username, 'LOCKED', ip);
      throw new HttpError(423, 'locked', `Account locked after too many wrong passwords. Try again after ${new Date(u.locked_until).toLocaleTimeString('en-IN')}, or ask the State Office to unlock it.`);
    }
    if (!u || !ok || !u.active) {
      if (u) {
        const failed = u.failed_attempts + 1;
        await db.execute(sql`update users set failed_attempts = ${failed},
          locked_until = ${failed >= MAX_FAILED ? sql`now() + make_interval(mins => ${LOCK_MINUTES})` : sql`locked_until`} where id = ${u.id}`);
      }
      await audit(username, 'LOGIN_FAILED', ip);
      throw new HttpError(401, 'invalid_credentials', 'Wrong username or password.');
    }
    await db.execute(sql`update users set failed_attempts = 0, locked_until = null, last_login_at = now() where id = ${u.id}`);
    await audit(username, 'LOGIN_OK', ip);
    res.json({ token: tokenFor(u), user: publicUser(u) });
  }));

  app.get('/auth/me', requireAuth(), (req, res) => res.json(principal(req)));

  // ---------------- candidate login: phone + one-time code by SMS ----------------
  app.post('/auth/candidate/otp', ah(async (req, res) => {
    const ip = ipOf(req);
    await limit(otpSendLimiter, ip);
    const phone = normalisePhone(z.object({ phone: z.string().min(10).max(16) }).parse(req.body).phone);
    if (!/^\+91[6-9]\d{9}$/.test(phone)) throw new HttpError(400, 'invalid_phone', 'Enter a 10-digit Indian mobile number.');
    const recent = (await db.execute(sql`select 1 from otp_codes where phone = ${phone} and created_at > now() - make_interval(secs => ${OTP_RESEND_SEC})`)).rows.length;
    if (recent) throw new HttpError(429, 'too_soon', `A code was just sent. Wait ${OTP_RESEND_SEC} seconds before asking again.`);
    const code = newOtp();
    await db.execute(sql`insert into otp_codes (phone, code_hash, expires_at) values (${phone}, ${hashOtp(phone, code)}, now() + make_interval(secs => ${OTP_TTL_SEC}))`);
    const text = `SkillPass login code: ${code}. Valid for 5 minutes. Do not share it with anyone.`;
    let sent = false;
    for (let i = 0; i < 3 && !sent; i++) {
      sent = await fetch(`${opts.providersUrl}/sms/send`, { method: 'POST', signal: AbortSignal.timeout(3000), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ to: phone, text, idempotencyKey: `otp:${phone}:${code}` }) }).then((r) => r.ok).catch(() => false);
    }
    if (!sent) throw new HttpError(503, 'sms_unavailable', 'Could not send the SMS right now. Please try again in a minute.');
    await audit(phone, 'OTP_SENT', ip);
    // Same answer whether or not this phone has certificates: the endpoint can't be used to discover who is enrolled.
    res.json({ sent: true, expiresInSeconds: OTP_TTL_SEC });
  }));

  app.post('/auth/candidate/verify', ah(async (req, res) => {
    const ip = ipOf(req);
    await limit(otpVerifyLimiter, ip);
    const b = z.object({ phone: z.string().min(10).max(16), code: z.string().regex(/^\d{6}$/, 'The code has 6 digits.') }).parse(req.body);
    const phone = normalisePhone(b.phone);
    const otp: any = (await db.execute(sql`select * from otp_codes where phone = ${phone} and used_at is null and expires_at > now() order by created_at desc limit 1`)).rows[0];
    if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) { await audit(phone, 'OTP_FAILED', ip); throw new HttpError(401, 'code_expired', 'The code has expired or was tried too many times. Ask for a new one.'); }
    if (otp.code_hash !== hashOtp(phone, b.code)) {
      await db.execute(sql`update otp_codes set attempts = attempts + 1 where id = ${otp.id}`);
      await audit(phone, 'OTP_FAILED', ip);
      throw new HttpError(401, 'wrong_code', `Wrong code. ${OTP_MAX_ATTEMPTS - otp.attempts - 1} attempts left.`);
    }
    await db.execute(sql`update otp_codes set used_at = now() where id = ${otp.id}`);
    await audit(phone, 'OTP_OK', ip);
    res.json({ token: signToken({ sub: phone, role: 'CANDIDATE', phone, name: `Candidate ${phone.slice(-4).padStart(10, '•')}` } as any, '1h'), user: { role: 'CANDIDATE', phone } });
  }));

  // ---------------- officer directory (for hand-overs) ----------------
  app.get('/directory/officers', requireAuth('DISTRICT_OFFICER', 'STATE'), ah(async (_req, res) => {
    res.json((await db.execute(sql`select username, display_name, district_id from users where role = 'DISTRICT_OFFICER' and active order by username`)).rows);
  }));

  // ---------------- user management: State Office only ----------------
  app.get('/users', requireAuth('STATE'), ah(async (_req, res) => {
    res.json((await db.execute(sql`select * from users order by role, username`)).rows.map(publicUser));
  }));
  app.post('/users', requireAuth('STATE'), ah(async (req, res) => {
    const b = z.object({
      username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,32}$/, '3–32 chars: a-z 0-9 . _ -'),
      displayName: z.string().trim().min(2).max(100), role: z.enum(STAFF_ROLES),
      centreId: z.string().trim().max(32).optional(), districtId: z.string().trim().max(32).optional(), password: z.string().max(200),
    }).parse(req.body);
    if (!strongEnough(b.password)) throw new HttpError(400, 'weak_password', 'Password needs at least 10 characters, with letters and numbers.');
    if (b.role === 'CENTRE' && (!b.centreId || !b.districtId)) throw new HttpError(400, 'scope_required', 'A centre user needs a centre ID and a district ID.');
    if (b.role === 'DISTRICT_OFFICER' && !b.districtId) throw new HttpError(400, 'scope_required', 'A district officer needs a district ID.');
    const row: any = (await db.execute(sql`insert into users (username, display_name, role, centre_id, district_id, password_hash, created_by)
      values (${b.username}, ${b.displayName}, ${b.role}, ${b.centreId ?? null}, ${b.districtId ?? null}, ${await hashPassword(b.password)}, ${principal(req).sub}) returning *`)).rows[0];
    await audit(b.username, 'USER_CREATED', ipOf(req));
    res.status(201).json(publicUser(row));
  }));
  app.patch('/users/:id', requireAuth('STATE'), ah(async (req, res) => {
    const b = z.object({ active: z.boolean().optional(), unlock: z.boolean().optional(), password: z.string().max(200).optional() }).parse(req.body);
    const u: any = (await db.execute(sql`select * from users where id = ${req.params.id}`)).rows[0];
    if (!u) throw new HttpError(404, 'not_found', 'user not found');
    if (u.username === principal(req).sub && b.active === false) throw new HttpError(400, 'self', 'You cannot disable your own account.');
    if (b.password !== undefined && !strongEnough(b.password)) throw new HttpError(400, 'weak_password', 'Password needs at least 10 characters, with letters and numbers.');
    const row: any = (await db.execute(sql`update users set
        active = ${b.active ?? u.active},
        failed_attempts = ${b.unlock ? 0 : u.failed_attempts},
        locked_until = ${b.unlock ? null : u.locked_until},
        password_hash = ${b.password ? await hashPassword(b.password) : u.password_hash}
      where id = ${u.id} returning *`)).rows[0];
    if (b.active === false) await audit(u.username, 'USER_DISABLED', ipOf(req));
    res.json(publicUser(row));
  }));
  app.get('/auth/events', requireAuth('STATE'), ah(async (_req, res) => {
    res.json((await db.execute(sql`select subject, kind, ip, at from auth_events order by at desc limit 100`)).rows);
  }));

  app.use(errorHandler);
  return app;
}

/** First start only: create the demo staff accounts (passwords from DEMO_PASSWORD). */
export async function seedUsers(db: Db) {
  if ((await db.execute(sql`select count(*)::int n from users`)).rows[0].n > 0 || process.env.SEED_DEMO_USERS === 'false') return;
  const pw = process.env.DEMO_PASSWORD ?? 'SkillPass@2026';
  const hash = await hashPassword(pw);
  const demo = [
    ['centre.hyd', 'Sunrise Skills Centre (Hyderabad)', 'CENTRE', 'CEN-001', 'DIST-HYD'],
    ['centre.wgl', 'Kakatiya Training Centre (Warangal)', 'CENTRE', 'CEN-002', 'DIST-WGL'],
    ['officer.a', 'Officer A (Hyderabad)', 'DISTRICT_OFFICER', null, 'DIST-HYD'],
    ['officer.b', 'Officer B (Hyderabad)', 'DISTRICT_OFFICER', null, 'DIST-HYD'],
    ['officer.c', 'Officer C (Warangal)', 'DISTRICT_OFFICER', null, 'DIST-WGL'],
    ['quality', 'Quality Team', 'QUALITY', null, null],
    ['state.admin', 'State Office', 'STATE', null, null],
  ];
  for (const [username, name, role, centre, district] of demo) {
    await db.execute(sql`insert into users (username, display_name, role, centre_id, district_id, password_hash, created_by)
      values (${username}, ${name}, ${role}, ${centre}, ${district}, ${hash}, 'seed') on conflict (username) do nothing`);
  }
  logger.info({ users: demo.map((d) => d[0]) }, 'demo staff accounts created');
}

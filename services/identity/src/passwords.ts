import { scrypt as scryptCb, randomBytes, timingSafeEqual, randomInt, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

const N = 16384; // scrypt cost: ~50 ms per check — slow for attackers, fine for humans

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, 32, { N, r: 8, p: 1 });
  return `scrypt$${N}$${salt.toString('base64')}$${h.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string) {
  const [alg, n, salt, hash] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const h = await scrypt(pw, Buffer.from(salt, 'base64'), 32, { N: Number(n), r: 8, p: 1 });
  const expected = Buffer.from(hash, 'base64');
  return expected.length === h.length && timingSafeEqual(expected, h);
}

/** A real hash to compare against when the user doesn't exist, so timing doesn't reveal valid usernames. */
export const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

export const newOtp = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const hashOtp = (phone: string, code: string) => createHash('sha256').update(`${phone}:${code}:${process.env.OTP_PEPPER ?? 'dev-otp-pepper'}`).digest('hex');

/** Passwords: at least 10 chars with a letter and a digit. */
export const strongEnough = (pw: string) => pw.length >= 10 && /[A-Za-z]/.test(pw) && /\d/.test(pw);

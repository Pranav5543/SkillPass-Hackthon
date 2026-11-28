import { createHash, createHmac, generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify, timingSafeEqual, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const b64url = (b: Buffer) => b.toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Deterministic JSON (sorted keys) so the same data always produces the same bytes to sign. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as any).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export interface IssuerKeys { privateKey: KeyObject; publicKey: KeyObject; publicJwk: any }

/** Loads the state's Ed25519 signing key, generating one on first run (dev only). */
export function loadIssuerKeys(dir: string): IssuerKeys {
  fs.mkdirSync(dir, { recursive: true });
  const priv = path.join(dir, 'issuer.key.pem');
  if (!fs.existsSync(priv)) {
    const { privateKey } = generateKeyPairSync('ed25519');
    fs.writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const privateKey = createPrivateKey(fs.readFileSync(priv));
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey, publicJwk: { ...publicKey.export({ format: 'jwk' }), kid: 'nsm-2026', alg: 'EdDSA' } };
}

/** Self-verifying QR content: base64url(canonical payload) + "." + base64url(signature). */
export function signCompact(payload: object, key: KeyObject): string {
  const body = Buffer.from(canonical(payload));
  return `${b64url(body)}.${b64url(sign(null, body, key))}`;
}

export function verifyCompact(compact: string, key: KeyObject): any | null {
  const [p, s] = compact.split('.');
  if (!p || !s) return null;
  const body = Buffer.from(p, 'base64url');
  return verify(null, body, key, Buffer.from(s, 'base64url')) ? JSON.parse(body.toString()) : null;
}

/** Short-lived HMAC token (download links). */
export function hmacToken(data: string, secret: string, ttlSec: number) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const mac = createHmac('sha256', secret).update(`${data}.${exp}`).digest('base64url');
  return `${exp}.${mac}`;
}
export function checkHmacToken(data: string, token: string, secret: string) {
  const [exp, mac] = token.split('.');
  if (!exp || !mac || Number(exp) < Date.now() / 1000) return false;
  const expected = createHmac('sha256', secret).update(`${data}.${exp}`).digest('base64url');
  return expected.length === mac.length && timingSafeEqual(Buffer.from(expected), Buffer.from(mac));
}

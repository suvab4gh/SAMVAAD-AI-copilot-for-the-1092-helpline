// Short-lived, HMAC-signed call tokens: the server picks the call id, the client can only use the id it was given.
// shortcut: anyone who can load the page can start a call; add officer login (OIDC, e.g. Keycloak) before real use.

import { createHmac, timingSafeEqual } from 'node:crypto';

const TTL_MS = 2 * 60 * 60 * 1000;
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');

export function signCallToken(callId: string, secret: string, now = Date.now()): string {
  const payload = b64(JSON.stringify({ cid: callId, exp: now + TTL_MS }));
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Returns the call id, or null if the token is forged, malformed or expired. */
export function verifyCallToken(token: string, secret: string, now = Date.now()): string | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = Buffer.from(createHmac('sha256', secret).update(payload).digest('base64url'));
  const given = Buffer.from(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const { cid, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof cid === 'string' && typeof exp === 'number' && exp > now ? cid : null;
  } catch {
    return null;
  }
}

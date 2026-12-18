import { b64url, b64urlText, fromB64url } from "./b64url.ts";

// Small signed tokens (HMAC-SHA256) for the session cookie and the login state. Not JWT on purpose: only Dalang
// reads them, so there is no algorithm field to get wrong.
const enc = new TextEncoder();

async function key(secret: string, purpose: string): Promise<CryptoKey> {
  // One secret, a separate key per purpose: a login-state token never passes as a session.
  return crypto.subtle.importKey("raw", enc.encode(`${purpose}:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function sign(secret: string, purpose: string, payload: Record<string, unknown>): Promise<string> {
  const body = b64url(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret, purpose), enc.encode(body)));
  return `${body}.${b64url(sig)}`;
}

/** The payload when the signature is right and `exp` (seconds) is in the future; otherwise null. */
export async function verify<T extends { exp: number }>(secret: string, purpose: string, token: string, nowSec: number): Promise<T | null> {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await key(secret, purpose), fromB64url(sig), enc.encode(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const payload = JSON.parse(b64urlText(body)) as T;
    return typeof payload.exp === "number" && payload.exp > nowSec ? payload : null;
  } catch {
    return null;
  }
}

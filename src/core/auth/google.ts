import { b64url, b64urlText, fromB64url } from "./b64url.ts";

// Google sign-in (OpenID Connect, authorization code + PKCE), with nothing but fetch and Web Crypto, so it runs
// the same on Workers and Node. The id_token is verified here (signature, issuer, audience, expiry, nonce).
export const GOOGLE = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  jwks: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
};

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function pkceChallenge(verifier: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function authorizeUrl(a: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string }): string {
  const u = new URL(GOOGLE.authorize);
  u.search = new URLSearchParams({
    client_id: a.clientId,
    redirect_uri: a.redirectUri,
    response_type: "code",
    scope: "openid email",
    state: a.state,
    nonce: a.nonce,
    code_challenge: a.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return u.toString();
}

/** Trades the code for an id_token. */
export async function exchangeCode(
  fetchFn: Fetch,
  a: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string },
): Promise<string> {
  const res = await fetchFn(GOOGLE.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: a.code,
      client_id: a.clientId,
      client_secret: a.clientSecret,
      redirect_uri: a.redirectUri,
      code_verifier: a.verifier,
    }).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
  if (!res.ok || !body.id_token) throw new Error(`Google nolak kode login (${body.error ?? res.status})`);
  return body.id_token;
}

interface Jwk {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

/** Google's signing keys, cached for an hour (they rotate rarely and overlap). */
export class GoogleKeys {
  private cache: { at: number; keys: Jwk[] } | null = null;
  private readonly fetchFn: Fetch;
  constructor(fetchFn: Fetch) {
    this.fetchFn = fetchFn;
  }

  async get(kid: string, nowMs: number): Promise<CryptoKey | null> {
    let jwk = this.fresh(nowMs)?.find((k) => k.kid === kid);
    if (!jwk) {
      // Unknown kid: Google may have rotated, fetch once more.
      const res = await this.fetchFn(GOOGLE.jwks);
      if (!res.ok) throw new Error(`Gagal ambil kunci Google (${res.status})`);
      const keys = ((await res.json()) as { keys: Jwk[] }).keys;
      this.cache = { at: nowMs, keys };
      jwk = keys.find((k) => k.kid === kid);
    }
    if (!jwk || jwk.kty !== "RSA") return null;
    return crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "verify",
    ]);
  }

  private fresh(nowMs: number) {
    return this.cache && nowMs - this.cache.at < 3_600_000 ? this.cache.keys : null;
  }
}

export interface GoogleIdentity {
  email: string;
  sub: string;
}

/** Verifies a Google id_token and returns who it is, or throws with a reason. */
export async function verifyIdToken(
  keys: GoogleKeys,
  token: string,
  want: { clientId: string; nonce: string; nowMs: number },
): Promise<GoogleIdentity> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("id_token rusak");
  const header = JSON.parse(b64urlText(h)) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("id_token: algoritma gak didukung");
  const key = await keys.get(header.kid, want.nowMs);
  if (!key) throw new Error("id_token: kunci Google gak dikenal");
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("id_token: tanda tangan salah");
  const c = JSON.parse(b64urlText(p)) as { iss?: string; aud?: string; exp?: number; nonce?: string; email?: string; email_verified?: boolean; sub?: string };
  const now = want.nowMs / 1000;
  if (!c.iss || !GOOGLE.issuers.includes(c.iss)) throw new Error("id_token: penerbit salah");
  if (c.aud !== want.clientId) throw new Error("id_token: bukan buat aplikasi ini");
  if (typeof c.exp !== "number" || c.exp < now - 60) throw new Error("id_token: kedaluwarsa");
  if (c.nonce !== want.nonce) throw new Error("id_token: nonce salah");
  if (!c.email || c.email_verified !== true || !c.sub) throw new Error("id_token: email belum terverifikasi");
  return { email: c.email.toLowerCase(), sub: c.sub };
}

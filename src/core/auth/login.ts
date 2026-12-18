import type { LoginConfig } from "../config.ts";
import { DomainError } from "../errors.ts";
import type { Clock } from "../ports.ts";
import { randomToken } from "./b64url.ts";
import { authorizeUrl, exchangeCode, GoogleKeys, pkceChallenge, verifyIdToken, type Fetch } from "./google.ts";
import { sign, verify } from "./signed.ts";

export const SESSION_COOKIE = "dalang_session";
export const STATE_COOKIE = "dalang_login";
export const SESSION_DAYS = 7;
const STATE_MINUTES = 10;
export const CALLBACK_PATH = "/v1/auth/google/callback";

interface StatePayload {
  state: string;
  nonce: string;
  verifier: string;
  back: string;
  exp: number;
}

export interface Session {
  email: string;
  exp: number;
}

/**
 * People log in with Google; only emails on DALANG_ALLOWED_EMAILS get a session. The session is a signed cookie
 * (no table): removing an email from the list locks that person out on their very next request.
 */
export class LoginService {
  readonly cfg: LoginConfig;
  private readonly clock: Clock;
  private readonly fetchFn: Fetch;
  private readonly keys: GoogleKeys;

  constructor(deps: { cfg: LoginConfig; clock: Clock; fetch: Fetch }) {
    this.cfg = deps.cfg;
    this.clock = deps.clock;
    this.fetchFn = deps.fetch;
    this.keys = new GoogleKeys(deps.fetch);
  }

  get redirectUri() {
    return this.cfg.publicUrl + CALLBACK_PATH;
  }

  private nowSec() {
    return Math.floor(this.clock.now() / 1000);
  }

  /** Where to send the browser, plus the state cookie to set. `back` must be on dalang-web. */
  async start(back: string | undefined): Promise<{ url: string; stateCookie: string }> {
    const target = this.safeBack(back);
    const p: StatePayload = { state: randomToken(), nonce: randomToken(), verifier: randomToken(48), back: target, exp: this.nowSec() + STATE_MINUTES * 60 };
    const url = authorizeUrl({
      clientId: this.cfg.googleClientId,
      redirectUri: this.redirectUri,
      state: p.state,
      nonce: p.nonce,
      challenge: await pkceChallenge(p.verifier),
    });
    return { url, stateCookie: await sign(this.cfg.sessionSecret, "login", { ...p }) };
  }

  /** Google sent the browser back. Returns the session cookie value and where to go next. */
  async callback(q: { code?: string; state?: string; error?: string }, stateCookie: string | undefined): Promise<{ session: string; back: string; email: string }> {
    if (q.error) throw new DomainError("unauthorized", `Login Google dibatalin (${q.error})`);
    const st = stateCookie ? await verify<StatePayload>(this.cfg.sessionSecret, "login", stateCookie, this.nowSec()) : null;
    if (!st || !q.state || q.state !== st.state || !q.code) throw new DomainError("unauthorized", "Sesi login kedaluwarsa atau gak cocok, coba login lagi");
    let email: string;
    try {
      const idToken = await exchangeCode(this.fetchFn, {
        clientId: this.cfg.googleClientId,
        clientSecret: this.cfg.googleClientSecret,
        redirectUri: this.redirectUri,
        code: q.code,
        verifier: st.verifier,
      });
      ({ email } = await verifyIdToken(this.keys, idToken, { clientId: this.cfg.googleClientId, nonce: st.nonce, nowMs: this.clock.now() }));
    } catch (err) {
      throw new DomainError("unauthorized", err instanceof Error ? err.message : "Login Google gagal");
    }
    if (!this.allowed(email)) throw new DomainError("forbidden", `${email} gak diizinkan masuk Dalang`);
    const session = await sign(this.cfg.sessionSecret, "session", { email, exp: this.nowSec() + SESSION_DAYS * 86_400 });
    return { session, back: st.back, email };
  }

  /** The person behind a session cookie, or null. Checks the allowlist every time. */
  async session(cookie: string | undefined): Promise<Session | null> {
    if (!cookie) return null;
    const s = await verify<Session>(this.cfg.sessionSecret, "session", cookie, this.nowSec());
    return s && this.allowed(s.email) ? s : null;
  }

  private allowed(email: string) {
    return this.cfg.allowedEmails.includes(email.toLowerCase());
  }

  /** Only paths on dalang-web: never an open redirect. */
  private safeBack(back: string | undefined): string {
    if (!back) return this.cfg.webOrigin + "/";
    try {
      const u = new URL(back, this.cfg.webOrigin);
      if (u.origin === this.cfg.webOrigin) return u.toString();
    } catch {
      /* fall through */
    }
    return this.cfg.webOrigin + "/";
  }
}

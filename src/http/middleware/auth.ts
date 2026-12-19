import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { SESSION_COOKIE, type LoginService } from "../../core/auth/login.ts";
import { DomainError } from "../../core/errors.ts";

/** `person`: email of who is logged in. Not set for the admin token. */
export type AdminEnv = { Variables: { person?: string } };

/** Bearer token check, constant time. The token is a shared secret between Dalang and its callers. */
export function requireToken(token: string): MiddlewareHandler {
  return requireAdmin(token, null);
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Admin routes: the admin token (scripts, machines) or a logged-in person's session cookie (dalang-web).
 * With the cookie, a request that changes something must come from dalang-web's origin (CSRF guard).
 */
export function requireAdmin(token: string, login: LoginService | null): MiddlewareHandler<AdminEnv> {
  const want = new TextEncoder().encode(token);
  return async (c, next) => {
    const header = c.req.header("authorization");
    if (header !== undefined) {
      const got = new TextEncoder().encode(header.startsWith("Bearer ") ? header.slice(7) : "");
      if (!sameBytes(got, want)) throw new DomainError("unauthorized", "Token salah atau gak ada");
      return next();
    }
    const session = login ? await login.session(getCookie(c, SESSION_COOKIE)) : null;
    if (!session) throw new DomainError("unauthorized", login ? "Belum login" : "Token salah atau gak ada");
    if (!SAFE.has(c.req.method) && c.req.header("origin") !== login!.cfg.webOrigin) {
      throw new DomainError("forbidden", "Origin gak diizinkan");
    }
    c.set("person", session.email);
    await next();
  };
}

/** For what only a person may do. The admin token sits in scripts, so it can't approve what a script wants. */
export function person(c: Context<AdminEnv>): string {
  const email = c.get("person");
  if (!email) throw new DomainError("forbidden", "Cuma bisa lewat login Google, bukan token");
  return email;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i]!;
  return diff === 0;
}

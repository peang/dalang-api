import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { CALLBACK_PATH, SESSION_COOKIE, SESSION_DAYS, STATE_COOKIE, type LoginService } from "../../core/auth/login.ts";
import { DomainError } from "../../core/errors.ts";

const STATE_PATH = "/v1/auth";

/** Google login for people (dalang-web). Machines keep using the admin token. */
export function authRoutes(login: LoginService) {
  const cookieBase = { httpOnly: true, secure: true, sameSite: "Lax" as const };
  const sessionCookie = { ...cookieBase, path: "/", ...(login.cfg.cookieDomain ? { domain: login.cfg.cookieDomain } : {}) };

  return new Hono()
    .get("/google/start", async (c) => {
      const { url, stateCookie } = await login.start(c.req.query("back"));
      setCookie(c, STATE_COOKIE, stateCookie, { ...cookieBase, path: STATE_PATH, maxAge: 600 });
      return c.redirect(url, 302);
    })
    .get(CALLBACK_PATH.replace(STATE_PATH, ""), async (c) => {
      const state = getCookie(c, STATE_COOKIE);
      deleteCookie(c, STATE_COOKIE, { ...cookieBase, path: STATE_PATH });
      try {
        const { session, back } = await login.callback(c.req.query(), state);
        setCookie(c, SESSION_COOKIE, session, { ...sessionCookie, maxAge: SESSION_DAYS * 86_400 });
        return c.redirect(back, 302);
      } catch (err) {
        // Back to dalang-web with a readable reason instead of a JSON page.
        const msg = err instanceof DomainError ? err.message : "Login gagal";
        return c.redirect(`${login.cfg.webOrigin}/login?error=${encodeURIComponent(msg)}`, 302);
      }
    })
    .get("/me", async (c) => {
      const s = await login.session(getCookie(c, SESSION_COOKIE));
      if (!s) throw new DomainError("unauthorized", "Belum login");
      return c.json({ user: { email: s.email }, expiresAt: s.exp * 1000 });
    })
    .post("/logout", async (c) => {
      if (c.req.header("origin") !== login.cfg.webOrigin) throw new DomainError("forbidden", "Origin gak diizinkan");
      deleteCookie(c, SESSION_COOKIE, sessionCookie);
      return c.body(null, 204);
    });
}

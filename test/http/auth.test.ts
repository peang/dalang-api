import { generateKeyPairSync, createHash, sign as rsaSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/core/config.ts";
import { ADMIN, testApp } from "../helpers.ts";

const WEB = "https://dalang.arshaka.id";
const API = "https://dalang-api.arshaka.id";
const ME = "irvan@example.com";
const login = (over: Record<string, string> = {}) => {
  const c = loadConfig({
    DALANG_API_TOKEN: ADMIN,
    GOOGLE_CLIENT_ID: "client-1.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "rahasia",
    DALANG_SESSION_SECRET: "s".repeat(40),
    DALANG_ALLOWED_EMAILS: ` ${ME.toUpperCase()} , lain@example.com`,
    DALANG_WEB_ORIGIN: WEB + "/",
    DALANG_PUBLIC_URL: API,
    ...over,
  });
  const { DALANG_API_TOKEN: _t, ...rest } = c;
  return rest;
};

// A fake Google: real RS256 keys, a JWKS endpoint and a token endpoint that checks PKCE.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
function idToken(claims: Record<string, unknown>, kid = "k1") {
  const h = b64u(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const p = b64u(JSON.stringify(claims));
  return `${h}.${p}.${b64u(rsaSign("sha256", Buffer.from(`${h}.${p}`), privateKey))}`;
}

function fakeGoogle(who: { email: string; verified?: boolean; aud?: string; nonce?: string } = { email: ME }) {
  const seen = { challenge: "", nonce: "", jwksCalls: 0 };
  const fetch = async (url: string, init?: RequestInit) => {
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      seen.jwksCalls++;
      return Response.json({ keys: [jwk] });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body));
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (form.get("code") !== "kode-bagus" || challenge !== seen.challenge || form.get("client_secret") !== "rahasia") {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      if (form.get("redirect_uri") !== `${API}/v1/auth/google/callback`) return Response.json({ error: "redirect_uri_mismatch" }, { status: 400 });
      return Response.json({
        id_token: idToken({
          iss: "https://accounts.google.com",
          aud: who.aud ?? "client-1.apps.googleusercontent.com",
          sub: "123",
          email: who.email,
          email_verified: who.verified ?? true,
          nonce: who.nonce ?? seen.nonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch, seen };
}

const cookieOf = (res: Response, name: string) =>
  res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

async function setup(who?: Parameters<typeof fakeGoogle>[0], over?: Record<string, string>) {
  const g = fakeGoogle(who);
  const t = testApp(login(over), { fetch: g.fetch });
  t.clock.t = Date.now();
  const raw = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
    t.app.request(path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });

  /** Runs the whole Google round trip; returns the callback response. */
  const signIn = async (back = `${WEB}/chat`, code = "kode-bagus") => {
    const start = await raw("GET", `/v1/auth/google/start?back=${encodeURIComponent(back)}`);
    expect(start.status).toBe(302);
    const google = new URL(start.headers.get("location")!);
    g.seen.challenge = google.searchParams.get("code_challenge")!;
    g.seen.nonce = google.searchParams.get("nonce")!;
    const state = cookieOf(start, "dalang_login")!;
    return raw("GET", `/v1/auth/google/callback?code=${code}&state=${google.searchParams.get("state")}`, { cookie: state });
  };
  return { t, g, raw, signIn };
}

describe("login with Google", () => {
  it("sends the browser to Google with PKCE and a state cookie", async () => {
    const { raw } = await setup();
    const res = await raw("GET", "/v1/auth/google/start");
    const u = new URL(res.headers.get("location")!);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: "client-1.apps.googleusercontent.com",
      redirect_uri: `${API}/v1/auth/google/callback`,
      response_type: "code",
      scope: "openid email",
      code_challenge_method: "S256",
    });
    const cookie = res.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/^dalang_login=.+; Max-Age=600; Path=\/v1\/auth; HttpOnly; Secure; SameSite=Lax$/);
  });

  it("logs an allowed person in, and the cookie then opens the admin API", async () => {
    const { raw, signIn } = await setup();
    const res = await signIn();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${WEB}/chat`);
    const session = cookieOf(res, "dalang_session")!;
    expect(res.headers.getSetCookie().find((c) => c.startsWith("dalang_session="))).toMatch(/Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Lax/);

    expect(await (await raw("GET", "/v1/auth/me", { cookie: session })).json()).toMatchObject({ user: { email: ME } });
    expect((await raw("GET", "/v1/agents", { cookie: session })).status).toBe(200);
    const agent = { id: "pepen", name: "Pepen", role: "pm", profile: "pm", provider: "p", model: "m" };
    // Changing something with the cookie needs dalang-web's origin (CSRF guard).
    expect((await raw("POST", "/v1/agents", { cookie: session }, agent)).status).toBe(403);
    expect((await raw("POST", "/v1/agents", { cookie: session, origin: "https://jahat.example" }, agent)).status).toBe(403);
    expect((await raw("POST", "/v1/agents", { cookie: session, origin: WEB }, agent)).status).toBe(201);

    expect((await raw("POST", "/v1/auth/logout", { cookie: session })).status).toBe(403);
    const out = await raw("POST", "/v1/auth/logout", { cookie: session, origin: WEB });
    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie()[0]).toMatch(/^dalang_session=; Max-Age=0; Path=\//);
  });

  it("refuses anyone not on the list, an unverified email, a token for another app, and a wrong nonce", async () => {
    for (const who of [{ email: "orang@lain.com" }, { email: ME, verified: false }, { email: ME, aud: "app-lain" }, { email: ME, nonce: "palsu" }]) {
      const res = await (await setup(who)).signIn();
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toMatch(new RegExp(`^${WEB}/login\\?error=`));
      expect(cookieOf(res, "dalang_session")).toBeUndefined();
    }
    const denied = await (await setup({ email: "orang@lain.com" })).signIn();
    expect(decodeURIComponent(denied.headers.get("location")!)).toContain("orang@lain.com gak diizinkan masuk Dalang");
  });

  it("refuses a callback without the matching state cookie, or with a bad code", async () => {
    const { raw, signIn } = await setup();
    const noCookie = await raw("GET", "/v1/auth/google/callback?code=kode-bagus&state=x");
    expect(decodeURIComponent(noCookie.headers.get("location")!)).toContain("Sesi login kedaluwarsa");
    const bad = await signIn(undefined, "kode-salah");
    expect(decodeURIComponent(bad.headers.get("location")!)).toContain("invalid_grant");
  });

  it("never redirects away from dalang-web", async () => {
    const { signIn } = await setup();
    expect((await signIn("https://jahat.example/ambil")).headers.get("location")).toBe(`${WEB}/`);
    expect((await signIn("/agents")).headers.get("location")).toBe(`${WEB}/agents`);
  });

  it("locks a person out as soon as their email leaves the list", async () => {
    const first = await setup();
    const session = cookieOf(await first.signIn(), "dalang_session")!;
    const later = await setup(undefined, { DALANG_ALLOWED_EMAILS: "lain@example.com" });
    expect((await later.raw("GET", "/v1/agents", { cookie: session })).status).toBe(401);
    // The first character of the signature: the last one carries spare bits, so changing it may change nothing.
    const forged = session.replace(/(?<=\.)[^.]+$/, (sig) => sig.replace(/^./, (c) => (c === "A" ? "B" : "A")));
    expect((await first.raw("GET", "/v1/agents", { cookie: forged })).status).toBe(401);
  });

  it("keeps the admin token working, and lets only dalang-web call cross-site", async () => {
    const { raw } = await setup();
    expect((await raw("GET", "/v1/agents", { authorization: `Bearer ${ADMIN}` })).status).toBe(200);
    expect((await raw("GET", "/v1/agents", { authorization: "Bearer salah" })).status).toBe(401);
    expect((await raw("GET", "/v1/agents")).status).toBe(401);
    const ok = await raw("OPTIONS", "/v1/agents", { origin: WEB, "access-control-request-method": "POST" });
    expect(ok.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(ok.headers.get("access-control-allow-credentials")).toBe("true");
    const other = await raw("OPTIONS", "/v1/agents", { origin: "https://jahat.example", "access-control-request-method": "POST" });
    expect(other.headers.get("access-control-allow-origin")).not.toBe("https://jahat.example");
  });

  it("answers 503 on /v1/auth when login is not set up", async () => {
    const t = testApp();
    expect((await t.app.request("/v1/auth/google/start")).status).toBe(503);
  });
});

describe("login config", () => {
  it("stays up with half the login settings, and says what is missing", async () => {
    const half = loadConfig({ DALANG_API_TOKEN: ADMIN, GOOGLE_CLIENT_ID: "x", DALANG_PUBLIC_URL: API });
    const t = testApp(half);
    const res = await t.app.request("/v1/auth/google/start");
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain("GOOGLE_CLIENT_SECRET, DALANG_SESSION_SECRET, DALANG_ALLOWED_EMAILS, DALANG_WEB_ORIGIN");
    expect((await t.call("GET", "/v1/agents")).status).toBe(200);
    expect(login()).toMatchObject({ DALANG_ALLOWED_EMAILS: [ME, "lain@example.com"], DALANG_WEB_ORIGIN: WEB, DALANG_PUBLIC_URL: API });
    expect(loadConfig({ DALANG_API_TOKEN: ADMIN, GOOGLE_CLIENT_ID: "", DALANG_BRIDGE_PUBLIC_KEY: "" })).toEqual({ DALANG_API_TOKEN: ADMIN });
  });
});

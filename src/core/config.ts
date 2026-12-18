import { z } from "zod";
import { parse } from "./validate.ts";

const LOGIN_KEYS = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "DALANG_SESSION_SECRET",
  "DALANG_ALLOWED_EMAILS",
  "DALANG_WEB_ORIGIN",
  "DALANG_PUBLIC_URL",
] as const;

const origin = z
  .string()
  .url()
  .transform((u) => new URL(u).origin);

/** Settings every platform passes in the same shape (wrangler vars/secrets or .env). */
export const Config = z
  .object({
    /** Admin: org chart and runs. For scripts and machines; people log in with Google. */
    DALANG_API_TOKEN: z.string().min(32, "minimal 32 karakter"),
    /**
     * Raw 32-byte Ed25519 public key (base64) of dalang-bridge. Not a secret: the private half stays on the Mac mini.
     * Unset = bridge routes and the socket answer 503.
     */
    DALANG_BRIDGE_PUBLIC_KEY: z
      .string()
      .regex(/^[A-Za-z0-9+/]{43}=$/, "public key Ed25519 32 byte, base64")
      .optional(),
    // Login (Google). Needs all six; while any is missing, /v1/auth answers 503 naming what is missing and only the
    // admin token works. Never fatal, so a deploy before the secrets are in does not take the API down.
    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    /** Signs session cookies. Rotating it logs everyone out. */
    DALANG_SESSION_SECRET: z.string().min(32, "minimal 32 karakter").optional(),
    /** Comma-separated emails allowed to log in. Removing one logs that person out on their next request. */
    DALANG_ALLOWED_EMAILS: z
      .string()
      .transform((s) => s.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean))
      .pipe(z.array(z.string().email()).min(1, "minimal satu email"))
      .optional(),
    /** Where dalang-web lives, e.g. https://dalang.arshaka.id. The only origin allowed to call with the cookie. */
    DALANG_WEB_ORIGIN: origin.optional(),
    /** This API's public URL, e.g. https://api.dalang.arshaka.id (Google sends the user back here). */
    DALANG_PUBLIC_URL: origin.optional(),
    /** Cookie domain, e.g. .dalang.arshaka.id. Unset = the API host only. */
    DALANG_COOKIE_DOMAIN: z.string().min(1).optional(),
  })
;
export type Config = z.output<typeof Config>;

export interface LoginConfig {
  googleClientId: string;
  googleClientSecret: string;
  sessionSecret: string;
  allowedEmails: string[];
  webOrigin: string;
  publicUrl: string;
  cookieDomain: string | undefined;
}

/** Login settings that are still missing (empty = login is on). */
export const missingLogin = (c: Config): string[] => LOGIN_KEYS.filter((k) => c[k] === undefined);

/** The login settings, or null when login is not fully configured. */
export function loginConfig(c: Config): LoginConfig | null {
  if (!c.GOOGLE_CLIENT_ID || !c.GOOGLE_CLIENT_SECRET || !c.DALANG_SESSION_SECRET || !c.DALANG_ALLOWED_EMAILS || !c.DALANG_WEB_ORIGIN || !c.DALANG_PUBLIC_URL) {
    return null;
  }
  return {
    googleClientId: c.GOOGLE_CLIENT_ID,
    googleClientSecret: c.GOOGLE_CLIENT_SECRET,
    sessionSecret: c.DALANG_SESSION_SECRET,
    allowedEmails: c.DALANG_ALLOWED_EMAILS,
    webOrigin: c.DALANG_WEB_ORIGIN,
    publicUrl: c.DALANG_PUBLIC_URL,
    cookieDomain: c.DALANG_COOKIE_DOMAIN,
  };
}

const blankToUndefined = (env: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === "" ? undefined : v]));

export const loadConfig = (env: Record<string, unknown>): Config => parse(Config, blankToUndefined(env));

import type { MiddlewareHandler } from "hono";
import { DomainError } from "../../core/errors.ts";

/** Bearer token check, constant time. The token is a shared secret between Dalang and its callers. */
export function requireToken(token: string): MiddlewareHandler {
  const want = new TextEncoder().encode(token);
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const got = new TextEncoder().encode(header.startsWith("Bearer ") ? header.slice(7) : "");
    if (!sameBytes(got, want)) throw new DomainError("unauthorized", "Token salah atau gak ada");
    await next();
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i]!;
  return diff === 0;
}

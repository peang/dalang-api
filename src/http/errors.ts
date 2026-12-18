import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { DomainError, type ErrorCode } from "../core/errors.ts";

const STATUS: Record<ErrorCode, ContentfulStatusCode> = { invalid: 400, unauthorized: 401, forbidden: 403, not_found: 404, conflict: 409, disabled: 503 };

/** One error shape for every route: { error: { code, message, details? } }. */
export function onError(err: Error, c: Context) {
  if (err instanceof DomainError) {
    return c.json({ error: { code: err.code, message: err.message, details: err.details } }, STATUS[err.code]);
  }
  if (err instanceof SyntaxError) {
    return c.json({ error: { code: "invalid", message: "Body harus JSON" } }, 400);
  }
  console.error("unhandled", err);
  return c.json({ error: { code: "internal", message: "Ada yang error di server" } }, 500);
}

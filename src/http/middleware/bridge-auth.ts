import type { MiddlewareHandler } from "hono";
import { verifyBridge } from "../../core/auth/bridge-signature.ts";
import { DomainError } from "../../core/errors.ts";
import type { Clock } from "../../core/ports.ts";

/** Only dalang-bridge, proven by its Ed25519 signature (see core/auth/bridge-signature.ts). */
export function requireBridge(publicKey: string, clock: Clock): MiddlewareHandler {
  return async (c, next) => {
    if (!(await verifyBridge(publicKey, c.req.header("authorization"), Math.floor(clock.now() / 1000)))) {
      throw new DomainError("unauthorized", "Tanda tangan bridge salah atau kedaluwarsa");
    }
    await next();
  };
}

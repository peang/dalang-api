import { z } from "zod";
import { parse } from "./validate.ts";

/** Settings every platform passes in the same shape (wrangler vars/secrets or .env). */
export const Config = z.object({
  /** Admin: org chart and runs. */
  DALANG_API_TOKEN: z.string().min(32, "minimal 32 karakter"),
  /**
   * Raw 32-byte Ed25519 public key (base64) of dalang-bridge. Not a secret: the private half stays on the Mac mini.
   * Unset = bridge routes and the socket answer 503.
   */
  DALANG_BRIDGE_PUBLIC_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/, "public key Ed25519 32 byte, base64")
    .optional(),
});
export type Config = z.output<typeof Config>;

export const loadConfig = (env: Record<string, unknown>): Config =>
  parse(Config, { ...env, DALANG_BRIDGE_PUBLIC_KEY: env.DALANG_BRIDGE_PUBLIC_KEY || undefined });

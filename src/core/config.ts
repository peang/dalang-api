import { z } from "zod";
import { parse } from "./validate.ts";

/** Settings every platform passes in the same shape (wrangler vars/secrets or .env). */
export const Config = z.object({
  /** Admin: org chart and runs. */
  DALANG_API_TOKEN: z.string().min(32, "minimal 32 karakter"),
  /** Runners only (claim + report). Unset = runner routes answer 503. Kept separate so a runner can't edit the org chart. */
  DALANG_RUNNER_TOKEN: z.string().min(32, "minimal 32 karakter").optional(),
});
export type Config = z.output<typeof Config>;

export const loadConfig = (env: Record<string, unknown>): Config =>
  parse(Config, { ...env, DALANG_RUNNER_TOKEN: env.DALANG_RUNNER_TOKEN || undefined });

import { z } from "zod";
import { parse } from "./validate.ts";

/** Settings every platform passes in the same shape (wrangler vars/secrets or .env). */
export const Config = z.object({
  DALANG_API_TOKEN: z.string().min(32, "minimal 32 karakter"),
});
export type Config = z.output<typeof Config>;

export const loadConfig = (env: Record<string, unknown>): Config => parse(Config, env);

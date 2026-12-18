import type { z } from "zod";
import { DomainError } from "./errors.ts";

/** Parse with Zod; a bad input becomes DomainError("invalid") listing each field. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const fields = result.error.issues.map((i) => ({ field: i.path.join(".") || "(body)", message: i.message }));
  throw new DomainError("invalid", "Data gak valid", fields);
}

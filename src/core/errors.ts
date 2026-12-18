export type ErrorCode = "invalid" | "not_found" | "conflict" | "unauthorized" | "forbidden" | "disabled";

/** An expected failure the caller can act on. The HTTP layer maps `code` to a status. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details?: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}

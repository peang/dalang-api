import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/core/config.ts";

describe("config", () => {
  it("refuses a short token", () => {
    expect(() => loadConfig({ DALANG_API_TOKEN: "short" })).toThrow(/Data gak valid/);
  });
  it("accepts a long token and ignores other keys", () => {
    expect(loadConfig({ DALANG_API_TOKEN: "a".repeat(32), OTHER: 1 })).toEqual({ DALANG_API_TOKEN: "a".repeat(32) });
  });
});

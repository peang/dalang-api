import { describe, expect, it } from "vitest";
import { importBridgeKey, signBridge, verifyBridge } from "../../src/core/auth/bridge-signature.ts";
import { BRIDGE_PRIVATE_KEY, BRIDGE_PUBLIC_KEY } from "../helpers.ts";

describe("bridge signature", () => {
  it("verifies a fresh signature and refuses stale, foreign or malformed ones", async () => {
    const key = await importBridgeKey(BRIDGE_PRIVATE_KEY);
    const now = 1_766_000_000;
    const header = await signBridge(key, now);
    expect(header).toMatch(/^Bridge 1766000000\./);
    expect(await verifyBridge(BRIDGE_PUBLIC_KEY, header, now + 60)).toBe(true);
    expect(await verifyBridge(BRIDGE_PUBLIC_KEY, header, now + 121)).toBe(false);
    expect(await verifyBridge(BRIDGE_PUBLIC_KEY, header.replace("1766000000", "1766000001"), now)).toBe(false);
    expect(await verifyBridge(BRIDGE_PUBLIC_KEY, "Bearer x", now)).toBe(false);
    expect(await verifyBridge(BRIDGE_PUBLIC_KEY, null, now)).toBe(false);
    expect(await verifyBridge("", header, now)).toBe(false);
  });

  it("refuses a private key that is not 32 bytes", async () => {
    await expect(importBridgeKey(btoa("short"))).rejects.toThrow(/32 byte/);
  });
});

// Golden vector shared with peang/dalang-bridge (Go, internal/auth/auth_test.go). Both sides must produce and accept
// exactly this header for this seed and time; if either changes, the bridge can no longer log in.
describe("bridge signature: cross-language vector", () => {
  const SEED = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
  const PUBLIC = "ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=";
  const HEADER = "Bridge 1766000000.Y9WjKHRIGh5oI4eLyaVW6Zm2hK+NkxKJpgQzLZzjm4DqrO5Y7EInXoV7DKkHfzUIvflG6bdPLLlJuptjMpRPAg==";

  it("signs and verifies the shared vector", async () => {
    expect(await signBridge(await importBridgeKey(SEED), 1_766_000_000)).toBe(HEADER);
    expect(await verifyBridge(PUBLIC, HEADER, 1_766_000_000)).toBe(true);
  });
});

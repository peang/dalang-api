// Frames on the socket between dalang-api's hub and dalang-bridge. JSON text frames, plus the bare text
// "ping"/"pong" keepalive (answered by the hub without waking it on Cloudflare).
import { z } from "zod";

export const BridgeHello = z.object({
  t: z.literal("hello"),
  bridgeId: z.string().trim().min(1).max(80),
  runtimes: z.array(z.string().min(1).max(40)).min(1).max(10),
  concurrency: z.number().int().min(1).max(1000),
  version: z.string().max(40).nullable().default(null),
  startedAt: z.number().int().nonnegative(),
});

export const BridgeStatus = z.object({
  t: z.literal("status"),
  running: z.number().int().min(0).max(1000),
});

/** bridge -> hub */
export const BridgeFrame = z.discriminatedUnion("t", [BridgeHello, BridgeStatus]);
export type BridgeFrame = z.output<typeof BridgeFrame>;

/** hub -> bridge. `work`: there is something to claim, claim now instead of waiting for the next poll. */
export type HubFrame = { t: "work" } | { t: "welcome"; bridgeId: string };

export const KEEPALIVE_PING = "ping";
export const KEEPALIVE_PONG = "pong";

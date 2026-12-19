import { z } from "zod";
import { FolderName } from "./project.ts";

/** Body of POST /v1/bridge/heartbeat. Sent every poll, so it doubles as "I'm alive". */
export const Heartbeat = z.object({
  bridgeId: z.string().trim().min(1).max(80),
  runtimes: z.array(z.string().min(1).max(40)).min(1).max(10),
  running: z.number().int().min(0).max(1000),
  concurrency: z.number().int().min(1).max(1000),
  version: z.string().max(40).nullable().default(null),
  startedAt: z.number().int().nonnegative(),
  /** Names of the folders it offers. Left out = unchanged. */
  folders: z.array(FolderName).max(1000).optional(),
});
export type Heartbeat = z.output<typeof Heartbeat>;

export interface BridgeState extends Heartbeat {
  lastSeenAt: number;
}

/** A bridge that has not reported within this window is shown offline. */
export const BRIDGE_ONLINE_MS = 60_000;

export interface BridgeView extends BridgeState {
  online: boolean;
}

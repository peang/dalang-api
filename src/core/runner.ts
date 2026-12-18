import { z } from "zod";

/** Body of POST /v1/runner/heartbeat. Sent every poll, so it doubles as "I'm alive". */
export const Heartbeat = z.object({
  runnerId: z.string().trim().min(1).max(80),
  runtimes: z.array(z.string().min(1).max(40)).min(1).max(10),
  running: z.number().int().min(0).max(1000),
  concurrency: z.number().int().min(1).max(1000),
  version: z.string().max(40).nullable().default(null),
  startedAt: z.number().int().nonnegative(),
});
export type Heartbeat = z.output<typeof Heartbeat>;

export interface RunnerState extends Heartbeat {
  lastSeenAt: number;
}

/** A runner that has not reported within this window is shown offline. */
export const RUNNER_ONLINE_MS = 60_000;

export interface RunnerView extends RunnerState {
  online: boolean;
}

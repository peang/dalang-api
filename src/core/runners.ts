import type { Clock, RunnerRepository } from "./ports.ts";
import { Heartbeat, RUNNER_ONLINE_MS, type RunnerView } from "./runner.ts";
import { parse } from "./validate.ts";

/** Which runners exist and whether they are alive. */
export class RunnerService {
  private readonly repo: RunnerRepository;
  private readonly clock: Clock;

  constructor(deps: { repo: RunnerRepository; clock: Clock }) {
    this.repo = deps.repo;
    this.clock = deps.clock;
  }

  async heartbeat(runnerId: string, input: unknown): Promise<void> {
    const hb = parse(Heartbeat, { ...(input as object), runnerId });
    await this.repo.save({ ...hb, lastSeenAt: this.clock.now() });
  }

  async list(): Promise<RunnerView[]> {
    const now = this.clock.now();
    return (await this.repo.list()).map((r) => ({ ...r, online: now - r.lastSeenAt <= RUNNER_ONLINE_MS }));
  }
}

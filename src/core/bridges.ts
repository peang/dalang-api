import type { Clock, BridgeRepository } from "./ports.ts";
import { Heartbeat, BRIDGE_ONLINE_MS, type BridgeView } from "./bridge.ts";
import { parse } from "./validate.ts";

/** Which bridges exist and whether they are alive. */
export class BridgeService {
  private readonly repo: BridgeRepository;
  private readonly clock: Clock;

  constructor(deps: { repo: BridgeRepository; clock: Clock }) {
    this.repo = deps.repo;
    this.clock = deps.clock;
  }

  async heartbeat(bridgeId: string, input: unknown): Promise<void> {
    const hb = parse(Heartbeat, { ...(input as object), bridgeId });
    await this.repo.save({ ...hb, lastSeenAt: this.clock.now() });
  }

  async list(): Promise<BridgeView[]> {
    const now = this.clock.now();
    return (await this.repo.list()).map((r) => ({ ...r, online: now - r.lastSeenAt <= BRIDGE_ONLINE_MS }));
  }
}

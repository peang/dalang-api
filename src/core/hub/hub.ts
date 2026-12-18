import type { BridgeService } from "../bridges.ts";
import { BridgeFrame, type HubFrame } from "./protocol.ts";

/** One connected socket, as the platform gives it. The hub never sees a vendor type. */
export interface HubSocket {
  send(frame: string): void;
  close(code: number, reason: string): void;
  /** Small state kept with the socket (Cloudflare keeps it across hibernation). */
  getTag(): { bridgeId?: string; running?: number; concurrency?: number; runtimes?: string[]; version?: string | null; startedAt?: number } | null;
  setTag(tag: NonNullable<ReturnType<HubSocket["getTag"]>>): void;
}

/**
 * The socket side of Dalang: knows which bridges are connected, pushes "work" to them, and keeps their presence
 * in the bridges table. Platform adapters (Durable Object, Node ws) only move frames in and out.
 */
export class HubCore {
  private readonly bridges: BridgeService;

  constructor(deps: { bridges: BridgeService }) {
    this.bridges = deps.bridges;
  }

  async onMessage(socket: HubSocket, others: HubSocket[], text: string): Promise<void> {
    let frame: BridgeFrame;
    try {
      const parsed = BridgeFrame.safeParse(JSON.parse(text));
      if (!parsed.success) return;
      frame = parsed.data;
    } catch {
      return;
    }
    if (frame.t === "hello") {
      // One socket per bridge id: a reconnect replaces the old one.
      for (const o of others) if (o !== socket && o.getTag()?.bridgeId === frame.bridgeId) o.close(4000, "replaced");
      const { t: _t, ...rest } = frame;
      socket.setTag({ ...rest, running: 0 });
      send(socket, { t: "welcome", bridgeId: frame.bridgeId });
    } else {
      const tag = socket.getTag();
      if (!tag?.bridgeId) return; // status before hello
      socket.setTag({ ...tag, running: frame.running });
    }
    await this.saveState(socket);
  }

  /** Tells every connected bridge to claim now. Returns how many were told. */
  notify(sockets: HubSocket[]): number {
    let n = 0;
    for (const s of sockets) {
      if (!s.getTag()?.bridgeId) continue;
      try {
        send(s, { t: "work" });
        n++;
      } catch {
        /* closing */
      }
    }
    return n;
  }

  private async saveState(socket: HubSocket): Promise<void> {
    const tag = socket.getTag();
    if (!tag?.bridgeId) return;
    await this.bridges.heartbeat(tag.bridgeId, {
      runtimes: tag.runtimes,
      running: tag.running ?? 0,
      concurrency: tag.concurrency,
      version: tag.version ?? null,
      startedAt: tag.startedAt,
    });
  }
}

const send = (s: HubSocket, f: HubFrame) => s.send(JSON.stringify(f));

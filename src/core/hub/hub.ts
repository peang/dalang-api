import type { BridgeService } from "../bridges.ts";
import type { RunEnd, RunEvent } from "../event.ts";
import type { Clock, RunEventRepository, RunRepository } from "../ports.ts";
import type { Run } from "../run.ts";
import { BridgeFrame, type HubFrame } from "./protocol.ts";
import { comment, endFrame, eventFrame } from "./stream.ts";

/** One connected socket, as the platform gives it. The hub never sees a vendor type. */
export interface HubSocket {
  send(frame: string): void;
  close(code: number, reason: string): void;
  /** Small state kept with the socket (Cloudflare keeps it across hibernation). */
  getTag(): { bridgeId?: string; running?: number; concurrency?: number; runtimes?: string[]; version?: string | null; startedAt?: number } | null;
  setTag(tag: NonNullable<ReturnType<HubSocket["getTag"]>>): void;
}

export interface HubDeps {
  bridges: BridgeService;
  runs: RunRepository;
  events: RunEventRepository;
  clock: Clock;
  /** How often an idle stream gets a keepalive comment and re-checks whether its run ended. */
  keepaliveMs?: number;
}

const PAGE = 500;
const isOver = (run: Run | null) => !run || !["queued", "running"].includes(run.status);
const toEnd = (run: Run | null): RunEnd =>
  run
    ? { status: run.status, output: run.output, error: run.error, sessionId: run.sessionId }
    : { status: "missing", output: null, error: "Run gak ada", sessionId: null };

/**
 * The socket side of Dalang: knows which bridges are connected, pushes "work" and "stop" to them, keeps their
 * presence in the bridges table, stores the live events they send and fans them out to client streams.
 * Platform adapters (Durable Object, Node ws) only move frames and bytes in and out.
 */
export class HubCore {
  private readonly deps: HubDeps;
  private readonly subs = new Map<string, Set<Subscriber>>();
  // Event frames are handled one at a time, so a run's events are stored and fanned out in the order sent.
  private chain: Promise<void> = Promise.resolve();

  constructor(deps: HubDeps) {
    this.deps = deps;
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
      await this.saveState(socket);
      return;
    }
    const tag = socket.getTag();
    if (!tag?.bridgeId) return; // nothing before hello
    if (frame.t === "status") {
      socket.setTag({ ...tag, running: frame.running });
      await this.saveState(socket);
      return;
    }
    const bridgeId = tag.bridgeId;
    const job = this.chain.then(async () => {
      const stored = await this.deps.events.append(frame.runId, bridgeId, frame.events, this.deps.clock.now());
      if (stored.length) for (const s of this.subs.get(frame.runId) ?? []) s.push(stored);
    });
    this.chain = job.catch(() => {});
    await job;
  }

  /** Tells every connected bridge to claim now. Returns how many were told. */
  notify(sockets: HubSocket[]): number {
    let n = 0;
    for (const s of sockets) if (s.getTag()?.bridgeId && trySend(s, { t: "work" })) n++;
    return n;
  }

  /** Asks the bridge running `runId` to stop it. Returns false when that bridge is not connected. */
  stop(sockets: HubSocket[], runId: string, bridgeId: string): boolean {
    const s = sockets.find((x) => x.getTag()?.bridgeId === bridgeId);
    return s ? trySend(s, { t: "stop", runId }) : false;
  }

  /** The run is over: flush what is stored, send `end` and close its streams. */
  async ended(runId: string): Promise<void> {
    const subs = [...(this.subs.get(runId) ?? [])];
    if (!subs.length) return;
    // Let event frames already received land first.
    await this.chain;
    const run = await this.deps.runs.get(runId);
    await Promise.all(subs.map((s) => this.finish(s, run)));
  }

  /** Number of open client streams. For status and tests. */
  streams(): number {
    let n = 0;
    for (const set of this.subs.values()) n += set.size;
    return n;
  }

  /** Server-sent events for one run: stored events after `after`, live ones as they come, then `end`. */
  stream(runId: string, after: number): ReadableStream<Uint8Array> {
    let sub: Subscriber;
    return new ReadableStream<Uint8Array>({
      start: async (ctrl) => {
        // Subscribe before reading the store, so nothing sent in between is missed (dupes are dropped by seq).
        sub = new Subscriber(ctrl, after, () => this.unsubscribe(runId, sub));
        let set = this.subs.get(runId);
        if (!set) this.subs.set(runId, (set = new Set()));
        set.add(sub);
        try {
          await this.catchUp(sub, runId);
          sub.flush();
          const run = await this.deps.runs.get(runId);
          if (isOver(run)) return void (await this.finish(sub, run));
          sub.every(this.deps.keepaliveMs ?? 15_000, async () => {
            sub.send(comment("ping"));
            const now = await this.deps.runs.get(runId);
            if (isOver(now)) await this.finish(sub, now);
          });
        } catch (err) {
          sub.close();
          console.error("run stream", err);
        }
      },
      cancel: () => sub?.close(),
    });
  }

  private async catchUp(sub: Subscriber, runId: string): Promise<void> {
    for (;;) {
      const page = await this.deps.events.list(runId, sub.last, PAGE);
      sub.write(page);
      if (page.length < PAGE) return;
    }
  }

  private async finish(sub: Subscriber, run: Run | null): Promise<void> {
    if (sub.closed) return;
    sub.flush();
    if (run) await this.catchUp(sub, run.id);
    sub.send(endFrame(toEnd(run)));
    sub.close();
  }

  private unsubscribe(runId: string, sub: Subscriber) {
    const set = this.subs.get(runId);
    set?.delete(sub);
    if (set && !set.size) this.subs.delete(runId);
  }

  private async saveState(socket: HubSocket): Promise<void> {
    const tag = socket.getTag();
    if (!tag?.bridgeId) return;
    await this.deps.bridges.heartbeat(tag.bridgeId, {
      runtimes: tag.runtimes,
      running: tag.running ?? 0,
      concurrency: tag.concurrency,
      version: tag.version ?? null,
      startedAt: tag.startedAt,
    });
  }
}

/** One client stream. Buffers live events until the stored ones are sent, and never sends a seq twice. */
class Subscriber {
  last: number;
  closed = false;
  private replaying = true;
  private pending: RunEvent[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly ctrl: ReadableStreamDefaultController<Uint8Array>;
  private readonly onClose: () => void;

  constructor(ctrl: ReadableStreamDefaultController<Uint8Array>, after: number, onClose: () => void) {
    this.ctrl = ctrl;
    this.last = after;
    this.onClose = onClose;
  }

  push(events: RunEvent[]) {
    if (this.replaying) this.pending.push(...events);
    else this.write(events);
  }

  write(events: RunEvent[]) {
    for (const e of events) {
      if (e.seq <= this.last) continue;
      this.send(eventFrame(e));
      this.last = e.seq;
    }
  }

  flush() {
    if (!this.replaying) return;
    this.replaying = false;
    this.write(this.pending.sort((a, b) => a.seq - b.seq));
    this.pending = [];
  }

  send(bytes: Uint8Array) {
    if (this.closed) return;
    try {
      this.ctrl.enqueue(bytes);
    } catch {
      this.close();
    }
  }

  every(ms: number, fn: () => Promise<void>) {
    this.timer = setInterval(() => void fn().catch(() => {}), ms);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    try {
      this.ctrl.close();
    } catch {
      /* already closed or cancelled */
    }
    this.onClose();
  }
}

const send = (s: HubSocket, f: HubFrame) => s.send(JSON.stringify(f));
const trySend = (s: HubSocket, f: HubFrame) => {
  try {
    send(s, f);
    return true;
  } catch {
    return false; // closing
  }
};

/** The Hub port over a HubCore living in this process (Node, tests). Cloudflare forwards to its Durable Object instead. */
export function localHub(core: HubCore, sockets: () => HubSocket[]) {
  return {
    notify: async () => void core.notify(sockets()),
    stop: async (runId: string, bridgeId: string) => void core.stop(sockets(), runId, bridgeId),
    ended: (runId: string) => core.ended(runId),
    stream: async (runId: string, after: number) => core.stream(runId, after),
  };
}

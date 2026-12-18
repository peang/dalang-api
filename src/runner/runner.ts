import type { AgentRuntime } from "../core/ports.ts";
import type { DalangClient } from "./client.ts";

export interface RunnerOptions {
  client: DalangClient;
  runtimes: AgentRuntime[];
  /** Runs this machine executes at once, across all agents. Per-agent limits are Dalang's job. */
  concurrency: number;
  pollMs: number;
  log?: (msg: string) => void;
  version?: string;
}

/**
 * Pulls tasks from Dalang and runs them. Only ever calls out, so the machine needs no open port or tunnel.
 * `tick()` fills free slots once; `start()` repeats it until stopped.
 */
export class Runner {
  private readonly opts: RunnerOptions;
  private readonly active = new Map<string, Promise<void>>();
  private readonly stopping = new AbortController();
  private readonly log: (msg: string) => void;
  private readonly startedAt = Date.now();

  constructor(opts: RunnerOptions) {
    this.opts = opts;
    this.log = opts.log ?? ((m) => console.log(m));
  }

  get running(): number {
    return this.active.size;
  }

  /** Claims until there is no work or no free slot. Returns how many runs it started. */
  async tick(): Promise<number> {
    let started = 0;
    for (const runtime of this.opts.runtimes) {
      while (this.active.size < this.opts.concurrency && !this.stopping.signal.aborted) {
        const claimed = await this.opts.client.claim(runtime.kind);
        if (!claimed) break;
        const { run, spec } = claimed;
        this.log(`start ${run.id} agent=${spec.agent.id} model=${spec.agent.model}`);
        const job = runtime
          .run(spec, this.stopping.signal)
          .then((outcome) => {
            this.log(`${outcome.ok ? "done" : "failed"} ${run.id}${outcome.error ? `: ${outcome.error.slice(0, 200)}` : ""}`);
            return this.reportWithRetry(run.id, outcome);
          })
          .catch((err) => this.log(`report ${run.id} failed: ${(err as Error).message}`))
          .finally(() => this.active.delete(run.id));
        this.active.set(run.id, job);
        started++;
      }
    }
    return started;
  }

  private async reportWithRetry(runId: string, outcome: Parameters<DalangClient["complete"]>[1]) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.opts.client.complete(runId, outcome);
      } catch (err) {
        if (attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 2_000 * attempt));
      }
    }
  }

  /** Tells Dalang this runner is alive and how busy it is. Shown by GET /v1/runners. */
  heartbeat(): Promise<void> {
    return this.opts.client.heartbeat({
      runtimes: this.opts.runtimes.map((r) => r.kind),
      running: this.active.size,
      concurrency: this.opts.concurrency,
      version: this.opts.version ?? null,
      startedAt: this.startedAt,
    });
  }

  async start(): Promise<void> {
    while (!this.stopping.signal.aborted) {
      try {
        await this.heartbeat();
        await this.tick();
      } catch (err) {
        this.log(`poll failed: ${(err as Error).message}`);
      }
      await new Promise((r) => setTimeout(r, this.opts.pollMs));
    }
  }

  /** Stops claiming, aborts running tasks (they report as stopped) and waits for their reports. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await Promise.allSettled(this.active.values());
  }

  /** Waits for every run in flight. For tests. */
  async idle(): Promise<void> {
    await Promise.allSettled(this.active.values());
  }
}

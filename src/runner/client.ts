import type { Run, RunOutcome, RunSpec } from "../core/run.ts";

/** HTTP client for Dalang's runner routes. `fetchFn` is injectable so tests can hit the app in-process. */
export class DalangClient {
  private readonly base: string;
  private readonly token: string;
  private readonly runnerId: string;
  private readonly fetchFn: typeof fetch;

  constructor(opts: { baseUrl: string; token: string; runnerId: string; fetchFn?: typeof fetch }) {
    this.base = opts.baseUrl.replace(/\/$/, "");
    this.token = opts.token;
    this.runnerId = opts.runnerId;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private async post(path: string, body: unknown): Promise<Response> {
    const res = await this.fetchFn(`${this.base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", "x-runner-id": this.runnerId },
      body: JSON.stringify(body),
    });
    if (!res.ok && res.status !== 204) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
    return res;
  }

  async claim(runtime: string): Promise<{ run: Run; spec: RunSpec } | null> {
    const res = await this.post("/v1/runner/claim", { runtime, runnerId: this.runnerId });
    return res.status === 204 ? null : ((await res.json()) as { run: Run; spec: RunSpec });
  }

  async heartbeat(state: { runtimes: string[]; running: number; concurrency: number; version: string | null; startedAt: number }): Promise<void> {
    await this.post("/v1/runner/heartbeat", state);
  }

  async complete(runId: string, outcome: RunOutcome): Promise<void> {
    await this.post(`/v1/runner/runs/${encodeURIComponent(runId)}/complete`, outcome);
  }
}

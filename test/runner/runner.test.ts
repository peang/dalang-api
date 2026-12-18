import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HermesRuntime } from "../../src/adapters/hermes/runtime.ts";
import { DalangClient } from "../../src/runner/client.ts";
import { Runner } from "../../src/runner/runner.ts";
import { RUNNER, json, testApp } from "../helpers.ts";

const bin = join(import.meta.dirname, "../fixtures/fake-hermes.mjs");

describe("Runner end to end (in-process API + fake hermes)", () => {
  it("claims, runs on Hermes, reports, and never runs more than allowed", async () => {
    const t = testApp();
    await t.call("POST", "/v1/agents", { id: "seno", name: "Seno", role: "frontend-senior", profile: "seno", provider: "anthropic", model: "m", maxParallel: 1 });
    for (let i = 0; i < 3; i++) await t.call("POST", "/v1/runs", { agentId: "seno", prompt: `tugas ${i}` });

    const client = new DalangClient({
      baseUrl: "http://dalang.test",
      token: RUNNER,
      runnerId: "mac-mini",
      fetchFn: async (input, init) => t.app.request(String(input).replace("http://dalang.test", ""), init),
    });
    const logs: string[] = [];
    const runner = new Runner({ client, runtimes: [new HermesRuntime({ bin })], concurrency: 4, pollMs: 10, log: (m) => logs.push(m) });

    // maxParallel 1: each tick starts at most one run of seno.
    for (let i = 0; i < 3; i++) {
      expect(await runner.tick()).toBe(1);
      expect(runner.running).toBe(1);
      await runner.idle();
    }
    expect(await runner.tick()).toBe(0);

    const runs = (await json(await t.call("GET", "/v1/runs"))).runs;
    expect(runs.map((r: { status: string }) => r.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    expect(runs[0]).toMatchObject({ sessionId: "sess-1", costUsd: 0.0042, runnerId: "mac-mini" });
    expect(logs.filter((l) => l.startsWith("done"))).toHaveLength(3);

    await runner.heartbeat();
    const [r] = (await json(await t.call("GET", "/v1/runners"))).runners;
    expect(r).toMatchObject({ runnerId: "mac-mini", runtimes: ["hermes"], running: 0, concurrency: 4, online: true });
  });
});

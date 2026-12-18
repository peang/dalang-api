import { describe, expect, it } from "vitest";
import { bridgeAuth, json, testApp } from "../helpers.ts";

const agent = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id, role: "backend-engineer", sop: "Tulis tes dulu.", profile: id, provider: "anthropic", model: "claude-sonnet-5-5", ...over,
});

async function setup() {
  const t = testApp();
  await t.call("POST", "/v1/agents", agent("bekti", { maxParallel: 2 }));
  await t.call("POST", "/v1/agents", agent("seno"));
  return t;
}

const enqueue = async (t: Awaited<ReturnType<typeof setup>>, agentId: string, prompt = "kerjain") => {
  t.clock.t += 1;
  return (await json(await t.call("POST", "/v1/runs", { agentId, prompt }))).run;
};
const claim = async (t: Awaited<ReturnType<typeof setup>>, bridgeId = "mac-mini") => {
  const res = await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId }, bridgeId);
  return res.status === 204 ? null : json(res);
};

describe("runs", () => {
  it("queues a run for a known agent only", async () => {
    const t = await setup();
    const run = await enqueue(t, "bekti");
    expect(run).toMatchObject({ id: "run-1", agentId: "bekti", status: "queued", timeoutMs: 30 * 60_000 });
    expect((await t.call("POST", "/v1/runs", { agentId: "nobody", prompt: "x" })).status).toBe(400);
  });

  it("hands the bridge a spec built from the agent at claim time", async () => {
    const t = await setup();
    await enqueue(t, "bekti");
    await t.call("PATCH", "/v1/agents/bekti", { model: "claude-opus-5-5", sop: "SOP baru" });
    const { run, spec } = await claim(t);
    expect(run).toMatchObject({ status: "running", bridgeId: "mac-mini", model: "claude-opus-5-5" });
    expect(spec).toMatchObject({ runtime: "hermes", prompt: "kerjain", agent: { id: "bekti", model: "claude-opus-5-5", profile: "bekti" } });
    expect(spec.systemPrompt).toBe("Kamu bekti, role: backend-engineer.\n\n## SOP\nSOP baru");
  });

  it("respects max parallel per agent and FIFO order across agents", async () => {
    const t = await setup();
    for (const id of ["bekti", "bekti", "bekti", "seno", "seno"]) await enqueue(t, id);
    const ids = [];
    for (let i = 0; i < 6; i++) {
      const c = await claim(t);
      if (!c) break;
      ids.push(`${c.run.agentId}:${c.run.id}`);
    }
    // bekti max 2, seno max 1: run-3 and run-5 wait.
    expect(ids).toEqual(["bekti:run-1", "bekti:run-2", "seno:run-4"]);
  });

  it("frees the slot when a run completes, and records the outcome", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    await enqueue(t, "seno");
    const first = await claim(t);
    expect(await claim(t)).toBeNull();
    const done = await t.asBridge("POST", `/v1/bridge/runs/${first.run.id}/complete`, {
      ok: true, output: "beres", sessionId: "s1", tokens: { input_tokens: 10 }, costUsd: 0.01,
    });
    expect((await json(done)).run).toMatchObject({ status: "succeeded", output: "beres", tokens: { input_tokens: 10 }, costUsd: 0.01 });
    expect((await claim(t)).run.id).toBe("run-2");
  });

  it("only the claiming bridge can complete, and only once", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    const { run } = await claim(t);
    expect((await t.asBridge("POST", `/v1/bridge/runs/${run.id}/complete`, { ok: true }, "other")).status).toBe(409);
    expect((await t.asBridge("POST", `/v1/bridge/runs/${run.id}/complete`, { ok: false, error: "x" })).status).toBe(200);
    expect((await t.asBridge("POST", `/v1/bridge/runs/${run.id}/complete`, { ok: true })).status).toBe(409);
    expect((await json(await t.call("GET", `/v1/runs/${run.id}`))).run.status).toBe("failed");
  });

  it("skips paused agents and other runtimes", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    await t.call("PATCH", "/v1/agents/seno", { status: "paused" });
    expect(await claim(t)).toBeNull();
    const res = await t.asBridge("POST", "/v1/bridge/claim", { runtime: "openclaw", bridgeId: "x" });
    expect(res.status).toBe(400);
  });

  it("fails a run whose bridge went silent past its deadline, then frees the slot", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    await enqueue(t, "seno");
    const { run } = await claim(t);
    t.clock.t = run.expiresAt + 1;
    const next = await claim(t);
    expect(next.run.id).toBe("run-2");
    expect((await json(await t.call("GET", `/v1/runs/${run.id}`))).run).toMatchObject({ status: "failed", error: expect.stringMatching(/Bridge/) });
  });

  it("cancels only queued runs", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    await enqueue(t, "seno");
    await claim(t);
    expect((await t.call("POST", "/v1/runs/run-1/cancel")).status).toBe(409);
    expect((await json(await t.call("POST", "/v1/runs/run-2/cancel"))).run.status).toBe("cancelled");
  });

  it("lists with filters, newest first", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    await enqueue(t, "bekti");
    await claim(t);
    expect((await json(await t.call("GET", "/v1/runs"))).runs.map((r: { id: string }) => r.id)).toEqual(["run-2", "run-1"]);
    expect((await json(await t.call("GET", "/v1/runs?status=queued"))).runs.map((r: { id: string }) => r.id)).toEqual(["run-2"]);
    expect((await json(await t.call("GET", "/v1/runs?agentId=seno"))).runs).toHaveLength(1);
    expect((await t.call("GET", "/v1/runs?limit=0")).status).toBe(400);
  });

  it("keeps agents with history from being deleted", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    expect((await t.call("DELETE", "/v1/agents/seno")).status).toBe(409);
  });

  it("shows bridges online until their heartbeat is a minute old", async () => {
    const t = await setup();
    const hb = { runtimes: ["hermes"], running: 1, concurrency: 4, startedAt: 500 };
    expect((await t.asBridge("POST", "/v1/bridge/heartbeat", hb)).status).toBe(204);
    expect((await t.asBridge("POST", "/v1/bridge/heartbeat", hb, "laptop")).status).toBe(204);
    t.clock.t += 61_000;
    expect((await t.asBridge("POST", "/v1/bridge/heartbeat", { ...hb, running: 2 })).status).toBe(204);
    const { bridges } = await json(await t.call("GET", "/v1/bridges"));
    expect(bridges.map((r: { bridgeId: string; online: boolean; running: number }) => [r.bridgeId, r.online, r.running])).toEqual([
      ["laptop", false, 1],
      ["mac-mini", true, 2],
    ]);
    expect((await t.asBridge("POST", "/v1/bridge/heartbeat", { runtimes: [] })).status).toBe(400);
  });

  it("keeps bridge signature and admin token apart, and disables bridge routes without a key", async () => {
    const t = await setup();
    expect((await t.call("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "x" })).status).toBe(401);
    expect((await t.asBridge("GET", "/v1/agents")).status).toBe(401);
    // A signature older than the allowed clock skew is refused.
    const old = await bridgeAuth(t.clock.now() - 10 * 60_000);
    expect((await t.call("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "x" }, { authorization: old })).status).toBe(401);
    const off = testApp({ DALANG_BRIDGE_PUBLIC_KEY: undefined });
    expect((await off.asBridge("POST", "/v1/bridge/claim", {})).status).toBe(503);
  });

  it("wakes the bridges when a run is queued and when one finishes", async () => {
    const t = await setup();
    await enqueue(t, "seno");
    expect(t.notified()).toBe(1);
    const { run } = await claim(t);
    await t.asBridge("POST", `/v1/bridge/runs/${run.id}/complete`, { ok: true, output: "x" });
    expect(t.notified()).toBe(2);
  });
});

// The run queue's SQL (claim with RETURNING, slot check, expiry) must behave the same on every SQL engine.
import { describe, expect, it } from "vitest";
import type { SqlDb } from "../../src/adapters/sql/db.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { SqlRunRepository } from "../../src/adapters/sql/runs.ts";
import type { Run } from "../../src/core/run.ts";
import { sampleAgent } from "./agent-repository.ts";

const queued = (id: string, agentId: string, createdAt: number): Run => ({
  id, agentId, prompt: "p", status: "queued", timeoutMs: 1_000, bridgeId: null, model: null, output: null, error: null,
  sessionId: null, tokens: null, costUsd: null, createdAt, startedAt: null, expiresAt: null, finishedAt: null,
});

export function runRepositoryContract(name: string, makeDb: () => Promise<SqlDb>) {
  describe(`RunRepository contract: ${name}`, () => {
    async function setup() {
      const db = await makeDb();
      const agents = new SqlAgentRepository(db);
      await agents.insert(sampleAgent({ id: "a", name: "A", maxParallel: 1, model: "m-a" }));
      await agents.insert(sampleAgent({ id: "b", name: "B", maxParallel: 2, model: "m-b" }));
      const runs = new SqlRunRepository(db);
      return { runs, agents };
    }
    const claim = (runs: SqlRunRepository, now = 10) => runs.claimNext({ runtime: "hermes", bridgeId: "r1", now, graceMs: 100 });

    it("claims oldest first within slots, snapshotting the model", async () => {
      const { runs } = await setup();
      await runs.insert(queued("1", "a", 1));
      await runs.insert(queued("2", "a", 2));
      await runs.insert(queued("3", "b", 3));
      const first = await claim(runs);
      expect(first).toMatchObject({ id: "1", status: "running", bridgeId: "r1", model: "m-a", startedAt: 10, expiresAt: 10 + 1_000 + 100 });
      expect((await claim(runs))?.id).toBe("3");
      expect(await claim(runs)).toBeNull();
    });

    it("finishes once, only for the claiming bridge, and stores tokens", async () => {
      const { runs } = await setup();
      await runs.insert(queued("1", "a", 1));
      await claim(runs);
      const outcome = { ok: true, output: "x", error: null, sessionId: "s", tokens: { input_tokens: 5 }, costUsd: 0.5 };
      expect(await runs.finish({ id: "1", bridgeId: "r2", outcome, now: 20 })).toBe(false);
      expect(await runs.finish({ id: "1", bridgeId: "r1", outcome, now: 20 })).toBe(true);
      expect(await runs.finish({ id: "1", bridgeId: "r1", outcome, now: 21 })).toBe(false);
      expect(await runs.get("1")).toMatchObject({ status: "succeeded", tokens: { input_tokens: 5 }, costUsd: 0.5, finishedAt: 20 });
    });

    it("expires a silent run and reuses its slot", async () => {
      const { runs } = await setup();
      await runs.insert(queued("1", "a", 1));
      await runs.insert(queued("2", "a", 2));
      await claim(runs, 10);
      expect((await claim(runs, 10 + 1_100 + 1))?.id).toBe("2");
      expect((await runs.get("1"))?.status).toBe("failed");
    });

    it("skips paused agents and cancels only queued runs", async () => {
      const { runs, agents } = await setup();
      await runs.insert(queued("1", "a", 1));
      await agents.update({ ...sampleAgent({ id: "a", name: "A" }), status: "paused" });
      expect(await claim(runs)).toBeNull();
      expect(await runs.cancelQueued("1", 5)).toBe(true);
      expect(await runs.cancelQueued("1", 6)).toBe(false);
    });

    it("refuses to delete an agent with runs", async () => {
      const { runs, agents } = await setup();
      await runs.insert(queued("1", "a", 1));
      await expect(agents.remove("a")).rejects.toMatchObject({ code: "conflict" });
    });
  });
}

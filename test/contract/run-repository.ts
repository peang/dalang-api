// The run queue's SQL (claim with RETURNING, slot check, expiry) must behave the same on every SQL engine.
import { describe, expect, it } from "vitest";
import type { SqlDb } from "../../src/adapters/sql/db.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { SqlConversationRepository } from "../../src/adapters/sql/conversations.ts";
import { SqlRunEventRepository } from "../../src/adapters/sql/run-events.ts";
import { SqlRunRepository } from "../../src/adapters/sql/runs.ts";
import { SqlProjectRepository } from "../../src/adapters/sql/projects.ts";
import { SqlTaskRepository } from "../../src/adapters/sql/tasks.ts";
import type { Run } from "../../src/core/run.ts";
import { sampleAgent } from "./agent-repository.ts";

const queued = (id: string, agentId: string, createdAt: number, conversationId: string | null = null): Run => ({
  id, agentId, prompt: "p", status: "queued", timeoutMs: 1_000, bridgeId: null, model: null, output: null, error: null,
  sessionId: null, tokens: null, costUsd: null, createdAt, startedAt: null, expiresAt: null, finishedAt: null,
  conversationId, stopRequestedAt: null, taskId: null,
});

export function runRepositoryContract(name: string, makeDb: () => Promise<SqlDb>) {
  describe(`RunRepository contract: ${name}`, () => {
    async function setup() {
      const db = await makeDb();
      const agents = new SqlAgentRepository(db);
      await agents.insert(sampleAgent({ id: "a", name: "A", maxParallel: 1, model: "m-a" }));
      await agents.insert(sampleAgent({ id: "b", name: "B", maxParallel: 2, model: "m-b" }));
      const runs = new SqlRunRepository(db);
      const conversations = new SqlConversationRepository(db);
      const events = new SqlRunEventRepository(db);
      return { runs, agents, conversations, events };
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

    it("allows one active message per conversation and finds it by conversation", async () => {
      const { runs, conversations } = await setup();
      await conversations.insert({ id: "c", agentId: "a", title: "t", sessionId: null, createdAt: 1, updatedAt: 1 });
      await runs.insert(queued("1", "a", 1, "c"));
      expect(await runs.conversationBusy("c")).toBe(true);
      await expect(runs.insert(queued("2", "a", 2, "c"))).rejects.toMatchObject({ code: "conflict" });
      await claim(runs);
      await runs.finish({ id: "1", bridgeId: "r1", outcome: { ok: true, output: "", error: null, sessionId: "s1", tokens: {}, costUsd: null }, now: 20 });
      expect(await runs.conversationBusy("c")).toBe(false);
      await runs.insert(queued("2", "a", 2, "c"));
      expect((await runs.list({ conversationId: "c", limit: 10 })).map((r) => r.id)).toEqual(["2", "1"]);
      expect(await runs.get("1")).toMatchObject({ conversationId: "c" });
      await conversations.setSession("c", "s1", 30);
      expect(await conversations.get("c")).toMatchObject({ sessionId: "s1", updatedAt: 30 });
      expect((await conversations.list({ agentId: "a", limit: 5 })).map((c) => c.id)).toEqual(["c"]);
    });

    it("stores events only from the bridge running the run, once per seq, in order", async () => {
      const { runs, events } = await setup();
      await runs.insert(queued("1", "a", 1));
      const ev = (seq: number, text: string) => ({ seq, type: "text" as const, data: { text } });
      expect(await events.append("1", "r1", [ev(1, "x")], 5)).toEqual([]); // still queued
      await claim(runs);
      expect(await events.append("1", "r2", [ev(1, "x")], 11)).toEqual([]); // other bridge
      expect((await events.append("1", "r1", [ev(2, "b"), ev(1, "a")], 12)).map((e) => e.seq)).toEqual([1, 2]);
      expect((await events.append("1", "r1", [ev(2, "dup"), ev(3, "c")], 13)).map((e) => e.seq)).toEqual([3]);
      expect((await events.list("1", 1, 10)).map((e) => e.data.text)).toEqual(["b", "c"]);
      expect(await runs.requestStop("1", 14)).toBe(true);
      expect((await runs.get("1"))?.stopRequestedAt).toBe(14);
      await runs.finish({ id: "1", bridgeId: "r1", outcome: { ok: false, output: "", error: "Dihentikan", sessionId: null, tokens: {}, costUsd: null }, now: 20 });
      expect((await runs.get("1"))?.status).toBe("cancelled"); // stopped by the user, not an error
      expect(await events.append("1", "r1", [ev(4, "late")], 21)).toEqual([]); // finished
      expect(await runs.requestStop("1", 22)).toBe(false);
    });

    it("starts project tasks only while the project is active, one per project, high priority first", async () => {
      const db = await makeDb();
      await new SqlAgentRepository(db).insert(sampleAgent({ id: "a", name: "A", maxParallel: 5 }));
      const projects = new SqlProjectRepository(db);
      const tasks = new SqlTaskRepository(db);
      const runs = new SqlRunRepository(db);
      const project = (id: string, status: "active" | "paused", priority: "high" | "normal") =>
        projects.insert({ id, name: id, goal: "", rules: "", pmAgentId: "a", status, priority, budgetMonthlyUsd: null, createdAt: 1, updatedAt: 1 });
      await project("p1", "active", "normal");
      await project("p2", "active", "high");
      await project("p3", "paused", "high");
      const task = (id: string, projectId: string) =>
        tasks.insert({ id, projectId, parentId: null, title: id, brief: "", labels: [], assigneeId: "a", status: "queued", result: null,
          error: null, note: null, rounds: 0, createdBy: "irvan", createdAt: 1, updatedAt: 1, finishedAt: null }, []);
      for (const [id, p] of [["t1", "p1"], ["t2", "p1"], ["t3", "p2"], ["t4", "p3"]]) {
        await task(id!, p!);
        await runs.insert({ ...queued(`r-${id}`, "a", Number(id!.slice(1))), taskId: id! });
      }
      await runs.insert(queued("chat", "a", 9));
      expect((await claim(runs))?.id).toBe("r-t3"); // high priority
      expect((await claim(runs))?.id).toBe("r-t1");
      expect((await claim(runs))?.id).toBe("chat"); // t2 waits for t1, t4's project is paused
      expect(await claim(runs)).toBeNull();
      await expect(runs.insert({ ...queued("again", "a", 10), taskId: "t1" })).rejects.toMatchObject({ code: "conflict" });
      expect((await tasks.dependents("t1"))).toEqual([]);
      expect((await runs.list({ taskId: "t3", limit: 5 })).map((r) => r.id)).toEqual(["r-t3"]);
    });

    it("refuses to delete an agent with runs", async () => {
      const { runs, agents } = await setup();
      await runs.insert(queued("1", "a", 1));
      await expect(agents.remove("a")).rejects.toMatchObject({ code: "conflict" });
    });
  });
}

// A task's moves are transactions with conditions inside. They must behave the same on every SQL engine.
import { describe, expect, it } from "vitest";
import type { SqlDb } from "../../src/adapters/sql/db.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { SqlApprovalRepository } from "../../src/adapters/sql/approvals.ts";
import { SqlProjectRepository } from "../../src/adapters/sql/projects.ts";
import { SqlRunRepository } from "../../src/adapters/sql/runs.ts";
import { SqlTaskRepository } from "../../src/adapters/sql/tasks.ts";
import { approvalSettings } from "../../src/core/approval.ts";
import type { NextStep } from "../../src/core/ports.ts";
import { sampleAgent } from "./agent-repository.ts";
import { queued } from "./run-repository.ts";

const next = (seq: number, runId: string): NextStep => ({
  step: { id: `s-${runId}`, taskId: "t", seq, kind: "pm", agentId: "a", title: "x", uses: [], userInput: null, runId, status: "running", createdAt: seq, finishedAt: null },
  run: { ...queued(runId, "a", seq), source: { type: "task", id: "t" } },
});

export function taskRepositoryContract(name: string, makeDb: () => Promise<SqlDb>) {
  describe(`TaskRepository contract: ${name}`, () => {
    async function setup() {
      const db = await makeDb();
      await new SqlAgentRepository(db).insert(sampleAgent({ id: "a", name: "A", maxParallel: 5 }));
      const projects = new SqlProjectRepository(db);
      await projects.insert({ id: "p", name: "P", goal: "g", pmAgentId: "a", rules: "", folders: ["f"], readFolders: ["r"], status: "active", priority: "high", approvals: approvalSettings(), createdAt: 1, updatedAt: 1 });
      const tasks = new SqlTaskRepository(db);
      const runs = new SqlRunRepository(db);
      await tasks.insert(
        { id: "t", projectId: "p", title: "T", description: "", labels: ["x"], folders: ["f"], readFolders: ["r"], priority: "low", status: "queued", question: null, result: null, error: null, stepTimeoutMs: 1, maxSeq: 30, createdAt: 1, updatedAt: 1, finishedAt: null },
        next(1, "r1"),
      );
      return { db, projects, tasks, runs };
    }

    it("round-trips projects and tasks, and refuses to delete a project with tasks", async () => {
      const { projects, tasks } = await setup();
      expect(await projects.get("p")).toMatchObject({ folders: ["f"], readFolders: ["r"], priority: "high" });
      expect(await tasks.get("t")).toMatchObject({ labels: ["x"], folders: ["f"], readFolders: ["r"], priority: "low", status: "queued" });
      expect((await tasks.list({ label: "x", limit: 5 })).map((t) => t.id)).toEqual(["t"]);
      await expect(projects.remove("p")).rejects.toMatchObject({ code: "conflict" });
    });

    it("refuses a run that belongs to a conversation and a task at once", async () => {
      const { db, runs } = await setup();
      await db.run("INSERT INTO conversations (id, agent_id, title, created_at, updated_at) VALUES ('c', 'a', 'x', 1, 1)");
      expect((await runs.get("r1"))?.source).toEqual({ type: "task", id: "t" });
      await expect(db.run("UPDATE runs SET conversation_id = 'c' WHERE id = 'r1'")).rejects.toThrow(/CHECK/);
      await runs.insert(queued("r9", "a", 9, "c"));
      await expect(db.run("UPDATE runs SET task_id = 't' WHERE id = 'r9'")).rejects.toThrow(/CHECK/);
    });

    it("advances once, however often it is asked", async () => {
      const { tasks, runs } = await setup();
      const move = (runId: string) => tasks.advance({ stepId: "s-r1", close: "done", state: { status: "working" }, next: next(2, runId), now: 5 });
      await Promise.all([move("r2"), move("r2b")]);
      const steps = await tasks.steps("t");
      expect(steps.map((s) => [s.seq, s.status])).toEqual([[1, "done"], [2, "running"]]);
      const all = await runs.list({ taskId: "t", limit: 10 });
      expect(all).toHaveLength(2); // no orphan run from the loser
      expect(all.some((r) => r.id === steps[1]!.runId)).toBe(true);
      await tasks.advance({ stepId: "s-r1", close: "failed", state: { status: "failed", error: "telat" }, next: null, now: 6 });
      expect(await tasks.get("t")).toMatchObject({ status: "working", error: null });
    });

    it("reopens once, and does not advance a cancelled task", async () => {
      const { tasks, runs } = await setup();
      expect(await tasks.cancel("t", 3)).toEqual({ runId: "r1" });
      expect(await tasks.cancel("t", 4)).toBeNull();
      expect((await runs.get("r1"))?.status).toBe("cancelled");
      await tasks.advance({ stepId: "s-r1", close: "done", state: { status: "working" }, next: next(2, "r2"), now: 5 });
      expect(await tasks.get("t")).toMatchObject({ status: "cancelled" });
      expect(await runs.get("r2")).toBeNull();
      const reopen = (runId: string) => tasks.reopen({ id: "t", from: "cancelled", maxSeq: 31, next: next(2, runId), now: 6 });
      expect((await Promise.all([reopen("r3"), reopen("r4")])).filter(Boolean)).toHaveLength(1);
      expect(await runs.list({ taskId: "t", limit: 10 })).toHaveLength(2);
      expect(await tasks.unsettled(10)).toEqual([]);
    });

    it("asks once per action, lets an approved one through once, and voids what is left when the task ends", async () => {
      const { db, tasks, projects } = await setup();
      const approvals = new SqlApprovalRepository(db);
      const ask = (id: string, fingerprint: string) =>
        approvals.insert({
          id, projectId: "p", taskId: "t", runId: "r1", agentId: "a", kind: "publish", title: "x", content: "y", fingerprint, status: "pending",
          decidedBy: null, reason: null, createdAt: 1, decidedAt: null, usedAt: null,
        });
      expect([await ask("1", "f"), await ask("2", "f"), await ask("3", "g"), await ask("4", "h")]).toEqual([true, false, true, true]);
      const decide = (id: string) => approvals.decide({ id, status: "approved", by: "me", reason: null, now: 2 });
      expect([await decide("1"), await decide("1"), await decide("3")]).toEqual([true, false, true]);
      expect((await Promise.all([approvals.use("t", "f", 3), approvals.use("t", "f", 3)])).filter(Boolean)).toEqual(["1"]);
      expect(await approvals.use("other", "g", 3)).toBeNull();

      await tasks.advance({ stepId: "s-r1", close: "done", state: { status: "waiting", question: null }, next: null, now: 4 });
      expect(await tasks.answered(5)).toEqual([]);
      expect(await approvals.pending("t")).toBe("4");
      await decide("4");
      expect(await tasks.answered(5)).toEqual(["t"]);
      await tasks.cancel("t", 5);
      expect((await approvals.list({ taskId: "t", limit: 5 })).map((a) => [a.id, a.status]).sort()).toEqual([["1", "used"], ["3", "cancelled"], ["4", "cancelled"]]);

      await projects.setApprovals("p", { price: "allow" }, 6);
      await projects.setApprovals("p", { money: "deny" }, 6);
      expect((await projects.get("p"))?.approvals).toEqual({ money: "deny", publish: "ask", release: "ask", price: "allow", delete: "ask" });
    });
  });
}

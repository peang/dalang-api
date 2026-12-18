// One contract, every AgentRepository adapter. A new adapter is done when it passes this.
import { describe, expect, it } from "vitest";
import type { Agent } from "../../src/core/agent.ts";
import { DomainError } from "../../src/core/errors.ts";
import type { AgentRepository } from "../../src/core/ports.ts";

export const sampleAgent = (over: Partial<Agent> = {}): Agent => ({
  id: "pepen",
  name: "Pepen",
  role: "pm",
  sop: "Pecah tugas, kirim ke implementor, minta approval Irvan.",
  runtime: "hermes",
  profile: "pm",
  provider: "anthropic",
  model: "claude-opus-5-5",
  maxParallel: 2,
  budgetMonthlyUsd: 25.5,
  status: "active",
  createdAt: 1_000,
  updatedAt: 1_000,
  ...over,
});

export function agentRepositoryContract(name: string, make: () => Promise<AgentRepository>) {
  describe(`AgentRepository contract: ${name}`, () => {
    it("inserts and reads back every field", async () => {
      const repo = await make();
      await repo.insert(sampleAgent());
      expect(await repo.get("pepen")).toEqual(sampleAgent());
    });

    it("keeps a null budget as null", async () => {
      const repo = await make();
      await repo.insert(sampleAgent({ budgetMonthlyUsd: null }));
      expect((await repo.get("pepen"))?.budgetMonthlyUsd).toBeNull();
    });

    it("returns null for an unknown id", async () => {
      const repo = await make();
      expect(await repo.get("nobody")).toBeNull();
    });

    it("rejects a duplicate id with conflict", async () => {
      const repo = await make();
      await repo.insert(sampleAgent());
      await expect(repo.insert(sampleAgent())).rejects.toMatchObject({ code: "conflict" } satisfies Partial<DomainError>);
    });

    it("lists by name", async () => {
      const repo = await make();
      await repo.insert(sampleAgent({ id: "pepen", name: "Pepen" }));
      await repo.insert(sampleAgent({ id: "cecep", name: "Cecep" }));
      await repo.insert(sampleAgent({ id: "dadang", name: "Dadang" }));
      expect((await repo.list()).map((a) => a.id)).toEqual(["cecep", "dadang", "pepen"]);
    });

    it("updates and reports a missing row", async () => {
      const repo = await make();
      await repo.insert(sampleAgent());
      expect(await repo.update(sampleAgent({ model: "claude-sonnet-5-5", maxParallel: 4, updatedAt: 2_000 }))).toBe(true);
      expect(await repo.get("pepen")).toMatchObject({ model: "claude-sonnet-5-5", maxParallel: 4, updatedAt: 2_000 });
      expect(await repo.update(sampleAgent({ id: "nobody" }))).toBe(false);
    });

    it("removes and reports a missing row", async () => {
      const repo = await make();
      await repo.insert(sampleAgent());
      expect(await repo.remove("pepen")).toBe(true);
      expect(await repo.get("pepen")).toBeNull();
      expect(await repo.remove("pepen")).toBe(false);
    });
  });
}

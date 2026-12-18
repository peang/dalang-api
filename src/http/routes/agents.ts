import { Hono } from "hono";
import type { AgentService } from "../../core/agents.ts";

export function agentRoutes(agents: AgentService) {
  return new Hono()
    .get("/", async (c) => c.json({ agents: await agents.list() }))
    .get("/:id", async (c) => c.json({ agent: await agents.get(c.req.param("id")) }))
    .post("/", async (c) => c.json({ agent: await agents.create(await c.req.json()) }, 201))
    .patch("/:id", async (c) => c.json({ agent: await agents.update(c.req.param("id"), await c.req.json()) }))
    .delete("/:id", async (c) => {
      await agents.remove(c.req.param("id"));
      return c.body(null, 204);
    });
}

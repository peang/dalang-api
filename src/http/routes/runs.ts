import { Hono } from "hono";
import type { BridgeService } from "../../core/bridges.ts";
import type { RunService } from "../../core/runs.ts";

export function runRoutes(runs: RunService) {
  return new Hono()
    .get("/", async (c) => c.json({ runs: await runs.list(c.req.query()) }))
    .get("/:id", async (c) => c.json({ run: await runs.get(c.req.param("id")) }))
    .post("/", async (c) => c.json({ run: await runs.create(await c.req.json()) }, 201))
    .post("/:id/cancel", async (c) => c.json({ run: await runs.cancel(c.req.param("id")) }));
}

/** What a bridge on the runtime's machine calls. Outbound from that machine only: Dalang never calls it. */
export function bridgeRoutes(runs: RunService, bridges: BridgeService) {
  return new Hono()
    .post("/heartbeat", async (c) => {
      await bridges.heartbeat(c.req.header("x-bridge-id") ?? "", await c.req.json());
      return c.body(null, 204);
    })
    .post("/claim", async (c) => {
      const claimed = await runs.claim(await c.req.json());
      return claimed ? c.json(claimed) : c.body(null, 204);
    })
    .post("/runs/:id/complete", async (c) => {
      const bridgeId = c.req.header("x-bridge-id") ?? "";
      return c.json({ run: await runs.complete(c.req.param("id"), bridgeId, await c.req.json()) });
    });
}

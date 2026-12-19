import { Hono } from "hono";
import type { ApprovalService } from "../../core/approvals.ts";
import type { BridgeService } from "../../core/bridges.ts";
import type { RunService } from "../../core/runs.ts";

export function runRoutes(runs: RunService) {
  return new Hono()
    .get("/", async (c) => c.json({ runs: await runs.list(c.req.query()) }))
    .get("/:id", async (c) => c.json({ run: await runs.get(c.req.param("id")) }))
    .post("/", async (c) => c.json({ run: await runs.create(await c.req.json()) }, 201))
    .post("/:id/cancel", async (c) => c.json({ run: await runs.cancel(c.req.param("id")) }))
    .post("/:id/stop", async (c) => c.json({ run: await runs.stop(c.req.param("id")) }))
    .get("/:id/events", async (c) => {
      // ?after=<seq>, or Last-Event-ID when the browser's EventSource reconnects by itself.
      const after = c.req.query("after") ?? c.req.header("last-event-id") ?? "0";
      const body = await runs.events(c.req.param("id"), after);
      return new Response(body, {
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
      });
    });
}

/** What a bridge on the runtime's machine calls. Outbound from that machine only: Dalang never calls it. */
export function bridgeRoutes(runs: RunService, bridges: BridgeService, approvals: ApprovalService) {
  return new Hono()
    .post("/heartbeat", async (c) => {
      await bridges.heartbeat(c.req.header("x-bridge-id") ?? "", await c.req.json());
      return c.body(null, 204);
    })
    .post("/claim", async (c) => {
      const claimed = await runs.claim(await c.req.json());
      return claimed ? c.json(claimed) : c.body(null, 204);
    })
    .post("/runs/:id/actions", async (c) => c.json(await approvals.ask(c.req.param("id"), c.req.header("x-bridge-id") ?? "", await c.req.json())))
    .post("/runs/:id/complete", async (c) => {
      const bridgeId = c.req.header("x-bridge-id") ?? "";
      return c.json({ run: await runs.complete(c.req.param("id"), bridgeId, await c.req.json()) });
    });
}

import { Hono } from "hono";
import type { TaskService } from "../../core/tasks.ts";

export function taskRoutes(tasks: TaskService) {
  return new Hono()
    .get("/", async (c) => c.json({ tasks: await tasks.list(c.req.query()) }))
    .post("/", async (c) => c.json({ task: await tasks.create(await c.req.json()) }, 201))
    // Follow the running step live on GET /v1/runs/:runId/events.
    .get("/:id", async (c) => {
      const id = c.req.param("id");
      return c.json({ task: await tasks.get(id), steps: await tasks.steps(id) });
    })
    .patch("/:id", async (c) => c.json({ task: await tasks.update(c.req.param("id"), await c.req.json()) }))
    .post("/:id/reply", async (c) => c.json({ task: await tasks.reply(c.req.param("id"), await c.req.json()) }))
    .post("/:id/cancel", async (c) => c.json({ task: await tasks.cancel(c.req.param("id")) }));
}

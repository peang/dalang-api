import { Hono } from "hono";
import type { ProjectService } from "../../core/projects.ts";
import type { TaskService } from "../../core/tasks.ts";

export function projectRoutes(projects: ProjectService, tasks: TaskService) {
  return new Hono()
    .get("/", async (c) => c.json({ projects: await projects.list() }))
    .post("/", async (c) => c.json({ project: await projects.create(await c.req.json()) }, 201))
    .get("/:id", async (c) => c.json({ project: await projects.get(c.req.param("id")) }))
    .patch("/:id", async (c) => c.json({ project: await projects.update(c.req.param("id"), await c.req.json()) }))
    .get("/:id/tasks", async (c) => c.json({ tasks: await tasks.list({ ...c.req.query(), projectId: c.req.param("id") }) }))
    .post("/:id/tasks", async (c) => c.json({ task: await tasks.create(c.req.param("id"), await c.req.json()) }, 201));
}

export function taskRoutes(tasks: TaskService) {
  return new Hono()
    .get("/", async (c) => c.json({ tasks: await tasks.list(c.req.query()) }))
    .get("/:id", async (c) => c.json(await tasks.detail(c.req.param("id"))))
    .patch("/:id", async (c) => c.json({ task: await tasks.update(c.req.param("id"), await c.req.json()) }))
    .post("/:id/cancel", async (c) => c.json({ task: await tasks.cancel(c.req.param("id")) }))
    .post("/:id/retry", async (c) => c.json({ task: await tasks.retry(c.req.param("id")) }));
}

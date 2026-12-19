import { Hono } from "hono";
import type { ProjectService } from "../../core/projects.ts";

export function projectRoutes(projects: ProjectService) {
  return new Hono()
    .get("/", async (c) => c.json({ projects: await projects.list(c.req.query()) }))
    .get("/:id", async (c) => c.json({ project: await projects.get(c.req.param("id")) }))
    .post("/", async (c) => c.json({ project: await projects.create(await c.req.json()) }, 201))
    .patch("/:id", async (c) => c.json({ project: await projects.update(c.req.param("id"), await c.req.json()) }))
    .delete("/:id", async (c) => {
      await projects.remove(c.req.param("id"));
      return c.body(null, 204);
    });
}

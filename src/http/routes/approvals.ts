import { Hono } from "hono";
import type { ApprovalService } from "../../core/approvals.ts";
import { person, type AdminEnv } from "../middleware/auth.ts";

export function approvalRoutes(approvals: ApprovalService) {
  return new Hono<AdminEnv>()
    .get("/", async (c) => c.json({ approvals: await approvals.list(c.req.query()) }))
    .get("/:id", async (c) => c.json({ approval: await approvals.get(c.req.param("id")) }))
    .post("/:id/decide", async (c) => {
      const by = person(c);
      return c.json({ approval: await approvals.decide(c.req.param("id"), by, await c.req.json()) });
    });
}

/** Mounted under /projects: which actions of a project are asked, allowed or denied. */
export function approvalSettingRoutes(approvals: ApprovalService) {
  return new Hono<AdminEnv>().patch("/:id/approvals", async (c) => {
    person(c);
    return c.json({ project: await approvals.configure(c.req.param("id"), await c.req.json()) });
  });
}

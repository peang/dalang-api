import { Hono } from "hono";
import type { ConversationService } from "../../core/conversations.ts";

export function conversationRoutes(conversations: ConversationService) {
  return new Hono()
    .get("/", async (c) => c.json({ conversations: await conversations.list(c.req.query()) }))
    .post("/", async (c) => c.json({ conversation: await conversations.create(await c.req.json()) }, 201))
    .get("/:id", async (c) => {
      const id = c.req.param("id");
      return c.json({ conversation: await conversations.get(id), messages: await conversations.messages(id) });
    })
    // Returns the run; follow its answer live on GET /v1/runs/:id/events.
    .post("/:id/messages", async (c) => c.json({ run: await conversations.send(c.req.param("id"), await c.req.json()) }, 201));
}

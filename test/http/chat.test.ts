import { describe, expect, it } from "vitest";
import { json, testApp } from "../helpers.ts";

const agent = { id: "pepen", name: "Pepen", role: "pm", sop: "SOP A", profile: "pm", provider: "anthropic", model: "m" };

async function setup() {
  const t = testApp();
  await t.call("POST", "/v1/agents", agent);
  const conversation = (await json(await t.call("POST", "/v1/conversations", { agentId: "pepen", title: "Rencana" }))).conversation;
  const send = async (text: string) => t.call("POST", `/v1/conversations/${conversation.id}/messages`, { text });
  const claim = async () => json(await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "mac-mini" }));
  const complete = (id: string, sessionId: string | null, output = "jawaban") =>
    t.asBridge("POST", `/v1/bridge/runs/${id}/complete`, { ok: true, output, sessionId, tokens: { input: 1 } });
  return { ...t, conversation, send, claim, complete };
}

/** Reads a server-sent event stream to the end and returns its events. */
async function readAll(res: Response) {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((b) => b.includes("event:"))
    .map((b) => {
      const event = /event: (.*)/.exec(b)![1];
      const data = JSON.parse(/data: (.*)/.exec(b)![1]!);
      return { event, data };
    });
}

describe("chat", () => {
  it("lists conversations and keeps messages in order", async () => {
    const t = await setup();
    expect(t.conversation).toMatchObject({ agentId: "pepen", title: "Rencana", sessionId: null });
    expect((await t.call("POST", "/v1/conversations", { agentId: "nobody" })).status).toBe(400);
    expect((await t.send("halo")).status).toBe(201);
    const { run } = await t.claim();
    await t.complete(run.id, "s1");
    await t.send("lanjut");
    const body = await json(await t.call("GET", `/v1/conversations/${t.conversation.id}`));
    expect(body.messages.map((m: { prompt: string }) => m.prompt)).toEqual(["halo", "lanjut"]);
    expect(body.conversation.sessionId).toBe("s1");
    const list = await json(await t.call("GET", "/v1/conversations?agentId=pepen"));
    expect(list.conversations).toHaveLength(1);
    expect((await t.call("GET", "/v1/conversations/nope")).status).toBe(404);
  });

  it("takes one message at a time", async () => {
    const t = await setup();
    await t.send("satu");
    const res = await t.send("dua");
    expect(res.status).toBe(409);
    expect((await json(res)).error.message).toBe("Pesan sebelumnya masih diproses");
  });

  it("keeps one session key per conversation and sends the current SOP with every message", async () => {
    const t = await setup();
    await t.send("satu");
    const first = await t.claim();
    expect(first.run.source).toEqual({ type: "conversation", id: t.conversation.id });
    expect(first.spec).toMatchObject({ conversationId: t.conversation.id, sessionKey: `dalang-conv-${t.conversation.id}` });
    await t.complete(first.run.id, "s1");

    await t.call("PATCH", "/v1/agents/pepen", { sop: "SOP B" });
    await t.send("dua");
    const second = await t.claim();
    expect(second.spec.sessionKey).toBe(first.spec.sessionKey);
    expect(second.spec.systemPrompt).toContain("SOP B");

    // A plain task gets its own session.
    const task = (await json(await t.call("POST", "/v1/runs", { agentId: "pepen", prompt: "x" }))).run;
    await t.complete(second.run.id, "s1");
    const claimed = await t.claim();
    expect(claimed.run.source).toEqual({ type: "api", id: null });
    expect(claimed.spec).toMatchObject({ runId: task.id, conversationId: null, sessionKey: `dalang-run-${task.id}` });
  });

  it("streams a run live: stored events, live events, then end", async () => {
    const t = await setup();
    const bridge = await t.socketBridge();
    const run = (await json(await t.send("halo"))).run;
    await t.claim();
    await bridge.send({ t: "events", runId: run.id, events: [{ seq: 1, type: "session", data: { sessionId: "s1" } }, { seq: 2, type: "text", data: { text: "Ha" } }] });

    const res = await t.call("GET", `/v1/runs/${run.id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const all = readAll(res);
    await new Promise((r) => setTimeout(r, 20));
    await bridge.send({ t: "events", runId: run.id, events: [{ seq: 3, type: "tool", data: { id: "c1", name: "terminal", input: { command: "ls" } } }] });
    await bridge.send({ t: "events", runId: run.id, events: [{ seq: 4, type: "text", data: { text: "lo" } }] });
    await t.complete(run.id, "s1", "Halo");

    expect(await all).toEqual([
      { event: "session", data: { seq: 1, sessionId: "s1" } },
      { event: "text", data: { seq: 2, text: "Ha" } },
      { event: "tool", data: { seq: 3, id: "c1", name: "terminal", input: { command: "ls" } } },
      { event: "text", data: { seq: 4, text: "lo" } },
      { event: "end", data: { status: "succeeded", output: "Halo", error: null, sessionId: "s1" } },
    ]);

    // Reconnect after seq 2: only what came later, then end right away (the run is over).
    const again = await readAll(await t.call("GET", `/v1/runs/${run.id}/events?after=2`));
    expect(again.map((e) => e.event)).toEqual(["tool", "text", "end"]);
    const byHeader = await readAll(await t.call("GET", `/v1/runs/${run.id}/events`, undefined, { "last-event-id": "3" }));
    expect(byHeader.map((e) => e.event)).toEqual(["text", "end"]);
    expect(t.hubCore.streams()).toBe(0);
  });

  it("ignores events from a bridge that does not run the run", async () => {
    const t = await setup();
    const other = await t.socketBridge("laptop");
    const run = (await json(await t.send("halo"))).run;
    await t.claim(); // claimed by mac-mini
    await other.send({ t: "events", runId: run.id, events: [{ seq: 1, type: "text", data: { text: "palsu" } }] });
    await t.complete(run.id, null);
    expect((await readAll(await t.call("GET", `/v1/runs/${run.id}/events`))).map((e) => e.event)).toEqual(["end"]);
  });

  it("ends an open stream when the run expires without a word from the bridge", async () => {
    const t = await setup();
    const run = (await json(await t.send("halo"))).run;
    await t.claim();
    const all = readAll(await t.call("GET", `/v1/runs/${run.id}/events`));
    t.db.prepare("UPDATE runs SET status = 'failed', error = 'habis' WHERE id = ?").run(run.id);
    const events = await all; // keepalive tick notices
    expect(events.at(-1)).toEqual({ event: "end", data: { status: "failed", output: null, error: "habis", sessionId: null } });
  });

  it("stops a running run through its bridge, and cancels a queued one", async () => {
    const t = await setup();
    const bridge = await t.socketBridge();
    const run = (await json(await t.send("halo"))).run;
    await t.claim();
    const stopped = await json(await t.call("POST", `/v1/runs/${run.id}/stop`));
    expect(stopped.run).toMatchObject({ status: "running", stopRequestedAt: t.clock.t });
    expect(bridge.socket.sent.map((f) => JSON.parse(f))).toContainEqual({ t: "stop", runId: run.id });
    const done = await json(await t.asBridge("POST", `/v1/bridge/runs/${run.id}/complete`, { ok: false, error: "Dihentikan", tokens: { input_tokens: 9 } }));
    expect(done.run).toMatchObject({ status: "cancelled", error: "Dihentikan", tokens: { input_tokens: 9 } });
    expect((await t.call("POST", `/v1/runs/${run.id}/stop`)).status).toBe(409);

    const queued = (await json(await t.send("lagi"))).run;
    const stream = readAll(await t.call("GET", `/v1/runs/${queued.id}/events`));
    expect((await json(await t.call("POST", `/v1/runs/${queued.id}/stop`))).run.status).toBe("cancelled");
    expect((await stream).map((e) => e.event)).toEqual(["end"]);
  });

  it("needs the admin token", async () => {
    const t = await setup();
    expect((await t.call("GET", "/v1/conversations", undefined, { authorization: "Bearer x" })).status).toBe(401);
    expect((await t.call("GET", "/v1/runs/x/events", undefined, { authorization: "Bearer x" })).status).toBe(401);
    expect((await t.call("GET", "/v1/runs/nope/events")).status).toBe(404);
  });
});

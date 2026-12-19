import { describe, expect, it } from "vitest";
import { sign } from "../../src/core/auth/signed.ts";
import { json, testApp } from "../helpers.ts";

const WEB = "https://dalang.arshaka.id";
const ME = "irvan@example.com";
const SECRET = "s".repeat(40);
const post = { kind: "publish", title: "Posting video ke @tinta.nabi", content: "POST /posts\n\n{\"video\":\"a.mp4\"}" };
const decision = (d: unknown) => `\`\`\`dalang\n${JSON.stringify(d)}\n\`\`\``;

async function setup() {
  const t = testApp({
    GOOGLE_CLIENT_ID: "c", GOOGLE_CLIENT_SECRET: "x", DALANG_SESSION_SECRET: SECRET, DALANG_ALLOWED_EMAILS: [ME],
    DALANG_WEB_ORIGIN: WEB, DALANG_PUBLIC_URL: "https://dalang-api.arshaka.id",
  });
  const cookie = `dalang_session=${await sign(SECRET, "session", { email: ME, exp: t.clock.now() / 1000 + 86_400 })}`;
  /** A logged-in person on dalang-web. */
  const me = (method: string, path: string, body?: unknown, origin = WEB) =>
    t.app.request(path, { method, headers: { cookie, origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const id of ["pm", "dev"]) await t.call("POST", "/v1/agents", { id, name: id, role: id, profile: id, provider: "p", model: "m", maxParallel: 5 });
  await t.call("POST", "/v1/projects", { id: "tinta", name: "Tinta Nabi", goal: "g", pmAgentId: "pm" });
  const task = (await json(await t.call("POST", "/v1/tasks", { projectId: "tinta", title: "Posting" }))).task;
  const claim = async () => {
    const r = await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "mac-mini", taskSlots: 1 });
    return r.status === 204 ? null : json(r);
  };
  const finish = async (runId: string, output: string) => expect((await t.asBridge("POST", `/v1/bridge/runs/${runId}/complete`, { ok: true, output })).status).toBe(200);
  const act = async (runId: string, body: object = post) => json(await t.asBridge("POST", `/v1/bridge/runs/${runId}/actions`, body));
  /** The PM hands out a step and the agent starts on it. */
  const work = async () => {
    const pm = await claim();
    expect(pm.spec.agent.id).toBe("pm");
    await finish(pm.run.id, decision({ action: "step", agentId: "dev", title: "Posting", instructions: "posting" }));
    const dev = await claim();
    expect(dev.spec.agent.id).toBe("dev");
    return { runId: dev.run.id as string, prompt: dev.spec.prompt as string, pmPrompt: pm.spec.prompt as string };
  };
  const view = async () => (await json(await t.call("GET", `/v1/tasks/${task.id}`))).task;
  const list = async (q = "") => (await json(await t.call("GET", `/v1/approvals${q}`))).approvals;
  const decide = async (id: string, body: object) => (await me("POST", `/v1/approvals/${id}/decide`, body)).status;
  return { ...t, me, task, claim, finish, act, work, view, list, decide };
}

describe("approvals", () => {
  it("holds an action, waits without a run, and lets exactly that action through once", async () => {
    const t = await setup();
    const a = await t.work();
    expect(a.prompt).toContain("Otomatis ditahan sampai user setuju: keluar uang;");
    const held = await t.act(a.runId);
    expect(held).toMatchObject({ decision: "wait" });
    expect((await t.act(a.runId)).approvalId).toBe(held.approvalId); // asking again is the same question
    await t.finish(a.runId, "Ditahan.");
    expect(await t.view()).toMatchObject({ status: "waiting", question: null });
    expect((await t.call("POST", `/v1/tasks/${t.task.id}/reply`, { text: "lanjut" })).status).toBe(409);

    // It never expires.
    t.clock.t += 90 * 86_400_000;
    expect(await t.claim()).toBeNull();
    expect(await t.list("?status=pending")).toMatchObject([{ id: held.approvalId, ...post, projectId: "tinta", agentId: "dev", decidedBy: null }]);
  });

  it("goes on by itself after the answer", async () => {
    const t = await setup();
    const a = await t.work();
    const { approvalId } = await t.act(a.runId);
    await t.finish(a.runId, "Ditahan.");
    expect(await t.decide(approvalId, { decision: "approve" })).toBe(200);
    expect(await t.decide(approvalId, { decision: "reject" })).toBe(409);
    expect(await t.view()).toMatchObject({ status: "queued" });
    const b = await t.work();
    expect(b.pmPrompt).toContain("Posting video ke @tinta.nabi (posting atau kirim pesan ke orang lain): DISETUJUI");
    expect(b.prompt).toContain(post.content);
    expect(await t.act(b.runId, { ...post, content: `${post.content} ` })).toMatchObject({ decision: "wait" }); // one space more
    expect(await t.act(b.runId)).toMatchObject({ decision: "allow", approvalId });
    expect(await t.act(b.runId)).toMatchObject({ decision: "wait" }); // once
    expect(await t.list("?status=used")).toMatchObject([{ id: approvalId, decidedBy: ME }]);
  });

  it("waits until every action has an answer, and tells the PM why one was rejected", async () => {
    const t = await setup();
    const a = await t.work();
    const one = await t.act(a.runId);
    const two = await t.act(a.runId, { ...post, kind: "money", title: "Bayar iklan" });
    await t.finish(a.runId, "Ditahan.");
    expect(await t.decide(one.approvalId, { decision: "reject", reason: "judulnya salah" })).toBe(200);
    expect(await t.claim()).toBeNull();
    expect(await t.decide(two.approvalId, { decision: "approve" })).toBe(200);
    const pm = await t.claim();
    expect(pm.spec.prompt).toContain("DITOLAK. Jangan dicoba lagi kecuali user minta. Kata user: judulnya salah");
  });

  it("goes on when the answer comes before the step ends", async () => {
    const t = await setup();
    const a = await t.work();
    const { approvalId } = await t.act(a.runId);
    expect(await t.decide(approvalId, { decision: "approve" })).toBe(200);
    await t.finish(a.runId, "Ditahan.");
    expect(await t.view()).toMatchObject({ status: "working" });
    expect((await t.claim()).spec.agent.id).toBe("pm");
  });

  it("picks up a task whose answer got lost halfway", async () => {
    const t = await setup();
    const a = await t.work();
    const { approvalId } = await t.act(a.runId);
    await t.finish(a.runId, "Ditahan.");
    t.db.prepare("UPDATE approvals SET status = 'approved' WHERE id = ?").run(approvalId);
    expect((await t.claim()).spec.agent.id).toBe("pm");
  });

  it("follows the project's settings, and deny beats an earlier yes", async () => {
    const t = await setup();
    const set = (body: object) => t.me("PATCH", "/v1/projects/tinta/approvals", body);
    expect((await json(await set({ publish: "allow", delete: "deny" }))).project.approvals).toEqual({ money: "ask", publish: "allow", release: "ask", price: "ask", delete: "deny" });
    const a = await t.work();
    expect(a.prompt).toContain("Dilarang di project ini: hapus data");
    expect(await t.act(a.runId)).toMatchObject({ decision: "allow" });
    expect(await t.act(a.runId, { ...post, kind: "delete" })).toMatchObject({ decision: "deny" });
    expect(await t.list()).toHaveLength(2); // both are on record
    const held = await t.act(a.runId, { ...post, kind: "price" });
    await t.decide(held.approvalId, { decision: "approve" });
    await set({ price: "deny" });
    expect(await t.act(a.runId, { ...post, kind: "price" })).toMatchObject({ decision: "deny" });
    // Other changes to the project leave the settings alone.
    await t.call("PATCH", "/v1/projects/tinta", { priority: "high" });
    expect((await json(await t.call("GET", "/v1/projects/tinta"))).project.approvals).toMatchObject({ publish: "allow", price: "deny" });
  });

  it("only lets a logged-in person decide or change settings", async () => {
    const t = await setup();
    const a = await t.work();
    const { approvalId } = await t.act(a.runId);
    const path = `/v1/approvals/${approvalId}/decide`;
    expect((await t.call("POST", path, { decision: "approve" })).status).toBe(403);
    expect((await t.asBridge("POST", path, { decision: "approve" })).status).toBe(401);
    expect((await t.me("POST", path, { decision: "approve" }, "https://jahat.example")).status).toBe(403);
    expect((await t.call("PATCH", "/v1/projects/tinta/approvals", { publish: "allow" })).status).toBe(403);
    expect((await t.me("PATCH", "/v1/projects/tinta", { approvals: { publish: "allow" } })).status).toBe(400);
    expect((await t.me("PATCH", "/v1/projects/tinta/approvals", { semua: "allow" })).status).toBe(400);
    expect((await t.me("PATCH", "/v1/projects/nope/approvals", {})).status).toBe(404);
    expect(await t.list()).toMatchObject([{ status: "pending" }]);
  });

  it("answers only the bridge that runs the step, and refuses chats and stopped tasks", async () => {
    const t = await setup();
    const a = await t.work();
    expect((await t.asBridge("POST", `/v1/bridge/runs/${a.runId}/actions`, post, "lain")).status).toBe(409);
    expect((await t.call("POST", `/v1/bridge/runs/${a.runId}/actions`, post)).status).toBe(401);
    const { approvalId } = await t.act(a.runId);
    await t.call("POST", `/v1/tasks/${t.task.id}/cancel`);
    expect(await t.act(a.runId)).toMatchObject({ decision: "deny" });
    expect(await t.decide(approvalId, { decision: "approve" })).toBe(409);
    await t.call("POST", "/v1/runs", { agentId: "dev", prompt: "halo" });
    expect(await t.act((await t.claim()).run.id)).toMatchObject({ decision: "deny", approvalId: null });
  });
});

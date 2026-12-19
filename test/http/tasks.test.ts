import { describe, expect, it } from "vitest";
import { MAX_ROUNDS } from "../../src/core/tasks.ts";
import { json, testApp } from "../helpers.ts";

const agent = (id: string, role: string) => ({ id, name: id, role, sop: `SOP ${id}`, profile: id, provider: "p", model: "m", maxParallel: 3 });

async function setup(status = "active") {
  const t = testApp();
  for (const [id, role] of [["pepen", "pm"], ["seno", "backend"], ["bekti", "frontend"]]) await t.call("POST", "/v1/agents", agent(id!, role!));
  const project = async (id: string, extra: Record<string, unknown> = {}) =>
    json(await t.call("POST", "/v1/projects", { id, name: id.toUpperCase(), goal: `Tujuan ${id}`, rules: `Aturan ${id}`, pmAgentId: "pepen", status, ...extra }));
  await project("jusus");
  const task = async (body: Record<string, unknown>, projectId = "jusus") => (await json(await t.call("POST", `/v1/projects/${projectId}/tasks`, body))).task;
  const claim = async () => {
    const r = await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "mac-mini" });
    return r.status === 204 ? null : json(r);
  };
  const complete = (id: string, output: string, ok = true) =>
    t.asBridge("POST", `/v1/bridge/runs/${id}/complete`, { ok, output, error: ok ? null : "rusak", sessionId: "s", tokens: {} });
  const get = async (id: string) => json(await t.call("GET", `/v1/tasks/${id}`));
  return { ...t, project, task, claim, complete, get };
}

const plan = (subtasks: unknown[]) => `Gw bagi ya.\n\n\`\`\`dalang\n${JSON.stringify({ subtasks })}\n\`\`\``;

describe("projects", () => {
  it("creates, lists and edits projects; the PM must exist", async () => {
    const t = await setup();
    expect((await t.call("POST", "/v1/projects", { id: "jusus", name: "X", pmAgentId: "pepen" })).status).toBe(409);
    expect((await t.call("POST", "/v1/projects", { id: "bfi", name: "BFI", pmAgentId: "nobody" })).status).toBe(400);
    await t.project("bfi", { status: "idea", priority: "high" });
    const list = (await json(await t.call("GET", "/v1/projects"))).projects;
    expect(list.map((p: { id: string }) => p.id)).toEqual(["jusus", "bfi"]); // active first
    const patched = await json(await t.call("PATCH", "/v1/projects/bfi", { status: "paused", rules: "baru" }));
    expect(patched.project).toMatchObject({ status: "paused", rules: "baru", priority: "high" });
    expect((await t.call("PATCH", "/v1/projects/bfi", { id: "x" })).status).toBe(400);
  });
});

describe("tasks", () => {
  it("goes to the PM, carries the project context, and finishes with the PM's answer", async () => {
    const t = await setup();
    const task = await t.task({ title: "Benerin bug harga", brief: "Harga diskon salah", labels: ["Harga"] });
    expect(task).toMatchObject({ assigneeId: "pepen", status: "queued", rounds: 1, createdBy: "irvan" });
    const { run, spec } = await t.claim();
    expect(run.taskId).toBe(task.id);
    expect(spec.sessionKey).toBe(`dalang-task-${task.id}`);
    expect(spec.systemPrompt).toContain("SOP pepen");
    expect(spec.systemPrompt).toContain("Aturan jusus");
    expect(spec.prompt).toContain("# Tugas: Benerin bug harga");
    expect(spec.prompt).toContain("Cara bagi tugas"); // the PM may split it
    expect((await t.get(task.id)).task.status).toBe("running");
    await t.complete(run.id, "Udah dibenerin di PR #3");
    const detail = await t.get(task.id);
    expect(detail.task).toMatchObject({ status: "done", result: "Udah dibenerin di PR #3" });
    expect(detail.runs).toHaveLength(1);
  });

  it("runs a PM plan in order, hands results forward, then wakes the PM to review and close", async () => {
    const t = await setup();
    const parent = await t.task({ title: "Fitur diskon", labels: ["Aplikasi"] });
    const first = await t.claim();
    await t.complete(
      first.run.id,
      plan([
        { ref: "desain", title: "Rancang", assignee: "seno" },
        { ref: "api", title: "Bikin API", assignee: "seno", after: ["desain"] },
        { ref: "ui", title: "Bikin halaman", assignee: "bekti", after: ["desain", "api"] },
      ]),
    );
    const detail = await t.get(parent.id);
    expect(detail.task.status).toBe("queued"); // waiting for its subtasks
    expect(detail.children.map((c: { title: string; labels: string[]; createdBy: string }) => [c.title, c.labels, c.createdBy])).toEqual([
      ["Rancang", ["Aplikasi"], "pepen"],
      ["Bikin API", ["Aplikasi"], "pepen"],
      ["Bikin halaman", ["Aplikasi"], "pepen"],
    ]);

    const desain = await t.claim();
    expect(desain.run.agentId).toBe("seno");
    expect(desain.spec.prompt).toContain('bagian dari tugas "Fitur diskon"');
    expect(desain.spec.prompt).not.toContain("Cara bagi tugas"); // only the PM splits
    expect(await t.claim()).toBeNull(); // the API waits for the design
    await t.complete(desain.run.id, "Rancangan: tabel diskon");

    const api = await t.claim();
    expect(api.spec.prompt).toContain("Rancangan: tabel diskon");
    await t.complete(api.run.id, "Endpoint POST /diskon");

    const ui = await t.claim();
    expect(ui.run.agentId).toBe("bekti");
    expect(ui.spec.prompt).toContain("Rancangan: tabel diskon");
    expect(ui.spec.prompt).toContain("Endpoint POST /diskon");
    await t.complete(ui.run.id, "Halaman jadi");

    const review = await t.claim();
    expect(review.run).toMatchObject({ agentId: "pepen", taskId: parent.id });
    expect(review.spec.sessionKey).toBe(first.spec.sessionKey); // the PM keeps its context
    expect(review.spec.prompt).toContain("## Hasil subtugas");
    expect(review.spec.prompt).toContain("Halaman jadi");
    await t.complete(review.run.id, "Fitur diskon beres, siap dirilis");
    expect((await t.get(parent.id)).task).toMatchObject({ status: "done", result: "Fitur diskon beres, siap dirilis", rounds: 2 });
  });

  it("sends an invalid plan back to the PM, and stops a PM that never settles", async () => {
    const t = await setup();
    const task = await t.task({ title: "X" });
    let r = await t.claim();
    await t.complete(r.run.id, plan([{ ref: "a", title: "A", assignee: "nobody" }]));
    r = await t.claim();
    expect(r.spec.prompt).toContain('agent "nobody" gak ada');
    await t.complete(r.run.id, "```dalang\n{bukan json}\n```");
    r = await t.claim();
    expect(r.spec.prompt).toContain("bukan JSON yang valid");
    expect((await t.get(task.id)).children).toHaveLength(0);
    for (let i = 3; i <= MAX_ROUNDS; i++) {
      await t.complete(r.run.id, "```dalang\n{}\n```");
      r = await t.claim();
      if (i === MAX_ROUNDS) expect(r).toBeNull();
    }
    expect((await t.get(task.id)).task).toMatchObject({ status: "failed", error: expect.stringMatching(/10 kali/) });
    // A retry starts the count again.
    expect((await json(await t.call("POST", `/v1/tasks/${task.id}/retry`))).task).toMatchObject({ status: "queued", rounds: 1 });
  });

  it("lets the PM decide after a failed step: blocked steps never run and are cancelled on close", async () => {
    const t = await setup();
    const parent = await t.task({ title: "Rilis" });
    await t.complete((await t.claim()).run.id, plan([{ ref: "a", title: "Build", assignee: "seno" }, { ref: "b", title: "Upload", assignee: "seno", after: ["a"] }]));
    const a = await t.claim();
    await t.complete(a.run.id, "", false);
    const review = await t.claim(); // b is blocked, so the PM is woken
    expect(review.run.agentId).toBe("pepen");
    expect(review.spec.prompt).toContain("Status: failed. rusak");
    expect(review.spec.prompt).toContain("Gak dikerjain");
    await t.complete(review.run.id, "Build gagal, butuh keputusan Irvan");
    const detail = await t.get(parent.id);
    expect(detail.task.status).toBe("done");
    expect(detail.children.map((c: { status: string }) => c.status)).toEqual(["failed", "cancelled"]);
  });

  it("runs one task per project at a time, other projects in parallel, high priority first", async () => {
    const t = await setup();
    await t.project("rk", { priority: "high" });
    const j1 = await t.task({ title: "J1", assigneeId: "seno" });
    await t.task({ title: "J2", assigneeId: "seno" });
    const r1 = await t.task({ title: "R1", assigneeId: "seno" }, "rk");
    expect((await t.claim()).run.taskId).toBe(r1.id); // higher priority, though newer
    expect((await t.claim()).run.taskId).toBe(j1.id);
    expect(await t.claim()).toBeNull(); // J2 waits: jusus already has a running task
  });

  it("holds tasks of a project that is not active, and starts them once it is", async () => {
    const t = await setup("idea");
    const task = await t.task({ title: "Nanti" });
    expect(await t.claim()).toBeNull();
    await t.call("PATCH", "/v1/projects/jusus", { status: "active" });
    const notified = t.notified();
    expect((await t.claim()).run.taskId).toBe(task.id);
    expect(notified).toBeGreaterThan(0);
    await t.call("PATCH", "/v1/projects/jusus", { status: "paused" });
    await t.task({ title: "Ditahan", assigneeId: "seno" });
    expect(await t.claim()).toBeNull();
    await t.call("PATCH", "/v1/projects/jusus", { status: "done" });
    expect((await t.call("POST", "/v1/projects/jusus/tasks", { title: "x" })).status).toBe(409);
  });

  it("cancels a task with its subtasks and stops the running one; edits only before it starts", async () => {
    const t = await setup();
    const parent = await t.task({ title: "Besar" });
    await t.complete((await t.claim()).run.id, plan([{ ref: "a", title: "A", assignee: "seno" }, { ref: "b", title: "B", assignee: "bekti", after: ["a"] }]));
    const [a, b] = (await t.get(parent.id)).children;
    expect((await t.call("PATCH", `/v1/tasks/${b.id}`, { title: "B baru", assigneeId: "seno" })).status).toBe(200);
    const running = await t.claim();
    expect((await t.call("PATCH", `/v1/tasks/${a.id}`, { title: "telat" })).status).toBe(409);
    const cancelled = await json(await t.call("POST", `/v1/tasks/${parent.id}/cancel`));
    expect(cancelled.task.status).toBe("cancelled");
    expect((await json(await t.call("GET", `/v1/runs/${running.run.id}`))).run.stopRequestedAt).not.toBeNull();
    await t.complete(running.run.id, "", false); // the bridge reports the stop
    const detail = await t.get(parent.id);
    expect(detail.children.map((c: { title: string; status: string }) => [c.title, c.status])).toEqual([["A", "cancelled"], ["B baru", "cancelled"]]);
    expect((await t.call("POST", `/v1/tasks/${parent.id}/cancel`)).status).toBe(409);
    expect(await t.claim()).toBeNull();
  });

  it("fails a task whose bridge went silent", async () => {
    const t = await setup();
    const task = await t.task({ title: "Lama", assigneeId: "seno" });
    const { run } = await t.claim();
    t.clock.t = run.expiresAt + 1;
    expect(await t.claim()).toBeNull();
    expect((await t.get(task.id)).task).toMatchObject({ status: "failed", error: expect.stringMatching(/Bridge/) });
  });

  it("refuses steps from another project and lists tasks by filter", async () => {
    const t = await setup();
    await t.project("rk");
    const other = await t.task({ title: "RK" }, "rk");
    expect((await t.call("POST", "/v1/projects/jusus/tasks", { title: "x", dependsOn: [other.id] })).status).toBe(400);
    const a = await t.task({ title: "A", assigneeId: "seno" });
    const b = await t.task({ title: "B", assigneeId: "seno", dependsOn: [a.id] });
    expect((await t.get(b.id)).dependsOn.map((d: { id: string }) => d.id)).toEqual([a.id]);
    const list = (await json(await t.call("GET", "/v1/projects/jusus/tasks?parentId=none"))).tasks;
    expect(list.map((x: { title: string }) => x.title)).toEqual(["B", "A"]);
    expect((await json(await t.call("GET", "/v1/tasks?status=done"))).tasks).toHaveLength(0);
  });
});

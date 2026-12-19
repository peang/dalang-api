import { describe, expect, it } from "vitest";
import { readDecision } from "../../src/core/task.ts";
import { json, testApp } from "../helpers.ts";

const agent = (id: string, role: string) => ({ id, name: id.toUpperCase(), role, profile: id, provider: "p", model: "m", maxParallel: 5 });
const project = { id: "jusus", name: "Juragan Suspensi", goal: "Toko suspensi laku online", pmAgentId: "pm", rules: "Jangan ubah harga.", folders: ["jusus-be", "jusus-fe"] };
const decide = (d: unknown) => `Udah gw cek.\n\n\`\`\`dalang\n${JSON.stringify(d)}\n\`\`\``;

async function setup() {
  const t = testApp();
  for (const a of [agent("pm", "pm"), agent("be", "backend-engineer"), agent("qa", "qa")]) await t.call("POST", "/v1/agents", a);
  const folders = (names: string[]) =>
    t.asBridge("POST", "/v1/bridge/heartbeat", { runtimes: ["hermes"], running: 0, concurrency: 4, startedAt: 1, folders: names });
  expect((await folders(["jusus-be", "jusus-fe", "krb", "krb/api", "krb-pro"])).status).toBe(204);
  expect((await t.call("POST", "/v1/projects", project)).status).toBe(201);
  const add = async (body: object = {}) => (await json(await t.call("POST", "/v1/tasks", { projectId: "jusus", title: "Fitur diskon", description: "Diskon per barang", ...body }))).task;
  const claim = async (taskSlots: number | undefined = 1) => {
    const r = await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "mac-mini", taskSlots });
    return r.status === 204 ? null : json(r);
  };
  const report = (runId: string, output: string) => t.asBridge("POST", `/v1/bridge/runs/${runId}/complete`, { ok: true, output });
  const fail = (runId: string, error = "meledak") => t.asBridge("POST", `/v1/bridge/runs/${runId}/complete`, { ok: false, error });
  /** Claims the next run, checks whose it is, and answers it. Returns the prompt the agent got. */
  const turn = async (agentId: string, output: string) => {
    const c = await claim();
    expect(c?.spec.agent.id).toBe(agentId);
    t.clock.t += 1_000;
    expect((await report(c.run.id, output)).status).toBe(200);
    return c.spec.prompt as string;
  };
  const view = async (id: string) => json(await t.call("GET", `/v1/tasks/${id}`));
  return { ...t, folders, add, claim, report, fail, turn, view };
}

describe("projects", () => {
  it("creates, lists, changes and refuses what makes no sense", async () => {
    const t = await setup();
    const p = (await json(await t.call("GET", "/v1/projects/jusus"))).project;
    expect(p).toMatchObject({ ...project, status: "active", priority: "normal" });
    expect((await t.call("POST", "/v1/projects", project)).status).toBe(409);
    expect((await t.call("POST", "/v1/projects", { ...project, id: "x1", pmAgentId: "nobody" })).status).toBe(400);
    for (const folder of ["../.hermes", "/etc", "a/../b", "a//b", "a/", ".ssh", "krb/.git", "gak-ada"]) {
      expect((await t.call("PATCH", "/v1/projects/jusus", { folders: [folder] })).status).toBe(400);
    }
    const patched = (await json(await t.call("PATCH", "/v1/projects/jusus", { status: "paused", priority: "high" }))).project;
    expect(patched).toMatchObject({ status: "paused", priority: "high", goal: project.goal });
    expect((await json(await t.call("GET", "/v1/projects?status=active"))).projects).toEqual([]);
    expect((await t.call("GET", "/v1/projects", undefined, { authorization: "Bearer x" })).status).toBe(401);
    await t.add();
    expect((await t.call("DELETE", "/v1/projects/jusus")).status).toBe(409);
    expect((await t.call("DELETE", "/v1/agents/pm")).status).toBe(409);
    expect((await t.call("DELETE", "/v1/projects/nope")).status).toBe(404);
  });
});

describe("tasks", () => {
  it("goes PM -> work -> PM -> work -> done, passing results on", async () => {
    const t = await setup();
    const task = await t.add({ labels: ["backend"] });
    expect(task).toMatchObject({ status: "queued", projectId: "jusus", priority: "normal" });

    const first = await t.turn("pm", decide({ action: "step", agentId: "be", title: "API diskon", instructions: "Bikin endpoint diskon." }));
    for (const part of ["Toko suspensi laku online", "Jangan ubah harga.", "jusus-be, jusus-fe", "Diskon per barang", "- be: BE, backend-engineer", "Belum ada langkah"]) expect(first).toContain(part);
    expect((await t.view(task.id)).task.status).toBe("working");

    const work = await t.turn("be", "Endpoint jadi: POST /discounts");
    expect(work).toContain("Bikin endpoint diskon.");
    expect(work).toContain("Jangan ubah harga.");
    expect(work).not.toContain("Giliran lu sebagai PM");

    const second = await t.turn("pm", decide({ action: "step", agentId: "qa", title: "Tes diskon", instructions: "Tes endpoint-nya.", uses: [2] }));
    expect(second).toContain("## Langkah 2: API diskon (be, selesai)\nEndpoint jadi: POST /discounts");
    expect(await t.turn("qa", "Lolos 5 dari 5")).toContain("Endpoint jadi: POST /discounts");
    await t.turn("pm", decide({ action: "done", summary: "Diskon jadi dan lolos tes." }));

    const { task: done, steps } = await t.view(task.id);
    expect(done).toMatchObject({ status: "done", result: "Diskon jadi dan lolos tes.", question: null, finishedAt: t.clock.t });
    expect(steps.map((s: any) => [s.seq, s.kind, s.agentId, s.status, s.uses])).toEqual([
      [1, "pm", "pm", "done", []], [2, "work", "be", "done", []], [3, "pm", "pm", "done", []], [4, "work", "qa", "done", [2]], [5, "pm", "pm", "done", []],
    ]);
    expect(steps[3].run.output).toBe("Lolos 5 dari 5");
    expect(await t.claim()).toBeNull();
    expect((await json(await t.call("GET", "/v1/tasks?label=backend&status=done"))).tasks).toHaveLength(1);
    expect((await json(await t.call("GET", "/v1/tasks?label=back"))).tasks).toEqual([]);
  });

  it("asks the user, waits, and goes on with the answer; also reopens a finished task", async () => {
    const t = await setup();
    const { id } = await t.add();
    expect((await t.call("POST", `/v1/tasks/${id}/reply`, { text: "cepetan" })).status).toBe(409);
    await t.turn("pm", decide({ action: "ask", question: "Diskon persen atau rupiah?" }));
    expect((await t.view(id)).task).toMatchObject({ status: "waiting", question: "Diskon persen atau rupiah?" });
    expect(await t.claim()).toBeNull();
    const replied = await t.call("POST", `/v1/tasks/${id}/reply`, { text: "Persen aja" });
    expect((await json(replied)).task).toMatchObject({ status: "queued", question: null });
    expect((await t.call("POST", `/v1/tasks/${id}/reply`, { text: "dobel" })).status).toBe(409);
    expect(await t.turn("pm", decide({ action: "done", summary: "ok" }))).toContain("Persen aja");

    await t.call("POST", `/v1/tasks/${id}/reply`, { text: "Tambahin tanggal berakhir" });
    expect((await t.view(id)).task).toMatchObject({ status: "queued", result: null, finishedAt: null });
    const prompt = await t.turn("pm", decide({ action: "fail", reason: "Gak bisa" }));
    expect(prompt).toContain("## Pesan dari user\nPersen aja");
    expect(prompt).toContain("# Pesan terbaru dari user\n\nTambahin tanggal berakhir");
    expect((await t.view(id)).task).toMatchObject({ status: "failed", error: "Gak bisa" });
  });

  it("tells the PM when work fails, and lets it decide", async () => {
    const t = await setup();
    const { id } = await t.add();
    await t.turn("pm", decide({ action: "step", agentId: "be", title: "API", instructions: "x" }));
    const c = await t.claim();
    await t.fail(c.run.id, "tes merah");
    const prompt = await t.turn("pm", decide({ action: "step", agentId: "be", title: "Benerin", instructions: "y", uses: [2] }));
    expect(prompt).toContain("(be, gagal)\nGAGAL: tes merah");
    expect((await t.view(id)).steps.map((s: any) => s.status)).toEqual(["done", "failed", "done", "running"]);
  });

  it("gives a confused PM the reason and another go, three times at most", async () => {
    const t = await setup();
    const { id } = await t.add();
    await t.turn("pm", "Beres bos!");
    expect(await t.turn("pm", decide({ action: "step", agentId: "hantu", title: "x", instructions: "x" }))).toContain("Gak ada blok ```dalang di jawaban");
    const third = await t.turn("pm", decide({ action: "step", agentId: "be", title: "x", instructions: "x", uses: [9] }));
    expect(third).toContain('Agent "hantu" gak ada');
    const { task, steps } = await t.view(id);
    expect(task).toMatchObject({ status: "failed" });
    expect(task.error).toContain("PM gagal 3 kali berturut-turut: uses cuma boleh");
    expect(steps).toHaveLength(3);
    // A reply starts over with a fresh count.
    await t.call("POST", `/v1/tasks/${id}/reply`, { text: "coba lagi" });
    await t.turn("pm", "hmm");
    expect((await t.view(id)).task.status).toBe("working");
  });

  it("survives a bridge that died in the middle of a step", async () => {
    const t = await setup();
    const { id } = await t.add({ stepTimeoutMinutes: 10 });
    await t.turn("pm", decide({ action: "step", agentId: "be", title: "API", instructions: "x" }));
    await t.claim(); // and then silence
    t.clock.t += 16 * 60_000;
    await t.claim(); // expires the run...
    const prompt = await t.turn("pm", decide({ action: "ask", question: "ulang?" })); // ...and the next poll moves the task on
    expect(prompt).toContain("GAGAL: Bridge gak ngabarin sampai batas waktu");
    expect((await t.view(id)).task.status).toBe("waiting");
  });

  it("picks up a run that was stored as finished while the task never moved", async () => {
    const t = await setup();
    const { id } = await t.add();
    const c = await t.claim();
    t.db.prepare("UPDATE runs SET status = 'succeeded', output = ? WHERE id = ?").run(decide({ action: "step", agentId: "be", title: "API", instructions: "x" }), c.run.id);
    expect((await t.claim())?.spec.agent.id).toBe("be");
    expect((await t.view(id)).steps).toHaveLength(2);
  });

  it("cancels: the running step is stopped, its late report changes nothing", async () => {
    const t = await setup();
    const bridge = await t.socketBridge();
    const { id } = await t.add();
    await t.turn("pm", decide({ action: "step", agentId: "be", title: "API", instructions: "x" }));
    const c = await t.claim();
    expect((await json(await t.call("POST", `/v1/tasks/${id}/cancel`))).task.status).toBe("cancelled");
    expect(bridge.socket.sent.map((f) => JSON.parse(f))).toContainEqual({ t: "stop", runId: c.run.id });
    const other = await t.add();
    expect(await t.claim()).toBeNull(); // the folders are still in use until that run really ends
    await t.fail(c.run.id, "Dihentikan");
    expect((await t.claim())?.run.source).toEqual({ type: "task", id: other.id });
    const v = await t.view(id);
    expect(v.task.status).toBe("cancelled");
    expect(v.steps.at(-1)).toMatchObject({ seq: 2, status: "cancelled" });
    expect((await t.call("POST", `/v1/tasks/${id}/cancel`)).status).toBe(409);
  });

  it("cancels a task that has not started", async () => {
    const t = await setup();
    const { id } = await t.add();
    await t.call("POST", `/v1/tasks/${id}/cancel`);
    expect(await t.claim()).toBeNull();
    expect((await t.view(id)).steps[0]).toMatchObject({ status: "cancelled", run: { status: "cancelled" } });
  });

  it("asks what next when the user stops just one step", async () => {
    const t = await setup();
    const { id } = await t.add();
    await t.turn("pm", decide({ action: "step", agentId: "be", title: "API", instructions: "x" }));
    const c = await t.claim();
    await t.call("POST", `/v1/runs/${c.run.id}/stop`);
    await t.fail(c.run.id, "Dihentikan");
    expect((await t.view(id)).task).toMatchObject({ status: "waiting", question: "Langkah 2 (API) lu hentiin. Lanjutnya gimana?" });
  });

  it("runs tasks that share a folder one at a time, by priority, and none while the project is paused", async () => {
    const t = await setup();
    await t.call("POST", "/v1/projects", { ...project, id: "konten", name: "Konten", folders: ["krb"] });
    const a = await t.add();
    t.clock.t += 1;
    const b = await t.add({ title: "B" });
    t.clock.t += 1;
    const c = await t.add({ title: "C", priority: "high" });
    const other = await t.add({ title: "lain", projectId: "konten" });

    const first = await t.claim();
    expect(first.run.source).toEqual({ type: "task", id: c.id }); // high priority first
    const second = await t.claim();
    expect(second.run.source).toEqual({ type: "task", id: other.id }); // another project is not held up
    expect(await t.claim()).toBeNull();

    await t.report(first.run.id, decide({ action: "step", agentId: "be", title: "x", instructions: "x" }));
    const work = await t.claim();
    expect(work.run.source).toEqual({ type: "task", id: c.id }); // C keeps its place between steps
    await t.report(work.run.id, "ok");
    await t.turn("pm", decide({ action: "ask", question: "?" })); // waiting gives the place away
    await t.call("PATCH", "/v1/projects/jusus", { status: "paused" });
    expect(await t.claim()).toBeNull();
    await t.call("PATCH", "/v1/projects/jusus", { status: "active" });
    expect((await t.claim()).run.source).toEqual({ type: "task", id: a.id });
    expect(await t.claim()).toBeNull(); // b waits for the same folders
    expect((await t.view(b.id)).task.status).toBe("queued");
  });

  it("locks folders across projects, also a folder inside another, and lets the rest run", async () => {
    const t = await setup();
    const ids: Record<string, string> = {};
    for (const [id, folders] of [["induk", ["krb"]], ["anak", ["krb/api"]], ["mirip", ["krb-pro"]], ["kosong", []]] as const) {
      await t.call("POST", "/v1/projects", { ...project, id, folders });
      ids[id] = (await t.add({ projectId: id })).id;
      t.clock.t += 1;
    }
    const first = await t.claim();
    const rest = [await t.claim(), await t.claim()];
    expect([first, ...rest].map((c) => c.run.source.id)).toEqual([ids.induk, ids.mirip, ids.kosong]);
    expect(await t.claim()).toBeNull();
    await t.report(first.run.id, decide({ action: "done", summary: "ok" }));
    expect((await t.claim()).run.source.id).toBe(ids.anak);
  });

  it("sends a work order with the task's own folders, minus those the project lost", async () => {
    const t = await setup();
    const a = await t.add({ folders: ["jusus-be"] });
    t.clock.t += 1;
    const b = await t.add({ folders: ["jusus-fe", "jusus-fe"] });
    expect(b.folders).toEqual(["jusus-fe"]);
    expect((await t.claim()).spec.workOrder).toEqual({ taskId: a.id, projectId: "jusus", folders: ["jusus-be"], readFolders: [] });
    await t.call("PATCH", "/v1/projects/jusus", { folders: ["jusus-be"] });
    expect((await t.claim()).spec.workOrder).toEqual({ taskId: b.id, projectId: "jusus", folders: [], readFolders: [] });
    expect((await t.call("POST", "/v1/tasks", { projectId: "jusus", title: "x", folders: ["krb"] })).status).toBe(400);
  });

  it("lets tasks that only read a folder run next to the one that changes it", async () => {
    const t = await setup();
    const app = (id: string, folders: string[]) => t.call("POST", "/v1/projects", { ...project, id, folders, readFolders: ["jusus-be"] });
    expect((await app("app-a", ["krb"])).status).toBe(201);
    expect((await app("app-b", ["krb-pro"])).status).toBe(201);
    const add = async (body: object) => (t.clock.t += 1, await t.add(body));
    const writer = await add({ folders: ["jusus-be"] });
    const a = await add({ projectId: "app-a" });
    const b = await add({ projectId: "app-b", folders: ["krb-pro", "jusus-be"] }); // this one needs to change it
    expect(b).toMatchObject({ folders: ["krb-pro", "jusus-be"], readFolders: [] });
    const first = await t.claim();
    expect(first.run.source.id).toBe(writer.id);
    const second = await t.claim();
    expect(second.spec.workOrder).toEqual({ taskId: a.id, projectId: "app-a", folders: ["krb"], readFolders: ["jusus-be"] });
    expect(second.spec.prompt).toContain("Folder yang cuma boleh dibaca: jusus-be");
    expect(await t.claim()).toBeNull(); // b waits for the writer, not for the reader
    await t.report(first.run.id, decide({ action: "done", summary: "ok" }));
    expect((await t.claim()).spec.workOrder).toMatchObject({ taskId: b.id, folders: ["krb-pro", "jusus-be"], readFolders: [] });
  });

  it("wants one choice per folder, and knows the folders to read too", async () => {
    const t = await setup();
    const patch = async (body: object) => (await t.call("PATCH", "/v1/projects/jusus", body)).status;
    expect(await patch({ readFolders: ["jusus-be"] })).toBe(400); // already one it may change
    expect(await patch({ readFolders: ["gak-ada"] })).toBe(400);
    expect(await patch({ folders: ["jusus-fe"], readFolders: ["jusus-be"] })).toBe(200);
    expect(await t.add()).toMatchObject({ folders: ["jusus-fe"], readFolders: ["jusus-be"] });
    expect((await t.call("POST", "/v1/tasks", { projectId: "jusus", title: "x", readFolders: ["krb"] })).status).toBe(400);
  });

  it("gives steps of a task only to a bridge with room for a workspace", async () => {
    const t = await setup();
    await t.add();
    expect((await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "mac-mini" })).status).toBe(204);
    expect(await t.claim(0)).toBeNull();
    await t.call("POST", "/v1/runs", { agentId: "be", prompt: "halo" });
    expect((await t.claim(0)).spec).toMatchObject({ workOrder: null, prompt: "halo" });
    const busy = async (busyProfiles: string[]) =>
      (await t.asBridge("POST", "/v1/bridge/claim", { runtime: "hermes", bridgeId: "mac-mini", taskSlots: 2, busyProfiles })).status;
    expect(await busy(["pm"])).toBe(204);
    expect(await busy(["backend-engineer"])).toBe(200);
  });

  it("keeps the folder list when a bridge reports without one", async () => {
    const t = await setup();
    await t.asBridge("POST", "/v1/bridge/heartbeat", { runtimes: ["hermes"], running: 1, concurrency: 4, startedAt: 1 });
    expect((await json(await t.call("GET", "/v1/bridges"))).bridges[0]).toMatchObject({ running: 1, folders: ["jusus-be", "jusus-fe", "krb", "krb/api", "krb-pro"] });
  });

  it("stops and asks after 30 steps without an answer from the user", async () => {
    const t = await setup();
    const { id } = await t.add();
    for (let i = 0; i < 15; i++) {
      await t.turn("pm", decide({ action: "step", agentId: "be", title: `langkah ${i}`, instructions: "x" }));
      await t.turn("be", "ok ".repeat(5_000));
    }
    expect((await t.view(id)).task).toMatchObject({ status: "waiting", question: "Udah 30 langkah dan belum beres. Mau diterusin?" });
    await t.call("POST", `/v1/tasks/${id}/reply`, { text: "terusin" });
    const c = await t.claim();
    expect(c.spec.prompt.length).toBeLessThanOrEqual(100_000);
    expect(c.spec.prompt).toContain('{"action":"done"');
  });

  it("validates input", async () => {
    const t = await setup();
    expect((await t.call("POST", "/v1/tasks", { title: "tanpa project" })).status).toBe(400);
    expect((await t.call("POST", "/v1/tasks", { projectId: "nope", title: "x" })).status).toBe(400);
    await t.call("PATCH", "/v1/projects/jusus", { status: "done" });
    expect((await t.call("POST", "/v1/tasks", { projectId: "jusus", title: "x" })).status).toBe(409);
    expect((await t.call("GET", "/v1/tasks/nope")).status).toBe(404);
    await t.call("PATCH", "/v1/projects/jusus", { status: "active" });
    const { id } = await t.add();
    expect((await t.call("PATCH", `/v1/tasks/${id}`, { status: "done" })).status).toBe(400);
    expect((await json(await t.call("PATCH", `/v1/tasks/${id}`, { priority: "low", labels: ["a"] }))).task).toMatchObject({ priority: "low", labels: ["a"], title: "Fitur diskon" });
  });
});

describe("readDecision", () => {
  it("takes the last block, json fences and bare JSON, and says what is wrong", () => {
    const done = { action: "done", summary: "s" };
    expect(readDecision(`\`\`\`dalang\n{"action":"ask","question":"?"}\n\`\`\`\n${decide(done)}`)).toEqual({ ok: true, decision: done });
    expect(readDecision(`\`\`\`json\n${JSON.stringify(done, null, 2)}\n\`\`\``).ok).toBe(true);
    expect(readDecision(JSON.stringify(done)).ok).toBe(true);
    expect(readDecision(decide({ action: "step", agentId: "be", title: "t", instructions: "jalanin:\n```bash\nls\n```\nlalu lapor" })).ok).toBe(true);
    expect(readDecision("```dalang\n{oops}\n```")).toMatchObject({ ok: false, why: expect.stringContaining("bukan JSON") });
    expect(readDecision(decide({ action: "step", title: "x" }))).toMatchObject({ ok: false, why: expect.stringContaining("agentId") });
    expect(readDecision(decide({ action: "hapus" })).ok).toBe(false);
  });
});

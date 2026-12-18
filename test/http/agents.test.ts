import { describe, expect, it } from "vitest";
import { MemoryAgentRepository } from "../../src/adapters/memory/agents.ts";
import { createApp } from "../../src/http/app.ts";

const TOKEN = "t".repeat(40);
let now = 1_000;
const makeApp = () =>
  createApp({ config: { DALANG_API_TOKEN: TOKEN }, agents: new MemoryAgentRepository(), clock: { now: () => now } });

const call = (app: ReturnType<typeof makeApp>, method: string, path: string, body?: unknown, token = TOKEN) =>
  app.request(path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });

const json = (r: Response): Promise<any> => r.json();

const pepen = { id: "pepen", name: "Pepen", role: "pm", profile: "pm", provider: "anthropic", model: "claude-opus-5-5" };

describe("HTTP /v1/agents", () => {
  it("health needs no token", async () => {
    const res = await makeApp().request("/health");
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ ok: true, service: "dalang-api" });
  });

  it("rejects a missing or wrong token", async () => {
    const app = makeApp();
    expect((await app.request("/v1/agents")).status).toBe(401);
    expect((await call(app, "GET", "/v1/agents", undefined, "x".repeat(40))).status).toBe(401);
  });

  it("creates with defaults, reads, lists", async () => {
    const app = makeApp();
    const created = await call(app, "POST", "/v1/agents", pepen);
    expect(created.status).toBe(201);
    expect((await json(created)).agent).toEqual({
      ...pepen, sop: "", runtime: "hermes", maxParallel: 1, budgetMonthlyUsd: null, status: "active", createdAt: 1_000, updatedAt: 1_000,
    });
    expect((await json(await call(app, "GET", "/v1/agents/pepen"))).agent.id).toBe("pepen");
    expect((await json(await call(app, "GET", "/v1/agents"))).agents).toHaveLength(1);
  });

  it("explains every invalid field", async () => {
    const res = await call(makeApp(), "POST", "/v1/agents", { ...pepen, id: "Pepen!", maxParallel: 0, budgetMonthlyUsd: 1.234 });
    expect(res.status).toBe(400);
    const { error } = await json(res);
    expect(error.code).toBe("invalid");
    expect(error.details.map((d: { field: string }) => d.field).sort()).toEqual(["budgetMonthlyUsd", "id", "maxParallel"]);
  });

  it("rejects a body that is not JSON", async () => {
    expect((await call(makeApp(), "POST", "/v1/agents", "{nope")).status).toBe(400);
  });

  it("returns 409 on a duplicate id", async () => {
    const app = makeApp();
    await call(app, "POST", "/v1/agents", pepen);
    expect((await call(app, "POST", "/v1/agents", pepen)).status).toBe(409);
  });

  it("patches fields, keeps id and createdAt, refuses unknown fields", async () => {
    const app = makeApp();
    await call(app, "POST", "/v1/agents", pepen);
    now = 2_000;
    const res = await call(app, "PATCH", "/v1/agents/pepen", { model: "claude-sonnet-5-5", maxParallel: 3, budgetMonthlyUsd: 40 });
    expect(res.status).toBe(200);
    expect((await json(res)).agent).toMatchObject({ id: "pepen", model: "claude-sonnet-5-5", maxParallel: 3, budgetMonthlyUsd: 40, createdAt: 1_000, updatedAt: 2_000 });
    expect((await call(app, "PATCH", "/v1/agents/pepen", { id: "other" })).status).toBe(400);
    expect((await call(app, "PATCH", "/v1/agents/nobody", { model: "x" })).status).toBe(404);
  });

  it("deletes", async () => {
    const app = makeApp();
    await call(app, "POST", "/v1/agents", pepen);
    expect((await call(app, "DELETE", "/v1/agents/pepen")).status).toBe(204);
    expect((await call(app, "GET", "/v1/agents/pepen")).status).toBe(404);
    expect((await call(app, "DELETE", "/v1/agents/pepen")).status).toBe(404);
  });
});

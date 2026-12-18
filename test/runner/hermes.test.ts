import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HermesRuntime, hermesArgs, parseStream } from "../../src/adapters/hermes/runtime.ts";
import type { RunSpec } from "../../src/core/run.ts";

const bin = join(import.meta.dirname, "../fixtures/fake-hermes.mjs");
const spec = (over: Partial<RunSpec> = {}): RunSpec => ({
  runId: "run-1",
  runtime: "hermes",
  agent: { id: "pepen", name: "Pepen", role: "pm", profile: "pm", provider: "anthropic", model: "claude-opus-5-5" },
  systemPrompt: "Kamu Pepen, role: pm.",
  prompt: "halo",
  timeoutMs: 10_000,
  ...over,
});

describe("hermesArgs", () => {
  it("picks the profile, model and provider per run", () => {
    expect(hermesArgs(spec())).toEqual([
      "-p", "pm", "chat", "-q", "halo", "--oneshot", "-Q", "--format", "stream-json", "--model", "claude-opus-5-5", "--provider", "anthropic",
    ]);
  });
  it("leaves -p out for the default profile", () => {
    expect(hermesArgs(spec({ agent: { ...spec().agent, profile: "default" } }))[0]).toBe("chat");
  });
});

describe("parseStream", () => {
  it("falls back to text chunks when there is no result event and skips junk lines", () => {
    expect(parseStream('noise\n{"type":"text","text":"a"}\n{bad json\n{"type":"text","text":"b"}\n')).toMatchObject({ answer: "ab", exitCode: null });
  });
});

describe("HermesRuntime", () => {
  const rt = new HermesRuntime({ bin });

  it("runs once, passes role/SOP in the env and reads answer, session, tokens, cost", async () => {
    const out = await rt.run(spec(), new AbortController().signal);
    expect(out.ok).toBe(true);
    const echoed = JSON.parse(out.output);
    expect(echoed.system).toBe("Kamu Pepen, role: pm.");
    expect(echoed.args).toContain("--model");
    expect(out).toMatchObject({ sessionId: "sess-1", tokens: { input_tokens: 120, output_tokens: 30 }, costUsd: 0.0042, error: null });
  });

  it("reports a failing hermes with its stderr", async () => {
    const out = await rt.run(spec({ prompt: "FAIL" }), new AbortController().signal);
    expect(out).toMatchObject({ ok: false, error: "model overloaded" });
  });

  it("kills a run past its timeout", async () => {
    const out = await rt.run(spec({ prompt: "SLEEP", timeoutMs: 300 }), new AbortController().signal);
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/batas waktu/);
  });

  it("stops when the runner stops", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const out = await rt.run(spec({ prompt: "SLEEP" }), ac.signal);
    expect(out).toMatchObject({ ok: false, error: "Dihentikan runner" });
  });

  it("reports a missing binary", async () => {
    const out = await new HermesRuntime({ bin: "/nope/hermes" }).run(spec(), new AbortController().signal);
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/Gagal jalanin hermes/);
  });
});

// Hermes as an AgentRuntime: one `hermes chat --oneshot` per run, on the machine Hermes lives on (the Mac mini).
// Role/SOP arrive in HERMES_EPHEMERAL_SYSTEM_PROMPT and the model in --model, so nothing in ~/.hermes changes
// and no gateway restart is needed when Dalang changes an agent.
import { spawn } from "node:child_process";
import type { AgentRuntime } from "../../core/ports.ts";
import type { RunOutcome, RunSpec } from "../../core/run.ts";

export interface HermesOptions {
  bin: string; // path to the hermes executable
  env?: NodeJS.ProcessEnv;
  /** Max bytes of stdout kept; Hermes streams JSON lines, the answer is in the last `result` event. */
  maxOutputBytes?: number;
}

export function hermesArgs(spec: RunSpec): string[] {
  const { profile, model, provider } = spec.agent;
  return [
    ...(profile === "default" ? [] : ["-p", profile]),
    "chat",
    "-q", spec.prompt,
    "--oneshot", "-Q",
    "--format", "stream-json",
    "--model", model,
    ...(provider ? ["--provider", provider] : []),
  ];
}

/** Reads Hermes' stream-json: `text` events carry pieces of the answer, the `result` event the final answer + usage. */
export function parseStream(stdout: string): { answer: string; sessionId: string | null; exitCode: number | null; tokens: Record<string, number>; costUsd: number | null } {
  let sessionId: string | null = null;
  let result: string | null = null;
  let exitCode: number | null = null;
  let tokens: Record<string, number> = {};
  let costUsd: number | null = null;
  const chunks: string[] = [];
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof ev.session_id === "string") sessionId = ev.session_id;
    if (ev.type === "text") chunks.push(String(ev.text ?? ""));
    if (ev.type === "result") {
      if (typeof ev.text === "string") result = ev.text;
      if (typeof ev.exit_code === "number") exitCode = ev.exit_code;
      if (ev.tokens && typeof ev.tokens === "object") {
        tokens = Object.fromEntries(Object.entries(ev.tokens).filter(([, v]) => Number.isInteger(v) && (v as number) >= 0)) as Record<string, number>;
      }
      const cost = ev.cost_usd ?? ev.estimated_cost_usd;
      if (typeof cost === "number" && cost >= 0) costUsd = cost;
    }
  }
  return { answer: result ?? chunks.join(""), sessionId, exitCode, tokens, costUsd };
}

export class HermesRuntime implements AgentRuntime {
  readonly kind = "hermes" as const;
  private readonly opts: HermesOptions;

  constructor(opts: HermesOptions) {
    this.opts = opts;
  }

  run(spec: RunSpec, signal: AbortSignal): Promise<RunOutcome> {
    const max = this.opts.maxOutputBytes ?? 4_000_000;
    return new Promise((resolve) => {
      const done = (o: Partial<RunOutcome> & { ok: boolean }) =>
        resolve({ output: "", error: null, sessionId: null, tokens: {}, costUsd: null, ...o });

      const timeout = AbortSignal.timeout(spec.timeoutMs);
      const stop = AbortSignal.any([signal, timeout]);
      let child;
      try {
        child = spawn(this.opts.bin, hermesArgs(spec), {
          env: { ...(this.opts.env ?? process.env), HERMES_EPHEMERAL_SYSTEM_PROMPT: spec.systemPrompt },
          stdio: ["ignore", "pipe", "pipe"],
          signal: stop,
          killSignal: "SIGTERM",
        });
      } catch (err) {
        return done({ ok: false, error: `Gagal jalanin hermes: ${(err as Error).message}` });
      }

      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (d: string) => {
        if (stdout.length < max) stdout += d;
      });
      child.stderr.setEncoding("utf8").on("data", (d: string) => {
        if (stderr.length < 20_000) stderr += d;
      });

      child.on("error", (err) => {
        if (stop.aborted) return; // reported on close
        done({ ok: false, error: `Gagal jalanin hermes: ${err.message}` });
      });
      child.on("close", (code) => {
        const parsed = parseStream(stdout);
        const base = { output: parsed.answer, sessionId: parsed.sessionId, tokens: parsed.tokens, costUsd: parsed.costUsd };
        if (timeout.aborted) return done({ ...base, ok: false, error: `Kelewat batas waktu ${Math.round(spec.timeoutMs / 60_000)} menit` });
        if (signal.aborted) return done({ ...base, ok: false, error: "Dihentikan runner" });
        const failed = code !== 0 || (parsed.exitCode ?? 0) !== 0 || !parsed.answer.trim();
        done({ ...base, ok: !failed, error: failed ? (stderr.trim() || parsed.answer.trim() || `exit ${code}`).slice(-20_000) : null });
      });
    });
  }
}

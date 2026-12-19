import { z } from "zod";
import { AgentId } from "./agent.ts";
import { ProjectId } from "./project.ts";

// UI labels (Indonesian): queued = Antre, running = Dikerjain, waiting = Nunggu lu, done = Selesai,
// failed = Gagal, cancelled = Batal. "waiting" is set by approvals (next stage).
export const TaskStatus = z.enum(["queued", "running", "waiting", "done", "failed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TERMINAL: readonly TaskStatus[] = ["done", "failed", "cancelled"];
export const isTerminal = (s: TaskStatus) => TERMINAL.includes(s);

const label = z.string().trim().min(1).max(40);

/** Body of POST /v1/projects/:id/tasks. */
export const NewTask = z.object({
  title: z.string().trim().min(1).max(200),
  brief: z.string().trim().max(50_000).default(""),
  labels: z.array(label).max(10).default([]),
  /** Defaults to the project's PM. */
  assigneeId: AgentId.optional(),
  /** Tasks of the same project that must be done first. */
  dependsOn: z.array(z.string().min(1).max(80)).max(20).default([]),
});
export type NewTask = z.output<typeof NewTask>;

/** Body of PATCH /v1/tasks/:id. Only while the task has not started. */
export const TaskPatch = z
  .object({
    title: z.string().trim().min(1).max(200),
    brief: z.string().trim().max(50_000),
    labels: z.array(label).max(10),
    assigneeId: AgentId,
  })
  .partial()
  .strict();

export const TaskFilter = z.object({
  projectId: ProjectId.optional(),
  status: TaskStatus.optional(),
  /** A task id, or "none" for top-level tasks only. */
  parentId: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type TaskFilter = z.output<typeof TaskFilter>;

export interface Task {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  brief: string;
  labels: string[];
  assigneeId: string;
  status: TaskStatus;
  result: string | null;
  error: string | null;
  note: string | null;
  rounds: number;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

/**
 * A PM splits a task by ending its answer with one fenced block:
 *
 * ```dalang
 * {"subtasks":[{"ref":"api","title":"...","brief":"...","assignee":"seno","labels":["Aplikasi"],"after":["desain"]}]}
 * ```
 *
 * `ref` names a subtask inside the block; `after` lists refs of the same block that must be done first. Plain text,
 * so it works the same on every runtime, and the agent needs no key to Dalang.
 */
export const PlanSubtask = z.object({
  ref: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, "huruf, angka, '-' atau '_', maks 40"),
  title: z.string().trim().min(1).max(200),
  brief: z.string().trim().max(20_000).default(""),
  assignee: AgentId,
  labels: z.array(label).max(10).default([]),
  after: z.array(z.string()).max(20).default([]),
});
export const Plan = z.object({ subtasks: z.array(PlanSubtask).min(1).max(20) });
export type Plan = z.output<typeof Plan>;

const BLOCK = /```dalang[ \t]*\r?\n([\s\S]*?)```/g;

/**
 * Finds the last ```dalang block in an agent's answer. Returns the answer without it, and the plan or the reason
 * it is not valid. No block: plan and error are both null.
 */
export function extractPlan(output: string): { text: string; plan: Plan | null; error: string | null } {
  const blocks = [...output.matchAll(BLOCK)];
  const last = blocks.at(-1);
  if (!last) return { text: output.trim(), plan: null, error: null };
  const text = (output.slice(0, last.index) + output.slice(last.index + last[0].length)).trim();
  let raw: unknown;
  try {
    raw = JSON.parse(last[1]!);
  } catch {
    return { text, plan: null, error: "Isi blok dalang bukan JSON yang valid" };
  }
  const parsed = Plan.safeParse(raw);
  if (!parsed.success) {
    return { text, plan: null, error: parsed.error.issues.map((i) => `${i.path.join(".") || "(blok)"}: ${i.message}`).join("; ") };
  }
  const refs = new Set<string>();
  for (const s of parsed.data.subtasks) {
    if (refs.has(s.ref)) return { text, plan: null, error: `ref "${s.ref}" dipakai dua kali` };
    refs.add(s.ref);
  }
  for (const s of parsed.data.subtasks) {
    for (const a of s.after) if (!refs.has(a)) return { text, plan: null, error: `"${s.ref}" nunggu "${a}", tapi "${a}" gak ada di blok` };
  }
  if (hasCycle(parsed.data)) return { text, plan: null, error: "Urutan subtugas muter (saling nunggu)" };
  return { text, plan: parsed.data, error: null };
}

function hasCycle(plan: Plan): boolean {
  const after = new Map(plan.subtasks.map((s) => [s.ref, s.after]));
  const state = new Map<string, 1 | 2>();
  const visit = (ref: string): boolean => {
    if (state.get(ref) === 2) return false;
    if (state.get(ref) === 1) return true;
    state.set(ref, 1);
    for (const a of after.get(ref) ?? []) if (visit(a)) return true;
    state.set(ref, 2);
    return false;
  };
  return plan.subtasks.some((s) => visit(s.ref));
}

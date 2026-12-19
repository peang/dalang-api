import { z } from "zod";
import { AgentId } from "./agent.ts";
import { Folders, Priority } from "./project.ts";
import type { Run } from "./run.ts";

/**
 * queued: waiting for its turn. working: the PM or an agent is on it. waiting: the user must answer `question`, or its pending
 * approvals when there is no question.
 */
export const TaskStatus = z.enum(["queued", "working", "waiting", "done", "failed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

const title = z.string().trim().min(1).max(200);
const labels = z.array(z.string().trim().min(1).max(40)).max(20);

/** Body of POST /v1/tasks. A task always has a project. */
export const NewTask = z.object({
  projectId: AgentId,
  title,
  description: z.string().trim().max(50_000).default(""),
  labels: labels.default([]),
  priority: Priority.default("normal"),
  /**
   * Which of the project's folders it may change, also one the project normally only reads. Default: the project's own.
   * Tasks that change the same folder run one after the other.
   */
  folders: Folders.optional(),
  /** Which of the project's folders it may only read. Default: the project's own. Reading never waits. */
  readFolders: Folders.optional(),
  /** Longest one step of work may take. */
  stepTimeoutMinutes: z.number().int().min(1).max(240).default(60),
});

/** Body of PATCH /v1/tasks/:id. What the task asks for is changed by replying to it, not by editing it. */
export const TaskPatch = z.object({ title, labels, priority: Priority }).partial().strict();

/** Body of POST /v1/tasks/:id/reply. */
export const TaskReply = z.object({ text: z.string().trim().min(1).max(50_000) });

export const TaskFilter = z.object({
  projectId: AgentId.optional(),
  status: TaskStatus.optional(),
  label: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type TaskFilter = z.output<typeof TaskFilter>;

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  labels: string[];
  folders: string[];
  readFolders: string[];
  priority: Priority;
  status: TaskStatus;
  question: string | null;
  result: string | null;
  error: string | null;
  stepTimeoutMs: number;
  /** The PM asks the user before going past this step, so a task never loops forever. */
  maxSeq: number;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface TaskStep {
  id: string;
  taskId: string;
  seq: number;
  kind: "pm" | "work";
  agentId: string;
  title: string;
  uses: number[];
  userInput: string | null;
  runId: string;
  status: "running" | "done" | "failed" | "cancelled";
  createdAt: number;
  finishedAt: number | null;
}

/** A step with its run: what was asked, what came out, what it cost. */
export type TaskStepView = TaskStep & { run: Run | null };

export const STEPS_PER_INPUT = 30;
export const PM_TIMEOUT_MS = 15 * 60_000;
/** PM turns in a row that failed or could not be read before the task fails. */
export const MAX_BAD_TURNS = 3;

const words = (max: number) => z.string().trim().min(1).max(max);

/** What the PM may decide at the end of a turn. Plain text in, plain text out, so any runtime can be a PM. */
export const PmDecision = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("step"),
    agentId: AgentId,
    title: words(200),
    instructions: words(50_000),
    uses: z.array(z.number().int().min(1)).max(50).default([]),
  }),
  z.object({ action: z.literal("ask"), question: words(5_000) }),
  z.object({ action: z.literal("done"), summary: words(20_000) }),
  z.object({ action: z.literal("fail"), reason: words(5_000) }),
]);
export type PmDecision = z.output<typeof PmDecision>;

/** Reads the decision from the last ```dalang block (or ```json, or a bare JSON answer). Returns why it can't otherwise. */
export function readDecision(text: string): { ok: true; decision: PmDecision } | { ok: false; why: string } {
  const blocks = [...text.matchAll(/^[ \t]*```(?:dalang|json)[ \t]*\n([\s\S]*?)\n[ \t]*```[ \t]*$/gm)].map((m) => m[1]!);
  const body = blocks.at(-1) ?? (/^\s*\{[\s\S]*\}\s*$/.test(text) ? text : null);
  if (body === null) return { ok: false, why: "Gak ada blok ```dalang di jawaban" };
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { ok: false, why: "Isi blok ```dalang bukan JSON yang valid" };
  }
  const parsed = PmDecision.safeParse(raw);
  if (parsed.success) return { ok: true, decision: parsed.data };
  return { ok: false, why: parsed.error.issues.map((i) => `${i.path.join(".") || "(isi)"}: ${i.message}`).join("; ") };
}

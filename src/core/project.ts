import { z } from "zod";
import { AgentId } from "./agent.ts";

// UI labels (Indonesian): idea = Ide, active = Jalan, paused = Tunda, done = Selesai.
export const ProjectStatus = z.enum(["idea", "active", "paused", "done"]);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

// UI labels: high = Tinggi, normal = Normal, low = Rendah. Decides which project's task starts first.
export const Priority = z.enum(["high", "normal", "low"]);
export type Priority = z.infer<typeof Priority>;

export const ProjectId = AgentId;

const usd = z.number().nonnegative().max(1_000_000).multipleOf(0.01, "maksimal 2 angka di belakang koma");

/** Body of POST /v1/projects. */
export const NewProject = z.object({
  id: ProjectId,
  name: z.string().trim().min(1).max(80),
  goal: z.string().trim().max(5_000).default(""),
  rules: z.string().trim().max(20_000).default(""),
  pmAgentId: AgentId,
  status: ProjectStatus.default("idea"),
  priority: Priority.default("normal"),
  budgetMonthlyUsd: usd.nullable().default(null),
});
export type NewProject = z.output<typeof NewProject>;

/** Body of PATCH /v1/projects/:id. */
export const ProjectPatch = z
  .object({
    name: z.string().trim().min(1).max(80),
    goal: z.string().trim().max(5_000),
    rules: z.string().trim().max(20_000),
    pmAgentId: AgentId,
    status: ProjectStatus,
    priority: Priority,
    budgetMonthlyUsd: usd.nullable(),
  })
  .partial()
  .strict();

export type Project = NewProject & { createdAt: number; updatedAt: number };

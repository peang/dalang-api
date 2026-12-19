import { z } from "zod";
import { AgentId } from "./agent.ts";

export const ProjectStatus = z.enum(["idea", "active", "paused", "done"]);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const Priority = z.enum(["high", "normal", "low"]);
export type Priority = z.infer<typeof Priority>;

/** A folder on the runtime's machine, by name. The bridge knows where it really is; Dalang never sends a path. */
const FolderName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/, "nama folder aja, tanpa path");

const fields = {
  name: z.string().trim().min(1).max(80),
  goal: z.string().trim().min(1).max(5_000),
  pmAgentId: AgentId,
  rules: z.string().max(50_000),
  folders: z.array(FolderName).max(30),
  status: ProjectStatus,
  priority: Priority,
  /** Tasks of one project share its folders, so by default they run one after the other. */
  maxParallelTasks: z.number().int().min(1).max(10),
};

/** Body of POST /v1/projects. */
export const NewProject = z.object({
  ...fields,
  id: AgentId, // same slug rule as agents
  rules: fields.rules.default(""),
  folders: fields.folders.default([]),
  status: fields.status.default("active"),
  priority: fields.priority.default("normal"),
  maxParallelTasks: fields.maxParallelTasks.default(1),
});
export type NewProject = z.output<typeof NewProject>;

/** Body of PATCH /v1/projects/:id. The id never changes. */
export const ProjectPatch = z.object(fields).partial().strict();

export const ProjectFilter = z.object({ status: ProjectStatus.optional() });
export type ProjectFilter = z.output<typeof ProjectFilter>;

export type Project = NewProject & { createdAt: number; updatedAt: number };

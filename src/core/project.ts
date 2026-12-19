import { z } from "zod";
import { AgentId } from "./agent.ts";
import type { ApprovalSettings } from "./approval.ts";

export const ProjectStatus = z.enum(["idea", "active", "paused", "done"]);
export type ProjectStatus = z.infer<typeof ProjectStatus>;

export const Priority = z.enum(["high", "normal", "low"]);
export type Priority = z.infer<typeof Priority>;

/**
 * A folder on the runtime's machine, by its name inside the one root the bridge works in, e.g. "fitrans" or
 * "arshakastudio/dalang-api". Where that root is, only the bridge knows. No leading dot, so no "..".
 */
export const FolderName = z.string().max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*){0,3}$/, "nama folder di dalam Works, misalnya arshakastudio/dalang-api");
export const Folders = z.array(FolderName).max(30).transform((f) => [...new Set(f)]);

const fields = {
  name: z.string().trim().min(1).max(80),
  goal: z.string().trim().min(1).max(5_000),
  pmAgentId: AgentId,
  rules: z.string().max(50_000),
  /** Folders its tasks may change. */
  folders: Folders,
  /** Folders its tasks may only read, unless a task asks to change one (`folders` of NewTask). */
  readFolders: Folders,
  status: ProjectStatus,
  priority: Priority,
};

/** Body of POST /v1/projects. */
export const NewProject = z.object({
  ...fields,
  id: AgentId, // same slug rule as agents
  rules: fields.rules.default(""),
  folders: fields.folders.default([]),
  readFolders: fields.readFolders.default([]),
  status: fields.status.default("active"),
  priority: fields.priority.default("normal"),
});
export type NewProject = z.output<typeof NewProject>;

/** Body of PATCH /v1/projects/:id. The id never changes. */
export const ProjectPatch = z.object(fields).partial().strict();

export const ProjectFilter = z.object({ status: ProjectStatus.optional() });
export type ProjectFilter = z.output<typeof ProjectFilter>;

/** `approvals` has its own route, because only a logged-in person may change it. */
export type Project = NewProject & { approvals: ApprovalSettings; createdAt: number; updatedAt: number };

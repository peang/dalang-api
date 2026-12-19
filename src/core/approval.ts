import { z } from "zod";
import { AgentId } from "./agent.ts";

/** Actions with consequences outside the project's folders. */
export const ACTION_KINDS = ["money", "publish", "release", "price", "delete"] as const;
export const ActionKind = z.enum(ACTION_KINDS);
export type ActionKind = z.infer<typeof ActionKind>;

export const ACTION_LABEL: Record<ActionKind, string> = {
  money: "keluar uang",
  publish: "posting atau kirim pesan ke orang lain",
  release: "rilis ke production",
  price: "ubah harga",
  delete: "hapus data",
};

export const ApprovalSetting = z.enum(["ask", "allow", "deny"]);
export type ApprovalSetting = z.infer<typeof ApprovalSetting>;
export type ApprovalSettings = Record<ActionKind, ApprovalSetting>;

/** Body of PATCH /v1/projects/:id/approvals: only the kinds that change. */
export const ApprovalSettingsPatch = z
  .object({ money: ApprovalSetting, publish: ApprovalSetting, release: ApprovalSetting, price: ApprovalSetting, delete: ApprovalSetting })
  .partial()
  .strict();

/** What is not set is asked. */
export const approvalSettings = (set: Partial<ApprovalSettings> = {}): ApprovalSettings =>
  Object.fromEntries(ACTION_KINDS.map((k) => [k, set[k] ?? "ask"])) as ApprovalSettings;

/**
 * pending: the user must answer; it never expires. approved: may happen once. used: it was let through.
 * cancelled: its task ended first.
 */
export const ApprovalStatus = z.enum(["pending", "approved", "rejected", "used", "cancelled"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

/** Body of POST /v1/bridge/runs/:id/actions. `content` is everything the action does: one different character is another action. */
export const ActionRequest = z.object({
  kind: ActionKind,
  title: z.string().trim().min(1).max(300),
  content: z.string().min(1).max(100_000),
});

/** Body of POST /v1/approvals/:id/decide. */
export const ApprovalDecision = z
  .object({ decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(5_000).optional() })
  .strict();

export const ApprovalFilter = z.object({
  status: ApprovalStatus.optional(),
  projectId: AgentId.optional(),
  taskId: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ApprovalFilter = z.output<typeof ApprovalFilter>;

export interface Approval {
  id: string;
  projectId: string;
  taskId: string;
  runId: string;
  agentId: string;
  kind: ActionKind;
  title: string;
  content: string;
  fingerprint: string;
  status: ApprovalStatus;
  /** Email of who answered. null: nobody yet, or the project's own setting decided. */
  decidedBy: string | null;
  reason: string | null;
  createdAt: number;
  decidedAt: number | null;
  usedAt: number | null;
}

/** allow: do it now, once. wait: the user was asked. deny: not here. `message` is for the agent. */
export type ActionAnswer = { decision: "allow" | "wait" | "deny"; approvalId: string | null; message: string };

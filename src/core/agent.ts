import { z } from "zod";

// Runtimes that can run an agent. One AgentRuntime adapter per kind (stage 2+); only Hermes exists today.
export const RUNTIMES = ["hermes"] as const;
export const RuntimeKind = z.enum(RUNTIMES);
export type RuntimeKind = z.infer<typeof RuntimeKind>;

export const AgentStatus = z.enum(["active", "paused"]);
export type AgentStatus = z.infer<typeof AgentStatus>;

export const AgentId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,39}$/, "huruf kecil, angka, dan '-', 2-40 karakter, diawali huruf");

const text = (max: number) => z.string().trim().min(1).max(max);
const usd = z.number().nonnegative().max(1_000_000).multipleOf(0.01, "maksimal 2 angka di belakang koma");

/** Body of POST /v1/agents. */
export const NewAgent = z.object({
  id: AgentId,
  name: text(60),
  role: text(60),
  sop: z.string().max(50_000).default(""),
  runtime: RuntimeKind.default("hermes"),
  profile: text(60),
  provider: text(60),
  model: text(120),
  maxParallel: z.number().int().min(1).max(50).default(1),
  budgetMonthlyUsd: usd.nullable().default(null),
  status: AgentStatus.default("active"),
});
export type NewAgent = z.output<typeof NewAgent>;

/** Body of PATCH /v1/agents/:id. The id never changes. */
export const AgentPatch = z
  .object({
    name: text(60),
    role: text(60),
    sop: z.string().max(50_000),
    runtime: RuntimeKind,
    profile: text(60),
    provider: text(60),
    model: text(120),
    maxParallel: z.number().int().min(1).max(50),
    budgetMonthlyUsd: usd.nullable(),
    status: AgentStatus,
  })
  .partial()
  .strict();
export type AgentPatch = z.output<typeof AgentPatch>;

export type Agent = NewAgent & { createdAt: number; updatedAt: number };

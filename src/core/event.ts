import { z } from "zod";

// Live progress of a run, the same shape for every runtime. The bridge maps its runtime's own stream onto these.
const id = z.string().max(200);
const name = z.string().max(200);
const big = (max: number) => z.string().max(max);

export const EventData = {
  /** The runtime session this run belongs to, as soon as the bridge knows it. */
  session: z.object({ sessionId: id }),
  /** A piece of the answer. Clients append the pieces in seq order. */
  text: z.object({ text: big(20_000) }),
  /** The agent started a tool. `input` is the tool's arguments as the runtime gave them. */
  tool: z.object({ id, name, input: z.unknown().optional() }),
  tool_result: z.object({ id, name, output: big(20_000), isError: z.boolean().default(false) }),
} as const;

export const RunEventType = z.enum(["session", "text", "tool", "tool_result"]);
export type RunEventType = z.infer<typeof RunEventType>;

export const RunEventIn = z
  .object({
    seq: z.number().int().min(1).max(10_000_000),
    type: RunEventType,
    data: z.record(z.string(), z.unknown()),
  })
  .transform((e, ctx) => {
    const parsed = EventData[e.type].safeParse(e.data);
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: `data ${e.type} gak valid` });
      return z.NEVER;
    }
    const data = parsed.data as Record<string, unknown>;
    if (JSON.stringify(data).length > 50_000) {
      ctx.addIssue({ code: "custom", message: "event kegedean" });
      return z.NEVER;
    }
    return { seq: e.seq, type: e.type, data };
  });
export type RunEventIn = z.output<typeof RunEventIn>;

export interface RunEvent extends RunEventIn {
  runId: string;
  at: number;
}

/** Last message of a run's event stream: the run is over. */
export interface RunEnd {
  status: string;
  output: string | null;
  error: string | null;
  sessionId: string | null;
}

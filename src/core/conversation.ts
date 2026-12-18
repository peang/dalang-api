import { z } from "zod";
import { AgentId } from "./agent.ts";

export const NewConversation = z.object({
  agentId: AgentId,
  title: z.string().trim().min(1).max(200).optional(),
});

export const NewMessage = z.object({
  text: z.string().trim().min(1).max(100_000),
  timeoutMinutes: z.number().int().min(1).max(240).default(30),
});

export const ConversationFilter = z.object({
  agentId: AgentId.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ConversationFilter = z.output<typeof ConversationFilter>;

export interface Conversation {
  id: string;
  agentId: string;
  title: string;
  sessionId: string | null;
  promptHash: string | null;
  createdAt: number;
  updatedAt: number;
}

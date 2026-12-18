import type { Agent } from "./agent.ts";

/** The system prompt section Dalang owns: who the agent is and its SOP. The runtime adds its own on top. */
export function buildSystemPrompt(agent: Pick<Agent, "name" | "role" | "sop">): string {
  const parts = [`Kamu ${agent.name}, role: ${agent.role}.`];
  if (agent.sop.trim()) parts.push(`## SOP\n${agent.sop.trim()}`);
  return parts.join("\n\n");
}

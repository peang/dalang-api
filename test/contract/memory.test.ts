import { MemoryAgentRepository } from "../../src/adapters/memory/agents.ts";
import { agentRepositoryContract } from "./agent-repository.ts";

agentRepositoryContract("memory", async () => new MemoryAgentRepository());

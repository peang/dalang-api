-- Org chart: one row per agent. Role and SOP live here (not in the runtime's profile) and are injected per run.
CREATE TABLE agents (
  id            TEXT PRIMARY KEY,          -- slug, e.g. "pepen"
  name          TEXT NOT NULL,             -- display name, e.g. "Pepen"
  role          TEXT NOT NULL,             -- e.g. "pm", "backend-engineer"
  sop           TEXT NOT NULL DEFAULT '',  -- markdown, put into the agent's system prompt
  runtime       TEXT NOT NULL,             -- which AgentRuntime adapter runs it: "hermes" for now
  profile       TEXT NOT NULL,             -- the runtime's own name for it (Hermes: `hermes -p <profile>`)
  provider      TEXT NOT NULL,             -- static per agent
  model         TEXT NOT NULL,
  max_parallel  INTEGER NOT NULL DEFAULT 1 CHECK (max_parallel >= 1),
  budget_cents  INTEGER CHECK (budget_cents IS NULL OR budget_cents >= 0), -- monthly hard stop; NULL = no limit
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_at    INTEGER NOT NULL,          -- unix ms
  updated_at    INTEGER NOT NULL
);

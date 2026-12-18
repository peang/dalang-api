-- One row per task Dalang hands to an agent. The runner on the runtime's machine claims queued rows,
-- runs them and reports back. Parallel limit per agent = agents.max_parallel, checked at claim time.
CREATE TABLE runs (
  id           TEXT PRIMARY KEY,
  agent_id     TEXT NOT NULL REFERENCES agents(id),
  prompt       TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  timeout_ms   INTEGER NOT NULL,
  runner_id    TEXT,                 -- which runner claimed it
  model        TEXT,                 -- model the run used (snapshot of the agent at claim time)
  output       TEXT,
  error        TEXT,
  session_id   TEXT,                 -- the runtime's own session id (Hermes session)
  tokens       TEXT,                 -- JSON object, e.g. {"input_tokens":1200,"output_tokens":300}
  cost_usd     REAL,                 -- NULL when the runtime did not report it
  created_at   INTEGER NOT NULL,
  started_at   INTEGER,
  expires_at   INTEGER,              -- started_at + timeout + grace; a running row past it is failed on the next claim
  finished_at  INTEGER
);
CREATE INDEX runs_status_created ON runs (status, created_at);
CREATE INDEX runs_agent_status ON runs (agent_id, status);

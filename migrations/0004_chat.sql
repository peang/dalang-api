-- Chat: a conversation is a thread with one agent. Each user message becomes a run (same queue, same parallel
-- limits). Every message of a conversation gets the same session key, so the runtime keeps the context.
CREATE TABLE conversations (
  id           TEXT PRIMARY KEY,
  agent_id     TEXT NOT NULL REFERENCES agents(id),
  title        TEXT NOT NULL,
  session_id   TEXT,                 -- runtime's own session id, as last reported (for display / debugging)
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX conversations_agent_updated ON conversations (agent_id, updated_at);

ALTER TABLE runs ADD COLUMN conversation_id TEXT REFERENCES conversations(id);
ALTER TABLE runs ADD COLUMN stop_requested_at INTEGER;
CREATE INDEX runs_conversation_created ON runs (conversation_id, created_at);
-- One message at a time per conversation: the runtime session never gets two turns at once.
CREATE UNIQUE INDEX runs_conversation_active ON runs (conversation_id) WHERE status IN ('queued', 'running');

-- Live progress of a run (text deltas, tool calls), numbered per run so a client can reconnect with ?after=seq.
CREATE TABLE run_events (
  run_id  TEXT NOT NULL REFERENCES runs(id),
  seq     INTEGER NOT NULL,
  type    TEXT NOT NULL,
  data    TEXT NOT NULL,           -- JSON
  at      INTEGER NOT NULL,
  PRIMARY KEY (run_id, seq)
);

-- Per action kind: 'ask' (also when missing), 'allow' or 'deny'. JSON object.
ALTER TABLE projects ADD COLUMN approvals TEXT NOT NULL DEFAULT '{}';

-- One row per risky action an agent tried. What gets approved is this exact action, once, not a permission.
CREATE TABLE approvals (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id),
  task_id      TEXT NOT NULL REFERENCES tasks(id),
  run_id       TEXT NOT NULL REFERENCES runs(id),  -- the step that tried it first
  agent_id     TEXT NOT NULL REFERENCES agents(id),
  kind         TEXT NOT NULL CHECK (kind IN ('money', 'publish', 'release', 'price', 'delete')),
  title        TEXT NOT NULL,                      -- one line for the user
  content      TEXT NOT NULL,                      -- everything the action does, never a key
  fingerprint  TEXT NOT NULL,                      -- SHA-256 of kind, title and content
  status       TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'used', 'cancelled')),
  decided_by   TEXT,                               -- email; NULL = the project's own setting decided
  reason       TEXT,
  created_at   INTEGER NOT NULL,
  decided_at   INTEGER,
  used_at      INTEGER                             -- when it was let through
);
CREATE INDEX approvals_status ON approvals (status, created_at);
CREATE INDEX approvals_task ON approvals (task_id, created_at);
-- Trying the same thing again while it waits does not ask twice.
CREATE UNIQUE INDEX approvals_pending ON approvals (task_id, fingerprint) WHERE status = 'pending';

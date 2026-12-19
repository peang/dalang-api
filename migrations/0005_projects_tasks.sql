-- A project is one business goal with one PM. Tasks always belong to a project.
CREATE TABLE projects (
  id                  TEXT PRIMARY KEY,          -- slug, e.g. "juragan-suspensi"
  name                TEXT NOT NULL,
  goal                TEXT NOT NULL,             -- what this project is for; given to every agent working on it
  pm_agent_id         TEXT NOT NULL REFERENCES agents(id),
  rules               TEXT NOT NULL DEFAULT '',  -- markdown, given to every agent working on it
  folders             TEXT NOT NULL DEFAULT '[]', -- JSON array of folder names on the runtime's machine, never paths
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('idea', 'active', 'paused', 'done')),
  priority            INTEGER NOT NULL DEFAULT 1 CHECK (priority IN (0, 1, 2)), -- 0 high, 1 normal, 2 low
  max_parallel_tasks  INTEGER NOT NULL DEFAULT 1 CHECK (max_parallel_tasks >= 1), -- tasks share the folders
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE tasks (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  title         TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  labels        TEXT NOT NULL DEFAULT '[]',      -- JSON array
  priority      INTEGER NOT NULL DEFAULT 1 CHECK (priority IN (0, 1, 2)),
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'working', 'waiting', 'done', 'failed', 'cancelled')),
  question      TEXT,                            -- what the user must answer, while status = 'waiting'
  result        TEXT,                            -- the PM's closing summary
  error         TEXT,
  step_timeout_ms INTEGER NOT NULL,
  max_seq       INTEGER NOT NULL,                -- the PM may not go past this step without asking the user
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  finished_at   INTEGER
);
CREATE INDEX tasks_project_status ON tasks (project_id, status);
CREATE INDEX tasks_created ON tasks (created_at);

-- What happened in a task, in order: the PM's turns and the work it handed out, one at a time. A step's result is its
-- run's output, so everything needed to go on lives here, not in an agent's memory.
CREATE TABLE task_steps (
  id            TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL REFERENCES tasks(id),
  seq           INTEGER NOT NULL,                -- 1, 2, 3... per task
  kind          TEXT NOT NULL CHECK (kind IN ('pm', 'work')),
  agent_id      TEXT NOT NULL REFERENCES agents(id),
  title         TEXT NOT NULL,
  uses          TEXT NOT NULL DEFAULT '[]',      -- JSON array of earlier seqs whose results this step got
  user_input    TEXT,                            -- the user's answer that started this PM turn
  run_id        TEXT NOT NULL UNIQUE,
  status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
  created_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  UNIQUE (task_id, seq)
);
CREATE INDEX task_steps_status ON task_steps (status);
-- One step at a time per task.
CREATE UNIQUE INDEX task_steps_active ON task_steps (task_id) WHERE status = 'running';

-- A run comes from a conversation or from a task, never both (neither = asked directly through the API).
ALTER TABLE runs ADD COLUMN task_id TEXT REFERENCES tasks(id) CHECK (task_id IS NULL OR conversation_id IS NULL);
CREATE INDEX runs_task ON runs (task_id);

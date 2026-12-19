-- A project is one business goal with one PM agent. Every task belongs to a project.
CREATE TABLE projects (
  id                  TEXT PRIMARY KEY,           -- slug, e.g. "jusus"
  name                TEXT NOT NULL,
  goal                TEXT NOT NULL DEFAULT '',
  rules               TEXT NOT NULL DEFAULT '',   -- sent to every agent working on the project
  pm_agent_id         TEXT NOT NULL REFERENCES agents(id),
  status              TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'active', 'paused', 'done')),
  priority            TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
  budget_monthly_usd  REAL,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);

-- A task goes to the project's PM by default. The PM may split it into subtasks (parent_id), which may wait on
-- each other (task_deps). Each attempt at a task is a run (runs.task_id).
CREATE TABLE tasks (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id),
  parent_id    TEXT REFERENCES tasks(id),
  title        TEXT NOT NULL,
  brief        TEXT NOT NULL DEFAULT '',
  labels       TEXT NOT NULL DEFAULT '[]',     -- JSON array of strings
  assignee_id  TEXT NOT NULL REFERENCES agents(id),
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting', 'done', 'failed', 'cancelled')),
  result       TEXT,
  error        TEXT,
  note         TEXT,                            -- one-off feedback for the next run (e.g. an invalid plan)
  rounds       INTEGER NOT NULL DEFAULT 0,      -- runs started since creation or the last manual retry
  created_by   TEXT NOT NULL,                   -- "irvan" or the agent id that planned it
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  finished_at  INTEGER
);
CREATE INDEX tasks_project_status ON tasks (project_id, status, created_at);
CREATE INDEX tasks_parent ON tasks (parent_id, created_at);

CREATE TABLE task_deps (
  task_id     TEXT NOT NULL REFERENCES tasks(id),
  depends_on  TEXT NOT NULL REFERENCES tasks(id),
  PRIMARY KEY (task_id, depends_on)
);
CREATE INDEX task_deps_depends_on ON task_deps (depends_on);

ALTER TABLE runs ADD COLUMN task_id TEXT REFERENCES tasks(id);
CREATE INDEX runs_task_created ON runs (task_id, created_at);
-- One attempt at a time per task.
CREATE UNIQUE INDEX runs_task_active ON runs (task_id) WHERE status IN ('queued', 'running');

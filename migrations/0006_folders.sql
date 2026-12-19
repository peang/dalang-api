-- Folder names each bridge offers, as it last reported them. Names only: where they are is the bridge's business.
ALTER TABLE bridges ADD COLUMN folders TEXT NOT NULL DEFAULT '[]';

-- The folders a task works in: a pick from its project's folders. Two tasks never work in the same folder at once,
-- also across projects, so the per-project limit is gone.
ALTER TABLE tasks ADD COLUMN folders TEXT NOT NULL DEFAULT '[]';
UPDATE tasks SET folders = (SELECT p.folders FROM projects p WHERE p.id = tasks.project_id);
ALTER TABLE projects DROP COLUMN max_parallel_tasks;

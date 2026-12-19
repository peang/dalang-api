-- Folders a project or task may read but not change. They are not locked: only tasks that change a folder queue for it.
ALTER TABLE projects ADD COLUMN read_folders TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN read_folders TEXT NOT NULL DEFAULT '[]';

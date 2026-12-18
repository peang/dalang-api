-- Last heartbeat of each runner, so Dalang knows a runner is alive even when there is no work.
CREATE TABLE runners (
  id           TEXT PRIMARY KEY,     -- RUNNER_ID, e.g. "mac-mini"
  runtimes     TEXT NOT NULL,        -- JSON array, e.g. ["hermes"]
  running      INTEGER NOT NULL,     -- tasks in flight at the last heartbeat
  concurrency  INTEGER NOT NULL,     -- max tasks at once on that machine
  version      TEXT,
  started_at   INTEGER NOT NULL,     -- when that runner process started
  last_seen_at INTEGER NOT NULL
);

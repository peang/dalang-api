-- Last heartbeat of each bridge, so Dalang knows a bridge is alive even when there is no work.
CREATE TABLE bridges (
  id           TEXT PRIMARY KEY,     -- BRIDGE_ID, e.g. "mac-mini"
  runtimes     TEXT NOT NULL,        -- JSON array, e.g. ["hermes"]
  running      INTEGER NOT NULL,     -- tasks in flight at the last heartbeat
  concurrency  INTEGER NOT NULL,     -- max tasks at once on that machine
  version      TEXT,
  started_at   INTEGER NOT NULL,     -- when that bridge process started
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE files (
  id TEXT PRIMARY KEY,
  message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id),
  kind TEXT NOT NULL,
  type TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  stored TEXT NOT NULL,
  size INTEGER NOT NULL,
  duration REAL,
  peaks TEXT,
  created_at INTEGER NOT NULL
);

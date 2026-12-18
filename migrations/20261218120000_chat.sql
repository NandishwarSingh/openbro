CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  client_id TEXT UNIQUE,
  author TEXT NOT NULL CHECK (author IN ('me', 'bro')),
  kind TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL DEFAULT '',
  reply_to INTEGER REFERENCES messages(id),
  status TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'phone',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX messages_created ON messages (created_at);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL
);

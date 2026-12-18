import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS = join(import.meta.dir, "..", "migrations");
const SESSION_DAYS = 30;
const DAY = 86_400_000;

export type Author = "me" | "bro";
export type Status = "sent" | "working" | "done" | "failed";

export type Message = {
  id: number;
  clientId: string | null;
  author: Author;
  kind: string;
  body: string;
  replyTo: number | null;
  status: Status;
  source: string;
  createdAt: number;
  updatedAt: number;
};

type Row = {
  id: number;
  client_id: string | null;
  author: Author;
  kind: string;
  body: string;
  reply_to: number | null;
  status: Status;
  source: string;
  created_at: number;
  updated_at: number;
};

const toMessage = (row: Row): Message => ({
  id: row.id,
  clientId: row.client_id,
  author: row.author,
  kind: row.kind,
  body: row.body,
  replyTo: row.reply_to,
  status: row.status,
  source: row.source,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");

export function openStore(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);

  const byId = db.query<Row, [number]>("SELECT * FROM messages WHERE id = ?");
  const byClient = db.query<Row, [string]>("SELECT * FROM messages WHERE client_id = ?");
  const insert = db.query<Row, [string | null, Author, string, string, number | null, Status, string, number, number]>(
    "INSERT INTO messages (client_id, author, kind, body, reply_to, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
  );
  const setStatus = db.query<Row, [Status, number, number]>("UPDATE messages SET status = ?, updated_at = ? WHERE id = ? RETURNING *");
  const latest = db.query<Row, [number]>("SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id");
  const older = db.query<Row, [number, number]>("SELECT * FROM (SELECT * FROM messages WHERE id < ? ORDER BY id DESC LIMIT ?) ORDER BY id");
  const since = db.query<Row, [number]>("SELECT * FROM messages WHERE created_at >= ? ORDER BY id");
  const unfinished = db.query<Row, []>("SELECT * FROM messages WHERE author = 'me' AND status IN ('sent', 'working') ORDER BY id");

  return {
    addMessage(fields: { clientId?: string | null; author: Author; kind?: string; body: string; replyTo?: number | null; status: Status; source?: string }) {
      const now = Date.now();
      return toMessage(insert.get(fields.clientId ?? null, fields.author, fields.kind ?? "text", fields.body, fields.replyTo ?? null, fields.status, fields.source ?? "phone", now, now)!);
    },
    setStatus(id: number, status: Status) {
      const row = setStatus.get(status, Date.now(), id);
      return row ? toMessage(row) : null;
    },
    message: (id: number) => {
      const row = byId.get(id);
      return row ? toMessage(row) : null;
    },
    messageByClientId: (clientId: string) => {
      const row = byClient.get(clientId);
      return row ? toMessage(row) : null;
    },
    page: (limit: number, before?: number) => (before ? older.all(before, limit) : latest.all(limit)).map(toMessage),
    since: (time: number) => since.all(time).map(toMessage),
    unfinished: () => unfinished.all().map(toMessage),

    newSession() {
      const secret = randomBytes(32).toString("base64url");
      const now = Date.now();
      db.query("INSERT INTO sessions (id, created_at, expires_at, seen_at) VALUES (?, ?, ?, ?)").run(hash(secret), now, now + SESSION_DAYS * DAY, now);
      return { secret, maxAge: SESSION_DAYS * 86_400 };
    },
    checkSession(secret: string) {
      if (!secret) return false;
      const now = Date.now();
      const row = db.query<{ expires_at: number }, [string]>("SELECT expires_at FROM sessions WHERE id = ?").get(hash(secret));
      if (!row || row.expires_at <= now) return false;
      db.query("UPDATE sessions SET seen_at = ? WHERE id = ?").run(now, hash(secret));
      return true;
    },
    endSession(secret: string) {
      db.query("DELETE FROM sessions WHERE id = ?").run(hash(secret));
    },
    close: () => db.close(),
  };
}

export type Store = ReturnType<typeof openStore>;

function migrate(db: Database) {
  db.run("CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const done = new Set(db.query<{ name: string }, []>("SELECT name FROM migrations").all().map((row) => row.name));
  for (const name of readdirSync(MIGRATIONS).filter((file) => /^\d{14}_[\w-]+\.sql$/.test(file)).sort()) {
    if (done.has(name)) continue;
    db.transaction(() => {
      db.run(readFileSync(join(MIGRATIONS, name), "utf8"));
      db.query("INSERT INTO migrations (name, applied_at) VALUES (?, ?)").run(name, Date.now());
    })();
  }
}

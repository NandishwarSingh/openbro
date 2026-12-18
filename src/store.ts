import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS = join(import.meta.dir, "..", "migrations");
const SESSION_DAYS = 30;
const DAY = 86_400_000;

export type Author = "me" | "bro";
export type Status = "sent" | "heard" | "working" | "done" | "failed";

export type FileInfo = {
  id: string;
  kind: string;
  type: string;
  name: string;
  size: number;
  duration: number | null;
  peaks: number[] | null;
  url: string;
};

export type StoredFile = FileInfo & { stored: string; messageId: number };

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
  file: FileInfo | null;
};

type FileRow = {
  id: string;
  message_id: number;
  kind: string;
  type: string;
  name: string;
  stored: string;
  size: number;
  duration: number | null;
  peaks: string | null;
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
  f_id: string | null;
  f_kind: string | null;
  f_type: string | null;
  f_name: string | null;
  f_size: number | null;
  f_duration: number | null;
  f_peaks: string | null;
};

const toFile = (row: FileRow): StoredFile => ({
  id: row.id,
  messageId: row.message_id,
  kind: row.kind,
  type: row.type,
  name: row.name,
  stored: row.stored,
  size: row.size,
  duration: row.duration,
  peaks: row.peaks ? row.peaks.split(",").map(Number) : null,
  url: `/api/files/${row.id}`,
});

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
  file: row.f_id
    ? { id: row.f_id, kind: row.f_kind!, type: row.f_type!, name: row.f_name!, size: row.f_size!, duration: row.f_duration, peaks: row.f_peaks ? row.f_peaks.split(",").map(Number) : null, url: `/api/files/${row.f_id}` }
    : null,
});

const SELECT = "SELECT m.*, f.id AS f_id, f.kind AS f_kind, f.type AS f_type, f.name AS f_name, f.size AS f_size, f.duration AS f_duration, f.peaks AS f_peaks FROM messages m LEFT JOIN files f ON f.message_id = m.id";

const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");

export function openStore(path: string) {
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");
  migrate(db);

  const byId = db.query<Row, [number]>(`${SELECT} WHERE m.id = ?`);
  const byClient = db.query<Row, [string]>(`${SELECT} WHERE m.client_id = ?`);
  const insert = db.query<{ id: number }, [string | null, Author, string, string, number | null, Status, string, number, number]>(
    "INSERT INTO messages (client_id, author, kind, body, reply_to, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
  );
  const setStatus = db.query<{ id: number }, [Status, number, number]>("UPDATE messages SET status = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ? RETURNING id");
  const setBody = db.query<{ id: number }, [string, number, number]>("UPDATE messages SET body = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ? RETURNING id");
  const latest = db.query<Row, [number]>(`SELECT * FROM (${SELECT} ORDER BY m.id DESC LIMIT ?) ORDER BY id`);
  const older = db.query<Row, [number, number]>(`SELECT * FROM (${SELECT} WHERE m.id < ? ORDER BY m.id DESC LIMIT ?) ORDER BY id`);
  const since = db.query<Row, [number]>(`${SELECT} WHERE m.created_at >= ? ORDER BY m.id`);
  const unfinished = db.query<Row, []>(`${SELECT} WHERE m.author = 'me' AND m.status IN ('sent', 'heard', 'working') ORDER BY m.id`);
  const insertFile = db.query("INSERT INTO files (id, message_id, kind, type, name, stored, size, duration, peaks, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const fileById = db.query<FileRow, [string]>("SELECT * FROM files WHERE id = ?");
  const reload = (row: { id: number } | null) => (row ? toMessage(byId.get(row.id)!) : null);

  return {
    addMessage(fields: { clientId?: string | null; author: Author; kind?: string; body: string; replyTo?: number | null; status: Status; source?: string; file?: { id: string; kind: string; type: string; name?: string; stored: string; size: number; duration?: number | null; peaks?: number[] | null } }) {
      const now = Date.now();
      return db.transaction(() => {
        const row = insert.get(fields.clientId ?? null, fields.author, fields.kind ?? "text", fields.body, fields.replyTo ?? null, fields.status, fields.source ?? "phone", now, now)!;
        const file = fields.file;
        if (file) insertFile.run(file.id, row.id, file.kind, file.type, file.name ?? "", file.stored, file.size, file.duration ?? null, file.peaks?.join(",") ?? null, now);
        return reload(row)!;
      })();
    },
    setStatus: (id: number, status: Status) => reload(setStatus.get(status, Date.now(), id)),
    setBody: (id: number, body: string) => reload(setBody.get(body, Date.now(), id)),
    file: (id: string) => {
      const row = fileById.get(id);
      return row ? toFile(row) : null;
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

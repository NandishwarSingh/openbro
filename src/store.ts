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
  width: number | null;
  height: number | null;
  url: string;
  previewUrl: string | null;
};

export type StoredFile = FileInfo & { stored: string; preview: string | null; text: string | null; messageId: number };

export type NewFile = { id: string; kind: string; type: string; name?: string; stored: string; size: number; duration?: number | null; peaks?: number[] | null; width?: number | null; height?: number | null; preview?: string | null; text?: string | null };

export type DraftStatus = "pending" | "sending" | "sent" | "failed" | "cancelled";
export type Draft = { id: number; messageId: number; to: string; jid: string; phone: string; text: string; status: DraftStatus; error: string | null; sentAt: number | null; createdAt: number };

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
  draft: { id: number; to: string; text: string; status: DraftStatus; error: string | null; sentAt: number | null } | null;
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
  width: number | null;
  height: number | null;
  preview: string | null;
  text: string | null;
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
  f_width: number | null;
  f_height: number | null;
  f_preview: string | null;
  d_id: number | null;
  d_to: string | null;
  d_text: string | null;
  d_status: DraftStatus | null;
  d_error: string | null;
  d_sent: number | null;
};

const peaksOf = (value: string | null) => (value ? value.split(",").map(Number) : null);

const toFile = (row: FileRow): StoredFile => ({
  id: row.id,
  messageId: row.message_id,
  kind: row.kind,
  type: row.type,
  name: row.name,
  stored: row.stored,
  preview: row.preview,
  text: row.text,
  size: row.size,
  duration: row.duration,
  peaks: peaksOf(row.peaks),
  width: row.width,
  height: row.height,
  url: `/api/files/${row.id}`,
  previewUrl: row.preview ? `/api/files/${row.id}/preview` : null,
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
    ? {
        id: row.f_id,
        kind: row.f_kind!,
        type: row.f_type!,
        name: row.f_name!,
        size: row.f_size!,
        duration: row.f_duration,
        peaks: peaksOf(row.f_peaks),
        width: row.f_width,
        height: row.f_height,
        url: `/api/files/${row.f_id}`,
        previewUrl: row.f_preview ? `/api/files/${row.f_id}/preview` : null,
      }
    : null,
  draft: row.d_id ? { id: row.d_id, to: row.d_to!, text: row.d_text!, status: row.d_status!, error: row.d_error, sentAt: row.d_sent } : null,
});

const SELECT = "SELECT m.*, f.id AS f_id, f.kind AS f_kind, f.type AS f_type, f.name AS f_name, f.size AS f_size, f.duration AS f_duration, f.peaks AS f_peaks, f.width AS f_width, f.height AS f_height, f.preview AS f_preview, d.id AS d_id, d.chat_name AS d_to, d.text AS d_text, d.status AS d_status, d.error AS d_error, d.sent_at AS d_sent FROM messages m LEFT JOIN files f ON f.message_id = m.id LEFT JOIN drafts d ON d.message_id = m.id";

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
  const insertFile = db.query("INSERT INTO files (id, message_id, kind, type, name, stored, size, duration, peaks, width, height, preview, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const fileById = db.query<FileRow, [string]>("SELECT * FROM files WHERE id = ?");
  const reload = (row: { id: number } | null) => (row ? toMessage(byId.get(row.id)!) : null);

  return {
    addMessage(fields: { clientId?: string | null; author: Author; kind?: string; body: string; replyTo?: number | null; status: Status; source?: string; file?: NewFile }) {
      const now = Date.now();
      return db.transaction(() => {
        const row = insert.get(fields.clientId ?? null, fields.author, fields.kind ?? "text", fields.body, fields.replyTo ?? null, fields.status, fields.source ?? "phone", now, now)!;
        const file = fields.file;
        if (file) insertFile.run(file.id, row.id, file.kind, file.type, file.name ?? "", file.stored, file.size, file.duration ?? null, file.peaks?.join(",") ?? null, file.width ?? null, file.height ?? null, file.preview ?? null, file.text ?? null, now);
        return reload(row)!;
      })();
    },
    setStatus: (id: number, status: Status) => reload(setStatus.get(status, Date.now(), id)),
    setBody: (id: number, body: string) => reload(setBody.get(body, Date.now(), id)),
    file: (id: string) => {
      const row = fileById.get(id);
      return row ? toFile(row) : null;
    },
    fileOf: (messageId: number) => {
      const row = db.query<FileRow, [number]>("SELECT * FROM files WHERE message_id = ?").get(messageId);
      return row ? toFile(row) : null;
    },
    setFileText: (id: string, text: string) => void db.query("UPDATE files SET text = ? WHERE id = ?").run(text, id),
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

    addDraft(messageId: number, chat: { name: string; jid: string; phone: string }, text: string) {
      const now = Date.now();
      db.query("INSERT INTO drafts (message_id, chat_name, chat_jid, phone, text, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)").run(messageId, chat.name, chat.jid, chat.phone, text, now, now);
      return reload({ id: messageId })!;
    },
    draft(id: number) {
      const row = db.query<{ id: number; message_id: number; chat_name: string; chat_jid: string; phone: string; text: string; status: DraftStatus; error: string | null; sent_at: number | null; created_at: number }, [number]>("SELECT * FROM drafts WHERE id = ?").get(id);
      return row ? ({ id: row.id, messageId: row.message_id, to: row.chat_name, jid: row.chat_jid, phone: row.phone, text: row.text, status: row.status, error: row.error, sentAt: row.sent_at, createdAt: row.created_at } satisfies Draft) : null;
    },
    pendingDraft(maxAge: number) {
      const row = db.query<{ id: number }, [number]>("SELECT id FROM drafts WHERE status = 'pending' AND created_at >= ? ORDER BY id DESC LIMIT 1").get(Date.now() - maxAge);
      return row ? this.draft(row.id) : null;
    },
    claimDraft(id: number, maxAge: number) {
      const now = Date.now();
      return Boolean(db.query("UPDATE drafts SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'pending' AND created_at >= ? RETURNING id").get(now, id, now - maxAge));
    },
    setDraft(id: number, status: DraftStatus, fields: { error?: string | null; sentAt?: number | null } = {}) {
      const now = Date.now();
      const row = db.query<{ message_id: number }, [DraftStatus, string | null, number | null, number, number]>("UPDATE drafts SET status = ?, error = ?, sent_at = ?, updated_at = ? WHERE id = ? RETURNING message_id").get(status, fields.error ?? null, fields.sentAt ?? null, now, id);
      if (!row) return null;
      return reload(db.query<{ id: number }, [number, number]>("UPDATE messages SET updated_at = MAX(?, updated_at + 1) WHERE id = ? RETURNING id").get(now, row.message_id));
    },

    savePush(subscription: { endpoint: string; p256dh: string; auth: string }) {
      db.query("INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, failures = 0").run(subscription.endpoint, subscription.p256dh, subscription.auth, Date.now());
    },
    pushes: () => db.query<{ endpoint: string; p256dh: string; auth: string }, []>("SELECT endpoint, p256dh, auth FROM push_subscriptions").all(),
    dropPush: (endpoint: string) => void db.query("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint),
    pushed(endpoint: string, ok: boolean) {
      if (ok) db.query("UPDATE push_subscriptions SET sent_at = ?, failures = 0 WHERE endpoint = ?").run(Date.now(), endpoint);
      else db.query("UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = ?").run(endpoint);
      db.query("DELETE FROM push_subscriptions WHERE failures >= 10").run();
    },

    addPasskey(passkey: { id: string; publicKey: string; signCount: number; name: string }) {
      db.query("INSERT INTO passkeys (id, public_key, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?)").run(passkey.id, passkey.publicKey, passkey.signCount, passkey.name, Date.now());
    },
    passkey: (id: string) => db.query<{ id: string; publicKey: string; signCount: number }, [string]>("SELECT id, public_key AS publicKey, sign_count AS signCount FROM passkeys WHERE id = ?").get(id),
    usedPasskey: (id: string, signCount: number) => void db.query("UPDATE passkeys SET sign_count = ?, used_at = ? WHERE id = ?").run(signCount, Date.now(), id),
    passkeyCount: () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM passkeys").get()!.n,

    newPairingCode() {
      const code = String(randomBytes(4).readUInt32BE(0) % 100_000_000).padStart(8, "0");
      db.query("DELETE FROM pairing_codes").run();
      db.query("INSERT INTO pairing_codes (hash, expires_at) VALUES (?, ?)").run(hash(code), Date.now() + 10 * 60_000);
      return code;
    },
    usePairingCode(code: string) {
      const now = Date.now();
      db.query("DELETE FROM pairing_codes WHERE expires_at <= ? OR attempts >= 5").run(now);
      const used = db.query<{ hash: string }, [string]>("DELETE FROM pairing_codes WHERE hash = ? RETURNING hash").get(hash(code));
      if (used) return true;
      db.query("UPDATE pairing_codes SET attempts = attempts + 1").run();
      return false;
    },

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

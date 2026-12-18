import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const APPLE_EPOCH = 978_307_200;
const REAL_TYPES = "0,1,2,3,7,8,11,14,15";
const VERIFY_FOR = 15_000;

export type WhatsAppChat = { name: string; jid: string; phone: string };
export type Found = { chat: WhatsAppChat } | { choices: string[] } | { none: true };
export type Run = (command: string[]) => Promise<void>;

const defaultFolder = () => join(process.env.HOME ?? "", "Library/Group Containers/group.net.whatsapp.WhatsApp.shared");

async function defaultRun(command: string[]) {
  const child = Bun.spawn(command, { stdout: "ignore", stderr: "pipe" });
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command[0]} ${code}: ${(await new Response(child.stderr).text()).slice(0, 200)}`);
}

export function createWhatsApp({ folder = defaultFolder(), run = defaultRun, settle = 1800, poll = 700 }: { folder?: string; run?: Run; settle?: number; poll?: number } = {}) {
  function snapshot<T>(read: (db: Database) => T): T | null {
    if (!existsSync(join(folder, "ChatStorage.sqlite"))) return null;
    const dir = mkdtempSync(join(tmpdir(), "openbro-wa-"));
    try {
      for (const name of ["ChatStorage", "LID"]) {
        for (const ext of ["", "-wal", "-shm"]) {
          const source = join(folder, `${name}.sqlite${ext}`);
          if (existsSync(source)) copyFileSync(source, join(dir, `${name}.sqlite${ext}`));
        }
      }
      const db = new Database(join(dir, "ChatStorage.sqlite"), { readonly: true });
      try {
        if (existsSync(join(dir, "LID.sqlite"))) db.run(`ATTACH '${join(dir, "LID.sqlite").replace(/'/g, "''")}' AS lid`);
        return read(db);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const CHATS = `
    SELECT s.ZPARTNERNAME AS name, s.ZCONTACTJID AS jid,
      COALESCE((SELECT a.ZPHONENUMBER FROM lid.ZWAZACCOUNT a WHERE a.ZIDENTIFIER = s.ZCONTACTJID LIMIT 1),
               CASE WHEN s.ZCONTACTJID LIKE '%@s.whatsapp.net' THEN substr(s.ZCONTACTJID, 1, instr(s.ZCONTACTJID, '@') - 1) END) AS phone,
      (SELECT max(m.ZMESSAGEDATE) FROM ZWAMESSAGE m WHERE m.ZCHATSESSION = s.Z_PK AND m.ZMESSAGETYPE IN (${REAL_TYPES})) AS last
    FROM ZWACHATSESSION s
    WHERE s.ZSESSIONTYPE = 0 AND COALESCE(s.ZREMOVED, 0) = 0 AND s.ZPARTNERNAME IS NOT NULL
      AND (s.ZCONTACTJID LIKE '%@lid' OR s.ZCONTACTJID LIKE '%@s.whatsapp.net')`;

  function recentChats(limit = 25) {
    return (
      snapshot((db) =>
        db
          .query<{ name: string; jid: string; phone: string | null }, [number]>(`SELECT * FROM (${CHATS}) WHERE phone IS NOT NULL AND last IS NOT NULL ORDER BY last DESC LIMIT ?`)
          .all(limit)
          .map(({ name, jid, phone }) => ({ name: name.trim(), jid, phone: phone! })),
      ) ?? []
    );
  }

  function findChat(wanted: string): Found {
    const all =
      snapshot((db) => db.query<{ name: string; jid: string; phone: string | null; last: number | null }, []>(`${CHATS}`).all()) ?? [];
    const usable = all.filter((chat) => chat.phone && /^\d{8,15}$/.test(chat.phone)).map((chat) => ({ name: chat.name.trim(), jid: chat.jid, phone: chat.phone!, last: chat.last ?? 0 }));
    const target = wanted.trim().toLowerCase();
    const exact = usable.filter((chat) => chat.name.toLowerCase() === target);
    const pool = exact.length ? exact : usable.filter((chat) => chat.name.toLowerCase().includes(target));
    if (pool.length === 1) return { chat: { name: pool[0].name, jid: pool[0].jid, phone: pool[0].phone } };
    if (pool.length === 0) return { none: true };
    return { choices: pool.sort((a, b) => b.last - a.last).slice(0, 5).map((chat) => chat.name) };
  }

  function sentSince(jid: string, text: string, since: number) {
    return (
      snapshot((db) =>
        db
          .query<{ at: number }, [string, string, number]>(
            `SELECT m.ZMESSAGEDATE + ${APPLE_EPOCH} AS at FROM ZWAMESSAGE m JOIN ZWACHATSESSION s ON s.Z_PK = m.ZCHATSESSION
             WHERE s.ZCONTACTJID = ? AND m.ZISFROMME = 1 AND m.ZTEXT = ? AND m.ZMESSAGEDATE + ${APPLE_EPOCH} >= ? ORDER BY m.ZMESSAGEDATE DESC LIMIT 1`,
          )
          .get(jid, text, since / 1000 - 5),
      ) ?? null
    );
  }

  async function send(chat: WhatsAppChat, text: string) {
    if (!/^\d{8,15}$/.test(chat.phone)) throw new Error("that chat has no phone number");
    const started = Date.now();
    await run(["open", `whatsapp://send?phone=${chat.phone}&text=${encodeURIComponent(text)}`]);
    await Bun.sleep(settle);
    await run(["osascript", "-e", 'tell application "WhatsApp" to activate', "-e", "delay 0.4", "-e", 'tell application "System Events" to key code 36']);
    for (let waited = 0; waited < VERIFY_FOR; waited += poll) {
      await Bun.sleep(poll);
      const found = sentSince(chat.jid, text, started);
      if (found) return { at: Math.round(found.at * 1000) };
    }
    throw new Error("WhatsApp didn't show the message as sent");
  }

  return { recentChats, findChat, send, available: () => existsSync(join(folder, "ChatStorage.sqlite")) };
}

export type WhatsApp = ReturnType<typeof createWhatsApp>;

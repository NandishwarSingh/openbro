import { expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { isConfirm } from "../src/chat";
import { openStore } from "../src/store";
import type { WhatsApp, WhatsAppChat } from "../src/whatsapp";

const HOST = "openbro.example";
const CHATS: WhatsAppChat[] = [
  { name: "Shruti S", jid: "111@lid", phone: "911111111111" },
  { name: "Rohan Mehta", jid: "222@lid", phone: "912222222222" },
  { name: "Rohan Gupta", jid: "333@lid", phone: "913333333333" },
];

function fakeWhatsApp({ available = true, fail = false } = {}) {
  const sent: { to: string; text: string }[] = [];
  const whatsapp: WhatsApp = {
    available: () => available,
    recentChats: () => CHATS,
    findChat(wanted) {
      const target = wanted.toLowerCase();
      const exact = CHATS.filter((chat) => chat.name.toLowerCase() === target);
      const pool = exact.length ? exact : CHATS.filter((chat) => chat.name.toLowerCase().includes(target));
      if (pool.length === 1) return { chat: pool[0] };
      return pool.length ? { choices: pool.map((chat) => chat.name) } : { none: true };
    },
    async send(chat, text) {
      if (fail) throw new Error("WhatsApp didn't show the message as sent");
      sent.push({ to: chat.name, text });
      return { at: Date.now() };
    },
  };
  return { whatsapp, sent };
}

function setup(options: { available?: boolean; fail?: boolean } = {}) {
  const store = openStore(":memory:");
  const { whatsapp, sent } = fakeWhatsApp(options);
  const prompts: string[] = [];
  const app = createApp({
    token: "t".repeat(64),
    store,
    files: mkdtempSync(join(tmpdir(), "openbro-drafts-")),
    origins: [],
    turnsPerMinute: 1000,
    whatsapp,
    speak: async () => new Response("audio", { headers: { "content-type": "text/plain" } }),
    hear: async () => "हाँ भेज दो",
    think: async (prompt) => {
      const text = typeof prompt === "string" ? prompt : "";
      prompts.push(text);
      const asked = text.split("Me now: ").pop() ?? "";
      const to = asked.match(/^(\w+(?: \w)?) ko bol (.+)$/);
      if (to) return `<reply>${to[1]} ko ye bhejun? "${to[2]}" bol "haan bhej".</reply>\n<send to="${to[1]}">${to[2]}</send>`;
      return `<reply>theek hai: ${asked}</reply>`;
    },
  });
  const session = store.newSession().secret;
  const handle = async (request: Request) => (await app.fetch(request)) as Response;
  const say = async (text: string) => {
    await handle(new Request(`http://${HOST}/api/messages`, { method: "POST", headers: { host: HOST, origin: `https://${HOST}`, cookie: `openbro_session=${session}`, "content-type": "application/json" }, body: JSON.stringify({ clientId: crypto.randomUUID(), text }) }));
    for (let i = 0; i < 300 && !app.chat.idle(); i++) await Bun.sleep(2);
  };
  const messages = async () => (await (await handle(new Request(`http://${HOST}/api/messages?limit=100`, { headers: { host: HOST, cookie: `openbro_session=${session}` } }))).json()).messages;
  const lastDraft = async () => (await messages()).filter((m: { draft: unknown }) => m.draft).at(-1)?.draft;
  const button = (id: number, action: "send" | "cancel", origin = `https://${HOST}`) => handle(new Request(`http://${HOST}/api/drafts/${id}/${action}`, { method: "POST", headers: { host: HOST, origin, cookie: `openbro_session=${session}` } }));
  return { app, store, sent, prompts, say, messages, lastDraft, button, handle, session };
}

test("knows a yes from anything else", () => {
  for (const yes of ["haan bhej", "Haan bhej de", "bhej do", "haan ji bhej do", "ok send it", "हाँ भेज दो", "हां भेज", "yes send", "Haan, bhej!", "bhej"]) expect(`${yes}: ${isConfirm(yes)}`).toBe(`${yes}: true`);
  for (const no of ["haan", "nahi", "ruk", "bhej mat", "haan bhej but change it to 6", "mat bhej", "send nudes to rohan", "ok", "haan theek hai"]) expect(`${no}: ${isConfirm(no)}`).toBe(`${no}: false`);
});

test("a draft goes out only after a separate haan bhej, with the exact text to the right chat", async () => {
  for (const yes of ["haan bhej", "Haan bhej de", "bhej do", "haan ji bhej do", "ok send it", "हाँ भेज दो", "हां भेज", "yes send", "Haan, bhej!"]) {
    const t = setup();
    await t.say("Shruti ko bol main 5 baje aaunga");
    expect(t.sent).toEqual([]);
    expect(await t.lastDraft()).toMatchObject({ to: "Shruti S", text: "main 5 baje aaunga", status: "pending" });
    await t.say(yes);
    expect(t.sent).toEqual([{ to: "Shruti S", text: "main 5 baje aaunga" }]);
    expect(await t.lastDraft()).toMatchObject({ status: "sent" });
    expect((await t.messages()).at(-1).body).toBe("Bhej diya Shruti S ko.");
  }
});

test("anything other than haan bhej cancels the draft and is answered normally", async () => {
  for (const other of ["nahi", "ruk", "haan", "bhej mat", "haan bhej but change it to 6"]) {
    const t = setup();
    await t.say("Shruti ko bol main 5 baje aaunga");
    await t.say(other);
    expect(t.sent).toEqual([]);
    expect(await t.lastDraft()).toMatchObject({ status: "cancelled" });
    expect((await t.messages()).at(-1).body).toBe(`theek hai: ${other}`);
    await t.say("haan bhej");
    expect(t.sent).toEqual([]);
  }
});

test("haan bhej with nothing waiting, a stale draft, or said twice sends nothing extra", async () => {
  const t = setup();
  await t.say("haan bhej");
  expect(t.sent).toEqual([]);
  await t.say("Shruti ko bol kal milte hain");
  await t.say("haan bhej");
  await t.say("haan bhej");
  expect(t.sent).toEqual([{ to: "Shruti S", text: "kal milte hain" }]);

  const stale = setup();
  setSystemTime(new Date(Date.now() - 16 * 60_000));
  await stale.say("Shruti ko bol purani baat");
  setSystemTime();
  await stale.say("haan bhej");
  expect(stale.sent).toEqual([]);
});

test("the Haan bhej button sends once, Cancel stops it, and other sites can't press them", async () => {
  const t = setup();
  await t.say("Shruti ko bol button se");
  const draft = await t.lastDraft();
  expect((await t.button(draft.id, "send", "https://evil.example")).status).toBe(403);
  expect(t.sent).toEqual([]);
  expect((await t.button(draft.id, "send")).status).toBe(200);
  expect((await t.button(draft.id, "send")).status).toBe(404);
  expect(t.sent).toEqual([{ to: "Shruti S", text: "button se" }]);

  const c = setup();
  await c.say("Shruti ko bol cancel karna");
  const other = await c.lastDraft();
  expect((await c.button(other.id, "cancel")).status).toBe(204);
  await c.say("haan bhej");
  expect(c.sent).toEqual([]);
  expect(await c.lastDraft()).toMatchObject({ status: "cancelled" });
});

test("an unclear or unknown name makes no draft and asks instead", async () => {
  const t = setup();
  await t.say("Rohan ko bol chal");
  expect(await t.lastDraft()).toBeUndefined();
  expect((await t.messages()).at(-1).body).toContain("WhatsApp pe kaunsa: Rohan Mehta, Rohan Gupta?");
  await t.say("Zoya ko bol hi");
  expect(await t.lastDraft()).toBeUndefined();
  expect((await t.messages()).at(-1).body).toContain('"Zoya" naam ka chat nahi mila');
  await t.say("haan bhej");
  expect(t.sent).toEqual([]);
});

test("a failed send is marked failed and said, and without WhatsApp nothing is drafted", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const t = setup({ fail: true });
  await t.say("Shruti ko bol fail hoga");
  await t.say("haan bhej");
  expect(await t.lastDraft()).toMatchObject({ status: "failed", error: "WhatsApp didn't show the message as sent" });
  expect((await t.messages()).at(-1).body).toStartWith("Shruti S ko nahi gaya");
  const off = setup({ available: false });
  await off.say("Shruti ko bol hello");
  expect(await off.lastDraft()).toBeUndefined();
  expect((await off.messages()).at(-1).body).toContain("WhatsApp is Mac pe linked nahi hai");
  quiet.mockRestore();
});

test("the brain only sees the chat list when I'm asking to message someone", async () => {
  const t = setup();
  await t.say("aaj mausam kaisa hai");
  await t.say("Shruti ko bol hi");
  expect(t.prompts[0]).not.toContain("WhatsApp chats you can message");
  expect(t.prompts[1]).toContain("WhatsApp chats you can message, most recent first: Shruti S, Rohan Mehta, Rohan Gupta.");
});

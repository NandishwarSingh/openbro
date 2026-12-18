import { expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { withoutEmoji } from "../src/chat";
import { openStore, type Store } from "../src/store";

const token = "t".repeat(64);
const HOST = "openbro.example";

function setup({ store = openStore(":memory:"), think = async (prompt: string) => `जवाब: ${prompt.split("Me now: ").pop()}`, turnsPerMinute = 200 }: { store?: Store; think?: (prompt: string) => Promise<string>; turnsPerMinute?: number } = {}) {
  const prompts: string[] = [];
  const app = createApp({
    token,
    store,
    turnsPerMinute,
    speak: async () => new Response("audio"),
    hear: async () => "",
    think: async (prompt) => {
      prompts.push(prompt);
      return think(prompt);
    },
  });
  const handle = async (request: Request) => (await app.fetch(request)) as Response;
  return { app, store, handle, prompts };
}

function request(path: string, { method = "GET", body, session, origin = `https://${HOST}`, headers = {} }: { method?: string; body?: unknown; session?: string; origin?: string | null; headers?: Record<string, string> } = {}) {
  const all: Record<string, string> = { host: HOST, ...headers };
  if (origin) all.origin = origin;
  if (session) all.cookie = `other=1; openbro_session=${session}`;
  if (body !== undefined) all["content-type"] = "application/json";
  return new Request(`http://${HOST}${path}`, { method, headers: all, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function signIn(handle: (request: Request) => Promise<Response>) {
  const response = await handle(request("/api/session", { method: "POST", body: { token } }));
  expect(response.status).toBe(204);
  return response.headers.get("set-cookie")!.match(/openbro_session=([^;]+)/)![1];
}

async function settle(app: ReturnType<typeof setup>["app"]) {
  for (let i = 0; i < 200 && !app.chat.idle(); i++) await Bun.sleep(2);
}

const clientId = () => crypto.randomUUID();

test("signs in with the token into an HttpOnly, SameSite=Strict session cookie", async () => {
  const { handle } = setup();
  expect((await handle(request("/api/session", { method: "POST", body: { token: "wrong" } }))).status).toBe(401);
  expect((await handle(request("/api/session", { method: "POST", body: { token }, origin: null }))).status).toBe(403);
  expect((await handle(request("/api/session", { method: "POST", body: { token }, origin: "https://evil.example" }))).status).toBe(403);
  const plain = await handle(request("/api/session", { method: "POST", body: { token } }));
  const cookie = plain.headers.get("set-cookie")!;
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).toContain("Path=/");
  expect(cookie).not.toContain("Secure");
  const proxied = await handle(request("/api/session", { method: "POST", body: { token }, headers: { "x-forwarded-proto": "https" } }));
  expect(proxied.headers.get("set-cookie")).toContain("; Secure");
});

test("keeps every chat route behind the session", async () => {
  const { handle } = setup();
  expect((await handle(request("/api/messages"))).status).toBe(401);
  expect((await handle(request("/api/messages", { session: "made-up" }))).status).toBe(401);
  expect((await handle(request("/api/messages", { method: "POST", body: { clientId: clientId(), text: "hi" } }))).status).toBe(401);
  expect((await handle(request("/api/events"))).status).toBe(401);
  expect((await handle(request("/api/messages/1/retry", { method: "POST" }))).status).toBe(401);
  expect(await (await handle(request("/api/session"))).json()).toEqual({ signedIn: false });
  const session = await signIn(handle);
  expect(await (await handle(request("/api/session", { session }))).json()).toEqual({ signedIn: true });
  expect((await handle(request("/api/messages", { session }))).status).toBe(200);
  expect((await handle(request("/api/session", { method: "DELETE", session }))).status).toBe(204);
  expect((await handle(request("/api/messages", { session }))).status).toBe(401);
});

test("answers a typed message and records sent, working, done", async () => {
  const { app, handle } = setup();
  const session = await signIn(handle);
  const seen: string[] = [];
  app.chat.subscribe((message) => seen.push(`${message.author}:${message.status}`));
  const response = await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "  kal ki classes?  " } }));
  expect(response.status).toBe(201);
  const { message } = await response.json();
  expect(message).toMatchObject({ author: "me", body: "kal ki classes?", status: "sent", source: "phone" });
  await settle(app);
  expect(seen).toEqual(["me:sent", "me:working", "bro:done", "me:done"]);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { author: string; body: string; replyTo: number | null }) => [m.author, m.body, m.replyTo])).toEqual([
    ["me", "kal ki classes?", null],
    ["bro", "जवाब: kal ki classes?", message.id],
  ]);
});

test("a resent message with the same client id is stored once", async () => {
  const { app, handle } = setup();
  const session = await signIn(handle);
  const id = clientId();
  const first = await handle(request("/api/messages", { method: "POST", session, body: { clientId: id, text: "ek baar" } }));
  const again = await handle(request("/api/messages", { method: "POST", session, body: { clientId: id, text: "ek baar" } }));
  expect(first.status).toBe(201);
  expect(again.status).toBe(200);
  expect((await again.json()).message.id).toBe((await first.json()).message.id);
  await settle(app);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages).toHaveLength(2);
});

test("rejects bad messages and other origins", async () => {
  const { handle } = setup();
  const session = await signIn(handle);
  for (const body of [{ clientId: clientId(), text: "" }, { clientId: clientId(), text: "x".repeat(4001) }, { clientId: "short", text: "hi" }, { clientId: "../../etc", text: "hi" }, { text: "hi" }, { clientId: clientId(), text: 5 }]) {
    expect((await handle(request("/api/messages", { method: "POST", session, body }))).status).toBe(400);
  }
  expect((await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "hi" }, origin: "https://evil.example" }))).status).toBe(403);
  expect((await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "hi" }, origin: null }))).status).toBe(403);
  const plain = new Request(`http://${HOST}/api/messages`, { method: "POST", headers: { host: HOST, origin: `https://${HOST}`, cookie: `openbro_session=${session}`, "content-type": "text/plain" }, body: "hi" });
  expect((await handle(plain)).status).toBe(415);
});

test("gives the brain the time and the chat so far, and says it was typed", async () => {
  const { app, handle, prompts } = setup();
  const session = await signIn(handle);
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "pehla" } }));
  await settle(app);
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "doosra" } }));
  await settle(app);
  expect(prompts[0]).toMatch(/^It is \w+day, /);
  expect(prompts[0]).not.toContain("Earlier in this chat");
  expect(prompts[1]).toContain("Earlier in this chat:\nMe: pehla\nYou: जवाब: pehla\n");
  expect(prompts[1]).toEndWith("This came as a typed chat message; reply as a chat message.\nMe now: doosra");
});

test("a failed answer can be asked again", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  const { app, handle } = setup({
    think: async () => {
      if (fail) throw new Error("brain timed out");
      return "अब हो गया";
    },
  });
  const session = await signIn(handle);
  const { message } = await (await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "sawaal" } }))).json();
  await settle(app);
  quiet.mockRestore();
  let { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { status: string }) => m.status)).toEqual(["failed"]);
  expect((await handle(request(`/api/messages/${message.id + 99}/retry`, { method: "POST", session }))).status).toBe(404);
  fail = false;
  expect((await handle(request(`/api/messages/${message.id}/retry`, { method: "POST", session }))).status).toBe(200);
  await settle(app);
  ({ messages } = await (await handle(request("/api/messages", { session }))).json());
  expect(messages.map((m: { body: string; status: string }) => `${m.body}:${m.status}`)).toEqual(["sawaal:done", "अब हो गया:done"]);
  expect((await handle(request(`/api/messages/${message.id}/retry`, { method: "POST", session }))).status).toBe(404);
});

test("history and sessions survive a restart, and unanswered messages get answered after it", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "openbro-chat-")), "openbro.db");
  const first = setup({ store: openStore(path) });
  const session = await signIn(first.handle);
  for (let i = 1; i <= 25; i++) {
    await first.handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: `message ${i}` } }));
    await settle(first.app);
  }
  first.store.addMessage({ clientId: clientId(), author: "me", body: "sent just before the restart", status: "working" });
  first.store.close();

  const second = setup({ store: openStore(path) });
  await settle(second.app);
  const { messages } = await (await second.handle(request("/api/messages?limit=100", { session }))).json();
  expect(messages).toHaveLength(52);
  expect(messages.at(-1)).toMatchObject({ author: "bro", body: "जवाब: sent just before the restart" });
  expect(messages.filter((m: { status: string }) => m.status !== "done")).toEqual([]);
});

test("pages back through older messages", async () => {
  const { store, handle } = setup();
  for (let i = 1; i <= 120; i++) store.addMessage({ author: i % 2 ? "me" : "bro", body: `m${i}`, status: "done" });
  const session = await signIn(handle);
  const latest = (await (await handle(request("/api/messages?limit=50", { session }))).json()).messages;
  expect(latest.map((m: { body: string }) => m.body).slice(0, 2)).toEqual(["m71", "m72"]);
  expect(latest.at(-1).body).toBe("m120");
  const older = (await (await handle(request(`/api/messages?limit=50&before=${latest[0].id}`, { session }))).json()).messages;
  expect(older.map((m: { body: string }) => m.body).slice(0, 1)).toEqual(["m21"]);
  expect(older.at(-1).body).toBe("m70");
  const capped = (await (await handle(request("/api/messages?limit=5000", { session }))).json()).messages;
  expect(capped).toHaveLength(100);
});

test("streams message updates to the page as server-sent events", async () => {
  const { app, handle } = setup();
  const session = await signIn(handle);
  const controller = new AbortController();
  const stream = await handle(new Request(`http://${HOST}/api/events`, { headers: { host: HOST, cookie: `openbro_session=${session}` }, signal: controller.signal }));
  expect(stream.headers.get("content-type")).toBe("text/event-stream");
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "live?" } }));
  await settle(app);
  const reader = stream.body!.getReader();
  let received = "";
  while ((received.match(/event: message/g) ?? []).length < 4) received += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  const events = received.split("\n\n").filter((part) => part.startsWith("event: message")).map((part) => JSON.parse(part.split("data: ")[1]));
  expect(events.map((m) => `${m.author}:${m.status}`)).toEqual(["me:sent", "me:working", "bro:done", "me:done"]);
});

test("strips emojis from answers", () => {
  expect(withoutEmoji("हो गया भाई 👍🏽 done ✅")).toBe("हो गया भाई done");
  expect(withoutEmoji("flag 🇮🇳 and family 👨‍👩‍👧 ok")).toBe("flag and family ok");
  expect(withoutEmoji("क्षत्रिय और श्री")).toBe("क्षत्रिय और श्री");
});

test("tells the brain when older messages are left out", async () => {
  const { app, store, handle, prompts } = setup();
  for (let i = 1; i <= 45; i++) store.addMessage({ author: i % 2 ? "me" : "bro", body: `m${i}`, status: "done" });
  const session = await signIn(handle);
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "pehla sawaal kya tha?" } }));
  await settle(app);
  expect(prompts[0]).toContain("The latest part of this chat (older messages aren't shown to you):\nYou: m6\nMe: m7\n");
  expect(prompts[0]).not.toContain("Me: m5\n");
  expect(prompts[0].match(/^(Me|You): /gm)).toHaveLength(40);
});

import { expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { withoutEmoji } from "../src/chat";
import { openStore, type Store } from "../src/store";
import { makeVapidKeys } from "../src/push";
import { createECDH } from "node:crypto";

const token = "t".repeat(64);
let current: Store;
const HOST = "openbro.example";

function setup({ store = openStore(":memory:"), think = async (prompt: string) => `जवाब: ${prompt.split("Me now: ").pop()}`, hear = async () => "", speak = async () => new Response(wav(2), { headers: { "content-type": "audio/wav" } }), turnsPerMinute = 200, push }: { store?: Store; think?: (prompt: string) => Promise<string>; hear?: (audio: Blob) => Promise<string>; speak?: (text: string) => Promise<Response>; turnsPerMinute?: number; push?: typeof fetch } = {}) {
  const prompts: string[] = [];
  const files = mkdtempSync(join(tmpdir(), "openbro-files-"));
  current = store;
  const app = createApp({
    token,
    store,
    files,
    origins: [{ origin: `https://${HOST}`, rpId: HOST }],
    turnsPerMinute,
    speak,
    hear,
    ...(push ? { vapid: { ...makeVapidKeys(), subject: "https://openbro.example" }, pushFetch: push } : {}),
    think: async (prompt) => {
      prompts.push(prompt);
      return think(prompt);
    },
  });
  const handle = async (request: Request) => (await app.fetch(request)) as Response;
  return { app, store, files, handle, prompts };
}

function request(path: string, { method = "GET", body, session, origin = `https://${HOST}`, headers = {} }: { method?: string; body?: unknown; session?: string; origin?: string | null; headers?: Record<string, string> } = {}) {
  const all: Record<string, string> = { host: HOST, ...headers };
  if (origin) all.origin = origin;
  if (session) all.cookie = `other=1; openbro_session=${session}`;
  if (body !== undefined) all["content-type"] = "application/json";
  return new Request(`http://${HOST}${path}`, { method, headers: all, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function signIn(_handle: (request: Request) => Promise<Response>) {
  return current.newSession().secret;
}

async function settle(app: ReturnType<typeof setup>["app"]) {
  for (let i = 0; i < 200 && !app.chat.idle(); i++) await Bun.sleep(2);
}

const clientId = () => crypto.randomUUID();

test("keeps every chat route behind the session", async () => {
  const { handle } = setup();
  expect((await handle(request("/api/messages"))).status).toBe(401);
  expect((await handle(request("/api/messages", { session: "made-up" }))).status).toBe(401);
  expect((await handle(request("/api/messages", { method: "POST", body: { clientId: clientId(), text: "hi" } }))).status).toBe(401);
  expect((await handle(request("/api/events"))).status).toBe(401);
  expect((await handle(request("/api/messages/1/retry", { method: "POST" }))).status).toBe(401);
  expect(await (await handle(request("/api/session"))).json()).toEqual({ signedIn: false, passkeys: false });
  const session = await signIn(handle);
  expect(await (await handle(request("/api/session", { session }))).json()).toEqual({ signedIn: true, passkeys: false });
  expect((await handle(request("/api/messages", { session }))).status).toBe(200);
  expect((await handle(request("/api/session", { method: "DELETE", session }))).status).toBe(204);
  expect((await handle(request("/api/messages", { session }))).status).toBe(401);
});

test("answers a typed message with text and records sent, heard, working, done", async () => {
  const { app, handle } = setup();
  const session = await signIn(handle);
  const seen: string[] = [];
  app.chat.subscribe((message) => seen.push(`${message.author}:${message.status}`));
  const response = await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "  kal ki classes?  " } }));
  expect(response.status).toBe(201);
  const { message } = await response.json();
  expect(message).toMatchObject({ author: "me", body: "kal ki classes?", status: "sent", source: "phone" });
  await settle(app);
  expect(seen).toEqual(["me:sent", "me:heard", "me:working", "bro:done", "me:done"]);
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
  while ((received.match(/event: message/g) ?? []).length < 5) received += new TextDecoder().decode((await reader.read()).value);
  controller.abort();
  const events = received.split("\n\n").filter((part) => part.startsWith("event: message")).map((part) => JSON.parse(part.split("data: ")[1]));
  expect(events.map((m) => `${m.author}:${m.status}`)).toEqual(["me:sent", "me:heard", "me:working", "bro:done", "me:done"]);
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

function wav(seconds: number, { rate = 24_000, channels = 1, bits = 16 } = {}) {
  const samples = Math.round(seconds * rate);
  const bytes = samples * channels * (bits / 8);
  const out = new Uint8Array(44 + bytes);
  const view = new DataView(out.buffer);
  const write = (at: number, value: string) => [...value].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * channels * (bits / 8), true);
  view.setUint16(32, channels * (bits / 8), true);
  view.setUint16(34, bits, true);
  write(36, "data");
  view.setUint32(40, bytes, true);
  if (bits === 16) for (let i = 0; i < samples * channels; i++) view.setInt16(44 + i * 2, Math.round(Math.sin(i / 8) * 8000), true);
  return out;
}

function voice(audio: Uint8Array, { session, id = clientId(), peaks = "10,40,90,20", origin = `https://${HOST}`, type = "audio/wav" }: { session: string; id?: string; peaks?: string; origin?: string; type?: string }) {
  const form = new FormData();
  form.append("clientId", id);
  form.append("peaks", peaks);
  form.append("audio", new Blob([audio], { type }), "note.wav");
  return new Request(`http://${HOST}/api/voice`, { method: "POST", headers: { host: HOST, origin, cookie: `openbro_session=${session}` }, body: form });
}

test("a voice note is stored as AAC, heard, answered, and its WAV is dropped", async () => {
  const heardAudio: string[] = [];
  const { app, files, handle, prompts } = setup({
    hear: async (audio) => {
      heardAudio.push(audio.type);
      return "kal ki classes batao";
    },
  });
  const session = await signIn(handle);
  const response = await handle(voice(wav(1.5), { session }));
  expect(response.status).toBe(201);
  const { message } = await response.json();
  expect(message).toMatchObject({ author: "me", kind: "voice", body: "", status: "sent" });
  expect(message.file).toMatchObject({ kind: "voice", type: "audio/mp4", duration: 1.5, peaks: [10, 40, 90, 20], url: `/api/files/${message.file.id}` });
  await settle(app);
  expect(heardAudio).toEqual(["audio/wav"]);
  expect(prompts[0]).toEndWith("This came as a voice note, through speech recognition. Your reply goes back as a voice note, so it will be spoken: write every Hindi word in Devanagari, even if earlier messages used English letters, and English words in English letters.\nMe now: kal ki classes batao");
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { author: string; kind: string; body: string; status: string }) => `${m.author}:${m.kind}:${m.status}:${m.body}`)).toEqual(["me:voice:done:kal ki classes batao", "bro:voice:done:जवाब: kal ki classes batao"]);
  const reply = messages[1];
  expect(reply.replyTo).toBe(message.id);
  expect(reply.file).toMatchObject({ kind: "voice", type: "audio/wav", duration: 2 });
  expect(reply.file.peaks).toHaveLength(40);
  expect(readdirSync(files).sort()).toEqual([`${message.file.id}.m4a`, `${reply.file.id}.wav`].sort());
  expect((await handle(request(reply.file.url, { session }))).headers.get("content-type")).toBe("audio/wav");

  const audio = await handle(request(message.file.url, { session }));
  expect(audio.status).toBe(200);
  expect(audio.headers.get("content-type")).toBe("audio/mp4");
  const whole = new Uint8Array(await audio.arrayBuffer());
  expect(String.fromCharCode(...whole.subarray(4, 8))).toBe("ftyp");
  const part = await handle(request(message.file.url, { session, headers: { range: "bytes=0-99" } }));
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe(`bytes 0-99/${whole.length}`);
  expect((await part.arrayBuffer()).byteLength).toBe(100);
  const tail = await handle(request(message.file.url, { session, headers: { range: "bytes=-10" } }));
  expect(tail.headers.get("content-range")).toBe(`bytes ${whole.length - 10}-${whole.length - 1}/${whole.length}`);
  expect((await handle(request(message.file.url, { session, headers: { range: `bytes=${whole.length}-` } }))).status).toBe(416);
  expect((await handle(request(message.file.url))).status).toBe(401);
  expect((await handle(request("/api/files/AAAAAAAAAAAAAAAA", { session }))).status).toBe(404);
  expect((await handle(request("/api/files/..%2F..%2Fetc", { session }))).status).toBe(404);
});

test("a voice note with nothing in it gets a short ask to resend, without the brain", async () => {
  const { app, handle, prompts } = setup({ hear: async () => "  " });
  const session = await signIn(handle);
  await handle(voice(wav(1), { session }));
  await settle(app);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { author: string; status: string; body: string }) => `${m.author}:${m.status}:${m.body}`)).toEqual(["me:done:", "bro:done:Kuch sunai nahi diya bhai, phir se bhej."]);
  expect(prompts).toEqual([]);
});

test("rejects voice notes that aren't a short mono 16-bit WAV, or come from elsewhere", async () => {
  const { handle } = setup();
  const session = await signIn(handle);
  for (const audio of [new TextEncoder().encode("not audio at all, just text pretending"), wav(1, { channels: 2 }), wav(1, { bits: 8 }), wav(1, { rate: 44_100 }), wav(0.1), wav(130, { rate: 16_000 })]) {
    expect((await handle(voice(audio, { session }))).status).toBe(400);
  }
  expect((await handle(voice(wav(1), { session, id: "x" }))).status).toBe(400);
  expect((await handle(voice(wav(1), { session, origin: "https://evil.example" }))).status).toBe(403);
  const big = new Request(`http://${HOST}/api/voice`, { method: "POST", headers: { host: HOST, origin: `https://${HOST}`, cookie: `openbro_session=${session}`, "content-type": "multipart/form-data; boundary=x", "content-length": String(8 * 1024 * 1024) }, body: "x" });
  expect((await handle(big)).status).toBe(413);
  const json = new Request(`http://${HOST}/api/voice`, { method: "POST", headers: { host: HOST, origin: `https://${HOST}`, cookie: `openbro_session=${session}`, "content-type": "application/json" }, body: "{}" });
  expect((await handle(json)).status).toBe(415);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages).toEqual([]);
});

test("a voice note sent twice with the same client id is stored once", async () => {
  const { app, files, handle } = setup({ hear: async () => "ek baar" });
  const session = await signIn(handle);
  const id = clientId();
  const [first, again] = await Promise.all([handle(voice(wav(1), { session, id })), handle(voice(wav(1), { session, id }))]);
  expect([first.status, again.status].sort()).toEqual([200, 201]);
  await settle(app);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.filter((m: { author: string }) => m.author === "me")).toHaveLength(1);
  expect(readdirSync(files).filter((name) => name.endsWith(".m4a"))).toHaveLength(1);
});

test("when hearing fails the WAV is kept so asking again can hear it", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  const { app, files, handle } = setup({
    hear: async () => {
      if (fail) throw new Error("scribe and whisper both down");
      return "ab suna";
    },
  });
  const session = await signIn(handle);
  const { message } = await (await handle(voice(wav(1), { session }))).json();
  await settle(app);
  quiet.mockRestore();
  expect(existsSync(join(files, `${message.file.id}.wav`))).toBe(true);
  fail = false;
  await handle(request(`/api/messages/${message.id}/retry`, { method: "POST", session }));
  await settle(app);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { body: string; status: string }) => `${m.body}:${m.status}`)).toEqual(["ab suna:done", "जवाब: ab suna:done"]);
  expect(existsSync(join(files, `${message.file.id}.wav`))).toBe(false);
});

test("a voice note goes heard, working, done, and a failed voice falls back to a text reply", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const { app, handle } = setup({ hear: async () => "suna kya", speak: async () => new Response("down", { status: 502 }) });
  const session = await signIn(handle);
  const seen: string[] = [];
  app.chat.subscribe((message) => seen.push(`${message.author}:${message.kind}:${message.status}${message.body ? `:${message.body}` : ""}`));
  await handle(voice(wav(1), { session }));
  await settle(app);
  quiet.mockRestore();
  expect(seen).toEqual(["me:voice:sent", "me:voice:heard:suna kya", "me:voice:working:suna kya", "bro:text:done:जवाब: suna kya", "me:voice:done:suna kya"]);
});

test("typed messages get text replies even though voice is available", async () => {
  let spoken = 0;
  const { app, handle } = setup({ speak: async () => (spoken++, new Response(wav(1), { headers: { "content-type": "audio/wav" } })) });
  const session = await signIn(handle);
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "likh ke bata" } }));
  await settle(app);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { kind: string; file: unknown }) => `${m.kind}:${m.file === null}`)).toEqual(["text:true", "text:true"]);
  expect(spoken).toBe(0);
});

test("every update to a message has a later updatedAt, so a late copy can't undo it", async () => {
  const { app, handle } = setup();
  const session = await signIn(handle);
  const mine: { status: string; updatedAt: number }[] = [];
  app.chat.subscribe((message) => message.author === "me" && mine.push({ status: message.status, updatedAt: message.updatedAt }));
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "jaldi bata" } }));
  await settle(app);
  expect(mine.map((m) => m.status)).toEqual(["sent", "heard", "working", "done"]);
  for (let i = 1; i < mine.length; i++) expect(mine[i].updatedAt).toBeGreaterThan(mine[i - 1].updatedAt);
});

const FIXTURES = join(import.meta.dir, "fixtures");
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, name)));

function upload(bytes: Uint8Array, name: string, { session, caption = "", id = clientId(), origin = `https://${HOST}` }: { session: string; caption?: string; id?: string; origin?: string }) {
  const form = new FormData();
  form.append("clientId", id);
  form.append("caption", caption);
  form.append("file", new File([bytes], name));
  return new Request(`http://${HOST}/api/files`, { method: "POST", headers: { host: HOST, origin, cookie: `openbro_session=${session}` }, body: form });
}

type Sent = { type: string; text?: string; source?: { media_type: string } };
const shapes = (content: unknown) => (typeof content === "string" ? ["string"] : (content as Sent[]).map((block) => (block.type === "text" ? "text" : `${block.type}:${block.source!.media_type}`)));

function looking() {
  const seen: unknown[] = [];
  return {
    seen,
    think: async (content: unknown) => {
      seen.push(content);
      return "dekh liya";
    },
  };
}

test("a photo is shown to the brain as an image with my question, and gets a preview", async () => {
  const brain = looking();
  const { app, handle } = setup({ think: brain.think as never });
  const session = await signIn(handle);
  const response = await handle(upload(fixture("photo.jpg"), "chart.jpg", { session, caption: "kis din sabse zyada?" }));
  expect(response.status).toBe(201);
  const { message } = await response.json();
  expect(message).toMatchObject({ author: "me", kind: "image", body: "kis din sabse zyada?" });
  expect(message.file).toMatchObject({ kind: "image", type: "image/jpeg", name: "chart.jpg", previewUrl: `/api/files/${message.file.id}/preview` });
  expect([message.file.width, message.file.height]).toEqual([160, 106]);
  await settle(app);
  expect(shapes(brain.seen[0])).toEqual(["image:image/jpeg", "text"]);
  const text = (brain.seen[0] as Sent[])[1].text!;
  expect(text).toContain('I sent you a photo named "chart.jpg"; it\'s attached above. Answer what I asked about it.');
  expect(text).toEndWith("Me now: kis din sabse zyada?");
  const preview = await handle(request(message.file.previewUrl, { session }));
  expect(preview.headers.get("content-type")).toBe("image/jpeg");
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages.map((m: { author: string; kind: string; body: string }) => `${m.author}:${m.kind}:${m.body}`)).toEqual(["me:image:kis din sabse zyada?", "bro:text:dekh liya"]);
});

test("an iPhone HEIC photo becomes a JPEG for the brain and the chat, and the original downloads", async () => {
  const brain = looking();
  const { app, handle } = setup({ think: brain.think as never });
  const session = await signIn(handle);
  const { message } = await (await handle(upload(fixture("photo.heic"), "IMG_0042.HEIC", { session }))).json();
  expect(message.file.type).toBe("image/heic");
  await settle(app);
  expect(shapes(brain.seen[0])).toEqual(["image:image/jpeg", "text"]);
  expect((brain.seen[0] as Sent[])[1].text).toContain("I sent it without a message");
  const preview = await handle(request(message.file.previewUrl, { session }));
  const jpeg = new Uint8Array(await preview.arrayBuffer());
  expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  const original = await handle(request(message.file.url, { session }));
  expect(original.headers.get("content-type")).toBe("application/octet-stream");
  expect(original.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''IMG_0042.HEIC");
});

test("a PDF goes to the brain as a document and gets a first-page preview", async () => {
  const brain = looking();
  const { app, handle } = setup({ think: brain.think as never });
  const session = await signIn(handle);
  const { message } = await (await handle(upload(fixture("doc.pdf"), "invoice.pdf", { session, caption: "total kitna?" }))).json();
  expect(message).toMatchObject({ kind: "pdf", file: { type: "application/pdf" } });
  expect(message.file.previewUrl).not.toBeNull();
  await settle(app);
  expect(shapes(brain.seen[0])).toEqual(["document:application/pdf", "text"]);
  const pdf = await handle(request(message.file.url, { session }));
  expect(pdf.headers.get("content-type")).toBe("application/pdf");
  expect(pdf.headers.get("content-disposition")).toStartWith("inline");
  expect(pdf.headers.get("content-security-policy")).toBeNull();
});

test("a video goes to the brain as frames plus what is said, and a follow-up reuses it without hearing again", async () => {
  const brain = looking();
  const heard: string[] = [];
  const { app, handle } = setup({
    think: brain.think as never,
    hear: async (audio) => {
      heard.push(audio.type);
      return "beep ki awaaz";
    },
  });
  const session = await signIn(handle);
  const { message } = await (await handle(upload(fixture("clip.mp4"), "clip.mp4", { session, caption: "isme kya hai?" }))).json();
  expect(message).toMatchObject({ kind: "video", file: { type: "video/mp4", duration: 2 } });
  await settle(app);
  const first = brain.seen[0] as Sent[];
  expect(shapes(first).filter((shape) => shape === "image:image/jpeg").length).toBe(2);
  expect(first[0].text).toBe("Frame 1 of 2, at about 0.5 s:");
  expect(first.at(-1)!.text).toStartWith("These 2 frames are evenly spaced samples of a 2.0 s video, so don't judge how long something was on screen from how many frames show it.\nWhat is said in the video, through speech recognition: beep ki awaaz\n\nIt is ");
  expect(heard).toEqual(["audio/wav"]);
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "aur kitni lambi hai?" } }));
  await settle(app);
  const second = brain.seen[1] as Sent[];
  expect(shapes(second).filter((shape) => shape === "image:image/jpeg").length).toBe(2);
  expect(second.at(-1)!.text).toStartWith("This is the video I sent just before, again for reference.\nThese 2 frames are evenly spaced samples of a 2.0 s video, so don't judge how long something was on screen from how many frames show it.\nWhat is said in the video, through speech recognition: beep ki awaaz\n\n");
  expect(second.at(-1)!.text).toEndWith("Me now: aur kitni lambi hai?");
  expect(heard).toEqual(["audio/wav"]);
});

test("a web page or script uploaded as a file is only ever downloaded, never run", async () => {
  const brain = looking();
  const { app, handle } = setup({ think: brain.think as never });
  const session = await signIn(handle);
  const html = new TextEncoder().encode("<script>fetch('/api/messages')</script>");
  const { message } = await (await handle(upload(html, "page.html", { session }))).json();
  expect(message).toMatchObject({ kind: "plain", file: { type: "text/plain; charset=utf-8", name: "page.html" } });
  const served = await handle(request(message.file.url, { session }));
  expect(served.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  expect(served.headers.get("content-security-policy")).toContain("sandbox");
  const binary = await (await handle(upload(new Uint8Array([0, 1, 2, 3, 0, 255]), "../../evil.svg", { session }))).json();
  expect(binary.message.file).toMatchObject({ type: "application/octet-stream", name: "evil.svg" });
  const download = await handle(request(binary.message.file.url, { session }));
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(download.headers.get("content-disposition")).toStartWith("attachment");
  await settle(app);
  expect((brain.seen[0] as Sent[]).at(-1)!.text).toStartWith("The file says:\n<script>");
});

test("uploads need a session, this origin, a file and a sane size", async () => {
  const { handle } = setup();
  const session = await signIn(handle);
  expect((await handle(upload(fixture("photo.jpg"), "a.jpg", { session: "nope" }))).status).toBe(401);
  expect((await handle(upload(fixture("photo.jpg"), "a.jpg", { session, origin: "https://evil.example" }))).status).toBe(403);
  expect((await handle(upload(new Uint8Array(), "empty.txt", { session }))).status).toBe(400);
  expect((await handle(upload(fixture("photo.jpg"), "a.jpg", { session, id: "bad id" }))).status).toBe(400);
  const huge = new Request(`http://${HOST}/api/files`, { method: "POST", headers: { host: HOST, origin: `https://${HOST}`, cookie: `openbro_session=${session}`, "content-type": "multipart/form-data; boundary=x", "content-length": String(200 * 1024 * 1024) }, body: "x" });
  expect((await handle(huge)).status).toBe(413);
});

test("the Mac can send me a file with the token, and nobody else can", async () => {
  const { app, handle } = setup();
  const session = await signIn(handle);
  const form = () => {
    const body = new FormData();
    body.append("file", new File([fixture("doc.pdf")], "notes.pdf"));
    body.append("caption", "ye rahi PDF");
    return body;
  };
  expect((await handle(new Request(`http://${HOST}/api/send`, { method: "POST", headers: { host: HOST }, body: form() }))).status).toBe(401);
  expect((await handle(new Request(`http://${HOST}/api/send`, { method: "POST", headers: { host: HOST, cookie: `openbro_session=${session}` }, body: form() }))).status).toBe(401);
  const sent = await handle(new Request(`http://${HOST}/api/send`, { method: "POST", headers: { host: HOST, authorization: `Bearer ${token}` }, body: form() }));
  expect(sent.status).toBe(201);
  await settle(app);
  const { messages } = await (await handle(request("/api/messages", { session }))).json();
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ author: "bro", kind: "pdf", body: "ye rahi PDF", status: "done", source: "mac", file: { name: "notes.pdf" } });
});

function pushService(status = 201) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string> });
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { sent, fetcher };
}

function browserSubscription(endpoint = "https://fcm.googleapis.com/fcm/send/abc") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") } };
}

test("every reply is pushed to subscribed browsers unless the app is open in front of me", async () => {
  const service = pushService();
  const { app, handle, store } = setup({ push: service.fetcher });
  const session = await signIn(handle);
  const key = await (await handle(request("/api/push/key", { session }))).json();
  expect(key.publicKey).toMatch(/^[\w-]{87}$/);
  expect((await handle(request("/api/push/subscription", { method: "POST", session, body: { subscription: browserSubscription() } }))).status).toBe(204);
  expect((await handle(request("/api/push/subscription", { method: "POST", session, body: { subscription: browserSubscription("https://evil.example/push") } }))).status).toBe(400);
  expect((await handle(request("/api/push/subscription", { method: "POST", session, body: { subscription: browserSubscription() }, origin: "https://evil.example" }))).status).toBe(403);
  expect(store.pushes()).toHaveLength(1);

  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "pehla" } }));
  await settle(app);
  await Bun.sleep(20);
  expect(service.sent.map((push) => push.url)).toEqual(["https://fcm.googleapis.com/fcm/send/abc"]);
  expect(service.sent[0].headers["content-encoding"]).toBe("aes128gcm");

  await handle(request("/api/presence", { method: "POST", session, body: { visible: true } }));
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "doosra" } }));
  await settle(app);
  await Bun.sleep(20);
  expect(service.sent).toHaveLength(1);

  await handle(request("/api/presence", { method: "POST", session, body: { visible: false } }));
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "teesra" } }));
  await settle(app);
  await Bun.sleep(20);
  expect(service.sent).toHaveLength(2);
});

test("a subscription the push service says is gone is dropped, and push routes need a session", async () => {
  const service = pushService(410);
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const { app, handle, store } = setup({ push: service.fetcher });
  expect((await handle(request("/api/push/key"))).status).toBe(401);
  const session = await signIn(handle);
  await handle(request("/api/push/subscription", { method: "POST", session, body: { subscription: browserSubscription() } }));
  await handle(request("/api/messages", { method: "POST", session, body: { clientId: clientId(), text: "hello" } }));
  await settle(app);
  await Bun.sleep(20);
  quiet.mockRestore();
  expect(service.sent).toHaveLength(1);
  expect(store.pushes()).toEqual([]);
});

test("without VAPID keys notifications are off and say so", async () => {
  const { handle } = setup();
  const session = await signIn(handle);
  expect((await handle(request("/api/push/key", { session }))).status).toBe(503);
  expect((await handle(request("/api/push/subscription", { method: "POST", session, body: { subscription: browserSubscription() } }))).status).toBe(503);
});

test("wake word recordings are saved by kind and counted", async () => {
  const wake = mkdtempSync(join(tmpdir(), "openbro-wake-"));
  current = openStore(":memory:");
  const app = createApp({ token, store: current, files: mkdtempSync(join(tmpdir(), "openbro-files-")), wake, origins: [], turnsPerMinute: 200, speak: async () => new Response(""), hear: async () => "", think: async () => "" });
  const handle = async (request: Request) => (await app.fetch(request)) as Response;
  const session = current.newSession().secret;
  const sample = (kind: string, seconds: number, cookie = `openbro_session=${session}`) => {
    const form = new FormData();
    form.append("kind", kind);
    form.append("audio", new Blob([wav(seconds)], { type: "audio/wav" }), "x.wav");
    return handle(new Request(`http://${HOST}/api/wake/samples`, { method: "POST", headers: { host: HOST, origin: `https://${HOST}`, cookie }, body: form }));
  };
  expect((await sample("phrase", 2, "openbro_session=nope")).status).toBe(401);
  expect(await (await sample("phrase", 2)).json()).toEqual({ phrase: 1, roomSeconds: 0, test: 0, roomtestSeconds: 0 });
  expect(await (await sample("room", 60)).json()).toEqual({ phrase: 1, roomSeconds: 60, test: 0, roomtestSeconds: 0 });
  expect(await (await sample("test", 2)).json()).toEqual({ phrase: 1, roomSeconds: 60, test: 1, roomtestSeconds: 0 });
  expect((await sample("phrase", 8)).status).toBe(400);
  expect((await sample("other", 2)).status).toBe(400);
  expect(readdirSync(join(wake, "phrase"))).toHaveLength(1);
});

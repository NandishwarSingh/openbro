import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { openStore } from "../src/store";
import { splitReply } from "../web/audio.js";

const token = "a".repeat(64);
const servers: { stop: (force?: boolean) => void }[] = [];
let cookie = "";

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

type Message = { type: string; [key: string]: unknown };

function setup({ heard = ["kal ka timetable batao"], hearDelay = 0, thinkDelay = 0, recordings }: { heard?: string[]; hearDelay?: number; thinkDelay?: number; recordings?: string } = {}) {
  const spoken: string[] = [];
  const recordingsHeard: number[] = [];
  const ratesHeard: number[] = [];
  const thoughts: string[] = [];
  const stopped: string[] = [];
  const store = openStore(":memory:");
  const app = createApp({
    token,
    store,
    files: tmpdir(),
    origins: [],
    turnsPerMinute: 60,
    recordings,
    speak: async (text) => {
      spoken.push(text);
      return new Response(`mp3:${text}`, { headers: { "content-type": "audio/mpeg" } });
    },
    think: async (prompt, signal) => {
      thoughts.push(prompt);
      await Bun.sleep(thinkDelay);
      if (signal?.aborted) {
        stopped.push(prompt);
        throw new Error("brain stopped");
      }
      return `तूने बोला: ${prompt.split("Me now: ").pop()}`;
    },
    hear: async (audio) => {
      recordingsHeard.push(audio.size);
      ratesHeard.push(new DataView(await audio.slice(24, 28).arrayBuffer()).getUint32(0, true));
      await Bun.sleep(hearDelay);
      return heard.shift() ?? "";
    },
  });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket: app.websocket });
  servers.push(server);
  cookie = `openbro_session=${store.newSession().secret}`;
  return { url: `ws://127.0.0.1:${server.port}/talk`, origin: `http://127.0.0.1:${server.port}`, spoken, recordingsHeard, ratesHeard, thoughts, stopped };
}

async function connect(url: string, origin: string, hello: unknown = { type: "hello" }) {
  const ws = new WebSocket(url, { headers: { origin, cookie } } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  const inbox: (Message | { type: "reply"; header: Message; audio: string })[] = [];
  let closed: number | null = null;
  ws.onmessage = (event) => {
    if (typeof event.data === "string") inbox.push(JSON.parse(event.data));
    else {
      const { header, audio } = splitReply(event.data);
      inbox.push({ type: "reply", header, audio: new TextDecoder().decode(audio) });
    }
  };
  ws.onclose = (event) => (closed = event.code);
  await new Promise((resolve) => (ws.onopen = resolve));
  ws.send(JSON.stringify(hello));
  const next = async (timeout = 2000) => {
    const until = Date.now() + timeout;
    while (!inbox.length && closed === null && Date.now() < until) await Bun.sleep(5);
    return inbox.shift();
  };
  return { ws, next, inbox, closedWith: () => closed, send: (message: object) => ws.send(JSON.stringify(message)) };
}

function speech(seconds = 1) {
  return new Int16Array(16_000 * seconds).map((_, i) => Math.round(Math.sin(i / 8) * 8000)).buffer;
}

test("a recorded turn streams in, gets heard and answered when sent, and is logged once played", async () => {
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => lines.push(line));
  const { url, origin, spoken, recordingsHeard } = setup({ heard: [" भाई, कल का टाइम टेबल बता दे।\n"] });
  const phone = await connect(url, origin);
  expect(await phone.next()).toEqual({ type: "ready" });
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.ws.send(speech(1));
  phone.send({ type: "send", turn: 1, run: 1 });
  const reply = (await phone.next()) as { type: string; header: Message; audio: string };
  expect(reply.type).toBe("reply");
  expect(reply.header).toMatchObject({ turn: 1, run: 1, heard: "भाई, कल का टाइम टेबल बता दे।" });
  expect(reply.audio).toBe("mp3:तूने बोला: भाई, कल का टाइम टेबल बता दे।");
  expect(recordingsHeard).toEqual([44 + 64_000]);
  phone.send({ type: "played", turn: 1, run: 1, timing: { sendToPlayMs: 1600, sendToReadyMs: 1100.456, sneaky: 3 } });
  await Bun.sleep(30);
  log.mockRestore();
  const entry = JSON.parse(lines.at(-1)!);
  expect(entry).toMatchObject({ bytes: 64_000, runs: 1, heard: "भाई, कल का टाइम टेबल बता दे।", phone: { sendToPlayMs: 1600, sendToReadyMs: 1100.46 } });
  expect(entry.phone.sneaky).toBeUndefined();
  expect(spoken).toEqual(["तूने बोला: भाई, कल का टाइम टेबल बता दे।"]);
});

test("says when nothing was heard, and still logs the turn once played", async () => {
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => lines.push(line));
  const { url, origin, spoken, thoughts } = setup({ heard: ["[संगीत]"] });
  const phone = await connect(url, origin);
  await phone.next();
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "send", turn: 1, run: 1 });
  expect(await phone.next()).toEqual({ type: "nothing", turn: 1, run: 1 });
  phone.send({ type: "played", turn: 1, run: 1 });
  await Bun.sleep(30);
  log.mockRestore();
  expect(JSON.parse(lines.at(-1)!)).toMatchObject({ heard: "", said: "" });
  expect(thoughts).toEqual([]);
  expect(spoken).toEqual([]);
});

test("needs a session to open, a hello to start, and refuses other sites", async () => {
  const { url, origin, recordingsHeard } = setup();
  const upgrade = { upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" };
  expect((await fetch(`${origin}/talk`, { headers: { origin, ...upgrade } })).status).toBe(401);
  expect((await fetch(`${origin}/talk`, { headers: { origin, cookie: "openbro_session=made-up", ...upgrade } })).status).toBe(401);
  const sneaky = await connect(url, origin, { type: "start", turn: 1 });
  await sneaky.next();
  expect(sneaky.closedWith()).toBe(4001);
  const refused = await fetch(`${origin}/talk`, { headers: { origin: "https://evil.example", cookie, ...upgrade } });
  expect(refused.status).toBe(403);
  expect((await fetch(`${origin}/talk`, { headers: { origin, cookie } })).status).toBe(426);
  expect(recordingsHeard).toEqual([]);
});

test("keeps the audio of a played turn on disk only when asked to", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const folder = mkdtempSync(join(tmpdir(), "openbro-"));
  const { url, origin } = setup({ recordings: folder });
  const phone = await connect(url, origin);
  await phone.next();
  phone.send({ type: "start", turn: 1 });
  const audio = speech(1);
  phone.ws.send(audio);
  phone.send({ type: "send", turn: 1, run: 1 });
  await phone.next();
  phone.send({ type: "played", turn: 1, run: 1 });
  await Bun.sleep(50);
  log.mockRestore();
  const files = readdirSync(folder);
  expect(files).toHaveLength(1);
  const saved = readFileSync(join(folder, files[0]));
  expect(saved.subarray(0, 4).toString()).toBe("RIFF");
  expect(saved.subarray(44).equals(Buffer.from(audio))).toBe(true);
});

test("builds the WAV at the rate the phone said it sends, and refuses odd rates", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const { url, origin, ratesHeard } = setup({ heard: ["one", "two"] });
  for (const audioRate of [24_000, 22_050]) {
    const phone = await connect(url, origin, { type: "hello", audioRate });
    await phone.next();
    phone.send({ type: "start", turn: 1 });
    phone.ws.send(speech(1));
    phone.send({ type: "send", turn: 1, run: 1 });
    await phone.next();
    phone.ws.close();
  }
  log.mockRestore();
  expect(ratesHeard).toEqual([24_000, 16_000]);
});

test("a new turn or a cancel while the brain is thinking stops that brain run before any voice is made", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const { url, origin, spoken, thoughts, stopped } = setup({ heard: ["Rahul ko bol de", "galti se bheja", "Rahul ko bol de main aa raha hoon"], thinkDelay: 150 });
  const phone = await connect(url, origin);
  await phone.next();
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "send", turn: 1, run: 1 });
  await Bun.sleep(50);
  phone.send({ type: "start", turn: 2 });
  phone.ws.send(speech(1));
  phone.send({ type: "send", turn: 2, run: 1 });
  await Bun.sleep(50);
  phone.send({ type: "cancel", turn: 2 });
  phone.send({ type: "start", turn: 3 });
  phone.ws.send(speech(1));
  phone.send({ type: "send", turn: 3, run: 1 });
  const reply = (await phone.next()) as { header: Message };
  expect(reply.header).toMatchObject({ turn: 3, said: "तूने बोला: Rahul ko bol de main aa raha hoon" });
  expect(await phone.next(300)).toBeUndefined();
  expect(thoughts).toHaveLength(3);
  expect(stopped.map((prompt) => prompt.split("Me now: ")[1])).toEqual(["Rahul ko bol de", "galti se bheja"]);
  expect(spoken).toEqual(["तूने बोला: Rahul ko bol de main aa raha hoon"]);
  log.mockRestore();
});

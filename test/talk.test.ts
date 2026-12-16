import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { splitReply } from "../web/audio.js";

const token = "a".repeat(64);
const servers: { stop: (force?: boolean) => void }[] = [];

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
  const app = createApp({
    token,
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
  return { url: `ws://127.0.0.1:${server.port}/talk`, origin: `http://127.0.0.1:${server.port}`, spoken, recordingsHeard, ratesHeard, thoughts, stopped };
}

async function connect(url: string, origin: string, hello: unknown = { type: "hello", token }) {
  const ws = new WebSocket(url, { headers: { origin } } as unknown as string[]);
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

test("a recorded turn streams in, gets heard after the pause and is logged once played", async () => {
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => lines.push(line));
  const { url, origin, spoken, recordingsHeard } = setup({ heard: [" भाई, कल का टाइम टेबल बता दे।\n"] });
  const phone = await connect(url, origin);
  expect(await phone.next()).toEqual({ type: "ready" });
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 1, run: 1 });
  const reply = (await phone.next()) as { type: string; header: Message; audio: string };
  expect(reply.type).toBe("reply");
  expect(reply.header).toMatchObject({ turn: 1, run: 1, heard: "भाई, कल का टाइम टेबल बता दे।" });
  expect(reply.audio).toBe("mp3:तूने बोला: भाई, कल का टाइम टेबल बता दे।");
  expect(recordingsHeard).toEqual([44 + 64_000]);
  phone.send({ type: "played", turn: 1, run: 1, timing: { stopToPlayMs: 1600, stopToReadyMs: 1100.456, sneaky: 3 } });
  await Bun.sleep(30);
  log.mockRestore();
  const entry = JSON.parse(lines.at(-1)!);
  expect(entry).toMatchObject({ bytes: 64_000, runs: 1, heard: "भाई, कल का टाइम टेबल बता दे।", phone: { stopToPlayMs: 1600, stopToReadyMs: 1100.46 } });
  expect(entry.phone.sneaky).toBeUndefined();
  expect(spoken).toEqual(["तूने बोला: भाई, कल का टाइम टेबल बता दे।"]);
});

test("talking again after the pause throws the early work away before the voice is made", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const { url, origin, spoken } = setup({ heard: ["Rahul ko bol de", "Rahul ko bol de main aa raha hoon"], hearDelay: 100 });
  const phone = await connect(url, origin);
  await phone.next();
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 1, run: 1 });
  phone.send({ type: "resume", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 1, run: 2 });
  const reply = (await phone.next()) as { header: Message };
  expect(reply.header).toMatchObject({ run: 2, heard: "Rahul ko bol de main aa raha hoon" });
  expect(await phone.next(300)).toBeUndefined();
  expect(spoken).toEqual(["तूने बोला: Rahul ko bol de main aa raha hoon"]);
  log.mockRestore();
});

test("says when nothing was heard, and joins a cut-off sentence across turns only once it played", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const { url, origin, spoken } = setup({ heard: ["[संगीत]", "DBMS wali", "PDF khol de"] });
  const phone = await connect(url, origin);
  await phone.next();
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 1, run: 1 });
  expect(await phone.next()).toEqual({ type: "nothing", turn: 1, run: 1 });
  phone.send({ type: "played", turn: 1, run: 1 });
  phone.send({ type: "start", turn: 2 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 2, run: 1 });
  expect(((await phone.next()) as { audio: string }).audio).toBe("mp3:हाँ, आगे?");
  phone.send({ type: "played", turn: 2, run: 1 });
  phone.send({ type: "start", turn: 3 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 3, run: 1 });
  expect(((await phone.next()) as { header: Message }).header.said).toBe("तूने बोला: DBMS wali PDF khol de");
  expect(spoken).toEqual(["हाँ, आगे?", "तूने बोला: DBMS wali PDF khol de"]);
  log.mockRestore();
});

test("closes on a wrong token or a missing hello, and refuses other sites", async () => {
  const { url, origin, recordingsHeard } = setup();
  const wrong = await connect(url, origin, { type: "hello", token: "b".repeat(64) });
  await wrong.next();
  expect(wrong.closedWith()).toBe(4001);
  const sneaky = await connect(url, origin, { type: "start", turn: 1 });
  await sneaky.next();
  expect(sneaky.closedWith()).toBe(4001);
  const page = new URL(origin);
  const refused = await fetch(`${origin}/talk`, { headers: { origin: "https://evil.example", upgrade: "websocket", connection: "Upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13" } });
  expect(refused.status).toBe(403);
  expect((await fetch(`${origin}/talk`, { headers: { origin: page.origin } })).status).toBe(426);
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
  phone.send({ type: "pause", turn: 1, run: 1 });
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
    const phone = await connect(url, origin, { type: "hello", token, audioRate });
    await phone.next();
    phone.send({ type: "start", turn: 1 });
    phone.ws.send(speech(1));
    phone.send({ type: "pause", turn: 1, run: 1 });
    await phone.next();
    phone.ws.close();
  }
  log.mockRestore();
  expect(ratesHeard).toEqual([24_000, 16_000]);
});

test("talking again while the brain is thinking stops that brain run before any voice is made", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const { url, origin, spoken, thoughts, stopped } = setup({ heard: ["Rahul ko bol de", "Rahul ko bol de main aa raha hoon"], thinkDelay: 150 });
  const phone = await connect(url, origin);
  await phone.next();
  phone.send({ type: "start", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 1, run: 1 });
  await Bun.sleep(50);
  phone.send({ type: "resume", turn: 1 });
  phone.ws.send(speech(1));
  phone.send({ type: "pause", turn: 1, run: 2 });
  const reply = (await phone.next()) as { header: Message };
  expect(reply.header).toMatchObject({ run: 2, said: "तूने बोला: Rahul ko bol de main aa raha hoon" });
  expect(thoughts).toHaveLength(2);
  expect(stopped).toHaveLength(1);
  expect(stopped[0]).toEndWith("Me now: Rahul ko bol de");
  expect(spoken).toEqual(["तूने बोला: Rahul ko bol de main aa raha hoon"]);
  log.mockRestore();
});

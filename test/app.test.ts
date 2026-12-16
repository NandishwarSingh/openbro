import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";

const token = "a".repeat(64);

afterEach(() => setSystemTime());

function setup(turnsPerMinute = 30, heard: string | Error = "kal ka timetable batao", folder?: string) {
  const spoken: string[] = [];
  const recordings: Blob[] = [];
  const handle = createApp({
    token,
    turnsPerMinute,
    speak: async (text) => {
      spoken.push(text);
      return new Response("audio", { headers: { "content-type": "audio/mpeg" } });
    },
    hear: async (audio) => {
      recordings.push(audio);
      if (heard instanceof Error) throw heard;
      return heard;
    },
    recordings: folder,
  });
  return { handle, spoken, recordings };
}

function wav({ rate = 16_000, channels = 1, bits = 16, seconds = 1 } = {}) {
  const bytes = Math.round(rate * channels * (bits / 8) * seconds);
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const write = (at: number, text: string) => [...text].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, (rate * channels * bits) / 8, true);
  view.setUint16(32, (channels * bits) / 8, true);
  view.setUint16(34, bits, true);
  write(36, "data");
  view.setUint32(40, bytes, true);
  return view.buffer;
}

function recording(body: ArrayBuffer | string, authorization = `Bearer ${token}`) {
  return new Request("http://openbro/turn", { method: "POST", headers: { "content-type": "audio/wav", authorization }, body });
}

function turn(body: unknown, authorization = `Bearer ${token}`) {
  return new Request("http://openbro/turn", {
    method: "POST",
    headers: { "content-type": "application/json", authorization },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("speaks back what was said", async () => {
  const { handle, spoken } = setup();
  const response = await handle(turn({ text: "  attendance batao  " }));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/mpeg");
  expect(spoken).toEqual(["तूने बोला: attendance batao"]);
});

test("refuses a missing or wrong token without speaking", async () => {
  const { handle, spoken } = setup();
  expect((await handle(turn({ text: "hi" }, ""))).status).toBe(401);
  expect((await handle(turn({ text: "hi" }, `Bearer ${"b".repeat(64)}`))).status).toBe(401);
  expect((await handle(turn({ text: "hi" }, "Bearer short"))).status).toBe(401);
  expect(spoken).toEqual([]);
});

test("rejects bodies without usable text", async () => {
  const { handle, spoken } = setup();
  for (const body of ["not json", {}, { text: 42 }, { text: "   " }, { text: "x".repeat(2001) }]) {
    expect((await handle(turn(body))).status).toBe(400);
  }
  expect(spoken).toEqual([]);
});

test("serves the installable app without a token and nothing else", async () => {
  const { handle } = setup();
  const page = await handle(new Request("http://openbro/"));
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toStartWith("text/html");
  expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
  expect(await page.text()).toContain('rel="manifest"');
  const manifest = await (await handle(new Request("http://openbro/manifest.webmanifest"))).json();
  expect(manifest.display).toBe("standalone");
  for (const icon of manifest.icons) expect((await handle(new Request(`http://openbro${icon.src}`))).status).toBe(200);
  for (const path of ["/app.js", "/capture.js", "/style.css", "/icon-180.png"]) {
    expect((await handle(new Request(`http://openbro${path}`))).status).toBe(200);
  }
  expect((await handle(new Request("http://openbro/", { method: "POST" }))).status).toBe(405);
  expect((await handle(new Request("http://openbro/other", { method: "POST" }))).status).toBe(404);
  expect((await handle(new Request("http://openbro/web/app.js"))).status).toBe(404);
  expect((await handle(new Request("http://openbro/turn"))).status).toBe(405);
});

test("hears a recording and speaks back what Whisper heard", async () => {
  const { handle, spoken, recordings } = setup(30, " हाँ भाई, DBMS वाली PDF खोल दे\n");
  const response = await handle(recording(wav()));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/mpeg");
  expect(decodeURIComponent(response.headers.get("x-heard") ?? "")).toBe("हाँ भाई, DBMS वाली PDF खोल दे");
  expect(await response.text()).toBe("audio");
  expect(recordings).toHaveLength(1);
  expect(spoken).toEqual(["तूने बोला: हाँ भाई, DBMS वाली PDF खोल दे"]);
});

test("answers a recording with only noise in it with no content", async () => {
  for (const heard of ["", "  ", "[संगीत]", "(music) *sighs*"]) {
    const { handle, spoken } = setup(30, heard);
    expect((await handle(recording(wav()))).status).toBe(204);
    expect(spoken).toEqual([]);
  }
});

test("rejects recordings that are not 16 kHz mono 16-bit WAV before hearing them", async () => {
  const { handle, recordings } = setup();
  for (const body of [wav({ rate: 44_100 }), wav({ channels: 2 }), wav({ bits: 8 }), wav({ seconds: 0.1 }), wav({ seconds: 32 }), "x".repeat(9000)]) {
    expect((await handle(recording(body))).status).toBe(400);
  }
  expect((await handle(recording(wav(), ""))).status).toBe(401);
  expect(recordings).toEqual([]);
});

test("refuses other content types", async () => {
  const { handle } = setup();
  const request = new Request("http://openbro/turn", { method: "POST", headers: { "content-type": "text/plain", authorization: `Bearer ${token}` }, body: "hi" });
  expect((await handle(request)).status).toBe(415);
});

test("says so when hearing fails", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const { handle, spoken } = setup(30, new Error("whisper is down"));
  expect((await handle(recording(wav()))).status).toBe(502);
  expect(spoken).toEqual([]);
  quiet.mockRestore();
});

test("limits turns per minute", async () => {
  const { handle } = setup(2);
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await handle(turn({ text: "hi" }))).status);
  expect(statuses).toEqual([200, 200, 429]);
});

test("joins a sentence that was cut off with the next piece", async () => {
  const { handle, spoken } = setup();
  await handle(turn({ text: "DBMS wali" }));
  await handle(turn({ text: "PDF khol" }));
  expect(spoken).toEqual(["हाँ, आगे?", "तूने बोला: DBMS wali PDF khol"]);
});

test("spots cut-off Hindi script and English, and asks only once for the cached prompt", async () => {
  const { handle, spoken } = setup();
  await handle(turn({ text: "राहुल को बोल दो मैं दस मिनट में" }));
  await handle(turn({ text: "आ रहा हूँ।" }));
  await handle(turn({ text: "open the file with" }));
  await handle(turn({ text: "preview" }));
  expect(spoken).toEqual(["हाँ, आगे?", "तूने बोला: राहुल को बोल दो मैं दस मिनट में आ रहा हूँ।", "तूने बोला: open the file with preview"]);
});

test("answers complete sentences and questions straight away", async () => {
  const { handle, spoken } = setup();
  await handle(turn({ text: "मेरी अटेंडेंस बताओ" }));
  await handle(turn({ text: "kal ka timetable kya hai?" }));
  await handle(turn({ text: "mom ko call karo" }));
  expect(spoken).toEqual(["तूने बोला: मेरी अटेंडेंस बताओ", "तूने बोला: kal ka timetable kya hai?", "तूने बोला: mom ko call karo"]);
});

test("forgets a cut-off piece after 30 seconds", async () => {
  const { handle, spoken } = setup();
  setSystemTime(new Date("2026-12-15T10:00:00Z"));
  await handle(turn({ text: "Rahul ko" }));
  setSystemTime(new Date("2026-12-15T10:00:31Z"));
  await handle(turn({ text: "attendance batao" }));
  expect(spoken).toEqual(["हाँ, आगे?", "तूने बोला: attendance batao"]);
});

test("logs how long each part of a recorded turn took once the reply has streamed", async () => {
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => lines.push(line));
  const { handle } = setup(30, "kal ka timetable batao");
  const response = await handle(recording(wav()));
  const turn = response.headers.get("x-turn");
  expect(turn).toMatch(/^\d{4}-\d\d-\d\dT/);
  expect(lines).toEqual([]);
  await response.text();
  log.mockRestore();
  const entry = JSON.parse(lines[0]);
  expect(entry).toMatchObject({ turn, heard: "kal ka timetable batao", bytes: 32_044, replyBytes: 5 });
  for (const key of ["bodyMs", "hearingMs", "voiceMs", "firstAudioMs", "lastAudioMs"]) expect(entry[key]).toBeGreaterThanOrEqual(0);
});

test("keeps each recording on disk only when asked to", async () => {
  const folder = mkdtempSync(join(tmpdir(), "openbro-"));
  const audio = wav();
  await (await setup(30, "hi", folder).handle(recording(audio))).text();
  const files = readdirSync(folder);
  expect(files).toHaveLength(1);
  expect(files[0]).toEndWith(".wav");
  expect(readFileSync(join(folder, files[0])).equals(Buffer.from(audio))).toBe(true);
});

test("logs the phone's own timing for a turn, keeping only known numbers", async () => {
  const lines: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: string) => lines.push(line));
  const { handle } = setup();
  const send = (body: unknown, authorization = `Bearer ${token}`) =>
    handle(new Request("http://openbro/timings", { method: "POST", headers: { "content-type": "application/json", authorization }, body: JSON.stringify(body) }));
  const turn = "2026-12-16T05:10:29.676Z";
  expect((await send({ turn, waitMs: 1512.345, firstByteMs: 980, sneaky: 5, cleanup: "off", mic: "iPhone Microphone <b>" })).status).toBe(204);
  expect((await send({ turn: "not a turn", waitMs: 1 })).status).toBe(400);
  expect((await send({ turn }, "")).status).toBe(401);
  expect((await handle(new Request("http://openbro/timings"))).status).toBe(405);
  log.mockRestore();
  expect(lines.map((line) => JSON.parse(line))).toEqual([{ phone: { turn, waitMs: 1512.35, firstByteMs: 980, cleanup: "off", mic: "iPhone Microphone b" } }]);
});

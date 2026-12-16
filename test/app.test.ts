import { afterEach, expect, setSystemTime, test } from "bun:test";
import { createApp } from "../src/app";

const token = "a".repeat(64);

afterEach(() => setSystemTime());

function setup(turnsPerMinute = 30) {
  const spoken: string[] = [];
  const app = createApp({
    token,
    turnsPerMinute,
    speak: async (text) => {
      spoken.push(text);
      return new Response("audio", { headers: { "content-type": "audio/mpeg" } });
    },
    hear: async () => "",
  });
  const handle = async (request: Request) => (await app.fetch(request)) as Response;
  return { handle, spoken };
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
  expect((await handle(turn({ text: "hi" }, token))).status).toBe(401);
  expect(spoken).toEqual([]);
});

test("rejects bodies without usable text", async () => {
  const { handle, spoken } = setup();
  for (const body of ["not json", {}, { text: 42 }, { text: "   " }, { text: "x".repeat(2001) }]) {
    expect((await handle(turn(body))).status).toBe(400);
  }
  const plain = new Request("http://openbro/turn", { method: "POST", headers: { "content-type": "text/plain", authorization: `Bearer ${token}` }, body: "hi" });
  expect((await handle(plain)).status).toBe(415);
  expect(spoken).toEqual([]);
});

test("serves the installable app without a token and nothing else", async () => {
  const { handle } = setup();
  const page = await handle(new Request("http://openbro.example/", { headers: { host: "openbro.example" } }));
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toStartWith("text/html");
  expect(page.headers.get("content-security-policy")).toContain("connect-src 'self' wss://openbro.example");
  expect(await page.text()).toContain('rel="manifest"');
  const manifest = await (await handle(new Request("http://openbro/manifest.webmanifest"))).json();
  expect(manifest.display).toBe("standalone");
  for (const icon of manifest.icons) expect((await handle(new Request(`http://openbro${icon.src}`))).status).toBe(200);
  for (const path of ["/app.js", "/audio.js", "/capture.js", "/style.css", "/icon-180.png"]) {
    expect((await handle(new Request(`http://openbro${path}`))).status).toBe(200);
  }
  const odd = await handle(new Request("http://openbro/", { headers: { host: "evil.example\"; script-src *" } }));
  expect(odd.headers.get("content-security-policy")).not.toContain("evil");
  expect((await handle(new Request("http://openbro/", { method: "POST" }))).status).toBe(405);
  expect((await handle(new Request("http://openbro/other", { method: "POST" }))).status).toBe(404);
  expect((await handle(new Request("http://openbro/web/app.js"))).status).toBe(404);
  expect((await handle(new Request("http://openbro/turn"))).status).toBe(405);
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

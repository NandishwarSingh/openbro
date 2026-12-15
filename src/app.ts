import { timingSafeEqual } from "node:crypto";

type Speak = (text: string) => Promise<Response>;

const MAX_TEXT_LENGTH = 2000;
const MINUTE = 60_000;

export function createApp({ token, speak, turnsPerMinute }: { token: string; speak: Speak; turnsPerMinute: number }) {
  const expected = new TextEncoder().encode(`Bearer ${token}`);
  let windowStart = 0;
  let turnsInWindow = 0;

  function authorized(request: Request) {
    const given = new TextEncoder().encode(request.headers.get("authorization") ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  function withinLimit(now: number) {
    if (now - windowStart >= MINUTE) {
      windowStart = now;
      turnsInWindow = 0;
    }
    turnsInWindow += 1;
    return turnsInWindow <= turnsPerMinute;
  }

  return async function handle(request: Request) {
    if (new URL(request.url).pathname !== "/turn") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
    if (!withinLimit(Date.now())) return new Response("Too many requests", { status: 429 });
    const text = await readText(request);
    if (!text) return new Response("Send JSON with a text field", { status: 400 });
    console.log(JSON.stringify({ at: new Date().toISOString(), heard: text }));
    return speak(`तूने बोला: ${text}`);
  };
}

async function readText(request: Request) {
  const body = await request.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  return text.length > 0 && text.length <= MAX_TEXT_LENGTH ? text : null;
}

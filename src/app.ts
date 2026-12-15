import { timingSafeEqual } from "node:crypto";

type Speak = (text: string) => Promise<Response>;

const MAX_TEXT_LENGTH = 2000;
const MINUTE = 60_000;
const UNFINISHED_SENTENCE_TTL = 30_000;
const KEEP_GOING = "हाँ, आगे?";
const WORDS_THAT_CANNOT_END_A_SENTENCE = new Set([
  "aur", "ke", "ko", "se", "mein", "me", "par", "pe", "toh", "to", "lekin", "kyunki", "jo", "wali", "wala", "wale", "ka", "ya", "agar",
  "और", "के", "को", "से", "में", "पर", "पे", "तो", "लेकिन", "क्योंकि", "जो", "वाली", "वाला", "वाले", "का", "या", "अगर",
  "and", "or", "but", "the", "a", "an", "of", "with", "for", "in", "on", "एंड", "ऑर", "द",
]);

export function createApp({ token, speak, turnsPerMinute }: { token: string; speak: Speak; turnsPerMinute: number }) {
  const expected = new TextEncoder().encode(`Bearer ${token}`);
  let windowStart = 0;
  let turnsInWindow = 0;
  let unfinished = { text: "", at: 0 };
  let keepGoingAudio: ArrayBuffer | null = null;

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

  async function askToKeepGoing() {
    if (!keepGoingAudio) {
      const response = await speak(KEEP_GOING);
      if (!response.ok) return response;
      keepGoingAudio = await response.arrayBuffer();
    }
    return new Response(keepGoingAudio, { headers: { "content-type": "audio/mpeg" } });
  }

  return async function handle(request: Request) {
    if (new URL(request.url).pathname !== "/turn") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
    const now = Date.now();
    if (!withinLimit(now)) return new Response("Too many requests", { status: 429 });
    const heard = await readText(request);
    if (!heard) return new Response("Send JSON with a text field", { status: 400 });
    const text = unfinished.text && now - unfinished.at < UNFINISHED_SENTENCE_TTL ? `${unfinished.text} ${heard}` : heard;
    console.log(JSON.stringify({ at: new Date(now).toISOString(), heard, text }));
    if (endsMidSentence(text)) {
      unfinished = { text, at: now };
      return askToKeepGoing();
    }
    unfinished = { text: "", at: 0 };
    return speak(`तूने बोला: ${text}`);
  };
}

function endsMidSentence(text: string) {
  if (/\?\s*$/.test(text)) return false;
  const lastWord = text.toLowerCase().replace(/[।.,!…\s]+$/u, "").split(/\s+/).pop() ?? "";
  return WORDS_THAT_CANNOT_END_A_SENTENCE.has(lastWord);
}

async function readText(request: Request) {
  const body = await request.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  return text.length > 0 && text.length <= MAX_TEXT_LENGTH ? text : null;
}

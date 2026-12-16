import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";

type Speak = (text: string) => Promise<Response>;
type Hear = (audio: Blob) => Promise<string>;

const MAX_TEXT_LENGTH = 2000;
export const MAX_AUDIO_BYTES = 1_000_000;
const MIN_AUDIO_BYTES = 44 + 8_000;
const MINUTE = 60_000;
const UNFINISHED_SENTENCE_TTL = 30_000;
const KEEP_GOING = "हाँ, आगे?";
const WORDS_THAT_CANNOT_END_A_SENTENCE = new Set([
  "aur", "ke", "ko", "se", "mein", "me", "par", "pe", "toh", "to", "lekin", "kyunki", "jo", "wali", "wala", "wale", "ka", "ya", "agar",
  "और", "के", "को", "से", "में", "पर", "पे", "तो", "लेकिन", "क्योंकि", "जो", "वाली", "वाला", "वाले", "का", "या", "अगर",
  "and", "or", "but", "the", "a", "an", "of", "with", "for", "in", "on", "एंड", "ऑर", "द",
]);

const WEB_DIR = join(import.meta.dir, "..", "web");
const PAGES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/capture.js": { file: "capture.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon-180.png": { file: "icon-180.png", type: "image/png" },
  "/icon-192.png": { file: "icon-192.png", type: "image/png" },
  "/icon-512.png": { file: "icon-512.png", type: "image/png" },
};
const PAGE_HEADERS = {
  "cache-control": "no-cache",
  "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

export function createApp({ token, speak, hear, turnsPerMinute }: { token: string; speak: Speak; hear: Hear; turnsPerMinute: number }) {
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

  async function answer(heard: string, now: number, details: Record<string, number> = {}) {
    const text = unfinished.text && now - unfinished.at < UNFINISHED_SENTENCE_TTL ? `${unfinished.text} ${heard}` : heard;
    console.log(JSON.stringify({ at: new Date(now).toISOString(), heard, text, ...details }));
    if (endsMidSentence(text)) {
      unfinished = { text, at: now };
      return askToKeepGoing();
    }
    unfinished = { text: "", at: 0 };
    return speak(`तूने बोला: ${text}`);
  }

  async function answerRecording(request: Request, now: number) {
    const audio = await request.arrayBuffer();
    if (!isSpeechWav(audio)) return new Response("Send 16 kHz mono 16-bit WAV", { status: 400 });
    const started = performance.now();
    let heard: string;
    try {
      heard = cleanTranscript(await hear(new Blob([audio], { type: "audio/wav" })));
    } catch (error) {
      console.error("hearing", error);
      return new Response("Could not hear that", { status: 502 });
    }
    const hearingMs = Math.round(performance.now() - started);
    if (!heard) {
      console.log(JSON.stringify({ at: new Date(now).toISOString(), heard, hearingMs }));
      return new Response(null, { status: 204 });
    }
    const reply = await answer(heard, now, { hearingMs });
    const headers = new Headers(reply.headers);
    headers.set("x-heard", encodeURIComponent(heard));
    return new Response(reply.body, { status: reply.status, headers });
  }

  return async function handle(request: Request) {
    const { pathname } = new URL(request.url);
    const page = PAGES[pathname];
    if (page) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
      return new Response(Bun.file(join(WEB_DIR, page.file)), { headers: { "content-type": page.type, ...PAGE_HEADERS } });
    }
    if (pathname !== "/turn") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
    const now = Date.now();
    if (!withinLimit(now)) return new Response("Too many requests", { status: 429 });
    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.startsWith("audio/wav")) return answerRecording(request, now);
    if (!contentType.startsWith("application/json")) return new Response("Send audio/wav or JSON", { status: 415 });
    const heard = await readText(request);
    if (!heard) return new Response("Send JSON with a text field", { status: 400 });
    return answer(heard, now);
  };
}

function endsMidSentence(text: string) {
  if (/\?\s*$/.test(text)) return false;
  const lastWord = text.toLowerCase().replace(/[।.,!…\s]+$/u, "").split(/\s+/).pop() ?? "";
  return WORDS_THAT_CANNOT_END_A_SENTENCE.has(lastWord);
}

function cleanTranscript(text: string) {
  return text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ").replace(/\s+/g, " ").trim();
}

function isSpeechWav(audio: ArrayBuffer) {
  if (audio.byteLength < MIN_AUDIO_BYTES || audio.byteLength > MAX_AUDIO_BYTES) return false;
  const view = new DataView(audio);
  const tag = (at: number) => String.fromCharCode(...new Uint8Array(audio, at, 4));
  return (
    tag(0) === "RIFF" &&
    tag(8) === "WAVE" &&
    tag(12) === "fmt " &&
    view.getUint16(20, true) === 1 &&
    view.getUint16(22, true) === 1 &&
    view.getUint32(24, true) === 16_000 &&
    view.getUint16(34, true) === 16
  );
}

async function readText(request: Request) {
  const body = await request.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  return text.length > 0 && text.length <= MAX_TEXT_LENGTH ? text : null;
}

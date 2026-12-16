import type { Server } from "bun";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import type { Think } from "./brain";
import { createConversation, type Speak } from "./conversation";
import type { Hear } from "./hearing";
import { createTalk, newTalk } from "./talk";

const MAX_TEXT_LENGTH = 2000;
const MINUTE = 60_000;

const WEB_DIR = join(import.meta.dir, "..", "web");
const PAGES: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/audio.js": { file: "audio.js", type: "text/javascript; charset=utf-8" },
  "/capture.js": { file: "capture.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
  "/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/icon-180.png": { file: "icon-180.png", type: "image/png" },
  "/icon-192.png": { file: "icon-192.png", type: "image/png" },
  "/icon-512.png": { file: "icon-512.png", type: "image/png" },
};

export function createApp({ token, speak, hear, think, turnsPerMinute, recordings }: { token: string; speak: Speak; hear: Hear; think: Think; turnsPerMinute: number; recordings?: string }) {
  const expected = new TextEncoder().encode(token);
  const conversation = createConversation({ speak, think });
  let windowStart = 0;
  let turnsInWindow = 0;

  function checkToken(given: unknown) {
    const bytes = new TextEncoder().encode(typeof given === "string" ? given : "");
    return bytes.length === expected.length && timingSafeEqual(bytes, expected);
  }

  function withinLimit() {
    const now = Date.now();
    if (now - windowStart >= MINUTE) {
      windowStart = now;
      turnsInWindow = 0;
    }
    turnsInWindow += 1;
    return turnsInWindow <= turnsPerMinute;
  }

  async function answerText(request: Request) {
    const authorization = request.headers.get("authorization") ?? "";
    if (!authorization.startsWith("Bearer ") || !checkToken(authorization.slice(7))) return new Response("Unauthorized", { status: 401 });
    if (!withinLimit()) return new Response("Too many requests", { status: 429 });
    if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return new Response("Send JSON with a text field", { status: 415 });
    const heard = await readText(request);
    if (!heard) return new Response("Send JSON with a text field", { status: 400 });
    const text = conversation.join(heard);
    const { said, audio } = await conversation.answer(text);
    conversation.commit(text, said);
    console.log(JSON.stringify({ at: new Date().toISOString(), heard, text, said }));
    return audio;
  }

  function fetch(request: Request, server?: Server) {
    const { pathname } = new URL(request.url);
    const host = request.headers.get("host") ?? "";
    const page = PAGES[pathname];
    if (page) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
      return new Response(Bun.file(join(WEB_DIR, page.file)), { headers: { "content-type": page.type, ...pageHeaders(host) } });
    }
    if (pathname === "/talk") {
      const origin = request.headers.get("origin");
      if (!origin || !URL.canParse(origin) || new URL(origin).host !== host) return new Response("Forbidden", { status: 403 });
      if (server?.upgrade(request, { data: newTalk() })) return undefined;
      return new Response("Expected a WebSocket", { status: 426 });
    }
    if (pathname !== "/turn") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    return answerText(request);
  }

  const websocket = createTalk({ checkToken, withinLimit, hear, conversation, recordings });
  return { fetch, websocket };
}

function pageHeaders(host: string) {
  const socket = /^[\w.-]+(:\d+)?$/.test(host) ? ` wss://${host} ws://${host}` : "";
  return {
    "cache-control": "no-cache",
    "content-security-policy": `default-src 'self'; connect-src 'self'${socket}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
}

async function readText(request: Request) {
  const body = await request.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  return text.length > 0 && text.length <= MAX_TEXT_LENGTH ? text : null;
}

import type { Server } from "bun";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import type { Think } from "./brain";
import { INLINE_TYPES } from "./attachments";
import { createChat, readCaption, readChatText, readPeaks } from "./chat";
import { readWav } from "./media";
import { mkdirSync, readdirSync } from "node:fs";
import { createConversation, type Speak } from "./conversation";
import { createCeremonies, type Origin } from "./passkeys";
import { readSubscription, sendPush, type Vapid } from "./push";
import type { Hear } from "./hearing";
import type { Message, Store } from "./store";
import type { WhatsApp } from "./whatsapp";
import { createTalk, newTalk } from "./talk";

const MAX_TEXT_LENGTH = 2000;
const MINUTE = 60_000;
const PAGE_LIMIT = 100;
const PING_EVERY = 15_000;
const VISIBLE_FOR = 35_000;
const SESSION_COOKIE = "openbro_session";
const CLIENT_ID = /^[\w-]{8,64}$/;
const USER_ID = Buffer.from("openbro-owner").toString("base64url");
const FILE_ID = /^[\w-]{16}$/;
const MAX_VOICE_BYTES = 7 * 1024 * 1024;
export const MAX_FILE_BYTES = 150 * 1024 * 1024;

const WEB_DIR = join(import.meta.dir, "..", "web");
const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  webmanifest: "application/manifest+json",
  png: "image/png",
  woff2: "font/woff2",
  mjs: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
  onnx: "application/octet-stream",
};
const ROOT_DIR = join(import.meta.dir, "..");
const VENDOR: Record<string, string> = {
  "/vendor/ort.wasm.min.mjs": "node_modules/onnxruntime-web/dist/ort.wasm.min.mjs",
  "/vendor/ort-wasm-simd-threaded.mjs": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "/vendor/ort-wasm-simd-threaded.wasm": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  "/wake-models/melspectrogram.onnx": "models/openwakeword/melspectrogram.onnx",
  "/wake-models/embedding_model.onnx": "models/openwakeword/embedding_model.onnx",
};
const PAGES: Record<string, string> = Object.fromEntries(
  ["chat.js", "sw.js", "icons.js", "recorder.js", "audio.js", "capture.js", "style.css", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png", "fonts/atkinson-400.woff2", "fonts/atkinson-600.woff2", "fonts/atkinson-700.woff2"].map((file) => [`/${file}`, file]),
);
PAGES["/"] = "index.html";
PAGES["/wake"] = "wake.html";
PAGES["/wake.js"] = "wake.js";
PAGES["/listen.js"] = "listen.js";
PAGES["/wakeword.js"] = "wakeword.js";

export function createApp({ token, speak, hear, think, store, files, origins, turnsPerMinute, recordings, vapid, pushFetch, wake = join(files, "..", "wake"), whatsapp = null }: { token: string; speak: Speak; hear: Hear; think: Think; store: Store; files: string; origins: Origin[]; turnsPerMinute: number; recordings?: string; vapid?: Vapid; pushFetch?: typeof fetch; wake?: string; whatsapp?: WhatsApp | null }) {
  const expected = new TextEncoder().encode(token);
  const conversation = createConversation({ speak, think });
  const chat = createChat({ store, think, hear, speak, files, whatsapp });
  const ceremonies = createCeremonies({ origins });
  let windowStart = 0;
  let turnsInWindow = 0;
  let visibleAt = 0;

  chat.subscribe((message) => {
    if (message.author === "bro" && message.createdAt === message.updatedAt) void notify(message);
  });

  async function notify(message: Message) {
    if (!vapid || Date.now() - visibleAt < VISIBLE_FOR) return;
    const payload = { id: message.id, title: "OpenBro", body: preview(message), url: `/?m=${message.id}` };
    await Promise.all(
      store.pushes().map(async (subscription) => {
        try {
          const status = await sendPush(vapid, subscription, payload, pushFetch ? { fetcher: pushFetch } : {});
          if (status === 404 || status === 410) store.dropPush(subscription.endpoint);
          else store.pushed(subscription.endpoint, status < 400);
          if (status >= 400) console.error("push", status, new URL(subscription.endpoint).host);
        } catch (error) {
          store.pushed(subscription.endpoint, false);
          console.error("push", error instanceof Error ? error.message : error);
        }
      }),
    );
  }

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

  const signedIn = (request: Request) => store.checkSession(cookie(request, SESSION_COOKIE));

  async function answerText(request: Request) {
    const authorization = request.headers.get("authorization") ?? "";
    if (!authorization.startsWith("Bearer ") || !checkToken(authorization.slice(7))) return text("Unauthorized", 401);
    if (!withinLimit()) return text("Too many requests", 429);
    if (!isJson(request)) return text("Send JSON with a text field", 415);
    const heard = await readText(request);
    if (!heard) return text("Send JSON with a text field", 400);
    const { said, audio } = await conversation.answer(heard);
    conversation.commit(heard, said);
    console.log(JSON.stringify({ at: new Date().toISOString(), heard, said }));
    return audio;
  }

  function startSession(request: Request, body: unknown, status = 200) {
    const { secret, maxAge } = store.newSession();
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "set-cookie": sessionCookie(request, secret, maxAge) } });
  }

  function pairingCode(request: Request) {
    const authorization = request.headers.get("authorization") ?? "";
    if (!authorization.startsWith("Bearer ") || !checkToken(authorization.slice(7))) return text("Unauthorized", 401);
    return json({ code: store.newPairingCode(), minutes: 10 });
  }

  async function passkeys(request: Request, step: string) {
    if (request.method !== "POST") return text("Method not allowed", 405);
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!withinLimit()) return text("Too many tries, wait a minute", 429);
    const body = isJson(request) ? await request.json().catch(() => null) : null;
    const host = request.headers.get("host") ?? "";
    try {
      if (step === "register/options") {
        const allowed = signedIn(request) || (typeof body?.code === "string" && /^\d{8}$/.test(body.code) && store.usePairingCode(body.code));
        if (!allowed) return text("That code didn't work. Run bin/pair on the Mac for a new one", 401);
        const options = ceremonies.registerOptions(host, USER_ID);
        return options ? json(options) : text("This address can't use passkeys", 400);
      }
      if (step === "register") {
        const passkey = ceremonies.register(body?.response);
        store.addPasskey({ ...passkey, name: typeof body?.name === "string" ? body.name.slice(0, 60) : "" });
        return startSession(request, { ok: true }, 201);
      }
      if (step === "login/options") {
        const options = ceremonies.loginOptions(host);
        return options ? json(options) : text("This address can't use passkeys", 400);
      }
      if (step === "login") {
        const { id, signCount } = ceremonies.login(body?.response, (id) => store.passkey(id));
        store.usedPasskey(id, signCount);
        return startSession(request, { ok: true });
      }
    } catch (error) {
      console.error("passkey", step, error instanceof Error ? error.message : error);
      return text("Face ID didn't check out, try again", 401);
    }
    return text("Not found", 404);
  }

  function signOut(request: Request) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    store.endSession(cookie(request, SESSION_COOKIE));
    return new Response(null, { status: 204, headers: { "set-cookie": sessionCookie(request, "", 0) } });
  }

  function listMessages(request: Request) {
    const params = new URL(request.url).searchParams;
    const before = Number(params.get("before") ?? 0);
    const limit = Math.min(Math.max(Number(params.get("limit") ?? 50) || 50, 1), PAGE_LIMIT);
    return json({ messages: chat.page(limit, Number.isInteger(before) && before > 0 ? before : undefined) });
  }

  async function sendMessage(request: Request) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!withinLimit()) return text("Too many messages, wait a minute", 429);
    if (!isJson(request)) return text("Send JSON with clientId and text", 415);
    const body = await request.json().catch(() => null);
    const messageText = readChatText(body?.text);
    if (!messageText || typeof body?.clientId !== "string" || !CLIENT_ID.test(body.clientId)) return text("Send JSON with clientId and text", 400);
    const { message, created } = chat.send({ clientId: body.clientId, text: messageText, source: body.source === "laptop" ? "laptop" : "phone" });
    return json({ message }, created ? 201 : 200);
  }

  async function sendVoice(request: Request) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!withinLimit()) return text("Too many messages, wait a minute", 429);
    if (!(request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return text("Send a form with clientId and audio", 415);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_VOICE_BYTES) return text("That voice note is too big", 413);
    const form = await request.formData().catch(() => null);
    const clientId = form?.get("clientId");
    const audio = form?.get("audio");
    if (typeof clientId !== "string" || !CLIENT_ID.test(clientId) || !(audio instanceof Blob)) return text("Send a form with clientId and audio", 400);
    if (audio.size > MAX_VOICE_BYTES) return text("That voice note is too big", 413);
    const result = await chat.sendVoice({ clientId, wav: new Uint8Array(await audio.arrayBuffer()), peaks: readPeaks(form?.get("peaks")), source: form?.get("source") === "laptop" ? "laptop" : "phone" });
    if (!result) return text("Send a mono 16-bit WAV between 0.3 s and 2 minutes", 400);
    return json({ message: result.message }, result.created ? 201 : 200);
  }

  async function readUpload(request: Request) {
    if (!(request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return { error: text("Send a form with a file", 415) };
    if (Number(request.headers.get("content-length") ?? 0) > MAX_FILE_BYTES + 64 * 1024) return { error: text("That file is too big, the limit is 150 MB", 413) };
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const caption = readCaption(form?.get("caption") ?? "");
    if (!(file instanceof Blob) || file.size === 0 || caption === null) return { error: text("Send a form with a file", 400) };
    if (file.size > MAX_FILE_BYTES) return { error: text("That file is too big, the limit is 150 MB", 413) };
    return { form: form!, file, caption, name: file instanceof File ? file.name : "file" };
  }

  async function sendFile(request: Request) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!withinLimit()) return text("Too many messages, wait a minute", 429);
    const upload = await readUpload(request);
    if (upload.error) return upload.error;
    const clientId = upload.form.get("clientId");
    if (typeof clientId !== "string" || !CLIENT_ID.test(clientId)) return text("Send a form with clientId and a file", 400);
    const { message, created } = await chat.sendFile({ clientId, bytes: new Uint8Array(await upload.file.arrayBuffer()), name: upload.name, caption: upload.caption, source: upload.form.get("source") === "laptop" ? "laptop" : "phone" });
    return json({ message }, created ? 201 : 200);
  }

  async function sendFromMac(request: Request) {
    const authorization = request.headers.get("authorization") ?? "";
    if (!authorization.startsWith("Bearer ") || !checkToken(authorization.slice(7))) return text("Unauthorized", 401);
    if (!withinLimit()) return text("Too many requests", 429);
    const upload = await readUpload(request);
    if (upload.error) return upload.error;
    const message = await chat.sendFromMac({ bytes: new Uint8Array(await upload.file.arrayBuffer()), name: upload.name, caption: upload.caption });
    return json({ message }, 201);
  }

  function serveFile(request: Request, id: string, preview: boolean) {
    const found = FILE_ID.test(id) ? chat.file(id) : null;
    const path = preview ? found?.previewPath : found?.path;
    if (!found || !path) return text("Not found", 404);
    const file = Bun.file(path);
    const size = file.size;
    const inline = preview || INLINE_TYPES.has(found.type);
    const headers = {
      "content-type": preview ? "image/jpeg" : inline ? found.type : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(found.name || "file")}`,
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(found.type === "application/pdf" && !preview ? {} : { "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox" }),
    };
    const range = (request.headers.get("range") ?? "").match(/^bytes=(\d*)-(\d*)$/);
    if (!range || (!range[1] && !range[2])) return new Response(file, { headers: { ...headers, "content-length": String(size) } });
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(file.slice(start, end + 1), { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }

  function retryMessage(request: Request, id: number) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!withinLimit()) return text("Too many messages, wait a minute", 429);
    const message = chat.retry(id);
    return message ? json({ message }) : text("Nothing to retry", 404);
  }

  async function subscribePush(request: Request) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!vapid) return text("Notifications aren't set up on the Mac", 503);
    const body = isJson(request) ? await request.json().catch(() => null) : null;
    if (request.method === "DELETE") {
      if (typeof body?.endpoint === "string") store.dropPush(body.endpoint);
      return new Response(null, { status: 204 });
    }
    const subscription = readSubscription(body?.subscription);
    if (!subscription) return text("Send a push subscription from a known push service", 400);
    store.savePush(subscription);
    return new Response(null, { status: 204 });
  }

  function wakeCounts() {
    const list = (kind: string) => {
      try {
        return readdirSync(join(wake, kind)).filter((name) => name.endsWith(".wav"));
      } catch {
        return [];
      }
    };
    const seconds = (kind: string) => Math.round(list(kind).reduce((total, name) => total + Number(name.split("-")[1]?.replace(".wav", "") || 0), 0));
    return { phrase: list("phrase").length, roomSeconds: seconds("room"), test: list("test").length, roomtestSeconds: seconds("roomtest") };
  }

  async function wakeSample(request: Request) {
    if (request.method === "GET") return json(wakeCounts());
    if (request.method !== "POST") return text("Method not allowed", 405);
    if (!sameOrigin(request)) return text("Forbidden", 403);
    if (!withinLimit()) return text("Too many recordings, wait a minute", 429);
    if (Number(request.headers.get("content-length") ?? 0) > 8 * 1024 * 1024) return text("That recording is too big", 413);
    const form = await request.formData().catch(() => null);
    const kind = form?.get("kind");
    const audio = form?.get("audio");
    if (!["phrase", "room", "test", "roomtest"].includes(String(kind)) || !(audio instanceof Blob) || audio.size > 8 * 1024 * 1024) return text("Send a phrase or room recording", 400);
    const bytes = new Uint8Array(await audio.arrayBuffer());
    const info = readWav(bytes);
    const short = kind === "phrase" || kind === "test";
    if (!info || info.seconds < 0.5 || info.seconds > (short ? 5 : 70)) return text("Send a mono 16-bit WAV of the right length", 400);
    mkdirSync(join(wake, String(kind)), { recursive: true });
    await Bun.write(join(wake, String(kind), `${Date.now()}-${Math.round(info.seconds)}.wav`), bytes);
    return json(wakeCounts(), 201);
  }

  async function presence(request: Request) {
    if (!sameOrigin(request)) return text("Forbidden", 403);
    const body = isJson(request) ? await request.json().catch(() => null) : null;
    visibleAt = body?.visible === true ? Date.now() : 0;
    return new Response(null, { status: 204 });
  }

  function events(request: Request) {
    const encoder = new TextEncoder();
    let stop = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            stop();
          }
        };
        const unsubscribe = chat.subscribe((message) => write(`event: message\ndata: ${JSON.stringify(message)}\n\n`));
        const ping = setInterval(() => write("event: ping\ndata: {}\n\n"), PING_EVERY);
        stop = () => {
          clearInterval(ping);
          unsubscribe();
        };
        request.signal.addEventListener("abort", () => {
          stop();
          try {
            controller.close();
          } catch {}
        });
        write("retry: 2000\n\n");
      },
      cancel: () => stop(),
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  function api(request: Request, pathname: string) {
    const { method } = request;
    if (pathname === "/api/send") return method === "POST" ? sendFromMac(request) : text("Method not allowed", 405);
    if (pathname === "/api/pair") return method === "POST" ? pairingCode(request) : text("Method not allowed", 405);
    if (pathname.startsWith("/api/passkeys/")) return passkeys(request, pathname.slice("/api/passkeys/".length));
    if (pathname === "/api/session") {
      if (method === "GET") return json({ signedIn: signedIn(request), passkeys: store.passkeyCount() > 0 });
      if (method === "DELETE") return signOut(request);
      return text("Method not allowed", 405);
    }
    if (!signedIn(request)) return text("Unauthorized", 401);
    if (pathname === "/api/messages") {
      if (method === "GET") return listMessages(request);
      if (method === "POST") return sendMessage(request);
      return text("Method not allowed", 405);
    }
    if (pathname === "/api/voice") return method === "POST" ? sendVoice(request) : text("Method not allowed", 405);
    if (pathname === "/api/files") return method === "POST" ? sendFile(request) : text("Method not allowed", 405);
    const file = pathname.match(/^\/api\/files\/([^/]+?)(\/preview)?$/);
    if (file) return method === "GET" || method === "HEAD" ? serveFile(request, file[1], Boolean(file[2])) : text("Method not allowed", 405);
    const draft = pathname.match(/^\/api\/drafts\/(\d+)\/(send|cancel)$/);
    if (draft) {
      if (method !== "POST") return text("Method not allowed", 405);
      if (!sameOrigin(request)) return text("Forbidden", 403);
      if (draft[2] === "cancel") return chat.cancelDraft(Number(draft[1])) ? new Response(null, { status: 204 }) : text("Nothing to cancel", 404);
      return chat.confirmDraft(Number(draft[1])).then((result) => (result ? json(result, result.ok ? 200 : 502) : text("Nothing to send", 404)));
    }
    const retry = pathname.match(/^\/api\/messages\/(\d+)\/retry$/);
    if (retry) return method === "POST" ? retryMessage(request, Number(retry[1])) : text("Method not allowed", 405);
    if (pathname === "/api/events") return method === "GET" ? events(request) : text("Method not allowed", 405);
    if (pathname === "/api/push/key") return method === "GET" ? (vapid ? json({ publicKey: vapid.publicKey }) : text("Notifications aren't set up on the Mac", 503)) : text("Method not allowed", 405);
    if (pathname === "/api/push/subscription") return method === "POST" || method === "DELETE" ? subscribePush(request) : text("Method not allowed", 405);
    if (pathname === "/api/presence") return method === "POST" ? presence(request) : text("Method not allowed", 405);
    if (pathname === "/api/wake/samples") return wakeSample(request);
    if (pathname === "/api/wake/model") {
      if (method !== "GET") return text("Method not allowed", 405);
      const model = Bun.file(join(wake, "model.json"));
      return model.size > 0 ? new Response(model, { headers: { "content-type": "application/json", "cache-control": "no-store" } }) : text("No wake word model yet", 404);
    }
    return text("Not found", 404);
  }

  function fetch(request: Request, server?: Server) {
    const { pathname } = new URL(request.url);
    const host = request.headers.get("host") ?? "";
    const page = PAGES[pathname];
    if (page) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
      const type = TYPES[page.split(".").pop()!];
      const cache = page.startsWith("fonts/") ? "public, max-age=31536000, immutable" : "no-cache";
      return new Response(Bun.file(join(WEB_DIR, page)), { headers: { "content-type": type, ...pageHeaders(host), "cache-control": cache } });
    }
    const vendored = VENDOR[pathname];
    if (vendored) {
      if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
      return new Response(Bun.file(join(ROOT_DIR, vendored)), { headers: { "content-type": TYPES[vendored.split(".").pop()!], "cache-control": "public, max-age=604800", "x-content-type-options": "nosniff" } });
    }
    if (pathname.startsWith("/api/")) return api(request, pathname);
    if (pathname === "/talk") {
      if (!sameOrigin(request)) return text("Forbidden", 403);
      if (!signedIn(request)) return text("Unauthorized", 401);
      if (server?.upgrade(request, { data: newTalk() })) return undefined;
      return text("Expected a WebSocket", 426);
    }
    if (pathname !== "/turn") return text("Not found", 404);
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    return answerText(request);
  }

  chat.resume();
  const websocket = createTalk({ withinLimit, hear, conversation, recordings });
  return { fetch, websocket, chat };
}

function preview(message: Message) {
  const words = message.body.replace(/\s+/g, " ").trim();
  const cut = (value: string) => (value.length > 180 ? `${value.slice(0, 177)}...` : value);
  if (message.kind === "voice") return cut(`Voice note: ${words}`);
  if (message.kind !== "text") return cut(`Sent ${message.file?.name || "a file"}${words ? `: ${words}` : ""}`);
  return cut(words);
}

function text(body: string, status: number) {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

function isJson(request: Request) {
  return (request.headers.get("content-type") ?? "").startsWith("application/json");
}

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return Boolean(origin && URL.canParse(origin) && new URL(origin).host === request.headers.get("host"));
}

function cookie(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}

function sessionCookie(request: Request, secret: string, maxAge: number) {
  const secure = request.headers.get("x-forwarded-proto") === "https" || new URL(request.url).protocol === "https:";
  return `${SESSION_COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function pageHeaders(host: string) {
  const socket = /^[\w.-]+(:\d+)?$/.test(host) ? ` wss://${host} ws://${host}` : "";
  return {
    "content-security-policy": `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'${socket}; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
}

async function readText(request: Request) {
  const body = await request.json().catch(() => null);
  const value = typeof body?.text === "string" ? body.text.trim() : "";
  return value.length > 0 && value.length <= MAX_TEXT_LENGTH ? value : null;
}

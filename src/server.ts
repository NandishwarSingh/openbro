import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app";
import { createECDH } from "node:crypto";
import { createBrain, systemPrompt } from "./brain";
import { createScribe, createWhisper, withBackup } from "./hearing";
import { readOrigins } from "./passkeys";
import { openStore } from "./store";
import { createWhatsApp } from "./whatsapp";
import { createVoice } from "./voice";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const recordings = process.env.OPENBRO_RECORDINGS;
if (recordings) mkdirSync(recordings, { recursive: true });

const dataDir = process.env.OPENBRO_DATA ?? join(import.meta.dir, "..", "data");
mkdirSync(dataDir, { recursive: true });
const store = openStore(join(dataDir, "openbro.db"));
const files = join(dataDir, "files");
mkdirSync(files, { recursive: true });

const vapidPrivate = process.env.OPENBRO_VAPID_PRIVATE;
const vapid = vapidPrivate
  ? (() => {
      const ecdh = createECDH("prime256v1");
      ecdh.setPrivateKey(Buffer.from(vapidPrivate, "base64url"));
      return { privateKey: vapidPrivate, publicKey: ecdh.getPublicKey().toString("base64url"), subject: process.env.OPENBRO_VAPID_SUBJECT ?? "https://openbro.nandishwarsingh.com" };
    })()
  : undefined;
if (!vapid) console.log("notifications are off: OPENBRO_VAPID_PRIVATE is not set");

const elevenLabsKey = required("ELEVENLABS_API_KEY");
const sendOn = process.env.OPENBRO_WHATSAPP_SEND === "on";
const brain = createBrain({ model: process.env.OPENBRO_BRAIN_MODEL ?? "claude-opus-5-5", effort: process.env.OPENBRO_BRAIN_EFFORT ?? "low", system: systemPrompt({ whatsapp: sendOn }) });
const app = createApp({
  token: required("OPENBRO_TOKEN"),
  speak: createVoice(elevenLabsKey),
  hear: withBackup(createScribe(elevenLabsKey), createWhisper(process.env.OPENBRO_WHISPER_URL ?? "http://127.0.0.1:7701/inference")),
  think: brain.think,
  store,
  files,
  origins: readOrigins(process.env.OPENBRO_ORIGINS ?? "https://openbro.nandishwarsingh.com,http://localhost:7700"),
  vapid,
  whatsapp: sendOn ? createWhatsApp() : null,
  turnsPerMinute: 60,
  recordings,
});

const server = Bun.serve({
  hostname: required("OPENBRO_HOST"),
  port: Number(process.env.OPENBRO_PORT ?? 7700),
  maxRequestBodySize: 160 * 1024 * 1024,
  idleTimeout: 60,
  fetch: app.fetch,
  websocket: app.websocket,
});

console.log(`openbro listening on ${server.url}`);

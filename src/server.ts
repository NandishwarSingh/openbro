import { mkdirSync } from "node:fs";
import { createApp, MAX_AUDIO_BYTES } from "./app";
import { createHearing } from "./hearing";
import { createVoice } from "./voice";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const recordings = process.env.OPENBRO_RECORDINGS;
if (recordings) mkdirSync(recordings, { recursive: true });

const server = Bun.serve({
  hostname: required("OPENBRO_HOST"),
  port: Number(process.env.OPENBRO_PORT ?? 7700),
  maxRequestBodySize: MAX_AUDIO_BYTES + 1024,
  fetch: createApp({
    token: required("OPENBRO_TOKEN"),
    speak: createVoice(required("ELEVENLABS_API_KEY")),
    hear: createHearing(process.env.OPENBRO_WHISPER_URL ?? "http://127.0.0.1:7701/inference"),
    turnsPerMinute: 60,
    recordings,
  }),
});

console.log(`openbro listening on ${server.url}`);

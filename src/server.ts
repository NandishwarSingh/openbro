import { createApp } from "./app";
import { createVoice } from "./voice";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const server = Bun.serve({
  hostname: required("OPENBRO_HOST"),
  port: Number(process.env.OPENBRO_PORT ?? 7700),
  maxRequestBodySize: 64 * 1024,
  fetch: createApp({
    token: required("OPENBRO_TOKEN"),
    speak: createVoice(required("ELEVENLABS_API_KEY")),
    turnsPerMinute: 30,
  }),
});

console.log(`openbro listening on ${server.url}`);

import type { ServerWebSocket, WebSocketHandler } from "bun";
import { join } from "node:path";
import { cleanTranscript, type createConversation } from "./conversation";
import type { Hear } from "./hearing";
type Result = { run: number; heard: string; text: string; said: string; hearingMs: number; thinkMs: number; voiceMs: number };

export type TalkData = {
  authed: boolean;
  turn: number;
  generation: number;
  chunks: Uint8Array[];
  bytes: number;
  rate: number;
  result: Result | null;
  controller: AbortController | null;
  helloTimer?: ReturnType<typeof setTimeout>;
};

const HELLO_TIMEOUT = 5_000;
const MAX_TURN_SECONDS = 30;
const AUDIO_RATES = [16_000, 24_000, 48_000];
const PHONE_NUMBERS = ["stopToPlayMs", "stopToReadyMs", "pauseToReadyMs", "decodeMs", "replySeconds", "waitMs", "unsentBytes", "micRate", "contextRate"];

export function newTalk(): TalkData {
  return { authed: false, turn: 0, generation: 0, chunks: [], bytes: 0, rate: 16_000, result: null, controller: null };
}

export function createTalk({
  checkToken,
  withinLimit,
  hear,
  conversation,
  recordings,
}: {
  checkToken: (given: unknown) => boolean;
  withinLimit: () => boolean;
  hear: Hear;
  conversation: ReturnType<typeof createConversation>;
  recordings?: string;
}): WebSocketHandler<TalkData> {
  function stopRun(talk: TalkData) {
    talk.generation += 1;
    talk.controller?.abort();
    talk.controller = null;
  }

  function reset(talk: TalkData, turn = 0) {
    talk.turn = turn;
    stopRun(talk);
    talk.chunks = [];
    talk.bytes = 0;
    talk.result = null;
  }

  async function runTurn(ws: ServerWebSocket<TalkData>, run: number) {
    const talk = ws.data;
    stopRun(talk);
    const generation = talk.generation;
    const controller = new AbortController();
    talk.controller = controller;
    const turn = talk.turn;
    if (!withinLimit()) return send(ws, { type: "error", message: "Too many turns, wait a minute" });
    const started = performance.now();
    let heard: string;
    try {
      heard = cleanTranscript(await hear(new Blob([wav(talk.chunks, talk.bytes, talk.rate)], { type: "audio/wav" })));
    } catch (error) {
      console.error("hearing", error);
      if (generation === talk.generation) send(ws, { type: "error", message: "Could not hear that" });
      return;
    }
    const hearingMs = since(started);
    if (generation !== talk.generation) return;
    if (!heard) {
      talk.result = { run, heard, text: "", said: "", hearingMs, thinkMs: 0, voiceMs: 0 };
      return send(ws, { type: "nothing", turn, run });
    }
    const text = conversation.join(heard);
    const answerStarted = performance.now();
    let answer;
    try {
      answer = await conversation.answer(text, controller.signal);
    } catch {
      return;
    }
    const audio = answer.audio.ok ? new Uint8Array(await answer.audio.arrayBuffer()) : null;
    const voiceMs = since(answerStarted) - answer.thinkMs;
    if (generation !== talk.generation) return;
    if (!audio) return send(ws, { type: "error", message: "The voice failed" });
    const { said, thinkMs } = answer;
    talk.result = { run, heard, text, said, hearingMs, thinkMs, voiceMs };
    ws.send(frame({ type: "reply", turn, run, heard, said, hearingMs, thinkMs, voiceMs }, audio));
  }

  function finish(talk: TalkData, run: number, timing: unknown) {
    const result = talk.result;
    if (!result || result.run !== run) return;
    if (result.text) conversation.commit(result.text, result.said);
    const at = new Date().toISOString();
    const bytes = talk.bytes;
    const audio = recordings ? wav(talk.chunks, bytes, talk.rate) : null;
    reset(talk);
    console.log(JSON.stringify({ at, bytes, runs: run, ...result, phone: numbers(timing, PHONE_NUMBERS) }));
    if (recordings && audio) void Bun.write(join(recordings, `${at.replace(/[:.]/g, "-")}.wav`), audio);
  }

  function onText(ws: ServerWebSocket<TalkData>, raw: string) {
    const talk = ws.data;
    const message = parse(raw);
    if (!message) return;
    if (!talk.authed) {
      if (message.type !== "hello" || !withinLimit() || !checkToken(message.token)) return ws.close(4001, "Unauthorized");
      talk.authed = true;
      talk.rate = AUDIO_RATES.includes(message.audioRate as number) ? (message.audioRate as number) : 16_000;
      clearTimeout(talk.helloTimer);
      console.log(JSON.stringify({ connected: new Date().toISOString(), mic: String(message.mic ?? "").replace(/[^\w ().,-]/g, "").slice(0, 60), cleanup: message.cleanup === "off" ? "off" : "on", audioRate: talk.rate, ...numbers(message, PHONE_NUMBERS) }));
      return send(ws, { type: "ready" });
    }
    const turn = Number(message.turn);
    if (!Number.isInteger(turn) || turn <= 0) return;
    if (message.type === "start") return reset(talk, turn);
    if (turn !== talk.turn) return;
    if (message.type === "pause" && Number.isInteger(message.run) && talk.bytes > 0) return void runTurn(ws, message.run as number);
    if (message.type === "resume") {
      stopRun(talk);
      talk.result = null;
      return;
    }
    if (message.type === "cancel") return reset(talk);
    if (message.type === "played") return finish(talk, Number(message.run), message.timing);
  }

  return {
    maxPayloadLength: 64 * 1024,
    open(ws) {
      ws.data.helloTimer = setTimeout(() => ws.data.authed || ws.close(4001, "Unauthorized"), HELLO_TIMEOUT);
    },
    message(ws, message) {
      if (typeof message === "string") return onText(ws, message);
      const talk = ws.data;
      if (!talk.authed || !talk.turn || message.byteLength % 2 || talk.bytes + message.byteLength > talk.rate * 2 * MAX_TURN_SECONDS) return;
      talk.chunks.push(new Uint8Array(message));
      talk.bytes += message.byteLength;
    },
    close(ws) {
      clearTimeout(ws.data.helloTimer);
      stopRun(ws.data);
    },
  };
}

function send(ws: ServerWebSocket<TalkData>, message: object) {
  ws.send(JSON.stringify(message));
}

function parse(raw: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && typeof value.type === "string" ? value : null;
  } catch {
    return null;
  }
}

function numbers(source: unknown, keys: string[]) {
  const picked: Record<string, number> = {};
  if (!source || typeof source !== "object") return picked;
  for (const key of keys) {
    const value = (source as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e7) picked[key] = Math.round(value * 100) / 100;
  }
  return picked;
}

function since(start: number) {
  return Math.round(performance.now() - start);
}

function frame(header: object, audio: Uint8Array) {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.length + audio.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  out.set(audio, 4 + json.length);
  return out;
}

function wav(chunks: Uint8Array[], bytes: number, rate: number) {
  const out = new Uint8Array(44 + bytes);
  const view = new DataView(out.buffer);
  const write = (at: number, text: string) => [...text].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, bytes, true);
  let offset = 44;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Think } from "./brain";
import { cleanTranscript } from "./conversation";
import type { Hear } from "./hearing";
import { readWav, toAac } from "./media";
import type { Message, Store } from "./store";

const HISTORY_MESSAGES = 40;
const HISTORY_WINDOW = 24 * 3_600_000;
const MAX_TEXT_LENGTH = 4000;
const MAX_VOICE_SECONDS = 125;
const NOTHING_HEARD = "Kuch sunai nahi diya bhai, phir se bhej.";

export function createChat({ store, think, hear, files }: { store: Store; think: Think; hear: Hear; files: string }) {
  const listeners = new Set<(message: Message) => void>();
  const queue: number[] = [];
  let working = false;

  function emit(message: Message | null) {
    if (message) for (const listener of listeners) listener(message);
  }

  function prompt(mine: Message) {
    const now = new Date();
    const before = store.since(now.getTime() - HISTORY_WINDOW).filter((message) => message.id < mine.id);
    const shown = before.slice(-HISTORY_MESSAGES);
    const hidden = before.length > shown.length || (shown.length > 0 && store.page(1, shown[0].id).length > 0);
    const earlier = shown.map((message) => `${message.author === "me" ? (message.kind === "voice" ? "Me (voice note)" : "Me") : "You"}: ${message.body}`).join("\n");
    const time = now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
    return `It is ${time} in India.\n${earlier ? `\n${hidden ? "The latest part of this chat (older messages aren't shown to you):" : "Earlier in this chat:"}\n${earlier}\n` : ""}\n${mine.kind === "voice" ? "This came as a voice note, through speech recognition" : "This came as a typed chat message"}; reply as a chat message.\nMe now: ${mine.body}`;
  }

  async function work() {
    if (working) return;
    working = true;
    while (queue.length > 0) {
      const mine = store.message(queue.shift()!);
      if (!mine || mine.status === "done") continue;
      emit(store.setStatus(mine.id, "working"));
      try {
        if (mine.kind === "voice" && !mine.body) {
          const heard = await listen(mine);
          if (!heard) {
            emit(store.addMessage({ author: "bro", body: NOTHING_HEARD, replyTo: mine.id, status: "done", source: mine.source }));
            emit(store.setStatus(mine.id, "done"));
            continue;
          }
          Object.assign(mine, store.setBody(mine.id, heard));
          emit(mine);
        }
        const said = withoutEmoji(await think(prompt(mine)));
        if (!said) throw new Error("empty answer");
        emit(store.addMessage({ author: "bro", body: said, replyTo: mine.id, status: "done", source: mine.source }));
        emit(store.setStatus(mine.id, "done"));
      } catch (error) {
        console.error("chat", error instanceof Error ? error.message : error);
        emit(store.setStatus(mine.id, "failed"));
      }
    }
    working = false;
  }

  async function listen(mine: Message) {
    const file = mine.file!;
    const wav = join(files, `${file.id}.wav`);
    const original = Bun.file(wav);
    const audio = (await original.exists()) ? new Blob([await original.arrayBuffer()], { type: "audio/wav" }) : new Blob([await Bun.file(join(files, `${file.id}.m4a`)).arrayBuffer()], { type: "audio/mp4" });
    const heard = cleanTranscript(await hear(audio));
    await rm(wav, { force: true });
    console.log(JSON.stringify({ at: new Date().toISOString(), voice: mine.id, seconds: file.duration, heard }));
    return heard;
  }

  function enqueue(id: number) {
    queue.push(id);
    void work();
  }

  return {
    send({ clientId, text, source = "phone" }: { clientId: string; text: string; source?: string }) {
      const existing = store.messageByClientId(clientId);
      if (existing) return { message: existing, created: false };
      const message = store.addMessage({ clientId, author: "me", body: text, status: "sent", source });
      emit(message);
      enqueue(message.id);
      return { message, created: true };
    },
    async sendVoice({ clientId, wav, peaks, source = "phone" }: { clientId: string; wav: Uint8Array; peaks: number[] | null; source?: string }) {
      const existing = store.messageByClientId(clientId);
      if (existing) return { message: existing, created: false };
      const info = readWav(wav);
      if (!info || info.seconds < 0.3 || info.seconds > MAX_VOICE_SECONDS) return null;
      const id = randomBytes(12).toString("base64url");
      const wavPath = join(files, `${id}.wav`);
      const aacPath = join(files, `${id}.m4a`);
      await Bun.write(wavPath, wav);
      await toAac(wavPath, aacPath);
      let message;
      try {
        message = store.addMessage({
          clientId,
          author: "me",
          kind: "voice",
          body: "",
          status: "sent",
          source,
          file: { id, kind: "voice", type: "audio/mp4", stored: `${id}.m4a`, size: Bun.file(aacPath).size, duration: Math.round(info.seconds * 100) / 100, peaks },
        });
      } catch (error) {
        await Promise.all([rm(wavPath, { force: true }), rm(aacPath, { force: true })]);
        const raced = store.messageByClientId(clientId);
        if (raced) return { message: raced, created: false };
        throw error;
      }
      emit(message);
      enqueue(message.id);
      return { message, created: true };
    },
    file: (id: string) => {
      const file = store.file(id);
      return file ? { ...file, path: join(files, file.stored) } : null;
    },
    retry(id: number) {
      const mine = store.message(id);
      if (!mine || mine.author !== "me" || mine.status !== "failed") return null;
      const message = store.setStatus(id, "sent")!;
      emit(message);
      enqueue(id);
      return message;
    },
    resume() {
      for (const message of store.unfinished()) enqueue(message.id);
    },
    subscribe(listener: (message: Message) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    page: (limit: number, before?: number) => store.page(limit, before),
    idle: () => !working && queue.length === 0,
  };
}

export type Chat = ReturnType<typeof createChat>;

export function readChatText(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > 0 && text.length <= MAX_TEXT_LENGTH ? text : null;
}

export function withoutEmoji(text: string) {
  return text
    .replace(/(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:[\u{FE0F}\u{1F3FB}-\u{1F3FF}]|\u{200D}\p{Extended_Pictographic})*/gu, "").replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
}

export function readPeaks(value: unknown) {
  if (typeof value !== "string" || value.length > 400) return null;
  const peaks = value.split(",").map(Number);
  return peaks.length >= 1 && peaks.length <= 64 && peaks.every((peak) => Number.isInteger(peak) && peak >= 0 && peak <= 100) ? peaks : null;
}

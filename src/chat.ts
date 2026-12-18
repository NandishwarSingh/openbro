import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { blocks, prepare, sniff, type Block, type Kind } from "./attachments";
import { parseAnswer, type Think } from "./brain";
import { cleanTranscript, type Speak } from "./conversation";
import type { Hear } from "./hearing";
import { audioShape, readWav, toAac } from "./media";
import type { Draft, Message, Store } from "./store";
import type { WhatsApp } from "./whatsapp";

const HISTORY_MESSAGES = 40;
const HISTORY_WINDOW = 24 * 3_600_000;
const FOLLOW_UP_WINDOW = 10 * 60_000;
const DRAFT_TTL = 15 * 60_000;
const SEND_INTENT = /bhej|send|msg|message|whats ?app|reply|bol\b|bolo|bata de|keh|kah|text kar|भेज|मैसेज|बोल|कह|बता दे|जवाब/i;
const MAX_TEXT_LENGTH = 4000;
const MAX_VOICE_SECONDS = 125;
const NOTHING_HEARD = "Kuch sunai nahi diya bhai, phir se bhej.";
const AUDIO_TYPES: Record<string, string> = { "audio/mpeg": "mp3", "audio/wav": "wav", "audio/mp4": "m4a" };
const ATTACHMENTS = new Set(["image", "video", "pdf", "document", "plain", "file"]);
const NAMES: Record<string, string> = { image: "photo", video: "video", pdf: "PDF", document: "document", plain: "text file", file: "file", voice: "voice note" };

const newId = () => randomBytes(12).toString("base64url");

export function createChat({ store, think, hear, speak, files, whatsapp = null }: { store: Store; think: Think; hear: Hear; speak: Speak; files: string; whatsapp?: WhatsApp | null }) {
  const listeners = new Set<(message: Message) => void>();
  const queue: number[] = [];
  let working = false;

  function emit(message: Message | null) {
    if (message) for (const listener of listeners) listener(message);
  }

  function describe(message: Message) {
    const who = message.author === "me" ? "Me" : "You";
    if (message.kind === "text") return `${who}: ${message.body}`;
    if (message.kind === "voice") return `${who} (voice note): ${message.body}`;
    const name = message.file?.name ? ` "${message.file.name}"` : "";
    return `${who} (${message.author === "me" ? "sent" : "sent me"} a ${NAMES[message.kind] ?? "file"}${name}): ${message.body || "(no message)"}`;
  }

  function context(mine: Message) {
    const now = new Date();
    const before = store.since(now.getTime() - HISTORY_WINDOW).filter((message) => message.id < mine.id);
    const shown = before.slice(-HISTORY_MESSAGES);
    const hidden = before.length > shown.length || (shown.length > 0 && store.page(1, shown[0].id).length > 0);
    const earlier = shown.map(describe).join("\n");
    const time = now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
    return `It is ${time} in India.\n${earlier ? `\n${hidden ? "The latest part of this chat (older messages aren't shown to you):" : "Earlier in this chat:"}\n${earlier}\n` : ""}`;
  }

  function instruction(mine: Message) {
    if (mine.kind === "voice") return "This came as a voice note, through speech recognition. Your reply goes back as a voice note, so it will be spoken: write every Hindi word in Devanagari, even if earlier messages used English letters, and English words in English letters.";
    if (ATTACHMENTS.has(mine.kind)) {
      const name = mine.file?.name ? ` named "${mine.file.name}"` : "";
      const ask = mine.body ? "Answer what I asked about it." : "I sent it without a message: say in a line or two what it is or what stands out, and ask what I want if it isn't clear.";
      return `I sent you a ${NAMES[mine.kind]}${name}; it's attached above. ${ask} Reply as a chat message.`;
    }
    return "This came as a typed chat message; reply as a chat message.";
  }

  async function attachment(message: Message) {
    const file = store.fileOf(message.id);
    if (!file) return { blocks: [] as Block[], text: null as string | null };
    const path = join(files, file.stored);
    const preview = file.preview ? join(files, file.preview) : null;
    const cached = file.kind === "video" && file.text !== null;
    const listen = cached ? async () => file.text!.match(/What is said in the video, through speech recognition: (.*)$/s)?.[1] ?? "" : hear;
    const out = await blocks({ kind: file.kind as Kind, path, preview, name: file.name, duration: file.duration }, listen);
    if (file.kind === "video" && !cached && out.text) store.setFileText(file.id, out.text);
    return out;
  }

  function whatsappList(mine: Message) {
    if (!whatsapp?.available() || !SEND_INTENT.test(mine.body)) return "";
    const chats = whatsapp.recentChats(25).map((chat) => chat.name);
    return chats.length ? `\nWhatsApp chats you can message, most recent first: ${chats.join(", ")}.\n` : "";
  }

  async function prompt(mine: Message): Promise<string | Block[]> {
    const text = `${context(mine)}${whatsappList(mine)}\n${instruction(mine)}\nMe now: ${mine.body || "(no message)"}`;
    let shown = ATTACHMENTS.has(mine.kind) ? mine : null;
    if (!shown) {
      const last = store.since(Date.now() - FOLLOW_UP_WINDOW).filter((message) => message.author === "me" && message.id < mine.id).at(-1);
      if (last && ATTACHMENTS.has(last.kind)) shown = last;
    }
    if (!shown) return text;
    const { blocks: parts, text: extra } = await attachment(shown);
    const label = shown === mine ? "" : `This is the ${NAMES[shown.kind]} I sent just before, again for reference.\n`;
    const body = `${label}${extra ? `${extra}\n\n` : ""}${text}`;
    return [...parts, { type: "text", text: body }];
  }

  async function work() {
    if (working) return;
    working = true;
    while (queue.length > 0) {
      const mine = store.message(queue.shift()!);
      if (!mine || mine.status === "done") continue;
      try {
        if (mine.kind === "voice" && !mine.body) {
          const heard = await listen(mine);
          if (!heard) {
            emit(store.setStatus(mine.id, "heard"));
            emit(store.addMessage({ author: "bro", body: NOTHING_HEARD, replyTo: mine.id, status: "done", source: mine.source }));
            emit(store.setStatus(mine.id, "done"));
            continue;
          }
          Object.assign(mine, store.setBody(mine.id, heard));
        }
        emit(store.setStatus(mine.id, "heard"));
        emit(store.setStatus(mine.id, "working"));
        const pending = mine.kind === "text" || mine.kind === "voice" ? store.pendingDraft(DRAFT_TTL) : null;
        if (pending && isConfirm(mine.body)) {
          const result = await sendDraft(pending);
          const said = result.ok ? (mine.kind === "voice" ? `भेज दिया, ${pending.to} को।` : `Bhej diya ${pending.to} ko.`) : `${pending.to} ko nahi gaya: ${result.error}`;
          emit(mine.kind === "voice" ? await voiceReply(mine, said) : store.addMessage({ author: "bro", body: said, replyTo: mine.id, status: "done", source: mine.source }));
          emit(store.setStatus(mine.id, "done"));
          continue;
        }
        if (pending) emit(store.setDraft(pending.id, "cancelled"));
        const answer = parseAnswer(await think(await prompt(mine)));
        let said = withoutEmoji(answer.reply);
        let draft: { chat: { name: string; jid: string; phone: string }; text: string } | null = null;
        if (answer.send && whatsapp?.available()) {
          const found = whatsapp.findChat(answer.send.to);
          if ("chat" in found && answer.send.text) draft = { chat: found.chat, text: withoutEmoji(answer.send.text) || answer.send.text };
          else if ("choices" in found) said = `${said}\n\nWhatsApp pe kaunsa: ${found.choices.join(", ")}?`.trim();
          else said = `${said}\n\nWhatsApp pe "${answer.send.to}" naam ka chat nahi mila.`.trim();
        } else if (answer.send) {
          said = `${said}\n\nWhatsApp is Mac pe linked nahi hai, abhi bhej nahi sakta.`.trim();
        }
        if (!said && draft) said = `${draft.chat.name} ko ye bhejun? "haan bhej" bol.`;
        if (!said) throw new Error("empty answer");
        const reply = mine.kind === "voice" ? await voiceReply(mine, said) : store.addMessage({ author: "bro", body: said, replyTo: mine.id, status: "done", source: mine.source });
        emit(draft ? store.addDraft(reply.id, draft.chat, draft.text) : reply);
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

  async function voiceReply(mine: Message, said: string) {
    const text = { author: "bro" as const, body: said, replyTo: mine.id, status: "done" as const, source: mine.source };
    try {
      const response = await speak(said);
      if (!response.ok) throw new Error(`voice ${response.status}`);
      const type = (response.headers.get("content-type") ?? "audio/mpeg").split(";")[0].trim();
      const ext = AUDIO_TYPES[type];
      if (!ext) throw new Error(`voice sent ${type}`);
      const id = newId();
      const path = join(files, `${id}.${ext}`);
      await Bun.write(path, await response.arrayBuffer());
      const shape = await audioShape(path);
      return store.addMessage({ ...text, kind: "voice", file: { id, kind: "voice", type, stored: `${id}.${ext}`, size: Bun.file(path).size, duration: shape?.seconds ?? null, peaks: shape?.peaks ?? null } });
    } catch (error) {
      console.error("voice reply", error instanceof Error ? error.message : error);
      return store.addMessage(text);
    }
  }

  async function storeFile(bytes: Uint8Array, name: string) {
    const sniffed = sniff(bytes, name);
    const id = newId();
    const stored = `${id}.${sniffed.ext}`;
    const path = join(files, stored);
    await Bun.write(path, bytes);
    const prepared = await prepare(path, sniffed, join(files, `${id}.preview.jpg`));
    return {
      sniffed,
      paths: [path, prepared.preview].filter(Boolean) as string[],
      file: { id, kind: sniffed.kind, type: sniffed.type, name: cleanName(name, sniffed.ext), stored, size: bytes.length, duration: prepared.duration, width: prepared.width, height: prepared.height, preview: prepared.preview ? `${id}.preview.jpg` : null },
    };
  }

  async function sendDraft(draft: Draft) {
    if (!store.claimDraft(draft.id, DRAFT_TTL)) return { ok: false, error: "ye draft purana ho gaya ya pehle hi handle ho gaya" };
    emit(store.setDraft(draft.id, "sending"));
    if (!whatsapp?.available()) {
      emit(store.setDraft(draft.id, "failed", { error: "WhatsApp isn't linked on the Mac" }));
      return { ok: false, error: "WhatsApp Mac pe linked nahi hai" };
    }
    try {
      const { at } = await whatsapp.send({ name: draft.to, jid: draft.jid, phone: draft.phone }, draft.text);
      emit(store.setDraft(draft.id, "sent", { sentAt: at }));
      console.log(JSON.stringify({ at: new Date().toISOString(), whatsapp: "sent", draft: draft.id }));
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      emit(store.setDraft(draft.id, "failed", { error: message }));
      console.error("whatsapp send", message);
      return { ok: false, error: message };
    }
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
      const id = newId();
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
    async sendFile({ clientId, bytes, name, caption, source = "phone" }: { clientId: string; bytes: Uint8Array; name: string; caption: string; source?: string }) {
      const existing = store.messageByClientId(clientId);
      if (existing) return { message: existing, created: false };
      const { sniffed, paths, file } = await storeFile(bytes, name);
      let message;
      try {
        message = store.addMessage({ clientId, author: "me", kind: sniffed.kind, body: caption, status: "sent", source, file });
      } catch (error) {
        await Promise.all(paths.map((path) => rm(path, { force: true })));
        const raced = store.messageByClientId(clientId);
        if (raced) return { message: raced, created: false };
        throw error;
      }
      emit(message);
      enqueue(message.id);
      return { message, created: true };
    },
    async sendFromMac({ bytes, name, caption }: { bytes: Uint8Array; name: string; caption: string }) {
      const { sniffed, file } = await storeFile(bytes, name);
      const message = store.addMessage({ author: "bro", kind: sniffed.kind, body: caption, status: "done", source: "mac", file });
      emit(message);
      return message;
    },
    file: (id: string) => {
      const file = store.file(id);
      return file ? { ...file, path: join(files, file.stored), previewPath: file.preview ? join(files, file.preview) : null } : null;
    },
    async confirmDraft(id: number) {
      const draft = store.draft(id);
      if (!draft || draft.status !== "pending") return null;
      return sendDraft(draft);
    },
    cancelDraft(id: number) {
      const draft = store.draft(id);
      if (!draft || draft.status !== "pending") return null;
      const message = store.setDraft(id, "cancelled");
      emit(message);
      return message;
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

function cleanName(name: string, ext: string) {
  const plain = basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f"<>]/g, "").trim().slice(-120);
  return plain || `file.${ext}`;
}

export function readChatText(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length > 0 && text.length <= MAX_TEXT_LENGTH ? text : null;
}

export function readCaption(value: unknown) {
  const text = typeof value === "string" ? value.trim() : "";
  return text.length <= MAX_TEXT_LENGTH ? text : null;
}

export function withoutEmoji(text: string) {
  return text
    .replace(/(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:[\u{FE0F}\u{1F3FB}-\u{1F3FF}]|\u{200D}\p{Extended_Pictographic})*/gu, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function readPeaks(value: unknown) {
  if (typeof value !== "string" || value.length > 400) return null;
  const peaks = value.split(",").map(Number);
  return peaks.length >= 1 && peaks.length <= 64 && peaks.every((peak) => Number.isInteger(peak) && peak >= 0 && peak <= 100) ? peaks : null;
}

export function isConfirm(text: string) {
  const plain = text.toLowerCase().normalize("NFC").replace(/[.,!?।"'“”‘’]/g, " ").replace(/\s+/g, " ").trim();
  return /^(?:(?:haan|haa|ha|han|hn|yes|ok|okay|ji|हाँ|हां|हा|जी)\s+)*(?:bhej|bhejo|bhejdo|bhejde|send|भेज|भेजो|भेजदो)(?:\s+(?:de|do|dena|di|it|now|abhi|दे|दो|देना|दीजिए|दिजिए|अभी))*$/u.test(plain);
}

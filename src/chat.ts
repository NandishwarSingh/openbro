import type { Think } from "./brain";
import type { Message, Store } from "./store";

const HISTORY_MESSAGES = 40;
const HISTORY_WINDOW = 24 * 3_600_000;
const MAX_TEXT_LENGTH = 4000;

export function createChat({ store, think }: { store: Store; think: Think }) {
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
    const earlier = shown.map((message) => `${message.author === "me" ? "Me" : "You"}: ${message.body}`).join("\n");
    const time = now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
    return `It is ${time} in India.\n${earlier ? `\n${hidden ? "The latest part of this chat (older messages aren't shown to you):" : "Earlier in this chat:"}\n${earlier}\n` : ""}\nThis came as a typed chat message; reply as a chat message.\nMe now: ${mine.body}`;
  }

  async function work() {
    if (working) return;
    working = true;
    while (queue.length > 0) {
      const mine = store.message(queue.shift()!);
      if (!mine || mine.status === "done") continue;
      emit(store.setStatus(mine.id, "working"));
      try {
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

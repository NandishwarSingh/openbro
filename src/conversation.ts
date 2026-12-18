import { replyOf, type Think } from "./brain";

export type Speak = (text: string) => Promise<Response>;

const HISTORY_TURNS = 8;
const HISTORY_TTL = 15 * 60_000;
const BRAIN_FAILED = "एक sec भाई, दिमाग अटक गया, फिर से बोल।";

export function createConversation({ speak, think }: { speak: Speak; think: Think }) {
  let history: { me: string; you: string; at: number }[] = [];

  function prompt(heard: string) {
    const now = new Date();
    const recent = history.filter((turn) => now.getTime() - turn.at < HISTORY_TTL);
    const earlier = recent.map((turn) => `Me: ${turn.me}\nYou: ${turn.you}`).join("\n");
    const time = now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
    return `It is ${time} in India.\n${earlier ? `\nEarlier in this conversation:\n${earlier}\n` : ""}\nThis was said out loud; your reply will be spoken.\nMe now: ${heard}`;
  }

  return {
    async answer(heard: string, signal?: AbortSignal) {
      const started = performance.now();
      let said: string;
      try {
        said = replyOf(await think(prompt(heard), signal));
      } catch (error) {
        if (signal?.aborted) throw error;
        console.error("brain", error instanceof Error ? error.message : error);
        said = BRAIN_FAILED;
      }
      const thinkMs = Math.round(performance.now() - started);
      if (signal?.aborted) throw new Error("brain stopped");
      return { said, thinkMs, audio: await speak(said) };
    },
    commit(heard: string, said: string) {
      if (said !== BRAIN_FAILED) history = [...history, { me: heard, you: said, at: Date.now() }].slice(-HISTORY_TURNS);
    },
  };
}

export function cleanTranscript(text: string) {
  return text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ").replace(/\s+/g, " ").trim();
}

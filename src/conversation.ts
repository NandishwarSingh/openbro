import type { Think } from "./brain";

export type Speak = (text: string) => Promise<Response>;

const UNFINISHED_SENTENCE_TTL = 30_000;
const HISTORY_TURNS = 8;
const HISTORY_TTL = 15 * 60_000;
const KEEP_GOING = "हाँ, आगे?";
const BRAIN_FAILED = "एक sec भाई, दिमाग अटक गया, फिर से बोल।";
const WORDS_THAT_CANNOT_END_A_SENTENCE = new Set([
  "aur", "ke", "ko", "se", "mein", "me", "par", "pe", "toh", "to", "lekin", "kyunki", "jo", "wali", "wala", "wale", "ka", "ya", "agar",
  "और", "के", "को", "से", "में", "पर", "पे", "तो", "लेकिन", "क्योंकि", "जो", "वाली", "वाला", "वाले", "का", "या", "अगर",
  "and", "or", "but", "the", "a", "an", "of", "with", "for", "in", "on", "एंड", "ऑर", "द",
]);

export function createConversation({ speak, think }: { speak: Speak; think: Think }) {
  let unfinished = { text: "", at: 0 };
  let history: { me: string; you: string; at: number }[] = [];
  let keepGoingAudio: ArrayBuffer | null = null;

  async function askToKeepGoing() {
    if (!keepGoingAudio) {
      const response = await speak(KEEP_GOING);
      if (!response.ok) return response;
      keepGoingAudio = await response.arrayBuffer();
    }
    return new Response(keepGoingAudio, { headers: { "content-type": "audio/mpeg" } });
  }

  function prompt(text: string) {
    const now = new Date();
    const recent = history.filter((turn) => now.getTime() - turn.at < HISTORY_TTL);
    const earlier = recent.map((turn) => `Me: ${turn.me}\nYou: ${turn.you}`).join("\n");
    const time = now.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit" });
    return `It is ${time} in India.\n${earlier ? `\nEarlier in this conversation:\n${earlier}\n` : ""}\nMe now: ${text}`;
  }

  return {
    join(heard: string) {
      return unfinished.text && Date.now() - unfinished.at < UNFINISHED_SENTENCE_TTL ? `${unfinished.text} ${heard}` : heard;
    },
    async answer(text: string, signal?: AbortSignal) {
      if (endsMidSentence(text)) return { said: KEEP_GOING, thinkMs: 0, audio: await askToKeepGoing() };
      const started = performance.now();
      let said: string;
      try {
        said = await think(prompt(text), signal);
      } catch (error) {
        if (signal?.aborted) throw error;
        console.error("brain", error instanceof Error ? error.message : error);
        said = BRAIN_FAILED;
      }
      const thinkMs = Math.round(performance.now() - started);
      if (signal?.aborted) throw new Error("brain stopped");
      return { said, thinkMs, audio: await speak(said) };
    },
    commit(text: string, said: string) {
      if (endsMidSentence(text)) {
        unfinished = { text, at: Date.now() };
        return;
      }
      unfinished = { text: "", at: 0 };
      if (said !== BRAIN_FAILED) history = [...history, { me: text, you: said, at: Date.now() }].slice(-HISTORY_TURNS);
    },
  };
}

export function cleanTranscript(text: string) {
  return text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ").replace(/\s+/g, " ").trim();
}

function endsMidSentence(text: string) {
  if (/\?\s*$/.test(text)) return false;
  const lastWord = text.toLowerCase().replace(/[।.,!…\s]+$/u, "").split(/\s+/).pop() ?? "";
  return WORDS_THAT_CANNOT_END_A_SENTENCE.has(lastWord);
}

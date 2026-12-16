export type Speak = (text: string) => Promise<Response>;

const UNFINISHED_SENTENCE_TTL = 30_000;
const KEEP_GOING = "हाँ, आगे?";
const WORDS_THAT_CANNOT_END_A_SENTENCE = new Set([
  "aur", "ke", "ko", "se", "mein", "me", "par", "pe", "toh", "to", "lekin", "kyunki", "jo", "wali", "wala", "wale", "ka", "ya", "agar",
  "और", "के", "को", "से", "में", "पर", "पे", "तो", "लेकिन", "क्योंकि", "जो", "वाली", "वाला", "वाले", "का", "या", "अगर",
  "and", "or", "but", "the", "a", "an", "of", "with", "for", "in", "on", "एंड", "ऑर", "द",
]);

export function createConversation(speak: Speak) {
  let unfinished = { text: "", at: 0 };
  let keepGoingAudio: ArrayBuffer | null = null;

  async function askToKeepGoing() {
    if (!keepGoingAudio) {
      const response = await speak(KEEP_GOING);
      if (!response.ok) return response;
      keepGoingAudio = await response.arrayBuffer();
    }
    return new Response(keepGoingAudio, { headers: { "content-type": "audio/mpeg" } });
  }

  return {
    join(heard: string) {
      return unfinished.text && Date.now() - unfinished.at < UNFINISHED_SENTENCE_TTL ? `${unfinished.text} ${heard}` : heard;
    },
    voice(text: string) {
      return endsMidSentence(text) ? askToKeepGoing() : speak(`तूने बोला: ${text}`);
    },
    commit(text: string) {
      unfinished = endsMidSentence(text) ? { text, at: Date.now() } : { text: "", at: 0 };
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

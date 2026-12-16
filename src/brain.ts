import type { Subprocess } from "bun";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Think = (prompt: string, signal?: AbortSignal) => Promise<string>;

type Mind = { process: Subprocess<"pipe", "pipe", "ignore">; at: number };

const SPARE_MAX_AGE = 10 * 60_000;
const ANSWER_TIMEOUT = 20_000;

export const SYSTEM_PROMPT = `You are OpenBro, a voice assistant the user talks to through their headphones. Everything you write is read aloud by a Hindi voice, so write only what should be spoken.

Answer in one or two short sentences, the way a friend talks: casual Hinglish. Write Hindi words in Devanagari and English words in English letters, like "हो गया भाई, DBMS वाली PDF खोल दी।" Never write Hindi words in English letters. No lists, markdown, emojis or symbols.

What the user says reaches you through speech recognition, so it can be cut off or a little wrong. Never mention that, never comment on what you heard and never explain yourself: reply only with the words to say to the user. If it sounds cut off or makes no sense, ask in a few words what they meant.

You can't act on the phone or the Mac yet: no calls, messages, notes, files or VTOP. If asked, say in a few words that you can't do that yet. If you don't know something live, like the weather or news, say so instead of guessing.`;

export function createBrain({ command = ["claude"], model, effort, system = SYSTEM_PROMPT }: { command?: string[]; model: string; effort: string; system?: string }) {
  const cwd = join(tmpdir(), "openbro-brain");
  mkdirSync(cwd, { recursive: true });
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  const args = [
    ...command,
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--model", model,
    "--effort", effort,
    "--system-prompt", system,
    "--tools", "",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--mcp-config", '{"mcpServers":{}}',
    "--no-session-persistence",
  ];

  const start = (): Mind => ({ process: Bun.spawn(args, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "ignore" }), at: Date.now() });
  const usable = (mind: Mind | null) => mind !== null && mind.process.exitCode === null && Date.now() - mind.at < SPARE_MAX_AGE;
  let spare: Mind | null = start();

  const refresh = setInterval(() => {
    if (usable(spare)) return;
    spare?.process.kill();
    spare = start();
  }, 60_000);
  refresh.unref();

  function take() {
    const ready = usable(spare) ? spare! : null;
    if (!ready) spare?.process.kill();
    spare = start();
    return ready ?? start();
  }

  const think: Think = async (prompt, signal) => {
    if (signal?.aborted) throw new Error("brain stopped");
    const { process: mind } = take();
    const stop = () => mind.kill();
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, ANSWER_TIMEOUT);
    try {
      mind.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`);
      mind.stdin.flush();
      for await (const event of events(mind.stdout)) {
        if (event.type !== "result") continue;
        if (event.is_error || typeof event.result !== "string" || !event.result.trim()) throw new Error(`brain ${event.subtype ?? "failed"}`);
        return event.result.trim();
      }
      throw new Error(signal?.aborted ? "brain stopped" : "brain ended without an answer");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      mind.kill();
    }
  };

  return { think, close: () => (clearInterval(refresh), spare?.process.kill()) };
}

async function* events(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      try {
        yield JSON.parse(line);
      } catch {}
    }
  }
}

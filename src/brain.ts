import type { Subprocess } from "bun";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Block } from "./attachments";

export type Think = (prompt: string | Block[], signal?: AbortSignal) => Promise<string>;

type Mind = { process: Subprocess<"pipe", "pipe", "ignore">; at: number };

const SPARE_MAX_AGE = 10 * 60_000;
const ANSWER_TIMEOUT = 20_000;
const LOOK_TIMEOUT = 90_000;

const BASE_PROMPT = `You are OpenBro, the user's personal assistant. You live on their Mac. They talk to you through a chat on their phone, by typing or with voice notes, and out loud at the laptop.

Talk like a friend: casual, short and warm. Match their language and script: Hindi, English or a mix, written the way they write it. Keep it to one to three short sentences unless they ask for detail or the answer really needs more. Plain text only: no markdown, headings, tables, bold or emojis. In chat, line breaks and simple numbered lines are fine.

Each message says how it reached you and how your reply will be shown. When your reply will be spoken, write only the words to say, with Hindi words in Devanagari and English words in English letters, like "हो गया भाई, DBMS वाली PDF खोल दी।", and no lists or symbols.

Voice notes and speech reach you through speech recognition, so they can be cut off or a little wrong. Never mention that, never comment on what you heard and never explain yourself. If it sounds cut off or makes no sense, ask in a few words what they meant.

You can't act on the Mac yet: no files, apps, notes, reminders, messages or VTOP. If asked, say in a few words that you can't do that yet. If you don't know something live, like the weather or news, say so instead of guessing.

Put your reply inside <reply></reply> tags. Only what is inside the tags reaches the user, so never write notes to yourself, plans or remarks about the question there.`;

const WHATSAPP_PROMPT = `You can send WhatsApp messages for the user, one at a time, only when they ask you to. Put the message after your reply as <send to="exact chat name">the message</send>, using a name from the WhatsApp chat list you are given. Write the message the way the user would write it to that person, in their style. Nothing is sent until the user says "haan bhej", so in your reply show what you'll send and ask them to say "haan bhej". If you aren't sure who they mean, ask instead of guessing. A <send> tag goes after the </reply>.

Apart from WhatsApp messages you can't act on the Mac yet: no files, apps, notes, reminders or VTOP.`;

export function systemPrompt({ whatsapp = false }: { whatsapp?: boolean } = {}) {
  return whatsapp ? BASE_PROMPT.replace("You can't act on the Mac yet: no files, apps, notes, reminders, messages or VTOP.", WHATSAPP_PROMPT) : BASE_PROMPT;
}

export const SYSTEM_PROMPT = systemPrompt();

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
    const timer = setTimeout(stop, typeof prompt === "string" ? ANSWER_TIMEOUT : LOOK_TIMEOUT);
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

export function parseAnswer(text: string) {
  const send = [...text.matchAll(/<send\s+to="([^"]{1,80})"\s*>([\s\S]*?)<\/send>/g)].at(-1);
  const rest = text.replace(/<send\s[\s\S]*?<\/send>/g, "");
  return { reply: replyOf(rest), send: send ? { to: send[1].trim(), text: send[2].trim() } : null };
}

export function replyOf(text: string) {
  const tagged = [...text.matchAll(/<reply>([\s\S]*?)(?:<\/reply>|$)/g)].map((match) => match[1].trim()).filter(Boolean);
  return (tagged.at(-1) ?? text.replace(/<\/?reply>/g, "")).trim();
}

const VOICE_RATES = [16_000, 24_000, 48_000];

export type WavInfo = { rate: number; seconds: number };

export function readWav(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE" || tag(12) !== "fmt " || tag(36) !== "data") return null;
  const format = view.getUint16(20, true);
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  const bits = view.getUint16(34, true);
  const data = view.getUint32(40, true);
  if (format !== 1 || channels !== 1 || bits !== 16 || !VOICE_RATES.includes(rate) || data !== bytes.length - 44) return null;
  return { rate, seconds: data / (rate * 2) };
}

export async function toAac(input: string, output: string, ffmpeg = process.env.OPENBRO_FFMPEG ?? "ffmpeg") {
  const run = Bun.spawn([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", input, "-ac", "1", "-c:a", "aac", "-b:a", "48k", "-movflags", "+faststart", output], { stdout: "ignore", stderr: "pipe" });
  const code = await run.exited;
  if (code !== 0) throw new Error(`ffmpeg ${code}: ${(await new Response(run.stderr).text()).slice(0, 300)}`);
}

const SHAPE_RATE = 8000;
const FRAME = SHAPE_RATE / 50;
const BARS = 40;

export async function audioShape(path: string, ffmpeg = process.env.OPENBRO_FFMPEG ?? "ffmpeg") {
  const run = Bun.spawn([ffmpeg, "-hide_banner", "-loglevel", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", String(SHAPE_RATE), "pipe:1"], { stdout: "pipe", stderr: "ignore" });
  const bytes = new Uint8Array(await new Response(run.stdout).arrayBuffer());
  if ((await run.exited) !== 0 || bytes.length < 2) return null;
  const samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
  const levels: number[] = [];
  for (let start = 0; start < samples.length; start += FRAME) {
    let sum = 0;
    const end = Math.min(samples.length, start + FRAME);
    for (let i = start; i < end; i++) sum += (samples[i] / 32768) ** 2;
    levels.push(Math.sqrt(sum / (end - start)));
  }
  const per = levels.length / BARS;
  const bars = Array.from({ length: BARS }, (_, i) => {
    const slice = levels.slice(Math.floor(i * per), Math.max(Math.floor((i + 1) * per), Math.floor(i * per) + 1));
    return slice.length ? Math.max(...slice) : 0;
  });
  const loudest = Math.max(...bars, 0.02);
  return {
    seconds: Math.round((samples.length / SHAPE_RATE) * 100) / 100,
    peaks: bars.map((bar) => Math.max(4, Math.min(100, Math.round(Math.sqrt(bar / loudest) * 100)))),
  };
}

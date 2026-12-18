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

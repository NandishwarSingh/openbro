import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

export type Kind = "image" | "video" | "pdf" | "document" | "plain" | "file";
export type Sniffed = { kind: Kind; type: string; ext: string };
export type Prepared = { width: number | null; height: number | null; duration: number | null; preview: string | null };
export type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } };

export const INLINE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/quicktime", "video/webm", "audio/mpeg", "audio/mp4", "audio/wav", "application/pdf", "text/plain; charset=utf-8"]);

const IMAGE_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);
const OFFICE: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const TEXT_LIMIT = 60_000;
const MAX_FRAMES = 8;
const BRAIN_EDGE = 1568;
const TOOL = (name: string) => process.env[`OPENBRO_${name.toUpperCase()}`] ?? name;

export function sniff(bytes: Uint8Array, name: string): Sniffed {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  const starts = (...values: number[]) => values.every((value, i) => bytes[i] === value);
  const ext = extname(name).slice(1).toLowerCase();
  if (starts(0xff, 0xd8, 0xff)) return { kind: "image", type: "image/jpeg", ext: "jpg" };
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { kind: "image", type: "image/png", ext: "png" };
  if (ascii(0, 4) === "GIF8") return { kind: "image", type: "image/gif", ext: "gif" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { kind: "image", type: "image/webp", ext: "webp" };
  if (ascii(0, 5) === "%PDF-") return { kind: "pdf", type: "application/pdf", ext: "pdf" };
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return { kind: "video", type: "video/webm", ext: "webm" };
  if (ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12);
    if (IMAGE_BRANDS.has(brand)) return { kind: "image", type: "image/heic", ext: "heic" };
    if (brand === "avif") return { kind: "image", type: "image/avif", ext: "avif" };
    if (brand === "qt  ") return { kind: "video", type: "video/quicktime", ext: "mov" };
    if (brand === "M4A ") return { kind: "file", type: "audio/mp4", ext: "m4a" };
    return { kind: "video", type: "video/mp4", ext: "mp4" };
  }
  if (starts(0x50, 0x4b, 0x03, 0x04) && OFFICE[ext]) return { kind: "document", type: OFFICE[ext], ext };
  if (["doc", "rtf", "odt"].includes(ext)) return { kind: "document", type: "application/octet-stream", ext };
  if (bytes.length <= 2_000_000 && isText(bytes)) return { kind: "plain", type: "text/plain; charset=utf-8", ext: /^[a-z0-9]{1,8}$/.test(ext) ? ext : "txt" };
  return { kind: "file", type: "application/octet-stream", ext: /^[a-z0-9]{1,8}$/.test(ext) ? ext : "bin" };
}

function isText(bytes: Uint8Array) {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

async function run(command: string[], { stdout = false } = {}) {
  const child = Bun.spawn(command, { stdout: stdout ? "pipe" : "ignore", stderr: "pipe" });
  const out = stdout ? await new Response(child.stdout).text() : "";
  const code = await child.exited;
  if (code !== 0) throw new Error(`${command[0]} ${code}: ${(await new Response(child.stderr).text()).slice(0, 300)}`);
  return out;
}

async function size(path: string) {
  const out = await run([TOOL("sips"), "-g", "pixelWidth", "-g", "pixelHeight", path], { stdout: true });
  const width = Number(out.match(/pixelWidth: (\d+)/)?.[1]);
  const height = Number(out.match(/pixelHeight: (\d+)/)?.[1]);
  return width && height ? { width, height } : { width: null, height: null };
}

async function toJpeg(input: string, output: string, edge: number) {
  await run([TOOL("sips"), "-s", "format", "jpeg", "-s", "formatOptions", "82", "-Z", String(edge), input, "--out", output]);
}

async function videoInfo(path: string) {
  const out = await run([TOOL("ffprobe"), "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path], { stdout: true });
  const info = JSON.parse(out);
  const duration = Number(info.format?.duration);
  return { duration: Number.isFinite(duration) ? Math.round(duration * 100) / 100 : null, audio: (info.streams ?? []).some((stream: { codec_type: string }) => stream.codec_type === "audio") };
}

export async function prepare(path: string, sniffed: Sniffed, previewPath: string): Promise<Prepared> {
  const none = { width: null, height: null, duration: null, preview: null };
  try {
    if (sniffed.kind === "image") {
      const original = await size(path);
      await toJpeg(path, previewPath, Math.min(BRAIN_EDGE, Math.max(original.width ?? BRAIN_EDGE, original.height ?? BRAIN_EDGE)));
      return { ...(await size(previewPath)), duration: null, preview: previewPath };
    }
    if (sniffed.kind === "video") {
      const { duration } = await videoInfo(path);
      await run([TOOL("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y", "-ss", String(Math.min(0.5, (duration ?? 1) / 2)), "-i", path, "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", previewPath]);
      return { ...(await size(previewPath)), duration, preview: previewPath };
    }
    if (sniffed.kind === "pdf") {
      await run([TOOL("sips"), "-s", "format", "jpeg", "-Z", "640", path, "--out", previewPath]);
      return { ...(await size(previewPath)), duration: null, preview: previewPath };
    }
  } catch (error) {
    console.error("prepare", error instanceof Error ? error.message : error);
  }
  return none;
}

const base64 = async (path: string) => Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64");
const image = async (path: string): Promise<Block> => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await base64(path) } });

export async function blocks({ kind, path, preview, name, duration }: { kind: Kind; path: string; preview: string | null; name: string; duration: number | null }, hear: (audio: Blob) => Promise<string>) {
  if (kind === "image" && preview) return { blocks: [await image(preview)], text: null };
  if (kind === "pdf") return { blocks: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: await base64(path) } } as Block], text: null };
  if (kind === "video") return video(path, duration, hear);
  if (kind === "document") {
    const text = await documentText(path, extname(name).slice(1).toLowerCase()).catch(() => null);
    return { blocks: [], text: text ? `The document says:\n${text}` : "I couldn't read the text of this document." };
  }
  if (kind === "plain") return { blocks: [], text: `The file says:\n${(await Bun.file(path).text()).slice(0, TEXT_LIMIT)}` };
  return { blocks: [], text: null };
}

async function video(path: string, duration: number | null, hear: (audio: Blob) => Promise<string>) {
  const work = await mkdtemp(join(tmpdir(), "openbro-video-"));
  try {
    const length = duration ?? (await videoInfo(path)).duration ?? 1;
    const count = Math.max(1, Math.min(MAX_FRAMES, Math.ceil(length / 1.5)));
    const fps = count / Math.max(length, 0.1);
    await run([TOOL("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vf", `fps=${fps.toFixed(4)},scale='min(768,iw)':-2`, "-frames:v", String(count), join(work, "frame%02d.jpg")]);
    const frames = (await readdir(work)).filter((file) => file.endsWith(".jpg")).sort();
    const out: Block[] = [];
    for (const [i, frame] of frames.entries()) {
      out.push({ type: "text", text: `Frame ${i + 1} of ${frames.length}, at about ${((i + 0.5) / fps).toFixed(1)} s:` });
      out.push(await image(join(work, frame)));
    }
    let said = "";
    if ((await videoInfo(path)).audio) {
      const wav = join(work, "audio.wav");
      await run([TOOL("ffmpeg"), "-hide_banner", "-loglevel", "error", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", wav]);
      said = (await hear(new Blob([await Bun.file(wav).arrayBuffer()], { type: "audio/wav" }))).trim();
    }
    const note = `These ${frames.length} frames are evenly spaced samples of a ${length.toFixed(1)} s video, so don't judge how long something was on screen from how many frames show it.`;
    return { blocks: out, text: `${note}\n${said ? `What is said in the video, through speech recognition: ${said}` : "The video has no speech that could be heard."}` };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function documentText(path: string, ext: string) {
  if (["docx", "doc", "rtf", "odt"].includes(ext)) return (await run([TOOL("textutil"), "-convert", "txt", "-stdout", path], { stdout: true })).slice(0, TEXT_LIMIT);
  const pattern = ext === "pptx" ? "ppt/slides/slide*.xml" : ext === "xlsx" ? "xl/sharedStrings.xml" : null;
  if (!pattern) return null;
  const xml = await run([TOOL("unzip"), "-p", path, pattern], { stdout: true }).catch(() => "");
  const words = [...xml.matchAll(/<(?:a:t|t)(?:\s[^>]*)?>([^<]*)<\/(?:a:t|t)>/g)].map((match) => match[1]);
  return words.join(ext === "pptx" ? " " : "\n").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").slice(0, TEXT_LIMIT);
}

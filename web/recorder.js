import { Downsampler, rms, toPcm16 } from "/audio.js";

export const VOICE_RATE = 24000;
export const MAX_SECONDS = 120;
const BARS = 40;

export async function openRecorder({ onLevel } = {}) {
  const context = new AudioContext();
  context.resume();
  let stream = null;
  try {
    await context.audioWorklet.addModule("/capture.js");
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    context.close().catch(() => {});
    throw error;
  }
  const capture = new AudioWorkletNode(context, "capture");
  const silent = context.createGain();
  silent.gain.value = 0;
  context.createMediaStreamSource(stream).connect(capture).connect(silent).connect(context.destination);
  await context.resume();

  const downsampler = new Downsampler(context.sampleRate, VOICE_RATE);
  const chunks = [];
  const levels = [];
  let samples = 0;
  let closed = false;

  capture.port.onmessage = (event) => {
    if (closed) return;
    const pcm = toPcm16(downsampler.push(event.data));
    chunks.push(pcm);
    samples += pcm.length;
    const level = rms(event.data);
    levels.push(level);
    onLevel?.(level, samples / VOICE_RATE);
  };

  function close() {
    closed = true;
    capture.port.onmessage = null;
    stream.getTracks().forEach((track) => track.stop());
    context.close().catch(() => {});
  }

  return {
    seconds: () => samples / VOICE_RATE,
    stop() {
      const tail = toPcm16(downsampler.flush());
      chunks.push(tail);
      samples += tail.length;
      close();
      return { wav: wavBlob(chunks, samples), seconds: samples / VOICE_RATE, peaks: peaks(levels) };
    },
    cancel: close,
  };
}

function peaks(levels) {
  if (levels.length === 0) return [];
  const bars = [];
  const per = levels.length / BARS;
  for (let i = 0; i < BARS; i++) {
    const slice = levels.slice(Math.floor(i * per), Math.max(Math.floor((i + 1) * per), Math.floor(i * per) + 1));
    bars.push(slice.length ? Math.max(...slice) : 0);
  }
  const loudest = Math.max(...bars, 0.02);
  return bars.map((bar) => Math.max(4, Math.min(100, Math.round(Math.sqrt(bar / loudest) * 100))));
}

function wavBlob(chunks, samples) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const write = (at, text) => [...text].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_RATE, true);
  view.setUint32(28, VOICE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples * 2, true);
  return new Blob([header, ...chunks.map((chunk) => new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))], { type: "audio/wav" });
}

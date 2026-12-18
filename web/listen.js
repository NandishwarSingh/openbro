import { Downsampler, rms, toPcm16 } from "/audio.js";
import { loadWakeWord } from "/wakeword.js";

const WAKE_RATE = 16000;
const VOICE_RATE = 24000;
const PREROLL_SECONDS = 0.3;
const QUIET_TO_END = 0.9;
const WAIT_FOR_SPEECH = 5;
const MAX_TURN = 30;
const BARS = 40;

export async function startListening({ onTurn, onState }) {
  const ort = await import("/vendor/ort.wasm.min.mjs");
  ort.env.wasm.wasmPaths = "/vendor/";
  ort.env.wasm.numThreads = 1;
  const modelResponse = await fetch("/api/wake/model");
  if (!modelResponse.ok) throw new Error(modelResponse.status === 404 ? "No wake word model on the Mac yet" : "Couldn't load the wake word");
  const wake = await loadWakeWord(ort, { melspectrogram: "/wake-models/melspectrogram.onnx", embedding: "/wake-models/embedding_model.onnx", model: await modelResponse.json() });

  const context = new AudioContext();
  await context.audioWorklet.addModule("/capture.js");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const capture = new AudioWorkletNode(context, "capture");
  const silent = context.createGain();
  silent.gain.value = 0;
  context.createMediaStreamSource(stream).connect(capture).connect(silent).connect(context.destination);
  await context.resume();

  const toWake = new Downsampler(context.sampleRate, WAKE_RATE);
  const toVoice = new Downsampler(context.sampleRate, VOICE_RATE);
  const preroll = [];
  let mode = "waiting";
  let paused = false;
  let busy = Promise.resolve();
  let turn = null;
  let noise = 0.01;
  let stopped = false;

  onState("listening");

  capture.port.onmessage = (event) => {
    if (stopped) return;
    const frame = event.data;
    const level = rms(frame);
    const voice = toPcm16(toVoice.push(frame));
    if (mode === "waiting") {
      preroll.push(voice);
      while (preroll.length > PREROLL_SECONDS * 50) preroll.shift();
      noise = level < noise ? noise * 0.9 + level * 0.1 : noise * 0.995 + level * 0.005;
      if (paused) return;
      const samples = toWake.push(frame);
      busy = busy.then(async () => {
        if (mode !== "waiting" || paused) return;
        const scores = await wake.push(samples);
        if (scores.some((score) => score >= wake.threshold)) begin();
      });
    } else if (mode === "turn") {
      record(voice, level);
    }
  };

  function begin() {
    mode = "turn";
    wake.reset();
    chime(context, [660, 880]);
    turn = { chunks: [...preroll], levels: [], frames: 0, spoke: false, quiet: 0 };
    preroll.length = 0;
    onState("heard");
  }

  function record(voice, level) {
    turn.chunks.push(voice);
    turn.levels.push(level);
    turn.frames += 1;
    const loud = level > Math.max(noise * 3, 0.012);
    if (loud) {
      turn.spoke = true;
      turn.quiet = 0;
    } else turn.quiet += 1;
    const seconds = turn.frames / 50;
    if ((turn.spoke && turn.quiet >= QUIET_TO_END * 50) || seconds >= MAX_TURN) finish();
    else if (!turn.spoke && seconds >= WAIT_FOR_SPEECH) cancel();
  }

  function finish() {
    const done = turn;
    turn = null;
    mode = "waiting";
    toWake.flush();
    const samples = done.chunks.reduce((total, chunk) => total + chunk.length, 0);
    chime(context, [880, 660]);
    onState("sending");
    onTurn({ wav: wavBlob(done.chunks, samples), seconds: samples / VOICE_RATE, peaks: peaks(done.levels) });
  }

  function cancel() {
    turn = null;
    mode = "waiting";
    onState("listening");
  }

  return {
    pause() {
      paused = true;
      if (mode === "turn") cancel();
    },
    resume() {
      paused = false;
      wake.reset();
      onState("listening");
    },
    stop() {
      stopped = true;
      capture.port.onmessage = null;
      stream.getTracks().forEach((track) => track.stop());
      context.close().catch(() => {});
      onState("off");
    },
  };
}

function chime(context, notes) {
  const now = context.currentTime;
  notes.forEach((frequency, i) => {
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = frequency;
    gain.gain.setValueAtTime(0, now + i * 0.09);
    gain.gain.linearRampToValueAtTime(0.12, now + i * 0.09 + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.08);
    tone.connect(gain).connect(context.destination);
    tone.start(now + i * 0.09);
    tone.stop(now + i * 0.09 + 0.09);
  });
}

function peaks(levels) {
  if (!levels.length) return [];
  const per = levels.length / BARS;
  const bars = Array.from({ length: BARS }, (_, i) => Math.max(...levels.slice(Math.floor(i * per), Math.max(Math.floor((i + 1) * per), Math.floor(i * per) + 1))));
  const loudest = Math.max(...bars, 0.02);
  return bars.map((bar) => Math.max(4, Math.min(100, Math.round(Math.sqrt(bar / loudest) * 100))));
}

function wavBlob(chunks, samples) {
  const header = new DataView(new ArrayBuffer(44));
  const write = (at, text) => [...text].forEach((char, i) => header.setUint8(at + i, char.charCodeAt(0)));
  write(0, "RIFF");
  header.setUint32(4, 36 + samples * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, VOICE_RATE, true);
  header.setUint32(28, VOICE_RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  write(36, "data");
  header.setUint32(40, samples * 2, true);
  return new Blob([header.buffer, ...chunks.map((chunk) => new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))], { type: "audio/wav" });
}

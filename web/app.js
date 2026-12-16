const TOKEN_KEY = "openbro.token";
const WAIT_KEY = "openbro.wait";
const FRAME_MS = 20;
const PREROLL_FRAMES = 15;
const TAIL_FRAMES = 15;
const START_FRAMES = 3;
const MIN_VOICED_FRAMES = 12;
const MAX_TURN_FRAMES = 1500;
const TARGET_RATE = 16000;

const $ = (id) => document.getElementById(id);
const pairForm = $("pair");
const tokenInput = $("token");
const talk = $("talk");
const toggle = $("toggle");
const statusText = $("status");
const levelFill = $("level-fill");
const heardText = $("heard");
const timingText = $("timing");
const waitSelect = $("wait");

let session = 0;
let audio = null;
let wakeLock = null;
let phase = "off";
let floor = 0.002;
let loudFrames = 0;
let quietFrames = 0;
let voicedFrames = 0;
let preroll = [];
let chunks = [];
let lastVoiceAt = 0;

showScreen();
waitSelect.value = localStorage.getItem(WAIT_KEY) ?? "1500";
waitSelect.addEventListener("change", () => localStorage.setItem(WAIT_KEY, waitSelect.value));
toggle.addEventListener("click", () => (phase === "off" ? start() : stop()));
document.addEventListener("visibilitychange", () => {
  if (document.hidden && phase !== "off") stop();
});
pairForm.addEventListener("submit", (event) => {
  event.preventDefault();
  localStorage.setItem(TOKEN_KEY, tokenInput.value.trim());
  tokenInput.value = "";
  showScreen();
});

function showScreen() {
  const paired = Boolean(localStorage.getItem(TOKEN_KEY));
  pairForm.hidden = paired;
  talk.hidden = !paired;
}

function setStatus(text, tone) {
  statusText.textContent = text;
  toggle.dataset.tone = tone;
}

async function start() {
  const mine = ++session;
  phase = "starting";
  setStatus("Starting", "busy");
  const context = new AudioContext();
  context.resume();
  try {
    await context.audioWorklet.addModule("/capture.js");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (mine !== session) {
      stream.getTracks().forEach((track) => track.stop());
      context.close();
      return;
    }
    const capture = new AudioWorkletNode(context, "capture");
    const silent = context.createGain();
    silent.gain.value = 0;
    context.createMediaStreamSource(stream).connect(capture).connect(silent).connect(context.destination);
    capture.port.onmessage = (event) => onFrame(event.data);
    stream.getAudioTracks()[0].addEventListener("ended", stop);
    audio = { context, stream };
    await context.resume();
    wakeLock = await navigator.wakeLock?.request("screen").catch(() => null);
    listen();
  } catch (error) {
    context.close().catch(() => {});
    if (mine !== session) return;
    stop();
    setStatus(`Mic did not start: ${error.message}`, "error");
  }
}

function stop() {
  session += 1;
  phase = "off";
  audio?.stream.getTracks().forEach((track) => track.stop());
  audio?.context.close();
  audio = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  levelFill.style.width = "0";
  setStatus("Tap to start", "off");
}

function listen() {
  phase = "waiting";
  loudFrames = 0;
  preroll = [];
  setStatus("Listening", "listening");
}

function onFrame(samples) {
  const level = rms(samples);
  levelFill.style.width = `${Math.min(100, Math.sqrt(level) * 250)}%`;
  if (phase === "waiting") {
    preroll.push(samples);
    if (preroll.length > PREROLL_FRAMES) preroll.shift();
    if (level <= startLevel()) {
      loudFrames = 0;
      floor = floor * 0.95 + level * 0.05;
      return;
    }
    loudFrames += 1;
    if (loudFrames < START_FRAMES) return;
    phase = "speaking";
    chunks = preroll;
    preroll = [];
    quietFrames = 0;
    voicedFrames = loudFrames;
    lastVoiceAt = performance.now();
    setStatus("Hearing you", "speaking");
  } else if (phase === "speaking") {
    chunks.push(samples);
    if (level > keepLevel()) {
      quietFrames = 0;
      voicedFrames += 1;
      lastVoiceAt = performance.now();
    } else {
      quietFrames += 1;
    }
    if (quietFrames * FRAME_MS >= Number(waitSelect.value) || chunks.length >= MAX_TURN_FRAMES) finishTurn();
  }
}

function startLevel() {
  return Math.max(floor * 3, 0.01);
}

function keepLevel() {
  return Math.max(floor * 2, 0.006);
}

async function finishTurn() {
  const mine = session;
  phase = "busy";
  const speech = chunks.slice(0, chunks.length - Math.max(0, quietFrames - TAIL_FRAMES));
  chunks = [];
  if (voicedFrames < MIN_VOICED_FRAMES) return listen();
  const stoppedAt = lastVoiceAt;
  const sentAt = performance.now();
  blip();
  setStatus("Thinking", "busy");
  try {
    const response = await fetch("/turn", {
      method: "POST",
      headers: { authorization: `Bearer ${localStorage.getItem(TOKEN_KEY)}`, "content-type": "audio/wav" },
      body: toWav(speech, audio.context.sampleRate),
    });
    if (mine !== session) return;
    if (response.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      stop();
      showScreen();
      return;
    }
    if (response.status === 204) {
      heardText.textContent = "Didn't catch anything";
      return listen();
    }
    if (!response.ok) throw new Error(`the Mac answered ${response.status}`);
    heardText.textContent = decodeURIComponent(response.headers.get("x-heard") ?? "");
    const reply = await audio.context.decodeAudioData(await response.arrayBuffer());
    if (mine !== session) return;
    const wait = (sentAt - stoppedAt) / 1000;
    const answer = (performance.now() - sentAt) / 1000;
    timingText.textContent = `${wait.toFixed(1)} s wait + ${answer.toFixed(1)} s for the reply`;
    setStatus("Speaking", "speaking");
    await play(reply);
    if (mine === session) listen();
  } catch (error) {
    if (mine !== session) return;
    setStatus(error instanceof TypeError ? "Can't reach the Mac" : `Failed: ${error.message}`, "error");
    setTimeout(() => mine === session && listen(), 1500);
  }
}

function play(buffer) {
  return new Promise((resolve) => {
    const source = audio.context.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.context.destination);
    source.onended = resolve;
    source.start();
  });
}

function blip() {
  const { context } = audio;
  const tone = context.createOscillator();
  const gain = context.createGain();
  tone.frequency.value = 660;
  gain.gain.setValueAtTime(0.05, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.08);
  tone.connect(gain).connect(context.destination);
  tone.start();
  tone.stop(context.currentTime + 0.08);
}

function rms(samples) {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

function toWav(frames, rate) {
  const length = frames.reduce((total, frame) => total + frame.length, 0);
  const input = new Float32Array(length);
  let offset = 0;
  for (const frame of frames) {
    input.set(frame, offset);
    offset += frame.length;
  }
  const ratio = rate / TARGET_RATE;
  const count = Math.floor(length / ratio);
  const view = new DataView(new ArrayBuffer(44 + count * 2));
  const write = (at, text) => [...text].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, TARGET_RATE, true);
  view.setUint32(28, TARGET_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.min(length, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / (to - from)));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([view], { type: "audio/wav" });
}

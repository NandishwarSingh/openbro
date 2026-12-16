import { Downsampler, rms, splitReply, toPcm16 } from "/audio.js";

const TOKEN_KEY = "openbro.token";
const WAIT_KEY = "openbro.wait";
const CLEANUP_KEY = "openbro.cleanup";
const FRAME_MS = 20;
const EARLY_MS = 300;
const PREROLL_FRAMES = 15;
const START_FRAMES = 3;
const MIN_VOICED_FRAMES = 12;
const MAX_TURN_FRAMES = 1450;
const AUDIO_RATE = 24000;

const $ = (id) => document.getElementById(id);
const pairForm = $("pair");
const tokenInput = $("token");
const talk = $("talk");
const toggle = $("toggle");
const statusText = $("status");
const levelFill = $("level-fill");
const heardText = $("heard");
const saidText = $("said");
const timingText = $("timing");
const waitSelect = $("wait");
const cleanupSelect = $("cleanup");

let session = 0;
let audio = null;
let socket = null;
let wakeLock = null;
let phase = "off";
let floor = 0.002;
let loudFrames = 0;
let quietFrames = 0;
let voicedFrames = 0;
let turnFrames = 0;
let preroll = [];
let held = [];
let unsentBytes = 0;
let downsampler = null;
let turn = 0;
let run = 0;
let pausedAt = 0;
let lastVoiceAt = 0;
let pending = null;

showScreen();
waitSelect.value = localStorage.getItem(WAIT_KEY) ?? "1500";
cleanupSelect.value = localStorage.getItem(CLEANUP_KEY) ?? "on";
waitSelect.addEventListener("change", () => localStorage.setItem(WAIT_KEY, waitSelect.value));
cleanupSelect.addEventListener("change", () => {
  localStorage.setItem(CLEANUP_KEY, cleanupSelect.value);
  if (phase !== "off") stop();
});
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

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
}

async function start() {
  const mine = ++session;
  phase = "starting";
  setStatus("Starting", "busy");
  const context = new AudioContext();
  context.resume();
  try {
    await context.audioWorklet.addModule("/capture.js");
    const cleanup = cleanupSelect.value === "on";
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: cleanup, noiseSuppression: cleanup, autoGainControl: cleanup },
    });
    if (mine !== session) {
      stream.getTracks().forEach((track) => track.stop());
      context.close();
      return;
    }
    const track = stream.getAudioTracks()[0];
    const capture = new AudioWorkletNode(context, "capture");
    const silent = context.createGain();
    silent.gain.value = 0;
    context.createMediaStreamSource(stream).connect(capture).connect(silent).connect(context.destination);
    capture.port.onmessage = (event) => onFrame(event.data);
    track.addEventListener("ended", stop);
    audio = { context, stream, mic: track.label, micRate: track.getSettings().sampleRate ?? 0, cleanup: cleanupSelect.value };
    await context.resume();
    wakeLock = await navigator.wakeLock?.request("screen").catch(() => null);
    connect(mine);
  } catch (error) {
    context.close().catch(() => {});
    if (mine !== session) return;
    stop();
    setStatus(`Mic did not start: ${error.message}`, "error");
  }
}

function connect(mine) {
  setStatus("Connecting", "busy");
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/talk`);
  ws.binaryType = "arraybuffer";
  socket = ws;
  ws.onopen = () => {
    send({ type: "hello", token: localStorage.getItem(TOKEN_KEY), audioRate: AUDIO_RATE, mic: audio.mic, micRate: audio.micRate, contextRate: audio.context.sampleRate, cleanup: audio.cleanup });
  };
  ws.onmessage = (event) => {
    if (mine !== session) return;
    if (typeof event.data !== "string") return onReply(splitReply(event.data));
    const message = JSON.parse(event.data);
    if (message.type === "ready") listen();
    else if (message.type === "nothing" && message.turn === turn && message.run === run) {
      pending = { nothing: true, receivedAt: performance.now() };
      maybePlay();
    } else if (message.type === "error") {
      setStatus(message.message, "error");
      setTimeout(() => mine === session && listen(), 1500);
    }
  };
  ws.onclose = (event) => {
    if (mine !== session) return;
    if (event.code === 4001) {
      localStorage.removeItem(TOKEN_KEY);
      stop();
      showScreen();
      return;
    }
    phase = "connecting";
    setStatus("Can't reach the Mac, retrying", "error");
    setTimeout(() => mine === session && connect(mine), 1500);
  };
}

function stop() {
  session += 1;
  phase = "off";
  socket?.close();
  socket = null;
  audio?.stream.getTracks().forEach((track) => track.stop());
  audio?.context.close();
  audio = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  pending = null;
  levelFill.style.width = "0";
  setStatus("Tap to start", "off");
}

function listen() {
  phase = "waiting";
  loudFrames = 0;
  preroll = [];
  pending = null;
  setStatus("Listening", "listening");
}

function stream(samples) {
  turnFrames += 1;
  const pcm = toPcm16(downsampler.push(samples));
  if (pcm.length) send(pcm.buffer);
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
    turn += 1;
    run = 0;
    turnFrames = 0;
    downsampler = new Downsampler(audio.context.sampleRate, AUDIO_RATE);
    send({ type: "start", turn });
    preroll.forEach(stream);
    preroll = [];
    phase = "speaking";
    quietFrames = 0;
    voicedFrames = loudFrames;
    lastVoiceAt = performance.now();
    setStatus("Hearing you", "speaking");
    return;
  }
  if (phase !== "speaking" && phase !== "paused") return;
  if (phase === "speaking") stream(samples);
  else {
    held.push(samples);
    if (held.length > PREROLL_FRAMES) held.shift();
  }
  if (level > keepLevel()) {
    loudFrames += 1;
    if (phase === "speaking" || loudFrames >= START_FRAMES) {
      if (phase === "paused") {
        send({ type: "resume", turn });
        held.forEach(stream);
        held = [];
        pending = null;
        phase = "speaking";
        setStatus("Hearing you", "speaking");
      }
      quietFrames = 0;
      voicedFrames += 1;
      lastVoiceAt = performance.now();
      return;
    }
  } else {
    loudFrames = 0;
  }
  quietFrames += 1;
  const tooLong = turnFrames >= MAX_TURN_FRAMES;
  if (phase === "speaking" && (quietFrames * FRAME_MS >= EARLY_MS || tooLong)) {
    if (voicedFrames < MIN_VOICED_FRAMES) {
      send({ type: "cancel", turn });
      return listen();
    }
    run += 1;
    pausedAt = performance.now();
    unsentBytes = socket?.bufferedAmount ?? 0;
    held = [];
    phase = "paused";
    send({ type: "pause", turn, run });
  }
  if (phase === "paused") {
    if (quietFrames * FRAME_MS >= Number(waitSelect.value) || tooLong) {
      if (!pending) setStatus("Thinking", "busy");
      maybePlay(true);
    }
  }
}

function startLevel() {
  return Math.max(floor * 3, 0.01);
}

function keepLevel() {
  return Math.max(floor * 2, 0.006);
}

async function onReply({ header, audio: bytes }) {
  if (header.turn !== turn || header.run !== run || phase !== "paused") return;
  const mine = session;
  const receivedAt = performance.now();
  const decodeStarted = performance.now();
  const buffer = await audio.context.decodeAudioData(bytes);
  if (mine !== session || header.turn !== turn || header.run !== run || phase !== "paused") return;
  pending = { header, buffer, receivedAt, decodeMs: performance.now() - decodeStarted };
  maybePlay();
}

function maybePlay(waited = false) {
  const quietEnough = waited || quietFrames * FRAME_MS >= Number(waitSelect.value) || turnFrames >= MAX_TURN_FRAMES;
  if (phase !== "paused" || !pending || !quietEnough) return;
  const reply = pending;
  pending = null;
  const now = performance.now();
  const timing = {
    stopToPlayMs: now - lastVoiceAt,
    stopToReadyMs: reply.receivedAt - lastVoiceAt,
    pauseToReadyMs: reply.receivedAt - pausedAt,
    decodeMs: reply.decodeMs ?? 0,
    replySeconds: reply.buffer?.duration ?? 0,
    waitMs: Number(waitSelect.value),
    unsentBytes,
  };
  send({ type: "played", turn, run, timing });
  if (reply.nothing) {
    heardText.textContent = "Didn't catch anything";
    saidText.textContent = "";
    return listen();
  }
  heardText.textContent = reply.header.heard;
  saidText.textContent = reply.header.said;
  timingText.textContent = `Reply ${(timing.stopToPlayMs / 1000).toFixed(1)} s after you stopped (ready at ${(timing.stopToReadyMs / 1000).toFixed(1)} s)`;
  phase = "playing";
  setStatus("Speaking", "speaking");
  const mine = session;
  play(reply.buffer).then(() => mine === session && listen());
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

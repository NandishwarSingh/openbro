import { Downsampler, rms, splitReply, toPcm16 } from "/audio.js";

const TOKEN_KEY = "openbro.token";
const CLEANUP_KEY = "openbro.cleanup";
const HOLD_MS = 400;
const PREROLL_FRAMES = 10;
const MIN_TURN_FRAMES = 15;
const MAX_TURN_FRAMES = 1450;
const AUDIO_RATE = 24000;
const IDLE_TEXT = "Tap or hold to talk";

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
const cleanupSelect = $("cleanup");
const micOff = $("micoff");

let session = 0;
let mic = "off";
let audio = null;
let socket = null;
let ready = false;
let outbox = [];
let wakeLock = null;
let turnState = "idle";
let press = null;
let preroll = [];
let downsampler = null;
let turn = 0;
let turnFrames = 0;
let sentAt = 0;
let unsentBytes = 0;
let player = null;

showScreen();
cleanupSelect.value = localStorage.getItem(CLEANUP_KEY) ?? "on";
cleanupSelect.addEventListener("change", () => {
  localStorage.setItem(CLEANUP_KEY, cleanupSelect.value);
  stop();
});
toggle.addEventListener("pointerdown", onPress);
toggle.addEventListener("pointerup", onRelease);
toggle.addEventListener("pointercancel", onRelease);
toggle.addEventListener("contextmenu", (event) => event.preventDefault());
micOff.addEventListener("click", stop);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stop();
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
  if (ready && socket?.readyState === WebSocket.OPEN) socket.send(message instanceof ArrayBuffer ? message : JSON.stringify(message));
  else outbox.push(message);
}

function onPress(event) {
  event.preventDefault();
  if (turnState === "recording") {
    press = { at: performance.now(), ends: true };
    return;
  }
  press = { at: performance.now(), ends: false };
  if (mic === "off") start();
  interrupt();
  beginTurn();
  const mine = press;
  setTimeout(() => press === mine && turnState === "recording" && setStatus("Recording, let go to send", "speaking"), HOLD_MS);
}

function onRelease(event) {
  event.preventDefault();
  if (!press) return;
  const ends = press.ends || performance.now() - press.at >= HOLD_MS;
  press = null;
  if (turnState !== "recording") return;
  if (ends) finishTurn();
  else setStatus("Recording, tap to send", "speaking");
}

async function start() {
  const mine = ++session;
  mic = "starting";
  micOff.hidden = false;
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
    mic = "on";
    connect(mine);
  } catch (error) {
    context.close().catch(() => {});
    if (mine !== session) return;
    stop();
    setStatus(`Mic did not start: ${error.message}`, "error");
  }
}

function connect(mine) {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/talk`);
  ws.binaryType = "arraybuffer";
  socket = ws;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "hello", token: localStorage.getItem(TOKEN_KEY), audioRate: AUDIO_RATE, mic: audio.mic, micRate: audio.micRate, contextRate: audio.context.sampleRate, cleanup: audio.cleanup }));
  };
  ws.onmessage = (event) => {
    if (mine !== session) return;
    if (typeof event.data !== "string") return onReply(splitReply(event.data));
    const message = JSON.parse(event.data);
    if (message.type === "ready") {
      ready = true;
      const waiting = outbox;
      outbox = [];
      waiting.forEach(send);
      if (turnState === "idle") setStatus(IDLE_TEXT, "listening");
    } else if (message.type === "nothing" && message.turn === turn && turnState === "thinking") {
      send({ type: "played", turn, run: 1, timing: { sendToReadyMs: performance.now() - sentAt, unsentBytes } });
      heardText.textContent = "Didn't catch anything";
      saidText.textContent = "";
      idle();
    } else if (message.type === "error") {
      setStatus(message.message, "error");
      turnState = "idle";
    }
  };
  ws.onclose = (event) => {
    if (mine !== session) return;
    ready = false;
    outbox = [];
    if (event.code === 4001) {
      localStorage.removeItem(TOKEN_KEY);
      stop();
      showScreen();
      return;
    }
    if (turnState !== "playing") turnState = "idle";
    setStatus("Can't reach the Mac, retrying", "error");
    setTimeout(() => mine === session && connect(mine), 1500);
  };
}

function stop() {
  session += 1;
  mic = "off";
  ready = false;
  outbox = [];
  press = null;
  socket?.close();
  socket = null;
  player?.stop();
  player = null;
  audio?.stream.getTracks().forEach((track) => track.stop());
  audio?.context.close();
  audio = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  turnState = "idle";
  preroll = [];
  micOff.hidden = true;
  levelFill.style.width = "0";
  setStatus(IDLE_TEXT, "off");
}

function idle() {
  turnState = "idle";
  setStatus(IDLE_TEXT, "listening");
}

function interrupt() {
  if (turnState === "playing") {
    turnState = "idle";
    player?.stop();
    player = null;
  }
  if (turnState === "thinking") send({ type: "cancel", turn });
}

function beginTurn() {
  turn += 1;
  turnFrames = 0;
  downsampler = null;
  turnState = "recording";
  send({ type: "start", turn });
  preroll.forEach(stream);
  preroll = [];
  turnFrames = 0;
  setStatus("Recording", "speaking");
}

function stream(samples) {
  downsampler ??= new Downsampler(audio.context.sampleRate, AUDIO_RATE);
  turnFrames += 1;
  const pcm = toPcm16(downsampler.push(samples));
  if (pcm.length) send(pcm.buffer);
}

function onFrame(samples) {
  levelFill.style.width = `${Math.min(100, Math.sqrt(rms(samples)) * 250)}%`;
  if (turnState !== "recording") {
    preroll.push(samples);
    if (preroll.length > PREROLL_FRAMES) preroll.shift();
    return;
  }
  stream(samples);
  if (turnFrames >= MAX_TURN_FRAMES) finishTurn();
}

function finishTurn() {
  press = null;
  if (turnFrames < MIN_TURN_FRAMES) {
    send({ type: "cancel", turn });
    heardText.textContent = "Too short, hold a little longer";
    saidText.textContent = "";
    return idle();
  }
  turnState = "thinking";
  sentAt = performance.now();
  unsentBytes = socket?.bufferedAmount ?? 0;
  send({ type: "send", turn, run: 1 });
  setStatus("Thinking", "busy");
}

async function onReply({ header, audio: bytes }) {
  if (header.turn !== turn || turnState !== "thinking") return;
  const mine = turn;
  const receivedAt = performance.now();
  const buffer = await audio.context.decodeAudioData(bytes);
  if (mine !== turn || turnState !== "thinking") return;
  const timing = {
    sendToReadyMs: receivedAt - sentAt,
    sendToPlayMs: performance.now() - sentAt,
    decodeMs: performance.now() - receivedAt,
    replySeconds: buffer.duration,
    unsentBytes,
  };
  send({ type: "played", turn, run: 1, timing });
  heardText.textContent = header.heard;
  saidText.textContent = header.said;
  timingText.textContent = `Reply ${(timing.sendToPlayMs / 1000).toFixed(1)} s after you sent`;
  turnState = "playing";
  setStatus("Speaking, tap to cut in", "speaking");
  const source = audio.context.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.context.destination);
  source.onended = () => mine === turn && turnState === "playing" && idle();
  player = source;
  source.start();
}

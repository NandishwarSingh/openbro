import { icon } from "/icons.js";
import { MAX_SECONDS, openRecorder } from "/recorder.js";

const PAGE = 50;
const GROUP_GAP = 5 * 60_000;
const NEAR_BOTTOM = 80;
const HOLD_MS = 300;
const MIN_SECONDS = 0.5;
const CANCEL_DISTANCE = 110;
const LINK = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g;
const EMOJI = /(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:[\u{FE0F}\u{1F3FB}-\u{1F3FF}]|\u{200D}\p{Extended_Pictographic})*/gu;

const $ = (id) => document.getElementById(id);
const signin = $("signin");
const tokenInput = $("token");
const signinError = $("signin-error");
const app = $("app");
const log = $("log");
const list = $("messages");
const empty = $("empty");
const olderNote = $("loading-older");
const jump = $("jump");
const composer = $("composer");
const input = $("input");
const sendButton = $("send");
const recordButton = $("record");
const recordingRow = $("recording");
const recTime = $("rec-time");
const recCancel = $("rec-cancel");
const hint = $("hint");
const presence = $("presence");
const presenceText = $("presence-text");

const touch = matchMedia("(pointer: coarse)").matches;
const stored = new Map();
const pending = new Map();
const elements = new Map();
let hasOlder = true;
let loadingOlder = false;
let events = null;
let offlineTimer = 0;
let hold = null;
let hintTimer = 0;
const player = new Audio();
let playing = null;

sendButton.append(icon("send"));
recordButton.append(icon("mic"));
recCancel.append(icon("left"), "Slide left to cancel");
jump.append(icon("down"));
fitToViewport();
start();

signin.addEventListener("submit", async (event) => {
  event.preventDefault();
  signinError.textContent = "";
  const response = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tokenInput.value.trim() }) }).catch(() => null);
  if (!response) return (signinError.textContent = "Can't reach the Mac right now");
  if (!response.ok) return (signinError.textContent = response.status === 429 ? "Too many tries, wait a minute" : "That token didn't work");
  tokenInput.value = "";
  start();
});

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  input.value = "";
  resizeInput();
  send(text);
  input.focus();
});

input.addEventListener("input", resizeInput);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && !touch) {
    event.preventDefault();
    composer.requestSubmit();
  }
});

log.addEventListener("scroll", () => {
  if (nearBottom()) jump.hidden = true;
  if (log.scrollTop < 120) loadOlder();
});
jump.addEventListener("click", () => {
  log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
  jump.hidden = true;
});

recordButton.addEventListener("contextmenu", (event) => event.preventDefault());
recordButton.addEventListener("pointerdown", startHold);
recordButton.addEventListener("pointermove", moveHold);
recordButton.addEventListener("pointerup", (event) => endHold(event, false));
recordButton.addEventListener("pointercancel", (event) => endHold(event, true));

player.addEventListener("ended", () => setPlaying(null));
player.addEventListener("pause", () => paintPlayer());
player.addEventListener("play", () => paintPlayer());

document.addEventListener("visibilitychange", () => {
  if (document.hidden && hold) cancelHold();
  if (document.hidden || app.hidden) return;
  if (!events || events.readyState === EventSource.CLOSED) connect();
  refresh();
});

async function start() {
  const session = await fetch("/api/session").then((r) => r.json()).catch(() => null);
  if (session && !session.signedIn) return showSignin();
  const response = await fetch(`/api/messages?limit=${PAGE}`).catch(() => null);
  if (response?.status === 401) return showSignin();
  signin.hidden = true;
  app.hidden = false;
  if (response?.ok) {
    const { messages } = await response.json();
    hasOlder = messages.length === PAGE;
    for (const message of messages) remember(message);
  }
  render({ stick: true });
  connect();
}

function showSignin() {
  events?.close();
  app.hidden = true;
  signin.hidden = false;
  tokenInput.focus();
}

function connect() {
  events?.close();
  events = new EventSource("/api/events");
  events.addEventListener("open", () => {
    setPresence("online");
    refresh();
  });
  events.addEventListener("message", (event) => {
    remember(JSON.parse(event.data));
    render();
  });
  events.addEventListener("error", async () => {
    clearTimeout(offlineTimer);
    offlineTimer = setTimeout(() => events?.readyState !== EventSource.OPEN && setPresence("offline"), 1500);
    if (events.readyState !== EventSource.CLOSED) return;
    const check = await fetch(`/api/messages?limit=1`).catch(() => null);
    if (check?.status === 401) return showSignin();
    setTimeout(connect, 3000);
  });
}

function setPresence(state) {
  clearTimeout(offlineTimer);
  presence.dataset.state = state;
  presenceText.textContent = state === "online" ? "on your Mac" : state === "offline" ? "Can't reach your Mac" : "Connecting";
}

async function refresh() {
  const response = await fetch(`/api/messages?limit=${PAGE}`).catch(() => null);
  if (response?.status === 401) return showSignin();
  if (!response?.ok) return;
  const { messages } = await response.json();
  for (const message of messages) remember(message);
  render();
}

async function loadOlder() {
  if (!hasOlder || loadingOlder || stored.size === 0) return;
  loadingOlder = true;
  olderNote.hidden = false;
  const first = Math.min(...stored.keys());
  const response = await fetch(`/api/messages?limit=${PAGE}&before=${first}`).catch(() => null);
  if (response?.ok) {
    const { messages } = await response.json();
    hasOlder = messages.length === PAGE;
    const height = log.scrollHeight;
    for (const message of messages) remember(message);
    render();
    log.scrollTop += log.scrollHeight - height;
  }
  olderNote.hidden = true;
  loadingOlder = false;
}

const STATUS_ORDER = { sent: 0, heard: 1, working: 2, done: 3, failed: 3 };

function remember(message) {
  const known = stored.get(message.id);
  if (known && (known.updatedAt > message.updatedAt || (known.updatedAt === message.updatedAt && STATUS_ORDER[known.status] > STATUS_ORDER[message.status]))) return;
  stored.set(message.id, message);
  if (message.clientId) pending.delete(message.clientId);
}

async function send(text) {
  const local = { clientId: crypto.randomUUID(), author: "me", body: text, status: "sending", createdAt: Date.now() };
  pending.set(local.clientId, local);
  render({ stick: true });
  await post(local);
}

async function post(local) {
  local.status = "sending";
  render();
  try {
    const response = local.kind === "voice" ? await fetch("/api/voice", { method: "POST", body: voiceForm(local) }) : await fetch("/api/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: local.clientId, text: local.body }) });
    if (response.status === 401) return showSignin();
    if (!response.ok) throw new Error(`send ${response.status}`);
    const { message } = await response.json();
    remember(message);
  } catch {
    if (pending.has(local.clientId)) local.status = "unsent";
  }
  render();
}

function voiceForm(local) {
  const form = new FormData();
  form.append("clientId", local.clientId);
  form.append("peaks", local.file.peaks.join(","));
  form.append("audio", local.wav, "voice-note.wav");
  return form;
}

async function retry(id) {
  const response = await fetch(`/api/messages/${id}/retry`, { method: "POST" }).catch(() => null);
  if (response?.status === 401) return showSignin();
  if (response?.ok) remember((await response.json()).message);
  render();
}

function startHold(event) {
  if (event.button > 0 || hold) return;
  event.preventDefault();
  recordButton.setPointerCapture(event.pointerId);
  hold = { pointerId: event.pointerId, x: event.clientX, at: performance.now(), recorder: null, cancelled: false, released: false };
  const mine = hold;
  composer.classList.add("holding");
  recordingRow.hidden = false;
  input.hidden = true;
  recTime.textContent = "0:00";
  recCancel.style.transform = "";
  recordingRow.dataset.state = "starting";
  openRecorder({
    onLevel: (level, seconds) => {
      if (hold !== mine) return;
      recordingRow.dataset.state = "live";
      recTime.textContent = duration(seconds);
      if (seconds >= MAX_SECONDS) finishHold(false);
    },
  })
    .then((recorder) => {
      if (hold !== mine || mine.released) {
        recorder.cancel();
        if (mine.released && !mine.cancelled && mine.heldMs >= HOLD_MS) showHint("Mic is ready. Hold to record, let go to send");
        return;
      }
      mine.recorder = recorder;
    })
    .catch((error) => {
      if (hold === mine) resetHold();
      showHint(error?.name === "NotAllowedError" ? "The mic is blocked. Allow it for OpenBro in Settings" : "The mic didn't start");
    });
}

function moveHold(event) {
  if (!hold || event.pointerId !== hold.pointerId || hold.cancelled) return;
  const dx = Math.min(0, event.clientX - hold.x);
  recCancel.style.transform = `translateX(${Math.max(dx, -CANCEL_DISTANCE)}px)`;
  recCancel.style.opacity = String(1 - Math.min(1, -dx / CANCEL_DISTANCE) * 0.6);
  if (dx <= -CANCEL_DISTANCE) cancelHold();
}

function endHold(event, cancelled) {
  if (!hold || event.pointerId !== hold.pointerId) return;
  finishHold(cancelled);
}

function finishHold(cancelled) {
  const mine = hold;
  if (!mine) return;
  mine.released = true;
  const held = performance.now() - mine.at;
  mine.heldMs = held;
  if (cancelled || mine.cancelled) return cancelHold();
  if (!mine.recorder) {
    resetHold();
    if (held < HOLD_MS) showHint("Hold to record, let go to send");
    return;
  }
  const result = mine.recorder.stop();
  resetHold();
  if (held < HOLD_MS || result.seconds < MIN_SECONDS) return showHint("Too short. Hold to record, let go to send");
  sendVoice(result);
}

function cancelHold() {
  if (!hold) return;
  hold.cancelled = true;
  hold.recorder?.cancel();
  resetHold();
}

function resetHold() {
  hold = null;
  composer.classList.remove("holding");
  recordingRow.hidden = true;
  input.hidden = false;
  recCancel.style.transform = "";
  recCancel.style.opacity = "";
}

function showHint(text) {
  clearTimeout(hintTimer);
  hint.textContent = text;
  hint.hidden = false;
  hintTimer = setTimeout(() => (hint.hidden = true), 2600);
}

async function sendVoice(result) {
  const local = {
    clientId: crypto.randomUUID(),
    author: "me",
    kind: "voice",
    body: "",
    status: "sending",
    createdAt: Date.now(),
    wav: result.wav,
    file: { kind: "voice", duration: Math.round(result.seconds * 100) / 100, peaks: result.peaks, url: URL.createObjectURL(result.wav) },
  };
  pending.set(local.clientId, local);
  render({ stick: true });
  await post(local);
}

function items() {
  const ordered = [...stored.values()].sort((a, b) => a.id - b.id);
  const out = [];
  for (const message of ordered) {
    out.push({ key: `m${message.id}`, ...message });
    if (message.author === "me" && message.status === "working") out.push({ key: `t${message.id}`, author: "bro", thinking: true, createdAt: message.updatedAt });
  }
  for (const local of [...pending.values()].sort((a, b) => a.createdAt - b.createdAt)) out.push({ key: `c${local.clientId}`, local: true, ...local });
  return out;
}

function render({ stick = false } = {}) {
  const wasNearBottom = nearBottom();
  const nodes = [];
  let previous = null;
  let added = false;
  for (const item of items()) {
    const day = dayLabel(item.createdAt);
    if (!previous || dayLabel(previous.createdAt) !== day) {
      nodes.push(dayElement(day));
      previous = null;
    }
    const gap = !previous || previous.author !== item.author || item.createdAt - previous.createdAt > GROUP_GAP;
    const quoted = item.replyTo ? stored.get(item.replyTo) : null;
    const signature = `${item.status}|${item.updatedAt ?? ""}|${gap}|${item.body ?? ""}|${item.file?.url ?? ""}|${quoted ? `${quoted.id}:${quoted.body.length}` : ""}`;
    let element = elements.get(item.key);
    if (!element || element.dataset.signature !== signature) {
      const fresh = item.thinking ? thinkingElement() : messageElement(item);
      fresh.dataset.signature = signature;
      fresh.classList.toggle("gap", gap);
      if (!element) {
        fresh.classList.add("arrive");
        fresh.addEventListener("animationend", () => fresh.classList.remove("arrive"), { once: true });
        added = true;
      }
      elements.set(item.key, fresh);
      element = fresh;
    }
    nodes.push(element);
    previous = item;
  }
  const keys = new Set(items().map((item) => item.key));
  for (const key of elements.keys()) if (!keys.has(key)) elements.delete(key);
  list.replaceChildren(...nodes);
  if (playing) paintPlayer();
  empty.hidden = nodes.length > 0;
  if (stick || wasNearBottom) log.scrollTop = log.scrollHeight;
  else if (added) jump.hidden = false;
}

function messageElement(item) {
  const li = document.createElement("li");
  li.className = `msg ${item.author}`;
  li.dataset.key = item.key;
  if (item.clientId) li.dataset.client = item.clientId;
  if (item.status === "failed" || item.status === "unsent") li.classList.add("failed");
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const voice = item.kind === "voice" && item.file;
  if (voice) bubble.classList.add("voice");
  if (item.author === "bro" && item.replyTo) bubble.append(quoteElement(item.replyTo));
  const body = document.createElement("p");
  body.className = "body";
  if (voice) {
    bubble.append(voicePlayer(item));
    body.classList.add("transcript");
    if (item.body) body.append(...linkify(item.body));
    else if (item.status === "done") body.append(Object.assign(document.createElement("span"), { className: "nothing", textContent: "Nothing heard" }));
    else if (item.status !== "failed" && item.status !== "unsent") body.append(Object.assign(document.createElement("span"), { className: "listening", textContent: "Listening" }));
  } else {
    body.append(...linkify(item.author === "bro" ? item.body.replace(EMOJI, "") : item.body));
  }
  const spacer = document.createElement("span");
  spacer.className = "spacer";
  body.append(spacer);
  const meta = document.createElement("span");
  meta.className = "meta";
  const time = document.createElement("time");
  time.dateTime = new Date(item.createdAt).toISOString();
  time.textContent = clock(item.createdAt);
  meta.append(time);
  if (item.author === "me") meta.append(mark(item.status));
  bubble.append(body, meta);
  li.append(bubble);
  if (item.status === "unsent" || item.status === "failed") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "retry";
    button.append(icon("warning"), item.status === "unsent" ? "Not sent. Tap to send again" : "No answer. Tap to ask again");
    button.addEventListener("click", () => (item.local ? post(pending.get(item.clientId)) : retry(item.id)));
    li.append(button);
  }
  return li;
}

function voicePlayer(item) {
  const box = document.createElement("div");
  box.className = "player";
  box.dataset.url = item.file.url;
  box.dataset.duration = String(item.file.duration ?? 0);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "play";
  button.setAttribute("aria-label", "Play voice note");
  button.append(icon("play"));
  const wave = document.createElement("div");
  wave.className = "wave";
  for (const layer of ["base", "fill"]) {
    const bars = document.createElement("div");
    bars.className = `bars ${layer}`;
    for (const peak of item.file.peaks?.length ? item.file.peaks : Array(40).fill(12)) {
      const bar = document.createElement("span");
      bar.style.height = `${Math.max(8, peak)}%`;
      bars.append(bar);
    }
    wave.append(bars);
  }
  const length = document.createElement("span");
  length.className = "length";
  length.textContent = duration(item.file.duration ?? 0);
  box.append(button, wave, length);
  button.addEventListener("click", () => togglePlay(box, item.file));
  wave.addEventListener("click", (event) => {
    const rect = wave.getBoundingClientRect();
    const at = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    if (playing?.url !== item.file.url) togglePlay(box, item.file, at);
    else if (Number.isFinite(player.duration)) player.currentTime = at * player.duration;
  });
  return box;
}

function togglePlay(box, file, at = 0) {
  if (playing?.url === file.url) {
    if (player.paused) player.play().catch(() => {});
    else player.pause();
    return;
  }
  setPlaying({ url: file.url, duration: file.duration });
  player.src = file.url;
  player.currentTime = 0;
  player.addEventListener("loadedmetadata", () => at && (player.currentTime = at * player.duration), { once: true });
  player.play().catch(() => setPlaying(null));
}

function setPlaying(next) {
  if (!next) player.pause();
  playing = next;
  paintPlayer();
}

function paintPlayer() {
  for (const box of list.querySelectorAll(".player")) {
    const active = playing?.url === box.dataset.url;
    const running = active && !player.paused;
    const button = box.querySelector(".play");
    button.replaceChildren(icon(running ? "pause" : "play"));
    button.setAttribute("aria-label", running ? "Pause voice note" : "Play voice note");
    box.classList.toggle("active", active);
    if (!active) {
      box.style.setProperty("--progress", "0");
      box.querySelector(".length").textContent = duration(Number(box.dataset.duration));
    }
  }
  if (playing && !player.paused) requestAnimationFrame(tick);
}

function tick() {
  if (!playing) return;
  const box = [...list.querySelectorAll(".player")].find((element) => element.dataset.url === playing.url);
  const total = Number.isFinite(player.duration) && player.duration > 0 ? player.duration : playing.duration || 1;
  if (box) {
    box.style.setProperty("--progress", String(Math.min(1, player.currentTime / total)));
    box.querySelector(".length").textContent = duration(player.currentTime);
  }
  if (!player.paused) requestAnimationFrame(tick);
}

function thinkingElement() {
  const li = document.createElement("li");
  li.className = "msg bro thinking";
  li.setAttribute("aria-label", "OpenBro is answering");
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  for (const width of ["", "short"]) {
    const bar = document.createElement("span");
    bar.className = `bar ${width}`;
    bubble.append(bar);
  }
  li.append(bubble);
  return li;
}

function dayElement(label) {
  const li = document.createElement("li");
  li.className = "day";
  li.textContent = label;
  return li;
}

const MARKS = {
  sending: ["clock", "Sending"],
  sent: ["sent", "Reached your Mac"],
  heard: ["done", "Heard"],
  working: ["done", "Working on it"],
  done: ["done", "Answered"],
  unsent: ["warning", "Not sent"],
  failed: ["warning", "No answer"],
};

function mark(status) {
  const [name, label] = MARKS[status] ?? MARKS.sent;
  const svg = icon(name, label);
  svg.classList.add(`mark-${status}`);
  return svg;
}

function quoteElement(replyTo) {
  const quoted = stored.get(replyTo);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quote";
  const who = document.createElement("span");
  who.className = "quote-who";
  who.textContent = "You";
  const what = document.createElement("span");
  what.className = "quote-text";
  if (!quoted) what.textContent = "An earlier message";
  else if (quoted.kind === "voice") what.append(icon("mic"), `${duration(quoted.file?.duration ?? 0)}${quoted.body ? `  ${quoted.body}` : ""}`);
  else what.textContent = quoted.body;
  button.append(who, what);
  button.addEventListener("click", () => {
    const target = elements.get(`m${replyTo}`);
    if (!target?.isConnected) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.remove("flash");
    void target.offsetWidth;
    target.classList.add("flash");
  });
  return button;
}

function linkify(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const a = document.createElement("a");
    a.href = match[0];
    a.textContent = match[0];
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    parts.push(a);
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function duration(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function clock(time) {
  return new Date(time).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
}

function dayLabel(time) {
  const date = new Date(time);
  const today = new Date();
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(today) - start(date)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString("en-IN", { weekday: "long" });
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });
}

function nearBottom() {
  return log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_BOTTOM;
}

function resizeInput() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight + 2, 148)}px`;
  const empty = input.value.trim().length === 0;
  sendButton.hidden = empty;
  recordButton.hidden = !empty;
}

function fitToViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const fit = () => {
    document.documentElement.style.setProperty("--app-height", `${viewport.height}px`);
    window.scrollTo(0, 0);
  };
  viewport.addEventListener("resize", fit);
  fit();
}

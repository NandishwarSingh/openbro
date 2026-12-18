import { icon } from "/icons.js";

const PAGE = 50;
const GROUP_GAP = 5 * 60_000;
const NEAR_BOTTOM = 80;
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

sendButton.append(icon("send"));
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

document.addEventListener("visibilitychange", () => {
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

function remember(message) {
  const known = stored.get(message.id);
  if (known && known.updatedAt > message.updatedAt) return;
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
    const response = await fetch("/api/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: local.clientId, text: local.body }) });
    if (response.status === 401) return showSignin();
    if (!response.ok) throw new Error(`send ${response.status}`);
    const { message } = await response.json();
    remember(message);
  } catch {
    if (pending.has(local.clientId)) local.status = "unsent";
  }
  render();
}

async function retry(id) {
  const response = await fetch(`/api/messages/${id}/retry`, { method: "POST" }).catch(() => null);
  if (response?.status === 401) return showSignin();
  if (response?.ok) remember((await response.json()).message);
  render();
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
    const signature = `${item.status}|${item.updatedAt ?? ""}|${gap}|${item.body ?? ""}`;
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
  empty.hidden = nodes.length > 0;
  if (stick || wasNearBottom) log.scrollTop = log.scrollHeight;
  else if (added) jump.hidden = false;
}

function messageElement(item) {
  const li = document.createElement("li");
  li.className = `msg ${item.author}`;
  if (item.status === "failed" || item.status === "unsent") li.classList.add("failed");
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  const body = document.createElement("p");
  body.className = "body";
  body.append(...linkify(item.author === "bro" ? item.body.replace(EMOJI, "") : item.body));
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

function mark(status) {
  if (status === "sending") return icon("clock", "Sending");
  if (status === "unsent" || status === "failed") return icon("warning", status === "unsent" ? "Not sent" : "No answer");
  const done = status === "done";
  const svg = icon(done ? "done" : "sent", done ? "Answered" : "Sent");
  if (done) svg.classList.add("mark-done");
  return svg;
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
  sendButton.disabled = input.value.trim().length === 0;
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

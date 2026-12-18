import { icon } from "/icons.js";
import { MAX_SECONDS, openRecorder } from "/recorder.js";

const PAGE = 50;
const GROUP_GAP = 5 * 60_000;
const NEAR_BOTTOM = 80;
const HOLD_MS = 300;
const MIN_SECONDS = 0.5;
const CANCEL_DISTANCE = 110;
const MAX_FILE_BYTES = 150 * 1024 * 1024;
const ATTACHMENT_KINDS = new Set(["image", "video", "pdf", "document", "plain", "file"]);
const WAIT = 2500;
const SILENT_FOR = 22_000;
const SIGNED_IN = "openbro.signedIn";
const RECENT = "openbro.recent";
const LINK = /\bhttps?:\/\/[^\s<]+[^\s<.,:;"')\]!?]/g;
const EMOJI = /(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:[\u{FE0F}\u{1F3FB}-\u{1F3FF}]|\u{200D}\p{Extended_Pictographic})*/gu;

const $ = (id) => document.getElementById(id);
const signin = $("signin");
const passkeyButton = $("passkey");
const pairForm = $("pair");
const codeInput = $("code");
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
const attachButton = $("attach");
const picker = $("picker");
const tray = $("tray");
const viewer = $("viewer");
const viewerImage = $("viewer-image");
const viewerOriginal = $("viewer-original");
const viewerClose = $("viewer-close");
const presence = $("presence");
const presenceText = $("presence-text");
const notifyButton = $("notify");
const listenButton = $("listen");
const listenText = $("listen-text");
const WAKE_KEY = "openbro.wake";

const touch = matchMedia("(pointer: coarse)").matches;
const laptop = matchMedia("(pointer: fine)").matches && !/iPhone|iPad|iPod|Android/.test(navigator.userAgent);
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
let staged = [];
let presenceTimer = 0;
let openTarget = Number(new URLSearchParams(location.search).get("m")) || 0;
let lastHeard = Date.now();
const speakBack = new Set();
const played = new Set();
let listener = null;
let resumeTimer = 0;
let recheckTimer = 0;

sendButton.append(icon("send"));
recordButton.append(icon("mic"));
recCancel.append(icon("left"), "Slide left to cancel");
attachButton.append(icon("attach"));
notifyButton.prepend(icon("bell"));
if (openTarget) history.replaceState(null, "", "/");
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type === "open" && event.data.id) openAt(event.data.id);
    if (event.data?.type === "updated") reloadWhenIdle();
  });
}
notifyButton.addEventListener("click", () => turnOnNotifications(true));
listenButton.addEventListener("click", () => (listener ? stopWake() : startWake()));
viewerClose.append(icon("close"));
jump.append(icon("down"));
fitToViewport();
start();

const biometric = /iPhone|iPad|iPod/.test(navigator.userAgent) ? "Face ID" : /Macintosh/.test(navigator.userAgent) ? "Touch ID" : "your passkey";
passkeyButton.textContent = `Sign in with ${biometric}`;
pairForm.querySelector("button").textContent = `Set up ${biometric}`;
passkeyButton.addEventListener("click", () => passkeyCeremony("login"));
pairForm.addEventListener("submit", (event) => {
  event.preventDefault();
  passkeyCeremony("register", codeInput.value.replace(/\D/g, ""));
});

async function passkeyCeremony(kind, code) {
  signinError.textContent = "";
  if (!window.PublicKeyCredential) return (signinError.textContent = "This browser can't use passkeys");
  try {
    const optionsResponse = await postJson(`/api/passkeys/${kind}/options`, kind === "register" ? { code } : {});
    if (!optionsResponse.ok) return (signinError.textContent = optionsResponse.status === 429 ? "Too many tries, wait a minute" : await optionsResponse.text());
    const options = await optionsResponse.json();
    let body;
    if (kind === "register") {
      const credential = await navigator.credentials.create({ publicKey: { ...options, challenge: fromB64(options.challenge), user: { ...options.user, id: fromB64(options.user.id) } } });
      body = { name: biometric === "Face ID" ? "iPhone" : biometric === "Touch ID" ? "Mac" : "Browser", response: { id: credential.id, rawId: toB64(credential.rawId), type: credential.type, response: { clientDataJSON: toB64(credential.response.clientDataJSON), attestationObject: toB64(credential.response.attestationObject) } } };
    } else {
      const credential = await navigator.credentials.get({ publicKey: { challenge: fromB64(options.challenge), rpId: options.rpId, userVerification: options.userVerification, timeout: options.timeout } });
      body = { response: { id: credential.id, rawId: toB64(credential.rawId), type: credential.type, response: { clientDataJSON: toB64(credential.response.clientDataJSON), authenticatorData: toB64(credential.response.authenticatorData), signature: toB64(credential.response.signature), userHandle: credential.response.userHandle ? toB64(credential.response.userHandle) : null } } };
    }
    const done = await postJson(`/api/passkeys/${kind}`, body);
    if (!done.ok) return (signinError.textContent = await done.text());
    codeInput.value = "";
    start();
  } catch (error) {
    signinError.textContent = error?.name === "NotAllowedError" ? `${biometric} was cancelled` : "Something went wrong, try again";
  }
}

function postJson(path, body) {
  return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

function toB64(buffer) {
  let text = "";
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64(value) {
  return keyBytes(value);
}

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = input.value.trim();
  if (!text && staged.length === 0) return;
  if (presence.dataset.state === "asleep") {
    showHint("Your laptop is asleep. This stays here until it's awake.");
    recheck();
    return;
  }
  input.value = "";
  if (staged.length) sendStaged(text);
  else send(text);
  resizeInput();
  input.focus();
});

attachButton.addEventListener("click", () => picker.click());
picker.addEventListener("change", () => {
  stage(picker.files);
  picker.value = "";
});
input.addEventListener("paste", (event) => {
  if (!event.clipboardData?.files.length) return;
  event.preventDefault();
  stage(event.clipboardData.files);
});
app.addEventListener("dragover", (event) => {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  app.classList.add("dropping");
});
app.addEventListener("dragleave", (event) => {
  if (event.target === app || !app.contains(event.relatedTarget)) app.classList.remove("dropping");
});
app.addEventListener("drop", (event) => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  app.classList.remove("dropping");
  stage(event.dataTransfer.files);
});
viewerClose.addEventListener("click", closeViewer);
viewer.addEventListener("click", (event) => event.target === viewer && closeViewer());
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!viewer.hidden) closeViewer();
  else if (hold?.locked) cancelHold();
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

player.addEventListener("ended", () => {
  setPlaying(null);
  if (listener) setTimeout(resumeWake, 300);
});
player.addEventListener("pause", () => paintPlayer());
player.addEventListener("play", () => paintPlayer());

document.addEventListener("visibilitychange", () => {
  reportPresence();
  if (document.hidden && hold) cancelHold();
  if (document.hidden || app.hidden) return;
  if (!events || events.readyState === EventSource.CLOSED) connect();
  refresh();
});

async function reach(path, init = {}) {
  try {
    const response = await fetch(path, { ...init, signal: AbortSignal.timeout(WAIT) });
    return response.status >= 502 && response.status <= 504 ? null : response;
  } catch {
    return null;
  }
}

async function start() {
  const sessionResponse = await reach("/api/session");
  if (!sessionResponse) {
    if (localStorage.getItem(SIGNED_IN) !== "1") {
      showSignin(false);
      signinError.textContent = "Can't reach your Mac. It may be asleep.";
      return;
    }
    signin.hidden = true;
    app.hidden = false;
    for (const message of JSON.parse(localStorage.getItem(RECENT) ?? "[]")) remember(message);
    render({ stick: true });
    return asleep();
  }
  const session = await sessionResponse.json();
  if (!session.signedIn) {
    localStorage.removeItem(SIGNED_IN);
    localStorage.removeItem(RECENT);
    return showSignin(session.passkeys);
  }
  localStorage.setItem(SIGNED_IN, "1");
  const response = await reach(`/api/messages?limit=${PAGE}`);
  if (response?.status === 401) return showSignin(true);
  signin.hidden = true;
  app.hidden = false;
  if (response?.ok) {
    const { messages } = await response.json();
    hasOlder = messages.length === PAGE;
    for (const message of messages) remember(message);
  }
  render({ stick: true });
  connect();
  reportPresence();
  setUpNotifications();
  if (laptop) {
    listenButton.hidden = false;
    if (localStorage.getItem(WAKE_KEY) === "on" && !listener) startWake();
  }
  if (openTarget) {
    const target = openTarget;
    openTarget = 0;
    openAt(target);
  }
}

function reloadWhenIdle() {
  const idle = () => !hold && !playing && staged.length === 0 && !input.value.trim() && pending.size === 0 && viewer.hidden;
  if (idle()) return location.reload();
  const later = setInterval(() => idle() && (clearInterval(later), location.reload()), 2000);
}

function asleep() {
  events?.close();
  events = null;
  setPresence("asleep");
  clearTimeout(recheckTimer);
  recheckTimer = setTimeout(recheck, 5000);
}

async function recheck() {
  const response = await reach("/api/session");
  if (!response) return asleep();
  if (!(await response.json()).signedIn) return showSignin(true);
  setPresence("connecting");
  connect();
  refresh();
  reportPresence();
}

setInterval(async () => {
  if (app.hidden || document.hidden || presence.dataset.state !== "online" || Date.now() - lastHeard < SILENT_FOR) return;
  if (!(await reach("/api/session"))) asleep();
  else lastHeard = Date.now();
}, 5000);

const WAKE_STATES = { listening: "Listening for OpenBro", heard: "Talk now", sending: "Sending", off: "Wake word off", starting: "Starting" };

function wakeState(state) {
  listenButton.dataset.state = state;
  listenButton.setAttribute("aria-pressed", String(state !== "off"));
  listenText.textContent = WAKE_STATES[state] ?? state;
}

async function startWake() {
  wakeState("starting");
  try {
    listener = await import("/listen.js").then(({ startListening }) =>
      startListening({
        onState: wakeState,
        onTurn: (result) => {
          listener?.pause();
          clearTimeout(resumeTimer);
          resumeTimer = setTimeout(resumeWake, 45_000);
          sendVoice(result);
        },
      }),
    );
    localStorage.setItem(WAKE_KEY, "on");
  } catch (error) {
    listener = null;
    wakeState("off");
    showHint(error?.name === "NotAllowedError" ? "The mic is blocked. Allow it for OpenBro" : error?.message || "The wake word didn't start");
  }
}

function stopWake() {
  clearTimeout(resumeTimer);
  listener?.stop();
  listener = null;
  localStorage.setItem(WAKE_KEY, "off");
  wakeState("off");
}

function resumeWake() {
  clearTimeout(resumeTimer);
  if (listener && !hold) listener.resume();
}

function reportPresence() {
  clearInterval(presenceTimer);
  if (app.hidden) return;
  const visible = !document.hidden;
  fetch("/api/presence", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ visible }), keepalive: true }).catch(() => {});
  if (visible) {
    presenceTimer = setInterval(reportPresence, 20_000);
    clearNotifications();
  }
}

function pushReady() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function installed() {
  return matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
}

async function setUpNotifications() {
  const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (!pushReady()) {
    notifyButton.hidden = !(iphone && !installed());
    return;
  }
  if (Notification.permission === "granted") return turnOnNotifications(false);
  notifyButton.hidden = Notification.permission === "denied";
}

async function turnOnNotifications(asked) {
  if (!pushReady()) return showHint("Add OpenBro to your Home Screen first, then turn on notifications here");
  try {
    if (asked && (await Notification.requestPermission()) !== "granted") {
      notifyButton.hidden = Notification.permission === "denied";
      return showHint("Notifications are blocked. Allow them for OpenBro in Settings");
    }
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      const response = await fetch("/api/push/key");
      if (!response.ok) return asked && showHint("Notifications aren't set up on the Mac yet");
      const { publicKey } = await response.json();
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    }
    const saved = await fetch("/api/push/subscription", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: subscription.toJSON() }) });
    if (!saved.ok) throw new Error(`subscription ${saved.status}`);
    notifyButton.hidden = true;
    if (asked) showHint("Notifications are on");
  } catch (error) {
    console.error("notifications", error);
    if (asked) showHint("Couldn't turn on notifications, try again");
  }
}

function keyBytes(base64url) {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

async function clearNotifications() {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
  for (const notification of (await registration?.getNotifications().catch(() => [])) ?? []) notification.close();
}

async function openAt(id) {
  for (let tries = 0; !stored.has(id) && hasOlder && tries < 20; tries++) await loadOlder(true);
  const element = elements.get(`m${id}`);
  if (!element?.isConnected) return;
  element.scrollIntoView({ block: "center" });
  element.classList.remove("flash");
  void element.offsetWidth;
  element.classList.add("flash");
}

function showSignin(hasPasskeys = true) {
  events?.close();
  app.hidden = true;
  signin.hidden = false;
  passkeyButton.hidden = !hasPasskeys;
  if (!hasPasskeys) codeInput.focus();
}

function connect() {
  events?.close();
  lastHeard = Date.now();
  events = new EventSource("/api/events");
  events.addEventListener("open", () => {
    lastHeard = Date.now();
    setPresence("online");
    refresh();
  });
  events.addEventListener("ping", () => (lastHeard = Date.now()));
  events.addEventListener("message", (event) => {
    lastHeard = Date.now();
    remember(JSON.parse(event.data));
    render();
  });
  events.addEventListener("error", async () => {
    const response = await reach("/api/session");
    if (!response) return asleep();
    if (!(await response.json()).signedIn) return showSignin(true);
    if (events?.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  });
}

function setPresence(state) {
  clearTimeout(offlineTimer);
  presence.dataset.state = state;
  presenceText.textContent = state === "online" ? "on your Mac" : state === "asleep" ? "Laptop is asleep" : "Connecting";
}

async function refresh() {
  const response = await fetch(`/api/messages?limit=${PAGE}`).catch(() => null);
  if (response?.status === 401) return showSignin();
  if (!response?.ok) return;
  const { messages } = await response.json();
  for (const message of messages) remember(message);
  render();
}

async function loadOlder(force = false) {
  if (!hasOlder || (loadingOlder && !force) || stored.size === 0) return;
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
  const local = { clientId: crypto.randomUUID(), author: "me", kind: "text", body: text, status: "sending", createdAt: Date.now() };
  pending.set(local.clientId, local);
  render({ stick: true });
  await post(local);
}

async function post(local) {
  local.status = "sending";
  render();
  if (ATTACHMENT_KINDS.has(local.kind) && local.upload) {
    const result = await uploadFile(local);
    if (result?.status === 401) return showSignin();
    if (result && (result.status === 200 || result.status === 201)) remember(JSON.parse(result.body).message);
    else {
      if (result?.status === 413) showHint(`${local.upload.file.name} is too big, the limit is 150 MB`);
      if (pending.has(local.clientId)) local.status = "unsent";
    }
    render();
    return;
  }
  if (local.kind === "text" || !local.kind) {
    const response = await reach("/api/messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: local.clientId, text: local.body }) });
    if (!response) {
      pending.delete(local.clientId);
      if (!input.value.trim()) {
        input.value = local.body;
        resizeInput();
      }
      render();
      showHint("Your laptop is asleep. Your message is back in the box.");
      return asleep();
    }
    if (response.status === 401) return showSignin(true);
    if (response.ok) remember((await response.json()).message);
    else local.status = "unsent";
    render();
    return;
  }
  try {
    const response = await fetch("/api/voice", { method: "POST", body: voiceForm(local) });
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
  form.append("source", laptop ? "laptop" : "phone");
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
  if (event.button > 0) return;
  if (hold?.locked) {
    event.preventDefault();
    return finishLocked();
  }
  if (hold) return;
  event.preventDefault();
  stopSpeaking();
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
      if (hold !== mine || (mine.released && !mine.locked)) {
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
  if (held < HOLD_MS && laptop) {
    mine.locked = true;
    composer.classList.add("locked");
    recCancel.replaceChildren(icon("close"), "Esc to cancel, click the mic to send");
    return;
  }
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

function finishLocked() {
  const mine = hold;
  if (!mine?.recorder) {
    cancelHold();
    return showHint("The mic didn't start in time, click again");
  }
  const result = mine.recorder.stop();
  resetHold();
  if (result.seconds < MIN_SECONDS) return showHint("Too short. Click the mic, talk, then click it again");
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
  composer.classList.remove("holding", "locked");
  recCancel.replaceChildren(icon("left"), "Slide left to cancel");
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
  if (laptop) speakBack.add(local.clientId);
  render({ stick: true });
  await post(local);
}

function stopSpeaking() {
  if (playing && !player.paused) setPlaying(null);
}

function speakReplies() {
  for (const message of stored.values()) {
    if (message.author !== "bro" || message.kind !== "voice" || !message.file || played.has(message.id)) continue;
    const asked = stored.get(message.replyTo);
    if (!asked?.clientId || !speakBack.has(asked.clientId)) continue;
    played.add(message.id);
    speakBack.delete(asked.clientId);
    const box = [...list.querySelectorAll(".player")].find((element) => element.dataset.url === message.file.url);
    if (box && !hold) togglePlay(box, message.file);
  }
}

function guessKind(file) {
  if (file.type.startsWith("image/") || /\.hei[cf]$/i.test(file.name)) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type === "application/pdf") return "pdf";
  return "file";
}

function stage(files) {
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) {
      showHint(`${file.name} is over 150 MB`);
      continue;
    }
    const kind = guessKind(file);
    staged.push({ file, kind, url: kind === "image" || kind === "video" ? URL.createObjectURL(file) : null });
  }
  renderTray();
  resizeInput();
  input.focus();
}

function renderTray() {
  tray.hidden = staged.length === 0;
  tray.replaceChildren(
    ...staged.map((entry, index) => {
      const li = document.createElement("li");
      li.className = "staged";
      if (entry.kind === "image") {
        const img = new Image();
        img.src = entry.url;
        img.alt = "";
        img.onerror = () => img.replaceWith(icon("file"));
        li.append(img);
      } else {
        li.append(icon(entry.kind === "video" ? "playbig" : entry.kind === "pdf" ? "pdf" : "file"));
      }
      const name = document.createElement("span");
      name.className = "staged-name";
      name.textContent = entry.file.name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.setAttribute("aria-label", `Remove ${entry.file.name}`);
      remove.append(icon("close"));
      remove.addEventListener("click", () => {
        staged.splice(index, 1);
        renderTray();
        resizeInput();
      });
      li.append(name, remove);
      return li;
    }),
  );
}

function sendStaged(caption) {
  const entries = staged;
  staged = [];
  renderTray();
  entries.forEach((entry, index) => {
    const local = {
      clientId: crypto.randomUUID(),
      author: "me",
      kind: entry.kind,
      body: index === 0 ? caption : "",
      status: "sending",
      createdAt: Date.now() + index,
      upload: { file: entry.file, progress: 0 },
      file: { kind: entry.kind, name: entry.file.name, size: entry.file.size, url: entry.url, previewUrl: entry.kind === "image" ? entry.url : null },
    };
    pending.set(local.clientId, local);
    render({ stick: true });
    post(local);
  });
}

function uploadFile(local) {
  return new Promise((resolve) => {
    const form = new FormData();
    form.append("clientId", local.clientId);
    form.append("caption", local.body);
    form.append("file", local.upload.file, local.upload.file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/files");
    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable) return;
      local.upload.progress = event.loaded / event.total;
      const bar = elements.get(`c${local.clientId}`)?.querySelector(".progress span");
      if (bar) bar.style.width = `${Math.round(local.upload.progress * 100)}%`;
    });
    xhr.addEventListener("load", () => resolve({ status: xhr.status, body: xhr.responseText }));
    xhr.addEventListener("error", () => resolve(null));
    xhr.addEventListener("abort", () => resolve(null));
    xhr.send(form);
  });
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
    const signature = `${item.status}|${item.draft?.status ?? ""}|${item.updatedAt ?? ""}|${gap}|${item.body ?? ""}|${item.file?.url ?? ""}|${quoted ? `${quoted.id}:${quoted.body.length}` : ""}`;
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
  if (speakBack.size) speakReplies();
  const recent = [...stored.values()].sort((a, b) => a.id - b.id).slice(-PAGE);
  try {
    localStorage.setItem(RECENT, JSON.stringify(recent));
  } catch {}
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
  const attached = ATTACHMENT_KINDS.has(item.kind) && item.file;
  if (attached) {
    bubble.classList.add("attachment", `kind-${item.kind}`);
    bubble.append(attachmentElement(item));
  }
  const body = document.createElement("p");
  body.className = "body";
  if (voice) {
    bubble.append(voicePlayer(item));
    body.classList.add("transcript");
    if (item.body) body.append(...linkify(item.body));
    else if (item.status === "done") body.append(Object.assign(document.createElement("span"), { className: "nothing", textContent: "Nothing heard" }));
    else if (item.status !== "failed" && item.status !== "unsent") body.append(Object.assign(document.createElement("span"), { className: "listening", textContent: "Listening" }));
  } else if (attached) {
    if (item.body) body.append(...linkify(item.body));
    else body.classList.add("empty-caption");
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
  if (item.draft) bubble.append(draftCard(item.draft));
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

function attachmentElement(item) {
  const file = item.file;
  const wrap = document.createElement("div");
  wrap.className = "attached";
  if (item.kind === "image" || item.kind === "video" || (item.kind === "pdf" && file.previewUrl)) {
    const media = document.createElement("button");
    media.type = "button";
    media.className = "media";
    const img = new Image();
    img.alt = file.name || (item.kind === "video" ? "Video" : "Photo");
    img.decoding = "async";
    if (file.width && file.height) {
      img.width = file.width;
      img.height = file.height;
    }
    if (item.kind === "video" && !file.previewUrl && file.url) {
      const still = document.createElement("video");
      still.src = file.url;
      still.muted = true;
      still.playsInline = true;
      still.preload = "metadata";
      media.append(still);
    } else if (file.previewUrl) {
      img.src = file.previewUrl;
      img.onerror = () => img.replaceWith(icon(item.kind === "pdf" ? "pdf" : "file"));
      media.append(img);
    }
    if (item.kind === "video") {
      const play = document.createElement("span");
      play.className = "media-play";
      play.append(icon("playbig"));
      media.append(play);
      if (file.duration) media.append(Object.assign(document.createElement("span"), { className: "media-length", textContent: duration(file.duration) }));
    }
    media.addEventListener("click", () => {
      if (item.local) return;
      if (item.kind === "image") openViewer(file.previewUrl ?? file.url, file.url);
      else if (item.kind === "video") playVideo(media, file);
      else window.open(file.url, "_blank", "noopener");
    });
    wrap.append(media);
  }
  if (item.kind !== "image" && item.kind !== "video") wrap.append(fileRow(item));
  if (item.upload && item.status === "sending") {
    const progress = document.createElement("div");
    progress.className = "progress";
    const bar = document.createElement("span");
    bar.style.width = `${Math.round(item.upload.progress * 100)}%`;
    progress.append(bar);
    wrap.append(progress);
  }
  return wrap;
}

function fileRow(item) {
  const file = item.file;
  const row = document.createElement(item.local ? "div" : "a");
  row.className = "file-row";
  if (!item.local) {
    row.href = file.url;
    row.target = "_blank";
    row.rel = "noopener";
  }
  const kindIcon = item.kind === "pdf" ? "pdf" : item.kind === "plain" ? "textfile" : item.kind === "document" ? "doc" : "file";
  const name = document.createElement("span");
  name.className = "file-name";
  name.textContent = file.name || "File";
  const info = document.createElement("span");
  info.className = "file-info";
  info.textContent = [item.kind === "pdf" ? "PDF" : (file.name?.split(".").pop() ?? "").toUpperCase(), bytes(file.size)].filter(Boolean).join(" · ");
  const text = document.createElement("span");
  text.className = "file-text";
  text.append(name, info);
  row.append(icon(kindIcon), text);
  if (!item.local) row.append(icon("open"));
  return row;
}

function playVideo(media, file) {
  const video = document.createElement("video");
  video.src = file.url;
  video.controls = true;
  video.autoplay = true;
  video.playsInline = true;
  if (file.width && file.height) {
    video.width = file.width;
    video.height = file.height;
  }
  media.replaceWith(video);
  if (playing) setPlaying(null);
}

function openViewer(src, original) {
  viewerImage.src = src;
  viewerOriginal.href = original;
  viewer.hidden = false;
  viewerClose.focus();
}

function closeViewer() {
  viewer.hidden = true;
  viewerImage.removeAttribute("src");
}

function bytes(size) {
  if (!size && size !== 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 / 1024).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function draftCard(draft) {
  const card = document.createElement("div");
  card.className = `draft draft-${draft.status}`;
  const to = document.createElement("span");
  to.className = "draft-to";
  to.textContent = `WhatsApp to ${draft.to}`;
  const text = document.createElement("p");
  text.className = "draft-text";
  text.textContent = draft.text;
  card.append(to, text);
  if (draft.status === "pending") {
    const actions = document.createElement("div");
    actions.className = "draft-actions";
    const send = Object.assign(document.createElement("button"), { type: "button", className: "draft-send", textContent: "Haan bhej" });
    const cancel = Object.assign(document.createElement("button"), { type: "button", className: "draft-cancel", textContent: "Cancel" });
    send.addEventListener("click", () => draftAction(draft.id, "send", send, cancel));
    cancel.addEventListener("click", () => draftAction(draft.id, "cancel", send, cancel));
    actions.append(send, cancel);
    card.append(actions);
  } else {
    const state = document.createElement("span");
    state.className = "draft-state";
    state.textContent = { sending: "Sending", sent: `Sent ${draft.sentAt ? clock(draft.sentAt) : ""}`.trim(), cancelled: "Cancelled", failed: `Didn't send: ${draft.error ?? "unknown error"}` }[draft.status] ?? draft.status;
    card.append(state);
  }
  return card;
}

async function draftAction(id, action, ...buttons) {
  for (const button of buttons) button.disabled = true;
  const response = await fetch(`/api/drafts/${id}/${action}`, { method: "POST" }).catch(() => null);
  if (response?.status === 401) return showSignin(true);
  if (!response || (!response.ok && response.status !== 502)) {
    for (const button of buttons) button.disabled = false;
    showHint(action === "send" ? "Couldn't send it, try again" : "Couldn't cancel it");
  }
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
  else if (ATTACHMENT_KINDS.has(quoted.kind)) {
    const label = { image: "Photo", video: "Video", pdf: quoted.file?.name ?? "PDF" }[quoted.kind] ?? quoted.file?.name ?? "File";
    what.append(icon(quoted.kind === "video" ? "playbig" : quoted.kind === "pdf" ? "pdf" : quoted.kind === "image" ? "file" : "file"), `${label}${quoted.body ? `  ${quoted.body}` : ""}`);
  }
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
  const empty = input.value.trim().length === 0 && staged.length === 0;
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

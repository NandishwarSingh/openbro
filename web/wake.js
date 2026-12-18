import { openRecorder } from "/recorder.js";

const TIPS = [
  ...Array(10).fill("Say it normally, sitting at the laptop."),
  ...Array(5).fill("Say it quickly, like you're in a hurry."),
  ...Array(5).fill("Say it slowly."),
  ...Array(5).fill("Say it from across the room, about 2 metres away."),
  ...Array(5).fill("Say it softly, almost under your breath."),
];
const PHRASE_SECONDS = 2.5;
const ROOM_CHUNK = 60;
const ROOM_MINUTES = 10;
const TEST_CLIPS = 20;
const ROOMTEST_MINUTES = 120;
const $ = (id) => document.getElementById(id);
const phraseButton = $("phrase");
const roomButton = $("room");
const error = $("wake-error");
let counts = { phrase: 0, roomSeconds: 0, test: 0, roomtestSeconds: 0 };
let busy = false;
let roomRun = null;

refresh();
const testButton = $("test");
const roomtestButton = $("roomtest");
phraseButton.addEventListener("click", () => recordPhrase("phrase", phraseButton));
testButton.addEventListener("click", () => recordPhrase("test", testButton));
roomButton.addEventListener("click", () => (roomRun ? stopRoom() : startRoom("room", roomButton, ROOM_MINUTES, "Start 10 minutes")));
roomtestButton.addEventListener("click", () => (roomRun ? stopRoom() : startRoom("roomtest", roomtestButton, ROOMTEST_MINUTES, "Start 2 hours of room sound")));

async function refresh() {
  const response = await fetch("/api/wake/samples").catch(() => null);
  if (response?.status === 401) return (location.href = "/");
  if (response?.ok) counts = await response.json();
  paint();
}

function paint() {
  const next = Math.min(counts.phrase, TIPS.length - 1);
  $("phrase-tip").textContent = counts.phrase >= TIPS.length ? "All 30 done. More takes still help." : TIPS[next];
  $("phrase-count").textContent = `${counts.phrase} of ${TIPS.length} recorded`;
  $("room-count").textContent = `${Math.floor(counts.roomSeconds / 60)} of ${ROOM_MINUTES} minutes recorded`;
  $("test-count").textContent = `${counts.test ?? 0} of ${TEST_CLIPS} test clips recorded`;
  $("roomtest-count").textContent = `${Math.floor((counts.roomtestSeconds ?? 0) / 60)} of ${ROOMTEST_MINUTES} minutes recorded`;
  phraseButton.disabled = busy;
  testButton.disabled = busy;
  roomButton.disabled = busy && !(roomRun?.kind === "room");
  roomtestButton.disabled = busy && !(roomRun?.kind === "roomtest");
}

async function upload(kind, result) {
  const form = new FormData();
  form.append("kind", kind);
  form.append("audio", result.wav, `${kind}.wav`);
  const response = await fetch("/api/wake/samples", { method: "POST", body: form });
  if (!response.ok) throw new Error(await response.text());
  counts = await response.json();
}

async function recordPhrase(kind, button) {
  if (busy) return;
  busy = true;
  error.textContent = "";
  button.textContent = "Starting the mic";
  paint();
  try {
    const recorder = await openRecorder();
    button.textContent = "Say it now";
    await new Promise((resolve) => setTimeout(resolve, PHRASE_SECONDS * 1000));
    await upload(kind, recorder.stop());
  } catch (e) {
    error.textContent = e.message || "The mic didn't start";
  }
  busy = false;
  button.textContent = kind === "phrase" ? "Record" : "Record a test clip";
  paint();
}

async function startRoom(kind, button, minutes, label) {
  busy = true;
  error.textContent = "";
  roomRun = { stop: false, kind };
  button.textContent = "Stop";
  paint();
  const run = roomRun;
  try {
    const done = () => (kind === "room" ? counts.roomSeconds : counts.roomtestSeconds ?? 0) >= minutes * 60;
    while (!run.stop && !done()) {
      const recorder = await openRecorder();
      run.recorder = recorder;
      await new Promise((resolve) => {
        run.wake = resolve;
        setTimeout(resolve, ROOM_CHUNK * 1000);
      });
      const result = recorder.stop();
      if (result.seconds >= 5) await upload(kind, result);
      paint();
    }
  } catch (e) {
    error.textContent = e.message || "The mic didn't start";
  }
  roomRun = null;
  busy = false;
  button.textContent = (kind === "room" ? counts.roomSeconds : counts.roomtestSeconds ?? 0) >= minutes * 60 ? "Done" : label;
  paint();
}

function stopRoom() {
  if (!roomRun) return;
  roomRun.stop = true;
  roomRun.wake?.();
}

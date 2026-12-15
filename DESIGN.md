# OpenBro: design

A voice assistant in my headphones that talks with me in Hinglish and does things on my iPhone and my Mac.
Goal: personal tool first, maybe a product later.
Constraints: ElevenLabs subscription and its credits for voice; Claude Code (my subscription) for the brain; solo; usable as soon as possible, then add things one by one. Written 2026-12-15.

## 1. Frame

- Hardware: iPhone, MacBook (M5 Air), boAt Rockerz 371 Bluetooth headphones paired to the iPhone.
- OpenBro lives on the phone. The phone is the ears and mouth; laptop jobs go to the Mac over Tailscale.
- Wake: long press on the headphone button opens Siri on iPhone, then "OpenBro" runs the shortcut. No always-on listening: on non-Apple Bluetooth headphones an open mic drops audio to call quality, and it drains battery.
- It has to feel like a conversation. Latency is the riskiest assumption.

What I'd ask it every day:

| Task | Runs on | How (first idea) | Risk |
|---|---|---|---|
| Make calls (dial only, I talk) | iPhone | Shortcut "Call" action, contact picked by the brain | low |
| Notes | iPhone | Shortcut "Create Note" (Apple Notes, syncs to Mac) | low |
| Find files | Mac | Spotlight (mdfind), then open or read it | low |
| Check mails | Mac | Gmail API, read-only | medium: OAuth setup, which accounts |
| Read WhatsApp | Mac | Read WhatsApp desktop's local database, read-only | medium: no official API; unofficial clients risk a ban |
| Send WhatsApp | Mac (or iPhone via WhatsApp's Siri support) | Type into the real WhatsApp desktop app | medium: UI automation breaks when the app changes |
| Read and send Instagram DMs | Mac | Creator account + Meta's messaging API, or instagram.com in Chrome | high: no API for personal accounts; unofficial libraries get accounts locked |
| Attendance, deadlines | Mac | Log into VTOP once a day, read the pages | high: login captcha, university rules |
| Timetable | Mac | Read schedule.json from my timetable app | none |
| Whisper mode | iPhone + Mac | See section 2 | high: the Bluetooth mic may lose whispers |

Rings:
1. Core: talking loop, dial calls, notes, find files, read mail, read WhatsApp.
2. Campus: attendance and deadlines from VTOP, timetable from schedule.json.
3. Messages as me: send WhatsApp and Instagram DMs, always after my yes.

Out for good: AI answering my calls or talking on calls for me. iOS can't touch call audio, so it would need call forwarding to a paid virtual number.

## 2. Whisper mode

Requirement: catch very light whispers (class, library, hostel at night) and reply quietly.

What could make it hard, all still to be measured:
- Whispers have no voiced pitch and most of their information sits above ~2 kHz. A Bluetooth headset mic in call mode samples at 8 kHz (narrowband, nothing above 4 kHz) or 16 kHz (wideband, if the headset supports it). Narrowband may throw most of a whisper away before any model hears it.
- Headset noise suppression can treat a whisper as noise and cut it.
- End-of-speech detectors are tuned for voiced speech and may cut whispers off early.
- The Shortcut's "Dictate Text" is Apple's recognizer with no control over gain or model. "Record Audio" gives raw audio we can process, but it only stops on a tap or after a fixed time, which breaks the hands-free loop.
- Starting it is a whisper problem too: Siri itself has to catch a whispered "OpenBro".

Ways around it:
- A native app could likely take the headphone's play/pause press directly (as the Now Playing app), so starting needs no words. Needs a test; it would take over the music play button.
- Shortcut middle ground: whisper mode records a fixed ~5 s window with "Record Audio" and the Mac cleans and transcribes it. Fine for short commands, clunky for anything longer.
- Tricks to try, each kept only if it measurably helps: gain and normalisation, a speech enhancement model, whisper detection (no pitch) to switch mode on its own, several recognisers (Apple dictation, ElevenLabs Scribe, Whisper large-v3 locally), replies in an ElevenLabs whisper voice at low volume.

## 3. Route: Siri Shortcut + Mac

| | Works in pocket, screen off | Headphone button | Native calls, notes | Real conversation | Cost |
|---|---|---|---|---|---|
| PWA | no | no | weak | yes | free |
| Siri Shortcut | yes | yes | yes | one turn at a time, looped | free |
| Native app (Xcode) | yes | via Siri | mostly | yes | free with weekly reinstall, or $99/yr |

Making the Shortcut feel like a conversation:
1. One press starts a loop: it answers, the mic reopens, until "bas" or silence.
2. Two brains: a fast model kept warm for talking, the slower agent only for real tasks. Never cold-start the agent per turn.
3. Stock replies ("haan bhai", "ek sec", "ho gaya") pre-recorded in the ElevenLabs voice and played from the phone with no network.
4. One or two sentence replies.
5. The Mac returns the spoken audio file in the same response, one round trip per turn.
6. Long jobs report back when done.

Latency guesses, not measured yet:

| Step | Guess |
|---|---|
| Press to listening (once per chat) | 1.5-2 s |
| End of speech detected | ~1 s |
| Fast brain + voice made | 1-2 s |
| Normal turn | ~2-3 s |
| Mac task | 5-20 s, covered by a stock reply |

Fallback if the Shortcut feels too stiff: an ElevenLabs voice agent I phone ("Hey Siri, call OpenBro"). Real interruptions and overlap, but per-minute cost and a phone number, which is fiddly from India.

## 4. Tests

| Assumption | Test | Pass if (set before running it) | Result |
|---|---|---|---|
| A whisper through the boAt mic still carries enough to understand | Spectrum of the recordings: where does the sound cut off? | Tells us 8 kHz, 16 kHz or the phone's own mic. No pass line, it explains the rest | |
| Apple's recognizer (the Shortcut's "Dictate Text") understands my whispers | Live run: 20 phrases at whisper and at very light whisper, results logged by a Shortcut | Command right: whisper >= 17/20, very light >= 14/20; cut off early <= 2/20 | |
| Some recognizer on the Mac understands them from raw recordings | 80 clips (20 phrases x normal, soft, whisper, very light) through Apple Speech on the Mac, Whisper large-v3-turbo, ElevenLabs Scribe; raw and boosted | normal >= 19/20, whisper >= 17/20, very light >= 14/20 | |
| Siri catches a whispered "OpenBro" | 10 tries each at whisper and very light whisper via the headphone long press | >= 8/10 | |
| A normal turn feels like a conversation | Timing log on every turn | Normal turn under ~3 s | |

Early informal check, 2026-12-15: I whispered "OpenBro" through the headphone mic with music playing, and the recording is clearly audible by ear. Still open: whether a recognizer catches it.

"Command right" means the transcript is good enough to do the right thing: right action and right target (contact, file, subject). Hinglish spelling doesn't matter. Word error rate gets recorded too, but the command score decides.

What the result decides:
- Apple live passes at whisper: plain Shortcut, no app.
- Apple fails but a Mac recognizer passes on raw clips: Shortcut with a fixed ~5 s window in whisper mode; native app if that feels too stiff.
- Nothing passes at whisper: the mic is the limit. Whisper mode becomes soft voice mode, or needs a different mic.
- The normal-voice scores also pick the recognizer for the main loop.

## 5. Technical plan (draft)

    iPhone Shortcut "OpenBro" (started by headphone long press -> Siri)
      loop: Dictate Text (Record Audio in whisper mode)
            -> POST /turn to the Mac over Tailscale, with a token
            <- reply audio + optional phone action (call X, note Y)
            -> play reply; run the phone action natively
      until "bas" or silence
    Mac: openbro service, reachable only on the Tailscale address
      talker  one warm session on a fast model, short Hinglish replies, picks actions
      doer    Claude Agent SDK for Mac jobs: files, mail, WhatsApp, VTOP
      voice   ElevenLabs TTS (Flash), stock phrases cached as files
      log     timing of every step, every message sent

| Part | Does | Built with | Reason |
|---|---|---|---|
| Shortcut | ears, mouth, phone actions | iOS Shortcuts | free, works with the screen locked, native Call and Notes |
| Service | one endpoint per turn | Bun + TypeScript | stack I already use |
| Talker | fast replies, decides what to do | fast Claude model, one long-lived session | a fresh agent start every turn costs seconds |
| Doer | Mac tasks | Claude Agent SDK with an allowlist of tools | already reads files and runs commands |
| Voice | speech out | ElevenLabs Flash | subscription already paid; Hinglish voices |

Security: never exposed to the internet, Tailscale only, plus a bearer token in the Shortcut. The service enforces ask-before-sending: a drafted message waits for a separate "haan bhej" turn before it goes out. Logs stay on the Mac.
Cost: Rs 0 beyond the ElevenLabs credits and the Claude subscription.

Risks to check first:
- Turn latency.
- Whisper recognition.
- Tailscale on campus Wi-Fi: if a direct link fails it relays, which adds delay.
- Claude usage limits with many small turns a day.

Build order, each step usable on its own:
1. Skeleton + test rig: service, Shortcut loop, timing log, clip upload for the whisper test. Run both tests.
2. Dial calls, notes, find files.
3. Read mail, read WhatsApp.
4. Timetable, attendance and deadlines.
5. Send WhatsApp and Instagram DMs after "haan bhej".
6. Whisper mode tuned from the test results.

Out of scope for v1: AI on calls, native app, always-on listening, morning briefing.

## Decisions

- 2026-12-15: name is OpenBro.
- 2026-12-15: personal tool first, so it can have full access to my own machines.
- 2026-12-15: voice on ElevenLabs, brain on Claude.
- 2026-12-15: Siri Shortcut over a PWA. A PWA freezes when the screen locks and the headphone button can't open it. Native app kept for later if needed.
- 2026-12-15: Mac-centered. I mostly use it with the Mac open on my desk. When the Mac is asleep the Shortcut says so ("laptop so raha hai") and plain Siri still handles calls. Moving the brain to my VPS stays an option if I use it on the move a lot.
- 2026-12-15: anything that goes out to another person needs my spoken yes first. It reads back the message and sends only on "haan bhej".
- 2026-12-15: no AI on calls, in or out. Messages only (WhatsApp, Instagram DMs).
- 2026-12-15: whisper mode is a requirement, down to very light whispers.
- 2026-12-15: measure whispers before choosing Shortcut vs native app.
- 2026-12-15: usable ASAP. Step 1 is a skeleton that doubles as the latency and whisper test rig.
- 2026-12-15: not building on Stanford's OpenJarvis. It's a framework for agents on local models; OpenBro is voice-first, Hinglish and phone-driven.

# OpenBro: plan

An assistant on my Mac that I chat with from my phone (text, voice notes, files) and talk to at the laptop with a wake word (see DESIGN.md). Finished for v1 means I use it every day for files, the Mac, notes and reminders, college stuff and WhatsApp.
Written 2026-12-18. Times are focused days. This replaces the headphone plan from 2026-12-15; its issues are closed and prefixed "v1".

Rules for this file:

- It is the source of truth. Every step is also a GitHub issue; after any change here, run the sync and the issues follow. Never change an issue by hand instead of this file.
- A step is done only when its "Done when" holds as written, with the evidence in its status. If it holds only in part, its status says which part.
- Step IDs never change once given. A new step takes the next free number in its phase, wherever it sits in the table; a dropped step stays, marked dropped.

## Decisions

- 2026-12-18: OpenBro moves from my headphones to my Mac. The phone gets a chat like WhatsApp in our own installable web app. I turned down real WhatsApp (no official way on a personal number, and unofficial clients risk a ban) and Telegram.
- 2026-12-18: on the laptop it's the same web app in the Dock, started by a wake word. No native Mac app. I chose the wake word over holding a key, knowing the mic dot stays on and it will sometimes start by mistake.
- 2026-12-18: when the Mac is asleep the app just says so and doesn't send. No mailbox on the VPS, no keeping the Mac awake.
- 2026-12-18: replies match what I sent: a voice note gets a voice note back with its text, a typed message gets text.
- 2026-12-18: it has to see photos, videos, PDFs and other files I send, and send files back.
- 2026-12-18: full access with no permission prompts, except "haan bhej" before any message goes out under my name. Guardrails that don't ask: Face ID login, an activity list, and a hook block list (Keychain passwords, sudo, erasing disks, deleting my home folder).
- 2026-12-18: WhatsApp goes through the WhatsApp Mac app (read what it keeps, send by driving it), not an unofficial client.
- 2026-12-18: notes and reminders go into Apple Notes and Reminders so iCloud buzzes my phone even with the Mac asleep.
- 2026-12-18: kept from the headphone version: Scribe v2 for hearing with whisper.cpp large-v3 as backup, Opus 5.5 at low effort through a warm headless claude, the Siddhu voice on Flash v2.5, the route through my VPS, and the launch agents. Measured there: median 2.94 s from send to reply over 20 phone turns (hearing 0.88, brain 1.35, voice 0.32, network 0.24).
- 2026-12-18: dropped with the headphones: the headphone button, whisper mode, the Siri Shortcut.
- 2026-12-18: the Caddy block on my VPS still capped request bodies at 64 KB from the headphone version, so voice notes and files were checked only against the Mac directly in A2 and A4 and would have failed from the phone (413). Raised to 160 MB and the dial timeout cut to 2 s for A7; a 1 MB upload through the VPS now reaches the app. The phone run in A11 covers uploads through the VPS.
- 2026-12-18: a new device gets Face ID through an 8-digit code from bin/pair (one use, 10 minutes, 5 tries), so the long token never goes into a browser; passkey checks are written in the repo (ES256 only, user verification required) rather than pulled from a library.
- 2026-12-18: the laptop uses the same address as the phone instead of localhost: one history, one service worker, and the passkey syncs through iCloud Keychain. Costs a round trip through the VPS, about 0.1 to 0.2 s. Click to talk on the laptop sends a voice note and plays the reply, so Phase B can stream it later if the 3 s target needs it.
- 2026-12-18: OpenBro can read WhatsApp through the Mac app: it keeps ChatStorage.sqlite in its shared group folder once linked, readable from the background service with no extra permission. Read it only from a copy (with its -wal and -shm) and skip system rows (message types 6, 10, 12, 19).
- 2026-12-18: at my call, WhatsApp sending (F2, F3) moved ahead of Phases C to E. It opens the chat by its phone number with WhatsApp's own link (every one-to-one chat maps to a number through LID.sqlite), presses send, then checks the exact text shows up as mine in that chat. Groups aren't supported yet. Real sending stays off (OPENBRO_WHATSAPP_SEND) until 10 test sends to my own chat pass.
- 2026-12-18: wake word numbers (B2): 10 of 10 held-out clips of my voice and 0 false wakes in 3.48 h (204 min of synthetic speech, 3 min of my room, 1.7 min of my voice) for the small network at 0.95 and above. The negatives are mostly synthetic and the held-out clips came from the same session and mic, so live tests (B3, B5) decide the threshold.
- 2026-12-18: Chrome keeps hearing the mic in a covered or minimized app window for an hour without a single dropped minute, so the laptop app is installed from Chrome (Install page as app) until Safari is checked.
- 2026-12-18: openWakeWord only for the wake word; Porcupine is out (it needs a Picovoice account and key).
- 2026-12-18: the wake phrase is "OpenBro" (I picked it over "Hey OpenBro" and "Hey Bro"). Phase B starts now, alongside my 3 days of use for Phase A's gate, at my call; Phase C waits.
- 2026-12-18: headless claude takes images and PDFs straight in its input (image and document blocks), about 2 s each in a test, so attachments go to the brain that way rather than through a file-reading tool.

## Phases

| Phase | Name | Time | Starts after | Gate |
|---|---|---|---|---|
| A | The chat on phone and laptop | ~7 days + 3 days of use | now | 3 days of real use with at least 10 messages a day, no lost messages, and every reply buzzes the phone with the app closed |
| B | Wake word on the laptop | ~3 days | A | At the desk it wakes on at least 18 of 20 tries, at most 1 false wake in 2 hours of normal room sound, and the median reply starts 3 s or less after I stop talking |
| C | Full access: files and the Mac | ~2.5 days | A | 18 of 20 real requests done right, every action shows in the activity list, and 5 of 5 blocked attempts are stopped |
| D | Notes and reminders | ~1 day | C | 10 reminders buzz the iPhone on time with the Mac asleep, and 10 notes are found again by asking |
| E | College: timetable and VTOP | ~3 days | C | Attendance and deadline answers match VTOP on 3 separate days |
| F | WhatsApp through the Mac app | ~3 days | C | 9 of 10 read questions right, a week with no message sent without "haan bhej", and at least 95% of sends arrive with the exact text |

## Where it stands on 2026-12-18

| Phase | State |
|---|---|
| A | In progress: A1 to A8 done (typed messages, voice notes answered in voice, photos, videos, PDFs and files both ways, push notifications, Face ID sign-in, "laptop is asleep", click to talk on the laptop, live on the VPS); A9 and A10 checks next, then my phone run (A11) |
| B | Not started |
| C | Not started |
| D | Not started |
| E | Not started |
| F | Not started |

## Phase A: The chat on phone and laptop (~7 days + 3 days of use)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| A1 | Chat screen with typed messages, history saved on the Mac | In Chrome at phone size, typed messages get answers in chat bubbles, and 50 messages survive a page reload and a restart of the service | 1 day | done 2026-12-18: in headless Chrome at 390x844, 25 messages typed into the composer got 25 answers from the real brain in 87 s; 50 bubbles before and after a reload, and 50 again after the service was killed and restarted on the same database, with no console errors or failed requests; 39 tests pass. Live through the VPS, signing in sets a Secure, HttpOnly, SameSite=Strict cookie and the event stream comes through Caddy unbuffered. The test also caught the brain naming the wrong "first question" when older messages were cut off, fixed by sending it 40 messages and saying when older ones are hidden | web, mac | |
| A2 | Voice notes: hold the mic to record, let go to send, slide left to cancel | 10 of my saved clips played into Chrome as voice notes are heard by Scribe and answered, the text under each matches what Scribe heard, and a cancelled note never reaches the Mac | 1 day | done 2026-12-18: 10 of my saved clips played into headless Chrome as the mic, each held on the record button, were stored as AAC, heard by Scribe (5 to 20 words each) and answered, and the text under every note matched what Scribe returned exactly, 10 of 10 on two runs; holding, sliding 150 px left and letting go made 0 uploads and left the database at 112 messages, and a quick tap made 0 uploads and showed the hold hint; a stored note plays back through byte ranges with the waveform filling; 44 tests pass. The fake mic only worked with Chrome's audio service in-process (--disable-features=AudioServiceOutOfProcess) | web, mac | |
| A3 | Replies match what I sent, quote my message, and show heard, working and done marks | 10 voice notes and 10 typed messages each get the right kind of reply (voice note with text, or text) quoting the message, and the marks go heard, working, done in that order | 1 day | done 2026-12-18: in headless Chrome with the real brain, Scribe and ElevenLabs, 10 typed messages got text replies and 10 voice notes (my saved clips) got Siddhu voice notes back (MP3, 5 to 10 s, with waveform and text), every reply quoted the message it answered, and every message's marks went heard, working, answered in that order; 47 tests pass. The run caught two bugs, both fixed: a late send response could flip the mark back to "reached your Mac" (updates now always move the timestamp forward), and a voice reply wrote Hindi in English letters, which the voice reads badly (the voice instruction now says so, and 2 rechecked replies had none) | web, mac, voice | |
| A4 | Photos, videos, PDFs and other files both ways | 10 photos (HEIC among them), 5 PDFs and 5 videos sent in the chat get at least 18 of 20 questions about them right, and a file the Mac sends back opens in the chat | 1.5 days | done 2026-12-18: in headless Chrome, 10 test photos (3 of them HEIC), 5 PDFs (one a scanned image) and 5 videos (two with speech, English and Hindi) went through the file picker with a question each, and all 20 answers were right, each 1.2 to 2.4 s after sending; bin/send-file sent a PDF and a photo from the Mac, the PDF showed its first page and opened inline, the photo opened in the viewer, and a wrong token got 401; 54 tests pass, including HTML and unknown files only ever downloading. Fixed on the way: previews enlarged small images to 1568 px, and two video answers guessed how long a slide stayed on screen from how many frames showed it | web, mac | |
| A5 | Push notification for every reply | With the app's page closed, a subscribed browser gets 20 of 20 reply notifications, and tapping one opens the chat at that reply | 0.5 day | done 2026-12-18: headless Chrome subscribed through Google's push service, the chat page was closed (no page of the app left open), and 20 of 20 replies showed a notification from the service worker, each tagged with its own reply and pointing at /?m=<id>; opening that link loaded the chat scrolled to the reply with a flash, and cleared the notifications. Encryption matches the RFC 8291 example byte for byte, subscriptions are only taken for Apple, Google, Mozilla and Microsoft push hosts, and no push goes out while the app is open in front of me; 62 tests pass. A literal tap on a notification is left for the phone check in A11, since Chrome's tooling can't click one | web, mac | |
| A6 | Face ID login with a passkey instead of the pasted token | Without a passkey session every page API and the WebSocket answer 401; signing in with a passkey works (tested with a virtual authenticator) and the session survives a restart | 1 day | done 2026-12-18: in headless Chrome with a virtual authenticator, a code from bin/pair set up a resident passkey, signing out and back in with it worked (counter 1 to 2), and after the service was killed and started again the page was still signed in; without a session every page API, the event stream, file routes and the talk socket answer 401, and signing in with the old token now gets 405; 69 tests pass, including a software authenticator whose forged sign-ins (other site, other relying party, no Face ID, wrong ceremony, wrong key, unknown passkey, made-up or replayed challenge, counter going back) are each refused for that reason. Live: the old token sessions were signed out and the site asks for Face ID setup | web, mac | |
| A7 | "Laptop is asleep" when the Mac doesn't answer | With the service unreachable, the app shows "laptop is asleep" within 3 s and the message stays in the box unsent | 0.25 day | done 2026-12-18: in headless Chrome signed in with a passkey, stopping the service showed "Laptop is asleep" at once, reopening the app with it down showed it in 0.23 s from the cached app (with the last 50 messages), and with a stand-in server that takes the connection and never answers, like a sleeping Mac, it showed in 2.66 s; a message sent while asleep stayed in the box with a note, and went through once the service was back (online again in 4.5 s). If the app is already open when the Mac goes to sleep, the missing heartbeat catches it within about 20 s. Caddy now gives up on the Mac after 2 s and drops idle connections after 5 s | web, setup | |
| A8 | The same app on the laptop: in the Dock, click to talk, spoken reply | Opened as an installed app on the Mac, a click-to-talk turn plays the reply out loud and shows up in the same history the phone sees | 0.5 day | done 2026-12-18: in a Chrome app window (display-mode standalone; Chrome lists the app as installable with no errors) signed in with its own passkey, one click started recording, a second click sent my saved clip, and the Siddhu reply came back as a voice note and started playing by itself; a second, separate phone-sized session signed in with another passkey showed the same turn, transcript and reply, without playing it. The run caught the brain writing a note to itself ("Repeated question; respond warmly...") at the start of a spoken reply, fixed by having it answer inside reply tags and keeping only those. Adding it to the Dock in Safari and hearing it out loud is on the A11 list | web, mac | |
| A9 | Check: does the Dock app keep hearing the mic behind other windows | An hour-long run logs the mic level every minute with the window behind others and minimized, and the answer for Safari and Chrome is written under Decisions | 0.25 day | partial 2026-12-18: Chrome holds. A Chrome app window with a steady test tone as the mic, sampled every minute through Chrome's debugging protocol, got 3,005 to 3,143 audio frames a minute visible (2 min), 2,996 to 3,001 covered by another window (30 min) and 3,000 to 3,001 minimized (30 min), with the audio context running and the track live throughout. Safari still needs me: open localhost:7720 in Safari, press Start, minimize it for an hour. A first run was thrown out because my harness logged badly | test | |
| A10 | Check: can OpenBro read the WhatsApp Mac app's messages | A read-only copy of its store gives the last 5 messages of 3 chats with the same times the app shows, and the answer is written under Decisions | 0.25 day | partial 2026-12-18: after WhatsApp was linked on the Mac, a read-only copy of ChatStorage.sqlite (with its WAL, the original never opened) gave 377 chats and 8,377 messages, the last 5 real messages of the 3 most recent chats with their times (chat 3 had only one synced so far), and a launchd job like the service read it too with no extra permission. Waiting on me to confirm the times match what the app shows | test | |
| A11 | Try everything on my iPhone and laptop | Every item on this issue's checklist works on my iPhone and Mac: install, Face ID, text, voice notes, files, push with the app closed, "laptop is asleep", laptop click-to-talk | 1 hour | todo | test | owner |
| A12 | Use it for 3 days | 3 days with at least 10 messages a day, no lost messages, every reply pushed, and what broke listed in a comment on this issue | 3 days of use | todo | test | owner |

Exit: 3 days of real use with at least 10 messages a day, no lost messages, and every reply buzzes the phone with the app closed.

## Phase B: Wake word on the laptop (~3 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| B1 | Record the wake phrase and room sound | 30 clips of the wake phrase in my voice and 10 minutes of normal room sound saved from the app | 0.25 hour | done 2026-12-18: 30 clips of "OpenBro" in my voice (2.5 s each, recorded on the laptop through the new /wake page, five ways: normal, fast, slow, across the room, soft) and 609 s of room sound are in data/wake on the Mac; the local Whisper heard "Open Bro" in the clips it was given | test | owner |
| B2 | Train openWakeWord on my phrase and score it | A model trained on my clips is scored on held-out clips of my voice and on about 2 hours of sound without the phrase (my room recording, my old voice clips and other speech), and the numbers are written under Decisions | 1 day | done 2026-12-18: wake/train.py trains a small network on openWakeWord's speech features from 20 of my 30 clips (mixed with my room noise) plus "OpenBro" in 7 macOS voices, against my room sound, my old voice clips, near-misses like "hope bro" and 1.4 h of other speech, with two rounds of hard negatives. On the 10 held-out clips and 3.48 h without the phrase it woke 10 of 10 with 0 false wakes at thresholds 0.95 to 0.999 (a plain logistic model had 1 false wake). The first try, with 13 minutes of training speech, had 4.3 false wakes an hour | mac | |
| B3 | Wake word in the Dock app: listen, chime, record until I stop, 30 s cap | Replayed into the app, at least 18 of 20 held-out wake clips start a turn, at most 1 false wake in 2 hours of recorded room sound, and each turn ends within 1.5 s of the speech ending | 1.5 days | partial 2026-12-18: the laptop app has a "Listen for OpenBro" switch that runs the wake word in the page (onnxruntime-web, the two openWakeWord models and my model; about 26 ms of work per second of audio), chimes, records until 0.9 s of quiet or 30 s and sends it like click to talk. Replayed into it in Chrome, a 259 s recording of my room with my 10 held-out clips each followed by "kal ka timetable batao" started 10 of 10 turns with no false wake between them, Scribe heard the command each time, and every turn ended 0.68 to 0.92 s after the speech. The first replay dropped one turn because the wake word itself raised the room level estimate, fixed. Still to do: 20 fresh test clips and 2 hours of room sound from the new Test set section on /wake | web, mac | |
| B4 | Laptop turns start replying within 3 s | The timing log shows a median of 3 s or less from end of speech to the reply starting over 20 laptop turns | 0.5 day | todo | mac, voice | |
| B5 | Try the wake word at my desk | 20 live tries and 2 hours of normal use at my desk, with the counts in a comment on this issue | 2 hours | todo | test | owner |

Exit: at the desk it wakes on at least 18 of 20 tries, at most 1 false wake in 2 hours of normal room sound, and the median reply starts 3 s or less after I stop talking.

## Phase C: Full access: files and the Mac (~2.5 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| C1 | Claude Code tools with no prompts, the block list hook and the activity list | 5 of 5 blocked attempts are stopped by the hook through the real claude, every tool call shows in the app's activity list, and turns that use no tools stay within 0.3 s of the old median | 1 day | todo | mac, web | |
| C2 | Files: find, open, read, send to my phone | 8 of 10 real files from my list are found, opened and sent to the chat | 0.5 day | todo | mac | |
| C3 | Control the Mac: apps, links, volume, brightness, lock, battery, screenshots, terminal | 10 of 10 test requests do the right thing on the Mac, and "look at my screen" describes what's open | 0.5 day | todo | mac | |
| C4 | Use it for real Mac jobs | 20 real requests from my phone and laptop, with what worked and what didn't in a comment on this issue | 1 day of use | todo | test | owner |

Exit: 18 of 20 real requests done right, every action shows in the activity list, and 5 of 5 blocked attempts are stopped.

## Phase D: Notes and reminders (~1 day)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| D1 | Notes in Apple Notes by voice or text, found again by asking | 10 notes land in an OpenBro folder in Apple Notes with the right text, and 10 questions find the right one | 0.5 day | todo | mac | |
| D2 | Reminders in Apple Reminders at the right time | 10 reminders are created with the right text and time, including "kal subah" style times | 0.5 day | todo | mac | |
| D3 | Reminders buzz my phone with the Mac asleep | 10 of 10 reminders buzz my iPhone on time with the laptop lid closed | 1 day of use | todo | test | owner |

Exit: 10 reminders buzz the iPhone on time with the Mac asleep, and 10 notes are found again by asking.

## Phase E: College: timetable and VTOP (~3 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| E1 | Timetable from my timetable app's schedule.json | "aaj" and "kal kaunsi classes" are right for 5 different days | 0.25 day | todo | mac | |
| E2 | VTOP check: can one login a day read attendance and deadlines | A written yes or no with the approach under Decisions, after looking at open-source VTOP tools and VIT's rules, with no repeated automated login attempts | 1 day | todo | mac | |
| E3 | Attendance and deadlines fetched once a day | Attendance per course and upcoming deadlines match VTOP on 3 separate days | 1.5 days | todo | mac | owner |

Exit: attendance and deadline answers match VTOP on 3 separate days.

## Phase F: WhatsApp through the Mac app (~3 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| F1 | Read WhatsApp from the Mac app's store, read-only | 10 questions like "kisne message kiya" and "usne kya bola" get 9 right against what the app shows, and the store is never opened for writing | 1 day | todo | mac | |
| F2 | "haan bhej" enforced in the service | Tests show a drafted message goes out only after a separate "haan bhej", and anything else cancels it, over 20 cases | 0.5 day | done 2026-12-18: 79 tests pass; with a fake WhatsApp, a draft went out only after a separate yes in 9 phrasings (haan bhej, bhej do, ok send it, हाँ भेज दो and more), each exactly once with the exact text to the right chat; 5 other replies (nahi, ruk, haan alone, bhej mat, "haan bhej but change it") cancelled it; a yes with nothing waiting, a draft older than 15 minutes, or a second yes sent nothing; the Haan bhej and Cancel buttons work once and refuse other sites; unclear or unknown names make no draft | mac | |
| F3 | Send through the WhatsApp Mac app | 10 of 10 test messages to my own test chat arrive with the exact text after "haan bhej", and none go out without it | 1 day | doing | mac | |
| F4 | A week of WhatsApp use | A week of real use with sends logged, and the count of exact arrivals and any send without "haan bhej" in a comment on this issue | 1 week of use | todo | test | owner |

Exit: 9 of 10 read questions right, a week with no message sent without "haan bhej", and at least 95% of sends arrive with the exact text.

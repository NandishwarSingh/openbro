# OpenBro: plan

A Hinglish voice assistant in my headphones, run through my iPhone and Mac (see DESIGN.md). Finished for v1 means I use it every day for calls, notes, files, mail, WhatsApp, Instagram DMs and college stuff, and it catches my whispers.
Written 2026-12-15. Times are focused days; the aim is daily use as soon as Phase B ends.

Rules for this file:

- It is the source of truth. Every step is also a GitHub issue; after any change here, run the sync and the issues follow. Never change an issue by hand instead of this file.
- A step is done only when its "Done when" holds as written, with the evidence in its status. If it holds only in part, its status says which part.
- Step IDs never change once given. A new step takes the next free number in its phase, wherever it sits in the table; a dropped step stays, marked dropped.

## Decisions

- 2026-12-15: build order follows DESIGN.md section 5. Phase A is the bare skeleton and doubles as the latency and whisper test.
- 2026-12-15: whisper mode comes last because its route (Shortcut, fixed window or native app) depends on the Phase A test.
- 2026-12-15: voice is Siddhu (oPM3trUCF4e0vTcsrMQr), the Hindi voice from my reels, on my second ElevenLabs key.
- 2026-12-15: replies use Flash v2.5: first byte 0.27-0.30 s. v4 took 1.72 s, too slow for talking. The first request of a session took 4.6 s, so the service keeps its connection to ElevenLabs warm.
- 2026-12-15: phone to Mac goes through Tailscale's Mumbai relay at 88-100 ms with no direct link. Fits the 3 s budget; recheck with both on the same Wi-Fi.
- 2026-12-15: the ElevenLabs monthly characters are shared with my reels, so A5 measures characters per reply.
- 2026-12-15: Hinglish written in English letters sounds bad on Flash; Hindi script sounds fine. Replies write Hindi words in Hindi script and English words in English letters ("हो गया भाई, DBMS वाली PDF खोल दी").
- 2026-12-15: Apple dictation set to English (India) garbles the Hindi half of what I say. The shortcut now dictates in Hindi (India) and stops on "बस". A7 compares English (India), Hindi (India), Scribe and Whisper on Hinglish.
- 2026-12-15: Dictate Text also cuts me off at the first pause, and "After Pause" is its longest setting. Chose to patch the Shortcut over a native app: the Mac spots a sentence that ends mid-way (on ko, wali, में, और...), says "हाँ, आगे?" from a cached clip and joins it with the next piece (A8). Native app stays the fallback.
- 2026-12-16: the Shortcut was still not good enough: dictation cut me off, the Hindi was poor and every turn went through Siri. Swapped it for an installable web app (A9). The page decides when I have stopped (1.5 s of quiet, adjustable), Whisper large-v3-turbo on the Mac hears it (0.63 s a turn warm, and it keeps English words in English letters), and it listens again after each reply. The cost: the phone stays unlocked with the app open, so the native app is still the route for pocket use. A4 is dropped; B1 and B3 get reworked for the web app when Phase B starts.
- 2026-12-16: measured 6 turns on the phone: 3.44 s median from when I stop talking to the reply starting (quiet wait 1.50, upload 0.39, Whisper 0.67, ElevenLabs 0.21, relay delay 0.48, download 0.11). The phone used Tailscale's Singapore relay (225 ms round trip) while my VPS sits in Mumbai, 33 ms from the Mac. Chose to do the work during the wait (A10), stream audio while I talk (A11) and send the phone through the VPS (A12). A12 makes OpenBro reachable from the internet behind the token instead of only on my tailnet; I'm fine with that.
- 2026-12-16: the old 48 to 16 kHz step just averaged samples (20-25 dB against ffmpeg); a windowed-sinc filter gets 46 dB, and with it 4 of 5 test sentences came out right. A vocabulary hint fixed the fifth. Whisper's smaller audio_ctx was 2.3x faster but lost accuracy, so it stays off.
- 2026-12-16: I listened to 25 turns as they reached the Mac: the misses were mostly Whisper, a little the audio. Ran them through five engines: turbo (what we had), turbo with beam search, less-compressed turbo, large-v3 and ElevenLabs Scribe v2. Turbo and its tweaks garbled casual Hinglish ("Gernaoga" for कहना होगा) and on one English sentence made up the hint's words; large-v3 and Scribe got nearly all of them and were about equal to my ear. Chose large-v3 on the Mac: free, my voice stays on the Mac, and no pull on the ElevenLabs quota my reels share. Medians: turbo 0.62 s, large-v3 0.99 s, Scribe 0.76 s. Scribe's live streaming mode stays an option for later.
- 2026-12-16: 7 live turns on large-v3 still read wrong to me, and large-v3, large-v3 without the hint and Scribe all heard nearly the same words, so part of it is the audio. Switched hearing to Scribe v2 with large-v3 on the Mac as the backup when Scribe fails, and raised the phone's audio from 16 to 24 kHz (384 kbit/s, still lossless). Scribe sends my voice to ElevenLabs; I'm fine with that.
- 2026-12-16: the brain runs on my Claude Code subscription through headless `claude -p`, kept warm with one spare process, with no tools, settings or MCP servers and its own short system prompt (about 900 input tokens a turn). Measured warm on Hinglish questions at low effort: Opus 5.5 first words 0.72-0.80 s and done 1.22-1.49 s, Sonnet 5.5 and Haiku 5.5 about the same speed; Haiku slipped into Hindi in English letters, and Opus gave the shortest, most natural replies, so Opus 5.5. A cold process adds 0.6-1.2 s, hence the spare.
- 2026-12-16: silence detection failed in class: the chatter never went quiet, so no turn ever ended (two connects, zero turns in the log). A neural voice detector would still count classmates as speech. Chose tap to talk for every turn: tap to start and tap to send, or hold and let go, tap while it speaks to cut in. The 0.2 s before the tap is kept so an early first word isn't lost. Dropped the quiet wait, the early start (A10) and the sentence joiner (A8).
- 2026-12-17: Tailscale on the Mac stopped twice and took OpenBro down with it. Two launch agents now keep the service running from login and turn Tailscale back on: a killed server was back in 3 s, a dropped Tailscale in 42 s.

## Phases

| Phase | Name | Time | Starts after | Gate |
|---|---|---|---|---|
| A | Talking skeleton and tests | ~4 days | now | Median normal turn 3 s or less over 20 turns on my phone and headphones, from the timing log; whisper test scored and the whisper route written under Decisions |
| B | Daily use: calls, notes, files | ~3 days + 3 days of use | A | 3 days of real use with at least 10 turns a day, and at least 90% of logged turns did the right thing |
| C | Reading: mail and WhatsApp | ~2.5 days | B | 10 mail questions and 10 WhatsApp questions, at least 9/10 right in each |
| D | Campus: timetable, attendance, deadlines | ~3 days | B | Attendance and deadline answers match VTOP on 3 separate days |
| E | Messages as me | ~4 days | C | A week of use with 0 messages sent without "haan bhej", and at least 95% of confirmed sends arrive with the exact text |
| F | Whisper mode | ~3 days | A, E | Live on the phone: whisper at least 17/20 and very light whisper at least 14/20 commands right |

## Where it stands on 2026-12-17

| Phase | State |
|---|---|
| A | In progress: A1, A2, A3 and A12 done; tap to talk replaced silence detection (A8, A10 dropped); the brain (A3) answers through Claude, about 3 s from the tap to the reply; A9 and A11 wait for phone tests; A8 waits for a test on the phone |
| B | Not started |
| C | Not started |
| D | Not started |
| E | Not started |
| F | Not started |

## Phase A: Talking skeleton and tests (~4 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| A1 | Tailscale on the iPhone, ElevenLabs API key on the Mac, pick the voice | The iPhone reaches the Mac's Tailscale address, and a test request with the chosen voice returns audio | 0.5 hour | done 2026-12-15: the Mac reaches the iPhone over Tailscale, but only through the Mumbai relay (88-100 ms, one 853 ms spike, no direct link); the Hindi reel voice on Flash v2.5 returns audio, first byte 0.27-0.30 s warm, 4.6 s on the first cold request | setup | owner |
| A2 | Mac service with one /turn endpoint, Tailscale address only, bearer token | A request from the iPhone with the token gets audio back; without the token it gets 401; the port is closed on the Wi-Fi address | 0.5 day | done 2026-12-15: my iPhone shortcut sent dictated text over Tailscale with the token and played the spoken reply. Before that: partial 2026-12-15: from the Mac over Tailscale, 200 with audio/mpeg (first byte 0.51 s cold, 0.22 s warm) and 401 without the token; my VPS over Tailscale gets 401 without it; the Wi-Fi address and localhost refuse the connection; 5 unit tests pass. The request from the iPhone is still to do | mac | |
| A9 | Installable web app on the phone: listens until I stop, Whisper on the Mac hears it | Added to the iPhone Home Screen it opens full screen, and one tap starts a 5-turn conversation through the headphones with no sentence cut off and no second tap; every turn shows what it heard | 1 day | partial 2026-12-16: added to the Home Screen and opens full screen; 6 hands-free turns on the phone's own mic, and after the resampler fix and the hint 5 of 5 test sentences came out right. Not yet tried through the headphones | phone, mac | |
| A10 | Work during the wait: Whisper and the voice start after 0.5 s of quiet, the reply plays once the full wait has passed, and talking again throws the early work away | Over 10 turns on the phone the log shows the reply ready before the wait ends in most turns, and no reply plays after I started talking again | 0.5 day | dropped 2026-12-16: tap to talk has no quiet wait to hide work in. Before that: partial 2026-12-16: replies were ready a median 1.87 s after I stopped on large-v3 | phone, mac | |
| A11 | Stream audio to the Mac while I talk over one WebSocket | The log shows the upload step gone: time from the end of the wait to a ready reply no longer grows with sentence length | 0.5 day | partial 2026-12-16: 7 phone turns after the fix had 640 bytes unsent at every pause (one frame), and network plus queue was 0.12-0.37 s; all were short (1.7-2.2 s of speech), so long turns still need a try. Before that: long turns backed up 1.55 s and 7.48 s while the app streamed silence | phone, mac | |
| A12 | Route the phone through my Mumbai VPS | openbro.nandishwarsingh.com serves the app over HTTPS from the VPS, proxied to the Mac over Tailscale; the median turn over 10 phone turns is under 2 s from when I stop talking | 0.5 day | done 2026-12-16: 19 turns on my phone through openbro.nandishwarsingh.com: the reply started a median 1.85 s after I stopped talking (p90 3.65 s, best 1.50 s), down from 3.44 s through Tailscale's Singapore relay. Before that: partial 2026-12-16: live on the VPS and checked from Chrome on the Mac | setup | |
| A3 | Talker that stays warm and answers in the ElevenLabs voice | 10 Hinglish questions get one or two sentence Hinglish answers as audio, and the timing log shows no cold start after the first turn | 1 day | done 2026-12-17: 17 spoken turns from my phone got short Hinglish answers out loud, and the brain took 0.99-2.08 s with no cold start (median 2.9 s from send to the reply). Before that: partial 2026-12-16: Opus 5.5 at low effort through a warm headless claude answers in one or two Hinglish sentences: 7 text and 3 voice turns, brain 1.12-1.36 s with no cold start after the first, voice turns ready 2.50-2.83 s after the speech stopped through the VPS; it keeps the last 8 turns, knows the date and time, and says when it can't do something yet. One reply opened with an English note about the cut-off input, fixed in the prompt. 10 questions from my phone still to do | mac, voice | |
| A4 | OpenBro Shortcut loop: Siri, dictate, send, play, listen again until "bas" or silence | A 5-turn conversation runs from the headphone long press with the phone locked in my pocket | 0.5 day | dropped 2026-12-16: replaced by the web app (A9); the Shortcut cut me off mid-sentence and needed Siri for every turn | phone | owner |
| A8 | Join sentences that dictation cut off | In 10 turns where I pause mid-sentence on purpose, the log shows the joined sentence reached the reply in at least 8, and no complete sentence got a "हाँ, आगे?" in 10 normal turns | 0.25 day | dropped 2026-12-16: with tap to talk I decide when a sentence ends, so joining pieces that end on को or wali would only get in the way; the brain asks when something sounds cut off | mac | |
| A5 | Timing log per step and stock replies cached on the phone | Every turn logs listen end, request in, brain, voice and total; a report gives median and p90 over 20 turns; "haan bhai", "ek sec" and "ho gaya" play with the network off | 0.5 day | todo | mac, phone | |
| A6 | Record the whisper test set | 80 clips (20 phrases at normal, soft, whisper and very light) uploaded through a recording Shortcut, plus the live dictation run and the Siri "OpenBro" tries logged | 1 hour | todo | test | owner |
| A7 | Score the whisper test | DESIGN.md section 4 has every result filled (mic cutoff, Apple live, Apple on Mac, Whisper turbo, Scribe, raw and boosted, Siri), and the whisper route is written under Decisions | 1 day | todo | test | |

Exit: the timing report shows a median normal turn of 3 s or less over 20 turns, and the whisper route is decided from the scores.

## Phase B: Daily use: calls, notes, files (~3 days + 3 days of use)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| B1 | Phone actions: the brain returns call or note, the Shortcut runs it natively | 10/10 call requests dial the right person (5 contacts, 2 phrasings each) and 5/5 note requests create an Apple Note with the right text | 1 day | todo | phone, mac | |
| B2 | Find files by voice, then open or read them on the Mac | 8 of 10 real files from my list are found and opened by voice, with the time per task in the log | 1 day | todo | mac | |
| B3 | Mac asleep fallback | With the Mac asleep, the Shortcut says "laptop so raha hai" within 3 s of my request | 0.25 day | todo | phone | |
| B4 | Use it for 3 days and list what broke | 3 days of logs with at least 10 real turns a day, and the failures listed in a comment on this issue | 3 days of use | todo | test | owner |

Exit: at least 90% of the logged turns in B4 did the right thing.

## Phase C: Reading: mail and WhatsApp (~2.5 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| C1 | Google OAuth client for Gmail, read-only, for the accounts I pick | A token for each account sits in the Mac keychain and a test lists the last 5 subjects | 0.5 day | todo | setup | owner |
| C2 | Mail by voice: new mail, who sent the last one, read it out | 10 asked questions match what the inbox shows | 1 day | todo | mac | |
| C3 | Read WhatsApp from the desktop app's database, read-only copy | The last 5 messages of 5 named chats are read out the same as the app shows them, and the original database is never opened for writing | 1 day | todo | mac | |

Exit: 10 mail and 10 WhatsApp questions, at least 9/10 right in each.

## Phase D: Campus: timetable, attendance, deadlines (~3 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| D1 | Timetable from the timetable app's schedule.json | "aaj" and "kal kaunsi classes" are right for 5 different days | 0.25 day | todo | mac | |
| D2 | VTOP spike: can a once-a-day login read attendance and deadlines | A written yes or no with the approach, after looking at existing open-source VTOP tools and VIT's rules, with no repeated automated login attempts | 1 day | todo | mac | |
| D3 | Attendance and deadlines, fetched once a day | Attendance per course and upcoming deadlines match VTOP on 3 separate days | 1.5 days | todo | mac | |

Exit: attendance and deadline answers match VTOP on 3 separate days.

## Phase E: Messages as me (~4 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| E1 | Ask-before-send enforced in the service | Tests show a drafted message is sent only after a separate "haan bhej" turn, and anything else cancels it, over 20 cases | 0.5 day | todo | mac | |
| E2 | Send WhatsApp through the real desktop app | 10/10 test messages arrive with the exact text after "haan bhej", and 0 go out without it | 1 day | todo | mac | |
| E3 | Instagram route: Creator account and Meta's API, or instagram.com in Chrome | One DM read and one sent to a test account by the chosen route, with the choice written under Decisions | 1.5 days | todo | mac | owner |
| E4 | Instagram DMs by voice | The last 5 DMs read out right, and 10/10 confirmed sends arrive with the exact text | 1 day | todo | mac | |

Exit: a week of use with 0 messages sent without "haan bhej", and at least 95% of confirmed sends arrive with the exact text.

## Phase F: Whisper mode (~3 days)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| F1 | Whisper mode on the route chosen in A7 | Live on the phone, whisper at least 17/20 and very light whisper at least 14/20 commands right | 2 days | todo | phone, mac | |
| F2 | Switch to whisper mode on its own and reply in a quiet whisper voice | The mode is right on 18/20 mixed normal and whisper turns, and replies use the whisper voice at low volume | 1 day | todo | voice | |

Exit: live on the phone, whisper at least 17/20 and very light whisper at least 14/20 commands right.
